/* =====================================================
   admin.js — painel do CentralDesk (Supabase Auth + CRUD)
   A segurança real fica nas regras RLS do banco; este
   arquivo só monta a interface.
   ===================================================== */
(function () {
  var S = window.SUPABASE || {};
  var sb = null; // criado em iniciar(), só se o supabase-js carregou

  var $ = function (s) { return document.querySelector(s); };
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  var DIAS = [[1, "Segunda"], [2, "Terça"], [3, "Quarta"], [4, "Quinta"], [5, "Sexta"], [6, "Sábado"], [7, "Domingo"]];

  var st = { user: null, isMaster: false, turmas: [], cursos: [], turma: null, disciplinas: [], tab: "avaliacoes" };

  /* ---------- utilidades ---------- */
  var toastTimer;
  function toast(msg, erro) {
    var t = $("#toast");
    t.textContent = msg;
    t.className = "adm-toast show" + (erro ? " erro" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = "adm-toast"; }, 3600);
  }
  function show(id, on) { $(id).classList.toggle("hidden", !on); }
  // detalhe técnico vai só para o console; a pessoa vê uma frase simples
  function erroMsg(e) {
    if (e) console.error("[admin]", e);
    // mensagens escritas por nós no banco (migracao-04) podem aparecer como estão
    if (e && /representantes|apenas o master|Você não é representante|Faça login|Escolha uma data|Semestre inválido|Turma não encontrada|já foi desfeita|Arquivo de backup|Backup sem/i.test(e.message || "")) return e.message;
    return "Algo deu errado. Tente de novo.";
  }
  // só http(s) é aceito em links salvos (o banco também confere, ver migracao-04)
  // links do Classroom sem o código da turma (…/c/) ou com /u/<n>/ de uma conta específica não funcionam para os colegas
  function classroomAviso(v) {
    v = (v || "").trim();
    return v && (/\/c\/?$/.test(v) || /\/u\/\d+\//.test(v)) ? "Esse link do Classroom parece incompleto. Cole o link completo da turma, com o código depois de /c/ e sem /u/número/." : "";
  }
  function urlOk(v, tipo) { return /^https?:\/\/\S+$/i.test(v) || (tipo === "pdf" && /^assets\/pdfs\/[^\s:]+$/.test(v)); }

  var ICO = {
    erro: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 7v6M12 16.5v.01"/></svg>',
    ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m8 12.5 2.8 2.8L16 9.6"/></svg>',
    aviso: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17v.01"/></svg>',
  };
  // mensagem com ícone: tipo = error | ok | warn
  function msgBox(tipo, texto) {
    var p = el("p", "msg msg-" + tipo);
    p.setAttribute("role", tipo === "error" ? "alert" : "status");
    p.insertAdjacentHTML("afterbegin", tipo === "ok" ? ICO.ok : tipo === "warn" ? ICO.aviso : ICO.erro);
    p.appendChild(document.createTextNode(texto));
    return p;
  }
  function estadoVazio(texto) { return el("div", "cd-empty", texto); }
  function skeletons(n) {
    var box = el("div", "rows");
    box.setAttribute("aria-busy", "true");
    for (var i = 0; i < (n || 3); i++) box.appendChild(el("div", "cd-skel"));
    return box;
  }
  // erro de carregamento dentro da aba, com "Tentar de novo"
  function erroAba(container, err, retry) {
    console.error("[admin]", err);
    container.textContent = "";
    var box = el("div", "adm-card");
    box.appendChild(msgBox("error", "Não deu para carregar agora. Confira sua conexão."));
    var b = el("button", "btn btn-primary", "Tentar de novo"); b.type = "button";
    b.style.marginTop = "12px";
    b.addEventListener("click", retry);
    box.appendChild(b);
    container.appendChild(box);
  }
  // roda uma ação assíncrona com botão travado e sempre destrava no fim
  function comBotao(btn, fn) {
    btn.disabled = true;
    return Promise.resolve().then(fn).catch(function (e) { toast(erroMsg(e), true); }).then(function () { btn.disabled = false; });
  }

  /* ---------- janelas próprias (no lugar de prompt/confirm do navegador) ----------
     Baseadas em <dialog>: foco preso, Esc fecha, devolve o foco, fundo escurecido.
     Todo texto entra por textContent (nunca innerHTML com dados do banco). */
  var dlgSeq = 0;
  function cdDialog(vazio, montar) {
    return new Promise(function (resolve) {
      var voltarFoco = document.activeElement;
      var id = ++dlgSeq;
      var dlg = el("dialog", "cd-dialog");
      var box = el("div", "cd-dialog-body");
      dlg.appendChild(box);
      document.body.appendChild(dlg);
      var valor = vazio, fim = false;
      // encerra uma vez só: pelos botões (fechar) ou pelo Esc (evento close)
      function encerrar() {
        if (fim) return; fim = true;
        dlg.remove();
        if (voltarFoco && voltarFoco.focus && document.contains(voltarFoco)) voltarFoco.focus();
        resolve(valor);
      }
      dlg.addEventListener("close", encerrar);
      montar(box, function (v) { valor = v; try { dlg.close(); } catch (e) {} encerrar(); }, id, dlg);
      dlg.showModal();
    });
  }
  function dlgCabecalho(box, dlg, id, titulo, texto) {
    var h = el("h2", "", titulo); h.id = "dlg-t" + id;
    dlg.setAttribute("aria-labelledby", h.id);
    box.appendChild(h);
    if (texto) {
      var p = el("p", "", texto); p.id = "dlg-d" + id;
      dlg.setAttribute("aria-describedby", p.id);
      box.appendChild(p);
    }
  }

  // cdConfirm({titulo, texto, itens:[texto], nota, okLabel, perigo}) -> Promise<boolean>
  function cdConfirm(o) {
    return cdDialog(false, function (box, fechar, id, dlg) {
      dlgCabecalho(box, dlg, id, o.titulo, o.texto);
      if (o.itens && o.itens.length) {
        var ul = el("ul", "cd-lista");
        o.itens.forEach(function (t) { ul.appendChild(el("li", "", t)); });
        box.appendChild(ul);
      }
      if (o.nota) box.appendChild(el("p", "muted small", o.nota));
      var acoes = el("div", "cd-dlg-acoes");
      var no = el("button", "btn", "Cancelar"); no.type = "button";
      var ok = el("button", "btn " + (o.perigo ? "btn-perigo" : "btn-primary"), o.okLabel || "Confirmar"); ok.type = "button";
      no.addEventListener("click", function () { fechar(false); });
      ok.addEventListener("click", function () { fechar(true); });
      acoes.appendChild(no); acoes.appendChild(ok);
      box.appendChild(acoes);
      (o.perigo ? no : ok).setAttribute("autofocus", "");   // em ações perigosas o foco começa em "Cancelar"
    });
  }

  // cdForm({titulo, texto, okLabel, campos:[{id,label,tipo,valor,dica,opcoes,obrigatorio,validar,placeholder}],
  //         aoMudar(valores, api), aoEnviar(valores) -> Promise<undefined | {campo: "erro"}>}) -> Promise<objeto|null>
  function cdForm(o) {
    return cdDialog(null, function (box, fechar, id, dlg) {
      dlgCabecalho(box, dlg, id, o.titulo, o.texto);
      var form = el("form", "cd-dlg-form"); form.noValidate = true;
      box.appendChild(form);
      var refs = {};
      o.campos.forEach(function (c) {
        var w = el("div", "cd-dlg-campo");
        var lab = el("label", "", c.label); lab.htmlFor = "dlg" + id + "-" + c.id;
        w.appendChild(lab);
        var inp;
        if (c.tipo === "select") {
          inp = el("select");
          (c.opcoes || []).forEach(function (op) { inp.appendChild(new Option(op[1], op[0])); });
        } else {
          inp = el("input"); inp.type = c.tipo || "text";
          if (c.placeholder) inp.placeholder = c.placeholder;
          inp.autocomplete = "off"; inp.spellcheck = false;
        }
        inp.id = lab.htmlFor;
        if (c.valor != null) inp.value = c.valor;
        w.appendChild(inp);
        var desc = [];
        if (c.dica) { var d = el("p", "hint", c.dica); d.id = inp.id + "-h"; w.appendChild(d); desc.push(d.id); }
        var er = el("p", "field-err"); er.id = inp.id + "-e"; er.setAttribute("role", "alert"); w.appendChild(er); desc.push(er.id);
        inp.setAttribute("aria-describedby", desc.join(" "));
        form.appendChild(w);
        refs[c.id] = { c: c, w: w, inp: inp, er: er, dica: w.querySelector(".hint") };
        inp.addEventListener("input", function () { if (inp.hasAttribute("aria-invalid")) validar(c.id); mudou(); });
        inp.addEventListener("change", mudou);
      });
      var nota = el("p", "cd-nota muted small"); nota.setAttribute("aria-live", "polite");
      form.appendChild(nota);

      function valores() { var v = {}; o.campos.forEach(function (c) { v[c.id] = refs[c.id].inp.value.trim(); }); return v; }
      var api = {
        valores: valores,
        definir: function (cid, v) { refs[cid].inp.value = v; },
        campo: function (cid) { return refs[cid]; },
        mostrar: function (cid, on) { refs[cid].w.classList.toggle("hidden", !on); },
        dica: function (cid, t) { if (refs[cid].dica) refs[cid].dica.textContent = t; },
        desabilitar: function (cid, on) { refs[cid].inp.disabled = on; },
        nota: function (t) { nota.textContent = t; },
        erro: function (cid, t) { mostrarErro(cid, t); },
      };
      function mudou() { if (o.aoMudar) o.aoMudar(valores(), api); }
      function mostrarErro(cid, t) {
        var r = refs[cid];
        r.er.textContent = t || "";
        if (t) r.inp.setAttribute("aria-invalid", "true"); else r.inp.removeAttribute("aria-invalid");
      }
      function validar(cid) {
        var r = refs[cid], v = r.inp.value.trim(), t = "";
        if (r.w.classList.contains("hidden")) { mostrarErro(cid, ""); return true; }
        if (!v && r.c.obrigatorio) t = "Preencha este campo.";
        else if (v && r.c.validar) t = r.c.validar(v, valores()) || "";
        mostrarErro(cid, t);
        return !t;
      }

      var acoes = el("div", "cd-dlg-acoes");
      var no = el("button", "btn", "Cancelar"); no.type = "button";
      var ok = el("button", "btn btn-primary", o.okLabel || "Salvar"); ok.type = "submit";
      no.addEventListener("click", function () { fechar(null); });
      acoes.appendChild(no); acoes.appendChild(ok);
      form.appendChild(acoes);

      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var primeiro = null;
        o.campos.forEach(function (c) { if (!validar(c.id) && !primeiro) primeiro = refs[c.id].inp; });
        if (primeiro) { primeiro.focus(); return; }
        var v = valores();
        ok.disabled = true;
        Promise.resolve(o.aoEnviar ? o.aoEnviar(v) : undefined).then(function (erros) {
          if (erros && typeof erros === "object") {
            var ultimo = null;
            Object.keys(erros).forEach(function (k) { mostrarErro(k, erros[k]); if (!ultimo) ultimo = refs[k].inp; });
            ok.disabled = false;
            if (ultimo) ultimo.focus();
            return;
          }
          fechar(v);
        }).catch(function (e) { ok.disabled = false; toast(erroMsg(e), true); });
      });

      if (o.aoMontar) o.aoMontar(api);
      mudou();
      var primeiroCampo = o.campos.length ? refs[o.campos[0].id].inp : ok;
      primeiroCampo.setAttribute("autofocus", "");
    });
  }

  /* ---------- definição das abas ---------- */
  var TABS = {
    avaliacoes: {
      label: "Provas", tabela: "avaliacoes", ordem: [["data", true]], vazio: { horario: "A confirmar" },
      campos: [
        { k: "data", l: "Data", t: "date" },
        { k: "disciplina_id", l: "Disciplina", t: "disc" },
        { k: "tipo", l: "Tipo", t: "text", ph: "AV2 · 2ª Unidade" },
        { k: "horario", l: "Horário", t: "text" },
        { k: "sala", l: "Sala", t: "text", nulo: true },
      ],
    },
    aulas: {
      label: "Grade", tabela: "aulas", ordem: [["dia_semana", true], ["inicio", true]], vazio: { dia_semana: 1 },
      campos: [
        { k: "dia_semana", l: "Dia", t: "dia" },
        { k: "inicio", l: "Início", t: "time" },
        { k: "fim", l: "Fim", t: "time" },
        { k: "disciplina_id", l: "Disciplina", t: "disc" },
        { k: "sala", l: "Sala", t: "text", nulo: true },
        { k: "aviso", l: "Ver grupo", t: "bool" },
        { k: "online", l: "Online", t: "bool" },
      ],
    },
    monitorias: {
      label: "Monitorias", tabela: "monitorias", ordem: [], vazio: { dia: "A confirmar", horario: "A definir" },
      campos: [
        { k: "disciplina_id", l: "Disciplina", t: "disc" },
        { k: "dia", l: "Dia", t: "text" },
        { k: "horario", l: "Horário", t: "text" },
        { k: "sala", l: "Sala", t: "text", nulo: true },
      ],
    },
    links: {
      label: "Links", tabela: "links", ordem: [["ordem", true]], vazio: { tipo: "link", ordem: 0 },
      campos: [
        { k: "icone", l: "Ícone", t: "text", nulo: true, ph: "🎓" },
        { k: "rotulo", l: "Nome", t: "text" },
        { k: "url", l: "URL", t: "text", url: true, ph: "https://…" },
        { k: "tipo", l: "Tipo", t: "select", op: [["link", "Link"], ["pdf", "PDF"]] },
        { k: "ordem", l: "Ordem", t: "num" },
      ],
    },
    disciplinas: {
      label: "Disciplinas", tabela: "disciplinas", ordem: [["ordem", true]], vazio: { ordem: 0 }, aviso: "Excluir uma disciplina apaga também as aulas, provas e monitorias dela.",
      campos: [
        { k: "nome", l: "Nome", t: "text" },
        { k: "classroom_url", l: "Link do Classroom", t: "text", nulo: true, url: true, ph: "https://…" },
        { k: "ordem", l: "Ordem", t: "num" },
      ],
    },
    solicitacoes: { label: "Pedidos", especial: true, master: true },
    turma: { label: "Turma", especial: true },
    ciclo: { label: "Ciclo do semestre", especial: true },
    membros: { label: "Membros", especial: true, master: true },
    historico: { label: "Histórico", especial: true },
  };

  /* ---------- campos ---------- */
  function criarInput(c, valor) {
    var i;
    if (c.t === "disc" || c.t === "dia" || c.t === "select") {
      i = el("select");
      var ops = c.t === "disc" ? st.disciplinas.map(function (d) { return [d.id, d.nome]; })
              : c.t === "dia" ? DIAS : c.op;
      if (c.t === "disc") i.appendChild(new Option("— escolha —", ""));
      ops.forEach(function (o) { i.appendChild(new Option(o[1], o[0])); });
      i.value = valor == null ? "" : String(valor);
    } else if (c.t === "bool") {
      i = el("input"); i.type = "checkbox"; i.checked = !!valor;
    } else {
      i = el("input");
      i.type = c.t === "num" ? "number" : c.t === "time" ? "time" : c.t === "date" ? "date" : "text";
      if (c.ph) i.placeholder = c.ph;
      i.value = valor == null ? "" : (c.t === "time" ? String(valor).slice(0, 5) : valor);
    }
    return i;
  }

  function lerInput(c, i) {
    if (c.t === "bool") return i.checked;
    if (c.t === "num")  return i.value === "" ? 0 : Number(i.value);
    if (c.t === "dia")  return Number(i.value);
    var v = i.value.trim();
    return v === "" && c.nulo ? null : v;
  }

  /* ---------- aba genérica (CRUD) ---------- */
  function renderCrud(def) {
    var body = $("#tab-body");
    body.textContent = "";

    var head = el("div", "tab-head");
    head.appendChild(el("p", "muted small", def.aviso || "Edite os campos e clique em Salvar na linha que você mudou."));
    body.appendChild(head);

    var lista = el("div", "rows");
    body.appendChild(lista);
    var carga = skeletons(3);

    function linha(reg) {
      var novo = !reg;
      var f = el("form", "adm-card row-form" + (novo ? " novo" : ""));
      var inputs = {};
      def.campos.forEach(function (c) {
        var lab = el("label", c.t === "bool" ? "check" : "");
        var valor = reg ? reg[c.k] : (def.vazio[c.k] != null ? def.vazio[c.k] : null);
        var inp = criarInput(c, valor);
        inputs[c.k] = inp;
        inp.addEventListener("input", function () { f.classList.add("dirty"); });
        inp.addEventListener("change", function () { f.classList.add("dirty"); });
        if (c.t === "bool") { lab.appendChild(inp); lab.appendChild(document.createTextNode(c.l)); }
        else { lab.appendChild(el("span", "", c.l)); lab.appendChild(inp); }
        if (c.k === "classroom_url") {
          var av = el("small", "hint");
          var atualiza = function () { av.textContent = classroomAviso(inp.value); };
          inp.addEventListener("input", atualiza); atualiza();
          lab.appendChild(av);
        }
        f.appendChild(lab);
      });

      var btns = el("div", "row-btns");
      var salvar = el("button", "btn btn-primary", novo ? "Adicionar" : "Salvar");
      salvar.type = "submit";
      btns.appendChild(salvar);
      if (!novo) {
        var del = el("button", "btn btn-danger", "Excluir");
        del.type = "button";
        del.addEventListener("click", function () {
          cdConfirm({ titulo: "Excluir este item?", texto: "Essa ação não pode ser desfeita." + (def.tabela === "disciplinas" ? " Isso apaga também as aulas, provas e monitorias dela." : ""), okLabel: "Excluir", perigo: true }).then(function (ok) {
            if (!ok) return;
            comBotao(del, function () {
              return sb.from(def.tabela).delete().eq("id", reg.id).then(function (r) {
                if (r.error) throw r.error;
                toast("Item excluído");
                recarregarAba(def.tabela === "disciplinas");
              });
            });
          });
        });
        btns.appendChild(del);
      }
      f.appendChild(btns);

      f.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var dados = {};
        def.campos.forEach(function (c) { dados[c.k] = lerInput(c, inputs[c.k]); });
        for (var i = 0; i < def.campos.length; i++) {
          var c = def.campos[i], v = dados[c.k];
          if (!c.nulo && c.t !== "bool" && c.t !== "num" && (v === "" || v == null || (c.t === "dia" && !v))) {
            inputs[c.k].setAttribute("aria-invalid", "true");
            inputs[c.k].focus();
            return toast("Falta preencher: " + c.l, true);
          }
          inputs[c.k].removeAttribute("aria-invalid");
          if (c.url && v && !urlOk(v, dados.tipo)) {
            inputs[c.k].setAttribute("aria-invalid", "true");
            inputs[c.k].focus();
            return toast("O link de “" + c.l + "” precisa começar com http:// ou https://", true);
          }
        }
        comBotao(salvar, function () {
          var q = novo
            ? sb.from(def.tabela).insert(Object.assign({ turma_id: st.turma.id }, dados))
            : sb.from(def.tabela).update(dados).eq("id", reg.id);
          return q.then(function (r) {
            if (r.error) throw r.error;
            toast(novo ? "Item adicionado" : "Alterações salvas");
            if (novo || def.tabela === "disciplinas") return recarregarAba(def.tabela === "disciplinas");
            f.classList.remove("dirty");
          });
        });
      });
      return f;
    }

    lista.appendChild(linha(null));
    lista.appendChild(carga);

    var q = sb.from(def.tabela).select("*").eq("turma_id", st.turma.id);
    def.ordem.forEach(function (o) { q = q.order(o[0], { ascending: o[1] }); });
    q.then(function (r) {
      if (r.error) throw r.error;
      carga.remove();
      if (!r.data.length) lista.appendChild(estadoVazio("Nada cadastrado ainda. Use o formulário acima para adicionar o primeiro item."));
      r.data.forEach(function (reg) { lista.appendChild(linha(reg)); });
    }).catch(function (e) { carga.remove(); erroAba(lista, e, function () { renderCrud(def); }); });
  }

  /* ---------- aba Turma ---------- */
  function renderTurma() {
    var body = $("#tab-body");
    body.textContent = "";
    var t = st.turma;
    var campos = [
      { k: "nome", l: "Nome da turma", t: "text" },
      { k: "semestre", l: "Semestre atual", t: "text" },
      { k: "curso_id", l: "Curso", t: "select", nulo: true, op: [["", "—"]].concat(st.cursos.map(function (c) { return [c.id, cursoLabel(c)]; })) },
      { k: "ingresso", l: "Ingresso (ex.: 2026.1)", t: "text", nulo: true },
      { k: "letra", l: "Letra da turma", t: "text", nulo: true },
      { k: "whatsapp_link", l: "Link do grupo do WhatsApp", t: "text", nulo: true, url: true },
      { k: "github_url", l: "GitHub", t: "text", nulo: true, url: true },
      { k: "linkedin_url", l: "LinkedIn", t: "text", nulo: true, url: true },
      { k: "logo_dark", l: "Logo (tema escuro)", t: "text" },
      { k: "logo_light", l: "Logo (tema claro)", t: "text" },
      { k: "modo_ferias", l: "Modo férias", t: "bool" },
      { k: "ativa", l: "Turma ativa (visível)", t: "bool" },
    ];
    var f = el("form", "adm-card row-form");
    var inputs = {};
    campos.forEach(function (c) {
      var lab = el("label", c.t === "bool" ? "check" : "");
      var inp = criarInput(c, t[c.k]);
      inputs[c.k] = inp;
      if (c.t === "bool") { lab.appendChild(inp); lab.appendChild(document.createTextNode(c.l)); }
      else { lab.appendChild(el("span", "", c.l)); lab.appendChild(inp); }
      f.appendChild(lab);
    });
    // só o master mexe nestes campos (o banco também bloqueia, ver migracao-04)
    var SO_MASTER = ["semestre", "curso_id", "ingresso", "letra", "logo_dark", "logo_light", "modo_ferias", "ativa"];
    if (!st.isMaster) SO_MASTER.forEach(function (k) { inputs[k].disabled = true; });
    var slugLab = el("label");
    slugLab.appendChild(el("span", "", "Endereço (slug)"));
    var slugIn = el("input"); slugIn.value = t.slug; slugIn.disabled = true;
    slugLab.appendChild(slugIn);
    f.appendChild(slugLab);
    var b = el("button", "btn btn-primary", "Salvar turma"); b.type = "submit";
    f.appendChild(b);
    f.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var d = {};
      campos.forEach(function (c) {
        if (!st.isMaster && SO_MASTER.indexOf(c.k) >= 0) return;
        d[c.k] = lerInput(c, inputs[c.k]);
      });
      for (var i = 0; i < campos.length; i++) {
        var c = campos[i];
        if (!(c.k in d)) continue;
        if (!c.nulo && c.t !== "bool" && !d[c.k]) { inputs[c.k].focus(); return toast("Falta preencher: " + c.l, true); }
        if (c.url && d[c.k] && !urlOk(d[c.k])) { inputs[c.k].focus(); return toast("O link de “" + c.l + "” precisa começar com http:// ou https://", true); }
      }
      comBotao(b, function () {
        return sb.from("turmas").update(d).eq("id", t.id).then(function (r) {
          if (r.error) throw r.error;
          Object.assign(st.turma, d);
          toast("Turma salva");
          preencherSeletor();
        });
      });
    });
    body.appendChild(f);

    if (st.isMaster) {
      var novo = el("button", "btn", "+ Nova turma");
      novo.type = "button";
      novo.addEventListener("click", function () { comBotao(novo, criarTurma); });
      var wrap = el("div", "tab-head"); wrap.style.marginTop = "14px";
      wrap.appendChild(novo);
      body.appendChild(wrap);
    }
  }

  function criarTurma() {
    var cursoOps = [["", st.cursos.length ? "Escolha o curso…" : "Sem curso (lista indisponível)"]].concat(st.cursos.map(function (c) { return [c.id, cursoLabel(c)]; }));
    var editouSlug = false, criada = null, apiF = null;
    var prefixo = location.origin + location.pathname.replace(/[^/]*$/, "") + "index.html?t=";
    function sugerirSlug(v) {
      var c = cursoPorId(v.curso);
      var base = c ? (c.sigla ? slugify(c.sigla) : slugify(c.nome).split("-").slice(0, 3).join("-")) : "";
      var ref = v.semestre || v.ingresso;
      return [base, v.letra ? v.letra.toLowerCase() : "", ref ? ref.replace(".", "-") : ""].filter(Boolean).join("-");
    }
    function liberarSlug() { editouSlug = true; apiF.desabilitar("slug", false); var b = apiF.campo("slug").w.querySelector("button"); if (b) b.classList.add("hidden"); }
    var semRegra = function (v) { return /^\d{4}\.[12]$/.test(v) ? "" : "Use o formato 2026.2."; };
    return cdForm({
      titulo: "Nova turma",
      texto: "Preencha os dados. O endereço do site é criado sozinho e você pode editá-lo se precisar.",
      okLabel: "Criar turma",
      campos: [
        { id: "nome", label: "Nome da turma", dica: "Ex.: CC Turma B", obrigatorio: true },
        { id: "curso", label: "Curso", tipo: "select", opcoes: cursoOps, obrigatorio: st.cursos.length > 0 },
        { id: "semestre", label: "Semestre atual", dica: "Ex.: 2026.2", obrigatorio: true, validar: semRegra },
        { id: "ingresso", label: "Ingresso (opcional)", dica: "Semestre em que a turma entrou, ex.: 2026.1", validar: semRegra },
        { id: "letra", label: "Letra da turma (opcional)", tipo: "select", opcoes: [["", "Sem letra"], ["A", "A"], ["B", "B"], ["C", "C"], ["D", "D"], ["E", "E"]] },
        { id: "slug", label: "Endereço (slug)", obrigatorio: true, validar: function (v) { return /^[a-z0-9-]{3,60}$/.test(v) ? "" : "Use só letras minúsculas, números e hífen (3 a 60 caracteres)."; } },
      ],
      aoMontar: function (api) {
        apiF = api;
        api.desabilitar("slug", true);
        var b = el("button", "link-btn", "Editar endereço"); b.type = "button";
        b.addEventListener("click", function () { liberarSlug(); api.campo("slug").inp.focus(); });
        api.campo("slug").w.appendChild(b);
        api.campo("slug").inp.addEventListener("input", function () { editouSlug = true; });
      },
      aoMudar: function (v, api) {
        if (!editouSlug) api.definir("slug", sugerirSlug(v));
        var atual = api.campo("slug").inp.value.trim();
        api.nota("Endereço do site: " + prefixo + atual);
      },
      aoEnviar: function (v) {
        return sb.from("turmas").insert({ slug: v.slug, nome: v.nome, semestre: v.semestre, curso_id: v.curso || null, ingresso: v.ingresso || null, letra: v.letra || null }).select().single().then(function (r) {
          if (r.error) {
            if (r.error.code === "23505" || /duplicate|unique/i.test(r.error.message || "")) { liberarSlug(); return { slug: "Já existe uma turma com esse endereço." }; }
            throw r.error;
          }
          criada = r.data;
        });
      },
    }).then(function (v) {
      if (!v || !criada) return;
      toast("Turma criada");
      st.turmas.push(criada);
      st.turma = criada;
      preencherSeletor();
      selecionarTurma(criada.id);
    });
  }

  function cursoPorId(id) { return st.cursos.filter(function (c) { return c.id === id; })[0]; }
  function cursoLabel(c) { return c ? (c.sigla ? c.sigla + " – " : "") + c.nome : ""; }
  function slugify(s) { return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }

  /* ---------- aba Solicitações (master) ---------- */
  function renderSolicitacoes() {
    var body = $("#tab-body");
    body.textContent = "";
    body.appendChild(el("p", "muted small", "Pedidos feitos na página de cadastro. Ao aprovar, a pessoa passa a poder editar a turma que você escolher."));
    var lista = el("div", "rows");
    body.appendChild(lista);
    var carga = skeletons(3);
    lista.appendChild(carga);

    // 500 é bem mais que o volume esperado; o contador da aba conta direto no banco
    sb.from("solicitacoes").select("*").order("criado_em", { ascending: false }).limit(500).then(function (r) {
      if (r.error) throw r.error;
      carga.remove();
      atualizarBadge(r.data.filter(function (s) { return s.status === "pendente"; }).length);
      if (!r.data.length) return lista.appendChild(estadoVazio("Nenhum pedido por enquanto."));
      var ordem = { pendente: 0, aprovado: 1, recusado: 2 };
      r.data.sort(function (a, b) { return ordem[a.status] - ordem[b.status]; });

      r.data.forEach(function (s) {
        var card = el("div", "adm-card sol");
        var topo = el("div", "sol-top");
        topo.appendChild(el("strong", "", s.nome));
        topo.appendChild(el("span", "tag st-" + s.status, s.status));
        if (!/@cesar\.school$/i.test(s.email)) topo.appendChild(el("span", "tag aviso", "e-mail não institucional"));
        card.appendChild(topo);

        var cur = cursoPorId(s.curso_id);
        var linhaCurso = [cursoLabel(cur), s.ingresso ? "ingresso " + s.ingresso : "", s.letra ? "turma " + s.letra : ""].filter(Boolean).join(" · ");
        if (linhaCurso) card.appendChild(el("p", "", linhaCurso));
        var info = [s.email];
        if (s.matricula) info.push("matrícula " + s.matricula);
        if (s.telefone) info.push(s.telefone);
        info.push(new Date(s.criado_em).toLocaleDateString("pt-BR"));
        card.appendChild(el("p", "muted small", info.join(" · ")));
        if (s.mensagem) card.appendChild(el("p", "small", "“" + s.mensagem + "”"));

        if (s.status === "pendente") {
          var acoes = el("div", "row-form");
          var labT = el("label"); labT.appendChild(el("span", "", "Turma"));
          var selT = el("select");
          selT.appendChild(new Option("— escolha —", ""));
          st.turmas.forEach(function (t) { selT.appendChild(new Option(t.nome + " · " + t.semestre, t.id)); });
          selT.value = s.turma_id || "";
          labT.appendChild(selT);
          if (!s.turma_id && cur && s.ingresso) {
            var criar = el("button", "link-btn", "+ criar turma para este pedido");
            criar.type = "button";
            criar.addEventListener("click", function () {
              var letra = s.letra || "A";
              var base = cur.sigla || cur.nome.split(" ").slice(0, 3).join(" ");
              var nova = { slug: slugify(base) + "-" + letra.toLowerCase() + "-" + s.ingresso.replace(".", "-"),
                           nome: base + " Turma " + letra, semestre: s.ingresso, curso_id: cur.id, ingresso: s.ingresso, letra: letra };
              comBotao(criar, function () {
                return sb.from("turmas").insert(nova).select().single().then(function (x) {
                  if (x.error) throw x.error;
                  st.turmas.push(x.data); preencherSeletor();
                  selT.appendChild(new Option(x.data.nome + " · " + x.data.semestre, x.data.id));
                  selT.value = x.data.id;
                  toast("Turma criada. Agora você já pode aprovar.");
                });
              });
            });
            labT.appendChild(criar);
          }
          var btns = el("div", "row-btns");
          var ok = el("button", "btn btn-primary", "Aprovar"); ok.type = "button";
          var no = el("button", "btn btn-danger", "Recusar"); no.type = "button";
          function decidir(aprovar, confirmado) {
            if (aprovar && !selT.value) return toast("Escolha a turma antes de aprovar.", true);
            if (!aprovar && !confirmado) {
              cdConfirm({ titulo: "Recusar o pedido de " + s.nome + "?", texto: "Ela vai ver que o pedido foi recusado quando entrar no painel.", okLabel: "Recusar pedido", perigo: true }).then(function (c) { if (c) decidir(false, true); });
              return;
            }
            ok.disabled = no.disabled = true;
            Promise.resolve(sb.rpc("decidir_solicitacao", { sol: s.id, aprovar: aprovar, papel_novo: "editor", turma_dest: aprovar ? selT.value : null })).then(function (d) {
              if (d.error) throw d.error;
              toast(aprovar ? "Pedido aprovado" : "Pedido recusado");
              renderSolicitacoes();
            }).catch(function (e) {
              ok.disabled = no.disabled = false;
              toast(erroMsg(e), true);
            });
          }
          ok.addEventListener("click", function () { decidir(true); });
          no.addEventListener("click", function () { decidir(false); });
          btns.appendChild(ok); btns.appendChild(no);
          acoes.appendChild(labT); acoes.appendChild(btns);
          card.appendChild(acoes);
        }
        lista.appendChild(card);
      });
    }).catch(function (e) { erroAba(body, e, renderSolicitacoes); });
  }

  var pendentes = 0;
  function atualizarBadge(n) {
    if (typeof n === "number") pendentes = n;
    var b = document.querySelector('#tabs button[data-tab="solicitacoes"]');
    if (b) b.textContent = "Pedidos" + (pendentes ? " (" + pendentes + ")" : "");
  }

  /* ---------- aba Membros (master) ---------- */
  function renderMembros() {
    var body = $("#tab-body");
    body.textContent = "";
    body.appendChild(el("p", "muted small", "Quem pode editar esta turma. A pessoa precisa pedir acesso na página de cadastro antes de ser adicionada. Cada turma pode ter até 2 representantes, com o mesmo poder de edição."));

    var f = el("form", "adm-card row-form novo");
    var lab = el("label"); lab.appendChild(el("span", "", "E-mail da pessoa"));
    var em = el("input"); em.type = "email"; em.placeholder = "aluno@cesar.school"; em.required = true; em.autocomplete = "off"; em.inputMode = "email"; em.spellcheck = false; lab.appendChild(em);
    var b = el("button", "btn btn-primary", "Adicionar"); b.type = "submit";
    f.appendChild(lab); f.appendChild(b);
    body.appendChild(f);

    var lista = el("div", "rows"); lista.style.marginTop = "12px";
    body.appendChild(lista);

    function carregar() {
      lista.textContent = "";
      lista.appendChild(skeletons(2));
      sb.from("membros").select("user_id,papel").eq("turma_id", st.turma.id).then(function (r) {
        if (r.error) throw r.error;
        if (!r.data.length) { lista.textContent = ""; return lista.appendChild(estadoVazio("Ninguém com acesso ainda.")); }
        return sb.from("perfis").select("id,email").in("id", r.data.map(function (m) { return m.user_id; })).then(function (p) {
          if (p.error) throw p.error;
          lista.textContent = "";
          var mapa = {};
          (p.data || []).forEach(function (x) { mapa[x.id] = x.email; });
          r.data.forEach(function (m) {
            var row = el("div", "adm-card row-form");
            var nome = mapa[m.user_id] || m.user_id;
            row.appendChild(el("span", "", nome));
            row.appendChild(el("span", "tag", "representante"));
            var del = el("button", "btn btn-danger", "Remover"); del.type = "button";
            del.setAttribute("aria-label", "Remover " + nome);
            del.addEventListener("click", function () {
              cdConfirm({ titulo: "Tirar o acesso de " + nome + "?", texto: "A pessoa deixa de poder editar esta turma. Você pode adicioná-la de novo depois.", okLabel: "Tirar o acesso", perigo: true }).then(function (c) {
                if (!c) return;
                comBotao(del, function () {
                  return sb.from("membros").delete().eq("turma_id", st.turma.id).eq("user_id", m.user_id).then(function (d) {
                    if (d.error) throw d.error;
                    toast("Membro removido"); carregar();
                  });
                });
              });
            });
            row.appendChild(del);
            lista.appendChild(row);
          });
        });
      }).catch(function (e) { erroAba(lista, e, carregar); });
    }

    f.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var email = em.value.trim().toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(email)) { em.focus(); return toast("Esse e-mail parece errado. Confira se tem @ e o domínio.", true); }
      comBotao(b, function () {
        return sb.from("perfis").select("id").eq("email", email).maybeSingle().then(function (r) {
          if (r.error) throw r.error;
          if (!r.data) return toast("Não achamos esse e-mail. A pessoa precisa fazer o cadastro primeiro.", true);
          return sb.from("membros").upsert({ turma_id: st.turma.id, user_id: r.data.id, papel: "editor" }).then(function (u) {
            if (u.error) throw u.error;
            toast("Membro adicionado"); em.value = ""; carregar();
          });
        });
      });
    });
    carregar();
  }

  /* ---------- aba Histórico ---------- */
  function renderHistorico() {
    var body = $("#tab-body");
    body.textContent = "";
    var ROT = { avaliacoes: "Prova", aulas: "Aula", monitorias: "Monitoria", links: "Link", disciplinas: "Disciplina", membros: "Membro", turmas: "Turma", solicitacoes: "Pedido", cursos: "Curso", perfis: "Perfil" };
    var ACAO = { INSERT: "adicionou", UPDATE: "alterou", DELETE: "excluiu" };
    var DESFAZIVEL = ["avaliacoes", "aulas", "monitorias", "links", "disciplinas", "membros", "turmas"];
    function quando(iso) { return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }); }

    body.appendChild(el("p", "muted small", "As últimas 60 alterações desta turma." + (st.isMaster ? " Como master, você pode desfazer uma alteração ou voltar a turma para um momento anterior." : " Somente leitura.")));

    var box = el("div", "adm-card hist");
    body.appendChild(box);
    box.appendChild(skeletons(2));

    // quem fez: só o master consegue ler os e-mails (perfis)
    var perfis = st.isMaster
      ? Promise.resolve(sb.from("perfis").select("id,email")).then(function (p) { var m = {}; (p.data || []).forEach(function (x) { m[x.id] = x.email; }); return m; }).catch(function () { return {}; })
      : Promise.resolve({});

    Promise.all([
      sb.from("historico").select("*").eq("turma_id", st.turma.id).order("em", { ascending: false }).limit(60),
      perfis,
    ]).then(function (res) {
      var r = res[0], quem = res[1];
      if (r.error) throw r.error;
      box.textContent = "";

      if (st.isMaster) box.appendChild(painelRestaurar());
      if (!r.data.length) return box.appendChild(estadoVazio("Nenhuma alteração registrada ainda."));

      r.data.forEach(function (h) {
        var d = h.depois || h.antes || {};
        var resumo = d.tipo || d.nome || d.rotulo || d.sala || d.dia || d.semestre || "";
        var item = el("div", "hist-item");
        item.appendChild(el("time", "", quando(h.em)));
        item.appendChild(el("span", "tag " + h.acao, ACAO[h.acao] || h.acao));
        item.appendChild(el("strong", "", ROT[h.tabela] || h.tabela));
        item.appendChild(el("span", "muted", String(resumo)));
        if (h.operacao) item.appendChild(el("span", "tag aviso", h.operacao === "virar_semestre" ? "virada de semestre" : h.operacao === "restaurar" ? "restauração" : "desfazer"));
        if (st.isMaster && h.user_id && quem[h.user_id]) item.appendChild(el("span", "muted small", "por " + quem[h.user_id]));
        if (st.isMaster && DESFAZIVEL.indexOf(h.tabela) >= 0 && !(h.tabela === "turmas" && h.acao !== "UPDATE")) {
          var b = el("button", "btn", "Desfazer"); b.type = "button";
          b.setAttribute("aria-label", "Desfazer: " + (ACAO[h.acao] || h.acao) + " " + (ROT[h.tabela] || h.tabela) + " " + resumo + " em " + quando(h.em));
          b.addEventListener("click", function () {
            var inverso = h.acao === "INSERT" ? "remover o que foi adicionado" : h.acao === "DELETE" ? "trazer de volta o que foi excluído" : "voltar os valores de antes da alteração";
            cdConfirm({
              titulo: "Desfazer esta alteração?",
              texto: (ROT[h.tabela] || h.tabela) + " " + resumo + ", " + quando(h.em) + ". Vamos " + inverso + ".",
              nota: "O próprio desfazer fica registrado e também pode ser desfeito.", okLabel: "Desfazer", perigo: true,
            }).then(function (c) {
              if (!c) return;
              comBotao(b, function () {
                return sb.rpc("desfazer_historico", { h: h.id }).then(function (x) {
                  if (x.error) throw x.error;
                  toast("Alteração desfeita");
                  return refrescarTurma().then(renderHistorico);
                });
              });
            });
          });
          item.appendChild(b);
        }
        box.appendChild(item);
      });
    }).catch(function (e) { erroAba(body, e, renderHistorico); });

    // master: voltar a turma inteira para antes de um momento
    function painelRestaurar() {
      var p = el("form", "row-form");
      p.style.marginBottom = "12px";
      var lab = el("label"); lab.appendChild(el("span", "", "Voltar a turma para antes de"));
      var inp = el("input"); inp.type = "datetime-local"; inp.required = true; lab.appendChild(inp);
      var btn = el("button", "btn btn-danger", "Voltar tudo para antes disso"); btn.type = "submit";
      p.appendChild(lab); p.appendChild(btn);
      p.addEventListener("submit", function (ev) {
        ev.preventDefault();
        if (!inp.value) { inp.focus(); return toast("Falta preencher: data e hora", true); }
        var ate = new Date(inp.value); // horário local do navegador
        comBotao(btn, function () {
          return sb.from("historico").select("tabela,acao").eq("turma_id", st.turma.id).gte("em", ate.toISOString()).in("tabela", DESFAZIVEL).limit(2000).then(function (r) {
            if (r.error) throw r.error;
            if (!r.data.length) return toast("Nenhuma alteração depois desse momento.", true);
            var cont = {};
            r.data.forEach(function (h) { var k = (ROT[h.tabela] || h.tabela) + " (" + (ACAO[h.acao] || h.acao) + ")"; cont[k] = (cont[k] || 0) + 1; });
            var itens = Object.keys(cont).map(function (k) { return k + ": " + cont[k]; });
            return cdConfirm({
              titulo: "Voltar toda a turma para antes de " + quando(ate.toISOString()) + "?",
              texto: "Serão revertidas " + r.data.length + " alteração(ões):", itens: itens,
              nota: "Tudo acontece de uma vez (ou nada). A restauração fica registrada e também pode ser desfeita.", okLabel: "Voltar a turma", perigo: true,
            }).then(function (c) {
              if (!c) return;
              return sb.rpc("restaurar_turma", { t: st.turma.id, ate: ate.toISOString() }).then(function (x) {
                if (x.error) throw x.error;
                toast("Turma restaurada");
                return refrescarTurma().then(renderHistorico);
              });
            });
          });
        });
      });
      return p;
    }
  }

  function refrescarTurma() { return refrescarTudo(); }

  /* ---------- ciclo do semestre (backup, férias, novo período, limpeza) ---------- */
  function fmtDataHora(iso) { return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); }
  function proximoSem(s) {
    var m = /^(\d{4})\.([12])$/.exec(s || "");
    if (!m) return s || "";
    return m[2] === "1" ? m[1] + ".2" : (Number(m[1]) + 1) + ".1";
  }
  function estadoTags(t) {
    var a = [];
    if (!t.ativa) a.push(["Oculta", ""]);
    a.push(t.modo_ferias ? ["Modo férias", "aviso"] : ["Ativa", "st-aprovado"]);
    if (t.limpeza_agendada_em) a.push(["Limpeza agendada em " + fmtDataHora(t.limpeza_agendada_em), "st-pendente"]);
    return a;
  }
  function tagsEl(t) {
    var box = el("span", "cd-tags");
    estadoTags(t).forEach(function (x) { box.appendChild(el("span", "tag " + x[1], x[0])); });
    return box;
  }

  // banner fixo no topo do painel, com contagem regressiva
  var bannerTimer;
  function atualizarBanner() {
    var b = $("#banner-ciclo"), t = st.turma;
    clearInterval(bannerTimer);
    if (!t || !t.limpeza_agendada_em) { b.classList.add("hidden"); return; }
    function pintar() {
      var ms = new Date(t.limpeza_agendada_em).getTime() - Date.now(), txt;
      if (ms <= 0) txt = "A limpeza dos dados desta turma está para acontecer a qualquer momento. Baixe seu backup agora.";
      else {
        var min = Math.floor(ms / 60000), h = Math.floor(min / 60);
        txt = "Os dados desta turma serão limpos em " + h + "h " + String(min % 60).padStart(2, "0") + "min. Baixe seu backup.";
      }
      $("#banner-txt").textContent = txt;
    }
    pintar();
    bannerTimer = setInterval(pintar, 30000);
    b.classList.remove("hidden");
  }

  function baixarBackup() {
    var t = st.turma, id = t.id;
    function q(tab) { return sb.from(tab).select("*").eq("turma_id", id); }
    return Promise.all([q("disciplinas"), q("aulas"), q("avaliacoes"), q("monitorias"), q("links"), q("membros"),
      sb.from("turmas").select("*").eq("id", id).maybeSingle()]).then(function (r) {
      r.forEach(function (x) { if (x.error) throw x.error; });
      var agora = new Date();
      var dados = {
        formato: "centraldesk-backup", versao: 1, gerado_em: agora.toISOString(),
        turma: r[6].data || t,
        disciplinas: r[0].data, aulas: r[1].data, avaliacoes: r[2].data, monitorias: r[3].data, links: r[4].data, membros: r[5].data,
      };
      var blob = new Blob([JSON.stringify(dados, null, 2)], { type: "application/json" });
      var a = document.createElement("a");
      var p = function (n) { return String(n).padStart(2, "0"); };
      a.href = URL.createObjectURL(blob);
      a.download = "centraldesk-" + t.slug + "-" + agora.getFullYear() + p(agora.getMonth() + 1) + p(agora.getDate()) + "-" + p(agora.getHours()) + p(agora.getMinutes()) + ".json";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
      toast("Backup baixado");
    });
  }

  function restaurarArquivo(file) {
    if (file.size > 5 * 1024 * 1024) return toast("Arquivo grande demais para ser um backup do CentralDesk.", true);
    return file.text().then(function (txt) {
      var d;
      try { d = JSON.parse(txt); } catch (e) { return toast("Esse arquivo não é um backup válido.", true); }
      var listas = ["disciplinas", "aulas", "avaliacoes", "monitorias", "links"];
      if (!d || d.formato !== "centraldesk-backup" || d.versao !== 1 || !listas.every(function (k) { return Array.isArray(d[k]); })) {
        return toast("Esse arquivo não é um backup válido do CentralDesk (ou é de uma versão diferente).", true);
      }
      if (!d.turma || d.turma.slug !== st.turma.slug) return toast("Esse backup é de outra turma. Selecione a turma certa no topo.", true);
      var itens = [d.disciplinas.length + " disciplina(s)", d.aulas.length + " aula(s) da grade", d.avaliacoes.length + " prova(s)", d.monitorias.length + " monitoria(s)", d.links.length + " link(s)"];
      return cdConfirm({
        titulo: "Restaurar " + st.turma.nome + " com este backup?",
        texto: "Backup de " + fmtDataHora(d.gerado_em) + ". O que existe hoje nessas áreas será substituído por:", itens: itens,
        nota: "Um backup automático do estado atual fica guardado por 30 dias. Dados da turma e membros não mudam.", okLabel: "Restaurar", perigo: true,
      }).then(function (c) {
        if (!c) return;
        return sb.rpc("restaurar_backup", { t: st.turma.id, dados: d }).then(function (x) {
          if (x.error) throw x.error;
          toast("Backup restaurado");
          return refrescarTudo().then(renderCiclo);
        });
      });
    });
  }

  // janela de confirmação (dialog nativo: foco preso, Esc fecha)
  function abrirDialog(montar) {
    var dlg = el("dialog", "cd-dialog");
    dlg.setAttribute("aria-labelledby", "dlg-titulo");
    var box = el("div", "cd-dialog-body");
    dlg.appendChild(box);
    document.body.appendChild(dlg);
    dlg.addEventListener("close", function () { dlg.remove(); });
    montar(box, function () { dlg.close(); });
    dlg.showModal();
    return dlg;
  }

  // "Limpar agora": passo 1 (o que será apagado + backup) e passo 2 (digitar o endereço da turma)
  function limparAgora() {
    var t = st.turma;
    function cont(tab) { return sb.from(tab).select("id", { count: "exact", head: true }).eq("turma_id", t.id); }
    return Promise.all([cont("avaliacoes"), cont("monitorias"), cont("aulas"), cont("disciplinas")]).then(function (c) {
      c.forEach(function (x) { if (x.error) throw x.error; });
      var n = c.map(function (x) { return x.count || 0; });
      abrirDialog(function (box, fechar) {
        function passo1() {
          box.textContent = "";
          box.appendChild(el("h2", "", "Limpar os dados de " + t.nome + "?")).id = "dlg-titulo";
          box.appendChild(el("p", "", "Vai ser apagado, e não dá para fazer isso por conta própria depois:"));
          var ul = el("ul");
          ["" + n[0] + " prova(s)", "" + n[1] + " monitoria(s)", "" + n[2] + " aula(s) da grade", "" + n[3] + " disciplina(s)"].forEach(function (x) { ul.appendChild(el("li", "", x)); });
          box.appendChild(ul);
          box.appendChild(el("p", "muted small", "Fica como está: dados da turma, membros e links. Um backup automático também é guardado por 30 dias."));
          var acoes = el("div", "adm-actions");
          var bk = el("button", "btn btn-primary", "Baixar backup antes"); bk.type = "button";
          bk.addEventListener("click", function () { comBotao(bk, baixarBackup); });
          var go = el("button", "btn btn-danger", "Continuar"); go.type = "button";
          go.addEventListener("click", passo2);
          var no = el("button", "btn", "Cancelar"); no.type = "button";
          no.addEventListener("click", fechar);
          acoes.appendChild(bk); acoes.appendChild(go); acoes.appendChild(no);
          box.appendChild(acoes);
        }
        function passo2() {
          box.textContent = "";
          box.appendChild(el("h2", "", "Confirme para apagar")).id = "dlg-titulo";
          var p = el("p", "");
          p.appendChild(document.createTextNode("Digite o endereço da turma, "));
          p.appendChild(el("strong", "", t.slug));
          p.appendChild(document.createTextNode(", para liberar o botão."));
          box.appendChild(p);
          var inp = el("input"); inp.type = "text"; inp.autocomplete = "off"; inp.spellcheck = false; inp.setAttribute("aria-label", "Endereço da turma");
          box.appendChild(inp);
          var acoes = el("div", "adm-actions");
          var ok = el("button", "btn btn-danger", "Apagar definitivamente"); ok.type = "button"; ok.disabled = true;
          var vo = el("button", "btn", "Voltar"); vo.type = "button";
          vo.addEventListener("click", passo1);
          inp.addEventListener("input", function () { ok.disabled = inp.value.trim().toLowerCase() !== t.slug.toLowerCase(); });
          ok.addEventListener("click", function () {
            comBotao(ok, function () {
              return sb.rpc("limpar_turma_agora", { t: t.id }).then(function (x) {
                if (x.error) throw x.error;
                fechar();
                toast("Dados da turma apagados");
                return refrescarTudo().then(function () { renderTabs(); renderAba(); });
              });
            });
          });
          acoes.appendChild(ok); acoes.appendChild(vo);
          box.appendChild(acoes);
          inp.focus();
        }
        passo1();
      });
    });
  }

  function cartao(titulo, texto) {
    var c = el("section", "adm-card cd-sec");
    c.appendChild(el("h2", "", titulo));
    if (texto) c.appendChild(el("p", "muted small", texto));
    return c;
  }
  function botao(txt, cls, fn) {
    var b = el("button", "btn " + (cls || ""), txt); b.type = "button";
    b.addEventListener("click", function () { comBotao(b, fn); });
    return b;
  }

  function renderCiclo() {
    var body = $("#tab-body"), t = st.turma;
    body.textContent = "";
    var voltar = function () { return refrescarTudo().then(renderCiclo); };

    var c1 = cartao("Estado da turma");
    c1.appendChild(tagsEl(t));
    c1.appendChild(el("p", "muted small", "Semestre atual: " + t.semestre + ". " + (t.modo_ferias ? "O site mostra a turma em modo férias." : "O site mostra a turma normalmente.")));
    body.appendChild(c1);

    var c2 = cartao("Backup", "Um arquivo com disciplinas, grade, provas, monitorias, links, membros e dados da turma. Guarde em um lugar seguro.");
    var linha2 = el("div", "adm-actions");
    linha2.appendChild(botao("Baixar backup", "btn-primary", baixarBackup));
    if (st.isMaster) {
      var inpF = el("input"); inpF.type = "file"; inpF.accept = "application/json,.json"; inpF.className = "hidden"; inpF.id = "inp-backup";
      inpF.addEventListener("change", function () {
        var f = inpF.files[0]; inpF.value = "";
        if (f) restaurarArquivo(f).catch(function (e) { toast(erroMsg(e), true); });
      });
      var rb = el("button", "btn", "Restaurar de arquivo"); rb.type = "button";
      rb.addEventListener("click", function () { inpF.click(); });
      linha2.appendChild(rb); linha2.appendChild(inpF);
    }
    c2.appendChild(linha2);
    body.appendChild(c2);

    var c3 = cartao("Modo férias", "Em modo férias o site avisa que a turma está de férias. Se a sua turma ainda tem aula, saia do modo férias. Você pode voltar a ele quando quiser.");
    c3.appendChild(botao(t.modo_ferias ? "Minha turma ainda tem aula · sair do modo férias" : "Colocar a turma em modo férias", "", function () {
      return sb.from("turmas").update({ modo_ferias: !t.modo_ferias }).eq("id", t.id).then(function (r) {
        if (r.error) throw r.error;
        toast(t.modo_ferias ? "Modo férias desligado" : "Modo férias ligado");
        return voltar();
      });
    }));
    body.appendChild(c3);

    if (t.limpeza_agendada_em) {
      var c4 = cartao("Limpar agora", "O novo período foi iniciado. Você pode limpar os dados desta turma agora, em vez de esperar o prazo. Baixe o backup antes. Sem novo período iniciado ninguém consegue limpar.");
      c4.appendChild(botao("Limpar agora…", "btn-danger", limparAgora));
      body.appendChild(c4);
    }

    if (!st.isMaster) return;

    var c5 = cartao("Controle do master", "Virar o semestre coloca a turma em modo férias e não apaga nada. Iniciar o novo período agenda a limpeza para daqui a 48 horas e avisa os representantes no painel.");
    var g = el("div", "adm-actions cd-wrap");
    g.appendChild(botao("Virar semestre desta turma", "", function () {
      return cdForm({
        titulo: "Virar semestre de " + t.nome,
        texto: "Nada é apagado; a turma entra em modo férias.",
        okLabel: "Virar semestre",
        campos: [{ id: "novo", label: "Novo semestre", valor: proximoSem(t.semestre), dica: "Semestre atual: " + t.semestre + ". Formato 2027.1.", obrigatorio: true,
                   validar: function (v) { return /^\d{4}\.[12]$/.test(v) ? "" : "Use o formato 2027.1."; } }],
      }).then(function (v) {
        if (!v) return;
        return sb.rpc("virar_semestre", { t: t.id, novo: v.novo }).then(function (x) { if (x.error) throw x.error; toast("Semestre virado para " + v.novo); return voltar(); });
      });
    }));
    g.appendChild(botao("Virar semestre das turmas ativas", "", function () {
      var ativas = st.turmas.filter(function (x) { return x.ativa && !x.modo_ferias; });
      if (!ativas.length) return toast("Todas as turmas ativas já estão em modo férias.", true);
      return cdConfirm({
        titulo: "Virar o semestre de " + ativas.length + " turma(s)?",
        texto: "Todas entram em modo férias e avançam para o próximo semestre:",
        itens: ativas.map(function (x) { return x.nome + ": " + x.semestre + " → " + proximoSem(x.semestre); }),
        nota: "Turmas que já estão em modo férias não avançam de novo. Nada é apagado.", okLabel: "Virar semestre",
      }).then(function (c) {
        if (!c) return;
        return sb.rpc("virar_semestre", { t: null, novo: null }).then(function (x) { if (x.error) throw x.error; toast("Semestre virado em " + ((x.data && x.data.turmas) || 0) + " turma(s)"); return voltar(); });
      });
    }));
    g.appendChild(botao("Iniciar novo período (esta turma)", "btn-danger", function () {
      if (t.limpeza_agendada_em) return toast("Esta turma já tem limpeza agendada.", true);
      return cdConfirm({
        titulo: "Iniciar o novo período de " + t.nome + "?",
        texto: "Em 48 horas serão apagados:", itens: ["Provas", "Monitorias", "Grade", "Disciplinas"],
        nota: "Links, membros e dados da turma ficam. Os representantes verão um alerta no painel e podem baixar o backup.", okLabel: "Iniciar novo período", perigo: true,
      }).then(function (c) {
        if (!c) return;
        return sb.rpc("iniciar_periodo", { t: t.id }).then(function (x) { if (x.error) throw x.error; toast("Limpeza agendada para daqui a 48 horas"); return voltar(); });
      });
    }));
    g.appendChild(botao("Iniciar novo período (todas)", "btn-danger", function () {
      var alvo = st.turmas.filter(function (x) { return x.ativa && !x.limpeza_agendada_em; });
      if (!alvo.length) return toast("Todas as turmas ativas já têm limpeza agendada.", true);
      return cdConfirm({
        titulo: "Iniciar o novo período em " + alvo.length + " turma(s)?",
        texto: "A limpeza de cada uma acontece em 48 horas, com backup automático antes. Turmas:", itens: alvo.map(function (x) { return x.nome; }),
        nota: "Os representantes verão um alerta no painel.", okLabel: "Iniciar novo período", perigo: true,
      }).then(function (c) {
        if (!c) return;
        return sb.rpc("iniciar_periodo", { t: null }).then(function (x) { if (x.error) throw x.error; toast("Limpeza agendada em " + x.data + " turma(s)"); return voltar(); });
      });
    }));
    if (t.limpeza_agendada_em) {
      g.appendChild(botao("Adiar limpeza", "", function () {
        function base() { return Math.max(Date.now(), new Date(t.limpeza_agendada_em).getTime()); }
        function horasDe(v) { return v.horas === "outro" ? Number(v.outro) : Number(v.horas); }
        return cdForm({
          titulo: "Adiar a limpeza de " + t.nome,
          texto: "Prazo atual: " + fmtDataHora(t.limpeza_agendada_em) + ". Escolha por quanto tempo adiar.",
          okLabel: "Adiar",
          campos: [
            { id: "horas", label: "Adiar por", tipo: "select", valor: "24", opcoes: [["12", "12 horas"], ["24", "24 horas"], ["48", "48 horas"], ["72", "72 horas"], ["outro", "Outro número de horas…"]] },
            { id: "outro", label: "Quantas horas?", tipo: "number", valor: "96", validar: function (v) { var n = Number(v); return n >= 1 && n <= 720 && Math.floor(n) === n ? "" : "Digite um número inteiro de 1 a 720."; } },
          ],
          aoMudar: function (v, api) {
            api.mostrar("outro", v.horas === "outro");
            var h = horasDe(v);
            api.nota(h > 0 ? "Novo prazo: " + fmtDataHora(new Date(base() + h * 3600000).toISOString()) : "");
          },
        }).then(function (v) {
          if (!v) return;
          var quando = new Date(base() + horasDe(v) * 3600000);
          return sb.rpc("agendar_limpeza", { t: t.id, quando: quando.toISOString() }).then(function (x) { if (x.error) throw x.error; toast("Limpeza adiada"); return voltar(); });
        });
      }));
      g.appendChild(botao("Cancelar agendamento", "", function () {
        return cdConfirm({ titulo: "Cancelar a limpeza de " + t.nome + "?", texto: "Os dados ficam como estão e o alerta some do painel dos representantes.", okLabel: "Cancelar limpeza", perigo: true }).then(function (c) {
          if (!c) return;
          return sb.rpc("agendar_limpeza", { t: t.id, quando: null }).then(function (x) { if (x.error) throw x.error; toast("Agendamento cancelado"); return voltar(); });
        });
      }));
    }
    c5.appendChild(g);
    body.appendChild(c5);

    var c6 = cartao("Todas as turmas");
    st.turmas.forEach(function (x) {
      var linha = el("div", "hist-item");
      linha.appendChild(el("strong", "", x.nome));
      linha.appendChild(el("span", "muted", x.semestre));
      linha.appendChild(tagsEl(x));
      c6.appendChild(linha);
    });
    body.appendChild(c6);
  }

  // recarrega todas as turmas (e seus estados) e as disciplinas da turma aberta
  function refrescarTudo() {
    var q = sb.from("turmas").select("*").order("criado_em");
    if (!st.isMaster) q = q.in("id", st.turmas.map(function (x) { return x.id; }));
    return Promise.resolve(q).then(function (r) {
      if (r.error) throw r.error;
      var id = st.turma.id;
      st.turmas = r.data;
      st.turma = st.turmas.filter(function (x) { return x.id === id; })[0] || st.turmas[0];
      preencherSeletor();
      atualizarBanner();
      return carregarDisciplinas();
    });
  }

  /* ---------- navegação ---------- */
  function renderTabs() {
    var nav = $("#tabs");
    nav.textContent = "";
    Object.keys(TABS).forEach(function (k) {
      if (TABS[k].master && !st.isMaster) return;
      var b = el("button", "", TABS[k].label);
      b.type = "button";
      b.id = "tab-" + k;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-controls", "tab-body");
      b.dataset.tab = k;
      var sel = k === st.tab;
      b.setAttribute("aria-selected", String(sel));
      b.tabIndex = sel ? 0 : -1; // padrão de abas: setas movem entre elas
      b.addEventListener("click", function () { st.tab = k; renderTabs(); $("#tab-" + k).focus(); renderAba(); });
      b.addEventListener("keydown", function (ev) {
        var abas = Array.prototype.slice.call(nav.querySelectorAll("[role=tab]"));
        var i = abas.indexOf(b), n = null;
        if (ev.key === "ArrowRight") n = abas[(i + 1) % abas.length];
        else if (ev.key === "ArrowLeft") n = abas[(i - 1 + abas.length) % abas.length];
        else if (ev.key === "Home") n = abas[0];
        else if (ev.key === "End") n = abas[abas.length - 1];
        if (n) { ev.preventDefault(); n.click(); }
      });
      nav.appendChild(b);
    });
    atualizarBadge();
    $("#tab-body").setAttribute("aria-labelledby", "tab-" + st.tab);
  }

  function renderAba() {
    var def = TABS[st.tab];
    if (st.tab === "turma") return renderTurma();
    if (st.tab === "ciclo") return renderCiclo();
    if (st.tab === "solicitacoes") return renderSolicitacoes();
    if (st.tab === "membros") return renderMembros();
    if (st.tab === "historico") return renderHistorico();
    renderCrud(def);
  }

  function carregarDisciplinas() {
    return sb.from("disciplinas").select("id,nome").eq("turma_id", st.turma.id).order("ordem").then(function (r) {
      if (r.error) throw r.error;
      st.disciplinas = r.data || [];
    });
  }

  function recarregarAba(refazerDisc) {
    (refazerDisc ? carregarDisciplinas() : Promise.resolve()).then(renderAba).catch(function (e) { toast(erroMsg(e), true); });
  }

  function selecionarTurma(id) {
    st.turma = st.turmas.filter(function (t) { return t.id === id; })[0];
    $("#lnk-site").href = "index.html?t=" + encodeURIComponent(st.turma.slug);
    atualizarBanner();
    $("#tab-body").textContent = "";
    $("#tab-body").appendChild(skeletons(3));
    carregarDisciplinas().then(function () { renderTabs(); renderAba(); }).catch(function (e) {
      renderTabs();
      erroAba($("#tab-body"), e, function () { selecionarTurma(id); });
    });
  }

  function preencherSeletor() {
    var s = $("#sel-turma");
    s.textContent = "";
    st.turmas.forEach(function (t) {
      var rotulo = t.nome + (t.ingresso ? " · entrada " + t.ingresso : "") + " · cursando " + t.semestre;
      s.appendChild(new Option(rotulo + (t.ativa ? "" : " (oculta)") + (t.modo_ferias ? " · férias" : ""), t.id));
    });
    if (st.turma) s.value = st.turma.id;
  }

  /* ---------- sessão ---------- */
  function entrarNoPainel(user) {
    st.user = user;
    $("#who").textContent = user.email;
    show("#view-login", false);
    show("#view-panel", true);

    show("#view-semacesso", false);
    $("#sem-erro").classList.add("hidden");
    $("#sem-titulo").textContent = "Sua conta ainda não tem acesso a nenhuma turma";
    $("#sem-master").classList.remove("hidden");
    var rt = $("#sem-retry"); if (rt) rt.remove();
    Promise.resolve(sb.from("cursos").select("*").order("ordem")).then(function (x) { st.cursos = x.data || []; }).catch(function (e) { console.error("[admin] cursos", e); });
    Promise.all([
      sb.from("perfis").select("is_master").eq("id", user.id).maybeSingle(),
      sb.from("membros").select("turma_id").eq("user_id", user.id),
    ]).then(function (res) {
      // erro de rede/permissão NÃO pode virar "sem acesso": falha em voz alta
      if (res[0].error) throw res[0].error;
      if (res[1].error) throw res[1].error;
      st.isMaster = !!(res[0].data && res[0].data.is_master);
      var ids = (res[1].data || []).map(function (m) { return m.turma_id; });
      var q = sb.from("turmas").select("*").order("criado_em");
      if (!st.isMaster) q = ids.length ? q.in("id", ids) : null;
      return q ? q : Promise.resolve({ data: [] });
    }).then(function (r) {
      if (r.error) throw r.error;
      st.turmas = r.data || [];
      var tem = st.turmas.length > 0;
      show("#view-semacesso", !tem);
      show("#view-turma", tem);
      $("#sel-turma").classList.toggle("hidden", !tem);
      $("#lnk-site").classList.toggle("hidden", !tem);
      if (!tem) {
        $("#sem-email").textContent = user.email;
        $("#sem-status").textContent = "Peça ao representante da sua turma para te adicionar com o e-mail ";
        $("#sem-status").appendChild(el("strong", "", user.email));
        $("#sem-status").appendChild(document.createTextNode("."));
        Promise.resolve(sb.from("solicitacoes").select("status,nome").eq("user_id", user.id).maybeSingle()).then(function (x) {
          if (x.error) throw x.error;
          var s = x.data && x.data.status;
          if (s === "pendente") $("#sem-status").textContent = "Seu pedido chegou e está esperando aprovação. Você não precisa enviar de novo.";
          else if (s === "recusado") $("#sem-status").textContent = "Seu pedido foi recusado. Fale com o representante da sua turma para entender o motivo.";
        }).catch(function (e) { console.error("[admin] solicitacoes", e); });
        // o e-mail vem do Auth; vai em textContent (sem HTML) e aspas simples são escapadas no SQL
        $("#sql-master").textContent = "update public.perfis set is_master = true\nwhere email = '" + String(user.email).replace(/'/g, "''") + "';";
        return;
      }
      preencherSeletor();
      selecionarTurma(st.turmas[0].id);
      if (st.isMaster) {
        // conta os pendentes direto no banco (não depende do limite da lista)
        Promise.resolve(sb.from("solicitacoes").select("id", { count: "exact", head: true }).eq("status", "pendente"))
          .then(function (x) { if (!x.error) atualizarBadge(x.count || 0); })
          .catch(function (e) { console.error("[admin] badge", e); });
      }
    }).catch(function (e) {
      console.error("[admin] entrar", e);
      show("#view-turma", false);
      show("#view-semacesso", true);
      $("#sem-titulo").textContent = "Não deu para abrir o painel agora";
      $("#sem-status").textContent = "Confira sua conexão e tente de novo.";
      $("#sem-master").classList.add("hidden");
      var err = $("#sem-erro");
      err.classList.remove("hidden");
      err.textContent = "";
      err.insertAdjacentHTML("afterbegin", ICO.erro);
      err.appendChild(document.createTextNode("Não conseguimos entrar agora. Tente de novo em instantes."));
      if (!$("#sem-retry")) {
        var b = el("button", "btn btn-primary", "Tentar de novo"); b.type = "button"; b.id = "sem-retry";
        b.addEventListener("click", function () { st.user = null; entrarNoPainel(user); });
        err.parentNode.insertBefore(b, $("#sem-master"));
      }
    });
  }

  /* ---------- login ---------- */
  function mostrarOffline(txt) {
    show("#view-login", true);
    show("#view-panel", false);
    $("#offline-txt").textContent = "";
    $("#offline-txt").insertAdjacentHTML("afterbegin", ICO.erro);
    $("#offline-txt").appendChild(document.createTextNode(txt));
    show("#login-offline", true);
    $("#form-login").classList.add("hidden");
  }

  function iniciar() {
    // 1) sem a biblioteca (CDN bloqueado/fora do ar) ou sem configuração: avisa em vez de tela em branco
    if (!window.supabase || !window.supabase.createClient) {
      mostrarOffline("Não foi possível conectar ao servidor. Verifique sua internet e recarregue a página. Se continuar, avise o representante.");
      return;
    }
    if (!S.url || !S.anonKey) {
      console.error("[admin] supabase-config.js sem url/anonKey.");
      mostrarOffline("O painel ainda não está configurado. Avise quem mantém o site.");
      $("#btn-retry").classList.add("hidden");
      return;
    }
    sb = window.supabase.createClient(S.url, S.anonKey);

    var bb = $("#banner-bkp");
    bb.addEventListener("click", function () { comBotao(bb, baixarBackup); });
    $("#sel-turma").addEventListener("change", function (e) { selecionarTurma(e.target.value); });
    $("#btn-sair").addEventListener("click", function () { Promise.resolve(sb.auth.signOut()).catch(function (e) { toast(erroMsg(e), true); }); });

    var msg = $("#login-msg");
    function aviso(tipo, texto) {
      msg.textContent = "";
      msg.className = "msg" + (tipo ? " msg-" + tipo : "");
      if (!texto) return;
      msg.insertAdjacentHTML("afterbegin", tipo === "error" ? ICO.erro : tipo === "ok" ? ICO.ok : "");
      msg.appendChild(document.createTextNode(texto));
    }

    $("#form-login").addEventListener("submit", function (e) {
      e.preventDefault();
      var email = $("#login-email").value.trim(), senha = $("#login-senha").value;
      if (!email || !senha) { aviso("error", "Digite e-mail e senha para entrar."); return; }
      var btn = $("#btn-entrar");
      aviso("info", "Entrando…");
      comBotao(btn, function () {
        return sb.auth.signInWithPassword({ email: email, password: senha }).then(function (r) {
          if (r.error) {
            console.error("[admin] login", r.error);
            var credencial = r.error.message === "Invalid login credentials" || r.error.status === 400;
            aviso("error", credencial ? "E-mail ou senha incorretos. Confira e tente de novo." : "Não conseguimos entrar agora. Tente de novo em instantes.");
          } else aviso("", "");
        });
      }).then(function () { /* erro de rede já virou toast; limpa o "Entrando…" */ if (msg.textContent === "Entrando…") aviso("error", "Não conseguimos entrar agora. Tente de novo em instantes."); });
    });
    $("#btn-esqueci").addEventListener("click", function () {
      var email = $("#login-email").value.trim();
      if (!email) { aviso("error", "Digite seu e-mail no campo acima para receber o link."); $("#login-email").focus(); return; }
      var btn = $("#btn-esqueci");
      comBotao(btn, function () {
        return sb.auth.resetPasswordForEmail(email, { redirectTo: location.href.split("?")[0].split("#")[0] }).then(function (r) {
          if (r.error) { console.error("[admin] reset", r.error); aviso("error", "Não conseguimos entrar agora. Tente de novo em instantes."); }
          else aviso("ok", "Enviamos um link para redefinir sua senha. Veja sua caixa de entrada e o spam.");
        });
      });
    });

    sb.auth.onAuthStateChange(function (ev, session) {
      if (session && session.user) {
        if (!st.user || st.user.id !== session.user.id) entrarNoPainel(session.user);
      } else {
        st.user = null;
        show("#view-panel", false);
        show("#view-login", true);
      }
    });
    Promise.resolve(sb.auth.getSession()).then(function (r) {
      if (!r.data.session) show("#view-login", true);
    }).catch(function (e) {
      console.error("[admin] getSession", e);
      mostrarOffline("Não foi possível conectar ao servidor. Verifique sua internet e recarregue a página. Se continuar, avise o representante.");
    });
  }

  $("#btn-retry").addEventListener("click", function () { location.reload(); });
  // tema: theme.js (compartilhado) já aplicou data-theme no <html> e liga [data-theme-toggle]
  iniciar();
})();

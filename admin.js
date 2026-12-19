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

  var st = {
    user: null,
    isMaster: false,
    turmas: [],
    cursos: [],
    cursosPromise: null,
    turma: null,
    disciplinas: [],
    tab: "avaliacoes",
    seq: 0, // contador de navegação: respostas atrasadas de outra tela são ignoradas
    cache: {},
    recuperando: false,
    expirando: false,
    avisoLogin: "",
  };

  // volta tudo ao estado de "ninguém logado" (usado no SIGNED_OUT)
  function zerarEstado() {
    st.user = null;
    st.isMaster = false;
    st.turmas = [];
    st.turma = null;
    st.disciplinas = [];
    st.tab = "avaliacoes";
    st.seq++;
    st.cache = {};
    st.expirando = false;
    pendentes = 0;
    clearInterval(bannerTimer);
    clearInterval(pendTimer);
  }

  function obsoleta(n) { return n !== st.seq; }

  /* ---------- utilidades ---------- */
  // duas regiões fixas: #toast (status, educado) e #toast-erro (alert, urgente)
  var toastTimers = {};
  function toast(msg, erro) {
    var tipo = erro ? "erro" : "ok";
    var t = $(erro ? "#toast-erro" : "#toast");
    var outro = $(erro ? "#toast" : "#toast-erro");
    outro.className = "adm-toast" + (erro ? "" : " erro");
    outro.textContent = "";
    t.textContent = msg;
    t.className = "adm-toast show" + (erro ? " erro" : "");
    clearTimeout(toastTimers.ok);
    clearTimeout(toastTimers.erro);
    toastTimers[tipo] = setTimeout(function () {
      t.className = "adm-toast" + (erro ? " erro" : "");
      t.textContent = "";
    }, erro ? 7000 : 3600);
  }

  // região fixa para avisos de leitor de tela ("N itens carregados")
  var anuncioTimer;
  function anunciar(texto) {
    var r = $("#anuncio");
    r.textContent = "";
    clearTimeout(anuncioTimer);
    anuncioTimer = setTimeout(function () { r.textContent = texto; }, 60);
  }
  function show(id, on) { $(id).classList.toggle("hidden", !on); }

  // sessão vencida: o Supabase devolve 401 ou "JWT expired"
  function ehSessaoExpirada(e) {
    return !!e && (e.status === 401 || /jwt|token is expired/i.test(e.message || ""));
  }
  function encerrarPorExpiracao() {
    if (st.expirando || !sb) return;
    st.expirando = true;
    st.avisoLogin = "Sua sessão expirou. Entre de novo.";
    Promise.resolve(sb.auth.signOut()).catch(function () {});
  }

  // mensagens escritas por nós no banco (migrações 04 e 05) podem aparecer como estão
  var FRASES_DO_BANCO = new RegExp(
    [
      "disciplina escolhida não pertence a esta turma",
      "Esse backup é de outra turma",
      "Sem limpeza agendada",
      "Alteração não encontrada",
      "Solicitação não encontrada",
      "Escolha a turma para aprovar",
      "Esta alteração já foi desfeita",
      "Não dá para desfazer alterações em",
      "Criar ou apagar turma não é desfeito por aqui",
      "Esta turma já tem 2 representantes",
      "Apenas o master",
      "Você não é representante",
      "Faça login",
      "Escolha uma data",
      "Semestre inválido",
      "Turma não encontrada",
      "Arquivo de backup",
      "Backup sem",
      "e-mail desta pessoa ainda não foi confirmado",
      "atingiu o limite de",
    ].join("|"),
    "i"
  );

  // detalhe técnico vai só para o console; a pessoa vê uma frase simples
  function erroMsg(e) {
    if (e) console.error("[admin]", e);
    if (!e) return "Algo deu errado. Tente de novo.";
    if (ehSessaoExpirada(e)) {
      encerrarPorExpiracao();
      return "Sua sessão expirou. Entre de novo.";
    }
    if (e.code === "23505") return "Já existe um item com esse nome ou endereço.";
    if (e.code === "23514") return "Algum campo tem valor inválido. Confira e tente de novo.";
    if (e.code === "42501") return "Você não tem permissão para isso.";
    if (e.code === "SEM_LINHA") return "Sem permissão ou item não encontrado.";
    if (FRASES_DO_BANCO.test(e.message || "")) return e.message;
    return "Algo deu errado. Tente de novo.";
  }
  // o PostgREST corta a resposta em max_rows (padrão 1000): busca em blocos até acabar.
  // montar() devolve uma consulta nova a cada chamada, com ordem estável.
  function buscarTudo(montar) {
    var TAMANHO = 1000;
    var juntos = [];
    function proximo(inicio) {
      return Promise.resolve(montar().range(inicio, inicio + TAMANHO - 1)).then(function (r) {
        if (r.error) throw r.error;
        var bloco = r.data || [];
        juntos = juntos.concat(bloco);
        if (bloco.length < TAMANHO) return { data: juntos, error: null };
        return proximo(inicio + TAMANHO);
      });
    }
    return proximo(0);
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
    if (ehSessaoExpirada(err)) encerrarPorExpiracao();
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
      if (o.extra) {
        box.appendChild(el("p", "cd-extra", o.extra.titulo));
        var ul2 = el("ul", "cd-lista");
        o.extra.itens.forEach(function (t) { ul2.appendChild(el("li", "", t)); });
        box.appendChild(ul2);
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

  // janela só de resultado (lista do que deu certo ou errado), com um botão "Fechar"
  function cdResultado(titulo, texto, itens) {
    return cdDialog(true, function (box, fechar, id, dlg) {
      dlgCabecalho(box, dlg, id, titulo, texto);
      if (itens && itens.length) {
        var ul = el("ul", "cd-lista");
        itens.forEach(function (t) { ul.appendChild(el("li", "", t)); });
        box.appendChild(ul);
      }
      var acoes = el("div", "cd-dlg-acoes");
      var ok = el("button", "btn btn-primary", "Fechar");
      ok.type = "button";
      ok.addEventListener("click", function () { fechar(true); });
      acoes.appendChild(ok);
      box.appendChild(acoes);
      ok.setAttribute("autofocus", "");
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
      label: "Provas", tabela: "avaliacoes", duplicavel: true, ordem: [["data", true]], vazio: { horario: "A confirmar" },
      campos: [
        { k: "data", l: "Data", t: "date" },
        { k: "disciplina_id", l: "Disciplina", t: "disc" },
        { k: "tipo", l: "Tipo", t: "text", ph: "AV2 · 2ª Unidade", lista: "dl-tipos" },
        { k: "horario", l: "Horário", t: "text" },
        { k: "sala", l: "Sala", t: "text", nulo: true },
      ],
    },
    aulas: {
      label: "Grade", tabela: "aulas", duplicavel: true, ordem: [["dia_semana", true], ["inicio", true]], vazio: { dia_semana: 1 },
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
      label: "Monitorias", tabela: "monitorias", duplicavel: true, ordem: [], vazio: { dia: "A confirmar", horario: "A definir" },
      campos: [
        { k: "disciplina_id", l: "Disciplina", t: "disc" },
        { k: "dia", l: "Dia", t: "diasem" },
        { k: "horario", l: "Horário", t: "hora" },
        { k: "sala", l: "Sala", t: "text", nulo: true },
      ],
    },
    links: {
      label: "Links", tabela: "links", duplicavel: true, ordenavel: true, ordem: [["ordem", true]], vazio: { tipo: "link", ordem: 0 },
      campos: [
        { k: "icone", l: "Ícone", t: "text", nulo: true, ph: "🎓" },
        { k: "rotulo", l: "Nome", t: "text" },
        { k: "url", l: "URL", t: "text", url: true, ph: "https://…" },
        { k: "tipo", l: "Tipo", t: "select", op: [["link", "Link"], ["pdf", "PDF"]] },
        { k: "ordem", l: "Ordem", t: "num" },
      ],
    },
    disciplinas: {
      label: "Disciplinas", tabela: "disciplinas", ordenavel: true, ordem: [["ordem", true]], vazio: { ordem: 0 }, aviso: "Excluir uma disciplina apaga também as aulas, provas e monitorias dela.",
      campos: [
        { k: "nome", l: "Nome", t: "text" },
        { k: "classroom_url", l: "Link do Classroom", t: "text", nulo: true, url: true, ph: "https://…" },
        { k: "ordem", l: "Ordem", t: "num" },
      ],
    },
    visao: { label: "Visão geral", especial: true, master: true },
    cursos: { label: "Cursos", especial: true, master: true },
    solicitacoes: { label: "Pedidos", especial: true, master: true },
    turma: { label: "Turma", especial: true },
    ciclo: { label: "Ciclo do semestre", curto: "Ciclo", especial: true },
    globais: { label: "Links globais", curto: "Globais", especial: true, master: true },
    confirmacoes: {
      label: "Confirmações do semestre",
      curto: "Confirmações",
      especial: true,
      master: true,
    },
    membros: { label: "Membros", especial: true, master: true },
    historico: { label: "Histórico", especial: true },
  };

  /* ---------- campos ---------- */
  var DIAS_TEXTO = ["A confirmar", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

  // "14:30", "14h30" ou "14h" viram 14:30 para o campo de hora; outro texto fica guardado em data-orig
  function horaParaInput(v) {
    var m = /^(\d{1,2})\s*[:h]\s*(\d{2})?/i.exec(String(v || "").trim());
    if (!m) return "";
    return String(m[1]).padStart(2, "0") + ":" + (m[2] || "00");
  }

  function criarInput(c, valor) {
    var i;
    if (c.t === "disc" || c.t === "dia" || c.t === "select" || c.t === "diasem") {
      i = el("select");
      var ops = c.t === "disc" ? st.disciplinas.map(function (d) { return [d.id, d.nome]; })
              : c.t === "dia" ? DIAS
              : c.t === "diasem" ? DIAS_TEXTO.map(function (d) { return [d, d]; })
              : c.op;
      if (c.t === "disc") i.appendChild(new Option("— escolha —", ""));
      ops.forEach(function (o) { i.appendChild(new Option(o[1], o[0])); });
      // valor antigo digitado à mão (ex.: "Qua e Sex") continua disponível
      if (c.t === "diasem" && valor && DIAS_TEXTO.indexOf(valor) < 0) i.appendChild(new Option(valor, valor));
      i.value = valor == null ? "" : String(valor);
    } else if (c.t === "bool") {
      i = el("input");
      i.type = "checkbox";
      i.checked = !!valor;
    } else if (c.t === "hora") {
      i = el("input");
      i.type = "time";
      var hora = horaParaInput(valor);
      i.value = hora;
      if (!hora && valor) i.dataset.orig = valor;
    } else {
      i = el("input");
      i.type = c.t === "num" ? "number" : c.t === "time" ? "time" : c.t === "date" ? "date" : "text";
      if (c.ph) i.placeholder = c.ph;
      if (c.lista) i.setAttribute("list", c.lista);
      i.value = valor == null ? "" : (c.t === "time" ? String(valor).slice(0, 5) : valor);
    }
    return i;
  }

  // preenche um campo existente (usado ao duplicar um item)
  function definirInput(c, i, valor) {
    if (c.t === "bool") i.checked = !!valor;
    else if (c.t === "hora") {
      i.value = horaParaInput(valor);
      if (!i.value && valor) i.dataset.orig = valor;
      else delete i.dataset.orig;
    } else if (c.t === "time") i.value = valor == null ? "" : String(valor).slice(0, 5);
    else i.value = valor == null ? "" : String(valor);
  }

  function lerInput(c, i) {
    if (c.t === "bool") return i.checked;
    if (c.t === "num")  return i.value === "" ? 0 : Number(i.value);
    if (c.t === "dia")  return Number(i.value);
    if (c.t === "hora") return i.value || i.dataset.orig || "A confirmar";
    var v = i.value.trim();
    return v === "" && c.nulo ? null : v;
  }

  /* ---------- ajudantes das abas de edição ---------- */
  var idSeq = 0;

  // <label> com texto, campo e espaço para a mensagem de erro daquele campo
  function montarCampo(c, inp) {
    var lab = el("label", c.t === "bool" ? "check" : "");
    if (c.t === "bool") {
      lab.appendChild(inp);
      lab.appendChild(document.createTextNode(c.l));
    } else {
      lab.appendChild(el("span", "", c.l));
      lab.appendChild(inp);
    }
    var er = el("small", "field-err");
    er.id = "err-" + ++idSeq;
    inp.setAttribute("aria-describedby", er.id);
    lab.appendChild(er);
    return { lab: lab, er: er };
  }

  function mostrarErroCampo(inp, er, texto) {
    er.textContent = texto || "";
    if (texto) inp.setAttribute("aria-invalid", "true");
    else inp.removeAttribute("aria-invalid");
  }

  function semestreNum(s) {
    var m = /^(\d{4})\.([12])$/.exec(s || "");
    return m ? Number(m[1]) * 10 + Number(m[2]) : 0;
  }

  // alterações não salvas em qualquer formulário da aba aberta
  function temAlteracao() {
    return !!document.querySelector("#tab-body .dirty");
  }

  function confirmarDescartar() {
    if (!temAlteracao()) return Promise.resolve(true);
    return cdConfirm({
      titulo: "Descartar alterações?",
      texto: "Você mudou campos e não salvou. Se continuar, essas mudanças se perdem.",
      okLabel: "Descartar",
      perigo: true,
    });
  }

  // Ctrl+S (ou Cmd+S) salva o formulário em que o cursor está
  function atalhoSalvar(form) {
    form.addEventListener("keydown", function (ev) {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        form.requestSubmit();
      }
    });
  }

  // cache por turma + aba, trocado só por dados atualizados no próprio painel
  function chaveCache(tabela) { return st.turma.id + ":" + tabela; }
  function lerCache(tabela) {
    var c = st.cache[chaveCache(tabela)];
    return c && Date.now() - c.em < 60000 ? c.dados : null;
  }
  function gravarCache(tabela, dados) {
    st.cache[chaveCache(tabela)] = { em: Date.now(), dados: dados };
  }
  function invalidarConteudo() {
    ["avaliacoes", "aulas", "monitorias", "links", "disciplinas"].forEach(function (t) {
      delete st.cache[chaveCache(t)];
    });
  }

  var ITEM = {
    avaliacoes: { nome: "prova", novo: "nova prova" },
    aulas: { nome: "aula", novo: "nova aula" },
    monitorias: { nome: "monitoria", novo: "nova monitoria" },
    links: { nome: "link", novo: "novo link" },
    links_globais: { nome: "link global", novo: "novo link global" },
    disciplinas: { nome: "disciplina", novo: "nova disciplina" },
  };

  function nomeDisciplina(id) {
    var d = st.disciplinas.filter(function (x) { return x.id === id; })[0];
    return d ? d.nome : "";
  }

  function contagemDisciplina(id) {
    function cont(tab) {
      return sb.from(tab).select("id", { count: "exact", head: true }).eq("disciplina_id", id);
    }
    return Promise.all([cont("aulas"), cont("avaliacoes"), cont("monitorias")]).then(function (r) {
      r.forEach(function (x) { if (x.error) throw x.error; });
      return r.map(function (x) { return x.count || 0; });
    });
  }

  /* ---------- aba genérica (CRUD) ---------- */
  function renderCrud(def) {
    var n = ++st.seq;
    var body = $("#tab-body");
    body.textContent = "";

    var head = el("div", "tab-head");
    head.appendChild(
      el("p", "muted small", def.aviso || "Edite os campos e clique em Salvar na linha que você mudou. Ctrl+S também salva.")
    );
    body.appendChild(head);

    // sugestões de tipo de prova
    if (def.tabela === "avaliacoes") {
      var dl = el("datalist");
      dl.id = "dl-tipos";
      ["AV1", "AV2", "AV3", "2ª chamada", "Projeto", "Prova final", "Entrega", "Seminário"].forEach(function (t) {
        dl.appendChild(new Option(t));
      });
      body.appendChild(dl);
    }

    var lista = el("div", "rows");
    body.appendChild(lista);
    var carga = skeletons(3);
    var regs = [];
    var aviso = null;
    var grupos = {};
    var linhas = {};
    var novoApi = null;
    var hojeTexto = dataIso(new Date());
    var hojeDia = new Date().getDay() || 7;

    // grade por dia (hoje aberto) e provas passadas recolhidas
    function definicaoDeGrupos() {
      if (def.tabela === "aulas") {
        return DIAS.map(function (d) { return { chave: d[0], rotulo: d[1], aberto: d[0] === hojeDia }; });
      }
      if (def.tabela === "avaliacoes") {
        return [{ chave: "f", plano: true }, { chave: "p", rotulo: "Provas passadas", aberto: false }];
      }
      return [{ chave: "t", plano: true }];
    }

    function chaveDoGrupo(reg) {
      if (def.tabela === "aulas") return Number(reg.dia_semana);
      if (def.tabela === "avaliacoes") return String(reg.data) < hojeTexto ? "p" : "f";
      return "t";
    }

    function montarGrupos() {
      grupos = {};
      definicaoDeGrupos().forEach(function (g) {
        var corpo = el("div", "rows");
        if (g.plano) {
          lista.appendChild(corpo);
          grupos[g.chave] = { corpo: corpo, g: g };
          return;
        }
        var det = el("details", "adm-grupo");
        det.open = !!g.aberto;
        var sum = el("summary", "");
        det.appendChild(sum);
        det.appendChild(corpo);
        lista.appendChild(det);
        grupos[g.chave] = { det: det, sum: sum, corpo: corpo, g: g };
      });
    }

    function atualizarContagens() {
      Object.keys(grupos).forEach(function (k) {
        var x = grupos[k];
        if (!x.sum) return;
        var qtd = x.corpo.querySelectorAll(":scope > form").length;
        x.sum.textContent = x.g.rotulo + " (" + qtd + ")";
      });
    }

    function colocarNoGrupo(reg, f) {
      var x = grupos[chaveDoGrupo(reg)];
      if (!x) return;
      if (x.corpo !== f.parentNode) x.corpo.appendChild(f);
      if (x.det) x.det.open = true;
      atualizarContagens();
    }

    function atualizarVazio() {
      if (aviso) { aviso.remove(); aviso = null; }
      if (!regs.length) {
        aviso = estadoVazio("Nada cadastrado ainda. Use o formulário acima para adicionar o primeiro item.");
        lista.appendChild(aviso);
      }
    }

    function atualizarSetas() {
      regs.forEach(function (r, i) {
        var l = linhas[r.id];
        if (!l || !l.sobe) return;
        l.sobe.disabled = i === 0;
        l.desce.disabled = i === regs.length - 1;
      });
    }

    // subir/descer: renumera 1..n e grava só o que mudou
    function mover(reg, delta) {
      var i = regs.indexOf(reg);
      var j = i + delta;
      if (j < 0 || j >= regs.length) return Promise.resolve();
      var tmp = regs[i];
      regs[i] = regs[j];
      regs[j] = tmp;
      var mudancas = [];
      regs.forEach(function (r, idx) { if (r.ordem !== idx + 1) mudancas.push({ reg: r, ordem: idx + 1 }); });
      return mudancas.reduce(function (p, m) {
        return p.then(function () {
          return sb.from(def.tabela).update({ ordem: m.ordem }).eq("id", m.reg.id).then(function (x) {
            if (x.error) throw x.error;
          });
        });
      }, Promise.resolve()).then(function () {
        mudancas.forEach(function (m) {
          m.reg.ordem = m.ordem;
          linhas[m.reg.id].definirOrdem(m.ordem);
        });
        regs.forEach(function (r) { grupos.t.corpo.appendChild(linhas[r.id].f); });
        atualizarSetas();
        var l = linhas[reg.id];
        (delta < 0 ? l.sobe : l.desce).focus();
        toast("Ordem atualizada");
      }).catch(function (e) {
        // pode ter gravado só parte: recarrega a lista do servidor e mostra o motivo
        invalidarConteudo();
        renderCrud(def);
        throw e;
      });
    }

    function linha(reg) {
      var novo = !reg;
      var f = el("form", "adm-card row-form" + (novo ? " novo" : ""));
      f.noValidate = true;
      var inputs = {};
      var erros = {};

      def.campos.forEach(function (c) {
        var valor = reg ? reg[c.k] : def.vazio[c.k] != null ? def.vazio[c.k] : null;
        var inp = criarInput(c, valor);
        inputs[c.k] = inp;
        var campo = montarCampo(c, inp);
        erros[c.k] = campo.er;
        if (c.k === "classroom_url") {
          var av = el("small", "hint");
          var atualiza = function () { av.textContent = classroomAviso(inp.value); };
          inp.addEventListener("input", atualiza);
          atualiza();
          campo.lab.insertBefore(av, campo.er);
        }
        inp.addEventListener("input", aoMudar);
        inp.addEventListener("change", aoMudar);
        f.appendChild(campo.lab);
      });

      function lerTudo() {
        var d = {};
        def.campos.forEach(function (c) { d[c.k] = lerInput(c, inputs[c.k]); });
        return d;
      }
      var inicial = JSON.stringify(lerTudo());

      var btns = el("div", "row-btns");
      var salvar = el("button", "btn btn-primary", novo ? "Adicionar" : "Salvar");
      salvar.type = "submit";
      salvar.disabled = true;
      btns.appendChild(salvar);
      var del = null;
      f.appendChild(btns);

      // rótulos com contexto para leitores de tela: "Data, prova Cálculo"
      function rotularCampos() {
        var d = lerTudo();
        var nome = d.disciplina_id ? nomeDisciplina(d.disciplina_id) : d.rotulo || d.nome || "";
        var ctx = novo ? ITEM[def.tabela].novo : ITEM[def.tabela].nome + (nome ? " " + nome : "");
        def.campos.forEach(function (c) {
          inputs[c.k].setAttribute("aria-label", c.l + ", " + ctx);
        });
        return ctx;
      }

      function aoMudar(ev) {
        var k = ev && ev.target
          ? Object.keys(inputs).filter(function (x) { return inputs[x] === ev.target; })[0]
          : null;
        if (k) mostrarErroCampo(inputs[k], erros[k], "");
        var sujo = JSON.stringify(lerTudo()) !== inicial;
        f.classList.toggle("dirty", sujo);
        salvar.disabled = !sujo;
        rotularCampos();
      }
      var contexto = rotularCampos();

      function validar(dados) {
        var e = {};
        def.campos.forEach(function (c) {
          var v = dados[c.k];
          var vazio = v === "" || v == null || (c.t === "dia" && !v);
          if (!c.nulo && c.t !== "bool" && c.t !== "num" && vazio) e[c.k] = "Preencha este campo.";
          else if (c.url && v && !urlOk(v, dados.tipo)) e[c.k] = "O link precisa começar com http:// ou https://";
        });
        if (def.tabela === "aulas" && !e.fim && dados.inicio && dados.fim && dados.fim <= dados.inicio) {
          e.fim = "O fim precisa ser depois do início.";
        }
        if (def.tabela === "avaliacoes" && !e.tipo && !e.data && !e.disciplina_id) {
          var repetida = regs.some(function (r) {
            return r !== reg && r.disciplina_id === dados.disciplina_id && r.data === dados.data &&
              String(r.tipo || "").trim().toLowerCase() === String(dados.tipo).toLowerCase();
          });
          if (repetida) e.tipo = "Já existe uma prova igual (mesma disciplina, data e tipo).";
        }
        return e;
      }

      if (novo) {
        // "Duplicar" em outra linha preenche este formulário
        novoApi = {
          preencher: function (dados) {
            var rascunho = f.classList.contains("dirty")
              ? cdConfirm({
                  titulo: "Substituir o que você começou a preencher?",
                  texto: "O formulário de novo item já tem dados. Duplicar vai trocá-los pelos desta linha.",
                  okLabel: "Substituir",
                })
              : Promise.resolve(true);
            return rascunho.then(function (ok) {
              if (!ok) return;
              def.campos.forEach(function (c) { definirInput(c, inputs[c.k], dados[c.k]); });
              aoMudar();
              var primeiro = f.querySelector("input, select");
              f.scrollIntoView({ block: "center", behavior: "smooth" });
              if (primeiro) primeiro.focus();
              toast("Cópia pronta no formulário de cima. Ajuste e clique em Adicionar.");
            });
          },
        };
      } else {
        if (def.duplicavel) {
          var dup = el("button", "btn", "Duplicar");
          dup.type = "button";
          dup.setAttribute("aria-label", "Duplicar " + contexto);
          dup.addEventListener("click", function () { if (novoApi) novoApi.preencher(reg); });
          btns.appendChild(dup);
        }
        if (def.ordenavel && !def.semSetas) {
          var sobe = el("button", "btn btn-icone", "↑");
          var desce = el("button", "btn btn-icone", "↓");
          sobe.type = desce.type = "button";
          sobe.setAttribute("aria-label", "Subir " + contexto);
          desce.setAttribute("aria-label", "Descer " + contexto);
          sobe.addEventListener("click", function () { comBotao(sobe, function () { return mover(reg, -1); }); });
          desce.addEventListener("click", function () { comBotao(desce, function () { return mover(reg, 1); }); });
          btns.appendChild(sobe);
          btns.appendChild(desce);
          linhas[reg.id] = { f: f, sobe: sobe, desce: desce };
        } else {
          linhas[reg.id] = { f: f };
        }
        linhas[reg.id].definirOrdem = function (v) {
          if (!inputs.ordem) return;
          inputs.ordem.value = v;
          var o = JSON.parse(inicial);
          o.ordem = v;
          inicial = JSON.stringify(o);
          aoMudar();
        };
        del = el("button", "btn btn-danger", "Excluir");
        del.type = "button";
        del.addEventListener("click", function () { excluir(); });
        btns.appendChild(del);
      }

      function excluir() {
        var contagem = def.tabela === "disciplinas" ? contagemDisciplina(reg.id) : Promise.resolve(null);
        comBotao(del, function () {
          return contagem.then(function (c) {
            var itens = null;
            var texto = "Essa ação não pode ser desfeita.";
            if (c) {
              texto += " Isso apaga também:";
              itens = [c[0] + " aula(s) da grade", c[1] + " prova(s)", c[2] + " monitoria(s)"];
            }
            return cdConfirm({
              titulo: def.tabela === "disciplinas" ? "Excluir a disciplina “" + reg.nome + "”?" : "Excluir este item?",
              texto: def.textoExcluir || texto,
              itens: itens,
              okLabel: "Excluir",
              perigo: true,
            });
          }).then(function (ok) {
            if (!ok) return;
            var apagar = sb.from(def.tabela).delete().eq("id", reg.id);
            // a regra de acesso pode apagar 0 linhas sem erro: nos globais isso não é sucesso
            if (def.global) apagar = apagar.select("id");
            return apagar.then(function (r) {
              if (r.error) throw r.error;
              if (def.global && !(r.data && r.data.length)) throw { code: "SEM_LINHA" };
              regs.splice(regs.indexOf(reg), 1);
              delete linhas[reg.id];
              f.remove();
              atualizarContagens();
              atualizarSetas();
              atualizarVazio();
              toast("Item excluído");
              if (def.aoMudar) def.aoMudar();
              if (def.tabela === "disciplinas") {
                invalidarConteudo();
                return carregarDisciplinas();
              }
            });
          });
        });
      }

      f.addEventListener("submit", function (ev) {
        ev.preventDefault();
        if (salvar.disabled) return;
        var dados = lerTudo();
        var e = validar(dados);
        var primeiro = null;
        def.campos.forEach(function (c) {
          mostrarErroCampo(inputs[c.k], erros[c.k], e[c.k]);
          if (e[c.k] && !primeiro) primeiro = inputs[c.k];
        });
        if (primeiro) { primeiro.focus(); return; }
        comBotao(salvar, function () {
          if (novo) {
            if (def.ordenavel && !dados.ordem) {
              dados.ordem = def.proximaOrdem ? def.proximaOrdem() : regs.length + 1;
            }
            var extra = def.global ? {} : { turma_id: st.turma.id };
            return sb.from(def.tabela).insert(Object.assign(extra, dados)).select().single()
              .then(function (r) {
                if (r.error) throw r.error;
                regs.push(r.data);
                var nova = linha(r.data);
                grupos[chaveDoGrupo(r.data)].corpo.appendChild(nova);
                colocarNoGrupo(r.data, nova);
                var limpa = linha(null);
                lista.replaceChild(limpa, f);
                atualizarSetas();
                atualizarVazio();
                var primeiroCampo = limpa.querySelector("input, select");
                if (primeiroCampo) primeiroCampo.focus();
                toast("Item adicionado");
                if (def.aoMudar) def.aoMudar();
                if (def.tabela === "disciplinas") {
                  invalidarConteudo();
                  return carregarDisciplinas();
                }
              });
          }
          var gravar = sb.from(def.tabela).update(dados).eq("id", reg.id);
          if (def.global) gravar = gravar.select("id");
          return gravar.then(function (r) {
            if (r.error) throw r.error;
            if (def.global && !(r.data && r.data.length)) throw { code: "SEM_LINHA" };
            Object.assign(reg, dados);
            inicial = JSON.stringify(lerTudo());
            f.classList.remove("dirty");
            colocarNoGrupo(reg, f);
            toast("Alterações salvas");
            if (def.aoMudar) def.aoMudar();
            if (def.tabela === "disciplinas") {
              invalidarConteudo();
              st.disciplinas.forEach(function (d) { if (d.id === reg.id) d.nome = dados.nome; });
            }
          });
        }).then(function () {
          if (novo) return;
          salvar.disabled = JSON.stringify(lerTudo()) === inicial;
        });
      });
      atalhoSalvar(f);
      return f;
    }

    function mostrar(dados) {
      regs = dados;
      lista.textContent = "";
      lista.appendChild(linha(null));
      montarGrupos();
      regs.forEach(function (reg) { grupos[chaveDoGrupo(reg)].corpo.appendChild(linha(reg)); });
      atualizarContagens();
      atualizarSetas();
      atualizarVazio();
    }

    var guardado = def.global ? null : lerCache(def.tabela);
    if (guardado) return mostrar(guardado);

    lista.appendChild(linha(null));
    lista.appendChild(carga);
    var q = sb.from(def.tabela).select("*");
    if (!def.global) q = q.eq("turma_id", st.turma.id);
    def.ordem.forEach(function (o) { q = q.order(o[0], { ascending: o[1] }); });
    q.then(function (r) {
      if (obsoleta(n)) return;
      if (r.error) throw r.error;
      if (!def.global) gravarCache(def.tabela, r.data);
      mostrar(r.data);
    }).catch(function (e) {
      if (obsoleta(n)) return;
      carga.remove();
      erroAba(lista, e, function () { renderCrud(def); });
    });
  }

  /* ---------- links: lista única (locais + globais) e aba Links globais ---------- */
  // sem a migração 06 as tabelas novas não existem: o painel segue só com os links locais
  var AVISO_MIGRACAO_06 = "Rode a migração 06 no Supabase para ativar os links globais.";

  function globaisIndisponiveis(erro) {
    return !!erro;
  }

  function ordenarAtalhos(itens) {
    return itens.sort(function (a, b) {
      if (a.ordem !== b.ordem) return a.ordem - b.ordem;
      if (a.origem !== b.origem) return a.origem === "local" ? -1 : 1;
      return String(a.rotulo).localeCompare(String(b.rotulo), "pt-BR");
    });
  }

  // locais da turma + globais vinculados; globais = null quando a migração 06 não foi rodada
  function carregarAtalhos(turmaId) {
    var locais = sb.from("links").select("id,rotulo,url,icone,tipo,ordem").eq("turma_id", turmaId);
    var globais = sb.from("turma_links_globais")
      .select("ordem, links_globais(id,rotulo,url,icone,tipo)").eq("turma_id", turmaId);
    return Promise.all([locais, globais]).then(function (r) {
      if (r[0].error) throw r[0].error;
      var itens = (r[0].data || []).map(function (l) {
        return { origem: "local", id: l.id, rotulo: l.rotulo, icone: l.icone, tipo: l.tipo, ordem: l.ordem };
      });
      if (globaisIndisponiveis(r[1].error)) {
        st.globaisAtivos = false;
        return { itens: ordenarAtalhos(itens), globais: false };
      }
      st.globaisAtivos = true;
      (r[1].data || []).forEach(function (v) {
        var g = v.links_globais;
        if (!g) return;
        itens.push({
          origem: "global", id: g.id, rotulo: g.rotulo, icone: g.icone, tipo: g.tipo, ordem: v.ordem,
        });
      });
      return { itens: ordenarAtalhos(itens), globais: true };
    });
  }

  function iconeCadeado() {
    var s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("fill", "none");
    s.setAttribute("stroke", "currentColor");
    s.setAttribute("stroke-width", "2");
    s.setAttribute("stroke-linecap", "round");
    s.setAttribute("stroke-linejoin", "round");
    s.setAttribute("aria-hidden", "true");
    s.setAttribute("class", "adm-cadeado");
    s.innerHTML = '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>';
    return s;
  }

  // painel "Ordem dos atalhos": setas movem qualquer item; a ordem vai pela RPC reordenar_links
  function montarOrdemAtalhos(caixa, turmaId, itensIniciais, aoReordenar) {
    var itens = itensIniciais;

    function salvar(depoisFoco) {
      var pacote = itens.map(function (i) { return { origem: i.origem, id: i.id }; });
      return Promise.resolve(sb.rpc("reordenar_links", { t: turmaId, itens: pacote })).then(function (r) {
        if (r.error) throw r.error;
        itens.forEach(function (i, idx) { i.ordem = idx; });
        invalidarConteudo();
        toast("Ordem dos atalhos salva");
        desenhar(depoisFoco);
        if (aoReordenar) aoReordenar();
      }).catch(function (e) {
        toast(erroMsg(e), true);
        return carregarAtalhos(turmaId).then(function (c) {
          itens = c.itens;
          desenhar();
        });
      });
    }

    function mover(i, delta) {
      var j = i + delta;
      if (j < 0 || j >= itens.length) return Promise.resolve();
      var tmp = itens[i];
      itens[i] = itens[j];
      itens[j] = tmp;
      return salvar({ indice: j, seta: delta < 0 ? "sobe" : "desce" });
    }

    function desenhar(foco) {
      caixa.textContent = "";
      caixa.appendChild(el("h2", "adm-ordem-titulo", "Ordem dos atalhos"));
      caixa.appendChild(el("p", "muted small",
        "É a ordem em que os atalhos aparecem para os alunos. Use as setas para mudar. " +
        "Os atalhos com cadeado são fixos da administração: só dá para mudar a posição deles."));
      var lista = el("ol", "adm-ordem");
      var botoes = {};
      itens.forEach(function (it, i) {
        var li = el("li", "adm-ordem-item" + (it.origem === "global" ? " fixo" : ""));
        li.appendChild(el("span", "adm-ordem-icone", it.icone || ""));
        var texto = el("span", "adm-ordem-texto");
        texto.appendChild(el("span", "adm-ordem-nome", it.rotulo));
        if (it.tipo === "pdf") texto.appendChild(el("span", "tag", "PDF"));
        if (it.origem === "global") {
          var fixo = el("span", "adm-ordem-fixo");
          fixo.title = "Só a administração altera";
          fixo.appendChild(iconeCadeado());
          fixo.appendChild(el("span", "", "Fixo (administração)"));
          texto.appendChild(fixo);
        }
        li.appendChild(texto);
        var sobe = el("button", "btn btn-icone", "↑");
        var desce = el("button", "btn btn-icone", "↓");
        sobe.type = desce.type = "button";
        sobe.setAttribute("aria-label", "Subir " + it.rotulo);
        desce.setAttribute("aria-label", "Descer " + it.rotulo);
        sobe.disabled = i === 0;
        desce.disabled = i === itens.length - 1;
        sobe.addEventListener("click", function () { comBotao(sobe, function () { return mover(i, -1); }); });
        desce.addEventListener("click", function () { comBotao(desce, function () { return mover(i, 1); }); });
        li.appendChild(sobe);
        li.appendChild(desce);
        botoes[i] = { sobe: sobe, desce: desce };
        lista.appendChild(li);
      });
      caixa.appendChild(lista);
      if (foco && botoes[foco.indice]) {
        var alvo = botoes[foco.indice][foco.seta];
        (alvo.disabled ? botoes[foco.indice][foco.seta === "sobe" ? "desce" : "sobe"] : alvo).focus();
      }
    }

    desenhar();
    return {
      atualizar: function (novos) { itens = novos; desenhar(); },
    };
  }

  function renderLinks() {
    var body = $("#tab-body");
    var n = st.seq;
    var turmaId = st.turma.id;
    body.textContent = "";
    body.appendChild(skeletons(3));
    carregarAtalhos(turmaId).then(function (c) {
      if (obsoleta(n)) return;
      var def = TABS.links;
      var painel = null;
      var nLista = n;
      if (c.globais) {
        // a ordem passa a ser do painel único: o formulário não tem setas nem campo de ordem
        def = Object.assign({}, TABS.links, {
          semSetas: true,
          campos: TABS.links.campos.filter(function (x) { return x.k !== "ordem"; }),
          proximaOrdem: function () { return c.itens.length; },
          aoMudar: function () {
            carregarAtalhos(turmaId).then(function (novo) {
              if (obsoleta(nLista) || !painel) return;
              c.itens = novo.itens;
              painel.atualizar(novo.itens);
            });
          },
        });
      }
      renderCrud(def);
      nLista = st.seq; // renderCrud abre uma nova rodada
      if (c.globais) {
        var caixa = el("section", "adm-card adm-ordem-card");
        caixa.setAttribute("aria-label", "Ordem dos atalhos");
        painel = montarOrdemAtalhos(caixa, turmaId, c.itens);
        body.insertBefore(caixa, body.firstChild);
      } else if (st.isMaster) {
        var nota = el("div", "adm-card");
        nota.appendChild(msgBox("warn", AVISO_MIGRACAO_06));
        body.insertBefore(nota, body.firstChild);
      }
    }).catch(function (e) {
      if (!obsoleta(n)) erroAba(body, e, renderLinks);
    });
  }

  // aba "Links globais" (só master): valem para todas as turmas
  function renderGlobais() {
    var body = $("#tab-body");
    var n = st.seq;
    body.textContent = "";
    body.appendChild(skeletons(2));
    Promise.resolve(sb.from("links_globais").select("id").limit(1)).then(function (r) {
      if (obsoleta(n)) return;
      if (r.error) {
        st.globaisAtivos = false;
        body.textContent = "";
        var caixa = el("div", "adm-card");
        caixa.appendChild(msgBox("warn", AVISO_MIGRACAO_06));
        body.appendChild(caixa);
        return;
      }
      renderCrud({
        label: "Links globais",
        tabela: "links_globais",
        global: true,
        ordem: [["criado_em", true]],
        vazio: { tipo: "pdf" },
        aviso: "Estes atalhos aparecem para todas as turmas. Cada turma escolhe a posição deles. " +
          "O endereço pode ser um link https (por exemplo, do Drive) ou um caminho assets/pdfs/… quando o tipo for PDF.",
        textoExcluir: "Este atalho vai sumir de todas as turmas. Essa ação não pode ser desfeita.",
        campos: [
          { k: "icone", l: "Ícone", t: "text", nulo: true, ph: "📖" },
          { k: "rotulo", l: "Nome", t: "text" },
          { k: "url", l: "Endereço", t: "text", url: true, ph: "https://… ou assets/pdfs/arquivo.pdf" },
          { k: "tipo", l: "Tipo", t: "select", op: [["pdf", "PDF"], ["link", "Link"]] },
        ],
        aoMudar: invalidarConteudo,
      });
    }).catch(function (e) {
      if (!obsoleta(n)) erroAba(body, e, renderGlobais);
    });
  }

  /* ---------- aba Turma ---------- */
  function renderTurma() {
    var body = $("#tab-body");
    body.textContent = "";
    var t = st.turma;
    var campos = [
      { k: "nome", l: "Nome da turma", t: "text" },
      { k: "semestre", l: "Semestre atual", t: "text" },
      { k: "curso_id", l: "Curso", t: "select", nulo: true,
        op: [["", "—"]].concat(st.cursos.map(function (c) { return [c.id, cursoLabel(c)]; })) },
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
    // só o master mexe nestes campos (o banco também bloqueia, ver migracao-04)
    var SO_MASTER = [
      "semestre", "curso_id", "ingresso", "letra", "github_url", "linkedin_url",
      "logo_dark", "logo_light", "modo_ferias", "ativa",
    ];

    var f = el("form", "adm-card row-form");
    f.noValidate = true;
    var inputs = {};
    var erros = {};
    campos.forEach(function (c) {
      var inp = criarInput(c, t[c.k]);
      inputs[c.k] = inp;
      var campo = montarCampo(c, inp);
      erros[c.k] = campo.er;
      if (!st.isMaster && SO_MASTER.indexOf(c.k) >= 0) {
        inp.disabled = true;
        campo.lab.classList.add("travado");
        campo.lab.appendChild(el("small", "selo-travado", "só o master altera"));
      }
      inp.addEventListener("input", aoMudar);
      inp.addEventListener("change", aoMudar);
      f.appendChild(campo.lab);
    });
    var slugLab = el("label");
    slugLab.appendChild(el("span", "", "Endereço (slug)"));
    var slugIn = el("input");
    slugIn.value = t.slug;
    slugIn.disabled = true;
    slugLab.appendChild(slugIn);
    f.appendChild(slugLab);
    var b = el("button", "btn btn-primary", "Salvar turma");
    b.type = "submit";
    b.disabled = true;
    f.appendChild(b);

    function lerTudo() {
      var d = {};
      campos.forEach(function (c) { d[c.k] = lerInput(c, inputs[c.k]); });
      return d;
    }
    var inicial = JSON.stringify(lerTudo());

    function aoMudar(ev) {
      campos.forEach(function (c) {
        if (inputs[c.k] === ev.target) mostrarErroCampo(inputs[c.k], erros[c.k], "");
      });
      var sujo = JSON.stringify(lerTudo()) !== inicial;
      f.classList.toggle("dirty", sujo);
      b.disabled = !sujo;
    }

    function validar(d) {
      var e = {};
      campos.forEach(function (c) {
        if (!(c.k in d)) return;
        var v = d[c.k];
        if (!c.nulo && c.t !== "bool" && !v) e[c.k] = "Preencha este campo.";
        else if (c.url && v && !urlOk(v)) e[c.k] = "O link precisa começar com http:// ou https://";
      });
      if (!e.semestre && d.semestre && !/^\d{4}\.[12]$/.test(d.semestre)) e.semestre = "Use o formato 2026.2.";
      if (d.ingresso && !/^\d{4}\.[12]$/.test(d.ingresso)) e.ingresso = "Use o formato 2026.1.";
      if (d.letra && !/^[A-Za-z]$/.test(d.letra)) e.letra = "Use uma letra só, como A.";
      return e;
    }

    f.addEventListener("submit", function (ev) {
      ev.preventDefault();
      if (b.disabled) return;
      var d = {};
      var todos = lerTudo();
      campos.forEach(function (c) {
        if (!st.isMaster && SO_MASTER.indexOf(c.k) >= 0) return;
        d[c.k] = todos[c.k];
      });
      if (d.letra) d.letra = d.letra.toUpperCase();
      var e = validar(d);
      var primeiro = null;
      campos.forEach(function (c) {
        if (!(c.k in d)) return;
        mostrarErroCampo(inputs[c.k], erros[c.k], e[c.k]);
        if (e[c.k] && !primeiro) primeiro = inputs[c.k];
      });
      if (primeiro) { primeiro.focus(); return; }

      // confirmações para mudanças que afetam o que os alunos veem
      var avisos = Promise.resolve(true);
      if (d.ativa === false && t.ativa) {
        avisos = cdConfirm({
          titulo: "Ocultar a turma do site?",
          texto: "Os alunos deixam de ver " + t.nome + " na lista de turmas. Você pode ativar de novo depois.",
          okLabel: "Ocultar turma",
          perigo: true,
        });
      }
      if (d.semestre && semestreNum(d.semestre) <= semestreNum(t.semestre) && d.semestre !== t.semestre) {
        avisos = avisos.then(function (ok) {
          if (!ok) return false;
          return cdConfirm({
            titulo: "O novo semestre não é maior que o atual",
            texto: "Você está trocando " + t.semestre + " por " + d.semestre + ". Salvar mesmo assim?",
            okLabel: "Salvar mesmo assim",
          });
        });
      }
      avisos.then(function (ok) {
        if (!ok) return;
        return comBotao(b, function () {
          return sb.from("turmas").update(d).eq("id", t.id).then(function (r) {
            if (r.error) throw r.error;
            Object.assign(st.turma, d);
            inicial = JSON.stringify(lerTudo());
            f.classList.remove("dirty");
            toast("Turma salva");
            preencherSeletor();
          });
        }).then(function () { b.disabled = JSON.stringify(lerTudo()) === inicial; });
      });
    });
    atalhoSalvar(f);
    body.appendChild(f);

    // link para compartilhar, QR e visão do aluno
    var cLink = cartao("Link da turma", "O endereço que os colegas usam para ver a turma.");
    var urlTurma = location.origin + location.pathname.replace(/[^/]*$/, "") + "index.html?t=" + encodeURIComponent(t.slug);
    cLink.appendChild(el("p", "small cd-url", urlTurma));
    var acLink = el("div", "adm-actions cd-wrap");
    acLink.appendChild(botao("Copiar link da turma", "btn-primary", function () {
      return navigator.clipboard.writeText(urlTurma).then(function () {
        toast("Link copiado");
      }, function () {
        toast("Não deu para copiar. Selecione o endereço acima e copie à mão.", true);
      });
    }));
    acLink.appendChild(botao("Mostrar QR code", "", function () {
      return cdDialog(false, function (box, fechar, id, dlg) {
        dlgCabecalho(box, dlg, id, "QR code de " + t.nome,
          "Aponte a câmera do celular para abrir a turma. A imagem é gerada por api.qrserver.com, como no site dos alunos.");
        var img = el("img", "cd-qr");
        img.alt = "QR code com o endereço da turma";
        img.width = 200;
        img.height = 200;
        img.referrerPolicy = "no-referrer";
        img.addEventListener("error", function () {
          var aviso = el("div", "cd-qr-falha");
          aviso.appendChild(msgBox("warn", "QR indisponível agora."));
          aviso.appendChild(el("p", "small cd-url", urlTurma));
          img.replaceWith(aviso);
        });
        img.src = "https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=" + encodeURIComponent(urlTurma);
        box.appendChild(img);
        var acoes = el("div", "cd-dlg-acoes");
        var ok = el("button", "btn btn-primary", "Fechar");
        ok.type = "button";
        ok.addEventListener("click", function () { fechar(true); });
        acoes.appendChild(ok);
        box.appendChild(acoes);
        ok.setAttribute("autofocus", "");
      });
    }));
    var ver = el("a", "btn", "Ver como o aluno vê ↗");
    ver.href = urlTurma;
    ver.target = "_blank";
    ver.rel = "noopener";
    acLink.appendChild(ver);
    cLink.appendChild(acLink);
    cLink.style.marginTop = "14px";
    body.appendChild(cLink);

    if (st.isMaster) {
      var novo = el("button", "btn", "+ Nova turma");
      novo.type = "button";
      novo.addEventListener("click", function () { comBotao(novo, criarTurma); });
      var wrap = el("div", "tab-head");
      wrap.style.marginTop = "14px";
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
  // slug que ainda não existe: acrescenta -2, -3… se preciso (confere no banco)
  function slugLivre(base) {
    return Promise.resolve(sb.from("turmas").select("slug").like("slug", base + "%")).then(function (r) {
      if (r.error) throw r.error;
      var usados = (r.data || []).map(function (x) { return x.slug; });
      if (usados.indexOf(base) < 0) return base;
      var i = 2;
      while (usados.indexOf(base + "-" + i) >= 0) i++;
      return base + "-" + i;
    });
  }

  function renderSolicitacoes() {
    var n = ++st.seq;
    var body = $("#tab-body");
    body.textContent = "";
    body.appendChild(el("p", "muted small",
      "Pedidos feitos na página de cadastro. Ao aprovar, a pessoa passa a poder editar a turma que você escolher."));

    var barra = el("form", "adm-card hist-filtros");
    barra.noValidate = true;
    var selStatus = el("select");
    [["", "Todos"], ["pendente", "Pendentes"], ["aprovado", "Aprovados"], ["recusado", "Recusados"]].forEach(function (o) {
      selStatus.appendChild(new Option(o[1], o[0]));
    });
    selStatus.value = "pendente";
    var labS = el("label");
    labS.appendChild(el("span", "", "Situação"));
    labS.appendChild(selStatus);
    var busca = el("input");
    busca.type = "search";
    busca.placeholder = "Nome ou e-mail";
    busca.autocomplete = "off";
    var labB = el("label");
    labB.appendChild(el("span", "", "Buscar"));
    labB.appendChild(busca);
    var lote = el("button", "btn btn-primary", "Aprovar selecionados");
    lote.type = "button";
    lote.disabled = true;
    var limparSel = el("button", "link-btn hidden", "Limpar seleção");
    limparSel.type = "button";
    var contagem = el("p", "small muted sol-contagem");
    barra.appendChild(labS);
    barra.appendChild(labB);
    var acoesBarra = el("div", "row-btns");
    acoesBarra.appendChild(lote);
    acoesBarra.appendChild(limparSel);
    barra.appendChild(acoesBarra);
    barra.appendChild(contagem);
    barra.addEventListener("submit", function (ev) { ev.preventDefault(); });
    body.appendChild(barra);

    var lista = el("div", "rows");
    body.appendChild(lista);
    lista.appendChild(skeletons(3));
    var rodape = el("div", "adm-actions");
    body.appendChild(rodape);

    var POR_PAGINA = 20;
    var mostrando = POR_PAGINA;
    var todos = [];
    var membrosPorTurma = {};   // turma_id -> [user_id]
    var quemDecidiu = {};       // user_id -> e-mail
    var escolhas = {};          // id do pedido -> { sel, aprovar, cheia } (só os cartões na tela)
    var marcados = new Set();   // pedidos selecionados (sobrevive a filtro, busca e "Mostrar mais")
    var turmaEscolhida = {};    // id do pedido -> turma escolhida no cartão

    function turmaDoPedido(s) {
      return turmaEscolhida[s.id] != null ? turmaEscolhida[s.id] : s.turma_id || "";
    }

    function filtrados() {
      var termo = semAcento(busca.value.trim());
      return todos.filter(function (s) {
        if (selStatus.value && s.status !== selStatus.value) return false;
        return !termo || semAcento(s.nome + " " + s.email).indexOf(termo) >= 0;
      });
    }

    function atualizarLote() {
      var total = marcados.size;
      lote.disabled = !total;
      lote.textContent = total ? "Aprovar selecionados (" + total + ")" : "Aprovar selecionados";
      limparSel.classList.toggle("hidden", !total);
      var visiveis = filtrados().filter(function (s) { return marcados.has(s.id); }).length;
      contagem.textContent = !total ? "" :
        total + (total === 1 ? " selecionado" : " selecionados") +
        (visiveis < total ? " (" + (total - visiveis) + " fora da lista atual)" : "");
    }

    // avisos de um cartão: turma cheia, já é membro. Sem turma escolhida, nada bloqueia.
    function avaliar(s, selT, caixa) {
      caixa.textContent = "";
      var e = escolhas[s.id];
      var turma = selT.value;
      var ids = turma ? membrosPorTurma[turma] || [] : [];
      var jaMembro = ids.indexOf(s.user_id) >= 0;
      var cheia = !!turma && ids.length >= 2 && !jaMembro;
      if (cheia) {
        caixa.appendChild(msgBox("warn", "Essa turma já tem 2 representantes. Remova um na aba Membros antes de aprovar."));
      } else if (jaMembro) {
        caixa.appendChild(msgBox("warn", "Essa pessoa já é membro desta turma."));
      }
      if (e) {
        e.cheia = cheia;
        e.aprovar.disabled = cheia;
      }
    }

    function cartaoPedido(s) {
      var card = el("div", "adm-card sol");
      card.setAttribute("role", "group");
      card.setAttribute("aria-label", "Pedido de " + s.nome);
      var topo = el("div", "sol-top");
      var pendente = s.status === "pendente";
      if (pendente) {
        var rotuloCheck = el("label", "sol-check");
        var cb = el("input");
        cb.type = "checkbox";
        cb.checked = marcados.has(s.id);
        cb.setAttribute("aria-label", "Selecionar o pedido de " + s.nome);
        cb.addEventListener("change", function () {
          if (cb.checked) marcados.add(s.id);
          else marcados.delete(s.id);
          atualizarLote();
        });
        rotuloCheck.appendChild(cb);
        topo.appendChild(rotuloCheck);
        escolhas[s.id] = {};
      }
      topo.appendChild(el("strong", "", s.nome));
      topo.appendChild(el("span", "tag st-" + s.status, s.status));
      if (!/@cesar\.school$/i.test(s.email)) topo.appendChild(el("span", "tag aviso", "e-mail não institucional"));
      card.appendChild(topo);

      var cur = cursoPorId(s.curso_id);
      var linhaCurso = [cursoLabel(cur), s.ingresso ? "ingresso " + s.ingresso : "", s.letra ? "turma " + s.letra : ""]
        .filter(Boolean).join(" · ");
      if (linhaCurso) card.appendChild(el("p", "", linhaCurso));
      if (s.turma_nova) card.appendChild(el("p", "small", "Pediu uma turma nova: " + s.turma_nova));
      var info = [s.email];
      if (s.matricula) info.push("matrícula " + s.matricula);
      if (s.telefone) info.push(s.telefone);
      info.push("pedido em " + new Date(s.criado_em).toLocaleDateString("pt-BR"));
      card.appendChild(el("p", "muted small", info.join(" · ")));
      if (s.mensagem) card.appendChild(el("p", "small", "“" + s.mensagem + "”"));
      if (!pendente && s.decidido_em) {
        card.appendChild(el("p", "muted small", "Decidido em " + quando(s.decidido_em) +
          (s.decidido_por && quemDecidiu[s.decidido_por] ? " por " + quemDecidiu[s.decidido_por] : "")));
      }
      if (!pendente) return card;

      var acoes = el("div", "row-form");
      var labT = el("label");
      labT.appendChild(el("span", "", "Turma"));
      var selT = el("select");
      selT.appendChild(new Option("— escolha —", ""));
      st.turmas.forEach(function (t) { selT.appendChild(new Option(t.nome + " · " + t.semestre, t.id)); });
      selT.value = turmaDoPedido(s);
      labT.appendChild(selT);
      escolhas[s.id].sel = selT;
      var caixaAviso = el("div", "sol-aviso");

      if (!s.turma_id && cur && s.ingresso) {
        var criar = el("button", "link-btn", "+ criar turma para este pedido");
        criar.type = "button";
        criar.addEventListener("click", function () {
          var letra = s.letra || "";
          var base = cur.sigla || cur.nome.split(" ").slice(0, 3).join(" ");
          var nome = base + (letra ? " Turma " + letra : " " + s.ingresso);
          var slugBase = [slugify(base), letra.toLowerCase(), s.ingresso.replace(".", "-")].filter(Boolean).join("-");
          comBotao(criar, function () {
            return slugLivre(slugBase).then(function (slug) {
              return sb.from("turmas").insert({
                slug: slug, nome: nome, semestre: s.ingresso, curso_id: cur.id, ingresso: s.ingresso, letra: letra || null,
              }).select().single();
            }).then(function (x) {
              if (x.error) throw x.error;
              st.turmas.push(x.data);
              preencherSeletor();
              Object.keys(escolhas).forEach(function (id) {
                if (escolhas[id].sel) escolhas[id].sel.appendChild(new Option(x.data.nome + " · " + x.data.semestre, x.data.id));
              });
              selT.value = x.data.id;
              turmaEscolhida[s.id] = x.data.id;
              membrosPorTurma[x.data.id] = [];
              avaliar(s, selT, caixaAviso);
              toast("Turma criada. Agora você já pode aprovar.");
            });
          });
        });
        labT.appendChild(criar);
      }

      var btns = el("div", "row-btns");
      var ok = el("button", "btn btn-primary", "Aprovar");
      ok.type = "button";
      var no = el("button", "btn btn-danger", "Recusar");
      no.type = "button";
      escolhas[s.id].aprovar = ok;
      selT.addEventListener("change", function () {
        turmaEscolhida[s.id] = selT.value;
        avaliar(s, selT, caixaAviso);
      });

      function decidir(aprovar, confirmado) {
        if (aprovar && !selT.value) return toast("Escolha a turma antes de aprovar.", true);
        if (!aprovar && !confirmado) {
          cdConfirm({
            titulo: "Recusar o pedido de " + s.nome + "?",
            texto: "A pessoa verá que o pedido foi recusado quando entrar no painel.",
            okLabel: "Recusar pedido",
            perigo: true,
          }).then(function (c) { if (c) decidir(false, true); });
          return;
        }
        ok.disabled = no.disabled = true;
        Promise.resolve(sb.rpc("decidir_solicitacao", {
          sol: s.id, aprovar: aprovar, papel_novo: "editor", turma_dest: aprovar ? selT.value : null,
        })).then(function (d) {
          if (d.error) throw d.error;
          marcados.delete(s.id);
          toast(aprovar ? "Pedido aprovado" : "Pedido recusado");
          return carregarDados().then(function (feito) { if (feito) desenhar(); });
        }).catch(function (e) {
          ok.disabled = no.disabled = false;
          avaliar(s, selT, caixaAviso);
          toast(erroMsg(e), true);
        });
      }
      ok.addEventListener("click", function () { decidir(true); });
      no.addEventListener("click", function () { decidir(false); });
      btns.appendChild(ok);
      btns.appendChild(no);
      acoes.appendChild(labT);
      acoes.appendChild(btns);
      card.appendChild(acoes);
      card.appendChild(caixaAviso);
      avaliar(s, selT, caixaAviso);
      return card;
    }

    function desenhar() {
      lista.textContent = "";
      escolhas = {};
      var itens = filtrados();
      if (!itens.length) lista.appendChild(estadoVazio("Nenhum pedido com esses filtros."));
      itens.slice(0, mostrando).forEach(function (s) { lista.appendChild(cartaoPedido(s)); });
      rodape.textContent = "";
      if (itens.length > mostrando) {
        var mais = el("button", "btn", "Mostrar mais (" + (itens.length - mostrando) + ")");
        mais.type = "button";
        mais.addEventListener("click", function () {
          var antes = mostrando;
          mostrando += POR_PAGINA;
          desenhar();
          var cartoes = lista.querySelectorAll(".sol");
          var primeiroNovo = cartoes[antes];
          if (primeiroNovo) {
            primeiroNovo.setAttribute("tabindex", "-1");
            primeiroNovo.focus();
          }
          anunciar(Math.max(cartoes.length - antes, 0) + " itens carregados");
        });
        rodape.appendChild(mais);
      }
      atualizarLote();
    }

    selStatus.addEventListener("change", function () { mostrando = POR_PAGINA; desenhar(); });
    busca.addEventListener("input", function () { mostrando = POR_PAGINA; desenhar(); });
    limparSel.addEventListener("click", function () {
      marcados.clear();
      desenhar();
      lote.focus();
    });

    // simula o lote: vagas por turma contam quem já é membro e quem entra antes no mesmo lote
    function planejarLote() {
      var pedidos = todos.filter(function (s) { return s.status === "pendente" && marcados.has(s.id); })
        .sort(function (a, b) { return new Date(a.criado_em) - new Date(b.criado_em); });
      var ocupadas = {};
      var aprovar = [];
      var fora = [];
      pedidos.forEach(function (s) {
        var turmaId = turmaDoPedido(s);
        var turma = st.turmas.filter(function (x) { return x.id === turmaId; })[0];
        if (!turma) { fora.push({ s: s, motivo: "sem turma escolhida" }); return; }
        if (!ocupadas[turmaId]) ocupadas[turmaId] = (membrosPorTurma[turmaId] || []).slice();
        var gente = ocupadas[turmaId];
        if (gente.indexOf(s.user_id) >= 0) {
          fora.push({ s: s, motivo: "já é membro de " + turma.nome });
        } else if (gente.length >= 2) {
          fora.push({ s: s, motivo: turma.nome + " ficaria com mais de 2 representantes" });
        } else {
          gente.push(s.user_id);
          aprovar.push({ s: s, turma: turma });
        }
      });
      return { aprovar: aprovar, fora: fora };
    }

    // aprovar vários de uma vez, do pedido mais antigo para o mais novo
    lote.addEventListener("click", function () {
      var plano = planejarLote();
      var listaFora = plano.fora.map(function (f) { return f.s.nome + ": " + f.motivo; });
      if (!plano.aprovar.length) {
        cdResultado("Nenhum pedido pode ser aprovado agora",
          "Confira a turma de cada pedido e o limite de 2 representantes por turma.", listaFora);
        return;
      }
      cdConfirm({
        titulo: "Aprovar " + plano.aprovar.length + " pedido(s)?",
        texto: "Ordem de aprovação: do pedido mais antigo para o mais novo. " +
          "Cada pessoa passa a poder editar a turma indicada.",
        itens: plano.aprovar.map(function (p, i) {
          return (i + 1) + ". " + p.s.nome + " → " + p.turma.nome +
            " (pedido de " + new Date(p.s.criado_em).toLocaleDateString("pt-BR") + ")";
        }),
        extra: listaFora.length
          ? { titulo: "Ficam de fora e continuam pendentes (" + listaFora.length + "):", itens: listaFora }
          : null,
        okLabel: "Aprovar " + plano.aprovar.length,
      }).then(function (c) {
        if (!c) return;
        plano.fora.forEach(function (f) { marcados.delete(f.s.id); });
        comBotao(lote, function () {
          var feitos = 0;
          var erros = [];
          return plano.aprovar.reduce(function (p, item) {
            return p.then(function () {
              return Promise.resolve(sb.rpc("decidir_solicitacao", {
                sol: item.s.id, aprovar: true, papel_novo: "editor", turma_dest: item.turma.id,
              })).then(function (d) {
                if (d.error) erros.push(item.s.nome + ": " + erroMsg(d.error));
                else { feitos++; marcados.delete(item.s.id); }
              });
            });
          }, Promise.resolve()).then(function () {
            return carregarDados().then(function (feito) { if (feito) desenhar(); });
          }).then(function () {
            if (erros.length) {
              return cdResultado("Resultado da aprovação",
                feitos + " aprovado(s) e " + erros.length + " com falha. Quem falhou continua pendente:", erros);
            }
            toast(feitos + " pedido(s) aprovado(s)");
          });
        });
      });
    });

    // busca pedidos e membros; devolve false se a tela já mudou
    function carregarDados() {
      // pendentes primeiro, paginados até acabar (spam antigo não esconde pedido real);
      // os já decididos entram depois, só os 500 mais novos
      return Promise.all([
        buscarTudo(function () {
          return sb.from("solicitacoes").select("*").eq("status", "pendente")
            .order("criado_em", { ascending: false }).order("id");
        }),
        sb.from("solicitacoes").select("*").neq("status", "pendente")
          .order("criado_em", { ascending: false }).limit(500),
        sb.from("membros").select("turma_id,user_id"),
      ]).then(function (res) {
        if (obsoleta(n)) return false;
        if (res[0].error) throw res[0].error;
        if (res[1].error) throw res[1].error;
        var novos = (res[0].data || []).concat(res[1].data || []).sort(function (a, b) {
          return a.criado_em < b.criado_em ? 1 : -1;
        });
        var porTurma = {};
        (res[2].data || []).forEach(function (m) {
          (porTurma[m.turma_id] = porTurma[m.turma_id] || []).push(m.user_id);
        });
        var decisores = novos.map(function (s) { return s.decidido_por; }).filter(function (v, i, a) {
          return v && a.indexOf(v) === i && !quemDecidiu[v];
        });
        var nomes = decisores.length
          ? Promise.resolve(sb.from("perfis").select("id,email").in("id", decisores)).then(function (p) {
              (p.data || []).forEach(function (x) { quemDecidiu[x.id] = x.email; });
            }).catch(function () {})
          : Promise.resolve();
        return nomes.then(function () {
          if (obsoleta(n)) return false;
          todos = novos;
          membrosPorTurma = porTurma;
          // seleção só vale para pedidos que continuam pendentes
          var pendentesIds = {};
          todos.forEach(function (s) { if (s.status === "pendente") pendentesIds[s.id] = true; });
          Array.from(marcados).forEach(function (id) { if (!pendentesIds[id]) marcados.delete(id); });
          atualizarBadge(Object.keys(pendentesIds).length);
          return true;
        });
      });
    }

    function assinatura() {
      return todos.map(function (s) { return s.id + s.status; }).join(",");
    }

    // chamada pelo relógio de 60 s: só redesenha se algo mudou (não atrapalha quem está digitando)
    st.atualizarPedidos = function () {
      var antes = assinatura();
      return carregarDados().then(function (feito) {
        if (feito && assinatura() !== antes) desenhar();
      });
    };

    carregarDados().then(function (feito) {
      if (feito) desenhar();
    }).catch(function (e) { if (!obsoleta(n)) erroAba(body, e, renderSolicitacoes); });
  }

  var pendentes = 0;
  function atualizarBadge(n) {
    if (typeof n === "number") pendentes = n;
    var b = document.querySelector('#tabs button[data-tab="solicitacoes"]');
    if (b) b.textContent = "Pedidos" + (pendentes ? " (" + pendentes + ")" : "");
    if ($("#secao-atual") && st.tab) atualizarBarraSecao();
    pintarFaixaPendencias();
  }

  /* ---------- aba Membros (master) ---------- */
  function renderMembros() {
    var n = ++st.seq;
    var body = $("#tab-body");
    body.textContent = "";
    body.appendChild(el("p", "muted small",
      "Quem pode editar esta turma. A pessoa precisa pedir acesso na página de cadastro antes de ser " +
      "adicionada. Cada turma pode ter até 2 representantes, com o mesmo poder de edição."));

    var f = el("form", "adm-card row-form novo");
    f.noValidate = true;
    var lab = el("label");
    lab.appendChild(el("span", "", "E-mail da pessoa"));
    var em = el("input");
    em.type = "email";
    em.placeholder = "aluno@cesar.school";
    em.required = true;
    em.autocomplete = "off";
    em.inputMode = "email";
    em.spellcheck = false;
    lab.appendChild(em);
    var b = el("button", "btn btn-primary", "Adicionar");
    b.type = "submit";
    f.appendChild(lab);
    f.appendChild(b);
    body.appendChild(f);

    var lista = el("div", "rows");
    lista.style.marginTop = "12px";
    body.appendChild(lista);

    function carregar() {
      var meu = ++st.seq;
      lista.textContent = "";
      lista.appendChild(skeletons(2));
      sb.from("membros").select("user_id,papel").eq("turma_id", st.turma.id).then(function (r) {
        if (obsoleta(meu)) return;
        if (r.error) throw r.error;
        if (!r.data.length) {
          lista.textContent = "";
          return lista.appendChild(estadoVazio("Ninguém com acesso ainda."));
        }
        var ids = r.data.map(function (m) { return m.user_id; });
        return sb.from("perfis").select("id,email,is_master").in("id", ids).then(function (p) {
          if (obsoleta(meu)) return;
          if (p.error) throw p.error;
          lista.textContent = "";
          var mapa = {};
          (p.data || []).forEach(function (x) { mapa[x.id] = x; });
          r.data.forEach(function (m) {
            var perfil = mapa[m.user_id] || {};
            var row = el("div", "adm-card row-form");
            var nome = perfil.email || m.user_id;
            row.appendChild(el("span", "", nome));
            row.appendChild(el("span", "tag", perfil.is_master ? "master" : "representante"));
            var del = el("button", "btn btn-danger", "Remover");
            del.type = "button";
            del.setAttribute("aria-label", "Remover " + nome);
            del.addEventListener("click", function () {
              cdConfirm({
                titulo: "Tirar o acesso de " + nome + "?",
                texto: "A pessoa deixa de poder editar esta turma. Você pode adicioná-la de novo depois.",
                okLabel: "Tirar o acesso",
                perigo: true,
              }).then(function (c) {
                if (!c) return;
                comBotao(del, function () {
                  return sb.from("membros").delete().eq("turma_id", st.turma.id).eq("user_id", m.user_id)
                    .then(function (d) {
                      if (d.error) throw d.error;
                      toast("Membro removido");
                      carregar();
                    });
                });
              });
            });
            row.appendChild(del);
            lista.appendChild(row);
          });
        });
      }).catch(function (e) {
        if (!obsoleta(meu)) erroAba(lista, e, carregar);
      });
    }

    f.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var email = em.value.trim().toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(email)) {
        em.focus();
        return toast("Esse e-mail parece errado. Confira se tem @ e o domínio.", true);
      }
      comBotao(b, function () {
        return sb.from("perfis").select("id").eq("email", email).maybeSingle().then(function (r) {
          if (r.error) throw r.error;
          if (!r.data) return toast("Não achamos esse e-mail. A pessoa precisa fazer o cadastro primeiro.", true);
          return sb.from("membros").upsert({ turma_id: st.turma.id, user_id: r.data.id, papel: "editor" })
            .then(function (u) {
              if (u.error) throw u.error;
              // se a pessoa tinha pedido pendente, o pedido é concluído junto
              return Promise.resolve(sb.from("solicitacoes").select("id").eq("email", email).eq("status", "pendente"))
                .then(function (p) {
                  var pedidos = (p && p.data) || [];
                  return Promise.all(pedidos.map(function (x) {
                    return sb.rpc("decidir_solicitacao", {
                      sol: x.id, aprovar: true, papel_novo: "editor", turma_dest: st.turma.id,
                    });
                  })).then(function (respostas) {
                    var falha = respostas.filter(function (x) { return x && x.error; })[0];
                    if (pedidos.length) atualizarPendencias();
                    return { total: pedidos.length, erro: falha ? falha.error : null };
                  });
                }).catch(function (e) { return { total: 0, erro: e }; });
            }).then(function (res) {
              em.value = "";
              if (res.erro) {
                toast("Membro adicionado, mas o pedido de acesso dele não foi concluído (" +
                  erroMsg(res.erro) + "). Conclua na aba Pedidos.", true);
              } else {
                toast("Membro adicionado" + (res.total ? " e pedido concluído" : ""));
              }
              carregar();
            });
        });
      });
    });
    carregar();
  }

  /* ---------- aba Histórico ---------- */
  var ROT = {
    avaliacoes: "Prova", aulas: "Aula", monitorias: "Monitoria", links: "Link", disciplinas: "Disciplina",
    membros: "Membro", turmas: "Turma", solicitacoes: "Pedido", cursos: "Curso", perfis: "Perfil",
    links_globais: "Atalho global", links_ordem: "Atalhos",
  };
  // entradas sem "Desfazer": o motivo aparece no lugar do botão
  var SEM_DESFAZER = {
    links_globais: "Excluir ou alterar atalhos globais não pode ser desfeito aqui.",
    links_ordem: "Mudar a ordem dos atalhos não pode ser desfeito aqui.",
  };
  var ACAO = { INSERT: "adicionou", UPDATE: "alterou", DELETE: "excluiu" };
  var DESFAZIVEL = ["avaliacoes", "aulas", "monitorias", "links", "disciplinas", "membros", "turmas"];
  var OPERACAO = {
    virar_semestre: "virada de semestre",
    desfazer: "desfazer",
    restaurar: "voltar turma",
    limpeza: "limpeza de dados",
    novo_periodo: "novo período",
    agendamento: "agendamento da limpeza",
    restaurar_arquivo: "restauração de backup",
  };
  var CAMPO_TURMA = {
    nome: "nome", semestre: "semestre", curso_id: "curso", ingresso: "ingresso", letra: "letra",
    whatsapp_link: "WhatsApp", github_url: "GitHub", linkedin_url: "LinkedIn",
    logo_dark: "logo escuro", logo_light: "logo claro", modo_ferias: "modo férias",
    ativa: "visível", limpeza_agendada_em: "limpeza agendada", slug: "endereço",
  };

  // chave desconhecida mostra o texto cru (nunca vira "desfazer")
  function rotuloOperacao(op) { return OPERACAO[op] || String(op); }

  function quando(iso) {
    return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  }

  function fmtDataIso(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v || "");
    return m ? m[3] + "/" + m[2] + "/" + m[1] : v || "";
  }

  function valorHistorico(campo, v) {
    if (v == null || v === "") return "vazio";
    if (v === true) return "sim";
    if (v === false) return "não";
    if (campo === "curso_id") return cursoLabel(cursoPorId(v)) || "outro curso";
    if (campo === "limpeza_agendada_em") return fmtDataHora(v);
    return String(v);
  }

  // "campo: antes → depois" só para o que mudou
  function diffTurma(antes, depois) {
    antes = antes || {};
    depois = depois || {};
    var linhas = [];
    Object.keys(CAMPO_TURMA).forEach(function (k) {
      if (JSON.stringify(antes[k]) === JSON.stringify(depois[k])) return;
      linhas.push(CAMPO_TURMA[k] + ": " + valorHistorico(k, antes[k]) + " → " + valorHistorico(k, depois[k]));
    });
    return linhas;
  }

  // ctx = { disc: {id: nome}, quem: {user_id: e-mail} }
  function resumoHistorico(h, ctx) {
    var d = h.depois || h.antes || {};
    var disc = ctx.disc[d.disciplina_id] || "";
    var partes;
    if (h.tabela === "links" || h.tabela === "links_globais") partes = [d.rotulo];
    else if (h.tabela === "links_ordem") partes = ["reordenou os atalhos"];
    else if (h.tabela === "avaliacoes") partes = [d.tipo, fmtDataIso(d.data), disc];
    else if (h.tabela === "aulas") {
      var dia = DIAS.filter(function (x) { return x[0] === d.dia_semana; })[0];
      var horas = d.inicio ? String(d.inicio).slice(0, 5) + (d.fim ? "–" + String(d.fim).slice(0, 5) : "") : "";
      partes = [dia ? dia[1] : "", horas, disc];
    } else if (h.tabela === "monitorias") partes = [d.dia, disc];
    else if (h.tabela === "membros") partes = [ctx.quem[d.user_id] || "um membro"];
    else if (h.tabela === "disciplinas") partes = [d.nome];
    else if (h.tabela === "turmas" && h.acao === "UPDATE") return diffTurma(h.antes, h.depois).join("; ");
    else partes = [d.nome || d.tipo || d.rotulo || d.sala || d.dia || d.semestre];
    return partes.filter(Boolean).join(" · ");
  }

  var CAMPO_GENERICO = {
    data: "data", tipo: "tipo", horario: "horário", sala: "sala", dia: "dia", dia_semana: "dia",
    inicio: "início", fim: "fim", rotulo: "nome", url: "link", ordem: "ordem", nome: "nome",
    classroom_url: "Classroom", disciplina_id: "disciplina", icone: "ícone", aviso: "ver grupo", online: "online",
  };
  var CAMPOS_IGNORADOS = ["id", "turma_id", "criado_em"];

  // linhas legíveis de uma alteração, para mostrar no diálogo de Desfazer
  function detalheAlteracao(h, ctx) {
    if (h.tabela === "turmas" && h.acao === "UPDATE") return diffTurma(h.antes, h.depois);
    function valor(k, v) {
      if (v == null || v === "") return "vazio";
      if (v === true) return "sim";
      if (v === false) return "não";
      if (k === "disciplina_id") return ctx.disc[v] || "outra disciplina";
      if (k === "dia_semana") {
        var d = DIAS.filter(function (x) { return x[0] === v; })[0];
        return d ? d[1] : v;
      }
      if (k === "data") return fmtDataIso(v);
      if (k === "inicio" || k === "fim") return String(v).slice(0, 5);
      return String(v);
    }
    var antes = h.antes || {};
    var depois = h.depois || {};
    var base = h.acao === "DELETE" ? antes : depois;
    var linhas = [];
    Object.keys(base).forEach(function (k) {
      if (CAMPOS_IGNORADOS.indexOf(k) >= 0 || !(k in CAMPO_GENERICO)) return;
      if (h.acao === "UPDATE") {
        if (JSON.stringify(antes[k]) === JSON.stringify(depois[k])) return;
        linhas.push(CAMPO_GENERICO[k] + ": " + valor(k, antes[k]) + " → " + valor(k, depois[k]));
      } else if (base[k] != null && base[k] !== "") {
        linhas.push(CAMPO_GENERICO[k] + ": " + valor(k, base[k]));
      }
    });
    return linhas;
  }

  function renderHistorico() {
    var n = ++st.seq;
    var body = $("#tab-body");
    body.textContent = "";
    var POR_PAGINA = 50;
    var filtros = { usuario: "", tabela: "", operacao: "", de: "", ate: "" };
    var todos = [];
    var acabou = false;
    var quem = {};
    var disc = {};
    st.disciplinas.forEach(function (x) { disc[x.id] = x.nome; });

    body.appendChild(el("p", "muted small",
      "Alterações desta turma, da mais recente para a mais antiga." +
      (st.isMaster ? " Como master, você pode desfazer uma alteração ou voltar a turma para um momento anterior."
                   : " Somente leitura.")));

    var barra = el("form", "adm-card hist-filtros");
    barra.noValidate = true;
    function campoFiltro(rotulo, controle) {
      var lab = el("label");
      lab.appendChild(el("span", "", rotulo));
      lab.appendChild(controle);
      barra.appendChild(lab);
      return controle;
    }
    function seletor(opcoes) {
      var s = el("select");
      opcoes.forEach(function (o) { s.appendChild(new Option(o[1], o[0])); });
      return s;
    }
    var selUsuario = st.isMaster ? campoFiltro("Usuário", seletor([["", "Todos"]])) : null;
    var selTabela = campoFiltro("Tipo", seletor([["", "Todos"]].concat(DESFAZIVEL.map(function (k) { return [k, ROT[k]]; }))));
    var selOperacao = campoFiltro("Operação", seletor([["", "Todas"]].concat(Object.keys(OPERACAO).map(function (k) { return [k, OPERACAO[k]]; }))));
    var inDe = el("input");
    inDe.type = "date";
    campoFiltro("De", inDe);
    var inAte = el("input");
    inAte.type = "date";
    campoFiltro("Até", inAte);
    var acoesBarra = el("div", "row-btns");
    var limpar = el("button", "btn", "Limpar filtros");
    limpar.type = "button";
    var exportar = el("button", "btn", "Exportar CSV");
    exportar.type = "button";
    acoesBarra.appendChild(limpar);
    acoesBarra.appendChild(exportar);
    barra.appendChild(acoesBarra);
    body.appendChild(barra);

    var box = el("div", "adm-card hist");
    body.appendChild(box);
    var rodape = el("div", "adm-actions");
    body.appendChild(rodape);

    function lerFiltros() {
      filtros.usuario = selUsuario ? selUsuario.value : "";
      filtros.tabela = selTabela.value;
      filtros.operacao = selOperacao.value;
      filtros.de = inDe.value;
      filtros.ate = inAte.value;
    }

    function consulta() {
      var q = sb.from("historico").select("*").eq("turma_id", st.turma.id).order("em", { ascending: false });
      if (filtros.usuario) q = q.eq("user_id", filtros.usuario);
      if (filtros.tabela) q = q.eq("tabela", filtros.tabela);
      if (filtros.operacao) q = q.eq("operacao", filtros.operacao);
      if (filtros.de) q = q.gte("em", new Date(filtros.de + "T00:00:00").toISOString());
      if (filtros.ate) q = q.lte("em", new Date(filtros.ate + "T23:59:59.999").toISOString());
      return q;
    }

    // nomes de pessoas: só o master lê perfis; busca só quem ainda não conhecemos
    function carregarNomes(dados) {
      if (!st.isMaster) return Promise.resolve();
      var faltam = {};
      dados.forEach(function (h) {
        var d = h.depois || h.antes || {};
        if (h.user_id && !quem[h.user_id]) faltam[h.user_id] = true;
        if (h.tabela === "membros" && d.user_id && !quem[d.user_id]) faltam[d.user_id] = true;
        if (h.tabela === "disciplinas" && d.id && d.nome && !disc[d.id]) disc[d.id] = d.nome;
      });
      var ids = Object.keys(faltam);
      if (!ids.length) return Promise.resolve();
      return Promise.resolve(sb.from("perfis").select("id,email").in("id", ids)).then(function (p) {
        (p.data || []).forEach(function (x) { quem[x.id] = x.email; });
      }).catch(function () {});
    }

    function atualizarUsuarios() {
      if (!selUsuario) return;
      var atual = selUsuario.value;
      selUsuario.textContent = "";
      selUsuario.appendChild(new Option("Todos", ""));
      Object.keys(quem).forEach(function (id) { selUsuario.appendChild(new Option(quem[id], id)); });
      selUsuario.value = atual;
    }

    function carregar(maisUm) {
      var inicio = maisUm ? todos.length : 0;
      var meu = ++st.seq;
      if (!maisUm) {
        box.textContent = "";
        box.appendChild(skeletons(2));
        rodape.textContent = "";
      }
      return consulta().range(inicio, inicio + POR_PAGINA - 1).then(function (r) {
        if (obsoleta(meu)) return;
        if (r.error) throw r.error;
        acabou = r.data.length < POR_PAGINA;
        return carregarNomes(r.data).then(function () {
          if (obsoleta(meu)) return;
          var antes = box.querySelectorAll(".hist-item").length;
          todos = maisUm ? todos.concat(r.data) : r.data;
          atualizarUsuarios();
          montarLista();
          if (maisUm) {
            var novo = box.querySelectorAll(".hist-item")[antes];
            if (novo) {
              var grupo = novo.closest("details");
              if (grupo) grupo.open = true;
              novo.setAttribute("tabindex", "-1");
              novo.focus();
            }
            anunciar(r.data.length + " itens carregados");
          }
        });
      }).catch(function (e) {
        if (!obsoleta(meu)) erroAba(body, e, renderHistorico);
      });
    }

    function itemHistorico(h) {
      var ctx = { disc: disc, quem: quem };
      var resumo = resumoHistorico(h, ctx);
      var item = el("div", "hist-item");
      item.appendChild(el("time", "", quando(h.em)));
      var acaoTxt = h.tabela === "links_ordem" ? "reordenou" : ACAO[h.acao] || h.acao;
      item.appendChild(el("span", "tag " + h.acao, acaoTxt));
      item.appendChild(el("strong", "", ROT[h.tabela] || h.tabela));
      item.appendChild(el("span", "muted", resumo));
      if (h.operacao) item.appendChild(el("span", "tag aviso", rotuloOperacao(h.operacao)));
      if (st.isMaster && h.user_id && quem[h.user_id]) {
        item.appendChild(el("span", "muted small", "por " + quem[h.user_id]));
      }
      if (h.desfeito_em) {
        item.appendChild(el("span", "muted small", "desfeito em " + quando(h.desfeito_em)));
      } else if (SEM_DESFAZER[h.tabela]) {
        item.appendChild(el("span", "muted small", SEM_DESFAZER[h.tabela]));
      } else if (st.isMaster && DESFAZIVEL.indexOf(h.tabela) >= 0 && !(h.tabela === "turmas" && h.acao !== "UPDATE")) {
        item.appendChild(botaoDesfazer(h, resumo, ctx));
      }
      return item;
    }

    function montarLista() {
      box.textContent = "";
      if (st.isMaster) box.appendChild(painelRestaurar());
      if (!todos.length) box.appendChild(estadoVazio("Nenhuma alteração encontrada."));

      // alterações do mesmo lote (ex.: uma virada de semestre) viram um grupo expansível
      var i = 0;
      while (i < todos.length) {
        var h = todos[i];
        var fim = i;
        if (h.lote) while (fim + 1 < todos.length && todos[fim + 1].lote === h.lote) fim++;
        if (h.lote && fim > i) {
          var det = el("details", "hist-lote");
          var sum = el("summary", "");
          sum.textContent = (h.operacao ? rotuloOperacao(h.operacao) : "Operação em lote") + " · " + (fim - i + 1) +
            " alterações · " + quando(h.em);
          det.appendChild(sum);
          for (var k = i; k <= fim; k++) det.appendChild(itemHistorico(todos[k]));
          box.appendChild(det);
        } else {
          box.appendChild(itemHistorico(h));
        }
        i = fim + 1;
      }

      rodape.textContent = "";
      if (!acabou) {
        var mais = el("button", "btn", "Carregar mais");
        mais.type = "button";
        mais.addEventListener("click", function () { comBotao(mais, function () { return carregar(true); }); });
        rodape.appendChild(mais);
      }
    }

    function botaoDesfazer(h, resumo, ctx) {
      var b = el("button", "btn", "Desfazer");
      b.type = "button";
      b.setAttribute("aria-label",
        "Desfazer: " + (ACAO[h.acao] || h.acao) + " " + (ROT[h.tabela] || h.tabela) + " " + resumo +
        " em " + quando(h.em));
      b.addEventListener("click", function () {
        var inverso = h.acao === "INSERT" ? "remover o que foi adicionado"
          : h.acao === "DELETE" ? "trazer de volta o que foi excluído"
          : "voltar os valores de antes da alteração";
        var detalhes = detalheAlteracao(h, ctx);
        cdConfirm({
          titulo: "Desfazer esta alteração?",
          texto: (ROT[h.tabela] || h.tabela) + " " + (h.tabela === "turmas" ? "" : resumo) + ", " + quando(h.em) +
            ". Vamos " + inverso + (detalhes.length ? ":" : "."),
          itens: detalhes.length ? detalhes : null,
          nota: "O próprio desfazer fica registrado e também pode ser desfeito.",
          okLabel: "Desfazer",
          perigo: true,
        }).then(function (c) {
          if (!c) return;
          comBotao(b, function () {
            return sb.rpc("desfazer_historico", { h: h.id }).then(function (x) {
              if (x.error) throw x.error;
              toast("Alteração desfeita");
              st.cache = {};
              return refrescarTurma().then(renderHistorico);
            });
          });
        });
      });
      return b;
    }

    // master: voltar a turma inteira para antes de um momento
    function painelRestaurar() {
      var p = el("form", "row-form");
      p.style.marginBottom = "12px";
      var lab = el("label");
      lab.appendChild(el("span", "", "Voltar a turma para antes de"));
      var inp = el("input");
      inp.type = "datetime-local";
      inp.required = true;
      lab.appendChild(inp);
      var btn = el("button", "btn btn-danger", "Voltar tudo para antes disso");
      btn.type = "submit";
      p.appendChild(lab);
      p.appendChild(btn);
      p.addEventListener("submit", function (ev) {
        ev.preventDefault();
        if (!inp.value) { inp.focus(); return toast("Falta preencher: data e hora", true); }
        var ate = new Date(inp.value); // horário local do navegador
        comBotao(btn, function () {
          return sb.from("historico").select("*").eq("turma_id", st.turma.id)
            .gte("em", ate.toISOString()).in("tabela", DESFAZIVEL).order("em", { ascending: false })
            .limit(2000).then(function (r) {
              if (r.error) throw r.error;
              // como a RPC: criar ou apagar turma não entra na restauração
              var lista = r.data.filter(function (h) {
                return !(h.tabela === "turmas" && h.acao !== "UPDATE") && !h.desfeito_em;
              });
              if (!lista.length) return toast("Nenhuma alteração depois desse momento.", true);
              var ctx = { disc: disc, quem: quem };
              var itens = lista.slice(0, 12).map(function (h) {
                var resumo = resumoHistorico(h, ctx);
                return quando(h.em) + " · " + (ACAO[h.acao] || h.acao) + " " + (ROT[h.tabela] || h.tabela) +
                  (resumo ? " " + resumo : "");
              });
              if (lista.length > itens.length) itens.push("… e mais " + (lista.length - itens.length) + " alteração(ões)");
              return cdConfirm({
                titulo: "Voltar toda a turma para antes de " + quando(ate.toISOString()) + "?",
                texto: "Serão revertidas " + lista.length + " alteração(ões):",
                itens: itens,
                nota: "Tudo acontece de uma vez (ou nada). A restauração fica registrada e também pode ser desfeita.",
                okLabel: "Voltar a turma",
                perigo: true,
              }).then(function (c) {
                if (!c) return;
                return sb.rpc("restaurar_turma", { t: st.turma.id, ate: ate.toISOString() }).then(function (x) {
                  if (x.error) throw x.error;
                  toast("Turma restaurada");
                  st.cache = {};
                  return refrescarTurma().then(renderHistorico);
                });
              });
            });
        });
      });
      return p;
    }

    // CSV do que está filtrado (busca até 5000 linhas, em páginas de 1000)
    exportar.addEventListener("click", function () {
      comBotao(exportar, function () {
        var linhas = [];
        function pagina(inicio) {
          return consulta().range(inicio, inicio + 999).then(function (r) {
            if (r.error) throw r.error;
            linhas = linhas.concat(r.data);
            if (r.data.length === 1000 && linhas.length < 5000) return pagina(inicio + 1000);
          });
        }
        return pagina(0).then(function () { return carregarNomes(linhas); }).then(function () {
          var ctx = { disc: disc, quem: quem };
          var saida = [["Data e hora", "Usuário", "Tipo", "Ação", "Operação", "Resumo", "Antes", "Depois", "Desfeito em"]];
          linhas.forEach(function (h) {
            saida.push([h.em, quem[h.user_id] || h.user_id || "", ROT[h.tabela] || h.tabela, ACAO[h.acao] || h.acao,
              h.operacao ? rotuloOperacao(h.operacao) : "", resumoHistorico(h, ctx),
              h.antes ? JSON.stringify(h.antes) : "", h.depois ? JSON.stringify(h.depois) : "", h.desfeito_em || ""]);
          });
          baixarCsv("centraldesk-historico-" + st.turma.slug, saida);
          toast(linhas.length + " linha(s) exportada(s)");
        });
      });
    });

    barra.addEventListener("submit", function (ev) { ev.preventDefault(); });
    [selTabela, selOperacao, inDe, inAte, selUsuario].forEach(function (c) {
      if (!c) return;
      c.addEventListener("change", function () { lerFiltros(); carregar(false); });
    });
    limpar.addEventListener("click", function () {
      if (selUsuario) selUsuario.value = "";
      selTabela.value = "";
      selOperacao.value = "";
      inDe.value = "";
      inAte.value = "";
      lerFiltros();
      carregar(false);
    });

    carregar(false);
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

  // banner no topo do painel, com contagem regressiva.
  // O master vê a limpeza mais próxima entre todas as turmas; o representante, a da turma aberta.
  var bannerTimer;
  var bannerTurma = null;
  function atualizarBanner() {
    var b = $("#banner-ciclo");
    clearInterval(bannerTimer);
    var candidatas = (st.isMaster ? st.turmas : st.turma ? [st.turma] : []).filter(function (x) {
      return x.limpeza_agendada_em;
    }).sort(function (x, y) {
      return new Date(x.limpeza_agendada_em) - new Date(y.limpeza_agendada_em);
    });
    if (!candidatas.length) {
      bannerTurma = null;
      b.classList.add("hidden");
      return;
    }
    var t = candidatas[0];
    bannerTurma = t;
    var extra = candidatas.length - 1;
    function pintar() {
      var ms = new Date(t.limpeza_agendada_em).getTime() - Date.now();
      var quem = st.isMaster ? "de " + t.nome : "desta turma";
      var txt;
      if (ms <= 0) {
        txt = "A limpeza dos dados " + quem + " está para acontecer a qualquer momento. Baixe o backup agora.";
      } else {
        var min = Math.floor(ms / 60000);
        var h = Math.floor(min / 60);
        txt = "Os dados " + quem + " serão limpos em " + h + "h " + String(min % 60).padStart(2, "0") + "min. Baixe o backup.";
      }
      if (extra > 0) txt += " (mais " + extra + " turma(s) com limpeza agendada)";
      $("#banner-txt").textContent = txt;
    }
    pintar();
    bannerTimer = setInterval(pintar, 30000);
    b.classList.remove("hidden");
  }

  // baixa o backup de uma turma (a aberta, se nada for passado)
  function baixarBackup(turma, silencioso) {
    var t = turma && turma.id ? turma : st.turma;
    var id = t.id;
    function q(tab) { return sb.from(tab).select("*").eq("turma_id", id); }
    return Promise.all([q("disciplinas"), q("aulas"), q("avaliacoes"), q("monitorias"), q("links"), q("membros"),
      sb.from("turmas").select("*").eq("id", id).maybeSingle()]).then(function (r) {
      r.forEach(function (x) { if (x.error) throw x.error; });
      var agora = new Date();
      var dados = {
        formato: "centraldesk-backup",
        versao: 1,
        gerado_em: agora.toISOString(),
        turma: r[6].data || t,
        disciplinas: r[0].data,
        aulas: r[1].data,
        avaliacoes: r[2].data,
        monitorias: r[3].data,
        links: r[4].data,
        membros: r[5].data,
      };
      var p = function (n) { return String(n).padStart(2, "0"); };
      var nome = "centraldesk-" + t.slug + "-" + agora.getFullYear() + p(agora.getMonth() + 1) + p(agora.getDate()) +
        "-" + p(agora.getHours()) + p(agora.getMinutes()) + ".json";
      baixarArquivo(nome, JSON.stringify(dados, null, 2), "application/json");
      if (!silencioso) toast("Backup baixado");
    });
  }

  function restaurarArquivo(file) {
    if (file.size > 5 * 1024 * 1024) return toast("Arquivo grande demais para ser um backup do CentralDesk.", true);
    return file.text().then(function (txt) {
      var d;
      try { d = JSON.parse(txt); } catch (e) { return toast("Esse arquivo não é um backup válido.", true); }
      return confirmarRestauracao(d, st.turma, function () { return refrescarTudo().then(renderCiclo); });
    });
  }

  // confere o backup e restaura com a confirmação (usado pelo arquivo e pelos backups automáticos)
  function confirmarRestauracao(d, turma, depois) {
    var listas = ["disciplinas", "aulas", "avaliacoes", "monitorias", "links"];
    if (!d || d.formato !== "centraldesk-backup" || d.versao !== 1 ||
        !listas.every(function (k) { return Array.isArray(d[k]); })) {
      return toast("Esse arquivo não é um backup válido do CentralDesk (ou é de uma versão diferente).", true);
    }
    if (!d.turma || d.turma.slug !== turma.slug) {
      return toast("Esse backup é de outra turma. Selecione a turma certa no topo.", true);
    }
    var itens = [d.disciplinas.length + " disciplina(s)", d.aulas.length + " aula(s) da grade",
      d.avaliacoes.length + " prova(s)", d.monitorias.length + " monitoria(s)", d.links.length + " link(s)"];
    return cdConfirm({
      titulo: "Restaurar " + turma.nome + " com este backup?",
      texto: "Backup de " + fmtDataHora(d.gerado_em || d.turma.criado_em || new Date().toISOString()) +
        ". O que existe hoje nessas áreas será substituído por:",
      itens: itens,
      nota: "Um backup automático do estado atual fica guardado por 30 dias. Dados da turma e membros não mudam.",
      okLabel: "Restaurar",
      perigo: true,
    }).then(function (c) {
      if (!c) return;
      return sb.rpc("restaurar_backup", { t: turma.id, dados: d }).then(function (x) {
        if (x.error) throw x.error;
        toast("Backup restaurado");
        st.cache = {};
        return depois();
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

  // [provas, monitorias, aulas, disciplinas] de uma turma (ou de todas, com id nulo)
  function contagensTurma(id) {
    function cont(tab) {
      var q = sb.from(tab).select("id", { count: "exact", head: true });
      return id ? q.eq("turma_id", id) : q;
    }
    return Promise.all([cont("avaliacoes"), cont("monitorias"), cont("aulas"), cont("disciplinas")])
      .then(function (r) {
        r.forEach(function (x) { if (x.error) throw x.error; });
        return r.map(function (x) { return x.count || 0; });
      });
  }
  function itensContagem(c) {
    return [c[0] + " prova(s)", c[1] + " monitoria(s)", c[2] + " aula(s) da grade", c[3] + " disciplina(s)"];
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

  /* ---------- exportação (CSV) e backups ---------- */
  // células que começam com = + - @ (ou TAB/CR) viram texto (evita fórmulas ao abrir no Excel)
  function celulaCsv(v) {
    var t = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
    return '"' + t.replace(/"/g, '""') + '"';
  }

  function baixarArquivo(nome, conteudo, tipo) {
    var blob = new Blob([conteudo], { type: tipo });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }

  // linhas = [[cabeçalho...], [valores...]]
  function baixarCsv(nome, linhas) {
    var texto = linhas.map(function (l) { return l.map(celulaCsv).join(";"); }).join("\r\n");
    baixarArquivo(nome + "-" + hojeIso() + ".csv", "\ufeff" + texto, "text/csv;charset=utf-8");
  }

  function hojeIso() {
    var d = new Date();
    var p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function exportarTurmasCsv() {
    var linhas = [["Nome", "Endereço", "Curso", "Semestre", "Ingresso", "Letra", "Ativa", "Férias", "Limpeza agendada"]];
    st.turmas.forEach(function (t) {
      linhas.push([t.nome, t.slug, cursoLabel(cursoPorId(t.curso_id)), t.semestre, t.ingresso, t.letra,
        t.ativa ? "sim" : "não", t.modo_ferias ? "sim" : "não", t.limpeza_agendada_em || ""]);
    });
    baixarCsv("centraldesk-turmas", linhas);
    toast("Lista de turmas baixada");
    return Promise.resolve();
  }

  function exportarMembrosCsv() {
    return Promise.all([
      sb.from("membros").select("turma_id,user_id,papel"),
      sb.from("perfis").select("id,email,nome,is_master"),
    ]).then(function (r) {
      if (r[0].error) throw r[0].error;
      var emails = {};
      (r[1].data || []).forEach(function (p) { emails[p.id] = p; });
      var linhas = [["Turma", "E-mail", "Papel"]];
      r[0].data.forEach(function (m) {
        var t = st.turmas.filter(function (x) { return x.id === m.turma_id; })[0];
        var p = emails[m.user_id] || {};
        linhas.push([t ? t.nome : m.turma_id, p.email || m.user_id, p.is_master ? "master" : "representante"]);
      });
      baixarCsv("centraldesk-membros", linhas);
      toast("Lista de membros baixada");
    });
  }

  function exportarPedidosCsv() {
    return buscarTudo(function () {
      return sb.from("solicitacoes").select("*").order("criado_em", { ascending: false }).order("id");
    })
      .then(function (r) {
        if (r.error) throw r.error;
        var linhas = [["Data", "Nome", "E-mail", "Curso", "Ingresso", "Letra", "Turma pedida", "Status"]];
        r.data.forEach(function (s) {
          linhas.push([s.criado_em, s.nome, s.email, cursoLabel(cursoPorId(s.curso_id)), s.ingresso, s.letra,
            s.turma_nova || "", s.status]);
        });
        baixarCsv("centraldesk-pedidos", linhas);
        toast("Lista de pedidos baixada");
      });
  }

  // escolha entre várias opções: opcoes = [{ label, valor, cls }]; devolve o valor ou null
  function cdEscolha(titulo, texto, opcoes) {
    return cdDialog(null, function (box, fechar, id, dlg) {
      dlgCabecalho(box, dlg, id, titulo, texto);
      var acoes = el("div", "cd-dlg-acoes");
      opcoes.forEach(function (o) {
        var b = el("button", "btn " + (o.cls || ""), o.label);
        b.type = "button";
        b.addEventListener("click", function () { fechar(o.valor); });
        acoes.appendChild(b);
      });
      box.appendChild(acoes);
    });
  }

  // vários arquivos, um por turma (navegadores pedem permissão para baixar vários de uma vez)
  function baixarTodosBackups(turmas) {
    var lista = turmas || st.turmas;
    return lista.reduce(function (p, t) {
      return p.then(function () {
        return baixarBackup(t, true).then(function () {
          return new Promise(function (ok) { setTimeout(ok, 400); });
        });
      });
    }, Promise.resolve()).then(function () {
      toast(lista.length + " backup(s) baixado(s)");
    });
  }

  function adiarLimpeza(t) {
    function base() { return Math.max(Date.now(), new Date(t.limpeza_agendada_em).getTime()); }
    function horasDe(v) { return v.horas === "outro" ? Number(v.outro) : Number(v.horas); }
    return cdForm({
      titulo: "Adiar a limpeza de " + t.nome,
      texto: "Prazo atual: " + fmtDataHora(t.limpeza_agendada_em) + ". Escolha por quanto tempo adiar.",
      okLabel: "Adiar",
      campos: [
        { id: "horas", label: "Adiar por", tipo: "select", valor: "24",
          opcoes: [["12", "12 horas"], ["24", "24 horas"], ["48", "48 horas"], ["72", "72 horas"],
                   ["outro", "Outro número de horas…"]] },
        { id: "outro", label: "Quantas horas?", tipo: "number", valor: "96",
          validar: function (v) {
            var n = Number(v);
            return n >= 1 && n <= 720 && Math.floor(n) === n ? "" : "Digite um número inteiro de 1 a 720.";
          } },
      ],
      aoMudar: function (v, api) {
        api.mostrar("outro", v.horas === "outro");
        var h = horasDe(v);
        api.nota(h > 0 ? "Novo prazo: " + fmtDataHora(new Date(base() + h * 3600000).toISOString()) : "");
      },
    }).then(function (v) {
      if (!v) return false;
      var quando = new Date(base() + horasDe(v) * 3600000);
      return sb.rpc("agendar_limpeza", { t: t.id, quando: quando.toISOString() }).then(function (x) {
        if (x.error) throw x.error;
        toast("Limpeza adiada");
        return true;
      });
    });
  }

  function cancelarLimpeza(t) {
    return cdConfirm({
      titulo: "Cancelar a limpeza de " + t.nome + "?",
      texto: "Os dados ficam como estão e o alerta some do painel dos representantes.",
      okLabel: "Cancelar limpeza",
      perigo: true,
    }).then(function (c) {
      if (!c) return false;
      return sb.rpc("agendar_limpeza", { t: t.id, quando: null }).then(function (x) {
        if (x.error) throw x.error;
        toast("Agendamento cancelado");
        return true;
      });
    });
  }

  // backups automáticos (tabela backups_turma, só o master lê)
  function cartaoBackups(voltar) {
    var c = cartao("Backups automáticos",
      "Cópias guardadas pelo sistema antes de limpezas e restaurações. Baixe ou restaure uma delas.");
    var lista = el("div", "rows");
    lista.appendChild(skeletons(2));
    c.appendChild(lista);
    Promise.resolve(
      sb.from("backups_turma").select("id,turma_id,turma_slug,criado_em,motivo").order("criado_em", { ascending: false }).limit(40)
    ).then(function (r) {
      lista.textContent = "";
      if (r.error) {
        console.error("[admin] backups", r.error);
        lista.appendChild(msgBox("warn",
          "Backups indisponíveis agora. A migração do ciclo do semestre talvez não tenha sido aplicada."));
        return;
      }
      if (!r.data.length) { lista.appendChild(estadoVazio("Nenhum backup automático guardado ainda.")); return; }
      r.data.forEach(function (b) {
        var t = st.turmas.filter(function (x) { return x.id === b.turma_id; })[0];
        var nome = t ? t.nome : b.turma_slug || "turma removida";
        var linha = el("div", "hist-item");
        linha.appendChild(el("strong", "", nome));
        linha.appendChild(el("span", "muted", fmtDataHora(b.criado_em)));
        linha.appendChild(el("span", "tag", String(b.motivo).replace(/_/g, " ")));
        var baixar = botao("Baixar", "", function () {
          return conteudoDoBackup(b.id).then(function (d) {
            baixarArquivo("centraldesk-" + (b.turma_slug || "turma") + "-" + b.criado_em.slice(0, 10) + ".json",
              JSON.stringify(d, null, 2), "application/json");
            toast("Backup baixado");
          });
        });
        baixar.setAttribute("aria-label", "Baixar backup de " + nome + " de " + fmtDataHora(b.criado_em));
        linha.appendChild(baixar);
        if (t) {
          var rest = botao("Restaurar", "btn-danger", function () {
            return conteudoDoBackup(b.id).then(function (d) {
              return confirmarRestauracao(d, t, voltar);
            });
          });
          rest.setAttribute("aria-label", "Restaurar " + nome + " com o backup de " + fmtDataHora(b.criado_em));
          linha.appendChild(rest);
        }
        lista.appendChild(linha);
      });
    }).catch(function (e) {
      lista.textContent = "";
      lista.appendChild(msgBox("warn", "Backups indisponíveis agora."));
      console.error("[admin] backups", e);
    });
    return c;
  }

  function conteudoDoBackup(id) {
    return Promise.resolve(sb.from("backups_turma").select("conteudo").eq("id", id).single()).then(function (r) {
      if (r.error) throw r.error;
      return r.data.conteudo;
    });
  }

  function renderCiclo() {
    var body = $("#tab-body"), t = st.turma;
    body.textContent = "";
    var voltar = function () { return refrescarTudo().then(renderCiclo); };

    var c1 = cartao("Estado da turma");
    c1.appendChild(tagsEl(t));
    c1.appendChild(el("p", "muted small", "Semestre atual: " + t.semestre + ". " +
      (t.modo_ferias ? "O site mostra a turma em modo férias." : "O site mostra a turma normalmente.")));
    body.appendChild(c1);

    var c2 = cartao("Backup",
      "Um arquivo com disciplinas, grade, provas, monitorias, links, membros e dados da turma. Guarde em um lugar seguro.");
    var linha2 = el("div", "adm-actions");
    linha2.appendChild(botao("Baixar backup", "btn-primary", function () { return baixarBackup(t); }));
    if (st.isMaster) {
      var inpF = el("input");
      inpF.type = "file";
      inpF.accept = "application/json,.json";
      inpF.className = "hidden";
      inpF.id = "inp-backup";
      inpF.addEventListener("change", function () {
        var f = inpF.files[0];
        inpF.value = "";
        if (f) restaurarArquivo(f).catch(function (e) { toast(erroMsg(e), true); });
      });
      var rb = el("button", "btn", "Restaurar de arquivo");
      rb.type = "button";
      rb.addEventListener("click", function () { inpF.click(); });
      linha2.appendChild(rb);
      linha2.appendChild(inpF);
    }
    c2.appendChild(linha2);
    body.appendChild(c2);

    var c3 = cartao("Modo férias",
      "Com o modo férias ligado, o site mostra a turma de férias: esconde a próxima prova e as aulas de hoje " +
      "e mantém provas e atalhos. Desligue assim que as aulas voltarem.");
    c3.appendChild(botao(t.modo_ferias ? "Voltar das férias" : "Ligar modo férias", "", function () {
      return sb.from("turmas").update({ modo_ferias: !t.modo_ferias }).eq("id", t.id).then(function (r) {
        if (r.error) throw r.error;
        toast(t.modo_ferias
          ? "Modo férias desligado. O site mostra a turma normalmente."
          : "Modo férias ligado. O site mostra a turma de férias.");
        return voltar();
      });
    }));
    body.appendChild(c3);

    if (t.limpeza_agendada_em) {
      var c4 = cartao("Limpar agora",
        "O novo período foi iniciado. Você pode limpar os dados desta turma agora, em vez de esperar o prazo. " +
        "Baixe o backup antes. Sem novo período iniciado ninguém consegue limpar.");
      c4.appendChild(botao("Limpar agora…", "btn-danger", limparAgora));
      body.appendChild(c4);
    }

    if (!st.isMaster) return;

    var c5 = cartao("Controle do master",
      "Virar o semestre coloca a turma em modo férias e não apaga nada. Iniciar o novo período agenda a limpeza " +
      "para daqui a 48 horas e avisa os representantes no painel.");
    var g = el("div", "adm-actions cd-wrap");
    g.appendChild(botao("Virar semestre desta turma", "", function () {
      return cdForm({
        titulo: "Virar semestre de " + t.nome,
        texto: "Nada é apagado; a turma entra em modo férias.",
        okLabel: "Virar semestre",
        campos: [{ id: "novo", label: "Novo semestre", valor: proximoSem(t.semestre),
                   dica: "Semestre atual: " + t.semestre + ". Formato 2027.1.", obrigatorio: true,
                   validar: function (v) { return /^\d{4}\.[12]$/.test(v) ? "" : "Use o formato 2027.1."; } }],
      }).then(function (v) {
        if (!v) return;
        var confirmado = semestreNum(v.novo) > semestreNum(t.semestre)
          ? Promise.resolve(true)
          : cdConfirm({
              titulo: "O novo semestre não é maior que o atual",
              texto: "Você está virando " + t.semestre + " para " + v.novo + ". Continuar mesmo assim?",
              okLabel: "Virar mesmo assim",
              perigo: true,
            });
        return confirmado.then(function (ok) {
          if (!ok) return;
          return sb.rpc("virar_semestre", { t: t.id, novo: v.novo }).then(function (x) {
            if (x.error) throw x.error;
            toast("Semestre virado para " + v.novo);
            return voltar();
          });
        });
      });
    }));
    g.appendChild(botao("Virar semestre das turmas ativas", "", function () {
      var ativas = st.turmas.filter(function (x) { return x.ativa && x.semestre_virado !== x.semestre; });
      if (!ativas.length) return toast("Todas as turmas ativas já tiveram o semestre virado.", true);
      return cdConfirm({
        titulo: "Virar o semestre de " + ativas.length + " turma(s)?",
        texto: "Todas entram em modo férias e avançam para o próximo semestre:",
        itens: ativas.map(function (x) { return x.nome + ": " + x.semestre + " → " + proximoSem(x.semestre); }),
        nota: "Turmas que já tiveram o semestre virado neste ciclo não avançam de novo. Nada é apagado.",
        okLabel: "Virar semestre",
      }).then(function (c) {
        if (!c) return;
        return sb.rpc("virar_semestre", { t: null, novo: null }).then(function (x) {
          if (x.error) throw x.error;
          toast("Semestre virado em " + ((x.data && x.data.turmas) || 0) + " turma(s)");
          return voltar();
        });
      });
    }));
    g.appendChild(botao("Iniciar novo período (esta turma)", "btn-danger", function () {
      if (t.limpeza_agendada_em) return toast("Esta turma já tem limpeza agendada.", true);
      return contagensTurma(t.id).then(function (cont) {
        return cdConfirm({
          titulo: "Iniciar o novo período de " + t.nome + "?",
          texto: "Em 48 horas serão apagados:",
          itens: itensContagem(cont),
          nota: "Links, membros e dados da turma ficam. Os representantes verão um alerta no painel e podem baixar o backup.",
          okLabel: "Iniciar novo período",
          perigo: true,
        });
      }).then(function (c) {
        if (!c) return;
        return sb.rpc("iniciar_periodo", { t: t.id }).then(function (x) {
          if (x.error) throw x.error;
          toast("Limpeza agendada para daqui a 48 horas");
          return voltar();
        });
      });
    }));
    g.appendChild(botao("Iniciar novo período (todas)", "btn-danger", function () {
      var alvo = st.turmas.filter(function (x) { return x.ativa && !x.limpeza_agendada_em; });
      if (!alvo.length) return toast("Todas as turmas ativas já têm limpeza agendada.", true);
      // oferece o backup de todas as turmas antes de agendar a limpeza
      return cdEscolha("Baixar o backup antes?",
        "A limpeza apaga provas, monitorias, grade e disciplinas de " + alvo.length + " turma(s). " +
        "Recomendamos baixar um arquivo de cada turma agora.",
        [
          { label: "Baixar e continuar", valor: "baixar", cls: "btn-primary" },
          { label: "Continuar sem baixar", valor: "seguir" },
          { label: "Cancelar", valor: null },
        ]
      ).then(function (escolha) {
        if (!escolha) return;
        var antes = escolha === "baixar" ? baixarTodosBackups(alvo) : Promise.resolve();
        return antes.then(function () { return contagensTurma(null); }).then(function (cont) {
          return cdConfirm({
            titulo: "Iniciar o novo período em " + alvo.length + " turma(s)?",
            texto: "A limpeza de cada uma acontece em 48 horas, com backup automático antes. " +
              "No total (todas as turmas) existem hoje:",
            itens: itensContagem(cont).concat(["Turmas afetadas: " + alvo.map(function (x) { return x.nome; }).join(", ")]),
            nota: "Os representantes verão um alerta no painel.",
            okLabel: "Iniciar novo período",
            perigo: true,
          });
        }).then(function (c) {
          if (!c) return;
          return sb.rpc("iniciar_periodo", { t: null }).then(function (x) {
            if (x.error) throw x.error;
            toast("Limpeza agendada em " + x.data + " turma(s)");
            return voltar();
          });
        });
      });
    }));
    if (t.limpeza_agendada_em) {
      g.appendChild(botao("Adiar limpeza", "", function () {
        return adiarLimpeza(t).then(function (feito) { if (feito) return voltar(); });
      }));
      g.appendChild(botao("Cancelar agendamento", "", function () {
        return cancelarLimpeza(t).then(function (feito) { if (feito) return voltar(); });
      }));
    }
    c5.appendChild(g);
    body.appendChild(c5);

    // todas as turmas: cada uma com suas ações
    var c6 = cartao("Todas as turmas");
    st.turmas.forEach(function (x) {
      var linha = el("div", "hist-item");
      linha.appendChild(el("strong", "", x.nome));
      linha.appendChild(el("span", "muted", x.semestre));
      linha.appendChild(tagsEl(x));
      var abrir = botao("Abrir", "", function () { abrirTurma(x.id, "ciclo"); return Promise.resolve(); });
      abrir.setAttribute("aria-label", "Abrir " + x.nome);
      linha.appendChild(abrir);
      if (x.limpeza_agendada_em) {
        var adiar = botao("Adiar", "", function () {
          return adiarLimpeza(x).then(function (feito) { if (feito) return voltar(); });
        });
        adiar.setAttribute("aria-label", "Adiar limpeza de " + x.nome);
        var canc = botao("Cancelar limpeza", "", function () {
          return cancelarLimpeza(x).then(function (feito) { if (feito) return voltar(); });
        });
        canc.setAttribute("aria-label", "Cancelar limpeza de " + x.nome);
        linha.appendChild(adiar);
        linha.appendChild(canc);
      }
      c6.appendChild(linha);
    });
    body.appendChild(c6);

    body.appendChild(cartaoBackups(voltar));

    var c8 = cartao("Exportar e backup geral",
      "Listas em CSV (abrem no Excel) e um arquivo de backup de cada turma.");
    var g8 = el("div", "adm-actions cd-wrap");
    g8.appendChild(botao("Baixar backup de todas as turmas", "btn-primary", function () {
      return baixarTodosBackups(st.turmas);
    }));
    g8.appendChild(botao("Turmas (CSV)", "", exportarTurmasCsv));
    g8.appendChild(botao("Membros (CSV)", "", exportarMembrosCsv));
    g8.appendChild(botao("Pedidos (CSV)", "", exportarPedidosCsv));
    c8.appendChild(g8);
    body.appendChild(c8);
  }

  // recarrega todas as turmas (e seus estados) e as disciplinas da turma aberta
  function refrescarTudo() {
    var q = sb.from("turmas").select("*").order("criado_em");
    if (!st.isMaster) q = q.in("id", st.turmas.map(function (x) { return x.id; }));
    return Promise.resolve(q).then(function (r) {
      if (r.error) throw r.error;
      st.cache = {};
      var id = st.turma.id;
      st.turmas = r.data;
      st.turma = st.turmas.filter(function (x) { return x.id === id; })[0] || st.turmas[0];
      preencherSeletor();
      atualizarBanner();
      return carregarDisciplinas();
    });
  }

  /* ---------- aba Visão geral (master) ---------- */
  function diasEntre(iso) {
    return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  }

  function renderVisao() {
    var n = ++st.seq;
    var body = $("#tab-body");
    body.textContent = "";
    body.appendChild(el("p", "muted small",
      "Resumo de todas as turmas. Cada cartão leva ao lugar onde o assunto se resolve."));
    var grade = el("div", "visao-grade");
    grade.appendChild(skeletons(3));
    body.appendChild(grade);

    var hoje = new Date();
    var limite = new Date(Date.now() + 7 * 86400000);
    // cada consulta pode falhar sozinha: o cartão dela vira "indisponível"
    function tentar(q) {
      return Promise.resolve(q).then(function (r) { return r; }).catch(function (e) { return { error: e }; });
    }
    Promise.all([
      tentar(sb.from("turmas").select("*").order("criado_em")),
      tentar(sb.from("membros").select("turma_id,user_id")),
      tentar(sb.from("solicitacoes").select("id", { count: "exact", head: true }).eq("status", "pendente")),
      tentar(sb.from("historico").select("turma_id,em").order("em", { ascending: false }).limit(1000)),
      tentar(sb.from("avaliacoes").select("id,turma_id,disciplina_id,data,tipo,horario,sala")
        .gte("data", dataIso(hoje)).lte("data", dataIso(limite)).order("data")),
      tentar(sb.from("disciplinas").select("id,nome")),
      tentar(sb.from("backups_turma").select("id").limit(1)),
    ]).then(function (r) {
      if (obsoleta(n)) return;
      if (!r[0].error) st.turmas = r[0].data;
      atualizarBanner();
      grade.textContent = "";
      var turmas = st.turmas;
      var nomeTurma = function (id) {
        var t = turmas.filter(function (x) { return x.id === id; })[0];
        return t ? t.nome : "turma removida";
      };

      // 1) turmas
      var c1 = cartaoVisao("Turmas", false);
      var ativas = turmas.filter(function (t) { return t.ativa && !t.modo_ferias; }).length;
      var ferias = turmas.filter(function (t) { return t.modo_ferias; }).length;
      var ocultas = turmas.filter(function (t) { return !t.ativa; }).length;
      c1.appendChild(el("p", "visao-numero", String(turmas.length)));
      c1.appendChild(el("p", "muted small", ativas + " ativas · " + ferias + " em férias · " + ocultas + " ocultas"));
      c1.appendChild(botao("Ver lista de turmas", "", function () { irParaAba("ciclo"); return Promise.resolve(); }));
      grade.appendChild(c1);

      // 2) pedidos
      var c2 = cartaoVisao("Pedidos pendentes", !!r[2].error);
      if (!r[2].error) {
        atualizarBadge(r[2].count || 0);
        c2.appendChild(el("p", "visao-numero", String(r[2].count || 0)));
        c2.appendChild(el("p", "muted small", r[2].count ? "Pessoas esperando liberação." : "Nada esperando."));
        c2.appendChild(botao("Abrir pedidos", r[2].count ? "btn-primary" : "", function () {
          irParaAba("solicitacoes");
          return Promise.resolve();
        }));
      }
      grade.appendChild(c2);

      // 3) representantes
      var c3 = cartaoVisao("Representantes por turma", !!r[1].error);
      if (!r[1].error) {
        var porTurma = {};
        r[1].data.forEach(function (m) { porTurma[m.turma_id] = (porTurma[m.turma_id] || 0) + 1; });
        var faltando = turmas.filter(function (t) { return t.ativa && (porTurma[t.id] || 0) < 2; });
        if (!faltando.length) c3.appendChild(el("p", "muted small", "Todas as turmas ativas têm 2 representantes."));
        faltando.forEach(function (t) {
          var qtd = porTurma[t.id] || 0;
          var linha = el("div", "visao-linha");
          linha.appendChild(el("span", "", t.nome));
          linha.appendChild(el("span", "tag " + (qtd ? "aviso" : "st-recusado"), qtd ? "1 representante" : "sem representante"));
          var abrir = botao("Abrir", "", function () { abrirTurma(t.id, "membros"); return Promise.resolve(); });
          abrir.setAttribute("aria-label", "Abrir membros de " + t.nome);
          linha.appendChild(abrir);
          c3.appendChild(linha);
        });
      }
      grade.appendChild(c3);

      // 4) limpezas agendadas
      var c4 = cartaoVisao("Limpezas agendadas", !!r[0].error);
      if (!r[0].error) {
        var agendadas = turmas.filter(function (t) { return t.limpeza_agendada_em; });
        if (!agendadas.length) c4.appendChild(el("p", "muted small", "Nenhuma limpeza agendada."));
        agendadas.forEach(function (t) {
          var linha = el("div", "visao-linha");
          linha.appendChild(el("strong", "", t.nome));
          var ms = new Date(t.limpeza_agendada_em).getTime() - Date.now();
          var faltam = ms <= 0 ? "a qualquer momento" : "em " + Math.floor(ms / 3600000) + "h " +
            String(Math.floor(ms / 60000) % 60).padStart(2, "0") + "min";
          linha.appendChild(el("span", "muted small", faltam));
          var acoes = el("div", "row-btns");
          var adiar = botao("Adiar", "", function () {
            return adiarLimpeza(t).then(function (f) { if (f) return refrescarTudo().then(renderVisao); });
          });
          var canc = botao("Cancelar", "", function () {
            return cancelarLimpeza(t).then(function (f) { if (f) return refrescarTudo().then(renderVisao); });
          });
          var bk = botao("Baixar backup", "", function () { return baixarBackup(t); });
          adiar.setAttribute("aria-label", "Adiar limpeza de " + t.nome);
          canc.setAttribute("aria-label", "Cancelar limpeza de " + t.nome);
          bk.setAttribute("aria-label", "Baixar backup de " + t.nome);
          [adiar, canc, bk].forEach(function (b) { acoes.appendChild(b); });
          linha.appendChild(acoes);
          c4.appendChild(linha);
        });
      }
      grade.appendChild(c4);

      // 5) última atividade
      var c5 = cartaoVisao("Última atividade por turma", !!r[3].error);
      if (!r[3].error) {
        var ultima = {};
        r[3].data.forEach(function (h) { if (h.turma_id && !ultima[h.turma_id]) ultima[h.turma_id] = h.em; });
        var ordenadas = turmas.filter(function (t) { return t.ativa; }).sort(function (a, b) {
          return new Date(ultima[a.id] || 0) - new Date(ultima[b.id] || 0);
        });
        ordenadas.slice(0, 8).forEach(function (t) {
          var linha = el("div", "visao-linha");
          linha.appendChild(el("span", "", t.nome));
          if (!ultima[t.id]) linha.appendChild(el("span", "tag aviso", "sem registros recentes"));
          else {
            var dias = diasEntre(ultima[t.id]);
            linha.appendChild(el("span", "muted small", dias === 0 ? "hoje" : "há " + dias + " dia(s)"));
            if (dias > 14) linha.appendChild(el("span", "tag aviso", "parada há mais de 14 dias"));
          }
          c5.appendChild(linha);
        });
        c5.appendChild(el("p", "muted small", "Considera as últimas 1000 alterações registradas."));
      }
      grade.appendChild(c5);

      // 6) provas dos próximos 7 dias sem horário ou sala
      var c6 = cartaoVisao("Provas dos próximos 7 dias sem horário ou sala", !!r[4].error);
      if (!r[4].error) {
        var discNome = {};
        (r[5].data || []).forEach(function (d) { discNome[d.id] = d.nome; });
        var incompletas = r[4].data.filter(function (p) {
          return !p.sala || !p.horario || /confirmar|definir/i.test(p.horario);
        });
        if (!incompletas.length) c6.appendChild(el("p", "muted small", "Nenhuma prova incompleta nesta semana."));
        incompletas.slice(0, 10).forEach(function (p) {
          var linha = el("div", "visao-linha");
          linha.appendChild(el("span", "", fmtDataIso(p.data) + " · " + (discNome[p.disciplina_id] || p.tipo)));
          linha.appendChild(el("span", "muted small", nomeTurma(p.turma_id)));
          var faltas = [];
          if (!p.sala) faltas.push("sem sala");
          if (!p.horario || /confirmar|definir/i.test(p.horario)) faltas.push("sem horário");
          linha.appendChild(el("span", "tag aviso", faltas.join(" e ")));
          var abrir = botao("Abrir", "", function () { abrirTurma(p.turma_id, "avaliacoes"); return Promise.resolve(); });
          abrir.setAttribute("aria-label", "Abrir provas de " + nomeTurma(p.turma_id));
          linha.appendChild(abrir);
          c6.appendChild(linha);
        });
      }
      grade.appendChild(c6);

      // 7) avisos
      var avisos = [];
      if (r[6].error) avisos.push("A consulta de backups falhou: a migração do ciclo do semestre talvez não tenha sido aplicada.");
      [["turmas", r[0]], ["membros", r[1]], ["pedidos", r[2]], ["histórico", r[3]], ["provas", r[4]]].forEach(function (x) {
        if (x[1].error) avisos.push("Não foi possível carregar os dados de " + x[0] + ".");
      });
      if (avisos.length) {
        var c7 = cartaoVisao("Avisos", false);
        avisos.forEach(function (a) { c7.appendChild(msgBox("warn", a)); });
        grade.appendChild(c7);
      }
    }).catch(function (e) {
      if (!obsoleta(n)) erroAba(body, e, renderVisao);
    });
  }

  function dataIso(d) {
    var p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function cartaoVisao(titulo, indisponivel) {
    var c = el("section", "adm-card visao-cartao");
    c.appendChild(el("h2", "", titulo));
    if (indisponivel) c.appendChild(msgBox("warn", "Indisponível agora."));
    return c;
  }

  /* ---------- aba Cursos (master) ---------- */
  var NIVEIS_CURSO = [
    ["graduacao", "Graduação"],
    ["especializacao", "Especialização"],
    ["pos", "Mestrado e doutorado"],
    ["curta", "Curta duração"],
  ];

  function renderCursos() {
    var n = ++st.seq;
    var body = $("#tab-body");
    body.textContent = "";
    body.appendChild(el("p", "muted small",
      "Cursos que aparecem no cadastro e no site. Ocultar um curso não apaga as turmas dele."));
    var lista = el("div", "rows");
    body.appendChild(lista);
    lista.appendChild(skeletons(3));

    function usadoPor(id) {
      return st.turmas.filter(function (t) { return t.curso_id === id; }).length;
    }

    function linhaCurso(c) {
      var novo = !c;
      var f = el("form", "adm-card row-form" + (novo ? " novo" : ""));
      f.noValidate = true;
      var campos = [
        { k: "nome", l: "Nome", t: "text" },
        { k: "sigla", l: "Sigla", t: "text", nulo: true },
        { k: "nivel", l: "Nível", t: "select", op: NIVEIS_CURSO },
        { k: "ordem", l: "Ordem", t: "num" },
        { k: "ativo", l: "Ativo (aparece no cadastro)", t: "bool" },
      ];
      var inputs = {};
      var erros = {};
      campos.forEach(function (campo) {
        var valor = c ? c[campo.k] : campo.k === "ativo" ? true : campo.k === "nivel" ? "graduacao" : campo.k === "ordem" ? 0 : null;
        var inp = criarInput(campo, valor);
        inputs[campo.k] = inp;
        var m = montarCampo(campo, inp);
        erros[campo.k] = m.er;
        inp.addEventListener("input", aoMudar);
        inp.addEventListener("change", aoMudar);
        f.appendChild(m.lab);
      });
      function lerTudo() {
        var d = {};
        campos.forEach(function (campo) { d[campo.k] = lerInput(campo, inputs[campo.k]); });
        return d;
      }
      var inicial = JSON.stringify(lerTudo());
      var salvar = el("button", "btn btn-primary", novo ? "Criar curso" : "Salvar");
      salvar.type = "submit";
      salvar.disabled = true;
      var btns = el("div", "row-btns");
      btns.appendChild(salvar);
      if (!novo) btns.appendChild(el("span", "muted small", usadoPor(c.id) + " turma(s) usam este curso"));
      f.appendChild(btns);

      function aoMudar(ev) {
        campos.forEach(function (campo) {
          if (inputs[campo.k] === ev.target) mostrarErroCampo(inputs[campo.k], erros[campo.k], "");
        });
        var sujo = JSON.stringify(lerTudo()) !== inicial;
        f.classList.toggle("dirty", sujo);
        salvar.disabled = !sujo;
      }

      f.addEventListener("submit", function (ev) {
        ev.preventDefault();
        if (salvar.disabled) return;
        var d = lerTudo();
        var e = {};
        if (!d.nome || d.nome.length < 3) e.nome = "Escreva o nome do curso (3 letras ou mais).";
        if (d.sigla && !/^[A-Za-z0-9-]{2,10}$/.test(d.sigla)) e.sigla = "Use 2 a 10 letras ou números.";
        if (!(d.ordem >= 0) || Math.floor(d.ordem) !== d.ordem) e.ordem = "Use um número inteiro, 0 ou maior.";
        var primeiro = null;
        campos.forEach(function (campo) {
          mostrarErroCampo(inputs[campo.k], erros[campo.k], e[campo.k]);
          if (e[campo.k] && !primeiro) primeiro = inputs[campo.k];
        });
        if (primeiro) { primeiro.focus(); return; }
        var ocultando = !novo && c.ativo && !d.ativo && usadoPor(c.id) > 0;
        var ok = ocultando
          ? cdConfirm({
              titulo: "Ocultar o curso " + c.nome + "?",
              texto: usadoPor(c.id) + " turma(s) usam este curso. Elas continuam existindo, mas o curso some do cadastro.",
              okLabel: "Ocultar curso",
              perigo: true,
            })
          : Promise.resolve(true);
        ok.then(function (confirmado) {
          if (!confirmado) return;
          return comBotao(salvar, function () {
            var q = novo
              ? sb.from("cursos").insert(d).select().single()
              : sb.from("cursos").update(d).eq("id", c.id).select().single();
            return q.then(function (r) {
              if (r.error) throw r.error;
              toast(novo ? "Curso criado" : "Curso salvo");
              st.cursosPromise = null;
              return carregarCursos().then(renderCursos);
            });
          });
        });
      });
      atalhoSalvar(f);
      return f;
    }

    Promise.resolve(sb.from("cursos").select("*").order("ordem")).then(function (r) {
      if (obsoleta(n)) return;
      if (r.error) throw r.error;
      st.cursos = r.data || [];
      lista.textContent = "";
      lista.appendChild(linhaCurso(null));
      st.cursos.forEach(function (c) { lista.appendChild(linhaCurso(c)); });
    }).catch(function (e) {
      if (!obsoleta(n)) erroAba(lista, e, renderCursos);
    });
  }

  /* ---------- confirmação semestral (LGPD) ---------- */
  // texto-base do aviso; o master também copia este texto para lembrar quem faltou
  var TEXTO_CONFIRMACAO =
    "Novo semestre: confirme que você continua como representante e que o site pode " +
    "manter seus dados (nome, e-mail e o que você informou no cadastro). ";
  var TEXTO_CONFIRMACAO_FIM =
    "Se não confirmar, o administrador poderá remover seu acesso e apagar seus dados.";

  // função ainda não criada no banco (migração 09 não aplicada): ignora em silêncio
  function rpcInexistente(e) {
    var m = String((e && e.message) || "");
    if (!e) return false;
    return e.code === "42883" || e.code === "PGRST202" || /could not find the function/i.test(m);
  }

  // representante: aviso no topo do painel; não bloqueia nenhuma edição
  function verificarConfirmacao(user) {
    var aviso = $("#aviso-confirmar");
    aviso.classList.add("hidden");
    return Promise.resolve(sb.rpc("minha_confirmacao_pendente")).then(function (r) {
      if (st.user !== user) return;
      if (r.error) {
        if (!rpcInexistente(r.error)) console.warn("[admin] confirmação", r.error);
        return;
      }
      var d = r.data;
      if (!d || !d.pendente) return;
      var txt = $("#confirmar-txt");
      txt.textContent = TEXTO_CONFIRMACAO;
      if (d.vencido) {
        txt.appendChild(document.createTextNode("O prazo já venceu. "));
      } else if (d.dias_restantes != null) {
        var n = Math.max(d.dias_restantes, 0);
        txt.appendChild(document.createTextNode("Prazo: " + n + (n === 1 ? " dia. " : " dias. ")));
      }
      txt.appendChild(document.createTextNode(TEXTO_CONFIRMACAO_FIM + " "));
      var link = el("a", "", "Política de privacidade");
      link.href = "privacidade.html";
      txt.appendChild(link);
      aviso.classList.toggle("vencido", !!d.vencido);
      aviso.classList.remove("hidden");
      var btn = $("#confirmar-btn");
      btn.onclick = function () {
        comBotao(btn, function () {
          return Promise.resolve(sb.rpc("confirmar_permanencia")).then(function (x) {
            if (x.error) throw x.error;
            aviso.classList.add("hidden");
            toast("Permanência confirmada. Obrigado!");
          });
        });
      };
    }).catch(function (e) {
      if (!rpcInexistente(e)) console.warn("[admin] confirmação", e);
    });
  }

  // master: quem ainda não confirmou a permanência no semestre
  function renderConfirmacoes() {
    st.seq++;
    var body = $("#tab-body");
    body.textContent = "";
    body.appendChild(el("p", "muted small",
      "A cada semestre cada representante confirma no painel que continua e que o site pode " +
      "manter seus dados. Quem não confirmar aparece aqui."));
    var topo = el("div", "adm-card");
    var resumo = el("p", "", "Carregando…");
    resumo.setAttribute("role", "status");
    topo.appendChild(resumo);
    var acoesTopo = el("div", "conf-acoes");
    topo.appendChild(acoesTopo);
    body.appendChild(topo);
    var lista = el("div", "conf-lista");
    lista.appendChild(skeletons(3));
    body.appendChild(lista);

    var faltam = [];
    var copiar = botao("Copiar texto do lembrete", "", function () {
      var texto = TEXTO_CONFIRMACAO + TEXTO_CONFIRMACAO_FIM +
        " Entre no painel e clique em \"Confirmo que continuo\".";
      return copiarTexto(texto).then(function () {
        toast("Texto copiado. Cole no e-mail ou no WhatsApp.");
      });
    });
    acoesTopo.appendChild(copiar);

    // limpeza de dados vencidos (migração 08): só roda quando o master clica aqui
    var limpar = botao("Rodar limpeza de dados vencidos", "btn-perigo", function () {
      return cdConfirm({
        titulo: "Rodar a limpeza de dados vencidos?",
        texto: "Apaga ou zera dados pessoais que passaram do prazo de guarda.",
        itens: [
          "Pedidos recusados há mais de 90 dias são apagados.",
          "Pedidos aprovados há mais de 6 meses, de quem não é mais membro, são apagados.",
          "Matrícula, telefone e mensagem de pedidos decididos há mais de 90 dias são zerados.",
          "Dados pessoais do histórico com mais de 12 meses são removidos.",
          "Isso não dá para desfazer.",
        ],
        okLabel: "Rodar limpeza",
        perigo: true,
      }).then(function (ok) {
        if (!ok) return;
        return Promise.resolve(sb.rpc("limpar_dados_pessoais_vencidos")).then(function (r) {
          if (r.error) throw r.error;
          var d = r.data || {};
          var texto = "Limpeza feita. Recusadas apagadas: " + (d.recusadas_apagadas || 0) +
            "; aprovadas apagadas: " + (d.aprovadas_apagadas || 0) +
            "; pedidos zerados: " + (d.solicitacoes_zeradas || 0) +
            "; cadastros limpos: " + (d.cadastros_limpos || 0) +
            "; histórico limpo: " + (d.historico_limpo || 0) + ".";
          resultadoLimpeza.textContent = texto;
          toast(texto);
        });
      });
    });
    acoesTopo.appendChild(limpar);
    var resultadoLimpeza = el("p", "small");
    resultadoLimpeza.setAttribute("role", "status");
    topo.appendChild(resultadoLimpeza);

    function linha(p) {
      var li = el("div", "adm-card conf-linha");
      li.setAttribute("role", "group");
      li.setAttribute("aria-label", p.nome || p.email);
      var info = el("div", "conf-info");
      var nome = el("strong", "", p.nome || "(sem nome)");
      if (p.prazo_vencido) nome.appendChild(el("span", "conf-selo", "prazo vencido"));
      info.appendChild(nome);
      info.appendChild(el("span", "small", p.email || ""));
      info.appendChild(el("span", "small muted",
        "Turma: " + (p.turmas || "-") + " · " +
        (p.dias_desde_virada == null ? "sem data de virada" :
          p.dias_desde_virada + " dias desde a virada")));
      li.appendChild(info);
      var acoes = el("div", "conf-acoes");
      var exp = botao("Exportar dados", "", function () {
        return Promise.resolve(sb.rpc("master_exportar_titular", { p_user_id: p.user_id }))
          .then(function (r) {
            if (r.error) throw r.error;
            baixarArquivo("dados-" + String(p.user_id).slice(0, 8) + ".json",
              JSON.stringify(r.data, null, 2), "application/json");
            toast("Arquivo gerado");
          });
      });
      var rotulo = p.nome || p.email || "esta pessoa";
      exp.setAttribute("aria-label", "Exportar dados de " + rotulo);
      acoes.appendChild(exp);
      var rem = el("button", "btn btn-perigo", "Remover e apagar dados");
      rem.type = "button";
      rem.setAttribute("aria-label", "Remover e apagar dados de " + rotulo);
      rem.addEventListener("click", function () { removerSemConfirmar(p, rem, carregar); });
      acoes.appendChild(rem);
      li.appendChild(acoes);
      return li;
    }

    function carregar() {
      var m = ++st.seq;
      lista.textContent = "";
      lista.appendChild(skeletons(3));
      Promise.resolve(sb.rpc("master_listar_nao_confirmaram")).then(function (r) {
        if (m !== st.seq) return;
        if (r.error) throw r.error;
        var todos = r.data || [];
        faltam = todos.filter(function (p) { return !p.confirmou; });
        var ok = todos.length - faltam.length;
        resumo.textContent = ok + " de " + todos.length + " confirmaram.";
        copiar.disabled = !faltam.length;
        lista.textContent = "";
        if (!faltam.length) {
          lista.appendChild(estadoVazio(todos.length
            ? "Todos os representantes confirmaram neste semestre."
            : "Nenhum representante encontrado."));
          return;
        }
        faltam.forEach(function (p) { lista.appendChild(linha(p)); });
        anunciar(faltam.length + " representantes sem confirmar");
      }).catch(function (e) {
        if (m !== st.seq) return;
        resumo.textContent = "";
        if (rpcInexistente(e)) {
          lista.textContent = "";
          lista.appendChild(msgBox("warn",
            "Esta função precisa da migração 09 no banco (confirmação semestral)."));
          return;
        }
        erroAba(lista, e, carregar);
      });
    }
    carregar();
  }

  // remover acesso e apagar dados: duas confirmações; o login no Supabase é passo manual
  function removerSemConfirmar(p, btn, depois) {
    var quem = (p.nome || "") + " (" + (p.email || "") + ")";
    cdConfirm({
      titulo: "Remover e apagar dados?",
      texto: "Você vai remover o acesso de " + quem + " e apagar os dados dessa pessoa.",
      itens: [
        "Os vínculos com as turmas são removidos.",
        "O cadastro e os pedidos dessa pessoa são apagados.",
        "Isso não dá para desfazer. Se quiser guardar uma cópia, use Exportar dados antes.",
      ],
      okLabel: "Continuar",
      perigo: true,
    }).then(function (ok1) {
      if (!ok1) return;
      return cdConfirm({
        titulo: "Última confirmação",
        texto: "Apagar agora os dados de " + quem + "?",
        itens: [
          "Depois disso, apague também o login: no Supabase, abra Authentication, " +
            "Users, procure " + (p.email || "o e-mail") + " e use Delete user.",
          "Esse último passo é manual: o painel não consegue fazê-lo.",
        ],
        nota: "Sem esse passo a pessoa ainda consegue entrar, mas sem acesso a nenhuma turma.",
        okLabel: "Apagar dados",
        perigo: true,
      });
    }).then(function (ok2) {
      if (!ok2) return;
      // etapa 1 (confirmações) vem antes: se a etapa 2 falhar, nada fica pela metade
      var etapa = 1;
      var apagou = false;
      // a lista é recarregada em qualquer caso (inclusive erro) para mostrar o estado real
      return comBotao(btn, function () {
        return Promise.resolve(sb.rpc("master_apagar_confirmacoes", { p_user_id: p.user_id }))
          .then(function (r) {
            if (r.error) throw r.error;
            etapa = 2;
            return Promise.resolve(sb.rpc("master_apagar_titular",
              { p_user_id: p.user_id, p_motivo: "Sem confirmação semestral" }));
          }).then(function (r2) {
            if (r2.error) throw r2.error;
            apagou = true;
            toast("Dados apagados");
            return cdResultado("Falta um passo manual",
              "Apague o login de " + (p.email || "essa pessoa") + " no Supabase.",
              ["Abra o painel do Supabase, Authentication, Users.",
               "Procure " + (p.email || "o e-mail") + " e clique em Delete user."]);
          }).catch(function (e) {
            if (apagou) return;
            var detalhe = etapa === 1
              ? "Não foi possível apagar as confirmações; nada foi removido. "
              : "As confirmações foram apagadas, mas os dados da pessoa não. " +
                "Tente de novo. ";
            toast(detalhe + erroMsg(e), true);
          });
      }).then(depois);
    });
  }

  // copia para a área de transferência (com plano B para navegadores sem a API)
  function copiarTexto(texto) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(texto);
    }
    return new Promise(function (resolve, reject) {
      var ta = el("textarea");
      ta.value = texto;
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) {}
      ta.remove();
      if (ok) resolve();
      else reject(new Error("copia"));
    });
  }

  /* ---------- navegação ---------- */
  // abas em grupos; o master abre na Visão geral, o representante em Provas
  function estruturaAbas() {
    var conteudo = ["avaliacoes", "aulas", "monitorias", "links", "disciplinas"];
    if (st.isMaster) {
      return [
        ["Administração", ["visao", "solicitacoes", "ciclo", "cursos", "globais", "confirmacoes"]],
        ["Turma", ["turma", "membros", "historico"]],
        ["Conteúdo da turma", conteudo],
      ];
    }
    return [
      ["Conteúdo da turma", conteudo],
      ["Turma", ["turma", "ciclo", "historico"]],
    ];
  }

  function abasPermitidas() {
    return estruturaAbas().reduce(function (todas, g) { return todas.concat(g[1]); }, []);
  }

  function abaPadrao() { return st.isMaster ? "visao" : "avaliacoes"; }

  function irParaAba(k) {
    if (k === st.tab) {
      fecharSecoes(true);
      return;
    }
    confirmarDescartar().then(function (ok) {
      if (!ok) return;
      st.tab = k;
      renderTabs();
      renderAba();
      // no celular o painel de abas fecha e o foco volta para a barra da seção
      if (secoesNoCelular()) {
        fecharSecoes(true);
        return;
      }
      var b = $("#tab-" + k);
      if (b) b.focus();
    });
  }

  /* ---------- painel de seções (celular e tablet, até 900px) ---------- */
  function secoesNoCelular() {
    return window.matchMedia("(max-width: 900px)").matches;
  }

  function secoesAbertas() {
    return $("#tabs").classList.contains("aberto");
  }

  function abrirSecoes(focarAtiva) {
    if (!secoesNoCelular() || secoesAbertas()) return;
    $("#tabs").classList.add("aberto");
    $("#secao-btn").setAttribute("aria-expanded", "true");
    if (!focarAtiva) return;
    var ativa = $("#tabs [role=tab][aria-selected=true]");
    if (ativa) ativa.focus({ preventScroll: true });
  }

  function fecharSecoes(devolverFoco) {
    if (!secoesAbertas()) return;
    $("#tabs").classList.remove("aberto");
    $("#secao-btn").setAttribute("aria-expanded", "false");
    if (devolverFoco) $("#secao-btn").focus({ preventScroll: true });
  }

  // texto da barra fechada: seção atual e, para o master, o contador de pedidos
  function atualizarBarraSecao() {
    var def = TABS[st.tab];
    if (!def) return;
    $("#secao-atual").textContent = def.label;
    var badge = $("#secao-badge");
    var n = st.isMaster ? pendentes : 0;
    badge.textContent = n ? String(n) : "";
    badge.classList.toggle("hidden", !n);
    var nome = "Seção: " + def.label + (n ? ", " + n + " pedidos pendentes" : "");
    $("#secao-btn").setAttribute("aria-label", nome + ". Mostrar as seções do painel");
  }

  function ligarSecoes() {
    $("#secao-btn").addEventListener("click", function () {
      if (secoesAbertas()) fecharSecoes(true);
      else abrirSecoes(true);
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key !== "Escape" || !secoesAbertas()) return;
      if (window.CDTour && window.CDTour.ativo()) return;
      if (document.querySelector("dialog[open]")) return;
      ev.preventDefault();
      fecharSecoes(true);
    });
    // toque fora fecha (durante o tour o painel é controlado pelo roteiro)
    document.addEventListener("click", function (ev) {
      if (!secoesAbertas() || (window.CDTour && window.CDTour.ativo())) return;
      if (ev.target.closest("#tabs, #secao-btn")) return;
      fecharSecoes(false);
    });
  }

  // abre outra turma já em uma aba específica (usado pela Visão geral e pelo Ciclo)
  function abrirTurma(id, aba) {
    confirmarDescartar().then(function (ok) {
      if (!ok) return;
      st.tab = aba || st.tab;
      selecionarTurma(id);
      $("#sel-turma").value = id;
    });
  }

  function construirAbas(nav, estrutura) {
    nav.textContent = "";
    nav.dataset.abas = abasPermitidas().join(",");
    estrutura.forEach(function (grupo) {
      var caixa = el("div", "adm-tabgrupo");
      caixa.setAttribute("role", "presentation");
      var nome = el("span", "adm-tabgrupo-nome", grupo[0]);
      nome.setAttribute("aria-hidden", "true");
      caixa.appendChild(nome);
      var botoes = el("div", "adm-tabgrupo-botoes");
      botoes.setAttribute("role", "presentation");
      grupo[1].forEach(function (k) {
        var b = el("button", "", TABS[k].label);
        if (TABS[k].curto) {
          // em tela estreita o chip usa o rótulo curto; o nome completo fica no aria-label
          b.textContent = "";
          b.appendChild(el("span", "tab-longo", TABS[k].label));
          b.appendChild(el("span", "tab-curto", TABS[k].curto));
          b.setAttribute("aria-label", TABS[k].label);
        }
        b.type = "button";
        b.id = "tab-" + k;
        b.setAttribute("role", "tab");
        b.setAttribute("aria-controls", "tab-body");
        b.dataset.tab = k;
        b.addEventListener("click", function () { irParaAba(k); });
        // setas só movem o foco; Enter ou Espaço abre a aba (sem consulta a cada tecla)
        b.addEventListener("keydown", function (ev) {
          var abas = Array.prototype.slice.call(nav.querySelectorAll("[role=tab]"));
          var i = abas.indexOf(b);
          var alvo = null;
          if (ev.key === "ArrowRight") alvo = abas[(i + 1) % abas.length];
          else if (ev.key === "ArrowLeft") alvo = abas[(i - 1 + abas.length) % abas.length];
          else if (ev.key === "Home") alvo = abas[0];
          else if (ev.key === "End") alvo = abas[abas.length - 1];
          if (!alvo) return;
          ev.preventDefault();
          abas.forEach(function (x) { x.tabIndex = -1; });
          alvo.tabIndex = 0;
          alvo.focus();
        });
        botoes.appendChild(b);
      });
      caixa.appendChild(botoes);
      nav.appendChild(caixa);
    });
  }

  // recria os botões só quando muda quem está logado; no resto só atualiza aria-selected
  function renderTabs() {
    var nav = $("#tabs");
    var permitidas = abasPermitidas();
    if (permitidas.indexOf(st.tab) < 0) st.tab = abaPadrao();
    if (nav.dataset.abas !== permitidas.join(",")) construirAbas(nav, estruturaAbas());
    Array.prototype.forEach.call(nav.querySelectorAll("[role=tab]"), function (b) {
      var sel = b.dataset.tab === st.tab;
      b.setAttribute("aria-selected", String(sel));
      b.tabIndex = sel ? 0 : -1;
    });
    atualizarBadge();
    atualizarBarraSecao();
    $("#tab-body").setAttribute("aria-labelledby", "tab-" + st.tab);
  }

  function renderAba() {
    st.seq++; // qualquer resposta ainda pendente de outra aba passa a ser ignorada
    if (abasPermitidas().indexOf(st.tab) < 0) {
      st.tab = abaPadrao();
      renderTabs();
    }
    var def = TABS[st.tab];
    if (st.tab === "visao") return renderVisao();
    if (st.tab === "cursos") return renderCursos();
    if (st.tab === "turma") return renderTurma();
    if (st.tab === "ciclo") return renderCiclo();
    if (st.tab === "solicitacoes") return renderSolicitacoes();
    if (st.tab === "membros") return renderMembros();
    if (st.tab === "historico") return renderHistorico();
    if (st.tab === "globais") return renderGlobais();
    if (st.tab === "confirmacoes") return renderConfirmacoes();
    if (st.tab === "links") return renderLinks();
    renderCrud(def);
  }

  function carregarDisciplinas() {
    var id = st.turma.id;
    return sb.from("disciplinas").select("id,nome").eq("turma_id", id).order("ordem").then(function (r) {
      if (r.error) throw r.error;
      if (st.turma && st.turma.id === id) st.disciplinas = r.data || [];
    });
  }

  /* tema do curso da turma ativa: fundo e pictograma; sem dado do curso, fica neutro.
     Só o atributo no <html>: não grava a escolha no localStorage do site público. */
  function aplicarTemaDoCurso() {
    var tema = window.CDTheme && window.CDTheme.curso;
    var icone = $("#adm-curso-ico");
    var curso = st.turma ? cursoPorId(st.turma.curso_id) : null;
    var chave = curso && tema && tema.chave ? tema.chave(curso) : "";
    if (chave) document.documentElement.setAttribute("data-curso", chave);
    else document.documentElement.removeAttribute("data-curso");
    if (!icone) return;
    icone.classList.toggle("hidden", !chave);
    if (chave) $("#adm-curso-uso").setAttribute("href", "assets/cursos.svg?v=9#cur-" + chave);
  }

  function selecionarTurma(id) {
    var turma = st.turmas.filter(function (t) { return t.id === id; })[0];
    if (!turma) return;
    st.turma = turma;
    var n = ++st.seq;
    var seletor = $("#sel-turma");
    seletor.disabled = true;
    aplicarTemaDoCurso();
    $("#lnk-site").href = "index.html?t=" + encodeURIComponent(turma.slug);
    atualizarBanner();
    $("#tab-body").textContent = "";
    $("#tab-body").appendChild(skeletons(3));
    carregarDisciplinas().then(function () {
      if (obsoleta(n)) return;
      renderTabs();
      renderAba();
    }).catch(function (e) {
      if (obsoleta(n)) return;
      renderTabs();
      erroAba($("#tab-body"), e, function () { selecionarTurma(id); });
    }).then(function () {
      seletor.disabled = false;
      preencherSeletor();
    });
  }

  /* ---------- seletor de turma (com busca e filtro) ---------- */
  // rótulo curto e sempre inteiro: "CC A · 2026.2" (o estado vai à parte)
  function nomeCurto(t) {
    return String(t.nome).replace(/\s+Turma\s+/i, " ");
  }

  function rotuloTurma(t) {
    return nomeCurto(t) + " · " + t.semestre;
  }

  function estadosDaTurma(t) {
    var estados = [];
    if (t.modo_ferias) estados.push("férias");
    if (t.limpeza_agendada_em) estados.push("limpeza agendada");
    if (!t.ativa) estados.push("oculta");
    return estados;
  }

  function semAcento(s) {
    return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  }

  function turmaPassaFiltro(t) {
    var filtro = $("#filtro-turma").value;
    var busca = semAcento($("#busca-turma").value.trim());
    if (filtro === "ativas" && !(t.ativa && !t.modo_ferias)) return false;
    if (filtro === "ferias" && !t.modo_ferias) return false;
    if (filtro === "limpeza" && !t.limpeza_agendada_em) return false;
    if (filtro === "ocultas" && t.ativa) return false;
    return !busca || semAcento(t.nome + " " + t.slug + " " + t.semestre).indexOf(busca) >= 0;
  }

  function preencherSeletor() {
    var s = $("#sel-turma");
    s.textContent = "";
    var atual = st.turma ? st.turma.id : "";
    var visiveis = st.turmas.filter(function (t) { return t.id === atual || turmaPassaFiltro(t); });
    visiveis.forEach(function (t) { s.appendChild(new Option(rotuloTurma(t), t.id)); });
    if (atual) s.value = atual;
    var estados = st.turma ? estadosDaTurma(st.turma) : [];
    $("#turma-estado").textContent = estados.join(" · ");
    $("#turma-estado").classList.toggle("hidden", !estados.length);
    desenharCombo();
  }

  /* ---------- busca de turma (combobox) ---------- */
  var combo = { aberta: false, ativa: -1, itens: [] };

  function desenharCombo() {
    var campo = $("#busca-turma");
    var lista = $("#lista-turma");
    var vazio = $("#busca-vazia");
    combo.itens = st.turmas.filter(turmaPassaFiltro);
    lista.textContent = "";
    combo.itens.forEach(function (t, i) {
      var li = el("li", "adm-combo-op" + (i === combo.ativa ? " ativa" : ""));
      li.id = "turma-op-" + t.id;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", String(!!st.turma && t.id === st.turma.id));
      li.appendChild(el("span", "", rotuloTurma(t)));
      var estados = estadosDaTurma(t);
      if (estados.length) li.appendChild(el("small", "muted", estados.join(" · ")));
      li.addEventListener("mousedown", function (ev) { ev.preventDefault(); });
      li.addEventListener("click", function () { escolherDoCombo(i); });
      lista.appendChild(li);
    });
    var temTexto = campo.value.trim() !== "" || $("#filtro-turma").value !== "todas";
    var semResultado = temTexto && !combo.itens.length;
    vazio.classList.toggle("hidden", !semResultado);
    vazio.textContent = semResultado ? "Nenhuma turma encontrada. Mude a busca ou o filtro." : "";
    lista.classList.toggle("hidden", !combo.aberta || !combo.itens.length);
    campo.setAttribute("aria-expanded", String(combo.aberta && combo.itens.length > 0));
    var ativa = combo.itens[combo.ativa];
    if (ativa) {
      campo.setAttribute("aria-activedescendant", "turma-op-" + ativa.id);
      var op = document.getElementById("turma-op-" + ativa.id);
      if (op && op.scrollIntoView) op.scrollIntoView({ block: "nearest" });
    } else {
      campo.removeAttribute("aria-activedescendant");
    }
  }

  function abrirCombo() {
    combo.aberta = true;
    // começa com a turma atual destacada
    combo.ativa = -1;
    combo.itens = st.turmas.filter(turmaPassaFiltro);
    combo.itens.forEach(function (t, i) { if (st.turma && t.id === st.turma.id) combo.ativa = i; });
    desenharCombo();
  }

  function fecharCombo() {
    combo.aberta = false;
    combo.ativa = -1;
    desenharCombo();
  }

  function escolherDoCombo(i) {
    var t = combo.itens[i];
    if (!t) return;
    $("#busca-turma").value = "";
    fecharCombo();
    if (st.turma && t.id !== st.turma.id) trocarTurma(t.id);
    else preencherSeletor();
  }

  function ligarCombo() {
    var campo = $("#busca-turma");
    campo.addEventListener("focus", function () { if (!combo.aberta) abrirCombo(); });
    campo.addEventListener("click", function () { if (!combo.aberta) abrirCombo(); });
    campo.addEventListener("blur", function () { setTimeout(fecharCombo, 120); });
    campo.addEventListener("input", function () {
      combo.aberta = true;
      combo.ativa = -1;
      preencherSeletor();
      anunciar(combo.itens.length + (combo.itens.length === 1 ? " turma encontrada" : " turmas encontradas"));
    });
    campo.addEventListener("keydown", function (ev) {
      var total = combo.itens.length;
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault();
        if (!combo.aberta) { abrirCombo(); return; }
        if (!total) return;
        var passo = ev.key === "ArrowDown" ? 1 : -1;
        combo.ativa = (combo.ativa + passo + total) % total;
        desenharCombo();
      } else if (ev.key === "Home" && combo.aberta && total) {
        ev.preventDefault();
        combo.ativa = 0;
        desenharCombo();
      } else if (ev.key === "End" && combo.aberta && total) {
        ev.preventDefault();
        combo.ativa = total - 1;
        desenharCombo();
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        if (!total) return;
        escolherDoCombo(combo.ativa >= 0 ? combo.ativa : 0);
      } else if (ev.key === "Escape") {
        if (combo.aberta) ev.stopPropagation();
        campo.value = "";
        fecharCombo();
        preencherSeletor();
      }
    });
    $("#filtro-turma").addEventListener("change", function () {
      combo.ativa = -1;
      preencherSeletor();
    });
  }

  // troca de turma com aviso de alterações não salvas
  // esmaece a borda das abas (celular) do lado em que ainda há mais para rolar
  function trocarTurma(id) {
    return confirmarDescartar().then(function (ok) {
      if (!ok) { $("#sel-turma").value = st.turma.id; return; }
      selecionarTurma(id);
    });
  }

  /* ---------- pendências (master) ---------- */
  var pendTimer;

  function pintarFaixaPendencias() {
    var f = $("#faixa-pend");
    var mostrar = st.isMaster && pendentes > 0;
    f.classList.toggle("hidden", !mostrar);
    if (mostrar) {
      $("#faixa-pend-txt").textContent = pendentes === 1 ? "1 pedido de acesso pendente" : pendentes + " pedidos de acesso pendentes";
    }
  }

  function atualizarPendencias() {
    if (!st.isMaster || !st.user) return Promise.resolve();
    var user = st.user;
    return Promise.resolve(
      sb.from("solicitacoes").select("id", { count: "exact", head: true }).eq("status", "pendente")
    ).then(function (x) {
      if (st.user !== user) return;
      if (x.error) {
        if (ehSessaoExpirada(x.error)) encerrarPorExpiracao();
        return;
      }
      atualizarBadge(x.count || 0);
      // com a aba Pedidos aberta, a lista também se atualiza (sem perder a seleção)
      if (st.tab === "solicitacoes" && st.atualizarPedidos) return st.atualizarPedidos();
    }).catch(function (e) {
      if (ehSessaoExpirada(e)) encerrarPorExpiracao();
      console.error("[admin] pendências", e);
    });
  }

  function iniciarPendencias() {
    clearInterval(pendTimer);
    pintarFaixaPendencias();
    pendTimer = setInterval(atualizarPendencias, 60000);
  }

  /* ---------- atalhos de teclado ---------- */
  var ATALHOS = [
    ["/", "Buscar turma"],
    ["g depois v", "Visão geral (master)"],
    ["g depois p", "Pedidos (master)"],
    ["g depois t", "Dados da turma"],
    ["g depois m", "Membros (master)"],
    ["g depois c", "Ciclo do semestre"],
    ["g depois h", "Histórico"],
    ["Ctrl + S", "Salvar a linha ou o formulário em que você está"],
    ["T", "Rever o tour do painel"],
    ["?", "Mostrar esta ajuda"],
  ];

  function abrirAjuda() {
    return cdDialog(false, function (box, fechar, id, dlg) {
      dlgCabecalho(box, dlg, id, "Atalhos de teclado",
        "Funcionam quando o cursor não está dentro de um campo de texto.");
      var lista = el("dl", "cd-atalhos");
      ATALHOS.forEach(function (a) {
        lista.appendChild(el("dt", "", a[0]));
        lista.appendChild(el("dd", "", a[1]));
      });
      box.appendChild(lista);
      var acoes = el("div", "cd-dlg-acoes");
      var ok = el("button", "btn btn-primary", "Fechar");
      ok.type = "button";
      ok.addEventListener("click", function () { fechar(true); });
      acoes.appendChild(ok);
      box.appendChild(acoes);
      ok.setAttribute("autofocus", "");
    });
  }

  function ligarAtalhos() {
    var esperandoG = 0;
    document.addEventListener("keydown", function (ev) {
      if (!st.user || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (document.querySelector("dialog[open]")) return;
      var alvo = ev.target;
      var tag = alvo && alvo.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (alvo && alvo.isContentEditable)) return;
      if (ev.key === "/") {
        ev.preventDefault();
        var busca = $("#busca-turma");
        (busca.offsetParent ? busca : $("#sel-turma")).focus();
        return;
      }
      if (ev.key === "?") {
        ev.preventDefault();
        abrirAjuda();
        return;
      }
      if (esperandoG && Date.now() - esperandoG < 1200) {
        esperandoG = 0;
        var destino = { v: "visao", p: "solicitacoes", t: "turma", h: "historico", c: "ciclo", m: "membros" }[ev.key];
        if (destino && abasPermitidas().indexOf(destino) >= 0) {
          ev.preventDefault();
          irParaAba(destino);
        }
        return;
      }
      if (ev.key === "t" || ev.key === "T") {
        ev.preventDefault();
        reverTour();
        return;
      }
      if (ev.key === "g") esperandoG = Date.now();
    });
  }

  /* ---------- tour guiado ---------- */
  // o tour só destaca as abas: não troca de aba, não clica em nada e não mexe em formulários
  var TOUR_REP = "rep-painel";
  var TOUR_MASTER = "master-painel";

  function passoTour(alvo, titulo, texto) {
    var passo = { alvo: alvo, titulo: titulo, texto: texto, posicao: alvo ? "bottom" : "center" };
    var ehAba = !!alvo && alvo.indexOf("#tab-") === 0;
    // no celular as abas moram no painel de seções: abre nos passos de aba, fecha nos outros
    passo.antes = function () { return ajustarSecoesDoTour(ehAba); };
    return passo;
  }

  function ajustarSecoesDoTour(abrir) {
    if (!secoesNoCelular()) return null;
    if (st.tourSecaoAntes == null) st.tourSecaoAntes = secoesAbertas();
    if (abrir) abrirSecoes(false);
    else fecharSecoes(false);
    return new Promise(function (resolve) { setTimeout(resolve, 80); });
  }

  // ao fechar o tour, o painel de seções volta ao estado em que estava
  function restaurarSecoesDoTour() {
    if (st.tourSecaoAntes == null) return;
    if (st.tourSecaoAntes) abrirSecoes(false);
    else fecharSecoes(false);
    st.tourSecaoAntes = null;
  }

  function roteiroRepPainel() {
    return {
      chave: TOUR_REP,
      versao: 1,
      passos: [
        passoTour(null, "Bem-vindo(a) ao painel",
          "Aqui você mantém a sua turma em dia. " +
          "O que você salva aparece no site para os alunos."),
        passoTour("#sel-turma", "Sua turma",
          "Você edita só a sua turma. Cada turma tem 2 representantes. " +
          "Se cuidar de mais de uma, troque aqui."),
        passoTour("#tab-avaliacoes", "Provas",
          "Cadastre data, disciplina, tipo, horário e sala. " +
          "Para provas parecidas, use duplicar e mude só o que for diferente."),
        passoTour("#tab-aulas", "Grade",
          "Monte as aulas da semana: dia, início, fim, disciplina e sala. " +
          "Marque \"Online\" ou \"Ver grupo\" quando precisar."),
        passoTour("#tab-monitorias", "Monitorias",
          "Cadastre disciplina, dia, horário e sala. O aluno vê tudo na página da turma."),
        passoTour("#tab-links", "Links",
          "Os atalhos que aparecem para os alunos. " +
          "Dê um nome, cole o endereço e escolha a ordem."),
        passoTour("#tab-disciplinas", "Disciplinas",
          "Comece por aqui: provas, aulas e monitorias usam esta lista. " +
          "Atenção: excluir uma disciplina apaga o que está ligado a ela."),
        passoTour("#tab-turma", "Dados da turma",
          "Coloque o link do grupo de WhatsApp e ative o \"Modo férias\" " +
          "quando o semestre pausar."),
        passoTour("#tab-ciclo", "Ciclo do semestre",
          "Baixe o backup, ative as férias e acompanhe a limpeza do fim do período, " +
          "que acontece 48 horas depois do aviso."),
        passoTour("#tab-historico", "Histórico",
          "Toda alteração fica registrada, com quem fez e quando. " +
          "Isso protege você e a sua dupla."),
        passoTour("#btn-ajuda", "Atalhos de teclado",
          "Toque no \"?\" para ver os atalhos. " +
          "No computador, você também pode apertar a tecla ?."),
        passoTour("#lnk-site", "Veja como o aluno vê",
          "Abra o site da turma para conferir o resultado. " +
          "De lá, copie o link ou mostre o QR Code na sala."),
        passoTour("#tour-replay-painel", "Tour concluído",
          "Para rever este tour, toque em \"Ver o tour de novo\" ao lado do \"?\"."),
      ],
    };
  }

  function roteiroMasterPainel() {
    return {
      chave: TOUR_MASTER,
      versao: 1,
      passos: [
        passoTour("#tab-visao", "Visão geral",
          "Veja todas as turmas de uma vez. " +
          "Dá para abrir uma turma direto na aba que você quiser."),
        passoTour("#faixa-pend", "Pedidos pendentes",
          "Esta faixa avisa quando alguém pede acesso. Toque em \"Ver pedidos\" para analisar."),
        passoTour("#tab-solicitacoes", "Pedidos",
          "Aprove ou recuse os pedidos de acesso. Cada turma aceita no máximo 2 representantes."),
        passoTour("#tab-membros", "Membros",
          "Veja quem tem acesso a cada turma. Aqui você também pode tirar o acesso de alguém."),
        passoTour("#tab-cursos", "Cursos",
          "Gerencie os cursos que organizam as turmas no seletor do site."),
        passoTour("#tab-globais", "Links globais",
          "Cadastre os atalhos que aparecem em todas as turmas, como o Manual do Estudante. " +
          "Cada turma escolhe a posição deles."),
        passoTour("#tab-ciclo", "Ciclo do semestre",
          "Faça a virada de semestre e crie o novo período. " +
          "Antes de limpar, o sistema guarda um backup automático por 30 dias."),
        passoTour("#tab-historico", "Desfazer e voltar turma",
          "No histórico, você pode desfazer uma alteração ou voltar a turma para um momento " +
          "anterior. O próprio desfazer também fica registrado."),
        passoTour(null, "Pronto",
          "Esse é o poder extra do administrador. " +
          "Para rever, toque em \"Ver o tour de novo\"."),
      ],
    };
  }

  // o painel está pronto quando há abas na tela e nenhuma lista ainda carregando
  function painelProntoParaTour() {
    var painel = $("#view-panel");
    var turma = $("#view-turma");
    if (!st.user || painel.classList.contains("hidden") || turma.classList.contains("hidden")) {
      return false;
    }
    return !!$("#tabs [role=tab]") && !$("#tab-body [aria-busy=true]");
  }

  function aguardarPainelParaTour(user) {
    return new Promise(function (resolve) {
      var inicio = Date.now();
      (function checar() {
        if (st.user !== user) return resolve(false);
        if (painelProntoParaTour()) return resolve(true);
        if (Date.now() - inicio > 8000) return resolve(false);
        setTimeout(checar, 150);
      })();
    });
  }

  // outro usuário na mesma aba precisa poder ver o tour sem recarregar
  function liberarTourDaSessao() {
    if (!window.CDTour) return;
    st.tourAgendadoPara = null;
    window.CDTour.liberarSessao(TOUR_REP);
    window.CDTour.liberarSessao(TOUR_MASTER);
  }

  function iniciarTourMaster(forcar) {
    if (!st.user || !st.isMaster) return Promise.resolve(false);
    return window.CDTour.talvezIniciar(roteiroMasterPainel(), {
      forcar: forcar,
      aoFechar: restaurarSecoesDoTour,
    });
  }

  // representante: só o tour do painel. Master: o do painel e, em seguida, o de administrador
  function iniciarTourPainel(forcar) {
    var CD = window.CDTour;
    if (!CD || CD.ativo()) return Promise.resolve(false);
    var encadear = st.isMaster;
    if (forcar) toast("Combinado. O tour começa do início.");
    return CD.talvezIniciar(roteiroRepPainel(), {
      forcar: forcar,
      aoFechar: function (motivo) {
        if (encadear && motivo === "concluido") {
          setTimeout(function () { iniciarTourMaster(forcar); }, 200);
          return;
        }
        // quem pulou o primeiro não precisa ver o segundo logo em seguida
        if (encadear && !forcar) CD.marcarVisto(TOUR_MASTER, 1);
        restaurarSecoesDoTour();
      },
    }).then(function (iniciou) {
      // master que já viu o tour de representante vê só o de administrador
      if (!iniciou && encadear && !forcar && CD.jaVisto(TOUR_REP)) return iniciarTourMaster(false);
      if (!iniciou) restaurarSecoesDoTour();
      return iniciou;
    });
  }

  // primeira vez logado (ou ?tour=1): espera o painel carregar e sem diálogo aberto
  function agendarTourInicial(user) {
    if (!window.CDTour || st.tourAgendadoPara === user.id) return;
    liberarTourDaSessao();
    st.tourAgendadoPara = user.id;
    var forcar = /[?&]tour=1(&|$)/.test(location.search);
    aguardarPainelParaTour(user).then(function (pronto) {
      if (!pronto) return;
      if (forcar && window.history.replaceState) {
        var url = location.pathname + location.search.replace(/([?&])tour=1(&|$)/, "$1")
          .replace(/[?&]$/, "") + location.hash;
        window.history.replaceState(null, "", url);
      }
      iniciarTourPainel(forcar);
    });
  }

  function reverTour() {
    if (!st.user || !window.CDTour || window.CDTour.ativo()) return;
    if (document.querySelector("dialog[open]")) return;
    iniciarTourPainel(true);
  }

  /* ---------- sessão ---------- */
  // lista de cursos: uma consulta só por sessão do navegador
  function carregarCursos() {
    if (st.cursosPromise) return st.cursosPromise;
    st.cursosPromise = Promise.resolve(sb.from("cursos").select("*").order("ordem")).then(function (x) {
      if (x.error) throw x.error;
      st.cursos = x.data || [];
    }).catch(function (e) {
      console.error("[admin] cursos", e);
      st.cursosPromise = null;
    });
    return st.cursosPromise;
  }

  // limpa a tela do painel (nada do master ou da turma anterior pode sobrar)
  function limparPainel() {
    $("#tab-body").textContent = "";
    var abas = $("#tabs");
    abas.textContent = "";
    delete abas.dataset.abas;
    $("#sel-turma").textContent = "";
    $("#sel-turma").disabled = false;
    $("#who").textContent = "";
    $("#banner-ciclo").classList.add("hidden");
    $("#banner-txt").textContent = "";
    $("#sql-master").textContent = "";
    $("#sem-email").textContent = "";
    show("#view-semacesso", false);
    show("#view-turma", false);
    document.documentElement.removeAttribute("data-curso");
    var icone = $("#adm-curso-ico");
    if (icone) icone.classList.add("hidden");
    $("#faixa-pend").classList.add("hidden");
    $("#aviso-confirmar").classList.add("hidden");
    $("#turmabar").classList.add("hidden");
    $("#busca-turma").value = "";
    $("#filtro-turma").value = "todas";
    $("#toast").className = "adm-toast";
    $("#toast").textContent = "";
    $("#toast-erro").className = "adm-toast erro";
    $("#toast-erro").textContent = "";
  }

  function entrarNoPainel(user) {
    st.user = user;
    $("#who").textContent = user.email;
    show("#view-login", false);
    show("#view-recuperar", false);
    show("#view-panel", true);

    show("#view-semacesso", false);
    $("#sem-erro").classList.add("hidden");
    $("#sem-titulo").textContent = "Sua conta ainda não tem acesso a nenhuma turma";
    $("#sem-master").classList.remove("hidden");
    var rt = $("#sem-retry");
    if (rt) rt.remove();

    // tudo em paralelo: cursos, perfil, vínculos, turmas e pedidos pendentes
    Promise.all([
      sb.from("perfis").select("is_master").eq("id", user.id).maybeSingle(),
      sb.from("membros").select("turma_id").eq("user_id", user.id),
      sb.from("turmas").select("*").order("criado_em"),
      sb.from("solicitacoes").select("id", { count: "exact", head: true }).eq("status", "pendente"),
      carregarCursos(),
    ]).then(function (res) {
      if (st.user !== user) return; // a pessoa saiu enquanto carregava
      // erro de rede/permissão NÃO pode virar "sem acesso": falha em voz alta
      if (res[0].error) throw res[0].error;
      if (res[1].error) throw res[1].error;
      if (res[2].error) throw res[2].error;
      st.isMaster = !!(res[0].data && res[0].data.is_master);
      var ids = (res[1].data || []).map(function (m) { return m.turma_id; });
      st.turmas = (res[2].data || []).filter(function (t) { return st.isMaster || ids.indexOf(t.id) >= 0; });
      pendentes = st.isMaster && !res[3].error ? res[3].count || 0 : 0;
      st.tab = abaPadrao();
      $("#turmabar").classList.toggle("hidden", !(st.isMaster && st.turmas.length > 1));
      iniciarPendencias();
      verificarConfirmacao(user);
      var tem = st.turmas.length > 0;
      show("#view-semacesso", !tem);
      show("#view-turma", tem);
      $("#sel-turma").classList.toggle("hidden", !tem);
      $("#lnk-site").classList.toggle("hidden", !tem);
      if (!tem) return semAcesso(user);
      preencherSeletor();
      selecionarTurma(st.turmas[0].id);
      agendarTourInicial(user);
    }).catch(function (e) {
      if (st.user !== user) return;
      console.error("[admin] entrar", e);
      if (ehSessaoExpirada(e)) return encerrarPorExpiracao();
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
        var b = el("button", "btn btn-primary", "Tentar de novo");
        b.type = "button";
        b.id = "sem-retry";
        b.addEventListener("click", function () { st.user = null; entrarNoPainel(user); });
        err.parentNode.insertBefore(b, $("#sem-master"));
      }
    });
  }

  function semAcesso(user) {
    $("#sem-email").textContent = user.email;
    $("#sem-status").textContent =
      "Peça a um representante ou ao administrador para liberar sua turma, com o e-mail ";
    $("#sem-status").appendChild(el("strong", "", user.email));
    $("#sem-status").appendChild(document.createTextNode("."));
    Promise.resolve(sb.from("solicitacoes").select("status,nome").eq("user_id", user.id).maybeSingle())
      .then(function (x) {
        if (x.error) throw x.error;
        var s = x.data && x.data.status;
        if (s === "pendente") {
          $("#sem-status").textContent = "Seu pedido chegou e está esperando aprovação. Você não precisa enviar de novo.";
        } else if (s === "recusado") {
          $("#sem-status").textContent = "Seu pedido foi recusado. Fale com o representante da sua turma para entender o motivo.";
        }
      }).catch(function (e) { console.error("[admin] solicitacoes", e); });
    // o e-mail vem do Auth; vai em textContent (sem HTML) e aspas simples são escapadas no SQL
    $("#sql-master").textContent =
      "update public.perfis set is_master = true\nwhere email = '" + String(user.email).replace(/'/g, "''") + "';";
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
    // link de recuperação de senha chega com #...type=recovery
    st.recuperando = /type=recovery/.test(location.hash);
    sb = window.supabase.createClient(S.url, S.anonKey);

    var bb = $("#banner-bkp");
    bb.addEventListener("click", function () {
      comBotao(bb, function () { return baixarBackup(bannerTurma); });
    });
    $("#sel-turma").addEventListener("change", function (e) { trocarTurma(e.target.value); });
    ligarCombo();
    $("#faixa-pend-ir").addEventListener("click", function () { irParaAba("solicitacoes"); });
    $("#btn-ajuda").addEventListener("click", abrirAjuda);
    $("#tour-replay-painel").addEventListener("click", reverTour);
    ligarSecoes();
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) atualizarPendencias();
    });
    ligarAtalhos();
    $("#btn-sair").addEventListener("click", function () {
      confirmarDescartar().then(function (ok) {
        if (!ok) return;
        Promise.resolve(sb.auth.signOut()).catch(function (e) { toast(erroMsg(e), true); });
      });
    });
    window.addEventListener("beforeunload", function (ev) {
      if (!temAlteracao()) return;
      ev.preventDefault();
      ev.returnValue = "";
    });

    var msg = $("#login-msg");
    function aviso(tipo, texto) {
      msg.textContent = "";
      msg.className = "msg" + (tipo ? " msg-" + tipo : "");
      if (!texto) return;
      msg.insertAdjacentHTML("afterbegin", tipo === "error" ? ICO.erro : tipo === "ok" ? ICO.ok : "");
      msg.appendChild(document.createTextNode(texto));
    }

    // "mostrar senha" no login
    var verSenha = $("#btn-ver-senha");
    verSenha.addEventListener("click", function () {
      var campo = $("#login-senha");
      var visivel = campo.type === "password";
      campo.type = visivel ? "text" : "password";
      verSenha.textContent = visivel ? "Ocultar" : "Mostrar";
      verSenha.setAttribute("aria-pressed", String(visivel));
    });

    // depois de "muitas tentativas" o botão espera 60 s
    var bloqueado = false;
    function esperarLogin(segundos) {
      var btn = $("#btn-entrar");
      bloqueado = true;
      btn.disabled = true;
      (function passo() {
        if (segundos <= 0) {
          bloqueado = false;
          btn.disabled = false;
          btn.textContent = "Entrar";
          return;
        }
        btn.textContent = "Aguarde " + segundos + "s";
        segundos--;
        setTimeout(passo, 1000);
      })();
    }

    function textoErroLogin(erro) {
      var texto = erro.message || "";
      if (erro.status === 429 || erro.code === "over_request_rate_limit") {
        esperarLogin(60);
        return "Muitas tentativas. Aguarde um minuto e tente de novo.";
      }
      if (erro.code === "email_not_confirmed" || /email not confirmed/i.test(texto)) {
        return "Seu e-mail ainda não foi confirmado. Abra o e-mail de confirmação e clique no link.";
      }
      if (erro.code === "invalid_credentials" || /invalid login credentials/i.test(texto)) {
        return "E-mail ou senha incorretos. Confira e tente de novo.";
      }
      return "Não conseguimos entrar agora. Tente de novo em instantes.";
    }

    $("#form-login").addEventListener("submit", function (e) {
      e.preventDefault();
      if (bloqueado) return;
      var email = $("#login-email").value.trim();
      var senha = $("#login-senha").value;
      if (!email || !senha) { aviso("error", "Digite e-mail e senha para entrar."); return; }
      var btn = $("#btn-entrar");
      aviso("info", "Entrando…");
      comBotao(btn, function () {
        return sb.auth.signInWithPassword({ email: email, password: senha }).then(function (r) {
          if (r.error) {
            console.error("[admin] login", r.error);
            aviso("error", textoErroLogin(r.error));
          } else aviso("", "");
        });
      }).then(function () {
        if (bloqueado) btn.disabled = true;
        // erro de rede já virou toast; limpa o "Entrando…"
        if (msg.textContent === "Entrando…") aviso("error", "Não conseguimos entrar agora. Tente de novo em instantes.");
      });
    });

    $("#btn-esqueci").addEventListener("click", function () {
      var email = $("#login-email").value.trim();
      if (!email) {
        aviso("error", "Digite seu e-mail no campo acima para receber o link.");
        $("#login-email").focus();
        return;
      }
      var btn = $("#btn-esqueci");
      comBotao(btn, function () {
        var destino = location.href.split("?")[0].split("#")[0];
        return sb.auth.resetPasswordForEmail(email, { redirectTo: destino }).then(function (r) {
          if (r.error) {
            console.error("[admin] reset", r.error);
            aviso("error", r.error.status === 429
              ? "Muitas tentativas. Aguarde um minuto e tente de novo."
              : "Não conseguimos enviar o e-mail agora. Tente de novo em instantes.");
          } else aviso("ok", "Enviamos um link para redefinir sua senha. Veja sua caixa de entrada e o spam.");
        });
      });
    });

    /* ---- nova senha (link de recuperação) ---- */
    var recMsg = $("#rec-msg");
    function avisoRec(tipo, texto) {
      recMsg.textContent = "";
      recMsg.className = "msg" + (tipo ? " msg-" + tipo : "");
      if (!texto) return;
      recMsg.insertAdjacentHTML("afterbegin", tipo === "error" ? ICO.erro : tipo === "ok" ? ICO.ok : "");
      recMsg.appendChild(document.createTextNode(texto));
    }
    function mostrarRecuperar() {
      show("#view-login", false);
      show("#view-panel", false);
      show("#view-recuperar", true);
      $("#rec-senha").focus();
    }
    $("#form-recuperar").addEventListener("submit", function (e) {
      e.preventDefault();
      var a = $("#rec-senha").value;
      var b = $("#rec-senha2").value;
      if (a.length < 8) { avisoRec("error", "A senha precisa ter pelo menos 8 caracteres."); return; }
      if (a !== b) { avisoRec("error", "As duas senhas não são iguais."); return; }
      comBotao($("#btn-rec"), function () {
        return sb.auth.updateUser({ password: a }).then(function (r) {
          if (r.error) {
            console.error("[admin] updateUser", r.error);
            avisoRec("error", r.error.code === "same_password"
              ? "Escolha uma senha diferente da anterior."
              : "Não conseguimos salvar a nova senha. Peça um novo link e tente de novo.");
            return;
          }
          st.recuperando = false;
          history.replaceState(null, "", location.pathname + location.search);
          $("#rec-senha").value = "";
          $("#rec-senha2").value = "";
          avisoRec("", "");
          toast("Senha alterada");
          return Promise.resolve(sb.auth.getSession()).then(function (s) {
            if (s.data.session) entrarNoPainel(s.data.session.user);
            else { show("#view-recuperar", false); show("#view-login", true); }
          });
        });
      });
    });
    $("#btn-rec-cancelar").addEventListener("click", function () {
      st.recuperando = false;
      history.replaceState(null, "", location.pathname + location.search);
      Promise.resolve(sb.auth.signOut()).catch(function () {});
      show("#view-recuperar", false);
      show("#view-login", true);
    });

    sb.auth.onAuthStateChange(function (ev, session) {
      if (ev === "PASSWORD_RECOVERY") {
        st.recuperando = true;
        mostrarRecuperar();
        return;
      }
      if (session && session.user) {
        if (st.recuperando) return; // antes de definir a nova senha não abre o painel
        if (!st.user || st.user.id !== session.user.id) entrarNoPainel(session.user);
        return;
      }
      if (st.recuperando) return;
      // saiu (ou a sessão acabou): nada da conta anterior pode ficar na tela
      if (window.CDTour) window.CDTour.parar();
      liberarTourDaSessao();
      zerarEstado();
      limparPainel();
      show("#view-panel", false);
      show("#view-login", true);
      $("#login-senha").value = "";
      if (st.avisoLogin) {
        aviso("error", st.avisoLogin);
        st.avisoLogin = "";
      }
    });
    Promise.resolve(sb.auth.getSession()).then(function (r) {
      if (!r.data.session && !st.recuperando) show("#view-login", true);
      // link de recuperação inválido ou vencido: o evento nunca chega
      if (st.recuperando) {
        setTimeout(function () {
          if (!st.recuperando || !$("#view-recuperar").classList.contains("hidden")) return;
          st.recuperando = false;
          show("#view-login", true);
          aviso("error", "Esse link de recuperação não vale mais. Peça um novo em “Esqueci minha senha”.");
        }, 3000);
      }
    }).catch(function (e) {
      console.error("[admin] getSession", e);
      mostrarOffline("Não foi possível conectar ao servidor. Verifique sua internet e recarregue a página. Se continuar, avise o representante.");
    });
  }

  $("#btn-retry").addEventListener("click", function () { location.reload(); });
  // tema: theme.js (compartilhado) já aplicou data-theme no <html> e liga [data-theme-toggle]
  iniciar();
})();

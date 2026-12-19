/* cadastro.js — aluno pede acesso. Os dados vão em user_metadata e o
   trigger do banco cria a solicitação (funciona mesmo com confirmação de e-mail). */
(function () {
  var S = window.SUPABASE || {};
  var $ = function (s) { return document.querySelector(s); };
  var DOMINIO = "cesar.school";
  var sb = null;

  var ICO_ERRO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 7v6M12 16.5v.01"/></svg>';

  /* ---------- mensagem de status (com ícone) ---------- */
  function status(msg, tipo) {
    var p = $("#c-msg-status");
    p.textContent = "";
    p.className = "msg" + (tipo ? " msg-" + tipo : "");
    if (!msg) return;
    if (tipo === "error") p.insertAdjacentHTML("afterbegin", ICO_ERRO);
    p.appendChild(document.createTextNode(msg));
  }

  /* ---------- servidor indisponível ---------- */
  function offline(msg) {
    $("#c-offline-txt").textContent = msg;
    $("#c-offline").classList.remove("hidden");
    $("#c-enviar").disabled = true;
    $("#form-cad").classList.add("hidden");   // sem servidor não há o que preencher
  }
  $("#c-retry").addEventListener("click", function () { location.reload(); });

  if (!window.supabase || !window.supabase.createClient || !S.url || !S.anonKey) {
    offline("Não foi possível conectar ao servidor. Verifique sua internet e recarregue a página. Se continuar, avise o representante.");
    if (!S.url || !S.anonKey) console.error("[cadastro] supabase-config.js sem url/anonKey.");
  } else {
    sb = window.supabase.createClient(S.url, S.anonKey);
  }

  /* ---------- rascunho: sobrevive a recarregar a página; expira depois de 30 min ----------
     Guarda só nome, curso, ingresso e turma. Nunca senha, e-mail, telefone,
     matrícula nem mensagem (dados pessoais não ficam no navegador). */
  var CHAVE = "centraldesk:cadastro-rascunho";
  var VALIDADE = 30 * 60 * 1000;
  var CAMPOS = ["#c-nome", "#c-curso", "#c-ingresso", "#c-letra"];

  function lerRascunho() {
    try {
      var d = JSON.parse(localStorage.getItem(CHAVE) || "null");
      if (!d || Date.now() - d.t > VALIDADE) { localStorage.removeItem(CHAVE); return null; }
      return d.v;
    } catch (e) { return null; }
  }
  var cursoCarregado = false;      // até a lista de cursos chegar, preserva o curso já salvo
  var rascunhoInicial = lerRascunho();
  function salvarRascunho() {
    var v = {};
    CAMPOS.forEach(function (id) { v[id] = $(id).value; });
    if (!cursoCarregado) v["#c-curso"] = (rascunhoInicial && rascunhoInicial["#c-curso"]) || "";
    try { localStorage.setItem(CHAVE, JSON.stringify({ t: Date.now(), v: v })); } catch (e) {}
  }
  function aplicarRascunho(ids) {
    var v = lerRascunho();
    if (!v) return;
    ids.forEach(function (id) { if (v[id] != null) $(id).value = v[id]; });
  }

  /* ---------- cursos (catálogo no banco, leitura pública), agrupados por nível ---------- */
  var NIVEIS = { graduacao: "Graduação", especializacao: "Especialização", pos: "Mestrado e Doutorado", curta: "Cursos de curta duração" };
  var selCurso = $("#c-curso");
  selCurso.appendChild(new Option("Escolha seu curso…", ""));

  function carregarCursos() {
    if (!sb) return;
    sb.from("cursos").select("id,nivel,sigla,nome,ordem").eq("ativo", true).order("ordem").then(function (r) {
      if (r.error) throw r.error;
      (r.data || []).forEach(function (c) { cursosPorId[c.id] = c; });
      Object.keys(NIVEIS).forEach(function (n) {
        var grupo = document.createElement("optgroup");
        grupo.label = NIVEIS[n];
        (r.data || []).filter(function (c) { return c.nivel === n; }).forEach(function (c) {
          grupo.appendChild(new Option((c.sigla ? c.sigla + " – " : "") + c.nome, c.id));
        });
        if (grupo.children.length) selCurso.appendChild(grupo);
      });
      aplicarRascunho(["#c-curso"]);
      cursoCarregado = true;
      previaDoCurso();
    }).catch(function (e) {
      console.error("[cadastro] cursos:", e);
      offline("Não conseguimos carregar a lista de cursos. Recarregue a página.");
    });
  }

  /* prévia do tema do curso: só o atributo no <html>, sem gravar no localStorage do site */
  var cursosPorId = {};
  function previaDoCurso() {
    var tema = window.CDTheme && window.CDTheme.curso;
    var raiz = document.documentElement;
    var caixa = $("#c-previa");
    var curso = cursosPorId[selCurso.value];
    var chave = curso && tema && tema.chave ? tema.chave(curso) : "";
    if (chave) raiz.setAttribute("data-curso", chave);
    else raiz.removeAttribute("data-curso");
    caixa.classList.toggle("hidden", !chave);
    if (!chave) return;
    $("#c-previa-uso").setAttribute("href", "assets/cursos.svg?v=9#cur-" + chave);
    $("#c-previa-txt").textContent = curso.nome;
  }

  // começa neutro: o theme.js pode ter lido um curso lembrado do site público
  document.documentElement.removeAttribute("data-curso");
  selCurso.addEventListener("change", previaDoCurso);
  carregarCursos();

  // semestres de ingresso: do mais recente para o mais antigo
  var selIng = $("#c-ingresso");
  selIng.appendChild(new Option("Escolha o semestre…", ""));
  // só semestres que já começaram (o 2º semestre começa em julho)
var hoje = new Date();
  for (var ano = hoje.getFullYear(); ano >= 2020; ano--) {
    [2, 1].forEach(function (s) {
      if (ano === hoje.getFullYear() && s === 2 && hoje.getMonth() < 6) return;
      selIng.appendChild(new Option(ano + "." + s, ano + "." + s));
    });
  }

  aplicarRascunho(CAMPOS.filter(function (id) { return id !== "#c-curso"; }));
  CAMPOS.forEach(function (id) {
    $(id).addEventListener("input", salvarRascunho);
    $(id).addEventListener("change", salvarRascunho);
  });

  /* ---------- validação inline ---------- */
  var REGRAS = [
    { id: "#c-nome", err: "#e-nome", msg: "Coloque nome e sobrenome.", ok: function (v) { return v.trim().split(/\s+/).filter(Boolean).length >= 2 && v.trim().length >= 5; } },
    { id: "#c-email", err: "#e-email", vazio: "Informe seu e-mail.", msg: "Esse e-mail parece errado. Confira se tem @ e o domínio.", ok: function (v) { return /^\S+@\S+\.\S+$/.test(v.trim()); } },
    { id: "#c-curso", err: "#e-curso", msg: "Escolha o seu curso na lista.", ok: function (v) { return !!v; } },
    { id: "#c-ingresso", err: "#e-ingresso", msg: "Escolha o semestre em que você entrou.", ok: function (v) { return !!v; } },
    { id: "#c-senha", err: "#e-senha", msg: "A senha precisa ter pelo menos 8 caracteres.", ok: function (v) { return v.length >= 8; } },
    { id: "#c-senha2", err: "#e-senha2", vazio: "Repita a senha.", msg: "As duas senhas estão diferentes. Digite de novo.", ok: function (v) { return v.length >= 8 && v === $("#c-senha").value; } },
    {
      id: "#c-aceite",
      err: "#e-aceite",
      msg: "Confirme que você tem 18 anos ou mais e leu a política de privacidade.",
      ok: function () { return $("#c-aceite").checked; },
    },
  ];

  function validarCampo(r) {
    var campo = $(r.id), bom = r.ok(campo.value);
    $(r.err).textContent = bom ? "" : ((r.vazio && !campo.value.trim()) ? r.vazio : r.msg);
    if (bom) campo.removeAttribute("aria-invalid"); else campo.setAttribute("aria-invalid", "true");
    return bom;
  }
  // depois de sair do campo (blur) já mostra o erro; ao digitar, só limpa quando corrige
  REGRAS.forEach(function (r) {
    var campo = $(r.id);
    campo.addEventListener("blur", function () { if (campo.value || campo.hasAttribute("aria-invalid")) validarCampo(r); });
    campo.addEventListener("input", function () { if (campo.hasAttribute("aria-invalid")) validarCampo(r); });
    campo.addEventListener("change", function () { if (campo.hasAttribute("aria-invalid")) validarCampo(r); });
  });

  $("#c-email").addEventListener("input", function (e) {
    var v = e.target.value.trim().toLowerCase();
    var aviso = $("#aviso-email");
    aviso.textContent = v.indexOf("@") > 0 && v.indexOf(".", v.indexOf("@")) > 0 && !v.endsWith("@" + DOMINIO)
      ? "Esse e-mail não é @" + DOMINIO + ". O pedido pode demorar mais para ser aprovado." : "";
  });

  // medidor de força simples: tamanho + variedade
  $("#c-senha").addEventListener("input", function (e) {
    var v = e.target.value, n = 0;
    if (v.length >= 8) n++;
    if (v.length >= 12) n++;
    if (/[a-z]/.test(v) && /[A-Z]/.test(v)) n++;
    if (/\d/.test(v) && /[^A-Za-z0-9]/.test(v)) n++;
    $("#pw-meter").setAttribute("data-n", v ? String(Math.max(1, n)) : "0");
    if ($("#c-senha2").hasAttribute("aria-invalid")) validarCampo(REGRAS[5]);
  });

  /* ---------- envio ---------- */
  $("#form-cad").addEventListener("submit", function (e) {
    e.preventDefault();
    if ($("#c-site").value) return; // robô (honeypot preenchido)
    if (!sb) { status("Não foi possível conectar ao servidor. Recarregue a página.", "error"); return; }

    var primeiroInvalido = null;
    REGRAS.forEach(function (r) {
      if (!validarCampo(r) && !primeiroInvalido) primeiroInvalido = $(r.id);
    });
    if (primeiroInvalido) {
      primeiroInvalido.focus();
      status("Confira os campos marcados antes de enviar.", "error");
      return;
    }

    var email = $("#c-email").value.trim().toLowerCase();
    var senha = $("#c-senha").value;
    var botao = $("#c-enviar");
    botao.disabled = true;
    status("Enviando seu pedido…", "info");

    sb.auth.signUp({
      email: email,
      password: senha,
      options: {
        emailRedirectTo: location.origin + location.pathname.replace("cadastro.html", "admin.html"),
        data: {
          nome: $("#c-nome").value.trim(),
          curso_id: selCurso.value,
          ingresso: selIng.value,
          letra: $("#c-letra").value,
          matricula: $("#c-matricula").value.trim(),
          telefone: $("#c-tel").value.trim(),
          mensagem: $("#c-msg").value.trim(),
          aceite_politica: "1.0",
          aceite_em: new Date().toISOString(),
        },
      },
    }).then(function (r) {
      if (r.error) throw r.error;
      // com sessão criada (sem confirmação de e-mail), saímos: o acesso depende da aprovação
      if (r.data && r.data.session) sb.auth.signOut();
      try { localStorage.removeItem(CHAVE); } catch (e) {}
      $("#form-cad").classList.add("hidden");
      var ok = $("#c-ok");
      ok.classList.remove("hidden");
      ok.focus();
    }).catch(function (err) {
      console.error("[cadastro] signUp:", err);
      var jaExiste = err && /already|registered/i.test(err.message || "");
      if (jaExiste) {
        var p = $("#c-msg-status");
        status("", "");
        p.className = "msg msg-error";
        p.insertAdjacentHTML("afterbegin", ICO_ERRO);
        var span = document.createElement("span");
        span.appendChild(document.createTextNode("Esse e-mail já tem cadastro. "));
        var a = document.createElement("a");
        a.href = "admin.html"; a.textContent = "Tente entrar no painel.";
        span.appendChild(a);
        p.appendChild(span);
      } else {
        status("Não conseguimos enviar o pedido agora. Tente de novo em alguns minutos.", "error");
      }
    }).then(function () {
      botao.disabled = false; // finally
    });
  });
})();

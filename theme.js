/* =====================================================
   theme.js — tema claro/escuro e tema por curso (index, admin, cadastro).
   Carregue SEM defer/async dentro do <head>, antes do CSS, para
   aplicar o tema antes da primeira pintura (sem flash).

   Claro/escuro:
     - botões com o atributo [data-theme-toggle] já funcionam sozinhos;
     - window.CDTheme.toggle() / .set("light"|"dark") / .get().
     Evento: "cdtheme" no document, com detail = { theme }.
     Padrão: claro. No primeiro acesso respeita prefers-color-scheme.

   Curso (atributo data-curso no <html>):
     - CDTheme.curso.chave({ nome, sigla, nivel }) -> "cc", "si", "esp-seg"... ou ""
     - CDTheme.curso.aplicar(curso) -> põe data-curso e guarda a chave no aparelho
       (curso nulo tira o tema; com o 2º argumento true a chave guardada é mantida)
     - CDTheme.curso.atual() -> chave aplicada agora
     A chave guardada é lida logo aqui no head, antes da primeira pintura.
   ===================================================== */
(function () {
  var KEY = "CentralDesk-theme"; // mesma chave de antes: quem já escolheu mantém a escolha
  var KEY_CURSO = "CentralDesk-curso";
  var COR_BARRA = { light: "#F5F3F0", dark: "#1B1714" };
  var SIGLAS_GRADUACAO = ["cc", "si", "dsg", "adm", "ads", "bdd", "sdi", "gti"];
  var CHAVES = SIGLAS_GRADUACAO.concat([
    "esp-dados",
    "esp-seg",
    "esp-soft",
    "esp-gestao",
    "esp-design",
    "esp-outros",
  ]);
  var root = document.documentElement;

  function preferidoDoSistema() {
    var escuro = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    return escuro ? "dark" : "light";
  }

  function ler() {
    try {
      var salvo = localStorage.getItem(KEY);
      if (salvo === "light" || salvo === "dark") return salvo;
    } catch (e) {}
    return preferidoDoSistema();
  }

  function atualizarBotoes(tema) {
    var botoes = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < botoes.length; i++) {
      // aria-pressed = tema claro ligado
      botoes[i].setAttribute("aria-pressed", tema === "light" ? "true" : "false");
    }
  }

  // cor da barra do navegador: fundo do curso (se houver) ou o fundo padrão
  function atualizarCorDaBarra() {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    var tema = root.getAttribute("data-theme") === "dark" ? "dark" : "light";
    var cor = "";
    try {
      cor = getComputedStyle(root).getPropertyValue("--curso-fundo").trim();
    } catch (e) {}
    meta.setAttribute("content", cor || COR_BARRA[tema]);
  }

  function aplicar(tema, salvar) {
    root.setAttribute("data-theme", tema);
    if (salvar) {
      try {
        localStorage.setItem(KEY, tema);
      } catch (e) {}
    }
    atualizarBotoes(tema);
    atualizarCorDaBarra();
    try {
      document.dispatchEvent(new CustomEvent("cdtheme", { detail: { theme: tema } }));
    } catch (e) {}
  }

  /* ---------- tema por curso ---------- */

  function normalizar(texto) {
    return String(texto || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .trim();
  }

  function chaveDoCurso(curso) {
    if (!curso) return "";
    var sigla = normalizar(curso.sigla);
    var nome = normalizar(curso.nome);
    if (curso.nivel === "graduacao" && SIGLAS_GRADUACAO.indexOf(sigla) >= 0) return sigla;
    if (!nome) return "";

    if (/ciber|seguranca/.test(nome)) return "esp-seg";
    if (/software|devops|tech lead|teste/.test(nome)) return "esp-soft";
    if (/dados|\bia\b/.test(nome)) return "esp-dados";
    if (/design|conteudo|interacao/.test(nome)) return "esp-design";
    if (/gestao|negocios|inovacao|organizacoes|projetos|open ran/.test(nome)) return "esp-gestao";
    return "esp-outros";
  }

  function chaveGuardada() {
    try {
      var k = localStorage.getItem(KEY_CURSO);
      if (k && CHAVES.indexOf(k) >= 0) return k;
    } catch (e) {}
    return "";
  }

  function aplicarCurso(curso, manterGuardado) {
    var chave = chaveDoCurso(curso);
    if (chave) {
      root.setAttribute("data-curso", chave);
      try {
        localStorage.setItem(KEY_CURSO, chave);
      } catch (e) {}
    } else {
      root.removeAttribute("data-curso");
      if (!manterGuardado) {
        try {
          localStorage.removeItem(KEY_CURSO);
        } catch (e) {}
      }
    }
    atualizarCorDaBarra();
    return chave;
  }

  window.CDTheme = {
    get: function () {
      return root.getAttribute("data-theme") === "dark" ? "dark" : "light";
    },
    set: function (tema) {
      aplicar(tema === "dark" ? "dark" : "light", true);
    },
    toggle: function () {
      this.set(this.get() === "dark" ? "light" : "dark");
    },
    curso: {
      chave: chaveDoCurso,
      aplicar: aplicarCurso,
      atual: function () {
        return root.getAttribute("data-curso") || "";
      },
    },
  };

  // aplica já (sem salvar, para não gravar a escolha padrão)
  root.setAttribute("data-theme", ler());
  var cursoSalvo = chaveGuardada();
  if (cursoSalvo) root.setAttribute("data-curso", cursoSalvo);

  // liga os botões quando o DOM existir (delegação: vale também para botões criados depois)
  function ligar() {
    atualizarBotoes(window.CDTheme.get());
    atualizarCorDaBarra();
    document.addEventListener("click", function (e) {
      var alvo = e.target && e.target.closest ? e.target.closest("[data-theme-toggle]") : null;
      if (alvo) window.CDTheme.toggle();
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ligar);
  else ligar();
})();

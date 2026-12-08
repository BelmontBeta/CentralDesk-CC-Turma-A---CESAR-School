/* =====================================================
   theme.js — tema claro/escuro compartilhado (index, admin, cadastro).
   Carregue SEM defer/async dentro do <head>, antes do CSS, para
   aplicar o tema antes da primeira pintura (sem flash).
   Uso:
     - botões com o atributo [data-theme-toggle] já funcionam sozinhos;
     - window.CDTheme.toggle() / .set("light"|"dark") / .get().
   Evento: "cdtheme" no document, com detail = { theme }.
   ===================================================== */
(function () {
  var KEY = "CentralDesk-theme"; // mesma chave de antes: quem já escolheu mantém a escolha
  var root = document.documentElement;

  function ler() {
    try { return localStorage.getItem(KEY) === "light" ? "light" : "dark"; }
    catch (e) { return "dark"; }
  }

  function atualizarBotoes(tema) {
    var botoes = document.querySelectorAll("[data-theme-toggle]");
    for (var i = 0; i < botoes.length; i++) {
      // aria-pressed = tema claro ligado
      botoes[i].setAttribute("aria-pressed", tema === "light" ? "true" : "false");
    }
  }

  function aplicar(tema, salvar) {
    root.setAttribute("data-theme", tema);
    if (salvar) { try { localStorage.setItem(KEY, tema); } catch (e) {} }
    atualizarBotoes(tema);
    try { document.dispatchEvent(new CustomEvent("cdtheme", { detail: { theme: tema } })); } catch (e) {}
  }

  window.CDTheme = {
    get: function () { return root.getAttribute("data-theme") === "light" ? "light" : "dark"; },
    set: function (tema) { aplicar(tema === "light" ? "light" : "dark", true); },
    toggle: function () { this.set(this.get() === "light" ? "dark" : "light"); },
  };

  // aplica já (sem salvar, para não gravar a escolha padrão)
  root.setAttribute("data-theme", ler());

  // liga os botões quando o DOM existir (delegação: vale também para botões criados depois)
  function ligar() {
    atualizarBotoes(window.CDTheme.get());
    document.addEventListener("click", function (e) {
      var alvo = e.target && e.target.closest ? e.target.closest("[data-theme-toggle]") : null;
      if (alvo) window.CDTheme.toggle();
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ligar);
  else ligar();
})();

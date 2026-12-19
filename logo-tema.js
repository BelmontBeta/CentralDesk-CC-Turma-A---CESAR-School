// Troca a logo para a versão branca antes da primeira pintura, quando o tema é o escuro.
// Fica em arquivo próprio (e não inline) para a política de segurança do site não precisar
// liberar script embutido.
(function () {
  var logo = document.getElementById("school-logo");
  if (logo && document.documentElement.getAttribute("data-theme") === "dark") {
    logo.setAttribute("src", "assets/images/logo-cesar-school-branca.png");
  }
})();

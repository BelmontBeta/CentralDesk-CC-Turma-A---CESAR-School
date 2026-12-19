// =====================================================
// CentralDesk · CESAR School — script.js
// Depende de: theme.js (tema e curso), config.js (dados de reserva),
// supabase-config.js e db.js (window.CentralDB).
//
// Fluxo ao abrir o site:
//   ?escolher=1            -> seletor de turma
//   ?t=slug                -> turma (se não existir/estiver oculta: seletor com aviso)
//   sem ?t, turma lembrada -> abre direto nela
//   sem ?t, nada lembrado  -> seletor (se só existir 1 turma, entra direto)
// =====================================================

var NS_SVG = "http://www.w3.org/2000/svg";
var DB = window.CentralDB;
var CREDITO =
  "Feito por Caio Belmont, ex-representante de Ciência da Computação 2026.1 · CESAR School";
var GITHUB_URL = "https://github.com/BelmontBeta";
var LINKEDIN_URL = "https://www.linkedin.com/in/caio-belmont-29b6191aa/";
var SPRITE_CURSOS = "assets/cursos.svg?v=9";

var state = {
  cfg: null,
  animado: false, // animações de entrada só rodam na primeira montagem
  arteAnimada: false, // o traço do pictograma se desenha uma vez só
  token: 0, // ignora respostas de cargas antigas
  provasView: "subject",
  diaSel: null, // dia escolhido na semana (0 = segunda ... 5 = sábado)
  onRefresh: null,
  atualizarAbas: null,
};

function $(sel) {
  return document.querySelector(sel);
}

function createEl(tag, className, text) {
  var el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = text;
  return el;
}

function icon(id, cls) {
  var s = document.createElementNS(NS_SVG, "svg");
  s.setAttribute("class", "icon" + (cls ? " " + cls : ""));
  s.setAttribute("aria-hidden", "true");
  var u = document.createElementNS(NS_SVG, "use");
  u.setAttribute("href", "#" + id);
  s.appendChild(u);
  return s;
}

// pictograma ou ilustração do arquivo assets/cursos.svg (por <use>)
function figura(id, cls) {
  var s = document.createElementNS(NS_SVG, "svg");
  s.setAttribute("class", cls);
  s.setAttribute("aria-hidden", "true");
  s.setAttribute("focusable", "false");
  var u = document.createElementNS(NS_SVG, "use");
  u.setAttribute("href", SPRITE_CURSOS + "#" + id);
  s.appendChild(u);
  return s;
}

function reduzMovimento() {
  return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function safeUrl(u) {
  return DB ? DB.safeUrl(u) : "";
}

var MESES_CURTOS = [
  "jan",
  "fev",
  "mar",
  "abr",
  "mai",
  "jun",
  "jul",
  "ago",
  "set",
  "out",
  "nov",
  "dez",
];

var MESES_LONGOS = [
  "Janeiro",
  "Fevereiro",
  "Março",
  "Abril",
  "Maio",
  "Junho",
  "Julho",
  "Agosto",
  "Setembro",
  "Outubro",
  "Novembro",
  "Dezembro",
];

function partesDaData(dateStr) {
  var parts = dateStr.split("-");
  return { ano: Number(parts[0]), mes: Number(parts[1]) - 1, dia: Number(parts[2]) };
}

function daysUntil(dateStr) {
  var parts = dateStr.split("-");
  var today = new Date();
  var todayUTC = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  var targetUTC = Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return Math.round((targetUTC - todayUTC) / 86400000);
}

function horaDe(ts) {
  return new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

// tira pictogramas (emoji) que vêm no texto dos dados; só na hora de mostrar
function semEmoji(texto) {
  return String(texto == null ? "" : texto)
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// ícone simples do sprite para cada atalho, conforme o rótulo
function iconeDoLink(link) {
  var r = normalizar(link.label);
  if (link.type === "pdf" || /manual|livro|guia/.test(r)) return "i-file";
  if (/calendario|agenda/.test(r)) return "i-calendar";
  if (/comunidade|grupo|whatsapp|turma/.test(r)) return "i-users";
  if (/drive|pasta|material|arquivo/.test(r)) return "i-pasta";
  return "i-link";
}

function maiuscula(texto) {
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

// aviso rápido (o leitor de tela usa a live-region, via anunciar)
var toastTimer;

function mostrarToast(msg) {
  var t = $("#toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("mostrar");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    t.classList.remove("mostrar");
  }, 1800);
}

function anunciar(msg) {
  var r = $("#live-region");
  if (!r) return;
  r.textContent = "";
  setTimeout(function () {
    r.textContent = msg;
  }, 30);
}

// vazio: ilustração pequena + frase com o próximo passo
function emptyState(titulo, texto) {
  var d = createEl("div", "empty-state");
  d.appendChild(figura("ilu-vazio", "ilustracao"));
  if (titulo) d.appendChild(createEl("strong", "", titulo));
  d.appendChild(createEl("p", "", texto));
  return d;
}

/* ══════════════════════════════════════════════
   TEMA — claro/escuro e curso ficam em theme.js;
   aqui só a logo da escola
   ══════════════════════════════════════════════ */

function syncLogo() {
  var logos = document.querySelectorAll("[data-school-logo]");
  var cfg = state.cfg || window.CONFIG;
  if (!logos.length || !cfg || !cfg.logos) return;
  var claro = document.documentElement.getAttribute("data-theme") === "light";
  var src = safeUrl(claro ? cfg.logos.light : cfg.logos.dark);
  if (!src) return;
  Array.prototype.forEach.call(logos, function (logo) {
    logo.setAttribute("src", src);
  });
}

document.addEventListener("cdtheme", function () {
  var h = document.documentElement;
  h.classList.add("theme-anim");
  setTimeout(function () {
    h.classList.remove("theme-anim");
  }, 260);
  syncLogo();
});

function aplicarCurso(curso, manterSalvo) {
  if (!window.CDTheme || !window.CDTheme.curso) return "";
  return window.CDTheme.curso.aplicar(curso, manterSalvo);
}

/* ══════════════════════════════════════════════
   TELAS — turma, seletor, erro
   ══════════════════════════════════════════════ */

function setView(modo) {
  document.body.setAttribute("data-view", modo);
  if (modo === "turma" || modo === "turmas") agendarTour();
  $("#view-turma").hidden = modo !== "turma";
  $("#view-turmas").hidden = modo !== "turmas";
  $("#boot-error").hidden = modo !== "erro";
}

/* ══════════════════════════════════════════════
   TOUR GUIADO (motor em tour.js)
   ══════════════════════════════════════════════ */

var tourPendente = false;
var tourForcarUrl = new URLSearchParams(location.search).has("tour");

function ehRobo() {
  var agente = navigator.userAgent;
  return /bot|crawl|spider|prerender|lighthouse/i.test(agente) || document.prerendering;
}

function telaAtual() {
  return document.body.getAttribute("data-view");
}

function roteiroSeletor() {
  return {
    chave: "aluno-seletor",
    versao: 1,
    passos: [
      {
        alvo: null,
        posicao: "center",
        titulo: "Bem-vindo(a) ao CentralDesk",
        texto:
          "Aqui você vê provas, aulas e monitorias da sua turma. " +
          "Vamos te mostrar rapidinho como achar a sua.",
      },
      {
        alvo: "#picker-search",
        posicao: "bottom",
        titulo: "Busque sua turma",
        texto: "Digite o curso ou o nome da turma. A lista abaixo filtra enquanto você escreve.",
      },
      {
        alvo: "#picker-list",
        posicao: "top",
        titulo: "Escolha por curso",
        texto:
          "As turmas ficam agrupadas por curso. Toque na sua e você entra direto. " +
          "Sem conta, sem senha.",
      },
      {
        alvo: "#picker-list",
        posicao: "top",
        titulo: "Sua escolha fica salva",
        texto:
          "Da próxima vez, o site abre direto na sua turma. " +
          "Para mudar depois, toque em \"Trocar turma\" dentro da turma.",
      },
      {
        alvo: "#rep-top-btn",
        posicao: "bottom",
        titulo: "Acessar painel",
        texto:
          "Se você é representante de turma, entre por aqui para editar " +
          "provas, grade e avisos.",
      },
      {
        alvo: "#pedir-acesso-btn",
        posicao: "bottom",
        titulo: "Pedir acesso",
        texto:
          "Quer ser representante ou não achou sua turma? Peça acesso por aqui. " +
          "Um administrador analisa o pedido.",
      },
      {
        alvo: null,
        posicao: "center",
        titulo: "É só isso",
        texto:
          "Escolha sua turma e pronto. Para rever este tour, toque em " +
          "\"Ver o tour de novo\" no rodapé.",
      },
    ],
  };
}

// no celular o menu Compartilhar é aberto durante o passo; no desktop os ícones já estão soltos
function alvoCompartilhar() {
  var botao = $("#share-btn");
  var celular = botao && botao.getClientRects().length > 0;
  return celular ? botao : $("#share-wrap");
}

function abrirMenuCompartilhar() {
  var botao = $("#share-btn");
  var pop = $("#share-pop");
  if (!botao || !botao.getClientRects().length || !pop || !pop.hidden) return;
  botao.click();
}

function fecharMenuCompartilhar() {
  var botao = $("#share-btn");
  var pop = $("#share-pop");
  if (!botao || !botao.getClientRects().length || !pop || pop.hidden) return;
  botao.click();
}

function roteiroTurma() {
  var largo = window.matchMedia("(min-width: 700px)").matches;
  return {
    chave: "aluno-turma",
    versao: 1,
    passos: [
      {
        alvo: "#hero-titulo",
        posicao: "bottom",
        titulo: "Seja Bem-Vindo(a) Estudante",
        texto:
          "Esta é a página da sua turma. Tudo o que muda no semestre aparece aqui, " +
          "sempre atualizado.",
      },
      {
        alvo: "#highlight",
        posicao: "bottom",
        titulo: "Sua próxima prova",
        texto:
          "Este destaque mostra a prova mais próxima, com contagem de dias, " +
          "disciplina, data e sala.",
      },
      {
        alvo: "#hoje-section",
        posicao: "bottom",
        titulo: "Aulas de hoje",
        texto:
          "Veja o que tem hoje, com horário e sala. Se a turma se divide em grupos, " +
          "confira o seu nas aulas marcadas.",
      },
      {
        alvo: "#links-section",
        posicao: "bottom",
        titulo: "Atalhos da turma",
        texto: "Portais, grupos e documentos importantes ficam aqui. Toque para abrir.",
      },
      {
        alvo: "#grade-section",
        posicao: "top",
        titulo: "Aulas da semana",
        texto: "A grade completa, dia a dia. Bom para planejar a semana.",
      },
      {
        alvo: "#provas-section",
        posicao: "top",
        titulo: "Provas do semestre",
        texto:
          "Todas as provas em um lugar. Alterne entre \"Por matéria\" e \"Por data\" " +
          "para ver do seu jeito.",
      },
      {
        alvo: "#monitorias-section",
        posicao: "top",
        titulo: "Monitorias",
        texto:
          "Dia, horário e sala de cada monitoria. Boa hora para tirar dúvida " +
          "antes da prova.",
      },
      {
        alvo: "#faixa-abas",
        posicao: largo ? "right" : "top",
        titulo: "Pule entre seções",
        texto:
          "Use esta barra para ir direto a Hoje, Atalhos, Semana, Provas ou Monitoria.",
      },
      {
        alvo: alvoCompartilhar,
        posicao: "bottom",
        titulo: "Compartilhe a turma",
        texto:
          "Copie o link, mostre o QR Code, entre no grupo do WhatsApp (se a turma tiver) " +
          "ou coloque um atalho na tela inicial do celular.",
        antes: abrirMenuCompartilhar,
        depois: fecharMenuCompartilhar,
      },
      {
        alvo: "#change-turma-btn",
        posicao: "bottom",
        titulo: "Trocar turma",
        texto: "Escolheu a turma errada ou quer ver outra? Toque aqui e escolha de novo.",
      },
      {
        alvo: "#theme-toggle",
        posicao: "bottom",
        titulo: "Tema claro ou escuro",
        texto: "Prefere a tela escura? Toque aqui para alternar. O site lembra sua escolha.",
      },
      {
        alvo: "#tour-replay-btn",
        posicao: "top",
        titulo: "Pronto, é com você",
        texto: "Para rever este tour, toque em \"Ver o tour de novo\" no rodapé.",
      },
    ],
  };
}

function opcoesTour(seletor, forcar) {
  return {
    forcar: forcar,
    aoFechar: fecharMenuCompartilhar,
    textos: { concluir: seletor ? "Entendi" : "Começar a usar" },
  };
}

function telaPronta(tela) {
  if (tela !== telaAtual()) return false;
  if (tela === "turmas") return $("#picker-list").getAttribute("aria-busy") !== "true";
  return $("#highlight").getAttribute("aria-busy") !== "true";
}

// espera os dados aparecerem (nada de tour sobre esqueleto) e abre só na primeira visita
function agendarTour() {
  if (tourPendente || !window.CDTour || ehRobo()) return;
  tourPendente = true;
  var inicio = Date.now();

  function tentar() {
    var tela = telaAtual();
    var passou = Date.now() - inicio > 10000;
    if ((tela !== "turma" && tela !== "turmas") || passou) {
      tourPendente = false;
      return;
    }
    if (!telaPronta(tela)) {
      setTimeout(tentar, 200);
      return;
    }
    tourPendente = false;
    var seletor = tela === "turmas";
    var forcar = tourForcarUrl;
    tourForcarUrl = false;
    window.CDTour.talvezIniciar(
      seletor ? roteiroSeletor() : roteiroTurma(),
      opcoesTour(seletor, forcar),
    );
  }

  tentar();
}

function initTourReplay() {
  var botao = $("#tour-replay-btn");
  if (!botao) return;
  botao.addEventListener("click", function () {
    if (!window.CDTour) return;
    var seletor = telaAtual() === "turmas";
    if (window.CDTour.ativo()) window.CDTour.parar();
    mostrarToast("Combinado. O tour começa do início.");
    window.CDTour.iniciar(
      seletor ? roteiroSeletor() : roteiroTurma(),
      opcoesTour(seletor, true),
    );
  });
}

function mostrarStatus(texto, rotuloBotao, acao) {
  var bar = $("#status-bar");
  $("#status-text").textContent = texto;
  var b = $("#status-refresh");
  b.textContent = rotuloBotao || "Atualizar";
  state.onRefresh = acao || null;
  b.hidden = !acao;
  bar.hidden = false;
}

function esconderStatus() {
  var bar = $("#status-bar");
  if (bar) bar.hidden = true;
  state.onRefresh = null;
}

function mostrarErro(texto, acao) {
  setView("erro");
  esconderStatus();
  $("#boot-error-text").textContent = texto;
  $("#boot-error-retry").onclick =
    acao ||
    function () {
      location.reload();
    };
  resetCabecalho();
}

function mostrarErroBoot() {
  mostrarErro(
    "Não foi possível montar a página. Recarregue e, se continuar, avise o representante.",
  );
}

// cabeçalho neutro (seletor e erro)
function resetCabecalho() {
  state.cfg = null;
  $("#hub-title").textContent = "CentralDesk";
  $("#hub-subtitle").textContent = "Provas, grade e monitorias";
  $("#turma-chip-text").textContent = "Escolher turma";
  $("#change-turma-btn").removeAttribute("aria-label");
  document.title = "CentralDesk · Provas, grade e monitorias da CC Turma A | CESAR School";
  $("#footer-text").textContent = CREDITO;
  // fora da turma o site volta às cores da CESAR (a chave do último curso fica guardada)
  aplicarCurso(null, true);
  syncLogo();
}

function caminhoBase() {
  return location.pathname;
}

// endereço para compartilhar (copiar link e QR): sempre com a turma
function enderecoParaCompartilhar() {
  var base = location.href.split(/[?#]/)[0];
  var slug = state.cfg && state.cfg.slug;
  if (!slug) slug = DB && DB.slugDaUrl();
  return slug ? base + "?t=" + encodeURIComponent(slug) : location.href.split("#")[0];
}

/* ══════════════════════════════════════════════
   BASE — títulos, rodapé, botões
   ══════════════════════════════════════════════ */

function applyBase(cfg) {
  $("#hub-title").textContent = "CentralDesk";
  $("#turma-chip-text").textContent = cfg.turma;
  $("#change-turma-btn").setAttribute("aria-label", "Trocar turma (atual: " + cfg.turma + ")");
  $("#hub-subtitle").textContent = cfg.turma + " · Semestre " + cfg.semestre;
  document.title = "CentralDesk · Provas, grade e monitorias da " + cfg.turma + " | CESAR School";

  var ft = $("#footer-text");
  if (ft) ft.textContent = CREDITO;

  var github = document.getElementById("github-link");
  // padrão do autor; o master pode trocar no painel
  if (github) github.href = safeUrl(cfg.githubUrl) || GITHUB_URL;

  // GitHub e LinkedIn aparecem em todas as telas e turmas
  var linkedin = document.getElementById("linkedin-link");
  if (linkedin) linkedin.href = safeUrl(cfg.linkedinUrl) || LINKEDIN_URL;

  var wa = $("#whatsapp-btn");
  var waUrl = safeUrl(cfg.whatsappLink);
  if (wa) {
    wa.hidden = !waUrl;
    if (waUrl) wa.href = waUrl;
  }

  syncLogo();
}

/* ══════════════════════════════════════════════
   SAUDAÇÃO — boas-vindas, frase e pictograma do curso
   ══════════════════════════════════════════════ */

// rótulo curto do curso para a frase do hero ("Sua jornada de ... está aqui.")
var ROTULOS_CURSO = {
  cc: "Computação",
  si: "Sistemas de Informação",
  dsg: "Design",
  adm: "ADM Tech",
  ads: "ADS",
  bdd: "Banco de Dados",
  sdi: "Segurança da Informação",
  gti: "Gestão de TI",
  "esp-dados": "Dados e IA",
  "esp-seg": "Segurança",
  "esp-soft": "Software",
  "esp-gestao": "Gestão",
  "esp-design": "Design",
};

// nas especializações vale o nome real do curso quando ele é curto
function rotuloDoCurso(cfg, chave) {
  var nome = cfg.curso && cfg.curso.nome ? String(cfg.curso.nome).trim() : "";
  if (chave === "esp-outros") return nome;
  if (/^esp-/.test(chave) && nome && nome.length <= 24) return nome;
  return ROTULOS_CURSO[chave] || "";
}

function fraseDoHero(cfg, chave) {
  var rotulo = rotuloDoCurso(cfg, chave);
  return rotulo ? "Sua jornada de " + rotulo + " está aqui." : "Sua jornada está aqui.";
}

// o arquivo dos pictogramas é lido uma vez; o desenho entra inline para o traço poder animar
var spriteCursos = null;

function carregarSprite() {
  if (!spriteCursos) {
    spriteCursos = fetch(SPRITE_CURSOS)
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.text();
      })
      .then(function (texto) {
        var doc = new DOMParser().parseFromString(texto, "image/svg+xml");
        if (doc.querySelector("parsererror")) throw new Error("svg inválido");
        return doc;
      });
  }
  return spriteCursos;
}

function desenharArte(chave, animar) {
  var svg = $("#hero-arte");
  if (!svg) return;
  var id = "cur-" + (chave || "neutro");
  svg.setAttribute("data-arte", id);
  svg.classList.remove("desenha");

  carregarSprite().then(
    function (doc) {
      if (svg.getAttribute("data-arte") !== id) return;
      var simbolo = doc.querySelector("#" + id);
      if (!simbolo) return;
      svg.innerHTML = "";
      Array.prototype.forEach.call(simbolo.childNodes, function (no) {
        svg.appendChild(document.importNode(no, true));
      });
      if (!animar) return;
      var tracos = svg.querySelectorAll("path, circle, rect, ellipse, line");
      Array.prototype.forEach.call(tracos, function (f) {
        f.setAttribute("pathLength", "1");
      });
      svg.classList.add("desenha");
    },
    function () {
      // sem ler o arquivo: referência direta, sem animação
      svg.innerHTML = "";
      var u = document.createElementNS(NS_SVG, "use");
      u.setAttribute("href", SPRITE_CURSOS + "#" + id);
      svg.appendChild(u);
    },
  );
}

function buildHero(cfg, chave) {
  var hero = $("#hero");
  $("#hero-frase").textContent = fraseDoHero(cfg, chave);
  $("#hero-turma").textContent = cfg.turma + (cfg.semestre ? " · Semestre " + cfg.semestre : "");

  var animar = !state.arteAnimada && !reduzMovimento();
  if (animar) hero.classList.add("entra");
  desenharArte(chave, animar);
  state.arteAnimada = true;
}

/* ══════════════════════════════════════════════
   PRÓXIMA PROVA
   ══════════════════════════════════════════════ */

function horarioUtil(h) {
  return h && String(h).trim() && !/^a confirmar$/i.test(String(h).trim());
}

function buildHighlight(cfg) {
  var sec = $("#highlight");
  var ht = $("#highlight-title");
  var hd = $("#highlight-description");
  var hr = $("#highlight-room");
  var hy = $("#highlight-days");
  var hl = $("#highlight-label");
  var hc = $("#highlight-count");
  var hdate = $("#highlight-date");
  var hdisc = $("#highlight-disc");
  var hsr = $("#highlight-sr");

  var futuras = (cfg.provas || [])
    .map(function (p) {
      return Object.assign({}, p, { days: daysUntil(p.data) });
    })
    .filter(function (p) {
      return p.days >= 0;
    })
    .sort(function (a, b) {
      return a.days - b.days;
    });

  sec.setAttribute("aria-busy", "false");
  sec.classList.remove("is-soon", "is-vazio");
  hdisc.textContent = "";
  hsr.textContent = "";

  if (!futuras.length) {
    sec.classList.add("is-vazio");
    hc.hidden = true;
    $("#highlight-kicker").textContent = "Sua próxima prova";
    $("#highlight-lista").hidden = true;
    ht.textContent = "Nenhuma prova marcada.";
    hd.textContent = "Quando o representante cadastrar, ela aparece aqui.";
    hr.textContent = "";
    hdate.textContent = "";
    return;
  }

  var n = futuras[0];
  var doDia = futuras.filter(function (p) {
    return p.days === n.days;
  });
  var d = partesDaData(n.data);
  var dateObj = new Date(d.ano, d.mes, d.dia);
  var quando = maiuscula(
    dateObj.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" }),
  );
  var varias = doDia.length > 1;

  hc.hidden = false;
  if (varias) preencherVariasProvas(doDia, quando);
  else preencherUmaProva(n, quando);

  if (n.days <= 7) sec.classList.add("is-soon");
  hc.classList.remove("eh-palavra");

  var nomes = doDia.map(function (p) {
    return p.disciplina;
  });
  var provaDe = varias ? "as provas de " + listaComE(nomes) : "a prova de " + n.disciplina;

  if (n.days === 0 || n.days === 1) {
    var palavra = n.days === 0 ? "hoje" : "amanhã";
    hc.classList.add("eh-palavra");
    hy.textContent = maiuscula(palavra);
    hl.textContent = "";
    hsr.textContent =
      maiuscula(provaDe) + (varias ? " são " : " é ") + palavra + ", " + quando + ".";
  } else {
    hc.classList.remove("eh-palavra");
    hy.textContent = n.days;
    hl.textContent = "dias";
    hsr.textContent = n.days + " dias até " + provaDe + ", " + quando + ".";
  }
}

// "A, B e C"
function listaComE(itens) {
  if (itens.length < 2) return itens.join("");
  return itens.slice(0, -1).join(", ") + " e " + itens[itens.length - 1];
}

// uma prova só: layout de sempre
function preencherUmaProva(n, quando) {
  $("#highlight-kicker").textContent = "Sua próxima prova";
  $("#highlight-title").textContent = n.disciplina;
  $("#highlight-disc").textContent = n.tipo || "";
  $("#highlight-date").textContent = quando;
  $("#highlight-description").textContent = horarioUtil(n.horario) ? "Horário: " + n.horario : "";
  $("#highlight-room").textContent = n.sala ? "Sala: " + semEmoji(n.sala) : "";
  $("#highlight-lista").hidden = true;
  $("#highlight-lista").innerHTML = "";
}

// várias provas no mesmo dia: data + contagem no título e uma linha por matéria
var MAX_PROVAS_NO_CARD = 3;

function preencherVariasProvas(doDia, quando) {
  var itens = doDia
    .map(function (p) {
      return {
        disciplina: p.disciplina,
        tipo: p.tipo || "",
        horario: horarioUtil(p.horario) ? String(p.horario).trim() : "",
        sala: p.sala ? semEmoji(p.sala) : "",
      };
    })
    .sort(function (a, b) {
      if (a.horario !== b.horario) {
        if (!a.horario) return 1;
        if (!b.horario) return -1;
        return a.horario < b.horario ? -1 : 1;
      }
      return a.disciplina.localeCompare(b.disciplina, "pt-BR");
    });

  // campo igual em todas as provas aparece uma vez; o que difere vai em cada linha
  var campos = ["tipo", "horario", "sala"];
  var comum = {};
  campos.forEach(function (campo) {
    var igual = itens.every(function (i) {
      return i[campo] === itens[0][campo];
    });
    if (igual) comum[campo] = itens[0][campo];
  });

  $("#highlight-kicker").textContent = "Suas próximas provas";
  $("#highlight-title").textContent = quando + " · " + itens.length + " provas";
  $("#highlight-disc").textContent = "";
  $("#highlight-date").textContent = "";
  $("#highlight-description").textContent = textoDosCampos(comum);
  $("#highlight-room").textContent = "";

  var lista = $("#highlight-lista");
  lista.innerHTML = "";
  itens.slice(0, MAX_PROVAS_NO_CARD).forEach(function (i) {
    var li = createEl("li", "prox-item");
    li.appendChild(createEl("span", "prox-item-nome", i.disciplina));
    var diferentes = {};
    campos.forEach(function (campo) {
      if (!(campo in comum)) diferentes[campo] = i[campo];
    });
    var meta = textoDosCampos(diferentes);
    if (meta) li.appendChild(createEl("span", "prox-item-meta", meta));
    lista.appendChild(li);
  });

  var sobram = itens.length - MAX_PROVAS_NO_CARD;
  if (sobram > 0) {
    var li = createEl("li", "prox-item");
    var mais = createEl("a", "prox-mais", "+" + sobram + " no mesmo dia");
    mais.href = "#provas-section";
    mais.addEventListener("click", function (e) {
      e.preventDefault();
      $("#highlight-botao").click();
    });
    li.appendChild(mais);
    lista.appendChild(li);
  }
  lista.hidden = false;
}

// "Prova Final · 08:15 · Sala: A confirmar", só com os campos que existem
function textoDosCampos(campos) {
  var partes = [];
  if (campos.tipo) partes.push(campos.tipo);
  if (campos.horario) partes.push(campos.horario);
  if (campos.sala) partes.push("Sala: " + campos.sala);
  return partes.join(" · ");
}

/* ══════════════════════════════════════════════
   LINKS IMPORTANTES
   ══════════════════════════════════════════════ */

function buildLinks(cfg) {
  var wrap = $("#important-links");
  if (!wrap) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var itens = (cfg.links || []).filter(function (l) {
    return safeUrl(l.url);
  });
  if (!itens.length) {
    wrap.appendChild(
      emptyState(
        "",
        "Nenhum link por aqui ainda. Se faltar algum, avise o representante da turma.",
      ),
    );
    return;
  }

  itens.forEach(function (link) {
    var a = document.createElement("a");
    a.className = "atalho";
    a.href = safeUrl(link.url);
    a.target = "_blank";
    a.rel = "noopener noreferrer";

    var ic = createEl("span", "atalho-icone");
    ic.setAttribute("aria-hidden", "true");
    ic.appendChild(icon(iconeDoLink(link)));
    a.appendChild(ic);

    a.appendChild(createEl("span", "atalho-texto", link.label));
    if (link.type === "pdf") a.appendChild(createEl("span", "atalho-pdf", "PDF"));
    a.appendChild(icon("i-ext", "link-arrow"));
    a.appendChild(createEl("span", "sr-only", "(abre em nova aba)"));
    wrap.appendChild(a);
  });
}

/* ══════════════════════════════════════════════
   AULAS — hoje e semana
   ══════════════════════════════════════════════ */

var DIAS_NOMES = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
var DIAS_SEMANA = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

function limparAviso(nome) {
  return String(nome || "")
    .replace(/\s*⚠️?\s*ver grupo/i, "")
    .trim();
}

function aulasDoDia(cfg, nomeDia) {
  var achado = (cfg.grade || []).filter(function (d) {
    return d.dia === nomeDia;
  })[0];
  return achado ? achado.aulas : [];
}

function makeAula(aula) {
  var linha = createEl("div", "aula");

  var partes = String(aula.horario).split(/\s*[–-]\s*/);
  var hora = createEl("div", "aula-hora", partes[0]);
  if (partes[1]) hora.appendChild(createEl("span", "", partes[1]));
  linha.appendChild(hora);

  var corpo = createEl("div", "aula-corpo");
  corpo.appendChild(createEl("div", "aula-nome", semEmoji(limparAviso(aula.disciplina))));
  if (aula.sala) corpo.appendChild(createEl("div", "aula-sala", semEmoji(aula.sala)));
  if (aula.aviso) {
    var aviso = createEl("span", "aula-aviso");
    aviso.appendChild(icon("i-warn"));
    aviso.appendChild(document.createTextNode("Ver grupo"));
    corpo.appendChild(aviso);
  }
  linha.appendChild(corpo);
  return linha;
}

function buildHoje(cfg) {
  var wrap = $("#hoje-lista");
  if (!wrap) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var agora = new Date();
  $("#hoje-data").textContent = maiuscula(
    agora.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" }),
  );

  var aulas = aulasDoDia(cfg, DIAS_NOMES[agora.getDay()]);
  if (!aulas.length) {
    wrap.appendChild(createEl("p", "vazio-linha", "Hoje não tem aula."));
    return;
  }
  aulas.forEach(function (aula) {
    wrap.appendChild(makeAula(aula));
  });
}

function buildGrade(cfg) {
  var wrap = $("#weekly-schedule");
  if (!wrap) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var grade = cfg.grade || [];
  var temAviso = grade.some(function (d) {
    return d.aulas.some(function (a) {
      return a.aviso;
    });
  });
  $("#grade-aviso").hidden = !temAviso;

  if (!grade.length) {
    wrap.appendChild(emptyState("", "A grade da semana ainda não foi cadastrada."));
    return;
  }

  var agora = new Date();
  var hoje = DIAS_NOMES[agora.getDay()];

  // segunda-feira da semana (no domingo, já mostra a semana que vem)
  var segunda = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());
  segunda.setDate(segunda.getDate() + (agora.getDay() === 0 ? 1 : 1 - agora.getDay()));

  var dias = DIAS_SEMANA.map(function (nome, i) {
    var data = new Date(segunda);
    data.setDate(segunda.getDate() + i);
    return { nome: nome, data: data, aulas: aulasDoDia(cfg, nome), hoje: nome === hoje };
  });

  // dia escolhido: o que a pessoa já tinha aberto, senão hoje, senão o primeiro com aula
  if (state.diaSel === null || !dias[state.diaSel]) {
    var inicial = dias.findIndex(function (d) {
      return d.hoje;
    });
    if (inicial < 0) {
      inicial = dias.findIndex(function (d) {
        return d.aulas.length;
      });
    }
    state.diaSel = inicial < 0 ? 0 : inicial;
  }

  var tira = createEl("div", "dias");
  tira.setAttribute("role", "group");
  tira.setAttribute("aria-label", "Dia da semana");
  var lista = createEl("div", "dia-lista");
  lista.setAttribute("aria-live", "polite");

  function mostrarDia(i, animar) {
    state.diaSel = i;
    Array.prototype.forEach.call(tira.children, function (b, j) {
      b.setAttribute("aria-pressed", j === i ? "true" : "false");
      b.tabIndex = j === i ? 0 : -1;
    });
    var dia = dias[i];
    lista.innerHTML = "";
    var nome = dia.nome + (dia.nome === "Sábado" ? "" : "-feira");
    var mes = MESES_LONGOS[dia.data.getMonth()].toLowerCase();
    lista.appendChild(
      createEl("p", "dia-lista-titulo", nome + ", " + dia.data.getDate() + " de " + mes),
    );
    if (!dia.aulas.length) {
      lista.appendChild(createEl("p", "vazio-linha", "Sem aulas neste dia."));
    }
    dia.aulas.forEach(function (aula) {
      lista.appendChild(makeAula(aula));
    });
    lista.classList.remove("troca");
    if (animar && !reduzMovimento()) {
      void lista.offsetWidth;
      lista.classList.add("troca");
    }
  }

  dias.forEach(function (dia, i) {
    var b = createEl("button", "dia-botao" + (dia.aulas.length ? "" : " sem-aula"));
    b.type = "button";
    if (dia.hoje) b.classList.add("is-hoje");
    var rotulo = dia.nome + ", dia " + dia.data.getDate();
    if (dia.hoje) rotulo += ", hoje";
    rotulo += dia.aulas.length ? ", " + dia.aulas.length + " aula(s)" : ", sem aulas";
    b.setAttribute("aria-label", rotulo);
    var abrev = createEl("span", "dia-abrev", dia.nome.slice(0, 3));
    abrev.setAttribute("aria-hidden", "true");
    var num = createEl("span", "dia-numero", String(dia.data.getDate()));
    num.setAttribute("aria-hidden", "true");
    var ponto = createEl("span", "dia-ponto");
    ponto.setAttribute("aria-hidden", "true");
    b.appendChild(abrev);
    b.appendChild(num);
    b.appendChild(ponto);
    b.addEventListener("click", function () {
      mostrarDia(i, true);
    });
    // uma parada de Tab só; setas esquerda e direita trocam de dia
    b.addEventListener("keydown", function (e) {
      var passo = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (!passo) return;
      e.preventDefault();
      var destino = (i + passo + dias.length) % dias.length;
      mostrarDia(destino, true);
      tira.children[destino].focus();
    });
    tira.appendChild(b);
  });

  wrap.appendChild(tira);
  wrap.appendChild(lista);
  mostrarDia(state.diaSel, false);
}

/* ══════════════════════════════════════════════
   PROVAS
   ══════════════════════════════════════════════ */

function porData(a, b) {
  return a.data < b.data ? -1 : a.data > b.data ? 1 : 0;
}

function jaPassou(p) {
  return daysUntil(p.data) < 0;
}

// próximas primeiro (da mais perto para a mais longe); as que já passaram vão para o fim
function ordemProvas(a, b) {
  var pa = jaPassou(a);
  var pb = jaPassou(b);
  if (pa !== pb) return pa ? 1 : -1;
  if (pa) return porData(b, a);
  return porData(a, b);
}

function vencimento(p) {
  var n = daysUntil(p.data);
  if (n < 0) return "Prova de " + p.disciplina + ", já passou.";
  if (n === 0) return "Hoje é a prova de " + p.disciplina + ".";
  if (n === 1) return "Amanhã é a prova de " + p.disciplina + ".";
  return n + " dias até a prova de " + p.disciplina + ".";
}

function textoQuando(n) {
  if (n < 0) return "Já passou";
  if (n === 0) return "Hoje";
  if (n === 1) return "Amanhã";
  return "em " + n + " dias";
}

// porMateria: o título já está no grupo, então a linha mostra o tipo da prova
function makeProva(p, porMateria) {
  var dias = daysUntil(p.data);
  var passou = dias < 0;
  var logo = !passou && dias <= 7;
  var d = partesDaData(p.data);
  var item = createEl("div", "prova" + (passou ? " is-past" : "") + (logo ? " is-soon" : ""));

  var data = createEl("div", "prova-data");
  data.setAttribute("aria-hidden", "true");
  data.appendChild(createEl("div", "prova-dia", String(d.dia).padStart(2, "0")));
  data.appendChild(createEl("div", "prova-mes", MESES_CURTOS[d.mes]));
  item.appendChild(data);

  var corpo = createEl("div", "prova-corpo");
  var dataLonga = d.dia + " de " + MESES_LONGOS[d.mes].toLowerCase();
  corpo.appendChild(createEl("span", "sr-only", dataLonga + ". " + vencimento(p) + " "));
  corpo.appendChild(createEl("div", "prova-titulo", porMateria ? p.tipo || "Prova" : p.disciplina));
  var meta = [
    porMateria ? "" : p.tipo,
    horarioUtil(p.horario) ? p.horario : "horário a confirmar",
    p.sala ? "Sala " + semEmoji(p.sala) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  corpo.appendChild(createEl("div", "prova-meta", meta));
  item.appendChild(corpo);

  var quando = createEl("div", "prova-quando", textoQuando(dias));
  quando.setAttribute("aria-hidden", "true");
  item.appendChild(quando);
  return item;
}

function classroomBadge(url) {
  var u = safeUrl(url);
  if (!u) return null;
  // tira o "/u/<n>/" (conta de quem montou) e ignora link sem o código do curso
  u = u.replace(/(classroom\.google\.com)\/u\/\d+\//i, "$1/");
  if (/classroom\.google\.com/i.test(u) && /\/c\/?$/.test(u.split(/[?#]/)[0])) return null;
  var cl = document.createElement("a");
  cl.className = "badge-classroom";
  cl.href = u;
  cl.target = "_blank";
  cl.rel = "noopener noreferrer";
  cl.appendChild(document.createTextNode("Classroom"));
  cl.appendChild(icon("i-ext"));
  return cl;
}

function discDe(cfg, nome) {
  return (cfg.disciplinas || []).find(function (d) {
    return d.nome === nome;
  });
}

// cabeçalho de um grupo por matéria (nome + link do Classroom, se houver)
function cabecalhoGrupo(cfg, disciplina) {
  var cab = createEl("div", "prova-grupo-cab");
  cab.appendChild(createEl("h3", "", disciplina));
  var disc = discDe(cfg, disciplina);
  var badge = disc && classroomBadge(disc.classroom);
  if (badge) cab.appendChild(badge);
  return cab;
}

function agruparPorMateria(itens) {
  var mapa = {};
  var ordem = [];
  itens.forEach(function (x) {
    if (!mapa[x.disciplina]) {
      mapa[x.disciplina] = [];
      ordem.push(x.disciplina);
    }
    mapa[x.disciplina].push(x);
  });
  return { mapa: mapa, ordem: ordem };
}

function buildProvasBySubject() {
  var wrap = $("#exam-calendar");
  var cfg = state.cfg;
  if (!wrap || !cfg) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var provas = cfg.provas || [];
  if (!provas.length) {
    wrap.appendChild(
      emptyState("", "Nada marcado ainda. Quando o representante cadastrar, aparece aqui."),
    );
    return;
  }

  var g = agruparPorMateria(provas);
  function proxima(d) {
    return g.mapa[d].slice().sort(ordemProvas)[0];
  }
  g.ordem.sort(function (x, y) {
    return ordemProvas(proxima(x), proxima(y));
  });

  g.ordem.forEach(function (disciplina) {
    var grupo = createEl("div", "prova-grupo");
    grupo.appendChild(cabecalhoGrupo(cfg, disciplina));
    g.mapa[disciplina].sort(ordemProvas).forEach(function (p) {
      grupo.appendChild(makeProva(p, true));
    });
    wrap.appendChild(grupo);
  });
}

function buildProvasByDate() {
  var wrap = $("#exam-calendar");
  var cfg = state.cfg;
  if (!wrap || !cfg) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var provas = (cfg.provas || []).slice().sort(ordemProvas);
  if (!provas.length) {
    wrap.appendChild(
      emptyState("", "Nada marcado ainda. Quando o representante cadastrar, aparece aqui."),
    );
    return;
  }
  var chaveAtual = "";
  provas.forEach(function (p) {
    var d = partesDaData(p.data);
    var chave = jaPassou(p) ? "passou" : d.ano + "-" + d.mes;
    if (chave !== chaveAtual) {
      chaveAtual = chave;
      var rotulo = chave === "passou" ? "Já passaram" : MESES_LONGOS[d.mes] + " " + d.ano;
      wrap.appendChild(createEl("div", "mes-marca", rotulo));
    }
    wrap.appendChild(makeProva(p, false));
  });
}

function buildProvas() {
  if (state.provasView === "date") buildProvasByDate();
  else buildProvasBySubject();
}

function initProvasToggle() {
  var btnSubject = $("#view-by-subject");
  var btnDate = $("#view-by-date");
  if (!btnSubject || !btnDate) return;

  function escolher(view) {
    state.provasView = view;
    var porMateria = view === "subject";
    btnSubject.classList.toggle("active", porMateria);
    btnDate.classList.toggle("active", !porMateria);
    btnSubject.setAttribute("aria-pressed", porMateria ? "true" : "false");
    btnDate.setAttribute("aria-pressed", porMateria ? "false" : "true");
    buildProvas();
  }

  btnSubject.addEventListener("click", function () {
    escolher("subject");
  });
  btnDate.addEventListener("click", function () {
    escolher("date");
  });
}

/* ══════════════════════════════════════════════
   MONITORIAS — agrupadas por matéria
   ══════════════════════════════════════════════ */

function pendente(t) {
  return !t || /confirmar|definir|desconhecid|aguardando/i.test(String(t));
}

function buildMonitorias(cfg) {
  var wrap = $("#monitorias");
  if (!wrap) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var itens = cfg.monitorias || [];
  if (!itens.length) {
    wrap.appendChild(emptyState("", "Nenhuma monitoria nesta turma por enquanto."));
    return;
  }

  // todas ainda sem horário e sala: um aviso só, em vez de várias linhas vazias
  var todasPendentes = itens.every(function (m) {
    return pendente(m.horario) && pendente(m.sala);
  });
  if (todasPendentes) {
    wrap.appendChild(
      emptyState("", "Os horários das monitorias ainda não saíram. Quando saírem, aparecem aqui."),
    );
    return;
  }

  var g = agruparPorMateria(itens);
  g.ordem.forEach(function (disciplina) {
    var grupo = createEl("div", "plantao-grupo");
    grupo.appendChild(cabecalhoGrupo(cfg, disciplina));

    g.mapa[disciplina].forEach(function (m) {
      var linha = createEl("div", "plantao");
      var semDia = pendente(m.dia);
      var semHora = pendente(m.horario);

      var quando = createEl("span", "plantao-quando");
      if (semDia && semHora) {
        quando.className += " a-confirmar";
        quando.textContent = "a confirmar";
      } else {
        var partes = [
          semDia ? "dia a confirmar" : m.dia,
          semHora ? "horário a confirmar" : m.horario,
        ];
        quando.textContent = partes.join(" · ");
      }
      linha.appendChild(quando);

      var semSala = pendente(m.sala);
      var sala = createEl("span", "plantao-sala" + (semSala ? " a-confirmar" : ""));
      sala.textContent = semSala ? "sala a confirmar" : semEmoji(m.sala);
      linha.appendChild(sala);
      grupo.appendChild(linha);
    });

    wrap.appendChild(grupo);
  });
}

/* ══════════════════════════════════════════════
   BARRA DE SEÇÕES — rolagem suave + item ativo
   ══════════════════════════════════════════════ */

function initSideNav() {
  var items = document.querySelectorAll('.aba-item[href^="#"]');
  // ordem em que as seções aparecem na página
  var sections = [
    "highlight",
    "links-section",
    "hoje-section",
    "grade-section",
    "provas-section",
    "monitorias-section",
  ];
  // a lista "Hoje" pertence à aba Hoje, que aponta para o começo da página
  var abaDaSecao = { "hoje-section": "highlight" };
  var topBtn = $("#back-to-top");
  var travado = false; // depois de tocar na barra, o item tocado manda até a rolagem parar
  var travaTimer;

  function rolarPara(seletor) {
    var alvo = document.querySelector(seletor);
    if (alvo)
      alvo.scrollIntoView({ behavior: reduzMovimento() ? "auto" : "smooth", block: "start" });
  }

  function marcar(id) {
    items.forEach(function (item) {
      var on = item.getAttribute("href") === "#" + id;
      if (on) item.setAttribute("aria-current", "true");
      else item.removeAttribute("aria-current");
    });
  }

  // abas e botão da próxima prova: rolagem suave até a seção
  document.querySelectorAll('.aba-item[href^="#"], .prox a[href^="#"]').forEach(function (a) {
    a.addEventListener("click", function (e) {
      e.preventDefault();
      var seletor = a.getAttribute("href");
      travado = true;
      clearTimeout(travaTimer);
      travaTimer = setTimeout(function () {
        travado = false;
      }, 900);
      marcar(seletor.slice(1));
      rolarPara(seletor);
    });
  });

  if (topBtn) {
    topBtn.addEventListener("click", function () {
      window.scrollTo({ top: 0, behavior: reduzMovimento() ? "auto" : "smooth" });
    });
  }

  // celular: Atalhos logo depois da próxima prova; desktop: coluna lateral, depois de Monitorias
  var atalhos = document.getElementById("links-section");
  var abaAtalhos = document.querySelector('.aba-item[href="#links-section"]');
  var largura = window.matchMedia("(min-width: 900px)");

  function posicionarAtalhos() {
    var principal = document.querySelector(".coluna-principal");
    var lateral = document.querySelector(".coluna-lateral");
    var barra = document.getElementById("faixa-abas");
    if (!atalhos || !principal || !lateral || !abaAtalhos || !barra) return;
    if (largura.matches) {
      lateral.appendChild(atalhos);
      barra.appendChild(abaAtalhos);
    } else {
      principal.insertBefore(atalhos, document.getElementById("hoje-section"));
      barra.insertBefore(abaAtalhos, barra.children[1]);
    }
  }

  function secaoVisivel(id) {
    var el = document.getElementById(id);
    return !!el && !el.hidden;
  }

  function updateActive() {
    var largo = window.matchMedia && window.matchMedia("(min-width: 900px)").matches;
    // no desktop monitorias fica fixa na lateral: só a coluna principal conta
    var lista = sections
      .filter(function (id) {
        return !largo || (id !== "links-section" && id !== "monitorias-section");
      })
      .filter(secaoVisivel);

    if (!travado && lista.length) {
      var current = lista[0];
      lista.forEach(function (id) {
        if (document.getElementById(id).getBoundingClientRect().top <= 140) current = id;
      });
      // no fim da página a última seção visível fica ativa
      var noFim = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      if (noFim && window.scrollY > 0) {
        var ultimas = sections.filter(secaoVisivel);
        current =
          largo && secaoVisivel("links-section") ? "links-section" : ultimas[ultimas.length - 1];
      }
      marcar(abaDaSecao[current] || current);
    }
    if (topBtn) topBtn.classList.toggle("visivel", window.scrollY > window.innerHeight * 1.5);
  }

  posicionarAtalhos();
  if (largura.addEventListener) largura.addEventListener("change", posicionarAtalhos);
  else largura.addListener(posicionarAtalhos);

  window.addEventListener("scroll", updateActive, { passive: true });
  window.addEventListener("resize", updateActive);
  state.atualizarAbas = function () {
    // some da barra o item cuja seção está escondida (modo férias)
    items.forEach(function (item) {
      item.hidden = !secaoVisivel(item.getAttribute("href").slice(1));
    });
    updateActive();
  };
  updateActive();
}

/* ══════════════════════════════════════════════
   COPIAR LINK
   ══════════════════════════════════════════════ */

function copiarTexto(texto) {
  if (navigator.clipboard && navigator.clipboard.writeText)
    return navigator.clipboard.writeText(texto);
  return new Promise(function (ok, falha) {
    try {
      var t = document.createElement("textarea");
      t.value = texto;
      t.setAttribute("readonly", "");
      t.style.position = "fixed";
      t.style.opacity = "0";
      document.body.appendChild(t);
      t.select();
      var feito = document.execCommand("copy");
      document.body.removeChild(t);
      feito ? ok() : falha(new Error("copy"));
    } catch (e) {
      falha(e);
    }
  });
}

function initCopiar() {
  var b = $("#copy-link-btn");
  if (!b) return;
  b.addEventListener("click", function () {
    copiarTexto(enderecoParaCompartilhar()).then(
      function () {
        mostrarToast("Link copiado.");
        anunciar("Link copiado.");
      },
      function () {
        mostrarToast("Não deu para copiar.");
        anunciar("Não deu para copiar o link.");
      },
    );
  });
}

/* ── Popover Compartilhar ── */

function initCompartilhar() {
  var btn = $("#share-btn");
  var pop = $("#share-pop");
  var fundo = $("#share-fundo");
  var aberto = false;
  if (!btn || !pop) return;

  function abrir() {
    aberto = true;
    pop.hidden = false;
    fundo.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    var primeiro = pop.querySelector(".share-item:not([hidden])");
    if (primeiro) primeiro.focus();
  }

  function fechar(devolverFoco) {
    if (!aberto) return;
    aberto = false;
    pop.hidden = true;
    fundo.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    if (devolverFoco) btn.focus();
  }

  btn.addEventListener("click", function () {
    if (aberto) fechar(true);
    else abrir();
  });

  // escolher um item fecha o popover (o foco volta ao botão, ou vai para a janela aberta)
  pop.addEventListener("click", function (e) {
    var item = e.target.closest(".share-item");
    if (!item) return;
    var abreJanela = item.id === "qr-code-btn" || item.id === "install-app-btn";
    fechar(!abreJanela);
  });

  fundo.addEventListener("click", function () {
    fechar(true);
  });

  // durante o tour, o foco e os cliques no balão não fecham o menu
  function noTour(el) {
    return !!(el && window.CDTour && window.CDTour.ativo() && el.closest(".cdtour-raiz"));
  }

  document.addEventListener("click", function (e) {
    if (aberto && !e.target.closest("#share-wrap") && !noTour(e.target)) fechar(false);
  });

  document.addEventListener("keydown", function (e) {
    if (aberto && e.key === "Escape") {
      e.preventDefault();
      fechar(true);
    }
  });

  // Tab para fora do popover também fecha
  pop.addEventListener("focusout", function (e) {
    var alvo = e.relatedTarget;
    if (aberto && alvo && !alvo.closest("#share-wrap") && !noTour(alvo)) fechar(false);
  });
}

/* ══════════════════════════════════════════════
   JANELAS (modais): foco preso, Esc fecha, devolve o foco
   ══════════════════════════════════════════════ */

var modalAberto = null;
var focoAnterior = null;

function focaveis(box) {
  return Array.prototype.filter.call(
    box.querySelectorAll('a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])'),
    function (el) {
      return el.offsetParent !== null;
    },
  );
}

function openModal(id, gatilho) {
  var m = document.getElementById(id);
  if (!m) return;
  if (modalAberto) closeModal();
  focoAnterior = gatilho || document.activeElement;
  m.classList.add("open");
  document.body.style.overflow = "hidden";
  modalAberto = m;
  var box = m.querySelector(".folha");
  var f = focaveis(box);
  if (f.length) f[0].focus();
}

function closeModal() {
  if (!modalAberto) return;
  modalAberto.classList.remove("open");
  modalAberto = null;
  document.body.style.overflow = "";
  if (focoAnterior && focoAnterior.focus) focoAnterior.focus();
  focoAnterior = null;
}

document.addEventListener("keydown", function (e) {
  if (!modalAberto) return;
  if (e.key === "Escape") {
    e.preventDefault();
    closeModal();
    return;
  }
  if (e.key !== "Tab") return;
  var f = focaveis(modalAberto.querySelector(".folha"));
  if (!f.length) return;
  var primeiro = f[0],
    ultimo = f[f.length - 1];
  if (e.shiftKey && document.activeElement === primeiro) {
    e.preventDefault();
    ultimo.focus();
  } else if (!e.shiftKey && document.activeElement === ultimo) {
    e.preventDefault();
    primeiro.focus();
  }
});

document.addEventListener("click", function (e) {
  if (modalAberto && e.target === modalAberto) closeModal();
});

/* ── QR Code ── */

function initQrModal() {
  var qrBtn = $("#qr-code-btn");
  var img = $("#qr-img");
  var urlText = $("#qr-url-text");
  var urlAtual = "";

  function apiUrl() {
    // QR gerado por api.qrserver.com (terceiro): a URL só é enviada quando a pessoa abre a janela
    return (
      "https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=" +
      encodeURIComponent(urlAtual)
    );
  }

  if (qrBtn)
    qrBtn.addEventListener("click", function () {
      urlAtual = enderecoParaCompartilhar();
      if (img) img.src = apiUrl();
      if (urlText) urlText.textContent = urlAtual;
      openModal("modal-qr", qrBtn);
    });

  ["modal-qr-close", "modal-qr-close2"].forEach(function (id) {
    var b = document.getElementById(id);
    if (b) b.addEventListener("click", closeModal);
  });

  var dl = $("#btn-download-qr");
  if (dl)
    dl.addEventListener("click", function () {
      var nome = "CentralDesk-qrcode.png";
      fetch(apiUrl())
        .then(function (r) {
          return r.blob();
        })
        .then(function (blob) {
          var a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = nome;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(function () {
            URL.revokeObjectURL(a.href);
          }, 1000);
        })
        .catch(function () {
          window.open(apiUrl(), "_blank", "noopener");
        });
    });
}

/* ── Atalho no celular ── */

window.addEventListener("beforeinstallprompt", function (e) {
  e.preventDefault();
  window._installPrompt = e;
});

function initInstallModal() {
  var btn = $("#install-app-btn");
  if (btn)
    btn.addEventListener("click", function () {
      // se o navegador oferece a instalação nativa, usa; senão mostra o passo a passo
      if (window._installPrompt) window._installPrompt.prompt();
      else openModal("modal-install", btn);
    });

  ["modal-install-close", "modal-install-close2"].forEach(function (id) {
    var b = document.getElementById(id);
    if (b) b.addEventListener("click", closeModal);
  });

  var tabs = Array.prototype.slice.call(document.querySelectorAll(".install-tab"));
  function ativar(tab, focar) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.classList.toggle("active", on);
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
    });
    var which = tab.getAttribute("data-tab");
    document.getElementById("steps-android").classList.toggle("hidden", which !== "android");
    document.getElementById("steps-iphone").classList.toggle("hidden", which !== "iphone");
    if (focar) tab.focus();
  }
  tabs.forEach(function (tab, i) {
    tab.addEventListener("click", function () {
      ativar(tab, false);
    });
    tab.addEventListener("keydown", function (e) {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        ativar(tabs[(i + 1) % tabs.length], true);
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        ativar(tabs[(i - 1 + tabs.length) % tabs.length], true);
      }
    });
  });
}

/* ══════════════════════════════════════════════
   SELETOR DE TURMA — por nível, depois um bloco por curso
   ══════════════════════════════════════════════ */

var picker = { lista: [], consulta: "" };

function normalizar(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

var NIVEIS = { graduacao: 1, especializacao: 2, pos: 3, curta: 4 };

var NIVEIS_ROTULO = {
  graduacao: "Graduação",
  especializacao: "Especialização",
  pos: "Mestrado e doutorado",
  curta: "Cursos curtos",
};

function nivelDe(t) {
  return t.curso && NIVEIS[t.curso.nivel] ? t.curso.nivel : "outras";
}

function ordenarGrupos(a, b) {
  if (!a.curso) return 1;
  if (!b.curso) return -1;
  if (a.curso.ordem !== b.curso.ordem) return a.curso.ordem - b.curso.ordem;
  return a.nome.localeCompare(b.nome, "pt-BR");
}

function metaDaTurma(t) {
  var partes = [];
  if (t.semestre) partes.push("Semestre " + t.semestre);
  if (t.ingresso) partes.push("Ingresso " + t.ingresso);
  var rotuloLetra = normalizar("turma " + t.letra);
  if (t.letra && normalizar(t.nome).indexOf(rotuloLetra) < 0) partes.push("Turma " + t.letra);
  return partes.join(" · ");
}

function criarLinhaTurma(t) {
  var a = document.createElement("a");
  a.className = "turma-linha";
  a.href = caminhoBase() + "?t=" + encodeURIComponent(t.slug);
  a.addEventListener("click", function () {
    DB.lembrarTurma(t.slug);
    // grava o tema do curso para a próxima tela já abrir pintada
    aplicarCurso(t.curso);
  });

  var letra = String(t.letra || t.nome.charAt(0))
    .slice(0, 2)
    .toUpperCase();
  var selo = createEl("span", "turma-letra", letra);
  selo.setAttribute("aria-hidden", "true");
  a.appendChild(selo);

  var texto = createEl("span", "turma-card-text");
  var linha = createEl("span", "turma-card-name-row");
  linha.appendChild(createEl("span", "turma-card-name", t.nome));
  if (t.ferias) linha.appendChild(createEl("span", "badge-ferias", "Recesso"));
  texto.appendChild(linha);
  var meta = metaDaTurma(t);
  if (meta) texto.appendChild(createEl("span", "turma-card-meta", meta));
  a.appendChild(texto);
  a.appendChild(icon("i-arrow"));
  return a;
}

function criarBlocoCurso(g, id) {
  var chave = window.CDTheme && g.curso ? window.CDTheme.curso.chave(g.curso) : "";
  var sec = createEl("section", "turma-grupo");
  if (chave) sec.setAttribute("data-curso", chave);
  sec.setAttribute("aria-labelledby", id);

  var cab = createEl("div", "turma-grupo-cab");
  cab.appendChild(figura("cur-" + (chave || "neutro"), ""));
  var titulos = createEl("div");
  var h3 = createEl("h3", "", g.nome);
  h3.id = id;
  titulos.appendChild(h3);
  titulos.appendChild(
    createEl("p", "", g.turmas.length === 1 ? "1 turma" : g.turmas.length + " turmas"),
  );
  cab.appendChild(titulos);
  sec.appendChild(cab);

  var cards = createEl("div", "picker-cards");
  g.turmas
    .sort(function (a, b) {
      return a.nome.localeCompare(b.nome, "pt-BR");
    })
    .forEach(function (t) {
      cards.appendChild(criarLinhaTurma(t));
    });
  sec.appendChild(cards);
  return sec;
}

function renderLista() {
  var box = $("#picker-list");
  box.innerHTML = "";
  box.setAttribute("aria-busy", "false");

  var q = normalizar(picker.consulta);
  var filtradas = picker.lista.filter(function (t) {
    if (!q) return true;
    var campos = [t.nome, t.curso && t.curso.nome, t.curso && t.curso.sigla];
    var texto = normalizar(campos.concat([t.letra, t.ingresso, t.semestre, "turma"]).join(" "));
    return q.split(/\s+/).every(function (palavra) {
      return texto.indexOf(palavra) >= 0;
    });
  });

  $("#picker-count").textContent =
    filtradas.length === 1 ? "1 turma encontrada." : filtradas.length + " turmas encontradas.";

  if (!filtradas.length) {
    box.appendChild(
      emptyState(
        "",
        picker.lista.length
          ? "Nenhuma turma com esse nome. Peça ao representante para criar a sua."
          : "Ainda não há turmas disponíveis. Peça ao representante para criar a sua.",
      ),
    );
    return;
  }

  // nível -> curso -> turmas
  var niveis = {};
  filtradas.forEach(function (t) {
    var nv = nivelDe(t);
    if (!niveis[nv]) niveis[nv] = { grupos: {}, lista: [] };
    var chave = t.curso ? t.curso.nome : "Outras turmas";
    var grupos = niveis[nv].grupos;
    if (!grupos[chave]) {
      grupos[chave] = { nome: chave, curso: t.curso, turmas: [] };
      niveis[nv].lista.push(grupos[chave]);
    }
    grupos[chave].turmas.push(t);
  });

  var ordemNiveis = Object.keys(niveis).sort(function (a, b) {
    return (NIVEIS[a] || 99) - (NIVEIS[b] || 99);
  });

  var n = 0;
  ordemNiveis.forEach(function (nv) {
    var sec = createEl("section", "turma-nivel");
    var hid = "nivel-" + nv;
    var h2 = createEl("h2", "", NIVEIS_ROTULO[nv] || "Outras turmas");
    h2.id = hid;
    sec.setAttribute("aria-labelledby", hid);
    sec.appendChild(h2);

    var blocos = createEl("div", "picker-blocos");
    niveis[nv].lista.sort(ordenarGrupos).forEach(function (g) {
      blocos.appendChild(criarBlocoCurso(g, "grupo-" + n++));
    });
    sec.appendChild(blocos);
    box.appendChild(sec);
  });
}

function initPicker() {
  var input = $("#picker-search");
  if (!input) return;
  input.addEventListener("input", function () {
    picker.consulta = input.value;
    renderLista();
  });
}

function esqueletosSeletor() {
  var html = "";
  for (var i = 0; i < 3; i++) html += '<div class="skeleton sk-pick"></div>';
  return html;
}

function abrirSeletor(opts) {
  opts = opts || {};
  var token = ++state.token;
  setView("turmas");
  esconderStatus();
  resetCabecalho();
  document.title = "Escolha sua turma · CentralDesk | CESAR School";

  if (opts.aviso) {
    // tira o ?t= inválido da barra de endereço sem perder o aviso
    try {
      sessionStorage.setItem("centraldesk:aviso", opts.aviso);
    } catch (e) {}
    if (DB.slugDaUrl()) history.replaceState(null, "", caminhoBase());
  }
  var aviso = $("#picker-aviso");
  aviso.hidden = !opts.aviso;
  if (opts.aviso) $("#picker-aviso-text").textContent = opts.aviso;

  var box = $("#picker-list");
  box.setAttribute("aria-busy", "true");
  box.innerHTML = esqueletosSeletor();
  $("#picker-search").value = "";
  picker.consulta = "";

  var r = DB.listarTurmas();
  var mostrouCache = false;
  if (r.cache && r.cache.lista.length) {
    picker.lista = r.cache.lista;
    renderLista();
    mostrouCache = true;
  }

  r.rede.then(function (res) {
    if (token !== state.token) return;
    var lista;
    if (res.status === "ok") {
      lista = res.lista;
      esconderStatus();
    } else if (mostrouCache) {
      lista = r.cache.lista;
      var hora = r.cache.em ? " de " + horaDe(r.cache.em) : "";
      mostrarStatus(
        "Mostrando dados salvos" + hora + ". Pode estar desatualizado.",
        "Atualizar",
        function () {
          abrirSeletor(opts);
        },
      );
    } else {
      lista = DB.listaConfig();
      if (!lista.length) {
        mostrarErro("Não deu para carregar os dados agora. Confira sua conexão.", function () {
          abrirSeletor(opts);
        });
        return;
      }
      mostrarStatus(
        "Não deu para carregar a lista agora. Confira sua conexão.",
        "Tentar de novo",
        function () {
          abrirSeletor(opts);
        },
      );
    }

    // só uma turma ativa: entra direto (o "Trocar de turma" continua no cabeçalho)
    if (opts.auto && lista.length === 1) {
      DB.lembrarTurma(lista[0].slug);
      history.replaceState(null, "", caminhoBase() + "?t=" + encodeURIComponent(lista[0].slug));
      abrirTurma(lista[0].slug);
      return;
    }

    picker.lista = lista;
    renderLista();
    state.animado = true;
    var temMouse = window.matchMedia && window.matchMedia("(pointer: fine)").matches;
    if (temMouse && !opts.aviso) $("#picker-search").focus({ preventScroll: true });
  });
}

/* ══════════════════════════════════════════════
   TURMA
   ══════════════════════════════════════════════ */

function reporEsqueletos() {
  $("#highlight").setAttribute("aria-busy", "true");
  $("#highlight").classList.remove("is-soon", "is-vazio");
  $("#highlight-title").textContent = "Carregando…";
  $("#highlight-description").textContent = "";
  $("#highlight-room").textContent = "";
  $("#highlight-date").textContent = "";
  $("#highlight-disc").textContent = "";
  $("#highlight-sr").textContent = "";
  $("#highlight-count").hidden = true;

  var sk = function (n) {
    var h = "";
    for (var i = 0; i < n; i++) h += '<div class="skeleton sk-linha"></div>';
    return h;
  };
  [
    ["#hoje-lista", 2],
    ["#important-links", 3],
    ["#weekly-schedule", 2],
    ["#exam-calendar", 2],
    ["#monitorias", 2],
  ].forEach(function (x) {
    var el = $(x[0]);
    el.innerHTML = sk(x[1]);
    el.setAttribute("aria-busy", "true");
  });
}

// modo férias: some o que depende do semestre (próxima prova, hoje, semana, monitorias)
// e mantém provas e atalhos. O flag vem de cada carga (rede); o cache só vale se a rede falhar.
function aplicarFerias(ferias) {
  $("#ferias-box").hidden = !ferias;
  ["#highlight", "#hoje-section", "#grade-section", "#monitorias-section"].forEach(function (s) {
    $(s).hidden = ferias;
  });
  if (state.atualizarAbas) state.atualizarAbas();
}

function renderTurma(cfg) {
  window.CONFIG = cfg;
  state.cfg = cfg;
  setView("turma");
  var chave = aplicarCurso(cfg.curso);
  applyBase(cfg);
  buildHero(cfg, chave);
  aplicarFerias(!!cfg.modoFerias);
  buildHighlight(cfg);
  buildHoje(cfg);
  buildLinks(cfg);
  buildGrade(cfg);
  buildProvas();
  buildMonitorias(cfg);
  if (state.atualizarAbas) state.atualizarAbas();
  state.animado = true;
}

function abrirTurma(slug) {
  var token = ++state.token;
  setView("turma");
  esconderStatus();
  if (!state.cfg || state.cfg.slug !== slug) reporEsqueletos();

  var r = DB.carregarTurma(slug);
  var desenhou = false;
  if (r.cache) {
    renderTurma(r.cache.cfg);
    desenhou = true;
  }

  r.rede.then(function (res) {
    if (token !== state.token) return;

    if (res.status === "ok") {
      DB.lembrarTurma(slug);
      if (!DB.slugDaUrl())
        history.replaceState(null, "", caminhoBase() + "?t=" + encodeURIComponent(slug));
      esconderStatus();
      renderTurma(res.cfg);
      return;
    }

    if (res.status === "nao-encontrada") {
      // turma inexistente ou oculta: não usa cache nem config.js
      if (DB.turmaLembrada() === slug) DB.esquecerTurma();
      state.cfg = null;
      abrirSeletor({ aviso: "Essa turma não está disponível." });
      return;
    }

    // falha de rede
    var tentar = function () {
      abrirTurma(slug);
    };
    if (desenhou) {
      var hora = r.cache.em ? " de " + horaDe(r.cache.em) : "";
      mostrarStatus(
        "Mostrando dados salvos" + hora + ". Pode estar desatualizado.",
        "Atualizar",
        tentar,
      );
    } else if (window.CONFIG && slug === DB.defaultSlug) {
      // turma original, sem cache: usa o config.js que vem com o site
      renderTurma(window.CONFIG);
      mostrarStatus(
        "Não deu para carregar os dados agora. Confira sua conexão.",
        "Tentar de novo",
        tentar,
      );
    } else {
      mostrarErro("Não deu para carregar os dados agora. Confira sua conexão.", tentar);
    }
  });
}

/* ══════════════════════════════════════════════
   INICIALIZAÇÃO
   ══════════════════════════════════════════════ */

function iniciarFluxo() {
  state.animado = false;
  var params = new URLSearchParams(location.search);

  if (!DB) {
    mostrarErroBoot();
    return;
  }

  // sem Supabase configurado: funciona só com o config.js (turma única)
  if (!DB.configurado) {
    if (!window.CONFIG) {
      mostrarErroBoot();
      return;
    }
    renderTurma(window.CONFIG);
    return;
  }

  if (params.has("escolher")) {
    abrirSeletor({});
    return;
  }

  // aviso guardado antes de limpar a URL (ex.: turma indisponível)
  var avisoGuardado = null;
  try {
    avisoGuardado = sessionStorage.getItem("centraldesk:aviso");
    sessionStorage.removeItem("centraldesk:aviso");
  } catch (e) {}
  if (avisoGuardado && !DB.slugDaUrl()) {
    abrirSeletor({ aviso: avisoGuardado });
    return;
  }

  var slug = DB.slugDaUrl() || DB.turmaLembrada();
  if (slug) abrirTurma(slug);
  else abrirSeletor({ auto: true });
}

function bootCentralDesk() {
  try {
    // ligações que não dependem dos dados (uma vez só)
    initCopiar();
    initCompartilhar();
    initSideNav();
    initProvasToggle();
    initQrModal();
    initInstallModal();
    initPicker();
    initTourReplay();
    $("#status-refresh").addEventListener("click", function () {
      if (state.onRefresh) state.onRefresh();
    });
    iniciarFluxo();
  } catch (err) {
    console.error("[CentralDesk] falha ao montar a página:", err);
    mostrarErroBoot();
  }
}

if (document.readyState !== "loading") bootCentralDesk();
else document.addEventListener("DOMContentLoaded", bootCentralDesk);

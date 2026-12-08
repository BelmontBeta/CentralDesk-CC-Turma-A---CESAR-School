// =====================================================
// CentralDesk · CESAR School — script.js
// Depende de: theme.js (tema), config.js (dados de reserva),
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

var state = {
  cfg: null,
  animado: false,   // animações de entrada só rodam na primeira montagem
  token: 0,         // ignora respostas de cargas antigas
  provasView: "subject",
  onRefresh: null,
};

function $(sel) { return document.querySelector(sel); }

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

function reduzMovimento() {
  return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function safeUrl(u) { return DB ? DB.safeUrl(u) : ""; }

function formatDate(dateStr) {
  var parts  = dateStr.split("-");
  var months = ["JAN","FEV","MAR","ABR","MAI","JUN","JUL","AGO","SET","OUT","NOV","DEZ"];
  return String(parts[2]).padStart(2, "0") + " " + months[Number(parts[1]) - 1];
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

// entrada suave (stagger de 40ms), só na primeira montagem
function reveal(el, i) {
  if (state.animado || reduzMovimento()) return el;
  el.classList.add("reveal");
  el.style.setProperty("--i", Math.min(i, 12));
  return el;
}

function anunciar(msg) {
  var r = $("#live-region");
  if (!r) return;
  r.textContent = "";
  setTimeout(function () { r.textContent = msg; }, 30);
}

function emptyState(titulo, texto) {
  var d = createEl("div", "empty-state");
  if (titulo) d.appendChild(createEl("strong", "", titulo));
  d.appendChild(createEl("p", "", texto));
  return d;
}

/* ══════════════════════════════════════════════
   TEMA — a lógica está em theme.js; aqui só o logo
   ══════════════════════════════════════════════ */

function syncLogo() {
  var logo = $("#school-logo");
  var cfg = state.cfg || window.CONFIG;
  if (!logo || !cfg || !cfg.logos) return;
  var claro = document.documentElement.getAttribute("data-theme") === "light";
  var src = safeUrl(claro ? cfg.logos.light : cfg.logos.dark);
  if (src) logo.setAttribute("src", src);
}

document.addEventListener("cdtheme", function () {
  var h = document.documentElement;
  h.classList.add("theme-anim");
  setTimeout(function () { h.classList.remove("theme-anim"); }, 260);
  syncLogo();
});

/* ══════════════════════════════════════════════
   TELAS — turma, seletor, erro
   ══════════════════════════════════════════════ */

function setView(modo) {
  document.body.setAttribute("data-view", modo);
  $("#view-turma").hidden  = modo !== "turma";
  $("#view-turmas").hidden = modo !== "turmas";
  $("#boot-error").hidden  = modo !== "erro";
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
  $("#boot-error-retry").onclick = acao || function () { location.reload(); };
  resetCabecalho();
}

function mostrarErroBoot() {
  mostrarErro("Não foi possível montar a página. Recarregue e, se continuar, avise o representante.");
}

// cabeçalho neutro (seletor e erro)
function resetCabecalho() {
  state.cfg = null;
  $("#hub-title").textContent = "CentralDesk";
  $("#hub-subtitle").textContent = "Provas, grade e monitorias · CESAR School";
  document.title = "CentralDesk · Provas, grade e monitorias da CC Turma A | CESAR School";
  var fl = $(".footer-links");
  if (fl) fl.hidden = true;
  $("#footer-text").textContent = "Feito por colegas, para a turma · CESAR School";
  syncLogo();
}

function caminhoBase() { return location.pathname; }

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
  var h1 = $("#hub-title");
  h1.textContent = "CentralDesk · ";
  h1.appendChild(createEl("span", "nowrap", cfg.turma));
  $("#hub-subtitle").textContent = "Semestre " + cfg.semestre + " · Provas, grade e monitorias · CESAR School";
  document.title = "CentralDesk · Provas, grade e monitorias da " + cfg.turma + " | CESAR School";

  // crédito pessoal só na turma original; as outras recebem texto neutro
  var original = !cfg.slug || (DB && cfg.slug === DB.defaultSlug);
  var ft = $("#footer-text");
  if (ft) ft.textContent = original
    ? "Feito por Caio Belmont, ex-representante de " + cfg.turma + " de Ciência da Computação 2026.1" +
      ", inspirado por Thony Barreto. Ao Infinito e Além! · CESAR School"
    : "Feito por colegas, para a turma · CESAR School";

  function ligarExterno(id, url) {
    var a = document.getElementById(id);
    if (!a) return;
    var ok = safeUrl(url);
    a.hidden = !ok || !original;
    if (ok) a.href = ok;
  }
  ligarExterno("github-link", cfg.githubUrl);
  ligarExterno("linkedin-link", cfg.linkedinUrl);
  var rodapeLinks = $(".footer-links");
  if (rodapeLinks) rodapeLinks.hidden = !original;

  var wa = $("#whatsapp-btn");
  var waUrl = safeUrl(cfg.whatsappLink);
  if (wa) { wa.hidden = !waUrl; if (waUrl) wa.href = waUrl; }

  syncLogo();
}

/* ══════════════════════════════════════════════
   PRÓXIMA PROVA
   ══════════════════════════════════════════════ */

function horarioUtil(h) {
  return h && String(h).trim() && !/^a confirmar$/i.test(String(h).trim());
}

function contarAte(el, alvo) {
  if (state.animado || reduzMovimento() || alvo < 2) { el.textContent = alvo; return; }
  var ini = performance.now(), dur = 500;
  (function passo(t) {
    var p = Math.min(1, (t - ini) / dur);
    el.textContent = Math.round(alvo * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(passo);
  })(ini);
}

function buildHighlight(cfg) {
  var sec   = $("#highlight");
  var ht    = $("#highlight-title");
  var hd    = $("#highlight-description");
  var hr    = $("#highlight-room");
  var hy    = $("#highlight-days");
  var hl    = $("#highlight-label");
  var hc    = $("#highlight-count");
  var hdate = $("#highlight-date");

  var futuras = (cfg.provas || [])
    .map(function (p) { return Object.assign({}, p, { days: daysUntil(p.data) }); })
    .filter(function (p) { return p.days >= 0; })
    .sort(function (a, b) { return a.days - b.days; });

  sec.setAttribute("aria-busy", "false");
  sec.classList.remove("is-soon");
  hc.classList.remove("is-word");

  if (!futuras.length) {
    ht.textContent = "Nenhuma prova marcada por enquanto";
    hd.textContent = "Quando sair a próxima avaliação, ela aparece aqui.";
    hr.textContent = "";
    hy.textContent = "—";
    hl.textContent = "";
    hc.classList.add("is-word");
    hdate.textContent = "";
    return;
  }

  var n       = futuras[0];
  var parts   = n.data.split("-");
  var dateObj = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));

  // a disciplina aparece só no título; horário e sala só se existirem
  ht.textContent = n.disciplina + " · " + n.tipo;
  hd.textContent = horarioUtil(n.horario) ? "Horário: " + n.horario : "";
  hr.textContent = n.sala ? "Sala: " + n.sala : "";
  hdate.textContent = dateObj.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short" });

  if (n.days === 0 || n.days === 1) {
    hy.textContent = n.days === 0 ? "Hoje" : "Amanhã";
    hc.classList.add("is-word");
    sec.classList.add("is-soon");
  } else {
    hl.textContent = "dias";
    contarAte(hy, n.days);
  }
}

/* ══════════════════════════════════════════════
   LINKS IMPORTANTES
   ══════════════════════════════════════════════ */

function buildLinks(cfg) {
  var wrap = $("#important-links");
  if (!wrap) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var itens = (cfg.links || []).filter(function (l) { return safeUrl(l.url); });
  if (!itens.length) {
    wrap.style.display = "block";
    wrap.appendChild(emptyState("", "Nenhum link por aqui ainda. Se faltar algum, avise o representante da turma."));
    return;
  }
  wrap.style.display = "";

  itens.forEach(function (link, i) {
    var a = document.createElement("a");
    a.className = "link-card";
    a.href      = safeUrl(link.url);
    a.target    = "_blank";
    a.rel       = "noopener noreferrer";

    var left = createEl("div", "link-card-left");
    var ic   = createEl("div", "link-icon", link.icon || "🔗");
    ic.setAttribute("aria-hidden", "true");
    var txt  = createEl("div", "link-text-main", link.label);
    left.appendChild(ic);
    left.appendChild(txt);

    var right = createEl("div", "link-card-right");
    if (link.type === "pdf") right.appendChild(createEl("span", "badge badge-secondary", "PDF"));
    right.appendChild(icon("i-arrow", "link-arrow"));

    a.appendChild(left);
    a.appendChild(right);
    a.appendChild(createEl("span", "sr-only", "(abre em nova aba)"));
    wrap.appendChild(reveal(a, i));
  });
}

/* ══════════════════════════════════════════════
   GRADE SEMANAL
   ══════════════════════════════════════════════ */

function limparAviso(nome) {
  return String(nome || "").replace(/\s*⚠️?\s*ver grupo/i, "").trim();
}

function buildGrade(cfg) {
  var wrap = $("#weekly-schedule");
  if (!wrap) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var grade = cfg.grade || [];
  var temAviso = grade.some(function (d) { return d.aulas.some(function (a) { return a.aviso; }); });
  $("#grade-aviso").hidden = !temAviso;

  if (!grade.length) {
    wrap.style.display = "block";
    wrap.appendChild(emptyState("", "A grade da semana ainda não foi cadastrada."));
    return;
  }
  wrap.style.display = "";

  var dias = ["Domingo","Segunda","Terça","Quarta","Quinta","Sexta","Sábado"];
  var hoje = dias[new Date().getDay()];

  grade.forEach(function (dayObj, i) {
    var card   = createEl("div", "day-card");
    var header = createEl("div", "day-header");
    var titleW = createEl("div", "day-title-wrap");

    titleW.appendChild(createEl("span", "day-title", dayObj.dia));
    if (dayObj.emoji) {
      var em = createEl("span", "day-emoji", dayObj.emoji);
      em.setAttribute("aria-hidden", "true");
      titleW.appendChild(em);
    }
    header.appendChild(titleW);

    if (dayObj.dia === hoje) {
      card.classList.add("day-today");
      card.setAttribute("aria-current", "date");
      header.appendChild(createEl("span", "day-label", "Hoje"));
    }
    card.appendChild(header);

    var body = createEl("div", "day-body");
    dayObj.aulas.forEach(function (aula) {
      var block = createEl("div", "class-block" + (aula.aviso ? " class-block-warning" : ""));
      block.appendChild(createEl("div", "class-time", aula.horario));
      block.appendChild(createEl("div", "class-name", limparAviso(aula.disciplina)));
      if (aula.sala) block.appendChild(createEl("div", "class-location", aula.sala));
      if (aula.aviso) {
        var w = createEl("span", "warn-btn");
        w.appendChild(icon("i-warn"));
        w.appendChild(document.createTextNode("Ver grupo"));
        block.appendChild(w);
      }
      body.appendChild(block);
    });

    card.appendChild(body);
    wrap.appendChild(reveal(card, i));
  });
}

/* ══════════════════════════════════════════════
   PROVAS
   ══════════════════════════════════════════════ */

function porData(a, b) { return a.data < b.data ? -1 : a.data > b.data ? 1 : 0; }

function jaPassou(p) { return daysUntil(p.data) < 0; }

// próximas primeiro (da mais perto para a mais longe); as que já passaram vão para o fim
function ordemProvas(a, b) {
  var pa = jaPassou(a), pb = jaPassou(b);
  if (pa !== pb) return pa ? 1 : -1;
  if (pa) return porData(b, a);
  return porData(a, b);
}

function makeExamItem(p) {
  var passou = jaPassou(p);
  var item   = createEl("div", "exam-item" + (passou ? " is-past" : ""));
  var dateEl = createEl("div", "exam-date");
  dateEl.appendChild(createEl("div", "date-full", formatDate(p.data)));

  var main = createEl("div", "exam-main");
  main.appendChild(createEl("div", "exam-title", p.disciplina));
  var meta = [horarioUtil(p.horario) ? p.horario : "Horário a confirmar", p.sala ? "Sala: " + p.sala : ""]
    .filter(Boolean).join(" · ");
  var metaEl = createEl("div", "exam-meta", meta);
  if (passou) metaEl.appendChild(createEl("span", "exam-past", "Já passou"));
  main.appendChild(metaEl);

  item.appendChild(dateEl);
  item.appendChild(main);
  if (p.tipo) item.appendChild(createEl("div", "exam-tag", p.tipo));
  return item;
}

function classroomBadge(url) {
  var u = safeUrl(url);
  if (!u) return null;
  // tira o "/u/<n>/" (conta de quem montou) e ignora link sem o código do curso
  u = u.replace(/(classroom\.google\.com)\/u\/\d+\//i, "$1/");
  if (/classroom\.google\.com/i.test(u) && /\/c\/?$/.test(u.split(/[?#]/)[0])) return null;
  var cl = document.createElement("a");
  cl.className = "badge badge-classroom";
  cl.href      = u;
  cl.target    = "_blank";
  cl.rel       = "noopener noreferrer";
  cl.appendChild(icon("i-ext"));
  cl.appendChild(document.createTextNode("Classroom"));
  return cl;
}

function discDe(cfg, nome) {
  return (cfg.disciplinas || []).find(function (d) { return d.nome === nome; });
}


function buildProvasBySubject() {
  var wrap = $("#exam-calendar");
  var cfg = state.cfg;
  if (!wrap || !cfg) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var provas = cfg.provas || [];
  if (!provas.length) {
    wrap.appendChild(emptyState("", "Nenhuma prova marcada ainda. Quando alguém da turma cadastrar, aparece aqui."));
    return;
  }

  var map = {}, ordem = [];
  provas.forEach(function (p) {
    if (!map[p.disciplina]) { map[p.disciplina] = []; ordem.push(p.disciplina); }
    map[p.disciplina].push(p);
  });

  function proxima(d) { return map[d].slice().sort(ordemProvas)[0]; }
  ordem.sort(function (x, y) { return ordemProvas(proxima(x), proxima(y)); });

  var grid = createEl("div", "exam-two-col");
  ordem.forEach(function (disciplina, i) {
    var group = createEl("div", "exam-group");
    var gh = createEl("div", "exam-group-header");
    gh.appendChild(createEl("div", "exam-group-title", disciplina));

    var disc = discDe(cfg, disciplina);
    var badge = disc && classroomBadge(disc.classroom);
    if (badge) gh.appendChild(badge);
    group.appendChild(gh);

    var list = createEl("div", "exam-list");
    map[disciplina].sort(ordemProvas).forEach(function (p) { list.appendChild(makeExamItem(p)); });
    group.appendChild(list);
    grid.appendChild(reveal(group, i));
  });
  wrap.appendChild(grid);
}

function buildProvasByDate() {
  var wrap = $("#exam-calendar");
  var cfg = state.cfg;
  if (!wrap || !cfg) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var provas = (cfg.provas || []).slice().sort(ordemProvas);
  if (!provas.length) {
    wrap.appendChild(emptyState("", "Nenhuma prova marcada ainda. Quando alguém da turma cadastrar, aparece aqui."));
    return;
  }
  var list = createEl("div", "exam-list-flat");
  provas.forEach(function (p) { list.appendChild(makeExamItem(p)); });
  wrap.appendChild(list);
}

function buildProvas() {
  if (state.provasView === "date") buildProvasByDate();
  else buildProvasBySubject();
}

function posicionarThumb() {
  var g = $("#view-toggle");
  if (!g) return;
  var ativo = g.querySelector(".active");
  if (!ativo || !ativo.offsetWidth) return;
  g.style.setProperty("--x", ativo.offsetLeft + "px");
  g.style.setProperty("--w", ativo.offsetWidth + "px");
  g.classList.add("has-thumb");
}

function initProvasToggle() {
  var btnSubject = $("#view-by-subject");
  var btnDate    = $("#view-by-date");
  if (!btnSubject || !btnDate) return;

  function escolher(view) {
    state.provasView = view;
    var porMateria = view === "subject";
    btnSubject.classList.toggle("active", porMateria);
    btnDate.classList.toggle("active", !porMateria);
    btnSubject.setAttribute("aria-pressed", porMateria ? "true" : "false");
    btnDate.setAttribute("aria-pressed", porMateria ? "false" : "true");
    posicionarThumb();
    buildProvas();
  }

  btnSubject.addEventListener("click", function () { escolher("subject"); });
  btnDate.addEventListener("click", function () { escolher("date"); });

  window.addEventListener("resize", posicionarThumb);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(posicionarThumb);
  posicionarThumb();
}

/* ══════════════════════════════════════════════
   MONITORIAS — agrupadas por matéria
   ══════════════════════════════════════════════ */

function pendente(t) { return !t || /confirmar|definir|desconhecid|aguardando/i.test(String(t)); }

function buildMonitorias(cfg) {
  var wrap = $("#monitorias");
  if (!wrap) return;
  wrap.innerHTML = "";
  wrap.setAttribute("aria-busy", "false");

  var itens = cfg.monitorias || [];
  if (!itens.length) {
    wrap.appendChild(emptyState("", "Ainda não há monitorias cadastradas. Quando os horários saírem, eles aparecem aqui."));
    return;
  }

  // todas ainda sem horário e sala: um aviso só, em vez de vários cartões vazios
  if (itens.every(function (m) { return pendente(m.horario) && pendente(m.sala); })) {
    wrap.appendChild(emptyState("", "Os horários das monitorias ainda não saíram. Quando saírem, aparecem aqui."));
    return;
  }

  var map = {}, ordem = [];
  itens.forEach(function (m) {
    if (!map[m.disciplina]) { map[m.disciplina] = []; ordem.push(m.disciplina); }
    map[m.disciplina].push(m);
  });

  var grid = createEl("div", "exam-two-col");
  ordem.forEach(function (disciplina, i) {
    var group = createEl("div", "monitor-group");
    var gh = createEl("div", "monitor-group-header");
    gh.appendChild(createEl("div", "exam-group-title", disciplina));

    var disc = discDe(cfg, disciplina);
    var badge = disc && classroomBadge(disc.classroom);
    if (badge) gh.appendChild(badge);
    group.appendChild(gh);

    var list = createEl("div", "monitor-list");
    map[disciplina].forEach(function (m) {
      var item = createEl("div", "monitor-item");
      var dot = createEl("div", "monitor-dot");
      dot.setAttribute("aria-hidden", "true");
      item.appendChild(dot);

      var semDia  = pendente(m.dia);
      var semHora = pendente(m.horario);
      var semSala = pendente(m.sala);

      var tempo = semDia && semHora ? "Dia e horário a definir"
        : [semDia ? "Dia a definir" : m.dia, semHora ? "horário a definir" : m.horario].join(" · ");
      var main = createEl("div", "monitor-main");
      main.appendChild(createEl("div", "monitor-time", tempo));
      main.appendChild(createEl("div", "monitor-meta", semSala ? "Sala a definir" : m.sala));
      item.appendChild(main);

      var isOnline = !semSala && m.sala.toLowerCase().indexOf("online") !== -1;
      var isADef   = semHora || semDia;
      var tagCls   = isADef ? "badge tag-adefir" : isOnline ? "badge tag-online" : "badge tag-presencial";
      var tagTxt   = isADef ? "A definir"        : isOnline ? "Online"           : "Presencial";
      item.appendChild(createEl("span", tagCls, tagTxt));

      list.appendChild(item);
    });

    group.appendChild(list);
    grid.appendChild(reveal(group, i));
  });
  wrap.appendChild(grid);
}

/* ══════════════════════════════════════════════
   MENU DE SEÇÕES — rolagem suave + item ativo
   ══════════════════════════════════════════════ */

function initSideNav() {
  var items    = document.querySelectorAll('.side-nav-item[href^="#"]');
  var sections = ["links-section", "grade-section", "provas-section", "monitorias-section"];

  items.forEach(function (item) {
    item.addEventListener("click", function (e) {
      e.preventDefault();
      var target = document.querySelector(item.getAttribute("href"));
      if (target) target.scrollIntoView({ behavior: reduzMovimento() ? "auto" : "smooth", block: "start" });
    });
  });

  var topBtn = $("#back-to-top");
  if (topBtn) topBtn.addEventListener("click", function () {
    window.scrollTo({ top: 0, behavior: reduzMovimento() ? "auto" : "smooth" });
  });

  function updateActive() {
    var current = sections[0];
    sections.forEach(function (id) {
      var el = document.getElementById(id);
      if (el && el.getBoundingClientRect().top <= 140) current = id;
    });
    items.forEach(function (item) {
      var ativo = item.getAttribute("href") === "#" + current;
      item.classList.toggle("active", ativo);
      if (ativo) item.setAttribute("aria-current", "true"); else item.removeAttribute("aria-current");
    });
  }

  window.addEventListener("scroll", updateActive, { passive: true });
  updateActive();
}

/* ══════════════════════════════════════════════
   COPIAR LINK
   ══════════════════════════════════════════════ */

function copiarTexto(texto) {
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(texto);
  return new Promise(function (ok, falha) {
    try {
      var t = document.createElement("textarea");
      t.value = texto; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
      document.body.appendChild(t); t.select();
      var feito = document.execCommand("copy");
      document.body.removeChild(t);
      feito ? ok() : falha(new Error("copy"));
    } catch (e) { falha(e); }
  });
}

function initCopiar() {
  var b = $("#copy-link-btn");
  if (!b) return;
  var original = b.getAttribute("data-tip");
  var timer;
  b.addEventListener("click", function () {
    copiarTexto(enderecoParaCompartilhar()).then(function () {
      b.setAttribute("data-tip", "Link copiado!");
      b.classList.add("show-tip");
      anunciar("Link copiado!");
    }, function () {
      b.setAttribute("data-tip", "Não deu para copiar");
      b.classList.add("show-tip");
      anunciar("Não deu para copiar o link.");
    }).then(function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        b.classList.remove("show-tip");
        b.setAttribute("data-tip", original);
      }, 1500);
    });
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
    function (el) { return el.offsetParent !== null; }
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
  var box = m.querySelector(".modal-box");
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
  if (e.key === "Escape") { e.preventDefault(); closeModal(); return; }
  if (e.key !== "Tab") return;
  var f = focaveis(modalAberto.querySelector(".modal-box"));
  if (!f.length) return;
  var primeiro = f[0], ultimo = f[f.length - 1];
  if (e.shiftKey && document.activeElement === primeiro) { e.preventDefault(); ultimo.focus(); }
  else if (!e.shiftKey && document.activeElement === ultimo) { e.preventDefault(); primeiro.focus(); }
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
    return "https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=" + encodeURIComponent(urlAtual);
  }

  if (qrBtn) qrBtn.addEventListener("click", function () {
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
  if (dl) dl.addEventListener("click", function () {
    var nome = "CentralDesk-qrcode.png";
    fetch(apiUrl()).then(function (r) { return r.blob(); }).then(function (blob) {
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = nome;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    }).catch(function () { window.open(apiUrl(), "_blank", "noopener"); });
  });
}

/* ── Atalho no celular ── */

window.addEventListener("beforeinstallprompt", function (e) {
  e.preventDefault();
  window._installPrompt = e;
});

function initInstallModal() {
  var btn = $("#install-app-btn");
  if (btn) btn.addEventListener("click", function () {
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
    tab.addEventListener("click", function () { ativar(tab, false); });
    tab.addEventListener("keydown", function (e) {
      if (e.key === "ArrowRight") { e.preventDefault(); ativar(tabs[(i + 1) % tabs.length], true); }
      if (e.key === "ArrowLeft")  { e.preventDefault(); ativar(tabs[(i - 1 + tabs.length) % tabs.length], true); }
    });
  });
}

/* ══════════════════════════════════════════════
   SELETOR DE TURMA
   ══════════════════════════════════════════════ */

var picker = { lista: [], consulta: "" };

function normalizar(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

var NIVEIS = { graduacao: 1, especializacao: 2, pos: 3, curta: 4 };

function ordenarGrupos(a, b) {
  if (!a.curso) return 1;
  if (!b.curso) return -1;
  var na = NIVEIS[a.curso.nivel] || 9, nb = NIVEIS[b.curso.nivel] || 9;
  if (na !== nb) return na - nb;
  if (a.curso.ordem !== b.curso.ordem) return a.curso.ordem - b.curso.ordem;
  return a.nome.localeCompare(b.nome, "pt-BR");
}

function metaDaTurma(t) {
  var partes = [];
  if (t.semestre) partes.push("Semestre " + t.semestre);
  if (t.ingresso) partes.push("Ingresso " + t.ingresso);
  if (t.letra && normalizar(t.nome).indexOf(normalizar("turma " + t.letra)) < 0) partes.push("Turma " + t.letra);
  return partes.join(" · ");
}

function renderLista() {
  var box = $("#picker-list");
  box.innerHTML = "";
  box.setAttribute("aria-busy", "false");

  var q = normalizar(picker.consulta);
  var filtradas = picker.lista.filter(function (t) {
    if (!q) return true;
    var texto = normalizar([t.nome, t.curso && t.curso.nome, t.curso && t.curso.sigla, t.letra, t.ingresso, t.semestre, "turma"].join(" "));
    return q.split(/\s+/).every(function (palavra) { return texto.indexOf(palavra) >= 0; });
  });

  $("#picker-count").textContent = filtradas.length === 1 ? "1 turma encontrada." : filtradas.length + " turmas encontradas.";

  if (!filtradas.length) {
    box.appendChild(emptyState("", picker.lista.length
      ? "Nenhuma turma encontrada. Tente outro nome."
      : "Ainda não há turmas disponíveis. Peça ao representante para criar a turma."));
    return;
  }

  // agrupa por curso
  var grupos = {}, lista = [];
  filtradas.forEach(function (t) {
    var chave = t.curso ? t.curso.nome : "Outras turmas";
    if (!grupos[chave]) { grupos[chave] = { nome: chave, curso: t.curso, turmas: [] }; lista.push(grupos[chave]); }
    grupos[chave].turmas.push(t);
  });
  lista.sort(ordenarGrupos);

  var n = 0;
  lista.forEach(function (g, gi) {
    var sec = createEl("section", "picker-group");
    var hid = "grupo-" + gi;
    var h3 = createEl("h3", "", g.nome);
    h3.id = hid;
    sec.setAttribute("aria-labelledby", hid);
    sec.appendChild(h3);

    var cards = createEl("div", "picker-cards");
    g.turmas.sort(function (a, b) { return a.nome.localeCompare(b.nome, "pt-BR"); }).forEach(function (t) {
      var a = document.createElement("a");
      a.className = "turma-card";
      a.href = caminhoBase() + "?t=" + encodeURIComponent(t.slug);
      a.addEventListener("click", function () { DB.lembrarTurma(t.slug); });

      var texto = createEl("span", "turma-card-text");
      var linha = createEl("span", "turma-card-name-row");
      linha.appendChild(createEl("span", "turma-card-name", t.nome));
      if (t.ferias) linha.appendChild(createEl("span", "badge-ferias", "Em férias"));
      texto.appendChild(linha);
      var meta = metaDaTurma(t);
      if (meta) texto.appendChild(createEl("span", "turma-card-meta", meta));
      a.appendChild(texto);
      a.appendChild(icon("i-arrow"));
      cards.appendChild(reveal(a, n++));
    });
    sec.appendChild(cards);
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

function abrirSeletor(opts) {
  opts = opts || {};
  var token = ++state.token;
  setView("turmas");
  esconderStatus();
  resetCabecalho();
  document.title = "Escolha sua turma · CentralDesk | CESAR School";

  if (opts.aviso) {
    // tira o ?t= inválido da barra de endereço sem perder o aviso
    try { sessionStorage.setItem("centraldesk:aviso", opts.aviso); } catch (e) {}
    if (DB.slugDaUrl()) history.replaceState(null, "", caminhoBase());
  }
  var aviso = $("#picker-aviso");
  aviso.hidden = !opts.aviso;
  if (opts.aviso) $("#picker-aviso-text").textContent = opts.aviso;

  var box = $("#picker-list");
  box.setAttribute("aria-busy", "true");
  box.innerHTML = '<div class="skeleton sk-pick"></div><div class="skeleton sk-pick"></div><div class="skeleton sk-pick"></div>';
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
      mostrarStatus("Mostrando dados salvos" + (r.cache.em ? " de " + horaDe(r.cache.em) : "") + ". Pode estar desatualizado.",
        "Atualizar", function () { abrirSeletor(opts); });
    } else {
      lista = DB.listaConfig();
      if (!lista.length) {
        mostrarErro("Não deu para carregar os dados agora. Confira sua conexão.", function () { abrirSeletor(opts); });
        return;
      }
      mostrarStatus("Não deu para carregar a lista agora. Confira sua conexão.", "Tentar de novo", function () { abrirSeletor(opts); });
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
    if (window.matchMedia && window.matchMedia("(pointer: fine)").matches && !opts.aviso) $("#picker-search").focus({ preventScroll: true });
  });
}

/* ══════════════════════════════════════════════
   TURMA
   ══════════════════════════════════════════════ */

function reporEsqueletos() {
  $("#highlight").setAttribute("aria-busy", "true");
  $("#highlight-title").textContent = "Carregando…";
  $("#highlight-description").textContent = "";
  $("#highlight-room").textContent = "";
  $("#highlight-days").textContent = "—";
  $("#highlight-label").textContent = "dias";
  $("#highlight-date").textContent = "";
  $("#highlight-count").classList.remove("is-word");
  var sk = function (cls, n) { var h = ""; for (var i = 0; i < n; i++) h += '<div class="skeleton ' + cls + '"></div>'; return h; };
  [["#important-links", "sk-link", 3], ["#weekly-schedule", "sk-day", 3], ["#exam-calendar", "sk-exam", 2], ["#monitorias", "sk-exam", 2]]
    .forEach(function (x) {
      var el = $(x[0]);
      el.innerHTML = sk(x[1], x[2]);
      el.style.display = "";
      el.setAttribute("aria-busy", "true");
    });
}

// modo férias: troca prova/grade/monitorias por um aviso e mantém os links.
// O flag vem de cada carga (rede); o cache só vale enquanto a rede falha.
function aplicarFerias(ferias) {
  $("#ferias-box").hidden = !ferias;
  ["#highlight", "#grade-section", "#provas-section", "#monitorias-section"].forEach(function (s) {
    $(s).hidden = ferias;
  });
  document.querySelectorAll('.side-nav-item[href="#grade-section"], .side-nav-item[href="#provas-section"], .side-nav-item[href="#monitorias-section"]')
    .forEach(function (a) { a.hidden = ferias; });
}

function renderTurma(cfg) {
  window.CONFIG = cfg;
  state.cfg = cfg;
  setView("turma");
  applyBase(cfg);
  aplicarFerias(!!cfg.modoFerias);
  buildHighlight(cfg);
  buildLinks(cfg);
  buildGrade(cfg);
  buildProvas();
  buildMonitorias(cfg);
  posicionarThumb();
  state.animado = true;
}

function abrirTurma(slug) {
  var token = ++state.token;
  setView("turma");
  esconderStatus();
  if (!state.cfg || state.cfg.slug !== slug) reporEsqueletos();

  var r = DB.carregarTurma(slug);
  var desenhou = false;
  if (r.cache) { renderTurma(r.cache.cfg); desenhou = true; }

  r.rede.then(function (res) {
    if (token !== state.token) return;

    if (res.status === "ok") {
      DB.lembrarTurma(slug);
      if (!DB.slugDaUrl()) history.replaceState(null, "", caminhoBase() + "?t=" + encodeURIComponent(slug));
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
    var tentar = function () { abrirTurma(slug); };
    if (desenhou) {
      mostrarStatus("Mostrando dados salvos" + (r.cache.em ? " de " + horaDe(r.cache.em) : "") + ". Pode estar desatualizado.", "Atualizar", tentar);
    } else if (window.CONFIG && slug === DB.defaultSlug) {
      // turma original, sem cache: usa o config.js que vem com o site
      renderTurma(window.CONFIG);
      mostrarStatus("Não deu para carregar os dados agora. Confira sua conexão.", "Tentar de novo", tentar);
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

  if (!DB) { mostrarErroBoot(); return; }

  // sem Supabase configurado: funciona só com o config.js (turma única)
  if (!DB.configurado) {
    if (!window.CONFIG) { mostrarErroBoot(); return; }
    renderTurma(window.CONFIG);
    return;
  }

  if (params.has("escolher")) { abrirSeletor({}); return; }

  // aviso guardado antes de limpar a URL (ex.: turma indisponível)
  var avisoGuardado = null;
  try { avisoGuardado = sessionStorage.getItem("centraldesk:aviso"); sessionStorage.removeItem("centraldesk:aviso"); } catch (e) {}
  if (avisoGuardado && !DB.slugDaUrl()) { abrirSeletor({ aviso: avisoGuardado }); return; }

  var slug = DB.slugDaUrl() || DB.turmaLembrada();
  if (slug) abrirTurma(slug);
  else abrirSeletor({ auto: true });
}

function bootCentralDesk() {
  try {
    // ligações que não dependem dos dados (uma vez só)
    initCopiar();
    initSideNav();
    initProvasToggle();
    initQrModal();
    initInstallModal();
    initPicker();
    $("#status-refresh").addEventListener("click", function () { if (state.onRefresh) state.onRefresh(); });
    iniciarFluxo();
  } catch (err) {
    console.error("[CentralDesk] falha ao montar a página:", err);
    mostrarErroBoot();
  }
}

if (document.readyState !== "loading") bootCentralDesk();
else document.addEventListener("DOMContentLoaded", bootCentralDesk);

/* =====================================================
   tour.js — tour guiado do CentralDesk (JS puro, sem dependências).
   Use junto com tour.css.

   API (window.CDTour):
     CDTour.iniciar(roteiro, opcoes)       -> true se abriu
     CDTour.talvezIniciar(roteiro, opcoes) -> Promise<boolean>
     CDTour.jaVisto(chave)
     CDTour.marcarVisto(chave, versao)     // versao opcional (padrão 1); chave pode ser o roteiro
     CDTour.esquecer(chave, versao)
     CDTour.liberarSessao(chave)           // libera a trava "fechou nesta sessão" da chave
     CDTour.ativo()
     CDTour.parar()                        -> fecha sem marcar como visto

   roteiro = {
     chave: "aluno-turma",
     versao: 1,
     passos: [{
       alvo: "#id" | Element | function | null,
       titulo, texto,
       posicao: "bottom" | "top" | "left" | "right" | "center",
       antes: function (passo, indice) {},      // pode devolver Promise
       depois: function (passo, indice) {},
       aoEntrar: function (passo, indice) {}
     }]
   }

   opcoes = {
     forcar: false,                 // ignora "já visto"
     aoFechar: function (motivo) {},  // "concluido" | "pulado"
     textos: { proximo, voltar, pular, concluir, passo: "Passo {n} de {total}" }
   }

   Flag no localStorage: "CentralDesk-tour:<chave>:v<versao>".
   ===================================================== */
(function () {
  "use strict";

  var PREFIXO = "CentralDesk-tour:";
  var PADDING_ALVO = 8;
  var MARGEM_TELA = 12;
  var DISTANCIA_BALAO = 14;
  var LARGURA_CELULAR = 640;
  var ESPERA_ALVO = 600;
  var ESPERA_PRONTO = 3000;
  var LARGURA_BALAO = 360;
  var ALTURA_BALAO_ESTIMADA = 220;

  var TEXTOS_PADRAO = {
    proximo: "Próximo",
    voltar: "Voltar",
    pular: "Pular tour",
    concluir: "Concluir",
    passo: "Passo {n} de {total}",
  };

  var estado = null;
  var fechadosNaSessao = {};
  var contadorId = 0;

  /* ══════════ UTILITÁRIOS ══════════ */

  function celular() {
    return document.documentElement.clientWidth < LARGURA_CELULAR;
  }

  function reduzirMovimento() {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (erro) {
      return false;
    }
  }

  function avisar(erro) {
    if (window.console && console.warn) {
      console.warn("[CDTour]", erro);
    }
  }

  function esperar(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function limitar(valor, minimo, maximo) {
    return Math.max(minimo, Math.min(maximo, valor));
  }

  function criar(tag, classe, pai) {
    var el = document.createElement(tag);
    if (classe) {
      el.className = classe;
    }
    if (pai) {
      pai.appendChild(el);
    }
    return el;
  }

  function criarBotao(classe, pai) {
    var botao = criar("button", "cdtour-btn " + classe, pai);
    botao.type = "button";
    return botao;
  }

  /* ══════════ "JÁ VISTO" (localStorage) ══════════ */

  function chaveStorage(chave, versao) {
    return PREFIXO + chave + ":v" + (versao || 1);
  }

  function versaoDoRoteiro(chave) {
    if (estado && estado.roteiro.chave === chave) {
      return estado.roteiro.versao;
    }
    return 1;
  }

  // aceita (chave, versao) ou o próprio roteiro
  function normalizar(chave, versao) {
    if (chave && typeof chave === "object") {
      return { chave: chave.chave, versao: chave.versao || 1 };
    }
    return { chave: chave, versao: versao || versaoDoRoteiro(chave) };
  }

  function jaVisto(chave, versao) {
    var item = normalizar(chave, versao);
    try {
      return localStorage.getItem(chaveStorage(item.chave, item.versao)) === "1";
    } catch (erro) {
      return false;
    }
  }

  function marcarVisto(chave, versao) {
    var item = normalizar(chave, versao);
    try {
      localStorage.setItem(chaveStorage(item.chave, item.versao), "1");
    } catch (erro) {
      /* localStorage pode falhar (modo privado, cota) */
    }
  }

  // libera a trava de "já fechou nesta sessão" (ex.: outro usuário ou papel entrou na aba)
  function liberarSessao(chave) {
    var item = normalizar(chave);
    delete fechadosNaSessao[item.chave];
  }

  function esquecer(chave, versao) {
    var item = normalizar(chave, versao);
    delete fechadosNaSessao[item.chave];
    try {
      localStorage.removeItem(chaveStorage(item.chave, item.versao));
    } catch (erro) {
      /* ignora */
    }
  }

  /* ══════════ ALVOS ══════════ */

  function resolverAlvo(alvo) {
    if (!alvo) {
      return null;
    }
    try {
      if (typeof alvo === "function") {
        return resolverAlvo(alvo());
      }
      if (alvo.nodeType === 1) {
        return alvo;
      }
      return document.querySelector(alvo);
    } catch (erro) {
      return null;
    }
  }

  function alvoVisivel(el) {
    if (!el || !el.isConnected) {
      return false;
    }
    if (!el.getClientRects().length) {
      return false;
    }
    var rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      return false;
    }
    var estilo = window.getComputedStyle(el);
    return estilo.visibility !== "hidden";
  }

  function localizarAlvo(passo) {
    if (!passo.alvo) {
      return Promise.resolve(null);
    }
    return new Promise(function (resolve) {
      var inicio = Date.now();

      function tentar() {
        var el = resolverAlvo(passo.alvo);
        if (el && alvoVisivel(el)) {
          resolve(el);
        } else if (Date.now() - inicio >= ESPERA_ALVO) {
          resolve(null);
        } else {
          setTimeout(tentar, 60);
        }
      }

      tentar();
    });
  }

  function dentroDeFixo(el) {
    var atual = el;
    while (atual && atual.nodeType === 1) {
      if (window.getComputedStyle(atual).position === "fixed") {
        return true;
      }
      atual = atual.parentElement;
    }
    return false;
  }

  /* ══════════ MEDIDAS DA TELA ══════════ */

  // altura (a partir do fundo) ocupada pela barra fixa de seções
  function medirRodape() {
    var faixa = document.getElementById("faixa-abas") || document.querySelector(".faixa-abas");
    if (!faixa) {
      return 0;
    }
    var estilo = window.getComputedStyle(faixa);
    if (estilo.display === "none" || estilo.visibility === "hidden") {
      return 0;
    }
    var rect = faixa.getBoundingClientRect();
    var largura = document.documentElement.clientWidth;
    var altura = window.innerHeight;
    if (!rect.height || rect.width < largura * 0.6 || rect.top < altura / 2) {
      return 0;
    }
    return Math.max(0, altura - rect.top);
  }

  // alvo grande demais para caber balão em cima/embaixo e sem espaço nos lados
  function precisaFaixa(rect) {
    if (!rect) {
      return false;
    }
    var largura = document.documentElement.clientWidth;
    var altura = window.innerHeight;
    var ocupado = rect.height + PADDING_ALVO * 2 + ALTURA_BALAO_ESTIMADA;
    if (ocupado + DISTANCIA_BALAO + MARGEM_TELA <= altura) {
      return false;
    }
    var folga = LARGURA_BALAO + DISTANCIA_BALAO + MARGEM_TELA;
    var esquerda = rect.left - PADDING_ALVO;
    var direita = largura - rect.right - PADDING_ALVO;
    return esquerda < folga && direita < folga;
  }

  // true quando o balão vira uma faixa fixa na parte de baixo da tela
  function modoFolha(e, el) {
    if (celular()) {
      return true;
    }
    return !!el && precisaFaixa(el.getBoundingClientRect());
  }

  // faixa vertical da tela que o balão não cobre
  function areaLivre(el) {
    var altura = window.innerHeight;
    if (!estado || !modoFolha(estado, el)) {
      return { topo: 0, base: altura };
    }
    var balao = estado.els.balao;
    var ocupado = medirRodape() + 8 + balao.offsetHeight + MARGEM_TELA;
    return { topo: 0, base: altura - ocupado };
  }

  function cabeNaHorizontal(rect) {
    var largura = document.documentElement.clientWidth;
    if (rect.width > largura) {
      return rect.left < largura && rect.right > 0;
    }
    return rect.left >= PADDING_ALVO && rect.right <= largura - PADDING_ALVO;
  }

  function cabeNaArea(rect, area) {
    if (!cabeNaHorizontal(rect)) {
      return false;
    }
    var altura = area.base - area.topo;
    if (rect.height > altura) {
      // alvo maior que a área livre: o começo dele precisa estar visível
      return rect.top >= area.topo - 1 && rect.top <= area.base - 48;
    }
    return rect.top >= area.topo + PADDING_ALVO && rect.bottom <= area.base - PADDING_ALVO;
  }

  /* ══════════ ROLAGEM ══════════ */

  // espera o alvo parar de se mexer (rolagem suave terminada)
  function aguardarRolagem(el) {
    return new Promise(function (resolve) {
      var inicio = Date.now();
      var parados = 0;
      var ultimo = el.getBoundingClientRect();

      function medir() {
        var rect = el.getBoundingClientRect();
        if (rect.top === ultimo.top && rect.left === ultimo.left) {
          parados += 1;
        } else {
          parados = 0;
        }
        ultimo = rect;
        if (parados >= 4 || Date.now() - inicio > 900) {
          resolve();
        } else {
          setTimeout(medir, 30);
        }
      }

      medir();
    });
  }

  // guarda a posição original dos containers que o motor pode rolar
  function guardarRolagens(e, el) {
    var atual = el.parentElement;
    while (atual && atual !== document.body && atual !== document.documentElement) {
      var rolavel =
        atual.scrollWidth > atual.clientWidth || atual.scrollHeight > atual.clientHeight;
      var guardado = false;
      for (var i = 0; i < e.rolagens.length; i += 1) {
        if (e.rolagens[i].el === atual) {
          guardado = true;
        }
      }
      if (rolavel && !guardado) {
        e.rolagens.push({ el: atual, left: atual.scrollLeft, top: atual.scrollTop });
      }
      atual = atual.parentElement;
    }
  }

  function restaurarRolagens(e) {
    while (e.rolagens.length) {
      var item = e.rolagens.pop();
      if (item.el.scrollLeft === item.left && item.el.scrollTop === item.top) {
        continue;
      }
      try {
        item.el.scrollTo({ left: item.left, top: item.top, behavior: "auto" });
      } catch (erro) {
        item.el.scrollLeft = item.left;
        item.el.scrollTop = item.top;
      }
    }
  }

  function rolarParaAlvo(el) {
    if (!el || dentroDeFixo(el)) {
      return Promise.resolve();
    }
    var folha = modoFolha(estado, el);
    var area = areaLivre(el);
    var rect = el.getBoundingClientRect();
    if (cabeNaArea(rect, area)) {
      return Promise.resolve();
    }
    guardarRolagens(estado, el);
    var comportamento = reduzirMovimento() ? "auto" : "smooth";
    var alto = rect.height > area.base - area.topo;
    try {
      el.scrollIntoView({
        block: alto ? "start" : "center",
        inline: cabeNaHorizontal(rect) ? "nearest" : "center",
        behavior: comportamento,
      });
    } catch (erro) {
      el.scrollIntoView();
    }
    return aguardarRolagem(el).then(function () {
      if (!folha || alto) {
        return null;
      }
      // com o balão em faixa o centro útil é o espaço acima dele
      var depois = el.getBoundingClientRect();
      if (cabeNaArea(depois, area)) {
        return null;
      }
      var centroAlvo = depois.top + depois.height / 2;
      var centroLivre = (area.topo + area.base) / 2;
      window.scrollBy({ top: centroAlvo - centroLivre, left: 0, behavior: comportamento });
      return aguardarRolagem(el);
    });
  }

  /* ══════════ DOM DO TOUR ══════════ */

  function montar(e) {
    var raiz = criar("div", "cdtour-raiz", document.body);
    var bloqueio = criar("div", "cdtour-bloqueio", raiz);
    var spot = criar("div", "cdtour-spot", raiz);
    var balao = criar("div", "cdtour-balao", raiz);
    var seta = criar("div", "cdtour-seta", balao);
    var corpo = criar("div", "cdtour-corpo", balao);

    contadorId += 1;
    var idTitulo = "cdtour-titulo-" + contadorId;
    var idTexto = "cdtour-texto-" + contadorId;

    balao.setAttribute("role", "dialog");
    balao.setAttribute("aria-modal", "false");
    balao.setAttribute("aria-labelledby", idTitulo);
    balao.setAttribute("aria-describedby", idTexto);
    balao.tabIndex = -1;

    var topo = criar("div", "cdtour-topo", corpo);
    var passo = criar("span", "cdtour-passo", topo);
    var pular = criarBotao("cdtour-btn-pular", topo);
    var barras = criar("div", "cdtour-barras", corpo);
    barras.setAttribute("aria-hidden", "true");
    var titulo = criar("h2", "cdtour-titulo", corpo);
    titulo.id = idTitulo;
    var texto = criar("p", "cdtour-texto", corpo);
    texto.id = idTexto;
    var acoes = criar("div", "cdtour-acoes", corpo);
    var voltar = criarBotao("cdtour-btn-sec", acoes);
    var proximo = criarBotao("cdtour-btn-primario", acoes);

    var anuncio = criar("div", "cdtour-anuncio", raiz);
    anuncio.setAttribute("aria-live", "polite");
    anuncio.setAttribute("role", "status");

    e.barras = [];

    pular.textContent = e.textos.pular;
    voltar.textContent = e.textos.voltar;

    pular.addEventListener("click", function () {
      finalizar("pulado");
    });
    voltar.addEventListener("click", function () {
      voltarPasso();
    });
    proximo.addEventListener("click", function () {
      avancarPasso();
    });

    e.els = {
      raiz: raiz,
      bloqueio: bloqueio,
      spot: spot,
      balao: balao,
      seta: seta,
      passo: passo,
      barras: barras,
      titulo: titulo,
      texto: texto,
      voltar: voltar,
      proximo: proximo,
      pular: pular,
      anuncio: anuncio,
    };
  }

  function preencher(e, indice) {
    var dados = e.roteiro.passos[indice];
    var numero = numeroDoPasso(e, indice);
    var total = totalDePassos(e);
    var rotulo = e.textos.passo.replace("{n}", numero).replace("{total}", total);

    e.els.passo.textContent = rotulo;
    e.els.titulo.textContent = dados.titulo || "";
    e.els.texto.textContent = dados.texto || "";
    e.els.texto.hidden = !dados.texto;
    e.els.voltar.hidden = vizinho(e, indice, -1) < 0;
    var ultimo = vizinho(e, indice, 1) >= e.roteiro.passos.length;
    e.els.proximo.textContent = ultimo ? e.textos.concluir : e.textos.proximo;
    e.els.anuncio.textContent = rotulo + ": " + (dados.titulo || "");

    while (e.barras.length < total) {
      e.barras.push(criar("span", "cdtour-barra", e.els.barras));
    }
    while (e.barras.length > total) {
      e.els.barras.removeChild(e.barras.pop());
    }
    for (var i = 0; i < e.barras.length; i += 1) {
      e.barras[i].classList.toggle("cdtour-feita", i < numero);
    }
  }

  /* ══════════ POSIÇÃO DO RECORTE E DO BALÃO ══════════ */

  function posicionarRecorte(e, rect) {
    var spot = e.els.spot;
    var central = !rect;
    e.els.raiz.classList.toggle("cdtour-central", central);

    if (central) {
      spot.style.left = Math.round(document.documentElement.clientWidth / 2) + "px";
      spot.style.top = Math.round(window.innerHeight / 2) + "px";
      spot.style.width = "0px";
      spot.style.height = "0px";
      return;
    }
    spot.style.left = Math.round(rect.left - PADDING_ALVO) + "px";
    spot.style.top = Math.round(rect.top - PADDING_ALVO) + "px";
    spot.style.width = Math.round(rect.width + PADDING_ALVO * 2) + "px";
    spot.style.height = Math.round(rect.height + PADDING_ALVO * 2) + "px";
  }

  function ordemDeLados(preferido) {
    var ordem = ["bottom", "top", "right", "left"];
    if (ordem.indexOf(preferido) === -1) {
      return ordem;
    }
    ordem.splice(ordem.indexOf(preferido), 1);
    ordem.unshift(preferido);
    return ordem;
  }

  function espacoNoLado(lado, caixa, largura, altura) {
    if (lado === "bottom") {
      return altura - caixa.bottom;
    }
    if (lado === "top") {
      return caixa.top;
    }
    if (lado === "right") {
      return largura - caixa.right;
    }
    return caixa.left;
  }

  function escolherLado(e, caixa) {
    var largura = document.documentElement.clientWidth;
    var altura = window.innerHeight;
    var bw = e.els.balao.offsetWidth;
    var bh = e.els.balao.offsetHeight;
    var preferido = e.roteiro.passos[e.indice].posicao;
    var ordem = ordemDeLados(preferido);
    var margem = DISTANCIA_BALAO + MARGEM_TELA;

    for (var i = 0; i < ordem.length; i += 1) {
      var lado = ordem[i];
      var vertical = lado === "bottom" || lado === "top";
      var preciso = vertical ? bh : bw;
      var cabeTransversal = vertical
        ? bw + MARGEM_TELA * 2 <= largura
        : bh + MARGEM_TELA * 2 <= altura;
      if (cabeTransversal && espacoNoLado(lado, caixa, largura, altura) >= preciso + margem) {
        return lado;
      }
    }
    return "centro";
  }

  function posicionarBalaoDesktop(e, caixa, lado) {
    var balao = e.els.balao;
    var largura = document.documentElement.clientWidth;
    var altura = window.innerHeight;
    var bw = balao.offsetWidth;
    var bh = balao.offsetHeight;
    var esquerda = (largura - bw) / 2;
    var topo = (altura - bh) / 2;

    if (lado === "bottom" || lado === "top") {
      esquerda = (caixa.left + caixa.right) / 2 - bw / 2;
      topo = lado === "bottom" ? caixa.bottom + DISTANCIA_BALAO : caixa.top - DISTANCIA_BALAO - bh;
    } else if (lado === "right" || lado === "left") {
      topo = (caixa.top + caixa.bottom) / 2 - bh / 2;
      esquerda =
        lado === "right" ? caixa.right + DISTANCIA_BALAO : caixa.left - DISTANCIA_BALAO - bw;
    }

    esquerda = limitar(esquerda, MARGEM_TELA, Math.max(MARGEM_TELA, largura - bw - MARGEM_TELA));
    topo = limitar(topo, MARGEM_TELA, Math.max(MARGEM_TELA, altura - bh - MARGEM_TELA));

    balao.style.left = Math.round(esquerda) + "px";
    balao.style.top = Math.round(topo) + "px";
    balao.style.right = "auto";
    balao.style.bottom = "auto";
    balao.style.maxHeight = altura - MARGEM_TELA * 2 + "px";
    balao.setAttribute("data-lado", lado);

    // a seta acompanha o centro do alvo, sem sair da borda do balão
    var seta = e.els.seta;
    seta.style.left = "";
    seta.style.top = "";
    if (lado === "bottom" || lado === "top") {
      var centroX = (caixa.left + caixa.right) / 2 - esquerda;
      seta.style.left = limitar(centroX, 26, bw - 26) - 6 + "px";
    } else if (lado === "right" || lado === "left") {
      var centroY = (caixa.top + caixa.bottom) / 2 - topo;
      seta.style.top = limitar(centroY, 26, bh - 26) - 6 + "px";
    }
  }

  function sobrepoe(caixa, inicio, fim) {
    return caixa.bottom > inicio && caixa.top < fim;
  }

  function posicionarFolha(e, caixa) {
    var balao = e.els.balao;
    var altura = window.innerHeight;
    var rodape = medirRodape();

    balao.style.left = "";
    balao.style.right = "";
    balao.style.maxHeight = altura - rodape - 24 + "px";
    balao.removeAttribute("data-lado");

    var tamanho = balao.offsetHeight;
    var fundoDaFolha = altura - rodape - 8;
    var noFundo = true;

    if (caixa && sobrepoe(caixa, fundoDaFolha - tamanho, fundoDaFolha)) {
      // só sobe para o topo se o alvo não estiver coberto lá também
      noFundo = sobrepoe(caixa, 8, 8 + tamanho);
    }

    if (noFundo) {
      balao.style.top = "auto";
      balao.style.bottom =
        rodape > 0 ? rodape + 8 + "px" : "calc(env(safe-area-inset-bottom, 0px) + 8px)";
    } else {
      balao.style.bottom = "auto";
      balao.style.top = "calc(env(safe-area-inset-top, 0px) + 8px)";
    }
  }

  function posicionar() {
    var e = estado;
    if (!e || !e.pronto) {
      return;
    }
    var rect = null;
    if (e.alvoEl && alvoVisivel(e.alvoEl)) {
      rect = e.alvoEl.getBoundingClientRect();
    }
    var caixa = null;
    if (rect) {
      caixa = {
        left: rect.left - PADDING_ALVO,
        top: rect.top - PADDING_ALVO,
        right: rect.right + PADDING_ALVO,
        bottom: rect.bottom + PADDING_ALVO,
      };
    }

    posicionarRecorte(e, rect);

    var balao = e.els.balao;
    var modo = "folha";
    if (!celular()) {
      balao.classList.remove("cdtour-folha", "cdtour-faixa");
      modo = "centro";
      if (caixa) {
        modo = precisaFaixa(rect) ? "faixa" : escolherLado(e, caixa);
        // sem espaço em nenhum lado: faixa embaixo, nunca centro sobre o alvo
        modo = modo === "centro" ? "faixa" : modo;
      }
    }

    var emFaixa = modo === "folha" || modo === "faixa";
    balao.classList.toggle("cdtour-folha", emFaixa);
    balao.classList.toggle("cdtour-faixa", modo === "faixa");

    if (emFaixa) {
      posicionarFolha(e, caixa);
    } else {
      posicionarBalaoDesktop(e, caixa, modo);
    }
  }

  function agendar(semAnimacao) {
    var e = estado;
    if (!e) {
      return;
    }
    if (semAnimacao) {
      e.els.raiz.classList.remove("cdtour-anima");
    }
    if (e.quadro) {
      return;
    }
    e.quadro = window.requestAnimationFrame(function () {
      e.quadro = 0;
      posicionar();
    });
  }

  /* ══════════ PÁGINA ATRÁS DO TOUR ══════════ */

  function suportaInert() {
    return "inert" in HTMLElement.prototype;
  }

  function travarPagina(e) {
    if (!suportaInert()) {
      return;
    }
    var filhos = document.body.children;
    for (var i = 0; i < filhos.length; i += 1) {
      var el = filhos[i];
      if (el !== e.els.raiz && !el.inert) {
        el.inert = true;
        e.travados.push(el);
      }
    }
  }

  function liberarPagina(e) {
    while (e.travados.length) {
      e.travados.pop().inert = false;
    }
  }

  /* ══════════ FLUXO DOS PASSOS ══════════ */

  function vivo(e, token) {
    return estado === e && e.token === token;
  }

  function executar(fn, passo, indice) {
    if (typeof fn !== "function") {
      return Promise.resolve();
    }
    return new Promise(function (resolve) {
      resolve(fn(passo, indice));
    }).catch(avisar);
  }

  // próximo passo (direcao 1 ou -1) que não foi pulado; pode sair do intervalo
  function vizinho(e, indice, direcao) {
    var proximo = indice + direcao;
    while (proximo >= 0 && proximo < e.roteiro.passos.length && e.pulados[proximo]) {
      proximo += direcao;
    }
    return proximo;
  }

  function numeroDoPasso(e, indice) {
    var numero = 0;
    for (var i = 0; i <= indice; i += 1) {
      numero += e.pulados[i] ? 0 : 1;
    }
    return numero;
  }

  function totalDePassos(e) {
    return numeroDoPasso(e, e.roteiro.passos.length - 1);
  }

  // tira da conta os passos cujo alvo fixo já se sabe que não existe
  function prefiltrar(e) {
    var passos = e.roteiro.passos;
    for (var i = 0; i < passos.length; i += 1) {
      var alvo = passos[i].alvo;
      var fixo = typeof alvo === "string" || (alvo && alvo.nodeType === 1);
      // com "antes" ou alvo por função o alvo pode aparecer depois: não filtra
      if (fixo && typeof passos[i].antes !== "function") {
        var el = resolverAlvo(alvo);
        if (!el || !alvoVisivel(el)) {
          e.pulados[i] = true;
        }
      }
    }
    if (totalDePassos(e) === 0) {
      e.pulados = {};
    }
  }

  function irPara(destino, direcao) {
    var e = estado;
    var token = e.token + 1;
    var pendente = e.mostrado;

    e.token = token;
    e.ocupado = true;
    e.mostrado = null;
    liberarPagina(e);

    var saida = Promise.resolve();
    if (pendente !== null) {
      saida = executar(e.roteiro.passos[pendente].depois, e.roteiro.passos[pendente], pendente);
    }

    return saida
      .then(function () {
        if (!vivo(e, token)) {
          return null;
        }
        return prepararPasso(e, token, destino, direcao);
      })
      .then(function () {
        if (vivo(e, token)) {
          e.ocupado = false;
        }
      });
  }

  function prepararPasso(e, token, indice, direcao) {
    var passos = e.roteiro.passos;
    var passo = passos[indice];

    if (e.pulados[indice]) {
      var seguinte = vizinho(e, indice, direcao);
      if (seguinte >= passos.length) {
        finalizar("concluido");
        return Promise.resolve(null);
      }
      if (seguinte < 0) {
        return Promise.resolve(null);
      }
      return prepararPasso(e, token, seguinte, direcao);
    }

    return executar(passo.antes, passo, indice)
      .then(function () {
        if (!vivo(e, token)) {
          return null;
        }
        return localizarAlvo(passo);
      })
      .then(function (alvo) {
        if (!vivo(e, token)) {
          return null;
        }
        if (!passo.alvo || alvo || !e.jaMostrou) {
          return mostrarPasso(e, token, indice, alvo);
        }

        // alvo ausente: pula o passo sem quebrar o tour
        e.pulados[indice] = true;
        var proximo = vizinho(e, indice, direcao);
        return executar(passo.depois, passo, indice).then(function () {
          if (!vivo(e, token)) {
            return null;
          }
          if (proximo >= passos.length) {
            finalizar("concluido");
            return null;
          }
          if (proximo < 0) {
            delete e.pulados[indice];
            return mostrarPasso(e, token, indice, null);
          }
          return prepararPasso(e, token, proximo, direcao);
        });
      });
  }

  function mostrarPasso(e, token, indice, alvo) {
    var els = e.els;

    // esconde o balão enquanto troca o conteúdo e rola a página
    els.balao.classList.remove("cdtour-visivel");
    e.indice = indice;
    e.mostrado = indice;
    preencher(e, indice);
    var folha = modoFolha(e, alvo);
    els.balao.classList.toggle("cdtour-folha", folha);
    els.balao.classList.toggle("cdtour-faixa", folha && !celular());
    if (folha) {
      els.balao.style.left = "";
      els.balao.style.right = "";
      els.balao.style.maxHeight = window.innerHeight - medirRodape() - 24 + "px";
    }

    return rolarParaAlvo(alvo).then(function () {
      if (!vivo(e, token)) {
        return;
      }
      e.alvoEl = alvo;
      e.pronto = true;
      e.jaMostrou = true;
      els.raiz.classList.add("cdtour-anima");
      posicionar();
      els.balao.classList.add("cdtour-visivel");
      travarPagina(e);
      focarProximo(e);
      executar(e.roteiro.passos[indice].aoEntrar, e.roteiro.passos[indice], indice);
      setTimeout(function () {
        if (estado === e) {
          els.raiz.classList.remove("cdtour-anima");
        }
      }, 260);
    });
  }

  function focarProximo(e) {
    try {
      e.els.proximo.focus({ preventScroll: true });
    } catch (erro) {
      e.els.balao.focus();
    }
  }

  function avancarPasso() {
    var e = estado;
    if (!e || e.ocupado) {
      return;
    }
    var proximo = vizinho(e, e.indice, 1);
    if (proximo >= e.roteiro.passos.length) {
      finalizar("concluido");
    } else {
      irPara(proximo, 1);
    }
  }

  function voltarPasso() {
    var e = estado;
    if (!e || e.ocupado) {
      return;
    }
    var anterior = vizinho(e, e.indice, -1);
    if (anterior >= 0) {
      irPara(anterior, -1);
    }
  }

  /* ══════════ TECLADO ══════════ */

  function botoesDoBalao(e) {
    var lista = e.els.balao.querySelectorAll("button");
    var visiveis = [];
    for (var i = 0; i < lista.length; i += 1) {
      if (!lista[i].hidden && !lista[i].disabled) {
        visiveis.push(lista[i]);
      }
    }
    return visiveis;
  }

  function aoTeclar(ev) {
    var e = estado;
    if (!e) {
      return;
    }

    if (ev.key === "Escape" || ev.key === "Esc") {
      ev.preventDefault();
      ev.stopPropagation();
      finalizar("pulado");
      return;
    }

    if (ev.ctrlKey || ev.metaKey || ev.altKey) {
      return;
    }

    if (ev.key === "ArrowRight" || ev.key === "ArrowLeft") {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.repeat) {
        return;
      }
      if (ev.key === "ArrowRight") {
        avancarPasso();
      } else {
        voltarPasso();
      }
      return;
    }

    if (ev.key === "Tab") {
      var botoes = botoesDoBalao(e);
      if (!botoes.length) {
        ev.preventDefault();
        return;
      }
      var primeiro = botoes[0];
      var ultimo = botoes[botoes.length - 1];
      var atual = document.activeElement;
      var dentro = e.els.balao.contains(atual);

      if (!dentro) {
        ev.preventDefault();
        (ev.shiftKey ? ultimo : primeiro).focus({ preventScroll: true });
      } else if (ev.shiftKey && (atual === primeiro || atual === e.els.balao)) {
        ev.preventDefault();
        ultimo.focus({ preventScroll: true });
      } else if (!ev.shiftKey && atual === ultimo) {
        ev.preventDefault();
        primeiro.focus({ preventScroll: true });
      }
    }
  }

  /* ══════════ ENCERRAMENTO ══════════ */

  function destruir(e) {
    var passoAtual = e.mostrado;
    e.token += 1;
    e.mostrado = null;
    estado = null;

    if (passoAtual !== null) {
      executar(e.roteiro.passos[passoAtual].depois, e.roteiro.passos[passoAtual], passoAtual);
    }

    document.removeEventListener("keydown", aoTeclar, true);
    window.removeEventListener("resize", e.aoRedimensionar);
    window.removeEventListener("scroll", e.aoRolar, true);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", e.aoRedimensionar);
    }
    if (e.observador) {
      e.observador.disconnect();
    }
    if (e.quadro) {
      window.cancelAnimationFrame(e.quadro);
    }

    liberarPagina(e);
    if (e.els.raiz.parentNode) {
      e.els.raiz.parentNode.removeChild(e.els.raiz);
    }
    restaurarRolagens(e);

    var anterior = e.focoAnterior;
    if (anterior && anterior.isConnected && typeof anterior.focus === "function") {
      try {
        anterior.focus({ preventScroll: true });
      } catch (erro) {
        /* ignora */
      }
    }
  }

  function finalizar(motivo) {
    var e = estado;
    if (!e) {
      return;
    }
    var chave = e.roteiro.chave;
    var aoFechar = e.opcoes.aoFechar;

    marcarVisto(chave, e.roteiro.versao);
    fechadosNaSessao[chave] = true;
    destruir(e);

    if (typeof aoFechar === "function") {
      try {
        aoFechar(motivo);
      } catch (erro) {
        avisar(erro);
      }
    }
  }

  function parar() {
    if (estado) {
      destruir(estado);
    }
  }

  /* ══════════ INÍCIO ══════════ */

  function roteiroValido(roteiro) {
    return !!(
      roteiro &&
      roteiro.chave &&
      Object.prototype.toString.call(roteiro.passos) === "[object Array]" &&
      roteiro.passos.length
    );
  }

  function iniciar(roteiro, opcoes) {
    if (!roteiroValido(roteiro)) {
      avisar("roteiro inválido (precisa de chave e passos)");
      return false;
    }
    opcoes = opcoes || {};
    roteiro.versao = roteiro.versao || 1;

    if (!opcoes.forcar && jaVisto(roteiro.chave, roteiro.versao)) {
      return false;
    }
    parar();

    var textos = {};
    for (var nome in TEXTOS_PADRAO) {
      if (Object.prototype.hasOwnProperty.call(TEXTOS_PADRAO, nome)) {
        textos[nome] = (opcoes.textos && opcoes.textos[nome]) || TEXTOS_PADRAO[nome];
      }
    }

    var e = {
      roteiro: roteiro,
      opcoes: opcoes,
      textos: textos,
      indice: -1,
      mostrado: null,
      alvoEl: null,
      token: 0,
      ocupado: true,
      pronto: false,
      jaMostrou: false,
      quadro: 0,
      travados: [],
      focoAnterior: document.activeElement,
      barras: [],
      pulados: {},
      rolagens: [],
    };
    estado = e;
    montar(e);
    prefiltrar(e);

    e.aoRedimensionar = function () {
      agendar(true);
    };
    e.aoRolar = function (ev) {
      if (ev.target && e.els.balao.contains(ev.target)) {
        return;
      }
      agendar(true);
    };
    document.addEventListener("keydown", aoTeclar, true);
    window.addEventListener("resize", e.aoRedimensionar);
    window.addEventListener("scroll", e.aoRolar, true);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", e.aoRedimensionar);
    }
    if (window.ResizeObserver) {
      e.observador = new ResizeObserver(function () {
        agendar(false);
      });
      e.observador.observe(document.documentElement);
      e.observador.observe(e.els.balao);
    }
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        if (estado === e) {
          agendar(false);
        }
      });
    }

    window.requestAnimationFrame(function () {
      if (estado === e) {
        e.els.raiz.classList.add("cdtour-aberto");
      }
    });
    setTimeout(function () {
      if (estado === e) {
        e.els.raiz.classList.add("cdtour-aberto");
      }
    }, 50);

    irPara(0, 1);
    return true;
  }

  /* ══════════ INÍCIO CONDICIONAL ══════════ */

  function haDialogoAberto() {
    return !!document.querySelector("dialog[open], .folha-fundo.open, .folha-fundo.aberto");
  }

  function aguardarPagina() {
    return new Promise(function (resolve) {
      var limite = setTimeout(resolve, ESPERA_PRONTO);

      function liberar() {
        clearTimeout(limite);
        resolve();
      }

      function aposCarregar() {
        if (window.requestIdleCallback) {
          window.requestIdleCallback(liberar, { timeout: 1000 });
        } else {
          setTimeout(liberar, 200);
        }
      }

      if (document.readyState === "complete") {
        aposCarregar();
      } else {
        window.addEventListener("load", aposCarregar, { once: true });
      }
    });
  }

  function primeiroAlvoExiste(roteiro) {
    var passos = roteiro.passos;
    for (var i = 0; i < passos.length; i += 1) {
      if (passos[i].alvo) {
        return !!resolverAlvo(passos[i].alvo);
      }
    }
    return true;
  }

  function aguardarPrimeiroAlvo(roteiro, inicio) {
    return new Promise(function (resolve) {
      function tentar() {
        if (primeiroAlvoExiste(roteiro)) {
          resolve(true);
        } else if (Date.now() - inicio >= ESPERA_PRONTO) {
          resolve(false);
        } else {
          setTimeout(tentar, 100);
        }
      }

      tentar();
    });
  }

  function talvezIniciar(roteiro, opcoes) {
    opcoes = opcoes || {};
    if (!roteiroValido(roteiro) || estado) {
      return Promise.resolve(false);
    }
    var versao = roteiro.versao || 1;
    var jaFoi = function () {
      return !opcoes.forcar && (jaVisto(roteiro.chave, versao) || fechadosNaSessao[roteiro.chave]);
    };
    if (jaFoi()) {
      return Promise.resolve(false);
    }

    var inicio = Date.now();
    return aguardarPagina()
      .then(function () {
        return aguardarPrimeiroAlvo(roteiro, inicio);
      })
      .then(function (achou) {
        if (!achou || estado || haDialogoAberto() || jaFoi()) {
          return false;
        }
        return iniciar(roteiro, opcoes);
      });
  }

  /* ══════════ API PÚBLICA ══════════ */

  window.CDTour = {
    iniciar: iniciar,
    talvezIniciar: talvezIniciar,
    jaVisto: jaVisto,
    marcarVisto: marcarVisto,
    esquecer: esquecer,
    liberarSessao: liberarSessao,
    ativo: function () {
      return !!estado;
    },
    parar: parar,
  };
})();

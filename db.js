/* =====================================================
   db.js — lê turmas e dados do Supabase (chave pública "anon")
   e monta o mesmo objeto CONFIG que o script.js usa.

   API (window.CentralDB):
     carregarTurma(slug) -> { cache, rede }
        cache: { cfg, em } ou null  (último dado salvo no aparelho)
        rede:  Promise que NUNCA rejeita e resolve em
               { status: "ok", cfg } | { status: "nao-encontrada" } | { status: "erro", erro }
     listarTurmas()      -> { cache, rede }  (mesmo formato, com "lista" no lugar de "cfg")
     listaConfig()       -> lista de 1 turma montada a partir do config.js (último recurso)
     safeUrl(url)        -> a própria URL se for http/https/mailto/tel (ou relativa), senão ""

   "Turma não encontrada/oculta" (ativa=false) NÃO cai no cache nem no config.js:
   quem chama mostra o erro. Só falha de rede usa o cache.
   ===================================================== */
(function () {
  var S = window.SUPABASE || {};
  var DIAS = {
    1: "Segunda",
    2: "Terça",
    3: "Quarta",
    4: "Quinta",
    5: "Sexta",
    6: "Sábado",
    7: "Domingo",
  };
  var CHAVE_ESCOLHA = "centraldesk:turma-escolhida";
  var CHAVE_LISTA = "centraldesk:turmas";
  var TIMEOUT_MS = 8000;

  /* ---------- helpers ---------- */

  function hhmm(t) {
    return String(t).slice(0, 5);
  }

  function lsGet(k) {
    try {
      return localStorage.getItem(k);
    } catch (e) {
      return null;
    }
  }
  function lsSet(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  }
  function lsDel(k) {
    try {
      localStorage.removeItem(k);
    } catch (e) {}
  }

  function limparSlug(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "");
  }

  // só deixa passar http, https, mailto, tel e caminhos relativos do próprio site
  function safeUrl(u) {
    if (typeof u !== "string") return "";
    u = u.trim();
    if (!u) return "";
    try {
      var p = new URL(u, location.href).protocol;
      return /^(https?:|mailto:|tel:)$/.test(p) ? u : "";
    } catch (e) {
      return "";
    }
  }

  function slugDaUrl() {
    return limparSlug(new URLSearchParams(location.search).get("t"));
  }
  function turmaLembrada() {
    return limparSlug(lsGet(CHAVE_ESCOLHA));
  }
  function lembrarTurma(slug) {
    if (slug) lsSet(CHAVE_ESCOLHA, slug);
  }
  function esquecerTurma() {
    lsDel(CHAVE_ESCOLHA);
  }

  /* ---------- cache com horário ---------- */

  function lerCache(chave, campo) {
    var bruto = lsGet(chave);
    if (!bruto) return null;
    try {
      var o = JSON.parse(bruto);
      if (o && o[campo]) return { dados: o[campo], em: o.em || null };
      if (o && campo === "cfg" && o.turma) return { dados: o, em: null }; // formato antigo (sem horário)
    } catch (e) {}
    return null;
  }

  function gravarCache(chave, campo, dados) {
    var o = { em: Date.now() };
    o[campo] = dados;
    lsSet(chave, JSON.stringify(o));
  }

  /* ---------- requisição ---------- */

  function rest(caminho) {
    var ctl = new AbortController();
    var timer = setTimeout(function () {
      ctl.abort();
    }, TIMEOUT_MS);
    return fetch(S.url + "/rest/v1/" + caminho, {
      signal: ctl.signal,
      headers: { apikey: S.anonKey, Authorization: "Bearer " + S.anonKey },
    }).then(
      function (r) {
        clearTimeout(timer);
        if (!r.ok) {
          var e = new Error("HTTP " + r.status);
          e.status = r.status;
          throw e;
        }
        return r.json();
      },
      function (err) {
        clearTimeout(timer);
        throw err;
      },
    );
  }

  /* ---------- turma completa ---------- */

  // atalhos da turma + atalhos globais (fixos), na ordem única da turma.
  // Empate: locais primeiro, depois pelo rótulo.
  function mesclarLinks(locais, globais) {
    var itens = [];
    (locais || []).forEach(function (l) {
      itens.push({ ordem: l.ordem, fixo: false, l: l });
    });
    (globais || []).forEach(function (g) {
      var l = Array.isArray(g.links_globais) ? g.links_globais[0] : g.links_globais;
      if (l) itens.push({ ordem: g.ordem, fixo: true, l: l });
    });
    itens.sort(function (a, b) {
      if (a.ordem !== b.ordem) return a.ordem - b.ordem;
      if (a.fixo !== b.fixo) return a.fixo ? 1 : -1;
      return String(a.l.rotulo).localeCompare(String(b.l.rotulo), "pt-BR");
    });
    return itens.map(function (i) {
      var link = { label: i.l.rotulo, url: safeUrl(i.l.url), icon: i.l.icone, type: i.l.tipo };
      if (i.fixo) link.fixo = true;
      return link;
    });
  }

  function montarConfig(t) {
    var porOrdem = function (a, b) {
      return a.ordem - b.ordem;
    };
    var aulasT = t.aulas || [];

    var grade = [];
    for (var d = 1; d <= 7; d++) {
      var aulas = aulasT
        .filter(function (a) {
          return a.dia_semana === d;
        })
        .sort(function (a, b) {
          return a.inicio < b.inicio ? -1 : 1;
        });
      if (!aulas.length) continue;
      var dia = {
        dia: DIAS[d],
        aulas: aulas.map(function (a) {
          var o = {
            horario: hhmm(a.inicio) + " – " + hhmm(a.fim),
            disciplina: (a.disciplinas && a.disciplinas.nome) || "",
            sala: a.sala || "",
          };
          if (a.aviso) o.aviso = true;
          if (a.online) o.online = true;
          return o;
        }),
      };
      // dia só com aulas online ganha o emoji de descanso
      if (
        aulas.every(function (a) {
          return a.online;
        })
      )
        dia.emoji = "🛋️";
      grade.push(dia);
    }

    return {
      turma: t.nome,
      semestre: t.semestre,
      slug: t.slug,
      modoFerias: !!t.modo_ferias,
      curso: t.cursos
        ? { nome: t.cursos.nome, sigla: t.cursos.sigla || "", nivel: t.cursos.nivel || "" }
        : null,
      whatsappLink: safeUrl(t.whatsapp_link),
      githubUrl: safeUrl(t.github_url),
      linkedinUrl: safeUrl(t.linkedin_url),
      logos: { dark: safeUrl(t.logo_dark), light: safeUrl(t.logo_light) },
      links: mesclarLinks(t.links, t.turma_links_globais),
      disciplinas: (t.disciplinas || []).sort(porOrdem).map(function (x) {
        return {
          nome: x.nome,
          classroom: safeUrl(x.classroom_url || ""),
          courseId: x.course_id || "",
          feedUrl: x.feed_url || "",
        };
      }),
      grade: grade,
      provas: (t.avaliacoes || []).map(function (p) {
        return {
          data: p.data,
          disciplina: (p.disciplinas && p.disciplinas.nome) || "",
          tipo: p.tipo,
          horario: p.horario,
          sala: p.sala || "",
        };
      }),
      monitorias: (t.monitorias || []).map(function (m) {
        return {
          disciplina: (m.disciplinas && m.disciplinas.nome) || "",
          dia: m.dia,
          horario: m.horario,
          sala: m.sala || "",
        };
      }),
    };
  }

  // vira true quando o banco ainda não tem os links globais (evita repetir a consulta que falha)
  var semGlobais = false;

  function buscarTurma(slug) {
    var base =
      "*,disciplinas(*),links(*),aulas(*,disciplinas(nome))," +
      "avaliacoes(*,disciplinas(nome)),monitorias(*,disciplinas(nome))";
    var caminho = "turmas?slug=eq." + encodeURIComponent(slug) + "&ativa=eq.true&select=";
    var curso = "cursos(nome,sigla,nivel),";
    var globais = ",turma_links_globais(ordem,links_globais(id,rotulo,url,icone,tipo))";
    var consulta = function (comCurso, comGlobais) {
      var select = comCurso ? base.replace("*,", "*," + curso) : base;
      return rest(caminho + encodeURIComponent(select + (comGlobais ? globais : "")));
    };
    var faltaTabela = function (err) {
      return err && (err.status === 400 || err.status === 404);
    };
    // banco sem a migração dos links globais ou dos cursos: tenta sem eles
    var primeira = semGlobais ? consulta(true, false) : consulta(true, true);
    return primeira
      .catch(function (err) {
        if (!faltaTabela(err) || semGlobais) throw err;
        semGlobais = true;
        return consulta(true, false);
      })
      .catch(function (err) {
        if (!faltaTabela(err)) throw err;
        return consulta(false, false);
      })
      .then(function (rows) {
        return rows.length ? montarConfig(rows[0]) : null;
      });
  }

  function carregarTurma(slug) {
    var chave = "centraldesk:" + slug;
    var c = lerCache(chave, "cfg");
    var rede = buscarTurma(slug).then(
      function (cfg) {
        if (!cfg) {
          lsDel(chave);
          return { status: "nao-encontrada" };
        }
        gravarCache(chave, "cfg", cfg);
        return { status: "ok", cfg: cfg };
      },
      function (err) {
        console.warn("[CentralDesk] banco indisponível:", err && err.message);
        return { status: "erro", erro: err };
      },
    );
    return { cache: c ? { cfg: c.dados, em: c.em } : null, rede: rede };
  }

  /* ---------- lista de turmas (seletor) ---------- */

  function normalizarTurma(t) {
    var c = t.cursos || null;
    return {
      slug: t.slug,
      nome: t.nome,
      semestre: t.semestre || "",
      ingresso: t.ingresso || "",
      letra: t.letra || "",
      ferias: !!t.modo_ferias,
      curso: c
        ? { nome: c.nome, sigla: c.sigla || "", nivel: c.nivel || "", ordem: c.ordem || 0 }
        : null,
    };
  }

  function buscarLista() {
    var completo = "slug,nome,semestre,ingresso,letra,modo_ferias,cursos(nome,sigla,nivel,ordem)";
    var basico = "slug,nome,semestre,modo_ferias";
    var base = "turmas?ativa=eq.true&order=nome.asc&select=";
    return rest(base + encodeURIComponent(completo))
      .catch(function (err) {
        // banco sem a migração 03 (colunas de curso): tenta só o básico
        if (err && (err.status === 400 || err.status === 404)) return rest(base + basico);
        throw err;
      })
      .then(function (rows) {
        return rows.map(normalizarTurma);
      });
  }

  function listarTurmas() {
    var c = lerCache(CHAVE_LISTA, "lista");
    var rede = buscarLista().then(
      function (lista) {
        gravarCache(CHAVE_LISTA, "lista", lista);
        return { status: "ok", lista: lista };
      },
      function (err) {
        console.warn("[CentralDesk] lista de turmas indisponível:", err && err.message);
        return { status: "erro", erro: err };
      },
    );
    return { cache: c ? { lista: c.dados, em: c.em } : null, rede: rede };
  }

  // último recurso (banco fora do ar e sem cache): a turma do config.js
  function listaConfig() {
    var cfg = window.CONFIG;
    if (!cfg || !S.defaultSlug) return [];
    return [
      {
        slug: limparSlug(S.defaultSlug),
        nome: cfg.turma,
        semestre: cfg.semestre || "",
        ingresso: "",
        letra: "",
        curso: null,
      },
    ];
  }

  window.CentralDB = {
    configurado: !!(S.url && S.anonKey),
    defaultSlug: limparSlug(S.defaultSlug),
    slugDaUrl: slugDaUrl,
    turmaLembrada: turmaLembrada,
    lembrarTurma: lembrarTurma,
    esquecerTurma: esquecerTurma,
    carregarTurma: carregarTurma,
    listarTurmas: listarTurmas,
    listaConfig: listaConfig,
    safeUrl: safeUrl,
  };
})();

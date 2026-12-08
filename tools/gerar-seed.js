// Gera supabase/seed.sql a partir do config.js atual.
// Uso:  node tools/gerar-seed.js [slug]
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const slug = process.argv[2] || "cc-a-2026-2";
const root = path.join(__dirname, "..");
const ctx = {};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, "config.js"), "utf8") + "\nthis.CONFIG = CONFIG;", ctx);
const C = ctx.CONFIG;

const q = (v) => (v == null || v === "" ? "null" : "'" + String(v).replace(/'/g, "''") + "'");
const DIAS = { Segunda: 1, "Terça": 2, Quarta: 3, Quinta: 4, Sexta: 5, "Sábado": 6, Domingo: 7 };
const limpa = (n) => n.replace(/\s*⚠️.*$/u, "").trim();
const disc = (n) => `(select id from public.disciplinas where turma_id = v_turma and nome = ${q(limpa(n))})`;
const hora = (h) => h.split("–").map((s) => s.trim());

let sql = `-- Gerado por tools/gerar-seed.js a partir do config.js\n-- Rode DEPOIS do schema.sql\ndo $$\ndeclare v_turma uuid;\nbegin\n`;

sql += `  insert into public.turmas (slug, nome, semestre, whatsapp_link, github_url, linkedin_url, logo_dark, logo_light)\n`;
sql += `  values (${q(slug)}, ${q(C.turma)}, ${q(C.semestre)}, ${q(C.whatsappLink)}, ${q(C.githubUrl)}, ${q(C.linkedinUrl)}, ${q(C.logos.dark)}, ${q(C.logos.light)})\n  returning id into v_turma;\n\n`;

C.disciplinas.forEach((d, i) => {
  sql += `  insert into public.disciplinas (turma_id, nome, classroom_url, course_id, feed_url, ordem) values (v_turma, ${q(d.nome)}, ${q(d.classroom)}, ${q(d.courseId)}, ${q(d.feedUrl)}, ${i});\n`;
});

C.links.forEach((l, i) => {
  sql += `  insert into public.links (turma_id, rotulo, url, icone, tipo, ordem) values (v_turma, ${q(l.label)}, ${q(l.url)}, ${q(l.icon)}, ${q(l.type || "link")}, ${i});\n`;
});

C.grade.forEach((dia) => {
  dia.aulas.forEach((a) => {
    const [ini, fim] = hora(a.horario);
    sql += `  insert into public.aulas (turma_id, disciplina_id, dia_semana, inicio, fim, sala, aviso, online) values (v_turma, ${disc(a.disciplina)}, ${DIAS[dia.dia]}, ${q(ini)}, ${q(fim)}, ${q(a.sala)}, ${!!a.aviso}, ${!!a.online});\n`;
  });
});

C.provas.forEach((p) => {
  sql += `  insert into public.avaliacoes (turma_id, disciplina_id, data, tipo, horario, sala) values (v_turma, ${disc(p.disciplina)}, ${q(p.data)}, ${q(p.tipo)}, ${q(p.horario)}, ${q(p.sala)});\n`;
});

C.monitorias.forEach((m) => {
  sql += `  insert into public.monitorias (turma_id, disciplina_id, dia, horario, sala) values (v_turma, ${disc(m.disciplina)}, ${q(m.dia)}, ${q(m.horario)}, ${q(m.sala)});\n`;
});

sql += `end $$;\n`;

fs.writeFileSync(path.join(root, "supabase", "seed.sql"), sql);
console.log("supabase/seed.sql gerado:", sql.split("\n").length, "linhas");

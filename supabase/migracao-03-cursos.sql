-- =====================================================
-- Migração 03 — catálogo de cursos da CESAR School
-- Rode DEPOIS da migracao-02-solicitacoes.sql.
-- Fonte: cesar.school (graduação, especialização, pós, curta duração).
-- =====================================================

create table public.cursos (
  id    uuid primary key default gen_random_uuid(),
  nivel text not null check (nivel in ('graduacao','especializacao','pos','curta')),
  sigla text,
  nome  text not null,
  ordem int  not null default 0,
  ativo boolean not null default true,
  unique (nivel, nome)
);

alter table public.cursos enable row level security;
create policy cursos_ler    on public.cursos for select using (true);
create policy cursos_master on public.cursos for all using (public.is_master()) with check (public.is_master());
grant select on public.cursos to anon, authenticated;
grant insert, update, delete on public.cursos to authenticated;

alter table public.turmas       add column curso_id uuid references public.cursos(id) on delete set null,
                                add column ingresso text,   -- semestre de entrada, ex.: 2026.1
                                add column letra    text;   -- turma A, B, C...
alter table public.solicitacoes add column curso_id uuid references public.cursos(id) on delete set null,
                                add column ingresso text,
                                add column letra    text;

insert into public.cursos (nivel, sigla, nome, ordem) values
  -- Graduação
  ('graduacao','CC',  'Ciência da Computação', 1),
  ('graduacao','SI',  'Sistemas de Informação', 2),
  ('graduacao','DSG',  'Design', 3),
  ('graduacao','ADM',  'ADM Tech', 4),
  ('graduacao','ADS', 'Análise e Desenvolvimento de Sistemas', 5),
  ('graduacao','BDD',  'Banco de Dados', 6),
  ('graduacao','SDI',  'Segurança da Informação', 7),
  ('graduacao','GTI', 'Gestão de Tecnologia da Informação', 8),
  -- Especialização
  ('especializacao',null,  'Escrita Criativa', 1),
  ('especializacao',null,  'Design de Conteúdo', 2),
  ('especializacao',null,  'Direito Digital', 3),
  ('especializacao','TEAL','Gestão para Organizações do Futuro', 4),
  ('especializacao',null,  'Inovação de Negócios', 5),
  ('especializacao',null,  'Open RAN: Redes Abertas e Tecnologias Emergentes', 6),
  ('especializacao',null,  'Análise de Dados e IA', 7),
  ('especializacao',null,  'Cibersegurança', 8),
  ('especializacao',null,  'Engenharia de Software com Inteligência Artificial', 9),
  ('especializacao',null,  'Engenharia e Análise de Dados', 10),
  ('especializacao','GAP', 'Gestão Ágil de Projetos', 11),
  ('especializacao',null,  'DevOps', 12),
  ('especializacao',null,  'Tech Lead', 13),
  ('especializacao','DIPAD','Design de Interação para Artefatos Digitais', 14),
  ('especializacao','GGC',  'Gestão e Governança de Cibersegurança', 15),
  ('especializacao','ETA', 'Testes Ágeis', 16),
  -- Mestrado e Doutorado
  ('pos','MPD', 'Mestrado Profissional em Design', 1),
  ('pos','MPES','Mestrado Profissional em Engenharia de Software', 2),
  ('pos','DPES','Doutorado Profissional em Engenharia de Software', 3),
  -- Curta duração
  ('curta',null,'IA para Gestores', 1),
  ('curta',null,'IA na Saúde', 2),
  ('curta',null,'IA para Negócios', 3),
  ('curta',null,'Business Design', 4),
  ('curta',null,'Gestão e Futuro da Liderança', 5),
  ('curta',null,'Segurança Cibernética para Executivos', 6),
  ('curta',null,'Gestão de Produtos Digitais', 7),
  ('curta',null,'Penetration Testing', 8),
  ('curta',null,'Sistemas com IA para Devs', 9),
  ('curta',null,'Fabular o cotidiano: como escrever a sua narrativa', 10),
  ('curta',null,'NExT Carreira em Dados - Nova Experiência de Trabalho', 11),
  ('curta',null,'IA para Design', 12),
  ('curta',null,'IA na Gestão Escolar', 13),
  ('curta',null,'IA para Devs', 14),
  ('curta',null,'Pensar o Romance: Processos e Técnicas na Escrita de Ficção', 15),
  ('curta',null,'UX Agile', 16),
  ('curta',null,'Programa BASE: Aulas Para Crianças e Adolescentes', 17),
  ('curta',null,'Robótica Para Crianças e Adolescentes', 18);

-- turma que já existe: Ciência da Computação, turma A (ajuste o ingresso no painel)
update public.turmas set curso_id = (select id from public.cursos where sigla = 'CC'), letra = 'A', ingresso = '2026.1'
where slug = 'cc-a-2026-2';

-- ---------- Trigger do cadastro: agora recebe curso + ingresso + turma ----------
create or replace function public.novo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  m   jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  c   uuid;
  t   uuid;
  ing text := left(nullif(trim(m->>'ingresso'), ''), 10);
  let_ text := upper(left(nullif(trim(m->>'letra'), ''), 3));
begin
  insert into public.perfis (id, email, nome)
  values (new.id, new.email, left(nullif(trim(m->>'nome'), ''), 120))
  on conflict (id) do nothing;

  if nullif(trim(m->>'nome'), '') is not null then
    begin c := (m->>'curso_id')::uuid; exception when others then c := null; end;
    if c is not null and not exists (select 1 from public.cursos where id = c and ativo) then c := null; end if;

    -- se já existe uma turma com esse curso + ingresso (+ letra), já vem sugerida
    if c is not null and ing is not null then
      select id into t from public.turmas
      where curso_id = c and ingresso = ing and ativa and (let_ is null or letra = let_)
      order by criado_em limit 1;
    end if;

    insert into public.solicitacoes (user_id, nome, email, turma_id, curso_id, ingresso, letra, matricula, telefone, mensagem)
    values (new.id, left(trim(m->>'nome'), 120), new.email, t, c, ing, let_,
            left(nullif(trim(m->>'matricula'), ''), 40),
            left(nullif(trim(m->>'telefone'), ''), 30),
            left(nullif(trim(m->>'mensagem'), ''), 500))
    on conflict (user_id) do nothing;
  end if;
  return new;
end $$;

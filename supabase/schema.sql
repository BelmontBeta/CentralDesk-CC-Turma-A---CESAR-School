-- =====================================================
-- CentralDesk — schema do banco (Supabase / Postgres)
-- Rode inteiro no SQL Editor do Supabase. É idempotente
-- apenas na primeira execução (cria tudo do zero).
-- =====================================================

create extension if not exists pgcrypto;

-- ---------- Perfis (1 por usuário do Auth) ----------
create table public.perfis (
  id        uuid primary key references auth.users(id) on delete cascade,
  email     text,
  is_master boolean not null default false,
  criado_em timestamptz not null default now()
);

-- cria o perfil automaticamente quando alguém faz login pela 1ª vez
create or replace function public.novo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.perfis (id, email) values (new.id, new.email)
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.novo_usuario();

-- ---------- Turmas ----------
create table public.turmas (
  id            uuid primary key default gen_random_uuid(),
  slug          text not null unique check (slug ~ '^[a-z0-9-]+$'),
  nome          text not null,                       -- "CC Turma A"
  semestre      text not null,                       -- "2026.2"
  instituicao   text not null default 'CESAR School',
  whatsapp_link text,
  github_url    text,
  linkedin_url  text,
  logo_dark     text not null default 'assets/images/logo-cesar-school-branca.png',
  logo_light    text not null default 'assets/images/school_laranja.png',
  modo_ferias   boolean not null default false,
  ativa         boolean not null default true,
  criado_em     timestamptz not null default now()
);

-- ---------- Membros (quem pode editar cada turma) ----------
create table public.membros (
  turma_id uuid not null references public.turmas(id) on delete cascade,
  user_id  uuid not null references auth.users(id)   on delete cascade,
  papel    text not null default 'editor' check (papel in ('admin','editor')),
  primary key (turma_id, user_id)
);

-- ---------- Conteúdo da turma ----------
create table public.disciplinas (
  id            uuid primary key default gen_random_uuid(),
  turma_id      uuid not null references public.turmas(id) on delete cascade,
  nome          text not null,
  classroom_url text,
  course_id     text,
  feed_url      text,
  ordem         int  not null default 0,
  unique (turma_id, nome)
);

create table public.aulas (
  id            uuid primary key default gen_random_uuid(),
  turma_id      uuid not null references public.turmas(id) on delete cascade,
  disciplina_id uuid not null references public.disciplinas(id) on delete cascade,
  dia_semana    smallint not null check (dia_semana between 1 and 7), -- 1=Segunda ... 7=Domingo
  inicio        time not null,
  fim           time not null,
  sala          text,
  aviso         boolean not null default false,
  online        boolean not null default false
);

create table public.avaliacoes (
  id            uuid primary key default gen_random_uuid(),
  turma_id      uuid not null references public.turmas(id) on delete cascade,
  disciplina_id uuid not null references public.disciplinas(id) on delete cascade,
  data          date not null,
  tipo          text not null,
  horario       text not null default 'A confirmar',
  sala          text
);

create table public.monitorias (
  id            uuid primary key default gen_random_uuid(),
  turma_id      uuid not null references public.turmas(id) on delete cascade,
  disciplina_id uuid not null references public.disciplinas(id) on delete cascade,
  dia           text not null default 'A confirmar',
  horario       text not null default 'A definir',
  sala          text
);

create table public.links (
  id       uuid primary key default gen_random_uuid(),
  turma_id uuid not null references public.turmas(id) on delete cascade,
  rotulo   text not null,
  url      text not null,
  icone    text,
  tipo     text not null default 'link' check (tipo in ('link','pdf')),
  ordem    int  not null default 0
);

create index on public.disciplinas (turma_id);
create index on public.aulas       (turma_id);
create index on public.avaliacoes  (turma_id, data);
create index on public.monitorias  (turma_id);
create index on public.links       (turma_id);

-- ---------- Histórico de alterações ----------
create table public.historico (
  id       bigint generated always as identity primary key,
  turma_id uuid,
  user_id  uuid default auth.uid(),
  tabela   text not null,
  acao     text not null,
  antes    jsonb,
  depois   jsonb,
  em       timestamptz not null default now()
);
create index on public.historico (turma_id, em desc);

create or replace function public.auditar() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb; t uuid;
begin
  r := to_jsonb(coalesce(new, old));
  t := case when tg_table_name = 'turmas' then (r->>'id')::uuid else (r->>'turma_id')::uuid end;
  insert into public.historico (turma_id, tabela, acao, antes, depois)
  values (t, tg_table_name, tg_op,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return coalesce(new, old);
end $$;

create trigger aud_turmas     after insert or update or delete on public.turmas     for each row execute function public.auditar();
create trigger aud_disciplinas after insert or update or delete on public.disciplinas for each row execute function public.auditar();
create trigger aud_aulas      after insert or update or delete on public.aulas      for each row execute function public.auditar();
create trigger aud_avaliacoes after insert or update or delete on public.avaliacoes for each row execute function public.auditar();
create trigger aud_monitorias after insert or update or delete on public.monitorias for each row execute function public.auditar();
create trigger aud_links      after insert or update or delete on public.links      for each row execute function public.auditar();

-- ---------- Funções de permissão ----------
create or replace function public.is_master() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_master from public.perfis where id = auth.uid()), false)
$$;

create or replace function public.pode_editar(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_master()
      or exists (select 1 from public.membros m where m.turma_id = t and m.user_id = auth.uid())
$$;

-- ---------- RLS ----------
alter table public.perfis      enable row level security;
alter table public.turmas      enable row level security;
alter table public.membros     enable row level security;
alter table public.disciplinas enable row level security;
alter table public.aulas       enable row level security;
alter table public.avaliacoes  enable row level security;
alter table public.monitorias  enable row level security;
alter table public.links       enable row level security;
alter table public.historico   enable row level security;

-- perfis: cada um vê o seu; master vê todos; só o master altera (impede auto-promoção)
create policy perfis_ler on public.perfis for select using (id = auth.uid() or public.is_master());
create policy perfis_master on public.perfis for update using (public.is_master()) with check (public.is_master());

-- turmas: público lê as ativas; master cria/apaga; editor altera a sua
create policy turmas_ler    on public.turmas for select using (ativa or public.pode_editar(id));
create policy turmas_criar  on public.turmas for insert with check (public.is_master());
create policy turmas_editar on public.turmas for update using (public.pode_editar(id)) with check (public.pode_editar(id));
create policy turmas_apagar on public.turmas for delete using (public.is_master());

-- membros: usuário vê o próprio vínculo; só o master gerencia
create policy membros_ler    on public.membros for select using (user_id = auth.uid() or public.is_master());
create policy membros_master on public.membros for all    using (public.is_master()) with check (public.is_master());

-- conteúdo: leitura pública, escrita por quem edita a turma
do $$
declare t text;
begin
  foreach t in array array['disciplinas','aulas','avaliacoes','monitorias','links'] loop
    execute format('create policy %I on public.%I for select using (true)', t||'_ler', t);
    execute format('create policy %I on public.%I for insert with check (public.pode_editar(turma_id))', t||'_ins', t);
    execute format('create policy %I on public.%I for update using (public.pode_editar(turma_id)) with check (public.pode_editar(turma_id))', t||'_upd', t);
    execute format('create policy %I on public.%I for delete using (public.pode_editar(turma_id))', t||'_del', t);
  end loop;
end $$;

-- histórico: só quem edita a turma lê; ninguém escreve direto (só os triggers)
create policy historico_ler on public.historico for select using (public.pode_editar(turma_id));

-- ---------- Permissões de API ----------
grant usage on schema public to anon, authenticated;
grant select on public.turmas, public.disciplinas, public.aulas, public.avaliacoes, public.monitorias, public.links to anon;
grant select, insert, update, delete on public.turmas, public.disciplinas, public.aulas, public.avaliacoes, public.monitorias, public.links, public.membros to authenticated;
grant select, update on public.perfis to authenticated;
grant select on public.historico to authenticated;

-- =====================================================
-- DEPOIS de fazer o primeiro login no site (Google),
-- rode isto UMA vez, com o seu e-mail, para virar master:
--
--   update public.perfis set is_master = true
--   where email = 'SEU_EMAIL_AQUI';
-- =====================================================

-- =====================================================
-- Migração 02 — cadastro de alunos com aprovação do master
-- Rode no SQL Editor do Supabase (depois do schema.sql).
-- =====================================================

alter table public.perfis add column if not exists nome text;

-- ---------- Solicitações de acesso ----------
create table public.solicitacoes (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null unique references auth.users(id) on delete cascade,
  nome         text not null,
  email        text not null,
  turma_id     uuid references public.turmas(id) on delete set null,
  turma_nova   text,            -- preenchido quando a turma do aluno ainda não existe
  matricula    text,
  telefone     text,
  mensagem     text,
  status       text not null default 'pendente' check (status in ('pendente','aprovado','recusado')),
  criado_em    timestamptz not null default now(),
  decidido_em  timestamptz,
  decidido_por uuid references auth.users(id)
);
create index on public.solicitacoes (status, criado_em desc);

alter table public.solicitacoes enable row level security;
-- o aluno vê só a própria solicitação; o master vê todas.
-- Ninguém grava direto pela API: a criação é feita pelo trigger e a decisão pela função abaixo.
create policy sol_ler on public.solicitacoes for select using (user_id = auth.uid() or public.is_master());
grant select on public.solicitacoes to authenticated;

-- ---------- Trigger: cria perfil + solicitação a partir dos dados do cadastro ----------
create or replace function public.novo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  t uuid;
begin
  insert into public.perfis (id, email, nome)
  values (new.id, new.email, left(nullif(trim(m->>'nome'), ''), 120))
  on conflict (id) do nothing;

  if nullif(trim(m->>'nome'), '') is not null then
    begin t := (m->>'turma_id')::uuid; exception when others then t := null; end;
    if t is not null and not exists (select 1 from public.turmas where id = t and ativa) then t := null; end if;

    insert into public.solicitacoes (user_id, nome, email, turma_id, turma_nova, matricula, telefone, mensagem)
    values (new.id, left(trim(m->>'nome'), 120), new.email, t,
            left(nullif(trim(m->>'turma_nova'), ''), 120),
            left(nullif(trim(m->>'matricula'), ''), 40),
            left(nullif(trim(m->>'telefone'), ''), 30),
            left(nullif(trim(m->>'mensagem'), ''), 500))
    on conflict (user_id) do nothing;
  end if;
  return new;
end $$;

-- ---------- Aprovar / recusar (só master) ----------
create or replace function public.decidir_solicitacao(
  sol uuid, aprovar boolean, papel_novo text default 'editor', turma_dest uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
declare s public.solicitacoes; t uuid;
begin
  if not public.is_master() then raise exception 'Apenas o master pode decidir solicitações'; end if;
  select * into s from public.solicitacoes where id = sol for update;
  if not found then raise exception 'Solicitação não encontrada'; end if;

  if aprovar then
    t := coalesce(turma_dest, s.turma_id);
    if t is null then raise exception 'Escolha a turma para aprovar'; end if;
    insert into public.membros (turma_id, user_id, papel) values (t, s.user_id, papel_novo)
    on conflict (turma_id, user_id) do update set papel = excluded.papel;
  end if;

  update public.solicitacoes set
    status = case when aprovar then 'aprovado' else 'recusado' end,
    turma_id = case when aprovar then t else turma_id end,
    decidido_em = now(),
    decidido_por = auth.uid()
  where id = sol;
end $$;

revoke execute on function public.decidir_solicitacao(uuid, boolean, text, uuid) from public, anon;
grant  execute on function public.decidir_solicitacao(uuid, boolean, text, uuid) to authenticated;

-- =====================================================
-- CentralDesk — migração 09: confirmação semestral de permanência (LGPD)
-- Rode no Supabase: SQL Editor > New query > cole tudo > Run. Depois da migração 08.
-- Pode rodar de novo sem estragar nada (idempotente).
--
-- Regra de negócio:
--   * A cada semestre, todo representante (qualquer linha em membros) confirma NO PAINEL que
--     continua como representante e que o site pode manter os dados dele.
--   * Prazo: 30 dias depois da virada do semestre da turma.
--   * Quem não confirma no prazo aparece numa lista do master. O master decide e, se for o caso,
--     apaga com master_apagar_titular. NADA é apagado automaticamente.
--
-- O que esta migração faz:
--   1. Cria turmas.semestre_iniciado_em (data da virada) + gatilho que a preenche sozinho
--      quando virar_semestre muda semestre_virado. virar_semestre NÃO é redefinida.
--   2. Libera 'confirmacao_semestral' no livro registro_lgpd.
--   3. Cria a tabela confirmacoes_semestrais (só leitura pela API; escrita só pela RPC).
--   4. RPC confirmar_permanencia(): o representante confirma o semestre vigente.
--   5. RPC minha_confirmacao_pendente(): o painel mostra o aviso (e pode bloquear depois).
--   6. RPC master_listar_nao_confirmaram(p_semestre): lista do master.
--   7. RPC master_apagar_confirmacoes(p_user_id): limpa as confirmações de um titular.
-- Cada bloco diz como desfazer; no fim há conferência e rollback completo (comentados).
-- =====================================================


-- ---------- 1. Data de início do semestre (virada) ----------
-- Hoje virar_semestre grava só semestre/semestre_virado, sem data. Em vez de redefinir a
-- função (arriscado: outra migração pode tê-la alterado), um gatilho carimba a data sempre
-- que semestre_virado muda para um valor novo. Turmas já viradas antes desta migração ficam
-- com a data nula: o master informa p_inicio na listagem ou ajusta a data à mão (update).
-- Desfazer: ver rollback no fim.
alter table public.turmas add column if not exists semestre_iniciado_em timestamptz;

create or replace function public.turmas_carimbar_inicio() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.semestre_virado is not null
     and new.semestre_virado is distinct from old.semestre_virado then
    new.semestre_iniciado_em := now();
  elsif new.semestre_iniciado_em is distinct from old.semestre_iniciado_em
        and current_user in ('authenticated', 'anon') and not public.is_master() then
    raise exception 'Apenas o master pode alterar este dado da turma.';
  end if;
  return new;
end $$;

drop trigger if exists trg_turmas_carimbar_inicio on public.turmas;
create trigger trg_turmas_carimbar_inicio
  before update on public.turmas
  for each row execute function public.turmas_carimbar_inicio();

revoke execute on function public.turmas_carimbar_inicio() from public, anon, authenticated;


-- ---------- 2. Livro da LGPD aceita a nova ação ----------
-- A migração 08 limitou 'acao' a três valores; recria a regra incluindo a nova.
-- Desfazer: ver rollback no fim.
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.registro_lgpd'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%acao%'
  loop
    execute format('alter table public.registro_lgpd drop constraint %I', c);
  end loop;
  alter table public.registro_lgpd
    add constraint registro_lgpd_acao_check
    check (acao in ('limpeza_vencidos', 'apagar_titular', 'exportar_titular',
                    'confirmacao_semestral'));
end $$;


-- ---------- 3. Tabela de confirmações ----------
-- Uma linha por pessoa e semestre. FK com ON DELETE CASCADE: quando a conta do Auth é apagada
-- (passo manual da migração 08), as confirmações somem junto. Antes disso, o master usa
-- master_apagar_confirmacoes (bloco 7), porque master_apagar_titular não é redefinida aqui.
-- Sem INSERT/UPDATE/DELETE pela API: a única escrita é a RPC confirmar_permanencia.
-- Desfazer: drop table if exists public.confirmacoes_semestrais;
create table if not exists public.confirmacoes_semestrais (
  user_id       uuid not null references auth.users(id) on delete cascade,
  semestre      text not null check (semestre ~ '^\d{4}\.[12]$'),
  confirmado_em timestamptz not null default now(),
  primary key (user_id, semestre)
);

alter table public.confirmacoes_semestrais enable row level security;
drop policy if exists confirmacoes_ler on public.confirmacoes_semestrais;
create policy confirmacoes_ler on public.confirmacoes_semestrais for select
  using (user_id = auth.uid() or public.is_master());
revoke all on public.confirmacoes_semestrais from anon, authenticated;
grant select on public.confirmacoes_semestrais to authenticated;


-- ---------- 4. Confirmar permanência ----------
-- Semestre vigente do usuário: o MAIOR semestre entre as turmas ATIVAS das quais ele é membro.
-- (Com mais de uma turma, uma única confirmação por semestre cobre todas as turmas desse semestre.)
-- Sem turma ativa: erro. Confirmar de novo no mesmo semestre não duplica (mantém a 1ª data).
-- Desfazer: drop function if exists public.confirmar_permanencia();
create or replace function public.confirmar_permanencia() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_sem text;
  v_novo boolean;
begin
  if v_uid is null then
    raise exception 'Faça login para confirmar.';
  end if;

  select max(t.semestre) into v_sem
    from public.membros m
    join public.turmas t on t.id = m.turma_id and t.ativa
   where m.user_id = v_uid;
  if v_sem is null then
    raise exception 'Você não é representante de nenhuma turma ativa.';
  end if;

  insert into public.confirmacoes_semestrais (user_id, semestre)
  values (v_uid, v_sem)
  on conflict (user_id, semestre) do nothing;
  v_novo := found;

  if v_novo then
    insert into public.registro_lgpd (quem, titular_id, acao, detalhe)
    values (v_uid, v_uid, 'confirmacao_semestral', jsonb_build_object('semestre', v_sem));
  end if;

  return jsonb_build_object('semestre', v_sem, 'confirmado', true, 'ja_confirmado', not v_novo);
end $$;


-- ---------- 5. Consulta do painel: tenho confirmação pendente? ----------
-- Devolve {semestre, prazo, pendente, vencido, dias_restantes}. Quem não é membro de turma
-- ativa recebe {pendente: false, semestre: null}. prazo = virada + 30 dias (nulo se a turma
-- ainda não tem data de virada; aí 'vencido' é sempre false).
--
-- COMO BLOQUEAR A EDIÇÃO DEPOIS (NÃO feito aqui; as policies atuais ficam como estão):
--   crie uma função public.confirmacao_em_dia() que reaproveite esta lógica e acrescente
--   "and public.confirmacao_em_dia()" dentro de pode_editar(t) (ou nas policies de escrita).
--   Teste antes com um representante real, para não trancar ninguém por engano.
-- Desfazer: drop function if exists public.minha_confirmacao_pendente();
create or replace function public.minha_confirmacao_pendente() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_sem text;
  v_ini timestamptz;
  v_prazo timestamptz;
  v_pend boolean;
begin
  if v_uid is null then
    return jsonb_build_object('semestre', null, 'prazo', null, 'pendente', false,
                              'vencido', false, 'dias_restantes', null);
  end if;

  select max(t.semestre) into v_sem
    from public.membros m
    join public.turmas t on t.id = m.turma_id and t.ativa
   where m.user_id = v_uid;
  if v_sem is null then
    return jsonb_build_object('semestre', null, 'prazo', null, 'pendente', false,
                              'vencido', false, 'dias_restantes', null);
  end if;

  select min(t.semestre_iniciado_em) into v_ini
    from public.membros m
    join public.turmas t on t.id = m.turma_id and t.ativa and t.semestre = v_sem
   where m.user_id = v_uid;
  v_prazo := v_ini + interval '30 days';

  v_pend := not exists (select 1 from public.confirmacoes_semestrais c
                         where c.user_id = v_uid and c.semestre = v_sem);

  return jsonb_build_object(
    'semestre', v_sem,
    'prazo', v_prazo,
    'pendente', v_pend,
    'vencido', v_pend and v_prazo is not null and now() > v_prazo,
    'dias_restantes', case when v_prazo is null then null
                           else ceil(extract(epoch from (v_prazo - now())) / 86400)::int end);
end $$;


-- ---------- 6. Lista do master: quem não confirmou ----------
-- Uma linha por pessoa e semestre (turmas ativas). p_semestre nulo = cada pessoa no seu
-- semestre vigente. p_inicio: data da virada a usar quando a turma ainda não tem
-- semestre_iniciado_em (turmas viradas antes da migração). Devolve também quem JÁ confirmou
-- (confirmou = true); o painel filtra por confirmou = false e/ou prazo_vencido = true.
-- O master decide: nada é apagado aqui. Para apagar, use master_apagar_titular(user_id, motivo).
-- Desfazer: drop function if exists public.master_listar_nao_confirmaram(text, date);
create or replace function public.master_listar_nao_confirmaram(
  p_semestre text default null, p_inicio date default null)
returns table (
  user_id uuid, nome text, email text, turmas text, papel text, semestre text,
  iniciado_em date, dias_desde_virada int, prazo_vencido boolean, confirmou boolean,
  confirmado_em timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_master() then
    raise exception 'Apenas o master pode ver esta lista.';
  end if;

  return query
  select m.user_id,
         (select s.nome from public.solicitacoes s where s.user_id = m.user_id),
         (select p.email from public.perfis p where p.id = m.user_id),
         string_agg(t.nome, ', ' order by t.nome),
         case when bool_or(m.papel = 'admin') then 'admin' else 'editor' end,
         t.semestre,
         min(coalesce(t.semestre_iniciado_em::date, p_inicio)),
         (current_date - min(coalesce(t.semestre_iniciado_em::date, p_inicio)))::int,
         coalesce(current_date - min(coalesce(t.semestre_iniciado_em::date, p_inicio)) > 30, false)
           and c.user_id is null,
         c.user_id is not null,
         c.confirmado_em
    from public.membros m
    join public.turmas t on t.id = m.turma_id and t.ativa
    left join public.confirmacoes_semestrais c
           on c.user_id = m.user_id and c.semestre = t.semestre
   where (p_semestre is null or t.semestre = p_semestre)
   group by m.user_id, t.semestre, c.user_id, c.confirmado_em
   order by (c.user_id is not null), 8 desc nulls last, 2;
end $$;


-- ---------- 7. Limpar as confirmações de um titular ----------
-- master_apagar_titular (migração 08) NÃO foi redefinida. Para a exclusão ficar completa, o master
-- roda esta função logo depois dela (ou antes de apagar a conta do Auth, que também leva as
-- linhas por cascata). A contagem vai para o livro, sem dado pessoal.
-- Desfazer: drop function if exists public.master_apagar_confirmacoes(uuid);
create or replace function public.master_apagar_confirmacoes(p_user_id uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if not public.is_master() then
    raise exception 'Apenas o master pode apagar confirmações de uma pessoa.';
  end if;
  if p_user_id is null then
    raise exception 'Informe o código (uuid) da pessoa.';
  end if;
  delete from public.confirmacoes_semestrais where user_id = p_user_id;
  get diagnostics n = row_count;
  insert into public.registro_lgpd (quem, titular_id, acao, detalhe)
  values (auth.uid(), p_user_id, 'apagar_titular',
          jsonb_build_object('confirmacoes_apagadas', n));
  return n;
end $$;


-- ---------- 8. Permissões das funções ----------
-- Ninguém anônimo chama; logado chama, e cada função confere o que precisa.
revoke execute on function public.confirmar_permanencia()                         from public, anon;
revoke execute on function public.minha_confirmacao_pendente()                    from public, anon;
revoke execute on function public.master_listar_nao_confirmaram(text, date)       from public, anon;
revoke execute on function public.master_apagar_confirmacoes(uuid)                from public, anon;
grant  execute on function public.confirmar_permanencia()                         to authenticated;
grant  execute on function public.minha_confirmacao_pendente()                    to authenticated;
grant  execute on function public.master_listar_nao_confirmaram(text, date)       to authenticated;
grant  execute on function public.master_apagar_confirmacoes(uuid)                to authenticated;


-- =====================================================
-- COMO TESTAR (rode depois; uma consulta por vez; tudo comentado)
-- =====================================================
-- 1) anon sem acesso à tabela e às funções (tudo false):
--   select has_table_privilege('anon', 'public.confirmacoes_semestrais', 'select') as tabela,
--          has_function_privilege('anon', 'public.confirmar_permanencia()', 'execute') as confirmar,
--          has_function_privilege('anon', 'public.minha_confirmacao_pendente()', 'execute') as pend;
-- 2) authenticated só lê (insert/update/delete = false):
--   select has_table_privilege('authenticated', 'public.confirmacoes_semestrais', 'insert') as ins,
--          has_table_privilege('authenticated', 'public.confirmacoes_semestrais', 'update') as upd;
-- 3) pelo site, logado como representante, no console do navegador:
--   await supabase.rpc('minha_confirmacao_pendente')   // pendente: true
--   await supabase.rpc('confirmar_permanencia')        // confirmado: true
--   await supabase.rpc('minha_confirmacao_pendente')   // pendente: false
--   await supabase.rpc('confirmar_permanencia')        // ja_confirmado: true (não duplica)
-- 4) pelo site, como master:
--   await supabase.rpc('master_listar_nao_confirmaram')
--   await supabase.rpc('master_listar_nao_confirmaram', { p_semestre: '2027.1', p_inicio: '2027-02-01' })
--   (como representante comum as duas devem dar "Apenas o master pode ver esta lista.")
-- 5) data da virada preenchida pelo gatilho (depois de virar uma turma de teste):
--   select slug, semestre, semestre_virado, semestre_iniciado_em from public.turmas order by slug;
-- 6) livro registrou a confirmação:
--   select quando, titular_id, acao, detalhe from public.registro_lgpd
--    where acao = 'confirmacao_semestral' order by quando desc limit 5;
-- 7) representante não consegue mudar a data da virada (deve dar erro):
--   await supabase.from('turmas').update({ semestre_iniciado_em: '2020-01-01' }).eq('id', '<turma>')


-- =====================================================
-- ROLLBACK COMPLETO (descomente e rode para desfazer a 09 inteira)
-- =====================================================
-- drop function if exists public.master_apagar_confirmacoes(uuid);
-- drop function if exists public.master_listar_nao_confirmaram(text, date);
-- drop function if exists public.minha_confirmacao_pendente();
-- drop function if exists public.confirmar_permanencia();
-- drop table    if exists public.confirmacoes_semestrais;
-- drop trigger  if exists trg_turmas_carimbar_inicio on public.turmas;
-- drop function if exists public.turmas_carimbar_inicio();
-- alter table public.turmas drop column if exists semestre_iniciado_em;
-- -- livro: volta à regra da 08 (apague antes as linhas com acao = 'confirmacao_semestral')
-- -- delete from public.registro_lgpd where acao = 'confirmacao_semestral';
-- -- alter table public.registro_lgpd drop constraint registro_lgpd_acao_check;
-- -- alter table public.registro_lgpd add constraint registro_lgpd_acao_check
-- --   check (acao in ('limpeza_vencidos', 'apagar_titular', 'exportar_titular'));

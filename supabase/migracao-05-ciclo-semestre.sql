-- =====================================================
-- Migração 05 — ciclo do semestre: férias, novo período, backup e limpeza
-- NÃO foi executada em nenhum banco. Rode DEPOIS da migracao-04 (usa auditar(),
-- _aplicar_inverso() e as colunas historico.operacao/lote criadas lá). Idempotente.
--
-- Ciclo:
--   1. master "vira o semestre": o semestre avança e a turma entra em MODO FÉRIAS
--      (nada é apagado).
--   2. representantes podem sair do modo férias ("minha turma ainda tem aula") e voltar a ele.
--   3. master "inicia novo período": grava limpeza_agendada_em = agora + 48h. O painel mostra
--      um alerta com contagem regressiva para os representantes baixarem o backup.
--      (E-MAIL: não existe hoje. Para avisar por e-mail no futuro, ligue uma Edge Function
--      chamada por pg_cron/pg_net, lendo as turmas com limpeza_agendada_em nas próximas 48h.)
--   4. passado o prazo, o job pg_cron (a cada 15 min) chama limpar_turmas_vencidas():
--      snapshot automático + apaga provas, monitorias, grade e disciplinas.
--      MANTÉM dados da turma, membros e links. Zera o agendamento e tira do modo férias.
--      [CONFIRMAR com o cliente] "alunos que ainda seguem" = membros e links permanecem.
--   5. com limpeza agendada, qualquer representante da turma (ou o master) pode "Limpar agora"
--      antes do prazo. Sem agendamento ninguém limpa (nem o master): primeiro "Iniciar novo período".
-- Tudo entra no histórico (operacao + lote) e o master pode reverter na aba Histórico.
-- =====================================================


-- ---------- 0. Verificação de segurança: dados cruzados entre turmas ----------
-- Antes da migração 04, dava para gravar aula/prova/monitoria de uma turma apontando para a
-- disciplina de OUTRA turma. Como a limpeza apaga disciplinas (e o banco apaga em cascata o que
-- aponta para elas), isso poderia apagar dados da turma errada. Se existir alguma linha assim,
-- esta migração PARA aqui, sem alterar nada. Para achar as linhas:
--   select 'aulas' t, x.id, x.turma_id, d.turma_id turma_da_disciplina from public.aulas x join public.disciplinas d on d.id = x.disciplina_id where x.turma_id <> d.turma_id
--   union all select 'avaliacoes', x.id, x.turma_id, d.turma_id from public.avaliacoes x join public.disciplinas d on d.id = x.disciplina_id where x.turma_id <> d.turma_id
--   union all select 'monitorias', x.id, x.turma_id, d.turma_id from public.monitorias x join public.disciplinas d on d.id = x.disciplina_id where x.turma_id <> d.turma_id;
-- Para corrigir (confira antes qual lado está certo; este comando assume que a DISCIPLINA está certa):
--   update public.aulas      x set turma_id = d.turma_id from public.disciplinas d where d.id = x.disciplina_id and x.turma_id <> d.turma_id;
--   update public.avaliacoes x set turma_id = d.turma_id from public.disciplinas d where d.id = x.disciplina_id and x.turma_id <> d.turma_id;
--   update public.monitorias x set turma_id = d.turma_id from public.disciplinas d where d.id = x.disciplina_id and x.turma_id <> d.turma_id;
-- Depois rode a 05 de novo.
do $chk$
declare n int;
begin
  select (select count(*) from public.aulas      x join public.disciplinas d on d.id = x.disciplina_id where x.turma_id <> d.turma_id)
       + (select count(*) from public.avaliacoes x join public.disciplinas d on d.id = x.disciplina_id where x.turma_id <> d.turma_id)
       + (select count(*) from public.monitorias x join public.disciplinas d on d.id = x.disciplina_id where x.turma_id <> d.turma_id)
    into n;
  if n > 0 then
    raise exception 'Migração 05 interrompida: % linha(s) de aulas/provas/monitorias apontam para disciplina de OUTRA turma. Veja o comentário "Verificação de segurança" no início da migração 05 para listar e corrigir. Nada foi alterado.', n;
  end if;
end $chk$;


-- ---------- 1. Coluna de agendamento ----------
-- Desfazer: alter table public.turmas drop column if exists limpeza_agendada_em;
alter table public.turmas add column if not exists limpeza_agendada_em timestamptz;


-- ---------- 2. Backups automáticos (só o master lê) ----------
-- Snapshot completo da turma gravado ANTES de qualquer limpeza ou restauração de arquivo.
-- Retenção: 30 dias (apagados pelo mesmo job da limpeza, bloco 11).
-- Desfazer: drop table if exists public.backups_turma;
create table if not exists public.backups_turma (
  id        bigint generated always as identity primary key,
  turma_id  uuid not null,          -- SEM chave estrangeira: o backup sobrevive se a turma for excluída
  turma_slug text,
  criado_em timestamptz not null default now(),
  motivo    text not null,
  conteudo  jsonb not null
);
-- se a tabela já existia com a FK antiga (execução anterior desta migração), remove:
alter table public.backups_turma drop constraint if exists backups_turma_turma_id_fkey;
alter table public.backups_turma add column if not exists turma_slug text;
create index if not exists backups_turma_idx on public.backups_turma (turma_id, criado_em desc);
alter table public.backups_turma enable row level security;
drop policy if exists backups_ler on public.backups_turma;
create policy backups_ler on public.backups_turma for select using (public.is_master());
revoke all on public.backups_turma from anon, authenticated;
grant select on public.backups_turma to authenticated;   -- a policy limita ao master; ninguém grava pela API


-- ---------- 3. Trava de campos da turma (substitui a da 04) ----------
-- Novidade: o representante pode alterar modo_ferias. limpeza_agendada_em só muda pelas funções
-- abaixo (rodam como dono do banco). Como saber que é uma chamada "da API": nas requisições do site
-- current_user é 'authenticated'/'anon'; nas funções SECURITY DEFINER, no SQL Editor, no
-- service_role e no pg_cron é outro papel e não é bloqueado.
-- Desfazer: recriar turmas_travar() como na migração 04.
create or replace function public.turmas_travar() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_master() and (
       new.ativa       is distinct from old.ativa
    or new.slug        is distinct from old.slug
    or new.curso_id    is distinct from old.curso_id
    or new.ingresso    is distinct from old.ingresso
    or new.letra       is distinct from old.letra
    or new.semestre    is distinct from old.semestre
    or new.logo_dark   is distinct from old.logo_dark
    or new.logo_light  is distinct from old.logo_light
    or new.limpeza_agendada_em is distinct from old.limpeza_agendada_em
  ) then
    raise exception 'Apenas o master pode alterar este dado da turma.';
  end if;
  return new;
end $$;
-- (o trigger trg_turmas_travar da 04 continua apontando para esta função)


-- ---------- 4. Snapshot (interno) ----------
-- Mesmo formato do "Baixar backup" do painel (formato 1).
-- Desfazer: drop function if exists public.snapshot_turma(uuid, text);
create or replace function public.snapshot_turma(t uuid, motivo text) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare c jsonb; novo bigint;
begin
  select jsonb_build_object(
    'formato', 'centraldesk-backup', 'versao', 1, 'gerado_em', now(),
    'turma',       (select to_jsonb(x) from public.turmas x where x.id = t),
    'disciplinas', coalesce((select jsonb_agg(to_jsonb(x)) from public.disciplinas x where x.turma_id = t), '[]'),
    'aulas',       coalesce((select jsonb_agg(to_jsonb(x)) from public.aulas       x where x.turma_id = t), '[]'),
    'avaliacoes',  coalesce((select jsonb_agg(to_jsonb(x)) from public.avaliacoes  x where x.turma_id = t), '[]'),
    'monitorias',  coalesce((select jsonb_agg(to_jsonb(x)) from public.monitorias  x where x.turma_id = t), '[]'),
    'links',       coalesce((select jsonb_agg(to_jsonb(x)) from public.links       x where x.turma_id = t), '[]'),
    'membros',     coalesce((select jsonb_agg(to_jsonb(x)) from public.membros     x where x.turma_id = t), '[]')
  ) into c;
  insert into public.backups_turma (turma_id, turma_slug, motivo, conteudo)
  values (t, (select slug from public.turmas where id = t), motivo, c) returning id into novo;
  return novo;
end $$;


-- ---------- 5. Limpeza de uma turma (interno) ----------
-- Snapshot + apaga provas, monitorias, grade e disciplinas. Mantém turma, membros (logo, o limite
-- de 2 representantes não é afetado) e links. Apaga filhos primeiro e disciplinas por último,
-- para o histórico poder restaurar na ordem certa.
-- Desfazer: drop function if exists public.limpar_dados(uuid, text);
create or replace function public.limpar_dados(t uuid, motivo text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare ag timestamptz; a int; p int; m int; d int;
begin
  -- trava a turma: evita corrida entre o job automático e o master cancelando/adiando
  select limpeza_agendada_em into ag from public.turmas where id = t for update;
  if not found then raise exception 'Turma não encontrada.'; end if;
  -- sem agendamento nunca apaga; na automática reconfirma o prazo depois do lock (cancelada/adiada = não apaga)
  if ag is null or (motivo = 'automatica' and ag > now()) then
    return jsonb_build_object('ignorada', true);
  end if;

  perform public.snapshot_turma(t, motivo);   -- se o snapshot falhar, a limpeza desta turma é abortada
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'limpeza', true);
  delete from public.aulas       where turma_id = t; get diagnostics a = row_count;
  delete from public.avaliacoes  where turma_id = t; get diagnostics p = row_count;
  delete from public.monitorias  where turma_id = t; get diagnostics m = row_count;
  delete from public.disciplinas where turma_id = t; get diagnostics d = row_count;
  update public.turmas set limpeza_agendada_em = null, modo_ferias = false where id = t;
  return jsonb_build_object('aulas', a, 'provas', p, 'monitorias', m, 'disciplinas', d);
end $$;


-- ---------- 6. Próximo semestre (utilitário) ----------
-- Desfazer: drop function if exists public.proximo_semestre(text);
create or replace function public.proximo_semestre(s text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when s ~ '^\d{4}\.1$' then substr(s, 1, 4) || '.2'
              when s ~ '^\d{4}\.2$' then (substr(s, 1, 4)::int + 1)::text || '.1'
              else s end
$$;


-- ---------- 7. Virar semestre (só master): troca o semestre e entra em modo férias ----------
-- t nulo = todas as turmas ativas que AINDA NÃO estão em modo férias (assim um clique duplo não
-- avança o semestre duas vezes). novo nulo = próximo semestre automático (2026.2 -> 2027.1).
-- Para uma turma específica (t informado) vale sempre, e o master pode digitar o semestre.
-- NÃO apaga nada (substitui a versão da 04, que apagava na hora).
-- Desfazer: aba Histórico (voltar a turma para antes) ou drop function if exists public.virar_semestre(uuid, text);
drop function if exists public.virar_semestre(uuid, text);
create or replace function public.virar_semestre(t uuid default null, novo text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; n int := 0;
begin
  if not public.is_master() then raise exception 'Apenas o master pode virar o semestre.'; end if;
  if novo is not null and novo !~ '^\d{4}\.[12]$' then raise exception 'Semestre inválido. Use o formato 2027.1.'; end if;
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'virar_semestre', true);
  for r in select id, semestre from public.turmas where (t is null and ativa and not modo_ferias) or id = t loop
    update public.turmas set semestre = coalesce(novo, public.proximo_semestre(r.semestre)), modo_ferias = true where id = r.id;
    n := n + 1;
  end loop;
  if n = 0 and t is not null then raise exception 'Turma não encontrada.'; end if;
  return jsonb_build_object('turmas', n);
end $$;


-- ---------- 8. Iniciar novo período / adiar / cancelar (só master) ----------
-- iniciar_periodo: agenda a limpeza para daqui a 48h nas turmas ainda sem agendamento
--   (t nulo = todas as ativas). Retorna quantas foram agendadas (0 = já estava agendada).
-- agendar_limpeza: adia (data futura) ou cancela (quando nulo) o agendamento de uma turma.
-- Desfazer: drop function if exists public.iniciar_periodo(uuid);
--           drop function if exists public.agendar_limpeza(uuid, timestamptz);
create or replace function public.iniciar_periodo(t uuid default null) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if not public.is_master() then raise exception 'Apenas o master pode iniciar o novo período.'; end if;
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'novo_periodo', true);
  update public.turmas set limpeza_agendada_em = now() + interval '48 hours'
   where limpeza_agendada_em is null and ((t is null and ativa) or id = t);
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.agendar_limpeza(t uuid, quando timestamptz) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.is_master() then raise exception 'Apenas o master pode alterar o agendamento.'; end if;
  if quando is not null and quando <= now() then raise exception 'Escolha uma data no futuro.'; end if;
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'agendamento', true);
  update public.turmas set limpeza_agendada_em = quando where id = t;
  if not found then raise exception 'Turma não encontrada.'; end if;
end $$;


-- ---------- 9. Limpar agora (representante da turma dentro do ciclo, ou master) ----------
-- Exige limpeza agendada (novo período iniciado), para todos, inclusive o master. O painel exige dupla confirmação.
-- Desfazer: drop function if exists public.limpar_turma_agora(uuid);
create or replace function public.limpar_turma_agora(t uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare ag timestamptz;
begin
  if auth.uid() is null then raise exception 'Faça login para continuar.'; end if;
  select limpeza_agendada_em into ag from public.turmas where id = t for update;
  if not found then raise exception 'Turma não encontrada.'; end if;
  if ag is null then raise exception 'Sem limpeza agendada para esta turma.'; end if;   -- vale também para o master
  if not public.is_master() and not exists (select 1 from public.membros where turma_id = t and user_id = auth.uid()) then
    raise exception 'Você não é representante desta turma.';
  end if;
  return public.limpar_dados(t, 'limpar_agora');
end $$;


-- ---------- 10. Restaurar de arquivo de backup (só master) ----------
-- Recebe o JSON baixado no painel. Troca provas, grade, monitorias, disciplinas e links da turma
-- pelo conteúdo do arquivo (snapshot antes; tudo numa transação: se algo falhar, nada muda).
-- NÃO mexe nos dados da turma nem em membros. Linhas do arquivo são forçadas para a turma t.
-- As CHECKs da 04 (links http/https) e os triggers de integridade continuam valendo: um arquivo
-- com URL inválida é recusado por inteiro.
-- Desfazer: drop function if exists public.restaurar_backup(uuid, jsonb); (ou voltar pelo Histórico)
create or replace function public.restaurar_backup(t uuid, dados jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare k text;
begin
  if not public.is_master() then raise exception 'Apenas o master pode restaurar um backup.'; end if;
  if dados->>'formato' is distinct from 'centraldesk-backup' or (dados->>'versao') is distinct from '1' then
    raise exception 'Arquivo de backup inválido ou de versão desconhecida.';
  end if;
  foreach k in array array['disciplinas','aulas','avaliacoes','monitorias','links'] loop
    if jsonb_typeof(dados->k) is distinct from 'array' then raise exception 'Backup sem a lista "%".', k; end if;
  end loop;
  if not exists (select 1 from public.turmas where id = t) then raise exception 'Turma não encontrada.'; end if;

  if dados->'turma'->>'slug' is distinct from (select slug from public.turmas where id = t) then
    raise exception 'Esse backup é de outra turma.';
  end if;

  perform public.snapshot_turma(t, 'antes_de_restaurar_arquivo');
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'restaurar_arquivo', true);

  delete from public.aulas       where turma_id = t;
  delete from public.avaliacoes  where turma_id = t;
  delete from public.monitorias  where turma_id = t;
  delete from public.links       where turma_id = t;
  delete from public.disciplinas where turma_id = t;

  insert into public.disciplinas select * from jsonb_populate_recordset(null::public.disciplinas,
    (select coalesce(jsonb_agg(e || jsonb_build_object('turma_id', t)), '[]') from jsonb_array_elements(dados->'disciplinas') e));
  insert into public.links select * from jsonb_populate_recordset(null::public.links,
    (select coalesce(jsonb_agg(e || jsonb_build_object('turma_id', t)), '[]') from jsonb_array_elements(dados->'links') e));
  insert into public.aulas select * from jsonb_populate_recordset(null::public.aulas,
    (select coalesce(jsonb_agg(e || jsonb_build_object('turma_id', t)), '[]') from jsonb_array_elements(dados->'aulas') e));
  insert into public.avaliacoes select * from jsonb_populate_recordset(null::public.avaliacoes,
    (select coalesce(jsonb_agg(e || jsonb_build_object('turma_id', t)), '[]') from jsonb_array_elements(dados->'avaliacoes') e));
  insert into public.monitorias select * from jsonb_populate_recordset(null::public.monitorias,
    (select coalesce(jsonb_agg(e || jsonb_build_object('turma_id', t)), '[]') from jsonb_array_elements(dados->'monitorias') e));

  return jsonb_build_object('disciplinas', jsonb_array_length(dados->'disciplinas'), 'aulas', jsonb_array_length(dados->'aulas'),
                            'provas', jsonb_array_length(dados->'avaliacoes'), 'monitorias', jsonb_array_length(dados->'monitorias'),
                            'links', jsonb_array_length(dados->'links'));
end $$;


-- ---------- 11. Job: limpeza das turmas vencidas + retenção de backups ----------
-- Chamado pelo pg_cron a cada 15 min (bloco 13). Roda como dono do banco.
-- Uma turma que falhar é pulada (aviso no log) e tentada de novo na próxima execução (15 min).
-- Desfazer: drop function if exists public.limpar_turmas_vencidas();
create or replace function public.limpar_turmas_vencidas() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare ids uuid[]; i uuid; n int := 0; res jsonb;
begin
  -- pega só as turmas vencidas que ninguém está mexendo agora (skip locked)
  select array_agg(id) into ids from (
    select id from public.turmas
     where limpeza_agendada_em is not null and limpeza_agendada_em <= now()
     for update skip locked
  ) v;
  foreach i in array coalesce(ids, '{}'::uuid[]) loop
    begin
      res := public.limpar_dados(i, 'automatica');   -- reconfirma o prazo depois do lock
      if res->>'ignorada' is null then n := n + 1; end if;
    exception when others then
      -- uma turma com erro não trava as outras (o snapshot/limpeza dela é desfeito)
      raise warning 'limpeza da turma % falhou: %', i, sqlerrm;
    end;
  end loop;
  delete from public.backups_turma where criado_em < now() - interval '30 days';
  return n;
end $$;


-- ---------- 12. Permissões das funções ----------
-- Internas: ninguém chama pela API. Do painel: só usuário logado (e cada função confere o papel).
revoke execute on function public.snapshot_turma(uuid, text)          from public, anon, authenticated;
revoke execute on function public.limpar_dados(uuid, text)            from public, anon, authenticated;
revoke execute on function public.limpar_turmas_vencidas()            from public, anon, authenticated;
revoke execute on function public.proximo_semestre(text)              from public, anon;
revoke execute on function public.virar_semestre(uuid, text)          from public, anon;
revoke execute on function public.iniciar_periodo(uuid)               from public, anon;
revoke execute on function public.agendar_limpeza(uuid, timestamptz)  from public, anon;
revoke execute on function public.limpar_turma_agora(uuid)            from public, anon;
revoke execute on function public.restaurar_backup(uuid, jsonb)       from public, anon;
grant  execute on function public.proximo_semestre(text)              to authenticated;
grant  execute on function public.virar_semestre(uuid, text)          to authenticated;
grant  execute on function public.iniciar_periodo(uuid)               to authenticated;
grant  execute on function public.agendar_limpeza(uuid, timestamptz)  to authenticated;
grant  execute on function public.limpar_turma_agora(uuid)            to authenticated;
grant  execute on function public.restaurar_backup(uuid, jsonb)       to authenticated;


-- ---------- 13. Agendamento (pg_cron) ----------
-- Se der aviso aqui: no painel do Supabase vá em Database > Extensions, ative "pg_cron" e rode
-- este bloco de novo. Sem o job, a limpeza automática NÃO acontece (o resto funciona).
-- Desfazer: select cron.unschedule('centraldesk-limpeza');
do $$
begin
  create extension if not exists pg_cron;
  begin perform cron.unschedule('centraldesk-limpeza'); exception when others then null; end;
  perform cron.schedule('centraldesk-limpeza', '*/15 * * * *', 'select public.limpar_turmas_vencidas()');
exception when others then
  raise notice 'pg_cron indisponível (%). Ative a extensão pg_cron no painel do Supabase e rode este bloco de novo.', sqlerrm;
end $$;

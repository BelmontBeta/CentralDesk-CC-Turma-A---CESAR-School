-- =====================================================
-- Migração 08 — LGPD: retenção, exclusão e exportação de dados pessoais
-- RASCUNHO TÉCNICO: validar com o encarregado/advogado antes de adotar os prazos.
-- NÃO foi executada em nenhum banco. Faça BACKUP antes. Rode no SQL Editor do Supabase,
-- UMA vez, inteira, DEPOIS da migracao-07. Rodar de novo é seguro
-- (create table if not exists / create or replace / drop policy if exists).
--
-- O que faz:
--   1. Tira qualquer acesso do papel anon às tabelas com dados pessoais (defesa em profundidade;
--      as policies já bloqueiam, isto é uma segunda trava).
--   2. Cria a tabela registro_lgpd (livro de operações, art. 37 da LGPD). Só o master lê;
--      ninguém grava pela API (só as funções abaixo).
--   3. limpar_dados_pessoais_vencidos(): aplica os prazos de retenção (ver bloco 3).
--   4. master_apagar_titular(uuid, texto): apaga os dados de uma pessoa (art. 18, VI).
--   5. master_exportar_titular(uuid): entrega todos os dados de uma pessoa em JSON
--      (art. 18, II e V: acesso e portabilidade).
--
-- PASSO MANUAL (a migração NÃO faz): depois de master_apagar_titular, apague a conta de login:
--   Supabase > Authentication > Users > (achar o e-mail) > "..." > Delete user.
-- Motivo: auth.users só pode ser apagada pelo painel ou pela API admin (chave service_role),
-- que nunca deve ficar no site. Sem esse passo a pessoa ainda consegue entrar com e-mail e senha
-- (e um novo perfil NÃO é criado, porque o gatilho só roda na criação da conta).
-- Se a pessoa for master, tire o master antes (a função recusa apagar master).
--
-- Retenção adotada (decisão a confirmar com o dono):
--   * solicitação recusada            : apagada 90 dias depois da decisão
--   * solicitação aprovada            : apagada 6 meses depois da decisão, se a pessoa já não for
--                                       membro de nenhuma turma (a data de saída do membro não é
--                                       guardada; usamos a data da decisão como aproximação)
--   * matrícula, telefone, mensagem   : zerados 90 dias depois da decisão (solicitação já decidida),
--                                       na tabela solicitacoes e no cadastro da conta (auth.users)
--   * histórico (perfis/solicitações) : e-mail, telefone, matrícula, nome e mensagem removidos
--                                       dos registros com mais de 12 meses
--   * backups de turma                : 30 dias (já feito pela limpar_turmas_vencidas, migração 05)
--   * linhas em registro_lgpd         : mantidas (não têm dado pessoal, só o código do titular)
--
-- Limites conhecidos:
--   * Histórico anonimizado não pode mais ser "desfeito" pelo painel.
--   * backups_turma.conteudo (30 dias) guarda user_id de membros (código, sem nome nem e-mail).
--   * Nenhuma função aqui envia aviso ao titular nem à ANPD: isso é feito por pessoas
--     (ver docs/LGPD-registro-de-operacoes.md).
-- Cada bloco diz como desfazer; no fim há conferência e rollback completo (comentados).
-- =====================================================


-- ---------- 1. anon sem acesso às tabelas com dados pessoais ----------
-- Desfazer: não há motivo; o site público nunca lê estas tabelas.
revoke all on public.solicitacoes, public.perfis, public.membros, public.historico from anon;


-- ---------- 2. Livro de operações da LGPD (art. 37) ----------
-- titular_id SEM chave estrangeira: o registro sobrevive à exclusão da conta.
-- detalhe guarda só contagens e o motivo curto, nunca nome, e-mail ou telefone.
-- Desfazer: drop table if exists public.registro_lgpd;
create table if not exists public.registro_lgpd (
  id         bigint generated always as identity primary key,
  quando     timestamptz not null default now(),
  quem       uuid,                 -- auth.uid() de quem executou (nulo = job automático/SQL Editor)
  titular_id uuid,                 -- de quem são os dados (nulo = limpeza geral)
  acao       text not null check (acao in ('limpeza_vencidos', 'apagar_titular', 'exportar_titular')),
  detalhe    jsonb not null default '{}'::jsonb
);
create index if not exists registro_lgpd_titular_idx on public.registro_lgpd (titular_id, quando desc);

alter table public.registro_lgpd enable row level security;
drop policy if exists registro_lgpd_ler on public.registro_lgpd;
create policy registro_lgpd_ler on public.registro_lgpd for select using (public.is_master());
revoke all on public.registro_lgpd from anon, authenticated;
grant select on public.registro_lgpd to authenticated;   -- a policy limita ao master; sem INSERT direto


-- ---------- 3. Limpeza dos dados pessoais vencidos ----------
-- Só master (pelo site/API), o SQL Editor ou o job agendado (pg_cron): ambos sem auth.uid().
-- A limpeza NÃO roda sozinha: o master aciona o botão do painel (aba Confirmações do semestre)
-- ou liga o agendamento abaixo.
-- Os gatilhos de auditoria gravam no histórico o que foi apagado/zerado; por isso o fim da
-- função limpa os campos pessoais dessas linhas novas (identificadas pelo lote desta execução).
-- Desfazer: drop function if exists public.limpar_dados_pessoais_vencidos();
create or replace function public.limpar_dados_pessoais_vencidos() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  campos constant text[] := array['email', 'telefone', 'matricula', 'nome', 'mensagem'];
  v_lote uuid := gen_random_uuid();
  rec int; apr int; zer int; his int; met int;
begin
  -- pg_cron e o SQL Editor rodam sem usuário logado (auth.uid() nulo); pelo site/API, só master
  if auth.uid() is not null and not public.is_master() then
    raise exception 'Apenas o master pode rodar a limpeza de dados pessoais.';
  end if;
  perform set_config('centraldesk.lote', v_lote::text, true);
  perform set_config('centraldesk.operacao', 'lgpd_limpeza', true);

  -- a) recusadas há mais de 90 dias
  delete from public.solicitacoes
   where status = 'recusado' and decidido_em < now() - interval '90 days';
  get diagnostics rec = row_count;

  -- b) aprovadas há mais de 6 meses cuja pessoa não é mais membro de nenhuma turma
  delete from public.solicitacoes s
   where s.status = 'aprovado'
     and s.decidido_em < now() - interval '6 months'
     and not exists (select 1 from public.membros m where m.user_id = s.user_id);
  get diagnostics apr = row_count;

  -- c) zera dados de contato das já decididas há mais de 90 dias
  update public.solicitacoes
     set matricula = null, telefone = null, mensagem = null
   where status <> 'pendente'
     and decidido_em < now() - interval '90 days'
     and (matricula is not null or telefone is not null or mensagem is not null);
  get diagnostics zer = row_count;

  -- c2) tira matrícula, telefone e mensagem guardados no cadastro da conta (auth.users)
  --     de quem teve a solicitação decidida há mais de 90 dias
  update auth.users u
     set raw_user_meta_data = u.raw_user_meta_data - array['matricula', 'telefone', 'mensagem']
   where u.raw_user_meta_data ?| array['matricula', 'telefone', 'mensagem']
     and exists (select 1 from public.solicitacoes s
                  where s.user_id = u.id and s.status <> 'pendente'
                    and s.decidido_em < now() - interval '90 days')
     and not exists (select 1 from public.solicitacoes s
                      where s.user_id = u.id and s.status = 'pendente');
  get diagnostics met = row_count;

  -- d) histórico antigo (perfis/solicitações, mais de 12 meses): tira os campos pessoais
  update public.historico
     set antes  = antes  - campos,
         depois = depois - campos
   where tabela in ('perfis', 'solicitacoes')
     and em < now() - interval '12 months'
     and (antes ?| campos or depois ?| campos);
  get diagnostics his = row_count;

  -- e) linhas de histórico geradas por esta própria limpeza (a-c): sem campos pessoais
  update public.historico
     set antes  = antes  - campos,
         depois = depois - campos
   where lote = v_lote;

  insert into public.registro_lgpd (quem, acao, detalhe)
  values (auth.uid(), 'limpeza_vencidos', jsonb_build_object(
    'recusadas_apagadas', rec, 'aprovadas_apagadas', apr,
    'solicitacoes_zeradas', zer, 'cadastros_limpos', met, 'historico_limpo', his));

  return jsonb_build_object('recusadas_apagadas', rec, 'aprovadas_apagadas', apr,
                            'solicitacoes_zeradas', zer, 'cadastros_limpos', met,
                            'historico_limpo', his);
end $$;

-- Agendamento (OPCIONAL: o dono decide). Todo dia às 03:30 UTC. Descomente para ligar:
--   select cron.schedule('centraldesk-lgpd', '30 3 * * *',
--                        'select public.limpar_dados_pessoais_vencidos()');
-- Desligar: select cron.unschedule('centraldesk-lgpd');
-- (pg_cron já deve estar ativo por causa da migração 05)


-- ---------- 4. Apagar os dados de uma pessoa (art. 18, VI) ----------
-- Só master. Apaga membros, solicitações e perfil; anonimiza o histórico; registra no livro.
-- NÃO apaga auth.users (ver PASSO MANUAL no cabeçalho).
-- Recusa: o próprio master que executa e qualquer conta master (evita ficar sem administrador).
-- p_motivo: texto curto e opcional (ex.: "pedido do titular em 12/03"); NÃO escreva dado pessoal.
-- Desfazer: drop function if exists public.master_apagar_titular(uuid, text);
create or replace function public.master_apagar_titular(p_user_id uuid, p_motivo text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  campos constant text[] := array['email', 'telefone', 'matricula', 'nome', 'mensagem'];
  v_lote uuid := gen_random_uuid();
  v_texto text := p_user_id::text;
  n_mem int; n_sol int; n_per int; n_his int; n_act int;
  res jsonb;
begin
  if not public.is_master() then
    raise exception 'Apenas o master pode apagar dados de uma pessoa.';
  end if;
  if p_user_id is null then
    raise exception 'Informe o código (uuid) da pessoa.';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'Não é possível apagar os próprios dados por aqui.';
  end if;
  if exists (select 1 from public.perfis where id = p_user_id and is_master) then
    raise exception 'Esta conta é master. Tire o master dela antes de apagar.';
  end if;

  perform set_config('centraldesk.lote', v_lote::text, true);
  perform set_config('centraldesk.operacao', 'lgpd_exclusao', true);

  delete from public.membros      where user_id = p_user_id;  get diagnostics n_mem = row_count;
  delete from public.solicitacoes where user_id = p_user_id;  get diagnostics n_sol = row_count;
  delete from public.perfis       where id      = p_user_id;  get diagnostics n_per = row_count;

  -- histórico sobre a pessoa (inclui as linhas que os gatilhos acabaram de criar):
  -- tira campos pessoais e o código dela; perfis também perdem o "id" (que é o código)
  update public.historico
     set antes  = case when tabela = 'perfis'
                       then antes  - campos - 'user_id' - 'id'
                       else antes  - campos - 'user_id' end,
         depois = case when tabela = 'perfis'
                       then depois - campos - 'user_id' - 'id'
                       else depois - campos - 'user_id' end,
         linha_id = null
   where lote = v_lote
      or (tabela in ('membros', 'solicitacoes')
          and (antes->>'user_id' = v_texto or depois->>'user_id' = v_texto))
      or (tabela = 'perfis'
          and (antes->>'id' = v_texto or depois->>'id' = v_texto));
  get diagnostics n_his = row_count;

  -- histórico de edições que a pessoa fez (ex.: representante): tira o autor
  update public.historico set user_id = null where user_id = p_user_id;
  get diagnostics n_act = row_count;

  res := jsonb_build_object(
    'membros_apagados', n_mem, 'solicitacoes_apagadas', n_sol, 'perfis_apagados', n_per,
    'historico_anonimizado', n_his, 'edicoes_sem_autor', n_act,
    'proximo_passo', 'Apague a conta em Authentication > Users no painel do Supabase.');

  insert into public.registro_lgpd (quem, titular_id, acao, detalhe)
  values (auth.uid(), p_user_id, 'apagar_titular',
          res || jsonb_build_object('motivo', left(nullif(trim(p_motivo), ''), 200)));

  return res;
end $$;


-- ---------- 5. Exportar os dados de uma pessoa (art. 18, II e V) ----------
-- Só master. Devolve um JSON com tudo que o banco tem sobre a pessoa. Entregue ao titular
-- por canal seguro (não por grupo de WhatsApp). Registra no livro. Histórico limitado às
-- 1000 entradas mais recentes.
-- Desfazer: drop function if exists public.master_exportar_titular(uuid);
create or replace function public.master_exportar_titular(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_texto text := p_user_id::text;
  res jsonb;
begin
  if not public.is_master() then
    raise exception 'Apenas o master pode exportar dados de uma pessoa.';
  end if;
  if p_user_id is null then
    raise exception 'Informe o código (uuid) da pessoa.';
  end if;

  select jsonb_build_object(
    'gerado_em', now(),
    'titular_id', p_user_id,
    'conta', (select jsonb_build_object('criada_em', u.created_at,
                                        'email_confirmado_em', u.email_confirmed_at,
                                        'ultimo_login', u.last_sign_in_at,
                                        'dados_do_cadastro', u.raw_user_meta_data)
                from auth.users u where u.id = p_user_id),
    'perfil', (select to_jsonb(p) from public.perfis p where p.id = p_user_id),
    'solicitacoes', coalesce((select jsonb_agg(to_jsonb(s) order by s.criado_em)
                                from public.solicitacoes s where s.user_id = p_user_id), '[]'),
    'membros', coalesce((select jsonb_agg(jsonb_build_object(
                           'turma_id', m.turma_id, 'turma', t.nome, 'semestre', t.semestre,
                           'papel', m.papel))
                           from public.membros m
                           left join public.turmas t on t.id = m.turma_id
                          where m.user_id = p_user_id), '[]'),
    'historico', coalesce((select jsonb_agg(to_jsonb(h) order by h.em desc) from (
                    select id, em, tabela, acao, turma_id, user_id, antes, depois
                      from public.historico
                     where user_id = p_user_id
                        or (tabela in ('membros', 'solicitacoes')
                            and (antes->>'user_id' = v_texto or depois->>'user_id' = v_texto))
                        or (tabela = 'perfis'
                            and (antes->>'id' = v_texto or depois->>'id' = v_texto))
                     order by em desc limit 1000) h), '[]')
  ) into res;

  insert into public.registro_lgpd (quem, titular_id, acao, detalhe)
  values (auth.uid(), p_user_id, 'exportar_titular', jsonb_build_object(
    'tinha_perfil', res->'perfil' is not null and res->'perfil' <> 'null'::jsonb,
    'solicitacoes', jsonb_array_length(res->'solicitacoes'),
    'membros', jsonb_array_length(res->'membros'),
    'historico', jsonb_array_length(res->'historico')));

  return res;
end $$;


-- ---------- 6. Permissões das funções ----------
-- Ninguém anônimo chama; logado chama, e cada função confere se é master.
revoke execute on function public.limpar_dados_pessoais_vencidos()        from public, anon;
revoke execute on function public.master_apagar_titular(uuid, text)       from public, anon;
revoke execute on function public.master_exportar_titular(uuid)           from public, anon;
grant  execute on function public.limpar_dados_pessoais_vencidos()        to authenticated;
grant  execute on function public.master_apagar_titular(uuid, text)       to authenticated;
grant  execute on function public.master_exportar_titular(uuid)           to authenticated;


-- =====================================================
-- COMO TESTAR (rode depois; uma consulta por vez; tudo comentado)
-- =====================================================
-- 1) anon sem acesso (as quatro linhas devem vir com anon = false):
--   select t, has_table_privilege('anon', t, 'select') as anon
--   from unnest(array['public.solicitacoes','public.perfis','public.membros',
--                     'public.historico']) t;
--
-- 2) EXECUTE: anon = false, logado = true nas três funções:
--   select p, has_function_privilege('anon', p, 'execute') as anon,
--             has_function_privilege('authenticated', p, 'execute') as logado
--   from unnest(array['public.limpar_dados_pessoais_vencidos()',
--                     'public.master_apagar_titular(uuid,text)',
--                     'public.master_exportar_titular(uuid)']) p;
--
-- 3) O que a limpeza APAGARIA (só conta, não altera nada):
--   select
--     (select count(*) from public.solicitacoes
--       where status = 'recusado' and decidido_em < now() - interval '90 days') as recusadas,
--     (select count(*) from public.solicitacoes s
--       where s.status = 'aprovado' and s.decidido_em < now() - interval '6 months'
--         and not exists (select 1 from public.membros m where m.user_id = s.user_id)) as aprovadas,
--     (select count(*) from public.solicitacoes
--       where status <> 'pendente' and decidido_em < now() - interval '90 days'
--         and (matricula is not null or telefone is not null or mensagem is not null)) as a_zerar,
--     (select count(*) from public.historico
--       where tabela in ('perfis','solicitacoes') and em < now() - interval '12 months'
--         and (antes ?| array['email','telefone','matricula','nome','mensagem']
--           or depois ?| array['email','telefone','matricula','nome','mensagem'])) as historico;
--
-- 4) Rodar a limpeza (logado como master no site, ou no SQL Editor):
--   select public.limpar_dados_pessoais_vencidos();
--
-- 5) Exportar uma pessoa (troque pelo código; veja em Authentication > Users):
--   select public.master_exportar_titular('00000000-0000-0000-0000-000000000000');
--
-- 6) Apagar uma pessoa DE TESTE (NÃO use em pessoa real sem pedido e sem backup):
--   select public.master_apagar_titular('00000000-0000-0000-0000-000000000000', 'teste');
--   -- depois, sem resíduo (as três contagens devem ser 0):
--   select (select count(*) from public.perfis       where id      = '00000000-0000-0000-0000-000000000000'),
--          (select count(*) from public.solicitacoes where user_id = '00000000-0000-0000-0000-000000000000'),
--          (select count(*) from public.membros      where user_id = '00000000-0000-0000-0000-000000000000');
--   -- e o histórico não pode mais citar o e-mail da pessoa:
--   select count(*) from public.historico where antes::text ilike '%EMAIL_DA_PESSOA%'
--                                           or depois::text ilike '%EMAIL_DA_PESSOA%';
--
-- 7) Livro de operações (só master lê):
--   select quando, acao, titular_id, detalhe from public.registro_lgpd order by quando desc;
--
-- 8) Como não-master (aluno logado), as três funções devem dar "Apenas o master ..." e
--    select * from public.registro_lgpd deve voltar vazio.


-- =====================================================
-- Rollback completo (comentado). Rode na ordem.
-- =====================================================
-- select cron.unschedule('centraldesk-lgpd');   -- só se você tiver agendado
-- drop function if exists public.master_exportar_titular(uuid);
-- drop function if exists public.master_apagar_titular(uuid, text);
-- drop function if exists public.limpar_dados_pessoais_vencidos();
-- drop table if exists public.registro_lgpd;
-- -- o revoke do bloco 1 não precisa ser desfeito (anon nunca precisou destas tabelas).
-- -- Dados já apagados/anonimizados NÃO voltam: só o backup feito antes de rodar.

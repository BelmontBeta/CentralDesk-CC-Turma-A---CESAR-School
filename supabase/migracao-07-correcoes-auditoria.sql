-- =====================================================
-- Migração 07 — correções da auditoria de segurança
-- NÃO foi executada em nenhum banco. Rode no SQL Editor do Supabase, UMA vez, inteira,
-- DEPOIS da migracao-06 (recria funções da 02 e da 05 e policies do schema.sql e da 06).
-- Rodar de novo é seguro (drop ... if exists / create or replace / add column if not exists).
--
-- O que faz:
--   (ANTES de rodar: execute a pré-checagem, consulta 5 da verificação no fim; deve vir vazia.)
--   1. virar_semestre em lote deixa de usar modo_ferias (coluna que o representante escreve).
--      Nova coluna turmas.semestre_virado, só do master, guarda o semestre para o qual a turma
--      já foi virada neste ciclo. A limpeza do ciclo (limpar_dados) zera a marca.
--   2. Turma oculta (ativa = false): as tabelas filhas e turma_links_globais só são lidas por
--      quem vê a turma (turma ativa, ou quem edita a turma, master incluso).
--   3. decidir_solicitacao só aprova quem confirmou o e-mail (recusar continua livre).
--   4. Limites: CHECK de tamanho de texto (not valid: não quebra linhas antigas) e trigger que
--      limita linhas por turma em cada tabela de conteúdo (300). Master e funções de
--      restauração/limpeza (SECURITY DEFINER, SQL Editor, pg_cron) são isentos.
-- Cada bloco diz como desfazer; no fim há conferência e rollback completo (comentados).
-- =====================================================


-- ---------- 1. Virar semestre sem depender de modo_ferias ----------
-- Por quê: o representante escreve modo_ferias (policy turmas_editar + turmas_travar da 05).
-- Ligar antes do lote fazia a turma pular a virada; desligar depois fazia avançar duas vezes.
-- semestre_virado só muda pelo master (trigger abaixo) ou pelas funções internas.
-- Critério do lote: turma ativa cujo semestre ainda é diferente de semestre_virado.
-- Desfazer: ver rollback no fim.
alter table public.turmas add column if not exists semestre_virado text;

create or replace function public.turmas_travar_virado() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_master()
     and new.semestre_virado is distinct from old.semestre_virado then
    raise exception 'Apenas o master pode alterar este dado da turma.';
  end if;
  return new;
end $$;

drop trigger if exists trg_turmas_travar_virado on public.turmas;
create trigger trg_turmas_travar_virado
  before update of semestre_virado on public.turmas
  for each row execute function public.turmas_travar_virado();

revoke execute on function public.turmas_travar_virado() from public, anon, authenticated;

-- turmas que já estão em férias por uma virada anterior não avançam de novo no próximo clique.
-- ATENÇÃO: este UPDATE grava uma entrada de histórico por turma afetada (trigger auditar).
-- Com dados reais, confira o resultado com a consulta 1 da verificação.
update public.turmas set semestre_virado = semestre
 where modo_ferias and semestre_virado is null;

-- Se o master corrigir o semestre à mão no formulário da turma e ela já estava "virada"
-- (semestre_virado = semestre antigo), a marca acompanha o novo valor e o lote não vira de novo.
-- Não é security definer e não mexe na trava do representante (que não muda semestre).
-- virar_semestre grava os dois campos com o mesmo valor, então não é afetada.
create or replace function public.turmas_acompanhar_virado() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.semestre is distinct from old.semestre
     and old.semestre_virado is not distinct from old.semestre then
    new.semestre_virado := new.semestre;
  end if;
  return new;
end $$;

drop trigger if exists trg_turmas_acompanhar_virado on public.turmas;
create trigger trg_turmas_acompanhar_virado
  before update of semestre on public.turmas
  for each row execute function public.turmas_acompanhar_virado();

revoke execute on function public.turmas_acompanhar_virado() from public, anon, authenticated;

-- virar_semestre: mesma assinatura da 05 (create or replace mantém as permissões)
create or replace function public.virar_semestre(t uuid default null, novo text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; n int := 0; alvo text;
begin
  if not public.is_master() then
    raise exception 'Apenas o master pode virar o semestre.';
  end if;
  if novo is not null and novo !~ '^\d{4}\.[12]$' then
    raise exception 'Semestre inválido. Use o formato 2027.1.';
  end if;
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'virar_semestre', true);
  for r in
    select id, semestre from public.turmas
     where (t is null and ativa and semestre_virado is distinct from semestre) or id = t
  loop
    alvo := coalesce(novo, public.proximo_semestre(r.semestre));
    update public.turmas
       set semestre = alvo, semestre_virado = alvo, modo_ferias = true
     where id = r.id;
    n := n + 1;
  end loop;
  if n = 0 and t is not null then raise exception 'Turma não encontrada.'; end if;
  return jsonb_build_object('turmas', n);
end $$;

-- limpar_dados: igual à 05, e a limpeza também zera semestre_virado (começa o próximo ciclo)
create or replace function public.limpar_dados(t uuid, motivo text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare ag timestamptz; a int; p int; m int; d int;
begin
  -- trava a turma: evita corrida entre o job automático e o master cancelando/adiando
  select limpeza_agendada_em into ag from public.turmas where id = t for update;
  if not found then raise exception 'Turma não encontrada.'; end if;
  -- sem agendamento nunca apaga; na automática reconfirma o prazo depois do lock
  if ag is null or (motivo = 'automatica' and ag > now()) then
    return jsonb_build_object('ignorada', true);
  end if;

  perform public.snapshot_turma(t, motivo);   -- se o snapshot falhar, a limpeza é abortada
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'limpeza', true);
  delete from public.aulas       where turma_id = t; get diagnostics a = row_count;
  delete from public.avaliacoes  where turma_id = t; get diagnostics p = row_count;
  delete from public.monitorias  where turma_id = t; get diagnostics m = row_count;
  delete from public.disciplinas where turma_id = t; get diagnostics d = row_count;
  update public.turmas
     set limpeza_agendada_em = null, modo_ferias = false, semestre_virado = null
   where id = t;
  return jsonb_build_object('aulas', a, 'provas', p, 'monitorias', m, 'disciplinas', d);
end $$;


-- ---------- 2. Turma oculta não vaza pelas tabelas filhas ----------
-- Por quê: só turmas_ler filtrava ativa; as filhas tinham "using (true)".
-- Agora: turma ativa continua pública; turma inativa só para quem edita (master vê tudo).
-- Desfazer: recriar cada policy com "using (true)" (ver rollback no fim).
do $pol$
declare tabela text;
begin
  foreach tabela in array array['disciplinas','aulas','avaliacoes','monitorias','links'] loop
    execute format('drop policy if exists %I on public.%I', tabela || '_ler', tabela);
    execute format(
      'create policy %I on public.%I for select using (
         exists (select 1 from public.turmas t
                  where t.id = %I.turma_id and (t.ativa or public.pode_editar(t.id)))
       )', tabela || '_ler', tabela, tabela);
  end loop;
end $pol$;

drop policy if exists tlg_ler on public.turma_links_globais;
create policy tlg_ler on public.turma_links_globais for select using (
  exists (select 1 from public.turmas t
           where t.id = turma_links_globais.turma_id
             and (t.ativa or public.pode_editar(t.id)))
);


-- ---------- 3. Aprovar só com e-mail confirmado ----------
-- Por quê: novo_usuario copia o e-mail digitado no cadastro; sem confirmação ele não prova nada.
-- Recusar continua livre. Resto idêntico à versão da 02.
-- Desfazer: rode de novo o bloco "Aprovar / recusar" da migracao-02.
create or replace function public.decidir_solicitacao(
  sol uuid, aprovar boolean, papel_novo text default 'editor', turma_dest uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
declare s public.solicitacoes; t uuid;
begin
  if not public.is_master() then
    raise exception 'Apenas o master pode decidir solicitações';
  end if;
  select * into s from public.solicitacoes where id = sol for update;
  if not found then raise exception 'Solicitação não encontrada'; end if;

  if aprovar then
    if not exists (
      select 1 from auth.users u where u.id = s.user_id and u.email_confirmed_at is not null
    ) then
      raise exception 'Não dá para aprovar: o e-mail desta pessoa ainda não foi confirmado.';
    end if;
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


-- ---------- 4a. Limite de tamanho dos textos ----------
-- Folgados de propósito (textos curtos 200, endereços 2000). NOT VALID: não quebra linhas
-- antigas; vale para o que for gravado daqui para frente. Para validar as antigas, depois de
-- conferir a consulta 5 da verificação: alter table public.<tabela> validate constraint <nome>;
-- Desfazer: drop constraint if exists (ver rollback no fim).
alter table public.turmas drop constraint if exists turmas_tamanhos;
alter table public.turmas add constraint turmas_tamanhos check (
  char_length(nome) <= 200
  and char_length(semestre) <= 20
  and char_length(instituicao) <= 200
  and char_length(whatsapp_link) <= 2000
  and char_length(github_url) <= 2000
  and char_length(linkedin_url) <= 2000
) not valid;

alter table public.disciplinas drop constraint if exists disciplinas_tamanhos;
alter table public.disciplinas add constraint disciplinas_tamanhos check (
  char_length(nome) <= 200
  and char_length(classroom_url) <= 2000
  and char_length(course_id) <= 200
  and char_length(feed_url) <= 2000
) not valid;

alter table public.aulas drop constraint if exists aulas_tamanhos;
alter table public.aulas add constraint aulas_tamanhos check (
  char_length(sala) <= 200
) not valid;

alter table public.avaliacoes drop constraint if exists avaliacoes_tamanhos;
alter table public.avaliacoes add constraint avaliacoes_tamanhos check (
  char_length(tipo) <= 200
  and char_length(horario) <= 200
  and char_length(sala) <= 200
) not valid;

alter table public.monitorias drop constraint if exists monitorias_tamanhos;
alter table public.monitorias add constraint monitorias_tamanhos check (
  char_length(dia) <= 200
  and char_length(horario) <= 200
  and char_length(sala) <= 200
) not valid;

alter table public.links drop constraint if exists links_tamanhos;
alter table public.links add constraint links_tamanhos check (
  char_length(rotulo) <= 200
  and char_length(url) <= 2000
  and char_length(icone) <= 50
) not valid;


-- ---------- 4b. Limite de linhas por turma ----------
-- 300 linhas por tabela e por turma. Só vale para chamadas da API feitas por quem não é
-- master (current_user authenticated/anon). Ficam isentos: master, funções SECURITY DEFINER
-- (restaurar_backup, restaurar_turma, turmas_links_padrao), SQL Editor, service_role e pg_cron.
-- A função NÃO é security definer de propósito: é assim que current_user mostra quem chamou.
-- O lock por turma evita que dois inserts simultâneos furem o limite.
-- Desfazer: drop trigger trg_<tabela>_limite on public.<tabela>;
--           drop function if exists public.limite_linhas_turma();
create or replace function public.limite_linhas_turma() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare n int; maximo constant int := 300;
begin
  if current_user not in ('authenticated', 'anon') or public.is_master() then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtext(tg_table_name || new.turma_id::text));
  execute format('select count(*) from public.%I where turma_id = $1', tg_table_name)
    into n using new.turma_id;
  if n >= maximo then
    raise exception 'Esta turma atingiu o limite de % itens em "%". Apague algum antes de adicionar.',
      maximo, tg_table_name;
  end if;
  return new;
end $$;

revoke execute on function public.limite_linhas_turma() from public, anon, authenticated;

drop trigger if exists trg_disciplinas_limite on public.disciplinas;
drop trigger if exists trg_aulas_limite       on public.aulas;
drop trigger if exists trg_avaliacoes_limite  on public.avaliacoes;
drop trigger if exists trg_monitorias_limite  on public.monitorias;
drop trigger if exists trg_links_limite       on public.links;
create trigger trg_disciplinas_limite before insert on public.disciplinas
  for each row execute function public.limite_linhas_turma();
create trigger trg_aulas_limite before insert on public.aulas
  for each row execute function public.limite_linhas_turma();
create trigger trg_avaliacoes_limite before insert on public.avaliacoes
  for each row execute function public.limite_linhas_turma();
create trigger trg_monitorias_limite before insert on public.monitorias
  for each row execute function public.limite_linhas_turma();
create trigger trg_links_limite before insert on public.links
  for each row execute function public.limite_linhas_turma();


-- =====================================================
-- Verificação (rode depois; cole uma consulta por vez). Tudo comentado.
-- =====================================================
-- 1) Turmas e a marca da virada (em férias por virada anterior = semestre_virado igual ao semestre):
--   select slug, semestre, semestre_virado, modo_ferias from public.turmas order by slug;
--
-- 2) Policies de leitura novas (a coluna qual deve citar "turmas" e "ativa"):
--   select tablename, policyname, qual from pg_policies
--   where policyname in ('disciplinas_ler','aulas_ler','avaliacoes_ler','monitorias_ler',
--                        'links_ler','tlg_ler') order by 1;
--
-- 3) Triggers criados (deve listar 5 de limite + 1 de trava):
--   select tgname, tgrelid::regclass from pg_trigger
--   where tgname like 'trg\_%\_limite' or tgname = 'trg_turmas_travar_virado';
--
-- 4) Constraints de tamanho (convalidated = false é o esperado, são NOT VALID):
--   select conrelid::regclass, conname, convalidated from pg_constraint
--   where conname like '%\_tamanhos' order by 1;
--
-- 5) PRÉ-CHECAGEM: rode esta consulta ANTES de rodar a 07; ela deve voltar VAZIA.
--    Os CHECKs são NOT VALID (não barram linhas antigas na criação), mas um UPDATE em uma
--    linha antiga que passe do limite é recusado. Se voltar algo, encurte esses textos antes.
--   select 'turmas' as tabela, id::text from public.turmas
--    where char_length(nome) > 200 or char_length(semestre) > 20
--       or char_length(instituicao) > 200 or char_length(whatsapp_link) > 2000
--       or char_length(github_url) > 2000 or char_length(linkedin_url) > 2000
--   union all select 'disciplinas', id::text from public.disciplinas
--    where char_length(nome) > 200 or char_length(classroom_url) > 2000
--       or char_length(course_id) > 200 or char_length(feed_url) > 2000
--   union all select 'aulas', id::text from public.aulas
--    where char_length(sala) > 200
--   union all select 'avaliacoes', id::text from public.avaliacoes
--    where char_length(tipo) > 200 or char_length(horario) > 200 or char_length(sala) > 200
--   union all select 'monitorias', id::text from public.monitorias
--    where char_length(dia) > 200 or char_length(horario) > 200 or char_length(sala) > 200
--   union all select 'links', id::text from public.links
--    where char_length(rotulo) > 200 or char_length(url) > 2000 or char_length(icone) > 50;
--
-- 6) Turmas que já passam de 300 linhas em alguma tabela (informativo; o limite só barra novos):
--   select turma_id, count(*) from public.links group by 1 having count(*) > 300;
--
-- 7) EXECUTE: anon = false em tudo; logado = true só nas RPCs do painel.
--   select p, has_function_privilege('anon', p, 'execute') as anon,
--             has_function_privilege('authenticated', p, 'execute') as logado
--   from unnest(array['public.virar_semestre(uuid,text)',
--                     'public.decidir_solicitacao(uuid,boolean,text,uuid)',
--                     'public.limpar_dados(uuid,text)',
--                     'public.limite_linhas_turma()',
--                     'public.turmas_travar_virado()']) p;
--
-- 8) Testes pelo site: (a) como anon, GET /rest/v1/aulas de uma turma com ativa=false deve
--    voltar []; (b) representante ligando modo férias não muda o que "Virar semestre das turmas
--    ativas" lista; (c) aprovar pedido de e-mail não confirmado mostra a mensagem em português.


-- =====================================================
-- Rollback completo (comentado). Rode na ordem.
-- =====================================================
-- drop trigger if exists trg_disciplinas_limite on public.disciplinas;
-- drop trigger if exists trg_aulas_limite       on public.aulas;
-- drop trigger if exists trg_avaliacoes_limite  on public.avaliacoes;
-- drop trigger if exists trg_monitorias_limite  on public.monitorias;
-- drop trigger if exists trg_links_limite       on public.links;
-- drop function if exists public.limite_linhas_turma();
-- alter table public.turmas      drop constraint if exists turmas_tamanhos;
-- alter table public.disciplinas drop constraint if exists disciplinas_tamanhos;
-- alter table public.aulas       drop constraint if exists aulas_tamanhos;
-- alter table public.avaliacoes  drop constraint if exists avaliacoes_tamanhos;
-- alter table public.monitorias  drop constraint if exists monitorias_tamanhos;
-- alter table public.links       drop constraint if exists links_tamanhos;
-- -- decidir_solicitacao: rode de novo o bloco "Aprovar / recusar" da migracao-02.
-- -- policies de leitura: voltam a ser públicas (using (true)):
-- do $rb$
-- declare tabela text;
-- begin
--   foreach tabela in array array['disciplinas','aulas','avaliacoes','monitorias','links'] loop
--     execute format('drop policy if exists %I on public.%I', tabela || '_ler', tabela);
--     execute format('create policy %I on public.%I for select using (true)',
--                    tabela || '_ler', tabela);
--   end loop;
-- end $rb$;
-- drop policy if exists tlg_ler on public.turma_links_globais;
-- create policy tlg_ler on public.turma_links_globais for select using (true);
-- -- virar_semestre e limpar_dados: rode de novo os blocos 5 e 7 da migracao-05
-- -- (o virar_semestre da 05 volta a usar modo_ferias).
-- drop trigger if exists trg_turmas_acompanhar_virado on public.turmas;
-- drop function if exists public.turmas_acompanhar_virado();
-- drop trigger if exists trg_turmas_travar_virado on public.turmas;
-- drop function if exists public.turmas_travar_virado();
-- alter table public.turmas drop column if exists semestre_virado;

-- =====================================================
-- Migração 06 — links padrão por turma e links globais (PDFs)
-- NÃO foi executada em nenhum banco. Rode no SQL Editor do Supabase,
-- DEPOIS da migracao-05 (usa auditar() e historico.lote/operacao, criados na 04, e
-- snapshot_turma(), da 05). Rode UMA vez, inteira. Rodar de novo é seguro: o backfill só
-- cria os 2 PDFs se links_globais estiver VAZIA (não ressuscita globais editados ou excluídos).
-- Se a 05 for rodada de novo depois desta, rode só o bloco 9 (snapshot_turma) desta migração,
-- não a 06 inteira (a 05 recria snapshot_turma() sem o campo dos links globais).
--
-- O que faz:
--   * links_globais: atalhos que valem para TODAS as turmas (os 2 PDFs). Só o master altera.
--   * turma_links_globais: liga cada turma a cada global e guarda a ORDEM daquela turma.
--     Representante só consegue mudar a coluna "ordem" da própria turma.
--   * Turma nova já nasce com os 4 links padrão e com todos os globais.
--   * Global novo é ligado a todas as turmas automaticamente.
--   * Backfill: cria os 2 PDFs globais, liga às turmas existentes e remove os links locais
--     duplicados, mantendo a posição que tinham. Turmas antigas NÃO ganham os 4 padrão.
--   * RPC reordenar_links(turma, itens): reordena locais e globais de uma vez (atômica).
--   * github_url e linkedin_url da turma passam a ser só do master (bloco 12).
-- Modelo de permissões segue a 04: representante e master editam a turma; anon só lê.
-- Cada bloco diz como desfazer; no fim há conferência e rollback completo (comentados).
-- =====================================================


-- ---------- 1. Tabela de links globais ----------
-- Só o master escreve. Leitura pública (o site mostra os globais para todo mundo).
-- Desfazer: drop table if exists public.links_globais cascade;
create table if not exists public.links_globais (
  id        uuid primary key default gen_random_uuid(),
  rotulo    text not null,
  url       text not null,
  icone     text,
  tipo      text not null default 'pdf' check (tipo in ('link','pdf')),
  criado_em timestamptz not null default now()
);

-- mesmas regras da 04: https, ou caminho assets/pdfs/ quando for PDF do próprio site
alter table public.links_globais drop constraint if exists links_globais_url_http;
alter table public.links_globais add constraint links_globais_url_http check (
  url ~* '^https?://\S+$'
  or (tipo = 'pdf' and url ~ '^assets/pdfs/[^\s:]+$' and url !~ '\.\.')
);

alter table public.links_globais drop constraint if exists links_globais_textos;
alter table public.links_globais add constraint links_globais_textos check (
  char_length(trim(rotulo)) between 1 and 120
  and (icone is null or char_length(icone) <= 16)
);

-- não permite dois globais com o mesmo endereço
create unique index if not exists links_globais_url_uq on public.links_globais (lower(url));


-- ---------- 2. Vínculo turma x link global (guarda a ordem de cada turma) ----------
-- Insert/delete só pelos triggers e funções abaixo (security definer).
-- Desfazer: drop table if exists public.turma_links_globais;
create table if not exists public.turma_links_globais (
  turma_id        uuid not null references public.turmas(id)         on delete cascade,
  link_global_id  uuid not null references public.links_globais(id)   on delete cascade,
  ordem           int  not null default 0,
  primary key (turma_id, link_global_id)
);
create index if not exists turma_links_globais_global_idx
  on public.turma_links_globais (link_global_id);


-- ---------- 3. RLS e permissões das duas tabelas ----------
-- O Supabase dá todos os privilégios a anon/authenticated em tabela nova: por isso o
-- revoke all primeiro e só depois os grants mínimos (mesmo padrão da 05).
-- Desfazer: drop policy ... (ver rollback no fim).
alter table public.links_globais       enable row level security;
alter table public.turma_links_globais enable row level security;

-- links_globais: leitura pública; escrita só do master
drop policy if exists links_globais_ler on public.links_globais;
drop policy if exists links_globais_ins on public.links_globais;
drop policy if exists links_globais_upd on public.links_globais;
drop policy if exists links_globais_del on public.links_globais;
create policy links_globais_ler on public.links_globais for select using (true);
create policy links_globais_ins on public.links_globais for insert
  with check (public.is_master());
create policy links_globais_upd on public.links_globais for update
  using (public.is_master()) with check (public.is_master());
create policy links_globais_del on public.links_globais for delete
  using (public.is_master());

-- turma_links_globais: leitura pública; update só de quem edita a turma (e só a coluna ordem)
-- Não há policy de insert/delete: ninguém grava direto pela API.
drop policy if exists tlg_ler on public.turma_links_globais;
drop policy if exists tlg_upd on public.turma_links_globais;
create policy tlg_ler on public.turma_links_globais for select using (true);
create policy tlg_upd on public.turma_links_globais for update
  using (public.pode_editar(turma_id)) with check (public.pode_editar(turma_id));

revoke all on public.links_globais       from anon, authenticated;
revoke all on public.turma_links_globais from anon, authenticated;
grant select on public.links_globais       to anon, authenticated;
grant insert, update, delete on public.links_globais to authenticated;   -- a policy limita ao master
grant select on public.turma_links_globais to anon, authenticated;
grant update (ordem) on public.turma_links_globais to authenticated;     -- só a coluna ordem


-- ---------- 4. Histórico (auditoria) ----------
-- links_globais usa o auditar() da 04 (turma_id nulo: só o master lê, pela historico_ler).
-- turma_links_globais NÃO é auditada linha a linha (evita ruído); a reordenação grava uma
-- entrada "links_ordem / REORDENAR" pela função do bloco 7.
-- Desfazer: drop trigger if exists aud_links_globais on public.links_globais;
drop trigger if exists aud_links_globais on public.links_globais;
create trigger aud_links_globais
  after insert or update or delete on public.links_globais
  for each row execute function public.auditar();


-- ---------- 5. Turma nova nasce com os 4 links padrão + todos os globais ----------
-- Só vale para turmas criadas daqui para frente.
-- Desfazer: drop trigger if exists trg_turmas_links_padrao on public.turmas;
--           drop function if exists public.turmas_links_padrao();
create or replace function public.turmas_links_padrao() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_lote text := current_setting('centraldesk.lote', true);
  v_op   text := current_setting('centraldesk.operacao', true);
begin
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'links_padrao', true);

  insert into public.links (turma_id, rotulo, url, icone, tipo, ordem) values
    (new.id, 'Portal do Aluno (Lyceum)',
      'https://cesar.lyceum.com.br/AOnline3/#/home/avisos', '🎓', 'link', 0),
    (new.id, 'Eden AI',
      'https://www.edenai.com.br/home-student', '🤖', 'link', 1),
    (new.id, 'Comunidade CESAR School',
      'https://a.cesar.school/ConviteCC', '🏫', 'link', 2),
    (new.id, 'Portal de Carreiras - Workalove',
      'https://workability.worka.love/#/', '🔥', 'link', 3);

  -- globais existentes entram depois dos 4 padrão, na ordem de criação
  insert into public.turma_links_globais (turma_id, link_global_id, ordem)
  select new.id, g.id, 3 + row_number() over (order by g.criado_em, g.id)
  from public.links_globais g;

  perform set_config('centraldesk.lote', coalesce(v_lote, ''), true);
  perform set_config('centraldesk.operacao', coalesce(v_op, ''), true);
  return new;
end $$;

drop trigger if exists trg_turmas_links_padrao on public.turmas;
create trigger trg_turmas_links_padrao
  after insert on public.turmas
  for each row execute function public.turmas_links_padrao();


-- ---------- 6. Global novo é ligado a TODAS as turmas ----------
-- Entra no fim da lista de cada turma (último + 1, olhando locais e globais).
-- Desfazer: drop trigger if exists trg_links_globais_vincular on public.links_globais;
--           drop function if exists public.links_globais_vincular();
create or replace function public.links_globais_vincular() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_lote text := current_setting('centraldesk.lote', true);
  v_op   text := current_setting('centraldesk.operacao', true);
begin
  insert into public.turma_links_globais (turma_id, link_global_id, ordem)
  select t.id, new.id,
         1 + greatest(
           coalesce((select max(l.ordem) from public.links l where l.turma_id = t.id), -1),
           coalesce((select max(x.ordem) from public.turma_links_globais x
                      where x.turma_id = t.id), -1))
  from public.turmas t
  on conflict (turma_id, link_global_id) do nothing;

  -- absorve links locais iguais (mesmo rótulo + endereço): o global assume a menor ordem
  -- do local e o local duplicado é apagado (fica no histórico da turma, operacao 'links_globais').
  -- Roda como dono, então o trigger de duplicidade (bloco 7) não atrapalha o delete.
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'links_globais', true);

  update public.turma_links_globais tg
  set ordem = d.ordem
  from (
    select l.turma_id, min(l.ordem) as ordem
    from public.links l
    where lower(trim(l.rotulo)) = lower(trim(new.rotulo))
      and lower(trim(l.url))    = lower(trim(new.url))
    group by l.turma_id
  ) d
  where tg.link_global_id = new.id
    and tg.turma_id = d.turma_id
    and tg.ordem is distinct from d.ordem;

  delete from public.links l
  where lower(trim(l.rotulo)) = lower(trim(new.rotulo))
    and lower(trim(l.url))    = lower(trim(new.url));

  perform set_config('centraldesk.lote', coalesce(v_lote, ''), true);
  perform set_config('centraldesk.operacao', coalesce(v_op, ''), true);
  return new;
end $$;

drop trigger if exists trg_links_globais_vincular on public.links_globais;
create trigger trg_links_globais_vincular
  after insert on public.links_globais
  for each row execute function public.links_globais_vincular();


-- ---------- 7. Link local não duplica um global ----------
-- Protege restaurar_backup() e o desfazer do histórico: um backup ANTIGO ainda traz o PDF como
-- link local; sem isto ele voltaria duplicado ao lado do global.
--   * INSERT ou UPDATE direto da API (representante): erro com mensagem clara;
--   * chamada por função interna/SQL Editor (restaurar backup, desfazer): no INSERT a linha é
--     pulada em silêncio e o resto continua; no UPDATE segue normalmente.
-- NÃO é security definer de propósito: precisa enxergar current_user (mesmo truque da 05).
-- Desfazer: drop trigger if exists trg_links_sem_duplicar_global on public.links;
--           drop function if exists public.links_sem_duplicar_global();
create or replace function public.links_sem_duplicar_global() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  -- no UPDATE, só confere se rótulo ou endereço realmente mudaram
  if tg_op = 'UPDATE' and new.rotulo is not distinct from old.rotulo
     and new.url is not distinct from old.url then
    return new;
  end if;
  if exists (
    select 1 from public.links_globais g
    where lower(trim(g.rotulo)) = lower(trim(new.rotulo))
      and lower(trim(g.url))    = lower(trim(new.url))
  ) then
    if current_user in ('authenticated', 'anon') then
      raise exception 'Este atalho já existe para todas as turmas (é um link global).';
    end if;
    if tg_op = 'INSERT' then
      return null;   -- chamada interna: pula a linha duplicada
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_links_sem_duplicar_global on public.links;
create trigger trg_links_sem_duplicar_global
  before insert or update of rotulo, url on public.links
  for each row execute function public.links_sem_duplicar_global();


-- ---------- 8. Reordenar os atalhos (RPC) ----------
-- itens = [{"origem":"local"|"global","id":"<uuid>"}, ...] na ordem final.
-- Exige pode_editar(t). Ignora ids de outra turma, repetidos ou inválidos. O que não vier na
-- lista fica no fim, mantendo a ordem atual. Grava 0..n-1 nas duas tabelas, numa transação só,
-- mexendo apenas nas linhas cuja ordem mudou. Devolve a lista final da turma.
-- Histórico: as linhas de links alteradas entram com operacao 'reordenar_links' (e podem ser
-- revertidas pelo restaurar_turma) + uma entrada "links_ordem / REORDENAR" com antes e depois.
-- LIMITE: a ordem dos GLOBAIS não é revertida pelo restaurar_turma (a entrada links_ordem é só
-- registro). Excluir um global não tem desfazer: o histórico guarda o DELETE só para o master,
-- que precisa recriar o global à mão. A coluna ordem não tem CHECK (aceitável; a RPC mantém 0..n-1).
-- Desfazer: drop function if exists public.reordenar_links(uuid, jsonb);
--           drop function if exists public._lista_links(uuid);

-- lista unificada da turma (uso interno)
create or replace function public._lista_links(t uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.ordem, x.origem, x.rotulo), '[]'::jsonb)
  from (
    select 'local'::text as origem, l.id, l.rotulo, l.url, l.icone, l.tipo, l.ordem
    from public.links l
    where l.turma_id = t
    union all
    select 'global'::text, g.id, g.rotulo, g.url, g.icone, g.tipo, tg.ordem
    from public.turma_links_globais tg
    join public.links_globais g on g.id = tg.link_global_id
    where tg.turma_id = t
  ) x
$$;

create or replace function public.reordenar_links(t uuid, itens jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_lote   uuid := gen_random_uuid();
  v_antes  jsonb;
  v_depois jsonb;
  v_mudou  int;
begin
  if auth.uid() is null then raise exception 'Faça login para continuar.'; end if;
  if not exists (select 1 from public.turmas where id = t) then
    raise exception 'Turma não encontrada.';
  end if;
  if not public.pode_editar(t) then
    raise exception 'Você não pode alterar os atalhos desta turma.';
  end if;
  if jsonb_typeof(itens) is distinct from 'array' then
    raise exception 'Lista de atalhos inválida.';
  end if;
  if jsonb_array_length(itens) > 200 then
    raise exception 'Atalhos demais na lista.';
  end if;

  -- evita duas reordenações da mesma turma ao mesmo tempo
  perform pg_advisory_xact_lock(hashtext('links:' || t::text));

  v_antes := public._lista_links(t);
  perform set_config('centraldesk.lote', v_lote::text, true);
  perform set_config('centraldesk.operacao', 'reordenar_links', true);

  with entrada as (
    select x.e->>'origem' as origem,
           case when x.e->>'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                then (x.e->>'id')::uuid end as id,
           x.pos
    from jsonb_array_elements(itens) with ordinality as x(e, pos)
    where jsonb_typeof(x.e) = 'object'
  ),
  primeira as (
    select distinct on (origem, id) origem, id, pos
    from entrada
    where origem in ('local', 'global') and id is not null
    order by origem, id, pos
  ),
  atual as (
    select 'local'::text as origem, l.id, l.ordem
    from public.links l
    where l.turma_id = t
    union all
    select 'global'::text, tg.link_global_id, tg.ordem
    from public.turma_links_globais tg
    where tg.turma_id = t
  ),
  nova_ordem as (
    select a.origem, a.id,
           (row_number() over (order by (p.pos is null), p.pos, a.ordem, a.origem, a.id) - 1)::int
             as nova
    from atual a
    left join primeira p on p.origem = a.origem and p.id = a.id
  ),
  upd_local as (
    update public.links l set ordem = f.nova
    from nova_ordem f
    where f.origem = 'local' and f.id = l.id and l.turma_id = t
      and l.ordem is distinct from f.nova
    returning 1
  ),
  upd_global as (
    update public.turma_links_globais g set ordem = f.nova
    from nova_ordem f
    where f.origem = 'global' and f.id = g.link_global_id and g.turma_id = t
      and g.ordem is distinct from f.nova
    returning 1
  )
  select (select count(*) from upd_local) + (select count(*) from upd_global) into v_mudou;

  if v_mudou = 0 then
    return v_antes;
  end if;

  v_depois := public._lista_links(t);
  insert into public.historico (turma_id, tabela, acao, antes, depois, linha_id, lote, operacao)
  values (t, 'links_ordem', 'REORDENAR', v_antes, v_depois, t::text, v_lote, 'reordenar_links');
  return v_depois;
end $$;


-- ---------- 9. Backup do ciclo do semestre (snapshot_turma) ----------
-- A 05 não apaga links nem turma_links_globais na limpeza (só aulas, provas, monitorias e
-- disciplinas), então nada quebra. Aqui o snapshot ganha o campo "links_globais" (ordem dos
-- globais na turma) só como REGISTRO: restaurar_backup() ignora essa chave (não devolve a ordem
-- dos globais) e o formato continua versão 1.
-- Desfazer: rode de novo o bloco 4 da migracao-05 (snapshot_turma).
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
    'links_globais', coalesce((select jsonb_agg(to_jsonb(x)) from public.turma_links_globais x where x.turma_id = t), '[]'),
    'membros',     coalesce((select jsonb_agg(to_jsonb(x)) from public.membros     x where x.turma_id = t), '[]')
  ) into c;
  insert into public.backups_turma (turma_id, turma_slug, motivo, conteudo)
  values (t, (select slug from public.turmas where id = t), motivo, c) returning id into novo;
  return novo;
end $$;


-- ---------- 10. Permissões das funções ----------
-- O Supabase também dá EXECUTE a anon por padrão: por isso o revoke explícito.
-- Funções de trigger não precisam de EXECUTE para ninguém. A RPC só para usuário logado
-- (e ela mesma confere pode_editar). snapshot_turma continua interna, como na 05.
revoke execute on function public.turmas_links_padrao()                from public, anon, authenticated;
revoke execute on function public.links_globais_vincular()             from public, anon, authenticated;
revoke execute on function public.links_sem_duplicar_global()          from public, anon, authenticated;
revoke execute on function public._lista_links(uuid)                   from public, anon, authenticated;
revoke execute on function public.snapshot_turma(uuid, text)           from public, anon, authenticated;
revoke execute on function public.reordenar_links(uuid, jsonb)         from public, anon;
grant  execute on function public.reordenar_links(uuid, jsonb)         to authenticated;


-- ---------- 11. Backfill (idempotente) ----------
-- 1) cria os 2 PDFs globais SÓ se links_globais estiver vazia (assim, rodar de novo não
--    ressuscita nem duplica globais que o master editou ou excluiu). O trigger do bloco 6
--    liga cada global às turmas, herda a posição do link local equivalente e apaga o duplicado;
-- 2) repara vínculos que faltarem (rodar de novo não duplica).
-- Turmas existentes NÃO ganham os 4 links padrão. Tudo vai para o histórico
-- (operacao 'links_globais'; as remoções aparecem em cada turma e podem ser revertidas).
do $backfill$
declare
  v_lote text := current_setting('centraldesk.lote', true);
  v_op   text := current_setting('centraldesk.operacao', true);
begin
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'links_globais', true);

  -- globais: só na primeira vez (tabela vazia). clock_timestamp garante Manual -> Calendário
  if not exists (select 1 from public.links_globais) then
    insert into public.links_globais (rotulo, url, icone, tipo, criado_em)
    values ('Manual do Estudante', 'assets/pdfs/Manual-do-Estudante-2026.1.pdf',
            '📖', 'pdf', clock_timestamp());

    insert into public.links_globais (rotulo, url, icone, tipo, criado_em)
    values ('Calendário Acadêmico', 'assets/pdfs/Calendario-Academico-2026.2.pdf',
            '📅', 'pdf', clock_timestamp());
  end if;

  -- vínculos que faltarem, no fim da lista de cada turma
  insert into public.turma_links_globais (turma_id, link_global_id, ordem)
  select t.id, g.id,
         b.base + row_number() over (partition by t.id order by g.criado_em, g.id)
  from public.turmas t
  cross join public.links_globais g
  cross join lateral (
    select greatest(
      coalesce((select max(l.ordem) from public.links l where l.turma_id = t.id), -1),
      coalesce((select max(x.ordem) from public.turma_links_globais x
                 where x.turma_id = t.id), -1)) as base
  ) b
  where not exists (
    select 1 from public.turma_links_globais v
    where v.turma_id = t.id and v.link_global_id = g.id)
  on conflict (turma_id, link_global_id) do nothing;

  perform set_config('centraldesk.lote', coalesce(v_lote, ''), true);
  perform set_config('centraldesk.operacao', coalesce(v_op, ''), true);
end $backfill$;


-- =====================================================
-- Verificação (rode depois; cole uma consulta por vez). Tudo comentado.
-- =====================================================
-- 1) Contagens: "vinculos" deve ser igual a "esperado" (turmas x globais).
--   select (select count(*) from public.turmas)               as turmas,
--          (select count(*) from public.links_globais)        as globais,
--          (select count(*) from public.turma_links_globais)  as vinculos,
--          (select count(*) from public.turmas) * (select count(*) from public.links_globais) as esperado;
--
-- 2) Turma sem algum global (deve voltar vazio):
--   select t.slug, g.rotulo
--   from public.turmas t cross join public.links_globais g
--   where not exists (select 1 from public.turma_links_globais v
--                     where v.turma_id = t.id and v.link_global_id = g.id);
--
-- 3) Turmas sem os 4 links padrão (esperado para turmas ANTIGAS; turma nova não pode aparecer):
--   select t.slug, p.rotulo
--   from public.turmas t
--   cross join (values
--     ('Portal do Aluno (Lyceum)', 'https://cesar.lyceum.com.br/AOnline3/#/home/avisos'),
--     ('Eden AI', 'https://www.edenai.com.br/home-student'),
--     ('Comunidade CESAR School', 'https://a.cesar.school/ConviteCC'),
--     ('Portal de Carreiras - Workalove', 'https://workability.worka.love/#/')) p(rotulo, url)
--   where not exists (select 1 from public.links l where l.turma_id = t.id and l.url = p.url)
--   order by t.slug, p.rotulo;
--
-- 4) Links locais duplicando um global (deve voltar vazio):
--   select l.turma_id, l.id, l.rotulo, l.url
--   from public.links l join public.links_globais g
--     on lower(trim(l.rotulo)) = lower(trim(g.rotulo)) and lower(trim(l.url)) = lower(trim(g.url));
--
-- 5) PDFs locais que parecem globais mas não foram removidos (endereço ou rótulo diferente):
--   select l.turma_id, l.rotulo, l.url from public.links l
--   where l.tipo = 'pdf' or l.url ilike 'assets/pdfs/%';
--
-- 6) Globais duplicados por endereço (deve voltar vazio; o índice único já impede):
--   select lower(url), count(*) from public.links_globais group by 1 having count(*) > 1;
--
-- 7) Ordem repetida dentro da mesma turma (informativo; o site desempata por local, depois rótulo;
--    um "Salvar ordem" pelo painel normaliza para 0..n-1):
--   select turma_id, ordem, count(*) from (
--     select turma_id, ordem from public.links
--     union all select turma_id, ordem from public.turma_links_globais) x
--   group by turma_id, ordem having count(*) > 1 order by turma_id, ordem;
--
-- 8) Permissões: anon deve ter só SELECT; authenticated, SELECT (+ escrita em links_globais).
--   select table_name, grantee, privilege_type from information_schema.role_table_grants
--   where table_schema = 'public' and table_name in ('links_globais', 'turma_links_globais')
--     and grantee in ('anon', 'authenticated') order by 1, 2, 3;
--   select table_name, column_name, grantee, privilege_type from information_schema.column_privileges
--   where table_schema = 'public' and table_name = 'turma_links_globais'
--     and grantee in ('anon', 'authenticated') and privilege_type = 'UPDATE';   -- só "ordem"
--
-- 9) EXECUTE: anon = false em todas; authenticated = true só na reordenar_links.
--   select p, has_function_privilege('anon', p, 'execute') as anon,
--             has_function_privilege('authenticated', p, 'execute') as logado
--   from unnest(array['public.reordenar_links(uuid,jsonb)', 'public._lista_links(uuid)',
--                     'public.snapshot_turma(uuid,text)']) p;
--
-- 10) Políticas e triggers criados:
--   select tablename, policyname, cmd from pg_policies
--   where tablename in ('links_globais', 'turma_links_globais') order by 1, 2;
--   select tgname, tgrelid::regclass from pg_trigger
--   where tgname in ('trg_turmas_links_padrao', 'trg_links_globais_vincular',
--                    'trg_links_sem_duplicar_global', 'aud_links_globais');
--
-- 11) Teste da RPC (no SQL Editor auth.uid() é nulo e a função recusa; teste pelo painel logado).


-- =====================================================
-- Rollback completo (comentado). Rode na ordem. Devolve os PDFs como links locais.
-- =====================================================
-- drop trigger if exists trg_links_sem_duplicar_global on public.links;   -- antes de reinserir
-- insert into public.links (turma_id, rotulo, url, icone, tipo, ordem)
-- select tg.turma_id, g.rotulo, g.url, g.icone, g.tipo, tg.ordem
-- from public.turma_links_globais tg join public.links_globais g on g.id = tg.link_global_id
-- where not exists (select 1 from public.links l where l.turma_id = tg.turma_id
--                   and lower(trim(l.rotulo)) = lower(trim(g.rotulo))
--                   and lower(trim(l.url)) = lower(trim(g.url)));
-- drop trigger if exists trg_turmas_links_padrao    on public.turmas;
-- drop trigger if exists trg_links_globais_vincular on public.links_globais;
-- drop trigger if exists aud_links_globais          on public.links_globais;
-- drop function if exists public.reordenar_links(uuid, jsonb);
-- drop function if exists public._lista_links(uuid);
-- drop function if exists public.turmas_links_padrao();
-- drop function if exists public.links_globais_vincular();
-- drop function if exists public.links_sem_duplicar_global();
-- drop table if exists public.turma_links_globais;
-- drop table if exists public.links_globais;
-- -- snapshot_turma: rode de novo o bloco 4 da migracao-05 (tira o campo "links_globais").
-- -- Os 4 links padrão das turmas novas são links comuns e ficam (apague pelo painel se quiser).
-- -- Entradas "links_ordem" e "links_globais" do histórico ficam como registro.


-- =====================================================
-- 12. Redes da turma: github_url e linkedin_url só do master
-- =====================================================
-- Pedido do cliente: o rodapé usa links fixos no código e representante não grava nada nesses
-- campos. Trigger separado, sem mexer em turmas_travar() da 04/05.
-- auth.uid() nulo (SQL Editor, service_role, pg_cron) não é bloqueado.
-- Desfazer: drop trigger if exists trg_turmas_travar_redes on public.turmas;
--           drop function if exists public.turmas_travar_redes();
create or replace function public.turmas_travar_redes() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and not public.is_master() and (
       new.github_url   is distinct from old.github_url
    or new.linkedin_url is distinct from old.linkedin_url
  ) then
    raise exception 'Apenas o master pode alterar este dado da turma.';
  end if;
  return new;
end $$;

drop trigger if exists trg_turmas_travar_redes on public.turmas;
create trigger trg_turmas_travar_redes
  before update of github_url, linkedin_url on public.turmas
  for each row execute function public.turmas_travar_redes();

revoke execute on function public.turmas_travar_redes() from public, anon, authenticated;

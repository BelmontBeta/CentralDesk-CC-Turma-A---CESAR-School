-- =====================================================
-- >>> ATENÇÃO: rode esta migração UMA vez. Se precisar rodar de novo DEPOIS de ter rodado a 05,
-- >>> rode a 05 em seguida (a 04 não recria turmas_travar nem virar_semestre se a 05 já existe,
-- >>> mas o resto, como as políticas, é reaplicado).
-- =====================================================
-- Migração 04 — endurecimento, auditoria completa e rollback por turma
-- NÃO foi executada em nenhum banco. Rode no SQL Editor do Supabase,
-- DEPOIS de schema.sql, migracao-02 e migracao-03. Pode rodar inteira
-- (é idempotente) ou bloco a bloco. Cada bloco diz como desfazer.
--
-- Modelo de permissões (decisão do cliente):
--   * master: cria turmas, vira semestre, faz rollback, sem limite de turmas.
--   * representante: no máximo 2 por turma, mesmo poder entre eles
--     (papel 'admin' x 'editor' NÃO muda nada; a coluna fica só por compatibilidade).
--     Edita provas, grade, monitorias, links e disciplinas. Lê o histórico, sem rollback.
-- =====================================================


-- ---------- 1. Links só http(s) ----------
-- Por quê: impede salvar javascript:/data: em links que o site público renderiza.
-- NOT VALID: não quebra linhas antigas; vale para tudo que for gravado daqui para frente.
-- Para validar também as antigas (depois de corrigir as que falharem):
--   alter table public.links validate constraint links_url_http;
-- Desfazer:
--   alter table public.links  drop constraint if exists links_url_http;
--   alter table public.turmas drop constraint if exists turmas_urls_http;
--   alter table public.disciplinas drop constraint if exists disciplinas_url_http;
alter table public.links drop constraint if exists links_url_http;
-- PDFs do próprio site (tipo = 'pdf') podem usar caminho relativo, ex.: assets/pdfs/arquivo.pdf
alter table public.links add constraint links_url_http check (
  url ~* '^https?://\S+$' or (tipo = 'pdf' and url ~ '^assets/pdfs/[^\s:]+$')
) not valid;

alter table public.turmas drop constraint if exists turmas_urls_http;
alter table public.turmas add constraint turmas_urls_http check (
  (coalesce(whatsapp_link, '') = '' or whatsapp_link ~* '^https?://\S+$') and
  (coalesce(github_url,    '') = '' or github_url    ~* '^https?://\S+$') and
  (coalesce(linkedin_url,  '') = '' or linkedin_url  ~* '^https?://\S+$')
) not valid;

alter table public.disciplinas drop constraint if exists disciplinas_url_http;
alter table public.disciplinas add constraint disciplinas_url_http check (coalesce(classroom_url, '') = '' or classroom_url ~* '^https?://\S+$') not valid;


-- ---------- 2. Representante não mexe em campos sensíveis da turma ----------
-- Por quê: a policy turmas_editar deixa o editor alterar qualquer coluna. Aqui só o
-- master muda: ativa, slug, curso_id, ingresso, letra, semestre (atual), modo_ferias, logos.
-- Continuam livres para o representante: nome, whatsapp_link (github_url e linkedin_url
-- passaram a ser só do master pela migracao-06, bloco 12)
-- ([CONFIRMAR] com o cliente: o link do grupo de WhatsApp muda com frequência, por isso não travei).
-- Desfazer:  drop trigger if exists trg_turmas_travar on public.turmas;
--            drop function if exists public.turmas_travar();
do $mig$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'turmas' and column_name = 'limpeza_agendada_em') then
    raise notice 'Migração 05 já aplicada: esta função fica como está.';
  else
    execute $f$
create or replace function public.turmas_travar() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- auth.uid() nulo = SQL Editor / service_role / job interno: não bloqueia
  if auth.uid() is not null and not public.is_master() and (
       new.ativa       is distinct from old.ativa
    or new.slug        is distinct from old.slug
    or new.curso_id    is distinct from old.curso_id
    or new.ingresso    is distinct from old.ingresso
    or new.letra       is distinct from old.letra
    or new.semestre    is distinct from old.semestre
    or new.modo_ferias is distinct from old.modo_ferias
    or new.logo_dark   is distinct from old.logo_dark
    or new.logo_light  is distinct from old.logo_light
  ) then
    raise exception 'Apenas o master pode alterar este dado da turma.';
  end if;
  return new;
end $$;
    $f$;
  end if;
end $mig$;
drop trigger if exists trg_turmas_travar on public.turmas;
create trigger trg_turmas_travar before update on public.turmas for each row execute function public.turmas_travar();


-- ---------- 3. Integridade cruzada: disciplina da mesma turma ----------
-- Por quê: hoje dá para gravar uma prova da turma A apontando para disciplina da turma B.
-- Desfazer:  drop trigger trg_<tabela>_mesma_turma on public.<tabela>;  drop function public.mesma_turma_disciplina();
create or replace function public.mesma_turma_disciplina() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.disciplinas d where d.id = new.disciplina_id and d.turma_id = new.turma_id) then
    raise exception 'A disciplina escolhida não pertence a esta turma.';
  end if;
  return new;
end $$;
drop trigger if exists trg_aulas_mesma_turma      on public.aulas;
drop trigger if exists trg_avaliacoes_mesma_turma on public.avaliacoes;
drop trigger if exists trg_monitorias_mesma_turma on public.monitorias;
create trigger trg_aulas_mesma_turma      before insert or update on public.aulas      for each row execute function public.mesma_turma_disciplina();
create trigger trg_avaliacoes_mesma_turma before insert or update on public.avaliacoes for each row execute function public.mesma_turma_disciplina();
create trigger trg_monitorias_mesma_turma before insert or update on public.monitorias for each row execute function public.mesma_turma_disciplina();


-- ---------- 4. Máximo de 2 representantes por turma ----------
-- Por quê: decisão do cliente. O master (como membro) não conta e pode ser adicionado sempre.
-- O limite vale para QUALQUER caminho: se o master aprovar um 3º representante, dá erro por
-- desenho (remova um antes). A mensagem aparece como está no painel.
-- O lock por turma evita que dois inserts simultâneos furem o limite.
-- Desfazer:  drop trigger if exists trg_membros_limite on public.membros;
--            drop function if exists public.membros_limite();
create or replace function public.membros_limite() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  if coalesce((select is_master from public.perfis where id = new.user_id), false) then
    return new; -- master é isento
  end if;
  perform pg_advisory_xact_lock(hashtext(new.turma_id::text));
  select count(*) into n
  from public.membros m
  join public.perfis p on p.id = m.user_id
  where m.turma_id = new.turma_id
    and not p.is_master
    and m.user_id <> new.user_id;   -- não conta a própria linha (upsert/atualização)
  if n >= 2 then
    raise exception 'Esta turma já tem 2 representantes. Remova um antes de adicionar outro.';
  end if;
  return new;
end $$;
drop trigger if exists trg_membros_limite on public.membros;
create trigger trg_membros_limite before insert or update on public.membros for each row execute function public.membros_limite();


-- ---------- 5. Histórico completo: quem, quando, tabela, linha, operação, antes e depois ----------
-- O histórico antigo já guardava user_id, tabela, acao, antes, depois (jsonb), em, mas só para
-- 6 tabelas e sem o id da linha. Aqui: novas colunas + trigger também em membros, solicitacoes,
-- cursos e perfis.
--   linha_id : id da linha afetada (membros: 'turma_id:user_id')
--   lote     : agrupa tudo que uma mesma operação (desfazer, restaurar, virar semestre) mexeu
--   operacao : null (edição normal), 'desfazer', 'restaurar' ou 'virar_semestre'
-- Desfazer:
--   drop trigger if exists aud_membros on public.membros; (idem aud_solicitacoes, aud_cursos, aud_perfis)
--   alter table public.historico drop column if exists linha_id, drop column if exists lote, drop column if exists operacao;
--   e recriar public.auditar() como no schema.sql.
alter table public.historico add column if not exists linha_id text;
alter table public.historico add column if not exists lote uuid;
alter table public.historico add column if not exists operacao text;
alter table public.historico add column if not exists desfeito_em timestamptz;   -- preenchido quando a entrada é desfeita individualmente
create index if not exists historico_linha_idx on public.historico (tabela, linha_id, em desc);

create or replace function public.auditar() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare r jsonb; t uuid; lid text; lt uuid; op text;
begin
  r := to_jsonb(coalesce(new, old));
  t := case when tg_table_name = 'turmas' then (r->>'id')::uuid else nullif(r->>'turma_id', '')::uuid end;
  lid := coalesce(r->>'id', (r->>'turma_id') || ':' || (r->>'user_id'));
  lt := nullif(current_setting('centraldesk.lote', true), '')::uuid;       -- definidos pelas funções de rollback
  op := nullif(current_setting('centraldesk.operacao', true), '');
  insert into public.historico (turma_id, tabela, acao, antes, depois, linha_id, lote, operacao)
  values (t, tg_table_name, tg_op,
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end,
          lid, lt, op);
  return coalesce(new, old);
end $$;

drop trigger if exists aud_membros      on public.membros;
drop trigger if exists aud_solicitacoes on public.solicitacoes;
drop trigger if exists aud_cursos       on public.cursos;
drop trigger if exists aud_perfis       on public.perfis;
create trigger aud_membros      after insert or update or delete on public.membros      for each row execute function public.auditar();
create trigger aud_solicitacoes after insert or update or delete on public.solicitacoes for each row execute function public.auditar();
create trigger aud_cursos       after insert or update or delete on public.cursos       for each row execute function public.auditar();
create trigger aud_perfis       after insert or update or delete on public.perfis       for each row execute function public.auditar();
-- Dados pessoais: o representante lê o histórico da turma, mas NÃO as linhas de solicitacoes/perfis
-- (nome, e-mail, telefone, matrícula). Master vê tudo.
-- Desfazer: recriar historico_ler como no schema.sql (using (public.pode_editar(turma_id))).
drop policy if exists historico_ler on public.historico;
create policy historico_ler on public.historico for select
  using (public.is_master() or (public.pode_editar(turma_id) and tabela not in ('solicitacoes', 'perfis')));
-- (a policy historico_ler já limita: quem não é master só enxerga o histórico da própria turma;
--  linhas sem turma, como cursos e perfis, só o master vê)


-- ---------- 6. Rollback (SÓ master) ----------
-- Funções SECURITY DEFINER que conferem is_master(), rodam numa única transação (qualquer erro
-- desfaz tudo) e geram o próprio histórico (operacao + lote), então também podem ser revertidas.
-- Sem EXECUTE para anon/public.
-- Cuidado: desfazer regrava os valores de "antes" mesmo que a linha tenha mudado depois.
-- Desfazer este bloco:
--   drop function if exists public.desfazer_historico(bigint);
--   drop function if exists public.restaurar_turma(uuid, timestamptz);
--   drop function if exists public.virar_semestre(uuid, text);
--   drop function if exists public._aplicar_inverso(public.historico);

-- aplica o inverso de UMA entrada do histórico (uso interno)
create or replace function public._aplicar_inverso(h public.historico) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare cols text; rcols text; cond text;
begin
  if h.tabela not in ('disciplinas','aulas','avaliacoes','monitorias','links','membros','turmas') then
    raise exception 'Não dá para desfazer alterações em %.', h.tabela;
  end if;
  if h.tabela = 'turmas' and h.acao <> 'UPDATE' then
    raise exception 'Criar ou apagar turma não é desfeito por aqui.';
  end if;

  if h.acao = 'INSERT' then
    if h.tabela = 'membros' then
      delete from public.membros where turma_id = (h.depois->>'turma_id')::uuid and user_id = (h.depois->>'user_id')::uuid;
    else
      execute format('delete from public.%I where id = $1', h.tabela) using (h.depois->>'id')::uuid;
    end if;

  elsif h.acao = 'DELETE' then
    execute format('insert into public.%1$I select * from jsonb_populate_record(null::public.%1$I, $1)', h.tabela) using h.antes;

  else -- UPDATE: volta cada coluna para o valor de antes
    select string_agg(format('%I', k), ', '), string_agg(format('r.%I', k), ', ')
      into cols, rcols
      from jsonb_object_keys(h.antes) k
      where k <> 'id' and not (h.tabela = 'membros' and k in ('turma_id','user_id'));
    cond := case when h.tabela = 'membros'
                 then 't.turma_id = ($1->>''turma_id'')::uuid and t.user_id = ($1->>''user_id'')::uuid'
                 else 't.id = ($1->>''id'')::uuid' end;
    if cols is not null then
      execute format('update public.%1$I t set (%2$s) = (select %3$s from jsonb_populate_record(null::public.%1$I, $1) r) where %4$s',
                     h.tabela, cols, rcols, cond) using h.antes;
    end if;
  end if;
end $$;

-- desfaz uma alteração individual
create or replace function public.desfazer_historico(h bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare x public.historico;
begin
  if not public.is_master() then raise exception 'Apenas o master pode desfazer alterações.'; end if;
  select * into x from public.historico where id = h for update;
  if not found then raise exception 'Alteração não encontrada.'; end if;
  if x.desfeito_em is not null then raise exception 'Esta alteração já foi desfeita.'; end if;
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'desfazer', true);
  perform public._aplicar_inverso(x);
  update public.historico set desfeito_em = now() where id = h;
end $$;

-- volta a turma para como estava ANTES do momento "ate" (desfaz, do mais novo para o mais antigo,
-- tudo que mudou desde então em provas, grade, monitorias, links, disciplinas, membros e dados da turma)
create or replace function public.restaurar_turma(t uuid, ate timestamptz) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare x public.historico; n integer := 0;
begin
  if not public.is_master() then raise exception 'Apenas o master pode restaurar uma turma.'; end if;
  if not exists (select 1 from public.turmas where id = t) then raise exception 'Turma não encontrada.'; end if;
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'restaurar', true);
  for x in
    select * from public.historico
    where turma_id = t and em >= ate
      and tabela in ('disciplinas','aulas','avaliacoes','monitorias','links','membros','turmas')
      and not (tabela = 'turmas' and acao <> 'UPDATE')
    order by id desc
  loop
    perform public._aplicar_inverso(x);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------- 7. Virada de semestre (SÓ master) ----------
-- Atualiza o semestre atual, apaga provas e monitorias; mantém links, disciplinas, grade e membros.
-- Tudo vai para o histórico (operacao = 'virar_semestre') e pode ser revertido com restaurar_turma.
do $mig$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'turmas' and column_name = 'limpeza_agendada_em') then
    raise notice 'Migração 05 já aplicada: esta função fica como está.';
  else
    execute $f$
create or replace function public.virar_semestre(t uuid, novo text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a int; m int;
begin
  if not public.is_master() then raise exception 'Apenas o master pode virar o semestre.'; end if;
  if novo !~ '^\d{4}\.[12]$' then raise exception 'Semestre inválido. Use o formato 2027.1.'; end if;
  perform set_config('centraldesk.lote', gen_random_uuid()::text, true);
  perform set_config('centraldesk.operacao', 'virar_semestre', true);
  update public.turmas set semestre = novo where id = t;
  if not found then raise exception 'Turma não encontrada.'; end if;
  delete from public.avaliacoes where turma_id = t; get diagnostics a = row_count;
  delete from public.monitorias where turma_id = t; get diagnostics m = row_count;
  return jsonb_build_object('provas_apagadas', a, 'monitorias_apagadas', m);
end $$;
    $f$;
  end if;
end $mig$;

-- permissões: só usuário logado chama (e a própria função confere is_master)
revoke execute on function public.desfazer_historico(bigint)            from public, anon;
revoke execute on function public.restaurar_turma(uuid, timestamptz)    from public, anon;
revoke execute on function public.virar_semestre(uuid, text)            from public, anon;
revoke execute on function public._aplicar_inverso(public.historico)    from public, anon, authenticated;
grant  execute on function public.desfazer_historico(bigint)            to authenticated;
grant  execute on function public.restaurar_turma(uuid, timestamptz)    to authenticated;
grant  execute on function public.virar_semestre(uuid, text)            to authenticated;


-- ---------- 8. NÃO feito de propósito ----------
-- * REVOKE de is_master()/pode_editar() para anon: as policies de leitura pública
--   (ex.: turmas_ler usa pode_editar) chamam essas funções como anon; revogar quebraria o site.
-- * Bloquear e-mails fora de @cesar.school no cadastro: a regra é só sinalizar. O painel já
--   marca "e-mail não institucional" comparando o domínio no cliente; nada a mudar no trigger.
-- * Papel admin x editor: continua existindo a coluna membros.papel, mas nada no banco ou no painel
--   dá poder diferente a 'admin'.

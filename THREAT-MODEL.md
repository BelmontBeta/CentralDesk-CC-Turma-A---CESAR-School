# Threat model: CentralDesk (CESAR School)
<!-- threat-model-format: 1 -->

## System
- Site estático (HTML, CSS e JavaScript puro, sem build) que mostra prova, grade, monitorias e links de cada
  turma. Publicado na Vercel como arquivos estáticos (README); os dados ficam no Supabase (Postgres, Auth,
  PostgREST com RLS, RPCs `security definer`, `pg_cron`). O navegador fala direto com o Supabase.
- A chave pública (publishable/anon) fica no cliente por desenho (`supabase-config.js`). Toda a autorização
  está no banco (`supabase/*.sql`), não no JavaScript.
- Operado por uma pessoa (o master, dono do projeto). Não há servidor próprio nem função de borda.
- CSP e demais cabeçalhos de segurança: tratados por `vercel.json` (tratado; **pendente de teste em
  prévia da Vercel** antes de valer como enforced). Antes disso a Vercel servia a raiz sem cabeçalhos
  customizados. `supabase/*.sql`, `tools/`, `docs/` e os .md não são mais publicados (`.vercelignore`);
  mesmo assim o SQL não contém segredo e a segurança não depende de ele ser secreto.
- Não vão para produção como funcionalidade: `_arquivo/`, `tools/gerar-seed.js`, `supabase/seed.sql`,
  `supabase/exemplo-*.sql`, `README.md`.
- Estado do banco: o README diz que nenhuma migração foi rodada ainda por quem mantém o código. A análise
  assume que schema.sql e as migrações 02 a 06 estão aplicadas, na ordem do README (assumed).

## Principals
- P1 Visitante anônimo (aluno sem conta): qualquer pessoa na internet com a chave anon. Controls: URL
  (`?t=`, `?escolher`, `?tour`), localStorage do próprio navegador, qualquer requisição REST/RPC com a chave
  anon. Trusted for: ler turmas ativas, conteúdo e links; nada além.
- P2 Candidato a representante: cria conta em `cadastro.html` (e-mail e senha) e a solicitação. Controls:
  e-mail, senha, `user_metadata` do signUp (nome, curso_id, ingresso, letra, matrícula, telefone, mensagem,
  turma_id, turma_nova). Trusted for: nada até o master aprovar.
- P3 Representante (até 2 por turma, `membros`): usuário autenticado e aprovado. Controls: qualquer
  requisição autenticada ao PostgREST e RPCs (não só o que o painel envia). Trusted for: editar a própria
  turma (provas, grade, monitorias, disciplinas, links, nome, whatsapp_link, ordem dos links, modo férias,
  limpar agora com limpeza agendada).
- P4 Master (`perfis.is_master`): administrador único. Controls: tudo no painel, arquivos de backup que ele
  restaura. Trusted for: tudo no banco do app.
- P5 Terceiros: jsdelivr (supabase-js), Google Fonts, api.qrserver.com, Supabase (provedor), Vercel e GitHub.
  Trusted for: entregar o código e os dados sem alterá-los.

## Assets
- A1 E-mails e dados de pedidos de acesso (nome, matrícula, telefone, mensagem): `perfis`, `solicitacoes`.
  Vazamento expõe dados pessoais de alunos.
- A2 Backups: `backups_turma` (só master lê) e arquivos JSON baixados pelo painel (turma, membros).
- A3 Histórico e auditoria (`historico`, valores antes e depois): revela quem mudou o quê.
- A4 Integridade do conteúdo de cada turma e a fronteira entre turmas.
- A5 Contas e papéis: `perfis.is_master`, `membros`, sessão do master.
- A6 Campos reservados ao master: slug, ativa, curso, ingresso, letra, semestre, férias, logos, links
  globais, github e linkedin, agendamento de limpeza.
- A7 Disponibilidade e integridade do que o aluno vê (a página que ele abre confia no banco).

## Wanted
- W1 Um representante lê ou altera dados de outra turma (conteúdo, membros, links, vínculos). Where: S3, S5.
  Why: a fronteira entre turmas é o controle central (assumed).
- W2 Anônimo escreve qualquer dado ou lê dado restrito (e-mails, solicitações, histórico, backups).
  Where: S1, S5. Why: A1, A2 e A3 (assumed).
- W3 Escalonamento de representante ou candidato a master (mudar `is_master`, entrar em `membros`, chamar
  RPC de master). Where: S2, S4, S5. Why: A5 (assumed).
- W4 XSS armazenado ou injeção de URL que execute no navegador do master ou do aluno. Where: S1, S3, S4.
  Why: o master tem poder total no painel (assumed).
- W5 Bypass das travas só-master (slug, ativa, curso, ingresso, letra, semestre, logos, links globais,
  github/linkedin, limpeza agendada). Where: S3, S5. Why: A6 (assumed).
- W6 Falha em função `security definer` (`search_path`, EXECUTE indevido para anon ou authenticated, uso de
  entrada sem validar em SQL dinâmico). Where: S4, S5. Why: roda como dono do banco (assumed).
- W7 Pedido de acesso que cria vínculo ou papel sem aprovação do master. Where: S2, S4. Why: A5 (assumed).

## Not wanted
(vazio: nenhum documento do dono fixou classes a ignorar)

## Validation
- V1 Um achado nomeia o principal (P1 a P4), a requisição (tabela e verbo no PostgREST, ou RPC e
  argumentos) e a policy, grant ou função que a permite, com arquivo e trecho do SQL (assumed).
- V2 Para falha de RLS, privilégio ou trigger: mostrar a policy/grant que casa e por que `using` ou
  `with check` não barram, considerando também as migrações posteriores (a 04 reaplica policies; a 05
  substitui `turmas_travar`) (assumed).
- V3 Para XSS ou URL: mostrar a coluna controlada pelo principal, o caminho até o sink no cliente e por que
  `safeUrl`, `textContent` ou a CHECK de URL não cobrem o caso (assumed).
- V4 Nada é executado contra o banco real. Provas são leitura de código; a confirmação é feita pelo dono
  numa cópia do banco, e não por este projeto (não há suíte de testes no repositório) (assumed).
- V5 A conta que ataca precisa existir nas condições reais: candidato sem aprovação não tem `membros`;
  confirmação de e-mail e política de senha do Supabase Auth são configuração do painel, fora do código.

## Surfaces
### S1 Site público e cache local
- paths: `index.html`, `script.js`, `db.js`, `config.js`, `supabase-config.js`, `theme.js`, `tour.js`,
  `style.css`, `tour.css`
- reached by: P1, P3, P4 (leitores), P3 e P4 (como autores do conteúdo que é mostrado)
- input: linhas de `turmas`, `disciplinas`, `aulas`, `avaliacoes`, `monitorias`, `links`, `links_globais`
  vindas do PostgREST; `?t`, `?escolher`, `?tour`; localStorage (`centraldesk:*`, `CentralDesk-tour:*`)
- invariants:
  - I1 Toda URL vinda do banco passa por `safeUrl` (só http, https, mailto, tel ou relativa) antes de virar
    `href` ou `src`. Enforced: `db.js` `safeUrl`, `montarConfig`, `mesclarLinks`; `script.js` `safeUrl`.
  - I2 O slug lido de `?t` e do localStorage é reduzido a `[a-z0-9-]` antes de entrar na consulta REST.
    Enforced: `db.js` `limparSlug`, `slugDaUrl`, `turmaLembrada`, `buscarTurma` (usa `encodeURIComponent`).
  - I3 `innerHTML` em `script.js` só recebe string vazia ou esqueleto fixo; texto do banco não vai por HTML.
    Enforced: `script.js` (usos de `innerHTML`, `esqueletosSeletor`).
  - I4 O site público só lê com a chave anon e só turmas com `ativa=eq.true`; turma ausente ou oculta não
    usa cache nem `config.js`. Enforced: `db.js` `buscarTurma`, `carregarTurma`.
  - I5 O QR envia a terceiro só o endereço do site, quando a pessoa abre o diálogo. Enforced: `script.js`
    (`api.qrserver.com`, função `apiUrl`).
- sinks: `a.href`, `img.src` e atributos montados com dados do banco; JSON de cache lido do localStorage
  (`lerCache`, sem validação de formato); enumeração de `?t`.

### S2 Autenticação e cadastro
- paths: `cadastro.html`, `cadastro.js`, `admin.html`, `admin.js`
- reached by: P1, P2, P3, P4
- input: e-mail e senha de login; e-mail do "esqueci a senha"; campos do formulário de cadastro, que
  viram `user_metadata` do signUp; URL de retorno do link de e-mail
- invariants:
  - I1 Criar conta não concede acesso: o trigger cria perfil (`is_master` falso) e uma solicitação
    `pendente`; o vínculo em `membros` só nasce por `decidir_solicitacao`. Enforced:
    `supabase/migracao-02-solicitacoes.sql` `novo_usuario`; `supabase/schema.sql` `perfis` (default false).
  - I2 O trigger limita o tamanho dos textos do cadastro e só aceita `turma_id` de turma ativa. Enforced:
    `supabase/migracao-02-solicitacoes.sql` `novo_usuario` (`left(...)`, teste `ativa`).
  - I3 O usuário comum não grava em `solicitacoes` pela API: só há policy de SELECT. Enforced:
    `supabase/migracao-02-solicitacoes.sql` policy `sol_ler` e `grant select`.
  - I4 Quando o signUp devolve sessão, o cadastro sai da conta (acesso depende de aprovação). Enforced:
    `cadastro.js` (`signOut` após `signUp`).
  - I5 O link de recuperação volta para a própria página do painel, sem parâmetro de entrada. Enforced:
    `admin.js` (`resetPasswordForEmail` com `destino` da própria URL). A lista de URLs permitidas é do
    Supabase (assumed).
  - I6 O papel master vem de `perfis.is_master` no banco. A flag `st.isMaster` do painel só esconde botões.
    Enforced: `admin.js` (consulta de `perfis`); controle real em `supabase/schema.sql` `is_master`.
- sinks: `signUp` com metadados livres; fluxo de recuperação; bloqueio de tentativas no cliente (não é
  controle de servidor); `console.error` de erros de auth.

### S3 Painel do representante
- paths: `admin.js`, `admin.html`, `admin.css`, `tour.js`
- reached by: P3, P4
- input: formulários de provas, aulas, monitorias, disciplinas, links, ordem dos links, nome e
  whatsapp_link da turma, modo férias; arquivos de backup escolhidos; qualquer chamada direta à API com o JWT
- invariants:
  - I1 Todo texto do banco entra no DOM por `textContent`; `innerHTML`/`insertAdjacentHTML` só recebem ícones
    fixos. Enforced: `admin.js` (helper `el`, constantes `ICO`; comentário "Todo texto entra por textContent").
  - I2 Escrita nas tabelas de conteúdo exige `pode_editar(turma_id)` no `using` e no `with check`. Enforced:
    `supabase/schema.sql` policies `*_ins`, `*_upd`, `*_del` e `turmas_editar`, função `pode_editar`.
  - I3 Representante não altera ativa, slug, curso, ingresso, letra, semestre, logos nem
    `limpeza_agendada_em`. Enforced: `supabase/migracao-05-ciclo-semestre.sql` `turmas_travar` (gatilho
    `trg_turmas_travar`, criado na migração 04). github_url e linkedin_url: `supabase/migracao-06-links-globais.sql`
    `turmas_travar_redes`.
  - I4 Aula, prova e monitoria só apontam para disciplina da mesma turma. Enforced:
    `supabase/migracao-04-endurecimento.sql` `mesma_turma_disciplina`.
  - I5 No máximo 2 representantes por turma, com lock por turma. Enforced:
    `supabase/migracao-04-endurecimento.sql` `membros_limite`.
  - I6 URLs de links, whatsapp e classroom aceitam só http(s), ou `assets/pdfs/...` em PDF. Enforced:
    `supabase/migracao-04-endurecimento.sql` `links_url_http`, `turmas_urls_http`, `disciplinas_url_http`
    (criadas `not valid`: linhas antigas não são checadas).
  - I7 Reordenar atalhos exige login e `pode_editar`, ignora ids de outra turma e limita a lista a 200.
    Enforced: `supabase/migracao-06-links-globais.sql` `reordenar_links`.
  - I8 Em `turma_links_globais`, o representante só atualiza a coluna `ordem`, e só da própria turma.
    Enforced: `supabase/migracao-06-links-globais.sql` `grant update (ordem)`, policy `tlg_upd`.
  - I9 Limpar agora exige limpeza agendada e ser membro da turma ou master. Enforced:
    `supabase/migracao-05-ciclo-semestre.sql` `limpar_turma_agora`, `limpar_dados`.
  - I10 Células de CSV que começam com `= + - @` ou TAB/CR são prefixadas. Enforced: `admin.js` `celulaCsv`.
- sinks: UPDATE/INSERT diretos pelo PostgREST; backup JSON baixado (contém e-mails de `membros`/turma);
  CSV exportado; renderização de tabelas do painel.

### S4 Painel do master
- paths: `admin.js`, `admin.html`
- reached by: P4 (e P3/P2 tentando chamar as mesmas RPCs diretamente)
- input: decisão de solicitações (papel, turma), cursos, semestre, agendamento de limpeza, desfazer
  histórico, restaurar turma, arquivo de backup, links globais
- invariants:
  - I1 Toda RPC de master começa com `is_master()` e levanta exceção caso contrário. Enforced:
    `supabase/migracao-02-solicitacoes.sql` `decidir_solicitacao`;
    `supabase/migracao-04-endurecimento.sql` `desfazer_historico`, `restaurar_turma`;
    `supabase/migracao-05-ciclo-semestre.sql` `virar_semestre`, `iniciar_periodo`, `agendar_limpeza`,
    `restaurar_backup`.
  - I2 `membros` e `perfis` só mudam pelo master (`for all` e `update` com `is_master()`); representante não
    se promove. Enforced: `supabase/schema.sql` policies `membros_master`, `perfis_master`.
  - I3 Cursos e links globais: escrita só do master. Enforced: `supabase/migracao-03-cursos.sql` policy
    `cursos_master`; `supabase/migracao-06-links-globais.sql` policies `links_globais_ins/upd/del`.
  - I4 Funções internas não têm EXECUTE para anon nem authenticated. Enforced:
    `supabase/migracao-04-endurecimento.sql` `_aplicar_inverso`;
    `supabase/migracao-05-ciclo-semestre.sql` `snapshot_turma`, `limpar_dados`, `limpar_turmas_vencidas`.
  - I5 `restaurar_backup` valida formato, versão, slug da turma e força `turma_id = t` em toda linha; as
    CHECKs de URL continuam valendo. Enforced: `supabase/migracao-05-ciclo-semestre.sql` `restaurar_backup`.
  - I6 O tamanho do arquivo de backup e o formato são conferidos no cliente antes do RPC. Enforced:
    `admin.js` `restaurarArquivo` (5 MB), `confirmarRestauracao`. O servidor não limita o tamanho (ver
    comentário fora do arquivo).
- sinks: `_aplicar_inverso` (SQL dinâmico com `format('%I')` sobre nome de tabela da lista fixa e dados do
  histórico); `restaurar_backup` (`jsonb_populate_recordset` com `select *`); `decidir_solicitacao`
  (`papel_novo` livre, só a CHECK de `membros.papel` o limita).

### S5 Banco: RLS, grants, funções e triggers
- paths: `supabase/schema.sql`, `supabase/migracao-*.sql`, `supabase/exemplo-*.sql`, `supabase/seed.sql`
- reached by: P1, P2, P3, P4 (via PostgREST e RPC)
- input: qualquer requisição REST ou RPC com chave anon ou JWT de usuário; `raw_user_meta_data` no signUp
- invariants:
  - I1 RLS ligada em todas as tabelas de aplicação. Enforced: `supabase/schema.sql`
    `alter table ... enable row level security`; `migracao-02` (`solicitacoes`), `migracao-03` (`cursos`),
    `migracao-05` (`backups_turma`), `migracao-06` (`links_globais`, `turma_links_globais`).
  - I2 Anônimo só tem SELECT em turmas, conteúdo, cursos, links e vínculos globais; perfis, membros,
    solicitações, histórico e backups não têm grant para anon. Enforced: `supabase/schema.sql` bloco
    "Permissões de API"; `migracao-05` `revoke all on public.backups_turma`; `migracao-06` bloco 3.
  - I3 `historico` e `backups_turma`: leitura por policy; nenhuma policy de escrita (só triggers e funções).
    Enforced: `supabase/migracao-04-endurecimento.sql` policy `historico_ler` (representante não vê
    `solicitacoes` nem `perfis`; linhas sem `turma_id` só o master); `migracao-05` policy `backups_ler`.
  - I4 Funções `security definer` fixam `search_path` (`public, pg_temp`). Enforced:
    `supabase/schema.sql` `novo_usuario`, `auditar`, `is_master`, `pode_editar`; migrações 04 a 06 em todas
    as funções `security definer` listadas.
  - I5 Auditoria por trigger em todas as tabelas de conteúdo, membros, solicitações, cursos, perfis e links
    globais, com `user_id` do JWT. Enforced: `supabase/migracao-04-endurecimento.sql` `auditar`, gatilhos
    `aud_*`; `migracao-06` `aud_links_globais`.
  - I6 `turmas_travar` (v. 05) só barra quando `current_user` é `authenticated` ou `anon`; funções
    `security definer` e o SQL Editor passam. Enforced: `supabase/migracao-05-ciclo-semestre.sql`
    `turmas_travar`.
  - I7 `is_master()` e `pode_editar()` continuam executáveis por anon de propósito (as policies públicas as
    chamam). Enforced: `supabase/migracao-04-endurecimento.sql` seção 8 ("NÃO feito de propósito").
- sinks: policies com `using (true)`; SQL dinâmico em `_aplicar_inverso`; `select *` em `restaurar_backup`
  e `snapshot_turma`; funções de trigger sem `revoke execute` explícito (`auditar`, `novo_usuario`,
  `membros_limite`, `mesma_turma_disciplina`).

### S6 Pipeline e terceiros
- paths: `.github/workflows/manter-banco-ativo.yml`, `index.html`, `admin.html`, `cadastro.html`,
  `tools/gerar-seed.js`
- reached by: P5, quem altera o repositório (P4)
- input: arquivos do repositório; resposta de jsdelivr, Google Fonts e api.qrserver.com; cron do GitHub
- invariants:
  - I1 O supabase-js vem do jsdelivr em versão fixa, com `integrity` (SRI) e `crossorigin`. Enforced:
    `admin.html`, `cadastro.html` (tag `script` do jsdelivr). `index.html` não carrega supabase-js.
  - I2 O workflow só usa a chave pública e um GET de leitura; falha se o status não for 200. Enforced:
    `.github/workflows/manter-banco-ativo.yml` (passo "Consultar o banco").
  - I3 Links externos abrem com `rel="noopener noreferrer"`. Enforced: `index.html` (links de rodapé e
    WhatsApp); `script.js` (`window.open(..., "noopener")`).
- sinks: scripts e fontes de terceiros (CSP em `vercel.json`, pendente de teste em prévia); cache do navegador e da Vercel; permissões do `GITHUB_TOKEN`
  do workflow (padrão do repositório, sem bloco `permissions`, assumed).

### S7 LGPD: cadastro, retenção, exclusão e registro
- paths: `cadastro.html`, `cadastro.js`, `supabase/migracao-08-lgpd.sql`,
  `supabase/migracao-09-confirmacao-semestral.sql`, `docs/LGPD-registro-de-operacoes.md`
- reached by: P2 (cadastro), P4 master (exclusão, exportação, limpeza)
- input: nome, e-mail, matrícula, telefone e mensagem do cadastro; pedidos de titulares
- invariants:
  - I1 Só o master lê `solicitacoes`, `perfis` completos e `registro_lgpd`; `anon` não tem acesso a
    `solicitacoes`, `perfis`, `membros` e `historico`. Enforced: `migracao-08` (revoke) e as policies.
  - I2 Retenção: recusadas apagadas 90 dias após a decisão; aprovadas de quem não é mais membro, 6 meses
    após a decisão (aproximação); matrícula, telefone e mensagem zerados 90 dias após a decisão, em
    `solicitacoes` e em `auth.users.raw_user_meta_data`; campos pessoais no histórico removidos após 12
    meses. Enforced só quando o master roda `limpar_dados_pessoais_vencidos` (botão no painel) ou se o
    `pg_cron` for ligado; nada roda sozinho por padrão. Apenas o master (ou o SQL Editor/`pg_cron`, sem
    `auth.uid()`) a executa.
  - I3 Exclusão a pedido: `master_apagar_confirmacoes` e depois `master_apagar_titular` removem
    confirmações, membros, solicitações e perfil e anonimizam o histórico; a conta em `auth.users` é apagada à mão no painel do Supabase. Recusa apagar master.
  - I4 Cada exportação, exclusão e limpeza é registrada em `registro_lgpd` (art. 37), sem dado pessoal;
    ninguém grava nessa tabela pela API.
- sinks: `historico` e `backups_turma` (30 dias) guardam cópias de linhas; e-mail digitado no cadastro só
  vale com confirmação (migração 07).
- Limites: o aceite (18 anos e política) é validado só no navegador; o prazo de 30 dias da confirmação
  semestral reinicia se o master corrige o semestre à mão; `backups_turma` guarda `user_id` por 30 dias;
  `decidido_por` de ex-master pode travar o "Delete user". Ver `docs/LGPD-registro-de-operacoes.md`.
- Não validado: as migrações 08 e 09 não foram executadas em nenhum banco (assumed correta pela leitura).

## Global invariants
- G1 A chave que está no repositório é a publishable/anon; nenhuma secret ou service_role aparece nos
  arquivos lidos. Enforced: `supabase-config.js`; `.github/workflows/manter-banco-ativo.yml`.
- G2 Autorização vive no banco: toda escrita passa por RLS, trigger ou RPC com checagem de papel; o cliente
  só decide o que mostrar. Enforced: `supabase/schema.sql` `is_master`, `pode_editar`; `admin.js` `st.isMaster`
  (somente interface).
- G3 Todo URL do banco é http(s), `mailto`, `tel` ou caminho relativo permitido, na entrada (CHECK) e na saída
  (`safeUrl`). Enforced: `supabase/migracao-04-endurecimento.sql` `links_url_http`; `db.js` `safeUrl`.
- G4 Operações destrutivas do master gravam snapshot e histórico em lote e podem ser revertidas. Enforced:
  `supabase/migracao-05-ciclo-semestre.sql` `snapshot_turma`, `limpar_dados`; `migracao-04` `auditar`.
- G5 Deploy e configuração do Supabase (confirmação de e-mail, política de senha, limites de taxa, URLs
  de redirecionamento, `pg_cron` ativo, cabeçalhos da Vercel só valem depois de testados em prévia) não estão no repositório
  (assumed).

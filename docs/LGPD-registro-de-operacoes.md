# CentralDesk: registro das operações de tratamento de dados pessoais

> **RASCUNHO TÉCNICO: validar com encarregado/advogado.** Este documento organiza o que o
> sistema realmente faz com dados pessoais (LGPD, art. 37). Bases legais e prazos abaixo são
> propostas e precisam de validação jurídica antes de serem tratadas como definitivas.

Última revisão do inventário: dezembro de 2026, com base no código do site
(`cadastro.html`, `cadastro.js`, `supabase/*.sql`, `db.js`).

## 1. Controlador e contato

- Controlador: Caio Belmont (responsável pelo CentralDesk). A confirmar: se o projeto passa a
  ser da instituição, o controlador muda.
- Contato para pedidos de titulares: **helpcentraldesk@gmail.com**.
  O e-mail institucional dele na CESAR School é só a conta de uso pessoal, não é o canal oficial.
- Encarregado (DPO): **a definir**. Enquanto não houver, o contato acima responde.

## 2. Quais dados pessoais existem

Só estas pessoas têm dados guardados:

- **Visitante do site**: nenhum dado pessoal vai para o banco. O aparelho guarda a turma escolhida.
- **Representante de turma (aluno)**: cadastro, login e histórico de edições.

## 3. Tabela de operações

| # | Operação | Dados | Finalidade | Base legal (proposta) | Onde fica | Quem acessa | Prazo | Operadores / terceiros | Transferência internacional |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Cadastro de representante (`cadastro.html`) | Nome, e-mail, matrícula, telefone, turma, mensagem livre | Saber quem está pedindo para editar uma turma e decidir se aprova | Execução de procedimento preliminar a pedido do titular (art. 7º, V) ou consentimento (art. 7º, I) | Tabela `solicitacoes` (Supabase) e metadados do login em `auth.users` | Master; o próprio titular vê a sua | Recusada: apagada 90 dias após a decisão. Aprovada: apagada 6 meses após a decisão, se a pessoa não for mais membro (aproximação: a data de saída não é guardada). Matrícula, telefone e mensagem zerados 90 dias após a decisão, na solicitação e em `auth.users`. Só acontece quando o master roda a limpeza (botão no painel) ou se o `pg_cron` for ligado | Supabase (operador, banco e login) | Sim: servidores do Supabase (região a confirmar no painel) |
| 2 | Perfil de usuário | Código (uuid), e-mail, nome, marca de master | Controle de acesso ao painel | Legítimo interesse (art. 7º, IX) ou execução do cadastro | Tabela `perfis` | Master; o próprio titular | Enquanto a conta existir; apagado no pedido de exclusão | Supabase | Sim (idem) |
| 3 | Vínculo com a turma | Código do usuário, turma, papel | Saber quem pode editar cada turma | Execução do cadastro aprovado | Tabela `membros` | Master; o próprio titular | Enquanto for representante | Supabase | Sim |
| 4 | Histórico de alterações | Quem alterou (código), o quê, quando; cópias de linhas de perfis/solicitações (incluem e-mail, nome etc.) | Segurança, auditoria e desfazer erros | Legítimo interesse (art. 7º, IX) | Tabela `historico` | Master (tudo); representante só a própria turma e sem perfis/solicitações | Campos pessoais removidos após 12 meses; anonimizado no pedido de exclusão | Supabase | Sim |
| 5 | Backups por turma | Conteúdo da turma e códigos dos membros (sem nome nem e-mail) | Recuperar de erro ou da limpeza do semestre | Legítimo interesse | Tabela `backups_turma` | Master | 30 dias | Supabase | Sim |
| 6 | Livro de operações da LGPD | Código do titular, quem executou, ação, contagens | Prestar contas (art. 37) | Cumprimento de obrigação legal (art. 7º, II) | Tabela `registro_lgpd` | Master | Sem prazo definido (não tem nome nem e-mail) | Supabase | Sim |
| 7 | Preferências no aparelho | Turma escolhida, cache dos dados da turma, aviso dispensado, tema, curso lembrado, tour já visto, rascunho do cadastro (nome, curso, semestre e turma, por até 30 minutos; nunca senha, e-mail, telefone, matrícula ou mensagem) | Funcionar sem internet e lembrar escolhas | Legítimo interesse; não identifica a pessoa | `localStorage` e `sessionStorage` do navegador | Só o próprio aparelho | Até a pessoa limpar o navegador | Nenhum | Não |
| 8 | Login no painel (e-mail e senha) | E-mail e senha (guardada só como hash) | Autenticar representantes e master | Execução do cadastro | Supabase Auth | Master (e-mail); a senha ninguém lê | Enquanto a conta existir; a remoção da conta é feita pelo administrador (passo manual no Supabase) | Supabase | Sim |
| 9 | Hospedagem | Endereço IP e dados técnicos de acesso (logs) | Entregar o site | Legítimo interesse | Vercel | Vercel (logs); Caio | Conforme a política da Vercel | Vercel | Sim (EUA e outros) |
| 10 | Fontes e bibliotecas de terceiros | Endereço IP do visitante vai ao carregar | Exibir fontes (Google Fonts) e a biblioteca do Supabase (jsDelivr) | Legítimo interesse | Servidores do Google e da jsDelivr | Esses terceiros | Conforme a política deles | Google Fonts, jsDelivr | Sim |
| 11 | QR Code | Endereço do site, só quando a pessoa abre a janela do QR | Compartilhar o site | Legítimo interesse | `api.qrserver.com` | Esse terceiro | Conforme a política dele | api.qrserver.com | Sim. Melhoria futura: gerar o QR localmente |
| 12 | Confirmação semestral de permanência (migração 09) | Código do usuário, turma, semestre e data da confirmação (tabela `confirmacoes_semestrais`) | Saber quem continua como representante e pode manter os dados | Legítimo interesse (art. 7º, IX); cumpre o princípio da necessidade (art. 6º, III) | Tabela `confirmacoes_semestrais` | Master (aba "Confirmações do semestre"); o próprio titular | Apagada junto com os dados da pessoa (`master_apagar_confirmacoes`) | Supabase | Sim |

Observações:

- O site público (grade, provas, links) não coleta dados pessoais de visitantes além do que
  os terceiros das linhas 10 a 12 recebem por natureza da internet.
- Não há cookies de publicidade nem análise de uso.
- O banco usa RLS (regras por linha) e `anon` não lê tabelas com dados pessoais.

## 4. Atendimento ao titular (art. 18)

Prazo de resposta: **15 dias** (art. 19, II, para declaração completa; confirmação simples é imediata).
Antes de qualquer ação, **confirme a identidade**: o pedido deve vir do e-mail cadastrado
ou de alguém que o representante de turma/master reconheça. Nunca atenda por grupo de WhatsApp.

Peça o **backup do banco** antes de apagar qualquer coisa. Rode as funções no SQL Editor do
Supabase (ou, para os itens 4.1 e 4.3, pelos botões "Exportar dados" e "Remover e apagar dados" da aba
"Confirmações do semestre" do painel master).

### 4.1 Acesso ou cópia dos dados (art. 18, II e V)

1. Descubra o código da pessoa: Supabase > Authentication > Users > procurar o e-mail > copiar o `User UID`.
2. No SQL Editor: `select public.master_exportar_titular('CÓDIGO');`
3. Copie o JSON do resultado para um arquivo e envie ao titular por e-mail, para o endereço cadastrado.
4. A função registra a exportação em `registro_lgpd`. Confira com
   `select * from public.registro_lgpd order by quando desc;`

### 4.2 Correção (art. 18, III)

1. Nome ou e-mail: o master corrige no painel (aba de membros/pedidos) ou, no SQL Editor,
   `update public.perfis set nome = 'Novo Nome' where id = 'CÓDIGO';`
2. Se o pedido envolve o e-mail de login, é preciso mudar em Authentication > Users.
3. Responda ao titular confirmando.

### 4.3 Exclusão (art. 18, VI)

1. Faça backup do banco.
2. Tire a pessoa de master, se ela for (a função recusa apagar master).
3. No SQL Editor: `select public.master_apagar_confirmacoes('CÓDIGO');` e depois
   `select public.master_apagar_titular('CÓDIGO', 'pedido do titular em DD/MM');`
   (não escreva dado pessoal no motivo). A primeira apaga as confirmações semestrais; a segunda
   remove membros, solicitações e perfil, anonimiza o histórico e registra em `registro_lgpd`.
   O botão "Remover e apagar dados" do painel faz as duas nessa ordem: se a primeira falhar,
   nada é removido; se a segunda falhar, a lista é recarregada e basta repetir.
4. **Passo manual obrigatório:** Supabase > Authentication > Users > `...` > **Delete user**.
5. Confirme as contagens com as consultas de "COMO TESTAR" na `migracao-08-lgpd.sql`.
6. Avise o titular. Limites a informar: backups de turma e de banco do Supabase expiram sozinhos
   (30 dias para `backups_turma`); logs da Vercel seguem a política dela.

### 4.4 Oposição, revogação do consentimento e informações

- Revogar consentimento: mesmo procedimento da exclusão (4.3), ou apenas recusar/encerrar o cadastro.
- Informação sobre compartilhamento: responder com a tabela da seção 3.

### 4.5 Modelo de resposta ao titular (enviar em até 15 dias)

> Assunto: Sua solicitação sobre dados pessoais no CentralDesk
>
> Olá, [NOME].
>
> Recebemos em [DATA] o seu pedido de [acesso / correção / exclusão] dos seus dados pessoais
> no CentralDesk, conforme o art. 18 da LGPD.
>
> [Acesso] Em anexo está uma cópia dos dados que temos sobre você.
> [Correção] Atualizamos o dado [CAMPO] conforme o solicitado.
> [Exclusão] Apagamos os seus dados do nosso banco em [DATA]. Cópias de segurança expiram
> automaticamente em até 30 dias.
>
> Se tiver dúvidas, responda a este e-mail. Você também pode reclamar à Autoridade Nacional
> de Proteção de Dados (ANPD): <https://www.gov.br/anpd>.
>
> [NOME DO CONTROLADOR] - helpcentraldesk@gmail.com

## 5. Incidente de segurança (art. 48)

Considera-se incidente: acesso indevido ao banco, chave `service_role` vazada, conta master
invadida, dados enviados a quem não devia, ou perda de backup com dados pessoais.

1. **Conter**: troque as chaves no Supabase (Project Settings > API), tire acessos suspeitos,
   desative o login se necessário.
2. **Registrar** (em arquivo próprio e guardado): data e hora, quem descobriu, o que aconteceu,
   quais dados e quantas pessoas, quais medidas foram tomadas. Use `registro_lgpd` e o
   `historico` como prova.
3. **Avaliar o risco**: se há risco ou dano relevante aos titulares, a comunicação é obrigatória.
4. **Quem avisa**: o **controlador** avisa a ANPD e os titulares afetados. Se houver
   encarregado, ele conduz. Se a CESAR for coresponsável, avise o TI/jurídico dela também.
5. **Prazo**: "prazo razoável", e a ANPD indica **3 dias úteis** a partir do conhecimento
   do incidente (Resolução CD/ANPD nº 15/2024). Conferir a norma vigente com o advogado.
6. **Conteúdo do aviso**: descrição do incidente, dados afetados, riscos, medidas tomadas e o
   que o titular pode fazer (ex.: trocar senha), contato do controlador.
7. **Depois**: corrigir a causa, atualizar o `THREAT-MODEL.md` e este registro.

## 6. Lacunas a fechar

- Definir encarregado (DPO) e publicar o contato em `privacidade.html`.
- Validar bases legais e prazos de retenção com advogado.
- Confirmar a região do projeto no Supabase e anotar aqui.
- Decidir se a rotina `limpar_dados_pessoais_vencidos` será agendada no `pg_cron`. Hoje ela
  só roda quando o master clica em "Rodar limpeza de dados vencidos" (aba "Confirmações do
  semestre") ou a roda no SQL Editor.
- Trocar o gerador de QR por biblioteca local para eliminar a linha 11.
- Hospedar fontes e a biblioteca do Supabase no próprio site (linha 10).

## 7. Aceite e limites conhecidos

- **Aceite do cadastro:** o checkbox diz "Tenho 18 anos ou mais e li e entendi a política de
  privacidade". Ao enviar, o cadastro grava `aceite_politica` (versão 1.0) e `aceite_em`
  (data e hora) nos metadados da conta (`auth.users`). A validação é feita só no navegador:
  quem chamar a API direto pode criar a conta sem o aceite. É um limite conhecido; o master
  confere na aprovação.
- **Prazo de 30 dias da confirmação semestral:** reinicia se o master corrigir o semestre da
  turma à mão (o gatilho carimba `semestre_iniciado_em` a cada mudança).
- **Duas turmas em semestres diferentes:** a pessoa confirma só o semestre mais recente.
- **Backups de turma:** `backups_turma` mantém o `user_id` dos membros por 30 dias.
- **Ex-master:** o campo `decidido_por` das solicitações pode apontar para um ex-master e
  impedir o "Delete user" no Supabase; nesse caso, limpe esse campo antes.
- **Limpeza não é automática:** só roda quando o master aciona (ou se o `pg_cron` for ligado).
  A remoção de login e perfil de quem deixa de ser representante também é feita pelo
  administrador, por exemplo quando a pessoa não confirma a permanência.
- **Migrações:** aplicar na ordem 02 a 09 (a 08 traz a limpeza, a exclusão e a exportação; a 09,
  a confirmação semestral).

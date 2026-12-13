# CentralDesk · CESAR School

Site da turma: próxima prova, grade semanal, monitorias e links úteis num lugar só. Feito por Caio Belmont, ex-representante de Ciência da Computação 2026.1. O aluno só abre o endereço, escolhe a turma e vê tudo, sem criar conta. Quem edita (representantes) pede acesso em `cadastro.html` e usa o painel em `admin.html`.

## Como rodar

É um site estático (HTML, CSS e JavaScript puro, sem build). Na pasta do projeto:

```bash
python -m http.server 8000
```

Abra `http://localhost:8000`. Não abra o `index.html` com duplo clique: o navegador bloqueia partes do site em `file://`.

## Visual

Design "Caderneta": cantos arredondados, sombras leves, fontes Gabarito e Onest e o laranja da CESAR
como cor de marca. Cada curso tem um tema próprio (cores e pictograma em `assets/cursos.svg`),
aplicado por `data-curso` no `<html>` e escolhido pelo curso da turma. Claro e escuro nas duas
variações. A logo da CESAR School aparece no topo e no rodapé.

## Tour guiado

Na primeira visita, o aluno vê um tour curto do seletor e da turma. O representante vê o tour do
painel na primeira vez, e o master vê também o de administrador. O motor está em `tour.js` e
`tour.css` (JavaScript puro). Os roteiros ficam em `script.js` (site) e `admin.js` (painel).

- Cada tour aparece uma vez por navegador (`localStorage`, chaves `CentralDesk-tour:*`).
- Para rever: botão "Ver o tour de novo" no rodapé do site e ao lado do `?` no painel. No painel
  a tecla `T` também reinicia. `?tour=1` na URL força o início.

## Como o site escolhe a turma

1. `?escolher=1` abre sempre o seletor de turma.
2. `?t=slug` abre a turma. Se ela não existir ou estiver oculta, aparece o seletor com um aviso.
3. Sem `?t`, abre a última turma escolhida (guardada no aparelho).
4. Sem nada guardado, mostra o seletor. Se só houver uma turma ativa, entra direto nela.

Turmas em modo férias mostram um aviso no lugar de prova, grade e monitorias, e continuam com os links úteis.

## Estrutura

```
index.html            página pública (seletor de turma + página da turma)
style.css, script.js  visual e comportamento da página pública
theme.js              tema claro/escuro e tema por curso (index, admin, cadastro)
tour.js, tour.css     motor do tour guiado (site e painel)
db.js                 leitura das turmas no Supabase, com cache no aparelho
config.js             dados de reserva (turma original) se o banco estiver fora do ar
supabase-config.js    URL e chave PÚBLICA (anon) do Supabase
admin.*, cadastro.*   painel de edição e pedido de acesso
supabase/             SQL do banco (schema, migrações e seed)
tools/gerar-seed.js   gera supabase/seed.sql a partir do config.js
assets/               imagens, PDFs e cursos.svg (pictogramas dos cursos)
.github/workflows/    tarefa que mantém o banco ativo
```

## Supabase

- O site público só usa a chave **anon/publishable**, que pode ficar no código. Quem protege os dados são as regras RLS do banco (`supabase/schema.sql`).
- **Nunca** coloque a chave `secret`/`service_role` neste repositório.
- Ordem dos SQL no SQL Editor: `schema.sql`, `seed.sql` (opcional), `migracao-02-solicitacoes.sql`, `migracao-03-cursos.sql`, `migracao-04-endurecimento.sql` (rode uma vez só), a consulta de verificação de dados cruzados entre turmas (comentário "Verificação de segurança" no início da `migracao-05`) e `migracao-05-ciclo-semestre.sql` e depois `migracao-06-links-globais.sql` e por fim `migracao-07-correcoes-auditoria.sql` (virar semestre sem depender de `modo_ferias`, turma oculta some das tabelas filhas, aprovar só com e-mail confirmado, limites de tamanho e de linhas por turma). Não rode o `seed.sql` depois da 06 (duplicaria os 4 links padrão). Nenhuma foi rodada ainda por quem manteve o código.
- Publique `admin.js?v=30` (e o `admin.html`) só depois de aplicar a `migracao-07`: o painel já usa a coluna `semestre_virado` criada nela.
- Ciclo do semestre: o master "vira o semestre" e a turma entra em modo férias (nada é apagado). Representantes podem tirar a turma do modo férias se ainda tem aula.
- Ao "iniciar novo período", fica agendada uma limpeza 48h depois (o painel avisa para baixar o backup). O job `pg_cron` roda a cada 15 minutos, guarda um snapshot e apaga provas, monitorias, grade e disciplinas; turma, membros e links ficam.
- `pg_cron` precisa ser ativado em Database > Extensions no Supabase. Não há aviso por e-mail hoje.
- Links do Google Classroom: o site só mostra o selo quando o link tem o código do curso (`classroom.google.com/c/<código>`). Os links do seed no banco estão incompletos e precisam ser corrigidos pelos representantes no painel.
- Se o banco cair, o site mostra os últimos dados salvos no aparelho, com o horário. Se a turma não existir ou estiver oculta, o site não usa cache nem `config.js`: mostra o seletor.

## Manter o banco ativo

No plano gratuito, o Supabase pausa o projeto após 7 dias sem atividade. O workflow
`.github/workflows/manter-banco-ativo.yml` faz uma consulta leve a cada 3 dias e falha se o banco
não responder 200. Usa só a chave pública. Depois do primeiro push, rode uma vez em
Actions > "Manter banco ativo" > Run workflow para confirmar. O GitHub desativa tarefas agendadas
após 60 dias sem atividade no repositório; se isso ocorrer, reative na aba Actions.

## Painel

- Representante edita só a própria turma (2 por turma). Master tem visão geral, pedidos, membros,
  cursos, ciclo do semestre e histórico com desfazer.
- No celular as abas viram uma barra "Seção" que abre um painel; no desktop ficam em linha.
- Turmas de exemplo: `supabase/exemplo-turmas-design-si.sql` cria uma turma genérica de Design e uma
  de SI, só para existirem.

## Privacidade

O QR Code é gerado por `api.qrserver.com` (serviço de terceiro). O endereço do site só é enviado a ele quando a pessoa abre a janela do QR Code. Para evitar isso, troque por uma biblioteca de QR local.

## Publicação (Vercel)

Importe o repositório na Vercel como projeto estático (sem framework, sem build, pasta raiz). Cada push na branch principal publica de novo.
[Site Oficial](centraldesk-cesar.vercel.app) endereço público definitivo e domínio.

## Imagens

Os logos em `assets/images/*.png` pesam cerca de 200 KB cada. Se quiser reduzir, gere versões WebP, mas mantenha os PNG: os caminhos ficam gravados no banco.

## Contato

Quer sugerir uma melhoria, acrescentar algo ou fazer um comentário? Fale com Caio Belmont pelo
[Slack da CESAR School](https://cesarschool.slack.com/team/U0A60MGJS13) ou pelo e-mail
chsb@cesar.school. Dúvidas sobre a sua turma: fale com o
representante dela.

## Licença

MIT. Veja [LICENSE](LICENSE) e [LICENSES.md](LICENSES.md).

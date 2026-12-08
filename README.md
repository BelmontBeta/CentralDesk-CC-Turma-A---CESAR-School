# CentralDesk · CESAR School

Site da turma: próxima prova, grade semanal, monitorias e links úteis num lugar só. Feito por colegas, para a turma. O aluno só abre o endereço, escolhe a turma e vê tudo, sem criar conta. Quem edita (representantes) pede acesso em `cadastro.html` e usa o painel em `admin.html`.

## Como rodar

É um site estático (HTML, CSS e JavaScript puro, sem build). Na pasta do projeto:

```bash
python -m http.server 8000
```

Abra `http://localhost:8000`. Não abra o `index.html` com duplo clique: o navegador bloqueia partes do site em `file://`.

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
theme.js              tema claro/escuro compartilhado (index, admin, cadastro)
db.js                 leitura das turmas no Supabase, com cache no aparelho
config.js             dados de reserva (turma original) se o banco estiver fora do ar
supabase-config.js    URL e chave PÚBLICA (anon) do Supabase
admin.*, cadastro.*   painel de edição e pedido de acesso
supabase/             SQL do banco (schema, migrações e seed)
tools/gerar-seed.js   gera supabase/seed.sql a partir do config.js
assets/               imagens e PDFs
```

## Supabase

- O site público só usa a chave **anon/publishable**, que pode ficar no código. Quem protege os dados são as regras RLS do banco (`supabase/schema.sql`).
- **Nunca** coloque a chave `secret`/`service_role` neste repositório.
- Ordem dos SQL no SQL Editor: `schema.sql`, `seed.sql` (opcional), `migracao-02-solicitacoes.sql`, `migracao-03-cursos.sql`, `migracao-04-endurecimento.sql` (rode uma vez só), a consulta de verificação de dados cruzados entre turmas (comentário "Verificação de segurança" no início da `migracao-05`) e, por fim, `migracao-05-ciclo-semestre.sql`. Nenhuma foi rodada ainda por quem manteve o código.
- Ciclo do semestre: o master "vira o semestre" e a turma entra em modo férias (nada é apagado). Representantes podem tirar a turma do modo férias se ainda tem aula.
- Ao "iniciar novo período", fica agendada uma limpeza 48h depois (o painel avisa para baixar o backup). O job `pg_cron` roda a cada 15 minutos, guarda um snapshot e apaga provas, monitorias, grade e disciplinas; turma, membros e links ficam.
- `pg_cron` precisa ser ativado em Database > Extensions no Supabase. Não há aviso por e-mail hoje.
- Links do Google Classroom: o site só mostra o selo quando o link tem o código do curso (`classroom.google.com/c/<código>`). Os links do seed no banco estão incompletos e precisam ser corrigidos pelos representantes no painel.
- Se o banco cair, o site mostra os últimos dados salvos no aparelho, com o horário. Se a turma não existir ou estiver oculta, o site não usa cache nem `config.js`: mostra o seletor.

## Privacidade

O QR Code é gerado por `api.qrserver.com` (serviço de terceiro). O endereço do site só é enviado a ele quando a pessoa abre a janela do QR Code. Para evitar isso, troque por uma biblioteca de QR local.

## Publicação (Vercel)

Importe o repositório na Vercel como projeto estático (sem framework, sem build, pasta raiz). Cada push na branch principal publica de novo.
[CONFIRMAR] endereço público definitivo e domínio.

## Imagens

Os logos em `assets/images/*.png` pesam cerca de 200 KB cada. Se quiser reduzir, gere versões WebP, mas mantenha os PNG: os caminhos ficam gravados no banco.

## Contato

[CONFIRMAR] canal de contato da equipe (e-mail ou grupo). Dúvidas sobre a sua turma: fale com o representante.

## Licença

MIT. Veja [LICENSE](LICENSE) e [LICENSES.md](LICENSES.md).

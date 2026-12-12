-- Turmas de exemplo: Design e Sistemas de Informação (só para existirem).
-- Rode no SQL Editor do Supabase DEPOIS da migracao-03-cursos.sql.
-- Pode rodar mais de uma vez: se a turma já existe, nada muda.
-- Para apagar depois: delete from public.turmas where slug in ('dsg-a-2026-2', 'si-a-2026-2');

insert into public.turmas (slug, nome, semestre, curso_id, ingresso, letra)
select 'dsg-a-2026-2', 'Design Turma A', '2026.2', c.id, '2026.2', 'A'
from public.cursos c
where c.nivel = 'graduacao' and c.sigla = 'DSG'
on conflict (slug) do nothing;

insert into public.turmas (slug, nome, semestre, curso_id, ingresso, letra)
select 'si-a-2026-2', 'SI Turma A', '2026.2', c.id, '2026.2', 'A'
from public.cursos c
where c.nivel = 'graduacao' and c.sigla = 'SI'
on conflict (slug) do nothing;

-- Conferência: deve listar as duas turmas com o curso certo.
select t.slug, t.nome, c.nome as curso
from public.turmas t
join public.cursos c on c.id = t.curso_id
where t.slug in ('dsg-a-2026-2', 'si-a-2026-2');

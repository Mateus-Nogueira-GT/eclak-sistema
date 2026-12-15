WITH duplicadas AS (
  SELECT id, viagem_id,
         row_number() OVER (PARTITION BY viagem_id, ordem ORDER BY criado_em, id) AS rn
  FROM tarefas
  WHERE excluido_em IS NULL
),
max_por_viagem AS (
  SELECT viagem_id, coalesce(max(ordem), 0) AS max_ordem
  FROM tarefas
  GROUP BY viagem_id
),
novas_ordens AS (
  SELECT d.id,
         m.max_ordem + row_number() OVER (PARTITION BY d.viagem_id ORDER BY d.id) AS nova_ordem
  FROM duplicadas d
  JOIN max_por_viagem m ON m.viagem_id = d.viagem_id
  WHERE d.rn > 1
)
UPDATE tarefas t
SET ordem = n.nova_ordem
FROM novas_ordens n
WHERE t.id = n.id;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tarefas_viagem_ordem_ativa_unica" ON "tarefas" ("viagem_id", "ordem") WHERE "excluido_em" IS NULL;

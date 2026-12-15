ALTER TABLE "chat_acoes" DROP CONSTRAINT "chat_acoes_tipo";--> statement-breakpoint
ALTER TABLE "chat_acoes" DROP CONSTRAINT "chat_acoes_viagem_coerente";--> statement-breakpoint
ALTER TABLE "chat_acoes" ADD CONSTRAINT "chat_acoes_tipo" CHECK ("chat_acoes"."tipo" IN ('trello_comentar', 'trello_marcar_item', 'trello_adicionar_item', 'trello_mover_cartao', 'trello_definir_prazo', 'trello_criar_cartao', 'drive_enviar_arquivo', 'drive_criar_pasta', 'drive_renomear', 'drive_mover', 'sistema_criar_tarefa', 'sistema_concluir_tarefa', 'sistema_atribuir_tarefa', 'sistema_gerar_daily', 'sistema_marcar_daily', 'sistema_criar_comunicado', 'sistema_resolver_comunicado', 'sistema_criar_viagem', 'sistema_adicionar_servico', 'sistema_registrar_negociacao', 'sistema_criar_fornecedor'));--> statement-breakpoint
ALTER TABLE "chat_acoes" ADD CONSTRAINT "chat_acoes_viagem_coerente" CHECK (("chat_acoes"."tipo" IN ('trello_criar_cartao', 'sistema_criar_comunicado', 'sistema_resolver_comunicado', 'sistema_criar_viagem', 'sistema_criar_fornecedor')) = ("chat_acoes"."viagem_id" IS NULL));--> statement-breakpoint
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

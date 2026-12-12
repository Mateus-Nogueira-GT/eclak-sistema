-- Revisão de 11/12/2026: a ECLAK tem uma filial só (Rondonópolis, centro de custo MT). Os enums `filial` e
-- `centro_custo` continuam com RS (tirar valor de enum no Postgres não é seguro); o app grava só Rondonópolis/MT e o
-- que estava em RS passa para Rondonópolis/MT. O livro de movimentos do estoque não muda (histórico).
UPDATE "usuarios" SET "filial" = 'Rondonópolis' WHERE "filial" = 'RS';--> statement-breakpoint
UPDATE "clientes" SET "filial" = 'Rondonópolis' WHERE "filial" = 'RS';--> statement-breakpoint
UPDATE "viagens" SET "filial" = 'Rondonópolis' WHERE "filial" = 'RS';--> statement-breakpoint
UPDATE "lancamentos" SET "centro" = 'MT' WHERE "centro" = 'RS';--> statement-breakpoint
UPDATE "cartoes_corporativos" SET "centro" = 'MT' WHERE "centro" = 'RS';--> statement-breakpoint
UPDATE "caixas_experiencia" SET "filial" = 'MT' WHERE "filial" = 'RS';--> statement-breakpoint
-- Estoque: o saldo de RS soma no de MT, com o custo médio ponderado pelas quantidades.
INSERT INTO "estoque_saldos" ("produto_id", "filial", "quantidade", "custo_medio")
SELECT rs."produto_id", 'MT', 0, rs."custo_medio" FROM "estoque_saldos" rs
WHERE rs."filial" = 'RS' AND NOT EXISTS (
  SELECT 1 FROM "estoque_saldos" mt WHERE mt."produto_id" = rs."produto_id" AND mt."filial" = 'MT'
);--> statement-breakpoint
UPDATE "estoque_saldos" mt SET
  "quantidade" = mt."quantidade" + rs."quantidade",
  "custo_medio" = CASE
    WHEN mt."quantidade" + rs."quantidade" = 0 THEN mt."custo_medio"
    ELSE round((mt."quantidade"::numeric * mt."custo_medio" + rs."quantidade"::numeric * rs."custo_medio") / (mt."quantidade" + rs."quantidade"))::bigint
  END
FROM "estoque_saldos" rs
WHERE rs."produto_id" = mt."produto_id" AND mt."filial" = 'MT' AND rs."filial" = 'RS';--> statement-breakpoint
DELETE FROM "estoque_saldos" WHERE "filial" = 'RS';--> statement-breakpoint
UPDATE "produtos_estoque" SET "minimo_mt" = "minimo_mt" + "minimo_rs", "minimo_rs" = 0 WHERE "minimo_rs" > 0;

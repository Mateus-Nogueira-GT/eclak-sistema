CREATE TABLE "reservas_operadora_memoria" (
	"operadora" text NOT NULL,
	"reserva_id" text NOT NULL,
	"incompleta" boolean DEFAULT false NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservas_operadora_memoria_pk" PRIMARY KEY("operadora","reserva_id")
);
--> statement-breakpoint
CREATE TABLE "reservas_operadora_restricoes" (
	"operadora" text NOT NULL,
	"reserva_id" text NOT NULL,
	"url_hash" text NOT NULL,
	"tipo" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservas_operadora_restricoes_pk" PRIMARY KEY("operadora","reserva_id","url_hash"),
	CONSTRAINT "reservas_operadora_restricoes_tipo" CHECK ("reservas_operadora_restricoes"."tipo" IN ('confirmacao', 'contrato', 'recibo'))
);
--> statement-breakpoint
-- RLS ligado, sem políticas para anon/authenticated (acesso só pelo servidor), como as outras tabelas da integração.
ALTER TABLE "reservas_operadora_memoria" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "reservas_operadora_restricoes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
-- A memória que estava nas linhas de arquivo de cada vínculo passa para a reserva, antes de as colunas saírem.
INSERT INTO "reservas_operadora_restricoes" ("operadora", "reserva_id", "url_hash", "tipo")
SELECT DISTINCT ON (v."operadora", v."reserva_id", a."url_hash") v."operadora", v."reserva_id", a."url_hash", a."tipo"
FROM "reservas_operadora_arquivos" a
JOIN "reservas_operadora" v ON v."id" = a."reserva_operadora_id"
WHERE a."tipo" <> 'voucher'
ORDER BY v."operadora", v."reserva_id", a."url_hash"
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "reservas_operadora_memoria" ("operadora", "reserva_id", "incompleta")
SELECT "operadora", "reserva_id", bool_or("arquivos_incompletos")
FROM "reservas_operadora"
GROUP BY "operadora", "reserva_id"
HAVING bool_or("arquivos_incompletos")
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- As linhas que só guardavam a memória (fora da lista) não são arquivos: saem (a memória já está na tabela nova).
DELETE FROM "reservas_operadora_arquivos" WHERE "fora_da_lista";--> statement-breakpoint
ALTER TABLE "reservas_operadora" DROP COLUMN "arquivos_incompletos";--> statement-breakpoint
ALTER TABLE "reservas_operadora_arquivos" DROP COLUMN "fora_da_lista";
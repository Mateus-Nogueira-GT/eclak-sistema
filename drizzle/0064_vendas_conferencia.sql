ALTER TABLE "vendas" DROP CONSTRAINT "vendas_fatura_documento";--> statement-breakpoint
ALTER TABLE "vendas" ALTER COLUMN "fatura_nome" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "vendas" ALTER COLUMN "fatura_documento" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "vendas" ADD COLUMN "conferida_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "vendas" ADD COLUMN "conferida_por" uuid;--> statement-breakpoint
ALTER TABLE "vendas" ADD CONSTRAINT "vendas_conferida_por_usuarios_id_fk" FOREIGN KEY ("conferida_por") REFERENCES "public"."usuarios"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendas" ADD CONSTRAINT "vendas_conferida_completa" CHECK ("vendas"."conferida_em" IS NULL OR ("vendas"."fatura_nome" IS NOT NULL AND "vendas"."fatura_documento" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "vendas" ADD CONSTRAINT "vendas_conferida_por" CHECK ("vendas"."conferida_por" IS NULL OR "vendas"."conferida_em" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "vendas" ADD CONSTRAINT "vendas_fatura_documento" CHECK ("vendas"."fatura_documento" IS NULL OR "vendas"."fatura_documento" ~ '^(\d{11}|\d{14})$');--> statement-breakpoint
-- Vendas existentes já eram registradas com todos os dados de faturamento.
UPDATE "vendas" SET "conferida_em" = "criado_em";--> statement-breakpoint
CREATE INDEX "vendas_a_completar_idx" ON "vendas" USING btree ("aceite_em") WHERE "vendas"."conferida_em" IS NULL;

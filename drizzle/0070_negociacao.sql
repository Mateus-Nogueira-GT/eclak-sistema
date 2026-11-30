CREATE TABLE "negociacoes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"viagem_id" uuid NOT NULL,
	"venda_id" uuid NOT NULL,
	"motivo" text NOT NULL,
	"situacao" "situacao_negociacao" DEFAULT 'aberta' NOT NULL,
	"foto" jsonb NOT NULL,
	"passageiros" uuid[],
	"versao_id" uuid,
	"aberta_por" uuid NOT NULL,
	"aberta_em" timestamp with time zone DEFAULT now() NOT NULL,
	"encerrada_por" uuid,
	"encerrada_em" timestamp with time zone,
	CONSTRAINT "negociacoes_motivo" CHECK (char_length("negociacoes"."motivo") BETWEEN 10 AND 1000),
	CONSTRAINT "negociacoes_encerrada" CHECK (("negociacoes"."situacao" IN ('aplicada', 'desistida')) = ("negociacoes"."encerrada_em" IS NOT NULL))
);
--> statement-breakpoint
DROP INDEX "contas_pagar_viagem_item_ativa_unico";--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "tipo" "tipo_versao" DEFAULT 'revisao_interna' NOT NULL;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "motivo" text;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "venda_id" uuid;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "aprovada_automaticamente" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "margem_minima_pct" numeric(6, 3);--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "conferida_por" uuid;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "conferida_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "nota_conferencia" text;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "aplicada_por" uuid;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "aplicada_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD COLUMN "aplicacao" jsonb;--> statement-breakpoint
-- Migração de dados (spec §5.1, N18), antes dos CHECKs: as versões de "nova forma" viram negociação com o cliente, já conferidas (sem autor). As demais ficam revisao_interna (default).
UPDATE "versoes_precificacao" SET "tipo" = 'negociacao_cliente', "motivo" = CASE WHEN "alteracao" IS NULL OR btrim("alteracao") = '' THEN 'Nova forma de pagamento acordada com o cliente' ELSE left("alteracao", 1000) END, "conferida_em" = now(), "conferida_por" = NULL WHERE "resultado"->>'origem' = 'nova_forma';--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD COLUMN "retirada_versao_id" uuid;--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD COLUMN "retirada_em" timestamp with time zone;--> statement-breakpoint
-- A versão inicial nasce anulável, recebe a versão do aceite (versao_id) e só então fica obrigatória.
ALTER TABLE "vendas" ADD COLUMN "versao_inicial_id" uuid;--> statement-breakpoint
UPDATE "vendas" SET "versao_inicial_id" = "versao_id";--> statement-breakpoint
ALTER TABLE "vendas" ALTER COLUMN "versao_inicial_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "negociacoes" ADD CONSTRAINT "negociacoes_viagem_id_viagens_id_fk" FOREIGN KEY ("viagem_id") REFERENCES "public"."viagens"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "negociacoes" ADD CONSTRAINT "negociacoes_venda_id_vendas_id_fk" FOREIGN KEY ("venda_id") REFERENCES "public"."vendas"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "negociacoes" ADD CONSTRAINT "negociacoes_versao_id_versoes_precificacao_id_fk" FOREIGN KEY ("versao_id") REFERENCES "public"."versoes_precificacao"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "negociacoes" ADD CONSTRAINT "negociacoes_aberta_por_usuarios_id_fk" FOREIGN KEY ("aberta_por") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "negociacoes" ADD CONSTRAINT "negociacoes_encerrada_por_usuarios_id_fk" FOREIGN KEY ("encerrada_por") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "negociacoes_em_andamento_unico" ON "negociacoes" USING btree ("viagem_id") WHERE "negociacoes"."situacao" IN ('aberta', 'enviada');--> statement-breakpoint
-- À mão: o drizzle não conhece esta FK (vendas.ts importa viagens.ts; a referência criaria um ciclo de módulos).
ALTER TABLE "versoes_precificacao" ADD CONSTRAINT "versoes_precificacao_venda_id_vendas_id_fk" FOREIGN KEY ("venda_id") REFERENCES "public"."vendas"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD CONSTRAINT "versoes_precificacao_conferida_por_usuarios_id_fk" FOREIGN KEY ("conferida_por") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD CONSTRAINT "versoes_precificacao_aplicada_por_usuarios_id_fk" FOREIGN KEY ("aplicada_por") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_pagar" ADD CONSTRAINT "contas_pagar_retirada_versao_id_versoes_precificacao_id_fk" FOREIGN KEY ("retirada_versao_id") REFERENCES "public"."versoes_precificacao"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendas" ADD CONSTRAINT "vendas_versao_inicial_id_versoes_precificacao_id_fk" FOREIGN KEY ("versao_inicial_id") REFERENCES "public"."versoes_precificacao"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contas_pagar_viagem_item_ativa_unico" ON "contas_pagar" USING btree ("viagem_id","item_id") WHERE "contas_pagar"."excluido_em" IS NULL AND "contas_pagar"."retirada_versao_id" IS NULL;--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD CONSTRAINT "versoes_negociacao_motivo" CHECK ("versoes_precificacao"."tipo" <> 'negociacao_cliente' OR ("versoes_precificacao"."motivo" IS NOT NULL AND char_length("versoes_precificacao"."motivo") BETWEEN 1 AND 1000));--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD CONSTRAINT "versoes_aprovada_automaticamente" CHECK (NOT "versoes_precificacao"."aprovada_automaticamente" OR ("versoes_precificacao"."status" = 'aprovada' AND "versoes_precificacao"."decidido_por" IS NULL AND "versoes_precificacao"."decidido_em" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD CONSTRAINT "versoes_conferida" CHECK ("versoes_precificacao"."conferida_por" IS NULL OR "versoes_precificacao"."conferida_em" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD CONSTRAINT "versoes_aplicada" CHECK ("versoes_precificacao"."aplicada_em" IS NULL OR "versoes_precificacao"."venda_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "versoes_precificacao" ADD CONSTRAINT "versoes_nota_conferencia" CHECK ("versoes_precificacao"."nota_conferencia" IS NULL OR char_length("versoes_precificacao"."nota_conferencia") <= 500);
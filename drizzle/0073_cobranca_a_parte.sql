ALTER TABLE "versoes_precificacao" ADD COLUMN "cobranca_a_parte" jsonb;--> statement-breakpoint
ALTER TABLE "parcelas_receber" ADD COLUMN "a_parte" boolean DEFAULT false NOT NULL;
ALTER TABLE "faturas" DROP CONSTRAINT "faturas_venda_unico";--> statement-breakpoint
ALTER TABLE "faturas" ADD COLUMN "cancelada_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "faturas" ADD COLUMN "cancelada_por" uuid;--> statement-breakpoint
ALTER TABLE "faturas" ADD COLUMN "motivo_cancelamento" text;--> statement-breakpoint
ALTER TABLE "faturas" ADD CONSTRAINT "faturas_cancelada_por_usuarios_id_fk" FOREIGN KEY ("cancelada_por") REFERENCES "public"."usuarios"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "faturas_venda_ativa_unico" ON "faturas" USING btree ("venda_id") WHERE "faturas"."cancelada_em" IS NULL;--> statement-breakpoint
CREATE INDEX "faturas_emitida_em_idx" ON "faturas" USING btree ("emitida_em");--> statement-breakpoint
ALTER TABLE "faturas" ADD CONSTRAINT "faturas_cancelamento" CHECK (("faturas"."cancelada_em" IS NULL AND "faturas"."cancelada_por" IS NULL AND "faturas"."motivo_cancelamento" IS NULL) OR ("faturas"."cancelada_em" IS NOT NULL AND "faturas"."cancelada_por" IS NOT NULL AND "faturas"."motivo_cancelamento" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "faturas" ADD CONSTRAINT "faturas_motivo_cancelamento" CHECK ("faturas"."motivo_cancelamento" IS NULL OR char_length("faturas"."motivo_cancelamento") BETWEEN 5 AND 500);
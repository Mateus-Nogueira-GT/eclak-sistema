CREATE TABLE "reservas_operadora" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operadora" text NOT NULL,
	"reserva_id" text NOT NULL,
	"viagem_id" uuid NOT NULL,
	"status" text NOT NULL,
	"tipo" text,
	"criada_na_operadora" timestamp with time zone,
	"nomes" text[] DEFAULT '{}'::text[] NOT NULL,
	"moeda" text,
	"valor_total" bigint,
	"vinculada_por" uuid NOT NULL,
	"vinculada_em" timestamp with time zone DEFAULT now() NOT NULL,
	"desvinculada_por" uuid,
	"desvinculada_em" timestamp with time zone,
	"consultada_em" timestamp with time zone,
	"erro_consulta" text,
	CONSTRAINT "reservas_operadora_operadora" CHECK ("reservas_operadora"."operadora" IN ('newage')),
	CONSTRAINT "reservas_operadora_reserva_id" CHECK ("reservas_operadora"."reserva_id" ~ '^[0-9]+$'),
	CONSTRAINT "reservas_operadora_desvinculo" CHECK (("reservas_operadora"."desvinculada_em" IS NULL) = ("reservas_operadora"."desvinculada_por" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "reservas_operadora_arquivos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reserva_operadora_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"url_hash" text NOT NULL,
	"url_origem" text NOT NULL,
	"caminho" text,
	"mime" text,
	"tamanho" integer,
	"baixado_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservas_operadora_arquivos_caminho_unique" UNIQUE("caminho"),
	CONSTRAINT "reservas_operadora_arquivos_hash_unico" UNIQUE("reserva_operadora_id","url_hash"),
	CONSTRAINT "reservas_operadora_arquivos_tipo" CHECK ("reservas_operadora_arquivos"."tipo" IN ('voucher', 'confirmacao', 'contrato', 'recibo')),
	CONSTRAINT "reservas_operadora_arquivos_url_https" CHECK ("reservas_operadora_arquivos"."url_origem" LIKE 'https://%')
);
--> statement-breakpoint
CREATE TABLE "reservas_operadora_servicos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reserva_operadora_id" uuid NOT NULL,
	"chave" text NOT NULL,
	"ordem" integer NOT NULL,
	"categoria" text NOT NULL,
	"descricao" text NOT NULL,
	"inicio" date,
	"fim" date,
	"status" text,
	"localizador" text,
	"moeda" text,
	"valor_net" bigint,
	"valor_venda" bigint,
	"comissao" bigint,
	"item_id" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservas_operadora_servicos_chave_unica" UNIQUE("reserva_operadora_id","chave"),
	CONSTRAINT "reservas_operadora_servicos_categoria" CHECK ("reservas_operadora_servicos"."categoria" IN ('hotel', 'transfer', 'passeio', 'seguro', 'aereo', 'ingresso', 'veiculo', 'trem', 'experiencia', 'chip', 'outro'))
);
--> statement-breakpoint
ALTER TABLE "reservas_operadora" ADD CONSTRAINT "reservas_operadora_viagem_id_viagens_id_fk" FOREIGN KEY ("viagem_id") REFERENCES "public"."viagens"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_operadora" ADD CONSTRAINT "reservas_operadora_vinculada_por_usuarios_id_fk" FOREIGN KEY ("vinculada_por") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_operadora" ADD CONSTRAINT "reservas_operadora_desvinculada_por_usuarios_id_fk" FOREIGN KEY ("desvinculada_por") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_operadora_arquivos" ADD CONSTRAINT "reservas_operadora_arquivos_reserva_operadora_id_reservas_operadora_id_fk" FOREIGN KEY ("reserva_operadora_id") REFERENCES "public"."reservas_operadora"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_operadora_servicos" ADD CONSTRAINT "reservas_operadora_servicos_reserva_operadora_id_reservas_operadora_id_fk" FOREIGN KEY ("reserva_operadora_id") REFERENCES "public"."reservas_operadora"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_operadora_servicos" ADD CONSTRAINT "reservas_operadora_servicos_item_id_itens_viagem_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."itens_viagem"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "reservas_operadora_ativa_unica" ON "reservas_operadora" USING btree ("operadora","reserva_id") WHERE "reservas_operadora"."desvinculada_em" IS NULL;--> statement-breakpoint
CREATE INDEX "reservas_operadora_viagem_idx" ON "reservas_operadora" USING btree ("viagem_id");--> statement-breakpoint
CREATE INDEX "reservas_operadora_servicos_item_idx" ON "reservas_operadora_servicos" USING btree ("item_id");
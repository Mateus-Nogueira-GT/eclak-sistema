CREATE TABLE "conector_clientes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" text NOT NULL,
	"nome" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conector_clientes_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "conector_codigos" (
	"codigo_hash" text PRIMARY KEY NOT NULL,
	"cliente_id" uuid NOT NULL,
	"usuario_id" uuid NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"scope" text NOT NULL,
	"resource" text NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"usado_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conector_concessoes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"usuario_id" uuid NOT NULL,
	"cliente_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"resource" text NOT NULL,
	"criada_em" timestamp with time zone DEFAULT now() NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"revogada_em" timestamp with time zone,
	"revogada_por" uuid,
	"ultimo_uso_em" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "conector_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"concessao_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"usado_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conector_tokens_tipo_check" CHECK ("conector_tokens"."tipo" in ('acesso', 'renovacao'))
);
--> statement-breakpoint
CREATE TABLE "pesquisas_hoteis" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"viagem_id" uuid NOT NULL,
	"operadora" text NOT NULL,
	"data_cotacao" date,
	"resumo" text NOT NULL,
	"fichas" jsonb NOT NULL,
	"criada_por" uuid NOT NULL,
	"criada_em" timestamp with time zone DEFAULT now() NOT NULL,
	"excluida_em" timestamp with time zone,
	"excluida_por" uuid
);
--> statement-breakpoint
ALTER TABLE "conector_codigos" ADD CONSTRAINT "conector_codigos_cliente_id_conector_clientes_id_fk" FOREIGN KEY ("cliente_id") REFERENCES "public"."conector_clientes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conector_codigos" ADD CONSTRAINT "conector_codigos_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conector_concessoes" ADD CONSTRAINT "conector_concessoes_usuario_id_usuarios_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conector_concessoes" ADD CONSTRAINT "conector_concessoes_cliente_id_conector_clientes_id_fk" FOREIGN KEY ("cliente_id") REFERENCES "public"."conector_clientes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conector_concessoes" ADD CONSTRAINT "conector_concessoes_revogada_por_usuarios_id_fk" FOREIGN KEY ("revogada_por") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conector_tokens" ADD CONSTRAINT "conector_tokens_concessao_id_conector_concessoes_id_fk" FOREIGN KEY ("concessao_id") REFERENCES "public"."conector_concessoes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pesquisas_hoteis" ADD CONSTRAINT "pesquisas_hoteis_viagem_id_viagens_id_fk" FOREIGN KEY ("viagem_id") REFERENCES "public"."viagens"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pesquisas_hoteis" ADD CONSTRAINT "pesquisas_hoteis_criada_por_usuarios_id_fk" FOREIGN KEY ("criada_por") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pesquisas_hoteis" ADD CONSTRAINT "pesquisas_hoteis_excluida_por_usuarios_id_fk" FOREIGN KEY ("excluida_por") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conector_concessoes_usuario_idx" ON "conector_concessoes" USING btree ("usuario_id");--> statement-breakpoint
CREATE INDEX "pesquisas_hoteis_viagem_idx" ON "pesquisas_hoteis" USING btree ("viagem_id","criada_em");
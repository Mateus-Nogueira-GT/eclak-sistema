-- RLS ligado, sem políticas para anon/authenticated (acesso só pelo servidor).
ALTER TABLE "conector_clientes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conector_codigos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conector_concessoes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conector_tokens" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "pesquisas_hoteis" ENABLE ROW LEVEL SECURITY;

-- RLS ligado, sem políticas para anon/authenticated (acesso só pelo servidor).
ALTER TABLE "reservas_operadora" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "reservas_operadora_servicos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "reservas_operadora_arquivos" ENABLE ROW LEVEL SECURITY;

-- RLS ligado, sem políticas para anon/authenticated (acesso só pelo servidor).
ALTER TABLE "negociacoes" ENABLE ROW LEVEL SECURITY;

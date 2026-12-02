/**
 * Link de nova senha pelo terminal: npx tsx scripts/link-nova-senha.ts <email>
 * Saída para quando não há outro Diretor na tela (ex.: o único Diretor perdeu o primeiro link ou esqueceu a senha).
 * Lê DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e NEXT_PUBLIC_SITE_URL do
 * ambiente ou de .env.local. Variáveis passadas na linha de comando têm prioridade: o dotenv
 * não sobrescreve o que já está definido.
 * Só para um usuário que existe e está ativo. Não envia e-mail: mostra o link no terminal, uma vez, para ser
 * enviado à pessoa (que cria a senha pelo link). O link é uma credencial: não é gravado em lugar nenhum (nem banco,
 * nem auditoria, nem log). Gerar outro invalida o anterior.
 */
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";

config({ path: ".env.local", quiet: true });

async function main() {
  const [emailBruto] = process.argv.slice(2);
  if (!emailBruto?.trim()) {
    console.error("Uso: npx tsx scripts/link-nova-senha.ts <email>");
    process.exit(1);
  }
  const email = emailBruto.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    console.error("E-mail inválido");
    process.exit(1);
  }
  const { DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SITE_URL } =
    process.env;
  if (!DATABASE_URL || !NEXT_PUBLIC_SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !NEXT_PUBLIC_SITE_URL) {
    console.error(
      "Faltam DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY ou NEXT_PUBLIC_SITE_URL",
    );
    process.exit(1);
  }
  const confirmar = `${NEXT_PUBLIC_SITE_URL.replace(/\/+$/, "")}/auth/confirmar`;

  const sql = postgres(DATABASE_URL, { prepare: false, max: 1 });
  const admin = createClient(NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  try {
    const [u] = await sql<{ ativo: boolean }[]>`select ativo from usuarios where lower(email) = ${email} limit 1`;
    if (!u) {
      console.error("Usuário não encontrado. Novos usuários são criados pelo Diretor, na tela Usuários.");
      process.exit(1);
    }
    if (!u.ativo) {
      console.error("Usuário desativado: reative-o antes de gerar o link.");
      process.exit(1);
    }
    const { data, error } = await admin.auth.admin.generateLink({
      type: "recovery",
      email,
      options: { redirectTo: confirmar },
    });
    const token = data?.properties?.hashed_token;
    if (error || !token) {
      console.error(`Falha ao gerar o link: ${error?.message ?? "sem token"}`);
      process.exit(1);
    }
    console.log(`Link de nova senha (${email}). Envie para a pessoa; ele vale por tempo limitado e só uma vez:`);
    console.log(`${confirmar}?token_hash=${encodeURIComponent(token)}&type=recovery`);
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

/**
 * Cria o primeiro Diretor: npx tsx scripts/criar-diretor.ts "<nome>" <email>
 * Lê DATABASE_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e NEXT_PUBLIC_SITE_URL do
 * ambiente ou de .env.local. Variáveis passadas na linha de comando têm prioridade: o dotenv
 * não sobrescreve o que já está definido.
 * Recusa se já existir Diretor ativo. Não envia e-mail: mostra o link de convite no terminal, uma vez, para ser
 * enviado à pessoa (que define a senha pelo link). O link é uma credencial: não é gravado em lugar nenhum.
 */
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";

config({ path: ".env.local", quiet: true });

async function main() {
  const [nome, emailBruto] = process.argv.slice(2);
  if (!nome?.trim() || !emailBruto?.trim()) {
    console.error('Uso: npx tsx scripts/criar-diretor.ts "<nome>" <email>');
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
    const [{ n }] = await sql<{ n: number }[]>`
      select count(*)::int as n from usuarios where perfil = 'diretor' and ativo`;
    if (n > 0) {
      console.error("Já existe um Diretor ativo. Novos usuários são criados pelo Diretor, na tela Usuários.");
      process.exit(1);
    }
    const { data, error } = await admin.auth.admin.generateLink({
      type: "invite",
      email,
      options: { redirectTo: confirmar },
    });
    const token = data?.properties?.hashed_token;
    if (error || !data.user || !token) {
      console.error(`Falha ao gerar o convite: ${error?.message}`);
      process.exit(1);
    }
    try {
      await sql.begin(async (tx) => {
        await tx`
          insert into usuarios (id, nome, email, perfil, filial, ativo)
          values (${data.user.id}, ${nome.trim()}, ${email}, 'diretor', 'Rondonópolis', true)`;
        await tx`
          insert into auditoria (usuario_id, tabela, registro_id, acao, depois)
          values (${data.user.id}, 'usuarios', ${data.user.id}, 'criar',
                  ${sql.json({ nome: nome.trim(), email, perfil: "diretor", filial: "Rondonópolis", ativo: true })})`;
      });
    } catch (e) {
      const [existe] = await sql`select 1 from usuarios where id = ${data.user.id}`;
      if (!existe) {
        try {
          await admin.auth.admin.deleteUser(data.user.id);
        } catch (e2) {
          console.error("Falha ao remover usuário de auth na compensação", e2);
        }
      }
      throw e;
    }
    console.log(`Diretor criado (${email}). Envie este link para a pessoa; ele vale por tempo limitado e só uma vez:`);
    console.log(`${confirmar}?token_hash=${token}&type=invite`);
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

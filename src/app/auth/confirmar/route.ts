import type { EmailOtpType } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/server/db/client";
import { usuarios } from "@/server/db/schema";
import { supabaseServidor } from "@/server/supabase";

const TIPOS: EmailOtpType[] = ["invite", "recovery"];

function tipoValido(t: string | null): t is "invite" | "recovery" {
  return t !== null && (TIPOS as string[]).includes(t);
}

/**
 * Location relativo: num servidor ligado em 0.0.0.0 (Railway, standalone) a URL da requisição
 * traz o host de bind, e um destino absoluto mandaria o navegador para https://0.0.0.0:<porta>.
 * Os cookies gravados pelo cliente SSR (via `cookies()`) vão nesta mesma resposta.
 */
function irPara(caminho: string) {
  return new NextResponse(null, { status: 303, headers: { Location: caminho, "Cache-Control": "no-store" } });
}

function escaparHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * Página do link com o botão "Criar minha senha". Não valida nem gasta o token: só o POST do botão o faz.
 * HTML próprio (a rota não passa pelo layout do app), com as cores e a fonte do sistema.
 */
function pagina(tokenHash: string, tipo: "invite" | "recovery") {
  const titulo = tipo === "invite" ? "Bem-vindo ao sistema da ECLAK" : "Nova senha";
  const texto =
    tipo === "invite"
      ? "Você foi convidado para o sistema interno da ECLAK. Toque no botão para criar a sua senha."
      : "Toque no botão para criar a sua nova senha.";
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Criar minha senha · ECLAK Viagens</title>
<style>
  :root { --verde: #2E5C71; --terracota: #C84B1C; --texto: #333132; --cinza: #6B7A86; --linha: #E1E3E5; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; background: #fff; color: var(--texto);
    font-family: "Hanken Grotesk", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; font-size: 15px; }
  header { border-bottom: 1px solid var(--linha); }
  header div { max-width: 1120px; margin: 0 auto; height: 64px; display: flex; align-items: center; justify-content: space-between; padding: 0 16px; }
  header img { height: 34px; width: auto; }
  header span { font-size: 13px; color: var(--cinza); }
  main { flex: 1; width: 100%; max-width: 432px; margin: 0 auto; padding: 48px 16px; }
  .cartao { border-top: 2px solid var(--verde); padding-top: 32px; }
  h1 { margin: 0; font-size: 20px; font-weight: 700; }
  p { margin: 12px 0 0; font-size: 15px; line-height: 1.5; color: var(--cinza); }
  button { margin-top: 28px; width: 100%; cursor: pointer; border: 0; border-radius: 5px; background: var(--terracota);
    padding: 14px 0; font: inherit; font-size: 15px; font-weight: 700; color: #fff; }
  button:hover { filter: brightness(0.95); }
  button:disabled { opacity: 0.6; cursor: default; }
  footer { border-top: 1px solid var(--linha); }
  footer p { max-width: 1120px; margin: 0 auto; padding: 20px 16px; font-size: 13px; }
</style>
</head>
<body>
<header><div><img src="/logo-eclak.png" alt="ECLAK Viagens"><span>Acesso restrito à equipe</span></div></header>
<main>
  <div class="cartao">
    <h1>${titulo}</h1>
    <p>${texto}</p>
    <form method="post" action="/auth/confirmar" onsubmit="this.querySelector('button').disabled=true">
      <input type="hidden" name="token_hash" value="${escaparHtml(tokenHash)}">
      <input type="hidden" name="type" value="${tipo}">
      <button type="submit">Criar minha senha</button>
    </form>
  </div>
</main>
<footer><p>Rua Artur de Almeida, 343, Rondonópolis – MT. eclak.com.br</p></footer>
</body>
</html>`;
  return new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });
}

/**
 * Destino do link de convite e de nova senha que o Diretor copia e manda (ex.: pelo WhatsApp)
 * (`/auth/confirmar?token_hash=…&type=invite|recovery`). O GET só mostra a página com o botão: a prévia
 * do WhatsApp (e de outros apps ou antivírus) abre o link sozinha e não pode gastar o token, que vale uma vez.
 * O HEAD (derivado do GET pelo Next) também não gasta.
 */
export async function GET(request: NextRequest) {
  const tokenHash = request.nextUrl.searchParams.get("token_hash");
  const tipo = request.nextUrl.searchParams.get("type");
  if (!tokenHash || !tipoValido(tipo)) return irPara("/login?erro=link");
  return pagina(tokenHash, tipo);
}

/** O botão "Criar minha senha": valida o token, abre a sessão (cookies) e leva a pessoa a criar a senha. */
export async function POST(request: NextRequest) {
  let tokenHash: string | null = null;
  let tipo: string | null = null;
  try {
    const corpo = await request.formData();
    const t = corpo.get("token_hash");
    const y = corpo.get("type");
    tokenHash = typeof t === "string" ? t : null;
    tipo = typeof y === "string" ? y : null;
  } catch {
    // Corpo que não é formulário: cai no erro do link.
  }

  if (tokenHash && tipoValido(tipo)) {
    const supabase = await supabaseServidor();
    const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: tipo });
    if (!error) {
      if (data.user) {
        const [u] = await db.select({ ativo: usuarios.ativo }).from(usuarios).where(eq(usuarios.id, data.user.id)).limit(1);
        if (u && !u.ativo) {
          await supabase.auth.signOut();
          return irPara("/login?erro=link");
        }
      }
      return irPara("/definir-senha");
    }
  }
  return irPara("/login?erro=link");
}

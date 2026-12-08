import { receberNotificacao } from "@/server/integracoes/wooba-notificacao";

// Notification Url do Sales da Wooba (Sakura). Fica fora do proxy de sessão (src/server/proxy-caminhos.ts); a
// autorização é o segredo do caminho. Fase 1: valida e responde 202; a importação da venda é a fase 2
// (docs/superpowers/specs/2026-12-08-integracao-wooba-design.md).
export async function POST(request: Request, ctx: RouteContext<"/api/wooba/notificacao/[segredo]">): Promise<Response> {
  const { segredo } = await ctx.params;
  let corpo: unknown = null;
  try {
    corpo = await request.json();
  } catch {
    corpo = null;
  }
  const r = receberNotificacao(segredo, corpo);
  return Response.json(r.corpo, { status: r.status });
}

export function GET(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

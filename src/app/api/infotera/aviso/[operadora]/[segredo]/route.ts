import { after } from "next/server";
import { OPERADORAS_INFOTERA } from "@/domain/infotera";
import { receberAvisoInfotera } from "@/server/integracoes/infotera-aviso";
import { vinculoAtivo } from "@/server/infotera/aviso";
import { sincronizarVinculo } from "@/server/infotera/sincronizar";

// Aviso de status da Infotravel. Fica fora do proxy de sessão (src/server/proxy-caminhos.ts); a autorização é o
// segredo do caminho. Responde na hora, sem corpo; a consulta da reserva roda depois da resposta. Nunca loga o
// caminho, o segredo nem a URL: só o nome do erro.
export function GET(request: Request, ctx: RouteContext<"/api/infotera/aviso/[operadora]/[segredo]">): Promise<Response> {
  return tratar(request, ctx);
}

async function tratar(request: Request, ctx: RouteContext<"/api/infotera/aviso/[operadora]/[segredo]">): Promise<Response> {
  const { operadora, segredo } = await ctx.params;
  const reserva = new URL(request.url).searchParams.get("reserva");
  const r = receberAvisoInfotera(operadora, segredo, reserva);
  if (r.status === 200 && r.reservaId) {
    const op = OPERADORAS_INFOTERA.find((o) => o === operadora)!;
    const reservaId = r.reservaId;
    after(async () => {
      try {
        const id = await vinculoAtivo(op, reservaId);
        if (id) await sincronizarVinculo(id);
      } catch (e) {
        console.error("infotera-aviso: falha ao sincronizar", e instanceof Error ? e.name : "erro");
      }
    });
  }
  return new Response(null, { status: r.status });
}

export function POST(): Response {
  return new Response(null, { status: 405, headers: { Allow: "GET" } });
}

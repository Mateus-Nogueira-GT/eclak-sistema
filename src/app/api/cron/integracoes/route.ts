import { exigirCron } from "@/server/cron";
import { limparChat } from "@/server/ia/limpeza";
import { sincronizarReservas } from "@/server/infotera/sincronizar";
import { configInfotera } from "@/server/integracoes/config";
import { processarFila } from "@/server/integracoes/fila";

// Chamado pelo serviço cron do Railway: `POST` com `Authorization: Bearer <CRON_SECRET>`. Manda o que está na fila
// das integrações (pendentes cuja próxima tentativa chegou), limpa propostas/anexos vencidos do chat e, com a
// Infotera (New Age) configurada, consulta as reservas vinculadas às viagens.
export async function POST(request: Request): Promise<Response> {
  const recusa = exigirCron(request);
  if (recusa) return recusa;
  const r = await processarFila();
  const limpeza = await limparChat();
  const infotera = configInfotera("newage") ? { infotera: await sincronizarReservas() } : {};
  return Response.json({ ...r, ...limpeza, ...infotera });
}

export function GET(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

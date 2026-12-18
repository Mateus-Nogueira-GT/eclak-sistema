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
  const infotera = configInfotera("newage") ? { infotera: await consultarInfotera() } : {};
  return Response.json({ ...r, ...limpeza, ...infotera });
}

/**
 * A consulta das reservas não derruba a rota depois que a fila e a limpeza já rodaram. Ela tem prazo próprio
 * (`PRAZO_CONSULTA_MS`) e para sozinha com credencial recusada, limite de uso ou rede caída (`interrompida`).
 */
async function consultarInfotera(): Promise<Awaited<ReturnType<typeof sincronizarReservas>> | { erro: "servidor" }> {
  try {
    return await sincronizarReservas();
  } catch (e) {
    const x = e as { code?: string; cause?: { code?: string } } | null;
    console.error("Falha na consulta periódica da Infotera", { code: x?.cause?.code ?? x?.code ?? "desconhecido" });
    return { erro: "servidor" };
  }
}

export function GET(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

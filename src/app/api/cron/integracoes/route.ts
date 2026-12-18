import { exigirCron } from "@/server/cron";
import { limparClientesSemConcessao, limparCodigosETokensVencidos } from "@/server/conector/oauth";
import { limparChat } from "@/server/ia/limpeza";
import { PRAZO_CONSULTA_MS, sincronizarReservas } from "@/server/infotera/sincronizar";
import { configInfotera } from "@/server/integracoes/config";
import { processarFila } from "@/server/integracoes/fila";

// Chamado pelo serviço cron do Railway: `POST` com `Authorization: Bearer <CRON_SECRET>`. Manda o que está na fila
// das integrações (pendentes cuja próxima tentativa chegou), limpa propostas/anexos vencidos do chat e, com a
// Infotera (New Age) configurada, consulta as reservas vinculadas às viagens. Também limpa o Conector do Claude: os
// clientes registrados há mais de 30 dias sem concessão nem código recente, os códigos vencidos há mais de 30 dias e os
// tokens vencidos há mais de 1 dia.
export async function POST(request: Request): Promise<Response> {
  const recusa = exigirCron(request);
  if (recusa) return recusa;
  // O tempo da consulta da Infotera conta daqui: a fila e a limpeza rodam antes e gastam do mesmo prazo.
  const prazoAte = Date.now() + PRAZO_CONSULTA_MS;
  const r = await processarFila();
  const limpeza = await limparChat();
  const infotera = configInfotera("newage") ? { infotera: await consultarInfotera(prazoAte) } : {};
  const conector = { conector: await limparConector() };
  return Response.json({ ...r, ...limpeza, ...infotera, ...conector });
}

/**
 * A consulta das reservas não derruba a rota depois que a fila e a limpeza já rodaram. Ela acaba em `prazoAte`
 * (`PRAZO_CONSULTA_MS` depois do começo da rota) e para sozinha com credencial recusada, limite de uso ou rede caída
 * (`interrompida`).
 */
async function consultarInfotera(prazoAte: number): Promise<Awaited<ReturnType<typeof sincronizarReservas>> | { erro: "servidor" }> {
  try {
    return await sincronizarReservas({ prazoAte });
  } catch (e) {
    const x = e as { code?: string; cause?: { code?: string } } | null;
    console.error("Falha na consulta periódica da Infotera", { code: x?.cause?.code ?? x?.code ?? "desconhecido" });
    return { erro: "servidor" };
  }
}

/** Limpeza do Conector do Claude (clientes sem uso, códigos e tokens vencidos); uma falha aqui não derruba a rota. */
async function limparConector(): Promise<
  { clientesApagados: number; codigosApagados: number; tokensApagados: number } | { erro: "servidor" }
> {
  try {
    const clientesApagados = await limparClientesSemConcessao();
    return { clientesApagados, ...(await limparCodigosETokensVencidos()) };
  } catch (e) {
    const x = e as { code?: string; cause?: { code?: string } } | null;
    console.error("Falha na limpeza do Conector do Claude", { code: x?.cause?.code ?? x?.code ?? "desconhecido" });
    return { erro: "servidor" };
  }
}

export function GET(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

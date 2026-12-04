import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { formatarCodigoCliente } from "@/domain/clientes";
import { chavePasta, nomeDaPasta } from "@/domain/drive";
import { formatarCodigoViagem } from "@/domain/viagens";
import type { Transacao } from "@/server/db/client";
import { clientes, pessoas, viagens } from "@/server/db/schema";
import { estadoIntegracao } from "./config";
import type { PayloadPasta } from "./drive";
import { inserirEnvio, processarDepois, type EventoFila } from "./fila";

// Eventos do sistema que viram envio às integrações (Drive). Rodam na transação do evento (fechar venda); a chamada
// externa fica para depois do commit (`agendarEnvios`). Desligada: nenhuma consulta a mais. O cartão e o checklist do
// Trello saíram em 04/12/2026 (decisão do cliente).

/** Códigos (da viagem e do cliente), titular, destino e datas, lidos na transação (nada de valor nem documento). */
async function dadosDaViagem(tx: Transacao, viagemId: string) {
  const [v] = await tx
    .select({
      seq: viagens.seq,
      destino: viagens.destino,
      inicio: viagens.inicio,
      fim: viagens.fim,
      clienteId: viagens.clienteId,
      clienteCodigo: clientes.codigo,
      grupo: clientes.grupo,
    })
    .from(viagens)
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm)));
  if (!v) return null;
  const [titular] = await tx
    .select({ nome: pessoas.nome })
    .from(pessoas)
    .where(and(eq(pessoas.clienteId, v.clienteId), eq(pessoas.titular, true), isNull(pessoas.removidoEm)))
    .limit(1);
  return {
    codigo: formatarCodigoViagem(v.clienteCodigo, v.seq),
    codigoCliente: formatarCodigoCliente(v.clienteCodigo),
    titular: titular?.nome ?? v.grupo,
    destino: v.destino,
    inicio: v.inicio,
    fim: v.fim,
  };
}

/** Envio `pasta:<viagem>` (pasta-mãe com "Público" e "Uso interno"), sem conferir a configuração; null se a viagem não existe. */
export async function eventoPastaDaViagem(tx: Transacao, viagemId: string): Promise<EventoFila | null> {
  const dados = await dadosDaViagem(tx, viagemId);
  if (!dados) return null;
  // A pasta raiz vem da configuração na hora de processar (não fica no payload).
  const payload: PayloadPasta = { viagemId, nome: nomeDaPasta(dados) };
  return { integracao: "drive", tipo: "pasta_viagem", viagemId, chave: chavePasta(viagemId), payload };
}

/** Venda fechada: envio `pasta:<viagem>` no Drive. Devolve o id do envio criado; null se desligado ou já existia. */
export async function enfileirarPastaDaViagem(tx: Transacao, viagemId: string): Promise<string | null> {
  if (!estadoIntegracao("drive").configurada) return null;
  const evento = await eventoPastaDaViagem(tx, viagemId);
  return evento ? inserirEnvio(tx, evento) : null;
}

/** Depois do commit do evento: manda o que entrou na fila. Nunca lança (o evento já está gravado; o cron repete). */
export function agendarEnvios(): void {
  try {
    processarDepois();
  } catch (e) {
    const codigo = (e as { code?: unknown } | null)?.code;
    console.error(`[integracoes] não agendou os envios: ${typeof codigo === "string" ? codigo : e instanceof Error ? e.name : "desconhecido"}`);
  }
}

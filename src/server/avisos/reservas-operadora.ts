import "server-only";
import { and, asc, eq, gte, inArray, isNull } from "drizzle-orm";
import { PASSO_AVISO_CENTRAL, perfisDoSetor, SETOR_DO_TIPO, type AvisoCentral } from "@/domain/avisos";
import { hojeEmCuiaba } from "@/domain/clientes";
import { NOME_OPERADORA, STATUS_FINAIS, ehStatusFinal, type StatusFinal } from "@/domain/infotera";
import { formatarCodigoViagem } from "@/domain/viagens";
import { exigirPerfil } from "@/server/auth";
import { db } from "@/server/db/client";
import { clientes, reservasOperadora, viagens } from "@/server/db/schema";

// Aviso do setor Operacional (spec Infotera §6.3): reserva da operadora que caiu (cancelada, expirada ou negada) num
// vínculo ativo de viagem não excluída que ainda não terminou. Sem valor nem moeda: consultor e operacional recebem.

/** Um status final a mais em `STATUS_FINAIS` sem a palavra aqui não compila. */
const PALAVRA: Record<StatusFinal, string> = { CANCELED: "cancelada", EXPIRED: "expirada", DENIED: "negada" };

/** Um aviso por vínculo ativo em status final, de viagem e cliente não excluídos, com `fim >= hoje` (Cuiabá). */
export async function avisosDeReservasOperadora(): Promise<AvisoCentral[]> {
  await exigirPerfil(...perfisDoSetor("Operacional"));
  const hoje = hojeEmCuiaba();
  const linhas = await db
    .select({
      vinculoId: reservasOperadora.id,
      operadora: reservasOperadora.operadora,
      reservaId: reservasOperadora.reservaId,
      status: reservasOperadora.status,
      viagemId: viagens.id,
      clienteCodigo: clientes.codigo,
      seq: viagens.seq,
      cliente: clientes.grupo,
      destino: viagens.destino,
    })
    .from(reservasOperadora)
    .innerJoin(viagens, eq(viagens.id, reservasOperadora.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(
      and(
        isNull(reservasOperadora.desvinculadaEm),
        inArray(reservasOperadora.status, [...STATUS_FINAIS]),
        isNull(viagens.excluidoEm),
        isNull(clientes.excluidoEm),
        gte(viagens.fim, hoje),
      ),
    )
    .orderBy(asc(viagens.inicio), asc(clientes.codigo), asc(viagens.seq), asc(reservasOperadora.reservaId));
  // O filtro do banco já garante o status final; o guard só estreita o tipo para `PALAVRA`.
  return linhas.flatMap((l) =>
    ehStatusFinal(l.status)
      ? [
          {
            chave: `reserva_operadora_caiu:${l.vinculoId}`,
            tipo: "reserva_operadora_caiu" as const,
            titulo: `Reserva da ${NOME_OPERADORA[l.operadora]} ${PALAVRA[l.status]} na ${formatarCodigoViagem(l.clienteCodigo, l.seq)}`,
            detalhe: `${l.cliente} (${l.destino}): reserva ${l.reservaId}.`,
            passo: PASSO_AVISO_CENTRAL.reserva_operadora_caiu,
            setor: SETOR_DO_TIPO.reserva_operadora_caiu,
            href: `/viagens/${l.viagemId}#reservas-operadora`,
            dispensavel: true,
          },
        ]
      : [],
  );
}

import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import type { OperadoraInfotera } from "@/domain/infotera";
import { db } from "@/server/db/client";
import { reservasOperadora, viagens } from "@/server/db/schema";

/** Vínculo ativo (não desfeito, viagem não excluída) da reserva da operadora; `null` se não houver. */
export async function vinculoAtivo(operadora: OperadoraInfotera, reservaId: string): Promise<string | null> {
  const [v] = await db
    .select({ id: reservasOperadora.id })
    .from(reservasOperadora)
    .innerJoin(viagens, eq(viagens.id, reservasOperadora.viagemId))
    .where(
      and(
        eq(reservasOperadora.operadora, operadora),
        eq(reservasOperadora.reservaId, reservaId),
        isNull(reservasOperadora.desvinculadaEm),
        isNull(viagens.excluidoEm),
      ),
    )
    .limit(1);
  return v?.id ?? null;
}

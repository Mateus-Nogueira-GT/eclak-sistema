import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { MOTIVO_SUBSTITUIDA, type Snapshot } from "@/domain/aprovacoes";
import type { Transacao } from "@/server/db/client";
import { vendas, versoesPrecificacao, viagens } from "@/server/db/schema";

// Fora dos arquivos "use server" de propósito: todo export de lá vira endpoint. Lido pelo envio (aprovação
// automática e herança do ajuste do Diretor) e pela negociação depois da venda.

type ViagemLinha = typeof viagens.$inferSelect;
type VersaoLinha = typeof versoesPrecificacao.$inferSelect;

/**
 * Versão vigente da viagem (spec §6.2): a da venda depois da venda; antes, a aprovada. `null` sem nenhuma.
 * Chamar depois de `travarViagem` (a ordem das travas: viagem → versão `for update`).
 */
export async function versaoVigenteNa(tx: Transacao, v: Pick<ViagemLinha, "id" | "status" | "versaoAprovadaId">): Promise<VersaoLinha | null> {
  if (v.status === "vendida") {
    const [x] = await tx
      .select({ ver: versoesPrecificacao })
      .from(vendas)
      .innerJoin(versoesPrecificacao, eq(versoesPrecificacao.id, vendas.versaoId))
      .where(eq(vendas.viagemId, v.id))
      .for("update", { of: versoesPrecificacao });
    return x?.ver ?? null;
  }
  if (!v.versaoAprovadaId) return null;
  const [ver] = await tx.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, v.versaoAprovadaId)).for("update");
  return ver ?? null;
}

/**
 * Snapshots das versões substituídas por um ajuste do Diretor (`devolvida` com `MOTIVO_SUBSTITUIDA`), da mais
 * recente para a mais antiga: a base de comparação da herança do ajuste (N5, `herdarAjustes`).
 */
export async function substituidasNa(tx: Transacao, viagemId: string): Promise<Snapshot[]> {
  const linhas = await tx
    .select({ snapshot: versoesPrecificacao.snapshot })
    .from(versoesPrecificacao)
    .where(
      and(
        eq(versoesPrecificacao.viagemId, viagemId),
        eq(versoesPrecificacao.status, "devolvida"),
        eq(versoesPrecificacao.comentario, MOTIVO_SUBSTITUIDA),
      ),
    )
    .orderBy(desc(versoesPrecificacao.numero));
  return linhas.map((l) => l.snapshot as Snapshot);
}

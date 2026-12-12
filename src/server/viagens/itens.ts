import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { ItemLido } from "@/domain/aprovacoes";
import type { db, Transacao } from "@/server/db/client";
import { cotacoes, fornecedores, itensViagem } from "@/server/db/schema";

// Fora dos arquivos "use server" de propósito: todo export de lá vira endpoint. Lido pelo envio para aprovação e
// pela negociação (foto, envio e prévia).

/** Itens ativos da viagem com as cotações ativas (mais antigas primeiro); taxa automática por último. */
export async function lerItens(tx: Transacao | typeof db, viagemId: string): Promise<ItemLido[]> {
  const itens = await tx
    .select()
    .from(itensViagem)
    .where(and(eq(itensViagem.viagemId, viagemId), isNull(itensViagem.excluidoEm)))
    .orderBy(asc(itensViagem.automatico), asc(itensViagem.ordem));
  if (itens.length === 0) return [];
  const cots = await tx
    .select({ c: cotacoes, fornecedor: fornecedores.nome, fornecedorExcluidoEm: fornecedores.excluidoEm })
    .from(cotacoes)
    .leftJoin(fornecedores, eq(fornecedores.id, cotacoes.fornecedorId))
    .where(and(inArray(cotacoes.itemId, itens.map((i) => i.id)), isNull(cotacoes.excluidoEm)))
    .orderBy(asc(cotacoes.criadoEm), asc(cotacoes.id));
  return itens.map((i) => ({
    id: i.id,
    ordem: i.ordem,
    tipo: i.tipo,
    cidade: i.cidade,
    servico: i.servico,
    checkin: i.checkin,
    checkout: i.checkout,
    diarias: i.diarias,
    automatico: i.automatico,
    cotacoes: cots
      .filter((x) => x.c.itemId === i.id)
      .map(({ c, fornecedor, fornecedorExcluidoEm }) => ({
        id: c.id,
        fornecedorId: c.fornecedorId,
        fornecedor: c.fornecedorId ? (fornecedor ?? null) : null,
        fornecedorExcluido: c.fornecedorId !== null && fornecedorExcluidoEm !== null,
        moeda: c.moeda,
        valorOriginal: c.valorOriginal,
        cambioComercial: c.cambioComercial,
        cambioAplicado: c.cambioAplicado,
        cambioData: c.cambioData,
        valorBrl: c.valorBrl,
        comissaoPct: c.comissaoPct,
        descontoAVistaPct: c.descontoAVistaPct,
        tarifaFixa: c.tarifaFixa,
        escolhida: c.escolhida,
      })),
  }));
}

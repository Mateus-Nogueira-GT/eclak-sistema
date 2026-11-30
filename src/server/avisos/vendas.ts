import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { rotuloForma } from "@/domain/aprovacoes";
import { PASSO_AVISO_CENTRAL, perfisDoSetor, SETOR_DO_TIPO, type AvisoCentral } from "@/domain/avisos";
import { formatarReais } from "@/domain/dinheiro";
import type { FormaPagamento } from "@/domain/precificacao";
import { dataBr } from "@/domain/tarefas";
import { formatarCodigoViagem } from "@/domain/viagens";
import { exigirPerfil } from "@/server/auth";
import { db } from "@/server/db/client";
import { clientes, vendas, viagens } from "@/server/db/schema";

/**
 * Avisos "Venda a completar" (etapa 2 dos ajustes, spec §6.6): um por venda ainda não conferida pelo financeiro, da
 * mais antiga para a mais nova. Só o setor Financeiro (leva o total da venda). Não é dispensável: some sozinho quando
 * a venda é conferida, e enquanto isso a fatura fica bloqueada — dispensar só esconderia o problema.
 */
export async function avisosDeVendas(): Promise<AvisoCentral<"venda_a_completar">[]> {
  await exigirPerfil(...perfisDoSetor("Financeiro"));
  const linhas = await db
    .select({
      vendaId: vendas.id,
      viagemId: viagens.id,
      seq: viagens.seq,
      codigoCliente: clientes.codigo,
      cliente: clientes.grupo,
      aceiteEm: vendas.aceiteEm,
      forma: vendas.forma,
      total: vendas.total,
    })
    .from(vendas)
    .innerJoin(viagens, eq(viagens.id, vendas.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(and(isNull(vendas.conferidaEm), isNull(viagens.excluidoEm)))
    .orderBy(asc(vendas.aceiteEm), asc(vendas.criadoEm), asc(vendas.id));
  const tipo = "venda_a_completar";
  return linhas.map((l) => ({
    chave: `${tipo}:${l.vendaId}`,
    tipo,
    titulo: `Venda a completar: ${formatarCodigoViagem(l.codigoCliente, l.seq)}`,
    detalhe: `${l.cliente} · aceite em ${dataBr(l.aceiteEm)} · ${rotuloForma(l.forma as FormaPagamento)} · ${formatarReais(l.total)}`,
    passo: PASSO_AVISO_CENTRAL[tipo],
    setor: SETOR_DO_TIPO[tipo],
    href: `/viagens/${l.viagemId}`,
    dispensavel: false,
  }));
}

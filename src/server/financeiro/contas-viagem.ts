import "server-only";

import { eq } from "drizzle-orm";
import { MSG_NAO_CALCULA, type Snapshot } from "@/domain/aprovacoes";
import { converter } from "@/domain/cambio";
import { hojeEmCuiaba } from "@/domain/clientes";
import { arredondar, lerDecimal } from "@/domain/decimal";
import { formatarReais } from "@/domain/dinheiro";
import { contaNoTipo } from "@/domain/negociacao";
import { aplicarFormaFornecedor, previstoNaMoeda, reprevisarLinhas, type ComissaoTipo, type ContaGerada } from "@/domain/venda";
import { msgPrevistoAbaixoDoPago } from "@/domain/venda-entrada";
import { registrarAuditoria } from "@/server/auditoria";
import type { Transacao } from "@/server/db/client";
import { comissoes, contasPagar, pagamentosFornecedor, versoesPrecificacao } from "@/server/db/schema";
import {
  auditarAlteracao,
  Desfazer,
  ehFalha,
  falha,
  linhasDaConta,
  OK,
  type ContaLinha,
  type Falha,
  type Ok,
  type PagamentoLinha,
  type ViagemLinha,
} from "@/server/financeiro/baixas-viagem";
import { travarFaturasNa } from "@/server/financeiro/cartoes";

// Fora dos arquivos "use server" de propósito: nada aqui pode virar endpoint. Núcleos das contas a pagar da viagem
// numa transação de fora (`…Na`), usados pela venda (`lancarVendaNa`), pelas actions do financeiro da viagem e pela
// aplicação da negociação à venda: a conta nasce só por `criarContaDaVendaNa`.

// A recusa da baixa da conta cancelada mora no núcleo das baixas (que este arquivo importa); daqui, só reexportada.
export { MSG_CONTA_CANCELADA } from "@/server/financeiro/baixas-viagem";

export const msgContaRetirada = (n: number) => `Conta retirada na negociação V${n}: use Reembolsos ou a contestação`;
/** Conta cancelada na negociação (sem dinheiro comprometido): não há reembolso a pedir. */
export const msgContaCanceladaNaNegociacao = (n: number) => `Conta cancelada na negociação V${n}`;

export type ComissaoLinha = typeof comissoes.$inferSelect;

const NAO_CALCULA = falha(MSG_NAO_CALCULA);

const semId = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== "id"));

const minimo = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * Conta retirada numa negociação: a recusa com o número da versão (a cancelada, sem nada pago, com o texto próprio);
 * `null` se a conta é vigente.
 */
export async function recusaContaRetirada(tx: Transacao, conta: ContaLinha): Promise<Falha | null> {
  if (!conta.retiradaVersaoId) return null;
  const [ver] = await tx
    .select({ numero: versoesPrecificacao.numero })
    .from(versoesPrecificacao)
    .where(eq(versoesPrecificacao.id, conta.retiradaVersaoId));
  return falha(conta.status === "cancelada" ? msgContaCanceladaNaNegociacao(ver.numero) : msgContaRetirada(ver.numero));
}

/**
 * A conta como nasceria no snapshot com o tipo de comissão `tipo` (previsto na moeda e em reais, comissão): a regra
 * pura `contaNoTipo`; item ausente ou erro de cálculo desfazem a transação com "não calcula".
 */
export function contaBase(snapshot: Snapshot, conta: ContaLinha, tipo: ComissaoTipo, fim: string): ContaGerada {
  let gerada: ContaGerada | null;
  try {
    gerada = contaNoTipo(snapshot, conta, tipo, fim);
  } catch {
    throw new Desfazer(NAO_CALCULA);
  }
  if (!gerada) throw new Desfazer(NAO_CALCULA);
  return gerada;
}

// A regra pura mora no domínio (a aplicação da negociação a usa também no plano); daqui, só reexportada.
export { previstoNaMoeda };

/**
 * Linhas em aberto reescaladas para o novo previsto (`reprevisarLinhas`), com auditoria. Com `cambioNovo` (a
 * aplicação da negociação numa conta em moeda estrangeira), o valor em reais de cada linha em aberto é o valor novo
 * na moeda pelo câmbio novo: a reescala em reais levaria para a linha aberta a reavaliação cambial do já pago (C2).
 */
export async function reprevisar(
  tx: Transacao,
  usuarioId: string,
  linhas: PagamentoLinha[],
  antes: { original: bigint; brl: bigint },
  depois: { original: bigint; brl: bigint },
  cambioNovo?: string,
): Promise<void> {
  const novos = reprevisarLinhas(
    linhas.map((l) => ({ valorOriginal: l.valorOriginal, valorBrlPrevisto: l.valorBrlPrevisto, pago: l.status === "pago" })),
    antes,
    depois,
  ).map((n, i) => (cambioNovo && linhas[i].status !== "pago" ? { ...n, valorBrlPrevisto: converter(n.valorOriginal, cambioNovo) } : n));
  for (const [i, l] of linhas.entries()) {
    const n = novos[i];
    if (l.status === "pago" || (n.valorOriginal === l.valorOriginal && n.valorBrlPrevisto === l.valorBrlPrevisto)) continue;
    await tx.update(pagamentosFornecedor).set(n).where(eq(pagamentosFornecedor.id, l.id));
    await auditarAlteracao(tx, usuarioId, "pagamentos_fornecedor", l, n);
  }
}

/**
 * Cria a conta a pagar gerada pela venda (`contasDoSnapshot`): a conta à vista, as linhas de pagamento à vista (com
 * o desconto da cotação) no `vencimento` e, se houver, a comissão prevista. Tudo auditado.
 */
export async function criarContaDaVendaNa(
  tx: Transacao,
  usuarioId: string,
  viagemId: string,
  c: ContaGerada,
  vencimento: string,
): Promise<ContaLinha> {
  const audit = (tabela: string, linha: { id: string } & Record<string, unknown>) =>
    registrarAuditoria(tx, { usuarioId, tabela, registroId: linha.id, acao: "criar", depois: semId(linha) });
  let linhas;
  try {
    linhas = aplicarFormaFornecedor(c, { tipo: "a_vista", vencimento }, c.descontoAVistaPct);
  } catch {
    throw new Desfazer(NAO_CALCULA);
  }
  const [conta] = await tx
    .insert(contasPagar)
    .values({
      viagemId,
      itemId: c.itemId,
      cotacaoId: c.cotacaoId,
      fornecedorId: c.fornecedorId,
      descricao: c.descricao,
      aereo: c.aereo,
      moeda: c.moeda,
      valorOriginal: c.valorOriginal,
      cambioAplicado: c.cambioAplicado,
      previstoVendaBrl: c.previstoBrl,
      previstoBrl: c.previstoBrl,
      comissaoPct: c.comissaoPct,
      comissaoTipo: c.comissaoTipo,
      comissaoTipoVenda: c.comissaoTipo,
      descontoAVistaPct: c.descontoAVistaPct,
      forma: "a_vista",
    })
    .returning();
  await audit("contas_pagar", conta);
  const pags = await tx
    .insert(pagamentosFornecedor)
    .values(
      linhas.map((l) => ({
        contaId: conta.id,
        numero: l.numero,
        vencimento: l.vencimento ?? vencimento,
        valorOriginal: l.valorOriginal,
        valorBrlPrevisto: l.valorBrlPrevisto,
      })),
    )
    .returning();
  for (const x of pags) await audit("pagamentos_fornecedor", x);
  if (c.comissao) {
    const [com] = await tx
      .insert(comissoes)
      .values({
        viagemId,
        contaId: conta.id,
        fornecedorId: c.fornecedorId,
        baseBrl: c.comissao.baseBrl,
        pct: c.comissao.pct,
        valorPrevisto: c.comissao.valor,
        previstaPara: c.comissao.previstaPara,
      })
      .returning();
    await audit("comissoes", com);
  }
  return conta;
}

/**
 * Atualiza o previsto atual da conta em reais para `novo`, com o motivo. As linhas em aberto absorvem a diferença
 * (`reprevisarLinhas`); sem linha em aberto, o aumento acima do já pago vira uma linha nova (vence hoje) e a conta
 * volta a `a_pagar`; na conta paga no cartão corporativo, essa linha é compra nova no mesmo cartão, na fatura do
 * ciclo de hoje (fatura já paga: `Desfazer`, a R7). O previsto na moeda de "antes" sai de `bases.antes` e o de
 * "depois" de `bases.depois` (na action, o mesmo snapshot da venda; na aplicação, o da versão antiga e o da nova).
 * `motivo` nulo: o motivo gravado fica (a aplicação da negociação que não mexeu no previsto).
 *
 * `aplicacao` (só a aplicação da negociação, com o plano de `planejarContas`): a base da reprevisão das linhas em
 * aberto (o previsto novo na moeda e em reais, no desconto à vista da versão nova), o
 * complemento já calculado (na moeda e em reais, pelo câmbio novo) e o excesso do piso a gravar. Em moeda
 * estrangeira o piso é na moeda, então o previsto em reais pode ficar abaixo do pago em reais (câmbio da baixa).
 * Sem `aplicacao` (o financeiro grava o previsto): tudo como antes, e um previsto diferente zera o excesso do piso
 * (o valor do financeiro passa a ser a referência).
 */
export async function atualizarPrevistoNa(
  tx: Transacao,
  usuarioId: string,
  v: ViagemLinha,
  conta: ContaLinha,
  novo: bigint,
  motivo: string | null,
  bases: { antes: Snapshot; depois: Snapshot },
  aplicacao?: {
    /** O "depois" da reprevisão das linhas em aberto (o previsto novo no desconto à vista novo). */
    reprevisao: { original: bigint; brl: bigint };
    complemento: { valorOriginal: bigint; valorBrl: bigint } | null;
    excesso: bigint;
    cambioNovo: string | null;
  },
): Promise<Ok | Falha> {
  const linhas = await linhasDaConta(tx, conta.id);
  const jaPago = linhas.reduce((t, l) => t + (l.status === "pago" ? (l.valorBrlPago ?? 0n) : 0n), 0n);
  const estrangeira = conta.moeda !== "BRL";
  if (novo < jaPago && !(aplicacao && estrangeira)) return falha(msgPrevistoAbaixoDoPago(formatarReais(jaPago)), "valorBrl");
  const baseAntes = contaBase(bases.antes, conta, conta.comissaoTipo, v.fim);
  const baseDepois = contaBase(bases.depois, conta, conta.comissaoTipo, v.fim);
  await reprevisar(
    tx,
    usuarioId,
    linhas,
    { original: previstoNaMoeda(baseAntes, conta, conta.previstoBrl), brl: conta.previstoBrl },
    aplicacao ? aplicacao.reprevisao : { original: previstoNaMoeda(baseDepois, conta, novo), brl: novo },
    aplicacao && estrangeira ? (aplicacao.cambioNovo ?? undefined) : undefined,
  );
  // Sem linha em aberto e o previsto subiu acima do já pago: o aumento vira uma linha nova em aberto
  // (vence hoje), sem passar do novo previsto; a conta volta a `a_pagar`. Na aplicação, o do plano.
  const complemento = aplicacao
    ? (aplicacao.complemento?.valorBrl ?? 0n)
    : linhas.some((l) => l.status !== "pago")
      ? 0n
      : minimo(novo - conta.previstoBrl, novo - jaPago);
  if (complemento > 0n && linhas.some((l) => l.repasseParcelaId !== null)) {
    return falha("Conta quitada pelo repasse do cartão: desfaça o repasse antes de aumentar o previsto");
  }
  if (complemento > 0n) {
    const hoje = hojeEmCuiaba();
    // Conta paga no cartão corporativo: o complemento é compra nova no mesmo cartão, na fatura do ciclo de hoje
    // (fatura já paga: recusa). Ordem das travas de `cartoes.ts`: viagem → conta e linhas (acima) → cartão e fatura.
    const cartaoId = conta.forma === "cartao_corporativo" ? ([...linhas].reverse().find((l) => l.cartaoId)?.cartaoId ?? null) : null;
    let vinculo: { cartaoId: string | null; faturaCartaoId: string | null } = { cartaoId: null, faturaCartaoId: null };
    if (cartaoId) {
      const travadas = await travarFaturasNa(tx, usuarioId, [], [{ cartaoId, dataCompra: hoje, exigeAtivo: false }]);
      if (ehFalha(travadas)) throw new Desfazer(travadas);
      vinculo = travadas[0];
    }
    const valorOriginal = aplicacao?.complemento
      ? aplicacao.complemento.valorOriginal
      : conta.moeda === "BRL" || !conta.cambioAplicado
        ? complemento
        : arredondar(complemento * 10_000n, lerDecimal(conta.cambioAplicado, 4));
    const [linha] = await tx
      .insert(pagamentosFornecedor)
      .values({
        contaId: conta.id,
        numero: linhas.reduce((n, l) => Math.max(n, l.numero), 0) + 1,
        vencimento: hoje,
        valorOriginal,
        valorBrlPrevisto: complemento,
        ...vinculo,
      })
      .returning();
    await registrarAuditoria(tx, { usuarioId, tabela: "pagamentos_fornecedor", registroId: linha.id, acao: "criar", depois: semId(linha) });
  }
  // Excesso do piso (C1): o da aplicação; o financeiro que grava outro previsto o zera.
  const excesso = aplicacao ? aplicacao.excesso : novo !== conta.previstoBrl ? 0n : conta.excessoPagoBrl;
  const depois = {
    previstoBrl: novo,
    ...(motivo !== null ? { motivoPrevisto: motivo } : {}),
    ...(complemento > 0n && conta.status === "paga" ? { status: "a_pagar" as const } : {}),
    ...(excesso !== conta.excessoPagoBrl ? { excessoPagoBrl: excesso } : {}),
  };
  await tx.update(contasPagar).set(depois).where(eq(contasPagar.id, conta.id));
  await auditarAlteracao(tx, usuarioId, "contas_pagar", conta, depois);
  return OK;
}

/** Comissão prevista → `cancelada` (registro financeiro nunca é apagado), auditado. */
export async function cancelarComissaoNa(tx: Transacao, usuarioId: string, comissao: ComissaoLinha): Promise<void> {
  const cancelada = { status: "cancelada" as const };
  await tx.update(comissoes).set(cancelada).where(eq(comissoes.id, comissao.id));
  await auditarAlteracao(tx, usuarioId, "comissoes", comissao, cancelada);
}

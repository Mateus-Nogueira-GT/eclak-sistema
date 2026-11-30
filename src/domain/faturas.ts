import { z } from "zod";
import { temFaltas, textoDasFaltas, type FaltasParaFaturar } from "./clientes";
import type { StatusParcela } from "./venda";

// Faturas (spec §6.4): uma por venda, numeradas na emissão pelo financeiro; reemissão mantém o número com um novo
// retrato fixo. "Desatualizada" é calculada na leitura: o retrato da última versão comparado às parcelas atuais
// não canceladas (número, vencimento e valor).

export const MSG_JA_ATUALIZADA = "A fatura já está atualizada";
export const MSG_NUMERACAO_SO_AVANCA = "Já há faturas emitidas: a numeração só avança";
export const MSG_NUMERO_FATURA = "Informe um número de 1 a 999999";
export const msgJaTemFatura = (numero: number) => `Esta venda já tem a fatura ${numero}`;

/** Parcela no retrato (centavos como texto): `numero` de `total` (n/N). */
export type ParcelaRetrato = { numero: number; total: number; vencimento: string; valor: string };

const chave = (p: Pick<ParcelaRetrato, "numero" | "vencimento" | "valor">) => `${p.numero}|${p.vencimento}|${p.valor}`;

/** O retrato e as parcelas atuais não canceladas diferem em quantidade, número, vencimento ou valor? */
export function parcelasMudaram(retrato: readonly ParcelaRetrato[], atuais: readonly ParcelaRetrato[]): boolean {
  if (retrato.length !== atuais.length) return true;
  const a = retrato.map(chave).sort();
  const b = atuais.map(chave).sort();
  return a.some((x, i) => x !== b[i]);
}

/** Próximo número de fatura (Admin › Parâmetros). */
export const numeroFaturaSchema = z.number({ error: MSG_NUMERO_FATURA }).int(MSG_NUMERO_FATURA).min(1, MSG_NUMERO_FATURA).max(999_999, MSG_NUMERO_FATURA);

export type TotaisFatura = {
  /** Valor da venda (contratado). */
  venda: bigint;
  /** Soma das parcelas canceladas (0 nas versões antigas, sem o campo). */
  canceladas: bigint;
  /** "2/6, 4/6": as canceladas, para explicar a diferença. */
  numerosCancelados: string;
  /** Total a pagar = soma das parcelas listadas no retrato. */
  aPagar: bigint;
};

/** Reconciliação do retrato: valor da venda − canceladas = total a pagar (Σ das parcelas listadas). */
export function totaisDaFatura(d: {
  total: string;
  parcelas: readonly Pick<ParcelaRetrato, "valor">[];
  canceladas?: string;
  parcelasCanceladas?: readonly { numero: number; total: number }[];
}): TotaisFatura {
  return {
    venda: BigInt(d.total),
    canceladas: BigInt(d.canceladas ?? "0"),
    numerosCancelados: (d.parcelasCanceladas ?? []).map((p) => `${p.numero}/${p.total}`).join(", "),
    aPagar: d.parcelas.reduce((s, p) => s + BigInt(p.valor), 0n),
  };
}

/** Situação atual de uma parcela do cliente (na fatura e na impressão: a da data de hoje, não a da emissão). */
export type SituacaoParcela = "recebida" | "cancelada" | "vencida" | "vence_hoje" | "a_vencer";

export const ROTULO_SITUACAO_PARCELA: Record<SituacaoParcela, string> = {
  recebida: "Recebida",
  cancelada: "Cancelada",
  vencida: "Vencida",
  vence_hoje: "Vence hoje",
  a_vencer: "A vencer",
};

/** Recebida e cancelada pelo status; em aberto, pela data de vencimento comparada a `hoje` (AAAA-MM-DD). */
export function situacaoDaParcela(p: { status: StatusParcela; vencimento: string }, hoje: string): SituacaoParcela {
  if (p.status === "recebida") return "recebida";
  if (p.status === "cancelada") return "cancelada";
  if (p.vencimento < hoje) return "vencida";
  return p.vencimento === hoje ? "vence_hoje" : "a_vencer";
}

// Bloqueio da fatura (etapa 2 dos ajustes, spec §6.8): a regra única que diz se uma venda pode ser faturada. Esta
// etapa é dona da regra; as etapas 3 e 4 só acrescentam um motivo (um item no tipo, uma linha em cada mapa e um ramo
// em `motivosParaNaoFaturar`) e o campo que ele lê em `SituacaoParaFaturar`. Os mapas são `Record` para o compilador
// cobrar o rótulo e a mensagem de cada motivo novo.

/** Etapa 3: "dados_para_faturar" (CPF do titular e passaporte de quem viaja); etapa 4 acrescenta "negociacao_a_conferir". */
export type MotivoBloqueioFatura = "venda_a_completar" | "dados_para_faturar";

/** Um motivo e, quando houver, o que falta. */
export type BloqueioFatura = { motivo: MotivoBloqueioFatura; detalhe: string | null };

/** Rótulo do selo na fila. Mapa único: nenhuma outra etapa escreve outro texto para o mesmo motivo. */
export const ROTULO_BLOQUEIO_FATURA: Record<MotivoBloqueioFatura, string> = {
  venda_a_completar: "Venda a completar",
  dados_para_faturar: "Faltam dados para faturar",
};

/** Começo da mensagem da recusa em `emitirFaturaNa` e `reemitirFaturaNa`. */
export const MSG_BLOQUEIO_FATURA: Record<MotivoBloqueioFatura, string> = {
  venda_a_completar: "Venda a completar: confira vencimentos e dados da fatura antes de emitir",
  /** Só sem detalhe; com detalhe, a mensagem é o próprio detalhe (`textoDasFaltas`). */
  dados_para_faturar: "Faltam dados para faturar",
};

/**
 * Mensagem completa: o começo e, quando houver, o detalhe depois de dois-pontos. Exceção (etapa 3):
 * em `dados_para_faturar` o detalhe já é a frase inteira ("Falta o passaporte de 2 passageiros").
 */
export function mensagemDoBloqueio(b: BloqueioFatura): string {
  if (b.motivo === "dados_para_faturar" && b.detalhe) return b.detalhe;
  return b.detalhe ? `${MSG_BLOQUEIO_FATURA[b.motivo]}: ${b.detalhe}` : MSG_BLOQUEIO_FATURA[b.motivo];
}

/**
 * O que a regra lê de cada venda (montado só por `motivosDasVendas`, no servidor). A etapa 4 acrescenta
 * `negociacaoAConferir: number | null`.
 */
export type SituacaoParaFaturar = {
  conferidaEm: Date | null;
  faturaNome: string | null;
  faturaDocumento: string | null;
  /** Etapa 3: CPF do titular e passaporte de quem viaja (`faltasDasViagens`). */
  faltas: FaltasParaFaturar;
};

/** Bloqueios na ordem de exibição (venda, dados, negociação); vazio = pode faturar. */
export function motivosParaNaoFaturar(s: SituacaoParaFaturar): BloqueioFatura[] {
  const bloqueios: BloqueioFatura[] = [];
  // O CHECK `vendas_conferida_completa` já garante nome e documento na conferida; a regra confere de novo por defesa.
  if (!s.conferidaEm || !s.faturaNome || !s.faturaDocumento) bloqueios.push({ motivo: "venda_a_completar", detalhe: null });
  if (temFaltas(s.faltas)) bloqueios.push({ motivo: "dados_para_faturar", detalhe: textoDasFaltas(s.faltas) });
  // Etapa 4: "negociacao_a_conferir" entra aqui, depois dos dados.
  return bloqueios;
}

export const podeFaturar = (s: SituacaoParaFaturar) => motivosParaNaoFaturar(s).length === 0;

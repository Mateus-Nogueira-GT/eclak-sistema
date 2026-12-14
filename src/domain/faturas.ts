import { z } from "zod";
import { dataReal } from "./clientes-entrada";
import { nomeArquivo } from "./roteiro";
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

/**
 * Etapa 4: "negociacao_a_conferir" (V2 aplicada e ainda não conferida). Decisão 14/12/2026:
 * "negociacao_em_andamento" (negociação aberta ou com o Diretor; antes só avisava). Os documentos de quem viaja (CPF do titular e
 * passaportes) deixaram de travar a fatura na revisão de 11/12/2026: viram aviso de embarque.
 */
export type MotivoBloqueioFatura = "venda_a_completar" | "negociacao_em_andamento" | "negociacao_a_conferir";

/** Um motivo e, quando houver, o que falta. */
export type BloqueioFatura = { motivo: MotivoBloqueioFatura; detalhe: string | null };

/** Rótulo do selo na fila. Mapa único: nenhuma outra etapa escreve outro texto para o mesmo motivo. */
export const ROTULO_BLOQUEIO_FATURA: Record<MotivoBloqueioFatura, string> = {
  venda_a_completar: "Venda a conferir",
  negociacao_em_andamento: "Negociação em andamento",
  negociacao_a_conferir: "Negociação a conferir",
};

/** Começo da mensagem da recusa em `emitirFaturaNa` e `reemitirFaturaNa`. */
export const MSG_BLOQUEIO_FATURA: Record<MotivoBloqueioFatura, string> = {
  venda_a_completar: "Venda a conferir: confira vencimentos e dados da fatura antes de emitir",
  negociacao_em_andamento: "Negociação em andamento",
  negociacao_a_conferir: "Negociação a conferir",
};

/**
 * Forma impressa na fatura (revisão 11/12/2026): a combinada e, quando houver cobrança à parte, o meio dela
 * ("Boleto em 2x + Pix"). Sem cobrança à parte, o rótulo de sempre (faturas antigas continuam em dia).
 */
export function formaDaFatura(rotuloCombinada: string, meiosAParte: readonly string[]): string {
  const extras = [...new Set(meiosAParte)].filter((m) => m !== rotuloCombinada);
  return extras.length === 0 ? rotuloCombinada : `${rotuloCombinada} + ${extras.join(" + ")}`;
}

/** Mensagem completa: o começo e, quando houver, o detalhe depois de dois-pontos. */
export function mensagemDoBloqueio(b: BloqueioFatura): string {
  return b.detalhe ? `${MSG_BLOQUEIO_FATURA[b.motivo]}: ${b.detalhe}` : MSG_BLOQUEIO_FATURA[b.motivo];
}

/**
 * O que a regra lê de cada venda (montado só por `motivosDasVendas`, no servidor).
 */
export type SituacaoParaFaturar = {
  conferidaEm: Date | null;
  faturaNome: string | null;
  faturaDocumento: string | null;
  /** Etapa 4: o maior `numero` das versões da venda aplicadas e ainda não conferidas; `null` = nenhuma. */
  negociacaoAConferir: number | null;
  /**
   * Decisão 14/12/2026: a viagem tem negociação aberta ou com o Diretor. Trava a fatura até a negociação ser aplicada
   * (e conferida) ou desistida, para não emitir com valores que vão mudar.
   */
  negociacaoEmAndamento: boolean;
};

/** Bloqueios na ordem de exibição (venda, negociação em andamento, negociação a conferir); vazio = pode faturar. */
export function motivosParaNaoFaturar(s: SituacaoParaFaturar): BloqueioFatura[] {
  const bloqueios: BloqueioFatura[] = [];
  // O CHECK `vendas_conferida_completa` já garante nome e documento na conferida; a regra confere de novo por defesa.
  if (!s.conferidaEm || !s.faturaNome || !s.faturaDocumento) bloqueios.push({ motivo: "venda_a_completar", detalhe: null });
  if (s.negociacaoEmAndamento) {
    bloqueios.push({ motivo: "negociacao_em_andamento", detalhe: "espere a negociação ser aplicada ou desistida" });
  }
  if (s.negociacaoAConferir !== null) {
    bloqueios.push({ motivo: "negociacao_a_conferir", detalhe: `o financeiro ainda não conferiu a V${s.negociacaoAConferir}` });
  }
  return bloqueios;
}

export const podeFaturar = (s: SituacaoParaFaturar) => motivosParaNaoFaturar(s).length === 0;

// Etapa 5: arquivo, correção e cancelamento.

export const MSG_FATURA_DESATUALIZADA = "Fatura desatualizada: os dados da venda mudaram depois da última emissão.";
export const MSG_FATURA_JA_CANCELADA = "Fatura já cancelada";
export const MSG_FATURA_CANCELADA_REEMITIR = "Fatura cancelada não pode ser reemitida";
export const MSG_MOTIVO_CANCELAMENTO = "Escreva o motivo do cancelamento (de 5 a 500 caracteres)";
export const MSG_CORRIGIR_A_COMPLETAR = "Venda a conferir: corrija na conferência";
export const MSG_NADA_MUDOU = "Nada mudou";
export const msgConferenciaComFatura = (numero: number) =>
  `Fatura ${numero} emitida: a conferência não pode ser desfeita. Para corrigir nome ou documento, use Corrigir dados da fatura`;

export const motivoCancelamentoFaturaSchema = z
  .string({ error: MSG_MOTIVO_CANCELAMENTO })
  .trim()
  .min(5, MSG_MOTIVO_CANCELAMENTO)
  .max(500, MSG_MOTIVO_CANCELAMENTO);

/** O que o retrato guarda e a venda atual precisa igualar (o resto do retrato não conta). */
export type RetratoComparavel = { nome: string; documento: string; total: string; forma: string; parcelas: readonly ParcelaRetrato[] };
export type VendaAtual = { nome: string | null; documento: string | null; total: string; forma: string; parcelas: readonly ParcelaRetrato[] };

/** A venda mudou depois da emissão (nome, documento, total, forma ou parcelas)? Nome ou documento nulo na venda conta como mudança. */
export function retratoMudou(retrato: RetratoComparavel, atual: VendaAtual): boolean {
  return (
    parcelasMudaram(retrato.parcelas, atual.parcelas) ||
    retrato.nome !== atual.nome ||
    retrato.documento !== atual.documento ||
    retrato.total !== atual.total ||
    retrato.forma !== atual.forma
  );
}

/** Aonde o financeiro vai para resolver cada bloqueio da fila. `Record`: motivo novo exige entrada nova. */
export const ONDE_RESOLVER_BLOQUEIO: Record<MotivoBloqueioFatura, (v: { viagemId: string; clienteId: string }) => { href: string; rotulo: string }> = {
  venda_a_completar: (v) => ({ href: `/viagens/${v.viagemId}`, rotulo: "Abrir a viagem" }),
  negociacao_em_andamento: (v) => ({ href: `/viagens/${v.viagemId}`, rotulo: "Abrir a viagem" }),
  negociacao_a_conferir: () => ({ href: "/financeiro/negociacoes", rotulo: "Conferir a negociação" }),
};

export const SITUACOES_FATURA = ["emitidas", "desatualizadas", "canceladas", "todas"] as const;
export type SituacaoFiltroFatura = (typeof SITUACOES_FATURA)[number];
export const FATURAS_POR_PAGINA = 50;

export type FiltroFaturas = { busca?: string; de?: string; ate?: string; situacao: SituacaoFiltroFatura; pagina: number };

const dataFiltro = z.string().refine(dataReal, "Data inválida");

const formaDoFiltro = {
  busca: z.string().trim().min(1).max(100, "Busca muito longa").optional(),
  de: dataFiltro.optional(),
  ate: dataFiltro.optional(),
  situacao: z.enum(SITUACOES_FATURA),
  pagina: z.number({ error: "Página inválida" }).int("Página inválida").min(1, "Página inválida"),
};
export const filtroFaturasSchema: z.ZodType<FiltroFaturas> = z.strictObject(formaDoFiltro);

/** Filtro a partir da URL: campo inválido ou vazio vale o padrão; período invertido é descartado. */
export function filtroFaturasDaUrl(params: Record<string, string | string[] | undefined>): FiltroFaturas {
  const forma = formaDoFiltro;
  const filtro: Record<string, unknown> = { situacao: "emitidas", pagina: 1 };
  for (const [k, bruto] of Object.entries(params)) {
    if (!Object.hasOwn(forma, k)) continue;
    const t = (Array.isArray(bruto) ? bruto[0] : bruto)?.trim();
    if (!t) continue;
    const r = forma[k as keyof typeof forma].safeParse(k === "pagina" ? Number(t) : t);
    if (r.success && r.data !== undefined) filtro[k] = r.data;
  }
  if (typeof filtro.de === "string" && typeof filtro.ate === "string" && filtro.de > filtro.ate) {
    delete filtro.de;
    delete filtro.ate;
  }
  return filtroFaturasSchema.parse(filtro);
}

/** Busca só de dígitos (1 a 6) é o número da fatura; qualquer outra é texto. */
export function buscaPorNumero(busca: string): number | null {
  return /^\d{1,6}$/.test(busca) ? Number(busca) : null;
}

/** FATURA_<número>_<sobrenome>_<destino>_<início>-<fim>, com `_V<n>` a partir da 2ª versão. */
export function nomeArquivoFatura(f: { numero: number; nome: string; destino: string; inicio: string; fim: string; versao: number }): string {
  const base = nomeArquivo(`FATURA_${f.numero}`, f.nome, f.destino, f.inicio, f.fim);
  return f.versao > 1 ? `${base}_V${f.versao}` : base;
}

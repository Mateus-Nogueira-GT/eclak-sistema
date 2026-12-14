import { z } from "zod";
import { calcDe, type ItemSnapshot, type Snapshot } from "./aprovacoes";
import { dataReal } from "./clientes-entrada";
import { precoPorItemAParte, precoPorItemDaVersao } from "./negociacao";
import { custoLiquido, type TipoItem } from "./precificacao";
import type { Regras } from "./regras";
import { nomeArquivo } from "./roteiro";
import { ROTULO_MEIO, type MeioRecebimento, type StatusParcela } from "./venda";

// Faturas (spec §6.4), imutáveis desde a decisão de 14/12/2026 (spec 2026-12-14-fatura-imutavel): cada fatura cobre
// um conjunto de itens e de parcelas da venda, congelados na emissão. Nada muda depois de emitido: o que a negociação
// inclui (cobrado à parte) sai numa fatura complementar, só disso; a correção de nome ou documento cancela e emite
// outra, com número novo. As versões 2+ das faturas antigas (reemitidas antes) continuam legíveis.

export const MSG_NUMERACAO_SO_AVANCA = "Já há faturas emitidas: a numeração só avança";
export const MSG_NUMERO_FATURA = "Informe um número de 1 a 999999";
export const msgJaTemFatura = (numero: number) => `Esta venda já tem a fatura ${numero}`;

export const MSG_NADA_A_FATURAR = "Nada a faturar: os itens e as parcelas desta venda já estão em faturas emitidas";

/** Parcela no retrato (centavos como texto): `numero` de `total` (n/N). */
export type ParcelaRetrato = { numero: number; total: number; vencimento: string; valor: string };

/** Item no retrato (centavos como texto): o vendido ao cliente, o repasse ao fornecedor e a comissão da agência. */
export type ItemFatura = { id: string; tipo: TipoItem; servico: string; cidade: string | null; vendido: string; repasse: string; comissao: string };

/**
 * Itens da fatura (R2, decisão 14/12/2026), só os `ids` pedidos e nunca o Aéreo, na ordem do snapshot. Vendido: o
 * preço da versão repartido entre os itens (`precoPorItemDaVersao`); na complementar, com `base` (os vendidos
 * congelados nas faturas ativas), os já faturados mantêm o preço e só os novos repartem a diferença
 * (`precoPorItemAParte`). Repasse: o custo líquido da cotação escolhida; comissão: vendido − repasse. O item `Taxa`
 * (taxa de roteiro) não tem repasse nem comissão: o vendido dele é taxa.
 */
export function itensDaFatura(e: { snapshot: Snapshot; preco: bigint; regras: Regras; ids: readonly string[]; base: Map<string, bigint> | null }): ItemFatura[] {
  const vendidos = e.base === null ? precoPorItemDaVersao(e.snapshot, e.preco, e.regras) : precoPorItemAParte(e.base, e.snapshot, e.preco, e.regras);
  const pedidos = new Set(e.ids);
  return e.snapshot.itens
    .filter((i) => i.tipo !== "Aéreo" && pedidos.has(i.id))
    .map((i) => {
      const vendido = vendidos.get(i.id) ?? 0n;
      const repasse = i.tipo === "Taxa" ? 0n : repasseDoItem(i);
      const comissao = i.tipo === "Taxa" ? 0n : vendido - repasse;
      return { id: i.id, tipo: i.tipo, servico: i.servico, cidade: i.cidade, vendido: vendido.toString(), repasse: repasse.toString(), comissao: comissao.toString() };
    });
}

const repasseDoItem = (i: ItemSnapshot) => custoLiquido(calcDe(i, i.escolhida));

/** Totais da fatura (centavos): o que é vendido (itens + taxa de serviço) e a composição (repasse + comissão + taxas). */
export type ComposicaoFatura = { itens: bigint; taxaServico: bigint; total: bigint; repasse: bigint; comissao: bigint; taxas: bigint };

/**
 * Totais da fatura (R2): `cobrado` é o que a fatura cobra (as parcelas cobertas mais as canceladas que ela mostra).
 * O cobrado manda: a taxa de serviço é o que ele tem além dos itens (a taxa da operação e qualquer diferença de
 * arredondamento), para o documento fechar com o que será cobrado. Invariante: total = repasse + comissão + taxas,
 * com taxas = taxa de serviço + o vendido dos itens `Taxa`.
 */
export function composicaoDaFatura(itens: readonly ItemFatura[], cobrado: bigint): ComposicaoFatura {
  const soma = (f: (i: ItemFatura) => bigint) => itens.reduce((t, i) => t + f(i), 0n);
  const vendido = soma((i) => BigInt(i.vendido));
  const taxaServico = cobrado - vendido;
  return {
    itens: vendido,
    taxaServico,
    total: cobrado,
    repasse: soma((i) => BigInt(i.repasse)),
    comissao: soma((i) => BigInt(i.comissao)),
    taxas: taxaServico + soma((i) => (i.tipo === "Taxa" ? BigInt(i.vendido) : 0n)),
  };
}

/**
 * Pendente de faturar (R1): os itens não aéreos da versão vigente e as parcelas não canceladas que nenhuma fatura
 * ativa cobre. Sem fatura ativa, é tudo (a primeira fatura); com ela, é o que a complementar leva.
 */
export function pendenteDeFaturar(e: {
  itens: readonly Pick<ItemSnapshot, "id" | "tipo">[];
  parcelas: readonly { id: string; status: StatusParcela }[];
  ativas: readonly { itensIds: readonly string[]; parcelasIds: readonly string[] }[];
}): { itens: string[]; parcelas: string[] } {
  const itens = new Set(e.ativas.flatMap((f) => f.itensIds));
  const parcelas = new Set(e.ativas.flatMap((f) => f.parcelasIds));
  return {
    itens: e.itens.filter((i) => i.tipo !== "Aéreo" && !itens.has(i.id)).map((i) => i.id),
    parcelas: e.parcelas.filter((p) => p.status !== "cancelada" && !parcelas.has(p.id)).map((p) => p.id),
  };
}

/** Forma impressa na complementar: o meio das parcelas dela e, com mais de uma, o número ("Boleto em 2x"). */
export function formaDasParcelas(meios: readonly MeioRecebimento[]): string {
  const unicos = [...new Set(meios)];
  if (unicos.length !== 1) return unicos.map((m) => ROTULO_MEIO[m]).join(" + ");
  return meios.length > 1 ? `${ROTULO_MEIO[unicos[0]]} em ${meios.length}x` : ROTULO_MEIO[unicos[0]];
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

/** Começo da mensagem da recusa em `emitirFaturaNa`. */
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

export const MSG_FATURA_JA_CANCELADA = "Fatura já cancelada";
export const MSG_FATURA_CANCELADA_CORRIGIR = "Fatura cancelada não pode ser corrigida";
/** Motivo gravado no cancelamento da fatura corrigida (R4): a correção cancela e emite outra, com número novo. */
export const MOTIVO_CORRECAO_DE_DADOS = "Correção de dados da fatura";
export const MSG_CORRIGIR_PELA_FATURA =
  "Esta venda já tem fatura emitida: corrija o nome ou o CPF/CNPJ pela fatura, em Faturas (ela é cancelada e sai outra, com número novo)";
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

/** Aonde o financeiro vai para resolver cada bloqueio da fila. `Record`: motivo novo exige entrada nova. */
export const ONDE_RESOLVER_BLOQUEIO: Record<MotivoBloqueioFatura, (v: { viagemId: string; clienteId: string }) => { href: string; rotulo: string }> = {
  venda_a_completar: (v) => ({ href: `/viagens/${v.viagemId}`, rotulo: "Abrir a viagem" }),
  negociacao_em_andamento: (v) => ({ href: `/viagens/${v.viagemId}`, rotulo: "Abrir a viagem" }),
  negociacao_a_conferir: () => ({ href: "/financeiro/negociacoes", rotulo: "Conferir a negociação" }),
};

export const SITUACOES_FATURA = ["emitidas", "canceladas", "todas"] as const;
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

/** FATURA_<número>_<sobrenome>_<destino>_<início>-<fim>, com `_V<n>` a partir da 2ª versão (só as faturas antigas, reemitidas antes de 14/12/2026). */
export function nomeArquivoFatura(f: { numero: number; nome: string; destino: string; inicio: string; fim: string; versao: number }): string {
  const base = nomeArquivo(`FATURA_${f.numero}`, f.nome, f.destino, f.inicio, f.fim);
  return f.versao > 1 ? `${base}_V${f.versao}` : base;
}

/** Negociação: regras puras (sem banco). */

import { calcDe, piorCotacao, type CotacaoLida, type CotacaoSnapshot, type ItemLido, type ItemSnapshot, type ResultadoVersao, type Snapshot } from "./aprovacoes";
import { converter, type Moeda } from "./cambio";
import { arredondar, lerDecimal } from "./decimal";
import { formatarReais } from "./dinheiro";
import { FORMA_REFERENCIA, precificar, type FormaPagamento } from "./precificacao";
import type { Regras } from "./regras";
import { diasDaViagem } from "./viagens";
import {
  DIAS_VENCIMENTO_PROVISORIO,
  alocarTaxasPrevistas,
  contasDoSnapshot,
  cronogramaRecebimento,
  meioDaForma,
  previstoNaMoeda,
  somarDias,
  somarMeses,
  type ComissaoTipo,
  type ContaGerada,
  type FormaPagamentoFornecedorTipo,
  type MeioRecebimento,
  type StatusComissao,
  type StatusConta,
  type StatusPagamento,
  type StatusParcela,
} from "./venda";
import { MSG_PASSAGEIRO_ALHEIO, MSG_SEM_PASSAGEIRO } from "./viagens-entrada";

/** Tipo da versão de preço: revisão interna da agência ou negociação com o cliente (spec §5.1). */
export const TIPOS_VERSAO = ["revisao_interna", "negociacao_cliente"] as const;
export type TipoVersao = (typeof TIPOS_VERSAO)[number];

/** Situação da negociação pós-venda (spec §5.5). `aberta` e `enviada` estão em andamento. */
export const SITUACOES_NEGOCIACAO = ["aberta", "enviada", "aplicada", "desistida"] as const;
export type SituacaoNegociacao = (typeof SITUACOES_NEGOCIACAO)[number];

/** Motivo gravado pela migração nas versões antigas de "nova forma" sem `alteracao` (spec §5.1). */
export const MOTIVO_NOVA_FORMA_PADRAO = "Nova forma de pagamento acordada com o cliente";

/** Cotação ativa na foto da negociação: o formato de `lerItens`, com o dinheiro como texto (vai em jsonb). */
export type CotacaoFoto = Omit<CotacaoLida, "valorOriginal" | "valorBrl" | "tarifaFixa"> & {
  valorOriginal: string;
  valorBrl: string;
  tarifaFixa: string;
};
/** Item ativo na foto da negociação (campos de `lerItens`, sem as cotações). */
export type ItemFoto = Omit<ItemLido, "cotacoes">;
/** Itens e cotações ativos no momento de abrir a negociação (`negociacoes.foto`), para a desistência restaurar. */
export type FotoNegociacao = { itens: (ItemFoto & { cotacoes: CotacaoFoto[] })[] };

/** "15.000" → 15000n (percentual com 3 casas, em milésimos). */
export function milesimos(pct: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,3}))?$/.exec(pct.trim());
  if (!m) throw new Error(`Percentual inválido: ${pct}`);
  return BigInt(m[1]) * 1000n + BigInt((m[2] ?? "").padEnd(3, "0"));
}

/** Margem final (centavos) sobre o preço (centavos) é igual ou acima da mínima? Exato, sem arredondar. */
export function dentroDaMargemMinima(final: bigint, preco: bigint, minimaPct: string): boolean {
  if (preco <= 0n) return false;
  return final * 100000n >= preco * milesimos(minimaPct);
}

/** A cotação viva é a mesma da base (valores de antes do ajuste do Diretor)? Ignora a marca e os campos de exibição. */
export function cotacaoIgualABase(viva: CotacaoSnapshot, base: CotacaoSnapshot): boolean {
  return (
    viva.moeda === base.moeda &&
    viva.valorOriginal === base.valorOriginal &&
    viva.cambioAplicado === base.cambioAplicado &&
    viva.comissaoPct === base.comissaoPct &&
    viva.descontoAVistaPct === base.descontoAVistaPct &&
    viva.tarifaFixa === base.tarifaFixa &&
    viva.fornecedorId === base.fornecedorId
  );
}

/**
 * Herança do ajuste do Diretor (C6, N5). A base de uma cotação marcada na vigente é a primeira ocorrência do mesmo id
 * sem a marca em `substituidas` (mais recente primeiro). O item vivo herda a cotação marcada se a viva é igual à base
 * e a escolhida do item vivo é a mesma da escolhida do item na vigente. Item com `ajuste` legado não herda.
 */
export function herdarAjustes(vigente: Snapshot, substituidas: Snapshot[], itensVivos: ItemSnapshot[]): ItemSnapshot[] {
  const baseDe = (cotacaoId: string): CotacaoSnapshot | undefined => {
    for (const s of substituidas) {
      for (const i of s.itens) {
        const c = i.cotacoes.find((x) => x.id === cotacaoId && !x.ajustadoPeloDiretor);
        if (c) return c;
      }
    }
    return undefined;
  };
  const daVigente = new Map(vigente.itens.map((i) => [i.id, i]));

  return itensVivos.map((vivo) => {
    const ref = daVigente.get(vivo.id);
    if (!ref || ref.ajuste || vivo.ajuste) return vivo;
    let mudou = false;
    const cotacoes = vivo.cotacoes.map((c) => {
      const marcada = ref.cotacoes.find((x) => x.id === c.id && x.ajustadoPeloDiretor);
      if (!marcada) return c;
      const base = baseDe(c.id);
      if (!base || !cotacaoIgualABase(c, base) || vivo.escolhida.id !== ref.escolhida.id) return c;
      mudou = true;
      return marcada;
    });
    if (!mudou) return vivo;
    const escolhida = cotacoes.find((c) => c.id === vivo.escolhida.id) ?? vivo.escolhida;
    return { ...vivo, cotacoes, escolhida, precificada: piorCotacao(vivo, cotacoes) };
  });
}

/** Serialização estável (chaves ordenadas, `undefined` fora) para comparar estruturas por valor. */
function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, y]) => y !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  );
}

function assinatura(x: { snapshot: Snapshot; preco: bigint; forma: FormaPagamento }): string {
  const itens = x.snapshot.itens
    .map((i) => {
      const { cotacoes, precificada, escolhida, ...campos } = i;
      delete (campos as { ordem?: number }).ordem;
      return canon({
        ...campos,
        cotacoes: [...cotacoes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
        precificada: precificada.id,
        escolhida: escolhida.id,
      });
    })
    .sort();
  return canon({
    itens,
    passageiros: x.snapshot.passageiros.map((p) => p.id).sort(),
    preco: x.preco.toString(),
    forma: { tipo: x.forma.tipo, parcelas: x.forma.parcelas, antecipado: x.forma.antecipado === true },
  });
}

/** R10 / N13: a versão nova não muda nada em relação à anterior (ordem dos itens e dos passageiros não conta). */
export function nadaMudou(
  a: { snapshot: Snapshot; preco: bigint; forma: FormaPagamento },
  b: { snapshot: Snapshot; preco: bigint; forma: FormaPagamento },
): boolean {
  return assinatura(a) === assinatura(b);
}

/** Mesma forma de pagamento (tipo, número de parcelas e antecipação; ausente = falso). */
export const mesmaForma = (a: FormaPagamento, b: FormaPagamento): boolean =>
  a.tipo === b.tipo && a.parcelas === b.parcelas && Boolean(a.antecipado) === Boolean(b.antecipado);

const pixOuCartaoDireto = (f: FormaPagamento) => (f.tipo === "pix" || f.tipo === "cartao_fornecedor") && f.parcelas === 1;

const ehTaxaAutomatica = (i: ItemSnapshot) => i.automatico || i.tipo === "Taxa";
// Campo a campo: o snapshot lido do jsonb volta com as chaves em outra ordem.
const mesmaCotacao = (x: CotacaoSnapshot, y: CotacaoSnapshot) =>
  x.id === y.id && cotacaoIgualABase(x, y) && x.valorBrl === y.valorBrl && Boolean(x.ajustadoPeloDiretor) === Boolean(y.ajustadoPeloDiretor);

/**
 * A negociação só inclui itens (revisão 11/12/2026, "cobrar à parte")? Os passageiros são os mesmos, todo item da
 * versão vendida continua com os mesmos dados e as mesmas cotações escolhida e precificada, e há ao menos um item
 * novo. A taxa de roteiro automática fica de fora: incluir um item pode criá-la ou mudá-la.
 */
export function soInclusaoDeItens(antes: Snapshot, depois: Snapshot): boolean {
  const ids = (ps: Snapshot["passageiros"]) => ps.map((p) => p.id).sort().join(",");
  if (ids(antes.passageiros) !== ids(depois.passageiros)) return false;
  const vendidos = antes.itens.filter((i) => !ehTaxaAutomatica(i));
  const vivos = depois.itens.filter((i) => !ehTaxaAutomatica(i));
  for (const a of vendidos) {
    const b = vivos.find((i) => i.id === a.id);
    if (!b) return false;
    if (b.tipo !== a.tipo || b.cidade !== a.cidade || b.servico !== a.servico || b.checkin !== a.checkin || b.checkout !== a.checkout || b.diarias !== a.diarias) return false;
    if (!mesmaCotacao(b.escolhida, a.escolhida) || !mesmaCotacao(b.precificada, a.precificada)) return false;
  }
  return vivos.some((i) => !vendidos.some((a) => a.id === i.id));
}

/**
 * Forma acordada que fecha a venda sem nova aprovação (revisão 11/12/2026): a mesma forma, ou Pix e cartão direto no
 * fornecedor entre si, que a proposta mostra juntos ("Pix / cartão direto no fornecedor"). O servidor ainda confere
 * que as duas têm a mesma taxa nos Parâmetros da versão.
 */
export const formaAceitaNoFechamento = (acordada: FormaPagamento, aprovada: FormaPagamento): boolean =>
  mesmaForma(acordada, aprovada) || (pixOuCartaoDireto(acordada) && pixOuCartaoDireto(aprovada));

// ---------------------------------------------------------------------------
// Replanejamento das parcelas a receber (spec §6.5.2)
// ---------------------------------------------------------------------------

export type ParcelaEstado = {
  id: string;
  numero: number;
  totalParcelas: number;
  status: StatusParcela;
  valor: bigint;
  vencimento: string;
  meio: MeioRecebimento;
  taxaPrevista: bigint;
  temAnexo: boolean;
  /** Parcela criada por uma cobrança à parte (revisão 11/12/2026): fica fixa nas negociações seguintes. */
  aParte: boolean;
};

/**
 * Cobrança à parte de uma negociação que só inclui itens (revisão 11/12/2026): a diferença vira parcela(s) nova(s)
 * na forma e no vencimento escolhidos, sem mexer nas parcelas combinadas. `taxa`: a taxa prevista da forma sobre a
 * diferença, em centavos (string), calculada no envio.
 */
export type CobrancaAParte = { forma: FormaPagamento; vencimento: string; taxa: string };

export type PlanoParcelas = {
  mudou: boolean;
  alterar: { id: string; valor: bigint; vencimento: string; meio: MeioRecebimento; taxaPrevista: bigint; totalParcelas: number }[];
  apagar: string[];
  criar: { numero: number; valor: bigint; vencimento: string; meio: MeioRecebimento; taxaPrevista: bigint; totalParcelas: number; aParte?: true }[];
  /** Números das parcelas com vencimento novo (pendência da conferência). */
  provisorias: number[];
};

export type RecusaParcelas =
  | { codigo: "R3"; total: bigint; minimo: bigint }
  | { codigo: "R4"; numero: number; totalParcelas: number };

const somaBig = (xs: bigint[]): bigint => xs.reduce((a, x) => a + x, 0n);

/**
 * Replaneja as parcelas quando a V2 é aplicada à venda. Recebidas e canceladas nunca são tocadas; as em aberto são
 * alteradas no lugar ou apagadas (nunca canceladas e recriadas); as que faltam são criadas.
 */
export function replanejarParcelas(e: {
  parcelas: ParcelaEstado[];
  totalNovo: bigint;
  formaAntiga: FormaPagamento;
  formaNova: FormaPagamento;
  taxaNova: bigint;
  hoje: string;
}): PlanoParcelas | RecusaParcelas {
  const { parcelas, totalNovo, formaAntiga, formaNova, taxaNova, hoje } = e;
  // A parcela à parte em aberto fica fixa como a recebida: outra negociação não a reaproveita nem a apaga.
  const rec = parcelas.filter((p) => p.status === "recebida" || (p.status === "a_receber" && p.aParte));
  const can = parcelas.filter((p) => p.status === "cancelada");
  const abertas = parcelas.filter((p) => p.status === "a_receber" && !p.aParte).sort((a, b) => a.numero - b.numero);
  const R = somaBig(rec.map((p) => p.valor));
  const C = somaBig(can.map((p) => p.valor));
  const A = totalNovo - R - C;
  if (A < 0n) return { codigo: "R3", total: totalNovo, minimo: R + C };

  const igual = mesmaForma(formaAntiga, formaNova);
  if (igual && totalNovo === somaBig(parcelas.map((p) => p.valor))) {
    return { mudou: false, alterar: [], apagar: [], criar: [], provisorias: [] };
  }

  const fixas = rec.length + can.length;
  let k = A === 0n ? 0 : Math.max(1, igual ? abertas.length : formaNova.parcelas - fixas);
  if (BigInt(k) > A) k = Number(A);

  const sobram = abertas.slice(k);
  const comAnexo = sobram.find((p) => p.temAnexo);
  if (comAnexo) return { codigo: "R4", numero: comAnexo.numero, totalParcelas: comAnexo.totalParcelas };

  const valores = k === 0 ? [] : cronogramaRecebimento(A, k, hoje).map((x) => x.valor);

  const reaproveitadas = Math.min(k, abertas.length);
  const vencimentos: string[] = [];
  let base = "";
  for (let i = 0; i < k; i++) {
    if (i < reaproveitadas) {
      base = abertas[i].vencimento;
      vencimentos.push(base);
    } else if (reaproveitadas === 0 && i === 0) {
      base = somarDias(hoje, DIAS_VENCIMENTO_PROVISORIO);
      vencimentos.push(base);
    } else {
      vencimentos.push(somarMeses(base, i - Math.max(reaproveitadas, 1) + 1));
    }
  }

  const mesmoTipo = formaAntiga.tipo === formaNova.tipo;
  const meioNovo = mesmoTipo ? (abertas.length > 0 ? abertas[abertas.length - 1].meio : meioDaForma(formaNova)) : meioDaForma(formaNova);
  const meios = valores.map((_, i) => (mesmoTipo ? (i < reaproveitadas ? abertas[i].meio : meioNovo) : meioDaForma(formaNova)));

  const taxas = alocarTaxasPrevistas(
    (() => {
      const resto = taxaNova - somaBig(rec.map((p) => p.taxaPrevista));
      return resto > 0n ? resto : 0n;
    })(),
    valores,
  );
  const N = fixas + k;

  const alterar = abertas.slice(0, reaproveitadas).map((p, i) => ({
    id: p.id,
    valor: valores[i],
    vencimento: vencimentos[i],
    meio: meios[i],
    taxaPrevista: taxas[i],
    totalParcelas: N,
  }));
  const maior = parcelas.reduce((m, p) => Math.max(m, p.numero), 0);
  const criar = valores.slice(reaproveitadas).map((valor, j) => {
    const i = reaproveitadas + j;
    return { numero: maior + 1 + j, valor, vencimento: vencimentos[i], meio: meios[i], taxaPrevista: taxas[i], totalParcelas: N };
  });

  return { mudou: true, alterar, apagar: sobram.map((p) => p.id), criar, provisorias: criar.map((c) => c.numero) };
}

/**
 * Parcelas da cobrança à parte (revisão 11/12/2026): a diferença entre o total novo e as parcelas não canceladas vira
 * parcela(s) nova(s) na forma e a partir do vencimento escolhidos (mês a mês), marcadas `aParte`. Como no
 * replanejamento, recebidas e canceladas ficam fixas (a cancelada não volta a ser cobrada) e as em aberto mudam só o
 * total de parcelas. Sem diferença, nada muda; total menor que o combinado é R3.
 */
export function parcelasAParte(e: { parcelas: ParcelaEstado[]; totalNovo: bigint; cobranca: CobrancaAParte }): PlanoParcelas | RecusaParcelas {
  const { parcelas, totalNovo, cobranca } = e;
  const combinado = somaBig(parcelas.map((p) => p.valor));
  const extra = totalNovo - combinado;
  if (extra < 0n) return { codigo: "R3", total: totalNovo, minimo: combinado };
  if (extra === 0n) return { mudou: false, alterar: [], apagar: [], criar: [], provisorias: [] };
  let k = Math.max(1, cobranca.forma.parcelas);
  if (BigInt(k) > extra) k = Number(extra);
  const cron = cronogramaRecebimento(extra, k, cobranca.vencimento);
  const taxas = alocarTaxasPrevistas(BigInt(cobranca.taxa), cron.map((c) => c.valor));
  const N = parcelas.length + k;
  const maior = parcelas.reduce((m, p) => Math.max(m, p.numero), 0);
  const meio = meioDaForma(cobranca.forma);
  return {
    mudou: true,
    alterar: parcelas
      .filter((p) => p.status === "a_receber")
      .sort((a, b) => a.numero - b.numero)
      .map((p) => ({ id: p.id, valor: p.valor, vencimento: p.vencimento, meio: p.meio, taxaPrevista: p.taxaPrevista, totalParcelas: N })),
    apagar: [],
    criar: cron.map((c, i) => ({ numero: maior + 1 + i, valor: c.valor, vencimento: c.vencimento, meio, taxaPrevista: taxas[i], totalParcelas: N, aParte: true as const })),
    provisorias: [],
  };
}

// ---------------------------------------------------------------------------
// Contas a pagar, pagamentos e comissões (spec §6.5.3, tabela §6.6)
// ---------------------------------------------------------------------------

export type PagamentoEstado = {
  id: string;
  numero: number;
  status: StatusPagamento;
  valorOriginal: bigint;
  valorBrlPrevisto: bigint;
  valorBrlPago: bigint | null;
  /** Pago na moeda da conta (nulo nas linhas antigas: vale o `valorOriginal`). */
  valorOriginalPago: bigint | null;
  faturaCartaoId: string | null;
  repasseParcelaId: string | null;
  temAnexo: boolean;
};

export type ComissaoEstado = { id: string; status: StatusComissao; valorPrevisto: bigint };

export type ContaEstado = {
  id: string;
  itemId: string;
  fornecedorId: string | null;
  fornecedor: string | null;
  descricao: string;
  moeda: Moeda;
  /** Câmbio gravado na conta (o da versão da venda); nulo em reais. */
  cambioAplicado: string | null;
  /** Forma de pagamento ao fornecedor (só a `a_vista` leva o desconto à vista nas linhas; nula nas contas antigas). */
  forma: FormaPagamentoFornecedorTipo | null;
  /** Desconto à vista gravado na conta (o da versão da venda, antes da aplicação). */
  descontoAVistaPct: string | null;
  status: StatusConta;
  previstoBrl: bigint;
  /**
   * Parte de `previstoBrl` que é só o piso do já pago de uma aplicação anterior (`contas_pagar.excesso_pago_brl`):
   * não é diferença lançada pelo financeiro e sai da conta do alvo.
   */
  excessoPagoBrl: bigint;
  previstoVendaBrl: bigint;
  comissaoTipo: ComissaoTipo;
  comissaoTipoVenda: ComissaoTipo;
  retiradaVersaoId: string | null;
  pagamentos: PagamentoEstado[];
  comissao: ComissaoEstado | null;
  temReembolso: boolean;
  /** A fatura do cartão do ciclo de hoje (onde cairia um complemento) já foi paga. */
  cicloDeHojePago: boolean;
};

/**
 * Equivalente puro de `contaBase` (`actions/financeiro-viagem.ts`): a conta do item como nasceria no snapshot com o
 * tipo de comissão `tipo`. A modalidade vem do tipo e é chaveada no fornecedor **da conta** (sem fornecedor, `{}`:
 * sempre `descontada`). Item ausente → `null` (`contaBase` lança `NAO_CALCULA`); um erro de cálculo de
 * `contasDoSnapshot` sobe como está.
 */
export function contaNoTipo(
  snapshot: Snapshot,
  conta: { itemId: string; fornecedorId: string | null },
  tipo: ComissaoTipo,
  fim: string,
): ContaGerada | null {
  const modalidade: Record<string, "net" | "comissionado"> = conta.fornecedorId
    ? { [conta.fornecedorId]: tipo === "a_receber" ? "comissionado" : "net" }
    : {};
  return contasDoSnapshot(snapshot, modalidade, fim).find((c) => c.itemId === conta.itemId) ?? null;
}

/**
 * Dinheiro comprometido: pagamento pago, pagamento em fatura do cartão (a compra já aconteceu), pagamento quitado
 * por repasse, comissão recebida ou "não será recebida", ou reembolso ligado.
 */
export function comprometida(c: ContaEstado): boolean {
  return (
    c.pagamentos.some((p) => p.status === "pago" || p.faturaCartaoId !== null || p.repasseParcelaId !== null) ||
    c.comissao?.status === "recebida" ||
    c.comissao?.status === "nao_recebida" ||
    c.temReembolso
  );
}

export type Classe = "igual" | "valores" | "troca" | "sai" | "entra";

/** Compara a conta do item na versão da venda (`antes`) e na nova (`depois`). */
export function classificarConta(antes: ContaGerada | null, depois: ContaGerada | null): Classe {
  if (!antes && !depois) throw new Error("Item sem conta nas duas versões");
  if (!depois) return "sai";
  if (!antes) return "entra";
  if (antes.fornecedorId !== depois.fornecedorId || antes.moeda !== depois.moeda) return "troca";
  const igual =
    antes.cotacaoId === depois.cotacaoId &&
    antes.valorOriginal === depois.valorOriginal &&
    antes.cambioAplicado === depois.cambioAplicado &&
    antes.comissaoPct === depois.comissaoPct &&
    antes.descontoAVistaPct === depois.descontoAVistaPct &&
    antes.valorBrl === depois.valorBrl &&
    antes.descricao === depois.descricao;
  return igual ? "igual" : "valores";
}

export type PlanoConta =
  | { acao: "manter"; contaId: string }
  | {
      acao: "ajustar";
      contaId: string;
      campos: { cotacaoId: string; valorOriginal: bigint; cambioAplicado: string | null; comissaoPct: string; descontoAVistaPct: string | null; descricao: string };
      previstoVendaBrl: bigint;
      previstoBrl: bigint;
      /** O previsto novo na moeda da conta (em reais, igual a `previstoBrl`). */
      previstoOriginal: bigint;
      /**
       * O "depois" da reprevisão das linhas em aberto (`reprevisarLinhas`): o previsto novo, na moeda e em reais, vezes
       * fator novo ÷ fator antigo do desconto à vista (Ruling D8). Com o desconto igual, é o próprio previsto novo.
       */
      reprevisao: { original: bigint; brl: bigint };
      /**
       * Parte do previsto novo que é só o piso do já pago (bruto, na base do previsto): fica gravada na conta
       * (`excesso_pago_brl`) e a próxima aplicação a desconta (C1).
       */
      excesso: bigint;
      /** Dinheiro já pago acima da dívida do novo previsto (líquido; pendência "pago acima do novo valor"), em reais. */
      pagoAcima: bigint;
      /** Linha nova em aberto quando não há linha em aberto e o previsto passou do já pago (na moeda e em reais). */
      complemento: { valorOriginal: bigint; valorBrl: bigint } | null;
      comissaoPlano: { baseBrl: bigint; pct: string; valorPrevisto: bigint } | null;
      /**
       * Comissão a criar: a conta não tem comissão viva (nenhuma ou só `cancelada`), está `a_receber` e o snapshot
       * novo nesse tipo dá comissão > 0 (a mesma regra do item novo). Com ela, `comissaoPlano` é `null`.
       */
      comissaoNova: { baseBrl: bigint; pct: string; valorPrevisto: bigint } | null;
    }
  | { acao: "cancelar"; contaId: string; cancelarComissaoId: string | null }
  | {
      acao: "retirar";
      contaId: string;
      apagarPagamentos: string[];
      previstoBrl: bigint;
      status: "a_pagar" | "paga";
      pago: bigint;
      cancelarComissaoId: string | null;
      zerarComissaoId: string | null;
      /** Alguma linha que fica está numa fatura do cartão (pendência "peça o estorno no cartão"). */
      noCartao: boolean;
      /** Valor das linhas que ficam no cartão (pagas pelo pago, em aberto pelo previsto): o estorno a pedir. */
      noCartaoValor: bigint;
      /** Parte de `pago` paga fora do cartão (no banco): o reembolso a registrar. */
      pagoNoBanco: bigint;
    }
  | { acao: "criar"; gerada: ContaGerada };

/** R7: `cartao` é o nome do cartão, preenchido por quem lê o banco (o plano puro não o conhece). */
export type RecusaContas = { codigo: "R5"; fornecedor: string } | { codigo: "R7"; fornecedor: string; cartao?: string };

const vigente = (c: ContaEstado): boolean => c.status !== "cancelada" && c.retiradaVersaoId === null;
const rotuloConta = (c: ContaEstado): string => c.fornecedor ?? c.descricao;
const pagoDe = (c: ContaEstado): bigint => somaBig(c.pagamentos.filter((p) => p.status === "pago").map((p) => p.valorBrlPago ?? 0n));
const maxBig = (a: bigint, b: bigint): bigint => (a > b ? a : b);
const minBig = (a: bigint, b: bigint): bigint => (a < b ? a : b);

function noTipo(s: Snapshot, c: ContaEstado, tipo: ComissaoTipo, fim: string): ContaGerada {
  const g = contaNoTipo(s, c, tipo, fim);
  if (!g) throw new Error(`Conta sem item no snapshot: ${c.itemId}`);
  return g;
}

/** Pago na moeda da conta: o pago informado na baixa, senão o valor da linha. */
const pagoNaMoedaDe = (c: { pagamentos: Pick<PagamentoEstado, "status" | "valorOriginalPago" | "valorOriginal">[] }): bigint =>
  somaBig(c.pagamentos.filter((p) => p.status === "pago").map((p) => p.valorOriginalPago ?? p.valorOriginal));

const MILIONESIMOS = 1_000_000n;

/**
 * Fator das linhas sobre o previsto (em milionésimos), pela regra que gera as linhas (`aplicarFormaFornecedor`): a
 * forma `a_vista` (e a conta antiga sem forma, nascida à vista) leva o desconto à vista da cotação; parcelado e
 * cartão corporativo não. Ruling D5: o fator sai do desconto, não da razão das linhas de hoje (pago diferente da linha
 * ou previsto regravado pelo financeiro não são desconto).
 */
function fatorAVista(forma: FormaPagamentoFornecedorTipo | null, desconto: string | null): bigint {
  if ((forma !== "a_vista" && forma !== null) || !desconto) return MILIONESIMOS;
  const f = MILIONESIMOS - lerDecimal(desconto, 4);
  return f > 0n ? f : MILIONESIMOS;
}

/**
 * O piso e o pago acima com o desconto da versão nova (fator `f`): o pago à vista com desconto quita o bruto.
 * - `piso` = o previsto bruto que o pago cobre = pago ÷ f (nunca abaixo do pago);
 * - `acima(alvo)` = o dinheiro pago acima da dívida do alvo = pago − alvo × f.
 */
function naBaseDoPrevisto(pago: bigint, f: bigint) {
  return {
    piso: arredondar(pago * MILIONESIMOS, f),
    acima: (alvo: bigint): bigint => maxBig(0n, pago - arredondar(alvo * f, MILIONESIMOS)),
  };
}

/** O previsto atual (no desconto antigo) reescrito no desconto novo: a base do "só o aumento" do complemento. */
const noDescontoNovo = (previsto: bigint, fAntigo: bigint, fNovo: bigint): bigint =>
  fAntigo === fNovo ? previsto : arredondar(previsto * fAntigo, fNovo);

/**
 * O previsto novo como base da reprevisão das linhas em aberto (D8): `reprevisarLinhas` mantém a razão linhas ÷
 * previsto (o desconto antigo); multiplicar o "depois" por fator novo ÷ fator antigo faz as abertas irem ao desconto
 * da versão nova. É o inverso de `noDescontoNovo`.
 */
const comDesconto = (previsto: bigint, fAntigo: bigint, fNovo: bigint): bigint =>
  fAntigo === fNovo ? previsto : arredondar(previsto * fNovo, fAntigo);

/**
 * Previsto novo da conta que continua com valores mudados (spec §6.5.3, com os Rulings C1, C2 e D1):
 * - alvo em reais = novo + (previsto atual − excesso do piso − previsto antigo no tipo atual): a diferença do
 *   financeiro se mantém, o piso de uma aplicação anterior não (C1);
 * - previsto = max(alvo, piso), com o piso = o previsto bruto que o pago cobre pelo desconto à vista da versão nova
 *   (D1, D5: o pago à vista com desconto quita o bruto; nunca abaixo do pago); `excesso` = previsto − alvo (bruto,
 *   gravado na conta); `pagoAcima` = o pago acima da dívida do alvo no desconto novo (o dinheiro a mais, a pendência);
 * - em moeda estrangeira (C2): o mesmo na moeda (o pago em reais carrega o câmbio da baixa, que não é dívida com o
 *   fornecedor); os reais pelo câmbio novo; previsto em reais = alvo + excesso;
 * - complemento (sem linha em aberto): min(previsto novo − previsto atual, previsto novo − piso), bruto, como em
 *   `atualizarPrevisto` (só o aumento), com o previsto atual reescrito no desconto novo (o desconto que sai vira
 *   dívida); na moeda, e em reais pelo câmbio novo.
 */
function previstoAjustado(
  c: ContaEstado,
  antes: ContaGerada,
  depois: ContaGerada,
): {
  previstoBrl: bigint;
  previstoOriginal: bigint;
  reprevisao: { original: bigint; brl: bigint };
  excesso: bigint;
  pagoAcima: bigint;
  complemento: { valorOriginal: bigint; valorBrl: bigint } | null;
} {
  const alvo = depois.previstoBrl + (c.previstoBrl - c.excessoPagoBrl - antes.previstoBrl);
  const semAberta = !c.pagamentos.some((p) => p.status !== "pago");
  const cambio = depois.cambioAplicado;
  const fAntigo = fatorAVista(c.forma, c.descontoAVistaPct);
  const fNovo = fatorAVista(c.forma, depois.descontoAVistaPct);
  if (c.moeda === "BRL" || !cambio) {
    const b = naBaseDoPrevisto(pagoDe(c), fNovo);
    const previstoBrl = maxBig(b.piso, alvo);
    const atual = noDescontoNovo(c.previstoBrl, fAntigo, fNovo);
    const comp = semAberta ? minBig(previstoBrl - atual, previstoBrl - b.piso) : 0n;
    const previstoOriginal = previstoNaMoeda(depois, c, previstoBrl);
    return {
      previstoBrl,
      previstoOriginal,
      reprevisao: { original: comDesconto(previstoOriginal, fAntigo, fNovo), brl: comDesconto(previstoBrl, fAntigo, fNovo) },
      excesso: previstoBrl - alvo,
      pagoAcima: b.acima(alvo),
      complemento: comp > 0n ? { valorOriginal: c.moeda === "BRL" ? comp : previstoNaMoeda(depois, c, comp), valorBrl: comp } : null,
    };
  }
  const alvoMoeda = previstoNaMoeda(depois, { moeda: c.moeda, cambioAplicado: cambio }, alvo);
  const atualMoeda = noDescontoNovo(previstoNaMoeda(antes, c, c.previstoBrl), fAntigo, fNovo);
  const b = naBaseDoPrevisto(pagoNaMoedaDe(c), fNovo);
  const previstoMoeda = maxBig(b.piso, alvoMoeda);
  const excesso = converter(previstoMoeda - alvoMoeda, cambio);
  const comp = semAberta ? minBig(previstoMoeda - atualMoeda, previstoMoeda - b.piso) : 0n;
  const previstoBrl = maxBig(0n, alvo + excesso);
  return {
    previstoBrl,
    previstoOriginal: previstoMoeda,
    reprevisao: { original: comDesconto(previstoMoeda, fAntigo, fNovo), brl: comDesconto(previstoBrl, fAntigo, fNovo) },
    excesso,
    pagoAcima: converter(b.acima(alvoMoeda), cambio),
    complemento: comp > 0n ? { valorOriginal: comp, valorBrl: converter(comp, cambio) } : null,
  };
}

/**
 * O pago acima que uma conta ainda tem hoje, pelo excesso do piso gravado (`excesso_pago_brl`) e pelo pago de hoje:
 * a conferência o mostra para versões anteriores. Sem excesso, ou com a baixa desfeita (nada pago acima do alvo), 0.
 * O alvo é `previsto − excesso`, a dívida é o alvo no desconto à vista da conta; em moeda estrangeira, convertido pelo
 * câmbio da conta (o da última aplicação).
 */
export function pagoAcimaHoje(c: {
  moeda: Moeda;
  cambioAplicado: string | null;
  forma: FormaPagamentoFornecedorTipo | null;
  descontoAVistaPct: string | null;
  previstoBrl: bigint;
  excessoPagoBrl: bigint;
  pagamentos: Pick<PagamentoEstado, "status" | "valorOriginal" | "valorBrlPrevisto" | "valorBrlPago" | "valorOriginalPago">[];
}): bigint {
  if (c.excessoPagoBrl <= 0n) return 0n;
  const alvo = c.previstoBrl - c.excessoPagoBrl;
  // Depois da aplicação, a conta já tem o desconto da versão vigente.
  const f = fatorAVista(c.forma, c.descontoAVistaPct);
  if (c.moeda === "BRL" || !c.cambioAplicado) {
    const pago = somaBig(c.pagamentos.filter((p) => p.status === "pago").map((p) => p.valorBrlPago ?? 0n));
    return naBaseDoPrevisto(pago, f).acima(alvo);
  }
  const cambio = lerDecimal(c.cambioAplicado, 4);
  const naMoeda = (brl: bigint) => arredondar(brl * 10_000n, cambio);
  return converter(naBaseDoPrevisto(pagoNaMoedaDe(c), f).acima(naMoeda(alvo)), c.cambioAplicado);
}

/** Conta que continua com valores mudados: campos novos, previsto com a diferença do financeiro, plano da comissão. */
function ajustar(c: ContaEstado, depois: ContaGerada, e: { antes: Snapshot; depois: Snapshot; fim: string }): PlanoConta | RecusaContas {
  const { previstoBrl, previstoOriginal, reprevisao, excesso, pagoAcima, complemento } = previstoAjustado(
    c,
    noTipo(e.antes, c, c.comissaoTipo, e.fim),
    noTipo(e.depois, c, c.comissaoTipo, e.fim),
  );

  // O complemento sem linha em aberto, no cartão, cairia na fatura do ciclo de hoje (R7 se já paga).
  if (complemento && c.cicloDeHojePago) return { codigo: "R7", fornecedor: rotuloConta(c) };

  let comissaoPlano: { baseBrl: bigint; pct: string; valorPrevisto: bigint } | null = null;
  if (c.comissao && c.comissao.status !== "cancelada") {
    // Como a ponte lê a comissão na venda (`naVenda(c, "a_receber")`); sem comissão no snapshot novo, o plano é zero.
    const g = noTipo(e.depois, c, "a_receber", e.fim);
    comissaoPlano = { baseBrl: g.valorBrl, pct: g.comissaoPct, valorPrevisto: g.comissao?.valor ?? 0n };
  }
  let comissaoNova: { baseBrl: bigint; pct: string; valorPrevisto: bigint } | null = null;
  if (!comissaoPlano && c.comissaoTipo === "a_receber") {
    // Sem comissão viva: nasce como no item novo, se o tipo atual (a receber) dá comissão no snapshot novo.
    const g = noTipo(e.depois, c, c.comissaoTipo, e.fim);
    if (g.comissao && g.comissao.valor > 0n) comissaoNova = { baseBrl: g.comissao.baseBrl, pct: g.comissao.pct, valorPrevisto: g.comissao.valor };
  }

  return {
    acao: "ajustar",
    contaId: c.id,
    campos: {
      cotacaoId: depois.cotacaoId,
      valorOriginal: depois.valorOriginal,
      cambioAplicado: depois.cambioAplicado,
      comissaoPct: depois.comissaoPct,
      descontoAVistaPct: depois.descontoAVistaPct,
      descricao: depois.descricao,
    },
    previstoVendaBrl: noTipo(e.depois, c, c.comissaoTipoVenda, e.fim).previstoBrl,
    previstoBrl,
    previstoOriginal,
    reprevisao,
    excesso,
    pagoAcima,
    complemento,
    comissaoPlano,
    comissaoNova,
  };
}

/** Conta que sai (item fora ou fornecedor/moeda trocados): cancelada sem dinheiro comprometido, senão retirada. */
function tirar(c: ContaEstado): PlanoConta | RecusaContas {
  const prevista = c.comissao?.status === "prevista" ? c.comissao.id : null;
  if (!comprometida(c)) return { acao: "cancelar", contaId: c.id, cancelarComissaoId: prevista };

  const apagar = c.pagamentos.filter((p) => p.status === "a_pagar" && p.faturaCartaoId === null);
  if (apagar.some((p) => p.temAnexo)) return { codigo: "R5", fornecedor: rotuloConta(c) };
  const apagadas = new Set(apagar.map((p) => p.id));
  const ficam = c.pagamentos.filter((p) => !apagadas.has(p.id));
  const pago = pagoDe(c);
  const baixada = c.comissao && (c.comissao.status === "recebida" || c.comissao.status === "nao_recebida") ? c.comissao.id : null;
  return {
    acao: "retirar",
    contaId: c.id,
    apagarPagamentos: apagar.map((p) => p.id),
    previstoBrl: pago + somaBig(ficam.filter((p) => p.status !== "pago").map((p) => p.valorBrlPrevisto)),
    // `acertarStatusConta`: paga com todas as linhas que ficam pagas (nenhuma linha conta como todas pagas).
    status: ficam.every((p) => p.status === "pago") ? "paga" : "a_pagar",
    pago,
    cancelarComissaoId: prevista,
    zerarComissaoId: baixada,
    noCartao: ficam.some((p) => p.faturaCartaoId !== null),
    noCartaoValor: somaBig(ficam.filter((p) => p.faturaCartaoId !== null).map((p) => (p.status === "pago" ? (p.valorBrlPago ?? 0n) : p.valorBrlPrevisto))),
    pagoNoBanco: somaBig(ficam.filter((p) => p.status === "pago" && p.faturaCartaoId === null).map((p) => p.valorBrlPago ?? 0n)),
  };
}

/**
 * Plano das contas a pagar quando a V2 é aplicada à venda. Só contas vigentes entram (N11): não canceladas e não
 * retiradas; a retirada nunca volta, e o item dela que reaparece ganha conta nova (`criar`). Ordem: as contas
 * vigentes na ordem recebida (a troca dá `[retirar|cancelar, criar]`), depois os itens novos na ordem do snapshot.
 * Linha paga nunca muda. Devolve a primeira recusa (R5, R7) sem plano parcial.
 */
export function planejarContas(e: {
  contas: ContaEstado[];
  antes: Snapshot;
  depois: Snapshot;
  modalidades: Record<string, "net" | "comissionado">;
  fim: string;
}): PlanoConta[] | RecusaContas {
  const antes = new Map(contasDoSnapshot(e.antes, e.modalidades, e.fim).map((g) => [g.itemId, g]));
  const depois = contasDoSnapshot(e.depois, e.modalidades, e.fim);
  const depoisPorItem = new Map(depois.map((g) => [g.itemId, g]));
  const plano: PlanoConta[] = [];
  const continuam = new Set<string>();

  for (const c of e.contas.filter(vigente)) {
    const a = antes.get(c.itemId);
    if (!a) throw new Error(`Conta sem item na versão da venda: ${c.itemId}`);
    const d = depoisPorItem.get(c.itemId) ?? null;
    const classe = classificarConta(a, d);
    if (classe === "igual" || classe === "valores") continuam.add(c.itemId);
    if (classe === "igual") {
      plano.push({ acao: "manter", contaId: c.id });
    } else if (classe === "valores") {
      const r = ajustar(c, d!, { antes: e.antes, depois: e.depois, fim: e.fim });
      if ("codigo" in r) return r;
      plano.push(r);
    } else {
      const r = tirar(c);
      if ("codigo" in r) return r;
      plano.push(r);
      if (classe === "troca") {
        plano.push({ acao: "criar", gerada: d! });
        continuam.add(c.itemId);
      }
    }
  }
  for (const g of depois) if (!continuam.has(g.itemId)) plano.push({ acao: "criar", gerada: g });
  return plano;
}

// ---------------------------------------------------------------------------
// Plano da aplicação da V2 à venda (spec §6.5) e recusas (§6.7)
// ---------------------------------------------------------------------------

export type EstadoVenda = {
  vendaId: string;
  viagemId: string;
  conciliada: boolean;
  /** Venda de cartão direto no fornecedor (parcela `cartao_fornecedor` não cancelada). */
  cartaoDireto: boolean;
  total: bigint;
  forma: FormaPagamento;
  versao: { id: string; numero: number; snapshot: Snapshot; preco: bigint };
  parcelas: ParcelaEstado[];
  contas: ContaEstado[];
  passageiros: string[];
  faturaEmitida: boolean;
  inicio: string;
  fim: string;
  hoje: string;
};

export type VersaoNova = {
  id: string;
  numero: number;
  snapshot: Snapshot;
  preco: bigint;
  forma: FormaPagamento;
  resultado: ResultadoVersao;
  /** Negociação que só inclui itens, cobrada à parte (revisão 11/12/2026). */
  cobrancaAParte?: CobrancaAParte | null;
};

/** R13: lista vazia (sem `alheio`) ou com pessoa que não é do cliente, ou removida (`alheio`, de `conferirPassageiros`). */
/** R14 (decisão 14/12/2026): venda com fatura emitida só aceita inclusão cobrada à parte (ou só passageiros). */
export type Recusa = { codigo: "R1" | "R2" | "R10" | "R14" } | { codigo: "R13"; alheio?: true } | RecusaParcelas | RecusaContas;

/** O que a aplicação fez, em JSON (dinheiro em centavos como string): gravado em `aplicacao` e lido na conferência. */
export type ResumoAplicacao = {
  totalAntes: string;
  totalDepois: string;
  /** Parcelas em aberto antes da aplicação. */
  parcelasAntes: { id: string; numero: number; valor: string; vencimento: string }[];
  /** Parcelas em aberto depois (as criadas sem id). */
  parcelasDepois: { id: string | null; numero: number; valor: string; vencimento: string }[];
  contasCriadas: string[];
  contasAjustadas: string[];
  contasCanceladas: string[];
  /**
   * `pago`: todo o já pago; `noCartaoValor`: as linhas que ficam no cartão (estorno a pedir); `pagoNoBanco`: o pago
   * fora do cartão (reembolso a registrar). Os dois últimos faltam nos resumos gravados antes deles. `contaId`: a conta
   * retirada (o link do reembolso); falta nos resumos gravados antes dele (a conferência acha a conta pelo nome).
   */
  contasRetiradas: { fornecedor: string; pago: string; noCartao: boolean; noCartaoValor?: string; pagoNoBanco?: string; contaId?: string }[];
  /** `contaId`: a conta ajustada (falta nos resumos gravados antes dele). */
  pagoAcima: { fornecedor: string; valor: string; contaId?: string }[];
  comissoesCanceladas: string[];
  passageirosEntram: string[];
  passageirosSaem: string[];
  faturaEmitida: boolean;
  /**
   * Taxa da versão nova que nenhuma parcela leva (centavos, "0" sem nenhuma): com tudo recebido ou cancelado (k = 0),
   * a taxa ainda não recebida some das parcelas e aparece aqui como pendência da conferência.
   */
  taxaNaoCobrada: string;
};

export type PlanoAplicacao = {
  venda: { versaoId: string; total: bigint; forma: FormaPagamento; parcelas: number };
  parcelas: PlanoParcelas;
  contas: PlanoConta[];
  passageiros: { entram: string[]; saem: string[] };
  resumo: ResumoAplicacao;
};

const mesmoConjunto = (a: string[], b: string[]): boolean => {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
};

function resumir(
  estado: EstadoVenda,
  total: bigint,
  taxaNova: bigint,
  parcelas: PlanoParcelas,
  contas: PlanoConta[],
  entram: string[],
  saem: string[],
): ResumoAplicacao {
  const abertas = estado.parcelas.filter((p) => p.status === "a_receber").sort((a, b) => a.numero - b.numero);
  const parcelasAntes = abertas.map((p) => ({ id: p.id, numero: p.numero, valor: p.valor.toString(), vencimento: p.vencimento }));
  const porId = new Map(abertas.map((p) => [p.id, p]));
  const parcelasDepois = parcelas.mudou
    ? [
        ...parcelas.alterar.map((a) => ({ id: a.id, numero: porId.get(a.id)!.numero, valor: a.valor.toString(), vencimento: a.vencimento })),
        ...parcelas.criar.map((c) => ({ id: null, numero: c.numero, valor: c.valor.toString(), vencimento: c.vencimento })),
      ]
    : parcelasAntes;
  // Taxa que fica nas parcelas não canceladas depois da aplicação: recebidas + em aberto (alteradas e criadas).
  const taxaRecebidas = somaBig(estado.parcelas.filter((p) => p.status === "recebida").map((p) => p.taxaPrevista));
  const taxaAbertas = parcelas.mudou
    ? somaBig([...parcelas.alterar, ...parcelas.criar].map((x) => x.taxaPrevista))
    : somaBig(abertas.map((p) => p.taxaPrevista));
  const naoCobrada = taxaNova - taxaRecebidas - taxaAbertas;

  const contaPorId = new Map(estado.contas.map((c) => [c.id, c]));
  const rotulo = (id: string): string => rotuloConta(contaPorId.get(id)!);
  const r: ResumoAplicacao = {
    totalAntes: estado.total.toString(),
    totalDepois: total.toString(),
    parcelasAntes,
    parcelasDepois,
    contasCriadas: [],
    contasAjustadas: [],
    contasCanceladas: [],
    contasRetiradas: [],
    pagoAcima: [],
    comissoesCanceladas: [],
    passageirosEntram: entram,
    passageirosSaem: saem,
    faturaEmitida: estado.faturaEmitida,
    taxaNaoCobrada: (naoCobrada > 0n ? naoCobrada : 0n).toString(),
  };
  for (const p of contas) {
    if (p.acao === "criar") r.contasCriadas.push(p.gerada.fornecedor ?? p.gerada.descricao);
    else if (p.acao === "ajustar") {
      r.contasAjustadas.push(rotulo(p.contaId));
      if (p.pagoAcima > 0n) r.pagoAcima.push({ fornecedor: rotulo(p.contaId), valor: p.pagoAcima.toString(), contaId: p.contaId });
    } else if (p.acao === "cancelar") {
      r.contasCanceladas.push(rotulo(p.contaId));
      if (p.cancelarComissaoId) r.comissoesCanceladas.push(rotulo(p.contaId));
    } else if (p.acao === "retirar") {
      r.contasRetiradas.push({
        fornecedor: rotulo(p.contaId),
        pago: p.pago.toString(),
        noCartao: p.noCartao,
        noCartaoValor: p.noCartaoValor.toString(),
        pagoNoBanco: p.pagoNoBanco.toString(),
        contaId: p.contaId,
      });
      if (p.cancelarComissaoId) r.comissoesCanceladas.push(rotulo(p.contaId));
    }
  }
  return r;
}

/**
 * Plano da aplicação da V2 à venda (§6.5), ou todas as recusas (§6.7) na ordem R1, R2, R14, R10, R13, parcelas (R3/R4),
 * contas (R5/R7). As recusas são acumuladas, não param na primeira. `passageirosNovos` nulo: a lista não muda.
 * Uma V2 que só muda os passageiros não é R10.
 */
export function planejarAplicacao(
  estado: EstadoVenda,
  nova: VersaoNova,
  ctx: { modalidades: Record<string, "net" | "comissionado">; passageirosNovos: string[] | null },
): PlanoAplicacao | { recusas: Recusa[] } {
  const recusas: Recusa[] = [];
  const total = BigInt(nova.resultado.precoCliente!);
  const novos = ctx.passageirosNovos;

  if (estado.conciliada) recusas.push({ codigo: "R1" });
  // Cobrança à parte (só inclusão, mesma forma da venda): o cartão direto da venda fica como está (revisão 11/12/2026).
  const aParte = nova.cobrancaAParte ?? null;
  const aParteValida = aParte !== null && mesmaForma(nova.forma, estado.forma) && aParte.forma.tipo !== "cartao_fornecedor";
  if (!aParteValida && (estado.cartaoDireto || nova.forma.tipo === "cartao_fornecedor")) recusas.push({ codigo: "R2" });
  // R14 (decisão 14/12/2026): já faturado não muda. Com fatura ativa, só a inclusão cobrada à parte (sai numa fatura
  // complementar) ou o que não mexe em dinheiro (mesmo total, forma, itens e cotações; só os passageiros).
  if (estado.faturaEmitida && !aParteValida && !(total === estado.total && soPassageirosMudaram(estado, nova))) recusas.push({ codigo: "R14" });
  const mesmosPassageiros = novos === null || mesmoConjunto(novos, estado.passageiros);
  if (mesmosPassageiros && nadaMudou({ snapshot: estado.versao.snapshot, preco: estado.versao.preco, forma: estado.forma }, nova)) {
    recusas.push({ codigo: "R10" });
  }
  if (novos !== null && novos.length === 0) recusas.push({ codigo: "R13" });

  const parcelas = aParteValida
    ? parcelasAParte({ parcelas: estado.parcelas, totalNovo: total, cobranca: aParte })
    : replanejarParcelas({
        parcelas: estado.parcelas,
        totalNovo: total,
        formaAntiga: estado.forma,
        formaNova: nova.forma,
        taxaNova: BigInt(nova.resultado.taxa),
        hoje: estado.hoje,
      });
  if ("codigo" in parcelas) recusas.push(parcelas);
  const contas = planejarContas({ contas: estado.contas, antes: estado.versao.snapshot, depois: nova.snapshot, modalidades: ctx.modalidades, fim: estado.fim });
  if (!Array.isArray(contas)) recusas.push(contas);

  if (recusas.length > 0 || "codigo" in parcelas || !Array.isArray(contas)) return { recusas };

  const atuais = new Set(estado.passageiros);
  const entram = novos === null ? [] : [...new Set(novos)].filter((p) => !atuais.has(p));
  const saem = novos === null ? [] : estado.passageiros.filter((p) => !novos.includes(p));
  return {
    venda: { versaoId: nova.id, total, forma: nova.forma, parcelas: nova.forma.parcelas },
    parcelas,
    contas,
    passageiros: { entram, saem },
    resumo: resumir(estado, total, BigInt(nova.resultado.taxa), parcelas, contas, entram, saem),
  };
}

/** A versão nova é a vigente com outros passageiros, no máximo (itens, cotações, preço e forma iguais)? */
const soPassageirosMudaram = (estado: EstadoVenda, nova: VersaoNova): boolean =>
  nadaMudou(
    { snapshot: estado.versao.snapshot, preco: estado.versao.preco, forma: estado.forma },
    { snapshot: { ...nova.snapshot, passageiros: estado.versao.snapshot.passageiros }, preco: nova.preco, forma: nova.forma },
  );

export const MSG_R14 =
  "Esta venda já tem fatura emitida: a negociação só pode incluir itens novos, cobrados à parte, que saem numa fatura nova. Para tirar item ou devolver valor, use o Reembolso.";

const MSG_ANEXO = "Há um documento anexado a uma cobrança desta venda. Fale com o financeiro.";

/**
 * Texto da recusa (§6.7, N12). `estrategico` falso (consultor e operacional): nunca cita valor nem a situação de um
 * pagamento. Verdadeiro (Diretor e financeiro): o texto detalhado, com o dinheiro em `formatarReais`.
 * `nomes.cartao` (ou, sem ele, `r.cartao`): o nome do cartão da R7; sem nenhum, a frase sai sem o nome.
 */
export function mensagemDaRecusa(r: Recusa, estrategico: boolean, nomes?: { cartao?: string }): string {
  switch (r.codigo) {
    case "R1":
      // A situação "conciliada" só aparece para quem vê a camada estratégica (N12).
      return estrategico
        ? "Viagem conciliada: a negociação depende do Diretor desfazer a conciliação."
        : "Esta viagem não aceita mais negociação. Fale com o financeiro.";
    case "R2":
      return estrategico
        ? "Cartão direto: o repasse liga a parcela às contas do fornecedor; refazer quebraria o repasse esperado. Para incluir itens, marque \"Cobrar a diferença à parte\"."
        : "Venda paga no cartão do fornecedor: só dá para incluir itens, cobrando a diferença à parte.";
    case "R3":
      return estrategico
        ? `O novo total (${formatarReais(r.total)}) é menor que o já recebido e cancelado (${formatarReais(r.minimo)}). Envie a negociação com total de pelo menos ${formatarReais(r.minimo)} e registre a devolução da diferença ao cliente em Reembolsos (Pix, transferência ou crédito).`
        : "O novo valor não cabe na venda como está. Fale com o financeiro.";
    case "R4":
      return estrategico ? `Remova o anexo da parcela ${r.numero} de ${r.totalParcelas} antes de aplicar a negociação.` : MSG_ANEXO;
    case "R5":
      return estrategico ? `Remova os anexos dos pagamentos de ${r.fornecedor} antes de aplicar a negociação.` : MSG_ANEXO;
    case "R7": {
      if (!estrategico) return MSG_ANEXO;
      const nome = nomes?.cartao ?? r.cartao;
      const cartao = nome ? `cartão ${nome}` : "cartão";
      return `A fatura do ${cartao} deste ciclo já foi paga: desfaça a baixa da fatura ou acerte o pagamento antes.`;
    }
    case "R10":
      return "Nada mudou em relação à versão vendida.";
    case "R13":
      return r.alheio ? MSG_PASSAGEIRO_ALHEIO : MSG_SEM_PASSAGEIRO;
    case "R14":
      return MSG_R14;
    default: {
      const nunca: never = r;
      throw new Error(`Recusa desconhecida: ${JSON.stringify(nunca)}`);
    }
  }
}

/**
 * Preço da versão repartido entre os itens (todos menos o Aéreo; a Taxa entra), na proporção de `precoPorForma` da
 * forma de referência, truncado ao centavo; o último absorve o resto (Σ = `preco`). Sem peso nenhum, tudo vai para o último.
 */
export function precoPorItemDaVersao(snapshot: Snapshot, preco: bigint, regras: Regras): Map<string, bigint> {
  const calcs = snapshot.itens.filter((i) => i.tipo !== "Aéreo").map((i) => calcDe(i, i.precificada));
  const out = new Map<string, bigint>();
  if (calcs.length === 0) return out;
  const { itens } = precificar(calcs, Math.max(1, diasDaViagem(snapshot.inicio, snapshot.fim)), regras);
  const pesos = itens.map((i) => i.precoPorForma[FORMA_REFERENCIA]);
  const soma = pesos.reduce((a, p) => a + p, 0n);
  let acumulado = 0n;
  itens.forEach((it, k) => {
    const v = k === itens.length - 1 ? preco - acumulado : soma === 0n ? 0n : (preco * pesos[k]) / soma;
    acumulado += v;
    out.set(it.id, v);
  });
  return out;
}

/**
 * Preço por item de uma versão cobrada à parte (revisão 11/12/2026): os itens da versão base mantêm o preço que
 * tinham nela, e só os itens novos repartem a diferença (`preco` − soma da base), com `precoPorItemDaVersao`.
 */
export function precoPorItemAParte(base: Map<string, bigint>, snapshot: Snapshot, preco: bigint, regras: Regras): Map<string, bigint> {
  const out = new Map<string, bigint>();
  let somaBase = 0n;
  for (const i of snapshot.itens) {
    const v = base.get(i.id);
    if (v !== undefined) {
      out.set(i.id, v);
      somaBase += v;
    }
  }
  const novos = snapshot.itens.filter((i) => !base.has(i.id));
  const resto = precoPorItemDaVersao({ ...snapshot, itens: novos }, preco - somaBase, regras);
  for (const [id, v] of resto) out.set(id, v);
  return out;
}

export type DiferencaItem = {
  itemId: string;
  situacao: "entrou" | "saiu" | "mudou" | "igual";
  campos: ("fornecedor" | "cotacao" | "valor" | "comissao" | "diarias" | "datas")[];
};

/** Itens casados por `id`, na ordem de `b` e depois os que saíram. "Mudou" = o próprio item mudou (não o preço da versão). */
export function diferencasEntreVersoes(a: Snapshot, b: Snapshot): DiferencaItem[] {
  const deA = new Map(a.itens.map((i) => [i.id, i]));
  const idsB = new Set(b.itens.map((i) => i.id));
  const lista: DiferencaItem[] = b.itens.map((novo) => {
    const velho = deA.get(novo.id);
    if (!velho) return { itemId: novo.id, situacao: "entrou", campos: [] };
    const campos: DiferencaItem["campos"] = [];
    const cv = calcDe(velho, velho.escolhida);
    const cn = calcDe(novo, novo.escolhida);
    if (velho.escolhida.id !== novo.escolhida.id) campos.push("cotacao");
    if (velho.escolhida.fornecedorId !== novo.escolhida.fornecedorId) campos.push("fornecedor");
    if (cv.valorFornecedor !== cn.valorFornecedor) campos.push("valor");
    if (cv.comissaoPct !== cn.comissaoPct) campos.push("comissao");
    if (velho.diarias !== novo.diarias) campos.push("diarias");
    if (velho.checkin !== novo.checkin || velho.checkout !== novo.checkout) campos.push("datas");
    return { itemId: novo.id, situacao: campos.length ? "mudou" : "igual", campos };
  });
  for (const i of a.itens) if (!idsB.has(i.id)) lista.push({ itemId: i.id, situacao: "saiu", campos: [] });
  return lista;
}

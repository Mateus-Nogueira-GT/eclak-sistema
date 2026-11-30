/** Negociação: regras puras (sem banco). */

import { piorCotacao, type CotacaoSnapshot, type ItemSnapshot, type Snapshot } from "./aprovacoes";
import type { FormaPagamento } from "./precificacao";
import {
  DIAS_VENCIMENTO_PROVISORIO,
  alocarTaxasPrevistas,
  cronogramaRecebimento,
  meioDaForma,
  somarDias,
  somarMeses,
  type MeioRecebimento,
  type StatusParcela,
} from "./venda";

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
};

export type PlanoParcelas = {
  mudou: boolean;
  alterar: { id: string; valor: bigint; vencimento: string; meio: MeioRecebimento; taxaPrevista: bigint; totalParcelas: number }[];
  apagar: string[];
  criar: { numero: number; valor: bigint; vencimento: string; meio: MeioRecebimento; taxaPrevista: bigint; totalParcelas: number }[];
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
  const rec = parcelas.filter((p) => p.status === "recebida");
  const can = parcelas.filter((p) => p.status === "cancelada");
  const abertas = parcelas.filter((p) => p.status === "a_receber").sort((a, b) => a.numero - b.numero);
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

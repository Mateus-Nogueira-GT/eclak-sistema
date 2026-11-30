/** Negociação: regras puras (sem banco). */

import { piorCotacao, type CotacaoSnapshot, type ItemSnapshot, type Snapshot } from "./aprovacoes";
import type { FormaPagamento } from "./precificacao";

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

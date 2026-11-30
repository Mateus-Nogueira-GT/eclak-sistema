/** Negociação: regras puras (sem banco). */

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

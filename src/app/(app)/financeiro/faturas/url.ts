import type { FiltroFaturas } from "@/domain/faturas";

const BASE = "/financeiro/faturas";

/**
 * URL do arquivo com o filtro alterado: sempre `aba=arquivo`, os padrões (situação "emitidas", página 1) ficam
 * fora. Usada pela página (servidor) e pelos filtros (cliente), por isso fica num módulo sem "use client".
 */
export function urlDoArquivo(f: FiltroFaturas, mudar: Partial<Record<"busca" | "de" | "ate" | "situacao" | "pagina" | "id", string | number | undefined>> = {}): string {
  const v: Record<string, string | number | undefined> = { busca: f.busca, de: f.de, ate: f.ate, situacao: f.situacao, pagina: f.pagina, ...mudar };
  const q = new URLSearchParams({ aba: "arquivo" });
  for (const [k, x] of Object.entries(v)) {
    if (x === undefined || x === "") continue;
    if ((k === "situacao" && x === "emitidas") || (k === "pagina" && x === 1)) continue;
    q.set(k, String(x));
  }
  return `${BASE}?${q.toString()}`;
}

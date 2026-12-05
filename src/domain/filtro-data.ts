import { dataReal } from "./clientes-entrada";

// Campo de data dos filtros de lista: o que foi digitado só vira filtro ao sair do campo (ou Enter).

/**
 * Data a aplicar no filtro quando o campo é confirmado, ou `null` para não mudar nada (e voltar ao valor atual).
 * `texto` é o `value` do `<input type="date">`: "" quando vazio ou incompleto; enquanto se digita o ano, o Chrome
 * emite "0002-…", "0020-…" (ano antes de 1900 não vale). Vazio só limpa o filtro se `permitirVazio`.
 */
export function dataParaAplicar(texto: string, atual: string, permitirVazio: boolean): string | null {
  const t = texto.trim();
  if (t === atual) return null;
  if (t === "") return permitirVazio ? "" : null;
  if (!dataReal(t) || Number(t.slice(0, 4)) < 1900) return null;
  return t;
}

// Busca sem acento no navegador (sem I/O).

/** Minúsculas, sem diacríticos (NFD) e sem espaços nas pontas. */
export function normalizarBusca(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

/** Forma para códigos: sem o "ecl" do início, sem "-" e sem espaços ("ECL-0147-01" -> "014701"). */
function compacto(t: string): string {
  return normalizarBusca(t).replace(/^ecl/, "").replace(/[-\s]/g, "");
}

/** O termo parece código de viagem ("ECL-0147", "ecl 147", "0147-01")? */
function pareceCodigo(t: string): boolean {
  return /^(ecl)?[-\s]*\d/.test(normalizarBusca(t));
}

/** Termo vazio casa tudo; senão basta um campo conter o termo (normalizado, ou na forma de código quando o termo é um código). */
export function casaBusca(termo: string, ...campos: string[]): boolean {
  const t = normalizarBusca(termo);
  if (!t) return true;
  const tc = pareceCodigo(termo) ? compacto(termo) : "";
  return campos.some((c) => normalizarBusca(c).includes(t) || (tc !== "" && compacto(c).includes(tc)));
}

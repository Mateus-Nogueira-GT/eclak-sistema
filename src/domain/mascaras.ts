// Máscaras de digitação (CPF e telefone brasileiro). O servidor continua guardando só os dígitos
// (`normalizarCpf`, `normalizarTelefone`); a máscara é só para a pessoa ler o que digitou.

const digitos = (t: string, max: number) => t.replace(/\D/g, "").slice(0, max);

/** `000.000.000-00`, formando enquanto se digita. */
export function mascararCpf(texto: string): string {
  const d = digitos(texto, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

/** `(66) 9 9999-9999` (celular, 11 dígitos) ou `(66) 3422-1234` (fixo, 10), formando enquanto se digita. */
export function mascararTelefone(texto: string): string {
  // Colado com o código do país (+55): mais de 11 dígitos começando por 55.
  const todos = texto.replace(/\D/g, "");
  const d = (todos.length > 11 && todos.startsWith("55") ? todos.slice(2) : todos).slice(0, 11);
  if (d.length === 0) return "";
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d[2]} ${d.slice(3, 7)}-${d.slice(7)}`;
}

/**
 * Novo valor do campo com máscara. Se a pessoa apagou só um separador (os dígitos não mudaram), apaga o dígito
 * logo antes dele; sem isso a máscara recolocaria o separador e o campo travaria.
 */
export function digitarComMascara(novo: string, anterior: string, mascarar: (t: string) => string): string {
  const so = (t: string) => t.replace(/\D/g, "");
  if (novo.length < anterior.length && so(novo) === so(anterior)) {
    let p = 0;
    while (p < novo.length && novo[p] === anterior[p]) p++;
    for (let i = p - 1; i >= 0; i--) {
      if (/\d/.test(novo[i])) return mascarar(novo.slice(0, i) + novo.slice(i + 1));
    }
  }
  return mascarar(novo);
}

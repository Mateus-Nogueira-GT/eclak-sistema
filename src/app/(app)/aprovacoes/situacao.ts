import { MOTIVO_SUBSTITUIDA } from "@/domain/aprovacoes";
import type { StatusVersao } from "@/domain/viagens";

type Parte = { status: StatusVersao; comentario: string | null };

/** Versão devolvida só porque o Diretor aprovou uma versão ajustada no lugar dela. */
export const foiSubstituida = (p: Parte) => p.status === "devolvida" && p.comentario === MOTIVO_SUBSTITUIDA;

export function rotuloSituacao(p: Parte): string {
  if (foiSubstituida(p)) return "Substituída por ajuste";
  switch (p.status) {
    case "aguardando":
      return "Aguardando";
    case "aprovada":
      return "Aprovada";
    case "aprovada_com_ajuste":
      return "Aprovada com ajuste";
    case "devolvida":
      return "Devolvida";
  }
}

export function tomSituacao(p: Parte): "ouro" | "agua" | "cinza" {
  return p.status === "aguardando" ? "ouro" : p.status === "aprovada" || p.status === "aprovada_com_ajuste" ? "agua" : "cinza";
}

/** "15.000" → "15,0%" (ao menos uma casa, sem zeros à direita além dela; só texto, sem ponto flutuante). */
export function pctMinima(p: string): string {
  const [inteiro, dec = ""] = p.split(".");
  const d = dec.replace(/0+$/, "").padEnd(1, "0");
  return `${inteiro},${d}%`;
}

/**
 * Decididos (§7.3): a negociação aprovada sem o Diretor, com o motivo. `minima`: margem final igual ou acima da Margem
 * mínima gravada na versão; `nao_piora`: nova forma de pagamento que não piora a margem da versão aprovada (14/12/2026).
 */
export function textoAprovadaSemDiretor(margemMinimaPct: string | null, motivo: "minima" | "nao_piora" | null = "minima"): string {
  if (motivo === "nao_piora") return "Aprovada sem o Diretor (a nova forma de pagamento não piora a margem da versão aprovada)";
  return margemMinimaPct === null
    ? "Aprovada sem o Diretor"
    : `Aprovada sem o Diretor (margem final igual ou acima da mínima de ${pctMinima(margemMinimaPct)})`;
}

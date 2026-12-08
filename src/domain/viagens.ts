// Regras puras de viagens (sem I/O).

import { dataReal } from "./clientes-entrada";

export const STATUS_ORCAMENTO = ["em_edicao", "aguardando_aprovacao", "aprovado", "devolvido", "vendida"] as const;
export type StatusOrcamento = (typeof STATUS_ORCAMENTO)[number];

export const ROTULOS_STATUS_ORCAMENTO: Record<StatusOrcamento, string> = {
  em_edicao: "Em edição",
  aguardando_aprovacao: "Aguardando aprovação",
  aprovado: "Aprovado",
  devolvido: "Devolvido",
  vendida: "Vendida",
};

export const STATUS_VERSAO = ["aguardando", "aprovada", "aprovada_com_ajuste", "devolvida"] as const;
export type StatusVersao = (typeof STATUS_VERSAO)[number];

/** "ECL-0147-01": código do cliente (4 dígitos) e sequencial da viagem (2 dígitos). */
export function formatarCodigoViagem(codigoCliente: number, seq: number): string {
  return `ECL-${String(codigoCliente).padStart(4, "0")}-${String(seq).padStart(2, "0")}`;
}

function diasEntre(inicio: string, fim: string): number {
  return Math.round((Date.parse(`${fim}T00:00:00Z`) - Date.parse(`${inicio}T00:00:00Z`)) / 86_400_000);
}

/** Dias da viagem, inclusivo (14/08 a 01/09 = 19). Datas "YYYY-MM-DD". */
export function diasDaViagem(inicio: string, fim: string): number {
  return diasEntre(inicio, fim) + 1;
}

/** Noites da viagem (14/08 a 01/09 = 18). */
export function noites(inicio: string, fim: string): number {
  return diasEntre(inicio, fim);
}

/** Ordem dos grupos na lista de viagens. */
export const GRUPOS_VIAGENS: StatusOrcamento[] = ["em_edicao", "devolvido", "aguardando_aprovacao", "aprovado", "vendida"];

/** Só grupos com itens, na ordem de GRUPOS_VIAGENS; itens por início e depois código. */
export function agruparViagens<T extends { status: StatusOrcamento; inicio: string; codigo: string }>(
  lista: T[],
): { status: StatusOrcamento; itens: T[] }[] {
  return GRUPOS_VIAGENS.map((status) => ({
    status,
    itens: lista
      .filter((v) => v.status === status)
      .sort((a, b) => (a.inicio < b.inicio ? -1 : a.inicio > b.inicio ? 1 : a.codigo < b.codigo ? -1 : a.codigo > b.codigo ? 1 : 0)),
  })).filter((g) => g.itens.length > 0);
}

export type FiltroListaViagens = {
  busca?: string;
  status?: StatusOrcamento;
  consultorId?: string;
  de?: string;
  ate?: string;
  incluirConciliadas: boolean;
};

// Mesma regex de ehUuid (src/server/acesso.ts); copiada para não importar código de servidor no domínio.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lê os filtros da URL; valor inválido cai no padrão, sem erro. */
export function filtroDaListaDeViagens(sp: Record<string, string | string[] | undefined>): FiltroListaViagens {
  const um = (k: string): string | undefined => {
    const v = Array.isArray(sp[k]) ? sp[k][0] : sp[k];
    return v === undefined ? undefined : v.trim();
  };
  const busca = um("busca") || undefined;
  const st = um("status");
  const status = st && (STATUS_ORCAMENTO as readonly string[]).includes(st) ? (st as StatusOrcamento) : undefined;
  const c = um("consultor");
  const consultorId = c && UUID.test(c) ? c : undefined;
  let de = um("de");
  let ate = um("ate");
  if (de && !dataReal(de)) de = undefined;
  if (ate && !dataReal(ate)) ate = undefined;
  if (de && ate && de > ate) {
    de = undefined;
    ate = undefined;
  }
  return { busca, status, consultorId, de: de || undefined, ate: ate || undefined, incluirConciliadas: um("encerradas") === "1" };
}

/** Percentuais em texto ("17.2", "19.000"): a < b sem ponto flutuante. */
export function margemAbaixo(a: string, b: string): boolean {
  const m = (p: string) => {
    const neg = p.trim().startsWith("-");
    const [i, d = ""] = p.trim().replace("-", "").split(".");
    const v = BigInt(i || "0") * 1000n + BigInt(d.padEnd(3, "0").slice(0, 3));
    return neg ? -v : v;
  };
  return m(a) < m(b);
}

export type MargemDaLinha =
  | { tipo: "vazio" }
  | { tipo: "liquida"; pct: string }
  | { tipo: "vendida"; planejadaPct: string; realPct: string | null; abaixo: boolean };

/**
 * Coluna "Margem" da lista de viagens (spec 2026-12-07-ajustes-layout-auditoria §4.2): vendida mostra planejada → real
 * (destaque quando a real fica abaixo da referência); não vendida mostra a margem líquida; o resto, vazio. Tipo
 * estrutural para o domínio não depender de `src/server`.
 */
export function margemDaLinha(
  o: {
    status: StatusOrcamento;
    estrategico?: { preco: bigint | null; margemPct: string | null } | { erro: string };
    margemVendida?: { planejadaPct: string; realPct: string | null };
  },
  referenciaPct: string | null,
): MargemDaLinha {
  if (o.status === "vendida") {
    if (!o.margemVendida) return { tipo: "vazio" };
    const { planejadaPct, realPct } = o.margemVendida;
    return { tipo: "vendida", planejadaPct, realPct, abaixo: realPct !== null && referenciaPct !== null && margemAbaixo(realPct, referenciaPct) };
  }
  if (o.estrategico && "margemPct" in o.estrategico && o.estrategico.margemPct !== null) {
    return { tipo: "liquida", pct: o.estrategico.margemPct };
  }
  return { tipo: "vazio" };
}

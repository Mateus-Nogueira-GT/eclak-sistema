import { z } from "zod";
import type { ClasseErro } from "./integracoes";

// Regras puras da integração Wooba (APIs da Sakura/Travellink). Spec: docs/superpowers/specs/2026-12-08-integracao-wooba-design.md.
// O Aéreo é um serviço WCF: datas no formato `/Date(ms±hhmm)/` e erro dentro do HTTP 200 (`Exception`, `SessaoExpirada`).
// O Sales devolve `Success`/`Errors` dentro do 200.

/** Data no formato WCF, em UTC (sem deslocamento): `/Date(1657037326000)/`. */
export function paraDataWcf(d: Date): string {
  return `/Date(${d.getTime()})/`;
}

const DATA_WCF = /^\/Date\((-?\d+)([+-]\d{4})?\)\/$/;

/** Lê `/Date(ms)/` ou `/Date(ms-0300)/`. O número já é o instante em UTC; o deslocamento é só informativo. */
export function deDataWcf(s: unknown): Date | null {
  if (typeof s !== "string") return null;
  const m = DATA_WCF.exec(s);
  if (!m) return null;
  const d = new Date(Number(m[1]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function objeto(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Erro de uma resposta 200 do Aéreo; null quando está tudo certo. */
export function erroAereo(json: unknown): ClasseErro | null {
  const o = objeto(json);
  if (!o) return "servidor";
  if (o.SessaoExpirada === true) return "autenticacao";
  if (o.Exception !== null && o.Exception !== undefined) return "recusado";
  return null;
}

/** Erro de uma resposta 200 do Sales; null quando `Success` é true. */
export function erroVendas(json: unknown): ClasseErro | null {
  const o = objeto(json);
  if (!o) return "servidor";
  return o.Success === true ? null : "recusado";
}

export type VooResumo = {
  /** `Id` da viagem na disponibilidade (vai para `ViagemIda`/`ViagemVolta` do Tarifar). */
  id: number;
  /** `IdentificacaoDaViagem` (vai para o Tarifar). */
  identificacao: string;
  trecho: 1 | 2;
  /** IATA da companhia que opera o primeiro voo. */
  companhia: string;
  origem: string;
  destino: string;
  saida: Date;
  chegada: Date;
  paradas: number;
  /** `Preco.TotalGeral` em centavos. */
  totalCentavos: bigint;
  moeda: string;
};

function texto(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function iata(v: unknown): string | null {
  return texto(objeto(v)?.CodigoIata);
}

function centavos(v: unknown): bigint | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  return BigInt(Math.round(v * 100));
}

function resumirViagem(v: unknown, trecho: 1 | 2): VooResumo | null {
  const o = objeto(v);
  if (!o) return null;
  const voos = Array.isArray(o.Voos) ? o.Voos.map(objeto).filter((x) => x !== null) : [];
  if (voos.length === 0) return null;
  const primeiro = voos[0];
  const ultimo = voos[voos.length - 1];
  const preco = objeto(o.Preco);
  const total = centavos(preco?.TotalGeral);
  const saida = deDataWcf(primeiro.DataSaida);
  const chegada = deDataWcf(ultimo.DataChegada);
  const origem = iata(o.Origem) ?? iata(primeiro.Origem);
  const destino = iata(o.Destino) ?? iata(ultimo.Destino);
  const companhia = iata(primeiro.CiaMandatoria) ?? iata(o.CiaMandatoria);
  const identificacao = texto(o.IdentificacaoDaViagem);
  if (typeof o.Id !== "number" || !identificacao || total === null || !saida || !chegada || !origem || !destino || !companhia) {
    return null;
  }
  return {
    id: o.Id,
    identificacao,
    trecho,
    companhia,
    origem,
    destino,
    saida,
    chegada,
    paradas: typeof o.NumeroParadas === "number" ? o.NumeroParadas : Math.max(0, voos.length - 1),
    totalCentavos: total,
    moeda: texto(preco?.Moeda) ?? "BRL",
  };
}

/** Voos de uma resposta de `Disponibilidade` (ida no trecho 1, volta no 2). Viagem incompleta é ignorada. */
export function resumirDisponibilidade(json: unknown): VooResumo[] {
  const o = objeto(json);
  if (!o) return [];
  const lista = (v: unknown, trecho: 1 | 2) =>
    (Array.isArray(v) ? v : []).map((x) => resumirViagem(x, trecho)).filter((x): x is VooResumo => x !== null);
  return [...lista(o.ViagensTrecho1, 1), ...lista(o.ViagensTrecho2, 2)];
}

const UNIQUE_ID = /^[A-Z]{3}-[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

/** `UniqueId` de uma transação do Sales: `AIR-<GUID>`, `TKT-<GUID>`, `HTL-<GUID>`… */
export function ehUniqueIdWooba(v: unknown): v is string {
  return typeof v === "string" && UNIQUE_ID.test(v);
}

/** Corpo da notificação (webhook) do Sales. É só um aviso: os dados valem depois de buscar `details`. */
export const notificacaoWoobaSchema = z.object({
  Api: z.string().max(100).optional(),
  TransactionType: z.number().int().nonnegative(),
  UniqueId: z.string().refine(ehUniqueIdWooba, "UniqueId inválido"),
  Locator: z.string().max(100).nullish(),
  Ticket: z.string().max(100).nullish(),
  LastUpdate: z.string().max(40).nullish(),
});
export type NotificacaoWooba = z.infer<typeof notificacaoWoobaSchema>;

export const ROTULO_TIPO_TRANSACAO: Record<number, string> = {
  0: "Indefinido",
  1: "Reserva aérea",
  100: "Bilhete aéreo",
  2: "Hotel",
  3: "Carro",
  4: "Seguro",
  5: "Serviços",
  6: "Ônibus",
  7: "Cruzeiro",
  8: "Arquivo",
  9: "OTA",
  11: "Taxa de serviço",
  12: "Cesta",
  13: "Corporativo",
  16: "Chip",
  1000: "EMD",
};

export const ROTULO_ESTADO_TRANSACAO: Record<number, string> = {
  0: "Indefinido",
  1: "Nova",
  2: "Reservada",
  3: "Emitindo",
  4: "Emitida",
  5: "Cancelada",
  6: "Sob consulta",
  7: "Pré-venda",
  8: "Erro técnico",
  9: "Recusada",
  10: "Cotação",
  11: "Pendente",
};

const DIA = /^\d{4}-\d{2}-\d{2}$/;
const IATA = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/, "Use o código IATA de 3 letras"));

/** Entrada da busca de voos (Server Action `buscarVoos`). */
export const buscaVoosSchema = z
  .object({
    origem: IATA,
    destino: IATA,
    ida: z.string().regex(DIA),
    volta: z.string().regex(DIA).optional(),
    adultos: z.number().int().min(1).max(9),
    criancas: z.number().int().min(0).max(9).default(0),
    bebes: z.number().int().min(0).max(9).default(0),
    soDiretos: z.boolean().optional(),
  })
  .refine((b) => b.origem !== b.destino, { message: "Origem e destino iguais", path: ["destino"] })
  .refine((b) => !b.volta || b.volta >= b.ida, { message: "A volta é antes da ida", path: ["volta"] })
  .refine((b) => b.bebes <= b.adultos, { message: "Cada bebê precisa de um adulto", path: ["bebes"] })
  .refine((b) => b.adultos + b.criancas <= 9, { message: "No máximo 9 passageiros com assento", path: ["criancas"] });

/** Mensagem para a tela por classe de erro da Wooba (nunca o corpo da resposta). */
export const ERRO_WOOBA: Record<ClasseErro, string> = {
  rede: "Sem conexão com a Sakura agora. Tente de novo em instantes.",
  limite: "Limite de consultas da Sakura atingido. Tente de novo em alguns minutos.",
  autenticacao: "A credencial da Sakura foi recusada. Avise o Diretor.",
  recusado: "A Sakura recusou a busca. Confira os dados e tente de novo.",
  servidor: "A Sakura não respondeu agora. Tente de novo em instantes.",
};

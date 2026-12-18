import { z } from "zod";
import { idade } from "@/domain/clientes";

export const ESCOPO_CONECTOR = "pesquisa-hoteis";

/** Únicos endereços de retorno aceitos no registro (R-C2). */
export const RETORNOS_CLAUDE = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
] as const;

export const PERFIS_CONECTOR = ["diretor", "operacional", "consultor"] as const;

export const DURACAO_ACESSO_S = 3600;
export const DURACAO_CODIGO_S = 600;
export const DURACAO_CONCESSAO_DIAS = 30;

export const LIMITES_PESQUISA = {
  fichas: 20,
  links: 10,
  link: 500,
  nome: 200,
  resumo: 4000,
  pontosAtencao: 1000,
  operadora: 120,
  porViagemPorDia: 30,
} as const;

export function retornoPermitido(uri: string): boolean {
  return (RETORNOS_CLAUDE as readonly string[]).includes(uri);
}

/** Caminho interno seguro para redirecionar após o login; senão, null. */
export function voltaSegura(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000) return null;
  if (!v.startsWith("/")) return null;
  if (/[\u0000-\u001f\u007f]/.test(v)) return null;
  if (v.startsWith("//") || v.includes("\\") || v.includes("://")) return null;
  return v;
}

function dataReal(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [a, mes, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (a < 1900 || a > 2999 || mes < 1 || mes > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(a, mes, 0)).getUTCDate();
}

const dataSchema = z
  .string({ error: msg("use a data como AAAA-MM-DD") })
  .refine(dataReal, { error: msg("use uma data real como AAAA-MM-DD") });

function caminho(path: readonly PropertyKey[]): string {
  let s = "";
  for (const p of path) {
    s += typeof p === "number" ? `[${p}]` : s ? `.${String(p)}` : String(p);
  }
  return s || "pesquisa";
}

/** Mensagem "campo.caminho: formato esperado", para o Claude corrigir sozinho. */
function msg(formato: string) {
  return (iss: { path?: readonly PropertyKey[] }) =>
    `${caminho(iss.path ?? [])}: ${formato}`;
}

const texto = (max: number) =>
  z
    .string({ error: msg("use texto") })
    .max(max, { error: msg(`use até ${max} caracteres`) });

const linkHttps = z
  .string({ error: msg("use um link que comece com https://") })
  .max(LIMITES_PESQUISA.link, {
    error: msg(`use até ${LIMITES_PESQUISA.link} caracteres`),
  })
  .refine((s) => /^https:\/\/[^\s]+$/.test(s), {
    error: msg("use um link que comece com https:// e sem espaços"),
  });

export const precoSchema = z.object(
  {
    moeda: z
      .string({ error: msg("use o código de 3 letras maiúsculas, como EUR") })
      .regex(/^[A-Z]{3}$/, {
        error: msg("use o código de 3 letras maiúsculas, como EUR"),
      }),
    valor: z
      .string({ error: msg("use número com ponto, como 1234.50") })
      .regex(/^\d{1,9}(\.\d{1,2})?$/, {
        error: msg("use número com ponto, como 1234.50"),
      }),
    base: z.enum(["por_noite", "total"], {
      error: msg('use "por_noite" ou "total"'),
    }),
  },
  { error: msg("use um objeto {moeda, valor, base}, ou null se não houver") },
);

export const precoWebSchema = precoSchema.extend({
  site: texto(100),
  consultado_em: dataSchema,
  datas: texto(100),
});

export const fichaSchema = z.object(
  {
    nome: texto(LIMITES_PESQUISA.nome).min(1, {
      error: msg("informe o nome do hotel"),
    }),
    categoria: texto(100).nullish(),
    endereco: texto(300).nullish(),
    avaliacao: texto(50).nullish(),
    avaliacao_fonte: texto(100).nullish(),
    preco_web: precoWebSchema.nullable(),
    preco_cotacao: precoSchema.nullable(),
    pontos_atencao: texto(LIMITES_PESQUISA.pontosAtencao).nullish(),
    links: z
      .array(linkHttps, { error: msg("use uma lista de links https://") })
      .max(LIMITES_PESQUISA.links, {
        error: msg(`use até ${LIMITES_PESQUISA.links} links`),
      }),
  },
  { error: msg("use um objeto com os dados do hotel") },
);

export const pesquisaSchema = z.object(
  {
    operadora: texto(LIMITES_PESQUISA.operadora).min(1, {
      error: msg("informe a operadora"),
    }),
    data_cotacao: dataSchema.nullish(),
    resumo: texto(LIMITES_PESQUISA.resumo),
    fichas: z
      .array(fichaSchema, { error: msg("use uma lista de fichas") })
      .min(1, { error: msg("envie ao menos uma ficha") })
      .max(LIMITES_PESQUISA.fichas, {
        error: msg(`use até ${LIMITES_PESQUISA.fichas} fichas`),
      }),
  },
  { error: msg("envie um objeto {operadora, resumo, fichas}") },
);

export type Preco = z.infer<typeof precoSchema>;
export type PrecoWeb = z.infer<typeof precoWebSchema>;
export type Ficha = z.infer<typeof fichaSchema>;
export type PesquisaHoteis = z.infer<typeof pesquisaSchema>;

/**
 * Criança = menos de 18 anos na data de início da viagem. Nascimento ausente, ilegível ou depois do início conta em
 * `semNascimento` (nunca como adulto nem com idade negativa).
 */
export function passageirosParaPesquisa(
  nascimentos: (string | null)[],
  inicio: string,
): { adultos: number; idadesCriancas: number[]; semNascimento: number } {
  let adultos = 0;
  let semNascimento = 0;
  const idadesCriancas: number[] = [];
  for (const n of nascimentos) {
    if (!n || !dataReal(n) || n > inicio) {
      semNascimento += 1;
      continue;
    }
    const anos = idade(n, inicio);
    if (anos < 18) idadesCriancas.push(anos);
    else adultos += 1;
  }
  return { adultos, idadesCriancas, semNascimento };
}

export function textoPrecoWeb(p: PrecoWeb | null): string {
  if (!p) return "não encontrado";
  const [a, m, d] = p.consultado_em.split("-");
  return `encontrado em ${p.site} em ${d}/${m}/${a}, para ${p.datas}`;
}

/** Código de viagem no formato da busca do sistema: `ECL-0147-01`, `ECL-0147`, `ecl 147-1`. */
const CODIGO_VIAGEM = /^\s*ECL-?\s*(\d{1,6})(?:\s*-\s*(\d{1,4}))?\s*$/i;

/** Número do cliente e sequência da viagem (`null` quando o código vem sem ela); `null` em outro formato. */
export function lerCodigoViagem(texto: string): { cliente: number; seq: number | null } | null {
  const m = CODIGO_VIAGEM.exec(texto);
  if (!m) return null;
  return { cliente: Number(m[1]), seq: m[2] === undefined ? null : Number(m[2]) };
}

/** Centavos em texto decimal com ponto e duas casas (123450n → "1234.50"), sem passar por `number`. */
export function decimalDeCentavos(centavos: bigint): string {
  const sinal = centavos < 0n ? "-" : "";
  const abs = centavos < 0n ? -centavos : centavos;
  return `${sinal}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

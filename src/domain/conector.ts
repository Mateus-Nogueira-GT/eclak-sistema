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
  if (v.startsWith("//") || v.includes("\\")) return null;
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

/** Caracteres de controle, menos tabulação e quebras de linha. O Postgres recusa o nulo em `text` e em `jsonb`. */
const CONTROLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
/** Metade solta de um par substituto (Unicode incompleto): o Postgres recusa a ficha ao gravar o JSON. */
const SUBSTITUTO_SOLTO = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** O que o banco não grava (controle e Unicode incompleto) sai do texto, e os espaços das pontas também. */
export function limparTexto(s: string): string {
  return s.replace(SUBSTITUTO_SOLTO, "").replace(CONTROLE, "").trim();
}

/** Texto livre: limpo antes de medir o tamanho (o Claude não vê esses caracteres e não teria o que corrigir). */
const texto = (max: number) =>
  z
    .string({ error: msg("use texto") })
    .overwrite(limparTexto)
    .max(max, { error: msg(`use até ${max} caracteres`) });

/** Link que a tela consegue abrir: `https:`, com domínio, sem usuário e senha embutidos, sem espaço nem caractere de controle. A tela usa a mesma regra. */
export function linkHttpsValido(s: string): boolean {
  if (/[\s\u0000-\u001f\u007f]/.test(s) || !/^https:\/\//i.test(s)) return false;
  // Unicode incompleto: o parser de URL aceita, mas o Postgres recusa a ficha ao gravar o JSON.
  if (s.replace(SUBSTITUTO_SOLTO, "") !== s) return false;
  try {
    const u = new URL(s);
    // Sem usuário e senha embutidos ("https://booking.com@outro.site") e com domínio de verdade.
    return u.protocol === "https:" && u.username === "" && u.password === "" && u.hostname.includes(".");
  } catch {
    return false;
  }
}

const linkHttps = z
  .string({ error: msg("use um link que comece com https://") })
  .max(LIMITES_PESQUISA.link, {
    error: msg(`use até ${LIMITES_PESQUISA.link} caracteres`),
  })
  .refine(linkHttpsValido, {
    error: msg("use um link completo que comece com https://, com o domínio do site, sem usuário e senha e sem espaços"),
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
      })
      .refine((v) => /[1-9]/.test(v), {
        error: msg("use um valor maior que zero, ou null no lugar do preço se ele não foi encontrado"),
      }),
    base: z.enum(["por_noite", "total"], {
      error: msg('use "por_noite" ou "total"'),
    }),
  },
  { error: msg("use um objeto {moeda, valor, base}, ou null se não houver") },
);

export const precoWebSchema = precoSchema.extend({
  site: texto(100).min(1, { error: msg("informe o site onde o preço foi encontrado") }),
  consultado_em: dataSchema,
  datas: texto(100).min(1, { error: msg("informe as datas da estadia consultada") }),
});

/** Os campos da ficha, sem as regras entre campos (a tela lê as fichas gravadas por aqui). */
export const fichaBase = z.object(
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

/** A ficha que se grava: preço da web e avaliação só com a fonte para conferir (Q13: "sempre com o link"). */
export const fichaSchema = fichaBase
  .refine((f) => f.preco_web === null || f.links.length > 0, {
    path: ["links"],
    error: msg("com preco_web, informe ao menos o link da página onde o preço foi encontrado"),
  })
  .refine((f) => !f.avaliacao || Boolean(f.avaliacao_fonte), {
    path: ["avaliacao_fonte"],
    error: msg("com avaliacao, informe de onde ela veio (por exemplo, booking.com)"),
  });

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

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Escapa só os metacaracteres de fora de classe: `\-` fora de classe é erro de sintaxe numa regex com a flag `u`. */
const escaparRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Minúsculas e sem acento, com o MESMO comprimento (unidade a unidade de UTF-16), para que uma posição achada no
 * texto dobrado valha no original. Espera o texto já em NFC.
 */
function dobrar(t: string): string {
  let r = "";
  for (const ch of t.split("")) {
    const base = /[\uD800-\uDFFF]/.test(ch) ? ch : ch.normalize("NFD")[0].toLowerCase()[0];
    r += base ?? ch;
  }
  return r;
}

/** Partículas de nome: nunca viram `[NOME]` sozinhas (são palavras comuns do texto). */
const PARTICULAS = new Set(["de", "da", "do", "das", "dos", "e", "d", "di", "du", "del", "della", "la", "le", "van", "von", "der", "den", "y"]);
/** Palavras genéricas que abrem o nome do grupo do cliente ("Família Souza", "Casal Prado"): só na primeira posição. */
const GENERICAS = new Set(["familia", "casal", "grupo", "amigos", "amigas", "turma", "sr", "sra", "srta", "dr", "dra"]);
/**
 * Só os marcadores que o `protegerTexto` e esta máscara põem: não se mexe dentro deles. Qualquer outra palavra entre
 * colchetes ("[SOUZA]") é texto comum e passa pela máscara.
 */
const MARCADOR = /\[(?:CPF|CNPJ|PASSAPORTE|RG|TELEFONE|NASCIMENTO|DOCUMENTO|EMAIL|NOME)\]/g;
/** Partes de um mesmo nome que ficaram lado a lado ("[NOME] de [NOME]", "[NOME]-[NOME]") viram um `[NOME]` só. */
const VIZINHOS = /\[NOME\](?:(?:\s+|[-.'’])(?:(?:de|da|do|das|dos|di|del|della|van|von|d)(?:\s+|['’]))?\[NOME\])+/gi;

/**
 * Máscara do conector, depois de `protegerTexto` (spec §3 e Q18: nunca sai nome nem e-mail). Troca por `[EMAIL]` os
 * e-mails (pelo padrão e os `emails` conhecidos) e por `[NOME]` cada palavra dos `nomes` conhecidos da viagem (grupo do
 * cliente, pessoas do cadastro e passageiros): onde quer que apareça, sozinha ou em qualquer combinação, sem olhar
 * acento, caixa, caractere invisível nem forma da letra (`prepararTexto`), como palavra inteira (com ou sem "s" no fim). As partes de um
 * nome com hífen, apóstrofo ou ponto ("Ana-Maria", "D'Ávila") contam em separado. Não troca partícula ("de", "da") nem
 * a palavra genérica que abre o nome do grupo ("Família", "Casal"). Não há exceção para nome de lugar: uma palavra
 * comum ou um lugar igual a um nome do cliente ("Santa Maria", "Lima") sai como `[NOME]`, que é o lado seguro.
 */
/**
 * Texto pronto para as máscaras: sem caractere invisível (formatação, direção, hífen opcional) e com letra e dígito de
 * outra forma gráfica (largura total, negrito matemático) trazidos para o comum, para que "５２９…" ou "Ma\u200bria" não
 * escapem dos padrões. Só troca o que vira UM caractere ASCII e está fora do Latin-1: º, ª e ² ficam como estão.
 * Roda uma vez, ANTES de `protegerTexto` e da máscara de nomes.
 */
export function prepararTexto(t: string): string {
  let r = "";
  for (const ch of t.replace(/\p{Cf}/gu, "")) {
    if (ch === "\u3000") r += " ";
    else if ((ch.codePointAt(0) ?? 0) > 0xff) {
      const comum = ch.normalize("NFKC");
      r += /^[\x21-\x7e]$/.test(comum) ? comum : ch;
    } else r += ch;
  }
  return r.normalize("NFC");
}

export function mascararNomesEmails(texto: string, nomes: string[], emails: string[] = []): string {
  let t = prepararTexto(texto);
  const conhecidos = emails.map((e) => e.trim()).filter((e) => e.includes("@"));
  if (conhecidos.length) t = t.replace(new RegExp(conhecidos.map(escaparRegex).join("|"), "gi"), "[EMAIL]");
  t = t.replace(EMAIL, "[EMAIL]");

  const partes = new Set<string>();
  for (const nome of nomes) {
    const palavras = dobrar(prepararTexto(nome)).match(/[\p{L}\p{N}]+/gu) ?? [];
    palavras.forEach((p, i) => {
      const letras = p.replace(/[^\p{L}]/gu, "").length;
      if (letras < 2 || PARTICULAS.has(p) || (i === 0 && GENERICAS.has(p))) return;
      // Plural ("os Souzas") só para palavra de 4 letras ou mais: "Ma" não pode levar "mas" junto.
      partes.add(letras >= 4 ? `${p}s?` : p);
    });
  }
  if (partes.size === 0) return t;
  const alternativas = [...partes].sort((a, b) => b.length - a.length).join("|");
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternativas})(?![\\p{L}\\p{N}])`, "gu");
  const marcadores = [...t.matchAll(MARCADOR)].map((m) => [m.index, m.index + m[0].length] as const);
  const trechos = [...dobrar(t).matchAll(re)]
    .map((m) => [m.index, m.index + m[0].length] as const)
    .filter(([ini, fim]) => !marcadores.some(([a, b]) => ini >= a && fim <= b));
  for (const [ini, fim] of trechos.reverse()) t = `${t.slice(0, ini)}[NOME]${t.slice(fim)}`;
  return t.replace(VIZINHOS, "[NOME]");
}

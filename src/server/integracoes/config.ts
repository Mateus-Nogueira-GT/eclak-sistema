import "server-only";
import type { Integracao } from "@/domain/integracoes";
import type { OperadoraInfotera } from "@/domain/infotera";
import { urlDeTeste } from "./http";

// Configuração das integrações. O ambiente é lido na chamada (nunca no import) e só os NOMES das variáveis que
// faltam saem daqui para a tela; valores ficam em process.env.

type Ambiente = Record<string, string | undefined>;

/** Comuns às APIs da Wooba (Sakura/Travellink): headers `Developer-Token` e `Developer-Access-Code`. */
const WOOBA_COMUM = ["WOOBA_DEVELOPER_TOKEN", "WOOBA_DEVELOPER_ACCESS_CODE", "WOOBA_CHAVE_PUBLICA"] as const;

export const VARIAVEIS: Record<Integracao, readonly string[]> = {
  drive: ["GOOGLE_SA_EMAIL", "GOOGLE_SA_CHAVE", "GOOGLE_DRIVE_PASTA_RAIZ_ID"],
  ia: ["OPENROUTER_API_KEY"],
  // Sem contrato nem documentação: nenhuma variável e sempre desligada.
  hotelaria: [],
  agendador: ["CRON_SECRET"],
  wooba_aereo: [...WOOBA_COMUM, "WOOBA_AEREO_URL", "WOOBA_AEREO_LOGIN", "WOOBA_AEREO_SENHA"],
  wooba_vendas: [...WOOBA_COMUM, "WOOBA_VENDAS_URL", "WOOBA_VENDAS_IDENTIFICADOR", "WOOBA_VENDAS_SENHA"],
  infotera_newage: [
    "INFOTERA_NEWAGE_URL",
    "INFOTERA_NEWAGE_USUARIO",
    "INFOTERA_NEWAGE_SENHA",
    "INFOTERA_NEWAGE_CLIENT",
    "INFOTERA_NEWAGE_AGENCIA",
    "INFOTERA_NEWAGE_FORNECEDOR_ID",
  ],
  // `NEXT_PUBLIC_SITE_URL` não entra aqui (os testes zeram toda variável desta lista); a regra dele é extra, abaixo.
  conector_claude: ["CONECTOR_CLAUDE_LIGADO"],
};

export const IA_MODELO_PADRAO = "openai/gpt-6.2-sol";
/** Endereço de chat completions do OpenRouter (formato compatível com a OpenAI). */
export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

function ler(env: Ambiente, nome: string): string | null {
  const v = env[nome]?.trim();
  return v ? v : null;
}

export function estadoIntegracao(
  i: Integracao,
  env: Ambiente = process.env,
): { configurada: boolean; faltam: string[] } {
  const nomes = VARIAVEIS[i];
  const faltam = nomes.filter((n) => ler(env, n) === null);
  // Infotera: preenchida mas com valor que desliga a integração (sem isto o cartão diria "Ligada" e a seção sumiria
  // das viagens sem explicação). Só o nome da variável e a regra; o valor nunca sai daqui.
  if (i === "infotera_newage" && faltam.length === 0) faltam.push(...invalidasDaInfotera("newage", env));
  if (i === "conector_claude" && faltam.length === 0) faltam.push(...invalidasDoConector(env));
  return { configurada: nomes.length > 0 && faltam.length === 0, faltam };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalidasDaInfotera(op: OperadoraInfotera, env: Ambiente): string[] {
  const p = `INFOTERA_${op.toUpperCase()}_`;
  const invalidas: string[] = [];
  if (!urlBaseIntegracao(ler(env, `${p}URL`))) invalidas.push(`${p}URL (precisa começar com https://)`);
  if (!/^\d+$/.test(ler(env, `${p}AGENCIA`) ?? "")) invalidas.push(`${p}AGENCIA (só dígitos)`);
  if (!UUID.test(ler(env, `${p}FORNECEDOR_ID`) ?? "")) invalidas.push(`${p}FORNECEDOR_ID (o id do fornecedor no cadastro, um uuid)`);
  return invalidas;
}

function invalidasDoConector(env: Ambiente): string[] {
  const invalidas: string[] = [];
  const ligado = ler(env, "CONECTOR_CLAUDE_LIGADO");
  if (ligado !== null && ligado !== "1") invalidas.push("CONECTOR_CLAUDE_LIGADO (use 1)");
  if (!urlBaseIntegracao(ler(env, "NEXT_PUBLIC_SITE_URL"))) invalidas.push("NEXT_PUBLIC_SITE_URL (precisa começar com https://)");
  return invalidas;
}

export type ConfigDrive = { email: string; chave: string; pastaRaizId: string };
/** `url`: a oficial, ou `OPENROUTER_API_URL` (o endereço completo) quando é loopback HTTP (servidor falso local). */
export type ConfigIA = { apiKey: string; modelo: string; url: string };

export function configDrive(env: Ambiente = process.env): ConfigDrive | null {
  const email = ler(env, "GOOGLE_SA_EMAIL");
  const chave = ler(env, "GOOGLE_SA_CHAVE");
  const pastaRaizId = ler(env, "GOOGLE_DRIVE_PASTA_RAIZ_ID");
  // A chave PEM costuma vir numa linha só, com "\n" literais.
  return email && chave && pastaRaizId ? { email, chave: chave.replace(/\\n/g, "\n"), pastaRaizId } : null;
}

export function configIA(env: Ambiente = process.env): ConfigIA | null {
  const apiKey = ler(env, "OPENROUTER_API_KEY");
  if (!apiKey) return null;
  return { apiKey, modelo: ler(env, "IA_MODELO") ?? IA_MODELO_PADRAO, url: urlDeTeste(env.OPENROUTER_API_URL, OPENROUTER_URL) };
}

// Wooba (spec 2026-12-08-integracao-wooba). Os endereços vêm do ambiente porque a produção é passada pelo
// consolidador (Sakura); só `https:` vale, ou loopback HTTP para o servidor falso local. Qualquer outro valor deixa
// a integração desligada.

export type ConfigWoobaComum = { developerToken: string; accessCode: string; chavePublica: string };
export type ConfigWoobaAereo = ConfigWoobaComum & { url: string; login: string; senha: string };
export type ConfigWoobaVendas = ConfigWoobaComum & { url: string; identificador: string; senha: string };

/** Base de endereço aceita (sem barra no fim) ou null. */
export function urlBaseIntegracao(valor: string | null): string | null {
  if (!valor) return null;
  try {
    const u = new URL(valor);
    if (u.username || u.password || u.search || u.hash) return null;
    if (u.protocol === "https:") return valor.replace(/\/+$/, "");
  } catch {
    return null;
  }
  const teste = urlDeTeste(valor, "");
  return teste === "" ? null : teste;
}

/** Nome antigo, mantido para quem já importa. */
export const urlWooba = urlBaseIntegracao;

function woobaComum(env: Ambiente): ConfigWoobaComum | null {
  const developerToken = ler(env, "WOOBA_DEVELOPER_TOKEN");
  const accessCode = ler(env, "WOOBA_DEVELOPER_ACCESS_CODE");
  const chavePublica = ler(env, "WOOBA_CHAVE_PUBLICA");
  return developerToken && accessCode && chavePublica ? { developerToken, accessCode, chavePublica } : null;
}

export function configWoobaAereo(env: Ambiente = process.env): ConfigWoobaAereo | null {
  const comum = woobaComum(env);
  const url = urlBaseIntegracao(ler(env, "WOOBA_AEREO_URL"));
  const login = ler(env, "WOOBA_AEREO_LOGIN");
  const senha = ler(env, "WOOBA_AEREO_SENHA");
  return comum && url && login && senha ? { ...comum, url, login, senha } : null;
}

export function configWoobaVendas(env: Ambiente = process.env): ConfigWoobaVendas | null {
  const comum = woobaComum(env);
  const url = urlBaseIntegracao(ler(env, "WOOBA_VENDAS_URL"));
  const identificador = ler(env, "WOOBA_VENDAS_IDENTIFICADOR");
  const senha = ler(env, "WOOBA_VENDAS_SENHA");
  return comum && url && identificador && senha ? { ...comum, url, identificador, senha } : null;
}

/** Tamanho mínimo do segredo do caminho do webhook; menor que isso vale como ausente. */
export const SEGREDO_WEBHOOK_MIN = 32;

export function segredoWebhookWooba(env: Ambiente = process.env): string | null {
  const s = ler(env, "WOOBA_WEBHOOK_SEGREDO");
  return s && s.length >= SEGREDO_WEBHOOK_MIN ? s : null;
}

export function segredoWebhookInfotera(env: Ambiente = process.env): string | null {
  const s = ler(env, "INFOTERA_WEBHOOK_SEGREDO");
  return s && s.length >= SEGREDO_WEBHOOK_MIN ? s : null;
}

// Infotera/Infotravel (spec 2026-12-17-integracao-infotera). Só leitura. Agência só dígitos e fornecedor uuid; o
// resto desliga a integração.

export type ConfigInfotera = {
  operadora: OperadoraInfotera;
  base: string;
  usuario: string;
  senha: string;
  client: string;
  agencia: string;
  fornecedorId: string;
  /** Mostra a divergência de valores (só com `INFOTERA_NEWAGE_COMPARAR_VALORES=1`). */
  compararValores: boolean;
  /**
   * Hosts de onde o SERVIDOR pode baixar arquivos da reserva, além do host da própria API
   * (`INFOTERA_NEWAGE_HOSTS_ARQUIVOS`, separados por vírgula; ".exemplo.com" vale para os subdomínios). Vazio: só a API.
   */
  hostsArquivos: string[];
  /** Intervalo mínimo entre o início de duas chamadas com esta credencial (`INFOTERA_INTERVALO_MS`, padrão 150). */
  intervaloMs: number;
};

/** 150 ms entre inícios = no máximo ~6,7 chamadas por segundo, com folga sob o limite de 10/s da Infotravel. */
export const INTERVALO_INFOTERA_MS = 150;
/** Cota da credencial na Infotravel (R-I6: vale o menor dos dois números da documentação). */
export const COTA_INFOTERA_POR_SEGUNDO = 10;

function hostsDe(valor: string | null): string[] {
  return (valor ?? "")
    .split(/[\s,]+/)
    .map((h) => h.trim().toLowerCase())
    .filter((h) => /^\.?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h));
}

/**
 * Menor intervalo aceito fora do servidor falso local: 125 ms, ou 8 chamadas por segundo. A configuração não consegue
 * passar da cota (100 ms dariam exatamente 10/s, sem folga para duas chamadas caírem no mesmo segundo da operadora).
 */
export const INTERVALO_INFOTERA_MINIMO_MS = Math.ceil(1000 / (COTA_INFOTERA_POR_SEGUNDO - 2));

function intervaloDe(valor: string | null, local: boolean): number {
  if (valor === null || !/^\d{1,4}$/.test(valor)) return INTERVALO_INFOTERA_MS;
  return Math.max(local ? 0 : INTERVALO_INFOTERA_MINIMO_MS, Math.min(Number(valor), 5000));
}

export function configInfotera(op: OperadoraInfotera, env: Ambiente = process.env): ConfigInfotera | null {
  // Uma operadora hoje (newage); o prefixo das variáveis acompanha a operadora.
  const p = `INFOTERA_${op.toUpperCase()}_`;
  const url = urlBaseIntegracao(ler(env, `${p}URL`));
  const usuario = ler(env, `${p}USUARIO`);
  const senha = ler(env, `${p}SENHA`);
  const client = ler(env, `${p}CLIENT`);
  const agencia = ler(env, `${p}AGENCIA`);
  const fornecedorId = ler(env, `${p}FORNECEDOR_ID`);
  if (!url || !usuario || !senha || !client || !agencia || !fornecedorId) return null;
  if (!/^\d+$/.test(agencia) || !UUID.test(fornecedorId)) return null;
  return {
    operadora: op,
    base: `${url}/infotravel/api/v1`,
    usuario,
    senha,
    client,
    agencia,
    fornecedorId,
    compararValores: ler(env, `${p}COMPARAR_VALORES`) === "1",
    hostsArquivos: hostsDe(ler(env, `${p}HOSTS_ARQUIVOS`)),
    // `http://` só passa em `urlBaseIntegracao` quando é loopback (servidor falso local): só aí o intervalo pode ser 0.
    intervaloMs: intervaloDe(ler(env, "INFOTERA_INTERVALO_MS"), url.startsWith("http://")),
  };
}

// Conector do Claude (spec 2026-12-18-conector-claude-pesquisa-hoteis). Liga com `CONECTOR_CLAUDE_LIGADO=1` e um
// `NEXT_PUBLIC_SITE_URL` válido (https, ou loopback http nos testes): é a base de todas as URLs públicas do OAuth/MCP.

export type ConfigConector = { site: string; recurso: string; emissor: string };

export function configConector(env: Ambiente = process.env): ConfigConector | null {
  if (ler(env, "CONECTOR_CLAUDE_LIGADO") !== "1") return null;
  const site = urlBaseIntegracao(ler(env, "NEXT_PUBLIC_SITE_URL"));
  return site ? { site, recurso: `${site}/api/mcp`, emissor: site } : null;
}

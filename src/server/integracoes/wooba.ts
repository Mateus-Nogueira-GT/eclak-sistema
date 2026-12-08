import "server-only";
import { constants, createPublicKey, publicEncrypt } from "node:crypto";
import type { ClasseErro } from "@/domain/integracoes";
import { ehUniqueIdWooba, erroAereo, erroVendas, paraDataWcf, resumirDisponibilidade, type VooResumo } from "@/domain/wooba";
import type { ConfigWoobaAereo, ConfigWoobaComum, ConfigWoobaVendas } from "./config";
import { chamar, type Buscar } from "./http";

// Cliente das APIs da Wooba (Sakura/Travellink). Só leitura (spec 2026-12-08-integracao-wooba): Aéreo
// `RecuperarSistemasPesquisa` e `Disponibilidade`, Sales `list` e `details`. Nada que reserve, emita, cancele ou marque
// venda como importada. Corpos de pedido (têm credencial) e de resposta (têm dados de passageiro) nunca são logados.

export type ResultadoWooba<T> = { ok: true; dados: T } | { ok: false; classe: ClasseErro; status: number | null };

function base64url(b64: string): string {
  return b64.replace(/\s+/g, "").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function campoXml(xml: string, nome: string): string | null {
  const m = new RegExp(`<${nome}>\\s*([A-Za-z0-9+/=\\s]+?)\\s*</${nome}>`).exec(xml);
  return m ? m[1] : null;
}

/**
 * `Developer-Access-Code`: o texto cifrado com RSA PKCS#1 v1.5 pela chave pública da Wooba (XML `RSAKeyValue`) e
 * codificado em base64. Lança se a chave for inválida.
 */
export function codigoDeAcesso(chaveXml: string, texto: string): string {
  const n = campoXml(chaveXml, "Modulus");
  const e = campoXml(chaveXml, "Exponent");
  if (!n || !e) throw new Error("Chave pública da Wooba inválida");
  const chave = createPublicKey({ key: { kty: "RSA", n: base64url(n), e: base64url(e) }, format: "jwk" });
  return publicEncrypt({ key: chave, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(texto, "utf8")).toString("base64");
}

function cabecalhos(cfg: ConfigWoobaComum): Record<string, string> | null {
  try {
    return {
      "Content-Type": "application/json",
      Accept: "application/json",
      "Developer-Token": cfg.developerToken,
      "Developer-Access-Code": codigoDeAcesso(cfg.chavePublica, cfg.accessCode),
    };
  } catch {
    return null;
  }
}

async function post(
  buscar: Buscar,
  cfg: ConfigWoobaComum,
  url: string,
  corpo: unknown,
  erroNo200: (json: unknown) => ClasseErro | null,
): Promise<ResultadoWooba<unknown>> {
  const headers = cabecalhos(cfg);
  // Chave pública inválida: a credencial configurada não serve.
  if (!headers) return { ok: false, classe: "autenticacao", status: null };
  const r = await chamar(buscar, url, { method: "POST", headers, body: JSON.stringify(corpo) });
  if (!r.ok) return r;
  const classe = erroNo200(r.json);
  return classe ? { ok: false, classe, status: r.status } : { ok: true, dados: r.json };
}

export type BuscaVoos = {
  /** IATA de cidade ou aeroporto (3 letras). */
  origem: string;
  destino: string;
  /** AAAA-MM-DD. */
  ida: string;
  /** AAAA-MM-DD; ausente = só ida. */
  volta?: string;
  adultos: number;
  criancas: number;
  bebes: number;
  soDiretos?: boolean;
};

/** Meio-dia em Brasília: a data não muda de dia em nenhum fuso do Brasil. */
function dia(aaaaMmDd: string): Date {
  return new Date(`${aaaaMmDd}T12:00:00-03:00`);
}

export function clienteWoobaAereo(cfg: ConfigWoobaAereo, buscar: Buscar) {
  const credencial = { Login: cfg.login, Senha: cfg.senha };
  return {
    async disponibilidade(b: BuscaVoos): Promise<ResultadoWooba<VooResumo[]>> {
      const r = await post(
        buscar,
        cfg,
        `${cfg.url}/Disponibilidade`,
        {
          ...credencial,
          ClienteId: 0,
          ApenasVoosComBagagem: false,
          ApenasVoosDiretos: b.soDiretos ?? false,
          BuscarVoosComBagagem: true,
          BuscarVoosSemBagagem: true,
          Cabine: "",
          CompanhiasPreferenciais: [],
          DataIda: paraDataWcf(dia(b.ida)),
          DataVolta: b.volta ? paraDataWcf(dia(b.volta)) : null,
          Origem: b.origem,
          Destino: b.destino,
          Flex: false,
          MultiplosTrechos: [],
          QuantidadeAdultos: b.adultos,
          QuantidadeCriancas: b.criancas,
          QuantidadeBebes: b.bebes,
          QuantidadeDeVoos: 0,
          Recomendacao: false,
          Sistema: 0,
        },
        erroAereo,
      );
      return r.ok ? { ok: true, dados: resumirDisponibilidade(r.dados) } : r;
    },
    /** Teste de conexão: sistemas disponíveis para SAO → RIO. */
    async testar(): Promise<ResultadoWooba<null>> {
      const r = await post(buscar, cfg, `${cfg.url}/RecuperarSistemasPesquisa`, { ...credencial, Origem: "SAO", Destino: "RIO" }, erroAereo);
      return r.ok ? { ok: true, dados: null } : r;
    },
  };
}

export type TransacaoWooba = {
  tipo: number;
  uniqueId: string;
  localizador: string | null;
  bilhete: string | null;
  estado: number;
  /** `LastUpdate` como veio (horário de Brasília, sem fuso). */
  atualizadaEm: string | null;
};

export type FiltroVendas = {
  de: Date;
  ate: Date;
  soNaoImportadas?: boolean;
};

function textoOuNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function transacoes(json: unknown): TransacaoWooba[] {
  const lista = (json as { Transactions?: unknown } | null)?.Transactions;
  if (!Array.isArray(lista)) return [];
  const out: TransacaoWooba[] = [];
  for (const t of lista) {
    const o = t as Record<string, unknown> | null;
    if (!o || typeof o.TransactionType !== "number" || typeof o.TransactionState !== "number" || !ehUniqueIdWooba(o.UniqueId)) continue;
    out.push({
      tipo: o.TransactionType,
      uniqueId: o.UniqueId,
      localizador: textoOuNull(o.Locator),
      bilhete: textoOuNull(o.Ticket),
      estado: o.TransactionState,
      atualizadaEm: textoOuNull(o.LastUpdate),
    });
  }
  return out;
}

export function clienteWoobaVendas(cfg: ConfigWoobaVendas, buscar: Buscar) {
  const AccessCredentials = { Company: { Identifier: cfg.identificador, Password: cfg.senha } };
  return {
    async listar(f: FiltroVendas): Promise<ResultadoWooba<TransacaoWooba[]>> {
      const r = await post(
        buscar,
        cfg,
        `${cfg.url}/list`,
        {
          DateFrom: f.de.toISOString(),
          DateTo: f.ate.toISOString(),
          FilterDateType: "LastUpdate",
          OffSet: "-03:00:00",
          TransactionTypes: [],
          TransactionStates: [],
          FilterLinkType: "Any",
          FilterImportState: f.soNaoImportadas ? "OnlyNotImported" : "Any",
          Locator: "",
          Ticket: "",
          AccessCredentials,
        },
        erroVendas,
      );
      return r.ok ? { ok: true, dados: transacoes(r.dados) } : r;
    },
    /** `Transaction` completa (pagamentos, taxas, passageiros). O mapeamento para o sistema é da fase 2. */
    async detalhar(uniqueId: string): Promise<ResultadoWooba<unknown>> {
      if (!ehUniqueIdWooba(uniqueId)) return { ok: false, classe: "recusado", status: null };
      const r = await post(
        buscar,
        cfg,
        `${cfg.url}/details`,
        { TransactionUniqueId: uniqueId, OffSet: "-03:00:00", AccessCredentials },
        erroVendas,
      );
      return r.ok ? { ok: true, dados: (r.dados as { Transaction?: unknown }).Transaction ?? null } : r;
    },
    /** Teste de conexão: vendas atualizadas nas últimas 24 h. */
    async testar(agora: Date = new Date()): Promise<ResultadoWooba<null>> {
      const r = await this.listar({ de: new Date(agora.getTime() - 86_400_000), ate: agora });
      return r.ok ? { ok: true, dados: null } : r;
    },
  };
}

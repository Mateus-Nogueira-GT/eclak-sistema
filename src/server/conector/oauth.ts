import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, count, eq, gt, gte, isNull, lt, notExists, or, sql } from "drizzle-orm";
import {
  DURACAO_ACESSO_S,
  DURACAO_CODIGO_S,
  DURACAO_CONCESSAO_DIAS,
  ESCOPO_CONECTOR,
  PERFIS_CONECTOR,
  retornoPermitido,
} from "@/domain/conector";
import type { Perfil } from "@/domain/perfis";
import { registrarAuditoria } from "@/server/auditoria";
import { usuarioAtivoPorId, type UsuarioAtual } from "@/server/auth";
import { db, type Transacao } from "@/server/db/client";
import { conectorClientes, conectorCodigos, conectorConcessoes, conectorTokens } from "@/server/db/schema";
import { configConector, type ConfigConector } from "@/server/integracoes/config";

// Servidor OAuth 2.1 mínimo do Conector do Claude (spec 2026-12-18-conector-claude-pesquisa-hoteis, R-C1 a R-C5 e
// §6.3). Códigos e tokens são opacos (32 bytes aleatórios em base64url) e só o SHA-256 em hex vai para o banco. Nenhuma
// função lança por erro de entrada: devolvem o erro no formato do RFC 6749, com descrição em português e sem segredo.

export type ErroOAuth = { status: 400 | 401 | 429; corpo: { error: string; error_description?: string } };

export type PedidoAutorizacao = {
  /** id interno (uuid) de `conector_clientes`. */
  clienteId: string;
  /** `client_id` público. */
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource: string;
  state: string | null;
};

const ESCOPOS_SUPORTADOS = [ESCOPO_CONECTOR, "offline_access"] as const;
const SEGREDO = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MINUTO_MS = 60_000;
const HORA_MS = 3_600_000;
const DIA_MS = 86_400_000;
/** Registros aceitos por hora, somando todos os clientes (o registro é público). */
const REGISTROS_POR_HORA = 60;

function segredo(): string {
  return randomBytes(32).toString("base64url");
}

function hash(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function erro(error: string, descricao: string): ErroOAuth {
  const status = error === "invalid_client" ? 401 : error === "temporarily_unavailable" ? 429 : 400;
  return { status, corpo: { error, error_description: descricao } };
}

function perfilPermitido(perfil: Perfil): boolean {
  return (PERFIS_CONECTOR as readonly string[]).includes(perfil);
}

/** Usuário ativo e com perfil do conector (R-C5); senão, null. */
async function usuarioDoConector(id: string): Promise<UsuarioAtual | null> {
  const u = await usuarioAtivoPorId(id);
  return u && perfilPermitido(u.perfil) ? u : null;
}

/** Valor único do parâmetro: `undefined` se ausente ou vazio, `null` se repetido (RFC 6749 §3.1). */
function unico(params: URLSearchParams, nome: string): string | undefined | null {
  const v = params.getAll(nome);
  if (v.length > 1) return null;
  return v[0] ? v[0] : undefined;
}

/** Escopos pedidos, sempre com `pesquisa-hoteis` (o único do recurso); null se algum não é suportado. */
function escopoConcedido(pedido: string | undefined): string | null {
  const pedidos = new Set((pedido ?? "").split(" ").filter(Boolean));
  for (const s of pedidos) if (!(ESCOPOS_SUPORTADOS as readonly string[]).includes(s)) return null;
  return ESCOPOS_SUPORTADOS.filter((s) => s === ESCOPO_CONECTOR || pedidos.has(s)).join(" ");
}

function emissor(): string {
  const cfg = configConector();
  if (!cfg) throw new Error("Conector do Claude desligado");
  return cfg.emissor;
}

function urlRetorno(redirectUri: string, campos: Record<string, string | null | undefined>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(campos)) if (v) url.searchParams.set(k, v);
  return url.toString();
}

// ---------------------------------------------------------------------------------------------------------------------
// Registro (DCR, RFC 7591), só para os retornos do Claude (R-C2).
// ---------------------------------------------------------------------------------------------------------------------

export async function registrarCliente(corpo: unknown): Promise<
  | {
      ok: true;
      corpo: {
        client_id: string;
        client_name?: string;
        redirect_uris: string[];
        token_endpoint_auth_method: "none";
        grant_types: string[];
        response_types: ["code"];
      };
    }
  | { ok: false; erro: ErroOAuth }
> {
  if (typeof corpo !== "object" || corpo === null || Array.isArray(corpo)) {
    return { ok: false, erro: erro("invalid_client_metadata", "O corpo do registro precisa ser um objeto JSON.") };
  }
  const c = corpo as Record<string, unknown>;
  const uris = c.redirect_uris;
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    !uris.every((u): u is string => typeof u === "string" && retornoPermitido(u))
  ) {
    return {
      ok: false,
      erro: erro("invalid_redirect_uri", "Só são aceitos os endereços de retorno do Claude (claude.ai e claude.com)."),
    };
  }
  // Qualquer token_endpoint_auth_method pedido vira none (cliente público): o RFC 7591 §3.2.1 deixa o servidor trocar
  // o valor, e a resposta diz o que valeu.
  const nomeInformado =
    typeof c.client_name === "string" ? c.client_name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100) : "";
  const nome = nomeInformado || "Claude";
  const redirectUris = [...new Set(uris)];
  const clientId = segredo();
  // Contar e gravar sob a mesma trava: pedidos simultâneos não leem a mesma contagem e passam todos do teto.
  const aceito = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('conector:registro'))`);
    const [{ recentes }] = await tx
      .select({ recentes: count() })
      .from(conectorClientes)
      .where(gt(conectorClientes.criadoEm, new Date(Date.now() - HORA_MS)));
    if (recentes >= REGISTROS_POR_HORA) return false;
    await tx.insert(conectorClientes).values({ clientId, nome, redirectUris });
    return true;
  });
  if (!aceito) {
    return {
      ok: false,
      erro: erro("temporarily_unavailable", "Muitos registros de cliente na última hora. Tente de novo mais tarde."),
    };
  }
  return {
    ok: true,
    corpo: {
      client_id: clientId,
      client_name: nome,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
  };
}

async function clientePorClientId(clientId: string) {
  const [c] = await db
    .select({ id: conectorClientes.id, redirectUris: conectorClientes.redirectUris })
    .from(conectorClientes)
    .where(eq(conectorClientes.clientId, clientId))
    .limit(1);
  return c ?? null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Pedido de autorização (página de consentimento).
// ---------------------------------------------------------------------------------------------------------------------

export async function validarPedido(
  params: URLSearchParams,
  cfg: ConfigConector,
): Promise<
  | { ok: true; pedido: PedidoAutorizacao }
  | { ok: false; redirecionavel: false; mensagem: string }
  | { ok: false; redirecionavel: true; url: string }
> {
  // Antes de o retorno estar validado, nenhum erro redireciona.
  const clientId = unico(params, "client_id");
  if (!clientId) return { ok: false, redirecionavel: false, mensagem: "Pedido sem identificação do cliente." };
  const cliente = await clientePorClientId(clientId);
  if (!cliente) return { ok: false, redirecionavel: false, mensagem: "Cliente não registrado neste sistema." };
  const redirectUri = unico(params, "redirect_uri");
  if (!redirectUri || !cliente.redirectUris.includes(redirectUri) || !retornoPermitido(redirectUri)) {
    return { ok: false, redirecionavel: false, mensagem: "Endereço de retorno inválido para este cliente." };
  }

  const state = unico(params, "state");
  const voltar = (error: string, descricao: string) => ({
    ok: false as const,
    redirecionavel: true as const,
    url: urlRetorno(redirectUri, { error, error_description: descricao, state, iss: cfg.emissor }),
  });

  if (state === null) return voltar("invalid_request", "Parâmetro state repetido.");
  if (unico(params, "response_type") !== "code") {
    return voltar("unsupported_response_type", "Só o tipo de resposta code é aceito.");
  }
  const codeChallenge = unico(params, "code_challenge");
  if (unico(params, "code_challenge_method") !== "S256" || !codeChallenge || !SEGREDO.test(codeChallenge)) {
    return voltar("invalid_request", "PKCE obrigatório, com code_challenge_method S256.");
  }
  // Sem resource, vale o deste servidor; informado, tem de ser ele (repetido é recusado).
  const resourcePedido = unico(params, "resource");
  const resource = resourcePedido === undefined ? cfg.recurso : resourcePedido;
  if (resource !== cfg.recurso) return voltar("invalid_target", "Recurso inválido para este servidor.");
  const scopePedido = unico(params, "scope");
  const scope = scopePedido === null ? null : escopoConcedido(scopePedido);
  if (!scope) return voltar("invalid_scope", "Escopo não suportado.");

  return {
    ok: true,
    pedido: { clienteId: cliente.id, clientId, redirectUri, codeChallenge, scope, resource, state: state ?? null },
  };
}

/** Grava o código (só o hash) e devolve a URL de retorno com `code`, `state` e `iss`. */
export async function emitirCodigo(usuario: UsuarioAtual, pedido: PedidoAutorizacao): Promise<string> {
  const iss = emissor();
  const codigo = segredo();
  await db.insert(conectorCodigos).values({
    codigoHash: hash(codigo),
    clienteId: pedido.clienteId,
    usuarioId: usuario.id,
    redirectUri: pedido.redirectUri,
    codeChallenge: pedido.codeChallenge,
    scope: pedido.scope,
    resource: pedido.resource,
    expiraEm: new Date(Date.now() + DURACAO_CODIGO_S * 1000),
  });
  return urlRetorno(pedido.redirectUri, { code: codigo, state: pedido.state, iss });
}

export function recusarPedido(pedido: PedidoAutorizacao): string {
  return urlRetorno(pedido.redirectUri, {
    error: "access_denied",
    error_description: "A pessoa recusou o acesso.",
    state: pedido.state,
    iss: emissor(),
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Token (código e renovação).
// ---------------------------------------------------------------------------------------------------------------------

type RespostaToken = {
  access_token: string;
  token_type: "Bearer";
  /** 3600, ou menos quando a concessão vence antes. */
  expires_in: number;
  refresh_token: string;
  scope: string;
};

type ResultadoToken = { ok: true; corpo: RespostaToken } | { ok: false; erro: ErroOAuth };

const falha = (error: string, descricao: string): ResultadoToken => ({ ok: false, erro: erro(error, descricao) });

/** Grava um par novo (acesso e renovação) da concessão. O acesso vence em 1 h ou com a concessão, o que vier antes. */
async function emitirTokens(
  tx: Transacao,
  concessao: { id: string; expiraEm: Date; scope: string },
  agora: Date,
): Promise<RespostaToken> {
  const acesso = segredo();
  const renovacao = segredo();
  const expiraAcesso = new Date(Math.min(agora.getTime() + DURACAO_ACESSO_S * 1000, concessao.expiraEm.getTime()));
  await tx.insert(conectorTokens).values([
    { tokenHash: hash(acesso), concessaoId: concessao.id, tipo: "acesso", expiraEm: expiraAcesso },
    { tokenHash: hash(renovacao), concessaoId: concessao.id, tipo: "renovacao", expiraEm: concessao.expiraEm },
  ]);
  return {
    access_token: acesso,
    token_type: "Bearer",
    expires_in: Math.max(0, Math.floor((expiraAcesso.getTime() - agora.getTime()) / 1000)),
    refresh_token: renovacao,
    scope: concessao.scope,
  };
}

const CAMPOS_TOKEN = [
  "grant_type",
  "code",
  "redirect_uri",
  "client_id",
  "code_verifier",
  "refresh_token",
  "resource",
  "scope",
];

export async function trocarToken(form: URLSearchParams, cfg: ConfigConector): Promise<ResultadoToken> {
  for (const campo of CAMPOS_TOKEN) {
    if (unico(form, campo) === null) return falha("invalid_request", `Parâmetro ${campo} repetido.`);
  }
  const grant = unico(form, "grant_type");
  if (!grant) return falha("invalid_request", "Falta o grant_type.");
  if (grant === "authorization_code") return trocarCodigo(form, cfg);
  if (grant === "refresh_token") return renovar(form, cfg);
  return falha("unsupported_grant_type", "Só authorization_code e refresh_token são aceitos.");
}

async function trocarCodigo(form: URLSearchParams, cfg: ConfigConector): Promise<ResultadoToken> {
  const code = unico(form, "code");
  const redirectUri = unico(form, "redirect_uri");
  const clientId = unico(form, "client_id");
  const verifier = unico(form, "code_verifier");
  if (!code || !redirectUri || !clientId || !verifier) {
    return falha("invalid_request", "Faltam code, redirect_uri, client_id ou code_verifier.");
  }
  const cliente = await clientePorClientId(clientId);
  if (!cliente) return falha("invalid_client", "Cliente não registrado.");
  if (!SEGREDO.test(code)) return falha("invalid_grant", "Código inválido.");
  const codigoHash = hash(code);

  // O dono do código é lido antes da transação, para ela não segurar duas conexões do pool.
  const [previo] = await db
    .select({ usuarioId: conectorCodigos.usuarioId })
    .from(conectorCodigos)
    .where(eq(conectorCodigos.codigoHash, codigoHash))
    .limit(1);
  if (!previo) return falha("invalid_grant", "Código inválido, vencido ou já usado.");
  const usuario = await usuarioDoConector(previo.usuarioId);

  // Uma transação só: trava e gasta o código (qualquer apresentação o consome, certa ou não), cria a concessão, os
  // tokens e a auditoria. Os erros voltam como valor (sem lançar), para o código gasto ficar gravado.
  return db.transaction(async (tx): Promise<ResultadoToken> => {
    const [codigo] = await tx
      .select()
      .from(conectorCodigos)
      .where(eq(conectorCodigos.codigoHash, codigoHash))
      .for("update");
    const agora = new Date();
    if (!codigo || codigo.usadoEm || codigo.expiraEm <= agora) {
      return falha("invalid_grant", "Código inválido, vencido ou já usado.");
    }
    await tx.update(conectorCodigos).set({ usadoEm: agora }).where(eq(conectorCodigos.codigoHash, codigoHash));
    // Sem resource na troca, vale o gravado no código; informado, tem de ser igual a ele.
    const resource = unico(form, "resource");
    if (
      codigo.clienteId !== cliente.id ||
      codigo.redirectUri !== redirectUri ||
      codigo.resource !== cfg.recurso ||
      (resource !== undefined && resource !== codigo.resource)
    ) {
      return falha("invalid_grant", "O código não corresponde a este cliente, retorno ou recurso.");
    }
    if (!VERIFIER.test(verifier) || createHash("sha256").update(verifier).digest("base64url") !== codigo.codeChallenge) {
      return falha("invalid_grant", "O code_verifier não confere com o código.");
    }
    if (!usuario || usuario.id !== codigo.usuarioId) return falha("invalid_grant", "Usuário sem acesso ao conector.");

    const [concessao] = await tx
      .insert(conectorConcessoes)
      .values({
        usuarioId: usuario.id,
        clienteId: cliente.id,
        scope: codigo.scope,
        resource: codigo.resource,
        expiraEm: new Date(agora.getTime() + DURACAO_CONCESSAO_DIAS * 86_400_000),
      })
      .returning();
    await registrarAuditoria(tx, {
      usuarioId: usuario.id,
      tabela: "conector_concessoes",
      registroId: concessao.id,
      acao: "criar",
      depois: {
        usuarioId: concessao.usuarioId,
        clienteId: concessao.clienteId,
        scope: concessao.scope,
        resource: concessao.resource,
        expiraEm: concessao.expiraEm,
      },
    });
    return { ok: true, corpo: await emitirTokens(tx, concessao, agora) };
  });
}

async function renovar(form: URLSearchParams, cfg: ConfigConector): Promise<ResultadoToken> {
  const refresh = unico(form, "refresh_token");
  const clientId = unico(form, "client_id");
  if (!refresh || !clientId) return falha("invalid_request", "Faltam refresh_token ou client_id.");
  const cliente = await clientePorClientId(clientId);
  if (!cliente) return falha("invalid_client", "Cliente não registrado.");
  if (!SEGREDO.test(refresh)) return falha("invalid_grant", "Token de renovação inválido.");
  const tokenHash = hash(refresh);

  // Conferências sem trava primeiro (o usuário é lido fora da transação, para não segurar duas conexões do pool).
  const [previo] = await db
    .select({ concessaoId: conectorTokens.concessaoId, usuarioId: conectorConcessoes.usuarioId })
    .from(conectorTokens)
    .innerJoin(conectorConcessoes, eq(conectorConcessoes.id, conectorTokens.concessaoId))
    .where(and(eq(conectorTokens.tokenHash, tokenHash), eq(conectorTokens.tipo, "renovacao")))
    .limit(1);
  if (!previo) return falha("invalid_grant", "Token de renovação inválido.");
  const usuario = await usuarioDoConector(previo.usuarioId);

  return db.transaction(async (tx): Promise<ResultadoToken> => {
    const [token] = await tx
      .select()
      .from(conectorTokens)
      .where(and(eq(conectorTokens.tokenHash, tokenHash), eq(conectorTokens.tipo, "renovacao")))
      .for("update");
    if (!token) return falha("invalid_grant", "Token de renovação inválido.");
    const [concessao] = await tx
      .select()
      .from(conectorConcessoes)
      .where(eq(conectorConcessoes.id, token.concessaoId))
      .for("update");
    if (concessao.clienteId !== cliente.id) {
      return falha("invalid_grant", "O token de renovação não é deste cliente.");
    }
    const agora = new Date();
    if (token.usadoEm) {
      // Reuso (R-C4): revoga a concessão inteira. O retorno (sem lançar) deixa a transação gravar a revogação.
      if (!concessao.revogadaEm) {
        await tx
          .update(conectorConcessoes)
          .set({ revogadaEm: agora, revogadaPor: null })
          .where(eq(conectorConcessoes.id, concessao.id));
        await registrarAuditoria(tx, {
          usuarioId: null,
          tabela: "conector_concessoes",
          registroId: concessao.id,
          acao: "excluir",
          antes: { usuarioId: concessao.usuarioId, clienteId: concessao.clienteId, expiraEm: concessao.expiraEm },
          depois: { revogadaEm: agora, motivo: "token de renovação reusado" },
        });
      }
      return falha("invalid_grant", "Token de renovação já usado: a conexão foi revogada.");
    }
    if (token.expiraEm <= agora || concessao.revogadaEm || concessao.expiraEm <= agora) {
      return falha("invalid_grant", "Conexão vencida ou revogada.");
    }
    const resource = unico(form, "resource");
    if (concessao.resource !== cfg.recurso || (resource !== undefined && resource !== concessao.resource)) {
      return falha("invalid_grant", "Recurso diferente do concedido.");
    }
    const scopePedido = unico(form, "scope");
    if (scopePedido) {
      const concedidos = concessao.scope.split(" ");
      if (!scopePedido.split(" ").filter(Boolean).every((s) => concedidos.includes(s))) {
        return falha("invalid_scope", "Escopo além do concedido.");
      }
    }
    if (!usuario || usuario.id !== concessao.usuarioId) return falha("invalid_grant", "Usuário sem acesso ao conector.");

    await tx.update(conectorTokens).set({ usadoEm: agora }).where(eq(conectorTokens.tokenHash, tokenHash));
    return { ok: true, corpo: await emitirTokens(tx, concessao, agora) };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Acesso ao MCP (R-C5), revogação e limpeza.
// ---------------------------------------------------------------------------------------------------------------------

export async function validarAcesso(
  authorization: string | null,
  cfg: ConfigConector,
): Promise<{ ok: true; usuario: UsuarioAtual; concessaoId: string } | { ok: false }> {
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? "");
  if (!m) return { ok: false };
  const agora = new Date();
  const [linha] = await db
    .select({
      tokenExpira: conectorTokens.expiraEm,
      concessaoId: conectorConcessoes.id,
      usuarioId: conectorConcessoes.usuarioId,
      scope: conectorConcessoes.scope,
      resource: conectorConcessoes.resource,
      expiraEm: conectorConcessoes.expiraEm,
      revogadaEm: conectorConcessoes.revogadaEm,
    })
    .from(conectorTokens)
    .innerJoin(conectorConcessoes, eq(conectorConcessoes.id, conectorTokens.concessaoId))
    .where(and(eq(conectorTokens.tokenHash, hash(m[1])), eq(conectorTokens.tipo, "acesso")))
    .limit(1);
  if (
    !linha ||
    linha.tokenExpira <= agora ||
    linha.revogadaEm ||
    linha.expiraEm <= agora ||
    linha.resource !== cfg.recurso ||
    !linha.scope.split(" ").includes(ESCOPO_CONECTOR)
  ) {
    return { ok: false };
  }
  const usuario = await usuarioDoConector(linha.usuarioId);
  if (!usuario) return { ok: false };
  await db
    .update(conectorConcessoes)
    .set({ ultimoUsoEm: agora })
    .where(
      and(
        eq(conectorConcessoes.id, linha.concessaoId),
        or(
          isNull(conectorConcessoes.ultimoUsoEm),
          lt(conectorConcessoes.ultimoUsoEm, new Date(agora.getTime() - MINUTO_MS)),
        ),
      ),
    );
  return { ok: true, usuario, concessaoId: linha.concessaoId };
}

/** Revoga a concessão (Admin, R-C12). `false` se não existe ou já estava revogada. */
export async function revogarConcessaoNa(tx: Transacao, concessaoId: string, por: UsuarioAtual): Promise<boolean> {
  if (!UUID.test(concessaoId)) return false;
  const agora = new Date();
  const [c] = await tx
    .update(conectorConcessoes)
    .set({ revogadaEm: agora, revogadaPor: por.id })
    .where(and(eq(conectorConcessoes.id, concessaoId), isNull(conectorConcessoes.revogadaEm)))
    .returning();
  if (!c) return false;
  await registrarAuditoria(tx, {
    usuarioId: por.id,
    tabela: "conector_concessoes",
    registroId: c.id,
    acao: "excluir",
    antes: { usuarioId: c.usuarioId, clienteId: c.clienteId, criadaEm: c.criadaEm, expiraEm: c.expiraEm },
    depois: { revogadaEm: c.revogadaEm, revogadaPor: c.revogadaPor },
  });
  return true;
}

/**
 * Apaga os clientes registrados há mais de 30 dias que nunca ganharam concessão (viva, vencida ou revogada) e não têm
 * código criado nos últimos 30 dias. Assim um registro em uso (código a caminho da troca) ou guardado pelo Claude para
 * uma nova tentativa não some no meio; os códigos velhos vão junto, em cascata.
 */
export async function limparClientesSemConcessao(agora: Date = new Date()): Promise<number> {
  const limite = new Date(agora.getTime() - 30 * DIA_MS);
  const apagados = await db
    .delete(conectorClientes)
    .where(
      and(
        lt(conectorClientes.criadoEm, limite),
        notExists(
          db
            .select({ um: sql`1` })
            .from(conectorConcessoes)
            .where(eq(conectorConcessoes.clienteId, conectorClientes.id)),
        ),
        notExists(
          db
            .select({ um: sql`1` })
            .from(conectorCodigos)
            .where(and(eq(conectorCodigos.clienteId, conectorClientes.id), gte(conectorCodigos.criadoEm, limite))),
        ),
      ),
    )
    .returning({ id: conectorClientes.id });
  return apagados.length;
}

/**
 * Apaga os códigos vencidos há mais de 30 dias (a limpeza de clientes olha os códigos dos últimos 30 dias) e os tokens
 * vencidos há mais de 1 dia. As concessões ficam (histórico do Admin). Um token de renovação usado mas ainda no prazo não
 * sai: é ele que denuncia o reuso (R-C4); depois que vence, a concessão também venceu e o reuso não importa mais.
 */
export async function limparCodigosETokensVencidos(
  agora: Date = new Date(),
): Promise<{ codigosApagados: number; tokensApagados: number }> {
  const codigos = await db
    .delete(conectorCodigos)
    .where(lt(conectorCodigos.expiraEm, new Date(agora.getTime() - 30 * DIA_MS)))
    .returning({ h: conectorCodigos.codigoHash });
  const tokens = await db
    .delete(conectorTokens)
    .where(lt(conectorTokens.expiraEm, new Date(agora.getTime() - DIA_MS)))
    .returning({ h: conectorTokens.tokenHash });
  return { codigosApagados: codigos.length, tokensApagados: tokens.length };
}

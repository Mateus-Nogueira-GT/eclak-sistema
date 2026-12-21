import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { usuarioAtivoPorId, type UsuarioAtual } from "@/server/auth";
import { db, sql } from "@/server/db/client";
import {
  auditoria,
  conectorClientes,
  conectorCodigos,
  conectorConcessoes,
  conectorTokens,
  usuarios,
} from "@/server/db/schema";
import { configConector } from "@/server/integracoes/config";
import {
  emitirCodigo,
  limparClientesSemConcessao,
  limparCodigosETokensVencidos,
  recusarPedido,
  registrarCliente,
  revogarConcessaoNa,
  trocarToken,
  validarAcesso,
  validarPedido,
  type PedidoAutorizacao,
} from "@/server/conector/oauth";
import { criarUsuarioTeste, limparBanco } from "../helpers/db";

const SITE = "http://127.0.0.1:3999";
const RECURSO = `${SITE}/api/mcp`;
const RETORNO = "https://claude.ai/api/mcp/auth_callback";
const HASH = /^[0-9a-f]{64}$/;

function cfg() {
  const c = configConector();
  if (!c) throw new Error("conector desligado no teste");
  return c;
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function usuario(perfil: Parameters<typeof criarUsuarioTeste>[0] = "consultor"): Promise<UsuarioAtual> {
  const { id } = await criarUsuarioTeste(perfil);
  const u = await usuarioAtivoPorId(id);
  if (!u) throw new Error("usuário de teste inativo");
  return u;
}

async function registrar(redirectUris: string[] = [RETORNO]): Promise<string> {
  const r = await registrarCliente({ client_name: "Claude", redirect_uris: redirectUris });
  if (!r.ok) throw new Error(`registro falhou: ${r.erro.corpo.error}`);
  return r.corpo.client_id;
}

function paramsPedido(clientId: string, challenge: string, extra: Record<string, string | null> = {}) {
  const base: Record<string, string | null> = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: RETORNO,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RECURSO,
    scope: "pesquisa-hoteis offline_access",
    state: "estado-123",
    ...extra,
  };
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(base)) if (v !== null) p.set(k, v);
  return p;
}

async function pedido(clientId: string, challenge: string, extra: Record<string, string | null> = {}) {
  const r = await validarPedido(paramsPedido(clientId, challenge, extra), cfg());
  if (!r.ok) throw new Error("pedido recusado");
  return r.pedido;
}

async function autorizar(u: UsuarioAtual, clientId?: string) {
  const id = clientId ?? (await registrar());
  const { verifier, challenge } = pkce();
  const p = await pedido(id, challenge);
  const url = new URL(await emitirCodigo(u, p));
  return { clientId: id, verifier, code: url.searchParams.get("code")!, url, pedido: p };
}

function formCodigo(a: { code: string; clientId: string; verifier: string }, extra: Record<string, string | null> = {}) {
  const base: Record<string, string | null> = {
    grant_type: "authorization_code",
    code: a.code,
    redirect_uri: RETORNO,
    client_id: a.clientId,
    code_verifier: a.verifier,
    resource: RECURSO,
    ...extra,
  };
  const f = new URLSearchParams();
  for (const [k, v] of Object.entries(base)) if (v !== null) f.set(k, v);
  return f;
}

function formRenovar(refresh: string, clientId: string, extra: Record<string, string | null> = {}) {
  const base: Record<string, string | null> = {
    grant_type: "refresh_token",
    refresh_token: refresh,
    client_id: clientId,
    resource: RECURSO,
    ...extra,
  };
  const f = new URLSearchParams();
  for (const [k, v] of Object.entries(base)) if (v !== null) f.set(k, v);
  return f;
}

async function conectar(u: UsuarioAtual) {
  const a = await autorizar(u);
  const r = await trocarToken(formCodigo(a), cfg());
  if (!r.ok) throw new Error(`troca falhou: ${r.erro.corpo.error}`);
  return { ...a, tokens: r.corpo };
}

async function concessaoDe(accessToken: string) {
  const r = await validarAcesso(`Bearer ${accessToken}`, cfg());
  if (!r.ok) throw new Error("acesso inválido");
  return r.concessaoId;
}

function hashDe(s: string) {
  return createHash("sha256").update(s).digest("hex");
}

beforeEach(async () => {
  await limparBanco();
  vi.stubEnv("CONECTOR_CLAUDE_LIGADO", "1");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("registrarCliente", () => {
  it("aceita os retornos do Claude e devolve um client_id aleatório", async () => {
    const r = await registrarCliente({
      client_name: "  Claude  ",
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.corpo.client_id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.corpo.client_name).toBe("Claude");
    expect(r.corpo.redirect_uris).toEqual([
      "https://claude.ai/api/mcp/auth_callback",
      "https://claude.com/api/mcp/auth_callback",
    ]);
    expect(r.corpo.token_endpoint_auth_method).toBe("none");
    expect(r.corpo.response_types).toEqual(["code"]);
    expect(r.corpo.grant_types).toEqual(["authorization_code", "refresh_token"]);
    const [linha] = await db.select().from(conectorClientes).where(eq(conectorClientes.clientId, r.corpo.client_id));
    expect(linha.nome).toBe("Claude");
  });

  it("nome ausente vira Claude; nome longo é cortado em 100", async () => {
    const sem = await registrarCliente({ redirect_uris: [RETORNO] });
    expect(sem.ok && sem.corpo.client_name).toBe("Claude");
    const longo = await registrarCliente({ client_name: "x".repeat(300), redirect_uris: [RETORNO] });
    expect(longo.ok && longo.corpo.client_name).toBe("x".repeat(100));
  });

  it("recusa retorno de outro site, mesmo misturado a um permitido", async () => {
    for (const uris of [["https://evil.test/cb"], [RETORNO, "https://evil.test/cb"], ["http://localhost:3000/cb"]]) {
      const r = await registrarCliente({ redirect_uris: uris });
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.erro.status).toBe(400);
      expect(r.erro.corpo.error).toBe("invalid_redirect_uri");
    }
    expect(await db.select().from(conectorClientes)).toHaveLength(0);
  });

  it("recusa corpo malformado", async () => {
    const casos: [unknown, string][] = [
      [null, "invalid_client_metadata"],
      ["texto", "invalid_client_metadata"],
      [[RETORNO], "invalid_client_metadata"],
      [{}, "invalid_redirect_uri"],
      [{ redirect_uris: RETORNO }, "invalid_redirect_uri"],
      [{ redirect_uris: [] }, "invalid_redirect_uri"],
      [{ redirect_uris: [42] }, "invalid_redirect_uri"],
    ];
    for (const [corpo, erro] of casos) {
      const r = await registrarCliente(corpo);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.erro).toMatchObject({ status: 400, corpo: { error: erro } });
    }
  });

  it("qualquer token_endpoint_auth_method é aceito e registrado como none (RFC 7591 §3.2.1)", async () => {
    for (const metodo of ["client_secret_basic", "client_secret_post", 42]) {
      const r = await registrarCliente({ redirect_uris: [RETORNO], token_endpoint_auth_method: metodo });
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.corpo.token_endpoint_auth_method).toBe("none");
    }
    expect(await db.select().from(conectorClientes)).toHaveLength(3);
  });

  it("no máximo 60 clientes por hora: o 61º recebe 429 temporarily_unavailable; os mais velhos não contam", async () => {
    const velho = new Date(Date.now() - 61 * 60_000);
    await db.insert(conectorClientes).values(
      Array.from({ length: 10 }, (_, i) => ({ clientId: `velho-${i}`, nome: "Claude", redirectUris: [RETORNO], criadoEm: velho })),
    );
    await db.insert(conectorClientes).values(
      Array.from({ length: 59 }, (_, i) => ({ clientId: `recente-${i}`, nome: "Claude", redirectUris: [RETORNO] })),
    );
    expect((await registrarCliente({ redirect_uris: [RETORNO] })).ok).toBe(true);
    const r = await registrarCliente({ redirect_uris: [RETORNO] });
    expect(r).toMatchObject({ ok: false, erro: { status: 429, corpo: { error: "temporarily_unavailable" } } });
    expect(await db.select().from(conectorClientes)).toHaveLength(70);
  });

  it("P2: registros simultâneos não passam de 60 na hora", async () => {
    await db.insert(conectorClientes).values(
      Array.from({ length: 55 }, (_, i) => ({ clientId: `recente-${i}`, nome: "Claude", redirectUris: [RETORNO] })),
    );
    const rs = await Promise.all(Array.from({ length: 12 }, () => registrarCliente({ redirect_uris: [RETORNO] })));
    expect(rs.filter((r) => r.ok)).toHaveLength(5);
    expect(await db.select().from(conectorClientes)).toHaveLength(60);
  });
});

describe("validarPedido", () => {
  it("pedido válido vira PedidoAutorizacao", async () => {
    const clientId = await registrar();
    const { challenge } = pkce();
    const r = await validarPedido(paramsPedido(clientId, challenge), cfg());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [cli] = await db.select().from(conectorClientes).where(eq(conectorClientes.clientId, clientId));
    expect(r.pedido).toEqual({
      clienteId: cli.id,
      clientId,
      redirectUri: RETORNO,
      codeChallenge: challenge,
      scope: "pesquisa-hoteis offline_access",
      resource: RECURSO,
      state: "estado-123",
    });
  });

  it("sem resource vale o recurso deste servidor; resource repetido é recusado", async () => {
    const clientId = await registrar();
    const p = await pedido(clientId, pkce().challenge, { resource: null });
    expect(p.resource).toBe(RECURSO);
    const repetido = paramsPedido(clientId, pkce().challenge);
    repetido.append("resource", RECURSO);
    const r = await validarPedido(repetido, cfg());
    expect(r).toMatchObject({ ok: false, redirecionavel: true });
    if (!r.ok && r.redirecionavel) expect(new URL(r.url).searchParams.get("error")).toBe("invalid_target");
  });

  it("sem scope concede pesquisa-hoteis; sem state segue sem state", async () => {
    const clientId = await registrar();
    const p = await pedido(clientId, pkce().challenge, { scope: null, state: null });
    expect(p.scope).toBe("pesquisa-hoteis");
    expect(p.state).toBeNull();
  });

  it("sem client_id, client_id desconhecido ou redirect_uri diferente do registrado: não redireciona", async () => {
    const clientId = await registrar(["https://claude.ai/api/mcp/auth_callback"]);
    const { challenge } = pkce();
    const casos = [
      paramsPedido(clientId, challenge, { client_id: null }),
      paramsPedido("desconhecido", challenge),
      paramsPedido(clientId, challenge, { redirect_uri: "https://claude.com/api/mcp/auth_callback" }),
      paramsPedido(clientId, challenge, { redirect_uri: "https://evil.test/cb" }),
      paramsPedido(clientId, challenge, { redirect_uri: null }),
    ];
    const repetido = paramsPedido(clientId, challenge);
    repetido.append("redirect_uri", RETORNO);
    casos.push(repetido);
    for (const p of casos) {
      const r = await validarPedido(p, cfg());
      expect(r).toMatchObject({ ok: false, redirecionavel: false });
      if (!r.ok && !r.redirecionavel) expect(r.mensagem.length).toBeGreaterThan(0);
    }
  });

  it("depois de validar o retorno, erros voltam ao redirect_uri com error, state e iss", async () => {
    const clientId = await registrar();
    const { challenge } = pkce();
    const casos: [Record<string, string | null>, string][] = [
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge_method: null }, "invalid_request"],
      [{ code_challenge: null }, "invalid_request"],
      [{ code_challenge: "curto" }, "invalid_request"],
      [{ resource: `${SITE}/api/outro` }, "invalid_target"],
      [{ scope: "admin" }, "invalid_scope"],
      [{ scope: "pesquisa-hoteis admin" }, "invalid_scope"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ response_type: null }, "unsupported_response_type"],
    ];
    for (const [extra, erro] of casos) {
      const r = await validarPedido(paramsPedido(clientId, challenge, extra), cfg());
      expect(r).toMatchObject({ ok: false, redirecionavel: true });
      if (r.ok || !r.redirecionavel) continue;
      const url = new URL(r.url);
      expect(`${url.origin}${url.pathname}`).toBe(RETORNO);
      expect(url.searchParams.get("error")).toBe(erro);
      expect(url.searchParams.get("state")).toBe("estado-123");
      expect(url.searchParams.get("iss")).toBe(SITE);
      expect(url.searchParams.get("code")).toBeNull();
    }
  });
});

describe("emitirCodigo e recusarPedido", () => {
  it("devolve o retorno com code, state e iss e grava só o hash", async () => {
    const u = await usuario();
    const a = await autorizar(u);
    expect(`${a.url.origin}${a.url.pathname}`).toBe(RETORNO);
    expect(a.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.url.searchParams.get("state")).toBe("estado-123");
    expect(a.url.searchParams.get("iss")).toBe(SITE);
    const [linha] = await db.select().from(conectorCodigos);
    expect(linha.codigoHash).toBe(hashDe(a.code));
    expect(linha.usuarioId).toBe(u.id);
    const minutos = (linha.expiraEm.getTime() - Date.now()) / 60_000;
    expect(minutos).toBeGreaterThan(9);
    expect(minutos).toBeLessThanOrEqual(10);
  });

  it("recusar devolve access_denied com state e iss", async () => {
    const clientId = await registrar();
    const p: PedidoAutorizacao = await pedido(clientId, pkce().challenge);
    const url = new URL(recusarPedido(p));
    expect(`${url.origin}${url.pathname}`).toBe(RETORNO);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("estado-123");
    expect(url.searchParams.get("iss")).toBe(SITE);
  });
});

describe("fluxo completo", () => {
  it("código → token → acesso, com o vetor PKCE do RFC 7636", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");

    const u = await usuario("diretor");
    const clientId = await registrar();
    const p = await pedido(clientId, challenge);
    const code = new URL(await emitirCodigo(u, p)).searchParams.get("code")!;
    const r = await trocarToken(formCodigo({ code, clientId, verifier }), cfg());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.corpo).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "pesquisa-hoteis offline_access" });
    expect(r.corpo.access_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.corpo.refresh_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.corpo.refresh_token).not.toBe(r.corpo.access_token);

    const acesso = await validarAcesso(`Bearer ${r.corpo.access_token}`, cfg());
    expect(acesso).toMatchObject({ ok: true, usuario: { id: u.id, perfil: "diretor" } });

    const [conc] = await db.select().from(conectorConcessoes);
    expect(acesso.ok && acesso.concessaoId).toBe(conc.id);
    expect(conc.usuarioId).toBe(u.id);
    expect(conc.resource).toBe(RECURSO);
    const dias = (conc.expiraEm.getTime() - Date.now()) / 86_400_000;
    expect(dias).toBeGreaterThan(29.99);
    expect(dias).toBeLessThanOrEqual(30);

    const [aud] = await db
      .select()
      .from(auditoria)
      .where(and(eq(auditoria.tabela, "conector_concessoes"), eq(auditoria.registroId, conc.id)));
    expect(aud).toMatchObject({ usuarioId: u.id, acao: "criar" });

    // Nada em texto: só hashes de 64 hex, e nenhum segredo nas tabelas nem na auditoria.
    const segredos = [code, r.corpo.access_token, r.corpo.refresh_token];
    const tokens = await db.select().from(conectorTokens);
    expect(tokens).toHaveLength(2);
    for (const t of tokens) expect(t.tokenHash).toMatch(HASH);
    for (const c of await db.select().from(conectorCodigos)) expect(c.codigoHash).toMatch(HASH);
    const despejo = JSON.stringify([
      await db.select().from(conectorClientes),
      await db.select().from(conectorCodigos),
      await db.select().from(conectorConcessoes),
      tokens,
      await db.select().from(auditoria),
    ]);
    for (const s of segredos) {
      expect(despejo).not.toContain(s);
      expect(despejo).toContain(hashDe(s));
    }
  });

  it("validarAcesso recusa cabeçalho ausente, malformado ou token desconhecido", async () => {
    const u = await usuario();
    const { tokens } = await conectar(u);
    for (const h of [null, "", tokens.access_token, `Basic ${tokens.access_token}`, "Bearer ", "Bearer x", `Bearer ${randomBytes(32).toString("base64url")}`]) {
      expect(await validarAcesso(h, cfg())).toEqual({ ok: false });
    }
    expect((await validarAcesso(`bearer ${tokens.access_token}`, cfg())).ok).toBe(true);
  });

  it("refresh token não serve como acesso; access token não serve para renovar", async () => {
    const u = await usuario();
    const { tokens, clientId } = await conectar(u);
    expect(await validarAcesso(`Bearer ${tokens.refresh_token}`, cfg())).toEqual({ ok: false });
    const r = await trocarToken(formRenovar(tokens.access_token, clientId), cfg());
    expect(r).toMatchObject({ ok: false, erro: { status: 400, corpo: { error: "invalid_grant" } } });
  });

  it("concessão de outro recurso não vale no MCP", async () => {
    const u = await usuario();
    const { tokens } = await conectar(u);
    await db.update(conectorConcessoes).set({ resource: `${SITE}/api/outro` });
    expect(await validarAcesso(`Bearer ${tokens.access_token}`, cfg())).toEqual({ ok: false });
  });

  it("atualiza ultimo_uso_em no máximo uma vez por minuto", async () => {
    const u = await usuario();
    const { tokens } = await conectar(u);
    const id = await concessaoDe(tokens.access_token);
    const [a] = await db.select().from(conectorConcessoes).where(eq(conectorConcessoes.id, id));
    expect(a.ultimoUsoEm).not.toBeNull();
    await concessaoDe(tokens.access_token);
    const [b] = await db.select().from(conectorConcessoes).where(eq(conectorConcessoes.id, id));
    expect(b.ultimoUsoEm!.getTime()).toBe(a.ultimoUsoEm!.getTime());
    const antigo = new Date(Date.now() - 2 * 60_000);
    await db.update(conectorConcessoes).set({ ultimoUsoEm: antigo }).where(eq(conectorConcessoes.id, id));
    await concessaoDe(tokens.access_token);
    const [c] = await db.select().from(conectorConcessoes).where(eq(conectorConcessoes.id, id));
    expect(c.ultimoUsoEm!.getTime()).toBeGreaterThan(antigo.getTime());
  });
});

describe("trocarToken com código", () => {
  const erro = (error: string, status = 400) => ({ ok: false, erro: { status, corpo: { error } } });

  it("código reusado → invalid_grant", async () => {
    const u = await usuario();
    const a = await autorizar(u);
    expect((await trocarToken(formCodigo(a), cfg())).ok).toBe(true);
    expect(await trocarToken(formCodigo(a), cfg())).toMatchObject(erro("invalid_grant"));
  });

  it("duas trocas simultâneas do mesmo código: exatamente uma ok e uma concessão", async () => {
    const u = await usuario();
    const a = await autorizar(u);
    const rs = await Promise.all([trocarToken(formCodigo(a), cfg()), trocarToken(formCodigo(a), cfg())]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.find((r) => !r.ok)).toMatchObject(erro("invalid_grant"));
    expect(await db.select().from(conectorConcessoes)).toHaveLength(1);
  });

  it("código vencido → invalid_grant", async () => {
    const u = await usuario();
    const a = await autorizar(u);
    await db.update(conectorCodigos).set({ expiraEm: new Date(Date.now() - 1000) });
    expect(await trocarToken(formCodigo(a), cfg())).toMatchObject(erro("invalid_grant"));
  });

  it("redirect_uri, client_id ou resource diferentes, ou verifier errado → invalid_grant", async () => {
    const u = await usuario();
    const outroCliente = await registrar(["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"]);
    const casos: Record<string, string | null>[] = [
      { redirect_uri: "https://claude.com/api/mcp/auth_callback" },
      { client_id: outroCliente },
      { resource: `${SITE}/api/outro` },
      { code_verifier: pkce().verifier },
      { code_verifier: "curto" },
    ];
    for (const extra of casos) {
      const a = await autorizar(u);
      expect(await trocarToken(formCodigo(a, extra), cfg())).toMatchObject(erro("invalid_grant"));
    }
    expect(await db.select().from(conectorConcessoes)).toHaveLength(0);
    expect(await db.select().from(conectorTokens)).toHaveLength(0);
  });

  it("sem resource na troca vale o recurso gravado no código", async () => {
    const u = await usuario();
    const a = await autorizar(u);
    const r = await trocarToken(formCodigo(a, { resource: null }), cfg());
    expect(r.ok).toBe(true);
    if (r.ok) expect((await validarAcesso(`Bearer ${r.corpo.access_token}`, cfg())).ok).toBe(true);
    // Pedido e troca sem resource também fecham o fluxo.
    const { verifier, challenge } = pkce();
    const p = await pedido(a.clientId, challenge, { resource: null });
    const code = new URL(await emitirCodigo(u, p)).searchParams.get("code")!;
    expect((await trocarToken(formCodigo({ code, clientId: a.clientId, verifier }, { resource: null }), cfg())).ok).toBe(true);
  });

  it("código desconhecido → invalid_grant; client_id desconhecido → invalid_client (401)", async () => {
    const u = await usuario();
    const a = await autorizar(u);
    expect(await trocarToken(formCodigo(a, { code: randomBytes(32).toString("base64url") }), cfg())).toMatchObject(
      erro("invalid_grant"),
    );
    expect(await trocarToken(formCodigo(a, { client_id: "desconhecido" }), cfg())).toMatchObject(
      erro("invalid_client", 401),
    );
  });

  it("campos faltando ou repetidos → invalid_request; grant desconhecido → unsupported_grant_type", async () => {
    const u = await usuario();
    const a = await autorizar(u);
    for (const campo of ["code", "redirect_uri", "client_id", "code_verifier"]) {
      expect(await trocarToken(formCodigo(a, { [campo]: null }), cfg())).toMatchObject(erro("invalid_request"));
    }
    const repetido = formCodigo(a);
    repetido.append("code", a.code);
    expect(await trocarToken(repetido, cfg())).toMatchObject(erro("invalid_request"));
    expect(await trocarToken(formCodigo(a, { grant_type: null }), cfg())).toMatchObject(erro("invalid_request"));
    expect(await trocarToken(formCodigo(a, { grant_type: "password" }), cfg())).toMatchObject(
      erro("unsupported_grant_type"),
    );
    // Nenhum desses erros gastou o código.
    expect((await trocarToken(formCodigo(a), cfg())).ok).toBe(true);
  });

  it("usuário desativado ou com perfil sem conector não troca o código", async () => {
    const u = await usuario();
    const a = await autorizar(u);
    await db.update(usuarios).set({ ativo: false }).where(eq(usuarios.id, u.id));
    expect(await trocarToken(formCodigo(a), cfg())).toMatchObject(erro("invalid_grant"));

    const f = await usuario();
    const b = await autorizar(f);
    await db.update(usuarios).set({ perfil: "fin_operacional" }).where(eq(usuarios.id, f.id));
    expect(await trocarToken(formCodigo(b), cfg())).toMatchObject(erro("invalid_grant"));
    expect(await db.select().from(conectorConcessoes)).toHaveLength(0);
  });

  it("descrições de erro em português e sem o código", async () => {
    const u = await usuario();
    const a = await autorizar(u);
    await trocarToken(formCodigo(a), cfg());
    const r = await trocarToken(formCodigo(a), cfg());
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const texto = JSON.stringify(r.erro);
    expect(texto).not.toContain(a.code);
    expect(texto).not.toContain(hashDe(a.code));
    expect(r.erro.corpo.error_description).toMatch(/código/i);
  });
});

describe("renovação", () => {
  const erro = (error: string, status = 400) => ({ ok: false, erro: { status, corpo: { error } } });

  it("troca o refresh e devolve um novo, sem mudar a validade da concessão", async () => {
    const u = await usuario();
    const { tokens, clientId } = await conectar(u);
    const [antes] = await db.select().from(conectorConcessoes);
    const r = await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.corpo.refresh_token).not.toBe(tokens.refresh_token);
    expect(r.corpo.access_token).not.toBe(tokens.access_token);
    expect(r.corpo).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "pesquisa-hoteis offline_access" });
    expect((await validarAcesso(`Bearer ${r.corpo.access_token}`, cfg())).ok).toBe(true);
    const [depois] = await db.select().from(conectorConcessoes);
    expect(depois.expiraEm.getTime()).toBe(antes.expiraEm.getTime());
    const [novo] = await db
      .select()
      .from(conectorTokens)
      .where(eq(conectorTokens.tokenHash, hashDe(r.corpo.refresh_token)));
    expect(novo.expiraEm.getTime()).toBe(antes.expiraEm.getTime());
    // O novo refresh também renova.
    expect((await trocarToken(formRenovar(r.corpo.refresh_token, clientId), cfg())).ok).toBe(true);
  });

  it("perto do fim da concessão o acesso vence junto com ela", async () => {
    const u = await usuario();
    const { tokens, clientId } = await conectar(u);
    await db.update(conectorConcessoes).set({ expiraEm: new Date(Date.now() + 10 * 60_000) });
    const r = await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.corpo.expires_in).toBeGreaterThan(590);
    expect(r.corpo.expires_in).toBeLessThanOrEqual(600);
    const [t] = await db.select().from(conectorTokens).where(eq(conectorTokens.tokenHash, hashDe(r.corpo.access_token)));
    const [c] = await db.select().from(conectorConcessoes);
    expect(t.expiraEm.getTime()).toBe(c.expiraEm.getTime());
  });

  it("refresh antigo reusado → invalid_grant, concessão revogada e o acesso novo deixa de valer", async () => {
    const u = await usuario();
    const { tokens, clientId } = await conectar(u);
    const r = await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg());
    if (!r.ok) throw new Error("renovação falhou");
    expect(await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg())).toMatchObject(erro("invalid_grant"));
    const [c] = await db.select().from(conectorConcessoes);
    expect(c.revogadaEm).not.toBeNull();
    expect(c.revogadaPor).toBeNull();
    expect(await validarAcesso(`Bearer ${r.corpo.access_token}`, cfg())).toEqual({ ok: false });
    expect(await trocarToken(formRenovar(r.corpo.refresh_token, clientId), cfg())).toMatchObject(erro("invalid_grant"));
    const [aud] = await db
      .select()
      .from(auditoria)
      .where(and(eq(auditoria.registroId, c.id), eq(auditoria.acao, "excluir")));
    expect(aud.usuarioId).toBeNull();
  });

  it("duas renovações simultâneas com o mesmo refresh: exatamente uma ok", async () => {
    const u = await usuario();
    for (let i = 0; i < 6; i++) {
      const { tokens, clientId } = await conectar(u);
      const id = await concessaoDe(tokens.access_token);
      const rs = await Promise.all([
        trocarToken(formRenovar(tokens.refresh_token, clientId), cfg()),
        trocarToken(formRenovar(tokens.refresh_token, clientId), cfg()),
      ]);
      const oks = rs.filter((r) => r.ok);
      expect(oks).toHaveLength(1);
      const falha = rs.find((r) => !r.ok);
      expect(falha).toMatchObject(erro("invalid_grant"));
      const [c] = await db.select().from(conectorConcessoes).where(eq(conectorConcessoes.id, id));
      expect(c.revogadaEm).not.toBeNull();
      const vencedor = oks[0];
      if (vencedor.ok) expect(await validarAcesso(`Bearer ${vencedor.corpo.access_token}`, cfg())).toEqual({ ok: false });
    }
  });

  it("client_id de outro cliente → invalid_grant (sem gastar o refresh); desconhecido → invalid_client", async () => {
    const u = await usuario();
    const { tokens, clientId } = await conectar(u);
    const outro = await registrar();
    expect(await trocarToken(formRenovar(tokens.refresh_token, outro), cfg())).toMatchObject(erro("invalid_grant"));
    expect(await trocarToken(formRenovar(tokens.refresh_token, "desconhecido"), cfg())).toMatchObject(
      erro("invalid_client", 401),
    );
    expect(await trocarToken(formRenovar(tokens.refresh_token, clientId, { client_id: null }), cfg())).toMatchObject(
      erro("invalid_request"),
    );
    expect((await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg())).ok).toBe(true);
  });

  it("resource diferente ou scope além do concedido são recusados", async () => {
    const u = await usuario();
    const { tokens, clientId } = await conectar(u);
    expect(
      await trocarToken(formRenovar(tokens.refresh_token, clientId, { resource: `${SITE}/api/outro` }), cfg()),
    ).toMatchObject(erro("invalid_grant"));
    expect(await trocarToken(formRenovar(tokens.refresh_token, clientId, { scope: "admin" }), cfg())).toMatchObject(
      erro("invalid_scope"),
    );
    expect((await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg())).ok).toBe(true);
  });

  it("refresh vencido → invalid_grant", async () => {
    const u = await usuario();
    const { tokens, clientId } = await conectar(u);
    await db
      .update(conectorTokens)
      .set({ expiraEm: new Date(Date.now() - 1000) })
      .where(eq(conectorTokens.tokenHash, hashDe(tokens.refresh_token)));
    expect(await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg())).toMatchObject(erro("invalid_grant"));
  });
});

describe("acesso", () => {
  const erro = (error: string) => ({ ok: false, erro: { status: 400, corpo: { error } } });

  it("concessão vencida: refresh invalid_grant e acesso recusado", async () => {
    const u = await usuario();
    const { tokens, clientId } = await conectar(u);
    await db.update(conectorConcessoes).set({ expiraEm: new Date(Date.now() - 1000) });
    expect(await validarAcesso(`Bearer ${tokens.access_token}`, cfg())).toEqual({ ok: false });
    expect(await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg())).toMatchObject(erro("invalid_grant"));
  });

  it("usuário desativado perde o acesso na hora e não renova", async () => {
    const u = await usuario();
    const { tokens, clientId } = await conectar(u);
    expect((await validarAcesso(`Bearer ${tokens.access_token}`, cfg())).ok).toBe(true);
    await db.update(usuarios).set({ ativo: false }).where(eq(usuarios.id, u.id));
    expect(await validarAcesso(`Bearer ${tokens.access_token}`, cfg())).toEqual({ ok: false });
    expect(await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg())).toMatchObject(erro("invalid_grant"));
  });

  it("perfil trocado para fin_operacional perde o acesso e não renova", async () => {
    const u = await usuario("operacional");
    const { tokens, clientId } = await conectar(u);
    await db.update(usuarios).set({ perfil: "fin_operacional" }).where(eq(usuarios.id, u.id));
    expect(await validarAcesso(`Bearer ${tokens.access_token}`, cfg())).toEqual({ ok: false });
    expect(await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg())).toMatchObject(erro("invalid_grant"));
  });

  it("access vencido → ok: false", async () => {
    const u = await usuario();
    const { tokens } = await conectar(u);
    await db
      .update(conectorTokens)
      .set({ expiraEm: new Date(Date.now() - 1000) })
      .where(eq(conectorTokens.tokenHash, hashDe(tokens.access_token)));
    expect(await validarAcesso(`Bearer ${tokens.access_token}`, cfg())).toEqual({ ok: false });
  });

  it("concessão sem o escopo pesquisa-hoteis não vale", async () => {
    const u = await usuario();
    const { tokens } = await conectar(u);
    await db.update(conectorConcessoes).set({ scope: "offline_access" });
    expect(await validarAcesso(`Bearer ${tokens.access_token}`, cfg())).toEqual({ ok: false });
  });
});

describe("revogarConcessaoNa", () => {
  it("revoga, corta o acesso e grava a auditoria sem segredo", async () => {
    const diretor = await usuario("diretor");
    const u = await usuario();
    const { tokens, clientId } = await conectar(u);
    const id = await concessaoDe(tokens.access_token);
    expect(await db.transaction((tx) => revogarConcessaoNa(tx, id, diretor))).toBe(true);
    expect(await validarAcesso(`Bearer ${tokens.access_token}`, cfg())).toEqual({ ok: false });
    expect(await trocarToken(formRenovar(tokens.refresh_token, clientId), cfg())).toMatchObject({
      ok: false,
      erro: { corpo: { error: "invalid_grant" } },
    });
    const [c] = await db.select().from(conectorConcessoes).where(eq(conectorConcessoes.id, id));
    expect(c.revogadaPor).toBe(diretor.id);
    expect(c.revogadaEm).not.toBeNull();
    const auds = await db
      .select()
      .from(auditoria)
      .where(and(eq(auditoria.registroId, id), eq(auditoria.acao, "excluir")));
    expect(auds).toHaveLength(1);
    expect(auds[0]).toMatchObject({ usuarioId: diretor.id, tabela: "conector_concessoes" });
    const texto = JSON.stringify(auds);
    for (const s of [tokens.access_token, tokens.refresh_token]) {
      expect(texto).not.toContain(s);
      expect(texto).not.toContain(hashDe(s));
    }
  });

  it("já revogada, inexistente ou id malformado → false, sem auditoria nova", async () => {
    const diretor = await usuario("diretor");
    const u = await usuario();
    const { tokens } = await conectar(u);
    const id = await concessaoDe(tokens.access_token);
    expect(await db.transaction((tx) => revogarConcessaoNa(tx, id, diretor))).toBe(true);
    expect(await db.transaction((tx) => revogarConcessaoNa(tx, id, diretor))).toBe(false);
    expect(await db.transaction((tx) => revogarConcessaoNa(tx, crypto.randomUUID(), diretor))).toBe(false);
    expect(await db.transaction((tx) => revogarConcessaoNa(tx, "nao-e-uuid", diretor))).toBe(false);
    const auds = await db.select().from(auditoria).where(eq(auditoria.acao, "excluir"));
    expect(auds).toHaveLength(1);
  });
});

describe("limparClientesSemConcessao", () => {
  const dias = (d: number, agora: Date) => new Date(agora.getTime() - d * 86_400_000);
  const idade = (clientId: string, criadoEm: Date) =>
    db.update(conectorClientes).set({ criadoEm }).where(eq(conectorClientes.clientId, clientId));

  it("apaga o cliente de 31 dias sem concessão e sem código recente; mantém o de 29 dias", async () => {
    const agora = new Date();
    const velho = await registrar();
    const novo = await registrar();
    await idade(velho, dias(31, agora));
    await idade(novo, dias(29, agora));
    expect(await limparClientesSemConcessao(agora)).toBe(1);
    expect((await db.select().from(conectorClientes)).map((c) => c.clientId)).toEqual([novo]);
  });

  it("cliente de 31 dias com código criado há 1 h sobrevive (e a troca do código continua valendo)", async () => {
    const agora = new Date();
    const u = await usuario();
    const a = await autorizar(u);
    await idade(a.clientId, dias(31, agora));
    await db.update(conectorCodigos).set({ criadoEm: new Date(agora.getTime() - 3_600_000) });
    expect(await limparClientesSemConcessao(agora)).toBe(0);
    expect((await trocarToken(formCodigo(a), cfg())).ok).toBe(true);
  });

  it("cliente de 31 dias com código de 31 dias e sem concessão é apagado", async () => {
    const agora = new Date();
    const u = await usuario();
    const a = await autorizar(u);
    await idade(a.clientId, dias(31, agora));
    await db.update(conectorCodigos).set({ criadoEm: dias(31, agora) });
    expect(await limparClientesSemConcessao(agora)).toBe(1);
    expect(await db.select().from(conectorCodigos)).toHaveLength(0);
  });

  it("cliente de 31 dias com concessão revogada ou vencida sobrevive", async () => {
    const agora = new Date();
    const u = await usuario();
    const revogada = await conectar(u);
    const vencida = await conectar(u);
    const idRevogada = await concessaoDe(revogada.tokens.access_token);
    expect(await db.transaction((tx) => revogarConcessaoNa(tx, idRevogada, u))).toBe(true);
    await db
      .update(conectorConcessoes)
      .set({ expiraEm: dias(1, agora) })
      .where(eq(conectorConcessoes.id, await concessaoDe(vencida.tokens.access_token)));
    await db.update(conectorClientes).set({ criadoEm: dias(31, agora) });
    await db.update(conectorCodigos).set({ criadoEm: dias(31, agora) });
    expect(await limparClientesSemConcessao(agora)).toBe(0);
    expect(await db.select().from(conectorClientes)).toHaveLength(2);
  });
});

describe("limparCodigosETokensVencidos", () => {
  it("apaga códigos vencidos há mais de 30 dias e tokens vencidos há mais de 1 dia; mantém o resto e as concessões", async () => {
    const agora = new Date();
    const u = await usuario();
    const antiga = await conectar(u);
    const atual = await conectar(u);
    const pendente = await autorizar(u);
    // A conexão antiga: renovada uma vez (o refresh usado fica para detectar reuso) e depois vencida há 2 dias.
    const renovada = await trocarToken(formRenovar(antiga.tokens.refresh_token, antiga.clientId), cfg());
    expect(renovada.ok).toBe(true);
    const [cAntiga] = await db
      .select({ id: conectorTokens.concessaoId })
      .from(conectorTokens)
      .where(eq(conectorTokens.tokenHash, hashDe(antiga.tokens.refresh_token)));
    const doisDias = new Date(agora.getTime() - 2 * 86_400_000);
    await db.update(conectorTokens).set({ expiraEm: doisDias }).where(eq(conectorTokens.concessaoId, cAntiga.id));
    await db.update(conectorConcessoes).set({ expiraEm: doisDias }).where(eq(conectorConcessoes.id, cAntiga.id));
    // Códigos ficam 30 dias depois de vencer (a limpeza de clientes olha os códigos dos últimos 30 dias): o vencido há
    // 31 dias sai; o vencido há 2 dias e o da pendente, no prazo, ficam.
    await db
      .update(conectorCodigos)
      .set({ expiraEm: new Date(agora.getTime() - 31 * 86_400_000) })
      .where(eq(conectorCodigos.codigoHash, hashDe(antiga.code)));
    await db
      .update(conectorCodigos)
      .set({ expiraEm: doisDias })
      .where(eq(conectorCodigos.codigoHash, hashDe(atual.code)));
    // Um refresh usado mas ainda no prazo (a conexão atual renovada) não sai: é ele que denuncia o reuso.
    const atualRenovada = await trocarToken(formRenovar(atual.tokens.refresh_token, atual.clientId), cfg());
    expect(atualRenovada.ok).toBe(true);

    expect(await limparCodigosETokensVencidos(agora)).toEqual({ codigosApagados: 1, tokensApagados: 4 });
    const codigos = (await db.select().from(conectorCodigos)).map((c) => c.codigoHash).sort();
    expect(codigos).toEqual([hashDe(atual.code), hashDe(pendente.code)].sort());
    expect(await db.select().from(conectorTokens).where(eq(conectorTokens.concessaoId, cAntiga.id))).toHaveLength(0);
    expect(await db.select().from(conectorConcessoes)).toHaveLength(2);
    // O refresh usado da conexão atual continua lá: reusá-lo ainda revoga a conexão.
    expect(await trocarToken(formRenovar(atual.tokens.refresh_token, atual.clientId), cfg())).toMatchObject({
      ok: false,
      erro: { corpo: { error: "invalid_grant" } },
    });
    const idAtual = await concessaoDe(atual.tokens.access_token).catch(() => "revogada");
    expect(idAtual).toBe("revogada");
    // O código pendente continua valendo.
    expect((await trocarToken(formCodigo(pendente), cfg())).ok).toBe(true);
  });
});

describe("conector desligado", () => {
  it("emitirCodigo lança quando a configuração some", async () => {
    const u = await usuario();
    const clientId = await registrar();
    const p = await pedido(clientId, pkce().challenge);
    vi.stubEnv("CONECTOR_CLAUDE_LIGADO", "");
    await expect(emitirCodigo(u, p)).rejects.toThrow();
    expect(await sql`select 1 from conector_codigos`).toHaveLength(0);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/server/supabase", async () => {
  const h = await import("../helpers/db");
  const base = h.mockSupabase();
  return {
    ...base,
    // `entrar` usa a senha: no teste valida contra o Auth local, sem cookies.
    supabaseServidor: async () => {
      const s = await base.supabaseServidor();
      return {
        auth: {
          ...s.auth,
          signInWithPassword: (p: { email: string; password: string }) => h.anonClient().auth.signInWithPassword(p),
        },
      };
    },
  };
});
import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/server/db/client";
import { auditoria } from "@/server/db/schema";
import { GET as GETRecurso } from "@/app/.well-known/oauth-protected-resource/route";
import { GET as GETRecursoMcp } from "@/app/.well-known/oauth-protected-resource/api/mcp/route";
import { GET as GETServidor } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as GETRegistrar, POST as POSTRegistrar } from "@/app/api/oauth/registrar/route";
import { GET as GETToken, POST as POSTToken } from "@/app/api/oauth/token/route";
import { autorizarConector, recusarConector } from "@/app/conector/autorizar/actions";
import { entrar } from "@/app/login/actions";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";

const SITE = "http://127.0.0.1:3999";
const RETORNO = "https://claude.ai/api/mcp/auth_callback";

function ligar() {
  vi.stubEnv("CONECTOR_CLAUDE_LIGADO", "1");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
}
function desligar() {
  vi.stubEnv("CONECTOR_CLAUDE_LIGADO", "");
}
const req = (url: string, init?: RequestInit) => new Request(`${SITE}${url}`, init);

beforeEach(async () => {
  await limparBanco();
  ligar();
});
afterEach(() => vi.unstubAllEnvs());

describe("metadados", () => {
  it("recurso protegido (as duas rotas)", async () => {
    for (const GET of [GETRecurso, GETRecursoMcp]) {
      const r = await GET();
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(await r.json()).toEqual({
        resource: `${SITE}/api/mcp`,
        authorization_servers: [SITE],
        scopes_supported: ["pesquisa-hoteis"],
        bearer_methods_supported: ["header"],
      });
    }
  });

  it("servidor de autorização", async () => {
    const r = await GETServidor();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      issuer: SITE,
      authorization_endpoint: `${SITE}/conector/autorizar`,
      token_endpoint: `${SITE}/api/oauth/token`,
      registration_endpoint: `${SITE}/api/oauth/registrar`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["pesquisa-hoteis", "offline_access"],
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("conector desligado: as 5 rotas respondem 404", async () => {
    desligar();
    const respostas = [
      await GETRecurso(),
      await GETRecursoMcp(),
      await GETServidor(),
      await POSTRegistrar(req("/api/oauth/registrar", { method: "POST", body: "{}" })),
      await POSTToken(req("/api/oauth/token", { method: "POST", body: "" })),
    ];
    expect(respostas.map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
  });
});

describe("POST /api/oauth/registrar", () => {
  const json = (corpo: unknown) =>
    req("/api/oauth/registrar", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });

  it("201 com client_id", async () => {
    const r = await POSTRegistrar(json({ client_name: "Claude", redirect_uris: [RETORNO] }));
    expect(r.status).toBe(201);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(typeof (await r.json()).client_id).toBe("string");
  });

  it("corpo que não é JSON: 400 invalid_client_metadata", async () => {
    const r = await POSTRegistrar(req("/api/oauth/registrar", { method: "POST", body: "isto nao e json" }));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe("invalid_client_metadata");
  });

  it("retorno fora da lista: 400", async () => {
    const r = await POSTRegistrar(json({ redirect_uris: ["https://evil.test/cb"] }));
    expect(r.status).toBe(400);
  });

  it("GET: 405", async () => {
    expect((await GETRegistrar()).status).toBe(405);
  });
});

describe("POST /api/oauth/token", () => {
  const form = (corpo: string, tipo = "application/x-www-form-urlencoded") =>
    req("/api/oauth/token", { method: "POST", headers: { "content-type": tipo }, body: corpo });

  it("corpo JSON: 400 invalid_request, sem cache", async () => {
    const r = await POSTToken(form(JSON.stringify({ grant_type: "authorization_code" }), "application/json"));
    expect(r.status).toBe(400);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect((await r.json()).error).toBe("invalid_request");
  });

  it("grant_type=password: 400 unsupported_grant_type", async () => {
    const r = await POSTToken(form("grant_type=password&username=a&password=b"));
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe("unsupported_grant_type");
  });

  it("GET: 405", async () => {
    expect((await GETToken()).status).toBe(405);
  });
});

describe("consentimento (server actions)", () => {
  async function pedido() {
    const reg = await POSTRegistrar(
      req("/api/oauth/registrar", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_name: "Claude", redirect_uris: [RETORNO] }),
      }),
    );
    const { client_id } = await reg.json();
    const challenge = createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url");
    return new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: RETORNO,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${SITE}/api/mcp`,
      scope: "pesquisa-hoteis offline_access",
      state: "estado-1",
    }).toString();
  }
  const destino = async (p: Promise<unknown>) => {
    const e = (await p.catch((x) => x)) as { digest?: string };
    expect(String(e.digest)).toContain("NEXT_REDIRECT");
    return String(e.digest).split(";")[2];
  };

  it("consultor autoriza: a URL tem code, state e iss", async () => {
    const c = await criarUsuarioTeste("consultor");
    const url = new URL(await destino(comSessao(c.id, async () => autorizarConector(await pedido()))));
    expect(url.origin + url.pathname).toBe(RETORNO);
    expect(url.searchParams.get("code")).toBeTruthy();
    expect(url.searchParams.get("state")).toBe("estado-1");
    expect(url.searchParams.get("iss")).toBe(SITE);
  });

  it("financeiro operacional: Sem permissão, sem código", async () => {
    const f = await criarUsuarioTeste("fin_operacional");
    const r = await comSessao(f.id, async () => autorizarConector(await pedido()));
    expect(r).toEqual({ erro: "Sem permissão" });
    const r2 = await comSessao(f.id, async () => recusarConector(await pedido()));
    expect(r2).toEqual({ erro: "Sem permissão" });
  });

  it("sem sessão: Sem permissão", async () => {
    expect(await autorizarConector(await pedido())).toEqual({ erro: "Sem permissão" });
  });

  it("pedido adulterado (retorno fora da lista): erro, sem redirecionar", async () => {
    const c = await criarUsuarioTeste("consultor");
    const p = new URLSearchParams(await pedido());
    p.set("redirect_uri", "https://evil.test/cb");
    const r = await comSessao(c.id, async () => autorizarConector(p.toString()));
    expect(r).toEqual({ erro: "Pedido de conexão inválido. Volte ao Claude e tente conectar de novo." });
  });

  it("conector desligado: erro", async () => {
    const c = await criarUsuarioTeste("consultor");
    const p = await pedido();
    desligar();
    expect(await comSessao(c.id, async () => autorizarConector(p))).toEqual({ erro: "Conector desligado" });
  });

  it("recusar: error=access_denied e auditoria", async () => {
    const c = await criarUsuarioTeste("operacional");
    const url = new URL(await destino(comSessao(c.id, async () => recusarConector(await pedido()))));
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("estado-1");
    const linhas = await db
      .select()
      .from(auditoria)
      .where(and(eq(auditoria.tabela, "conector_clientes"), eq(auditoria.usuarioId, c.id)));
    expect(linhas).toHaveLength(1);
    expect(linhas[0].depois).toEqual({ decisao: "recusada" });
  });
});

describe("login: volta", () => {
  const form = (email: string, senha: string, volta?: string) => {
    const f = new FormData();
    f.set("email", email);
    f.set("senha", senha);
    if (volta !== undefined) f.set("volta", volta);
    return f;
  };
  const destino = async (p: Promise<unknown>) => {
    const e = (await p.catch((x) => x)) as { digest?: string };
    expect(String(e.digest)).toContain("NEXT_REDIRECT");
    return String(e.digest).split(";")[2];
  };

  it("volta segura é seguida", async () => {
    const u = await criarUsuarioTeste("consultor");
    const volta = "/conector/autorizar?client_id=x&state=y";
    expect(await destino(entrar({ erro: null }, form(u.email, u.senha, volta)))).toBe(volta);
  });

  it.each(["//evil.test", "https://evil.test", "/\\evil.test", ""])("volta %j cai em /", async (volta) => {
    const u = await criarUsuarioTeste("consultor");
    expect(await destino(entrar({ erro: null }, form(u.email, u.senha, volta)))).toBe("/");
  });

  it("sem volta: /; senha errada continua com erro", async () => {
    const u = await criarUsuarioTeste("consultor");
    expect(await destino(entrar({ erro: null }, form(u.email, u.senha)))).toBe("/");
    expect(await entrar({ erro: null }, form(u.email, "errada", "/x"))).toEqual({ erro: "E-mail ou senha incorretos" });
  });
});

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { configInfotera, estadoIntegracao, segredoWebhookInfotera } from "@/server/integracoes/config";
import { clienteInfotera, esquecerTokensInfotera } from "@/server/integracoes/infotera";

const reserva = readFileSync("tests/domain/fixtures/infotera-reserva.json", "utf8");
const BASE = "https://api.exemplo.com.br/infotravel/api/v1";
const cfg = {
  operadora: "newage" as const,
  base: BASE,
  usuario: "usr-x",
  senha: "senha-x",
  client: "CLI",
  agencia: "2",
  fornecedorId: "11111111-1111-4111-8111-111111111111",
  compararValores: false,
};

type Pedido = { url: string; metodo: string; redirect?: RequestRedirect; headers: Record<string, string>; corpo: string | null };
type Resposta = { status: number; corpo?: string; tipo?: string };
const login = (token = "tok-1", expire = 86400): Resposta => ({
  status: 200,
  corpo: JSON.stringify({ accessToken: token, type: "Bearer", expire_seconds: expire }),
});

/** `fetch` falso: grava tudo e responde pela fila de respostas (a última se repete). */
function falso(...respostas: Resposta[]) {
  const pedidos: Pedido[] = [];
  let i = 0;
  const buscar = (async (url: string | URL | Request, init?: RequestInit) => {
    pedidos.push({
      url: String(url),
      metodo: init?.method ?? "GET",
      redirect: init?.redirect,
      headers: (init?.headers ?? {}) as Record<string, string>,
      corpo: typeof init?.body === "string" ? init.body : null,
    });
    const r = respostas[Math.min(i++, respostas.length - 1)];
    return new Response(r.corpo ?? "", { status: r.status, headers: r.tipo ? { "content-type": r.tipo } : {} });
  }) as typeof fetch;
  return { buscar, pedidos };
}

const ok = (corpo: string): Resposta => ({ status: 200, corpo });

beforeEach(() => esquecerTokensInfotera());

describe("login", () => {
  it("POST <base>/authenticate com o corpo exato e Content-Type JSON", async () => {
    const { buscar, pedidos } = falso(login());
    expect(await clienteInfotera(cfg, buscar).testar()).toEqual({ ok: true });
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0].url).toBe(`${BASE}/authenticate`);
    expect(pedidos[0].metodo).toBe("POST");
    expect(pedidos[0].headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(pedidos[0].corpo!)).toEqual({ username: "usr-x", password: "senha-x", client: "CLI", agency: "2" });
  });

  it("400 no login vira autenticacao; 429 vira limite", async () => {
    expect(await clienteInfotera(cfg, falso({ status: 400 }).buscar).testar()).toEqual({ ok: false, classe: "autenticacao" });
    expect(await clienteInfotera(cfg, falso({ status: 429 }).buscar).testar()).toEqual({ ok: false, classe: "limite" });
  });

  it("não segue redirecionamento: 307/308 no login é recusado e o fetch recebe redirect manual (a senha não vai a outro endereço)", async () => {
    for (const status of [307, 308]) {
      esquecerTokensInfotera();
      const { buscar, pedidos } = falso({ status });
      expect(await clienteInfotera(cfg, buscar).testar()).toEqual({ ok: false, classe: "recusado" });
      expect(pedidos).toHaveLength(1);
      expect(pedidos[0].redirect).toBe("manual");
    }
  });

  it("resposta sem accessToken é servidor", async () => {
    expect(await clienteInfotera(cfg, falso(ok("{}")).buscar).testar()).toEqual({ ok: false, classe: "servidor" });
  });
});

describe("token em cache", () => {
  it("duas leituras seguidas fazem 1 login", async () => {
    const { buscar, pedidos } = falso(login(), ok(reserva));
    const c = clienteInfotera(cfg, buscar);
    expect((await c.detalhe("778213")).ok).toBe(true);
    expect((await c.detalhe("778213")).ok).toBe(true);
    expect(pedidos.filter((p) => p.url.endsWith("/authenticate"))).toHaveLength(1);
  });

  it("duas leituras simultâneas na primeira vez fazem 1 login", async () => {
    const { buscar, pedidos } = falso(login(), ok(reserva));
    const c = clienteInfotera(cfg, buscar);
    const r = await Promise.all([c.detalhe("778213"), c.detalhe("778213")]);
    expect(r.every((x) => x.ok)).toBe(true);
    expect(pedidos.filter((p) => p.url.endsWith("/authenticate"))).toHaveLength(1);
  });

  it("expire_seconds como texto numérico vale", async () => {
    const { buscar, pedidos } = falso(
      { status: 200, corpo: JSON.stringify({ accessToken: "t", expire_seconds: "86400" }) },
      ok(reserva),
    );
    const c = clienteInfotera(cfg, buscar);
    await c.detalhe("778213");
    await c.detalhe("778213");
    expect(pedidos.filter((p) => p.url.endsWith("/authenticate"))).toHaveLength(1);
  });

  it("com expire_seconds 30 (menos 60 s) a segunda leitura faz novo login", async () => {
    const { buscar, pedidos } = falso(login("a", 30), ok(reserva), login("b", 30), ok(reserva));
    const c = clienteInfotera(cfg, buscar);
    await c.detalhe("778213");
    await c.detalhe("778213");
    expect(pedidos.filter((p) => p.url.endsWith("/authenticate"))).toHaveLength(2);
    expect(pedidos[3].headers.Authorization).toBe("Bearer b");
  });

  it("401 numa leitura reautentica e repete uma vez; o segundo 401 é autenticacao", async () => {
    const a = falso(login("a"), { status: 401 }, login("b"), ok(reserva));
    expect((await clienteInfotera(cfg, a.buscar).detalhe("778213")).ok).toBe(true);
    expect(a.pedidos.map((p) => p.url.replace(BASE, ""))).toEqual(["/authenticate", "/booking/778213", "/authenticate", "/booking/778213"]);
    esquecerTokensInfotera();
    const b = falso(login("a"), { status: 401 }, login("b"), { status: 401 });
    expect(await clienteInfotera(cfg, b.buscar).detalhe("778213")).toEqual({ ok: false, classe: "autenticacao" });
    expect(b.pedidos).toHaveLength(4);
  });
});

describe("leituras", () => {
  it("detalhe: GET /booking/778213 com Bearer, sem syncWithProviders nem isDocument", async () => {
    const { buscar, pedidos } = falso(login("tok-9"), ok(reserva));
    const r = await clienteInfotera(cfg, buscar).detalhe("778213");
    expect(r.ok && r.reserva).toBeTruthy();
    const p = pedidos[1];
    expect(p.metodo).toBe("GET");
    expect(p.url).toBe(`${BASE}/booking/778213`);
    expect(p.headers.Authorization).toBe("Bearer tok-9");
    expect(p.url).not.toMatch(/syncWithProviders|isDocument/);
  });

  it("leituras não seguem redirecionamento: 3xx é recusado, com redirect manual no detalhe e na busca", async () => {
    const d = falso(login(), { status: 307 });
    expect(await clienteInfotera(cfg, d.buscar).detalhe("778213")).toEqual({ ok: false, classe: "recusado" });
    expect(d.pedidos.map((p) => p.redirect)).toEqual(["manual", "manual"]);
    esquecerTokensInfotera();
    const b = falso(login(), { status: 302 });
    expect(await clienteInfotera(cfg, b.buscar).listarIds("2026-10-01", "2026-12-01")).toEqual({ ok: false, classe: "recusado" });
    expect(b.pedidos[1].redirect).toBe("manual");
  });

  it("detalhe: 429 vira limite; corpo que não normaliza vira servidor", async () => {
    expect(await clienteInfotera(cfg, falso(login(), { status: 429 }).buscar).detalhe("1")).toEqual({ ok: false, classe: "limite" });
    esquecerTokensInfotera();
    expect(await clienteInfotera(cfg, falso(login(), ok('"x"')).buscar).detalhe("1")).toEqual({ ok: false, classe: "servidor" });
  });

  it("listarIds: search com searchType=CREATION; ids viram texto e entradas sem id numérico são ignoradas", async () => {
    const lista = JSON.stringify({ bookings: [
      { id: 778213, status: "CONFIRMED" },
      { id: "x", status: "CONFIRMED" },
      { status: "CANCELED" },
      { id: 5, status: "CANCELED" },
    ] });
    const { buscar, pedidos } = falso(login(), ok(lista));
    const r = await clienteInfotera(cfg, buscar).listarIds("2026-10-18", "2026-12-17");
    expect(pedidos[1].url).toBe(`${BASE}/backoffice/booking/search?start=2026-10-18&end=2026-12-17&searchType=CREATION`);
    expect(r).toEqual({
      ok: true,
      ids: [
        { id: "778213", status: "CONFIRMED" },
        { id: "5", status: "CANCELED" },
      ],
    });
  });

  it("nunca chama caminho de escrita ou de cotação", async () => {
    const { buscar, pedidos } = falso(login(), ok(reserva), ok("[]"), { status: 200, corpo: "%PDF", tipo: "application/pdf" });
    const c = clienteInfotera(cfg, buscar);
    await c.detalhe("778213");
    await c.listarIds("2026-10-18", "2026-12-17");
    await c.baixarArquivo(`${BASE}/arquivo/1.pdf`);
    expect(pedidos.length).toBeGreaterThanOrEqual(4);
    for (const p of pedidos) expect(p.url).not.toMatch(/checkBooking|searchUncheckedBooking|booking\/update|confirm|cancel|checkRate|cart/);
  });
});

describe("baixarArquivo", () => {
  const pdf: Resposta = { status: 200, corpo: "%PDF-1.4", tipo: "application/pdf" };

  it("mesmo host leva Authorization", async () => {
    const { buscar, pedidos } = falso(login("tok-a"), pdf);
    const r = await clienteInfotera(cfg, buscar).baixarArquivo("https://api.exemplo.com.br/files/v.pdf");
    expect(r.ok && r.mime).toBe("application/pdf");
    expect(pedidos[1].headers.Authorization).toBe("Bearer tok-a");
  });

  it("outro host https vai sem Authorization", async () => {
    const { buscar, pedidos } = falso(login(), pdf);
    const r = await clienteInfotera(cfg, buscar).baixarArquivo("https://outro.com/v.pdf");
    expect(r.ok).toBe(true);
    const p = pedidos[pedidos.length - 1];
    expect(p.url).toBe("https://outro.com/v.pdf");
    expect(p.headers.Authorization).toBeUndefined();
  });

  it("não segue redirecionamento: 3xx é recusado e o fetch recebe redirect manual", async () => {
    const { buscar, pedidos } = falso(login(), { status: 302 });
    expect(await clienteInfotera(cfg, buscar).baixarArquivo("https://api.exemplo.com.br/files/v.pdf")).toEqual({
      ok: false,
      classe: "recusado",
      status: 302,
    });
    expect(pedidos[pedidos.length - 1].redirect).toBe("manual");
  });

  it("http fora do loopback é recusado sem chamar o fetch", async () => {
    const { buscar, pedidos } = falso(login(), pdf);
    expect(await clienteInfotera(cfg, buscar).baixarArquivo("http://outro.com/v.pdf")).toEqual({ ok: false, classe: "recusado", status: null });
    expect(pedidos).toHaveLength(0);
    expect(await clienteInfotera(cfg, buscar).baixarArquivo("lixo")).toEqual({ ok: false, classe: "recusado", status: null });
  });
});

describe("configInfotera", () => {
  const env = {
    INFOTERA_NEWAGE_URL: "https://api.exemplo.com.br/",
    INFOTERA_NEWAGE_USUARIO: "u",
    INFOTERA_NEWAGE_SENHA: "s",
    INFOTERA_NEWAGE_CLIENT: "C",
    INFOTERA_NEWAGE_AGENCIA: "2",
    INFOTERA_NEWAGE_FORNECEDOR_ID: "11111111-1111-4111-8111-111111111111",
  };
  it("liga com tudo e monta a base", () => {
    expect(configInfotera("newage", env)).toEqual({
      operadora: "newage",
      base: "https://api.exemplo.com.br/infotravel/api/v1",
      usuario: "u",
      senha: "s",
      client: "C",
      agencia: "2",
      fornecedorId: "11111111-1111-4111-8111-111111111111",
      compararValores: false,
    });
    expect(estadoIntegracao("infotera_newage", env)).toEqual({ configurada: true, faltam: [] });
  });
  it("desliga com URL http, agência não numérica ou fornecedor que não é uuid", () => {
    expect(configInfotera("newage", { ...env, INFOTERA_NEWAGE_URL: "http://exemplo.com" })).toBeNull();
    expect(configInfotera("newage", { ...env, INFOTERA_NEWAGE_AGENCIA: "SIGLA" })).toBeNull();
    expect(configInfotera("newage", { ...env, INFOTERA_NEWAGE_FORNECEDOR_ID: "abc" })).toBeNull();
    expect(configInfotera("newage", { ...env, INFOTERA_NEWAGE_SENHA: "" })).toBeNull();
  });
  it("aceita loopback http de teste", () => {
    expect(configInfotera("newage", { ...env, INFOTERA_NEWAGE_URL: "http://127.0.0.1:4010" })?.base).toBe("http://127.0.0.1:4010/infotravel/api/v1");
  });
  it("compararValores só com 1", () => {
    expect(configInfotera("newage", { ...env, INFOTERA_NEWAGE_COMPARAR_VALORES: "1" })?.compararValores).toBe(true);
    expect(configInfotera("newage", { ...env, INFOTERA_NEWAGE_COMPARAR_VALORES: "true" })?.compararValores).toBe(false);
  });
  it("segredo do webhook exige 32+ caracteres", () => {
    expect(segredoWebhookInfotera({ INFOTERA_WEBHOOK_SEGREDO: "curto" })).toBeNull();
    expect(segredoWebhookInfotera({ INFOTERA_WEBHOOK_SEGREDO: "x".repeat(32) })).toBe("x".repeat(32));
  });
});

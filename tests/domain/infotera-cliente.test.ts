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
  hostsArquivos: ["arquivos.exemplo.net", ".cdn.exemplo.org"],
  intervaloMs: 0,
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

  it("detalhe: 403 numa reserva é recusado (não é a credencial); 403 na busca continua autenticacao", async () => {
    expect(await clienteInfotera(cfg, falso(login(), { status: 403 }).buscar).detalhe("1")).toEqual({ ok: false, classe: "recusado" });
    esquecerTokensInfotera();
    expect((await clienteInfotera(cfg, falso(login(), { status: 403 }).buscar).listarIds("2026-01-01", "2026-01-02")).ok).toBe(false);
    esquecerTokensInfotera();
    expect(await clienteInfotera(cfg, falso(login(), { status: 403 }).buscar).listarIds("2026-01-01", "2026-01-02")).toMatchObject({ classe: "autenticacao" });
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

  it("host da lista de arquivos vai sem Authorization", async () => {
    const { buscar, pedidos } = falso(pdf);
    const r = await clienteInfotera(cfg, buscar).baixarArquivo("https://arquivos.exemplo.net/v.pdf");
    expect(r.ok).toBe(true);
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0].url).toBe("https://arquivos.exemplo.net/v.pdf");
    expect(pedidos[0].headers.Authorization).toBeUndefined();
    expect((await clienteInfotera(cfg, buscar).baixarArquivo("https://a.cdn.exemplo.org/v.pdf")).ok).toBe(true);
  });

  it("T6: destino fora da lista não é chamado (rede interna, metadados, outro site, outra porta, usuário na URL)", async () => {
    const { buscar, pedidos } = falso(pdf);
    const cliente = clienteInfotera(cfg, buscar);
    for (const url of [
      "https://outro.com/v.pdf",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.5/admin",
      "https://localhost/x",
      "https://arquivos.exemplo.net:8443/v.pdf",
      "https://usuario:senha@arquivos.exemplo.net/v.pdf",
      "https://arquivos.exemplo.net.atacante.com/v.pdf",
      "https://xcdn.exemplo.org/v.pdf",
      "https://api.exemplo.com.br:444/files/v.pdf",
    ]) {
      expect(cliente.destino(url).permitido, url).toBe(false);
      expect(await cliente.baixarArquivo(url), url).toEqual({ ok: false, classe: "recusado", status: null });
    }
    expect(pedidos).toHaveLength(0);
    expect(cliente.destino("https://api.exemplo.com.br/files/v.pdf")).toEqual({ permitido: true, daApi: true });
    expect(cliente.destino("https://arquivos.exemplo.net/v.pdf")).toEqual({ permitido: true, daApi: false });
    // Sem lista configurada, só o host da API.
    expect(clienteInfotera({ ...cfg, hostsArquivos: [] }, buscar).destino("https://arquivos.exemplo.net/v.pdf").permitido).toBe(false);
  });

  it("login recusado no download volta sem status; 401 do próprio arquivo traz o status", async () => {
    expect(await clienteInfotera(cfg, falso({ status: 400 }).buscar).baixarArquivo("https://api.exemplo.com.br/files/v.pdf")).toEqual({
      ok: false,
      classe: "autenticacao",
      status: null,
    });
    esquecerTokensInfotera();
    expect(await clienteInfotera(cfg, falso({ status: 401 }).buscar).baixarArquivo("https://arquivos.exemplo.net/v.pdf")).toEqual({
      ok: false,
      classe: "autenticacao",
      status: 401,
    });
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

describe("fila da credencial (S2)", () => {
  /** `fetch` falso que responde na hora e guarda o instante em que cada chamada começou. */
  function cronometrado() {
    const inicios: number[] = [];
    const buscar = (async (url: string | URL | Request) => {
      inicios.push(performance.now());
      return String(url).endsWith("/authenticate")
        ? new Response(JSON.stringify({ accessToken: "t", expire_seconds: 86400 }), { status: 200 })
        : new Response(reserva, { status: 200 });
    }) as typeof fetch;
    return { buscar, inicios };
  }
  const intervalos = (inicios: number[]) => inicios.slice(1).map((t, i) => t - inicios[i]);

  it("20 detalhes disparados juntos, com resposta imediata, saem a pelo menos intervaloMs um do outro", async () => {
    const { buscar, inicios } = cronometrado();
    const cliente = clienteInfotera({ ...cfg, intervaloMs: 30 }, buscar);
    await Promise.all(Array.from({ length: 20 }, () => cliente.detalhe("778213")));
    expect(inicios).toHaveLength(21); // 1 login + 20 detalhes
    for (const d of intervalos(inicios)) expect(d).toBeGreaterThanOrEqual(25);
  });

  it("clientes diferentes da mesma operadora (cron, aviso e tela) dividem a mesma fila", async () => {
    const { buscar, inicios } = cronometrado();
    const c = { ...cfg, intervaloMs: 30 };
    await clienteInfotera(c, buscar).testar();
    await Promise.all([clienteInfotera(c, buscar).detalhe("778213"), clienteInfotera(c, buscar).detalhe("778213"), clienteInfotera(c, buscar).baixarArquivo("https://arquivos.exemplo.net/v.pdf")]);
    expect(inicios).toHaveLength(4);
    for (const d of intervalos(inicios)) expect(d).toBeGreaterThanOrEqual(25);
  });

  it("processo travado: as chamadas acumuladas não saem todas juntas quando ele volta", async () => {
    const { buscar, inicios } = cronometrado();
    const cliente = clienteInfotera({ ...cfg, intervaloMs: 30 }, buscar);
    await cliente.testar();
    const todas = Promise.all(Array.from({ length: 8 }, () => cliente.detalhe("778213")));
    // O laço de eventos fica ocupado por 400 ms (os relógios das chamadas em espera vencem todos nesse meio tempo).
    await new Promise((r) => setTimeout(r, 5));
    const fim = Date.now() + 400;
    while (Date.now() < fim) { /* ocupado */ }
    await todas;
    expect(inicios).toHaveLength(9);
    for (const d of intervalos(inicios).slice(1)) expect(d).toBeGreaterThanOrEqual(25);
  });

  it("quem espera o login iniciado por outra chamada não passa do próprio prazo", async () => {
    let soltar!: () => void;
    const porta = new Promise<void>((r) => (soltar = r));
    const lento = (async (url: string | URL | Request) => {
      if (String(url).endsWith("/authenticate")) {
        await porta;
        return new Response(JSON.stringify({ accessToken: "t", expire_seconds: 86400 }), { status: 200 });
      }
      return new Response(reserva, { status: 200 });
    }) as typeof fetch;
    const semPrazo = clienteInfotera(cfg, lento).detalhe("778213"); // começa o login, que fica preso
    await new Promise((r) => setTimeout(r, 5));
    const inicio = performance.now();
    const r = await clienteInfotera(cfg, lento, { prazoAte: Date.now() + 30 }).detalhe("778213");
    expect(performance.now() - inicio).toBeLessThan(90);
    expect(r).toEqual({ ok: false, classe: "rede", semTempo: true });
    soltar();
    expect((await semPrazo).ok).toBe(true);
  });

  it("3ª passada: o login compartilhado não herda o prazo de quem o começou", async () => {
    let soltar!: () => void;
    const porta = new Promise<void>((r) => (soltar = r));
    const lento = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/authenticate")) {
        // Obedece ao sinal: se o login fosse feito com o prazo do primeiro, seria cortado aqui.
        await Promise.race([porta, new Promise((_, rej) => init?.signal?.addEventListener("abort", () => rej(new Error("abortado"))))]);
        return new Response(JSON.stringify({ accessToken: "t", expire_seconds: 86400 }), { status: 200 });
      }
      return new Response(reserva, { status: 200 });
    }) as typeof fetch;
    const comPrazoCurto = clienteInfotera(cfg, lento, { prazoAte: Date.now() + 30 }).detalhe("778213");
    await new Promise((r) => setTimeout(r, 5));
    const semPrazo = clienteInfotera(cfg, lento).detalhe("778213"); // o aviso da operadora, sem prazo
    expect(await comPrazoCurto).toMatchObject({ ok: false, classe: "rede" });
    await new Promise((r) => setTimeout(r, 40));
    soltar();
    expect((await semPrazo).ok).toBe(true);
  });

  it("3ª revisão: com o prazo já vencido e sem token, nenhuma chamada sai (nem o login)", async () => {
    const { buscar, inicios } = cronometrado();
    const cliente = clienteInfotera(cfg, buscar, { prazoAte: Date.now() - 1 });
    expect(await cliente.detalhe("778213")).toEqual({ ok: false, classe: "rede", semTempo: true });
    expect(await cliente.baixarArquivo("https://api.exemplo.com.br/files/v.pdf")).toEqual({ ok: false, classe: "rede", status: null, semTempo: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(inicios).toHaveLength(0);
  });

  it("3ª revisão: o login que ninguém mais espera é cancelado; com outro chamador esperando, continua", async () => {
    const abortos: boolean[] = [];
    let soltar!: () => void;
    const porta = new Promise<void>((r) => (soltar = r));
    const lento = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/authenticate")) {
        const i = abortos.push(false) - 1;
        await Promise.race([porta, new Promise((_, rej) => init?.signal?.addEventListener("abort", () => { abortos[i] = true; rej(new Error("abortado")); }))]);
        return new Response(JSON.stringify({ accessToken: "t", expire_seconds: 86400 }), { status: 200 });
      }
      return new Response(reserva, { status: 200 });
    }) as typeof fetch;
    // Só o cron (com prazo) espera: quando ele desiste, o login não fica rodando sozinho.
    expect(await clienteInfotera(cfg, lento, { prazoAte: Date.now() + 30 }).detalhe("778213")).toMatchObject({ ok: false, semTempo: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(abortos).toEqual([true]);
    // Um novo chamador começa outro login (o cancelado não fica na frente).
    const outro = clienteInfotera(cfg, lento).detalhe("778213");
    await new Promise((r) => setTimeout(r, 10));
    expect(abortos).toHaveLength(2);
    soltar();
    expect((await outro).ok).toBe(true);
    expect(abortos[1]).toBe(false);
  });

  it("4ª passada: quando quem tinha prazo desiste e outro chamador ainda espera, o login NÃO é cancelado", async () => {
    let abortado = false;
    let logins = 0;
    let soltar!: () => void;
    const porta = new Promise<void>((r) => (soltar = r));
    const lento = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/authenticate")) {
        logins++;
        await Promise.race([porta, new Promise((_, rej) => init?.signal?.addEventListener("abort", () => { abortado = true; rej(new Error("abortado")); }))]);
        return new Response(JSON.stringify({ accessToken: "t", expire_seconds: 86400 }), { status: 200 });
      }
      return new Response(reserva, { status: 200 });
    }) as typeof fetch;
    const cron = clienteInfotera(cfg, lento, { prazoAte: Date.now() + 30 }).detalhe("778213");
    await new Promise((r) => setTimeout(r, 5));
    const aviso = clienteInfotera(cfg, lento).detalhe("778213");
    expect(await cron).toMatchObject({ ok: false, semTempo: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(abortado).toBe(false);
    soltar();
    expect((await aviso).ok).toBe(true);
    expect(logins).toBe(1);
  });

  it("3ª passada: desistir da vez por falta de tempo vem marcado (não é falha de rede)", async () => {
    const { buscar } = cronometrado();
    const cliente = clienteInfotera({ ...cfg, intervaloMs: 200 }, buscar, { prazoAte: Date.now() + 150 });
    await cliente.testar();
    expect(await cliente.detalhe("778213")).toEqual({ ok: false, classe: "rede", semTempo: true });
    expect(await cliente.baixarArquivo("https://arquivos.exemplo.net/v.pdf")).toEqual({ ok: false, classe: "rede", status: null, semTempo: true });
  });

  it("a vez que só chegaria depois do prazo não é esperada: a chamada nem começa", async () => {
    const { buscar, inicios } = cronometrado();
    const cliente = clienteInfotera({ ...cfg, intervaloMs: 200 }, buscar, { prazoAte: Date.now() + 150 });
    const r = await Promise.all([cliente.detalhe("778213"), cliente.detalhe("778213"), cliente.detalhe("778213")]);
    // login (0 ms) e o primeiro detalhe (200 ms) já passam do prazo de 150 ms para os outros.
    expect(r.filter((x) => !x.ok).length).toBeGreaterThanOrEqual(2);
    expect(inicios.length).toBeLessThanOrEqual(2);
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
      hostsArquivos: [],
      intervaloMs: 150,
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
  it("hosts de arquivos: lista por vírgula ou espaço, em minúsculas, só nomes de host; intervalo de 0 a 5000 ms", () => {
    const c = configInfotera("newage", { ...env, INFOTERA_NEWAGE_HOSTS_ARQUIVOS: " Arquivos.Exemplo.net, .cdn.exemplo.org  https://x.test/a 10.0.0.1/8 localhost", INFOTERA_INTERVALO_MS: "0" });
    expect(c?.hostsArquivos).toEqual(["arquivos.exemplo.net", ".cdn.exemplo.org"]);
    // Fora do servidor falso local, o intervalo não desce abaixo do que a cota de 10 chamadas por segundo permite.
    expect(c?.intervaloMs).toBe(125);
    expect(configInfotera("newage", { ...env, INFOTERA_INTERVALO_MS: "50" })?.intervaloMs).toBe(125);
    expect(1000 / configInfotera("newage", { ...env, INFOTERA_INTERVALO_MS: "1" })!.intervaloMs).toBeLessThan(10);
    expect(configInfotera("newage", { ...env, INFOTERA_NEWAGE_URL: "http://127.0.0.1:4010", INFOTERA_INTERVALO_MS: "0" })?.intervaloMs).toBe(0);
    expect(configInfotera("newage", { ...env, INFOTERA_INTERVALO_MS: "9999" })?.intervaloMs).toBe(5000);
    expect(configInfotera("newage", { ...env, INFOTERA_INTERVALO_MS: "rápido" })?.intervaloMs).toBe(150);
  });
  it("cartão do Admin: variável preenchida mas inválida aparece como o que falta, com a regra e sem o valor", () => {
    const ruim = { ...env, INFOTERA_NEWAGE_URL: "http://newage.exemplo.com", INFOTERA_NEWAGE_AGENCIA: "SIGLA", INFOTERA_NEWAGE_FORNECEDOR_ID: "New Age" };
    const r = estadoIntegracao("infotera_newage", ruim);
    expect(r).toEqual({
      configurada: false,
      faltam: [
        "INFOTERA_NEWAGE_URL (precisa começar com https://)",
        "INFOTERA_NEWAGE_AGENCIA (só dígitos)",
        "INFOTERA_NEWAGE_FORNECEDOR_ID (o id do fornecedor no cadastro, um uuid)",
      ],
    });
    expect(JSON.stringify(r)).not.toMatch(/newage\.exemplo|SIGLA|New Age/);
    // Faltando uma variável, a lista continua sendo só a das que faltam.
    expect(estadoIntegracao("infotera_newage", { ...ruim, INFOTERA_NEWAGE_SENHA: "" }).faltam).toEqual(["INFOTERA_NEWAGE_SENHA"]);
  });
  it("segredo do webhook exige 32+ caracteres", () => {
    expect(segredoWebhookInfotera({ INFOTERA_WEBHOOK_SEGREDO: "curto" })).toBeNull();
    expect(segredoWebhookInfotera({ INFOTERA_WEBHOOK_SEGREDO: "x".repeat(32) })).toBe("x".repeat(32));
  });
});

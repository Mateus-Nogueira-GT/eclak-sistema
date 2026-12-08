import { constants, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  configWoobaAereo,
  configWoobaVendas,
  estadoIntegracao,
  segredoWebhookWooba,
  urlWooba,
} from "@/server/integracoes/config";
import { clienteWoobaAereo, clienteWoobaVendas, codigoDeAcesso } from "@/server/integracoes/wooba";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
const jwk = publicKey.export({ format: "jwk" }) as { n: string; e: string };
const b64 = (u: string) => Buffer.from(u, "base64url").toString("base64");
const CHAVE_XML = `<RSAKeyValue><Modulus>${b64(jwk.n)}</Modulus><Exponent>${b64(jwk.e)}</Exponent></RSAKeyValue>`;
const decifrar = (b: string) =>
  privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(b, "base64")).toString("utf8");

const comum = { developerToken: "tok-dev", accessCode: "CODIGO|08/12/2026", chavePublica: CHAVE_XML };
const aereo = { ...comum, url: "https://api.exemplo/AereoNoSession.svc", login: "login-x", senha: "senha-x" };
const vendas = { ...comum, url: "https://api.exemplo/api/v1/sales", identificador: "id-x", senha: "senha-y" };
const disponibilidade = readFileSync("tests/domain/fixtures/wooba-disponibilidade.json", "utf8");

type Pedido = { url: string; headers: Record<string, string>; corpo: Record<string, unknown> };
function falso(status: number, corpo: string) {
  const pedidos: Pedido[] = [];
  const buscar = (async (url: string | URL | Request, init?: RequestInit) => {
    pedidos.push({ url: String(url), headers: init?.headers as Record<string, string>, corpo: JSON.parse(String(init?.body)) });
    return new Response(corpo, { status });
  }) as typeof fetch;
  return { buscar, pedidos };
}

describe("codigoDeAcesso", () => {
  it("cifra com a chave pública em XML (decifra de volta)", () => {
    expect(decifrar(codigoDeAcesso(CHAVE_XML, "TESTETESTE|08/01/2021"))).toBe("TESTETESTE|08/01/2021");
  });
  it("chave inválida lança", () => {
    expect(() => codigoDeAcesso("<RSAKeyValue></RSAKeyValue>", "x")).toThrow();
  });
});

describe("configuração", () => {
  const env = {
    WOOBA_DEVELOPER_TOKEN: "t",
    WOOBA_DEVELOPER_ACCESS_CODE: "c",
    WOOBA_CHAVE_PUBLICA: CHAVE_XML,
    WOOBA_AEREO_URL: "https://wooba-sandbox-api.travellink.com.br/wcfTravellinkJson/AereoNoSession.svc/",
    WOOBA_AEREO_LOGIN: "l",
    WOOBA_AEREO_SENHA: "s",
    WOOBA_VENDAS_URL: "https://wooba-sandbox.travellink.com.br/TravellinkWebApi/api/v1/sales",
    WOOBA_VENDAS_IDENTIFICADOR: "i",
    WOOBA_VENDAS_SENHA: "p",
  };
  it("liga com tudo preenchido e tira a barra do fim", () => {
    expect(configWoobaAereo(env)?.url).toBe("https://wooba-sandbox-api.travellink.com.br/wcfTravellinkJson/AereoNoSession.svc");
    expect(configWoobaVendas(env)?.identificador).toBe("i");
    expect(estadoIntegracao("wooba_aereo", env)).toEqual({ configurada: true, faltam: [] });
  });
  it("desligada sem variáveis, mostrando só os nomes", () => {
    const e = estadoIntegracao("wooba_vendas", {});
    expect(e.configurada).toBe(false);
    expect(e.faltam).toContain("WOOBA_VENDAS_SENHA");
  });
  it.each(["http://exemplo.com", "ftp://x", "https://u:p@x.com", "https://x.com/?a=1", "lixo"])("URL %s desliga", (u) => {
    expect(urlWooba(u)).toBeNull();
    expect(configWoobaAereo({ ...env, WOOBA_AEREO_URL: u })).toBeNull();
  });
  it("loopback HTTP vale (servidor falso local)", () => {
    expect(urlWooba("http://127.0.0.1:4010/aereo")).toBe("http://127.0.0.1:4010/aereo");
  });
  it("segredo do webhook curto vale como ausente", () => {
    expect(segredoWebhookWooba({ WOOBA_WEBHOOK_SEGREDO: "curto" })).toBeNull();
    expect(segredoWebhookWooba({ WOOBA_WEBHOOK_SEGREDO: "x".repeat(32) })).toBe("x".repeat(32));
  });
});

describe("Aéreo", () => {
  it("Disponibilidade: headers, corpo e resumo", async () => {
    const { buscar, pedidos } = falso(200, disponibilidade);
    const r = await clienteWoobaAereo(aereo, buscar).disponibilidade({
      origem: "SAO",
      destino: "RIO",
      ida: "2026-12-20",
      adultos: 2,
      criancas: 1,
      bebes: 0,
    });
    expect(r.ok && r.dados.length).toBe(2);
    const p = pedidos[0];
    expect(p.url).toBe("https://api.exemplo/AereoNoSession.svc/Disponibilidade");
    expect(p.headers["Developer-Token"]).toBe("tok-dev");
    expect(decifrar(p.headers["Developer-Access-Code"])).toBe("CODIGO|08/12/2026");
    expect(p.corpo).toMatchObject({
      Login: "login-x",
      Senha: "senha-x",
      Origem: "SAO",
      Destino: "RIO",
      DataIda: `/Date(${Date.parse("2026-12-20T15:00:00Z")})/`,
      DataVolta: null,
      QuantidadeAdultos: 2,
      QuantidadeCriancas: 1,
      QuantidadeBebes: 0,
      Sistema: 0,
    });
  });
  it("erro dentro do 200 vira falha", async () => {
    const { buscar } = falso(200, JSON.stringify({ SessaoExpirada: true, Exception: null }));
    expect(await clienteWoobaAereo(aereo, buscar).testar()).toEqual({ ok: false, classe: "autenticacao", status: 200 });
  });
  it("HTTP 401 vira autenticação", async () => {
    const { buscar } = falso(401, "segredo ecoado");
    expect(await clienteWoobaAereo(aereo, buscar).testar()).toEqual({ ok: false, classe: "autenticacao", status: 401 });
  });
  it("chave inválida não chama o serviço", async () => {
    const { buscar, pedidos } = falso(200, "{}");
    const r = await clienteWoobaAereo({ ...aereo, chavePublica: "x" }, buscar).testar();
    expect(r).toEqual({ ok: false, classe: "autenticacao", status: null });
    expect(pedidos).toHaveLength(0);
  });
});

describe("Sales", () => {
  const lista = {
    Success: true,
    Errors: [],
    Transactions: [
      { TransactionType: 1, UniqueId: "AIR-64E28584-3D4B-458F-B629-19EA16E7975D", Locator: "4UQWSS", Ticket: "", TransactionState: 2, LastUpdate: "2022-01-10T08:49:55.557" },
      { TransactionType: 1, UniqueId: "lixo", TransactionState: 2 },
    ],
  };
  it("list: credencial no corpo e transações válidas", async () => {
    const { buscar, pedidos } = falso(200, JSON.stringify(lista));
    const r = await clienteWoobaVendas(vendas, buscar).listar({
      de: new Date("2026-12-01T00:00:00Z"),
      ate: new Date("2026-12-08T00:00:00Z"),
      soNaoImportadas: true,
    });
    expect(r).toEqual({
      ok: true,
      dados: [{ tipo: 1, uniqueId: "AIR-64E28584-3D4B-458F-B629-19EA16E7975D", localizador: "4UQWSS", bilhete: null, estado: 2, atualizadaEm: "2022-01-10T08:49:55.557" }],
    });
    expect(pedidos[0].url).toBe("https://api.exemplo/api/v1/sales/list");
    expect(pedidos[0].corpo).toMatchObject({
      DateFrom: "2026-12-01T00:00:00.000Z",
      FilterImportState: "OnlyNotImported",
      AccessCredentials: { Company: { Identifier: "id-x", Password: "senha-y" } },
    });
  });
  it("Success false vira recusado", async () => {
    const { buscar } = falso(200, JSON.stringify({ Success: false, Errors: [{ Message: "x" }] }));
    expect(await clienteWoobaVendas(vendas, buscar).testar()).toEqual({ ok: false, classe: "recusado", status: 200 });
  });
  it("details valida o UniqueId antes de chamar", async () => {
    const { buscar, pedidos } = falso(200, JSON.stringify({ Success: true, Transaction: { Header: { Id: 1 } } }));
    const c = clienteWoobaVendas(vendas, buscar);
    expect(await c.detalhar("../x")).toEqual({ ok: false, classe: "recusado", status: null });
    expect(pedidos).toHaveLength(0);
    expect(await c.detalhar("AIR-0CC27A59-76C0-4006-8AD2-41E75A253943")).toEqual({ ok: true, dados: { Header: { Id: 1 } } });
    expect(pedidos[0].corpo.TransactionUniqueId).toBe("AIR-0CC27A59-76C0-4006-8AD2-41E75A253943");
  });
});

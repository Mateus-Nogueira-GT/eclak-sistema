import { describe, expect, it } from "vitest";
import { buscaVoosSchema } from "@/domain/wooba";
import { receberNotificacao } from "@/server/integracoes/wooba-notificacao";

const SEGREDO = "s".repeat(40);
const env = {
  WOOBA_DEVELOPER_TOKEN: "t",
  WOOBA_DEVELOPER_ACCESS_CODE: "c",
  WOOBA_CHAVE_PUBLICA: "<RSAKeyValue/>",
  WOOBA_VENDAS_URL: "https://api.exemplo/api/v1/sales",
  WOOBA_VENDAS_IDENTIFICADOR: "i",
  WOOBA_VENDAS_SENHA: "p",
  WOOBA_WEBHOOK_SEGREDO: SEGREDO,
};
const aviso = { Api: "Travellink-ApiSales", TransactionType: 1, UniqueId: "AIR-0CC27A59-76C0-4006-8AD2-41E75A253943", Locator: "3FKMU6" };

describe("receberNotificacao", () => {
  it("503 sem a integração de vendas ou sem o segredo", () => {
    expect(receberNotificacao(SEGREDO, aviso, {}).status).toBe(503);
    expect(receberNotificacao(SEGREDO, aviso, { ...env, WOOBA_VENDAS_SENHA: "" }).status).toBe(503);
    expect(receberNotificacao("curto", aviso, { ...env, WOOBA_WEBHOOK_SEGREDO: "curto" }).status).toBe(503);
  });
  it("401 com segredo errado, sem ecoar nada", () => {
    const r = receberNotificacao("x".repeat(40), aviso, env);
    expect(r).toEqual({ status: 401, corpo: { erro: "Não autorizado" } });
    expect(receberNotificacao("", aviso, env).status).toBe(401);
  });
  it("400 com corpo inválido", () => {
    expect(receberNotificacao(SEGREDO, null, env).status).toBe(400);
    expect(receberNotificacao(SEGREDO, { ...aviso, UniqueId: "x" }, env).status).toBe(400);
  });
  it("202 quando aceita", () => {
    const r = receberNotificacao(SEGREDO, aviso, env);
    expect(r.status).toBe(202);
    expect(r.corpo).toEqual({ recebido: true });
    expect(r.notificacao?.UniqueId).toBe(aviso.UniqueId);
  });
});

describe("buscaVoosSchema", () => {
  const ok = { origem: "sao", destino: "RIO", ida: "2026-12-20", adultos: 1 };
  it("normaliza IATA e completa crianças e bebês", () => {
    expect(buscaVoosSchema.parse(ok)).toMatchObject({ origem: "SAO", destino: "RIO", criancas: 0, bebes: 0 });
  });
  it.each([
    { ...ok, origem: "SAOO" },
    { ...ok, destino: "SAO" },
    { ...ok, ida: "20/12/2026" },
    { ...ok, volta: "2026-12-19" },
    { ...ok, adultos: 0 },
    { ...ok, bebes: 2 },
    { ...ok, adultos: 5, criancas: 5 },
  ])("recusa %#", (b) => expect(buscaVoosSchema.safeParse(b).success).toBe(false));
});

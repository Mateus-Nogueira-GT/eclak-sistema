import { describe, expect, it } from "vitest";
import { receberAvisoInfotera } from "@/server/integracoes/infotera-aviso";

const SEGREDO = "s".repeat(40);
const env = {
  INFOTERA_NEWAGE_URL: "https://api.exemplo",
  INFOTERA_NEWAGE_USUARIO: "u",
  INFOTERA_NEWAGE_SENHA: "p",
  INFOTERA_NEWAGE_CLIENT: "c",
  INFOTERA_NEWAGE_AGENCIA: "123",
  INFOTERA_NEWAGE_FORNECEDOR_ID: "0b8be0d0-57ce-4d9a-8d7a-0b8be0d057ce",
  INFOTERA_WEBHOOK_SEGREDO: SEGREDO,
};

describe("receberAvisoInfotera", () => {
  it("503 sem configuração, com segredo curto ou operadora desconhecida", () => {
    expect(receberAvisoInfotera("newage", SEGREDO, "1", {}).status).toBe(503);
    expect(receberAvisoInfotera("newage", "s".repeat(31), "1", { ...env, INFOTERA_WEBHOOK_SEGREDO: "s".repeat(31) }).status).toBe(503);
    expect(receberAvisoInfotera("newage", SEGREDO, "1", { ...env, INFOTERA_NEWAGE_SENHA: "" }).status).toBe(503);
    expect(receberAvisoInfotera("xpto", SEGREDO, "1", env).status).toBe(503);
  });
  it("401 com segredo errado", () => {
    expect(receberAvisoInfotera("newage", "x".repeat(40), "1", env)).toEqual({ status: 401 });
    expect(receberAvisoInfotera("newage", "", "1", env).status).toBe(401);
  });
  it("400 com reserva ausente ou que não é só dígitos", () => {
    for (const r of [null, "", "12a", "-1", "1.5", " 1", "0", "000"]) {
      expect(receberAvisoInfotera("newage", SEGREDO, r, env).status).toBe(400);
    }
  });
  it("200 com a reserva (sem zeros à esquerda), vinculada ou não", () => {
    expect(receberAvisoInfotera("newage", SEGREDO, "999", env)).toEqual({ status: 200, reservaId: "999" });
    expect(receberAvisoInfotera("newage", SEGREDO, "00778213", env)).toEqual({ status: 200, reservaId: "778213" });
  });
});

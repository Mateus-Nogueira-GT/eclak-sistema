import { describe, expect, it } from "vitest";
import { ERRO_DA_CLASSE, mensagemDoErroIA } from "@/server/ia/erros";
import { ErroIntegracao } from "@/server/integracoes/http";

describe("mensagemDoErroIA", () => {
  it("402 (carteira do OpenRouter sem crédito): mensagem própria, mantendo a classe limite", () => {
    const e = new ErroIntegracao("limite", 402);
    expect(e.classe).toBe("limite");
    expect(mensagemDoErroIA(e)).toBe("Crédito da IA esgotado. Avise o Diretor.");
  });

  it("os demais erros seguem a mensagem da classe (429 continua 'limite de uso')", () => {
    expect(mensagemDoErroIA(new ErroIntegracao("limite", 429))).toBe(ERRO_DA_CLASSE.limite);
    expect(mensagemDoErroIA(new ErroIntegracao("limite", null))).toBe(ERRO_DA_CLASSE.limite);
    expect(mensagemDoErroIA(new ErroIntegracao("autenticacao", 401))).toBe(ERRO_DA_CLASSE.autenticacao);
    expect(mensagemDoErroIA(new ErroIntegracao("servidor", 402))).toBe(ERRO_DA_CLASSE.servidor);
  });
});

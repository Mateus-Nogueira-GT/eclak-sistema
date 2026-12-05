import { describe, expect, it } from "vitest";
import { dataParaAplicar } from "@/domain/filtro-data";

describe("dataParaAplicar (campo de data dos filtros, confirmado ao sair do campo ou com Enter)", () => {
  it("data completa e diferente da atual é aplicada", () => {
    // Digitar "3" e "1" no dia de 31/12 passa por 03/12 no meio: só o valor final, ao confirmar, conta.
    expect(dataParaAplicar("2026-12-31", "2026-12-01", false)).toBe("2026-12-31");
    expect(dataParaAplicar(" 2026-12-31 ", "2026-12-01", false)).toBe("2026-12-31");
  });

  it("igual à atual: nada muda", () => {
    expect(dataParaAplicar("2026-12-31", "2026-12-31", true)).toBeNull();
    expect(dataParaAplicar("", "", true)).toBeNull();
  });

  it("vazio limpa o filtro só onde ele pode ficar vazio", () => {
    expect(dataParaAplicar("", "2026-12-31", true)).toBe("");
    expect(dataParaAplicar("", "2026-12-31", false)).toBeNull();
  });

  it("ano ainda sendo digitado ou data inexistente: volta ao valor atual", () => {
    expect(dataParaAplicar("0002-12-31", "2026-12-31", true)).toBeNull();
    expect(dataParaAplicar("0202-12-31", "2026-12-31", true)).toBeNull();
    expect(dataParaAplicar("2026-02-30", "2026-12-31", true)).toBeNull();
    expect(dataParaAplicar("31/12/2026", "", true)).toBeNull();
  });
});

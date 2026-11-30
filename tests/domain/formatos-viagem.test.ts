import { describe, expect, it } from "vitest";
import { legendaDaVersao, taxaPorDia } from "../../src/app/(app)/viagens/formatos";

describe("legendaDaVersao", () => {
  it("enviada ao Diretor", () => expect(legendaDaVersao("aguardando_aprovacao", 3)).toBe("Valores da V3 enviada ao Diretor"));
  it("aprovada", () => expect(legendaDaVersao("aprovado", 3)).toBe("Valores da V3 aprovada"));
});
describe("taxaPorDia", () => {
  it("divide o total pelos dias", () => expect(taxaPorDia(150000n, 10)).toBe(15000n));
  it("sem dias, zero", () => expect(taxaPorDia(150000n, 0)).toBe(0n));
});

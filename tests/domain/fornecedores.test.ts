import { describe, expect, it } from "vitest";
import { SERVICO_DO_ITEM, ordenarFornecedoresParaItem, type TipoServico } from "@/domain/fornecedores";

const f = (nome: string, ...tipos: TipoServico[]) => ({ nome, tipos });

describe("SERVICO_DO_ITEM", () => {
  it("Passeio vira Passeio guiado; os demais mantêm o nome", () => {
    expect(SERVICO_DO_ITEM.Passeio).toBe("Passeio guiado");
    expect(SERVICO_DO_ITEM.Hotelaria).toBe("Hotelaria");
    expect(SERVICO_DO_ITEM.Aéreo).toBe("Aéreo");
  });
});

describe("ordenarFornecedoresParaItem", () => {
  it("hotel e operadora para o item; o resto em outros; ordem por nome com acento", () => {
    const r = ordenarFornecedoresParaItem("Hotelaria", [
      f("Zeta Hotel", "Hotelaria"),
      f("Venice Transfers", "Transfer"),
      f("Álamo Operadora", "Operadora"),
      f("Beta Hotel", "Hotelaria", "Transfer"),
      f("Ônix Transfer", "Transfer"),
    ]);
    expect(r.paraOItem.map((x) => x.nome)).toEqual(["Álamo Operadora", "Beta Hotel", "Zeta Hotel"]);
    expect(r.outros.map((x) => x.nome)).toEqual(["Ônix Transfer", "Venice Transfers"]);
  });
  it("Passeio casa com Passeio guiado", () => {
    const r = ordenarFornecedoresParaItem("Passeio", [f("A", "Passeio guiado"), f("B", "Hotelaria")]);
    expect(r.paraOItem.map((x) => x.nome)).toEqual(["A"]);
  });
});

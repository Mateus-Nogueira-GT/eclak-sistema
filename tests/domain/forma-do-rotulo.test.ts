import { describe, expect, it } from "vitest";
import { formaDoRotulo, rotuloForma } from "@/domain/aprovacoes";
import type { FormaPagamento } from "@/domain/precificacao";

describe("formaDoRotulo (inverso de rotuloForma)", () => {
  const formas: FormaPagamento[] = [
    { tipo: "pix", parcelas: 1 },
    { tipo: "cartao_fornecedor", parcelas: 1 },
    ...Array.from({ length: 10 }, (_, i) => ({ tipo: "boleto" as const, parcelas: i + 1 })),
    ...Array.from({ length: 10 }, (_, i) => ({ tipo: "credito" as const, parcelas: i + 1 })),
    { tipo: "credito", parcelas: 6, antecipado: true },
  ];

  it("devolve a forma exata de cada rótulo", () => {
    for (const f of formas) expect(formaDoRotulo(rotuloForma(f))).toEqual(f);
  });

  it("recusa o que não é rótulo de forma", () => {
    for (const r of ["", "Boleto", "Cartão em 0x", "Crédito 2x a 6x (referência)", "pix"]) expect(formaDoRotulo(r)).toBeNull();
  });
});

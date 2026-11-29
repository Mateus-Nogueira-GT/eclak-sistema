import { describe, expect, it } from "vitest";
import { casaBusca, normalizarBusca } from "@/domain/busca";

describe("busca", () => {
  it("normaliza sem acento, minúsculas e trim", () => {
    expect(normalizarBusca("  Família RIBEIRO ")).toBe("familia ribeiro");
  });
  it("casa nomes sem acento", () => {
    expect(casaBusca("ribeiro", "Família Ribeiro")).toBe(true);
    expect(casaBusca("familia", "Família Ribeiro")).toBe(true);
    expect(casaBusca("paris", "Família Ribeiro")).toBe(false);
    expect(casaBusca("", "x")).toBe(true);
  });
  it("casa códigos sem hífen e sem ECL", () => {
    expect(casaBusca("ecl147", "ECL-0147-01")).toBe(true);
    expect(casaBusca("0147-01", "ECL-0147-01")).toBe(true);
    expect(casaBusca("ECL 0147 01", "ECL-0147-01")).toBe(true);
  });
});

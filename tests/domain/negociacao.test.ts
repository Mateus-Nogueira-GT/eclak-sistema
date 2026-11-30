import { describe, expect, it } from "vitest";
import { dentroDaMargemMinima, milesimos } from "@/domain/negociacao";
import { margemDaAprovacao } from "@/domain/precificacao";
import { REGRAS_INICIAIS } from "@/domain/regras";

describe("Margem mínima", () => {
  it("milesimos converte o percentual em milésimos", () => {
    expect(milesimos("15.000")).toBe(15000n);
  });

  it("compara em bigint, sem arredondar", () => {
    expect(dentroDaMargemMinima(150000n, 1000000n, "15.000")).toBe(true);
    expect(dentroDaMargemMinima(149999n, 1000000n, "15.000")).toBe(false);
  });

  it("preço zero ou negativo nunca está dentro", () => {
    expect(dentroDaMargemMinima(0n, 0n, "15.000")).toBe(false);
    expect(dentroDaMargemMinima(-1n, -10n, "0.000")).toBe(false);
  });

  const m = (p: bigint) => margemDaAprovacao(p, 1000000n, { tipo: "pix", parcelas: 1 }, 10, "por_dia", REGRAS_INICIAIS);

  it("a borda de 15,0% usa o valor exato, não o finalPct", () => {
    const a = m(1487552n);
    expect(a.final).toBe(223133n);
    expect(a.finalPct).toBe("15.0");
    expect(dentroDaMargemMinima(a.final, 1487552n, "15.000")).toBe(true);
    const b = m(1487551n);
    expect(b.final).toBe(223132n);
    expect(b.finalPct).toBe("15.0");
    expect(dentroDaMargemMinima(b.final, 1487551n, "15.000")).toBe(false);
  });

  it("o preço da fórmula fica abaixo da margem mínima", () => {
    const c = m(1256757n);
    expect(c.antesPct).toBe("19.0");
    expect(c.final).toBe(8494n);
    expect(dentroDaMargemMinima(c.final, 1256757n, "15.000")).toBe(false);
  });
});

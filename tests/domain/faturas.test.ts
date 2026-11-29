import { describe, expect, it } from "vitest";
import {
  MSG_BLOQUEIO_FATURA,
  ROTULO_BLOQUEIO_FATURA,
  ROTULO_SITUACAO_PARCELA,
  mensagemDoBloqueio,
  motivosParaNaoFaturar,
  numeroFaturaSchema,
  parcelasMudaram,
  podeFaturar,
  situacaoDaParcela,
  totaisDaFatura,
  type ParcelaRetrato,
  type SituacaoParaFaturar,
} from "@/domain/faturas";

const p = (numero: number, vencimento: string, valor: string, total = 2): ParcelaRetrato => ({ numero, total, vencimento, valor });

describe("parcelasMudaram", () => {
  const retrato = [p(1, "2026-12-10", "500000"), p(2, "2027-01-10", "500000")];

  it("iguais (em qualquer ordem) não mudaram", () => {
    expect(parcelasMudaram(retrato, [p(2, "2027-01-10", "500000"), p(1, "2026-12-10", "500000")])).toBe(false);
  });

  it("parcela a menos, valor, vencimento ou número diferente mudaram", () => {
    expect(parcelasMudaram(retrato, [retrato[0]])).toBe(true);
    expect(parcelasMudaram(retrato, [retrato[0], p(2, "2027-01-10", "500001")])).toBe(true);
    expect(parcelasMudaram(retrato, [retrato[0], p(2, "2027-01-11", "500000")])).toBe(true);
    expect(parcelasMudaram(retrato, [retrato[0], p(3, "2027-01-10", "500000")])).toBe(true);
  });

  it("o total de parcelas (n/N) não entra na comparação", () => {
    expect(parcelasMudaram(retrato, [p(1, "2026-12-10", "500000", 3), p(2, "2027-01-10", "500000", 3)])).toBe(false);
  });
});

describe("numeroFaturaSchema", () => {
  it("aceita de 1 a 999999, inteiro", () => {
    expect(numeroFaturaSchema.safeParse(1).success).toBe(true);
    expect(numeroFaturaSchema.safeParse(999999).success).toBe(true);
    for (const x of [0, 1000000, 1.5, -3, "2000", NaN]) expect(numeroFaturaSchema.safeParse(x).success).toBe(false);
  });
});

describe("totaisDaFatura", () => {
  const base = { total: "9000000", parcelas: [p(1, "2026-10-03", "2500000", 6), p(3, "2026-12-28", "1300000", 6)] };

  it("valor da venda, canceladas (com os números) e total a pagar = soma das parcelas listadas", () => {
    expect(totaisDaFatura({ ...base, canceladas: "1300000", parcelasCanceladas: [{ numero: 2, total: 6 }] })).toEqual({
      venda: 9_000_000n,
      canceladas: 1_300_000n,
      numerosCancelados: "2/6",
      aPagar: 3_800_000n,
    });
  });

  it("versão antiga sem `canceladas`: zero", () => {
    expect(totaisDaFatura(base)).toEqual({ venda: 9_000_000n, canceladas: 0n, numerosCancelados: "", aPagar: 3_800_000n });
  });
});

describe("situacaoDaParcela (achado 7: situação na impressão)", () => {
  const hoje = "2026-11-22";
  it("recebida, cancelada, vencida, vence hoje e a vencer; status vence a data", () => {
    expect(situacaoDaParcela({ status: "recebida", vencimento: "2026-01-01" }, hoje)).toBe("recebida");
    expect(situacaoDaParcela({ status: "cancelada", vencimento: "2026-01-01" }, hoje)).toBe("cancelada");
    expect(situacaoDaParcela({ status: "a_receber", vencimento: "2026-11-21" }, hoje)).toBe("vencida");
    expect(situacaoDaParcela({ status: "a_receber", vencimento: hoje }, hoje)).toBe("vence_hoje");
    expect(situacaoDaParcela({ status: "a_receber", vencimento: "2026-11-23" }, hoje)).toBe("a_vencer");
    expect(ROTULO_SITUACAO_PARCELA).toEqual({ recebida: "Recebida", cancelada: "Cancelada", vencida: "Vencida", vence_hoje: "Vence hoje", a_vencer: "A vencer" });
  });
});

describe("motivosParaNaoFaturar (etapa 2 dos ajustes, §6.8)", () => {
  const conferida: SituacaoParaFaturar = { conferidaEm: new Date("2026-11-21T12:00:00Z"), faturaNome: "Marcos Souza", faturaDocumento: "52998224725" };

  it("conferida com nome e documento: pode faturar", () => {
    expect(motivosParaNaoFaturar(conferida)).toEqual([]);
    expect(podeFaturar(conferida)).toBe(true);
  });

  it("não conferida: venda a completar, sem detalhe", () => {
    const s = { conferidaEm: null, faturaNome: null, faturaDocumento: null };
    expect(motivosParaNaoFaturar(s)).toEqual([{ motivo: "venda_a_completar", detalhe: null }]);
    expect(podeFaturar(s)).toBe(false);
  });

  it("conferida mas sem nome ou sem documento (defesa além do CHECK): venda a completar", () => {
    expect(motivosParaNaoFaturar({ ...conferida, faturaNome: null })).toEqual([{ motivo: "venda_a_completar", detalhe: null }]);
    expect(motivosParaNaoFaturar({ ...conferida, faturaDocumento: null })).toEqual([{ motivo: "venda_a_completar", detalhe: null }]);
  });

  it("rótulo e mensagem do motivo", () => {
    expect(ROTULO_BLOQUEIO_FATURA).toEqual({ venda_a_completar: "Venda a completar" });
    expect(MSG_BLOQUEIO_FATURA).toEqual({ venda_a_completar: "Venda a completar: confira vencimentos e dados da fatura antes de emitir" });
  });

  it("mensagemDoBloqueio: o começo e, com detalhe, o detalhe depois de dois-pontos", () => {
    expect(mensagemDoBloqueio({ motivo: "venda_a_completar", detalhe: null })).toBe("Venda a completar: confira vencimentos e dados da fatura antes de emitir");
    expect(mensagemDoBloqueio({ motivo: "venda_a_completar", detalhe: "falta o documento" })).toBe(
      "Venda a completar: confira vencimentos e dados da fatura antes de emitir: falta o documento",
    );
  });
});

import { describe, expect, it } from "vitest";
import { cotacaoIgualABase, dentroDaMargemMinima, herdarAjustes, milesimos, nadaMudou } from "@/domain/negociacao";
import type { CotacaoSnapshot, ItemSnapshot, Snapshot } from "@/domain/aprovacoes";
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

function cot(id: string, valorBrl: string, extra: Partial<CotacaoSnapshot> = {}): CotacaoSnapshot {
  return {
    id,
    fornecedorId: "f1",
    fornecedor: "Fornecedor",
    moeda: "BRL",
    valorOriginal: valorBrl,
    cambioComercial: null,
    cambioAplicado: null,
    cambioData: null,
    valorBrl,
    comissaoPct: "10.000",
    descontoAVistaPct: null,
    tarifaFixa: "0",
    ...extra,
  };
}
const marcada = (c: CotacaoSnapshot): CotacaoSnapshot => ({ ...c, ajustadoPeloDiretor: true });

function item(id: string, cotacoes: CotacaoSnapshot[], escolhidaId?: string): ItemSnapshot {
  const escolhida = cotacoes.find((c) => c.id === (escolhidaId ?? cotacoes[0].id)) ?? cotacoes[0];
  return {
    id,
    ordem: 1,
    tipo: "Hotelaria",
    cidade: "Lisboa",
    servico: `Servico ${id}`,
    checkin: "2027-01-10",
    checkout: "2027-01-15",
    diarias: 5,
    automatico: false,
    cotacoes,
    precificada: cotacoes[0],
    escolhida,
  };
}
const snap = (itens: ItemSnapshot[], passageiros: string[] = ["p1"]): Snapshot => ({
  destino: "Lisboa",
  inicio: "2027-01-10",
  fim: "2027-01-15",
  passageiros: passageiros.map((id) => ({ id, nome: id })),
  itens,
});

describe("cotacaoIgualABase", () => {
  it("compara os campos de negociação e ignora a marca", () => {
    expect(cotacaoIgualABase(cot("X", "100000"), marcada(cot("X", "100000")))).toBe(true);
    expect(cotacaoIgualABase(cot("X", "95000"), cot("X", "100000"))).toBe(false);
    expect(cotacaoIgualABase(cot("X", "100000", { comissaoPct: "12.000" }), cot("X", "100000"))).toBe(false);
    expect(cotacaoIgualABase(cot("X", "100000", { fornecedorId: "f2" }), cot("X", "100000"))).toBe(false);
  });
});

describe("herdarAjustes (C6)", () => {
  const vigente = snap([item("I", [marcada(cot("X", "85000"))])]);
  const antes = snap([item("I", [cot("X", "100000")])]);

  it("herda quando a viva é igual à base e continua escolhida", () => {
    const viva = item("I", [cot("X", "100000")]);
    const [r] = herdarAjustes(vigente, [antes], [viva]);
    expect(r.cotacoes[0].valorBrl).toBe("85000");
    expect(r.cotacoes[0].ajustadoPeloDiretor).toBe(true);
    expect(r.escolhida.valorBrl).toBe("85000");
    expect(r.precificada.valorBrl).toBe("85000");
    expect(r.precificada.ajustadoPeloDiretor).toBe(true);
  });

  it("recalcula a precificada entre várias cotações", () => {
    const vig = snap([item("I", [marcada(cot("X", "85000")), cot("Y", "90000")])]);
    const ant = snap([item("I", [cot("X", "100000"), cot("Y", "90000")])]);
    const viva = item("I", [cot("X", "100000"), cot("Y", "90000")]);
    const [r] = herdarAjustes(vig, [ant], [viva]);
    expect(r.cotacoes.map((c) => c.valorBrl)).toEqual(["85000", "90000"]);
    expect(r.precificada.id).toBe("Y");
  });

  it("não herda quando a viva muda de valor", () => {
    const [r] = herdarAjustes(vigente, [antes], [item("I", [cot("X", "95000")])]);
    expect(r.cotacoes[0].valorBrl).toBe("95000");
    expect(r.cotacoes[0].ajustadoPeloDiretor).toBeUndefined();
  });

  it("não herda quando a comissão muda", () => {
    const [r] = herdarAjustes(vigente, [antes], [item("I", [cot("X", "100000", { comissaoPct: "12.000" })])]);
    expect(r.cotacoes[0].valorBrl).toBe("100000");
    expect(r.cotacoes[0].ajustadoPeloDiretor).toBeUndefined();
  });

  it("não herda quando a escolhida passa para outra cotação", () => {
    const vig = snap([item("I", [marcada(cot("X", "85000")), cot("Y", "90000")], "X")]);
    const ant = snap([item("I", [cot("X", "100000"), cot("Y", "90000")], "X")]);
    const viva = item("I", [cot("X", "100000"), cot("Y", "90000")], "Y");
    const [r] = herdarAjustes(vig, [ant], [viva]);
    expect(r.cotacoes[0].valorBrl).toBe("100000");
    expect(r.cotacoes[0].ajustadoPeloDiretor).toBeUndefined();
    expect(r.escolhida.id).toBe("Y");
  });

  it("dois ajustes seguidos: a base vem da mais antiga sem marca", () => {
    const s2 = snap([item("I", [marcada(cot("X", "90000"))])]);
    const s1 = snap([item("I", [cot("X", "100000")])]);
    const [r] = herdarAjustes(vigente, [s2, s1], [item("I", [cot("X", "100000")])]);
    expect(r.cotacoes[0].valorBrl).toBe("85000");
    expect(r.cotacoes[0].ajustadoPeloDiretor).toBe(true);
  });

  it("sem substituídas, nada herda", () => {
    const viva = item("I", [cot("X", "100000")]);
    const [r] = herdarAjustes(vigente, [], [viva]);
    expect(r.cotacoes[0].valorBrl).toBe("100000");
    expect(r.cotacoes[0].ajustadoPeloDiretor).toBeUndefined();
  });

  it("item com ajuste legado no nível do item não herda", () => {
    const vigLegado = snap([{ ...item("I", [marcada(cot("X", "85000"))]), ajuste: { valorFornecedor: "85000" } }]);
    const [r] = herdarAjustes(vigLegado, [antes], [item("I", [cot("X", "100000")])]);
    expect(r.cotacoes[0].valorBrl).toBe("100000");
  });

  it("item vivo que não existe na vigente fica como está", () => {
    const viva = item("Novo", [cot("Z", "5000")]);
    expect(herdarAjustes(vigente, [antes], [viva])).toEqual([viva]);
  });
});

describe("nadaMudou (R10, N13)", () => {
  const forma = { tipo: "pix" as const, parcelas: 2 };
  const vigente = snap([item("I", [marcada(cot("X", "85000"))]), item("J", [cot("W", "20000")])], ["p1"]);
  const antes = snap([item("I", [cot("X", "100000")]), item("J", [cot("W", "20000")])]);
  const vivos = [item("I", [cot("X", "100000")]), item("J", [cot("W", "20000")])];
  const v2 = (itens = vivos, passageiros = ["p1"]) => snap(herdarAjustes(vigente, [antes], itens), passageiros);
  const A = { snapshot: vigente, preco: 500000n, forma };

  it("V2 igual à vigente com a herança: nada mudou", () => {
    expect(nadaMudou(A, { snapshot: v2(), preco: 500000n, forma: { ...forma } })).toBe(true);
  });

  it("a ordem dos itens não conta", () => {
    expect(nadaMudou(A, { snapshot: v2([...vivos].reverse()), preco: 500000n, forma })).toBe(true);
  });

  it("passageiros diferentes mudam", () => {
    expect(nadaMudou(A, { snapshot: v2(vivos, ["p1", "p2"]), preco: 500000n, forma })).toBe(false);
  });

  it("a ordem dos passageiros não conta", () => {
    const a = { ...A, snapshot: snap(vigente.itens, ["p1", "p2"]) };
    expect(nadaMudou(a, { snapshot: v2(vivos, ["p2", "p1"]), preco: 500000n, forma })).toBe(true);
  });

  it("preço diferente muda", () => {
    expect(nadaMudou(A, { snapshot: v2(), preco: 500001n, forma })).toBe(false);
  });

  it("parcelas diferentes mudam", () => {
    expect(nadaMudou(A, { snapshot: v2(), preco: 500000n, forma: { ...forma, parcelas: 3 } })).toBe(false);
  });

  it("antecipado ausente vale o mesmo que falso", () => {
    expect(nadaMudou(A, { snapshot: v2(), preco: 500000n, forma: { ...forma, antecipado: false } })).toBe(true);
    expect(nadaMudou(A, { snapshot: v2(), preco: 500000n, forma: { ...forma, antecipado: true } })).toBe(false);
  });

  it("cotação viva sem a herança não é nada mudou", () => {
    expect(nadaMudou(A, { snapshot: snap(vivos), preco: 500000n, forma })).toBe(false);
  });

  it("campo de item diferente muda", () => {
    const outro = vivos.map((i) => (i.id === "J" ? { ...i, checkout: "2027-01-16" } : i));
    expect(nadaMudou(A, { snapshot: v2(outro), preco: 500000n, forma })).toBe(false);
  });
});

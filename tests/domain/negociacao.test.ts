import { describe, expect, it } from "vitest";
import {
  classificarConta,
  comprometida,
  contaNoTipo,
  cotacaoIgualABase,
  dentroDaMargemMinima,
  diferencasEntreVersoes,
  herdarAjustes,
  mensagemDaRecusa,
  mesmaForma,
  formaAceitaNoFechamento,
  soInclusaoDeItens,
  parcelasAParte,
  precoPorItemAParte,
  milesimos,
  nadaMudou,
  precoPorItemDaVersao,
  planejarAplicacao,
  planejarContas,
  replanejarParcelas,
  type ContaEstado,
  type EstadoVenda,
  type PlanoAplicacao,
  type Recusa,
  type VersaoNova,
  type PagamentoEstado,
  type ParcelaEstado,
  type PlanoConta,
  type PlanoParcelas,
} from "@/domain/negociacao";
import { contasDoSnapshot, reprevisarLinhas, type ContaGerada } from "@/domain/venda";
import type { FormaPagamento } from "@/domain/precificacao";
import type { CotacaoSnapshot, ItemSnapshot, ResultadoVersao, Snapshot } from "@/domain/aprovacoes";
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

describe("soInclusaoDeItens (revisão 11/12/2026)", () => {
  const a = item("A", [cot("A1", "100000")]);
  const b = item("B", [cot("B1", "50000")]);
  const taxa = (v: string): ItemSnapshot => ({ ...item("T", [cot("T1", v)]), tipo: "Taxa", automatico: true });

  it("os itens vendidos iguais e ao menos um novo: só inclusão", () => {
    expect(soInclusaoDeItens(snap([a]), snap([a, b]))).toBe(true);
  });
  it("a taxa de roteiro automática não conta, nem quando entra ou muda", () => {
    expect(soInclusaoDeItens(snap([a, taxa("1000")]), snap([a, b, taxa("2000")]))).toBe(true);
    expect(soInclusaoDeItens(snap([a]), snap([a, b, taxa("2000")]))).toBe(true);
    expect(soInclusaoDeItens(snap([a, taxa("1000")]), snap([a, taxa("2000")]))).toBe(false);
  });
  it("nada novo, item retirado, cotação trocada, valor ou datas mudados, passageiros mudados: não é só inclusão", () => {
    expect(soInclusaoDeItens(snap([a]), snap([a]))).toBe(false);
    expect(soInclusaoDeItens(snap([a, b]), snap([b, item("C", [cot("C1", "1")])]))).toBe(false);
    expect(soInclusaoDeItens(snap([a]), snap([item("A", [cot("A1", "100000"), cot("A2", "90000")], "A2"), b]))).toBe(false);
    expect(soInclusaoDeItens(snap([a]), snap([item("A", [cot("A1", "120000")]), b]))).toBe(false);
    expect(soInclusaoDeItens(snap([a]), snap([{ ...a, checkout: "2027-01-16" }, b]))).toBe(false);
    expect(soInclusaoDeItens(snap([a]), snap([a, b], ["p1", "p2"]))).toBe(false);
  });
  it("uma cotação alternativa nova no item vendido não muda nada", () => {
    expect(soInclusaoDeItens(snap([a]), snap([{ ...a, cotacoes: [...a.cotacoes, cot("A9", "1")] }, b]))).toBe(true);
  });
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

describe("formaAceitaNoFechamento (revisão 11/12/2026)", () => {
  it("a mesma forma, ou Pix e cartão direto no fornecedor entre si (à vista)", () => {
    const pix = { tipo: "pix", parcelas: 1 } as const;
    const cartao = { tipo: "cartao_fornecedor", parcelas: 1 } as const;
    expect(formaAceitaNoFechamento(cartao, pix)).toBe(true);
    expect(formaAceitaNoFechamento(pix, cartao)).toBe(true);
    expect(formaAceitaNoFechamento(pix, pix)).toBe(true);
    expect(formaAceitaNoFechamento({ tipo: "boleto", parcelas: 1 }, pix)).toBe(false);
    expect(formaAceitaNoFechamento({ tipo: "credito", parcelas: 1 }, cartao)).toBe(false);
  });
});

describe("mesmaForma", () => {
  it("compara tipo, parcelas e antecipação (ausente = falso)", () => {
    expect(mesmaForma({ tipo: "boleto", parcelas: 4 }, { tipo: "boleto", parcelas: 4, antecipado: false })).toBe(true);
    expect(mesmaForma({ tipo: "boleto", parcelas: 4 }, { tipo: "boleto", parcelas: 6 })).toBe(false);
    expect(mesmaForma({ tipo: "credito", parcelas: 6 }, { tipo: "credito", parcelas: 6, antecipado: true })).toBe(false);
    expect(mesmaForma({ tipo: "pix", parcelas: 1 }, { tipo: "boleto", parcelas: 1 })).toBe(false);
  });
});

describe("parcelasAParte (revisão 11/12/2026)", () => {
  const ps = (): ParcelaEstado[] => [
    { id: "p1", numero: 1, totalParcelas: 2, status: "recebida", valor: 300000n, vencimento: "2026-12-18", meio: "boleto", taxaPrevista: 250n, temAnexo: false, aParte: false },
    { id: "p2", numero: 2, totalParcelas: 2, status: "a_receber", valor: 300000n, vencimento: "2027-01-18", meio: "boleto", taxaPrevista: 250n, temAnexo: false, aParte: false },
  ];
  const pix = { forma: { tipo: "pix" as const, parcelas: 1 }, vencimento: "2026-12-20", taxa: "0" };

  it("a diferença vira parcela nova no meio e vencimento escolhidos; as antigas só mudam o total de parcelas", () => {
    const r = parcelasAParte({ parcelas: ps(), totalNovo: 620000n, cobranca: pix });
    if ("codigo" in r) throw new Error("recusa");
    expect(r.criar).toEqual([{ numero: 3, valor: 20000n, vencimento: "2026-12-20", meio: "pix", taxaPrevista: 0n, totalParcelas: 3, aParte: true }]);
    // Só as em aberto entram no `alterar` (a recebida fica como está).
    expect(r.alterar).toEqual([{ id: "p2", valor: 300000n, vencimento: "2027-01-18", meio: "boleto", taxaPrevista: 250n, totalParcelas: 3 }]);
    expect(r.apagar).toEqual([]);
  });

  it("boleto em 2x: divide a diferença mês a mês e reparte a taxa", () => {
    const r = parcelasAParte({ parcelas: ps(), totalNovo: 620001n, cobranca: { forma: { tipo: "boleto", parcelas: 2 }, vencimento: "2026-12-20", taxa: "500" } });
    if ("codigo" in r) throw new Error("recusa");
    expect(r.criar.map((c) => [c.valor, c.vencimento, c.taxaPrevista])).toEqual([[10000n, "2026-12-20", 249n], [10001n, "2027-01-20", 251n]]);
  });

  it("sem diferença: nada muda; total menor que o já combinado: R3", () => {
    const r = parcelasAParte({ parcelas: ps(), totalNovo: 600000n, cobranca: pix });
    expect(r).toMatchObject({ mudou: false, criar: [], alterar: [] });
    expect(parcelasAParte({ parcelas: ps(), totalNovo: 500000n, cobranca: pix })).toMatchObject({ codigo: "R3" });
  });

  it("a parcela cancelada conta no combinado: não volta a ser cobrada na parcela nova", () => {
    const comCancelada: ParcelaEstado[] = [...ps(), { id: "p3", numero: 3, totalParcelas: 3, status: "cancelada", valor: 50000n, vencimento: "2027-02-18", meio: "boleto", taxaPrevista: 0n, temAnexo: false, aParte: false }];
    const r = parcelasAParte({ parcelas: comCancelada, totalNovo: 670000n, cobranca: pix });
    if ("codigo" in r) throw new Error("recusa");
    expect(r.criar.map((c) => c.valor)).toEqual([20000n]);
  });

  it("numa negociação depois, a parcela à parte em aberto fica fixa (como a recebida)", () => {
    const parcelas: ParcelaEstado[] = [...ps(), { id: "p3", numero: 3, totalParcelas: 3, status: "a_receber", valor: 20000n, vencimento: "2026-12-20", meio: "pix", taxaPrevista: 0n, temAnexo: false, aParte: true }];
    const r = replanejarParcelas({ parcelas, totalNovo: 630000n, formaAntiga: { tipo: "boleto", parcelas: 2 }, formaNova: { tipo: "boleto", parcelas: 2 }, taxaNova: 0n, hoje: "2026-12-15" });
    if ("codigo" in r) throw new Error("recusa");
    expect(r.alterar.map((x) => x.id)).toEqual(["p2"]);
    expect(r.alterar[0].valor).toBe(310000n);
    expect(r.apagar).toEqual([]);
  });
});

describe("precoPorItemAParte (revisão 11/12/2026)", () => {
  it("os itens vendidos mantêm o preço da base; o item novo leva a diferença inteira", () => {
    const a = item("A", [cot("A1", "100000")]);
    const b = { ...item("B", [cot("B1", "50000")]), tipo: "Passeio" as const };
    const base = new Map([["A", 140000n]]);
    const r = precoPorItemAParte(base, snap([a, b]), 210000n, REGRAS_INICIAIS);
    expect(r.get("A")).toBe(140000n);
    expect(r.get("B")).toBe(70000n);
  });
});

describe("replanejarParcelas", () => {
  const venc = ["2026-12-10", "2027-01-10", "2027-02-10", "2027-03-10"];
  const base = (over: Partial<ParcelaEstado>[] = []): ParcelaEstado[] =>
    [1, 2, 3, 4].map((n) => ({
      id: `p${n}`,
      numero: n,
      totalParcelas: 4,
      status: n === 1 ? ("recebida" as const) : ("a_receber" as const),
      valor: 250000n,
      vencimento: venc[n - 1],
      meio: "boleto" as const,
      taxaPrevista: 0n,
      temAnexo: false,
      aParte: false,
      ...(over[n - 1] ?? {}),
    }));
  const boleto4: FormaPagamento = { tipo: "boleto", parcelas: 4 };
  const hoje = "2026-12-15";
  const plano = (r: ReturnType<typeof replanejarParcelas>): PlanoParcelas => {
    if ("codigo" in r) throw new Error("recusa inesperada " + r.codigo);
    return r;
  };
  const rodar = (parcelas: ParcelaEstado[], totalNovo: bigint, formaNova: FormaPagamento, taxaNova = 0n) =>
    replanejarParcelas({ parcelas, totalNovo, formaAntiga: boleto4, formaNova, taxaNova, hoje });

  it("mesma forma, total menor: altera as abertas no lugar e reparte a taxa", () => {
    const r = plano(rodar(base(), 900000n, boleto4, 9000n));
    expect(r.mudou).toBe(true);
    expect(r.alterar.map((x) => x.id)).toEqual(["p2", "p3", "p4"]);
    expect(r.alterar.map((x) => x.valor)).toEqual([216666n, 216666n, 216668n]);
    expect(r.alterar.map((x) => x.vencimento)).toEqual(venc.slice(1));
    expect(r.alterar.map((x) => x.taxaPrevista)).toEqual([2999n, 2999n, 3002n]);
    expect(r.alterar.every((x) => x.totalParcelas === 4 && x.meio === "boleto")).toBe(true);
    expect(r.apagar).toEqual([]);
    expect(r.criar).toEqual([]);
    expect(r.provisorias).toEqual([]);
  });

  it("forma 6x: cria as parcelas que faltam, mês a mês depois da última, e marca provisórias", () => {
    const r = plano(rodar(base(), 1000000n, { tipo: "boleto", parcelas: 6 }));
    expect(r.alterar.map((x) => x.valor)).toEqual([150000n, 150000n, 150000n]);
    expect(r.alterar.every((x) => x.totalParcelas === 6)).toBe(true);
    expect(r.criar.map((x) => [x.numero, x.valor, x.vencimento, x.meio, x.totalParcelas])).toEqual([
      [5, 150000n, "2027-04-10", "boleto", 6],
      [6, 150000n, "2027-05-10", "boleto", 6],
    ]);
    expect(r.provisorias).toEqual([5, 6]);
  });

  it("forma 2x: a parcela 2 absorve e as sobras são apagadas", () => {
    const r = plano(rodar(base(), 1000000n, { tipo: "boleto", parcelas: 2 }));
    expect(r.alterar).toHaveLength(1);
    expect(r.alterar[0]).toMatchObject({ id: "p2", valor: 750000n, vencimento: "2027-01-10", totalParcelas: 2 });
    expect(r.apagar).toEqual(["p3", "p4"]);
    expect(r.criar).toEqual([]);
  });

  it("A = 0: apaga todas as abertas", () => {
    const r = plano(rodar(base(), 250000n, boleto4));
    expect(r.alterar).toEqual([]);
    expect(r.apagar).toEqual(["p2", "p3", "p4"]);
    expect(r.criar).toEqual([]);
  });

  it("R3: total menor que recebido + cancelado", () => {
    expect(rodar(base(), 249999n, boleto4)).toEqual({ codigo: "R3", total: 249999n, minimo: 250000n });
  });

  it("parcela cancelada conta em C e não aparece em nenhuma lista", () => {
    const r = plano(rodar(base([{}, {}, { status: "cancelada" }]), 900000n, boleto4));
    expect(r.alterar.map((x) => x.id)).toEqual(["p2", "p4"]);
    expect(r.alterar.map((x) => x.valor)).toEqual([200000n, 200000n]);
    expect(r.apagar).toEqual([]);
    expect(r.alterar.every((x) => x.totalParcelas === 4)).toBe(true);
  });

  it("todas recebidas e total maior: cria a parcela 5 vencendo hoje + 7", () => {
    const todas = base([{}, { status: "recebida" }, { status: "recebida" }, { status: "recebida" }]);
    const r = plano(rodar(todas, 1100000n, boleto4));
    expect(r.alterar).toEqual([]);
    expect(r.criar).toEqual([
      { numero: 5, valor: 100000n, vencimento: "2026-12-22", meio: "boleto", taxaPrevista: 0n, totalParcelas: 5 },
    ]);
    expect(r.provisorias).toEqual([5]);
  });

  it("A = 2 com k calculado 3: duas parcelas de 1 centavo", () => {
    const r = plano(rodar(base(), 250002n, boleto4));
    expect(r.alterar.map((x) => x.valor)).toEqual([1n, 1n]);
    expect(r.apagar).toEqual(["p4"]);
    expect(r.alterar.every((x) => x.totalParcelas === 3)).toBe(true);
  });

  it("troca de boleto para Pix: todas com o meio pix", () => {
    const r = plano(rodar(base(), 1000000n, { tipo: "pix", parcelas: 4 }));
    expect(r.alterar.map((x) => x.meio)).toEqual(["pix", "pix", "pix"]);
    const mais = plano(rodar(base(), 1000000n, { tipo: "pix", parcelas: 6 }));
    expect([...mais.alterar, ...mais.criar].every((x) => x.meio === "pix")).toBe(true);
  });

  it("mesmo tipo: parcela nova usa o meio da última em aberto", () => {
    const r = plano(rodar(base([{}, {}, {}, { meio: "pix" }]), 1000000n, { tipo: "boleto", parcelas: 5 }));
    expect(r.alterar.map((x) => x.meio)).toEqual(["boleto", "boleto", "pix"]);
    expect(r.criar[0].meio).toBe("pix");
  });

  it("R4: parcela com anexo que seria apagada", () => {
    const r = rodar(base([{}, {}, {}, { temAnexo: true }]), 1000000n, { tipo: "boleto", parcelas: 2 });
    expect(r).toEqual({ codigo: "R4", numero: 4, totalParcelas: 4 });
  });

  it("anexo em parcela que só é alterada não recusa", () => {
    const r = plano(rodar(base([{}, { temAnexo: true }]), 1000000n, { tipo: "boleto", parcelas: 2 }));
    expect(r.alterar.map((x) => x.id)).toEqual(["p2"]);
  });

  it("mesma forma e mesmo total: nada muda", () => {
    expect(rodar(base(), 1000000n, boleto4, 5000n)).toEqual({
      mudou: false,
      alterar: [],
      apagar: [],
      criar: [],
      provisorias: [],
    });
  });

  it("invariantes (a), (b) e (c) nos casos aceitos", () => {
    const formas: FormaPagamento[] = [
      boleto4,
      { tipo: "boleto", parcelas: 6 },
      { tipo: "boleto", parcelas: 2 },
      { tipo: "pix", parcelas: 1 },
      { tipo: "credito", parcelas: 10 },
    ];
    const cenarios = [base(), base([{}, {}, { status: "cancelada" }]), base([{ taxaPrevista: 4000n }]), base([{}, { status: "recebida" }])];
    for (const parcelas of cenarios) {
      for (const forma of formas) {
        for (const total of [260000n, 500000n, 900000n, 1000000n, 1100000n]) {
          for (const taxa of [0n, 3000n, 9000n]) {
            const r = rodar(parcelas, total, forma, taxa);
            if ("codigo" in r) continue;
            const fixas = parcelas.filter((p) => p.status !== "a_receber");
            const alteradas = new Set(r.alterar.map((x) => x.id));
            const apagadas = new Set(r.apagar);
            for (const p of fixas) {
              expect(alteradas.has(p.id) || apagadas.has(p.id)).toBe(false);
            }
            if (!r.mudou) continue;
            const soma = (xs: { valor: bigint }[]) => xs.reduce((a, x) => a + x.valor, 0n);
            expect(soma(fixas) + soma(r.alterar) + soma(r.criar)).toBe(total);
            const novas = [...r.alterar, ...r.criar];
            if (novas.length > 0) {
              const rec = parcelas.filter((p) => p.status === "recebida").reduce((a, p) => a + p.taxaPrevista, 0n);
              const nao = novas.reduce((a, x) => a + x.taxaPrevista, 0n) + rec;
              expect(nao).toBe(taxa > rec ? taxa : rec);
            }
          }
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Contas a pagar na V2 (spec §6.5.3, §6.6)
// ---------------------------------------------------------------------------

describe("contas a pagar na V2", () => {
  const FIM = "2027-01-15";
  const MOD: Record<string, "net" | "comissionado"> = { fP: "comissionado", fN: "net", fQ: "comissionado" };
  const hotelCot = (valorBrl: string, extra: Partial<CotacaoSnapshot> = {}) =>
    cot("H1", valorBrl, { fornecedorId: "fP", fornecedor: "Palazzo Hotels", comissaoPct: "4.000", ...extra });
  const hotel = (c: CotacaoSnapshot) => ({ ...item("IH", [c]), servico: "Palazzo 5 noites" });
  const traslado = () => ({ ...item("IT", [cot("T1", "50000", { fornecedorId: "fN", fornecedor: "Transfer", comissaoPct: "0.000" })]), tipo: "Transfer" as const });
  const ANTES = snap([hotel(hotelCot("310600")), traslado()]);
  const DEPOIS = snap([hotel(hotelCot("280000")), traslado()]);
  const gerada = (s: Snapshot, itemId: string, mod = MOD): ContaGerada => contasDoSnapshot(s, mod, FIM).find((g) => g.itemId === itemId)!;

  const pag = (id: string, extra: Partial<PagamentoEstado> = {}): PagamentoEstado => ({
    id,
    numero: 1,
    status: "a_pagar",
    valorOriginal: 310600n,
    valorBrlPrevisto: 310600n,
    valorBrlPago: null,
    faturaCartaoId: null,
    repasseParcelaId: null,
    temAnexo: false,
    valorOriginalPago: null,
    ...extra,
  });
  const contaHotel = (extra: Partial<ContaEstado> = {}): ContaEstado => ({
    id: "cH",
    itemId: "IH",
    fornecedorId: "fP",
    fornecedor: "Palazzo Hotels",
    descricao: "Palazzo 5 noites",
    moeda: "BRL",
    status: "a_pagar",
    previstoBrl: 310600n,
    previstoVendaBrl: 310600n,
    comissaoTipo: "a_receber",
    comissaoTipoVenda: "a_receber",
    retiradaVersaoId: null,
    pagamentos: [pag("p1")],
    comissao: { id: "k1", status: "prevista", valorPrevisto: 12424n },
    temReembolso: false,
    cicloDeHojePago: false,
    excessoPagoBrl: 0n,
    cambioAplicado: null,
    forma: "a_vista",
    descontoAVistaPct: null,
    ...extra,
  });
  const contaTraslado = (): ContaEstado => ({
    ...contaHotel(),
    id: "cT",
    itemId: "IT",
    fornecedorId: "fN",
    fornecedor: "Transfer",
    descricao: "Servico IT",
    previstoBrl: 50000n,
    previstoVendaBrl: 50000n,
    comissaoTipo: "descontada",
    comissaoTipoVenda: "descontada",
    pagamentos: [pag("pT", { valorOriginal: 50000n, valorBrlPrevisto: 50000n })],
    comissao: null,
  });
  const planejar = (contas: ContaEstado[], depois: Snapshot = DEPOIS, antes: Snapshot = ANTES) =>
    planejarContas({ contas, antes, depois, modalidades: MOD, fim: FIM });
  const doHotel = (r: PlanoConta[] | { codigo: string }) => {
    if (!Array.isArray(r)) throw new Error(`recusa ${r.codigo}`);
    return r.filter((x) => ("contaId" in x ? x.contaId === "cH" : x.gerada.itemId === "IH"));
  };

  it("o fixture bate com o brief (hotel 310600, comissão 12424 → 280000, 11200)", () => {
    expect(gerada(ANTES, "IH").valorBrl).toBe(310600n);
    expect(gerada(ANTES, "IH").comissao?.valor).toBe(12424n);
    expect(gerada(DEPOIS, "IH").comissao?.valor).toBe(11200n);
  });

  describe("classificarConta", () => {
    it("as mesmas gerada → igual", () => {
      expect(classificarConta(gerada(ANTES, "IH"), gerada(ANTES, "IH"))).toBe("igual");
    });
    it("outro valor → valores", () => {
      expect(classificarConta(gerada(ANTES, "IH"), gerada(DEPOIS, "IH"))).toBe("valores");
    });
    it("outro fornecedorId → troca", () => {
      const d = snap([hotel(hotelCot("310600", { fornecedorId: "fQ", fornecedor: "Outro" }))]);
      expect(classificarConta(gerada(ANTES, "IH"), gerada(d, "IH"))).toBe("troca");
    });
    it("moeda BRL → EUR → troca", () => {
      const d = snap([hotel(hotelCot("310600", { moeda: "EUR", valorOriginal: "50000", cambioAplicado: "6.2120" }))]);
      expect(classificarConta(gerada(ANTES, "IH"), gerada(d, "IH"))).toBe("troca");
    });
    it("depois null → sai; antes null → entra", () => {
      expect(classificarConta(gerada(ANTES, "IH"), null)).toBe("sai");
      expect(classificarConta(null, gerada(ANTES, "IH"))).toBe("entra");
    });
    it("cotação herdada com ajustadoPeloDiretor igual nas duas → igual", () => {
      const a = snap([hotel(marcada(hotelCot("300000")))]);
      const b = snap([hotel(marcada(hotelCot("300000")))]);
      expect(classificarConta(gerada(a, "IH"), gerada(b, "IH"))).toBe("igual");
    });
    it("só a descrição muda → valores", () => {
      const d = snap([{ ...hotel(hotelCot("310600")), servico: "Palazzo 6 noites" }]);
      expect(classificarConta(gerada(ANTES, "IH"), gerada(d, "IH"))).toBe("valores");
    });
  });

  describe("comprometida", () => {
    it("nada pago, sem fatura, repasse, comissão baixada ou reembolso → não", () => {
      expect(comprometida(contaHotel())).toBe(false);
    });
    it("cada um dos sinais compromete", () => {
      expect(comprometida(contaHotel({ pagamentos: [pag("p1", { status: "pago", valorBrlPago: 1n })] }))).toBe(true);
      expect(comprometida(contaHotel({ pagamentos: [pag("p1", { faturaCartaoId: "fat" })] }))).toBe(true);
      expect(comprometida(contaHotel({ pagamentos: [pag("p1", { repasseParcelaId: "par" })] }))).toBe(true);
      expect(comprometida(contaHotel({ comissao: { id: "k1", status: "recebida", valorPrevisto: 12424n } }))).toBe(true);
      expect(comprometida(contaHotel({ comissao: { id: "k1", status: "nao_recebida", valorPrevisto: 12424n } }))).toBe(true);
      expect(comprometida(contaHotel({ temReembolso: true }))).toBe(true);
      expect(comprometida(contaHotel({ comissao: { id: "k1", status: "cancelada", valorPrevisto: 12424n } }))).toBe(false);
      expect(comprometida(contaHotel({ pagamentos: [pag("p1", { temAnexo: true })] }))).toBe(false);
    });
  });

  describe("contaNoTipo (equivalente puro de contaBase)", () => {
    it("modalidade derivada do tipo, chaveada no fornecedor da conta", () => {
      expect(contaNoTipo(ANTES, { itemId: "IH", fornecedorId: "fP" }, "a_receber", FIM)?.previstoBrl).toBe(310600n);
      expect(contaNoTipo(ANTES, { itemId: "IH", fornecedorId: "fP" }, "descontada", FIM)?.previstoBrl).toBe(298176n);
      expect(contaNoTipo(ANTES, { itemId: "IH", fornecedorId: "fP" }, "a_receber", FIM)).toEqual(
        gerada(ANTES, "IH", { fP: "comissionado" }),
      );
    });
    it("sem fornecedor → sempre descontada; item ausente → null", () => {
      expect(contaNoTipo(ANTES, { itemId: "IH", fornecedorId: null }, "a_receber", FIM)?.comissaoTipo).toBe("descontada");
      expect(contaNoTipo(ANTES, { itemId: "X", fornecedorId: "fP" }, "a_receber", FIM)).toBeNull();
    });
  });

  describe("planejarContas", () => {
    it("ajustar mantém a diferença lançada pelo financeiro (+1.000)", () => {
      const [p] = doHotel(planejar([contaHotel({ previstoBrl: 311600n }), contaTraslado()]));
      expect(p).toEqual({
        acao: "ajustar",
        contaId: "cH",
        campos: { cotacaoId: "H1", valorOriginal: 280000n, cambioAplicado: null, comissaoPct: "4.000", descontoAVistaPct: null, descricao: "Palazzo 5 noites" },
        previstoVendaBrl: 280000n,
        previstoBrl: 281000n,
        previstoOriginal: 281000n,
        reprevisao: { original: 281000n, brl: 281000n },
        excesso: 0n,
        pagoAcima: 0n,
        complemento: null,
        comissaoPlano: { baseBrl: 280000n, pct: "4.000", valorPrevisto: 11200n },
        comissaoNova: null,
      });
    });

    it("ajustar nunca fica abaixo do pago: pagoAcima é a diferença", () => {
      const c = contaHotel({
        previstoBrl: 311600n,
        // A linha paga é de 310.600 e foi paga por 300.000 (pago diferente da linha).
        pagamentos: [pag("p1", { status: "pago", valorBrlPago: 300000n }), pag("p2", { numero: 2, valorBrlPrevisto: 11600n })],
      });
      const [p] = doHotel(planejar([c]));
      expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 300000n, excesso: 19000n, pagoAcima: 19000n });
    });

    it("comissão recebida: o plano é rebaseado", () => {
      const [p] = doHotel(planejar([contaHotel({ comissao: { id: "k1", status: "recebida", valorPrevisto: 12424n } })]));
      expect(p).toMatchObject({ acao: "ajustar", comissaoPlano: { baseBrl: 280000n, pct: "4.000", valorPrevisto: 11200n } });
    });

    it("comissão cancelada ou inexistente na conta a receber: sem rebase, comissão nova", () => {
      const nova = { baseBrl: 280000n, pct: "4.000", valorPrevisto: 11200n };
      const [a] = doHotel(planejar([contaHotel({ comissao: { id: "k1", status: "cancelada", valorPrevisto: 12424n } })]));
      expect(a).toMatchObject({ acao: "ajustar", comissaoPlano: null, comissaoNova: nova });
      const [b] = doHotel(planejar([contaHotel({ comissao: null })]));
      expect(b).toMatchObject({ acao: "ajustar", comissaoPlano: null, comissaoNova: nova });
    });

    it("comissão viva: rebase, sem comissão nova", () => {
      const [p] = doHotel(planejar([contaHotel()]));
      expect(p).toMatchObject({ acao: "ajustar", comissaoPlano: { valorPrevisto: 11200n }, comissaoNova: null });
    });

    it("comissão viva e percentual negociado a zero: plano zerado, não nulo", () => {
      const d = snap([hotel(hotelCot("280000", { comissaoPct: "0.000" })), traslado()]);
      const [p] = doHotel(planejar([contaHotel()], d));
      expect(p).toMatchObject({ acao: "ajustar", comissaoPlano: { baseBrl: 280000n, pct: "0.000", valorPrevisto: 0n } });
    });

    it("V1 a 0% e V2 a 4% (comissionado, sem comissão na venda) → comissaoNova com os valores calculados", () => {
      const a = snap([hotel(hotelCot("310600", { comissaoPct: "0.000" })), traslado()]);
      const [p] = doHotel(planejar([contaHotel({ comissao: null })], DEPOIS, a));
      expect(p).toMatchObject({ acao: "ajustar", comissaoPlano: null, comissaoNova: { baseBrl: 280000n, pct: "4.000", valorPrevisto: 11200n } });
    });

    it("V2 com comissão zero e sem comissão viva → comissaoNova null", () => {
      const d = snap([hotel(hotelCot("280000", { comissaoPct: "0.000" })), traslado()]);
      const [p] = doHotel(planejar([contaHotel({ comissao: null })], d));
      expect(p).toMatchObject({ acao: "ajustar", comissaoPlano: null, comissaoNova: null });
    });

    it("conta trocada para descontada depois da venda: o previsto atual usa o líquido nos dois snapshots", () => {
      // definirComissaoTipo: 298176 (líquido) + 310600 − 310600; a comissão prevista foi cancelada.
      const c = contaHotel({
        comissaoTipo: "descontada",
        previstoBrl: 298176n,
        comissao: { id: "k1", status: "cancelada", valorPrevisto: 12424n },
        pagamentos: [pag("p1", { valorBrlPrevisto: 298176n })],
      });
      const [p] = doHotel(planejar([c]));
      expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 268800n, previstoVendaBrl: 280000n, pagoAcima: 0n, comissaoPlano: null, comissaoNova: null });
    });

    it("sai sem nada comprometido → cancelar, com a comissão prevista", () => {
      const r = planejar([contaHotel(), contaTraslado()], snap([traslado()]));
      expect(doHotel(r)).toEqual([{ acao: "cancelar", contaId: "cH", cancelarComissaoId: "k1" }]);
    });

    it("sai com uma paga e uma aberta sem fatura → retirar, apaga a aberta", () => {
      const c = contaHotel({
        pagamentos: [pag("p1", { status: "pago", valorBrlPrevisto: 100000n, valorBrlPago: 100000n }), pag("p2", { numero: 2, valorBrlPrevisto: 210600n })],
      });
      expect(doHotel(planejar([c], snap([traslado()])))).toEqual([
        { acao: "retirar", contaId: "cH", apagarPagamentos: ["p2"], previstoBrl: 100000n, status: "paga", pago: 100000n, cancelarComissaoId: "k1", zerarComissaoId: null, noCartao: false, noCartaoValor: 0n, pagoNoBanco: 100000n },
      ]);
    });

    it("sai com a aberta numa fatura do cartão → retirar, nada apagado, noCartao", () => {
      const c = contaHotel({
        pagamentos: [
          pag("p1", { status: "pago", valorBrlPrevisto: 100000n, valorBrlPago: 100000n }),
          pag("p2", { numero: 2, valorBrlPrevisto: 210600n, faturaCartaoId: "fat" }),
        ],
      });
      expect(doHotel(planejar([c], snap([traslado()])))).toEqual([
        { acao: "retirar", contaId: "cH", apagarPagamentos: [], previstoBrl: 310600n, status: "a_pagar", pago: 100000n, cancelarComissaoId: "k1", zerarComissaoId: null, noCartao: true, noCartaoValor: 210600n, pagoNoBanco: 100000n },
      ]);
    });

    it("sai com uma linha do cartão já paga pela fatura → o pago no cartão não entra no pago no banco", () => {
      const c = contaHotel({
        pagamentos: [
          pag("p1", { status: "pago", valorBrlPrevisto: 100000n, valorBrlPago: 100000n, faturaCartaoId: "fat" }),
          pag("p2", { numero: 2, status: "pago", valorBrlPrevisto: 50000n, valorBrlPago: 50000n }),
          pag("p3", { numero: 3, valorBrlPrevisto: 160600n }),
        ],
      });
      expect(doHotel(planejar([c], snap([traslado()])))).toEqual([
        { acao: "retirar", contaId: "cH", apagarPagamentos: ["p3"], previstoBrl: 150000n, status: "paga", pago: 150000n, cancelarComissaoId: "k1", zerarComissaoId: null, noCartao: true, noCartaoValor: 100000n, pagoNoBanco: 50000n },
      ]);
    });

    it("sai com a comissão recebida e nada pago → retirar (comprometida), zera a comissão; sem linhas fica paga", () => {
      const c = contaHotel({ comissao: { id: "k1", status: "recebida", valorPrevisto: 12424n } });
      expect(doHotel(planejar([c], snap([traslado()])))).toEqual([
        { acao: "retirar", contaId: "cH", apagarPagamentos: ["p1"], previstoBrl: 0n, status: "paga", pago: 0n, cancelarComissaoId: null, zerarComissaoId: "k1", noCartao: false, noCartaoValor: 0n, pagoNoBanco: 0n },
      ]);
    });

    it("sai com reembolso → retirar, nunca cancelar", () => {
      const [p] = doHotel(planejar([contaHotel({ temReembolso: true })], snap([traslado()])));
      expect(p.acao).toBe("retirar");
    });

    it("troca → [retirar|cancelar, criar], nessa ordem", () => {
      const d = snap([hotel(hotelCot("280000", { fornecedorId: "fQ", fornecedor: "Outro Hotel" })), traslado()]);
      const sem = doHotel(planejar([contaHotel()], d));
      expect(sem.map((x) => x.acao)).toEqual(["cancelar", "criar"]);
      expect(sem[1]).toEqual({ acao: "criar", gerada: gerada(d, "IH") });
      const com = doHotel(planejar([contaHotel({ temReembolso: true })], d));
      expect(com.map((x) => x.acao)).toEqual(["retirar", "criar"]);
    });

    it("a linha aberta a apagar com anexo → R5", () => {
      const c = contaHotel({
        pagamentos: [pag("p1", { status: "pago", valorBrlPago: 100000n }), pag("p2", { numero: 2, temAnexo: true })],
      });
      expect(planejar([c], snap([traslado()]))).toEqual({ codigo: "R5", fornecedor: "Palazzo Hotels" });
    });

    it("sai sem comprometida e com uma linha com anexo → cancelar (a linha fica)", () => {
      const r = planejar([contaHotel({ pagamentos: [pag("p1", { temAnexo: true })] })], snap([traslado()]));
      expect(doHotel(r)).toEqual([{ acao: "cancelar", contaId: "cH", cancelarComissaoId: "k1" }]);
    });

    it("valores sem linha em aberto, com aumento e ciclo de hoje pago → R7", () => {
      const d = snap([hotel(hotelCot("320000")), traslado()]);
      const c = contaHotel({
        pagamentos: [pag("p1", { status: "pago", valorBrlPago: 310600n, faturaCartaoId: "fat" })],
        status: "paga",
        cicloDeHojePago: true,
      });
      expect(planejar([c], d)).toEqual({ codigo: "R7", fornecedor: "Palazzo Hotels" });
      // Sem o ciclo pago, o aumento vira complemento normalmente.
      const [p] = doHotel(planejar([{ ...c, cicloDeHojePago: false }], d));
      expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 320000n });
      // Com linha em aberto, não há complemento.
      const aberta = { ...c, pagamentos: [...c.pagamentos, pag("p2", { numero: 2, valorBrlPrevisto: 0n })] };
      expect(Array.isArray(planejar([aberta], d))).toBe(true);
      // Redução não vira complemento.
      expect(Array.isArray(planejar([c]))).toBe(true);
    });

    describe("piso do pago entre versões (C1)", () => {
      const V2 = DEPOIS; // hotel 280000
      const v3 = (valor: string) => snap([hotel(hotelCot(valor)), traslado()]);
      const quitada = (extra: Partial<ContaEstado> = {}) =>
        contaHotel({ status: "paga", pagamentos: [pag("p1", { status: "pago", valorBrlPago: 310600n })], ...extra });

      it("V2 abaixo do pago: o excesso do piso é o pagoAcima", () => {
        const [p] = doHotel(planejar([quitada()]));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 310600n, pagoAcima: 30600n, complemento: null });
      });

      it("V3 ainda abaixo do pago: o piso da V2 não vira diferença do financeiro (sem linha nova)", () => {
        const c = quitada({ excessoPagoBrl: 30600n });
        const [p] = doHotel(planejar([c], v3("300000"), V2));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 310600n, pagoAcima: 10600n, complemento: null });
      });

      it("V3 com linha em aberto: o piso não infla a linha aberta", () => {
        // Depois da V2: pago 290000, a aberta reprevista a 0, previsto no pago (excesso 10000).
        const c = contaHotel({
          previstoBrl: 290000n,
          excessoPagoBrl: 10000n,
          pagamentos: [pag("p1", { status: "pago", valorBrlPago: 290000n }), pag("p2", { numero: 2, valorBrlPrevisto: 0n })],
        });
        const [p] = doHotel(planejar([c], v3("300000"), V2));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 300000n, pagoAcima: 0n, complemento: null });
      });

      it("a diferença do financeiro sobrevive ao piso: +1.000, V2 com piso, V3 acima do pago", () => {
        // V1 311600 (+1.000 do financeiro), pago 300000; V2 280000 → previsto 300000, excesso 19000.
        const c = contaHotel({ previstoBrl: 300000n, excessoPagoBrl: 19000n, status: "paga", pagamentos: [pag("p1", { status: "pago", valorBrlPago: 300000n })] });
        const [p] = doHotel(planejar([c], v3("320000"), V2));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 321000n, pagoAcima: 0n, complemento: { valorOriginal: 21000n, valorBrl: 21000n } });
      });

      it("baixa desfeita depois do piso: a V3 volta ao valor negociado", () => {
        const c = contaHotel({ previstoBrl: 310600n, excessoPagoBrl: 30600n, pagamentos: [pag("p1")] });
        const [p] = doHotel(planejar([c], v3("300000"), V2));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 300000n, pagoAcima: 0n, complemento: null });
      });
    });

    describe("piso com desconto à vista (o pago líquido cobre o previsto bruto)", () => {
      // Hotel à vista com 4%: a linha é 298.176 sobre o previsto 310.600, e foi paga por ela.
      const comD = (valor: string) => snap([hotel(hotelCot(valor, { descontoAVistaPct: "4.000" })), traslado()]);
      const comDesconto = (extra: Partial<ContaEstado> = {}) =>
        contaHotel({
          status: "paga",
          descontoAVistaPct: "4.000",
          pagamentos: [pag("p1", { status: "pago", valorBrlPrevisto: 298176n, valorOriginal: 298176n, valorBrlPago: 298176n })],
          ...extra,
        });

      it("V2 280.000: piso no bruto coberto (310.600), excesso 30.600, pago acima líquido 29.376", () => {
        const [p] = doHotel(planejar([comDesconto()], comD("280000"), comD("310600")));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 310600n, excesso: 30600n, pagoAcima: 29376n, complemento: null });
      });

      it("V3 300.000 depois do piso: nenhuma linha, pago acima líquido 10.176", () => {
        const [p] = doHotel(planejar([comDesconto({ excessoPagoBrl: 30600n })], comD("300000"), comD("280000")));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 310600n, excesso: 10600n, pagoAcima: 10176n, complemento: null });
      });

      it("V2 acima do bruto: o complemento é só o aumento (como no atualizarPrevisto)", () => {
        const [p] = doHotel(planejar([comDesconto()], comD("320600"), comD("310600")));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 320600n, excesso: 0n, pagoAcima: 0n, complemento: { valorOriginal: 10000n, valorBrl: 10000n } });
      });

      it("(3) a versão nova tira o desconto (V2 300.000 sem desconto): falta pagar 1.824, nada acima", () => {
        const [p] = doHotel(planejar([comDesconto()], snap([hotel(hotelCot("300000")), traslado()]), comD("310600")));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 300000n, excesso: 0n, pagoAcima: 0n, complemento: { valorOriginal: 1824n, valorBrl: 1824n } });
      });

      it("parcelado (sem desconto nas linhas): o desconto da cotação não conta", () => {
        const c = comDesconto({ forma: "parcelado", pagamentos: [pag("p1", { status: "pago", valorBrlPrevisto: 310600n, valorBrlPago: 310600n })] });
        const [p] = doHotel(planejar([c], comD("280000"), comD("310600")));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 310600n, excesso: 30600n, pagoAcima: 30600n, complemento: null });
      });
    });

    describe("desconto à vista que muda com a linha em aberto (r6 I-1)", () => {
      const sem = (valor: string) => snap([hotel(hotelCot(valor)), traslado()]);
      const com = (valor: string) => snap([hotel(hotelCot(valor, { descontoAVistaPct: "4.000" })), traslado()]);
      /** As linhas depois da aplicação: a reprevisão do plano sobre as linhas em aberto (como `atualizarPrevistoNa`). */
      const linhasDepois = (c: ContaEstado, p: PlanoConta) => {
        if (p.acao !== "ajustar") throw new Error(p.acao);
        const novas = reprevisarLinhas(
          c.pagamentos.map((l) => ({ valorOriginal: l.valorOriginal, valorBrlPrevisto: l.valorBrlPrevisto, pago: l.status === "pago" })),
          { original: c.previstoBrl, brl: c.previstoBrl },
          p.reprevisao,
        );
        const pagas = c.pagamentos.filter((l) => l.status === "pago").reduce((t, l) => t + (l.valorBrlPago ?? 0n), 0n);
        const abertas = novas.filter((_, i) => c.pagamentos[i].status !== "pago").reduce((t, l) => t + l.valorBrlPrevisto, 0n);
        return pagas + abertas + (p.complemento?.valorBrl ?? 0n);
      };

      it("4% sai (mesmo valor 310.600): a linha aberta vai a 310.600, o mesmo devido do caminho com a linha paga", () => {
        const aberta = contaHotel({ descontoAVistaPct: "4.000", pagamentos: [pag("p1", { valorOriginal: 298176n, valorBrlPrevisto: 298176n })] });
        const paga = contaHotel({
          status: "paga",
          descontoAVistaPct: "4.000",
          pagamentos: [pag("p1", { status: "pago", valorOriginal: 298176n, valorBrlPrevisto: 298176n, valorBrlPago: 298176n })],
        });
        const [pa] = doHotel(planejar([aberta], sem("310600"), com("310600")));
        const [pp] = doHotel(planejar([paga], sem("310600"), com("310600")));
        expect(pa).toMatchObject({ previstoBrl: 310600n, reprevisao: { original: 323542n, brl: 323542n } });
        expect(linhasDepois(aberta, pa)).toBe(310600n);
        expect(linhasDepois(paga, pp)).toBe(310600n);
      });

      it("4% entra (mesmo valor 310.600): a linha aberta vai a 298.176, o mesmo devido do caminho com a linha paga", () => {
        const aberta = contaHotel({ pagamentos: [pag("p1")] });
        const paga = contaHotel({ status: "paga", pagamentos: [pag("p1", { status: "pago", valorBrlPago: 310600n })] });
        const [pa] = doHotel(planejar([aberta], com("310600"), sem("310600")));
        const [pp] = doHotel(planejar([paga], com("310600"), sem("310600")));
        expect(pa).toMatchObject({ previstoBrl: 310600n, reprevisao: { original: 298176n, brl: 298176n } });
        expect(linhasDepois(aberta, pa)).toBe(298176n);
        // Pago 310.600 com o devido de 298.176: o pago acima é a diferença.
        expect(pp).toMatchObject({ pagoAcima: 12424n, complemento: null });
        expect(linhasDepois(paga, pp) - (pp.acao === "ajustar" ? pp.pagoAcima : 0n)).toBe(298176n);
      });

      it("desconto igual: a reprevisão é o próprio previsto novo", () => {
        const [p] = doHotel(planejar([contaHotel({ descontoAVistaPct: "4.000", pagamentos: [pag("p1", { valorBrlPrevisto: 298176n })] })], com("280000"), com("310600")));
        expect(p).toMatchObject({ previstoBrl: 280000n, reprevisao: { original: 280000n, brl: 280000n } });
      });
    });

    describe("pago diferente da linha e previsto regravado pelo financeiro (r5 I-1)", () => {
      it("(1) sem desconto: 300.000 pagos numa linha de 310.600, previsto 300.000; V2 280.000 → nunca abaixo do pago", () => {
        const c = contaHotel({ status: "paga", previstoBrl: 300000n, pagamentos: [pag("p1", { status: "pago", valorBrlPago: 300000n })] });
        const [p] = doHotel(planejar([c]));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 300000n, excesso: 30600n, pagoAcima: 30600n, complemento: null });
      });

      it("(2) sem desconto: 320.000 pagos numa linha de 310.600, previsto 320.000; V2 280.000 → pago acima 30.600", () => {
        const c = contaHotel({ status: "paga", previstoBrl: 320000n, pagamentos: [pag("p1", { status: "pago", valorBrlPago: 320000n })] });
        const [p] = doHotel(planejar([c]));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 320000n, excesso: 30600n, pagoAcima: 30600n, complemento: null });
      });
    });

    describe("conta em moeda estrangeira (C2)", () => {
      const transferCot = (valorOriginal: string, cambio: string, extra: Partial<CotacaoSnapshot> = {}) =>
        cot("E1", ((BigInt(valorOriginal) * BigInt(cambio.replace(".", ""))) / 10000n).toString(), {
          moeda: "EUR",
          valorOriginal,
          cambioAplicado: cambio,
          fornecedorId: "fN",
          fornecedor: "Transfer",
          comissaoPct: "0.000",
          ...extra,
        });
      const transfer = (c: CotacaoSnapshot) => ({ ...item("IE", [c]), tipo: "Transfer" as const, servico: "Transfer FCO" });
      const A = snap([hotel(hotelCot("310600")), transfer(transferCot("100000", "6.0000"))]);
      const contaEur = (extra: Partial<ContaEstado> = {}): ContaEstado =>
        contaHotel({
          id: "cE",
          itemId: "IE",
          fornecedorId: "fN",
          fornecedor: "Transfer",
          descricao: "Transfer FCO",
          moeda: "EUR",
          cambioAplicado: "6.0000",
          status: "paga",
          previstoBrl: 600000n,
          previstoVendaBrl: 600000n,
          comissaoTipo: "descontada",
          comissaoTipoVenda: "descontada",
          comissao: null,
          pagamentos: [pag("pE", { status: "pago", valorOriginal: 100000n, valorBrlPrevisto: 600000n, valorBrlPago: 600000n, valorOriginalPago: 100000n })],
          ...extra,
        });
      const doTransfer = (r: PlanoConta[] | { codigo: string }) => {
        if (!Array.isArray(r)) throw new Error(`recusa ${r.codigo}`);
        return r.filter((x) => ("contaId" in x ? x.contaId === "cE" : x.gerada.itemId === "IE"));
      };
      const planejarEur = (c: ContaEstado, depois: Snapshot) => planejarContas({ contas: [c], antes: A, depois, modalidades: MOD, fim: FIM });

      it("(a) só o câmbio muda (6,0 → 6,5) com 1.000 EUR pagos: nenhum complemento, nem R7", () => {
        const d = snap([hotel(hotelCot("310600")), transfer(transferCot("100000", "6.5000"))]);
        const [p] = doTransfer(planejarEur(contaEur({ cicloDeHojePago: true }), d));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 650000n, pagoAcima: 0n, complemento: null });
      });

      it("(b) 1.000 → 1.200 EUR a 6,5: complemento de 200 EUR (1.300,00 BRL)", () => {
        const d = snap([hotel(hotelCot("310600")), transfer(transferCot("120000", "6.5000"))]);
        const [p] = doTransfer(planejarEur(contaEur(), d));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 780000n, pagoAcima: 0n, complemento: { valorOriginal: 20000n, valorBrl: 130000n } });
      });

      it("câmbio cai (6,0 → 5,5) com tudo pago: nada pago acima na moeda, o previsto segue o câmbio novo", () => {
        const d = snap([hotel(hotelCot("310600")), transfer(transferCot("100000", "5.5000"))]);
        const [p] = doTransfer(planejarEur(contaEur(), d));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 550000n, pagoAcima: 0n, complemento: null });
      });

      it("com 5% à vista (950 EUR pagos pela linha) e 1.000 → 900 EUR a 6,5: piso no bruto, pago acima líquido de 95 EUR", () => {
        const d = snap([hotel(hotelCot("310600")), transfer(transferCot("90000", "6.5000", { descontoAVistaPct: "5.000" }))]);
        const c = contaEur({ descontoAVistaPct: "5.000", pagamentos: [pag("pE", { status: "pago", valorOriginal: 95000n, valorBrlPrevisto: 570000n, valorBrlPago: 570000n, valorOriginalPago: 95000n })] });
        const [p] = doTransfer(planejarEur(c, d));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 650000n, excesso: 65000n, pagoAcima: 61750n, complemento: null });
        // Só o câmbio muda: o pago líquido cobre o bruto inteiro, nada acima e nenhum complemento.
        const so = snap([hotel(hotelCot("310600")), transfer(transferCot("100000", "6.5000", { descontoAVistaPct: "5.000" }))]);
        expect(doTransfer(planejarEur({ ...c, cicloDeHojePago: true }, so))[0]).toMatchObject({ previstoBrl: 650000n, excesso: 0n, pagoAcima: 0n, complemento: null });
      });

      it("1.000 → 900 EUR a 6,5 com 1.000 pagos: pago acima de 100 EUR, em reais pelo câmbio novo", () => {
        const d = snap([hotel(hotelCot("310600")), transfer(transferCot("90000", "6.5000"))]);
        const [p] = doTransfer(planejarEur(contaEur(), d));
        expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 650000n, pagoAcima: 65000n, complemento: null });
      });
    });

    it("conta retirada não entra no plano; o item que volta vira criar", () => {
      const retirada = contaHotel({ retiradaVersaoId: "v2", status: "paga" });
      const r = planejar([retirada, contaTraslado()]);
      expect(doHotel(r)).toEqual([{ acao: "criar", gerada: gerada(DEPOIS, "IH") }]);
      const cancelada = contaHotel({ status: "cancelada" });
      expect(doHotel(planejar([cancelada, contaTraslado()]))).toEqual([{ acao: "criar", gerada: gerada(DEPOIS, "IH") }]);
    });

    it("item novo → criar com as modalidades atuais", () => {
      const r = planejar([contaTraslado()], ANTES, snap([traslado()]));
      expect(doHotel(r)).toEqual([{ acao: "criar", gerada: gerada(ANTES, "IH") }]);
    });

    it("só preço ou forma (snapshots iguais) → só manter", () => {
      expect(planejar([contaHotel(), contaTraslado()], ANTES)).toEqual([
        { acao: "manter", contaId: "cH" },
        { acao: "manter", contaId: "cT" },
      ]);
    });
  });
});

describe("planejarAplicacao (§6.5, §6.7)", () => {
  const FIM = "2027-01-15";
  const MOD: Record<string, "net" | "comissionado"> = { fP: "comissionado", fN: "net" };
  const hotelCot = (valorBrl: string) => cot("H1", valorBrl, { fornecedorId: "fP", fornecedor: "Palazzo Hotels", comissaoPct: "4.000" });
  const hotel = (c: CotacaoSnapshot) => ({ ...item("IH", [c]), servico: "Palazzo 5 noites" });
  const traslado = () => ({ ...item("IT", [cot("T1", "50000", { fornecedorId: "fN", fornecedor: "Transfer", comissaoPct: "0.000" })]), tipo: "Transfer" as const });
  const ANTES = snap([hotel(hotelCot("310600")), traslado()]);
  const DEPOIS = snap([hotel(hotelCot("280000")), traslado()]);
  const boleto4: FormaPagamento = { tipo: "boleto", parcelas: 4 };
  const venc = ["2026-12-10", "2027-01-10", "2027-02-10", "2027-03-10"];

  const parcelas = (over: Partial<ParcelaEstado>[] = []): ParcelaEstado[] =>
    [1, 2, 3, 4].map((n) => ({
      id: `r${n}`,
      numero: n,
      totalParcelas: 4,
      status: n === 1 ? ("recebida" as const) : ("a_receber" as const),
      valor: 250000n,
      vencimento: venc[n - 1],
      meio: "boleto" as const,
      taxaPrevista: 0n,
      temAnexo: false,
      aParte: false,
      ...(over[n - 1] ?? {}),
    }));
  const pag = (id: string, extra: Partial<PagamentoEstado> = {}): PagamentoEstado => ({
    id,
    numero: 1,
    status: "a_pagar",
    valorOriginal: 310600n,
    valorBrlPrevisto: 310600n,
    valorBrlPago: null,
    faturaCartaoId: null,
    repasseParcelaId: null,
    temAnexo: false,
    valorOriginalPago: null,
    ...extra,
  });
  const contaHotel = (extra: Partial<ContaEstado> = {}): ContaEstado => ({
    id: "cH",
    itemId: "IH",
    fornecedorId: "fP",
    fornecedor: "Palazzo Hotels",
    descricao: "Palazzo 5 noites",
    moeda: "BRL",
    status: "a_pagar",
    previstoBrl: 310600n,
    previstoVendaBrl: 310600n,
    comissaoTipo: "a_receber",
    comissaoTipoVenda: "a_receber",
    retiradaVersaoId: null,
    pagamentos: [pag("pH")],
    comissao: { id: "k1", status: "prevista", valorPrevisto: 12424n },
    temReembolso: false,
    cicloDeHojePago: false,
    excessoPagoBrl: 0n,
    cambioAplicado: null,
    forma: "a_vista",
    descontoAVistaPct: null,
    ...extra,
  });
  const contaTraslado = (): ContaEstado => ({
    ...contaHotel(),
    id: "cT",
    itemId: "IT",
    fornecedorId: "fN",
    fornecedor: "Transfer",
    descricao: "Servico IT",
    previstoBrl: 50000n,
    previstoVendaBrl: 50000n,
    comissaoTipo: "descontada",
    comissaoTipoVenda: "descontada",
    pagamentos: [pag("pT", { valorOriginal: 50000n, valorBrlPrevisto: 50000n })],
    comissao: null,
  });
  const estado = (extra: Partial<EstadoVenda> = {}): EstadoVenda => ({
    vendaId: "v1",
    viagemId: "vg1",
    conciliada: false,
    cartaoDireto: false,
    total: 1000000n,
    forma: boleto4,
    versao: { id: "ver1", numero: 1, snapshot: ANTES, preco: 980000n },
    parcelas: parcelas(),
    contas: [contaHotel(), contaTraslado()],
    passageiros: ["p1"],
    faturaEmitida: false,
    inicio: "2027-01-10",
    fim: FIM,
    hoje: "2026-12-15",
    ...extra,
  });
  const resultado = (precoCliente: string, taxa = "0"): ResultadoVersao => ({
    custo: "0",
    imposto: "0",
    taxa,
    antes: "0",
    antesPct: "0.0",
    fixo: "0",
    final: "0",
    finalPct: "0.0",
    diasCobertos: "0",
    custoEscolhidas: "0",
    margemExtra: "0",
    precoCalculado: null,
    precoCliente,
  });
  const nova = (extra: Partial<VersaoNova> = {}): VersaoNova => ({
    id: "ver2",
    numero: 2,
    snapshot: DEPOIS,
    preco: 880000n,
    forma: boleto4,
    resultado: resultado("900000"),
    ...extra,
  });
  const ctx = (passageirosNovos: string[] | null = null) => ({ modalidades: MOD, passageirosNovos });
  const plano = (r: ReturnType<typeof planejarAplicacao>): PlanoAplicacao => {
    if ("recusas" in r) throw new Error("recusas inesperadas " + r.recusas.map((x) => x.codigo).join(","));
    return r;
  };
  const recusas = (r: ReturnType<typeof planejarAplicacao>): Recusa[] => {
    if (!("recusas" in r)) throw new Error("plano inesperado");
    return r.recusas;
  };

  it("V2 com valores novos: plano com a venda, parcelas, contas e resumo", () => {
    const p = plano(planejarAplicacao(estado(), nova(), ctx()));
    expect(p.venda).toEqual({ versaoId: "ver2", total: 900000n, forma: boleto4, parcelas: 4 });
    expect(p.parcelas.mudou).toBe(true);
    expect(p.parcelas.alterar.map((x) => x.valor)).toEqual([216666n, 216666n, 216668n]);
    expect(p.contas.map((c) => c.acao)).toEqual(["ajustar", "manter"]);
    expect(p.passageiros).toEqual({ entram: [], saem: [] });
    expect(p.resumo).toEqual({
      totalAntes: "1000000",
      totalDepois: "900000",
      parcelasAntes: [
        { id: "r2", numero: 2, valor: "250000", vencimento: "2027-01-10" },
        { id: "r3", numero: 3, valor: "250000", vencimento: "2027-02-10" },
        { id: "r4", numero: 4, valor: "250000", vencimento: "2027-03-10" },
      ],
      parcelasDepois: [
        { id: "r2", numero: 2, valor: "216666", vencimento: "2027-01-10" },
        { id: "r3", numero: 3, valor: "216666", vencimento: "2027-02-10" },
        { id: "r4", numero: 4, valor: "216668", vencimento: "2027-03-10" },
      ],
      contasCriadas: [],
      contasAjustadas: ["Palazzo Hotels"],
      contasCanceladas: [],
      contasRetiradas: [],
      pagoAcima: [],
      comissoesCanceladas: [],
      passageirosEntram: [],
      passageirosSaem: [],
      faturaEmitida: false,
      taxaNaoCobrada: "0",
    });
    expect(() => JSON.stringify(p.resumo)).not.toThrow();
  });

  it("resumo.taxaNaoCobrada: com tudo recebido (k = 0) a taxa não recebida é pendência; com parcela em aberto, zero", () => {
    const todas = parcelas([1, 2, 3, 4].map(() => ({ status: "recebida" as const, taxaPrevista: 1000n })));
    const v = nova({ forma: { tipo: "boleto", parcelas: 2 }, resultado: resultado("1000000", "7000") });
    const p = plano(planejarAplicacao(estado({ parcelas: todas }), v, ctx()));
    expect(p.parcelas.alterar).toEqual([]);
    expect(p.parcelas.criar).toEqual([]);
    expect(p.resumo.taxaNaoCobrada).toBe("3000");
    // Taxa abaixo do já recebido: nada pendente (o excesso fica nas recebidas).
    const menor = plano(planejarAplicacao(estado({ parcelas: todas }), nova({ forma: { tipo: "boleto", parcelas: 2 }, resultado: resultado("1000000", "500") }), ctx()));
    expect(menor.resumo.taxaNaoCobrada).toBe("0");
    // Com parcela em aberto, a taxa inteira é alocada.
    const aberta = plano(planejarAplicacao(estado(), nova({ resultado: resultado("900000", "7000") }), ctx()));
    expect(aberta.resumo.taxaNaoCobrada).toBe("0");
  });

  it("resumo.totalDepois é o precoCliente (não o preço)", () => {
    const p = plano(planejarAplicacao(estado(), nova({ preco: 1n, resultado: resultado("950000") }), ctx()));
    expect(p.resumo.totalDepois).toBe("950000");
    expect(p.venda.total).toBe(950000n);
  });

  it("parcelas criadas aparecem no resumo sem id", () => {
    const p = plano(planejarAplicacao(estado(), nova({ forma: { tipo: "boleto", parcelas: 5 }, resultado: resultado("1000000") }), ctx()));
    expect(p.venda.parcelas).toBe(5);
    expect(p.resumo.parcelasDepois.map((x) => [x.id, x.numero, x.valor])).toEqual([
      ["r2", 2, "187500"],
      ["r3", 3, "187500"],
      ["r4", 4, "187500"],
      [null, 5, "187500"],
    ]);
  });

  it("resumo: retirada com pago, comissão cancelada, conta cancelada, passageiros e fatura", () => {
    const e = estado({
      contas: [
        contaHotel({ pagamentos: [pag("pH1", { status: "pago", valorBrlPago: 100000n }), pag("pH2", { valorBrlPrevisto: 210600n })] }),
        contaTraslado(),
      ],
    });
    const v = nova({ snapshot: snap([], ["p1"]), resultado: resultado("1000000") });
    const p = plano(planejarAplicacao(e, v, ctx(["p2"])));
    expect(p.contas.map((c) => c.acao)).toEqual(["retirar", "cancelar"]);
    expect(p.resumo).toMatchObject({
      contasCriadas: [],
      contasAjustadas: [],
      contasCanceladas: ["Transfer"],
      contasRetiradas: [{ fornecedor: "Palazzo Hotels", pago: "100000", noCartao: false, noCartaoValor: "0", pagoNoBanco: "100000", contaId: "cH" }],
      comissoesCanceladas: ["Palazzo Hotels"],
      passageirosEntram: ["p2"],
      passageirosSaem: ["p1"],
      faturaEmitida: false,
    });
    expect(p.passageiros).toEqual({ entram: ["p2"], saem: ["p1"] });
  });

  describe("R14: venda com fatura emitida (decisão 14/12/2026)", () => {
    const comFatura = (extra: Partial<EstadoVenda> = {}) => estado({ faturaEmitida: true, ...extra });
    const passeio = { ...item("IP", [cot("Q1", "40000", { fornecedorId: "fN", fornecedor: "Passeios", comissaoPct: "0.000" })]), tipo: "Passeio" as const };
    const aParte = { forma: { tipo: "pix", parcelas: 1 } as FormaPagamento, vencimento: "2027-01-05", taxa: "0" };

    it("mudar preço ou tirar item depois da fatura é recusado (no envio, na aprovação e na aplicação: o mesmo plano)", () => {
      expect(recusas(planejarAplicacao(comFatura(), nova(), ctx()))).toEqual([{ codigo: "R14" }]);
      // incluir item sem cobrar à parte também: as parcelas faturadas mudariam
      const inclusao = nova({ snapshot: snap([hotel(hotelCot("310600")), traslado(), passeio]), preco: 1_020_000n, resultado: resultado("1040000") });
      expect(recusas(planejarAplicacao(comFatura(), inclusao, ctx())).map((r) => r.codigo)).toContain("R14");
      // outra forma de pagamento, mesmo total
      const forma = nova({ snapshot: ANTES, preco: 980000n, forma: { tipo: "boleto", parcelas: 2 }, resultado: resultado("1000000") });
      expect(recusas(planejarAplicacao(comFatura(), forma, ctx())).map((r) => r.codigo)).toContain("R14");
    });

    it("sem fatura a mesma versão passa", () => {
      expect("recusas" in planejarAplicacao(estado(), nova(), ctx())).toBe(false);
    });

    it("inclusão cobrada à parte (mesma forma) passa e o resumo marca a fatura emitida", () => {
      const v = nova({ snapshot: snap([hotel(hotelCot("310600")), traslado(), passeio]), preco: 1_020_000n, resultado: resultado("1040000"), forma: boleto4, cobrancaAParte: aParte });
      const p = plano(planejarAplicacao(comFatura(), v, ctx()));
      expect(p.parcelas.criar).toEqual([expect.objectContaining({ valor: 40000n, aParte: true })]);
      expect(p.resumo.faturaEmitida).toBe(true);
    });

    it("só passageiros (nada de dinheiro muda) passa", () => {
      const igual = nova({ snapshot: snap(ANTES.itens, ["p1", "p3"]), preco: 980000n, resultado: resultado("1000000") });
      const p = plano(planejarAplicacao(comFatura(), igual, ctx(["p1", "p3"])));
      expect(p.parcelas.mudou).toBe(false);
      expect(p.passageiros).toEqual({ entram: ["p3"], saem: [] });
    });

    it("cartão direto: à parte no cartão do fornecedor é recusada (R2 e R14)", () => {
      const cartao = { tipo: "cartao_fornecedor", parcelas: 1 } as FormaPagamento;
      const e = comFatura({ cartaoDireto: true, forma: cartao });
      const v = nova({ snapshot: snap([hotel(hotelCot("310600")), traslado(), passeio]), preco: 1_020_000n, resultado: resultado("1040000"), forma: cartao, cobrancaAParte: { ...aParte, forma: cartao } });
      expect(recusas(planejarAplicacao(e, v, ctx())).map((r) => r.codigo)).toEqual(["R2", "R14"]);
    });
  });

  it("resumo: pago acima do novo valor e conta criada", () => {
    const e = estado({ contas: [contaHotel({ pagamentos: [pag("pH", { status: "pago", valorBrlPago: 300000n })] }), contaTraslado()] });
    const passeio = { ...item("IP", [cot("Q1", "40000", { fornecedorId: "fN", fornecedor: "Passeios", comissaoPct: "0.000" })]), tipo: "Passeio" as const };
    const v = nova({ snapshot: snap([hotel(hotelCot("280000")), traslado(), passeio]) });
    const p = plano(planejarAplicacao(e, v, ctx()));
    expect(p.resumo.pagoAcima).toEqual([{ fornecedor: "Palazzo Hotels", valor: "20000", contaId: "cH" }]);
    expect(p.resumo.contasCriadas).toEqual(["Passeios"]);
  });

  describe("cada recusa sozinha", () => {
    it("R1: viagem conciliada", () => {
      expect(recusas(planejarAplicacao(estado({ conciliada: true }), nova(), ctx()))).toEqual([{ codigo: "R1" }]);
    });
    it("R2: venda de cartão direto", () => {
      expect(recusas(planejarAplicacao(estado({ cartaoDireto: true }), nova(), ctx()))).toEqual([{ codigo: "R2" }]);
    });
    it("R2: nova forma no cartão do fornecedor", () => {
      expect(recusas(planejarAplicacao(estado(), nova({ forma: { tipo: "cartao_fornecedor", parcelas: 1 } }), ctx()))).toEqual([{ codigo: "R2" }]);
    });
    it("R3: novo total abaixo do recebido + cancelado", () => {
      expect(recusas(planejarAplicacao(estado(), nova({ resultado: resultado("200000") }), ctx()))).toEqual([
        { codigo: "R3", total: 200000n, minimo: 250000n },
      ]);
    });
    it("R4: parcela que seria apagada tem anexo", () => {
      const e = estado({ parcelas: parcelas([{}, {}, { temAnexo: true }]) });
      expect(recusas(planejarAplicacao(e, nova({ forma: { tipo: "boleto", parcelas: 2 } }), ctx()))).toEqual([
        { codigo: "R4", numero: 3, totalParcelas: 4 },
      ]);
    });
    it("R5: pagamento que seria apagado tem anexo", () => {
      const e = estado({
        contas: [contaHotel({ pagamentos: [pag("pH1", { status: "pago", valorBrlPago: 100000n }), pag("pH2", { temAnexo: true })] }), contaTraslado()],
      });
      expect(recusas(planejarAplicacao(e, nova({ snapshot: snap([traslado()]) }), ctx()))).toEqual([{ codigo: "R5", fornecedor: "Palazzo Hotels" }]);
    });
    it("R7: complemento numa fatura do cartão já paga", () => {
      const e = estado({
        contas: [contaHotel({ pagamentos: [pag("pH", { status: "pago", valorBrlPago: 310600n })], cicloDeHojePago: true }), contaTraslado()],
      });
      const v = nova({ snapshot: snap([hotel(hotelCot("350000")), traslado()]) });
      expect(recusas(planejarAplicacao(e, v, ctx()))).toEqual([{ codigo: "R7", fornecedor: "Palazzo Hotels" }]);
    });
    it("R10: nada mudou (sem passageiros novos ou com a mesma lista)", () => {
      const igual = nova({ snapshot: ANTES, preco: 980000n, resultado: resultado("1000000") });
      expect(recusas(planejarAplicacao(estado(), igual, ctx()))).toEqual([{ codigo: "R10" }]);
      expect(recusas(planejarAplicacao(estado(), igual, ctx(["p1"])))).toEqual([{ codigo: "R10" }]);
    });
    it("R13: lista de passageiros vazia", () => {
      expect(recusas(planejarAplicacao(estado(), nova(), ctx([])))).toEqual([{ codigo: "R13" }]);
    });
  });

  it("recusas acumuladas: R3 e R5 juntas", () => {
    const e = estado({
      contas: [contaHotel({ pagamentos: [pag("pH1", { status: "pago", valorBrlPago: 100000n }), pag("pH2", { temAnexo: true })] }), contaTraslado()],
    });
    const v = nova({ snapshot: snap([traslado()]), resultado: resultado("200000") });
    expect(recusas(planejarAplicacao(e, v, ctx())).map((r) => r.codigo)).toEqual(["R3", "R5"]);
  });

  it("recusas na ordem R1, R2, R10, R13", () => {
    const e = estado({ conciliada: true, cartaoDireto: true });
    const igual = nova({ snapshot: ANTES, preco: 980000n, resultado: resultado("1000000") });
    expect(recusas(planejarAplicacao(e, igual, ctx([]))).map((r) => r.codigo)).toEqual(["R1", "R2", "R13"]);
    expect(recusas(planejarAplicacao(e, igual, ctx())).map((r) => r.codigo)).toEqual(["R1", "R2", "R10"]);
  });

  it("V2 só de passageiros não é R10: parcelas sem mudança, contas mantidas, p3 entra", () => {
    const igual = nova({ snapshot: ANTES, preco: 980000n, resultado: resultado("1000000") });
    const p = plano(planejarAplicacao(estado(), igual, ctx(["p1", "p3"])));
    expect(p.parcelas.mudou).toBe(false);
    expect(p.contas.every((c) => c.acao === "manter")).toBe(true);
    expect(p.passageiros).toEqual({ entram: ["p3"], saem: [] });
    expect(p.resumo.parcelasDepois).toEqual(p.resumo.parcelasAntes);
  });

  it("V2 igual com o ajuste herdado do Diretor → R10", () => {
    const base = snap([hotel(hotelCot("310600")), traslado()]);
    const vigente = snap([hotel(marcada(hotelCot("290000"))), traslado()]);
    const herdados = herdarAjustes(vigente, [base], base.itens);
    const e = estado({ versao: { id: "ver1", numero: 1, snapshot: vigente, preco: 980000n } });
    const v = nova({ snapshot: { ...base, itens: herdados }, preco: 980000n, resultado: resultado("1000000") });
    expect(recusas(planejarAplicacao(e, v, ctx()))).toEqual([{ codigo: "R10" }]);
  });
});

describe("mensagemDaRecusa (§6.7, N12)", () => {
  const R4_CONSULTOR = "Há um documento anexado a uma cobrança desta venda. Fale com o financeiro.";
  // Um registro por código: um código novo em `Recusa` não compila sem entrar aqui.
  const porCodigo: { [C in Recusa["codigo"]]: Recusa & { codigo: C } } = {
    R1: { codigo: "R1" },
    R2: { codigo: "R2" },
    R3: { codigo: "R3", total: 900000n, minimo: 950000n },
    R4: { codigo: "R4", numero: 4, totalParcelas: 4 },
    R5: { codigo: "R5", fornecedor: "Palazzo Hotels" },
    R7: { codigo: "R7", fornecedor: "Palazzo Hotels" },
    R10: { codigo: "R10" },
    R13: { codigo: "R13" },
    R14: { codigo: "R14" },
  };
  const todas: Recusa[] = Object.values(porCodigo);

  it("R1: genérica para o comercial (sem citar a conciliação); a explicação só na camada estratégica", () => {
    expect(mensagemDaRecusa({ codigo: "R1" }, false)).toBe("Esta viagem não aceita mais negociação. Fale com o financeiro.");
    expect(mensagemDaRecusa({ codigo: "R1" }, true)).toBe("Viagem conciliada: a negociação depende do Diretor desfazer a conciliação.");
  });

  it("R3: sem valores para o consultor; detalhada com formatarReais", () => {
    const r: Recusa = { codigo: "R3", total: 900000n, minimo: 950000n };
    expect(mensagemDaRecusa(r, false)).toBe("O novo valor não cabe na venda como está. Fale com o financeiro.");
    expect(mensagemDaRecusa(r, true)).toBe(
      "O novo total (R$ 9.000,00) é menor que o já recebido e cancelado (R$ 9.500,00). Envie a negociação com total de pelo menos R$ 9.500,00 e registre a devolução da diferença ao cliente em Reembolsos (Pix, transferência ou crédito).",
    );
  });

  it("R4: documento anexado; detalhada com a parcela", () => {
    const r: Recusa = { codigo: "R4", numero: 4, totalParcelas: 4 };
    expect(mensagemDaRecusa(r, false)).toBe(R4_CONSULTOR);
    expect(mensagemDaRecusa(r, true)).toBe("Remova o anexo da parcela 4 de 4 antes de aplicar a negociação.");
  });

  it("R5 e R7: iguais à R4 para o consultor; detalhadas com o fornecedor e o cartão", () => {
    expect(mensagemDaRecusa({ codigo: "R5", fornecedor: "Palazzo Hotels" }, false)).toBe(R4_CONSULTOR);
    expect(mensagemDaRecusa({ codigo: "R5", fornecedor: "Palazzo Hotels" }, true)).toBe(
      "Remova os anexos dos pagamentos de Palazzo Hotels antes de aplicar a negociação.",
    );
    expect(mensagemDaRecusa({ codigo: "R7", fornecedor: "Palazzo Hotels" }, false, { cartao: "Itaú Black" })).toBe(R4_CONSULTOR);
    expect(mensagemDaRecusa({ codigo: "R7", fornecedor: "Palazzo Hotels" }, true, { cartao: "Itaú Black" })).toBe(
      "A fatura do cartão Itaú Black deste ciclo já foi paga: desfaça a baixa da fatura ou acerte o pagamento antes.",
    );
    expect(mensagemDaRecusa({ codigo: "R7", fornecedor: "Palazzo Hotels" }, true)).toBe(
      "A fatura do cartão deste ciclo já foi paga: desfaça a baixa da fatura ou acerte o pagamento antes.",
    );
    // O nome que vem na própria recusa (lido do banco pela aplicação), sem `nomes`; para o consultor, nada muda.
    const comCartao = { codigo: "R7" as const, fornecedor: "Palazzo Hotels", cartao: "Visa empresarial" };
    expect(mensagemDaRecusa(comCartao, true)).toBe(
      "A fatura do cartão Visa empresarial deste ciclo já foi paga: desfaça a baixa da fatura ou acerte o pagamento antes.",
    );
    expect(mensagemDaRecusa(comCartao, false)).toBe(R4_CONSULTOR);
  });

  it("R1, R2, R10 e R13: os textos do §6.7", () => {
    const conciliada = "Viagem conciliada: a negociação depende do Diretor desfazer a conciliação.";
    expect(mensagemDaRecusa({ codigo: "R1" }, false)).toBe("Esta viagem não aceita mais negociação. Fale com o financeiro.");
    expect(mensagemDaRecusa({ codigo: "R1" }, true)).toBe(conciliada);
    expect(mensagemDaRecusa({ codigo: "R2" }, false)).toBe(
      "Venda paga no cartão do fornecedor: só dá para incluir itens, cobrando a diferença à parte.",
    );
    expect(mensagemDaRecusa({ codigo: "R2" }, true)).toBe(
      "Cartão direto: o repasse liga a parcela às contas do fornecedor; refazer quebraria o repasse esperado. Para incluir itens, marque \"Cobrar a diferença à parte\".",
    );
    expect(mensagemDaRecusa({ codigo: "R10" }, false)).toBe("Nada mudou em relação à versão vendida.");
    expect(mensagemDaRecusa({ codigo: "R10" }, true)).toBe("Nada mudou em relação à versão vendida.");
    expect(mensagemDaRecusa({ codigo: "R13" }, false)).toBe("Escolha ao menos um passageiro");
    expect(mensagemDaRecusa({ codigo: "R13" }, true)).toBe("Escolha ao menos um passageiro");
    // Pessoa de outro cliente (ou removida): a mensagem de hoje de `conferirPassageiros`.
    expect(mensagemDaRecusa({ codigo: "R13", alheio: true }, false)).toBe("Passageiro não pertence a este cliente");
    expect(mensagemDaRecusa({ codigo: "R13", alheio: true }, true)).toBe("Passageiro não pertence a este cliente");
  });

  it("R14: o mesmo texto para todos (decisão 14/12/2026)", () => {
    const texto =
      "Esta venda já tem fatura emitida: a negociação só pode incluir itens novos, cobrados à parte, que saem numa fatura nova. Para tirar item ou devolver valor, use o Reembolso.";
    expect(mensagemDaRecusa({ codigo: "R14" }, false)).toBe(texto);
    expect(mensagemDaRecusa({ codigo: "R14" }, true)).toBe(texto);
  });

  it("nenhuma mensagem ao consultor e ao operacional cita valor (R$ ou número)", () => {
    for (const r of todas) {
      const m = mensagemDaRecusa(r, false, { cartao: "Itaú Black" });
      expect(m, r.codigo).not.toMatch(/R\$|\d/);
      expect(m.length, r.codigo).toBeGreaterThan(0);
    }
  });
});

describe("Comparação de versões", () => {
  const aereo = (id: string): ItemSnapshot => ({ ...item(id, [cot(`c-${id}`, "500000")]), tipo: "Aéreo" });

  it("precoPorItemDaVersao reparte o preço entre os itens, sem o Aéreo, e a soma é exata", () => {
    const s = snap([item("a", [cot("ca", "100000")]), item("b", [cot("cb", "250000")]), item("c", [cot("cc", "73333")]), aereo("ae")]);
    const m = precoPorItemDaVersao(s, 1234567n, REGRAS_INICIAIS);
    expect([...m.keys()]).toEqual(["a", "b", "c"]);
    expect([...m.values()].reduce((x, y) => x + y, 0n)).toBe(1234567n);
  });

  it("a última parte absorve o resto", () => {
    const s = snap([item("a", [cot("ca", "100000")]), item("b", [cot("cb", "100000")]), item("c", [cot("cc", "100000")])]);
    expect([...precoPorItemDaVersao(s, 100001n, REGRAS_INICIAIS).values()]).toEqual([33333n, 33333n, 33335n]);
  });

  it("sem peso nenhum, tudo vai para o último item", () => {
    const s = snap([item("a", [cot("ca", "0")]), item("b", [cot("cb", "0")])]);
    const m = precoPorItemDaVersao(s, 1000n, REGRAS_INICIAIS);
    expect([...m.values()].reduce((x, y) => x + y, 0n)).toBe(1000n);
  });

  const a = () => snap([item("a", [cot("c1", "100000"), cot("c2", "100000", { fornecedorId: "f2", fornecedor: "Outro" })], "c1"), item("b", [cot("c3", "50000")])]);

  it("item novo entra e item removido sai, na ordem de b e depois os que saíram", () => {
    const antes = a();
    const depois = snap([antes.itens[0], item("n", [cot("c9", "1000")])]);
    expect(diferencasEntreVersoes(antes, depois)).toEqual([
      { itemId: "a", situacao: "igual", campos: [] },
      { itemId: "n", situacao: "entrou", campos: [] },
      { itemId: "b", situacao: "saiu", campos: [] },
    ]);
  });

  it("escolhida trocada muda cotação e fornecedor", () => {
    const antes = a();
    const depois = a();
    depois.itens[0] = { ...depois.itens[0], escolhida: depois.itens[0].cotacoes[1] };
    expect(diferencasEntreVersoes(antes, depois)[0]).toEqual({ itemId: "a", situacao: "mudou", campos: ["cotacao", "fornecedor"] });
  });

  it("valor e comissão da cotação escolhida", () => {
    const antes = a();
    const depois = a();
    depois.itens[1] = { ...depois.itens[1], escolhida: cot("c3", "55000", { comissaoPct: "12.000" }) };
    expect(diferencasEntreVersoes(antes, depois)[1]).toEqual({ itemId: "b", situacao: "mudou", campos: ["valor", "comissao"] });
  });

  it("diárias e datas", () => {
    const antes = a();
    const d1 = a();
    d1.itens[0] = { ...d1.itens[0], diarias: 4 };
    expect(diferencasEntreVersoes(antes, d1)[0].campos).toEqual(["diarias"]);
    const d2 = a();
    d2.itens[0] = { ...d2.itens[0], checkout: "2027-01-16" };
    expect(diferencasEntreVersoes(antes, d2)[0]).toEqual({ itemId: "a", situacao: "mudou", campos: ["datas"] });
  });

  it("mesmos itens (só o preço mudou) ficam todos iguais", () => {
    expect(diferencasEntreVersoes(a(), a()).every((d) => d.situacao === "igual" && d.campos.length === 0)).toBe(true);
  });
});

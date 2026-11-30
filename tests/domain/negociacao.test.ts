import { describe, expect, it } from "vitest";
import {
  classificarConta,
  comprometida,
  contaNoTipo,
  cotacaoIgualABase,
  dentroDaMargemMinima,
  herdarAjustes,
  mesmaForma,
  milesimos,
  nadaMudou,
  planejarContas,
  replanejarParcelas,
  type ContaEstado,
  type PagamentoEstado,
  type ParcelaEstado,
  type PlanoConta,
  type PlanoParcelas,
} from "@/domain/negociacao";
import { contasDoSnapshot, type ContaGerada } from "@/domain/venda";
import type { FormaPagamento } from "@/domain/precificacao";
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

describe("mesmaForma", () => {
  it("compara tipo, parcelas e antecipação (ausente = falso)", () => {
    expect(mesmaForma({ tipo: "boleto", parcelas: 4 }, { tipo: "boleto", parcelas: 4, antecipado: false })).toBe(true);
    expect(mesmaForma({ tipo: "boleto", parcelas: 4 }, { tipo: "boleto", parcelas: 6 })).toBe(false);
    expect(mesmaForma({ tipo: "credito", parcelas: 6 }, { tipo: "credito", parcelas: 6, antecipado: true })).toBe(false);
    expect(mesmaForma({ tipo: "pix", parcelas: 1 }, { tipo: "boleto", parcelas: 1 })).toBe(false);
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
        pagoAcima: 0n,
        comissaoPlano: { baseBrl: 280000n, pct: "4.000", valorPrevisto: 11200n },
        comissaoNova: null,
      });
    });

    it("ajustar nunca fica abaixo do pago: pagoAcima é a diferença", () => {
      const c = contaHotel({
        previstoBrl: 311600n,
        pagamentos: [pag("p1", { status: "pago", valorBrlPago: 300000n }), pag("p2", { numero: 2, valorBrlPrevisto: 11600n })],
      });
      const [p] = doHotel(planejar([c]));
      expect(p).toMatchObject({ acao: "ajustar", previstoBrl: 300000n, pagoAcima: 19000n });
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
        { acao: "retirar", contaId: "cH", apagarPagamentos: ["p2"], previstoBrl: 100000n, status: "paga", pago: 100000n, cancelarComissaoId: "k1", zerarComissaoId: null, noCartao: false },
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
        { acao: "retirar", contaId: "cH", apagarPagamentos: [], previstoBrl: 310600n, status: "a_pagar", pago: 100000n, cancelarComissaoId: "k1", zerarComissaoId: null, noCartao: true },
      ]);
    });

    it("sai com a comissão recebida e nada pago → retirar (comprometida), zera a comissão; sem linhas fica paga", () => {
      const c = contaHotel({ comissao: { id: "k1", status: "recebida", valorPrevisto: 12424n } });
      expect(doHotel(planejar([c], snap([traslado()])))).toEqual([
        { acao: "retirar", contaId: "cH", apagarPagamentos: ["p1"], previstoBrl: 0n, status: "paga", pago: 0n, cancelarComissaoId: null, zerarComissaoId: "k1", noCartao: false },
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

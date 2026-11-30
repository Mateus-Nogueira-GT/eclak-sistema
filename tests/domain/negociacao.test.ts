import { describe, expect, it } from "vitest";
import {
  cotacaoIgualABase,
  dentroDaMargemMinima,
  herdarAjustes,
  mesmaForma,
  milesimos,
  nadaMudou,
  replanejarParcelas,
  type ParcelaEstado,
  type PlanoParcelas,
} from "@/domain/negociacao";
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

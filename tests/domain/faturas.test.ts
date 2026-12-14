import { describe, expect, it } from "vitest";
import {
  formaDaFatura,
  MSG_BLOQUEIO_FATURA,
  MSG_MOTIVO_CANCELAMENTO,
  ONDE_RESOLVER_BLOQUEIO,
  buscaPorNumero,
  filtroFaturasDaUrl,
  motivoCancelamentoFaturaSchema,
  nomeArquivoFatura,
  ROTULO_BLOQUEIO_FATURA,
  ROTULO_SITUACAO_PARCELA,
  mensagemDoBloqueio,
  motivosParaNaoFaturar,
  numeroFaturaSchema,
  podeFaturar,
  situacaoDaParcela,
  totaisDaFatura,
  composicaoDaFatura,
  formaDasParcelas,
  itensDaFatura,
  pendenteDeFaturar,
  SITUACOES_FATURA,
  type ParcelaRetrato,
  type SituacaoParaFaturar,
} from "@/domain/faturas";
import type { CotacaoSnapshot, ItemSnapshot, Snapshot } from "@/domain/aprovacoes";
import { custoLiquido } from "@/domain/precificacao";
import { REGRAS_INICIAIS } from "@/domain/regras";

const p = (numero: number, vencimento: string, valor: string, total = 2): ParcelaRetrato => ({ numero, total, vencimento, valor });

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
  const conferida: SituacaoParaFaturar = {
    conferidaEm: new Date("2026-11-21T12:00:00Z"),
    faturaNome: "Marcos Souza",
    faturaDocumento: "52998224725",
    negociacaoAConferir: null,
    negociacaoEmAndamento: false,
  };

  it("conferida com nome e documento: pode faturar", () => {
    expect(motivosParaNaoFaturar(conferida)).toEqual([]);
    expect(podeFaturar(conferida)).toBe(true);
  });

  it("não conferida: venda a completar, sem detalhe", () => {
    const s = { conferidaEm: null, faturaNome: null, faturaDocumento: null, negociacaoAConferir: null, negociacaoEmAndamento: false };
    expect(motivosParaNaoFaturar(s)).toEqual([{ motivo: "venda_a_completar", detalhe: null }]);
    expect(podeFaturar(s)).toBe(false);
  });

  it("conferida mas sem nome ou sem documento (defesa além do CHECK): venda a completar", () => {
    expect(motivosParaNaoFaturar({ ...conferida, faturaNome: null })).toEqual([{ motivo: "venda_a_completar", detalhe: null }]);
    expect(motivosParaNaoFaturar({ ...conferida, faturaDocumento: null })).toEqual([{ motivo: "venda_a_completar", detalhe: null }]);
  });

  it("rótulo e mensagem do motivo", () => {
    expect(ROTULO_BLOQUEIO_FATURA).toEqual({
      venda_a_completar: "Venda a conferir",
      negociacao_em_andamento: "Negociação em andamento",
      negociacao_a_conferir: "Negociação a conferir",
    });
    expect(MSG_BLOQUEIO_FATURA).toEqual({
      venda_a_completar: "Venda a conferir: confira vencimentos e dados da fatura antes de emitir",
      negociacao_em_andamento: "Negociação em andamento",
      negociacao_a_conferir: "Negociação a conferir",
    });
  });

  it("negociação em andamento trava a fatura (decisão 14/12/2026)", () => {
    const s = { ...conferida, negociacaoEmAndamento: true };
    expect(motivosParaNaoFaturar(s)).toEqual([
      { motivo: "negociacao_em_andamento", detalhe: "espere a negociação ser aplicada ou desistida" },
    ]);
    expect(podeFaturar(s)).toBe(false);
  });

  describe("negociacao_a_conferir (etapa 4, N15)", () => {
    it("versão aplicada e não conferida: o detalhe cita a V; sem ela, não bloqueia", () => {
      expect(motivosParaNaoFaturar({ ...conferida, negociacaoAConferir: 3 })).toEqual([
        { motivo: "negociacao_a_conferir", detalhe: "o financeiro ainda não conferiu a V3" },
      ]);
      expect(podeFaturar({ ...conferida, negociacaoAConferir: 3 })).toBe(false);
    });

    it("mensagemDoBloqueio: começo, dois-pontos e o detalhe", () => {
      expect(mensagemDoBloqueio({ motivo: "negociacao_a_conferir", detalhe: "o financeiro ainda não conferiu a V3" })).toBe(
        "Negociação a conferir: o financeiro ainda não conferiu a V3",
      );
    });
  });

  it("mensagemDoBloqueio: o começo e, com detalhe, o detalhe depois de dois-pontos", () => {
    expect(mensagemDoBloqueio({ motivo: "venda_a_completar", detalhe: null })).toBe("Venda a conferir: confira vencimentos e dados da fatura antes de emitir");
    expect(mensagemDoBloqueio({ motivo: "venda_a_completar", detalhe: "falta o documento" })).toBe(
      "Venda a conferir: confira vencimentos e dados da fatura antes de emitir: falta o documento",
    );
  });

  it("ordem: a venda primeiro, depois a negociação", () => {
    const s = { conferidaEm: null, faturaNome: null, faturaDocumento: null, negociacaoAConferir: 2, negociacaoEmAndamento: false };
    expect(motivosParaNaoFaturar(s)).toEqual([
      { motivo: "venda_a_completar", detalhe: null },
      { motivo: "negociacao_a_conferir", detalhe: "o financeiro ainda não conferiu a V2" },
    ]);
  });
});

describe("filtroFaturasDaUrl", () => {
  it("padrão: emitidas, página 1, sem período nem busca", () => {
    const f = filtroFaturasDaUrl({});
    expect(f).toEqual({ situacao: "emitidas", pagina: 1 });
    expect(f).not.toHaveProperty("de");
    expect(f).not.toHaveProperty("ate");
    expect(f).not.toHaveProperty("busca");
  });

  it("campos inválidos voltam ao padrão; \"desatualizadas\" saiu (decisão 14/12/2026)", () => {
    expect(filtroFaturasDaUrl({ situacao: "xx", pagina: "0", de: "2027-13-01" })).toEqual({ situacao: "emitidas", pagina: 1 });
    expect(filtroFaturasDaUrl({ situacao: "desatualizadas" })).toEqual({ situacao: "emitidas", pagina: 1 });
    expect(SITUACOES_FATURA).toEqual(["emitidas", "canceladas", "todas"]);
  });

  it("de depois de ate descarta os dois", () => {
    expect(filtroFaturasDaUrl({ de: "2027-05-01", ate: "2027-04-01" })).toEqual({ situacao: "emitidas", pagina: 1 });
    expect(filtroFaturasDaUrl({ de: "2027-04-01", ate: "2027-04-01" })).toMatchObject({ de: "2027-04-01", ate: "2027-04-01" });
  });

  it("lista usa o primeiro valor; busca longa demais é descartada", () => {
    expect(filtroFaturasDaUrl({ busca: ["1405", "x"] }).busca).toBe("1405");
    expect(filtroFaturasDaUrl({ busca: "a".repeat(101) })).not.toHaveProperty("busca");
    expect(filtroFaturasDaUrl({ situacao: "canceladas", pagina: "3" })).toEqual({ situacao: "canceladas", pagina: 3 });
  });
});

describe("buscaPorNumero", () => {
  it("só dígitos de 1 a 6", () => {
    expect(buscaPorNumero("1405")).toBe(1405);
    expect(buscaPorNumero("ECL-0001")).toBeNull();
    expect(buscaPorNumero("12345678901")).toBeNull();
    expect(buscaPorNumero(" 14 05")).toBeNull();
  });
});

describe("nomeArquivoFatura", () => {
  const f = { numero: 1405, nome: "Lúcia Simões", destino: "Itália", inicio: "2027-08-14", fim: "2027-09-01", versao: 1 };

  it("monta o nome e acrescenta a versão a partir da 2 (só as faturas antigas, reemitidas antes de 14/12/2026, têm versão 2+)", () => {
    expect(nomeArquivoFatura(f)).toBe("FATURA_1405_SIMOES_ITALIA_20270814-20270901");
    expect(nomeArquivoFatura({ ...f, versao: 2 })).toBe("FATURA_1405_SIMOES_ITALIA_20270814-20270901_V2");
    expect(nomeArquivoFatura({ ...f, nome: "Turismo", destino: "Roma/Florença" })).toBe("FATURA_1405_TURISMO_ROMA-FLORENCA_20270814-20270901");
  });
});

describe("formaDaFatura (revisão 11/12/2026)", () => {
  it("sem cobrança à parte, o rótulo de sempre; com ela, o meio acrescentado uma vez", () => {
    expect(formaDaFatura("Boleto em 2x", [])).toBe("Boleto em 2x");
    expect(formaDaFatura("Boleto em 2x", ["Pix", "Pix"])).toBe("Boleto em 2x + Pix");
    expect(formaDaFatura("Boleto em 2x", ["Pix", "Boleto"])).toBe("Boleto em 2x + Pix + Boleto");
  });
});

describe("ONDE_RESOLVER_BLOQUEIO", () => {
  it("leva à viagem ou às negociações", () => {
    const v = { viagemId: "v", clienteId: "c" };
    expect(ONDE_RESOLVER_BLOQUEIO.venda_a_completar(v)).toEqual({ href: "/viagens/v", rotulo: "Abrir a viagem" });
    expect(ONDE_RESOLVER_BLOQUEIO.negociacao_a_conferir(v)).toEqual({ href: "/financeiro/negociacoes", rotulo: "Conferir a negociação" });
  });
});

describe("motivoCancelamentoFaturaSchema", () => {
  it("de 5 a 500 caracteres depois do trim", () => {
    for (const v of ["    ", "abc", "a".repeat(501)]) {
      const r = motivoCancelamentoFaturaSchema.safeParse(v);
      expect(r.success).toBe(false);
      expect(r.error?.issues[0].message).toBe(MSG_MOTIVO_CANCELAMENTO);
    }
    expect(motivoCancelamentoFaturaSchema.parse("  Emitida por engano ")).toBe("Emitida por engano");
  });
});

// Decisão 14/12/2026: a fatura lista os itens vendidos e separa o repasse aos fornecedores da receita da agência.

function cot(id: string, valorBrl: string, comissaoPct = "10.000"): CotacaoSnapshot {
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
    comissaoPct,
    descontoAVistaPct: null,
    tarifaFixa: "0",
  };
}

function item(id: string, tipo: ItemSnapshot["tipo"], escolhida: CotacaoSnapshot, precificada: CotacaoSnapshot = escolhida): ItemSnapshot {
  return {
    id,
    ordem: 1,
    tipo,
    cidade: "Roma",
    servico: `Serviço ${id}`,
    checkin: null,
    checkout: null,
    diarias: tipo === "Hotelaria" ? 4 : null,
    automatico: tipo === "Taxa",
    cotacoes: [precificada, escolhida].filter((c, i, xs) => xs.findIndex((x) => x.id === c.id) === i),
    precificada,
    escolhida,
  };
}

const snapshot = (itens: ItemSnapshot[]): Snapshot => ({ destino: "Itália", inicio: "2027-08-14", fim: "2027-08-18", passageiros: [{ id: "p1", nome: "Ana" }], itens });

describe("itensDaFatura (decisão 14/12/2026)", () => {
  const hotel = item("H", "Hotelaria", cot("H2", "400000", "15.000"), cot("H1", "420000", "10.000"));
  const passeio = item("P", "Passeio", cot("P1", "33333", "0.000"));
  const taxa = item("T", "Taxa", cot("T1", "15000", "0.000"));
  const aereo = item("A", "Aéreo", cot("A1", "900000", "0.000"));
  const s = snapshot([hotel, passeio, taxa, aereo]);

  it("primeira fatura: vendido de cada item pela repartição do preço, repasse da escolhida, Taxa sem repasse e sem comissão; Aéreo fora", () => {
    const itens = itensDaFatura({ snapshot: s, preco: 1_000_001n, regras: REGRAS_INICIAIS, ids: ["H", "P", "T", "A"], base: null });
    expect(itens.map((i) => i.id)).toEqual(["H", "P", "T"]);
    // Σ vendido = preço (o último absorve o resto do arredondamento)
    expect(itens.reduce((t, i) => t + BigInt(i.vendido), 0n)).toBe(1_000_001n);
    const h = itens.find((i) => i.id === "H")!;
    expect(h).toMatchObject({ tipo: "Hotelaria", servico: "Serviço H", cidade: "Roma" });
    // repasse = custo líquido da ESCOLHIDA (400.000 × 85%), não da precificada
    expect(BigInt(h.repasse)).toBe(custoLiquido({ id: "H", tipo: "Hotelaria", nome: "", diarias: 4, valorFornecedor: 400000n, comissaoPct: "15.000", descontoAVistaPct: null }));
    expect(BigInt(h.comissao)).toBe(BigInt(h.vendido) - BigInt(h.repasse));
    const t = itens.find((i) => i.id === "T")!;
    expect({ repasse: t.repasse, comissao: t.comissao }).toEqual({ repasse: "0", comissao: "0" });
  });

  it("complementar: os itens já faturados mantêm o preço (base) e só os novos repartem a diferença", () => {
    const base = new Map([["H", 700_000n], ["T", 15_000n]]);
    const itens = itensDaFatura({ snapshot: s, preco: 1_000_000n, regras: REGRAS_INICIAIS, ids: ["P"], base });
    expect(itens).toHaveLength(1);
    expect(itens[0]).toMatchObject({ id: "P", vendido: "285000", repasse: "33333", comissao: String(285000 - 33333) });
  });

  it("só os ids pedidos, na ordem do snapshot", () => {
    expect(itensDaFatura({ snapshot: s, preco: 500_000n, regras: REGRAS_INICIAIS, ids: ["T", "H"], base: null }).map((i) => i.id)).toEqual(["H", "T"]);
  });
});

describe("composicaoDaFatura (decisão 14/12/2026)", () => {
  const itens = [
    { id: "H", tipo: "Hotelaria" as const, servico: "Hotel", cidade: "Roma", vendido: "700001", repasse: "340000", comissao: "360001" },
    { id: "T", tipo: "Taxa" as const, servico: "Taxa de roteiro", cidade: null, vendido: "15000", repasse: "0", comissao: "0" },
  ];

  it("total = itens + taxa de serviço = o cobrado; total = repasse + comissão + taxas (a Taxa vai para taxas)", () => {
    const c = composicaoDaFatura(itens, 815_001n);
    expect(c).toEqual({ itens: 715_001n, taxaServico: 100_000n, total: 815_001n, repasse: 340_000n, comissao: 360_001n, taxas: 115_000n });
    expect(c.repasse + c.comissao + c.taxas).toBe(c.total);
  });

  it("o cobrado manda: a diferença de arredondamento vai para a taxa de serviço", () => {
    const c = composicaoDaFatura(itens, 715_002n);
    expect(c.taxaServico).toBe(1n);
    expect(c.repasse + c.comissao + c.taxas).toBe(c.total);
  });

  it("comissão negativa (item vendido abaixo do custo) não é cortada: o invariante fecha", () => {
    const c = composicaoDaFatura([{ ...itens[0], vendido: "300000", comissao: "-40000" }], 300_000n);
    expect(c).toMatchObject({ comissao: -40_000n, taxaServico: 0n });
    expect(c.repasse + c.comissao + c.taxas).toBe(c.total);
  });
});

describe("pendenteDeFaturar (decisão 14/12/2026)", () => {
  const itens = [{ id: "H", tipo: "Hotelaria" as const }, { id: "A", tipo: "Aéreo" as const }, { id: "P", tipo: "Passeio" as const }];
  const parcelas = [
    { id: "p1", status: "recebida" as const },
    { id: "p2", status: "a_receber" as const },
    { id: "p3", status: "cancelada" as const },
    { id: "p4", status: "a_receber" as const },
  ];

  it("sem fatura ativa: todos os itens não aéreos e as parcelas não canceladas", () => {
    expect(pendenteDeFaturar({ itens, parcelas, ativas: [] })).toEqual({ itens: ["H", "P"], parcelas: ["p1", "p2", "p4"] });
  });

  it("com faturas ativas: só o que nenhuma cobre", () => {
    expect(pendenteDeFaturar({ itens, parcelas, ativas: [{ itensIds: ["H"], parcelasIds: ["p1", "p2"] }] })).toEqual({ itens: ["P"], parcelas: ["p4"] });
    expect(pendenteDeFaturar({ itens, parcelas, ativas: [{ itensIds: ["H"], parcelasIds: ["p1", "p2"] }, { itensIds: ["P"], parcelasIds: ["p4"] }] })).toEqual({ itens: [], parcelas: [] });
  });
});

describe("formaDasParcelas (fatura complementar)", () => {
  it("o meio e, com mais de uma parcela, o número delas", () => {
    expect(formaDasParcelas(["pix"])).toBe("Pix");
    expect(formaDasParcelas(["boleto", "boleto"])).toBe("Boleto em 2x");
    expect(formaDasParcelas(["cartao_credito", "cartao_credito", "cartao_credito"])).toBe("Cartão de crédito em 3x");
    expect(formaDasParcelas(["pix", "boleto"])).toBe("Pix + Boleto");
    expect(formaDasParcelas([])).toBe("");
  });
});

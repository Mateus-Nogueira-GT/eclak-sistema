import { describe, expect, it } from "vitest";
import {
  alteracaoNovaForma,
  baixaPagamentoSchema,
  baixaParcelaSchema,
  comissaoRecebidaSchema,
  completarVendaSchema,
  contestacaoSchema,
  dadosDaConferenciaSchema,
  dadosDaFaturaSchema,
  MSG_DADOS_INVALIDOS,
  MSG_DOCUMENTO,
  fechamentoSchema,
  vencimentosEmOrdem,
  formaFornecedorSchema,
  motivoPrevistoSchema,
  motivoSchema,
  novaFormaSchema,
  motivoNegociacaoSchema,
} from "@/domain/venda-entrada";

const HOJE = "2026-11-22";
const CB = "6f1c3a52-8d4e-4b7a-9c21-0e5f7d8a9b10";
const aceite = {
  aceiteEm: "2026-11-20",
  forma: { tipo: "boleto", parcelas: 4 },
};

describe("fechamentoSchema", () => {
  const schema = fechamentoSchema(HOJE);
  const erro = (x: Record<string, unknown>) => {
    const r = schema.safeParse({ ...aceite, ...x });
    return r.success ? null : r.error.issues[0].message;
  };

  it("aceita apenas os dados do aceite e normaliza os textos opcionais", () => {
    expect(schema.parse({ ...aceite, comprovante: "  ", observacao: " Avisar financeiro " })).toEqual({
      ...aceite, comprovante: null, observacao: "Avisar financeiro",
    });
    for (const dadosAntigos of [
      { parcelas: 4 }, { primeiroVencimento: HOJE }, { faturaNome: "Marcos Souza" },
      { faturaDocumento: "52998224725" }, { fornecedorCartaoId: CB },
    ]) expect(erro(dadosAntigos)).toBe("Dados inválidos: recarregue a página e tente de novo");
  });

  it("valida a data do aceite e o parcelamento da forma", () => {
    expect(erro({ aceiteEm: "" })).toBe("Informe a data do aceite");
    expect(erro({ aceiteEm: undefined })).toBe("Informe a data do aceite");
    expect(erro({ aceiteEm: "2026-02-30" })).toBe("Data inválida");
    expect(erro({ aceiteEm: "2026-11-23" })).toBe("Data do aceite no futuro");
    expect(erro({ aceiteEm: HOJE })).toBeNull();
    expect(erro({ forma: { tipo: "pix", parcelas: 2 } })).toBe("Parcelas inválidas");
  });
});

describe("completarVendaSchema", () => {
  const schema = completarVendaSchema(aceite.aceiteEm);
  const parcela = { id: CB, vencimento: HOJE };
  const fatura = {
    parcelas: [parcela],
    faturaNome: " Marcos Souza ",
    faturaDocumento: "529.982.247-25",
  };
  const erro = (dados: Record<string, unknown>) => {
    const r = schema.safeParse({ ...fatura, ...dados });
    return r.success ? null : r.error.issues[0].message;
  };

  it("normaliza CPF, CNPJ, nome da fatura e o fornecedor opcional", () => {
    expect(schema.parse({ ...fatura, fornecedorCartaoId: "" })).toEqual({
      parcelas: [parcela], faturaNome: "Marcos Souza", faturaDocumento: "52998224725", fornecedorCartaoId: undefined,
    });
    expect(schema.parse({ ...fatura, faturaDocumento: "11.222.333/0001-81" }).faturaDocumento).toBe("11222333000181");
    expect(erro({ faturaNome: " " })).toBe("Informe o nome da fatura");
    expect(erro({ faturaDocumento: " 529 982 247 25 " })).toBeNull();
    for (const documento of ["11.222.333/0001-82", "123.456.789-00", "CPF 529.982.247-25", "529.982.247-25x", "529,982,247-25"]) {
      expect(erro({ faturaDocumento: documento })).toBe("CPF ou CNPJ inválido");
    }
  });

  it("aceita lista vazia, até 10 parcelas, vencimentos depois do aceite; a ordem é de vencimentosEmOrdem", () => {
    expect(completarVendaSchema).toBe(dadosDaConferenciaSchema);
    expect(erro({ parcelas: [] })).toBeNull();
    expect(erro({ parcelas: Array(11).fill(parcela) })).not.toBeNull();
    expect(erro({ parcelas: [{ ...parcela, vencimento: "2026-11-19" }] })).toBe("O vencimento não pode ser antes do aceite");
    expect(erro({ parcelas: [{ ...parcela, vencimento: aceite.aceiteEm }] })).toBeNull();
    expect(vencimentosEmOrdem([HOJE, aceite.aceiteEm])).toBe(false);
    expect(vencimentosEmOrdem([aceite.aceiteEm, HOJE])).toBe(true);
  });

  it("delega o conjunto e a ordem das parcelas à action quando o banco é a referência", () => {
    const parcelas = [parcela, { id: "2b7cf38e-ad55-4382-9721-495fc24b03b1", vencimento: aceite.aceiteEm }];
    expect(schema.safeParse({ ...fatura, parcelas }).success).toBe(true);
  });

  it("recusa chaves extras na entrada e nas parcelas", () => {
    expect(erro({ forma: { tipo: "pix", parcelas: 1 } })).toBe("Dados inválidos: recarregue a página e tente de novo");
    expect(erro({ parcelas: [{ ...parcela, meio: "pix" }] })).toBe("Dados inválidos: recarregue a página e tente de novo");
  });
});

describe("nova forma e pedido do cliente", () => {
  it("forma pelos Parâmetros; motivo obrigatório na nova forma e na negociação", () => {
    expect(novaFormaSchema(6).safeParse({ forma: { tipo: "credito", parcelas: 8 }, motivo: "Cliente quer cartão" }).success).toBe(false);
    expect(novaFormaSchema(10).parse({ forma: { tipo: "credito", parcelas: 8 }, motivo: " Cliente quer cartão em 8x " })).toEqual({
      forma: { tipo: "credito", parcelas: 8 },
      motivo: "Cliente quer cartão em 8x",
    });
    for (const dados of [{ forma: { tipo: "pix", parcelas: 1 } }, { forma: { tipo: "pix", parcelas: 1 }, motivo: "curto" }]) {
      const n = novaFormaSchema(10).safeParse(dados);
      expect(n.success ? null : [n.error.issues[0].path, n.error.issues[0].message]).toEqual([["motivo"], "Escreva o motivo da negociação (de 10 a 1.000 caracteres)"]);
    }
    expect(novaFormaSchema(10).safeParse({ forma: { tipo: "pix", parcelas: 1 }, motivo: "Cliente quer Pix", nota: "x" }).success).toBe(false);
    expect(alteracaoNovaForma("Cartão em 8x")).toBe("Nova forma de pagamento acordada com o cliente: Cartão em 8x");
    expect(alteracaoNovaForma(null)).toBe("Nova forma de pagamento acordada com o cliente");
    const p = motivoNegociacaoSchema.safeParse("   ");
    expect(p.success ? null : p.error.issues[0].message).toBe("Escreva o motivo da negociação (de 10 a 1.000 caracteres)");
  });
});

describe("entradas do financeiro da viagem", () => {
  const msg = (r: { success: boolean; error?: { issues: { message: string }[] } }) => (r.success ? null : r.error!.issues[0].message);

  it("baixa de parcela: data até hoje, valor em reais, taxa opcional", () => {
    expect(baixaParcelaSchema(HOJE).parse({ contaBancariaId: CB, recebidaEm: "2026-11-21", valorRecebido: "1.234,56" })).toEqual({
      recebidaEm: "2026-11-21",
      valorRecebido: 123456n,
      taxaEfetiva: null,
      observacao: null,
      contaBancariaId: CB,
      parcial: false,
    });
    expect(baixaParcelaSchema(HOJE).parse({ contaBancariaId: CB, recebidaEm: "2026-11-21", valorRecebido: "10", parcial: true }).parcial).toBe(true);
    expect(baixaParcelaSchema(HOJE).parse({ contaBancariaId: CB, recebidaEm: "2026-11-21", valorRecebido: "10", taxaEfetiva: "1,50" }).taxaEfetiva).toBe(150n);
    expect(baixaParcelaSchema(HOJE).parse({ contaBancariaId: CB, recebidaEm: "2026-11-21", valorRecebido: "10", observacao: "  Tarifa  " }).observacao).toBe("Tarifa");
    expect(baixaParcelaSchema(HOJE).parse({ contaBancariaId: CB, recebidaEm: "2026-11-21", valorRecebido: "10", observacao: "  " }).observacao).toBeNull();
    expect(msg(baixaParcelaSchema(HOJE).safeParse({ contaBancariaId: CB, recebidaEm: "", valorRecebido: "10" }))).toBe("Informe a data");
    expect(msg(baixaParcelaSchema(HOJE).safeParse({ contaBancariaId: CB, recebidaEm: "2026-11-23", valorRecebido: "10" }))).toBe("Data no futuro");
    expect(msg(baixaParcelaSchema(HOJE).safeParse({ contaBancariaId: CB, recebidaEm: "2026-11-21", valorRecebido: "abc" }))).toBe("Valor inválido");
  });

  it("conta bancária obrigatória nas três baixas: 'Escolha a conta bancária'", () => {
    for (const conta of [{}, { contaBancariaId: "" }, { contaBancariaId: "x" }, { contaBancariaId: null }]) {
      expect(msg(baixaParcelaSchema(HOJE).safeParse({ recebidaEm: "2026-11-21", valorRecebido: "10", ...conta }))).toBe("Escolha a conta bancária");
      expect(msg(baixaPagamentoSchema(HOJE).safeParse({ pagoEm: "2026-11-21", valorOriginalPago: "10", ...conta }))).toBe("Escolha a conta bancária");
      expect(msg(comissaoRecebidaSchema(HOJE).safeParse({ recebidaEm: "2026-11-21", valorRecebido: "10", ...conta }))).toBe("Escolha a conta bancária");
    }
    expect(comissaoRecebidaSchema(HOJE).parse({ recebidaEm: "2026-11-21", valorRecebido: "10", contaBancariaId: CB })).toEqual({
      recebidaEm: "2026-11-21",
      valorRecebido: 1000n,
      contaBancariaId: CB,
    });
  });

  it("baixa de pagamento: câmbio efetivo opcional no schema, canônico", () => {
    expect(baixaPagamentoSchema(HOJE).parse({ contaBancariaId: CB, pagoEm: "2026-11-21", valorOriginalPago: "1.000,00", cambioEfetivo: "6,3" })).toEqual({
      pagoEm: "2026-11-21",
      valorOriginalPago: 100000n,
      cambioEfetivo: "6.3000",
      contaBancariaId: CB,
    });
    expect(baixaPagamentoSchema(HOJE).parse({ contaBancariaId: CB, pagoEm: "2026-11-21", valorOriginalPago: "1" }).cambioEfetivo).toBeNull();
    expect(msg(baixaPagamentoSchema(HOJE).safeParse({ contaBancariaId: CB, pagoEm: "2026-11-21", valorOriginalPago: "1", cambioEfetivo: "0" }))).toBe("Câmbio inválido");
  });

  it("forma ao fornecedor", () => {
    expect(formaFornecedorSchema.parse({ tipo: "a_vista" })).toEqual({ tipo: "a_vista" });
    expect(formaFornecedorSchema.parse({ tipo: "parcelado", parcelas: [{ vencimento: "2027-01-10", valor: "100,00" }] })).toEqual({
      tipo: "parcelado",
      parcelas: [{ vencimento: "2027-01-10", valorOriginal: 10000n }],
    });
    expect(msg(formaFornecedorSchema.safeParse({ tipo: "parcelado", parcelas: [] }))).toBe("Informe as parcelas");
    expect(msg(formaFornecedorSchema.safeParse({ tipo: "cartao_corporativo" }))).toBe("Informe a data");
    expect(msg(formaFornecedorSchema.safeParse({ tipo: "cartao_corporativo", vencimento: "2027-01-10" }))).toBe("Escolha o cartão corporativo");
    expect(msg(formaFornecedorSchema.safeParse({ tipo: "cartao_corporativo", vencimento: "2027-01-10", cartaoId: "x" }))).toBe("Escolha o cartão corporativo");
    expect(formaFornecedorSchema.parse({ tipo: "cartao_corporativo", vencimento: "2027-01-10", cartaoId: "6f1b1d1e-1b1a-4c1d-8e1f-1a1b1c1d1e1f" })).toEqual({
      tipo: "cartao_corporativo",
      vencimento: "2027-01-10",
      cartaoId: "6f1b1d1e-1b1a-4c1d-8e1f-1a1b1c1d1e1f",
    });
    expect(msg(formaFornecedorSchema.safeParse({ tipo: "boleto" }))).toBe("Forma inválida");
  });

  it("textos obrigatórios", () => {
    expect(msg(motivoPrevistoSchema.safeParse(" "))).toBe("Escreva o motivo da alteração");
    expect(msg(contestacaoSchema.safeParse(""))).toBe("Escreva a contestação");
    expect(msg(motivoSchema.safeParse(""))).toBe("Escreva o motivo");
    expect(motivoSchema.parse("  Fornecedor faliu ")).toBe("Fornecedor faliu");
  });
});

describe("dadosDaFaturaSchema", () => {
  it("apara o nome e guarda só os dígitos do documento", () => {
    expect(dadosDaFaturaSchema.parse({ faturaNome: " Ana ", faturaDocumento: "529.982.247-25" })).toEqual({
      faturaNome: "Ana",
      faturaDocumento: "52998224725",
    });
  });

  it("documento inválido e chave extra falham com as mensagens do domínio", () => {
    expect(dadosDaFaturaSchema.safeParse({ faturaNome: "Ana", faturaDocumento: "123" }).error?.issues[0].message).toBe(MSG_DOCUMENTO);
    expect(
      dadosDaFaturaSchema.safeParse({ faturaNome: "Ana", faturaDocumento: "52998224725", x: 1 }).error?.issues[0].message,
    ).toBe(MSG_DADOS_INVALIDOS);
  });
});

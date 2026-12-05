import { describe, expect, it } from "vitest";
import { entradaSchema } from "@/domain/estoque-entrada";
import { baixaLancamentoSchema, contaBancariaSchema, lancamentoSchema, loteSchema } from "@/domain/financeiro-entrada";
import { notaFiscalSchema } from "@/domain/notas-fiscais";
import { reembolsoSchema } from "@/domain/reembolsos-entrada";
import { tarefaSchema } from "@/domain/tarefas";
import { baixaParcelaSchema } from "@/domain/venda-entrada";
import { cotacaoSchema, novoOrcamentoSchema, viagemClienteNovoSchema } from "@/domain/viagens-entrada";

// Formulário enviado em branco: cada campo pede o que falta em linguagem de gente ("Escolha a categoria",
// "Informe o valor"), nunca "Identificador inválido" / "Valor inválido" / "Data inválida".

const HOJE = "2026-11-22";
const U1 = "6f1b1d1e-1b1a-4c1d-8e1f-1a1b1c1d1e1f";
const TECNICA = /inválid|identificador/i;

type Issues = { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } };
/** Primeira mensagem de cada campo, como `errosDeCampo` (src/server/acesso.ts) monta para a tela. */
function campos(r: Issues): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of r.error?.issues ?? []) {
    const k = i.path.map(String).join(".");
    if (!(k in out)) out[k] = i.message;
  }
  return out;
}

describe("Novo lançamento em branco (/financeiro/lancamentos)", () => {
  // O que `FormularioLancamento.dados()` envia sem nada preenchido: emissão e competência já vêm de hoje.
  const vazio = {
    lado: "pagar",
    descricao: "",
    fornecedorId: "",
    clienteId: "",
    pessoaTexto: "",
    categoriaId: "",
    centro: "MT",
    competencia: "2026-11",
    emissao: HOJE,
    vencimento: "",
    valor: "",
    forma: "",
    contaBancariaId: "",
    observacao: "",
    cartaoId: "",
    repeticao: { tipo: "unica" },
  };

  it("pede cada campo pelo nome", () => {
    expect(campos(lancamentoSchema.safeParse(vazio))).toEqual({
      descricao: "Informe a descrição",
      categoriaId: "Escolha a categoria",
      vencimento: "Informe o vencimento",
      valor: "Informe o valor",
      forma: "Escolha a forma de pagamento",
    });
  });

  it("emissão, competência, parcelas e repetições em branco", () => {
    const r = campos(lancamentoSchema.safeParse({ ...vazio, emissao: "", competencia: "", repeticao: { tipo: "parcelado", parcelas: NaN } }));
    expect(r).toMatchObject({ emissao: "Informe a data de emissão", competencia: "Informe a competência", "repeticao.parcelas": "Informe o número de parcelas" });
    expect(campos(lancamentoSchema.safeParse({ ...vazio, repeticao: { tipo: "recorrente", frequencia: "mensal", quantidade: NaN } }))).toMatchObject({
      "repeticao.quantidade": "Informe quantas vezes repetir",
    });
  });

  it("preenchido mas ilegível continua inválido", () => {
    const r = campos(lancamentoSchema.safeParse({ ...vazio, categoriaId: U1, descricao: "x", vencimento: "2026-02-30", valor: "abc", forma: "Cheque", competencia: "2026-13" }));
    expect(r).toEqual({ vencimento: "Data inválida", valor: "Valor inválido", forma: "Forma de pagamento inválida", competencia: "Competência inválida" });
  });
});

describe("Nova nota fiscal em branco (/financeiro/notas-fiscais)", () => {
  it("valor em branco pede o valor", () => {
    const r = campos(notaFiscalSchema.safeParse({ numero: "", emitidaEm: "", competencia: "", valor: "", destinatario: "", documento: "", fornecedorId: "", clienteId: "", viagemId: "", observacao: "" }));
    expect(r).toEqual({
      numero: "Informe o número da nota",
      emitidaEm: "Informe a data de emissão",
      competencia: "Informe a competência",
      valor: "Informe o valor",
      destinatario: "Informe o destinatário",
    });
  });
  it("valor ilegível continua inválido", () => {
    expect(campos(notaFiscalSchema.safeParse({ numero: "1", emitidaEm: HOJE, competencia: "2026-11", valor: "1,2,3", destinatario: "A" })).valor).toBe("Valor inválido");
  });
});

describe("Nova viagem em branco (/viagens/novo)", () => {
  it("cliente novo: ida e volta pedem a data pelo nome", () => {
    const r = campos(viagemClienteNovoSchema.safeParse({ cliente: { nome: "", telefone: "", acompanhantes: [] }, destino: "", inicio: "", fim: "", observacoes: "" }));
    expect(r).toEqual({
      "cliente.nome": "Informe o nome do titular",
      "cliente.telefone": "Informe o telefone",
      destino: "Informe o destino",
      inicio: "Informe a data de ida",
      fim: "Informe a data de volta",
    });
  });
  it("cliente do cadastro: as mesmas mensagens; data inexistente continua inválida", () => {
    const base = { clienteId: U1, destino: "Itália", passageiros: [U1] };
    expect(campos(novoOrcamentoSchema.safeParse({ ...base, inicio: "", fim: "" }))).toEqual({ inicio: "Informe a data de ida", fim: "Informe a data de volta" });
    expect(campos(novoOrcamentoSchema.safeParse({ ...base, inicio: "2027-02-30", fim: "2027-03-01" }))).toEqual({ inicio: "Data inválida" });
  });
});

describe("Outros formulários com os mesmos ajudantes", () => {
  it("baixas e lote: conta e valor em branco", () => {
    expect(campos(baixaLancamentoSchema(HOJE).safeParse({ data: HOJE, valorPago: "", contaBancariaId: "" }))).toEqual({
      valorPago: "Informe o valor",
      contaBancariaId: "Escolha a conta bancária",
    });
    expect(campos(loteSchema(HOJE).safeParse({ itens: [{ origem: "manual", id: U1 }], data: HOJE, contaBancariaId: "" }))).toEqual({
      contaBancariaId: "Escolha a conta bancária",
    });
    expect(campos(baixaParcelaSchema(HOJE).safeParse({ recebidaEm: HOJE, valorRecebido: "", contaBancariaId: U1 }))).toEqual({ valorRecebido: "Informe o valor" });
  });

  it("cotação: valor em branco pede o valor; ilegível continua inválido", () => {
    expect(campos(cotacaoSchema.safeParse({ fornecedorId: U1, moeda: "BRL", valor: "" }))).toEqual({ valor: "Informe o valor" });
    expect(campos(cotacaoSchema.safeParse({ fornecedorId: U1, moeda: "BRL", valor: "abc" }))).toEqual({ valor: "Valor inválido" });
  });

  it("conta bancária: saldo inicial em branco", () => {
    expect(campos(contaBancariaSchema.safeParse({ nome: "Banco", banco: "", saldoInicial: "", saldoInicialEm: "" }))).toEqual({
      saldoInicial: "Informe o saldo inicial",
      saldoInicialEm: "Informe a data do saldo inicial",
    });
  });

  it("compra de estoque: valor unitário e forma em branco", () => {
    expect(
      campos(entradaSchema.safeParse({ produtoId: U1, filial: "MT", quantidade: 1, valorUnitario: "", fornecedorId: "", fornecedorTexto: "", vencimento: HOJE, forma: "", cartaoId: "" })),
    ).toEqual({ valorUnitario: "Informe o valor unitário", forma: "Escolha a forma de pagamento" });
  });

  it("reembolso sem viagem escolhida", () => {
    const r = campos(reembolsoSchema.safeParse({ viagemId: "", contaPagarId: "", servico: "Hotel", ocorridoEm: HOJE, ocorrido: "Quarto não estava pronto", valorCobrar: "", valorDevolver: "10,00", formaDevolucao: "pix", prazoCliente: HOJE, previstoFornecedor: "" }));
    expect(r).toEqual({ viagemId: "Escolha a viagem" });
  });

  it("tarefa com prazo em data sem a data", () => {
    expect(campos(tarefaSchema.safeParse({ categoria: "ingressos", item: "Trem", prazo: { tipo: "data", data: "" } }))).toEqual({ "prazo.data": "Informe a data do prazo" });
    expect(campos(tarefaSchema.safeParse({ categoria: "ingressos", item: "Trem", prazo: { tipo: "data", data: "2027-02-30" } }))).toEqual({ "prazo.data": "Data inválida" });
  });

  it("nenhuma mensagem técnica com tudo em branco", () => {
    const todas = [
      lancamentoSchema.safeParse({ lado: "pagar", descricao: "", categoriaId: "", centro: "MT", competencia: "", emissao: "", vencimento: "", valor: "", forma: "", repeticao: { tipo: "unica" } }),
      notaFiscalSchema.safeParse({ numero: "", emitidaEm: "", competencia: "", valor: "", destinatario: "" }),
      viagemClienteNovoSchema.safeParse({ cliente: { nome: "", telefone: "" }, destino: "", inicio: "", fim: "" }),
      baixaLancamentoSchema(HOJE).safeParse({ data: "", valorPago: "", contaBancariaId: "" }),
      entradaSchema.safeParse({ produtoId: U1, filial: "MT", quantidade: 1, valorUnitario: "", vencimento: "", forma: "" }),
    ].flatMap((r) => Object.values(campos(r)));
    expect(todas.length).toBeGreaterThan(10);
    expect(todas.filter((m) => TECNICA.test(m))).toEqual([]);
  });
});

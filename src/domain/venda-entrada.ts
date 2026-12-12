import { z } from "zod";
import { formaSchema } from "./aprovacoes";
import { hojeEmCuiaba } from "./clientes";
import { lerCambio } from "./cambio";
import { dataReal } from "./clientes-entrada";
import { lerReais } from "./dinheiro";
import { COMISSAO_TIPOS, documentoValido } from "./venda";

// Entradas das actions da venda (Zod). Datas ISO "AAAA-MM-DD".

export const MSG_JA_VENDIDA = "Esta viagem já foi vendida";
export const MSG_VIAGEM_VENDIDA =
  "Viagem vendida: ajustes de valor vão em Contas a pagar";
export const MSG_MUDOU_DEPOIS_DA_APROVACAO =
  "O orçamento mudou depois da aprovação. Envie a nova versão para o Diretor.";
export const MSG_FORMA_DIFERENTE =
  "A forma acordada é diferente da aprovada. Envie a nova forma para o Diretor.";
export const MSG_FORMA_IGUAL = "A nova forma é igual à aprovada";
export const MSG_NAO_APROVADO = "Orçamento ainda não aprovado pelo Diretor";
export const MSG_AGUARDANDO_DIRETOR =
  "Orçamento aguardando aprovação do Diretor";
export const MSG_PARCELAS = "Número de parcelas inválido";
export const MSG_CARTAO_SEM_FORNECEDOR =
  "Venda no cartão do fornecedor precisa de pelo menos uma cotação com fornecedor cadastrado. Ajuste as cotações antes de fechar.";
export const MSG_ACEITE = "Informe a data do aceite";
export const MSG_VENCIMENTO = "Informe o vencimento";
export const MSG_FATURA_NOME = "Informe o nome da fatura";
export const MSG_DOCUMENTO = "CPF ou CNPJ inválido";
export const MSG_MOTIVO_NEGOCIACAO = "Escreva o motivo da negociação (de 10 a 1.000 caracteres)";
export const MSG_VENCIMENTO_ANTES_DO_ACEITE =
  "O vencimento não pode ser antes do aceite";
export const MSG_ORDEM_VENCIMENTOS = "Os vencimentos têm de seguir a ordem das parcelas";
export const MSG_PARCELAS_MUDARAM = "As parcelas mudaram: recarregue a página";
export const MSG_ACEITE_FUTURO = "Data do aceite no futuro";
export const MSG_FORNECEDOR_CARTAO = "Escolha o fornecedor que recebeu no cartão";
export const ALTERACAO_NOVA_FORMA =
  "Nova forma de pagamento acordada com o cliente";

export const texto = (max: number) =>
  z
    .string({ error: "Texto inválido" })
    .trim()
    .max(max, "Texto muito longo")
    .nullish()
    .transform((v) => (v ? v : null));

export const obrigatorio = (msg: string, max: number) =>
  z.string({ error: msg }).trim().min(1, msg).max(max, "Texto muito longo");

export const data = (msg: string) =>
  z.string({ error: msg }).trim().min(1, { message: msg, abort: true }).refine(dataReal, "Data inválida");

/** Vazio para o usuário: ausente, nulo, texto em branco ou número que não deu para ler (NaN). */
const vazio = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || Number.isNaN(v);

/**
 * Mensagem de erro de tipo/opção para o Zod: `seVazio` quando o campo veio vazio (select sem escolha, campo em
 * branco), `seInvalido` quando veio preenchido com algo fora do esperado.
 */
export const vazioOu = (seVazio: string, seInvalido: string) => (i: { input?: unknown }) => (vazio(i.input) ? seVazio : seInvalido);

/** Id escolhido num select (categoria, viagem, produto…): vazio pede a escolha com `msg`. */
export const escolha = (msg: string) => z.string({ error: msg }).uuid(msg);

export const MSG_DADOS_INVALIDOS = "Dados inválidos: recarregue a página e tente de novo";

/** Chave desconhecida vem de formulário desatualizado: mensagem em pt-BR no lugar da padrão do Zod. */
const chaveDesconhecida = {
  error: (i: { code: string }) => (i.code === "unrecognized_keys" ? MSG_DADOS_INVALIDOS : undefined),
};

/** A forma e o parcelamento precisam coincidir com a versão aprovada. O aceite pertence ao calendário de Cuiabá. */
export function fechamentoSchema(hoje: string = hojeEmCuiaba()) {
  return z.strictObject({
    aceiteEm: data(MSG_ACEITE).refine((v) => v <= hoje, MSG_ACEITE_FUTURO),
    forma: formaSchema(10),
    comprovante: texto(4000),
    observacao: texto(4000),
  }, chaveDesconhecida);
}

export const faturaNomeSchema = obrigatorio(MSG_FATURA_NOME, 200);

/** Aceita pontuação de CPF/CNPJ e espaços. Grava só os dígitos. */
export const faturaDocumentoSchema = z
  .string({ error: MSG_DOCUMENTO })
  .refine((v) => /^[\d.\-/\s]*$/.test(v), MSG_DOCUMENTO)
  .transform((v) => v.replace(/[.\-/\s]/g, ""))
  .refine(documentoValido, MSG_DOCUMENTO);

/** Nome e documento da fatura (correção depois da emissão e a conferência usam o mesmo par). */
export const dadosDaFaturaSchema = z.strictObject({ faturaNome: faturaNomeSchema, faturaDocumento: faturaDocumentoSchema }, chaveDesconhecida);
export type DadosDaFaturaEntrada = z.input<typeof dadosDaFaturaSchema>;

/** A action verifica o conjunto e a ordem das parcelas contra o banco sob a trava. */
export function dadosDaConferenciaSchema(aceiteEm: string) {
  const parcela = z.strictObject({
    id: z.uuid(MSG_PARCELAS_MUDARAM).transform((id) => id.toLowerCase()),
    vencimento: data(MSG_VENCIMENTO).refine((v) => v >= aceiteEm, MSG_VENCIMENTO_ANTES_DO_ACEITE),
  }, chaveDesconhecida);
  return z.strictObject({
    parcelas: z.array(parcela).max(10, MSG_PARCELAS_MUDARAM),
    faturaNome: faturaNomeSchema,
    faturaDocumento: faturaDocumentoSchema,
    fornecedorCartaoId: z.preprocess(
      (v) => (v === "" || v === null ? undefined : v),
      z.uuid(MSG_FORNECEDOR_CARTAO).transform((id) => id.toLowerCase()).optional(),
    ),
  }, chaveDesconhecida);
}

/**
 * Mesmo schema da action de conferência (fonte única). Aceita lista vazia: sem parcela aberta
 * não há vencimento a conferir. Conjunto e ordem das parcelas são conferidos contra o banco
 * (`vencimentosEmOrdem` só entre as abertas).
 */
export const completarVendaSchema = dadosDaConferenciaSchema;

export function vencimentosEmOrdem(vencimentos: readonly string[]): boolean {
  return vencimentos.every((vencimento, indice) => indice === 0 || vencimento >= vencimentos[indice - 1]);
}

/** Motivo da negociação com o cliente (registrar negociação, envio da negociação e nova forma): de 10 a 1.000 caracteres. */
export const motivoNegociacaoSchema = z
  .string({ error: MSG_MOTIVO_NEGOCIACAO })
  .trim()
  .min(10, MSG_MOTIVO_NEGOCIACAO)
  .max(1000, MSG_MOTIVO_NEGOCIACAO);

// Negociação depois da venda (etapa 4, spec §6.4 e §6.7).

/** R9: destino e datas da vendida não mudam (nem com negociação aberta). */
export const MSG_DATAS_DEPOIS_DA_VENDA =
  "Depois da venda, a negociação muda itens, fornecedores, preço, forma de pagamento e passageiros. Datas e destino não mudam por aqui.";
/** Editar ou desistir com a negociação no Diretor (a edição fica travada até ele decidir). */
export const MSG_NEGOCIACAO_ENVIADA = "Negociação enviada ao Diretor. Aguarde a decisão.";
/** R12. */
export const MSG_DESISTIR_ENVIADA = "A negociação está com o Diretor. Peça para ele devolver antes de desistir.";
/** Desistir ou definir os passageiros sem negociação em andamento. */
export const MSG_SEM_NEGOCIACAO = "Não há negociação aberta nesta viagem";

/** R6: "Já há uma negociação em andamento nesta viagem, aberta por <nome> em dd/mm." (`dia` em AAAA-MM-DD). */
export function msgNegociacaoEmAndamento(nome: string, dia: string): string {
  return `Já há uma negociação em andamento nesta viagem, aberta por ${nome} em ${dia.slice(8, 10)}/${dia.slice(5, 7)}.`;
}

/** C8: a conciliação espera a negociação em andamento (aberta ou enviada ao Diretor) terminar. */
export const MSG_NEGOCIACAO_EM_ANDAMENTO = "Há uma negociação em andamento nesta viagem";
/** C8: a conciliação espera o financeiro conferir a negociação pós-venda aplicada. */
export const MSG_NEGOCIACAO_A_CONFERIR = "Há uma negociação a conferir nesta viagem";
/** Conferência da negociação com a venda ainda a completar: os vencimentos são conferidos lá (§6.9). */
export const MSG_VENCIMENTOS_NA_VENDA_A_COMPLETAR = "Venda a completar: confira os vencimentos em Venda a completar";
export const MSG_NOTA_CONFERENCIA = "A nota tem no máximo 500 caracteres";
export const MSG_NEGOCIACAO_NAO_ENCONTRADA = "Negociação não encontrada";
export const MSG_NEGOCIACAO_CONFERIDA = "Esta negociação já foi conferida";

/** Nota opcional da conferência da negociação (até 500 caracteres; vazia = nula). */
export const notaConferenciaSchema = z
  .string({ error: MSG_NOTA_CONFERENCIA })
  .trim()
  .max(500, MSG_NOTA_CONFERENCIA)
  .nullish()
  .transform((v) => (v ? v : null));

/** Nova forma acordada com o cliente (negociação só de forma): forma pelos Parâmetros da versão aprovada e o motivo. */
export function novaFormaSchema(parcelamentoMaximo: number) {
  return z.strictObject({
    forma: formaSchema(parcelamentoMaximo),
    motivo: motivoNegociacaoSchema,
  });
}

/** "Nova forma de pagamento acordada com o cliente: <motivo>" (sem motivo, só a frase). */
export function alteracaoNovaForma(nota: string | null): string {
  return nota ? `${ALTERACAO_NOVA_FORMA}: ${nota}` : ALTERACAO_NOVA_FORMA;
}

// ---------------------------------------------------------------------------
// Financeiro da viagem vendida (baixas, contas a pagar, comissões, conciliação)
// ---------------------------------------------------------------------------

export const MSG_NAO_VENDIDA = "A viagem ainda não foi vendida";
export const MSG_CONCILIADA = "Viagem conciliada: desfaça a conciliação para alterar";
export const MSG_NAO_CONCILIADA = "A viagem não está conciliada";
export const MSG_JA_BAIXADO_NA_CONTA = "Já há pagamento baixado nesta conta";
export const MSG_CAMBIO_EFETIVO = "Informe o câmbio efetivo";
export const MSG_EM_ABERTO = "Ainda há valores em aberto";
export const MSG_DATA = "Informe a data";
export const MSG_DATA_FUTURA = "Data no futuro";
export const MSG_MOTIVO_PREVISTO = "Escreva o motivo da alteração";
export const MSG_CONTESTACAO = "Escreva a contestação";
export const MSG_MOTIVO = "Escreva o motivo";
export const MSG_PARCELA_RECEBIDA = "Parcela já recebida";
export const MSG_PARCELA_CANCELADA = "Parcela cancelada";
export const MSG_DIFERENCA_RECEBIDA = "Explique a diferença do valor recebido";
export const MSG_PARCIAL_MAIOR = "O recebimento parcial precisa ser menor que o valor da parcela";
export const MSG_PARCELA_EM_ABERTO = "Esta parcela não foi baixada";
export const MSG_PAGAMENTO_PAGO = "Pagamento já baixado";
export const MSG_PAGAMENTO_EM_ABERTO = "Este pagamento não foi baixado";
export const MSG_COMISSAO_REGISTRADA = "Comissão já registrada";
export const MSG_COMISSAO_CANCELADA = "Comissão cancelada";
export const MSG_COMISSAO_EM_ABERTO = "Esta comissão não foi registrada";
export const MSG_SEM_FORNECEDOR = "Conta sem fornecedor: a comissão só pode ser descontada";
export const MSG_CONTA_BANCARIA = "Escolha a conta bancária";
export const MSG_USE_REPASSE = "Use o repasse do fornecedor para esta parcela";
export const MSG_PAGO_PELO_REPASSE = "Pagamento quitado pelo repasse: desfaça o repasse";
export const MSG_PAGO_NO_CARTAO = "Pago pelo cliente no cartão do fornecedor: use o repasse";
export const MSG_REPASSE_MAIOR = "O repasse é maior que o esperado: atualize o previsto das contas do fornecedor na viagem";
export const MSG_REPASSE_ESTRANGEIRA = "Dê baixa no pagamento em moeda estrangeira na viagem antes do repasse";
export const MSG_NAO_CARTAO_FORNECEDOR = "Esta parcela não é de cartão direto no fornecedor";
export const MSG_DESFACA_REPASSE = "Desfaça o repasse para trocar o fornecedor";
export const MSG_ESCOLHA_FORNECEDOR_ANTES = "Escolha o fornecedor que recebeu no cartão antes de dar baixa";
export const MSG_CARTAO_CORPORATIVO = "Escolha o cartão corporativo";
export const MSG_FATURA_CARTAO_PAGA = "A fatura do cartão deste período já foi paga";
export const MSG_DESFACA_FATURA_CARTAO = "Desfaça a baixa da fatura do cartão antes";
/** Compra no cartão corporativo (lançamento ou pagamento numa fatura): sem baixa direta, só pela fatura. */
export const MSG_COMPRA_NO_CARTAO = "Compra no cartão corporativo: dê baixa na fatura do cartão";
export const MSG_FORNECEDOR_JA_PAGO = "Este fornecedor já tem pagamento feito pela ECLAK: desfaça a baixa antes";
/** Conta do fornecedor que recebeu no cartão direto: quitada pelo repasse, nunca pela fatura do cartão corporativo. */
export const MSG_NAO_USE_CARTAO_CORPORATIVO = "Pago pelo cliente no cartão do fornecedor: não use o cartão corporativo";
/** Fornecedor com pagamento numa fatura do cartão corporativo (em aberto ou paga): não pode ser o do cartão direto. */
export const MSG_FORNECEDOR_NO_CARTAO_CORPORATIVO = "Este fornecedor tem pagamento no cartão corporativo: troque a forma de pagamento antes";

/** Conta bancária da baixa: obrigatória (ativa: conferido no núcleo, na transação). Select vazio chega como "". */
export const contaBancariaId = z.string({ error: MSG_CONTA_BANCARIA }).uuid(MSG_CONTA_BANCARIA);

const MAX_CENTAVOS = 999_999_999_999n;

/** Dinheiro em formato brasileiro ("1.000,00") → centavos; `null` se vazio, ou a mensagem do erro. */
function lerValor(v: string | null | undefined): bigint | null | string {
  if (!v || !v.trim()) return null;
  let c: bigint;
  try {
    c = lerReais(v);
  } catch {
    return MSG_VALOR_INVALIDO;
  }
  return c > MAX_CENTAVOS ? "Valor muito alto" : c;
}

export const MSG_VALOR = "Informe o valor";
export const MSG_VALOR_INVALIDO = "Valor inválido";

/** Dinheiro em formato brasileiro. Obrigatório e vazio: `msgVazio` ("Informe o valor"); ilegível: "Valor inválido". */
export function reais(opcional: true): z.ZodType<bigint | null, string | null | undefined>;
export function reais(opcional: false, msgVazio?: string): z.ZodType<bigint, string | null | undefined>;
export function reais(opcional: boolean, msgVazio: string = MSG_VALOR): z.ZodType<bigint | null, string | null | undefined> {
  return z
    .string({ error: MSG_VALOR_INVALIDO })
    .nullish()
    .transform((v, ctx) => {
      const c = lerValor(v);
      if (typeof c === "string" || (c === null && !opcional)) {
        ctx.addIssue({ code: "custom", message: typeof c === "string" ? c : msgVazio });
        return z.NEVER;
      }
      return c;
    });
}

/** Valor em reais obrigatório ("1.000,00" → centavos). */
export const valorReaisSchema = reais(false);

/** Data de baixa: obrigatória, real e não depois de `hoje` (Cuiabá). */
const dataBaixa = (hoje: string) => data(MSG_DATA).refine((v) => v <= hoje, MSG_DATA_FUTURA);

export function baixaParcelaSchema(hoje: string = hojeEmCuiaba()) {
  return z.strictObject({
    recebidaEm: dataBaixa(hoje),
    valorRecebido: reais(false),
    /** Taxa cobrada de fato (maquininha, boleto); vazia = a prevista. */
    taxaEfetiva: reais(true),
    /** Obrigatória (no núcleo) quando o valor recebido é diferente do valor da parcela, salvo no recebimento parcial. */
    observacao: texto(2000),
    contaBancariaId,
    /**
     * Recebimento parcial (revisão 11/12/2026): o valor menor quita só a parte paga, e o saldo vira uma parcela nova,
     * a receber. Sem a marca, o valor diferente é "diferença" (desconto ou tarifa) e quita a parcela.
     */
    parcial: z.boolean({ error: "Valor inválido" }).optional().default(false),
  });
}

export function baixaPagamentoSchema(hoje: string = hojeEmCuiaba()) {
  return z.strictObject({
    pagoEm: dataBaixa(hoje),
    /** Na moeda da conta. */
    valorOriginalPago: reais(false),
    /** Obrigatório (na action) se a moeda não é BRL; "6,2000" → "6.2000". */
    cambioEfetivo: z
      .string({ error: "Câmbio inválido" })
      .nullish()
      .transform((v, ctx) => {
        if (!v || !v.trim()) return null;
        try {
          return lerCambio(v);
        } catch {
          ctx.addIssue({ code: "custom", message: "Câmbio inválido" });
          return z.NEVER;
        }
      }),
    contaBancariaId,
  });
}

export function comissaoRecebidaSchema(hoje: string = hojeEmCuiaba()) {
  return z.strictObject({ recebidaEm: dataBaixa(hoje), valorRecebido: reais(false), contaBancariaId });
}

export type BaixaParcelaValidada = z.output<ReturnType<typeof baixaParcelaSchema>>;
export type BaixaPagamentoValidada = z.output<ReturnType<typeof baixaPagamentoSchema>>;
export type ComissaoRecebidaValidada = z.output<ReturnType<typeof comissaoRecebidaSchema>>;

/** Forma de pagamento ao fornecedor. Parcelas na moeda da conta, somando o previsto (conferido na action). */
export const formaFornecedorSchema = z.discriminatedUnion(
  "tipo",
  [
    z.strictObject({ tipo: z.literal("a_vista"), vencimento: data(MSG_DATA).optional() }),
    z.strictObject({
      tipo: z.literal("parcelado"),
      parcelas: z
        .array(z.strictObject({ vencimento: data(MSG_DATA), valor: reais(false) }), { error: "Informe as parcelas" })
        .min(1, "Informe as parcelas")
        .max(24, "Parcelas demais")
        .transform((ps) => ps.map((p) => ({ vencimento: p.vencimento, valorOriginal: p.valor }))),
    }),
    /** `vencimento` = data da compra no cartão; a fatura sai do ciclo do cartão (`cicloDoCartao`). */
    z.strictObject({
      tipo: z.literal("cartao_corporativo"),
      vencimento: data(MSG_DATA),
      cartaoId: z.string({ error: MSG_CARTAO_CORPORATIVO }).uuid(MSG_CARTAO_CORPORATIVO),
    }),
  ],
  { error: "Forma inválida" },
);

export const comissaoTipoSchema = z.strictObject({
  tipo: z.enum(COMISSAO_TIPOS, { error: "Tipo de comissão inválido" }),
  previstaPara: data(MSG_DATA).nullish().transform((v) => v ?? null),
});

export const motivoPrevistoSchema = obrigatorio(MSG_MOTIVO_PREVISTO, 2000);
export const contestacaoSchema = obrigatorio(MSG_CONTESTACAO, 4000);
export const motivoSchema = obrigatorio(MSG_MOTIVO, 2000);

/** "O valor previsto não pode ser menor que o já pago (R$ 7.520,00)". */
export const msgPrevistoAbaixoDoPago = (pago: string) => `O valor previsto não pode ser menor que o já pago (${pago})`;

/** "Ainda há valores em aberto: a, b, c e mais N" (até 3 nomes). */
export function msgEmAberto(itens: string[]): string {
  const nomes = itens.slice(0, 3).join(", ");
  const resto = itens.length - 3;
  return `${MSG_EM_ABERTO}: ${nomes}${resto > 0 ? ` e mais ${resto}` : ""}`;
}

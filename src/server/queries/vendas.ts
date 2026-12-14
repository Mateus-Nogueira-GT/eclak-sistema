import "server-only";
import { and, asc, eq, getTableColumns, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { rotuloForma, type ResultadoVersao, type Snapshot } from "@/domain/aprovacoes";
import type { Moeda } from "@/domain/cambio";
import { hojeEmCuiaba } from "@/domain/clientes";
import { centroDaFilial, type Centro } from "@/domain/financeiro";
import { PERFIS_FINANCEIRO, PERFIS_VENDA, veCamadaEstrategica } from "@/domain/perfis";
import type { FormaPagamento } from "@/domain/precificacao";
import {
  ajusteDosReembolsos,
  contasDoSnapshot,
  formatarDocumento,
  margemReal,
  planejadaDaVersao,
  ponteDaMargem,
  ROTULO_MEIO,
  ROTULO_STATUS_VIAGEM,
  statusDaViagem,
  statusOperacionalDaViagem,
  type StatusViagemOperacional,
  taxaRoteiroDoSnapshot,
  type AjustesMargem,
  type ComissaoTipo,
  type FormaPagamentoFornecedorTipo,
  type LinhaPonte,
  type MargemPlanejada,
  type MargemReal,
  type MeioRecebimento,
  type StatusComissao,
  type StatusConta,
  type StatusPagamento,
  type StatusParcela,
  type StatusViagem,
} from "@/domain/venda";
import { normalizarRegras } from "@/domain/regras";
import { formatarCodigoViagem } from "@/domain/viagens";
import { ehUuid } from "@/server/acesso";
import { exigirPerfil } from "@/server/auth";
import { db, type Transacao } from "@/server/db/client";
import {
  caixasExperiencia,
  cartoesCorporativos,
  clientes,
  comissoes,
  contasPagar,
  faturasCartao,
  fornecedores,
  itensViagem,
  lancamentos,
  lancamentosFinanceiros,
  pagamentosFornecedor,
  pessoas,
  parcelasReceber,
  reembolsos,
  regrasVersoes,
  usuarios,
  vendas,
  versoesPrecificacao,
  viagens,
} from "@/server/db/schema";
import { aFaturarDasVendas } from "@/server/financeiro/faturas";
import { regrasDaVersao } from "@/server/queries/regras";

/** Estado da proposta na tela de Propostas (o aceite do cliente). */
export type EstadoProposta = "aguardando" | "vendida" | "ajustes";

/** Só dados operacionais (o que o cliente viu): nada de custo, imposto ou margem. */
export type PropostaLista = {
  /** Id da viagem. */
  id: string;
  codigo: string;
  numeroVersao: number;
  cliente: string;
  /** Destino, período e passageiros da versão aprovada (a proposta). */
  destino: string;
  inicio: string;
  fim: string;
  passageiros: string[];
  consultor: string;
  /** Preço ao cliente (pacote + taxa de serviço), centavos como texto. */
  precoCliente: string;
  /** "Boleto em 4x". */
  forma: string;
  aprovadoEm: Date | null;
  aprovadoPor: string | null;
  vendidaEm: Date | null;
  notaCliente: string | null;
  /** Forma aprovada (estrutura), para o seletor da forma acordada. */
  formaAprovada: FormaPagamento;
} & (
  | { estado: "vendida"; conferencia: { conferidaEm: Date | null } }
  | { estado: "aguardando" | "ajustes" }
);

const DIAS_VENDIDAS = 30;
const decisor = alias(usuarios, "decisor");

// Versões antigas podem ter chaves extras no JSON gravado.
function formaDaProposta({ tipo, parcelas, antecipado }: FormaPagamento): FormaPagamento {
  return { tipo, parcelas, ...(typeof antecipado === "boolean" ? { antecipado } : {}) };
}

/**
 * Propostas: viagens `aprovado` (aguardando a resposta do cliente), `vendida` nos últimos 30 dias e
 * `em_edicao` com pedido de ajustes do cliente. Os perfis de `PERFIS_VENDA` (os cinco). Mais recentes primeiro.
 */
export async function listarPropostas(): Promise<PropostaLista[]> {
  await exigirPerfil(...PERFIS_VENDA);
  const desde = new Date(Date.now() - DIAS_VENDIDAS * 86_400_000);
  const snap = versoesPrecificacao.snapshot;
  const linhas = await db
    .select({
      id: viagens.id,
      seq: viagens.seq,
      status: viagens.status,
      vendidaEm: viagens.vendidaEm,
      notaCliente: viagens.notaCliente,
      numeroVersao: versoesPrecificacao.numero,
      preco: versoesPrecificacao.preco,
      dias: versoesPrecificacao.dias,
      forma: versoesPrecificacao.forma,
      conferidaEm: vendas.conferidaEm,
      aprovadoEm: versoesPrecificacao.decididoEm,
      // Só os campos usados do snapshot e do resultado (nunca custo, imposto ou margem).
      destino: sql<string>`${snap}->>'destino'`,
      inicio: sql<string>`${snap}->>'inicio'`,
      fim: sql<string>`${snap}->>'fim'`,
      passageiros: sql<string[]>`(select coalesce(jsonb_agg(p.e->>'nome' order by p.n), '[]'::jsonb)
        from jsonb_array_elements(${snap}->'passageiros') with ordinality as p(e, n))`,
      precoCliente: sql<string | null>`${versoesPrecificacao.resultado}->>'precoCliente'`,
      regrasVersaoId: versoesPrecificacao.regrasVersaoId,
      clienteCodigo: clientes.codigo,
      cliente: clientes.grupo,
      consultor: usuarios.nome,
      decisor: decisor.nome,
    })
    .from(viagens)
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .innerJoin(usuarios, eq(usuarios.id, viagens.consultorId))
    .innerJoin(versoesPrecificacao, eq(versoesPrecificacao.id, viagens.versaoAprovadaId))
    .leftJoin(vendas, eq(vendas.viagemId, viagens.id))
    .leftJoin(decisor, eq(decisor.id, versoesPrecificacao.decididoPor))
    .where(
      and(
        isNull(viagens.excluidoEm),
        or(
          eq(viagens.status, "aprovado"),
          and(eq(viagens.status, "vendida"), gte(viagens.vendidaEm, desde)),
          and(eq(viagens.status, "em_edicao"), isNotNull(viagens.notaCliente)),
        ),
      ),
    );

  // Versões antigas, sem o preço ao cliente gravado, recalculam com as regras da versão.
  const semPreco = [...new Set(linhas.filter((l) => l.precoCliente === null).map((l) => l.regrasVersaoId))];
  const taxaPorRegras = new Map<string, bigint>();
  for (const id of semPreco) taxaPorRegras.set(id, BigInt((await regrasDaVersao(id)).taxaServicoPorDia));

  const lista = linhas.map(
    (l): PropostaLista => ({
      id: l.id,
      codigo: formatarCodigoViagem(l.clienteCodigo, l.seq),
      numeroVersao: l.numeroVersao,
      cliente: l.cliente,
      destino: l.destino,
      inicio: l.inicio,
      fim: l.fim,
      passageiros: l.passageiros,
      consultor: l.consultor,
      precoCliente: l.precoCliente ?? (l.preco + BigInt(l.dias) * taxaPorRegras.get(l.regrasVersaoId)!).toString(),
      forma: rotuloForma(l.forma as FormaPagamento),
      aprovadoEm: l.aprovadoEm,
      aprovadoPor: l.decisor ?? null,
      vendidaEm: l.vendidaEm,
      notaCliente: l.notaCliente,
      formaAprovada: formaDaProposta(l.forma as FormaPagamento),
      ...(l.status === "vendida"
        ? { estado: "vendida", conferencia: { conferidaEm: l.conferidaEm } } as const
        : { estado: l.status === "aprovado" ? "aguardando" : "ajustes" } as const),
    }),
  );
  const t = (x: PropostaLista) => (x.vendidaEm ?? x.aprovadoEm)?.getTime() ?? 0;
  return lista.sort((a, b) => t(b) - t(a));
}

// ---------------------------------------------------------------------------
// Viagem vendida (Entradas, Saídas, Conciliação)
// ---------------------------------------------------------------------------

export type VendaOperacional = {
  id: string;
  codigo: string;
  cliente: string;
  destino: string;
  inicio: string;
  fim: string;
  passageiros: string[];
  consultor: string;
  status: StatusViagemOperacional;
  rotuloStatus: string;
  filial: Centro;
  venda: {
    aceiteEm: string;
    registradaPor: string;
    registradaEm: Date;
    forma: string;
    precoProposta: bigint;
    comprovante: string | null;
    observacao: string | null;
    conferidaEm: Date | null;
  };
  somenteLeitura: boolean;
};

const registrador = alias(usuarios, "registrador");
const conferente = alias(usuarios, "conferente");

/** Dados da proposta e do aceite destinados à operação. */
export async function obterVendaOperacional(viagemId: string): Promise<VendaOperacional | null> {
  await exigirPerfil(...PERFIS_VENDA);
  if (!ehUuid(viagemId)) return null;
  const [l] = await db
    .select({
      id: viagens.id,
      seq: viagens.seq,
      filial: viagens.filial,
      destino: viagens.destino,
      inicio: viagens.inicio,
      fim: viagens.fim,
      conciliadaEm: viagens.conciliadaEm,
      clienteCodigo: clientes.codigo,
      cliente: clientes.grupo,
      consultor: usuarios.nome,
      passageiros: sql<string[]>`(select coalesce(jsonb_agg(p.e->>'nome' order by p.n), '[]'::jsonb)
        from jsonb_array_elements(${versoesPrecificacao.snapshot}->'passageiros') with ordinality as p(e, n))`,
      aceiteEm: vendas.aceiteEm,
      registradaEm: vendas.criadoEm,
      registradaPor: registrador.nome,
      forma: vendas.forma,
      precoProposta: vendas.total,
      comprovante: vendas.comprovante,
      observacao: vendas.observacao,
      conferidaEm: vendas.conferidaEm,
    })
    .from(viagens)
    .innerJoin(vendas, eq(vendas.viagemId, viagens.id))
    .innerJoin(versoesPrecificacao, eq(versoesPrecificacao.id, vendas.versaoId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .innerJoin(usuarios, eq(usuarios.id, viagens.consultorId))
    .innerJoin(registrador, eq(registrador.id, vendas.criadoPor))
    .where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm), eq(viagens.status, "vendida")))
    .limit(1);
  if (!l) return null;
  const status = statusOperacionalDaViagem({
    status: "vendida", inicio: l.inicio, fim: l.fim, conciliadaEm: l.conciliadaEm?.toISOString() ?? null, hoje: hojeEmCuiaba(),
  });
  return {
    id: l.id, codigo: formatarCodigoViagem(l.clienteCodigo, l.seq), cliente: l.cliente,
    destino: l.destino, inicio: l.inicio, fim: l.fim, passageiros: l.passageiros, consultor: l.consultor,
    status, rotuloStatus: ROTULO_STATUS_VIAGEM[status], filial: centroDaFilial(l.filial),
    venda: {
      aceiteEm: l.aceiteEm, registradaEm: l.registradaEm, registradaPor: l.registradaPor,
      forma: rotuloForma(l.forma as FormaPagamento), precoProposta: l.precoProposta,
      comprovante: l.comprovante, observacao: l.observacao, conferidaEm: l.conferidaEm,
    },
    somenteLeitura: l.conciliadaEm !== null,
  };
}

export type ParcelaVendida = {
  id: string;
  numero: number;
  totalParcelas: number;
  vencimento: string;
  valor: bigint;
  meio: MeioRecebimento;
  rotuloMeio: string;
  status: StatusParcela;
  recebidaEm: string | null;
  valorRecebido: bigint | null;
  observacao: string | null;
  /** Só na camada estratégica (taxas financeiras). */
  taxaPrevista?: bigint;
  taxaEfetiva?: bigint | null;
};

export type PagamentoVendido = {
  id: string;
  numero: number;
  vencimento: string;
  valorOriginal: bigint;
  valorBrlPrevisto: bigint;
  status: StatusPagamento;
  pagoEm: string | null;
  valorOriginalPago: bigint | null;
  cambioEfetivo: string | null;
  valorBrlPago: bigint | null;
  /** Quitado pelo repasse do cartão direto no fornecedor (desfaz-se pelo repasse). */
  peloRepasse: boolean;
  /** Cartão corporativo da compra (forma "cartão corporativo"). */
  cartaoId: string | null;
  /** Fatura do cartão corporativo em que a compra está: sem baixa direta, sai (e volta) pela fatura. */
  fatura: { id: string; cartao: string; fechamento: string } | null;
};

export type ComissaoVendida = {
  id: string;
  contaId: string;
  /** Fornecedor ou, sem ele, o serviço da conta. */
  fornecedor: string;
  aereo: boolean;
  baseBrl: bigint;
  pct: string;
  valorPrevisto: bigint;
  previstaPara: string;
  status: StatusComissao;
  recebidaEm: string | null;
  valorRecebido: bigint | null;
  motivo: string | null;
  /** Ainda `prevista`. */
  pendente: boolean;
};

export type ContaVendida = {
  id: string;
  itemId: string;
  descricao: string;
  fornecedorId: string | null;
  fornecedor: string | null;
  aereo: boolean;
  moeda: Moeda;
  valorOriginal: bigint;
  cambioAplicado: string | null;
  previstoVendaBrl: bigint;
  previstoBrl: bigint;
  comissaoPct: string;
  comissaoTipo: ComissaoTipo;
  /** Tipo como vendido. */
  comissaoTipoVenda: ComissaoTipo;
  descontoAVistaPct: string | null;
  forma: FormaPagamentoFornecedorTipo | null;
  status: StatusConta;
  contestacao: string | null;
  contestadaEm: Date | null;
  motivoPrevisto: string | null;
  /** Previsto atual diferente do previsto na venda. */
  divergente: boolean;
  contestada: boolean;
  pagamentos: PagamentoVendido[];
  comissao: ComissaoVendida | null;
  /** Retirada numa negociação depois da venda (spec §6.5.3): o número da versão; `null` se a conta é vigente. */
  retirada: { numero: number } | null;
};

export type ErroCalculo = { erro: string };
export const MSG_NAO_CALCULA_MARGEM = "Não foi possível calcular";

export type ViagemVendida = {
  id: string;
  codigo: string;
  cliente: string;
  destino: string;
  inicio: string;
  fim: string;
  passageiros: string[];
  consultor: string;
  status: StatusViagem;
  rotuloStatus: string;
  vendidaEm: Date | null;
  conciliadaEm: Date | null;
  /** Centro da viagem (MT ou RS): de onde sai a caixa de experiência. */
  filial: Centro;
  venda: {
    id: string;
    aceiteEm: string;
    /** "Boleto em 2x". */
    forma: string;
    parcelas: number;
    primeiroVencimento: string;
    conferidaEm: Date | null;
    conferidaPor: string | null;
    faturaEmitida: boolean;
    /** As faturas ativas (não canceladas) da venda, da menor para a maior: a primeira e as complementares. */
    faturas: { id: string; numero: number }[];
    /** A venda tem item ou parcela fora de toda fatura ativa (a primeira fatura ou a complementar a emitir). */
    aFaturar: boolean;
    titularNome: string | null;
    titularDocumento: string | null;
    cartaoDireto: { fornecedorId: string | null; opcoes: { id: string; nome: string }[] } | null;
    faturaNome: string | null;
    /** Formatado (CPF ou CNPJ). */
    faturaDocumento: string | null;
    comprovante: string | null;
    observacao: string | null;
  };
  /**
   * Centavos de real. `recebido` é o caixa; `diferencaRecebimento` = Σ (recebido − valor) das parcelas recebidas
   * (negativo = recebido a menos).
   */
  resumo: { valorVendido: bigint; recebido: bigint; aReceber: bigint; diferencaRecebimento: bigint; pagoFornecedores: bigint; aPagar: bigint };
  parcelas: ParcelaVendida[];
  contas: ContaVendida[];
  comissoes: ComissaoVendida[];
  /**
   * Só na venda "Cartão direto no fornecedor" com a parcela não cancelada: a parcela, o fornecedor que recebeu no cartão (nulo em venda antiga,
   * sem ele), as opções (fornecedores com conta ativa na viagem) e o repasse esperado da view
   * `lancamentos_financeiros` (fonte única; nulo sem fornecedor).
   */
  cartaoFornecedor: {
    parcelaId: string;
    fornecedorId: string | null;
    fornecedor: string | null;
    opcoes: { id: string; nome: string }[];
    repasseEsperado: bigint | null;
  } | null;
  /**
   * Contas divergentes (fora as retiradas numa negociação) ou contestadas + comissões pendentes + parcelas recebidas
   * com diferença ou canceladas.
   */
  divergencias: number;
  /** Só para quem vê a camada estratégica; montada só para esses perfis. */
  estrategico?: {
    planejada: MargemPlanejada;
    real: MargemReal | ErroCalculo;
    ponte: LinhaPonte[] | ErroCalculo;
    /** Margem planejada da versão inicial e de cada versão aplicada depois da venda, por número (spec §6.8). */
    negociacoes: { numero: number; final: string; finalPct: string }[];
  };
};

type ParcelaLinha = typeof parcelasReceber.$inferSelect;
type ContaLinha = { c: typeof contasPagar.$inferSelect; fornecedor: string | null; retiradaNumero: number | null };
type PagamentoLinha = typeof pagamentosFornecedor.$inferSelect & { faturaFechamento: string | null; cartaoNome: string | null };
type ComissaoLinha = typeof comissoes.$inferSelect;
type VersaoLinha = typeof versoesPrecificacao.$inferSelect;

const soma = (xs: bigint[]) => xs.reduce((a, x) => a + x, 0n);

/** Contas com pagamentos e comissão (as canceladas ficam de fora das comissões), na ordem das linhas dadas. */
function montarContas(cs: ContaLinha[], pags: PagamentoLinha[], coms: ComissaoLinha[]): { contas: ContaVendida[]; comissoes: ComissaoVendida[] } {
  const contaPorId = new Map(cs.map((x) => [x.c.id, x]));
  const comissoesVendidas = coms
    .filter((c) => c.status !== "cancelada" && contaPorId.has(c.contaId))
    .map((c): ComissaoVendida => {
      const conta = contaPorId.get(c.contaId)!;
      return {
        id: c.id,
        contaId: c.contaId,
        fornecedor: conta.fornecedor ?? conta.c.descricao,
        aereo: conta.c.aereo,
        baseBrl: c.baseBrl,
        pct: c.pct,
        valorPrevisto: c.valorPrevisto,
        previstaPara: c.previstaPara,
        status: c.status,
        recebidaEm: c.recebidaEm,
        valorRecebido: c.valorRecebido,
        motivo: c.motivo,
        pendente: c.status === "prevista",
      };
    });
  const contas = cs.map(({ c, fornecedor, retiradaNumero }): ContaVendida => ({
    id: c.id,
    itemId: c.itemId,
    descricao: c.descricao,
    fornecedorId: c.fornecedorId,
    fornecedor,
    aereo: c.aereo,
    moeda: c.moeda,
    valorOriginal: c.valorOriginal,
    cambioAplicado: c.cambioAplicado,
    previstoVendaBrl: c.previstoVendaBrl,
    previstoBrl: c.previstoBrl,
    comissaoPct: c.comissaoPct,
    comissaoTipo: c.comissaoTipo,
    comissaoTipoVenda: c.comissaoTipoVenda,
    descontoAVistaPct: c.descontoAVistaPct,
    forma: c.forma,
    status: c.status,
    contestacao: c.contestacao,
    contestadaEm: c.contestadaEm,
    motivoPrevisto: c.motivoPrevisto,
    divergente: c.previstoBrl !== c.previstoVendaBrl,
    contestada: c.contestacao !== null,
    pagamentos: pags
      .filter((p) => p.contaId === c.id)
      .map((p) => ({
        id: p.id,
        numero: p.numero,
        vencimento: p.vencimento,
        valorOriginal: p.valorOriginal,
        valorBrlPrevisto: p.valorBrlPrevisto,
        status: p.status,
        pagoEm: p.pagoEm,
        valorOriginalPago: p.valorOriginalPago,
        cambioEfetivo: p.cambioEfetivo,
        valorBrlPago: p.valorBrlPago,
        peloRepasse: p.repasseParcelaId !== null,
        cartaoId: p.cartaoId,
        fatura: p.faturaCartaoId && p.faturaFechamento && p.cartaoNome ? { id: p.faturaCartaoId, cartao: p.cartaoNome, fechamento: p.faturaFechamento } : null,
      })),
    comissao: comissoesVendidas.find((x) => x.contaId === c.id) ?? null,
    retirada: c.retiradaVersaoId !== null && retiradaNumero !== null ? { numero: retiradaNumero } : null,
  }));
  return { contas, comissoes: comissoesVendidas };
}

export type MargensVendida = NonNullable<ViagemVendida["estrategico"]>;

/**
 * Margem planejada (o `resultado` da versão), margem real e ponte de uma viagem vendida, sem I/O. `impostoPct`
 * nulo (regras da versão ilegíveis) ou cálculo impossível: real e ponte ficam com o erro.
 */
function calcularMargens(d: {
  versao: VersaoLinha;
  fim: string;
  impostoPct: string | null;
  parcelas: ParcelaLinha[];
  contas: ContaVendida[];
  comissoes: ComissaoVendida[];
  ajustes: AjustesMargem;
  negociacoes: MargensVendida["negociacoes"];
}): MargensVendida {
  const { versao, negociacoes } = d;
  const planejada = planejadaDaVersao(versao.resultado as ResultadoVersao);
  const erro: ErroCalculo = { erro: MSG_NAO_CALCULA_MARGEM };
  let real: MargemReal | ErroCalculo = erro;
  let ponte: LinhaPonte[] | ErroCalculo = erro;
  if (d.impostoPct === null) return { planejada, real, ponte, negociacoes };
  const impostoPct = d.impostoPct;
  try {
    const snapshot = versao.snapshot as Snapshot;
    const taxaRoteiro = taxaRoteiroDoSnapshot(snapshot);
    const ativas = d.contas.filter((c) => c.status !== "cancelada");
    /** Em reais: pago nas linhas pagas + previsto nas em aberto; nenhuma paga = previsto atual da conta. */
    const pagoBrl = (c: ContaVendida) =>
      c.pagamentos.some((p) => p.status === "pago")
        ? soma(c.pagamentos.map((p) => (p.status === "pago" ? (p.valorBrlPago ?? 0n) : p.valorBrlPrevisto)))
        : null;
    /** Previsto e comissão que a conta teria na venda com o tipo `tipo` (snapshot da versão vendida). */
    const naVenda = (c: ContaVendida, tipo: ComissaoTipo) => {
      const modalidade: Record<string, "net" | "comissionado"> = c.fornecedorId
        ? { [c.fornecedorId]: tipo === "a_receber" ? "comissionado" : "net" }
        : {};
      const g = contasDoSnapshot(snapshot, modalidade, d.fim).find((x) => x.itemId === c.itemId);
      if (!g) throw new Error(MSG_NAO_CALCULA_MARGEM);
      return { previsto: g.previstoBrl, comissao: g.comissao?.valor ?? 0n };
    };
    // A conta retirada numa negociação não está no plano da versão vigente: não lê o snapshot (o item pode não estar
    // nele), comissão na venda 0 (a baixada ficou com `valor_previsto = 0`), sem troca de tipo e com rótulo próprio.
    const contasMargem = ativas.map((c) => ({
      aereo: c.aereo,
      previstoBrl: c.previstoBrl,
      pagoBrl: pagoBrl(c),
      rotulo: c.retirada ? `Retirado na negociação: ${c.fornecedor ?? c.descricao}` : (c.fornecedor ?? c.descricao),
      moeda: c.moeda,
      previstoVendaBrl: c.previstoVendaBrl,
      pagos: c.pagamentos
        .filter((p) => p.status === "pago")
        .map((p) => ({ valorOriginalPago: p.valorOriginalPago ?? 0n, valorBrlPago: p.valorBrlPago ?? 0n })),
      cambioVenda: c.cambioAplicado,
      comissaoNaVenda: !c.retirada && c.comissaoTipoVenda === "a_receber" ? naVenda(c, "a_receber").comissao : 0n,
      trocaDeTipo:
        c.retirada || c.comissaoTipo === c.comissaoTipoVenda
          ? undefined
          : {
              para: c.comissaoTipo,
              previstoNaVenda: naVenda(c, c.comissaoTipo).previsto,
              comissaoPrevista: c.comissao?.valorPrevisto ?? 0n,
            },
    }));
    const parcelasMargem = d.parcelas.map((p) => ({
      valor: p.valor,
      recebida: p.status === "recebida",
      taxaEfetiva: p.taxaEfetiva,
      taxaPrevista: p.taxaPrevista,
      valorRecebido: p.valorRecebido,
      cancelada: p.status === "cancelada",
      numero: p.numero,
      totalParcelas: p.totalParcelas,
    }));
    const comissoesAtivas = d.comissoes.filter((c) => ativas.some((k) => k.id === c.contaId));
    try {
      real = margemReal({
        preco: versao.preco,
        contas: contasMargem,
        comissoesRecebidas: soma(comissoesAtivas.filter((c) => !c.aereo && c.status === "recebida").map((c) => c.valorRecebido ?? 0n)),
        parcelas: parcelasMargem,
        fixo: planejada.fixo,
        impostoPct,
        taxaRoteiro,
        ajustes: d.ajustes,
      });
    } catch {
      real = erro;
    }
    try {
      ponte = ponteDaMargem({
        planejada,
        preco: versao.preco,
        impostoPct,
        taxaRoteiro,
        contas: contasMargem,
        comissoes: comissoesAtivas.map((c) => ({
          fornecedor: c.fornecedor,
          aereo: c.aereo,
          valorPrevisto: c.valorPrevisto,
          valorRecebido: c.status === "recebida" ? c.valorRecebido : null,
          naoRecebida: c.status === "nao_recebida",
        })),
        parcelas: parcelasMargem,
        ajustes: d.ajustes,
      }).linhas;
    } catch {
      ponte = erro;
    }
  } catch {
    // snapshot ilegível: margem e ponte ficam com o erro
  }
  return { planejada, real, ponte, negociacoes };
}

/** Imposto sobre a margem por versão de regras (uma leitura por id; sem checagem de acesso). Ilegível: nulo. */
async function impostoPorRegras(ids: string[]): Promise<Map<string, string | null>> {
  const unicos = [...new Set(ids)];
  const linhas = unicos.length === 0 ? [] : await db.select({ id: regrasVersoes.id, valores: regrasVersoes.valores }).from(regrasVersoes).where(inArray(regrasVersoes.id, unicos));
  const porId = new Map<string, string | null>(unicos.map((id) => [id, null]));
  for (const l of linhas) {
    try {
      porId.set(l.id, normalizarRegras(l.valores).impostoSobreMargemPct);
    } catch {
      porId.set(l.id, null);
    }
  }
  return porId;
}

/**
 * Ajustes da margem (spec §7) de várias viagens em lote: o custo total da caixa de experiência confirmada (uma por
 * viagem, pelo índice único) e `ajusteDosReembolsos` dos casos não cancelados, com os valores efetivos das contas
 * ligadas já baixadas (`valor_pago`); nas formas sem conta (abatimento e crédito), o lado do cliente fica sem valor
 * efetivo (o domínio usa 0 no abatimento e o valor a devolver no crédito). Uma leitura para as caixas, uma para os
 * casos e uma para as contas. Toda viagem pedida tem entrada no mapa. Uso interno, **sem checagem de acesso** (como
 * `margensVendidas`).
 */
async function ajustesDasViagens(executor: typeof db | Transacao, viagemIds: string[]): Promise<Map<string, AjustesMargem>> {
  const ids = [...new Set(viagemIds)];
  const porViagem = new Map<string, AjustesMargem>(ids.map((id) => [id, { caixa: 0n, reembolsos: 0n }]));
  if (ids.length === 0) return porViagem;
  const [caixas, casos] = await Promise.all([
    executor
      .select({ viagemId: caixasExperiencia.viagemId, custoTotal: caixasExperiencia.custoTotal })
      .from(caixasExperiencia)
      .where(and(inArray(caixasExperiencia.viagemId, ids), eq(caixasExperiencia.situacao, "confirmada"))),
    executor
      .select({
        id: reembolsos.id,
        viagemId: reembolsos.viagemId,
        forma: reembolsos.formaDevolucao,
        valorCobrar: reembolsos.valorCobrar,
        valorDevolver: reembolsos.valorDevolver,
      })
      .from(reembolsos)
      .where(and(inArray(reembolsos.viagemId, ids), isNull(reembolsos.canceladoEm))),
  ]);
  for (const c of caixas) porViagem.get(c.viagemId)!.caixa += c.custoTotal ?? 0n;
  if (casos.length === 0) return porViagem;
  const baixadas = await executor
    .select({ reembolsoId: lancamentos.reembolsoId, lado: lancamentos.lado, valorPago: lancamentos.valorPago })
    .from(lancamentos)
    .where(and(inArray(lancamentos.reembolsoId, casos.map((c) => c.id)), eq(lancamentos.status, "baixado")));
  const pago = (id: string, lado: "pagar" | "receber") => baixadas.find((b) => b.reembolsoId === id && b.lado === lado)?.valorPago ?? null;
  for (const id of ids) {
    const daViagem = casos.filter((c) => c.viagemId === id);
    if (daViagem.length === 0) continue;
    porViagem.get(id)!.reembolsos = ajusteDosReembolsos(
      daViagem.map((c) => ({
        cancelado: false,
        forma: c.forma,
        valorCobrar: c.valorCobrar,
        valorRecebido: pago(c.id, "receber"),
        valorDevolver: c.valorDevolver,
        valorDevolvido: pago(c.id, "pagar"),
      })),
    );
  }
  return porViagem;
}

/**
 * Ajustes da margem de uma viagem (`ajustesDasViagens`). Uso interno, **sem checagem de acesso**: quem chama já
 * conferiu o perfil. Único chamador: `obterViagemVendida` (só com `veCamadaEstrategica` do usuário de `exigirPerfil`).
 * Exportada só para os testes de integração (margem-ajustes e reembolsos).
 */
export async function ajustesDaViagem(executor: typeof db | Transacao, viagemId: string): Promise<AjustesMargem> {
  return (await ajustesDasViagens(executor, [viagemId])).get(viagemId)!;
}

const versaoRetirada = alias(versoesPrecificacao, "versao_retirada");

/** Contas ativas das viagens (com o fornecedor e o número da versão que as retirou), na ordem dos itens. */
function contasDe(viagemIds: string[]) {
  return db
    .select({ c: contasPagar, fornecedor: fornecedores.nome, retiradaNumero: versaoRetirada.numero })
    .from(contasPagar)
    .innerJoin(itensViagem, eq(itensViagem.id, contasPagar.itemId))
    .leftJoin(fornecedores, eq(fornecedores.id, contasPagar.fornecedorId))
    .leftJoin(versaoRetirada, eq(versaoRetirada.id, contasPagar.retiradaVersaoId))
    .where(and(inArray(contasPagar.viagemId, viagemIds), isNull(contasPagar.excluidoEm)))
    .orderBy(asc(itensViagem.ordem), asc(contasPagar.id));
}

/** Pagamentos das contas, com a fatura do cartão corporativo (fechamento e nome do cartão) quando estão numa. */
function pagamentosDe(contaIds: string[]): Promise<PagamentoLinha[]> {
  return contaIds.length === 0
    ? Promise.resolve([])
    : db
        .select({ ...getTableColumns(pagamentosFornecedor), faturaFechamento: faturasCartao.fechamento, cartaoNome: cartoesCorporativos.nome })
        .from(pagamentosFornecedor)
        .leftJoin(faturasCartao, eq(faturasCartao.id, pagamentosFornecedor.faturaCartaoId))
        .leftJoin(cartoesCorporativos, eq(cartoesCorporativos.id, faturasCartao.cartaoId))
        .where(inArray(pagamentosFornecedor.contaId, contaIds))
        .orderBy(asc(pagamentosFornecedor.numero));
}

function comissoesDe(viagemIds: string[]) {
  return db
    .select()
    .from(comissoes)
    // Canceladas (conta passou a `descontada`) ficam fora da ficha, da margem e da ponte.
    .where(and(inArray(comissoes.viagemId, viagemIds), ne(comissoes.status, "cancelada")))
    .orderBy(asc(comissoes.previstaPara));
}

/**
 * Margem planejada da versão inicial e das versões aplicadas depois da venda (spec §6.8), por venda, em ordem de
 * número: uma leitura. Toda venda pedida tem entrada no mapa.
 */
async function negociacoesDasVendas(vs: { vendaId: string; versaoInicialId: string }[]): Promise<Map<string, MargensVendida["negociacoes"]>> {
  const porVenda = new Map<string, MargensVendida["negociacoes"]>(vs.map((v) => [v.vendaId, []]));
  if (vs.length === 0) return porVenda;
  const linhas = await db
    .select({ id: versoesPrecificacao.id, vendaId: versoesPrecificacao.vendaId, numero: versoesPrecificacao.numero, resultado: versoesPrecificacao.resultado })
    .from(versoesPrecificacao)
    .where(
      or(
        inArray(versoesPrecificacao.id, vs.map((v) => v.versaoInicialId)),
        and(inArray(versoesPrecificacao.vendaId, vs.map((v) => v.vendaId)), isNotNull(versoesPrecificacao.aplicadaEm)),
      ),
    )
    .orderBy(asc(versoesPrecificacao.numero));
  for (const v of vs) {
    porVenda.set(
      v.vendaId,
      linhas
        .filter((l) => l.id === v.versaoInicialId || l.vendaId === v.vendaId)
        .map((l) => {
          const r = l.resultado as ResultadoVersao;
          return { numero: l.numero, final: r.final, finalPct: r.finalPct };
        }),
    );
  }
  return porVenda;
}

/**
 * Margens (planejada, real, ponte) das viagens vendidas, em lote: versões, parcelas, contas, pagamentos,
 * comissões e ajustes (caixa confirmada e reembolsos) numa leitura cada, regras uma vez por versão. Uso interno, **sem checagem de acesso**: só chamar
 * depois de conferir `veCamadaEstrategica`. Id sem venda fica de fora.
 */
export async function margensVendidas(viagemIds: string[]): Promise<Map<string, MargensVendida>> {
  const resultado = new Map<string, MargensVendida>();
  const ids = [...new Set(viagemIds)];
  if (ids.length === 0) return resultado;
  const vs = await db
    .select({ viagemId: vendas.viagemId, vendaId: vendas.id, versaoInicialId: vendas.versaoInicialId, fim: viagens.fim, versao: versoesPrecificacao })
    .from(vendas)
    .innerJoin(viagens, eq(viagens.id, vendas.viagemId))
    .innerJoin(versoesPrecificacao, eq(versoesPrecificacao.id, vendas.versaoId))
    .where(inArray(vendas.viagemId, ids));
  if (vs.length === 0) return resultado;
  const comVenda = vs.map((v) => v.viagemId);
  const [ps, cs, coms, impostos, ajustes, negociacoes] = await Promise.all([
    db.select().from(parcelasReceber).where(inArray(parcelasReceber.viagemId, comVenda)).orderBy(asc(parcelasReceber.numero)),
    contasDe(comVenda),
    comissoesDe(comVenda),
    impostoPorRegras(vs.map((v) => v.versao.regrasVersaoId)),
    ajustesDasViagens(db, comVenda),
    negociacoesDasVendas(vs),
  ]);
  const pags = await pagamentosDe(cs.map((x) => x.c.id));
  for (const v of vs) {
    const csDa = cs.filter((x) => x.c.viagemId === v.viagemId);
    const { contas, comissoes: comissoesDa } = montarContas(csDa, pags, coms.filter((c) => c.viagemId === v.viagemId));
    resultado.set(
      v.viagemId,
      calcularMargens({
        versao: v.versao,
        fim: v.fim,
        impostoPct: impostos.get(v.versao.regrasVersaoId) ?? null,
        parcelas: ps.filter((p) => p.viagemId === v.viagemId),
        contas,
        comissoes: comissoesDa,
        ajustes: ajustes.get(v.viagemId)!,
        negociacoes: negociacoes.get(v.vendaId)!,
      }),
    );
  }
  return resultado;
}

/**
 * Viagem vendida: cabeçalho, status derivado (hoje em Cuiabá), resumo (vendido, recebido, a receber, pago a
 * fornecedores, a pagar), parcelas, contas com pagamentos e comissão, comissões e divergências.
 * Apenas os perfis financeiros (consultor e operacional usam `obterVendaOperacional`).
 * `null` se não existe ou não está vendida.
 */
export async function obterViagemVendida(viagemId: string): Promise<ViagemVendida | null> {
  const usuario = await exigirPerfil(...PERFIS_FINANCEIRO);
  if (!ehUuid(viagemId)) return null;
  const [l] = await db
    .select({
      v: viagens,
      venda: vendas,
      versao: versoesPrecificacao,
      clienteCodigo: clientes.codigo,
      cliente: clientes.grupo,
      consultor: usuarios.nome,
      titularNome: pessoas.nome, titularDocumento: pessoas.cpf,
      conferidaPor: conferente.nome,
    })
    .from(viagens)
    .innerJoin(vendas, eq(vendas.viagemId, viagens.id))
    .innerJoin(versoesPrecificacao, eq(versoesPrecificacao.id, vendas.versaoId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .innerJoin(usuarios, eq(usuarios.id, viagens.consultorId))
    .leftJoin(conferente, eq(conferente.id, vendas.conferidaPor))
    .leftJoin(pessoas, and(eq(pessoas.clienteId, clientes.id), eq(pessoas.titular, true), isNull(pessoas.removidoEm)))
    .where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm), eq(viagens.status, "vendida")))
    // Nada garante um só titular ativo por cliente: com mais de um, o primeiro da ordem do cadastro preenche a conferência.
    .orderBy(asc(pessoas.ordem), asc(pessoas.id))
    .limit(1);
  if (!l) return null;
  const { v, venda, versao } = l;
  const estrategico = veCamadaEstrategica(usuario.perfil);
  const snapshot = versao.snapshot as Snapshot;

  const [ps, cs, coms, aFaturar] = await Promise.all([
    db.select().from(parcelasReceber).where(eq(parcelasReceber.viagemId, v.id)).orderBy(asc(parcelasReceber.numero)),
    contasDe([v.id]),
    comissoesDe([v.id]),
    aFaturarDasVendas(db, [venda.id]),
  ]);
  const af = aFaturar.get(venda.id)!;
  const pags = await pagamentosDe(cs.map((x) => x.c.id));

  const parcelas = ps.map((p): ParcelaVendida => {
    const linha: ParcelaVendida = {
      id: p.id,
      numero: p.numero,
      totalParcelas: p.totalParcelas,
      vencimento: p.vencimento,
      valor: p.valor,
      meio: p.meio,
      rotuloMeio: ROTULO_MEIO[p.meio],
      status: p.status,
      recebidaEm: p.recebidaEm,
      valorRecebido: p.valorRecebido,
      observacao: p.observacao,
    };
    if (estrategico) {
      linha.taxaPrevista = p.taxaPrevista;
      linha.taxaEfetiva = p.taxaEfetiva;
    }
    return linha;
  });

  const { contas, comissoes: comissoesVendidas } = montarContas(cs, pags, coms);

  const ativas = contas.filter((c) => c.status !== "cancelada");
  const linhasAtivas = ativas.flatMap((c) => c.pagamentos);
  const recebidasComDiferenca = ps.filter((p) => p.status === "recebida" && p.valorRecebido !== null && p.valorRecebido !== p.valor);
  const resumo = {
    valorVendido: venda.total,
    recebido: soma(ps.filter((p) => p.status === "recebida").map((p) => p.valorRecebido ?? 0n)),
    aReceber: soma(ps.filter((p) => p.status === "a_receber").map((p) => p.valor)),
    diferencaRecebimento: soma(recebidasComDiferenca.map((p) => p.valorRecebido! - p.valor)),
    pagoFornecedores: soma(linhasAtivas.filter((p) => p.status === "pago").map((p) => p.valorBrlPago ?? 0n)),
    aPagar: soma(linhasAtivas.filter((p) => p.status !== "pago").map((p) => p.valorBrlPrevisto)),
  };

  // Cartão direto ativo: parcela `cartao_fornecedor` não cancelada (a mesma condição do `cartao_direto` da view e de
  // `vendaCartaoDireto`). Cancelada, a venda deixa de ser de cartão direto e as contas do fornecedor voltam à baixa.
  const parcelaCartao = ps.find((p) => p.meio === "cartao_fornecedor" && p.status !== "cancelada");
  let cartaoFornecedor: ViagemVendida["cartaoFornecedor"] = null;
  const fornecedoresAtivos = new Map<string, string>();
  for (const c of ativas) if (c.fornecedorId && c.fornecedor) fornecedoresAtivos.set(c.fornecedorId, c.fornecedor);
  const opcoes = Array.from(fornecedoresAtivos, ([id, nome]) => ({ id, nome })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  if (parcelaCartao) {
    const [linha] = venda.fornecedorCartaoId
      ? await db
          .select({ esperado: lancamentosFinanceiros.valorPrevisto })
          .from(lancamentosFinanceiros)
          .where(and(eq(lancamentosFinanceiros.origem, "parcela"), eq(lancamentosFinanceiros.id, parcelaCartao.id)))
      : [];
    const [nome] = venda.fornecedorCartaoId
      ? await db.select({ nome: fornecedores.nome }).from(fornecedores).where(eq(fornecedores.id, venda.fornecedorCartaoId))
      : [];
    cartaoFornecedor = {
      parcelaId: parcelaCartao.id,
      fornecedorId: venda.fornecedorCartaoId,
      fornecedor: nome?.nome ?? null,
      opcoes,
      repasseEsperado: linha?.esperado ?? null,
    };
  }

  const status = statusDaViagem({
    status: v.status,
    inicio: v.inicio,
    fim: v.fim,
    conciliadaEm: v.conciliadaEm ? v.conciliadaEm.toISOString() : null,
    hoje: hojeEmCuiaba(),
  });

  const resposta: ViagemVendida = {
    id: v.id,
    codigo: formatarCodigoViagem(l.clienteCodigo, v.seq),
    cliente: l.cliente,
    destino: v.destino,
    inicio: v.inicio,
    fim: v.fim,
    passageiros: snapshot.passageiros.map((p) => p.nome),
    consultor: l.consultor,
    status,
    rotuloStatus: ROTULO_STATUS_VIAGEM[status],
    vendidaEm: v.vendidaEm,
    conciliadaEm: v.conciliadaEm,
    filial: centroDaFilial(v.filial),
    venda: {
      id: venda.id,
      aceiteEm: venda.aceiteEm,
      forma: rotuloForma(venda.forma as FormaPagamento),
      parcelas: venda.parcelas,
      primeiroVencimento: venda.primeiroVencimento,
      faturaNome: venda.faturaNome,
      faturaDocumento: venda.faturaDocumento ? formatarDocumento(venda.faturaDocumento) : null,
      conferidaEm: venda.conferidaEm,
      conferidaPor: l.conferidaPor,
      faturaEmitida: af.ativas.length > 0,
      faturas: af.ativas.map((f) => ({ id: f.id, numero: f.numero })),
      aFaturar: af.itens.length > 0 || af.parcelas.length > 0,
      titularNome: l.titularDocumento ? l.titularNome : null,
      titularDocumento: l.titularDocumento ? formatarDocumento(l.titularDocumento) : null,
      // Mesma regra da action de conferência: parcela do cartão não cancelada.
      cartaoDireto: parcelaCartao ? { fornecedorId: venda.fornecedorCartaoId, opcoes } : null,
      comprovante: venda.comprovante,
      observacao: venda.observacao,
    },
    resumo,
    parcelas,
    contas,
    comissoes: comissoesVendidas,
    cartaoFornecedor,
    // A conta retirada numa negociação não conta como divergência: o previsto dela caiu ao pago de propósito (a
    // diferença com a venda é a própria negociação); a pendência dela é o reembolso. Contestada, conta.
    divergencias:
      contas.filter((c) => (c.divergente && !c.retirada) || c.contestada).length +
      comissoesVendidas.filter((c) => c.pendente).length +
      recebidasComDiferenca.length +
      ps.filter((p) => p.status === "cancelada").length,
  };

  if (estrategico) {
    const [impostos, ajustes, negociacoes] = await Promise.all([
      impostoPorRegras([versao.regrasVersaoId]),
      ajustesDaViagem(db, v.id),
      negociacoesDasVendas([{ vendaId: venda.id, versaoInicialId: venda.versaoInicialId }]),
    ]);
    resposta.estrategico = calcularMargens({
      versao,
      fim: v.fim,
      impostoPct: impostos.get(versao.regrasVersaoId) ?? null,
      parcelas: ps,
      contas,
      comissoes: comissoesVendidas,
      ajustes,
      negociacoes: negociacoes.get(venda.id)!,
    });
  }
  return resposta;
}

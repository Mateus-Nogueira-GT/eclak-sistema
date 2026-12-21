import "server-only";
import { z } from "zod";
import { dataEmCuiaba, hojeEmCuiaba } from "@/domain/clientes";
import { dataReal } from "@/domain/clientes-entrada";
import { formatarPercentual, formatarReais } from "@/domain/dinheiro";
import { SITUACOES_FATURA } from "@/domain/faturas";
import { rotuloForma, rotuloSituacao, SITUACOES } from "@/domain/financeiro";
import { filtroDaUrl } from "@/domain/financeiro-entrada";
import { protegerTexto } from "@/domain/ia-privacidade";
import { PERIODOS_PAINEL, ROTULO_PERIODO, type PeriodoPainel } from "@/domain/paineis";
import { PERFIS_FINANCEIRO, type Perfil } from "@/domain/perfis";
import { dataBr } from "@/domain/tarefas";
import { ErroAcesso } from "@/server/auth";
import type { FerramentaIA } from "@/server/integracoes/ia";
import { obterFluxoDeCaixa } from "@/server/queries/caixa";
import { caixasProximas } from "@/server/queries/caixa-experiencia";
import { listarCartoes } from "@/server/queries/cartoes";
import { pendentesParaAviso } from "@/server/queries/conciliacao";
import { listarEstoque } from "@/server/queries/estoque";
import { listarFaturas, vendasParaFaturar } from "@/server/queries/faturas";
import { listarLancamentos } from "@/server/queries/financeiro";
import { negociacoesAConferir } from "@/server/queries/negociacoes";
import { listarNotasFiscais } from "@/server/queries/notas-fiscais";
import { obterVisaoGeral, relatorioDre } from "@/server/queries/paineis";
import { listarReembolsos } from "@/server/queries/reembolsos";
import { listarPedidosAprovacao } from "@/server/queries/viagens";
import type { ContextoFerramenta, ResultadoExecucaoFerramenta } from "./ferramentas";

// Ferramentas somente leitura de Financeiro, Gestão e Aprovações (spec 2026-12-15 §5.2–§5.4).
// R-A5: só entram na lista do modelo para perfis autorizados e conferem o perfil novamente aqui + nas queries.
// R-A6: zero UUID nas saídas. R-A8: zero CPF/CNPJ/telefone/nascimento nas saídas.

const MAX_LANCAMENTOS = 20;
const MAX_FATURAS = 25;
const MAX_REEMBOLSOS = 20;
const MAX_ESTOQUE = 30;
const MAX_CAIXAS = 20;
const MAX_APROVACOES = 20;
const MAX_DECIDIDOS = 10;

const reais = (c: bigint | string) => formatarReais(typeof c === "string" ? BigInt(c) : c);
const pct = (p: string) => formatarPercentual(p);

const ehFinanceiro = (p: Perfil) => (PERFIS_FINANCEIRO as readonly string[]).includes(p);
const ehGestao = (p: Perfil) => p === "diretor" || p === "fin_estrategico";
type SituacaoFatura = (typeof SITUACOES_FATURA)[number];

export const FERRAMENTAS_FINANCEIRO: FerramentaIA[] = [
  {
    name: "consultar_lancamentos",
    description:
      `Consulta contas a pagar e a receber (totais por lado + até ${MAX_LANCAMENTOS} linhas). Passe de/ate vazios para o mês atual.`,
    input_schema: {
      type: "object",
      properties: {
        lado: { type: "string", enum: ["pagar", "receber", "todos"] },
        situacao: {
          type: "string",
          enum: ["", "em_aberto", ...SITUACOES],
          description: '"" para todas, "em_aberto" (vencida, vence hoje e a vencer) ou uma situação específica.',
        },
        de: {
          type: "string",
          description: 'Data inicial AAAA-MM-DD ou "" para início do mês atual (ou início do mês de ate, se ate for anterior).',
        },
        ate: {
          type: "string",
          description: 'Data final AAAA-MM-DD ou "" para fim do mês atual (ou fim do mês de de, se de for futuro).',
        },
        busca: { type: "string", description: 'Pessoa, descrição ou código da viagem; "" para não filtrar.' },
      },
      required: ["lado", "situacao", "de", "ate", "busca"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "consultar_caixa",
    description:
      "Consulta o saldo atual de cada conta bancária ativa, projeção de fluxo de caixa (próximas 8 semanas e até 12 meses), situação da reserva de caixa e pendências de conciliação OFX.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "consultar_faturas_e_notas",
    description:
      'Consulta vendas pendentes de faturar ("a_faturar"), faturas ("faturas", incluindo emitidas, canceladas ou todas) ou notas fiscais ("notas_fiscais"), até 25 itens, sem CPF/CNPJ.',
    input_schema: {
      type: "object",
      properties: {
        visao: { type: "string", enum: ["a_faturar", "faturas", "notas_fiscais"] },
        busca: { type: "string", description: 'Número, nome/destinatário ou código de viagem; "" para não filtrar.' },
        situacao: {
          type: "string",
          enum: ["", ...SITUACOES_FATURA],
          description:
            'Usado na visão "faturas": "emitidas", "canceladas", "todas" ou "" (padrão: "todas" quando busca está preenchida para localizar histórico/canceladas, e "emitidas" quando busca está vazia).',
        },
      },
      required: ["visao", "busca", "situacao"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "consultar_reembolsos_e_negociacoes",
    description:
      'Consulta casos de reembolso ("reembolsos_abertos" ou "reembolsos_concluidos") ou negociações pós-venda aguardando conferência do financeiro ("negociacoes_a_conferir").',
    input_schema: {
      type: "object",
      properties: {
        visao: { type: "string", enum: ["reembolsos_abertos", "reembolsos_concluidos", "negociacoes_a_conferir"] },
      },
      required: ["visao"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "consultar_estoque_e_cartoes",
    description:
      'Consulta posição do estoque ("estoque"), caixas de experiência dos próximos 60 dias ("caixas_proximas") ou cartões corporativos e suas faturas ("cartoes").',
    input_schema: {
      type: "object",
      properties: {
        visao: { type: "string", enum: ["estoque", "caixas_proximas", "cartoes"] },
      },
      required: ["visao"],
      additionalProperties: false,
    },
    strict: true,
  },
];

export const FERRAMENTAS_GESTAO: FerramentaIA[] = [
  {
    name: "visao_geral_gestao",
    description:
      "Consulta a Visão geral (vendido, variação, margem planejada vs real, recebido/pago, resultado de caixa, reserva, perdas de margem e avisos 'Para decidir hoje') e opcionalmente a DRE do período.",
    input_schema: {
      type: "object",
      properties: {
        periodo: {
          type: "string",
          enum: [...PERIODOS_PAINEL],
          description: '"30d", "90d", "mes", "mes_anterior" ou "ano".',
        },
        incluirDre: { type: "boolean", description: "true para incluir também as linhas da DRE do período." },
      },
      required: ["periodo", "incluirDre"],
      additionalProperties: false,
    },
    strict: true,
  },
];

export const FERRAMENTAS_DIRETOR: FerramentaIA[] = [
  {
    name: "pedidos_de_aprovacao",
    description:
      "Consulta a fila de pedidos de aprovação de precificação aguardando decisão do Diretor e as decisões recentes (últimos 30 dias).",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

const dataOpcional = z.string().trim().refine((s) => s === "" || dataReal(s), "Data inválida");

const ENTRADAS = {
  consultar_lancamentos: z
    .object({
      lado: z.enum(["pagar", "receber", "todos"]),
      situacao: z.enum(["", "em_aberto", ...SITUACOES]),
      de: dataOpcional,
      ate: dataOpcional,
      busca: z.string().trim().max(100),
    })
    .strict(),
  consultar_caixa: z.object({}).strict(),
  consultar_faturas_e_notas: z
    .object({
      visao: z.enum(["a_faturar", "faturas", "notas_fiscais"]),
      busca: z.string().trim().max(100),
      situacao: z.enum(["", ...SITUACOES_FATURA]).optional().default(""),
    })
    .strict(),
  consultar_reembolsos_e_negociacoes: z
    .object({
      visao: z.enum(["reembolsos_abertos", "reembolsos_concluidos", "negociacoes_a_conferir"]),
    })
    .strict(),
  consultar_estoque_e_cartoes: z
    .object({
      visao: z.enum(["estoque", "caixas_proximas", "cartoes"]),
    })
    .strict(),
  visao_geral_gestao: z
    .object({
      periodo: z.enum(PERIODOS_PAINEL),
      incluirDre: z.boolean(),
    })
    .strict(),
  pedidos_de_aprovacao: z.object({}).strict(),
};

type NomeFinGestao = keyof typeof ENTRADAS;

export function ehLeituraFinanceiroOuGestao(nome: string): nome is NomeFinGestao {
  return nome in ENTRADAS;
}

export function ferramentasFinanceiroEGestao(perfil: Perfil): FerramentaIA[] {
  const lista: FerramentaIA[] = [];
  if (ehFinanceiro(perfil)) lista.push(...FERRAMENTAS_FINANCEIRO);
  if (ehGestao(perfil)) lista.push(...FERRAMENTAS_GESTAO);
  if (perfil === "diretor") lista.push(...FERRAMENTAS_DIRETOR);
  return lista;
}

function permitidoPara(nome: NomeFinGestao, perfil: Perfil): boolean {
  if (nome === "pedidos_de_aprovacao") return perfil === "diretor";
  if (nome === "visao_geral_gestao") return ehGestao(perfil);
  return ehFinanceiro(perfil);
}

function fimDoMesIso(data: string): string {
  const [a, m] = data.split("-").map(Number);
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
}

async function executarLancamentos(e: {
  lado: "pagar" | "receber" | "todos";
  situacao: "" | "em_aberto" | (typeof SITUACOES)[number];
  de: string;
  ate: string;
  busca: string;
}) {
  const hoje = hojeEmCuiaba();
  const base = filtroDaUrl({}, hoje);
  const de = e.de || (e.ate && e.ate < base.de ? `${e.ate.slice(0, 8)}01` : base.de);
  const ate = e.ate || (de > base.ate ? fimDoMesIso(de) : base.ate);
  if (ate < de) return { erroMensagem: "A data final não pode ser anterior à data inicial." };
  const res = await listarLancamentos({
    ...base,
    lado: e.lado,
    de,
    ate,
    ...(e.situacao ? { situacao: e.situacao } : {}),
    ...(e.busca ? { busca: e.busca } : {}),
    pagina: 1,
  });
  return {
    periodo: { de, ate },
    totais: {
      pagar: {
        vencidos: reais(res.totais.pagar.vencidos),
        venceHoje: reais(res.totais.pagar.venceHoje),
        aVencer: reais(res.totais.pagar.aVencer),
        baixados: reais(res.totais.pagar.baixados),
      },
      receber: {
        vencidos: reais(res.totais.receber.vencidos),
        venceHoje: reais(res.totais.receber.venceHoje),
        aVencer: reais(res.totais.receber.aVencer),
        baixados: reais(res.totais.receber.baixados),
      },
    },
    totalLinhas: res.totalLinhas,
    linhas: res.linhas.slice(0, MAX_LANCAMENTOS).map((l) => ({
      origem: l.origem,
      lado: l.lado,
      vencimento: l.vencimento,
      situacao: rotuloSituacao(l.situacao, l.lado),
      valorPrevisto: reais(l.valorPrevisto),
      valorBaixado: l.valorBaixado !== null ? reais(l.valorBaixado) : null,
      baixadoEm: l.baixadoEm,
      pessoa: l.pessoa,
      descricao: l.descricao,
      categoria: `${l.categoria.grupo} · ${l.categoria.nome}`,
      contaBancaria: l.contaBancaria,
      viagem: l.viagemCodigo,
      faturaNumero: l.faturaNumero,
      forma: rotuloForma(l.origem, l.forma),
      vendaACompletar: l.vendaACompletar,
    })),
  };
}

async function executarCaixa() {
  const hoje = hojeEmCuiaba();
  const [fluxo, conc] = await Promise.all([obterFluxoDeCaixa({}), pendentesParaAviso(hoje)]);
  return {
    hoje: fluxo.hoje,
    saldoAtual: reais(fluxo.saldoAtual),
    contas: fluxo.contas.map((c) => ({ nome: c.nome, saldoAtual: reais(c.saldoAtual) })),
    reserva: {
      meta: reais(fluxo.reserva.meta),
      temos: reais(fluxo.reserva.temos),
      falta: reais(fluxo.reserva.falta),
      atingida: fluxo.reserva.falta === 0n,
      atingidaEm: fluxo.reserva.atingidaEm,
    },
    semanas: fluxo.semanas.map((s) => ({
      rotulo: s.rotulo,
      inicio: s.inicio,
      fim: s.fim,
      entradas: reais(s.entradas),
      saidas: reais(s.saidas),
      saldoFinal: reais(s.saldoFinal),
    })),
    meses: fluxo.meses.slice(0, 12).map((m) => ({
      rotulo: m.rotulo,
      entradas: reais(m.entradas),
      saidas: reais(m.saidas),
      saldoFinal: reais(m.saldoFinal),
    })),
    conciliacaoPendente: {
      quantidade: conc.qtd,
      valor: reais(conc.valor),
      contas: conc.contas.map((c) => ({ conta: c.nome, maisAntiga: c.maisAntiga })),
    },
  };
}

async function executarFaturasENotas(e: {
  visao: "a_faturar" | "faturas" | "notas_fiscais";
  busca: string;
  situacao: "" | SituacaoFatura;
}) {
  if (e.visao === "a_faturar") {
    const fila = await vendasParaFaturar();
    const filtrada = e.busca
      ? fila.filter((v) =>
          `${v.codigoViagem} ${v.cliente} ${v.destino} ${v.faturaNome ?? ""}`
            .toLowerCase()
            .includes(e.busca.toLowerCase()),
        )
      : fila;
    return {
      total: filtrada.length,
      vendasParaFaturar: filtrada.slice(0, MAX_FATURAS).map((v) => ({
        viagem: v.codigoViagem,
        cliente: v.cliente,
        destino: v.destino,
        nomeFatura: v.faturaNome,
        forma: v.forma,
        total: reais(v.total),
        aceiteEm: v.aceiteEm,
        complementarDe: v.complementarDe,
        bloqueios: v.bloqueios,
      })),
    };
  }
  if (e.visao === "faturas") {
    const situacao: SituacaoFatura = e.situacao || (e.busca ? "todas" : "emitidas");
    const res = await listarFaturas({
      situacao,
      ...(e.busca ? { busca: e.busca } : {}),
      pagina: 1,
    });
    return {
      situacao,
      total: res.totalLinhas,
      faturas: res.linhas.slice(0, MAX_FATURAS).map((f) => ({
        numero: f.numero,
        viagem: f.codigoViagem,
        cliente: f.cliente,
        nomeFatura: f.nome,
        destino: f.destino,
        forma: f.forma,
        total: reais(f.total),
        recebido: reais(f.recebido),
        emitidaEm: dataBr(dataEmCuiaba(f.emitidaEm)),
        complementarDe: f.complementarDe,
        cancelada: f.canceladaEm !== null,
        canceladaEm: f.canceladaEm ? dataBr(dataEmCuiaba(f.canceladaEm)) : null,
        motivoCancelamento: f.motivoCancelamento,
      })),
    };
  }
  const notas = await listarNotasFiscais({ ...(e.busca ? { busca: e.busca } : {}), pagina: 1 });
  return {
    totalLinhas: notas.totalLinhas,
    emitidas: notas.emitidas,
    valorTotalEmitidas: reais(notas.total),
    notasFiscais: notas.linhas.slice(0, MAX_FATURAS).map((n) => ({
      numero: n.numero,
      viagem: n.viagemCodigo,
      destinatario: n.destinatario,
      emitidaEm: n.emitidaEm,
      valor: reais(n.valor),
      situacao: n.status,
      observacao: n.observacao,
    })),
  };
}

async function executarReembolsosENegociacoes(e: {
  visao: "reembolsos_abertos" | "reembolsos_concluidos" | "negociacoes_a_conferir";
}) {
  if (e.visao === "negociacoes_a_conferir") {
    const lista = await negociacoesAConferir("a_conferir");
    return {
      total: lista.length,
      negociacoes: lista.slice(0, MAX_REEMBOLSOS).map((n) => ({
        viagem: n.codigo,
        cliente: n.cliente,
        versao: n.numero,
        depoisDaVenda: n.depoisDaVenda,
        aprovadaAutomaticamente: n.aprovadaAutomaticamente,
        enviadoPor: n.enviadoPor,
        motivo: n.motivo,
        valorAnterior: n.totalDe ? reais(n.totalDe) : null,
        valorNovo: reais(n.totalPara),
        pendencias: n.pendencias,
      })),
    };
  }
  const aba = e.visao === "reembolsos_abertos" ? "abertos" : "concluidos";
  const { casos, resumo } = await listarReembolsos(aba);
  return {
    resumo: {
      abertos: resumo.abertos,
      aReceberDeFornecedores: reais(resumo.aReceber),
      aDevolverAClientes: reais(resumo.aDevolver),
    },
    total: casos.length,
    casos: casos.slice(0, MAX_REEMBOLSOS).map((c) => ({
      viagem: c.viagemCodigo,
      cliente: c.clienteNome,
      servico: c.servico,
      situacao: c.situacao,
      formaDevolucao: c.rotuloForma,
      fornecedor: c.ladoFornecedor.fornecedor,
      valorFornecedor: reais(c.ladoFornecedor.valor),
      valorCliente: reais(c.ladoCliente.valor),
      prazoCliente: c.ladoCliente.prazo,
      ocorridoEm: c.ocorridoEm,
    })),
  };
}

async function executarEstoqueECartoes(e: { visao: "estoque" | "caixas_proximas" | "cartoes" }) {
  if (e.visao === "estoque") {
    const res = await listarEstoque({});
    return {
      valorTotal: reais(res.valorTotal),
      abaixoDoMinimo: res.abaixoDoMinimo,
      totalProdutos: res.produtos.length,
      produtos: res.produtos.slice(0, MAX_ESTOQUE).map((p) => ({
        nome: p.nome,
        uso: p.uso,
        ativo: p.ativo,
        quantidade: p.mt.quantidade,
        minimo: p.mt.minimo,
        abaixoDoMinimo: p.mt.abaixo,
        custoMedio: reais(p.custoMedioMt),
        valor: reais(p.valor),
      })),
    };
  }
  if (e.visao === "caixas_proximas") {
    const lista = await caixasProximas();
    return {
      total: lista.length,
      caixas: lista.slice(0, MAX_CAIXAS).map((c) => ({
        viagem: c.codigo,
        cliente: c.cliente,
        embarque: c.embarque,
        situacao: c.situacao,
      })),
    };
  }
  const cartoes = await listarCartoes();
  return {
    total: cartoes.length,
    cartoes: cartoes.map((c) => ({
      nome: c.nome,
      final: c.final,
      ativo: c.ativo,
      contaBancaria: c.contaBancaria,
      diaFechamento: c.diaFechamento,
      diaVencimento: c.diaVencimento,
      faturas: c.faturas.slice(0, 6).map((f) => ({
        fechamento: f.fechamento,
        vencimento: f.vencimento,
        status: f.status,
        total: reais(f.total),
        valorPago: f.valorPago !== null ? reais(f.valorPago) : null,
        compras: f.compras.length,
      })),
    })),
  };
}

async function executarVisaoGeral(e: { periodo: PeriodoPainel; incluirDre: boolean }) {
  const vg = await obterVisaoGeral(e.periodo);
  const dre = e.incluirDre ? await relatorioDre(vg.intervalo) : null;
  return {
    periodo: ROTULO_PERIODO[e.periodo],
    intervalo: vg.intervalo,
    vendido: reais(vg.vendido),
    viagensVendidas: vg.viagensVendidas,
    variacaoVendidoPct: vg.variacaoVendidoPct ? pct(vg.variacaoVendidoPct) : null,
    margemPlanejadaPct: vg.margemPlanejadaPct ? pct(vg.margemPlanejadaPct) : null,
    margemRealPct: vg.margemRealPct ? pct(vg.margemRealPct) : null,
    margemReferenciaPct: pct(vg.margemReferenciaPct),
    viagensAbaixoReferencia: vg.viagensAbaixoReferencia,
    recebido: reais(vg.recebido),
    pago: reais(vg.pago),
    resultadoCaixa: reais(vg.resultadoCaixa),
    primeiraSemanaNegativa: vg.primeiraNegativa
      ? { rotulo: vg.primeiraNegativa.rotulo, saldo: reais(vg.primeiraNegativa.saldoFinal) }
      : null,
    reserva: {
      meta: reais(vg.reserva.meta),
      temos: reais(vg.reserva.temos),
      falta: reais(vg.reserva.falta),
      atingida: vg.reserva.falta === 0n,
      atingidaEm: vg.reserva.atingidaEm,
    },
    avisos: vg.avisos.map((a) => ({ responsavel: a.responsavel, titulo: a.titulo, detalhe: a.detalhe })),
    perdasDeMargem: vg.perdas.map((p) => ({
      viagem: p.codigo,
      cliente: p.cliente,
      destino: p.destino,
      vendido: reais(p.vendido),
      planejadaPct: pct(p.planejadaPct),
      realPct: pct(p.realPct),
      diferencaPp: p.diferencaPp,
    })),
    ...(dre
      ? {
          dre: {
            resultado: reais(dre.resultado),
            viagensSemMargem: dre.semMargem.map((x) => x.codigo),
            linhas: dre.linhas
              .filter((l) => l.nivel !== "categoria")
              .map((l) => ({ rotulo: l.rotulo, valor: reais(l.valor) })),
          },
        }
      : {}),
  };
}

async function executarPedidosAprovacao() {
  const { aguardando, decididos } = await listarPedidosAprovacao();
  const mapear = (p: (typeof aguardando)[number]) => ({
    viagem: p.codigo,
    cliente: p.cliente,
    destino: p.destino,
    inicio: p.inicio,
    fim: p.fim,
    versao: p.numero,
    status: p.status,
    tipo: p.tipo,
    preco: reais(p.preco),
    forma: p.forma,
    margemFinalPct: pct(p.margemFinalPct),
    margemMinimaPct: p.margemMinimaPct ? pct(p.margemMinimaPct) : null,
    aprovadaAutomaticamente: p.aprovadaAutomaticamente,
    enviadoPor: p.enviadoPor,
    enviadoEm: dataBr(dataEmCuiaba(p.enviadoEm)),
    decididoPor: p.decididoPor,
    motivo: p.motivo,
    comentario: p.comentario,
  });
  return {
    totalAguardando: aguardando.length,
    aguardando: aguardando.slice(0, MAX_APROVACOES).map(mapear),
    totalDecididos30d: decididos.length,
    decididosRecentes: decididos.slice(0, MAX_DECIDIDOS).map(mapear),
  };
}

export async function executarLeituraFinanceiroOuGestao(
  nome: NomeFinGestao,
  entrada: unknown,
  ctx: ContextoFerramenta,
): Promise<ResultadoExecucaoFerramenta> {
  if (!permitidoPara(nome, ctx.usuario.perfil)) {
    return { conteudo: "Sem permissão para esta consulta.", erro: true };
  }
  const v = ENTRADAS[nome].safeParse(entrada);
  if (!v.success) return { conteudo: `Entrada inválida para ${nome}.`, erro: true };

  try {
    let saida: unknown;
    switch (nome) {
      case "consultar_lancamentos": {
        const res = await executarLancamentos(
          v.data as {
            lado: "pagar" | "receber" | "todos";
            situacao: "" | "em_aberto" | (typeof SITUACOES)[number];
            de: string;
            ate: string;
            busca: string;
          },
        );
        if ("erroMensagem" in res) return { conteudo: res.erroMensagem as string, erro: true };
        saida = res;
        break;
      }
      case "consultar_caixa":
        saida = await executarCaixa();
        break;
      case "consultar_faturas_e_notas":
        saida = await executarFaturasENotas(
          v.data as { visao: "a_faturar" | "faturas" | "notas_fiscais"; busca: string; situacao: "" | SituacaoFatura },
        );
        break;
      case "consultar_reembolsos_e_negociacoes":
        saida = await executarReembolsosENegociacoes(
          v.data as { visao: "reembolsos_abertos" | "reembolsos_concluidos" | "negociacoes_a_conferir" },
        );
        break;
      case "consultar_estoque_e_cartoes":
        saida = await executarEstoqueECartoes(
          v.data as { visao: "estoque" | "caixas_proximas" | "cartoes" },
        );
        break;
      case "visao_geral_gestao":
        saida = await executarVisaoGeral(v.data as { periodo: PeriodoPainel; incluirDre: boolean });
        break;
      case "pedidos_de_aprovacao":
        saida = await executarPedidosAprovacao();
        break;
    }

    return {
      conteudo: JSON.stringify(saida, (_k, val) => (typeof val === "string" ? protegerTexto(val, ctx.conhecidos) : val)),
      erro: false,
    };
  } catch (e) {
    if (e instanceof ErroAcesso) return { conteudo: "Sem permissão para esta consulta.", erro: true };
    console.error("Erro na ferramenta financeira/gestão do chat", {
      ferramenta: nome,
      code: (e as { code?: string } | null)?.code,
    });
    return { conteudo: "Não foi possível consultar agora.", erro: true };
  }
}

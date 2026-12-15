import "server-only";
import { z } from "zod";
import { ehTipoAcaoChat, type Proposta } from "@/domain/chat-acoes";
import { hojeEmCuiaba } from "@/domain/clientes";
import { formatarPercentual, formatarReais } from "@/domain/dinheiro";
import { protegerTexto } from "@/domain/ia-privacidade";
import { veCamadaEstrategica, type Perfil } from "@/domain/perfis";
import { FORMA_REFERENCIA } from "@/domain/precificacao";
import { ROTULO_IDIOMA } from "@/domain/roteiro";
import { ROTULO_CATEGORIA, ROTULO_SITUACAO_TAREFA } from "@/domain/tarefas";
import { somarDias } from "@/domain/venda";
import { ROTULOS_STATUS_ORCAMENTO, STATUS_ORCAMENTO } from "@/domain/viagens";
import { ErroAcesso, type UsuarioAtual } from "@/server/auth";
import { configDrive } from "@/server/integracoes/config";
import type { Buscar } from "@/server/integracoes/http";
import type { FerramentaIA } from "@/server/integracoes/ia";
import { caixaDaViagem } from "@/server/queries/caixa-experiencia";
import { cabecalhoDaViagem, listarDailies, listarTarefas, roteiroDaViagem, tarefasDaViagem } from "@/server/queries/operacao";
import { obterVendaOperacional, obterViagemVendida } from "@/server/queries/vendas";
import { listarOrcamentos, obterPrecificacao, type OrcamentoLista } from "@/server/queries/viagens";
import { ehLeituraDrive, executarLeituraDrive, FERRAMENTAS_ACAO_DRIVE, FERRAMENTAS_LEITURA_DRIVE } from "./ferramentas-drive";
import { ehLeituraFinanceiroOuGestao, executarLeituraFinanceiroOuGestao, ferramentasFinanceiroEGestao } from "./ferramentas-financeiro";
import { ehLeituraGeral, executarLeituraGeral, FERRAMENTAS_LEITURA_GERAIS } from "./ferramentas-leitura";
import { FERRAMENTAS_ACAO_SISTEMA } from "./acoes-sistema";
import { MSG_PROPOSTA_REGISTRADA, proporAcao } from "./acoes";

// Ferramentas do chat: as 4 do sistema (sempre só de leitura, R-C6) + as do Drive (se configDrive), seguindo R-A1.
// Cada ferramenta do sistema chama as queries existentes (com `exigirPerfil`); as do Drive conferem o alcance (R-A2) e
// aplicam `protegerTexto` campo a campo (R-A3, R-A4).

const MAX_VIAGENS = 20;
const MAX_TAREFAS = 30;
const MAX_DAILIES = 40;

/**
 * Situações do filtro de `buscar_viagens`: as mesmas do filtro "Todos os status" da lista /viagens (`STATUS_ORCAMENTO`;
 * "vendida" = toda viagem vendida) + "em_viagem" (vendida e hoje entre a ida e a volta, a situação "Em viagem" da
 * lista, igual para todos os perfis). "" = qualquer situação.
 */
const SITUACOES_BUSCA = [...STATUS_ORCAMENTO, "em_viagem"] as const;
type SituacaoBusca = (typeof SITUACOES_BUSCA)[number];

export type ContextoFerramenta = {
  usuario: UsuarioAtual;
  conhecidos: { nascimentos: string[]; documentos: string[] };
  buscar: Buscar;
  prazoAte: number;
  propostasNaPergunta?: number;
};

export type ResultadoExecucaoFerramenta = {
  conteudo: string;
  erro: boolean;
  proposta?: Proposta;
};

let buscarSubstituto: Buscar | null = null;

/** Só em testes: substitui o `fetch` usado pelas ferramentas do chat (Drive). */
export function definirBuscarDoChatParaTestes(b: Buscar | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("Só em testes");
  buscarSubstituto = b;
}

export function buscarDoChat(): Buscar {
  return buscarSubstituto ?? fetch;
}

export const FERRAMENTAS_CHAT: FerramentaIA[] = [
  {
    name: "buscar_viagens",
    description:
      "Busca viagens e orçamentos (não excluídos), mais recentes primeiro, pelo código (ECL-0001 ou ECL-0001-02) ou por " +
      "parte do nome do cliente, do destino ou de um passageiro, e/ou pela situação. Para contar (\"quantas viagens…\"), " +
      `use o campo total: ele conta todas as encontradas, mesmo quando a lista traz só as ${MAX_VIAGENS} primeiras; ` +
      "total 0 = nenhuma viagem. Viagens em andamento (viajando hoje) = situacao \"em_viagem\". \"vendida\" inclui " +
      "todas as vendidas (a embarcar, em viagem e já terminadas).",
    input_schema: {
      type: "object",
      properties: {
        busca: { type: "string", description: 'Código, cliente, destino ou passageiro; "" para não filtrar por texto.' },
        situacao: {
          type: "string",
          enum: ["", ...SITUACOES_BUSCA],
          description:
            '"" = qualquer situação; em_edicao, aguardando_aprovacao, aprovado, devolvido, vendida (todas as vendidas) ou ' +
            "em_viagem (vendida e hoje entre a ida e a volta).",
        },
      },
      required: ["busca", "situacao"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "resumo_da_viagem",
    description:
      "Resumo de uma viagem pelo código completo (ECL-0001-02): cliente, datas, passageiros, consultor, situação, " +
      "serviços, valor de referência ao cliente e, se vendida, a data do aceite e as tarefas.",
    input_schema: {
      type: "object",
      properties: { codigo: { type: "string", description: "Código da viagem, como ECL-0001-02." } },
      required: ["codigo"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "minhas_tarefas",
    description: `Tarefas abertas de quem pergunta (é a pessoa responsável), por prazo; até ${MAX_TAREFAS} e o total.`,
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "dailies_da_semana",
    description: "Dailies (mensagens do dia ao cliente) de hoje até daqui a 3 dias, das viagens vendidas com roteiro: dia, viagem, cidade e situação.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

/** Lista de ferramentas enviadas ao modelo na pergunta atual (R-A1 Drive + R-A5 perfil). */
export function ferramentasDoChat(perfil: Perfil = "consultor"): FerramentaIA[] {
  const lista: FerramentaIA[] = [
    ...FERRAMENTAS_CHAT,
    ...FERRAMENTAS_LEITURA_GERAIS,
    ...ferramentasFinanceiroEGestao(perfil),
    ...FERRAMENTAS_ACAO_SISTEMA,
  ];
  if (configDrive()) lista.push(...FERRAMENTAS_LEITURA_DRIVE, ...FERRAMENTAS_ACAO_DRIVE);
  return lista;
}

/** Erro com mensagem para o modelo (vira `tool_result` com `is_error`). */
class ErroFerramenta extends Error {}

const textoCurto = z
  .string()
  .transform((s) => s.trim())
  .refine((s) => s.length > 0 && s.length <= 100, "texto entre 1 e 100 caracteres");
const ENTRADAS = {
  buscar_viagens: z
    .object({
      busca: z
        .string()
        .transform((s) => s.trim())
        .refine((s) => s.length <= 100, "texto até 100 caracteres"),
      /** Opcional para quem chama sem ele (o modelo, com `strict`, sempre manda; "" = qualquer). */
      situacao: z.enum(["", ...SITUACOES_BUSCA]).optional(),
    })
    .strict(),
  resumo_da_viagem: z.object({ codigo: textoCurto }).strict(),
  minhas_tarefas: z.object({}).strict(),
  dailies_da_semana: z.object({}).strict(),
};
type Nome = keyof typeof ENTRADAS;

const reais = (c: bigint | string) => formatarReais(typeof c === "string" ? BigInt(c) : c);
const pct = (p: string) => formatarPercentual(p);

/** Campos estratégicos de uma linha da lista (só chamar para quem vê a camada estratégica). */
function estrategicoDaLista(l: OrcamentoLista) {
  const e = l.estrategico;
  return {
    ...(e && "erro" in e ? { erroDeCalculo: e.erro } : {}),
    ...(e && !("erro" in e) && e.preco !== null ? { precoPacote: reais(e.preco) } : {}),
    ...(e && !("erro" in e) && e.margemPct !== null ? { margemLiquidaPct: pct(e.margemPct) } : {}),
    ...(l.margemVendida ? { margemPlanejadaPct: pct(l.margemVendida.planejadaPct), margemRealPct: l.margemVendida.realPct ? pct(l.margemVendida.realPct) : null } : {}),
  };
}

/**
 * Mesma consulta da lista /viagens (`listarOrcamentos`, com o mesmo acesso por perfil). "em_viagem" busca as vendidas
 * que cruzam hoje e fica com as que a lista mostra como "Em viagem" (a conciliada sai). O total conta todas.
 */
async function buscarViagens(usuario: UsuarioAtual, { busca, situacao }: { busca: string; situacao?: SituacaoBusca | "" }) {
  const hoje = hojeEmCuiaba();
  const emViagem = situacao === "em_viagem";
  const achadas = await listarOrcamentos({
    busca: busca || undefined,
    status: emViagem ? "vendida" : situacao || undefined,
    ...(emViagem ? { de: hoje, ate: hoje } : {}),
  });
  const lista = emViagem ? achadas.filter((l) => l.statusViagem?.status === "em_viagem") : achadas;
  const estrategico = veCamadaEstrategica(usuario.perfil);
  return {
    total: lista.length,
    ...(lista.length === 0 ? { aviso: "Nenhuma viagem encontrada com esses filtros." } : {}),
    viagens: lista.slice(0, MAX_VIAGENS).map((l) => ({
      codigo: l.codigo,
      cliente: l.cliente,
      destino: l.destino,
      inicio: l.inicio,
      fim: l.fim,
      passageiros: l.passageiros,
      consultor: l.consultor,
      situacao: l.statusViagem?.rotulo ?? ROTULOS_STATUS_ORCAMENTO[l.status],
      ...(estrategico ? estrategicoDaLista(l) : {}),
    })),
  };
}

async function resumoDaViagem(usuario: UsuarioAtual, { codigo }: { codigo: string }) {
  const achadas = await listarOrcamentos({ busca: codigo });
  const alvo = codigo.toUpperCase();
  const l = achadas.find((x) => x.codigo === alvo) ?? (achadas.length === 1 ? achadas[0] : null);
  if (!l) {
    if (achadas.length > 1) throw new ErroFerramenta(`Há ${achadas.length} viagens com esse código de cliente; use o código completo, como ${achadas[0].codigo}.`);
    throw new ErroFerramenta(`Viagem ${codigo} não encontrada (ou excluída).`);
  }
  const vendida = l.status === "vendida";
  const estrategico = veCamadaEstrategica(usuario.perfil);
  const [ficha, cab, venda, operacional, tarefas, rot, caixa] = await Promise.all([
    obterPrecificacao(l.id),
    cabecalhoDaViagem(l.id),
    vendida && estrategico ? obterViagemVendida(l.id) : null,
    vendida && !estrategico ? obterVendaOperacional(l.id) : null,
    vendida ? tarefasDaViagem(l.id) : null,
    vendida ? roteiroDaViagem(l.id) : null,
    vendida ? caixaDaViagem(l.id) : null,
  ]);
  if (!ficha || !cab) throw new ErroFerramenta(`Viagem ${codigo} não encontrada (ou excluída).`);
  const resumo: Record<string, unknown> = {
    codigo: l.codigo,
    cliente: l.cliente,
    titular: cab.titular,
    destino: l.destino,
    inicio: l.inicio,
    fim: l.fim,
    noites: cab.noites,
    internacional: ficha.internacional,
    passageiros: cab.passageiros.map((p) => p.nome),
    consultor: l.consultor,
    situacao: l.statusViagem?.rotulo ?? ROTULOS_STATUS_ORCAMENTO[l.status],
    versaoAprovada: l.versaoAprovada,
    servicos: ficha.itens
      .filter((i) => !i.automatico)
      .map((i) => ({
        tipo: i.tipo,
        servico: i.servico,
        cidade: i.cidade,
        checkin: i.checkin,
        checkout: i.checkout,
        diarias: i.diarias,
        cotado: i.cotacoes.length > 0,
      })),
    aereo: ficha.aereo.map((i) => ({ servico: i.servico, cotado: i.cotacoes.length > 0 })),
    servicosSemCotacao: ficha.itensSemCotacao.map((i) => i.servico),
    valorDeReferenciaAoCliente: ficha.referencia
      ? { total: reais(ficha.referencia.precoCliente), porPessoa: reais(ficha.referencia.porPessoa), forma: ficha.referencia.forma }
      : null,
  };
  if (venda) {
    resumo.venda = {
      aceiteEm: venda.venda.aceiteEm,
      forma: venda.venda.forma,
      parcelas: venda.venda.parcelas,
      valorVendido: reais(venda.resumo.valorVendido),
      recebido: reais(venda.resumo.recebido),
      aReceber: reais(venda.resumo.aReceber),
      aCompletar: venda.venda.conferidaEm === null,
      pagoAFornecedores: reais(venda.resumo.pagoFornecedores),
      aPagarAFornecedores: reais(venda.resumo.aPagar),
    };
  } else if (operacional) {
    resumo.venda = {
      aceiteEm: operacional.venda.aceiteEm,
      forma: operacional.venda.forma,
      conferidaPeloFinanceiro: operacional.venda.conferidaEm !== null,
    };
  }
  if (tarefas) {
    resumo.tarefas = {
      abertas: tarefas.tarefas.filter((t) => t.situacao !== "concluida").length,
      vencidas: tarefas.tarefas.filter((t) => t.situacao === "vencida").length,
      concluidas: tarefas.tarefas.filter((t) => t.situacao === "concluida").length,
    };
  }
  if (rot?.roteiro) {
    resumo.roteiro = {
      status: rot.roteiro.status,
      idioma: ROTULO_IDIOMA[rot.roteiro.idioma],
      dias: rot.roteiro.conteudo.dias.length,
    };
  }
  if (caixa) {
    resumo.caixaExperiencia = {
      situacao: caixa.situacao,
      itens: caixa.itens.map((i) => ({
        nome: i.nome,
        quantidade: i.quantidade,
        ...(estrategico && i.custoUnitario !== undefined ? { custoUnitario: reais(i.custoUnitario) } : {}),
      })),
      ...(estrategico && caixa.total !== undefined ? { custoTotal: reais(caixa.total) } : {}),
    };
  }
  if (estrategico) {
    const e = ficha.estrategico;
    if (e && "erro" in e) resumo.camadaEstrategica = { erroDeCalculo: e.erro };
    else if (e) {
      const ref = e.precificacao.porForma[FORMA_REFERENCIA];
      resumo.camadaEstrategica = {
        observacao: "Pelo pior custo de cada item cotado, na forma de referência.",
        formaDeReferencia: ref.rotulo,
        custo: reais(e.precificacao.custo),
        custoComAsCotacoesEscolhidas: reais(e.custoEscolhidas),
        margemExtraDasEscolhidas: reais(e.margemExtra),
        precoPacote: reais(ref.preco),
        margemLiquida: reais(ref.margemLiquida),
        margemLiquidaPct: pct(ref.margemLiquidaPct),
        ...(l.margemVendida
          ? { margemPlanejadaPct: pct(l.margemVendida.planejadaPct), margemRealPct: l.margemVendida.realPct ? pct(l.margemVendida.realPct) : null }
          : {}),
      };
    }
  }
  return resumo;
}

async function minhasTarefas() {
  const lista = await listarTarefas({ visao: "minhas", situacao: "abertas" });
  return {
    total: lista.length,
    tarefas: lista.slice(0, MAX_TAREFAS).map((t) => ({
      viagem: t.viagem.codigo,
      ordem: t.ordem,
      destino: t.viagem.destino,
      categoria: ROTULO_CATEGORIA[t.categoria],
      dia: t.dia,
      item: t.item,
      fazer: t.fazer,
      prazo: t.rotuloPrazo,
      prazoEm: t.prazoEfetivo,
      situacao: ROTULO_SITUACAO_TAREFA[t.situacao],
    })),
  };
}

async function dailiesDaSemana() {
  const lista = await listarDailies();
  const hoje = hojeEmCuiaba();
  return {
    de: hoje,
    ate: somarDias(hoje, 3),
    total: lista.length,
    dailies: lista.slice(0, MAX_DAILIES).map((d) => ({
      data: d.data,
      dia: d.rotuloDia,
      viagem: d.viagem.codigo,
      cliente: d.viagem.cliente,
      cidade: d.cidade,
      trocaDeHotel: d.troca,
      enviarEm: d.dataEnvio,
      situacao: d.estado.rotulo,
      plantao: d.daily?.plantao?.nome ?? null,
    })),
  };
}

/**
 * Roda uma ferramenta pedida pelo modelo com a sessão de quem pergunta. Nunca lança: erro vira `{ erro: true }` com
 * uma mensagem curta em pt-BR (o modelo segue a conversa).
 */
export async function executarFerramenta(
  nome: string,
  entrada: unknown,
  ctx: ContextoFerramenta,
): Promise<ResultadoExecucaoFerramenta> {
  if (ehLeituraGeral(nome)) return executarLeituraGeral(nome, entrada, ctx);
  if (ehLeituraFinanceiroOuGestao(nome)) return executarLeituraFinanceiroOuGestao(nome, entrada, ctx);
  if (ehLeituraDrive(nome)) return executarLeituraDrive(nome, entrada, ctx);
  if (ehTipoAcaoChat(nome)) {
    const r = await proporAcao(ctx, nome, entrada);
    if ("erro" in r) return { conteudo: protegerTexto(r.erro, ctx.conhecidos), erro: true };
    return { conteudo: MSG_PROPOSTA_REGISTRADA, erro: false, proposta: r.proposta };
  }
  if (!(nome in ENTRADAS)) return { conteudo: `Ferramenta ${nome} não existe.`, erro: true };

  const n = nome as Nome;
  const v = ENTRADAS[n].safeParse(entrada);
  if (!v.success) return { conteudo: `Entrada inválida para ${nome}.`, erro: true };
  try {
    const saida =
      n === "buscar_viagens"
        ? await buscarViagens(ctx.usuario, v.data as { busca: string; situacao?: SituacaoBusca | "" })
        : n === "resumo_da_viagem"
          ? await resumoDaViagem(ctx.usuario, v.data as { codigo: string })
          : n === "minhas_tarefas"
            ? await minhasTarefas()
            : await dailiesDaSemana();
    // Protege cada string antes da serialização (as ferramentas do sistema não têm `id` nem `link`).
    return {
      conteudo: JSON.stringify(saida, (_k, val) => (typeof val === "string" ? protegerTexto(val, ctx.conhecidos) : val)),
      erro: false,
    };
  } catch (e) {
    if (e instanceof ErroFerramenta) return { conteudo: protegerTexto(e.message, ctx.conhecidos), erro: true };
    if (e instanceof ErroAcesso) return { conteudo: "Sem permissão para esta consulta.", erro: true };
    console.error("Erro na ferramenta do chat", { ferramenta: nome, code: (e as { code?: string } | null)?.code });
    return { conteudo: "Não foi possível consultar agora.", erro: true };
  }
}

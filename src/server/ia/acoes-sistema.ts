import "server-only";
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { comunicadoSchema, SETORES, type Setor } from "@/domain/avisos";
import { normalizarBusca } from "@/domain/busca";
import { linkInternoSeguro, type TipoAcaoSistema } from "@/domain/chat-acoes";
import { FornecedorSchema, MODALIDADES, ROTULO_MODALIDADE, TIPOS_SERVICO, type Modalidade, type TipoServico } from "@/domain/fornecedores";
import { protegerTexto } from "@/domain/ia-privacidade";
import type { Regras } from "@/domain/regras";
import { CATEGORIAS_TAREFA, dataBr, ROTULO_CATEGORIA, rotuloPrazo, tarefaSchema, type CategoriaTarefa, type Prazo } from "@/domain/tarefas";
import { motivoNegociacaoSchema } from "@/domain/venda-entrada";
import { itemSchema, novoOrcamentoSchema, TIPOS_ITEM_ENTRADA } from "@/domain/viagens-entrada";
import { ROTULOS_STATUS_ORCAMENTO } from "@/domain/viagens";
import type { UsuarioAtual } from "@/server/auth";
import { avisosDaCentral } from "@/server/avisos/central";
import { criarComunicadoNa, resolverComunicadoNa } from "@/server/avisos/comunicados";
import { db, type Transacao } from "@/server/db/client";
import {
  dailies,
  fornecedores,
  pessoas,
  roteiros,
  tarefas,
  usuarios,
  viagens,
  type ChatAcao,
} from "@/server/db/schema";
import { criarFornecedorNa } from "@/server/fornecedores/nucleo";
import type { FerramentaIA } from "@/server/integracoes/ia";
import { ehFalha as ehFalhaDaily, gerarDailyNaTransacao, mudarEstadoDailyNa } from "@/server/operacao/dailies";
import { atribuirTarefaNa, concluirTarefaNa, criarTarefaNa, ehFalhaTarefa } from "@/server/operacao/tarefas-nucleo";
import { listarClientes } from "@/server/queries/clientes";
import { dailiesDaViagem, viagemPorCodigo } from "@/server/queries/operacao";
import { regrasVigentes } from "@/server/queries/regras";
import { negociacaoEmAndamentoNa, registrarNegociacaoNa } from "@/server/vendas/negociacao";
import { criarViagemNa } from "@/server/viagens/criar";
import { criarItemViagemNa, ehFalhaItem } from "@/server/viagens/itens-nucleo";
import type { ContextoFerramenta } from "./ferramentas";

// Propostas e execução atômica das 11 ações do sistema no chat (spec 2026-12-15 §6 e §8).
// R-A6: o modelo só envia/recebe identificadores naturais; UUIDs ficam só no servidor (`chat_acoes.dados`/`viagem_id`).
// R-A7: `prepararPropostaSistema` nunca escreve nas tabelas de domínio; só `executarAcaoSistemaNa` (chamada sob confirmação) escreve.

export const FERRAMENTAS_ACAO_SISTEMA: FerramentaIA[] = [
  {
    name: "sistema_criar_tarefa",
    description:
      "Propõe criar uma tarefa manual numa viagem vendida. Nada é gravado até a pessoa confirmar na tela. Use prazoData OU prazoDiasAntes (nunca ambos).",
    input_schema: {
      type: "object",
      properties: {
        viagem: { type: "string", description: "Código da viagem vendida (ex.: ECL-0001-01)." },
        categoria: { type: "string", enum: [...CATEGORIAS_TAREFA] },
        item: { type: "string", description: "Título curto da tarefa (1 a 200 caracteres)." },
        fazer: { type: "string", description: 'Detalhes do que fazer (0 a 1.000 caracteres) ou "".' },
        prazoData: { type: "string", description: 'Data fixa do prazo (AAAA-MM-DD) ou "" se usar dias antes ou sem prazo.' },
        prazoDiasAntes: {
          type: ["integer", "null"],
          description: "Quantidade de dias antes do embarque (0 a 365) ou null.",
        },
        dia: { type: "string", description: 'Dia específico da viagem (AAAA-MM-DD) ou "" para Geral.' },
        responsavel: {
          type: "string",
          description: 'Nome do usuário ativo, "customer_care" ou "" para sem responsável.',
        },
        observacao: { type: "string", description: 'Observação opcional (0 a 1.000 caracteres) ou "".' },
      },
      required: ["viagem", "categoria", "item", "fazer", "prazoData", "prazoDiasAntes", "dia", "responsavel", "observacao"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "sistema_concluir_tarefa",
    description:
      "Propõe marcar uma tarefa aberta de uma viagem vendida como concluída (identificada pelo código da viagem e número ordem retornado por buscar_tarefas ou minhas_tarefas).",
    input_schema: {
      type: "object",
      properties: {
        viagem: { type: "string", description: "Código da viagem vendida (ex.: ECL-0001-01)." },
        ordem: { type: "integer", description: "Número ordem da tarefa na viagem (ex.: 1, 2, 3)." },
      },
      required: ["viagem", "ordem"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "sistema_atribuir_tarefa",
    description:
      "Propõe alterar o responsável e/ou o prazo de uma tarefa aberta de uma viagem vendida (identificada por viagem + ordem).",
    input_schema: {
      type: "object",
      properties: {
        viagem: { type: "string", description: "Código da viagem vendida (ex.: ECL-0001-01)." },
        ordem: { type: "integer", description: "Número ordem da tarefa na viagem." },
        alterarResponsavel: { type: "boolean", description: "true para alterar o responsável." },
        responsavel: {
          type: "string",
          description: 'Quando alterarResponsavel=true: nome do usuário ativo, "customer_care" ou "" (remover responsável).',
        },
        alterarPrazo: { type: "boolean", description: "true para alterar o prazo." },
        prazoData: { type: "string", description: 'Quando alterarPrazo=true: data AAAA-MM-DD ou "" para remover/usar dias antes.' },
        prazoDiasAntes: {
          type: ["integer", "null"],
          description: "Quando alterarPrazo=true: dias antes do embarque (0 a 365) ou null.",
        },
      },
      required: ["viagem", "ordem", "alterarResponsavel", "responsavel", "alterarPrazo", "prazoData", "prazoDiasAntes"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "sistema_gerar_daily",
    description:
      "Propõe gerar o texto padrão do daily (mensagem diária ao cliente) de um dia específico do roteiro de uma viagem vendida.",
    input_schema: {
      type: "object",
      properties: {
        viagem: { type: "string", description: "Código da viagem vendida (ex.: ECL-0001-01)." },
        data: { type: "string", description: "Data do dia do roteiro (AAAA-MM-DD)." },
      },
      required: ["viagem", "data"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "sistema_marcar_daily",
    description:
      'Propõe avançar o estado de um daily já gerado para "revisado" (Pronto para enviar) ou "enviado".',
    input_schema: {
      type: "object",
      properties: {
        viagem: { type: "string", description: "Código da viagem vendida (ex.: ECL-0001-01)." },
        data: { type: "string", description: "Data do daily (AAAA-MM-DD)." },
        estado: { type: "string", enum: ["revisado", "enviado"] },
      },
      required: ["viagem", "data", "estado"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "sistema_criar_comunicado",
    description: "Propõe publicar um comunicado na Central de Avisos para um setor específico ou Geral.",
    input_schema: {
      type: "object",
      properties: {
        setor: { type: "string", enum: [...SETORES] },
        texto: { type: "string", description: "Mensagem do comunicado (5 a 500 caracteres)." },
        passo: { type: "string", description: 'Próximo passo opcional (até 200 caracteres) ou "".' },
      },
      required: ["setor", "texto", "passo"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "sistema_resolver_comunicado",
    description:
      "Propõe marcar como resolvido um comunicado aberto da Central de Avisos que a pessoa recebe ou criou, identificado pelo setor e um trecho único do texto.",
    input_schema: {
      type: "object",
      properties: {
        setor: { type: "string", enum: [...SETORES] },
        trecho: { type: "string", description: "Trecho do texto do comunicado que o identifica de forma única (3 a 120 caracteres)." },
      },
      required: ["setor", "trecho"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "sistema_criar_viagem",
    description:
      "Propõe criar um novo orçamento/viagem para um cliente já cadastrado (pelo código ECL-XXXX). Para cliente novo (que exige telefone), oriente a pessoa a abrir /viagens/novo ou /clientes/novo.",
    input_schema: {
      type: "object",
      properties: {
        cliente: { type: "string", description: "Código do cliente cadastrado (ex.: ECL-0001)." },
        destino: { type: "string", description: "Destino da viagem (1 a 200 caracteres)." },
        inicio: { type: "string", description: "Data de ida (AAAA-MM-DD)." },
        fim: { type: "string", description: "Data de volta (AAAA-MM-DD, >= inicio)." },
        passageiros: {
          type: "array",
          items: { type: "string" },
          description: '["todos"] para incluir todas as pessoas ativas do cliente, ou lista com os nomes das pessoas.',
        },
        internacional: { type: "boolean", description: "true para viagem internacional, false para nacional." },
        observacoes: { type: "string", description: 'Observações da viagem (até 4.000 caracteres) ou "".' },
      },
      required: ["cliente", "destino", "inicio", "fim", "passageiros", "internacional", "observacoes"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "sistema_adicionar_servico",
    description:
      "Propõe adicionar um serviço (Hotelaria, Transfer, Trem, Carro, Passeio, Ingresso, Seguro, Aéreo ou Outro) a um orçamento em edição ou devolvido pelo Diretor.",
    input_schema: {
      type: "object",
      properties: {
        viagem: { type: "string", description: "Código da viagem (ex.: ECL-0001-01)." },
        tipo: { type: "string", enum: [...TIPOS_ITEM_ENTRADA] },
        servico: { type: "string", description: "Nome/descrição do serviço (1 a 200 caracteres)." },
        cidade: { type: "string", description: 'Cidade do serviço ou "".' },
        checkin: { type: "string", description: 'Data de check-in/início (AAAA-MM-DD) ou "".' },
        checkout: { type: "string", description: 'Data de check-out/fim (AAAA-MM-DD) ou "".' },
        diarias: { type: ["integer", "null"], description: "Número de diárias (1 a 365) ou null." },
      },
      required: ["viagem", "tipo", "servico", "cidade", "checkin", "checkout", "diarias"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "sistema_registrar_negociacao",
    description:
      "Propõe registrar um retorno/pedido de ajuste do cliente numa viagem aprovada (volta para edição) ou vendida (abre negociação pós-venda V2).",
    input_schema: {
      type: "object",
      properties: {
        viagem: { type: "string", description: "Código da viagem (ex.: ECL-0001-01)." },
        motivo: { type: "string", description: "Motivo/pedido do cliente (10 a 1.000 caracteres)." },
      },
      required: ["viagem", "motivo"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "sistema_criar_fornecedor",
    description:
      "Propõe cadastrar um novo fornecedor (sem telefone, por privacidade). Informe nome, tipos de serviço, modalidade (net ou comissionado) e campos opcionais.",
    input_schema: {
      type: "object",
      properties: {
        nome: { type: "string", description: "Nome do fornecedor (1 a 200 caracteres)." },
        tipos: { type: "array", items: { type: "string", enum: [...TIPOS_SERVICO] } },
        cidade: { type: "string", description: 'Cidade ou "".' },
        modalidade: { type: "string", enum: [...MODALIDADES] },
        comissaoPct: { type: "string", description: 'Comissão em % (ex.: "10", "4,5") ou "".' },
        tarifaFixa: { type: "string", description: 'Tarifa fixa em reais (ex.: "150,00") ou "".' },
        contatoNome: { type: "string", description: 'Nome do contato ou "".' },
        contatoEmail: { type: "string", description: 'E-mail do contato ou "".' },
        observacoes: { type: "string", description: 'Observações ou "".' },
      },
      required: ["nome", "tipos", "cidade", "modalidade", "comissaoPct", "tarifaFixa", "contatoNome", "contatoEmail", "observacoes"],
      additionalProperties: false,
    },
    strict: true,
  },
];

type ResponsavelResolvido =
  | { tipo: "usuario"; id: string; nome: string }
  | { tipo: "customer_care" }
  | null;

async function resolverResponsavelPorNome(
  valor: string,
  prot: (s: string) => string,
): Promise<{ ok: true; valor: ResponsavelResolvido; rotulo: string } | { ok: false; erro: string }> {
  const norm = normalizarBusca(valor);
  if (!norm) return { ok: true, valor: null, rotulo: "Sem responsável" };
  if (norm === "customer_care" || norm === "customer care") {
    return { ok: true, valor: { tipo: "customer_care" }, rotulo: "Customer Care" };
  }
  const ativos = await db
    .select({ id: usuarios.id, nome: usuarios.nome })
    .from(usuarios)
    .where(and(eq(usuarios.ativo, true), ne(usuarios.perfil, "roteiros")))
    .orderBy(asc(usuarios.nome));
  const exatos = ativos.filter((u) => normalizarBusca(u.nome) === norm);
  const casados = exatos.length > 0 ? exatos : ativos.filter((u) => normalizarBusca(u.nome).includes(norm));
  if (casados.length === 0) {
    return {
      ok: false,
      erro: `Responsável "${prot(valor)}" não encontrado entre usuários ativos. Ativos: ${ativos.map((u) => prot(u.nome)).join(", ") || "nenhum"}.`,
    };
  }
  if (casados.length > 1) {
    return {
      ok: false,
      erro: `Mais de um usuário combina com "${prot(valor)}": ${casados.map((u) => prot(u.nome)).join(", ")}. Informe o nome completo.`,
    };
  }
  return { ok: true, valor: { tipo: "usuario", id: casados[0].id, nome: casados[0].nome }, rotulo: prot(casados[0].nome) };
}

function montarPrazo(prazoData: string, prazoDiasAntes: number | null): Prazo | null {
  if (prazoData) return { tipo: "data", data: prazoData };
  if (prazoDiasAntes !== null) return { tipo: "dias_antes", dias: prazoDiasAntes };
  return null;
}

async function obterViagemCompletaPorCodigo(codigo: string) {
  const ref = await viagemPorCodigo(codigo);
  if (!ref) return null;
  const [v] = await db
    .select({
      id: viagens.id,
      status: viagens.status,
      inicio: viagens.inicio,
      fim: viagens.fim,
      destino: viagens.destino,
      versaoAprovadaId: viagens.versaoAprovadaId,
      conciliadaEm: viagens.conciliadaEm,
    })
    .from(viagens)
    .where(and(eq(viagens.id, ref.id), isNull(viagens.excluidoEm)))
    .limit(1);
  if (!v) return null;
  return { ...v, codigo: ref.codigo, cliente: ref.cliente };
}

async function localizarTarefaAberta(
  viagemId: string,
  ordem: number,
  prot: (s: string) => string,
): Promise<
  | { erro: string }
  | {
      tarefa: {
        id: string;
        ordem: number;
        item: string;
        prazo: Prazo | null;
        responsavel: string;
      };
    }
> {
  const linhas = await db
    .select({
      id: tarefas.id,
      ordem: tarefas.ordem,
      item: tarefas.item,
      prazoTipo: tarefas.prazoTipo,
      prazoData: tarefas.prazoData,
      prazoDias: tarefas.prazoDias,
      responsavelId: tarefas.responsavelId,
      customerCare: tarefas.customerCare,
      concluidaEm: tarefas.concluidaEm,
      responsavelNome: usuarios.nome,
    })
    .from(tarefas)
    .leftJoin(usuarios, eq(usuarios.id, tarefas.responsavelId))
    .where(and(eq(tarefas.viagemId, viagemId), eq(tarefas.ordem, ordem), isNull(tarefas.excluidoEm)));
  if (linhas.length === 0) return { erro: `Tarefa #${ordem} não encontrada nesta viagem.` };
  if (linhas.length > 1) return { erro: `Há mais de uma tarefa com ordem #${ordem} nesta viagem; faça a alteração pela tela de tarefas.` };
  const t = linhas[0];
  if (t.concluidaEm) return { erro: `A tarefa #${ordem} ("${prot(t.item)}") já está concluída.` };
  const prazo: Prazo | null =
    t.prazoTipo === "data" && t.prazoData
      ? { tipo: "data", data: t.prazoData }
      : t.prazoTipo === "dias_antes" && t.prazoDias !== null
        ? { tipo: "dias_antes", dias: t.prazoDias }
        : null;
  return {
    tarefa: {
      id: t.id,
      ordem: t.ordem,
      item: t.item,
      prazo,
      responsavel: t.customerCare ? "Customer Care" : (t.responsavelNome ? prot(t.responsavelNome) : "Sem responsável"),
    },
  };
}

const ROTULO_ESTADO_DAILY: Record<string, string> = {
  pendente: "Pendente",
  gerado: "Gerado",
  revisado: "Pronto para enviar",
  enviado: "Enviado",
};

/**
 * Valida pré-condições de negócio, resolve referências naturais no servidor e monta `{ viagemId, alvo, dados }`
 * sem gravar nada no domínio (R-A6, R-A7).
 */
export async function prepararPropostaSistema(
  ctx: ContextoFerramenta,
  tipo: TipoAcaoSistema,
  entrada: unknown,
): Promise<{ viagemId: string | null; alvo: Record<string, unknown>; dados: Record<string, unknown> } | { erro: string }> {
  const prot = (s: string) => protegerTexto(s, ctx.conhecidos);

  if (tipo === "sistema_criar_tarefa") {
    const d = entrada as {
      viagem: string;
      categoria: CategoriaTarefa;
      item: string;
      fazer: string;
      prazoData: string;
      prazoDiasAntes: number | null;
      dia: string;
      responsavel: string;
      observacao: string;
    };
    const v = await obterViagemCompletaPorCodigo(d.viagem);
    if (!v) return { erro: "Viagem não encontrada." };
    if (v.status !== "vendida") return { erro: "A viagem ainda não foi vendida (tarefas só existem em viagens vendidas)." };
    const resp = await resolverResponsavelPorNome(d.responsavel, prot);
    if (!resp.ok) return { erro: resp.erro };
    const prazo = montarPrazo(d.prazoData, d.prazoDiasAntes);
    const item = prot(d.item);
    const fazer = d.fazer ? prot(d.fazer) : "";
    const observacao = d.observacao ? prot(d.observacao) : null;
    const responsavelDados = resp.valor
      ? resp.valor.tipo === "customer_care"
        ? ({ tipo: "customer_care" } as const)
        : ({ tipo: "usuario", id: resp.valor.id } as const)
      : null;
    const validada = tarefaSchema.safeParse({
      categoria: d.categoria,
      dia: d.dia || null,
      item,
      fazer,
      prazo,
      responsavel: responsavelDados,
      observacao,
    });
    if (!validada.success) return { erro: validada.error.issues[0].message };
    return {
      viagemId: v.id,
      alvo: {
        viagem: v.codigo,
        categoria: ROTULO_CATEGORIA[d.categoria],
        prazo: rotuloPrazo(prazo, v.inicio),
        dia: d.dia ? dataBr(d.dia) : "",
        responsavel: resp.rotulo,
      },
      dados: {
        categoria: validada.data.categoria,
        item: validada.data.item,
        fazer: validada.data.fazer,
        prazo: validada.data.prazo,
        dia: validada.data.dia,
        responsavel: validada.data.responsavel,
        observacao: validada.data.observacao,
      },
    };
  }

  if (tipo === "sistema_concluir_tarefa") {
    const d = entrada as { viagem: string; ordem: number };
    const v = await obterViagemCompletaPorCodigo(d.viagem);
    if (!v) return { erro: "Viagem não encontrada." };
    if (v.status !== "vendida") return { erro: "A viagem ainda não foi vendida." };
    const loc = await localizarTarefaAberta(v.id, d.ordem, prot);
    if ("erro" in loc) return loc;
    const t = loc.tarefa;
    return {
      viagemId: v.id,
      alvo: {
        viagem: v.codigo,
        tarefa: `#${t.ordem} · ${prot(t.item)}`,
        responsavel: t.responsavel,
        prazo: rotuloPrazo(t.prazo, v.inicio),
      },
      dados: { tarefaId: t.id },
    };
  }

  if (tipo === "sistema_atribuir_tarefa") {
    const d = entrada as {
      viagem: string;
      ordem: number;
      alterarResponsavel: boolean;
      responsavel: string;
      alterarPrazo: boolean;
      prazoData: string;
      prazoDiasAntes: number | null;
    };
    const v = await obterViagemCompletaPorCodigo(d.viagem);
    if (!v) return { erro: "Viagem não encontrada." };
    if (v.status !== "vendida") return { erro: "A viagem ainda não foi vendida." };
    const loc = await localizarTarefaAberta(v.id, d.ordem, prot);
    if ("erro" in loc) return loc;
    const t = loc.tarefa;

    let responsavelDados: { tipo: "usuario"; id: string } | { tipo: "customer_care" } | null = null;
    let novoResponsavelRotulo = "";
    if (d.alterarResponsavel) {
      const resp = await resolverResponsavelPorNome(d.responsavel, prot);
      if (!resp.ok) return { erro: resp.erro };
      responsavelDados = resp.valor
        ? resp.valor.tipo === "customer_care"
          ? { tipo: "customer_care" }
          : { tipo: "usuario", id: resp.valor.id }
        : null;
      novoResponsavelRotulo = resp.rotulo;
    }

    const prazoDados = d.alterarPrazo ? montarPrazo(d.prazoData, d.prazoDiasAntes) : null;
    const novoPrazoRotulo = d.alterarPrazo ? rotuloPrazo(prazoDados, v.inicio) : "";

    return {
      viagemId: v.id,
      alvo: {
        viagem: v.codigo,
        tarefa: `#${t.ordem} · ${prot(t.item)}`,
        ...(novoResponsavelRotulo ? { novoResponsavel: novoResponsavelRotulo } : {}),
        ...(novoPrazoRotulo ? { novoPrazo: novoPrazoRotulo } : {}),
      },
      dados: {
        tarefaId: t.id,
        atualizarResponsavel: d.alterarResponsavel,
        responsavel: responsavelDados,
        atualizarPrazo: d.alterarPrazo,
        prazo: prazoDados,
      },
    };
  }

  if (tipo === "sistema_gerar_daily") {
    const d = entrada as { viagem: string; data: string };
    const v = await obterViagemCompletaPorCodigo(d.viagem);
    if (!v) return { erro: "Viagem não encontrada." };
    if (v.status !== "vendida") return { erro: "A viagem ainda não foi vendida." };
    const dai = await dailiesDaViagem(v.id);
    if (!dai?.roteiro) return { erro: "Esta viagem ainda não tem roteiro criado." };
    const diaTela = dai.dias.find((x) => x.data === d.data);
    if (!diaTela) return { erro: `A data ${dataBr(d.data)} não faz parte do roteiro desta viagem.` };
    if (diaTela.daily?.estado === "enviado") return { erro: "Este daily já foi marcado como enviado e não pode ser regerado pelo chat." };
    return {
      viagemId: v.id,
      alvo: {
        viagem: v.codigo,
        data: dataBr(d.data),
        cidade: prot(diaTela.cidade),
        situacaoAtual: diaTela.estado.rotulo,
        // O mesmo que a tela avisa antes de "Gerar de novo".
        ...(diaTela.daily && diaTela.daily.estado !== "pendente"
          ? { aviso: "O texto atual, mesmo editado à mão, será substituído pelo modelo e o daily volta a \"Gerado, a revisar\"." }
          : {}),
      },
      dados: {
        roteiroId: dai.roteiro.id,
        data: d.data,
        ...(diaTela.daily ? { atualizadoEmEsperado: diaTela.daily.atualizadoEm } : {}),
      },
    };
  }

  if (tipo === "sistema_marcar_daily") {
    const d = entrada as { viagem: string; data: string; estado: "revisado" | "enviado" };
    const v = await obterViagemCompletaPorCodigo(d.viagem);
    if (!v) return { erro: "Viagem não encontrada." };
    if (v.status !== "vendida") return { erro: "A viagem ainda não foi vendida." };
    const [rot] = await db.select({ id: roteiros.id, atualizadoEm: roteiros.atualizadoEm }).from(roteiros).where(eq(roteiros.viagemId, v.id)).limit(1);
    if (!rot) return { erro: "Esta viagem ainda não tem roteiro criado." };
    const [daily] = await db
      .select({ id: dailies.id, estado: dailies.estado, geradoEm: dailies.geradoEm, atualizadoEm: dailies.atualizadoEm })
      .from(dailies)
      .where(and(eq(dailies.roteiroId, rot.id), eq(dailies.data, d.data)))
      .limit(1);
    if (!daily || daily.estado === "pendente") return { erro: "Gere o texto do daily antes de marcar como revisado ou enviado." };
    if (d.estado === "revisado" && daily.estado === "revisado") return { erro: "Este daily já está marcado como revisado." };
    if (daily.estado === "enviado") return { erro: "Este daily já está marcado como enviado." };
    return {
      viagemId: v.id,
      alvo: {
        viagem: v.codigo,
        data: dataBr(d.data),
        de: ROTULO_ESTADO_DAILY[daily.estado] ?? daily.estado,
        para: ROTULO_ESTADO_DAILY[d.estado],
        ...(daily.geradoEm && rot.atualizadoEm > daily.geradoEm
          ? { aviso: "O roteiro mudou depois que este daily foi gerado." }
          : {}),
      },
      dados: {
        dailyId: daily.id,
        para: d.estado,
        estadoEsperado: daily.estado,
        atualizadoEmEsperado: daily.atualizadoEm.toISOString(),
      },
    };
  }

  if (tipo === "sistema_criar_comunicado") {
    const d = entrada as { setor: Setor; texto: string; passo: string };
    const texto = prot(d.texto);
    const passo = d.passo ? prot(d.passo) : "";
    const validado = comunicadoSchema.safeParse({ setor: d.setor, texto, passo });
    if (!validado.success) return { erro: validado.error.issues[0].message };
    return {
      viagemId: null,
      alvo: { setor: validado.data.setor },
      dados: { setor: validado.data.setor, texto: validado.data.texto, passo: validado.data.passo },
    };
  }

  if (tipo === "sistema_resolver_comunicado") {
    const d = entrada as { setor: Setor; trecho: string };
    const central = await avisosDaCentral({});
    const termo = normalizarBusca(d.trecho);
    // O modelo só viu o texto mascarado (`listar_avisos`); a pessoa pode citar o original. Vale qualquer um dos dois.
    const candidatos = central.comunicados.filter(
      (c) => c.setor === d.setor && [c.texto, prot(c.texto)].some((t) => normalizarBusca(t).includes(termo)),
    );
    if (candidatos.length === 0) {
      return { erro: `Nenhum comunicado aberto encontrado no setor ${d.setor} contendo "${d.trecho}".` };
    }
    if (candidatos.length > 1) {
      const lista = candidatos
        .slice(0, 5)
        .map((c) => `"${prot(c.texto).slice(0, 70)}"`)
        .join("; ");
      return {
        erro: `Mais de um comunicado aberto no setor ${d.setor} combina com "${d.trecho}": ${lista}. Informe um trecho mais específico.`,
      };
    }
    const c = candidatos[0];
    return {
      viagemId: null,
      alvo: { setor: c.setor, criadoPor: c.por },
      dados: { comunicadoId: c.id, texto: prot(c.texto) },
    };
  }

  if (tipo === "sistema_criar_viagem") {
    const d = entrada as {
      cliente: string;
      destino: string;
      inicio: string;
      fim: string;
      passageiros: string[];
      internacional: boolean;
      observacoes: string;
    };
    const alvoCod = d.cliente.trim().toUpperCase();
    const encontrados = await listarClientes({ busca: alvoCod });
    const cli = encontrados.find((c) => c.codigo.toUpperCase() === alvoCod) ?? (encontrados.length === 1 ? encontrados[0] : null);
    if (!cli) return { erro: `Cliente ${d.cliente} não encontrado (use o código, como ECL-0001).` };

    const ps = await db
      .select({ id: pessoas.id, nome: pessoas.nome })
      .from(pessoas)
      .where(and(eq(pessoas.clienteId, cli.id), isNull(pessoas.removidoEm)))
      .orderBy(asc(pessoas.ordem), asc(pessoas.nome));
    if (ps.length === 0) return { erro: "Este cliente não tem pessoas ativas cadastradas." };

    let escolhidos: { id: string; nome: string }[] = [];
    if (d.passageiros.length === 1 && normalizarBusca(d.passageiros[0]) === "todos") {
      escolhidos = ps;
    } else {
      const vistos = new Set<string>();
      for (const nomePedido of d.passageiros) {
        const norm = normalizarBusca(nomePedido);
        const exatos = ps.filter((p) => normalizarBusca(p.nome) === norm);
        const casados = exatos.length > 0 ? exatos : ps.filter((p) => normalizarBusca(p.nome).includes(norm));
        if (casados.length === 0) {
          return {
            erro: `Passageiro "${prot(nomePedido)}" não pertence ao cliente ${cli.codigo}. Pessoas do cliente: ${ps.map((p) => prot(p.nome)).join(", ")}.`,
          };
        }
        if (casados.length > 1) {
          return {
            erro: `Nome de passageiro ambíguo ("${prot(nomePedido)}"): ${casados.map((p) => prot(p.nome)).join(", ")}.`,
          };
        }
        if (!vistos.has(casados[0].id)) {
          vistos.add(casados[0].id);
          escolhidos.push(casados[0]);
        }
      }
    }

    const destino = prot(d.destino);
    const observacoes = d.observacoes ? prot(d.observacoes) : null;
    const validada = novoOrcamentoSchema.safeParse({
      clienteId: cli.id,
      destino,
      inicio: d.inicio,
      fim: d.fim,
      passageiros: escolhidos.map((p) => p.id),
      internacional: d.internacional,
      observacoes,
    });
    if (!validada.success) return { erro: validada.error.issues[0].message };
    return {
      viagemId: null,
      alvo: {
        cliente: `${cli.codigo} · ${prot(cli.grupo)}`,
        periodo: `${dataBr(d.inicio)} a ${dataBr(d.fim)}`,
        passageiros: escolhidos.map((p) => prot(p.nome)).join(", "),
        internacional: d.internacional ? "Sim" : "Não",
      },
      dados: {
        clienteId: validada.data.clienteId,
        destino: validada.data.destino,
        inicio: validada.data.inicio,
        fim: validada.data.fim,
        passageiros: validada.data.passageiros,
        internacional: Boolean(validada.data.internacional),
        observacoes: validada.data.observacoes,
      },
    };
  }

  if (tipo === "sistema_adicionar_servico") {
    const d = entrada as {
      viagem: string;
      tipo: (typeof TIPOS_ITEM_ENTRADA)[number];
      servico: string;
      cidade: string;
      checkin: string;
      checkout: string;
      diarias: number | null;
    };
    const v = await obterViagemCompletaPorCodigo(d.viagem);
    if (!v) return { erro: "Viagem não encontrada." };
    if (v.status === "aguardando_aprovacao") {
      return { erro: "Orçamento aguardando aprovação. Peça ao Diretor para devolver antes de adicionar serviços." };
    }
    if (v.status === "aprovado") {
      return {
        erro: "Este orçamento já está aprovado. Pelo chat só adiciono serviços em orçamentos em edição ou devolvidos (registre primeiro o retorno do cliente ou edite na tela da viagem).",
      };
    }
    if (v.status !== "em_edicao" && v.status !== "devolvido") {
      return {
        erro: "Pelo chat só adiciono serviços em orçamentos em edição ou devolvidos. Para viagens vendidas, faça a alteração na tela da viagem.",
      };
    }

    const servico = prot(d.servico);
    const cidade = d.cidade ? prot(d.cidade) : null;
    const validado = itemSchema.safeParse({
      tipo: d.tipo,
      servico,
      cidade,
      checkin: d.checkin || null,
      checkout: d.checkout || null,
      diarias: d.diarias,
    });
    if (!validado.success) return { erro: validado.error.issues[0].message };

    const partesData = [
      d.checkin ? `Check-in ${dataBr(d.checkin)}` : "",
      d.checkout ? `Check-out ${dataBr(d.checkout)}` : "",
      d.diarias ? `${d.diarias} ${d.diarias === 1 ? "diária" : "diárias"}` : "",
    ].filter(Boolean);

    return {
      viagemId: v.id,
      alvo: {
        viagem: v.codigo,
        servico,
        ...(partesData.length ? { datas: partesData.join(" · ") } : {}),
      },
      dados: validado.data,
    };
  }

  if (tipo === "sistema_registrar_negociacao") {
    const d = entrada as { viagem: string; motivo: string };
    const v = await obterViagemCompletaPorCodigo(d.viagem);
    if (!v) return { erro: "Viagem não encontrada." };
    if (v.status === "aguardando_aprovacao") {
      return { erro: "Este orçamento está aguardando decisão do Diretor." };
    }
    if (v.status !== "aprovado" && v.status !== "vendida") {
      return {
        erro: `A viagem ${v.codigo} está em "${ROTULOS_STATUS_ORCAMENTO[v.status]}" — só é possível registrar negociação em viagens aprovadas ou vendidas.`,
      };
    }
    if (v.status === "vendida" && v.conciliadaEm) {
      return { erro: "Esta viagem já foi conciliada e não pode abrir negociação." };
    }
    if (v.status === "vendida") {
      const emAndamento = await db.transaction((tx) => negociacaoEmAndamentoNa(tx, v.id));
      if (emAndamento) return { erro: "Já existe uma negociação em andamento para esta viagem." };
    }
    const motivoBruto = prot(d.motivo);
    const motivoValidado = motivoNegociacaoSchema.safeParse(motivoBruto);
    if (!motivoValidado.success) return { erro: motivoValidado.error.issues[0].message };
    const motivo = motivoValidado.data;
    const modoEsperado = v.status === "vendida" ? "pos_venda" : "pre_venda";
    return {
      viagemId: v.id,
      alvo: {
        viagem: v.codigo,
        situacaoAtual: ROTULOS_STATUS_ORCAMENTO[v.status],
        acao: modoEsperado === "pos_venda" ? "Abrir negociação pós-venda (V2)" : "Voltar orçamento para edição",
      },
      dados: { motivo, modoEsperado },
    };
  }

  // sistema_criar_fornecedor
  const d = entrada as {
    nome: string;
    tipos: TipoServico[];
    cidade: string;
    modalidade: Modalidade;
    comissaoPct: string;
    tarifaFixa: string;
    contatoNome: string;
    contatoEmail: string;
    observacoes: string;
  };
  const nome = prot(d.nome);
  const parsed = FornecedorSchema.safeParse({
    nome,
    tipos: d.tipos,
    cidade: d.cidade ? prot(d.cidade) : undefined,
    modalidade: d.modalidade,
    comissaoPct: d.comissaoPct || undefined,
    tarifaFixa: d.tarifaFixa || undefined,
    contatoNome: d.contatoNome ? prot(d.contatoNome) : undefined,
    contatoEmail: d.contatoEmail || undefined,
    observacoes: d.observacoes ? prot(d.observacoes) : undefined,
  });
  if (!parsed.success) return { erro: parsed.error.issues[0].message };

  const existentes = await db
    .select({ nome: fornecedores.nome })
    .from(fornecedores)
    .where(isNull(fornecedores.excluidoEm));
  if (existentes.some((e) => normalizarBusca(e.nome) === normalizarBusca(parsed.data.nome))) {
    return { erro: `Já existe um fornecedor ativo cadastrado com o nome "${parsed.data.nome}".` };
  }

  const condicoes = [
    Number(parsed.data.comissaoPct) > 0 ? `Comissão ${parsed.data.comissaoPct}%` : "",
    parsed.data.tarifaFixa > 0n ? `Tarifa fixa R$ ${(Number(parsed.data.tarifaFixa) / 100).toFixed(2).replace(".", ",")}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const contato = [parsed.data.contatoNome, parsed.data.contatoEmail].filter(Boolean).join(" · ");

  return {
    viagemId: null,
    alvo: {
      fornecedor: parsed.data.nome,
      tipos: parsed.data.tipos.join(", "),
      modalidade: ROTULO_MODALIDADE[parsed.data.modalidade],
      ...(condicoes ? { condicoes } : {}),
      ...(contato ? { contato } : {}),
    },
    dados: {
      ...parsed.data,
      // bigint não serializa em jsonb: guardar como texto de centavos e restaurar na execução.
      tarifaFixa: parsed.data.tarifaFixa.toString(),
    },
  };
}

export type ExtrasExecucaoSistema = { encerramentoDaily?: string; regras?: Regras };

/** Leituras pré-transação necessárias para evitar transação aninhada em `regrasVigentes()`. */
export async function carregarExtrasSistema(tipo: TipoAcaoSistema): Promise<ExtrasExecucaoSistema> {
  if (tipo === "sistema_gerar_daily") {
    return { encerramentoDaily: (await regrasVigentes()).valores.encerramentoDaily };
  }
  if (tipo === "sistema_adicionar_servico") {
    return { regras: (await regrasVigentes()).valores };
  }
  return {};
}

export type ResultadoExecucaoSistema =
  | {
      ok: true;
      link: string | null;
      caminhosRevalidar: string[];
      invalidarAvisos?: boolean;
      alvoAtualizado?: Record<string, string>;
    }
  | { ok: false; erro: string };

/**
 * Executa uma ação do sistema DENTRO da mesma transação que fecha `chat_acoes` (R-A7).
 * Reconfere todas as regras via núcleos transacionais; nunca chama serviço externo.
 */
export async function executarAcaoSistemaNa(
  tx: Transacao,
  usuario: UsuarioAtual,
  acao: ChatAcao,
  extras: ExtrasExecucaoSistema,
): Promise<ResultadoExecucaoSistema> {
  const dados = (acao.dados ?? {}) as Record<string, unknown>;
  const tipo = acao.tipo as TipoAcaoSistema;

  if (tipo === "sistema_criar_tarefa") {
    if (!acao.viagemId) return { ok: false, erro: "Viagem não encontrada." };
    const r = await criarTarefaNa(tx, usuario.id, acao.viagemId, {
      categoria: dados.categoria as CategoriaTarefa,
      dia: (dados.dia as string | null) ?? null,
      item: String(dados.item ?? ""),
      fazer: String(dados.fazer ?? ""),
      prazo: (dados.prazo as Prazo | null) ?? null,
      responsavel: (dados.responsavel as { tipo: "usuario"; id: string } | { tipo: "customer_care" } | null) ?? null,
      observacao: (dados.observacao as string | null) ?? null,
    });
    if (ehFalhaTarefa(r)) return { ok: false, erro: r.erro };
    return {
      ok: true,
      link: linkInternoSeguro(`/viagens/${acao.viagemId}/tarefas`),
      caminhosRevalidar: ["/tarefas", `/viagens/${acao.viagemId}/tarefas`],
    };
  }

  if (tipo === "sistema_concluir_tarefa") {
    const tarefaId = typeof dados.tarefaId === "string" ? dados.tarefaId : "";
    const r = await concluirTarefaNa(tx, usuario.id, tarefaId);
    if (ehFalhaTarefa(r)) return { ok: false, erro: r.erro };
    return {
      ok: true,
      link: linkInternoSeguro(`/viagens/${r.viagemId}/tarefas`),
      caminhosRevalidar: ["/tarefas", `/viagens/${r.viagemId}/tarefas`],
    };
  }

  if (tipo === "sistema_atribuir_tarefa") {
    const tarefaId = typeof dados.tarefaId === "string" ? dados.tarefaId : "";
    const r = await atribuirTarefaNa(tx, usuario.id, tarefaId, {
      atualizarResponsavel: Boolean(dados.atualizarResponsavel),
      responsavel: (dados.responsavel as { tipo: "usuario"; id: string } | { tipo: "customer_care" } | null) ?? null,
      atualizarPrazo: Boolean(dados.atualizarPrazo),
      prazo: (dados.prazo as Prazo | null) ?? null,
    });
    if (ehFalhaTarefa(r)) return { ok: false, erro: r.erro };
    return {
      ok: true,
      link: linkInternoSeguro(`/viagens/${r.viagemId}/tarefas`),
      caminhosRevalidar: ["/tarefas", `/viagens/${r.viagemId}/tarefas`],
    };
  }

  if (tipo === "sistema_gerar_daily") {
    const roteiroId = typeof dados.roteiroId === "string" ? dados.roteiroId : "";
    const data = typeof dados.data === "string" ? dados.data : "";
    const atualizadoEmEsperado = typeof dados.atualizadoEmEsperado === "string" ? dados.atualizadoEmEsperado : undefined;
    const r = await gerarDailyNaTransacao(tx, {
      roteiroId,
      data,
      usuarioId: usuario.id,
      encerramento: extras.encerramentoDaily ?? "",
      atualizadoEmEsperado,
    });
    if (ehFalhaDaily(r)) return { ok: false, erro: r.erro };
    return {
      ok: true,
      link: linkInternoSeguro(`/viagens/${r.viagemId}/dailies`),
      caminhosRevalidar: ["/dailies", `/viagens/${r.viagemId}/dailies`],
    };
  }

  if (tipo === "sistema_marcar_daily") {
    const dailyId = typeof dados.dailyId === "string" ? dados.dailyId : "";
    const para = dados.para === "enviado" ? "enviado" : "revisado";
    const estadoEsperado = dados.estadoEsperado === "gerado" || dados.estadoEsperado === "revisado" ? dados.estadoEsperado : null;
    const atualizadoEmEsperado =
      typeof dados.atualizadoEmEsperado === "string" && dados.atualizadoEmEsperado !== "" ? dados.atualizadoEmEsperado : null;
    if (!estadoEsperado || !atualizadoEmEsperado) {
      return { ok: false, erro: "Os dados desta proposta não são mais válidos. Peça de novo." };
    }
    const r = await mudarEstadoDailyNa(tx, usuario.id, dailyId, para, {
      estado: estadoEsperado,
      atualizadoEm: atualizadoEmEsperado,
    });
    if (ehFalhaDaily(r)) return { ok: false, erro: r.erro };
    return {
      ok: true,
      link: linkInternoSeguro(`/viagens/${r.viagemId}/dailies`),
      caminhosRevalidar: ["/dailies", `/viagens/${r.viagemId}/dailies`],
    };
  }

  if (tipo === "sistema_criar_comunicado") {
    const validado = comunicadoSchema.safeParse({
      setor: dados.setor,
      texto: dados.texto,
      passo: (dados.passo as string | null) ?? "",
    });
    if (!validado.success) return { ok: false, erro: validado.error.issues[0].message };
    await criarComunicadoNa(tx, usuario.id, validado.data);
    return {
      ok: true,
      link: linkInternoSeguro("/avisos"),
      caminhosRevalidar: ["/avisos"],
      invalidarAvisos: true,
    };
  }

  if (tipo === "sistema_resolver_comunicado") {
    const comunicadoId = typeof dados.comunicadoId === "string" ? dados.comunicadoId : "";
    const r = await resolverComunicadoNa(tx, usuario, comunicadoId);
    if (!r.ok) return { ok: false, erro: r.erro };
    return {
      ok: true,
      link: linkInternoSeguro("/avisos"),
      caminhosRevalidar: ["/avisos"],
      invalidarAvisos: true,
    };
  }

  if (tipo === "sistema_criar_viagem") {
    const clienteId = typeof dados.clienteId === "string" ? dados.clienteId : "";
    const passageiros = Array.isArray(dados.passageiros) ? (dados.passageiros as string[]) : [];
    const r = await criarViagemNa(
      tx,
      usuario.id,
      clienteId,
      {
        destino: String(dados.destino ?? ""),
        inicio: String(dados.inicio ?? ""),
        fim: String(dados.fim ?? ""),
        observacoes: (dados.observacoes as string | null) ?? null,
        internacional: Boolean(dados.internacional),
      },
      passageiros,
    );
    if ("erro" in r) return { ok: false, erro: r.erro };
    return {
      ok: true,
      link: linkInternoSeguro(`/viagens/${r.id}`),
      caminhosRevalidar: ["/viagens", `/viagens/${r.id}`],
      alvoAtualizado: { viagem: r.codigo },
    };
  }

  if (tipo === "sistema_adicionar_servico") {
    if (!acao.viagemId || !extras.regras) return { ok: false, erro: "Viagem ou regras indisponíveis." };
    const r = await criarItemViagemNa(
      tx,
      usuario.id,
      acao.viagemId,
      {
        tipo: dados.tipo as (typeof TIPOS_ITEM_ENTRADA)[number],
        servico: String(dados.servico ?? ""),
        cidade: (dados.cidade as string | null) ?? null,
        checkin: (dados.checkin as string | null) ?? null,
        checkout: (dados.checkout as string | null) ?? null,
        diarias: typeof dados.diarias === "number" ? dados.diarias : null,
      },
      extras.regras,
      { somenteEdicaoOuDevolvido: true },
    );
    if (ehFalhaItem(r)) return { ok: false, erro: r.erro };
    return {
      ok: true,
      link: linkInternoSeguro(`/viagens/${acao.viagemId}`),
      caminhosRevalidar: ["/viagens", `/viagens/${acao.viagemId}`],
    };
  }

  if (tipo === "sistema_registrar_negociacao") {
    if (!acao.viagemId) return { ok: false, erro: "Viagem não encontrada." };
    const motivoValidado = motivoNegociacaoSchema.safeParse(dados.motivo);
    if (!motivoValidado.success) return { ok: false, erro: motivoValidado.error.issues[0].message };
    const modoEsperado =
      dados.modoEsperado === "pre_venda" || dados.modoEsperado === "pos_venda" ? dados.modoEsperado : null;
    if (!modoEsperado) return { ok: false, erro: "Os dados desta proposta não são mais válidos. Peça de novo." };
    const r = await registrarNegociacaoNa(tx, usuario.id, acao.viagemId, motivoValidado.data, modoEsperado);
    if ("erro" in r) return { ok: false, erro: r.erro };
    return {
      ok: true,
      link: linkInternoSeguro(`/viagens/${acao.viagemId}`),
      caminhosRevalidar: ["/propostas", "/viagens", `/viagens/${acao.viagemId}`, "/avisos"],
    };
  }

  // sistema_criar_fornecedor
  const tarifaStr = typeof dados.tarifaFixa === "string" ? dados.tarifaFixa : "0";
  const r = await criarFornecedorNa(
    tx,
    usuario.id,
    {
      nome: String(dados.nome ?? ""),
      tipos: (dados.tipos as TipoServico[]) ?? [],
      cidade: (dados.cidade as string | null) ?? null,
      modalidade: dados.modalidade as Modalidade,
      comissaoPct: String(dados.comissaoPct ?? "0.000"),
      tarifaFixa: BigInt(tarifaStr),
      descontoAVista: (dados.descontoAVista as string | null) ?? null,
      operacaoFinanceiraOperadora: (dados.operacaoFinanceiraOperadora as string | null) ?? null,
      contatoNome: (dados.contatoNome as string | null) ?? null,
      contatoTelefone: null,
      contatoEmail: (dados.contatoEmail as string | null) ?? null,
      plantao: (dados.plantao as string | null) ?? null,
      observacoes: (dados.observacoes as string | null) ?? null,
    },
    { exigirNomeUnico: true },
  );
  if ("erro" in r) return { ok: false, erro: r.erro };
  return {
    ok: true,
    link: linkInternoSeguro(`/fornecedores/${r.id}`),
    caminhosRevalidar: ["/fornecedores", `/fornecedores/${r.id}`],
  };
}

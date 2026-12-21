import "server-only";
import { and, asc, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { SETORES, type Setor } from "@/domain/avisos";
import { normalizarBusca } from "@/domain/busca";
import { dataEmCuiaba } from "@/domain/clientes";
import { formatarPercentual, formatarReais } from "@/domain/dinheiro";
import { ROTULO_MODALIDADE, TIPOS_SERVICO, type TipoServico } from "@/domain/fornecedores";
import { consultarGuia, TOPICOS_GUIA, type TopicoGuia } from "@/domain/ia-guia";
import { protegerTexto } from "@/domain/ia-privacidade";
import { veCamadaEstrategica } from "@/domain/perfis";
import { ROTULO_IDIOMA } from "@/domain/roteiro";
import { dataBr, ROTULO_CATEGORIA, ROTULO_SITUACAO_TAREFA } from "@/domain/tarefas";
import { ErroAcesso, exigirPerfil, type UsuarioAtual } from "@/server/auth";
import { avisosDaCentral } from "@/server/avisos/central";
import { db } from "@/server/db/client";
import { fornecedores } from "@/server/db/schema";
import { configDrive } from "@/server/integracoes/config";
import type { FerramentaIA } from "@/server/integracoes/ia";
import { listarClientes, obterCliente } from "@/server/queries/clientes";
import { dailiesDaViagem, listarTarefas, responsaveisPossiveis, roteiroDaViagem, viagemPorCodigo } from "@/server/queries/operacao";
import { listarPropostas } from "@/server/queries/vendas";
import type { ContextoFerramenta, ResultadoExecucaoFerramenta } from "./ferramentas";

// Ferramentas gerais de leitura e guia de uso (todos os 5 perfis gerais; spec 2026-12-15 §4 e §5.1).
// R-A6: nenhum UUID interno sai daqui. R-A8: nenhum CPF, passaporte, RG, nascimento ou telefone sai daqui.

const MAX_TAREFAS = 30;
const MAX_DIAS_ROTEIRO = 30;
const MAX_TEXTO_ABERTURA = 1000;
const MAX_TEXTO_DAILY = 1500;
const MAX_CLIENTES = 20;
const MAX_FORNECEDORES = 20;
const MAX_AVISOS = 30;
const MAX_COMUNICADOS = 20;
const MAX_PROPOSTAS = 25;

const reais = (c: bigint | string) => formatarReais(typeof c === "string" ? BigInt(c) : c);
const pct = (p: string) => formatarPercentual(p);
const literal = (t: string) => t.replace(/[\\%_]/g, "\\$&");

const ROTULO_STATUS_ROTEIRO = {
  rascunho: "Rascunho",
  aguardando_cliente: "Aguardando cliente",
  aprovado: "Aprovado",
} as const;

export const FERRAMENTAS_LEITURA_GERAIS: FerramentaIA[] = [
  {
    name: "guia_do_sistema",
    description:
      "Consulta o guia oficial de como usar o sistema ECLAK (telas, passo a passo, regras de negócio e o que se faz no chat vs nas telas), já filtrado para o perfil de quem pergunta. Use sempre que perguntarem 'como faço...', 'onde fica...' ou sobre regras do sistema. " +
      'Com "todos" e sem busca, devolve só o índice (sem passos). Com um tópico e sem busca, devolve todas as entradas dele. Com busca, devolve até 6 entradas completas, das que casam mais palavras para as que casam menos, e avisa quantas ficaram de fora. Se vier vazio, tente uma palavra só ou um tópico.',
    input_schema: {
      type: "object",
      properties: {
        topico: {
          type: "string",
          enum: [...TOPICOS_GUIA],
          description: 'Tópico do guia ou "todos" para buscar em todos os módulos do perfil (sem busca, só o índice).',
        },
        busca: {
          type: "string",
          description: 'Uma ou mais palavras (ex.: "fatura", "reserva New Age"); basta uma casar. "" para não filtrar.',
        },
      },
      required: ["topico", "busca"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "buscar_tarefas",
    description:
      `Busca tarefas das viagens vendidas (até ${MAX_TAREFAS} e o total), incluindo o número 'ordem' usado para concluir ou atualizar a tarefa. ` +
      'Permite filtrar por visão ("minhas", "sem_responsavel" ou "todas"), situação ("abertas", "vencidas" ou "concluidas"), viagem/cliente e nome do responsável.',
    input_schema: {
      type: "object",
      properties: {
        visao: { type: "string", enum: ["minhas", "sem_responsavel", "todas"] },
        situacao: { type: "string", enum: ["abertas", "vencidas", "concluidas"] },
        viagem: { type: "string", description: 'Código da viagem (ECL-0001-01), nome do cliente ou "" para todas.' },
        responsavel: {
          type: "string",
          description: 'Nome da pessoa, "customer_care" ou "" para não filtrar (usado com visao "todas").',
        },
      },
      required: ["visao", "situacao", "viagem", "responsavel"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "consultar_roteiro_e_dailies",
    description:
      "Consulta o roteiro (status, idioma, fuso, abertura, hotéis e dias com cidade e atividades) e todos os dailies de uma viagem pelo código completo (ECL-0001-01), distinguindo data programada de envio (programadoParaEnviarEm) e data efetivamente enviada (enviadoEm).",
    input_schema: {
      type: "object",
      properties: {
        viagem: { type: "string", description: "Código completo da viagem (ex.: ECL-0001-01)." },
      },
      required: ["viagem"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "buscar_clientes",
    description:
      `Busca clientes cadastrados (não excluídos, até ${MAX_CLIENTES} e o total) por código (ECL-0001), grupo, nome ou aviso (documentos, aniversário ou pré-cadastro). Nunca devolve CPF, passaporte, nascimento ou telefone.`,
    input_schema: {
      type: "object",
      properties: {
        busca: { type: "string", description: 'Código, grupo ou nome; "" para listar sem filtro de texto.' },
        aviso: {
          type: "string",
          enum: ["", "documentos", "aniversario", "pre_cadastro"],
          description: '"" para todos, ou filtro de alerta do cliente.',
        },
      },
      required: ["busca", "aviso"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "ficha_do_cliente",
    description:
      "Detalhes de um cliente pelo código (ECL-0001): preferências de viagem, observações, alertas e pessoas cadastradas (com status booleano de CPF/passaporte e validade, sem números de documento nem telefone).",
    input_schema: {
      type: "object",
      properties: {
        codigo: { type: "string", description: "Código do cliente (ex.: ECL-0001)." },
      },
      required: ["codigo"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "buscar_fornecedores",
    description:
      `Busca fornecedores cadastrados (até ${MAX_FORNECEDORES} e o total) por nome, cidade e/ou tipo de serviço (sem telefone).`,
    input_schema: {
      type: "object",
      properties: {
        busca: { type: "string", description: 'Nome ou cidade; "" para não filtrar por texto.' },
        tipo: {
          type: "string",
          enum: ["", ...TIPOS_SERVICO],
          description: 'Tipo de serviço ou "" para todos.',
        },
      },
      required: ["busca", "tipo"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "listar_avisos",
    description:
      "Lista avisos automáticos abertos e comunicados da Central de Avisos visíveis para o perfil de quem pergunta.",
    input_schema: {
      type: "object",
      properties: {
        setor: {
          type: "string",
          enum: ["", "todos", ...SETORES],
          description: '"" para a visão padrão do perfil ("para mim"); Diretor pode informar um setor específico ou "todos".',
        },
      },
      required: ["setor"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: "listar_propostas",
    description:
      "Lista as propostas em andamento (aprovadas aguardando cliente, em ajustes solicitados pelo cliente e vendidas nos últimos 30 dias), respeitando o nível de acesso do perfil (dados financeiros e de conferência apenas para perfis com acesso financeiro/estratégico).",
    input_schema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
];

const textoAte100 = z.string().trim().max(100);

const ENTRADAS = {
  guia_do_sistema: z.object({ topico: z.enum(TOPICOS_GUIA), busca: textoAte100 }).strict(),
  buscar_tarefas: z
    .object({
      visao: z.enum(["minhas", "sem_responsavel", "todas"]),
      situacao: z.enum(["abertas", "vencidas", "concluidas"]),
      viagem: textoAte100,
      responsavel: textoAte100,
    })
    .strict(),
  consultar_roteiro_e_dailies: z.object({ viagem: z.string().trim().min(1).max(100) }).strict(),
  buscar_clientes: z
    .object({
      busca: textoAte100,
      aviso: z.enum(["", "documentos", "aniversario", "pre_cadastro"]),
    })
    .strict(),
  ficha_do_cliente: z.object({ codigo: z.string().trim().min(1).max(40) }).strict(),
  buscar_fornecedores: z
    .object({
      busca: textoAte100,
      tipo: z.enum(["", ...TIPOS_SERVICO]),
    })
    .strict(),
  listar_avisos: z.object({ setor: z.enum(["", "todos", ...SETORES]) }).strict(),
  listar_propostas: z.object({}).strict(),
};

type NomeLeituraGeral = keyof typeof ENTRADAS;

export function ehLeituraGeral(nome: string): nome is NomeLeituraGeral {
  return nome in ENTRADAS;
}

class ErroConsulta extends Error {}

async function executarBuscarTarefas(entrada: {
  visao: "minhas" | "sem_responsavel" | "todas";
  situacao: "abertas" | "vencidas" | "concluidas";
  viagem: string;
  responsavel: string;
}) {
  let responsavelFiltro: string | undefined;
  const visaoQuery = entrada.visao === "minhas" ? "minhas" : "todas";

  if (entrada.visao === "sem_responsavel") {
    responsavelFiltro = "ninguem";
  } else if (visaoQuery === "todas" && entrada.responsavel !== "") {
    const norm = normalizarBusca(entrada.responsavel);
    if (norm === "customer_care" || norm === "customer care") {
      responsavelFiltro = "customer_care";
    } else if (norm === "ninguem" || norm === "sem responsavel") {
      responsavelFiltro = "ninguem";
    } else {
      const usuarios = await responsaveisPossiveis();
      const exatos = usuarios.filter((u) => normalizarBusca(u.nome) === norm);
      const casados = exatos.length > 0 ? exatos : usuarios.filter((u) => normalizarBusca(u.nome).includes(norm));
      if (casados.length === 0) {
        throw new ErroConsulta(
          `Nenhum responsável ativo encontrado para "${entrada.responsavel}". Ativos: ${usuarios.map((u) => u.nome).join(", ") || "nenhum"}.`,
        );
      }
      if (casados.length > 1) {
        throw new ErroConsulta(
          `Mais de um responsável combina com "${entrada.responsavel}": ${casados.map((u) => u.nome).join(", ")}. Informe o nome completo.`,
        );
      }
      responsavelFiltro = casados[0].id;
    }
  }

  const lista = await listarTarefas({
    visao: visaoQuery,
    situacao: entrada.situacao,
    ...(responsavelFiltro ? { responsavel: responsavelFiltro } : {}),
    ...(entrada.viagem ? { viagem: entrada.viagem } : {}),
  });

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
      responsavel:
        t.responsavel?.tipo === "customer_care"
          ? "Customer Care"
          : t.responsavel?.tipo === "usuario"
            ? t.responsavel.nome
            : null,
      customerCare: t.responsavel?.tipo === "customer_care",
      observacao: t.observacao,
    })),
  };
}

async function executarRoteiroEDailies(entrada: { viagem: string }) {
  const v = await viagemPorCodigo(entrada.viagem);
  if (!v) throw new ErroConsulta(`Viagem ${entrada.viagem} não encontrada (use o código completo, como ECL-0001-01).`);
  const [rot, dai] = await Promise.all([roteiroDaViagem(v.id), dailiesDaViagem(v.id)]);
  if (!rot || !dai) throw new ErroConsulta(`Viagem ${entrada.viagem} não encontrada.`);

  const r = rot.roteiro;
  const cidadePorData = new Map(dai.dias.map((d) => [d.data, d.cidade]));
  return {
    viagem: v.codigo,
    cliente: v.cliente,
    destino: rot.cabecalho.destino,
    inicio: rot.cabecalho.inicio,
    fim: rot.cabecalho.fim,
    vendida: rot.cabecalho.vendida,
    roteiro: r
      ? {
          status: ROTULO_STATUS_ROTEIRO[r.status],
          idioma: ROTULO_IDIOMA[r.idioma],
          fuso: r.fuso,
          abertura: r.abertura.slice(0, MAX_TEXTO_ABERTURA),
          totalDias: r.conteudo.dias.length,
          hoteis: r.conteudo.hoteis.map((h) => ({ cidade: h.cidade, nome: h.nome, entrada: h.entrada, saida: h.saida })),
          dias: r.conteudo.dias.slice(0, MAX_DIAS_ROTEIRO).map((d) => ({
            data: d.data,
            cidade: cidadePorData.get(d.data) ?? rot.cabecalho.destino,
            titulo: d.titulo,
            atividades: d.itens.map((i) => ({ hora: i.hora, titulo: i.titulo })),
          })),
        }
      : null,
    totalDailies: dai.dias.length,
    dailies: dai.dias.slice(0, MAX_DIAS_ROTEIRO).map((d) => ({
      data: d.data,
      dia: d.rotuloDia,
      cidade: d.cidade,
      trocaDeHotel: d.troca,
      programadoParaEnviarEm: d.dataEnvio,
      enviadoEm: d.daily?.enviadoEm ? dataBr(dataEmCuiaba(new Date(d.daily.enviadoEm))) : null,
      enviadoPor: d.daily?.enviadoPor ?? null,
      situacao: d.estado.rotulo,
      plantao: d.daily?.plantao?.nome ?? null,
      texto: d.daily?.texto ? d.daily.texto.slice(0, MAX_TEXTO_DAILY) : null,
    })),
  };
}

async function executarBuscarClientes(entrada: { busca: string; aviso: "" | "documentos" | "aniversario" | "pre_cadastro" }) {
  const lista = await listarClientes({
    ...(entrada.busca ? { busca: entrada.busca } : {}),
    ...(entrada.aviso ? { aviso: entrada.aviso } : {}),
  });
  return {
    total: lista.length,
    clientes: lista.slice(0, MAX_CLIENTES).map((c) => ({
      codigo: c.codigo,
      grupo: c.grupo,
      tipo: c.tipo,
      titular: c.titular,
      acompanhantes: c.acompanhantes,
      email: c.email,
      preCadastro: c.preCadastro,
      alertas: c.alertas.map((a) => a.texto),
    })),
  };
}

async function executarFichaDoCliente(entrada: { codigo: string }) {
  const alvo = entrada.codigo.trim().toUpperCase();
  const lista = await listarClientes({ busca: alvo });
  const achado = lista.find((c) => c.codigo.toUpperCase() === alvo) ?? (lista.length === 1 ? lista[0] : null);
  if (!achado) throw new ErroConsulta(`Cliente ${entrada.codigo} não encontrado (use o código, como ECL-0001).`);
  const ficha = await obterCliente(achado.id);
  if (!ficha || ficha.excluidoEm) throw new ErroConsulta(`Cliente ${entrada.codigo} não encontrado.`);
  return {
    codigo: ficha.codigo,
    grupo: ficha.grupo,
    tipo: ficha.tipo,
    email: ficha.email,
    preCadastro: ficha.preCadastro,
    clienteDesde: ficha.clienteDesde,
    preferencias: {
      quarto: ficha.prefQuarto,
      alimentacao: ficha.prefAlimentacao,
      assento: ficha.prefAssento,
    },
    observacoes: ficha.observacoes,
    alertas: ficha.alertas.map((a) => a.texto),
    pessoas: ficha.pessoas.map((p) => ({
      nome: p.nome,
      titular: p.titular,
      parentesco: p.parentesco,
      temCpf: Boolean(p.cpf),
      temPassaporte: Boolean(p.passaporte),
      validadePassaporte: p.validadePassaporte,
    })),
    foraDaViagem: ficha.foraDaViagem,
  };
}

async function executarBuscarFornecedores(entrada: { busca: string; tipo: "" | TipoServico }) {
  await exigirPerfil();
  const condicoes = [isNull(fornecedores.excluidoEm)];
  if (entrada.busca) {
    const padrao = `%${literal(entrada.busca)}%`;
    condicoes.push(
      sql`(extensions.unaccent(${fornecedores.nome}) ilike extensions.unaccent(${padrao}) or extensions.unaccent(coalesce(${fornecedores.cidade}, '')) ilike extensions.unaccent(${padrao}))`,
    );
  }
  if (entrada.tipo) condicoes.push(sql`${entrada.tipo} = any(${fornecedores.tipos})`);
  const linhas = await db
    .select({
      nome: fornecedores.nome,
      tipos: fornecedores.tipos,
      cidade: fornecedores.cidade,
      modalidade: fornecedores.modalidade,
      comissaoPct: fornecedores.comissaoPct,
      tarifaFixa: fornecedores.tarifaFixa,
      descontoAVista: fornecedores.descontoAVista,
      contatoNome: fornecedores.contatoNome,
      contatoEmail: fornecedores.contatoEmail,
      plantao: fornecedores.plantao,
      observacoes: fornecedores.observacoes,
    })
    .from(fornecedores)
    .where(and(...condicoes))
    .orderBy(asc(fornecedores.nome));

  return {
    total: linhas.length,
    fornecedores: linhas.slice(0, MAX_FORNECEDORES).map((f) => ({
      nome: f.nome,
      tipos: f.tipos,
      cidade: f.cidade,
      modalidade: ROTULO_MODALIDADE[f.modalidade],
      comissaoPct: pct(f.comissaoPct),
      tarifaFixa: f.tarifaFixa > 0n ? reais(f.tarifaFixa) : null,
      descontoAVista: f.descontoAVista,
      contatoNome: f.contatoNome,
      contatoEmail: f.contatoEmail,
      plantao: f.plantao,
      observacoes: f.observacoes,
    })),
  };
}

async function executarListarAvisos(entrada: { setor: "" | "todos" | Setor }) {
  const { abertos, comunicados } = await avisosDaCentral(entrada.setor ? { setor: entrada.setor } : {});
  return {
    totalAbertos: abertos.length,
    abertos: abertos.slice(0, MAX_AVISOS).map((a) => ({
      setor: a.setor,
      tipo: a.tipo,
      titulo: a.titulo,
      detalhe: a.detalhe,
      passo: a.passo,
      dispensavel: a.dispensavel,
    })),
    totalComunicados: comunicados.length,
    comunicados: comunicados.slice(0, MAX_COMUNICADOS).map((c) => ({
      setor: c.setor,
      texto: c.texto,
      passo: c.passo,
      por: c.por,
      criadoEm: dataBr(dataEmCuiaba(c.criadoEm)),
    })),
  };
}

async function executarListarPropostas(usuario: UsuarioAtual) {
  const lista = await listarPropostas();
  const estrategico = veCamadaEstrategica(usuario.perfil);
  return {
    total: lista.length,
    propostas: lista.slice(0, MAX_PROPOSTAS).map((p) => ({
      codigo: p.codigo,
      cliente: p.cliente,
      destino: p.destino,
      inicio: p.inicio,
      fim: p.fim,
      passageiros: p.passageiros,
      consultor: p.consultor,
      estado: p.estado === "aguardando" ? "Aguardando cliente" : p.estado === "ajustes" ? "Ajustes do cliente" : "Vendida",
      versao: p.numeroVersao,
      notaCliente: p.notaCliente,
      ...(estrategico
        ? {
            forma: p.forma,
            valorAoCliente: reais(p.precoCliente),
            ...(p.estado === "vendida" ? { conferidaPeloFinanceiro: p.conferencia.conferidaEm !== null } : {}),
          }
        : {}),
    })),
  };
}

export async function executarLeituraGeral(
  nome: NomeLeituraGeral,
  entrada: unknown,
  ctx: ContextoFerramenta,
): Promise<ResultadoExecucaoFerramenta> {
  const v = ENTRADAS[nome].safeParse(entrada);
  if (!v.success) return { conteudo: `Entrada inválida para ${nome}.`, erro: true };

  try {
    let saida: unknown;
    switch (nome) {
      case "guia_do_sistema":
        saida = consultarGuia(ctx.usuario.perfil, v.data as { topico: TopicoGuia; busca: string }, {
          driveAtivo: configDrive() !== null,
        });
        break;
      case "buscar_tarefas":
        saida = await executarBuscarTarefas(
          v.data as {
            visao: "minhas" | "sem_responsavel" | "todas";
            situacao: "abertas" | "vencidas" | "concluidas";
            viagem: string;
            responsavel: string;
          },
        );
        break;
      case "consultar_roteiro_e_dailies":
        saida = await executarRoteiroEDailies(v.data as { viagem: string });
        break;
      case "buscar_clientes":
        saida = await executarBuscarClientes(
          v.data as { busca: string; aviso: "" | "documentos" | "aniversario" | "pre_cadastro" },
        );
        break;
      case "ficha_do_cliente":
        saida = await executarFichaDoCliente(v.data as { codigo: string });
        break;
      case "buscar_fornecedores":
        saida = await executarBuscarFornecedores(v.data as { busca: string; tipo: "" | TipoServico });
        break;
      case "listar_avisos":
        saida = await executarListarAvisos(v.data as { setor: "" | "todos" | Setor });
        break;
      case "listar_propostas":
        saida = await executarListarPropostas(ctx.usuario);
        break;
    }

    return {
      conteudo: JSON.stringify(saida, (_k, val) => (typeof val === "string" ? protegerTexto(val, ctx.conhecidos) : val)),
      erro: false,
    };
  } catch (e) {
    if (e instanceof ErroConsulta) return { conteudo: protegerTexto(e.message, ctx.conhecidos), erro: true };
    if (e instanceof ErroAcesso) return { conteudo: "Sem permissão para esta consulta.", erro: true };
    console.error("Erro na ferramenta geral do chat", { ferramenta: nome, code: (e as { code?: string } | null)?.code });
    return { conteudo: "Não foi possível consultar agora.", erro: true };
  }
}

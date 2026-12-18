import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import {
  ehIntegracaoFila,
  INTEGRACOES,
  INTEGRACOES_FILA,
  linkHttps,
  rotuloDoErro,
  type ClasseErro,
  type Integracao,
  type IntegracaoFila,
  type SituacaoEnvio,
} from "@/domain/integracoes";
import { formatarCodigoViagem } from "@/domain/viagens";
import { exigirPerfil } from "@/server/auth";
import { db } from "@/server/db/client";
import { auditoria, clientes, conectorConcessoes, integracaoEnvios, usuarios, viagens } from "@/server/db/schema";
import { estadoIntegracao } from "@/server/integracoes/config";
import { temTesteDeConexao } from "@/server/integracoes/testes";

// Admin › Integrações: estado real de cada integração (pelo ambiente, só os NOMES do que falta), último teste de
// conexão (auditoria `integracoes`) e a fila de envios. Nada de payload nem segredo sai daqui. Envios antigos do
// Trello (removido em 04/12/2026) ficam no banco e não aparecem: a lista só traz `INTEGRACOES_FILA`.

const NOMES: Record<Integracao, { nome: string; descricao: string }> = {
  drive: {
    nome: "Google Drive",
    descricao: "Cria a pasta da viagem vendida com as subpastas Público e Uso interno.",
  },
  ia: {
    nome: "IA",
    descricao: "Reescreve textos do roteiro e responde no chat, respeitando o nível de acesso de quem pergunta.",
  },
  hotelaria: {
    nome: "Expedia TAAP: busca de hotelaria",
    descricao: "Busca de hotelaria direto na plataforma.",
  },
  wooba_aereo: {
    nome: "Sakura (Wooba): busca de voos",
    descricao: "Busca voos e tarifas reais pela API Aéreo da Wooba, usada pela Sakura.",
  },
  wooba_vendas: {
    nome: "Sakura (Wooba): vendas",
    descricao: "Lê as vendas feitas no SakuraClick pela API Sales da Wooba e recebe os avisos de mudança.",
  },
  infotera_newage: {
    nome: "Infotera: reservas da New Age",
    descricao: "Vincula às viagens as reservas feitas no portal da New Age (Infotravel). Só leitura.",
  },
  conector_claude: {
    nome: "Conector do Claude",
    descricao: "Permite que o Claude de cada pessoa leia viagens e salve pesquisas de hotéis.",
  },
  agendador: {
    nome: "Agendador",
    descricao: "Chama o sistema em horários fixos para mandar o que ficou na fila e gerar os dailies.",
  },
};

export type UltimoTeste = { ok: boolean; em: Date; classe: ClasseErro | null };

export type CartaoIntegracao = {
  integracao: Integracao;
  nome: string;
  descricao: string;
  estado: { configurada: boolean; faltam: string[] };
  /** Tem botão "Testar conexão" (quando ligada). */
  testavel: boolean;
  ultimoTeste: UltimoTeste | null;
};

export type EnvioLista = {
  id: string;
  integracao: IntegracaoFila;
  tipo: string;
  viagem: { id: string; codigo: string; cliente: string } | null;
  situacao: SituacaoEnvio;
  tentativas: number;
  /** Rótulo do último erro (ou da espera); null sem erro. */
  erro: string | null;
  status: number | null;
  proximaEm: Date;
  criadoEm: Date;
  enviadoEm: Date | null;
  /** Pasta criada (só https). */
  link: string | null;
};

export type Integracoes = {
  cartoes: CartaoIntegracao[];
  fila: { pendentes: EnvioLista[]; falhas: EnvioLista[]; enviadosRecentes: EnvioLista[] };
};

const LIMITE_LISTA = 50;
const LIMITE_ENVIADOS = 10;

function ultimoTesteDe(depois: unknown, em: Date): UltimoTeste | null {
  const d = depois as { ok?: unknown; classe?: unknown } | null;
  if (typeof d?.ok !== "boolean") return null;
  return { ok: d.ok, em, classe: d.ok ? null : ((typeof d.classe === "string" ? d.classe : "servidor") as ClasseErro) };
}

async function ultimosTestes(): Promise<Map<string, UltimoTeste>> {
  const linhas = await db
    .selectDistinctOn([auditoria.registroId], { registroId: auditoria.registroId, depois: auditoria.depois, em: auditoria.em })
    .from(auditoria)
    .where(and(eq(auditoria.tabela, "integracoes"), inArray(auditoria.registroId, [...INTEGRACOES])))
    .orderBy(auditoria.registroId, desc(auditoria.em), desc(auditoria.id));
  const m = new Map<string, UltimoTeste>();
  for (const l of linhas) {
    const t = ultimoTesteDe(l.depois, l.em);
    if (t) m.set(l.registroId, t);
  }
  return m;
}

const t = integracaoEnvios;

async function envios(situacoes: SituacaoEnvio[], ordem: "proxima" | "criado" | "enviado", limite: number): Promise<EnvioLista[]> {
  const ordenar = { proxima: [asc(t.proximaEm)], criado: [desc(t.criadoEm)], enviado: [desc(t.enviadoEm)] }[ordem];
  const linhas = await db
    .select({
      id: t.id,
      integracao: t.integracao,
      tipo: t.tipo,
      situacao: t.situacao,
      tentativas: t.tentativas,
      ultimoErro: t.ultimoErro,
      resultado: t.resultado,
      proximaEm: t.proximaEm,
      criadoEm: t.criadoEm,
      enviadoEm: t.enviadoEm,
      viagemId: viagens.id,
      seq: viagens.seq,
      clienteCodigo: clientes.codigo,
      grupo: clientes.grupo,
    })
    .from(t)
    .leftJoin(viagens, eq(viagens.id, t.viagemId))
    .leftJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(and(inArray(t.situacao, situacoes), inArray(t.integracao, [...INTEGRACOES_FILA])))
    .orderBy(...ordenar, asc(t.id))
    .limit(limite);
  const lista: EnvioLista[] = [];
  for (const l of linhas) {
    // O `where` já deixa de fora o que não é de `INTEGRACOES_FILA`; aqui só estreita o tipo.
    if (!ehIntegracaoFila(l.integracao)) continue;
    const r = l.resultado as { link?: unknown } | null;
    lista.push({
      id: l.id,
      integracao: l.integracao,
      tipo: l.tipo,
      viagem:
        l.viagemId && l.seq !== null && l.clienteCodigo !== null
          ? { id: l.viagemId, codigo: formatarCodigoViagem(l.clienteCodigo, l.seq), cliente: l.grupo ?? "" }
          : null,
      situacao: l.situacao,
      tentativas: l.tentativas,
      erro: rotuloDoErro(l.ultimoErro),
      status: l.ultimoErro?.status ?? null,
      proximaEm: l.proximaEm,
      criadoEm: l.criadoEm,
      enviadoEm: l.enviadoEm,
      link: l.situacao === "enviado" ? linkHttps(r?.link) : null,
    });
  }
  return lista;
}

/** Só o Diretor; lança "Sem permissão" nos demais. */
export async function obterIntegracoes(): Promise<Integracoes> {
  await exigirPerfil("diretor");
  const [testes, pendentes, falhas, enviadosRecentes] = await Promise.all([
    ultimosTestes(),
    envios(["pendente", "enviando"], "proxima", LIMITE_LISTA),
    envios(["falhou"], "criado", LIMITE_LISTA),
    envios(["enviado"], "enviado", LIMITE_ENVIADOS),
  ]);
  const cartoes = INTEGRACOES.map((i) => ({
    integracao: i,
    ...NOMES[i],
    estado: estadoIntegracao(i),
    testavel: temTesteDeConexao(i),
    ultimoTeste: testes.get(i) ?? null,
  }));
  return { cartoes, fila: { pendentes, falhas, enviadosRecentes } };
}

export type ConexaoConector = {
  id: string;
  pessoa: string;
  /** false: a pessoa foi desativada. A conexão continua listada (revogar ainda importa se ela for reativada). */
  ativo: boolean;
  desde: Date;
  ultimoUso: Date | null;
  expiraEm: Date;
};

/** Conexões vivas do Conector do Claude (R-C12): não revogadas e não vencidas. Só o Diretor; nunca token nem hash. */
export async function conexoesDoConector(): Promise<ConexaoConector[]> {
  await exigirPerfil("diretor");
  const c = conectorConcessoes;
  return db
    .select({
      id: c.id,
      pessoa: usuarios.nome,
      ativo: usuarios.ativo,
      desde: c.criadaEm,
      ultimoUso: c.ultimoUsoEm,
      expiraEm: c.expiraEm,
    })
    .from(c)
    .innerJoin(usuarios, eq(usuarios.id, c.usuarioId))
    .where(and(isNull(c.revogadaEm), gt(c.expiraEm, new Date())))
    .orderBy(desc(c.criadaEm), asc(c.id));
}

import "server-only";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { dataEmCuiaba } from "@/domain/clientes";
import { dataBr, type Prazo, type tarefaSchema } from "@/domain/tarefas";
import { registrarAuditoria } from "@/server/auditoria";
import type { Transacao } from "@/server/db/client";
import { tarefas, usuarios, viagens } from "@/server/db/schema";
import { colunasDoPrazo, travarOrdemTarefasNa } from "./tarefas-automaticas";

// Núcleo transacional de tarefas (server-only, sem `comPerfil`), compartilhado por `src/server/actions/tarefas.ts`
// e pelas ações do chat (`src/server/ia/acoes-sistema.ts`).

export type FalhaTarefa = { ok: false; erro: string; campos?: Record<string, string>; conflito?: true };
export type TarefaLinhaDb = typeof tarefas.$inferSelect;
export type TarefaValidada = ReturnType<typeof tarefaSchema.parse>;

export const VIAGEM_NAO_ENCONTRADA: FalhaTarefa = { ok: false, erro: "Viagem não encontrada" };
export const NAO_VENDIDA: FalhaTarefa = { ok: false, erro: "A viagem ainda não foi vendida" };
export const NAO_ENCONTRADA: FalhaTarefa = { ok: false, erro: "Tarefa não encontrada" };
export const NAO_CONCLUIDA: FalhaTarefa = { ok: false, erro: "A tarefa não está concluída" };
const MSG_RESPONSAVEL = "Escolha um responsável ativo";
export const RESPONSAVEL_INATIVO: FalhaTarefa = { ok: false, erro: MSG_RESPONSAVEL, campos: { responsavel: MSG_RESPONSAVEL } };
export const CONCORRENCIA: FalhaTarefa = {
  ok: false,
  erro: "Esta tarefa foi alterada por outra pessoa. Recarregue a página.",
  conflito: true,
};

export const ehFalhaTarefa = (x: unknown): x is FalhaTarefa => typeof x === "object" && x !== null && "ok" in x;

export const semIdTarefa = (t: TarefaLinhaDb) => Object.fromEntries(Object.entries(t).filter(([k]) => k !== "id"));

/** Viagem não excluída e vendida (sem lock: a venda não se desfaz). */
export async function viagemVendidaNa(tx: Transacao, viagemId: string) {
  const [v] = await tx
    .select({ id: viagens.id, status: viagens.status, consultorId: viagens.consultorId, inicio: viagens.inicio, vendidaEm: viagens.vendidaEm })
    .from(viagens)
    .where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm)));
  if (!v) return VIAGEM_NAO_ENCONTRADA;
  if (v.status !== "vendida") return NAO_VENDIDA;
  return v;
}

/** Tarefa não excluída, travada, de viagem vendida. */
export async function travarTarefaNa(tx: Transacao, id: string): Promise<TarefaLinhaDb | FalhaTarefa> {
  const [t] = await tx
    .select()
    .from(tarefas)
    .where(and(eq(tarefas.id, id), isNull(tarefas.excluidoEm)))
    .for("update");
  if (!t) return NAO_ENCONTRADA;
  const v = await viagemVendidaNa(tx, t.viagemId);
  if (ehFalhaTarefa(v)) return v;
  return t;
}

async function validarResponsavelAtivo(tx: Transacao, responsavel: TarefaValidada["responsavel"]): Promise<FalhaTarefa | null> {
  if (responsavel?.tipo !== "usuario") return null;
  const [u] = await tx
    .select({ id: usuarios.id })
    .from(usuarios)
    .where(and(eq(usuarios.id, responsavel.id), eq(usuarios.ativo, true), ne(usuarios.perfil, "roteiros")));
  return u ? null : RESPONSAVEL_INATIVO;
}

/** Colunas gravadas a partir da entrada validada; o responsável usuário tem de estar ativo. */
export async function colunasDaEntradaTarefa(tx: Transacao, e: TarefaValidada) {
  const falhaResp = await validarResponsavelAtivo(tx, e.responsavel);
  if (falhaResp) return falhaResp;
  return {
    categoria: e.categoria,
    dia: e.dia,
    item: e.item,
    fazer: e.fazer,
    ...colunasDoPrazo(e.prazo),
    responsavelId: e.responsavel?.tipo === "usuario" ? e.responsavel.id : null,
    customerCare: e.responsavel?.tipo === "customer_care",
    observacao: e.observacao,
  };
}

/** Cria uma tarefa manual na viagem vendida, depois da última, e audita na mesma transação. */
export async function criarTarefaNa(
  tx: Transacao,
  usuarioId: string,
  viagemId: string,
  dados: TarefaValidada,
): Promise<{ id: string; ordem: number } | FalhaTarefa> {
  const v = await viagemVendidaNa(tx, viagemId);
  if (ehFalhaTarefa(v)) return v;
  const campos = await colunasDaEntradaTarefa(tx, dados);
  if (ehFalhaTarefa(campos)) return campos;
  await travarOrdemTarefasNa(tx, viagemId);
  const [max] = await tx
    .select({ n: sql<number>`coalesce(max(${tarefas.ordem}), 0)::int` })
    .from(tarefas)
    .where(eq(tarefas.viagemId, viagemId));
  const agora = new Date();
  const [t] = await tx
    .insert(tarefas)
    .values({ viagemId, ...campos, ordem: max.n + 1, origem: "manual", criadoPor: usuarioId, criadoEm: agora, atualizadoEm: agora })
    .returning();
  await registrarAuditoria(tx, { usuarioId, tabela: "tarefas", registroId: t.id, acao: "criar", depois: semIdTarefa(t) });
  return { id: t.id, ordem: t.ordem };
}

/** Conclui uma tarefa aberta (trava `for update`, recusa se já concluída e audita só os campos mudados). */
export async function concluirTarefaNa(
  tx: Transacao,
  usuarioId: string,
  tarefaId: string,
): Promise<{ viagemId: string } | FalhaTarefa> {
  const t = await travarTarefaNa(tx, tarefaId);
  if (ehFalhaTarefa(t)) return t;
  if (t.concluidaEm) {
    const [quem] = t.concluidaPor
      ? await tx.select({ nome: usuarios.nome }).from(usuarios).where(eq(usuarios.id, t.concluidaPor))
      : [];
    return {
      ok: false,
      erro: `Tarefa já concluída por ${quem?.nome ?? "outra pessoa"} em ${dataBr(dataEmCuiaba(t.concluidaEm))}`,
    };
  }
  const depois = { concluidaEm: new Date(), concluidaPor: usuarioId };
  await tx.update(tarefas).set(depois).where(eq(tarefas.id, tarefaId));
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "tarefas",
    registroId: tarefaId,
    acao: "alterar",
    antes: { concluidaEm: t.concluidaEm, concluidaPor: t.concluidaPor },
    depois,
  });
  return { viagemId: t.viagemId };
}

/** Atualiza responsável e/ou prazo de uma tarefa aberta e audita na mesma transação. */
export async function atribuirTarefaNa(
  tx: Transacao,
  usuarioId: string,
  tarefaId: string,
  mudanca: {
    atualizarResponsavel: boolean;
    responsavel: TarefaValidada["responsavel"];
    atualizarPrazo: boolean;
    prazo: Prazo | null;
  },
): Promise<{ viagemId: string } | FalhaTarefa> {
  const t = await travarTarefaNa(tx, tarefaId);
  if (ehFalhaTarefa(t)) return t;
  if (t.concluidaEm) {
    return { ok: false, erro: "Esta tarefa já foi concluída e não pode ser atualizada pelo chat." };
  }
  if (mudanca.atualizarResponsavel) {
    const falhaResp = await validarResponsavelAtivo(tx, mudanca.responsavel);
    if (falhaResp) return falhaResp;
  }
  const campos: Partial<TarefaLinhaDb> = { atualizadoEm: new Date() };
  if (mudanca.atualizarResponsavel) {
    campos.responsavelId = mudanca.responsavel?.tipo === "usuario" ? mudanca.responsavel.id : null;
    campos.customerCare = mudanca.responsavel?.tipo === "customer_care";
  }
  if (mudanca.atualizarPrazo) {
    Object.assign(campos, colunasDoPrazo(mudanca.prazo));
  }
  const [depois] = await tx.update(tarefas).set(campos).where(eq(tarefas.id, tarefaId)).returning();
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "tarefas",
    registroId: tarefaId,
    acao: "alterar",
    antes: semIdTarefa(t),
    depois: semIdTarefa(depois),
  });
  return { viagemId: t.viagemId };
}

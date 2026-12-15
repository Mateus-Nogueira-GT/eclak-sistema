"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import type { ZodError } from "zod";
import { dataEmCuiaba } from "@/domain/clientes";
import { tarefaSchema, tarefasDaVenda, type TarefaEntrada } from "@/domain/tarefas";
import { comPerfil, ehUuid, errosDeCampo } from "@/server/acesso";
import { registrarAuditoria } from "@/server/auditoria";
import { db, type Transacao } from "@/server/db/client";
import { tarefas } from "@/server/db/schema";
import { criarTarefasAutomaticas } from "@/server/operacao/tarefas-automaticas";
import {
  colunasDaEntradaTarefa,
  CONCORRENCIA,
  concluirTarefaNa,
  criarTarefaNa,
  ehFalhaTarefa as ehFalha,
  NAO_CONCLUIDA,
  NAO_ENCONTRADA,
  semIdTarefa as semId,
  travarTarefaNa as travarTarefa,
  VIAGEM_NAO_ENCONTRADA,
  viagemVendidaNa as viagemVendida,
  type FalhaTarefa as Falha,
  type TarefaLinhaDb,
} from "@/server/operacao/tarefas-nucleo";

// Só as Server Actions são exportadas (todo export de um arquivo "use server" vira endpoint).
// Qualquer usuário ativo (os cinco perfis). Toda escrita lê a tarefa `for update` e audita na mesma transação.

/** Erro de banco inesperado: loga só o código (sem parâmetros) e relança genérico. */
function erroDeBanco(mensagem: string, e: unknown): Error {
  const x = e as { code?: string; cause?: { code?: string } } | null;
  console.error(mensagem, { code: x?.cause?.code ?? x?.code });
  return new Error(mensagem);
}

function falhaDeValidacao(erro: ZodError): Falha {
  return { ok: false, erro: erro.issues[0].message, campos: errosDeCampo(erro) };
}

function revalidar(viagemId: string) {
  revalidatePath("/tarefas");
  revalidatePath(`/viagens/${viagemId}/tarefas`);
}

/** Nova tarefa manual na viagem vendida, depois da última. */
export async function criarTarefa(viagemId: string, dados: TarefaEntrada): Promise<{ ok: true; id: string } | Falha> {
  return comPerfil([], async (usuario) => {
    if (!ehUuid(viagemId)) return VIAGEM_NAO_ENCONTRADA;
    const p = tarefaSchema.safeParse(dados);
    if (!p.success) return falhaDeValidacao(p.error);

    let r: { id: string; ordem: number } | Falha;
    try {
      r = await db.transaction((tx) => criarTarefaNa(tx, usuario.id, viagemId, p.data));
    } catch (x) {
      throw erroDeBanco("Erro ao criar a tarefa", x);
    }
    if (ehFalha(r)) return r;
    revalidar(viagemId);
    return { ok: true, id: r.id };
  });
}

/** Edita a tarefa (também as automáticas) se ninguém a alterou desde `atualizadoEmEsperado` (ISO). */
export async function editarTarefa(
  id: string,
  dados: TarefaEntrada,
  atualizadoEmEsperado: string,
): Promise<{ ok: true; id: string } | Falha> {
  return comPerfil([], async (usuario) => {
    if (!ehUuid(id)) return NAO_ENCONTRADA;
    const p = tarefaSchema.safeParse(dados);
    if (!p.success) return falhaDeValidacao(p.error);

    let r: { viagemId: string } | Falha;
    try {
      r = await db.transaction(async (tx) => {
        const t = await travarTarefa(tx, id);
        if (ehFalha(t)) return t;
        if (!atualizadoEmEsperado || new Date(atualizadoEmEsperado).getTime() !== t.atualizadoEm.getTime()) return CONCORRENCIA;
        const campos = await colunasDaEntradaTarefa(tx, p.data);
        if (ehFalha(campos)) return campos;
        const [depois] = await tx
          .update(tarefas)
          .set({ ...campos, atualizadoEm: new Date() })
          .where(eq(tarefas.id, id))
          .returning();
        await registrarAuditoria(tx, { usuarioId: usuario.id, tabela: "tarefas", registroId: id, acao: "alterar", antes: semId(t), depois: semId(depois) });
        return { viagemId: t.viagemId };
      });
    } catch (x) {
      throw erroDeBanco("Erro ao salvar a tarefa", x);
    }
    if (ehFalha(r)) return r;
    revalidar(r.viagemId);
    return { ok: true, id };
  });
}

/** Mudança de estado (desfazer, excluir): trava, confere, grava e audita só os campos mudados. */
async function mudar(
  id: string,
  mensagem: string,
  fn: (tx: Transacao, t: TarefaLinhaDb, usuarioId: string) => Promise<Partial<TarefaLinhaDb> | Falha>,
  acao: "alterar" | "excluir" = "alterar",
): Promise<{ ok: true } | Falha> {
  return comPerfil([], async (usuario) => {
    if (!ehUuid(id)) return NAO_ENCONTRADA;
    let r: { viagemId: string } | Falha;
    try {
      r = await db.transaction(async (tx) => {
        const t = await travarTarefa(tx, id);
        if (ehFalha(t)) return t;
        const depois = await fn(tx, t, usuario.id);
        if (ehFalha(depois)) return depois;
        await tx.update(tarefas).set(depois).where(eq(tarefas.id, id));
        const antes =
          acao === "excluir"
            ? semId(t)
            : Object.fromEntries(Object.keys(depois).map((k) => [k, t[k as keyof TarefaLinhaDb]]));
        await registrarAuditoria(tx, { usuarioId: usuario.id, tabela: "tarefas", registroId: id, acao, antes, depois });
        return { viagemId: t.viagemId };
      });
    } catch (x) {
      throw erroDeBanco(mensagem, x);
    }
    if (ehFalha(r)) return r;
    revalidar(r.viagemId);
    return { ok: true };
  });
}

/** Marca como concluída por quem chama, agora. Já concluída → "Tarefa já concluída por <nome> em dd/mm/aaaa". */
export async function concluirTarefa(id: string): Promise<{ ok: true } | Falha> {
  return comPerfil([], async (usuario) => {
    if (!ehUuid(id)) return NAO_ENCONTRADA;
    let r: { viagemId: string } | Falha;
    try {
      r = await db.transaction((tx) => concluirTarefaNa(tx, usuario.id, id));
    } catch (x) {
      throw erroDeBanco("Erro ao concluir a tarefa", x);
    }
    if (ehFalha(r)) return r;
    revalidar(r.viagemId);
    return { ok: true };
  });
}

/** Volta a tarefa para aberta (limpa quem e quando concluiu). */
export async function desfazerConclusao(id: string): Promise<{ ok: true } | Falha> {
  return mudar(id, "Erro ao desfazer a conclusão", async (_tx, t) => {
    if (!t.concluidaEm) return NAO_CONCLUIDA;
    return { concluidaEm: null, concluidaPor: null };
  });
}

/** Exclusão lógica; vale para as automáticas, que não voltam. */
export async function excluirTarefa(id: string): Promise<{ ok: true } | Falha> {
  return mudar(
    id,
    "Erro ao excluir a tarefa",
    async () => {
      const agora = new Date();
      return { excluidoEm: agora, atualizadoEm: agora };
    },
    "excluir",
  );
}

/**
 * Cria as 5 tarefas da venda numa viagem vendida antes da 5a (idempotente: as que já existem, mesmo excluídas, não
 * se repetem). O "dia da venda" é `vendida_em` em Cuiabá: as tarefas podem nascer vencidas, mostrando o atraso real.
 */
export async function criarTarefasDaVenda(viagemId: string): Promise<{ ok: true; criadas: number } | Falha> {
  return comPerfil([], async (usuario) => {
    if (!ehUuid(viagemId)) return VIAGEM_NAO_ENCONTRADA;
    let r: number | Falha;
    try {
      r = await db.transaction(async (tx) => {
        const v = await viagemVendida(tx, viagemId);
        if (ehFalha(v)) return v;
        const dia = dataEmCuiaba(v.vendidaEm ?? new Date());
        return criarTarefasAutomaticas(tx, usuario.id, v, tarefasDaVenda(dia, v.inicio), "venda");
      });
    } catch (x) {
      throw erroDeBanco("Erro ao criar as tarefas da venda", x);
    }
    if (ehFalha(r)) return r;
    revalidar(viagemId);
    return { ok: true, criadas: r };
  });
}

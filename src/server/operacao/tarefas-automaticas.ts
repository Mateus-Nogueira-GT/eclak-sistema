import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { TarefaAutomatica } from "@/domain/tarefas";
import { registrarAuditoria } from "@/server/auditoria";
import type { Transacao } from "@/server/db/client";
import { tarefas, usuarios } from "@/server/db/schema";

/** Serializa a numeração `ordem` das tarefas de uma viagem até o fim da transação (evita ordens duplicadas). */
export async function travarOrdemTarefasNa(tx: Transacao, viagemId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`tarefas:ordem:${viagemId}`}))`);
}

/** Colunas do prazo a partir do `Prazo` do domínio. */
export function colunasDoPrazo(prazo: TarefaAutomatica["prazo"]) {
  return {
    prazoTipo: prazo?.tipo ?? null,
    prazoData: prazo?.tipo === "data" ? prazo.data : null,
    prazoDias: prazo?.tipo === "dias_antes" ? prazo.dias : null,
  };
}

/**
 * Responsável das tarefas da operação: o único usuário Operacional ativo; com nenhum ou mais de um, ninguém (a tarefa
 * aparece em Tarefas › Sem responsável para quem for pegar).
 */
async function responsavelDaOperacao(tx: Transacao): Promise<string | null> {
  const ops = await tx
    .select({ id: usuarios.id })
    .from(usuarios)
    .where(and(eq(usuarios.perfil, "operacional"), eq(usuarios.ativo, true)))
    .limit(2);
  return ops.length === 1 ? ops[0].id : null;
}

/**
 * Insere as tarefas automáticas da `lista` na viagem, com o responsável de cada uma (consultor da viagem ou
 * operação, ver `responsavelDaOperacao`), `ordem` depois da última e
 * `ON CONFLICT (viagem_id, chave) DO NOTHING` (o índice único é parcial e inclui as excluídas: a automática excluída
 * não renasce). Audita só as inseridas e devolve quantas foram. Roda dentro da transação de quem chama.
 */
export async function criarTarefasAutomaticas(
  tx: Transacao,
  usuarioId: string,
  viagem: { id: string; consultorId: string },
  lista: TarefaAutomatica[],
  origem: "venda" | "roteiro",
): Promise<number> {
  if (lista.length === 0) return 0;
  await travarOrdemTarefasNa(tx, viagem.id);
  const [max] = await tx
    .select({ n: sql<number>`coalesce(max(${tarefas.ordem}), 0)::int` })
    .from(tarefas)
    .where(eq(tarefas.viagemId, viagem.id));
  const operacao = lista.some((t) => t.responsavel === "operacao") ? await responsavelDaOperacao(tx) : null;
  const agora = new Date();
  const inseridas = await tx
    .insert(tarefas)
    .values(
      lista.map((t, i) => ({
        viagemId: viagem.id,
        categoria: t.categoria,
        item: t.item,
        fazer: t.fazer,
        ...colunasDoPrazo(t.prazo),
        responsavelId: t.responsavel === "consultor" ? viagem.consultorId : operacao,
        ordem: max.n + 1 + i,
        origem,
        chave: t.chave,
        criadoPor: usuarioId,
        criadoEm: agora,
        atualizadoEm: agora,
      })),
    )
    .onConflictDoNothing({ target: [tarefas.viagemId, tarefas.chave], where: sql`chave is not null` })
    .returning();
  for (const l of inseridas) {
    const { id, ...depois } = l;
    await registrarAuditoria(tx, { usuarioId, tabela: "tarefas", registroId: id, acao: "criar", depois });
  }
  return inseridas.length;
}

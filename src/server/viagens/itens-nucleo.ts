import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import type { Regras } from "@/domain/regras";
import { MSG_NEGOCIACAO_ENVIADA, MSG_VIAGEM_VENDIDA } from "@/domain/venda-entrada";
import type { itemSchema } from "@/domain/viagens-entrada";
import { registrarAuditoria } from "@/server/auditoria";
import type { Transacao } from "@/server/db/client";
import { itensViagem, vendas, versoesPrecificacao, viagens } from "@/server/db/schema";
import { regrasDaVersao } from "@/server/queries/regras";
import { proximaOrdem, sincronizarTaxaRoteiro } from "@/server/taxa-roteiro";
import { travarViagem } from "@/server/trava-viagem";
import { negociacaoEmAndamentoNa } from "@/server/vendas/negociacao";

// Núcleo transacional de edição de viagem e inclusão de itens (server-only), compartilhado entre
// `src/server/actions/viagens.ts` e `src/server/ia/acoes-sistema.ts`.

export type FalhaItemViagem = { ok: false; erro: string; campos?: Record<string, string>; conflito?: true };
export type ViagemLinha = typeof viagens.$inferSelect;
export type ItemValidado = ReturnType<typeof itemSchema.parse>;

export const ORCAMENTO_NAO_ENCONTRADO: FalhaItemViagem = { ok: false, erro: "Orçamento não encontrado" };
export const AGUARDANDO_APROVACAO: FalhaItemViagem = {
  ok: false,
  erro: "Orçamento aguardando aprovação. Peça ao Diretor para devolver antes de alterar.",
};
export const VIAGEM_VENDIDA_FALHA: FalhaItemViagem = { ok: false, erro: MSG_VIAGEM_VENDIDA };
export const NEGOCIACAO_ENVIADA_FALHA: FalhaItemViagem = { ok: false, erro: MSG_NEGOCIACAO_ENVIADA };

export const ehFalhaItem = (x: unknown): x is FalhaItemViagem => typeof x === "object" && x !== null && "ok" in x;

const semControle = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== "id"));

/**
 * Trava a viagem (`for update`) para uma alteração de item/cotação.
 * Em `aguardando_aprovacao` recusa. A `vendida` só com negociação `aberta` (§6.4): sem ela, `MSG_VIAGEM_VENDIDA`
 * (R11); com ela no Diretor, "Negociação enviada ao Diretor. Aguarde a decisão.".
 */
export async function travarViagemEdicaoNa(
  tx: Transacao,
  viagemId: string,
  opcoes?: { somenteEdicaoOuDevolvido?: boolean },
): Promise<ViagemLinha | FalhaItemViagem> {
  const v = opcoes?.somenteEdicaoOuDevolvido
    ? await travarViagem(tx, viagemId)
    : (
        await tx
          .select()
          .from(viagens)
          .where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm)))
          .for("update")
      )[0] ?? null;
  if (!v) return ORCAMENTO_NAO_ENCONTRADO;
  if (v.status === "aguardando_aprovacao") return AGUARDANDO_APROVACAO;
  if (opcoes?.somenteEdicaoOuDevolvido) {
    if (v.status !== "em_edicao" && v.status !== "devolvido") {
      return {
        ok: false,
        erro: "Pelo chat só é possível adicionar serviços em orçamentos em edição ou devolvidos.",
      };
    }
    return v;
  }
  if (v.status === "vendida") {
    const n = await negociacaoEmAndamentoNa(tx, v.id);
    if (!n) return VIAGEM_VENDIDA_FALHA;
    if (n.situacao !== "aberta") return NEGOCIACAO_ENVIADA_FALHA;
  }
  return v;
}

/**
 * Regras da taxa de roteiro na edição: na vendida (negociação aberta), as da versão da venda (§6.2); senão, as vigentes.
 */
export async function regrasDaTaxaViagemNa(tx: Transacao, v: ViagemLinha, vigentes: Regras): Promise<Regras> {
  if (v.status !== "vendida") return vigentes;
  const [x] = await tx
    .select({ regrasVersaoId: versoesPrecificacao.regrasVersaoId })
    .from(vendas)
    .innerJoin(versoesPrecificacao, eq(versoesPrecificacao.id, vendas.versaoId))
    .where(eq(vendas.viagemId, v.id));
  return x ? regrasDaVersao(x.regrasVersaoId, tx) : vigentes;
}

/** Toca `atualizado_em`; aprovado/devolvido volta a `em_edicao` (a versão aprovada fica). */
export async function marcarViagemAlteradaNa(tx: Transacao, v: ViagemLinha, usuarioId: string, agora: Date): Promise<void> {
  const status = v.status === "aprovado" || v.status === "devolvido" ? "em_edicao" : v.status;
  await tx.update(viagens).set({ status, atualizadoEm: agora }).where(eq(viagens.id, v.id));
  if (status !== v.status) {
    await registrarAuditoria(tx, {
      usuarioId,
      tabela: "viagens",
      registroId: v.id,
      acao: "alterar",
      antes: { status: v.status },
      depois: { status },
    });
  }
}

/**
 * Insere um novo item de serviço numa viagem editável, audita, sincroniza a taxa de roteiro automática e marca a
 * viagem como alterada na mesma transação.
 */
export async function criarItemViagemNa(
  tx: Transacao,
  usuarioId: string,
  viagemId: string,
  dados: ItemValidado,
  regras: Regras,
  opcoes?: { somenteEdicaoOuDevolvido?: boolean },
): Promise<{ id: string } | FalhaItemViagem> {
  const v = await travarViagemEdicaoNa(tx, viagemId, opcoes);
  if (ehFalhaItem(v)) return v;
  const agora = new Date();
  const [linha] = await tx
    .insert(itensViagem)
    .values({ ...dados, viagemId, ordem: await proximaOrdem(tx, viagemId) })
    .returning();
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "itens_viagem",
    registroId: linha.id,
    acao: "criar",
    depois: semControle(linha),
  });
  await sincronizarTaxaRoteiro(tx, viagemId, await regrasDaTaxaViagemNa(tx, v, regras), usuarioId, agora);
  await marcarViagemAlteradaNa(tx, v, usuarioId, agora);
  return { id: linha.id };
}

// Negociação depois da venda pronta para os testes do núcleo da aplicação (Tasks 12–13). Quem importa precisa
// registrar, no próprio arquivo de teste, os mocks de `next/cache` e `@/server/supabase` (como em `venda.ts`).
import { eq, sql } from "drizzle-orm";
import { lerReais } from "@/domain/dinheiro";
import type { FormaPagamento } from "@/domain/precificacao";
import { db } from "@/server/db/client";
import { negociacoes, versoesPrecificacao } from "@/server/db/schema";
import { definirPassageirosDaNegociacao } from "@/server/actions/negociacoes";
import { registrarNegociacao } from "@/server/actions/vendas";
import { travarViagem } from "@/server/trava-viagem";
import { montarVersaoNa } from "@/server/vendas/montar-versao";
import { negociacaoEmAndamentoNa } from "@/server/vendas/negociacao";
import { versaoVigenteNa } from "@/server/viagens/versoes";
import { comSessao } from "./db";
import type { Fixture } from "./venda";

export const MOTIVO_NEGOCIACAO = "Cliente pediu para trocar o passeio";

/**
 * Abre a negociação na venda `f` (consultor), roda `mudar` (actions de item e cotação, com a negociação aberta),
 * grava os passageiros propostos (`o.passageiros`), monta a versão (`montarVersaoNa`, regras da venda, herança do
 * ajuste) e insere a versão `aprovada` automática com `venda_id` direto, sem passar pelo envio (nem pela aplicação):
 * a viagem e a venda não mudam. A negociação continua `aberta`, com `versao_id` = a nova.
 * `o.forma` padrão: a da versão da venda; `o.valorNegociado` em reais ("12.000,00"), padrão: preço da fórmula.
 */
export async function negociada(
  f: Fixture,
  mudar: (ctx: Fixture) => Promise<void>,
  o: { forma?: FormaPagamento; valorNegociado?: string; passageiros?: string[] } = {},
): Promise<{ versaoId: string }> {
  const aberta = await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO_NEGOCIACAO));
  if (!aberta.ok) throw new Error(aberta.erro);
  await mudar(f);
  if (o.passageiros) {
    const p = await comSessao(f.u.id, () => definirPassageirosDaNegociacao(f.viagemId, o.passageiros!));
    if (!p.ok) throw new Error(p.erro);
  }
  return comSessao(f.u.id, () =>
    db.transaction(async (tx) => {
      const v = await travarViagem(tx, f.viagemId);
      if (!v) throw new Error("Viagem não encontrada");
      const vigente = await versaoVigenteNa(tx, v);
      const n = await negociacaoEmAndamentoNa(tx, v.id);
      if (!vigente || !n) throw new Error("Sem versão da venda ou sem negociação");
      const m = await montarVersaoNa(
        tx,
        v,
        {
          forma: o.forma ?? (vigente.forma as FormaPagamento),
          valorNegociado: o.valorNegociado ? lerReais(o.valorNegociado) : null,
          tipo: "negociacao_cliente",
          precoEstrategico: null,
        },
        { vigente, negociacao: n, usuarioId: f.u.id },
      );
      if ("ok" in m) throw new Error(m.erro);
      const [max] = await tx
        .select({ n: sql<number>`coalesce(max(${versoesPrecificacao.numero}), 0)::int` })
        .from(versoesPrecificacao)
        .where(eq(versoesPrecificacao.viagemId, v.id));
      const agora = new Date();
      // CHECKs da Task 7: motivo na negociação; automática = `aprovada`, sem decisor e com `decidido_em`; não aplicada.
      const [ver] = await tx
        .insert(versoesPrecificacao)
        .values({
          viagemId: v.id,
          numero: max.n + 1,
          status: "aprovada",
          snapshot: m.snapshot,
          preco: m.preco,
          forma: m.forma,
          dias: m.dias,
          regrasVersaoId: m.regrasVersaoId,
          rateio: m.rateio,
          resultado: m.resultado,
          alteracao: n.motivo,
          tipo: "negociacao_cliente",
          motivo: n.motivo,
          vendaId: n.vendaId,
          margemMinimaPct: m.margemMinimaPct,
          aprovadaAutomaticamente: true,
          enviadoPor: f.u.id,
          enviadoEm: agora,
          decididoEm: agora,
        })
        .returning({ id: versoesPrecificacao.id });
      await tx.update(negociacoes).set({ versaoId: ver.id }).where(eq(negociacoes.id, n.id));
      return { versaoId: ver.id };
    }),
  );
}

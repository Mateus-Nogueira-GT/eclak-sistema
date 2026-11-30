"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { PERFIS_VENDA } from "@/domain/perfis";
import { MSG_DESISTIR_ENVIADA, MSG_NAO_VENDIDA, MSG_NEGOCIACAO_ENVIADA, MSG_SEM_NEGOCIACAO, MSG_VIAGEM_VENDIDA } from "@/domain/venda-entrada";
import { passageirosSchema } from "@/domain/viagens-entrada";
import { comPerfil, ehUuid } from "@/server/acesso";
import { registrarAuditoria } from "@/server/auditoria";
import { db, type Transacao } from "@/server/db/client";
import { negociacoes, type NegociacaoLinha, type versoesPrecificacao, type viagens } from "@/server/db/schema";
import { travarViagem } from "@/server/trava-viagem";
import { desistirNegociacaoNa, negociacaoEmAndamentoNa } from "@/server/vendas/negociacao";
import { conferirPassageiros } from "@/server/viagens/criar";
import { versaoVigenteNa } from "@/server/viagens/versoes";

// Negociação depois da venda (spec §6.4). Só as Server Actions são exportadas (todo export de um arquivo
// "use server" vira endpoint); abrir a negociação é `registrarNegociacao` (actions/vendas.ts) na viagem vendida.
// Trava: lock consultivo da viagem → viagem `for update` → (versão) → negociação `for update`.

type Falha = { ok: false; erro: string; campos?: Record<string, string> };
type ViagemLinha = typeof viagens.$inferSelect;
type VersaoLinha = typeof versoesPrecificacao.$inferSelect;

const ORCAMENTO_NAO_ENCONTRADO: Falha = { ok: false, erro: "Orçamento não encontrado" };
const NAO_VENDIDA: Falha = { ok: false, erro: MSG_NAO_VENDIDA };
const SEM_NEGOCIACAO: Falha = { ok: false, erro: MSG_SEM_NEGOCIACAO };
/** R11: editar a vendida (passageiros) sem negociação aberta. */
const VENDIDA: Falha = { ok: false, erro: MSG_VIAGEM_VENDIDA };
const ENVIADA: Falha = { ok: false, erro: MSG_NEGOCIACAO_ENVIADA };
const DESISTIR_ENVIADA: Falha = { ok: false, erro: MSG_DESISTIR_ENVIADA };

const ehFalha = (x: unknown): x is Falha => typeof x === "object" && x !== null && "ok" in x;

/** Erro de banco inesperado: loga só o código (sem parâmetros) e relança genérico. */
function erroDeBanco(mensagem: string, e: unknown): Error {
  const x = e as { code?: string; cause?: { code?: string } } | null;
  console.error(mensagem, { code: x?.cause?.code ?? x?.code });
  return new Error(mensagem);
}

function revalidar(viagemId: string) {
  revalidatePath("/viagens");
  revalidatePath(`/viagens/${viagemId}`);
}

/** Viagem vendida travada com a negociação em andamento (travada); sem ela ou `enviada` → as falhas dadas. */
async function travarNegociacao(
  tx: Transacao,
  viagemId: string,
  enviada: Falha,
  semNegociacao: Falha,
): Promise<{ v: ViagemLinha; n: NegociacaoLinha; vigente: VersaoLinha | null } | Falha> {
  const v = await travarViagem(tx, viagemId);
  if (!v) return ORCAMENTO_NAO_ENCONTRADO;
  if (v.status !== "vendida") return NAO_VENDIDA;
  // A versão da venda antes da negociação (ordem das travas).
  const vigente = await versaoVigenteNa(tx, v);
  const n = await negociacaoEmAndamentoNa(tx, v.id);
  if (!n) return semNegociacao;
  if (n.situacao !== "aberta") return enviada;
  return { v, n, vigente };
}

/**
 * Passageiros propostos pela negociação aberta (M3): pelo menos um, só pessoas ativas do cliente (a regra do
 * orçamento, R13). Grava em `negociacoes.passageiros`; `viagem_passageiros` só muda na aplicação (§6.5.4).
 */
export async function definirPassageirosDaNegociacao(viagemId: string, pessoaIds: string[]): Promise<{ ok: true } | Falha> {
  return comPerfil([...PERFIS_VENDA], async (usuario) => {
    if (!ehUuid(viagemId)) return ORCAMENTO_NAO_ENCONTRADO;
    const p = passageirosSchema.safeParse(pessoaIds);
    if (!p.success) return { ok: false, erro: p.error.issues[0].message, campos: { passageiros: p.error.issues[0].message } };

    let r: Falha | null;
    try {
      r = await db.transaction(async (tx) => {
        const t = await travarNegociacao(tx, viagemId, ENVIADA, VENDIDA);
        if (ehFalha(t)) return t;
        const alheio = await conferirPassageiros(tx, t.v.clienteId, p.data);
        if (alheio) return alheio;
        await tx.update(negociacoes).set({ passageiros: p.data }).where(eq(negociacoes.id, t.n.id));
        await registrarAuditoria(tx, {
          usuarioId: usuario.id,
          tabela: "negociacoes",
          registroId: t.n.id,
          acao: "alterar",
          antes: { passageiros: t.n.passageiros },
          depois: { passageiros: p.data },
        });
        return null;
      });
    } catch (e) {
      throw erroDeBanco("Erro ao definir os passageiros da negociação", e);
    }
    if (r) return r;
    revalidar(viagemId);
    return { ok: true };
  });
}

/**
 * Desiste da negociação aberta (§6.4): itens e cotações voltam à foto, a taxa de roteiro segue as regras da venda,
 * negociação `desistida` e `notaCliente` nulo. Com a negociação no Diretor, recusa (R12).
 */
export async function desistirNegociacao(viagemId: string): Promise<{ ok: true } | Falha> {
  return comPerfil([...PERFIS_VENDA], async (usuario) => {
    if (!ehUuid(viagemId)) return ORCAMENTO_NAO_ENCONTRADO;
    let r: Falha | null;
    try {
      r = await db.transaction(async (tx) => {
        const t = await travarNegociacao(tx, viagemId, DESISTIR_ENVIADA, SEM_NEGOCIACAO);
        if (ehFalha(t)) return t;
        await desistirNegociacaoNa(tx, usuario.id, t.v, t.n, t.vigente);
        return null;
      });
    } catch (e) {
      throw erroDeBanco("Erro ao desistir da negociação", e);
    }
    if (r) return r;
    revalidar(viagemId);
    return { ok: true };
  });
}

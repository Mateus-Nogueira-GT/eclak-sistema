"use server";

import { asc, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { PERFIS_FINANCEIRO, PERFIS_VENDA } from "@/domain/perfis";
import { primeiroVencimentoDasParcelas } from "@/domain/venda";
import {
  dadosDaConferenciaSchema,
  MSG_DADOS_INVALIDOS,
  MSG_DESISTIR_ENVIADA,
  MSG_NAO_VENDIDA,
  MSG_NEGOCIACAO_CONFERIDA,
  MSG_NEGOCIACAO_ENVIADA,
  MSG_NEGOCIACAO_NAO_ENCONTRADA,
  MSG_ORDEM_VENCIMENTOS,
  MSG_PARCELAS_MUDARAM,
  MSG_SEM_NEGOCIACAO,
  MSG_VENCIMENTOS_NA_VENDA_A_COMPLETAR,
  MSG_VIAGEM_VENDIDA,
  notaConferenciaSchema,
  vencimentosEmOrdem,
} from "@/domain/venda-entrada";
import { passageirosSchema } from "@/domain/viagens-entrada";
import { comPerfil, ehUuid, errosDeCampo } from "@/server/acesso";
import { registrarAuditoria } from "@/server/auditoria";
import { db, type Transacao } from "@/server/db/client";
import { negociacoes, parcelasReceber, vendas, versoesPrecificacao, type NegociacaoLinha, type viagens } from "@/server/db/schema";
import { auditarAlteracao } from "@/server/financeiro/baixas-viagem";
import { travarViagem } from "@/server/trava-viagem";
import { desistirNegociacaoNa, negociacaoEmAndamentoNa, filtroLoteDaConferencia } from "@/server/vendas/negociacao";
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

const NEGOCIACAO_NAO_ENCONTRADA: Falha = { ok: false, erro: MSG_NEGOCIACAO_NAO_ENCONTRADA };
const NEGOCIACAO_CONFERIDA: Falha = { ok: false, erro: MSG_NEGOCIACAO_CONFERIDA };
const PARCELAS_MUDARAM: Falha = { ok: false, erro: MSG_PARCELAS_MUDARAM, campos: { parcelas: MSG_PARCELAS_MUDARAM } };
const VENCIMENTOS_NA_VENDA_A_COMPLETAR: Falha = { ok: false, erro: MSG_VENCIMENTOS_NA_VENDA_A_COMPLETAR, campos: { parcelas: MSG_VENCIMENTOS_NA_VENDA_A_COMPLETAR } };
const DADOS_INVALIDOS: Falha = { ok: false, erro: MSG_DADOS_INVALIDOS };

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

function falhaDeValidacao(erro: z.ZodError): Falha {
  return { ok: false, erro: erro.issues[0].message, campos: errosDeCampo(erro) };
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

// ---------------------------------------------------------------------------
// Conferência pelo financeiro (spec §6.9)
// ---------------------------------------------------------------------------

export type ConferenciaEntrada = { nota?: string | null; parcelas?: { id: string; vencimento: string }[] };

/**
 * Confere a negociação (§6.9): trava a viagem (a fatura e a conciliação leem a versão a conferir sob a mesma trava) e
 * marca esta versão e as negociações anteriores da viagem ainda a conferir com o mesmo `conferida_por`/`conferida_em`;
 * a nota (até 500) fica nesta. `parcelas`, se vierem, ajustam o vencimento das parcelas em aberto da venda conferida
 * com as regras da etapa 2 (N14: a partir do aceite, em ordem, o conjunto exato das abertas; valor e meio não mudam).
 * Com a venda a completar, os vencimentos são de "Venda a completar" e a conferência só registra. Toda recusa vem
 * antes da primeira escrita. Tudo auditado.
 */
export async function conferirNegociacao(versaoId: string, dados: ConferenciaEntrada): Promise<{ ok: true } | Falha> {
  return comPerfil([...PERFIS_FINANCEIRO], async (usuario) => {
    if (!ehUuid(versaoId)) return NEGOCIACAO_NAO_ENCONTRADA;
    if (typeof dados !== "object" || dados === null) return DADOS_INVALIDOS;
    const nota = notaConferenciaSchema.safeParse(dados.nota);
    if (!nota.success) return { ok: false, erro: nota.error.issues[0].message, campos: { nota: nota.error.issues[0].message } };

    let r: { viagemId: string } | Falha;
    try {
      r = await db.transaction(async (tx) => {
        // A viagem da versão (sem trava) → trava a viagem → a versão `for update`, conferida de novo.
        const [alvo] = await tx.select({ viagemId: versoesPrecificacao.viagemId }).from(versoesPrecificacao).where(eq(versoesPrecificacao.id, versaoId));
        if (!alvo) return NEGOCIACAO_NAO_ENCONTRADA;
        const v = await travarViagem(tx, alvo.viagemId);
        if (!v) return NEGOCIACAO_NAO_ENCONTRADA;
        const versoes = await tx
          .select()
          .from(versoesPrecificacao)
          .where(eq(versoesPrecificacao.viagemId, v.id))
          .orderBy(asc(versoesPrecificacao.numero))
          .for("update");
        const ver = versoes.find((x) => x.id === versaoId);
        if (!ver || ver.tipo !== "negociacao_cliente" || (ver.status !== "aprovada" && ver.status !== "aprovada_com_ajuste")) return NEGOCIACAO_NAO_ENCONTRADA;
        if (ver.conferidaEm) return NEGOCIACAO_CONFERIDA;
        // Pós-venda ainda não aplicada não está a conferir (a aplicação é na mesma transação da aprovação).
        if (ver.vendaId && !ver.aplicadaEm) return NEGOCIACAO_NAO_ENCONTRADA;

        // Vencimentos (N14): todas as recusas antes de qualquer escrita.
        const ajustes: { parcela: typeof parcelasReceber.$inferSelect; vencimento: string }[] = [];
        let venda: typeof vendas.$inferSelect | undefined;
        let parcelas: (typeof parcelasReceber.$inferSelect)[] = [];
        if (dados.parcelas !== undefined) {
          [venda] = await tx.select().from(vendas).where(eq(vendas.viagemId, v.id)).for("update");
          if (venda && !venda.conferidaEm) return VENCIMENTOS_NA_VENDA_A_COMPLETAR;
          parcelas = venda
            ? await tx.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, venda.id)).orderBy(asc(parcelasReceber.numero)).for("update")
            : [];
          const abertas = parcelas.filter((p) => p.status === "a_receber");
          const p = z.strictObject({ parcelas: dadosDaConferenciaSchema(venda?.aceiteEm ?? "").shape.parcelas }).safeParse({ parcelas: dados.parcelas });
          if (!p.success) return falhaDeValidacao(p.error);
          const datasPorId = new Map(p.data.parcelas.map((x) => [x.id, x.vencimento]));
          if (p.data.parcelas.length !== abertas.length || abertas.some((x) => !datasPorId.has(x.id))) return PARCELAS_MUDARAM;
          // A ordem enviada não define o número da parcela.
          for (const parcela of abertas) ajustes.push({ parcela, vencimento: datasPorId.get(parcela.id)! });
          // A parcela à parte (revisão 11/12/2026) tem vencimento próprio: fica fora da ordem das combinadas.
          if (!vencimentosEmOrdem(ajustes.filter((a) => !a.parcela.aParte).map((a) => a.vencimento))) return { ok: false, erro: MSG_ORDEM_VENCIMENTOS, campos: { parcelas: MSG_ORDEM_VENCIMENTOS } };
        }

        for (const { parcela, vencimento } of ajustes) {
          if (vencimento === parcela.vencimento) continue;
          await tx.update(parcelasReceber).set({ vencimento }).where(eq(parcelasReceber.id, parcela.id));
          await auditarAlteracao(tx, usuario.id, "parcelas_receber", parcela, { vencimento });
        }
        // O primeiro vencimento da venda segue as parcelas (a regra de `completarVenda`).
        if (venda) {
          const novas = new Map(ajustes.map((a) => [a.parcela.id, a.vencimento]));
          const primeiroVencimento = primeiroVencimentoDasParcelas(
            parcelas.map((p) => ({ ...p, vencimento: novas.get(p.id) ?? p.vencimento })),
            venda.primeiroVencimento,
          );
          if (primeiroVencimento !== venda.primeiroVencimento) {
            await tx.update(vendas).set({ primeiroVencimento }).where(eq(vendas.id, venda.id));
            await auditarAlteracao(tx, usuario.id, "vendas", venda, { primeiroVencimento });
          }
        }

        // Esta e as anteriores ainda a conferir, com o mesmo carimbo.
        const agora = new Date();
        const marcadas = await tx
          .select({ id: versoesPrecificacao.id })
          .from(versoesPrecificacao)
          .where(filtroLoteDaConferencia(v.id, ver.numero));
        const ids = marcadas.map((m) => m.id);
        await tx.update(versoesPrecificacao).set({ conferidaPor: usuario.id, conferidaEm: agora }).where(inArray(versoesPrecificacao.id, ids));
        if (nota.data !== null) await tx.update(versoesPrecificacao).set({ notaConferencia: nota.data }).where(eq(versoesPrecificacao.id, ver.id));
        for (const x of versoes.filter((y) => ids.includes(y.id))) {
          const depois = { conferidaPor: usuario.id, conferidaEm: agora, ...(x.id === ver.id && nota.data !== null ? { notaConferencia: nota.data } : {}) };
          await auditarAlteracao(tx, usuario.id, "versoes_precificacao", x, depois);
        }
        return { viagemId: v.id };
      });
    } catch (e) {
      throw erroDeBanco("Erro ao conferir a negociação", e);
    }
    if (ehFalha(r)) return r;
    revalidar(r.viagemId);
    revalidatePath("/financeiro/negociacoes");
    revalidatePath("/avisos");
    return { ok: true };
  });
}

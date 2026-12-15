import "server-only";
import { and, eq, inArray, isNotNull, isNull, lte, or, type SQL } from "drizzle-orm";
import { dataEmCuiaba } from "@/domain/clientes";
import { mensagemDaRecusa, type FotoNegociacao } from "@/domain/negociacao";
import { veCamadaEstrategica } from "@/domain/perfis";
import { MSG_AGUARDANDO_DIRETOR, MSG_MUDOU_DEPOIS_DA_APROVACAO, MSG_NAO_APROVADO, msgNegociacaoEmAndamento } from "@/domain/venda-entrada";
import { registrarAuditoria } from "@/server/auditoria";
import type { Transacao } from "@/server/db/client";
import { cotacoes, itensViagem, negociacoes, usuarios, vendas, versoesPrecificacao, viagens, type NegociacaoLinha } from "@/server/db/schema";
import { lerRegrasDaVersao } from "@/server/queries/regras";
import { sincronizarTaxaRoteiro } from "@/server/taxa-roteiro";
import { travarViagem } from "@/server/trava-viagem";
import { lerItens } from "@/server/viagens/itens";
import { versaoVigenteNa } from "@/server/viagens/versoes";

// Negociação depois da venda (spec §6.4). Fora dos arquivos "use server" de propósito: todo export de lá vira
// endpoint. Toda função aqui recebe a viagem já travada (`travarViagem`); as travas seguem a ordem do plano:
// viagem → versão `for update` → venda `for update` → … → negociação.

type Falha = { ok: false; erro: string };
type ViagemLinha = typeof viagens.$inferSelect;
type VersaoLinha = typeof versoesPrecificacao.$inferSelect;
type ItemLinha = typeof itensViagem.$inferSelect;
type CotacaoLinha = typeof cotacoes.$inferSelect;

/** Linha auditada sem o id (que já é o `registroId`). */
const semId = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== "id"));

/**
 * Versões "a conferir" pelo financeiro (spec §6.9): negociação com o cliente aprovada (sem o Diretor ou por ele), ainda
 * não conferida e, se for depois da venda, já aplicada. As anteriores a esta etapa já vêm conferidas da migração.
 */
export function filtroNegociacoesAConferir(): SQL {
  return and(
    eq(versoesPrecificacao.tipo, "negociacao_cliente"),
    inArray(versoesPrecificacao.status, ["aprovada", "aprovada_com_ajuste"]),
    isNull(versoesPrecificacao.conferidaEm),
    or(isNull(versoesPrecificacao.vendaId), isNotNull(versoesPrecificacao.aplicadaEm)),
  )!;
}

/**
 * O lote que a conferência da versão `numero` da viagem carimba (spec §6.9): esta e as negociações anteriores da viagem
 * ainda a conferir. A ação `conferirNegociacao` marca exatamente este lote e a conferência (lista e detalhe) mostra as
 * pendências dele: um predicado só, para os dois não divergirem.
 */
export function filtroLoteDaConferencia(viagemId: string, numero: number): SQL {
  return and(eq(versoesPrecificacao.viagemId, viagemId), lte(versoesPrecificacao.numero, numero), filtroNegociacoesAConferir())!;
}

/** A negociação `aberta` ou `enviada` da viagem (travada `for update`), ou `null`. */
export async function negociacaoEmAndamentoNa(tx: Transacao, viagemId: string): Promise<NegociacaoLinha | null> {
  const [n] = await tx
    .select()
    .from(negociacoes)
    .where(and(eq(negociacoes.viagemId, viagemId), inArray(negociacoes.situacao, ["aberta", "enviada"])))
    .for("update");
  return n ?? null;
}

/** Itens e cotações ativos no formato da foto (o de `lerItens`, com o dinheiro em texto para o jsonb). */
async function fotoDosItens(tx: Transacao, viagemId: string): Promise<FotoNegociacao> {
  const itens = await lerItens(tx, viagemId);
  return {
    itens: itens.map((i) => ({
      ...i,
      cotacoes: i.cotacoes.map((c) => ({
        ...c,
        valorOriginal: c.valorOriginal.toString(),
        valorBrl: c.valorBrl.toString(),
        tarifaFixa: c.tarifaFixa.toString(),
      })),
    })),
  };
}

/**
 * Abre a negociação depois da venda (§6.4): a viagem `vendida`, já travada pelo chamador. Recusa, antes de qualquer
 * escrita, a conciliada (R1), outra negociação em andamento (R6, também a enviada) e
 * uma versão `aguardando` sem negociação. Grava a negociação `aberta` com a foto dos itens e cotações ativos e `notaCliente` = motivo, auditadas.
 */
export async function abrirNegociacaoNa(tx: Transacao, usuarioId: string, v: ViagemLinha, motivo: string): Promise<{ ok: true } | Falha> {
  // O perfil de quem pede decide o texto das recusas R1 e R2 (N12): lido uma vez, antes da primeira recusa.
  const [quem] = await tx.select({ perfil: usuarios.perfil }).from(usuarios).where(eq(usuarios.id, usuarioId));
  const estrategico = quem ? veCamadaEstrategica(quem.perfil) : false;
  if (v.conciliadaEm) return { ok: false, erro: mensagemDaRecusa({ codigo: "R1" }, estrategico) };
  const vigente = await versaoVigenteNa(tx, v);
  const [venda] = await tx.select({ id: vendas.id }).from(vendas).where(eq(vendas.viagemId, v.id)).for("update");
  if (!vigente || !venda) return { ok: false, erro: "Venda não encontrada" };
  // Cartão direto (R2): desde a revisão de 11/12/2026 a negociação abre; o envio só passa cobrando à parte.
  // R6 antes do `aguardando`: a negociação enviada sempre tem a versão aguardando (§6.4).
  const andamento = await negociacaoEmAndamentoNa(tx, v.id);
  if (andamento) {
    const [quem] = await tx.select({ nome: usuarios.nome }).from(usuarios).where(eq(usuarios.id, andamento.abertaPor));
    return { ok: false, erro: msgNegociacaoEmAndamento(quem?.nome ?? "outra pessoa", dataEmCuiaba(andamento.abertaEm)) };
  }
  const [aguardando] = await tx
    .select({ id: versoesPrecificacao.id })
    .from(versoesPrecificacao)
    .where(and(eq(versoesPrecificacao.viagemId, v.id), eq(versoesPrecificacao.status, "aguardando")))
    .limit(1);
  if (aguardando) return { ok: false, erro: MSG_AGUARDANDO_DIRETOR };

  const agora = new Date();
  const [n] = await tx
    .insert(negociacoes)
    .values({ viagemId: v.id, vendaId: venda.id, motivo, situacao: "aberta", foto: await fotoDosItens(tx, v.id), abertaPor: usuarioId, abertaEm: agora })
    .returning();
  await registrarAuditoria(tx, { usuarioId, tabela: "negociacoes", registroId: n.id, acao: "criar", depois: semId(n) });
  await tx.update(viagens).set({ notaCliente: motivo, atualizadoEm: agora }).where(eq(viagens.id, v.id));
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "viagens",
    registroId: v.id,
    acao: "alterar",
    antes: { notaCliente: v.notaCliente },
    depois: { notaCliente: motivo },
  });
  return { ok: true };
}

/** Campos do item restaurados da foto. */
const CAMPOS_ITEM = ["ordem", "tipo", "cidade", "servico", "checkin", "checkout", "diarias", "automatico"] as const;
/** Só os campos que mudaram (`antes` → `depois`); vazio = nada a gravar. */
function diferencas<T extends Record<string, unknown>>(atual: T, alvo: Partial<T>): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(alvo) as [keyof T, T[keyof T]][]) if (atual[k] !== v) out[k] = v;
  return out;
}

/**
 * Desistência (§6.4), com a negociação `aberta` (a `enviada` é recusada pelo chamador, R12): itens e cotações voltam
 * à foto (campos, `excluido_em` e `escolhida`); o que foi criado depois sai (exclusão lógica); a taxa de roteiro
 * sincroniza com as regras da venda; negociação `desistida` e `notaCliente` nulo. Tudo auditado.
 */
export async function desistirNegociacaoNa(
  tx: Transacao,
  usuarioId: string,
  v: ViagemLinha,
  n: NegociacaoLinha,
  /** A versão da venda (`versaoVigenteNa`), travada pelo chamador antes da negociação. */
  vigente: Pick<VersaoLinha, "regrasVersaoId"> | null,
): Promise<void> {
  const agora = new Date();
  const foto = n.foto;
  const itensFoto = new Map(foto.itens.map((i) => [i.id, i]));
  const cotacoesFoto = new Map(foto.itens.flatMap((i) => i.cotacoes.map((c) => [c.id, c] as const)));

  const itens: ItemLinha[] = await tx.select().from(itensViagem).where(eq(itensViagem.viagemId, v.id)).for("update");
  const cots: CotacaoLinha[] = itens.length
    ? await tx.select().from(cotacoes).where(inArray(cotacoes.itemId, itens.map((i) => i.id))).for("update")
    : [];

  const alterar = async (tabela: "itens_viagem" | "cotacoes", linha: ItemLinha | CotacaoLinha, depois: Record<string, unknown>, acao: "alterar" | "excluir") => {
    if (Object.keys(depois).length === 0) return;
    if (tabela === "itens_viagem") await tx.update(itensViagem).set(depois).where(eq(itensViagem.id, linha.id));
    else await tx.update(cotacoes).set(depois).where(eq(cotacoes.id, linha.id));
    const antes = Object.fromEntries(Object.keys(depois).map((k) => [k, (linha as Record<string, unknown>)[k]]));
    await registrarAuditoria(tx, { usuarioId, tabela, registroId: linha.id, acao, antes, depois });
  };

  // 1. Cotações: as criadas depois saem e as que não são a escolhida da foto deixam de ser escolhidas, antes de
  // marcar as escolhidas (o índice único parcial permite uma escolhida ativa por item).
  const itemExcluidoForaDaFoto = new Set(itens.filter((i) => i.excluidoEm !== null && !itensFoto.has(i.id)).map((i) => i.id));
  for (const c of cots) {
    const f = cotacoesFoto.get(c.id);
    // Item excluído antes da negociação (fora da foto): as cotações dele não são tocadas.
    if (!f && itemExcluidoForaDaFoto.has(c.itemId)) continue;
    if (!f) {
      if (c.excluidoEm === null) await alterar("cotacoes", c, { excluidoEm: agora, escolhida: false }, "excluir");
      else if (c.escolhida) await alterar("cotacoes", c, { escolhida: false }, "alterar");
    } else if (c.escolhida && !f.escolhida) {
      await alterar("cotacoes", c, { escolhida: false }, "alterar");
      c.escolhida = false;
    }
  }
  // 2. Itens: os da foto voltam (campos e ativo); os criados depois saem.
  for (const i of itens) {
    const f = itensFoto.get(i.id);
    if (!f) {
      if (i.excluidoEm === null) await alterar("itens_viagem", i, { excluidoEm: agora }, "excluir");
      continue;
    }
    const alvo: Partial<ItemLinha> = { excluidoEm: null };
    for (const k of CAMPOS_ITEM) (alvo as Record<string, unknown>)[k] = f[k];
    await alterar("itens_viagem", i, diferencas(i, alvo), "alterar");
  }
  // 3. Cotações da foto: campos, ativa e escolhida.
  for (const c of cots) {
    const f = cotacoesFoto.get(c.id);
    if (!f) continue;
    const alvo: Partial<CotacaoLinha> = {
      excluidoEm: null,
      fornecedorId: f.fornecedorId,
      moeda: f.moeda,
      valorOriginal: BigInt(f.valorOriginal),
      cambioComercial: f.cambioComercial,
      cambioAplicado: f.cambioAplicado,
      cambioData: f.cambioData,
      valorBrl: BigInt(f.valorBrl),
      comissaoPct: f.comissaoPct,
      descontoAVistaPct: f.descontoAVistaPct,
      tarifaFixa: BigInt(f.tarifaFixa),
      escolhida: f.escolhida,
    };
    await alterar("cotacoes", c, diferencas(c, alvo), "alterar");
  }

  // A taxa de roteiro acompanha as regras da venda (as mesmas do snapshot vendido).
  if (vigente) await sincronizarTaxaRoteiro(tx, v.id, await lerRegrasDaVersao(vigente.regrasVersaoId, tx), usuarioId, agora);

  const depoisN = { situacao: "desistida" as const, encerradaPor: usuarioId, encerradaEm: agora };
  await tx.update(negociacoes).set(depoisN).where(eq(negociacoes.id, n.id));
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "negociacoes",
    registroId: n.id,
    acao: "alterar",
    antes: { situacao: n.situacao, encerradaPor: n.encerradaPor, encerradaEm: n.encerradaEm },
    depois: depoisN,
  });
  await tx.update(viagens).set({ notaCliente: null, atualizadoEm: agora }).where(eq(viagens.id, v.id));
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "viagens",
    registroId: v.id,
    acao: "alterar",
    antes: { notaCliente: v.notaCliente },
    depois: { notaCliente: null },
  });
}

/**
 * Registra negociação com o cliente numa transação (trava a viagem com `travarViagem`):
 * - `aprovado`: volta a `em_edicao` com `notaCliente = motivo` (mantém a versão aprovada);
 * - `vendida`: abre negociação pós-venda (`abrirNegociacaoNa`).
 */
export async function registrarNegociacaoNa(
  tx: Transacao,
  usuarioId: string,
  viagemId: string,
  motivo: string,
  modoEsperado?: "pre_venda" | "pos_venda",
): Promise<{ modo: "pre_venda" | "pos_venda" } | Falha> {
  const v = await travarViagem(tx, viagemId);
  if (!v) return { ok: false, erro: "Orçamento não encontrado" };
  if (v.status === "vendida") {
    if (modoEsperado === "pre_venda") {
      return {
        ok: false,
        erro: "Esta viagem foi vendida desde a proposta. Peça de novo para abrir uma negociação pós-venda.",
      };
    }
    const a = await abrirNegociacaoNa(tx, usuarioId, v, motivo);
    return "erro" in a ? a : { modo: "pos_venda" };
  }
  if (modoEsperado === "pos_venda") {
    return { ok: false, erro: "A situação desta viagem mudou desde a proposta. Peça de novo." };
  }
  if (v.status === "aguardando_aprovacao") return { ok: false, erro: MSG_AGUARDANDO_DIRETOR };
  if (v.status !== "aprovado" || !v.versaoAprovadaId) {
    return { ok: false, erro: v.versaoAprovadaId ? MSG_MUDOU_DEPOIS_DA_APROVACAO : MSG_NAO_APROVADO };
  }
  const [ver] = await tx.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, v.versaoAprovadaId)).for("update");
  if (!ver) return { ok: false, erro: MSG_NAO_APROVADO };
  const agora = new Date();
  await tx.update(viagens).set({ status: "em_edicao", notaCliente: motivo, atualizadoEm: agora }).where(eq(viagens.id, v.id));
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "viagens",
    registroId: v.id,
    acao: "alterar",
    antes: { status: v.status, notaCliente: v.notaCliente },
    depois: { status: "em_edicao", notaCliente: motivo },
  });
  return { modo: "pre_venda" };
}

import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { rotuloForma } from "@/domain/aprovacoes";
import {
  formaDaFatura,
  MSG_FATURA_CANCELADA_REEMITIR,
  MSG_FATURA_JA_CANCELADA,
  MSG_CORRIGIR_A_COMPLETAR,
  MSG_JA_ATUALIZADA,
  MSG_NADA_MUDOU,
  mensagemDoBloqueio,
  motivosParaNaoFaturar,
  msgJaTemFatura,
  retratoMudou,
  type BloqueioFatura,
  type ParcelaRetrato,
  type VendaAtual,
} from "@/domain/faturas";
import type { FormaPagamento } from "@/domain/precificacao";
import { ROTULO_MEIO } from "@/domain/venda";
import { formatarCodigoViagem } from "@/domain/viagens";
import { registrarAuditoria } from "@/server/auditoria";
import { auditarAlteracao } from "./baixas-viagem";
import { db, type Transacao } from "@/server/db/client";
import { clientes, faturas, faturasContador, faturasVersoes, parcelasReceber, vendas, versoesPrecificacao, viagens, type DadosFatura } from "@/server/db/schema";
import { travarViagem } from "@/server/trava-viagem";
import { falha, type Falha } from "./baixas-viagem";

// Fora dos arquivos "use server" de propósito: nada aqui vira endpoint. Núcleo da emissão e da reemissão de
// faturas, na transação de quem chama. Ordem das travas (spec da etapa 3, §7), com `travarViagem` (a mesma das
// baixas e do cancelamento de parcela) e as pessoas `for share` em `motivosDasVendas`:
// - emissão: viagem → (fatura repetida, só leitura) → pessoas `for share` → contador `for update`;
// - reemissão: viagem → fatura `for update` → pessoas `for share`.
// O número vem da linha única `faturas_contador`, lida com `for update` e avançada na mesma transação: rollback não
// consome número (nunca uma `sequence`).

export const VENDA_NAO_ENCONTRADA = falha("Venda não encontrada");
export const FATURA_NAO_ENCONTRADA = falha("Fatura não encontrada");

type Leitor = Transacao | typeof db;

/** Parcelas não canceladas das vendas, por número (centavos como texto). */
export async function parcelasAtuais(leitor: Leitor, vendaIds: string[]): Promise<Map<string, ParcelaRetrato[]>> {
  const mapa = new Map<string, ParcelaRetrato[]>(vendaIds.map((id) => [id, []]));
  if (vendaIds.length === 0) return mapa;
  const linhas = await leitor
    .select({ vendaId: parcelasReceber.vendaId, numero: parcelasReceber.numero, total: parcelasReceber.totalParcelas, vencimento: parcelasReceber.vencimento, valor: parcelasReceber.valor })
    .from(parcelasReceber)
    .where(and(inArray(parcelasReceber.vendaId, vendaIds), ne(parcelasReceber.status, "cancelada")))
    .orderBy(asc(parcelasReceber.numero));
  for (const l of linhas) mapa.get(l.vendaId)!.push({ numero: l.numero, total: l.total, vencimento: l.vencimento, valor: l.valor.toString() });
  return mapa;
}

/** Rótulos dos meios das parcelas à parte não canceladas de cada venda (revisão 11/12/2026). */
async function meiosAParte(leitor: Leitor, vendaIds: string[]): Promise<Map<string, string[]>> {
  const mapa = new Map<string, string[]>(vendaIds.map((id) => [id, []]));
  if (vendaIds.length === 0) return mapa;
  const linhas = await leitor
    .select({ vendaId: parcelasReceber.vendaId, meio: parcelasReceber.meio })
    .from(parcelasReceber)
    .where(and(inArray(parcelasReceber.vendaId, vendaIds), eq(parcelasReceber.aParte, true), ne(parcelasReceber.status, "cancelada")))
    .orderBy(asc(parcelasReceber.numero));
  for (const l of linhas) mapa.get(l.vendaId)!.push(ROTULO_MEIO[l.meio]);
  return mapa;
}

/** Situação atual de cada venda para comparar com o retrato da fatura: nome, documento, total (texto) e parcelas. */
export async function situacaoAtualDasVendas(leitor: Leitor, vendaIds: string[]): Promise<Map<string, VendaAtual>> {
  const mapa = new Map<string, VendaAtual>();
  if (vendaIds.length === 0) return mapa;
  const linhas = await leitor
    .select({ id: vendas.id, nome: vendas.faturaNome, documento: vendas.faturaDocumento, total: sql<string>`${vendas.total}::text`, forma: vendas.forma })
    .from(vendas)
    .where(inArray(vendas.id, vendaIds));
  const parcelas = await parcelasAtuais(leitor, vendaIds);
  const extras = await meiosAParte(leitor, vendaIds);
  for (const l of linhas) {
    const forma = formaDaFatura(rotuloForma(l.forma as FormaPagamento), extras.get(l.id)!);
    mapa.set(l.id, { nome: l.nome, documento: l.documento, total: l.total, forma, parcelas: parcelas.get(l.id)! });
  }
  return mapa;
}

/** Maior `numero` das versões aplicadas à venda e ainda não conferidas (N15); venda sem versão assim não entra no mapa. */
async function versoesAConferir(leitor: Leitor, vendaIds: string[]): Promise<Map<string, number>> {
  const linhas = await leitor
    .select({ vendaId: versoesPrecificacao.vendaId, numero: sql<number>`max(${versoesPrecificacao.numero})::int` })
    .from(versoesPrecificacao)
    .where(and(inArray(versoesPrecificacao.vendaId, vendaIds), isNotNull(versoesPrecificacao.aplicadaEm), isNull(versoesPrecificacao.conferidaEm)))
    .groupBy(versoesPrecificacao.vendaId);
  return new Map(linhas.map((l) => [l.vendaId!, l.numero]));
}

/**
 * Bloqueios da fatura de cada venda (spec §6.8): o único caminho de leitura da regra `motivosParaNaoFaturar`, usado
 * pela fila (`vendasParaFaturar`) e pelos dois núcleos abaixo, que passam a `tx` depois de `travarViagem`. Lê
 * `vendas` e a negociação a conferir (`versoesAConferir`, lida na mesma transação, depois de `travarViagem`). Venda
 * que não existe não volta no mapa: quem chama trata a ausência como recusa. Os documentos de quem viaja não entram
 * na regra desde a revisão de 11/12/2026.
 */
export async function motivosDasVendas(leitor: Leitor, vendaIds: string[]): Promise<Map<string, BloqueioFatura[]>> {
  const mapa = new Map<string, BloqueioFatura[]>();
  if (vendaIds.length === 0) return mapa;
  const linhas = await leitor
    .select({
      id: vendas.id,
      conferidaEm: vendas.conferidaEm,
      faturaNome: vendas.faturaNome,
      faturaDocumento: vendas.faturaDocumento,
      negociacaoEmAndamento: sql<boolean>`exists (select 1 from negociacoes n where n.viagem_id = ${vendas.viagemId} and n.situacao in ('aberta', 'enviada'))`,
    })
    .from(vendas)
    .where(inArray(vendas.id, vendaIds));
  if (linhas.length === 0) return mapa;
  const aConferir = await versoesAConferir(leitor, linhas.map((l) => l.id));
  for (const { id, ...situacao } of linhas) {
    mapa.set(id, motivosParaNaoFaturar({ ...situacao, negociacaoAConferir: aConferir.get(id) ?? null }));
  }
  return mapa;
}

/** Recusa pela regra da fatura, com a mensagem do primeiro bloqueio; `null` = pode faturar. */
async function recusaDaRegra(tx: Transacao, vendaId: string): Promise<Falha | null> {
  const bloqueios = (await motivosDasVendas(tx, [vendaId])).get(vendaId);
  if (!bloqueios) return VENDA_NAO_ENCONTRADA;
  return bloqueios.length > 0 ? falha(mensagemDoBloqueio(bloqueios[0])) : null;
}

/** Retrato atual da venda: nome e documento da fatura, viagem, total, forma (rótulo) e parcelas não canceladas. */
async function retratoDaVenda(tx: Transacao, vendaId: string): Promise<DadosFatura> {
  const [v] = await tx
    .select({
      nome: vendas.faturaNome,
      documento: vendas.faturaDocumento,
      total: vendas.total,
      forma: vendas.forma,
      seq: viagens.seq,
      destino: viagens.destino,
      inicio: viagens.inicio,
      fim: viagens.fim,
      codigoCliente: clientes.codigo,
    })
    .from(vendas)
    .innerJoin(viagens, eq(viagens.id, vendas.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(eq(vendas.id, vendaId));
  // Só depois de `motivosDasVendas` liberar: a venda conferida sempre tem nome e documento (CHECK no banco).
  if (v.nome === null || v.documento === null) throw new Error("Venda sem nome ou documento da fatura");
  const parcelas = (await parcelasAtuais(tx, [vendaId])).get(vendaId)!;
  const canceladas = await tx
    .select({ numero: parcelasReceber.numero, total: parcelasReceber.totalParcelas, valor: parcelasReceber.valor })
    .from(parcelasReceber)
    .where(and(eq(parcelasReceber.vendaId, vendaId), eq(parcelasReceber.status, "cancelada")))
    .orderBy(asc(parcelasReceber.numero));
  return {
    nome: v.nome,
    documento: v.documento,
    codigoViagem: formatarCodigoViagem(v.codigoCliente, v.seq),
    destino: v.destino,
    inicio: v.inicio,
    fim: v.fim,
    total: v.total.toString(),
    forma: formaDaFatura(rotuloForma(v.forma as FormaPagamento), (await meiosAParte(tx, [vendaId])).get(vendaId)!),
    parcelas,
    canceladas: canceladas.reduce((t, p) => t + p.valor, 0n).toString(),
    parcelasCanceladas: canceladas.map((p) => ({ numero: p.numero, total: p.total })),
  };
}

export type Emitida = { ok: true; numero: number; viagemId: string };

/**
 * Emite a fatura da venda: trava a viagem, recusa se a venda já tem fatura ou se a regra da fatura a bloqueia
 * (`motivosDasVendas`), lê o contador `for update`, grava a
 * fatura com esse número e a versão 1 (retrato), avança o contador e audita. Recusas voltam como `Falha` antes de
 * qualquer escrita.
 */
export async function emitirFaturaNa(tx: Transacao, usuarioId: string, vendaId: string): Promise<Emitida | Falha> {
  const [venda] = await tx.select({ viagemId: vendas.viagemId }).from(vendas).where(eq(vendas.id, vendaId));
  if (!venda) return VENDA_NAO_ENCONTRADA;
  if (!(await travarViagem(tx, venda.viagemId))) return VENDA_NAO_ENCONTRADA;
  const [existente] = await tx.select({ numero: faturas.numero }).from(faturas).where(and(eq(faturas.vendaId, vendaId), isNull(faturas.canceladaEm)));
  if (existente) return falha(msgJaTemFatura(existente.numero));
  // A regra da fatura antes do contador: venda bloqueada não consome número.
  const recusa = await recusaDaRegra(tx, vendaId);
  if (recusa) return recusa;
  const dados = await retratoDaVenda(tx, vendaId);

  const [c] = await tx.select({ proximo: faturasContador.proximo }).from(faturasContador).where(eq(faturasContador.id, 1)).for("update");
  if (!c) throw new Error("Contador de faturas ausente");
  const [f] = await tx.insert(faturas).values({ vendaId, numero: c.proximo, emitidaPor: usuarioId }).returning();
  const [v] = await tx.insert(faturasVersoes).values({ faturaId: f.id, versao: 1, emitidaPor: usuarioId, dados }).returning();
  await tx.update(faturasContador).set({ proximo: sql`${faturasContador.proximo} + 1` }).where(eq(faturasContador.id, 1));

  await registrarAuditoria(tx, { usuarioId, tabela: "faturas", registroId: f.id, acao: "criar", depois: { vendaId, numero: f.numero } });
  await registrarAuditoria(tx, { usuarioId, tabela: "faturas_versoes", registroId: v.id, acao: "criar", depois: { faturaId: f.id, versao: 1, dados } });
  return { ok: true, numero: f.numero, viagemId: venda.viagemId };
}

export type Reemitida = { ok: true; numero: number; versao: number; viagemId: string };

/**
 * Nova versão (`max + 1`) com o retrato atual e o mesmo número; recusa se a regra da fatura bloqueia a venda ou se o
 * retrato da última já está em dia.
 */
export async function reemitirFaturaNa(tx: Transacao, usuarioId: string, faturaId: string): Promise<Reemitida | Falha> {
  const [achada] = await tx
    .select({ viagemId: vendas.viagemId })
    .from(faturas)
    .innerJoin(vendas, eq(vendas.id, faturas.vendaId))
    .where(eq(faturas.id, faturaId));
  if (!achada) return FATURA_NAO_ENCONTRADA;
  if (!(await travarViagem(tx, achada.viagemId))) return FATURA_NAO_ENCONTRADA;
  const [f] = await tx.select().from(faturas).where(eq(faturas.id, faturaId)).for("update");
  // Ordem (F9): não encontrada, cancelada, regra da etapa 2, já atualizada.
  if (f.canceladaEm) return falha(MSG_FATURA_CANCELADA_REEMITIR);
  // A regra da fatura antes de comparar o retrato: um motivo das etapas 3 e 4 também barra a reemissão.
  const recusa = await recusaDaRegra(tx, f.vendaId);
  if (recusa) return recusa;
  const [ultima] = await tx
    .select({ versao: faturasVersoes.versao, dados: faturasVersoes.dados })
    .from(faturasVersoes)
    .where(eq(faturasVersoes.faturaId, faturaId))
    .orderBy(desc(faturasVersoes.versao))
    .limit(1);
  const atual = (await situacaoAtualDasVendas(tx, [f.vendaId])).get(f.vendaId)!;
  if (!retratoMudou(ultima.dados, atual)) return falha(MSG_JA_ATUALIZADA);
  const dados = await retratoDaVenda(tx, f.vendaId);
  const versao = ultima.versao + 1;
  const [v] = await tx.insert(faturasVersoes).values({ faturaId, versao, emitidaPor: usuarioId, dados }).returning();
  await registrarAuditoria(tx, { usuarioId, tabela: "faturas_versoes", registroId: v.id, acao: "criar", depois: { faturaId, versao, dados } });
  return { ok: true, numero: f.numero, versao, viagemId: achada.viagemId };
}

export type Cancelada = { ok: true; numero: number; viagemId: string };

/**
 * Cancela a fatura com motivo (spec §6.3): viagem (`travarViagem`, não `naViagemVendidaNa`: viagem conciliada também
 * cancela) → fatura `for update` → recusa se já cancelada → grava os três campos → auditoria. Não mexe em parcelas
 * nem baixas; o número cancelado nunca volta. O motivo já vem validado pela action.
 */
export async function cancelarFaturaNa(tx: Transacao, usuarioId: string, faturaId: string, motivo: string): Promise<Cancelada | Falha> {
  const [achada] = await tx
    .select({ viagemId: vendas.viagemId })
    .from(faturas)
    .innerJoin(vendas, eq(vendas.id, faturas.vendaId))
    .where(eq(faturas.id, faturaId));
  if (!achada) return FATURA_NAO_ENCONTRADA;
  if (!(await travarViagem(tx, achada.viagemId))) return FATURA_NAO_ENCONTRADA;
  const [f] = await tx.select().from(faturas).where(eq(faturas.id, faturaId)).for("update");
  if (f.canceladaEm) return falha(MSG_FATURA_JA_CANCELADA);
  // `clock_timestamp()` (relógio do banco, lido depois das travas), não `now()`: a data do cancelamento nunca
  // antecede a de uma reemissão que o precedeu na fila das travas.
  const [c] = await tx
    .update(faturas)
    .set({ canceladaEm: sql`clock_timestamp()`, canceladaPor: usuarioId, motivoCancelamento: motivo })
    .where(eq(faturas.id, faturaId))
    .returning({ canceladaEm: faturas.canceladaEm });
  const depois = { canceladaEm: c.canceladaEm, canceladaPor: usuarioId, motivoCancelamento: motivo };
  await registrarAuditoria(tx, { usuarioId, tabela: "faturas", registroId: faturaId, acao: "alterar", antes: { canceladaEm: null }, depois });
  return { ok: true, numero: f.numero, viagemId: achada.viagemId };
}

export type Corrigida = { ok: true; viagemId: string; faturaId: string | null };

/**
 * Corrige nome e documento da fatura na venda conferida (spec §6.4): viagem (`travarViagem`, não `naViagemVendidaNa`:
 * viagem conciliada também corrige) → venda `for update` → recusa se a conferência não foi feita ou nada mudou →
 * grava e audita. Não emite nem reemite: a fatura fica desatualizada até a reemissão. Os dados já vêm validados.
 */
export async function corrigirDadosDaFaturaNa(
  tx: Transacao,
  usuarioId: string,
  vendaId: string,
  dados: { faturaNome: string; faturaDocumento: string },
): Promise<Corrigida | Falha> {
  const [achada] = await tx.select({ viagemId: vendas.viagemId }).from(vendas).where(eq(vendas.id, vendaId));
  if (!achada) return VENDA_NAO_ENCONTRADA;
  if (!(await travarViagem(tx, achada.viagemId))) return VENDA_NAO_ENCONTRADA;
  const [venda] = await tx.select().from(vendas).where(eq(vendas.id, vendaId)).for("update");
  if (!venda) return VENDA_NAO_ENCONTRADA;
  if (!venda.conferidaEm) return falha(MSG_CORRIGIR_A_COMPLETAR);
  if (venda.faturaNome === dados.faturaNome && venda.faturaDocumento === dados.faturaDocumento) return falha(MSG_NADA_MUDOU);
  const depois = { faturaNome: dados.faturaNome, faturaDocumento: dados.faturaDocumento };
  await tx.update(vendas).set(depois).where(eq(vendas.id, vendaId));
  await auditarAlteracao(tx, usuarioId, "vendas", venda, depois);
  const [ativa] = await tx.select({ id: faturas.id }).from(faturas).where(and(eq(faturas.vendaId, vendaId), isNull(faturas.canceladaEm)));
  return { ok: true, viagemId: achada.viagemId, faturaId: ativa?.id ?? null };
}

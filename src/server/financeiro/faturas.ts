import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { rotuloForma, type Snapshot } from "@/domain/aprovacoes";
import {
  composicaoDaFatura,
  formaDaFatura,
  formaDasParcelas,
  itensDaFatura,
  MOTIVO_CORRECAO_DE_DADOS,
  MSG_CORRIGIR_A_COMPLETAR,
  MSG_CORRIGIR_PELA_FATURA,
  MSG_FATURA_CANCELADA_CORRIGIR,
  MSG_FATURA_JA_CANCELADA,
  MSG_NADA_A_FATURAR,
  MSG_NADA_MUDOU,
  mensagemDoBloqueio,
  motivosParaNaoFaturar,
  msgJaTemFatura,
  pendenteDeFaturar,
  type BloqueioFatura,
  type ParcelaRetrato,
} from "@/domain/faturas";
import { precoPorItemDaVersao } from "@/domain/negociacao";
import type { FormaPagamento, TipoItem } from "@/domain/precificacao";
import { ROTULO_MEIO, type MeioRecebimento } from "@/domain/venda";
import { formatarCodigoViagem } from "@/domain/viagens";
import { registrarAuditoria } from "@/server/auditoria";
import { auditarAlteracao } from "./baixas-viagem";
import { db, type Transacao } from "@/server/db/client";
import { clientes, faturas, faturasContador, faturasVersoes, parcelasReceber, vendas, versoesPrecificacao, viagens, type DadosFatura } from "@/server/db/schema";
import { lerRegrasDaVersao } from "@/server/queries/regras";
import { travarViagem } from "@/server/trava-viagem";
import { falha, type Falha } from "./baixas-viagem";

// Fora dos arquivos "use server" de propósito: nada aqui vira endpoint. Núcleo da emissão, do cancelamento e da
// correção de faturas, na transação de quem chama. Decisão 14/12/2026 (spec 2026-12-14-fatura-imutavel): a fatura
// não muda depois de emitida. Cada uma cobre itens e parcelas congelados (`itens_ids`, `parcelas_ids`); o que a
// negociação inclui à parte sai numa complementar; a correção de nome ou documento cancela e emite outra. A venda
// pode ter várias faturas ativas: a concorrência é da `travarViagem` e do contador `for update`. Ordem das travas:
// viagem → (fatura `for update`, na correção) → pessoas `for share` → contador `for update`.
// O número vem da linha única `faturas_contador`, lida com `for update` e avançada na mesma transação: rollback não
// consome número (nunca uma `sequence`).

export const VENDA_NAO_ENCONTRADA = falha("Venda não encontrada");
export const FATURA_NAO_ENCONTRADA = falha("Fatura não encontrada");

type Leitor = Transacao | typeof db;

/** Fatura ativa da venda, o que ela cobre e se é complementar (o retrato tem `complementarDe`). */
export type FaturaAtiva = { id: string; numero: number; itensIds: string[]; parcelasIds: string[]; versaoId: string | null; complementar: boolean };

/** O que a venda tem a faturar (R1): as faturas ativas (menor número primeiro) e o que nenhuma delas cobre. */
export type AFaturar = {
  ativas: FaturaAtiva[];
  /**
   * Número da fatura principal ativa (a primeira ativa que não é complementar): com ela, a próxima fatura é a
   * complementar dela; sem ela (nenhuma ativa, ou a principal cancelada e só complementares ativas), a próxima é a
   * principal, com a forma da venda.
   */
  complementarDe: number | null;
  itens: string[];
  parcelas: string[];
  /** Σ das parcelas pendentes (centavos): o que a próxima fatura cobra. */
  valor: bigint;
  /** Meios e primeiro vencimento das parcelas pendentes (a fila mostra a forma da complementar). */
  meios: MeioRecebimento[];
  primeiroVencimento: string | null;
};

/**
 * Pendente de faturar de cada venda (R1, `pendenteDeFaturar`): o único caminho de leitura da regra, usado pela fila,
 * pela emissão (na transação, depois de `travarViagem`), pela ficha da viagem e pelas negociações. Venda que não
 * existe não volta no mapa.
 */
export async function aFaturarDasVendas(leitor: Leitor, vendaIds: string[]): Promise<Map<string, AFaturar>> {
  const mapa = new Map<string, AFaturar>();
  if (vendaIds.length === 0) return mapa;
  // Só id e tipo dos itens do snapshot (o snapshot inteiro não precisa sair do banco).
  const vs = await leitor
    .select({
      id: vendas.id,
      itens: sql<{ id: string; tipo: TipoItem }[]>`(select coalesce(jsonb_agg(jsonb_build_object('id', i ->> 'id', 'tipo', i ->> 'tipo')), '[]'::jsonb)
        from jsonb_array_elements(${versoesPrecificacao.snapshot} -> 'itens') i)`,
    })
    .from(vendas)
    .innerJoin(versoesPrecificacao, eq(versoesPrecificacao.id, vendas.versaoId))
    .where(inArray(vendas.id, vendaIds));
  if (vs.length === 0) return mapa;
  const ids = vs.map((v) => v.id);
  const [ativas, parcelas] = await Promise.all([
    leitor
      .select({
        id: faturas.id,
        numero: faturas.numero,
        vendaId: faturas.vendaId,
        itensIds: faturas.itensIds,
        parcelasIds: faturas.parcelasIds,
        versaoId: faturas.versaoId,
        // `"faturas"."id"` à mão: no select de uma tabela só o Drizzle não qualifica a coluna (seria `fv.id`).
        complementar: sql<boolean>`(select (fv.dados ->> 'complementarDe') is not null from faturas_versoes fv where fv.fatura_id = "faturas"."id" order by fv.versao desc limit 1)`,
      })
      .from(faturas)
      .where(and(inArray(faturas.vendaId, ids), isNull(faturas.canceladaEm)))
      .orderBy(asc(faturas.numero)),
    leitor
      .select({
        id: parcelasReceber.id,
        vendaId: parcelasReceber.vendaId,
        status: parcelasReceber.status,
        valor: parcelasReceber.valor,
        meio: parcelasReceber.meio,
        vencimento: parcelasReceber.vencimento,
      })
      .from(parcelasReceber)
      .where(inArray(parcelasReceber.vendaId, ids))
      .orderBy(asc(parcelasReceber.numero)),
  ]);
  for (const v of vs) {
    const daVenda = ativas
      .filter((f) => f.vendaId === v.id)
      .map((f) => ({ id: f.id, numero: f.numero, itensIds: f.itensIds, parcelasIds: f.parcelasIds, versaoId: f.versaoId, complementar: f.complementar === true }));
    const ps = parcelas.filter((p) => p.vendaId === v.id);
    const pendente = pendenteDeFaturar({ itens: v.itens, parcelas: ps, ativas: daVenda });
    const pendentes = new Set(pendente.parcelas);
    const ab = ps.filter((p) => pendentes.has(p.id));
    mapa.set(v.id, {
      ativas: daVenda,
      complementarDe: daVenda.find((f) => !f.complementar)?.numero ?? null,
      ...pendente,
      valor: ab.reduce((t, p) => t + p.valor, 0n),
      meios: ab.map((p) => p.meio),
      primeiroVencimento: ab.map((p) => p.vencimento).sort()[0] ?? null,
    });
  }
  return mapa;
}

const temPendente = (a: AFaturar) => a.itens.length > 0 || a.parcelas.length > 0;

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
 * pela fila (`vendasParaFaturar`) e pela emissão, que passa a `tx` depois de `travarViagem`. Lê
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
      // Coluna qualificada à mão: no select de uma tabela só o Drizzle escreve `"viagem_id"` sem a tabela, e dentro da
      // subconsulta isso seria `n.viagem_id` (qualquer negociação travaria todas as vendas).
      negociacaoEmAndamento: sql<boolean>`exists (select 1 from negociacoes n where n.viagem_id = "vendas"."viagem_id" and n.situacao in ('aberta', 'enviada'))`,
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


/** Último retrato de cada fatura (a versão de maior número; só as faturas antigas, reemitidas, têm mais de uma). */
async function ultimosRetratos(leitor: Leitor, faturaIds: string[]): Promise<Map<string, DadosFatura>> {
  if (faturaIds.length === 0) return new Map();
  const linhas = await leitor
    .select({ faturaId: faturasVersoes.faturaId, dados: faturasVersoes.dados })
    .from(faturasVersoes)
    .where(inArray(faturasVersoes.faturaId, faturaIds))
    .orderBy(asc(faturasVersoes.faturaId), desc(faturasVersoes.versao));
  const mapa = new Map<string, DadosFatura>();
  for (const l of linhas) if (!mapa.has(l.faturaId)) mapa.set(l.faturaId, l.dados);
  return mapa;
}

/**
 * Vendido congelado de cada item já faturado (a `base` da complementar, R2): o do retrato de cada fatura ativa. A
 * fatura de antes de 14/12/2026 não tem itens no retrato: o preço da versão gravada nela (`versao_id`, da migração
 * 0076) repartido entre os itens que ela cobre.
 */
async function vendidosFaturados(tx: Transacao, ativas: FaturaAtiva[]): Promise<Map<string, bigint>> {
  const base = new Map<string, bigint>();
  const retratos = await ultimosRetratos(tx, ativas.map((f) => f.id));
  for (const f of ativas) {
    const itens = retratos.get(f.id)?.itens;
    if (itens) {
      for (const i of itens) base.set(i.id, BigInt(i.vendido));
      continue;
    }
    if (!f.versaoId) continue;
    const [ver] = await tx
      .select({ snapshot: versoesPrecificacao.snapshot, preco: versoesPrecificacao.preco, regrasVersaoId: versoesPrecificacao.regrasVersaoId })
      .from(versoesPrecificacao)
      .where(eq(versoesPrecificacao.id, f.versaoId));
    const precos = precoPorItemDaVersao(ver.snapshot as Snapshot, ver.preco, await lerRegrasDaVersao(ver.regrasVersaoId, tx));
    for (const id of f.itensIds) base.set(id, precos.get(id) ?? 0n);
  }
  return base;
}

/**
 * Retrato da próxima fatura da venda (R1, R2): nome e documento da venda, viagem, os itens pendentes com vendido,
 * repasse e comissão, as parcelas pendentes e a composição. Primeira fatura: todos os itens e parcelas, a forma da
 * venda. Complementar: só o pendente, a forma das parcelas dela e o número da primeira fatura ativa. As canceladas
 * que nenhuma fatura ativa mostrou entram em `canceladas` (na complementar, só as à parte), para o retrato fechar.
 */
async function retratoDaEmissao(tx: Transacao, vendaId: string, af: AFaturar): Promise<{ dados: DadosFatura; versaoId: string; canceladasIds: string[] }> {
  const [v] = await tx
    .select({
      nome: vendas.faturaNome,
      documento: vendas.faturaDocumento,
      forma: vendas.forma,
      versaoId: vendas.versaoId,
      seq: viagens.seq,
      destino: viagens.destino,
      inicio: viagens.inicio,
      fim: viagens.fim,
      codigoCliente: clientes.codigo,
      snapshot: versoesPrecificacao.snapshot,
      preco: versoesPrecificacao.preco,
      regrasVersaoId: versoesPrecificacao.regrasVersaoId,
    })
    .from(vendas)
    .innerJoin(viagens, eq(viagens.id, vendas.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .innerJoin(versoesPrecificacao, eq(versoesPrecificacao.id, vendas.versaoId))
    .where(eq(vendas.id, vendaId));
  // Só depois de `motivosDasVendas` liberar: a venda conferida sempre tem nome e documento (CHECK no banco).
  if (v.nome === null || v.documento === null) throw new Error("Venda sem nome ou documento da fatura");
  // Principal (sem complementar ativa dela): forma da venda e todas as canceladas. A `base` vem de qualquer fatura
  // ativa (a complementar que ficou quando a principal foi cancelada também tem itens com preço congelado).
  const primeira = af.complementarDe === null;
  const base = af.ativas.length === 0 ? null : await vendidosFaturados(tx, af.ativas);
  const itens = itensDaFatura({ snapshot: v.snapshot as Snapshot, preco: v.preco, regras: await lerRegrasDaVersao(v.regrasVersaoId, tx), ids: af.itens, base });

  const todas = await tx.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, vendaId)).orderBy(asc(parcelasReceber.numero));
  const pendentes = new Set(af.parcelas);
  const cobertas = todas.filter((p) => pendentes.has(p.id));
  const jaMostradas = new Set(af.ativas.flatMap((f) => f.parcelasIds));
  const canceladas = todas.filter((p) => p.status === "cancelada" && !jaMostradas.has(p.id) && (primeira || p.aParte));
  const somaCanceladas = canceladas.reduce((t, p) => t + p.valor, 0n);
  const composicao = composicaoDaFatura(itens, cobertas.reduce((t, p) => t + p.valor, 0n) + somaCanceladas);
  const forma = primeira
    ? formaDaFatura(rotuloForma(v.forma as FormaPagamento), cobertas.filter((p) => p.aParte).map((p) => ROTULO_MEIO[p.meio]))
    : formaDasParcelas(cobertas.map((p) => p.meio));
  const parcelas: ParcelaRetrato[] = cobertas.map((p) => ({ numero: p.numero, total: p.totalParcelas, vencimento: p.vencimento, valor: p.valor.toString() }));

  const dados: DadosFatura = {
    nome: v.nome,
    documento: v.documento,
    codigoViagem: formatarCodigoViagem(v.codigoCliente, v.seq),
    destino: v.destino,
    inicio: v.inicio,
    fim: v.fim,
    total: composicao.total.toString(),
    forma,
    parcelas,
    canceladas: somaCanceladas.toString(),
    parcelasCanceladas: canceladas.map((p) => ({ numero: p.numero, total: p.totalParcelas })),
    itens,
    composicao: {
      itens: composicao.itens.toString(),
      taxaServico: composicao.taxaServico.toString(),
      repasse: composicao.repasse.toString(),
      comissao: composicao.comissao.toString(),
      taxas: composicao.taxas.toString(),
    },
    ...(af.complementarDe === null ? {} : { complementarDe: af.complementarDe }),
  };
  return { dados, versaoId: v.versaoId, canceladasIds: canceladas.map((p) => p.id) };
}

/**
 * Grava a fatura com o próximo número (contador `for update`, avançado na mesma transação), o que ela cobre e a
 * versão 1 do retrato, e audita. A única escrita de fatura nova: emissão e correção passam por aqui.
 */
async function gravarFatura(
  tx: Transacao,
  usuarioId: string,
  cobre: { vendaId: string; itensIds: string[]; parcelasIds: string[]; versaoId: string | null },
  dados: DadosFatura,
): Promise<{ id: string; numero: number }> {
  const [c] = await tx.select({ proximo: faturasContador.proximo }).from(faturasContador).where(eq(faturasContador.id, 1)).for("update");
  if (!c) throw new Error("Contador de faturas ausente");
  const [f] = await tx.insert(faturas).values({ ...cobre, numero: c.proximo, emitidaPor: usuarioId }).returning();
  const [v] = await tx.insert(faturasVersoes).values({ faturaId: f.id, versao: 1, emitidaPor: usuarioId, dados }).returning();
  await tx.update(faturasContador).set({ proximo: sql`${faturasContador.proximo} + 1` }).where(eq(faturasContador.id, 1));
  await registrarAuditoria(tx, { usuarioId, tabela: "faturas", registroId: f.id, acao: "criar", depois: { ...cobre, numero: f.numero } });
  await registrarAuditoria(tx, { usuarioId, tabela: "faturas_versoes", registroId: v.id, acao: "criar", depois: { faturaId: f.id, versao: 1, dados } });
  return { id: f.id, numero: f.numero };
}

export type Emitida = { ok: true; numero: number; viagemId: string; complementar: boolean };

/**
 * Emite a próxima fatura da venda (R1): trava a viagem, recusa se nada está pendente (tudo já faturado) ou se a regra
 * da fatura a bloqueia (`motivosDasVendas`), monta o retrato e grava com o próximo número. Sem fatura ativa é a
 * primeira; com ela, a complementar (só o que nenhuma ativa cobre). Recusas voltam como `Falha` antes de qualquer
 * escrita.
 */
export async function emitirFaturaNa(tx: Transacao, usuarioId: string, vendaId: string): Promise<Emitida | Falha> {
  const [venda] = await tx.select({ viagemId: vendas.viagemId }).from(vendas).where(eq(vendas.id, vendaId));
  if (!venda) return VENDA_NAO_ENCONTRADA;
  if (!(await travarViagem(tx, venda.viagemId))) return VENDA_NAO_ENCONTRADA;
  const af = (await aFaturarDasVendas(tx, [vendaId])).get(vendaId);
  if (!af) return VENDA_NAO_ENCONTRADA;
  if (!temPendente(af)) return falha(af.ativas.length > 0 ? msgJaTemFatura(af.ativas[0].numero) : MSG_NADA_A_FATURAR);
  // A regra da fatura antes do contador: venda bloqueada não consome número.
  const recusa = await recusaDaRegra(tx, vendaId);
  if (recusa) return recusa;
  const { dados, versaoId, canceladasIds } = await retratoDaEmissao(tx, vendaId, af);
  // As canceladas que o retrato mostra também são da fatura: desfeito o cancelamento, a parcela não vira complementar.
  const parcelasIds = [...af.parcelas, ...canceladasIds];
  const f = await gravarFatura(tx, usuarioId, { vendaId, itensIds: af.itens, parcelasIds, versaoId }, dados);
  return { ok: true, numero: f.numero, viagemId: venda.viagemId, complementar: af.complementarDe !== null };
}

export type Cancelada = { ok: true; numero: number; viagemId: string };

/** Grava o cancelamento (os três campos) e audita. `clock_timestamp()`: o relógio do banco, lido depois das travas. */
async function gravarCancelamento(tx: Transacao, usuarioId: string, faturaId: string, motivo: string): Promise<void> {
  const [c] = await tx
    .update(faturas)
    .set({ canceladaEm: sql`clock_timestamp()`, canceladaPor: usuarioId, motivoCancelamento: motivo })
    .where(eq(faturas.id, faturaId))
    .returning({ canceladaEm: faturas.canceladaEm });
  const depois = { canceladaEm: c.canceladaEm, canceladaPor: usuarioId, motivoCancelamento: motivo };
  await registrarAuditoria(tx, { usuarioId, tabela: "faturas", registroId: faturaId, acao: "alterar", antes: { canceladaEm: null }, depois });
}

/** Viagem da fatura travada e a fatura `for update`; `null` se a fatura não existe. */
async function faturaTravada(tx: Transacao, faturaId: string) {
  const [achada] = await tx
    .select({ viagemId: vendas.viagemId })
    .from(faturas)
    .innerJoin(vendas, eq(vendas.id, faturas.vendaId))
    .where(eq(faturas.id, faturaId));
  if (!achada) return null;
  if (!(await travarViagem(tx, achada.viagemId))) return null;
  const [f] = await tx.select().from(faturas).where(eq(faturas.id, faturaId)).for("update");
  return { f, viagemId: achada.viagemId };
}

/**
 * Cancela a fatura com motivo (spec §6.3): viagem (`travarViagem`, não `naViagemVendidaNa`: viagem conciliada também
 * cancela) → fatura `for update` → recusa se já cancelada → grava os três campos → auditoria. Não mexe em parcelas
 * nem baixas; o número cancelado nunca volta e o que ela cobria volta a ficar pendente de faturar. O motivo já vem
 * validado pela action.
 */
export async function cancelarFaturaNa(tx: Transacao, usuarioId: string, faturaId: string, motivo: string): Promise<Cancelada | Falha> {
  const t = await faturaTravada(tx, faturaId);
  if (!t) return FATURA_NAO_ENCONTRADA;
  if (t.f.canceladaEm) return falha(MSG_FATURA_JA_CANCELADA);
  await gravarCancelamento(tx, usuarioId, faturaId, motivo);
  return { ok: true, numero: t.f.numero, viagemId: t.viagemId };
}

type DadosCorrigidos = { faturaNome: string; faturaDocumento: string };

/** Grava nome e documento na venda (travada `for update`) e audita, se mudaram. */
async function gravarDadosNaVenda(tx: Transacao, usuarioId: string, venda: typeof vendas.$inferSelect, dados: DadosCorrigidos): Promise<void> {
  if (venda.faturaNome === dados.faturaNome && venda.faturaDocumento === dados.faturaDocumento) return;
  const depois = { faturaNome: dados.faturaNome, faturaDocumento: dados.faturaDocumento };
  await tx.update(vendas).set(depois).where(eq(vendas.id, venda.id));
  await auditarAlteracao(tx, usuarioId, "vendas", venda, depois);
}

export type Corrigida = { ok: true; viagemId: string; numero: number; faturaId: string; cancelada: number };

/**
 * Correção de nome ou documento de uma fatura (R4, decisão 14/12/2026): nenhum documento muda depois de emitido, então
 * a correção grava os dados na venda, cancela a fatura com "Correção de dados da fatura" e emite outra (número novo)
 * com os mesmos itens, parcelas e valores do retrato cancelado, só com o nome e o documento novos. "Nada mudou" é
 * comparado com o retrato da fatura (não com a venda: a venda já pode ter o nome novo, corrigido em outra fatura
 * dela). Todas as recusas vêm antes da primeira escrita (a `Falha` não desfaz a transação). Viagem conciliada também
 * corrige. Os dados já vêm validados.
 */
export async function corrigirDadosDaFaturaNa(tx: Transacao, usuarioId: string, faturaId: string, dados: DadosCorrigidos): Promise<Corrigida | Falha> {
  const t = await faturaTravada(tx, faturaId);
  if (!t) return FATURA_NAO_ENCONTRADA;
  const { f } = t;
  if (f.canceladaEm) return falha(MSG_FATURA_CANCELADA_CORRIGIR);
  const [venda] = await tx.select().from(vendas).where(eq(vendas.id, f.vendaId)).for("update");
  if (!venda.conferidaEm) return falha(MSG_CORRIGIR_A_COMPLETAR);
  const retrato = (await ultimosRetratos(tx, [faturaId])).get(faturaId)!;
  if (retrato.nome === dados.faturaNome && retrato.documento === dados.faturaDocumento) return falha(MSG_NADA_MUDOU);

  await gravarDadosNaVenda(tx, usuarioId, venda, dados);
  await gravarCancelamento(tx, usuarioId, faturaId, MOTIVO_CORRECAO_DE_DADOS);
  const nova = await gravarFatura(
    tx,
    usuarioId,
    { vendaId: f.vendaId, itensIds: f.itensIds, parcelasIds: f.parcelasIds, versaoId: f.versaoId },
    { ...retrato, nome: dados.faturaNome, documento: dados.faturaDocumento, substitui: f.numero },
  );
  return { ok: true, viagemId: t.viagemId, numero: nova.numero, faturaId: nova.id, cancelada: f.numero };
}

/**
 * Corrige nome e documento da fatura na venda conferida e ainda sem fatura ativa (spec §6.4): viagem
 * (`travarViagem`; viagem conciliada também corrige) → venda `for update` → recusa se a conferência não foi feita,
 * se a venda já tem fatura ativa (a correção é pela fatura, R4) ou se nada mudou → grava e audita.
 */
export async function corrigirDadosDaVendaNa(tx: Transacao, usuarioId: string, vendaId: string, dados: DadosCorrigidos): Promise<{ ok: true; viagemId: string } | Falha> {
  const [achada] = await tx.select({ viagemId: vendas.viagemId }).from(vendas).where(eq(vendas.id, vendaId));
  if (!achada) return VENDA_NAO_ENCONTRADA;
  if (!(await travarViagem(tx, achada.viagemId))) return VENDA_NAO_ENCONTRADA;
  const [venda] = await tx.select().from(vendas).where(eq(vendas.id, vendaId)).for("update");
  if (!venda) return VENDA_NAO_ENCONTRADA;
  if (!venda.conferidaEm) return falha(MSG_CORRIGIR_A_COMPLETAR);
  const [ativa] = await tx.select({ id: faturas.id }).from(faturas).where(and(eq(faturas.vendaId, vendaId), isNull(faturas.canceladaEm))).limit(1);
  if (ativa) return falha(MSG_CORRIGIR_PELA_FATURA);
  if (venda.faturaNome === dados.faturaNome && venda.faturaDocumento === dados.faturaDocumento) return falha(MSG_NADA_MUDOU);
  await gravarDadosNaVenda(tx, usuarioId, venda, dados);
  return { ok: true, viagemId: achada.viagemId };
}

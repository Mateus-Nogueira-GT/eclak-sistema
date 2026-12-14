import "server-only";
import { and, asc, desc, eq, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias, type PgSelect } from "drizzle-orm/pg-core";
import { rotuloForma } from "@/domain/aprovacoes";
import {
  buscaPorNumero,
  FATURAS_POR_PAGINA,
  filtroFaturasDaUrl,
  filtroFaturasSchema,
  retratoMudou,
  totaisDaFatura,
  type BloqueioFatura,
  type FiltroFaturas,
  type TotaisFatura,
} from "@/domain/faturas";
import { PERFIS_FINANCEIRO } from "@/domain/perfis";
import type { FormaPagamento } from "@/domain/precificacao";
import type { StatusParcela } from "@/domain/venda";
import { formatarCodigoViagem } from "@/domain/viagens";
import { ehUuid } from "@/server/acesso";
import { exigirPerfil } from "@/server/auth";
import { db } from "@/server/db/client";
import { clientes, faturas, faturasContador, faturasVersoes, parcelasReceber, usuarios, vendas, viagens, type DadosFatura } from "@/server/db/schema";
import { motivosDasVendas, situacaoAtualDasVendas } from "@/server/financeiro/faturas";

// Leituras das faturas (só Diretor e financeiros). "Desatualizada" é calculada aqui: retrato da última versão ×
// situação atual da venda (`retratoMudou` sobre `situacaoAtualDasVendas`, a mesma regra que a reemissão usa para
// recusar). Fatura cancelada nunca é desatualizada.

export type VendaParaFaturar = {
  vendaId: string;
  viagemId: string;
  codigoViagem: string;
  destino: string;
  clienteId: string;
  /** Cliente (grupo) e nome da fatura (nulo enquanto a venda está a completar). */
  cliente: string;
  faturaNome: string | null;
  /** "Boleto em 2x". */
  forma: string;
  parcelas: number;
  primeiroVencimento: string;
  total: bigint;
  /** Data da venda (aceite do cliente). */
  aceiteEm: string;
  /** O que impede emitir agora (`motivosDasVendas`, a mesma regra dos núcleos); vazio = pode emitir. */
  bloqueios: BloqueioFatura[];
  /** Última fatura cancelada da venda (maior número), quando a venda volta à fila depois de um cancelamento. */
  ultimaCancelada: { numero: number; canceladaEm: Date } | null;
  /**
   * Negociação da viagem em andamento (aberta ou com o Diretor): não bloqueia, mas a fatura vai precisar ser reemitida
   * quando ela for aplicada (revisão 14/12/2026).
   */
  negociacaoEmAndamento: boolean;
};

/**
 * Vendas sem fatura ativa, com os bloqueios da regra da fatura: prontas (sem bloqueio) primeiro, depois as
 * bloqueadas; cada grupo da venda mais antiga (aceite) para a mais nova.
 */
export async function vendasParaFaturar(): Promise<VendaParaFaturar[]> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  const linhas = await db
    .select({
      vendaId: vendas.id,
      viagemId: viagens.id,
      seq: viagens.seq,
      codigoCliente: clientes.codigo,
      destino: viagens.destino,
      clienteId: clientes.id,
      cliente: clientes.grupo,
      faturaNome: vendas.faturaNome,
      forma: vendas.forma,
      parcelas: vendas.parcelas,
      primeiroVencimento: vendas.primeiroVencimento,
      total: vendas.total,
      aceiteEm: vendas.aceiteEm,
      canceladaNumero: sql<number | null>`(select max(fc.numero) from faturas fc where fc.venda_id = ${vendas.id} and fc.cancelada_em is not null)`,
      canceladaEm: sql`(select fc.cancelada_em from faturas fc where fc.venda_id = ${vendas.id} and fc.cancelada_em is not null
        order by fc.numero desc limit 1)`.mapWith(faturas.canceladaEm),
      negociacaoEmAndamento: sql<boolean>`exists (select 1 from negociacoes n where n.viagem_id = ${viagens.id} and n.situacao in ('aberta', 'enviada'))`,
    })
    .from(vendas)
    .innerJoin(viagens, eq(viagens.id, vendas.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .leftJoin(faturas, and(eq(faturas.vendaId, vendas.id), isNull(faturas.canceladaEm)))
    .where(and(isNull(faturas.id), isNull(viagens.excluidoEm)))
    .orderBy(asc(vendas.aceiteEm), asc(vendas.criadoEm));
  const bloqueios = await motivosDasVendas(db, linhas.map((l) => l.vendaId));
  const fila = linhas.map(({ seq, codigoCliente, forma, canceladaNumero, canceladaEm, ...l }) => ({
    ...l,
    codigoViagem: formatarCodigoViagem(codigoCliente, seq),
    forma: rotuloForma(forma as FormaPagamento),
    // Venda ausente no mapa: falha fechado, como nos núcleos de emissão.
    bloqueios: bloqueios.get(l.vendaId) ?? [{ motivo: "venda_a_completar" as const, detalhe: null }],
    ultimaCancelada: canceladaNumero !== null && canceladaEm ? { numero: canceladaNumero, canceladaEm } : null,
  }));
  // `sort` é estável: dentro de cada grupo fica a ordem do aceite.
  return fila.sort((a, b) => Number(a.bloqueios.length > 0) - Number(b.bloqueios.length > 0));
}

export type FaturaLista = {
  id: string;
  numero: number;
  viagemId: string;
  cliente: string;
  /** Do retrato da última versão. */
  nome: string;
  codigoViagem: string;
  destino: string;
  forma: string;
  /** Total a pagar da última versão (Σ das parcelas do retrato). */
  total: bigint;
  /** Primeira emissão (versão 1). */
  emitidaEm: Date;
  versao: number;
  /** Emissão da última versão. */
  versaoEmitidaEm: Date;
  /** Σ das parcelas recebidas (valor recebido). */
  recebido: bigint;
  /** Sempre `false` na cancelada. */
  desatualizada: boolean;
  /** Cancelamento: quando, quem (nome) e o motivo; nulos na ativa. */
  canceladaEm: Date | null;
  canceladaPor: string | null;
  motivoCancelamento: string | null;
};

const ultimaVersao = sql`${faturasVersoes.versao} = (select max(v2.versao) from faturas_versoes v2 where v2.fatura_id = ${faturasVersoes.faturaId})`;

const escaparLike = (t: string) => t.replace(/[\\%_]/g, (c) => `\\${c}`);
const cancelador = alias(usuarios, "cancelador");

/** Juntas do arquivo: a última versão (nome do retrato), a viagem e o cliente (busca), quem cancelou. */
function comJuntas<T extends PgSelect>(q: T) {
  return q
    .innerJoin(faturasVersoes, and(eq(faturasVersoes.faturaId, faturas.id), ultimaVersao))
    .innerJoin(vendas, eq(vendas.id, faturas.vendaId))
    .innerJoin(viagens, eq(viagens.id, vendas.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .leftJoin(cancelador, eq(cancelador.id, faturas.canceladaPor));
}

/** Busca, período (primeira emissão, em Cuiabá) e situação; `desatualizadas` filtra só as ativas aqui (o resto é em TS). */
function ondeDoArquivo(f: FiltroFaturas): SQL | undefined {
  const onde: SQL[] = [];
  if (f.busca) {
    const n = buscaPorNumero(f.busca);
    if (n !== null) onde.push(eq(faturas.numero, n));
    else {
      const trecho = `%${escaparLike(f.busca)}%`;
      // Código da viagem montado como na view `lancamentos_financeiros` (0068).
      const codigo = sql`'ECL-' || lpad(${clientes.codigo}::text, greatest(4, length(${clientes.codigo}::text)), '0')
        || '-' || lpad(${viagens.seq}::text, greatest(2, length(${viagens.seq}::text)), '0')`;
      onde.push(
        or(
          sql`${codigo} ilike ${trecho}`,
          sql`extensions.unaccent(${clientes.grupo}) ilike extensions.unaccent(${trecho})`,
          sql`extensions.unaccent(${faturasVersoes.dados}->>'nome') ilike extensions.unaccent(${trecho})`,
        )!,
      );
    }
  }
  const diaDaEmissao = sql`(${faturas.emitidaEm} at time zone 'America/Cuiaba')::date`;
  if (f.de) onde.push(sql`${diaDaEmissao} >= ${f.de}::date`);
  if (f.ate) onde.push(sql`${diaDaEmissao} <= ${f.ate}::date`);
  if (f.situacao === "emitidas" || f.situacao === "desatualizadas") onde.push(isNull(faturas.canceladaEm));
  if (f.situacao === "canceladas") onde.push(isNotNull(faturas.canceladaEm));
  return onde.length > 0 ? and(...onde) : undefined;
}

/** Linhas do arquivo que passam no filtro (sem paginar), do maior número para o menor. */
function linhasDoArquivo(onde: SQL | undefined) {
  return comJuntas(
    db
      .select({
        id: faturas.id,
        numero: faturas.numero,
        vendaId: faturas.vendaId,
        viagemId: vendas.viagemId,
        cliente: clientes.grupo,
        emitidaEm: faturas.emitidaEm,
        canceladaEm: faturas.canceladaEm,
        canceladaPor: cancelador.nome,
        motivoCancelamento: faturas.motivoCancelamento,
        versao: faturasVersoes.versao,
        versaoEmitidaEm: faturasVersoes.emitidaEm,
        dados: faturasVersoes.dados,
        recebido: sql<string>`(select coalesce(sum(coalesce(p.valor_recebido, p.valor)), 0)::text from parcelas_receber p
          where p.venda_id = ${faturas.vendaId} and p.status = 'recebida')`,
      })
      .from(faturas)
      .$dynamic(),
  )
    .where(onde)
    .orderBy(desc(faturas.numero))
    .$dynamic();
}

type LinhaDoArquivo = Awaited<ReturnType<typeof linhasDoArquivo>>[number];

/** Situação atual das vendas das faturas ativas entre as linhas (uma leitura para todas). */
async function atuaisDasAtivas(linhas: LinhaDoArquivo[]) {
  return situacaoAtualDasVendas(db, [...new Set(linhas.filter((l) => !l.canceladaEm).map((l) => l.vendaId))]);
}

const estaDesatualizada = (l: LinhaDoArquivo, atuais: Awaited<ReturnType<typeof situacaoAtualDasVendas>>) =>
  !l.canceladaEm && retratoMudou(l.dados, atuais.get(l.vendaId)!);

function paraLista(l: LinhaDoArquivo, desatualizada: boolean): FaturaLista {
  return {
    id: l.id,
    numero: l.numero,
    viagemId: l.viagemId,
    cliente: l.cliente,
    nome: l.dados.nome,
    codigoViagem: l.dados.codigoViagem,
    destino: l.dados.destino,
    forma: l.dados.forma,
    total: totaisDaFatura(l.dados).aPagar,
    emitidaEm: l.emitidaEm,
    versao: l.versao,
    versaoEmitidaEm: l.versaoEmitidaEm,
    recebido: BigInt(l.recebido),
    desatualizada,
    canceladaEm: l.canceladaEm,
    canceladaPor: l.canceladaPor,
    motivoCancelamento: l.motivoCancelamento,
  };
}

/**
 * Arquivo de faturas (spec §5.1), do maior número para o menor, 50 por página. Padrão: as emitidas (ativas), sem
 * período. `desatualizadas` lê a última versão de todas as ativas que passam nos outros filtros, compara em TS e
 * pagina em memória (o volume da ECLAK permite; se crescer, vira coluna gravada).
 */
export async function listarFaturas(filtro: FiltroFaturas = filtroFaturasDaUrl({})): Promise<{ linhas: FaturaLista[]; totalLinhas: number }> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  const f = filtroFaturasSchema.parse(filtro);
  const onde = ondeDoArquivo(f);
  const inicio = (f.pagina - 1) * FATURAS_POR_PAGINA;

  if (f.situacao === "desatualizadas") {
    const todas = await linhasDoArquivo(onde);
    const atuais = await atuaisDasAtivas(todas);
    const desatualizadas = todas.filter((l) => estaDesatualizada(l, atuais));
    return {
      linhas: desatualizadas.slice(inicio, inicio + FATURAS_POR_PAGINA).map((l) => paraLista(l, true)),
      totalLinhas: desatualizadas.length,
    };
  }

  const [linhas, [{ n }]] = await Promise.all([
    linhasDoArquivo(onde).limit(FATURAS_POR_PAGINA).offset(inicio),
    comJuntas(db.select({ n: sql<number>`count(*)::int` }).from(faturas).$dynamic()).where(onde),
  ]);
  const atuais = await atuaisDasAtivas(linhas);
  return { linhas: linhas.map((l) => paraLista(l, estaDesatualizada(l, atuais))), totalLinhas: n };
}

/** Quantas faturas ativas estão desatualizadas (contador do topo do arquivo). */
export async function contarFaturasDesatualizadas(): Promise<number> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  const ativas = await linhasDoArquivo(isNull(faturas.canceladaEm));
  const atuais = await atuaisDasAtivas(ativas);
  return ativas.filter((l) => estaDesatualizada(l, atuais)).length;
}

export type ParcelaDaFatura = {
  id: string;
  numero: number;
  total: number;
  vencimento: string;
  valor: bigint;
  status: StatusParcela;
  recebidaEm: string | null;
  valorRecebido: bigint | null;
};

export type FaturaDetalhe = {
  id: string;
  numero: number;
  viagemId: string;
  cliente: string;
  /** Versão mostrada (padrão: a última) e o retrato dela. */
  versao: number;
  emitidaEm: Date;
  emitidaPor: string;
  dados: DadosFatura;
  /** Valor da venda, canceladas e total a pagar da versão mostrada. */
  totais: TotaisFatura;
  /** Todas as versões, em ordem. */
  versoes: number[];
  /** A última versão difere das parcelas atuais? */
  desatualizada: boolean;
  /** Situação atual das parcelas da venda (inclusive canceladas), por número. */
  parcelas: ParcelaDaFatura[];
  recebido: bigint;
  vendaId: string;
  /** Cancelamento: quando, quem (nome) e o motivo; nulos na ativa. */
  canceladaEm: Date | null;
  canceladaPor: string | null;
  motivoCancelamento: string | null;
  /** Nome e documento de hoje na venda (o que o "Corrigir" mostra; pode diferir do retrato até a reemissão); nulos na cancelada. */
  vendaNome: string | null;
  vendaDocumento: string | null;
};

/** Fatura com o retrato da versão pedida (padrão: a última); `null` se a fatura ou a versão não existe. */
export async function obterFatura(id: string, versao?: number): Promise<FaturaDetalhe | null> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  if (!ehUuid(id)) return null;
  const [f] = await db
    .select({
      id: faturas.id,
      numero: faturas.numero,
      vendaId: faturas.vendaId,
      viagemId: vendas.viagemId,
      cliente: clientes.grupo,
      canceladaEm: faturas.canceladaEm,
      canceladaPor: cancelador.nome,
      motivoCancelamento: faturas.motivoCancelamento,
    })
    .from(faturas)
    .innerJoin(vendas, eq(vendas.id, faturas.vendaId))
    .innerJoin(viagens, eq(viagens.id, vendas.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .leftJoin(cancelador, eq(cancelador.id, faturas.canceladaPor))
    .where(eq(faturas.id, id));
  if (!f) return null;
  const versoes = await db
    .select({ versao: faturasVersoes.versao, emitidaEm: faturasVersoes.emitidaEm, emitidaPor: usuarios.nome, dados: faturasVersoes.dados })
    .from(faturasVersoes)
    .innerJoin(usuarios, eq(usuarios.id, faturasVersoes.emitidaPor))
    .where(eq(faturasVersoes.faturaId, id))
    .orderBy(asc(faturasVersoes.versao));
  const ultima = versoes.at(-1)!;
  const escolhida = versao === undefined ? ultima : versoes.find((v) => v.versao === versao);
  if (!escolhida) return null;
  const parcelas = await db
    .select({
      id: parcelasReceber.id,
      numero: parcelasReceber.numero,
      total: parcelasReceber.totalParcelas,
      vencimento: parcelasReceber.vencimento,
      valor: parcelasReceber.valor,
      status: parcelasReceber.status,
      recebidaEm: parcelasReceber.recebidaEm,
      valorRecebido: parcelasReceber.valorRecebido,
    })
    .from(parcelasReceber)
    .where(eq(parcelasReceber.vendaId, f.vendaId))
    .orderBy(asc(parcelasReceber.numero));
  // Cancelada não é comparada com a venda de hoje (nunca fica desatualizada) nem é corrigida por aqui.
  const atual = f.canceladaEm ? null : (await situacaoAtualDasVendas(db, [f.vendaId])).get(f.vendaId)!;
  return {
    id: f.id,
    numero: f.numero,
    viagemId: f.viagemId,
    cliente: f.cliente,
    versao: escolhida.versao,
    emitidaEm: escolhida.emitidaEm,
    emitidaPor: escolhida.emitidaPor,
    dados: escolhida.dados,
    totais: totaisDaFatura(escolhida.dados),
    versoes: versoes.map((v) => v.versao),
    desatualizada: atual !== null && retratoMudou(ultima.dados, atual),
    parcelas,
    recebido: parcelas.filter((p) => p.status === "recebida").reduce((s, p) => s + (p.valorRecebido ?? p.valor), 0n),
    vendaId: f.vendaId,
    canceladaEm: f.canceladaEm,
    canceladaPor: f.canceladaPor,
    motivoCancelamento: f.motivoCancelamento,
    vendaNome: atual?.nome ?? null,
    vendaDocumento: atual?.documento ?? null,
  };
}

/** Próximo número de fatura e se já há alguma emitida (aí a numeração só avança). */
export async function proximoNumeroFatura(): Promise<{ proximo: number; haFaturas: boolean }> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  const [c] = await db.select({ proximo: faturasContador.proximo }).from(faturasContador).where(eq(faturasContador.id, 1));
  const [alguma] = await db.select({ id: faturas.id }).from(faturas).limit(1);
  return { proximo: c?.proximo ?? 0, haFaturas: Boolean(alguma) };
}

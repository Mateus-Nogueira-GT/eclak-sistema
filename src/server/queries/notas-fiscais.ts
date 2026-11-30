import "server-only";
import { and, desc, eq, gte, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { filtroNotasSchema, NOTAS_POR_PAGINA, type FiltroNotas } from "@/domain/notas-fiscais";
import { PERFIS_FINANCEIRO } from "@/domain/perfis";
import { formatarCodigoViagem } from "@/domain/viagens";
import { ehUuid } from "@/server/acesso";
import { exigirPerfil } from "@/server/auth";
import { db } from "@/server/db/client";
import { clientes, notasFiscais as nf, viagens } from "@/server/db/schema";
import { contarAnexosDe, ultimosAnexosDe } from "@/server/queries/anexos";

export type NotaFiscalItem = typeof nf.$inferSelect & {
  /** Anexos não removidos (o PDF da nota). */
  anexos: number;
  /** Código da viagem ligada (ECL-0001-01) e o anexo mais recente (o PDF que a lista abre). */
  viagemCodigo: string | null;
  ultimoAnexoId: string | null;
};

export type ListaNotasFiscais = {
  linhas: NotaFiscalItem[];
  /** Notas do período (emitidas e canceladas) e a soma das emitidas, em centavos. */
  totalLinhas: number;
  total: bigint;
  /** Emitidas no período (as canceladas ficam de fora). */
  emitidas: number;
};

const escaparLike = (t: string) => t.replace(/[\\%_]/g, (c) => `\\${c}`);

// Código da viagem montado como na view `lancamentos_financeiros` (0068).
const codigoDaViagem = sql`'ECL-' || lpad(${clientes.codigo}::text, greatest(4, length(${clientes.codigo}::text)), '0')
  || '-' || lpad(${viagens.seq}::text, greatest(2, length(${viagens.seq}::text)), '0')`;

/**
 * Notas do período (pela data de emissão, pontas incluídas), da mais recente para a mais antiga, 50 por página.
 * Sem `de`/`ate`, todo o período. A busca acha por trecho (sem acento e sem caixa) o número, o destinatário ou o
 * código da viagem ligada. Canceladas aparecem (marcadas) mas não entram no total.
 */
export async function listarNotasFiscais(filtro: FiltroNotas): Promise<ListaNotasFiscais> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  const f = filtroNotasSchema.parse(filtro);
  const onde: SQL[] = [];
  if (f.de) onde.push(gte(nf.emitidaEm, f.de));
  if (f.ate) onde.push(lte(nf.emitidaEm, f.ate));
  if (f.busca) {
    const trecho = `%${escaparLike(f.busca)}%`;
    onde.push(
      or(
        sql`${nf.numero} ilike ${trecho}`,
        sql`extensions.unaccent(${nf.destinatario}) ilike extensions.unaccent(${trecho})`,
        sql`${codigoDaViagem} ilike ${trecho}`,
      )!,
    );
  }
  const where = and(...onde);

  const [linhas, [soma]] = await Promise.all([
    db
      .select({ nota: nf, codigoCliente: clientes.codigo, seq: viagens.seq })
      .from(nf)
      .leftJoin(viagens, eq(viagens.id, nf.viagemId))
      .leftJoin(clientes, eq(clientes.id, viagens.clienteId))
      .where(where)
      .orderBy(desc(nf.emitidaEm), desc(nf.criadoEm), desc(nf.id))
      .limit(NOTAS_POR_PAGINA)
      .offset((f.pagina - 1) * NOTAS_POR_PAGINA),
    db
      .select({
        totalLinhas: sql<number>`count(*)::int`,
        emitidas: sql<number>`(count(*) filter (where ${ne(nf.status, "cancelada")}))::int`,
        total: sql<string>`coalesce(sum(${nf.valor}) filter (where ${ne(nf.status, "cancelada")}), 0)::text`,
      })
      .from(nf)
      .leftJoin(viagens, eq(viagens.id, nf.viagemId))
      .leftJoin(clientes, eq(clientes.id, viagens.clienteId))
      .where(where),
  ]);
  const donos = linhas.map((l) => ({ donoTipo: "nota_fiscal" as const, donoId: l.nota.id }));
  const [contagem, ultimos] = await Promise.all([contarAnexosDe(donos), ultimosAnexosDe(donos)]);
  return {
    linhas: linhas.map(({ nota, codigoCliente, seq }) => ({
      ...nota,
      anexos: contagem.get(`nota_fiscal:${nota.id}`) ?? 0,
      viagemCodigo: codigoCliente !== null && seq !== null ? formatarCodigoViagem(codigoCliente, seq) : null,
      ultimoAnexoId: ultimos.get(`nota_fiscal:${nota.id}`) ?? null,
    })),
    totalLinhas: soma.totalLinhas,
    emitidas: soma.emitidas,
    total: BigInt(soma.total),
  };
}

/** Uma nota (qualquer status) ou `null`. */
export async function obterNotaFiscal(id: string): Promise<(typeof nf.$inferSelect) | null> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  if (!ehUuid(id)) return null;
  const [n] = await db.select().from(nf).where(eq(nf.id, id));
  return n ?? null;
}

export type OpcaoViagem = { id: string; rotulo: string };

/** Viagens para ligar à nota: mais recentes primeiro, "ECL-0147-01 · Destino · Grupo". */
export async function opcoesDeViagem(): Promise<OpcaoViagem[]> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  const rs = await db
    .select({ id: viagens.id, seq: viagens.seq, destino: viagens.destino, codigoCliente: clientes.codigo, grupo: clientes.grupo })
    .from(viagens)
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(sql`${viagens.excluidoEm} is null`)
    .orderBy(desc(viagens.criadoEm))
    .limit(500);
  return rs.map((r) => ({ id: r.id, rotulo: `${formatarCodigoViagem(r.codigoCliente, r.seq)} · ${r.destino} · ${r.grupo}` }));
}

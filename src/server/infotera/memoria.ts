import "server-only";
import { createHash } from "node:crypto";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import type { OperadoraInfotera, ReservaNormalizada } from "@/domain/infotera";
import type { db, Transacao } from "@/server/db/client";
import { reservasOperadoraArquivos, reservasOperadoraMemoria, reservasOperadoraRestricoes } from "@/server/db/schema";

// Memória da classificação dos documentos de uma RESERVA da operadora (não de um vínculo). Toda leitura válida da
// reserva, por qualquer caminho, acrescenta aqui as URLs que ela classifica como restritas (confirmação, contrato,
// recibo): na consulta periódica e no aviso (inclusive a leitura superada por outra mais nova, a vazia e a que o banco
// não deixou gravar inteira), no vínculo, na prévia, na busca e na lista das recentes. A memória só cresce: o que uma
// leitura restringiu, nenhuma outra reabre. A tela e a abertura do arquivo conferem aqui (`arquivoAberto`), além do
// tipo gravado na linha. Desvincular e vincular de novo não mexe nela (é da reserva), então não há nada a copiar.

type Banco = typeof db | Transacao;

/** URLs restritas guardadas por reserva. Passou disso, a reserva fica `incompleta` (voucher também restrito). */
export const MAXIMO_RESTRICOES_POR_RESERVA = 5000;

export const hashUrl = (url: string) => createHash("sha256").update(url).digest("hex");

/** Restrições da leitura: hash da URL → tipo, em ordem de hash (a mesma ordem em todo escritor: sem impasse). */
function restricoesDa(r: ReservaNormalizada): [string, "confirmacao" | "contrato" | "recibo"][] {
  const porHash = new Map<string, "confirmacao" | "contrato" | "recibo">();
  for (const a of [...r.arquivos, ...r.restritasForaDoTeto]) {
    if (a.tipo === "voucher") continue;
    const hash = hashUrl(a.url);
    if (!porHash.has(hash)) porHash.set(hash, a.tipo);
  }
  return [...porHash].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Marca a memória da reserva como incompleta (para sempre). */
export async function marcarMemoriaIncompletaNa(banco: Banco, operadora: OperadoraInfotera, reservaId: string): Promise<void> {
  await banco
    .insert(reservasOperadoraMemoria)
    .values({ operadora, reservaId, incompleta: true })
    .onConflictDoUpdate({
      target: [reservasOperadoraMemoria.operadora, reservasOperadoraMemoria.reservaId],
      set: { incompleta: true, atualizadoEm: sql`now()` },
    });
}

/**
 * Acrescenta à memória da reserva as restrições desta leitura. A que não cabe (`MAXIMO_RESTRICOES_POR_RESERVA`), e a
 * leitura que não conseguiu classificar tudo (`classificacaoIncompleta`), deixam a memória incompleta. Lança se o
 * banco falhar: quem chama decide (dentro da transação da leitura, a falha desfaz a leitura inteira).
 */
export async function guardarRestricoesNa(banco: Banco, operadora: OperadoraInfotera, r: ReservaNormalizada): Promise<void> {
  const daReserva = and(eq(reservasOperadoraRestricoes.operadora, operadora), eq(reservasOperadoraRestricoes.reservaId, r.reservaId));
  const restricoes = restricoesDa(r);
  let incompleta = r.classificacaoIncompleta;
  if (restricoes.length > 0) {
    const conhecidas = new Set(
      (
        await banco
          .select({ hash: reservasOperadoraRestricoes.urlHash })
          .from(reservasOperadoraRestricoes)
          .where(and(daReserva, inArray(reservasOperadoraRestricoes.urlHash, restricoes.map(([h]) => h))))
      ).map((x) => x.hash),
    );
    const novas = restricoes.filter(([h]) => !conhecidas.has(h));
    if (novas.length > 0) {
      const [{ total }] = await banco.select({ total: count() }).from(reservasOperadoraRestricoes).where(daReserva);
      const cabem = novas.slice(0, Math.max(0, MAXIMO_RESTRICOES_POR_RESERVA - total));
      if (cabem.length < novas.length) incompleta = true;
      if (cabem.length > 0) {
        await banco
          .insert(reservasOperadoraRestricoes)
          .values(cabem.map(([urlHash, tipo]) => ({ operadora, reservaId: r.reservaId, urlHash, tipo })))
          .onConflictDoNothing();
      }
    }
  }
  if (incompleta) await marcarMemoriaIncompletaNa(banco, operadora, r.reservaId);
}

/**
 * `guardarRestricoesNa` fora de qualquer transação, para os caminhos em que a leitura não é gravada (prévia, busca,
 * lista das recentes, falha ao gravar). Se nem isso der, tenta ao menos marcar a memória como incompleta (a leitura
 * podia trazer uma restrição nova). Nunca lança.
 */
export async function lembrarRestricoes(banco: typeof db, operadora: OperadoraInfotera, r: ReservaNormalizada): Promise<void> {
  try {
    await guardarRestricoesNa(banco, operadora, r);
  } catch (e) {
    console.error("Falha ao guardar a classificação dos arquivos da reserva", { code: (e as { code?: string } | null)?.code ?? "desconhecido" });
    try {
      await marcarMemoriaIncompletaNa(banco, operadora, r.reservaId);
    } catch {
      // Banco fora: nenhuma linha de arquivo é gravada sem a memória (é a mesma transação), então nada abre.
    }
  }
}

/**
 * Leva a memória para as linhas de arquivo do vínculo: a linha "voucher" cuja URL a reserva já teve como restrita passa
 * ao tipo restrito (o rótulo na tela fica certo; o acesso já é conferido na memória de qualquer jeito).
 */
export async function aplicarMemoriaNa(banco: Banco, vinculoId: string): Promise<void> {
  await banco.execute(sql`
    update ${reservasOperadoraArquivos} a
    set tipo = m.tipo
    from reservas_operadora v, reservas_operadora_restricoes m
    where a.reserva_operadora_id = ${vinculoId}::uuid
      and v.id = a.reserva_operadora_id
      and m.operadora = v.operadora and m.reserva_id = v.reserva_id and m.url_hash = a.url_hash
      and a.tipo = 'voucher'`);
}

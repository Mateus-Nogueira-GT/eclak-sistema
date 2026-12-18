import "server-only";
import { and, eq, gte, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { hojeEmCuiaba } from "@/domain/clientes";
import { OPERADORAS_INFOTERA, STATUS_FINAIS, type OperadoraInfotera } from "@/domain/infotera";
import type { ClasseErro } from "@/domain/integracoes";
import { somarDias } from "@/domain/venda";
import { db } from "@/server/db/client";
import { reservasOperadora, viagens } from "@/server/db/schema";
import { configInfotera } from "@/server/integracoes/config";
import type { Buscar } from "@/server/integracoes/http";
import { clienteInfotera } from "@/server/integracoes/infotera";
import { copiarArquivosPendentes } from "./arquivos";
import { gravarReserva } from "./vinculos";

// Consulta periódica das reservas vinculadas (spec §6.3). Ordem fixa por vínculo: detalhe na operadora FORA de
// transação → transação curta com `gravarReserva` → cópia dos arquivos novos. Sem auditoria (é o sistema). Falha
// grava só `erro_consulta` (a classe) e `consultada_em`.

/** Lote do agendador, espera mínima entre consultas e janela (dias depois do fim da viagem, em Cuiabá). */
export const LOTE_CONSULTA = 30;
export const ESPERA_ENTRE_CONSULTAS_MS = 150;
export const DIAS_APOS_FIM = 7;

const operadorasLigadas = (): OperadoraInfotera[] => OPERADORAS_INFOTERA.filter((op) => configInfotera(op) !== null);

/**
 * `buscar` com pelo menos `esperaMs` entre o fim de uma chamada e o começo da próxima (login, detalhe e arquivos de
 * todos os vínculos do lote, uma por vez).
 */
function espacado(buscar: Buscar, esperaMs: number): Buscar {
  let ultima: number | null = null;
  return (async (...args: Parameters<Buscar>) => {
    const falta = ultima === null ? 0 : ultima + esperaMs - Date.now();
    if (falta > 0) await new Promise((r) => setTimeout(r, falta));
    try {
      return await buscar(...args);
    } finally {
      ultima = Date.now();
    }
  }) as Buscar;
}

const codigoDe = (e: unknown): string => {
  const x = e as { code?: string; cause?: { code?: string } } | null;
  return x?.cause?.code ?? x?.code ?? "desconhecido";
};

/**
 * Relê a reserva de um vínculo ativo e atualiza status, nomes, valores, serviços e arquivos. Integração desligada →
 * "desligada", sem consultar nem gravar. Vínculo inexistente ou já desvinculado → "ok" sem fazer nada.
 */
export async function sincronizarVinculo(vinculoId: string, buscar: Buscar = fetch): Promise<"ok" | ClasseErro | "desligada"> {
  if (operadorasLigadas().length === 0) return "desligada";
  const [v] = await db
    .select({ operadora: reservasOperadora.operadora, reservaId: reservasOperadora.reservaId })
    .from(reservasOperadora)
    .where(and(eq(reservasOperadora.id, vinculoId), isNull(reservasOperadora.desvinculadaEm)));
  if (!v) return "ok";
  const cfg = configInfotera(v.operadora);
  if (!cfg) return "desligada";
  const cliente = clienteInfotera(cfg, buscar);

  const d = await cliente.detalhe(v.reservaId);
  const resultado = d.ok && d.reserva.reservaId !== v.reservaId ? ({ ok: false, classe: "servidor" } as const) : d;
  const agora = new Date();
  if (!resultado.ok) {
    await db
      .update(reservasOperadora)
      .set({ erroConsulta: resultado.classe, consultadaEm: agora })
      .where(and(eq(reservasOperadora.id, vinculoId), isNull(reservasOperadora.desvinculadaEm)));
    return resultado.classe;
  }

  const gravado = await db.transaction(async (tx) => {
    // Pode ter sido desvinculado durante a chamada externa.
    const [ativo] = await tx
      .select({ id: reservasOperadora.id })
      .from(reservasOperadora)
      .where(and(eq(reservasOperadora.id, vinculoId), isNull(reservasOperadora.desvinculadaEm)))
      .for("update");
    if (!ativo) return false;
    await gravarReserva(tx, vinculoId, resultado.reserva, agora);
    return true;
  });
  if (gravado) await copiarArquivosPendentes(vinculoId, cliente);
  return "ok";
}

/**
 * Agendador: até `limite` vínculos ativos, fora dos status finais, de viagem não excluída com `fim >= hoje − 7`
 * (Cuiabá), os mais antigos sem consulta primeiro; um por vez, com pelo menos `esperaMs` entre quaisquer duas chamadas
 * à operadora. Um erro num vínculo conta como falha e não para o lote.
 */
export async function sincronizarReservas(
  opcoes: { limite?: number; buscar?: Buscar; esperaMs?: number } = {},
): Promise<{ consultadas: number; falhas: number }> {
  const { limite = LOTE_CONSULTA, buscar = fetch, esperaMs = ESPERA_ENTRE_CONSULTAS_MS } = opcoes;
  const ligadas = operadorasLigadas();
  if (ligadas.length === 0) return { consultadas: 0, falhas: 0 };
  const corte = somarDias(hojeEmCuiaba(), -DIAS_APOS_FIM);
  const lote = await db
    .select({ id: reservasOperadora.id })
    .from(reservasOperadora)
    .innerJoin(viagens, eq(viagens.id, reservasOperadora.viagemId))
    .where(
      and(
        isNull(reservasOperadora.desvinculadaEm),
        inArray(reservasOperadora.operadora, ligadas),
        notInArray(reservasOperadora.status, [...STATUS_FINAIS]),
        isNull(viagens.excluidoEm),
        gte(viagens.fim, corte),
      ),
    )
    .orderBy(sql`${reservasOperadora.consultadaEm} asc nulls first`, reservasOperadora.vinculadaEm, reservasOperadora.id)
    .limit(limite);

  const umaPorVez = espacado(buscar, esperaMs);
  let consultadas = 0;
  let falhas = 0;
  for (const { id } of lote) {
    consultadas++;
    try {
      const r = await sincronizarVinculo(id, umaPorVez);
      if (r !== "ok") falhas++;
    } catch (e) {
      falhas++;
      console.error("Falha na consulta periódica da reserva vinculada", { code: codigoDe(e) });
    }
  }
  return { consultadas, falhas };
}

import "server-only";
import { and, eq, gte, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { hojeEmCuiaba } from "@/domain/clientes";
import { OPERADORAS_INFOTERA, STATUS_FINAIS, ehStatusFinal, type OperadoraInfotera } from "@/domain/infotera";
import type { ClasseErro } from "@/domain/integracoes";
import { somarDias } from "@/domain/venda";
import { db } from "@/server/db/client";
import { reservasOperadora, reservasOperadoraServicos, viagens } from "@/server/db/schema";
import { configInfotera } from "@/server/integracoes/config";
import type { Buscar } from "@/server/integracoes/http";
import { clienteInfotera } from "@/server/integracoes/infotera";
import { copiarArquivosPendentes } from "./arquivos";
import { STATUS_REMOVIDO, gravarReserva } from "./vinculos";

// Consulta periódica das reservas vinculadas (spec §6.3). Ordem fixa por vínculo: detalhe na operadora FORA de
// transação → transação curta com `gravarReserva` → cópia dos arquivos novos. Sem auditoria (é o sistema). Falha
// grava só `erro_consulta` (a classe) e `consultada_em`.

/** Lote do agendador, espera mínima entre consultas e janela (dias depois do fim da viagem, em Cuiabá). */
export const LOTE_CONSULTA = 30;
export const ESPERA_ENTRE_CONSULTAS_MS = 150;
export const DIAS_APOS_FIM = 7;
/** Tempo total do lote do cron (todas as chamadas, inclusive arquivos); passado dele, o lote para. */
export const PRAZO_CONSULTA_MS = 4 * 60_000;
/** Falhas de rede seguidas que param o lote (a operadora ou a rede caiu: insistir só gasta o tempo do cron). */
export const REDE_SEGUIDAS_PARA_PARAR = 2;

/** Por que o lote parou antes do fim: credencial recusada, limite de uso, rede caída ou o prazo acabou. */
export type ParadaDoLote = ClasseErro | "prazo";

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

/** Grava só `erro_consulta` e `consultada_em` do vínculo ativo. Melhor esforço: nunca lança. */
async function marcarErro(vinculoId: string, classe: ClasseErro, agora: Date): Promise<void> {
  try {
    await db
      .update(reservasOperadora)
      .set({ erroConsulta: classe, consultadaEm: agora })
      .where(and(eq(reservasOperadora.id, vinculoId), isNull(reservasOperadora.desvinculadaEm)));
  } catch (e) {
    console.error("Falha ao registrar o erro da consulta da reserva vinculada", { code: codigoDe(e) });
  }
}

/**
 * Relê a reserva de um vínculo ativo e atualiza status, nomes, valores, serviços e arquivos. Integração desligada →
 * "desligada", sem consultar nem gravar. Vínculo inexistente ou já desvinculado → "ok" sem fazer nada. Leitura vazia
 * (sem serviços, status não final, vínculo com serviço vivo) ou erro de banco ao gravar → "servidor", gravando só
 * `erro_consulta` e `consultada_em`.
 */
export async function sincronizarVinculo(
  vinculoId: string,
  buscar: Buscar = fetch,
  prazo: { prazoAte?: number } = {},
): Promise<"ok" | ClasseErro | "desligada"> {
  if (operadorasLigadas().length === 0) return "desligada";
  const [v] = await db
    .select({ operadora: reservasOperadora.operadora, reservaId: reservasOperadora.reservaId })
    .from(reservasOperadora)
    .where(and(eq(reservasOperadora.id, vinculoId), isNull(reservasOperadora.desvinculadaEm)));
  if (!v) return "ok";
  const cfg = configInfotera(v.operadora);
  if (!cfg) return "desligada";
  const cliente = clienteInfotera(cfg, buscar, prazo);

  const d = await cliente.detalhe(v.reservaId);
  const resultado = d.ok && d.reserva.reservaId !== v.reservaId ? ({ ok: false, classe: "servidor" } as const) : d;
  const agora = new Date();
  if (!resultado.ok) {
    await marcarErro(vinculoId, resultado.classe, agora);
    return resultado.classe;
  }
  const r = resultado.reserva;

  let gravado: "gravado" | "desvinculado" | "vazia";
  try {
    gravado = await db.transaction(async (tx) => {
      // Pode ter sido desvinculado durante a chamada externa.
      const [ativo] = await tx
        .select({ id: reservasOperadora.id })
        .from(reservasOperadora)
        .where(and(eq(reservasOperadora.id, vinculoId), isNull(reservasOperadora.desvinculadaEm)))
        .for("update");
      if (!ativo) return "desvinculado";
      // Leitura sem nenhum serviço de uma reserva viva que tinha serviços: resposta incompleta da operadora, não
      // "todos os serviços sumiram". Não apaga nomes, valores nem serviços.
      if (r.servicos.length === 0 && !ehStatusFinal(r.status)) {
        const [vivo] = await tx
          .select({ id: reservasOperadoraServicos.id })
          .from(reservasOperadoraServicos)
          .where(
            and(
              eq(reservasOperadoraServicos.reservaOperadoraId, vinculoId),
              sql`${reservasOperadoraServicos.status} is distinct from ${STATUS_REMOVIDO}`,
            ),
          )
          .limit(1);
        if (vivo) return "vazia";
      }
      await gravarReserva(tx, vinculoId, r, agora);
      return "gravado";
    });
  } catch (e) {
    console.error("Falha ao gravar a consulta da reserva vinculada", { code: codigoDe(e) });
    await marcarErro(vinculoId, "servidor", agora);
    return "servidor";
  }
  if (gravado === "vazia") {
    await marcarErro(vinculoId, "servidor", agora);
    return "servidor";
  }
  if (gravado === "gravado") await copiarArquivosPendentes(vinculoId, cliente);
  return "ok";
}

/**
 * Agendador: até `limite` vínculos ativos, fora dos status finais, de viagem não excluída com `fim >= hoje − 7`
 * (Cuiabá), os mais antigos sem consulta primeiro; um por vez, com pelo menos `esperaMs` entre quaisquer duas chamadas
 * à operadora, e tudo dentro de `prazoMs` (nenhuma chamada passa do prazo). Uma falha num vínculo conta e o lote segue,
 * menos: credencial recusada (`autenticacao`) ou `limite` param na hora; `rede` para na segunda seguida; prazo vencido
 * para antes do próximo vínculo (`interrompida: "prazo"`). Quem não foi consultado fica como estava (vai primeiro no
 * próximo lote, pela ordem de `consultada_em`).
 */
export async function sincronizarReservas(
  opcoes: { limite?: number; buscar?: Buscar; esperaMs?: number; prazoMs?: number } = {},
): Promise<{ consultadas: number; falhas: number; interrompida?: ParadaDoLote }> {
  const { limite = LOTE_CONSULTA, buscar = fetch, esperaMs = ESPERA_ENTRE_CONSULTAS_MS, prazoMs = PRAZO_CONSULTA_MS } = opcoes;
  const prazoAte = Date.now() + prazoMs;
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
  let redeSeguidas = 0;
  for (const { id } of lote) {
    if (Date.now() >= prazoAte) return { consultadas, falhas, interrompida: "prazo" };
    consultadas++;
    let r: Awaited<ReturnType<typeof sincronizarVinculo>> | "erro";
    try {
      r = await sincronizarVinculo(id, umaPorVez, { prazoAte });
    } catch (e) {
      r = "erro";
      console.error("Falha na consulta periódica da reserva vinculada", { code: codigoDe(e) });
    }
    if (r !== "ok") falhas++;
    if (r === "autenticacao" || r === "limite") return { consultadas, falhas, interrompida: r };
    if (r !== "rede") {
      redeSeguidas = 0;
      continue;
    }
    // A chamada cortada pelo prazo também volta como `rede`: aí quem parou o lote foi o prazo.
    if (Date.now() >= prazoAte) return { consultadas, falhas, interrompida: "prazo" };
    if (++redeSeguidas >= REDE_SEGUIDAS_PARA_PARAR) return { consultadas, falhas, interrompida: "rede" };
  }
  return { consultadas, falhas };
}

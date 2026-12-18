import "server-only";
import { and, eq, gte, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import { hojeEmCuiaba } from "@/domain/clientes";
import { OPERADORAS_INFOTERA, STATUS_FINAIS, ehStatusFinal, type OperadoraInfotera } from "@/domain/infotera";
import type { ClasseErro } from "@/domain/integracoes";
import { somarDias } from "@/domain/venda";
import { db } from "@/server/db/client";
import { reservasOperadora, reservasOperadoraServicos, viagens } from "@/server/db/schema";
import { configInfotera } from "@/server/integracoes/config";
import type { Buscar } from "@/server/integracoes/http";
import { clienteInfotera } from "@/server/integracoes/infotera";
import { removerObjeto } from "@/server/storage";
import { copiarArquivosPendentes, type ParadaDaCopia } from "./arquivos";
import { aplicarMemoriaNa, guardarRestricoesNa, lembrarRestricoes } from "./memoria";
import { STATUS_REMOVIDO, gravarReserva } from "./vinculos";

// Consulta periódica das reservas vinculadas (spec §6.3). Ordem fixa por vínculo: pega a vez da consulta → detalhe na
// operadora FORA de transação → transação curta com `gravarReserva` → cópia dos arquivos novos. Sem auditoria (é o
// sistema). Falha grava só `erro_consulta` (a classe) e `consultada_em`.
//
// Ordem entre consultas do MESMO vínculo (o agendador e o aviso da operadora podem consultar ao mesmo tempo): cada
// consulta pega um número crescente (`consulta_pedida`) antes de chamar a operadora. Na hora de gravar, sob a trava da
// linha, valem duas ordens separadas:
// - a LEITURA válida só entra se começou depois da última leitura gravada (`consulta_gravada`). Vale a que COMEÇOU por
//   último: a leitura disparada pelo aviso de cancelamento começa depois da mudança na operadora, então uma resposta
//   mais antiga que chegue atrasada não a desfaz;
// - o RESULTADO mostrado (erro ou "deu certo") é o da tentativa mais nova (`consulta_resultado`). Uma falha não traz
//   estado da operadora: ela aparece na tela, mas não impede uma leitura válida mais antiga de entrar depois.
// A leitura superada por outra leitura válida mais nova não grava nada nem copia arquivo.

/** Lote do agendador e janela (dias depois do fim da viagem, em Cuiabá). */
export const LOTE_CONSULTA = 30;
export const DIAS_APOS_FIM = 7;
/**
 * Tempo total do lote do cron, contado do começo da ROTA (a fila das integrações e a limpeza do chat rodam antes e
 * gastam do mesmo tempo): chamadas à operadora, cópias e envios ao Storage acabam nele; passado dele, o lote para.
 */
export const PRAZO_CONSULTA_MS = 4 * 60_000;
/** Falhas de rede seguidas que param o lote (a operadora ou a rede caiu: insistir só gasta o tempo do cron). */
export const REDE_SEGUIDAS_PARA_PARAR = 2;

/** Por que o lote parou antes do fim: credencial recusada, limite de uso, rede caída ou o prazo acabou. */
export type ParadaDoLote = ClasseErro | "prazo";

/**
 * Resultado de uma consulta: a leitura da reserva e, quando houve, por que a cópia dos arquivos parou. `prazo`: a
 * consulta não coube no tempo de quem pediu (a chamada nem saiu, ou foi cortada); nada é gravado no vínculo.
 */
export type ResultadoDaConsulta = { consulta: "ok" | ClasseErro | "desligada" | "prazo"; copia: ParadaDaCopia };

const operadorasLigadas = (): OperadoraInfotera[] => OPERADORAS_INFOTERA.filter((op) => configInfotera(op) !== null);

const codigoDe = (e: unknown): string => {
  const x = e as { code?: string; cause?: { code?: string } } | null;
  return x?.cause?.code ?? x?.code ?? "desconhecido";
};

const vinculoAtivo = (vinculoId: string) => and(eq(reservasOperadora.id, vinculoId), isNull(reservasOperadora.desvinculadaEm));

/**
 * Mostra o erro da tentativa (`erro_consulta` e `consultada_em`) no vínculo ativo, se nenhuma tentativa mais nova já
 * mostrou o seu resultado. Não mexe em `consulta_gravada`: a falha não é leitura. Melhor esforço: nunca lança.
 */
async function marcarErro(vinculoId: string, classe: ClasseErro, agora: Date, vez: number): Promise<void> {
  try {
    await db
      .update(reservasOperadora)
      .set({ erroConsulta: classe, consultadaEm: agora, consultaResultado: vez })
      .where(and(vinculoAtivo(vinculoId), lt(reservasOperadora.consultaResultado, vez)));
  } catch (e) {
    console.error("Falha ao registrar o erro da consulta da reserva vinculada", { code: codigoDe(e) });
  }
}

/** Leva a memória da reserva para o tipo das linhas de arquivo do vínculo. Melhor esforço: nunca lança. */
async function aplicarMemoria(vinculoId: string): Promise<void> {
  try {
    await aplicarMemoriaNa(db, vinculoId);
  } catch (e) {
    console.error("Falha ao aplicar a classificação aos arquivos da reserva", { code: codigoDe(e) });
  }
}

/** Só o status de uma leitura válida que o banco não deixou gravar inteira. Melhor esforço: nunca lança. */
async function gravarSoOStatus(vinculoId: string, status: string, vez: number): Promise<void> {
  try {
    await db
      .update(reservasOperadora)
      .set({ status, consultaGravada: vez })
      .where(and(vinculoAtivo(vinculoId), lt(reservasOperadora.consultaGravada, vez)));
  } catch (e) {
    console.error("Falha ao gravar o status da reserva vinculada", { code: codigoDe(e) });
  }
}

type OpcoesDaConsulta = { prazoAte?: number; intervaloMs?: number; semCopia?: boolean; semReleitura?: boolean };

/**
 * Relê a reserva de um vínculo ativo e atualiza status, nomes, valores, serviços e arquivos. Integração desligada →
 * "desligada", sem consultar nem gravar. Vínculo inexistente ou já desvinculado → "ok" sem fazer nada; leitura
 * superada por outra leitura válida que começou depois → "ok" sem gravar. Uma falha mais nova não supera a leitura:
 * ela entra, e o erro da tentativa mais nova continua à vista. Leitura vazia (sem serviços, status não final, vínculo com
 * serviço vivo) → "servidor", gravando só `erro_consulta` e `consultada_em`. Erro de banco ao gravar a leitura →
 * "servidor", e o STATUS da reserva é gravado mesmo assim (um cancelamento nunca fica preso por um dado que o banco
 * recusou num serviço).
 */
export async function consultarVinculo(vinculoId: string, buscar: Buscar = fetch, opcoes: OpcoesDaConsulta = {}): Promise<ResultadoDaConsulta> {
  const fim = (consulta: ResultadoDaConsulta["consulta"], copia: ParadaDaCopia = null): ResultadoDaConsulta => ({ consulta, copia });
  if (operadorasLigadas().length === 0) return fim("desligada");
  const ativo = and(eq(reservasOperadora.id, vinculoId), isNull(reservasOperadora.desvinculadaEm));
  const [alvo] = await db.select({ operadora: reservasOperadora.operadora }).from(reservasOperadora).where(ativo);
  if (!alvo) return fim("ok");
  const cfg = configInfotera(alvo.operadora);
  if (!cfg) return fim("desligada");
  // A vez desta consulta, antes de sair para a operadora.
  const [v] = await db
    .update(reservasOperadora)
    .set({ consultaPedida: sql`${reservasOperadora.consultaPedida} + 1` })
    .where(ativo)
    .returning({ reservaId: reservasOperadora.reservaId, vez: reservasOperadora.consultaPedida });
  if (!v) return fim("ok");
  const cliente = clienteInfotera(cfg, buscar, { prazoAte: opcoes.prazoAte, intervaloMs: opcoes.intervaloMs });

  const d = await cliente.detalhe(v.reservaId);
  const resultado = d.ok && d.reserva.reservaId !== v.reservaId ? ({ ok: false, classe: "servidor" } as const) : d;
  const agora = new Date();
  if (!resultado.ok) {
    // Faltou tempo (a vez na fila não cabia no prazo, ou a chamada foi cortada por ele): o vínculo não foi lido. Não
    // é falha de rede: fica como estava e vai primeiro no próximo lote.
    const semTempo = ("semTempo" in resultado && resultado.semTempo === true) || (resultado.classe === "rede" && opcoes.prazoAte !== undefined && Date.now() >= opcoes.prazoAte);
    if (semTempo) return fim("prazo");
    await marcarErro(vinculoId, resultado.classe, agora, v.vez);
    return fim(resultado.classe);
  }
  const r = resultado.reserva;

  let gravado: "gravado" | "desvinculado" | "superada" | "vazia";
  let statusGravado: string | null = null;
  let objetosSoltos: string[] = [];
  try {
    gravado = await db.transaction(async (tx) => {
      // Pode ter sido desvinculado, ou outra consulta mais nova pode ter gravado, durante a chamada externa.
      const [linha] = await tx
        .select({
          gravada: reservasOperadora.consultaGravada,
          resultado: reservasOperadora.consultaResultado,
          erro: reservasOperadora.erroConsulta,
          consultadaEm: reservasOperadora.consultadaEm,
          status: reservasOperadora.status,
        })
        .from(reservasOperadora)
        .where(ativo)
        .for("update");
      // Depois da trava da linha do vínculo (a mesma ordem do `vincularNa`: vínculo, depois memória), a memória da
      // classificação dos documentos, que é da reserva: toda leitura válida contribui, inclusive a que vai ser descartada
      // logo abaixo por estar fora de ordem, a vazia e a de um vínculo já desfeito. A memória só restringe, então a ordem
      // das leituras não importa para ela.
      await guardarRestricoesNa(tx, alvo.operadora, r);
      if (!linha) return "desvinculado";
      statusGravado = linha.status;
      if (linha.gravada >= v.vez) return "superada";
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
      ({ objetosSoltos } = await gravarReserva(tx, vinculoId, r, agora, alvo.operadora));
      // Esta é a tentativa mais nova a mostrar resultado? Então "deu certo" (o `gravarReserva` já zerou o erro). Se uma
      // tentativa mais nova já mostrou uma falha, o erro e a hora dela continuam.
      const maisNova = v.vez > linha.resultado;
      await tx
        .update(reservasOperadora)
        .set({
          consultaGravada: v.vez,
          ...(maisNova ? { consultaResultado: v.vez } : { erroConsulta: linha.erro, consultadaEm: linha.consultadaEm }),
        })
        .where(eq(reservasOperadora.id, vinculoId));
      return "gravado";
    });
  } catch (e) {
    console.error("Falha ao gravar a consulta da reserva vinculada", { code: codigoDe(e) });
    // O que travou foi um dado de serviço ou arquivo: a memória da classificação entra sozinha (independente dos
    // serviços; se nem ela entrar, a reserva fica com a memória incompleta e o voucher restrito), e o status da reserva
    // entra assim mesmo (o aviso de reserva cancelada depende dele), com o erro à vista.
    await lembrarRestricoes(db, alvo.operadora, r, { seFalhar: "marcarIncompleta" });
    await aplicarMemoria(vinculoId);
    await gravarSoOStatus(vinculoId, r.status, v.vez);
    await marcarErro(vinculoId, "servidor", agora, v.vez);
    return fim("servidor");
  }
  // A leitura não foi gravada, mas a memória já entrou na transação: as linhas de arquivo seguem a memória.
  if (gravado !== "gravado") await aplicarMemoria(vinculoId);
  if (gravado === "vazia") {
    await marcarErro(vinculoId, "servidor", agora, v.vez);
    return fim("servidor");
  }
  // Cópias cujas linhas saíram pelo teto de arquivos: o objeto sai do Storage depois do commit, sem segurar o lote.
  for (const caminho of objetosSoltos) void removerObjeto(caminho);
  // "Vale a leitura que começou por último" supõe que a operadora atendeu na ordem em que foi chamada. Quando a
  // leitura superada DISCORDA do status gravado (ela diz cancelada e a mais nova gravou confirmada, ou o contrário),
  // não dá para saber qual é a atual: em vez de descartar, relê uma vez (a releitura é a tentativa mais nova de todas).
  if (gravado === "superada" && statusGravado !== r.status && !opcoes.semReleitura) {
    return consultarVinculo(vinculoId, buscar, { ...opcoes, semReleitura: true });
  }
  if (gravado !== "gravado" || opcoes.semCopia) return fim("ok");
  const { parada } = await copiarArquivosPendentes(vinculoId, cliente, { prazoAte: opcoes.prazoAte });
  return fim("ok", parada);
}

/** `consultarVinculo` só com o resultado da leitura da reserva (o aviso da operadora e os testes). */
export async function sincronizarVinculo(
  vinculoId: string,
  buscar: Buscar = fetch,
  opcoes: OpcoesDaConsulta = {},
): Promise<ResultadoDaConsulta["consulta"]> {
  return (await consultarVinculo(vinculoId, buscar, opcoes)).consulta;
}

/**
 * Agendador: até `limite` vínculos ativos, fora dos status finais, de viagem não excluída com `fim >= hoje − 7`
 * (Cuiabá), os mais antigos sem consulta primeiro; um por vez, no ritmo da fila da credencial (`esperaMs` troca o
 * intervalo), e tudo dentro do prazo (`prazoAte`, ou `prazoMs` a partir de agora): nenhuma chamada, cópia ou envio
 * passa dele. Uma falha num vínculo conta e o lote segue, menos:
 * - credencial recusada no login (`autenticacao`) ou limite de uso (`limite`), na leitura da reserva OU no download de
 *   um arquivo, param na hora (a reserva já gravada fica gravada);
 * - `rede` na leitura para na segunda seguida;
 * - `rede` num arquivo suspende só as cópias do resto do lote (`copiasSuspensas`): as reservas seguem sendo lidas;
 * - prazo vencido para antes do próximo vínculo (`interrompida: "prazo"`).
 * Quem não foi consultado fica como estava (vai primeiro no próximo lote, pela ordem de `consultada_em`).
 */
export async function sincronizarReservas(
  opcoes: { limite?: number; buscar?: Buscar; esperaMs?: number; prazoMs?: number; prazoAte?: number } = {},
): Promise<{ consultadas: number; falhas: number; interrompida?: ParadaDoLote; copiasSuspensas?: true }> {
  const { limite = LOTE_CONSULTA, buscar = fetch, esperaMs, prazoMs = PRAZO_CONSULTA_MS } = opcoes;
  const prazoAte = opcoes.prazoAte ?? Date.now() + prazoMs;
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

  let consultadas = 0;
  let falhas = 0;
  let redeSeguidas = 0;
  let semCopia = false;
  const saida = (interrompida?: ParadaDoLote) => ({
    consultadas,
    falhas,
    ...(interrompida ? { interrompida } : {}),
    ...(semCopia ? { copiasSuspensas: true as const } : {}),
  });
  for (const { id } of lote) {
    if (Date.now() >= prazoAte) return saida("prazo");
    consultadas++;
    let r: ResultadoDaConsulta | { consulta: "erro"; copia: null };
    try {
      r = await consultarVinculo(id, buscar, { prazoAte, intervaloMs: esperaMs, semCopia });
    } catch (e) {
      r = { consulta: "erro", copia: null };
      console.error("Falha na consulta periódica da reserva vinculada", { code: codigoDe(e) });
    }
    // Não coube no prazo: não é falha do vínculo (ele nem foi lido, e continua como estava).
    if (r.consulta === "prazo") return saida("prazo");
    if (r.consulta !== "ok") falhas++;
    for (const motivo of [r.consulta, r.copia]) if (motivo === "autenticacao" || motivo === "limite") return saida(motivo);
    if (r.copia === "prazo") return saida("prazo");
    if (r.copia === "rede") semCopia = true;
    if (r.consulta !== "rede") {
      redeSeguidas = 0;
      continue;
    }
    // A chamada cortada pelo prazo também volta como `rede`: aí quem parou o lote foi o prazo.
    if (Date.now() >= prazoAte) return saida("prazo");
    if (++redeSeguidas >= REDE_SEGUIDAS_PARA_PARAR) return saida("rede");
  }
  return saida();
}

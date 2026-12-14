import "server-only";
import { and, asc, eq, gte, isNull, lte, min, sql } from "drizzle-orm";
import { PASSO_AVISO_CENTRAL, perfisDoSetor, SETOR_DO_TIPO, type AvisoCentral, type TipoAvisoCentral } from "@/domain/avisos";
import { hojeEmCuiaba } from "@/domain/clientes";
import { aniversariosNaViagem } from "@/domain/roteiro";
import { dataBr } from "@/domain/tarefas";
import { somarDias } from "@/domain/venda";
import { formatarCodigoViagem } from "@/domain/viagens";
import { exigirPerfil } from "@/server/auth";
import { db } from "@/server/db/client";
import { caixasExperiencia, clientes, dailies, pessoas, roteiros, tarefas, viagemPassageiros, viagens } from "@/server/db/schema";
import { plural } from "./financeiros";

// Avisos dos setores Operacional e Comercial (spec 5b §8.3 e ajustes 3 §8.5): tarefa vencida, daily a gerar, caixa a
// montar, aniversário e pré-cadastro. Nenhum leva valor em reais (consultor e operacional recebem). Uma consulta por tipo.

const DIAS_ANIVERSARIO = 60;
const DIAS_CAIXA = 30;

/** Aviso de um alvo de Operacional ou Comercial. */
function aviso(tipo: TipoAvisoCentral, alvo: string, titulo: string, detalhe: string, href: string): AvisoCentral {
  return { chave: `${tipo}:${alvo}`, tipo, titulo, detalhe, passo: PASSO_AVISO_CENTRAL[tipo], setor: SETOR_DO_TIPO[tipo], href, dispensavel: true };
}

/** Viagem vendida e não excluída. */
const vendidaAtiva = and(eq(viagens.status, "vendida"), isNull(viagens.excluidoEm));

/** Tarefas abertas com prazo efetivo antes de hoje, uma linha por viagem com a contagem e a mais antiga. */
async function tarefasVencidas(hoje: string): Promise<AvisoCentral[]> {
  const efetivo = sql<string>`(case ${tarefas.prazoTipo} when 'data' then ${tarefas.prazoData} when 'dias_antes' then ${viagens.inicio} - ${tarefas.prazoDias} end)`;
  const linhas = await db
    .select({
      viagemId: viagens.id,
      clienteCodigo: clientes.codigo,
      seq: viagens.seq,
      cliente: clientes.grupo,
      destino: viagens.destino,
      quantidade: sql<number>`count(*)::int`,
      maisAntiga: min(efetivo).mapWith(String),
    })
    .from(tarefas)
    .innerJoin(viagens, eq(viagens.id, tarefas.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(and(vendidaAtiva, isNull(tarefas.excluidoEm), isNull(tarefas.concluidaEm), sql`${efetivo} < ${hoje}::date`))
    .groupBy(viagens.id, clientes.codigo, viagens.seq, clientes.grupo, viagens.destino)
    .orderBy(asc(min(efetivo)), asc(clientes.codigo), asc(viagens.seq));
  return linhas.map((l) =>
    aviso(
      "tarefa_vencida",
      l.viagemId,
      `Tarefas vencidas na ${formatarCodigoViagem(l.clienteCodigo, l.seq)}`,
      // "da viagem": conta as de todos os responsáveis; "Minhas tarefas" mostra só as suas (revisão 14/12/2026).
      `${l.cliente} (${l.destino}): ${plural(l.quantidade, "tarefa vencida", "tarefas vencidas")} da viagem (de todos os responsáveis), a mais antiga de ${dataBr(l.maisAntiga)}`,
      `/viagens/${l.viagemId}/tarefas`,
    ),
  );
}

/**
 * Daily de hoje ou de amanhã sem linha ou com ela pendente (spec §14), de viagem vendida com roteiro aprovado e o dia
 * no roteiro (o mesmo critério do agendador). Um aviso por viagem e dia.
 */
async function dailiesAGerar(hoje: string): Promise<AvisoCentral[]> {
  const amanha = somarDias(hoje, 1);
  const linhas = await db
    .select({
      viagemId: viagens.id,
      clienteCodigo: clientes.codigo,
      seq: viagens.seq,
      cliente: clientes.grupo,
      destino: viagens.destino,
      conteudo: roteiros.conteudo,
      feitos: sql<string[]>`array(select ${dailies.data}::text from ${dailies} where ${dailies.roteiroId} = ${roteiros.id} and ${dailies.data} in (${hoje}::date, ${amanha}::date) and ${dailies.estado} <> 'pendente')`,
    })
    .from(roteiros)
    .innerJoin(viagens, eq(viagens.id, roteiros.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(and(vendidaAtiva, eq(roteiros.status, "aprovado"), lte(viagens.inicio, amanha), gte(viagens.fim, hoje)))
    .orderBy(asc(viagens.inicio), asc(clientes.codigo), asc(viagens.seq));
  const avisos: AvisoCentral[] = [];
  for (const dia of [hoje, amanha]) {
    for (const l of linhas) {
      if (!l.conteudo.dias.some((d) => d.data === dia) || l.feitos.includes(dia)) continue;
      avisos.push(
        aviso(
          "daily_a_gerar",
          `${l.viagemId}:${dia}`,
          `Daily de ${dataBr(dia)} a gerar na ${formatarCodigoViagem(l.clienteCodigo, l.seq)}`,
          `${l.cliente} (${l.destino}): daily de ${dataBr(dia)}`,
          `/viagens/${l.viagemId}/dailies`,
        ),
      );
    }
  }
  return avisos;
}

/**
 * Viagem vendida, não conciliada, com embarque de hoje até 30 dias e sem caixa de experiência confirmada (rascunho não
 * conta). Sem valores.
 */
async function caixasAMontar(hoje: string): Promise<AvisoCentral[]> {
  const linhas = await db
    .select({ viagemId: viagens.id, clienteCodigo: clientes.codigo, seq: viagens.seq, cliente: clientes.grupo, destino: viagens.destino, inicio: viagens.inicio })
    .from(viagens)
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(
      and(
        vendidaAtiva,
        isNull(viagens.conciliadaEm),
        gte(viagens.inicio, hoje),
        lte(viagens.inicio, somarDias(hoje, DIAS_CAIXA)),
        sql`not exists (select 1 from ${caixasExperiencia} where ${caixasExperiencia.viagemId} = ${viagens.id} and ${caixasExperiencia.situacao} = 'confirmada')`,
      ),
    )
    .orderBy(asc(viagens.inicio), asc(clientes.codigo), asc(viagens.seq));
  return linhas.map((l) =>
    aviso(
      "caixa_a_montar",
      l.viagemId,
      `Caixa de experiência a montar na ${formatarCodigoViagem(l.clienteCodigo, l.seq)}`,
      `${l.cliente} (${l.destino}): embarque em ${dataBr(l.inicio)}, sem caixa confirmada`,
      `/viagens/${l.viagemId}#caixa-experiencia`,
    ),
  );
}

/** Avisos do setor Operacional: tarefas vencidas, dailies a gerar e caixas a montar, nesta ordem. */
export async function avisosOperacionais(): Promise<AvisoCentral[]> {
  await exigirPerfil(...perfisDoSetor("Operacional"));
  const hoje = hojeEmCuiaba();
  const [t, d, c] = await Promise.all([tarefasVencidas(hoje), dailiesAGerar(hoje), caixasAMontar(hoje)]);
  return [...t, ...d, ...c];
}

/**
 * Avisos do setor Comercial, nesta ordem: aniversário (passageiro não removido que faz aniversário durante uma viagem
 * vendida que começa nos próximos 60 dias ou está em andamento; um por viagem e passageiro), pré-cadastro (um por
 * cliente).
 */
export async function avisosComerciais(): Promise<AvisoCentral[]> {
  await exigirPerfil(...perfisDoSetor("Comercial"));
  const hoje = hojeEmCuiaba();
  const linhas = await db
    .select({
      viagemId: viagens.id,
      clienteCodigo: clientes.codigo,
      seq: viagens.seq,
      inicio: viagens.inicio,
      fim: viagens.fim,
      pessoaId: pessoas.id,
      nome: pessoas.nome,
      nascimento: pessoas.nascimento,
    })
    .from(viagens)
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .innerJoin(viagemPassageiros, eq(viagemPassageiros.viagemId, viagens.id))
    .innerJoin(pessoas, eq(pessoas.id, viagemPassageiros.pessoaId))
    .where(and(vendidaAtiva, lte(viagens.inicio, somarDias(hoje, DIAS_ANIVERSARIO)), gte(viagens.fim, hoje), isNull(pessoas.removidoEm), sql`${pessoas.nascimento} is not null`))
    .orderBy(asc(viagens.inicio), asc(clientes.codigo), asc(viagens.seq), asc(pessoas.ordem));

  const avisos: AvisoCentral[] = [];
  for (const l of linhas) {
    for (const n of aniversariosNaViagem([{ id: l.pessoaId, nome: l.nome, nascimento: l.nascimento }], l.inicio, l.fim, [])) {
      avisos.push(
        aviso(
          "aniversario",
          `${l.viagemId}:${l.pessoaId}`,
          `Aniversário de ${n.nome} na ${formatarCodigoViagem(l.clienteCodigo, l.seq)}`,
          `${n.nome} faz ${n.idade} anos em ${dataBr(n.data)}, no ${n.diaDaViagem}º dia da viagem`,
          `/viagens/${l.viagemId}/roteiro`,
        ),
      );
    }
  }
  avisos.push(...(await avisosPreCadastro(hoje)), ...(await avisosPassaporte(hoje)));
  return avisos;
}

const ddmm = (iso: string) => dataBr(iso).slice(0, 5);

/**
 * Passaporte para o embarque (revisão 11/12/2026: não trava mais a fatura, fica o aviso): um por viagem internacional
 * vendida, não conciliada e que ainda não terminou, de cliente não excluído, com passageiro sem número ou sem validade.
 */
async function avisosPassaporte(hoje: string): Promise<AvisoCentral[]> {
  const linhas = await db
    .select({
      viagemId: viagens.id,
      clienteId: clientes.id,
      grupo: clientes.grupo,
      codigo: clientes.codigo,
      seq: viagens.seq,
      inicio: viagens.inicio,
      faltam: sql<number>`count(*)::int`,
    })
    .from(viagens)
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .innerJoin(viagemPassageiros, eq(viagemPassageiros.viagemId, viagens.id))
    .innerJoin(pessoas, eq(pessoas.id, viagemPassageiros.pessoaId))
    .where(
      and(
        vendidaAtiva,
        eq(viagens.internacional, true),
        isNull(viagens.conciliadaEm),
        gte(viagens.fim, hoje),
        isNull(clientes.excluidoEm),
        isNull(pessoas.removidoEm),
        sql`(${pessoas.passaporte} is null or ${pessoas.validadePassaporte} is null)`,
      ),
    )
    .groupBy(viagens.id, clientes.id)
    .orderBy(asc(viagens.inicio), asc(clientes.codigo), asc(viagens.seq));
  return linhas.map((l) =>
    aviso(
      "passaporte_embarque",
      l.viagemId,
      `Passaporte para o embarque: ${formatarCodigoViagem(l.codigo, l.seq)}`,
      `${l.grupo} · embarque em ${ddmm(l.inicio)} · Falta o passaporte de ${l.faltam} ${l.faltam === 1 ? "passageiro" : "passageiros"}.`,
      `/clientes/${l.clienteId}`,
    ),
  );
}

/** Um aviso por cliente em pré-cadastro com viagem vendida: a de menor início que ainda não terminou, senão a de maior início. */
async function avisosPreCadastro(hoje: string): Promise<AvisoCentral[]> {
  const linhas = await db
    .select({ clienteId: clientes.id, grupo: clientes.grupo, codigo: clientes.codigo, seq: viagens.seq, inicio: viagens.inicio, fim: viagens.fim })
    .from(clientes)
    .innerJoin(viagens, eq(viagens.clienteId, clientes.id))
    .where(and(eq(clientes.preCadastro, true), isNull(clientes.excluidoEm), vendidaAtiva))
    .orderBy(asc(viagens.inicio), asc(viagens.seq));
  // Em ordem de início: a primeira que não terminou vence; sem nenhuma, vale a última (maior início).
  const escolhida = new Map<string, (typeof linhas)[number]>();
  for (const l of linhas) {
    const atual = escolhida.get(l.clienteId);
    if (!atual || atual.fim < hoje) escolhida.set(l.clienteId, l);
  }
  return [...escolhida.values()]
    .sort((a, b) => a.inicio.localeCompare(b.inicio) || a.codigo - b.codigo)
    .map((l) =>
      aviso(
        "pre_cadastro",
        l.clienteId,
        "Pré-cadastro",
        `${l.grupo} (${formatarCodigoViagem(l.codigo, l.seq)}, embarque em ${ddmm(l.inicio)}): escolha o tipo e revise o cadastro.`,
        `/clientes/${l.clienteId}`,
      ),
    );
}

import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { MAXIMO_ARQUIVOS, OPERADORAS_INFOTERA, descricaoTrocada, gemeosAmbiguos, reChavear, reChavearGemeos, type OperadoraInfotera, type ReservaNormalizada, type TipoArquivoReserva } from "@/domain/infotera";
import { formatarCodigoViagem } from "@/domain/viagens";
import { registrarAuditoria } from "@/server/auditoria";
import type { UsuarioAtual } from "@/server/auth";
import type { db, Transacao } from "@/server/db/client";
import {
  clientes,
  itensViagem,
  reservasOperadora,
  reservasOperadoraArquivos,
  reservasOperadoraServicos,
  viagens,
} from "@/server/db/schema";

// Núcleo transacional do vínculo de reservas das operadoras (Infotera) com a viagem. Sem chamada externa aqui: quem
// chama lê o detalhe ANTES da transação e copia os arquivos DEPOIS dela. Nunca escreve em cotações, vendas nem no
// financeiro. Passageiro: só os nomes de `ReservaNormalizada.nomes`; o JSON bruto nunca chega aqui.

export type FalhaVinculo = { ok: false; erro: string };

const SEM_PERMISSAO: FalhaVinculo = { ok: false, erro: "Sem permissão" };
const VIAGEM_NAO_ENCONTRADA: FalhaVinculo = { ok: false, erro: "Viagem não encontrada" };
const ITEM_NAO_ENCONTRADO: FalhaVinculo = { ok: false, erro: "Item não encontrado na viagem" };
const RESERVA_INVALIDA: FalhaVinculo = { ok: false, erro: "Reserva inválida" };
const VINCULO_NAO_ENCONTRADO: FalhaVinculo = { ok: false, erro: "Vínculo não encontrado" };
const VINCULO_DESFEITO: FalhaVinculo = { ok: false, erro: "Esta reserva não está mais vinculada à viagem" };
const SERVICO_NAO_ENCONTRADO: FalhaVinculo = { ok: false, erro: "Serviço não encontrado" };
/** A releitura da operadora não tem mais um serviço que a pessoa conferiu na prévia. */
export const RESERVA_MUDOU = "A reserva mudou na operadora depois da conferência. Confira os serviços de novo.";


/** Status do serviço que sumiu da reserva numa nova consulta (rótulo "Removido da reserva"). */
export const STATUS_REMOVIDO = "REMOVIDO";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Perfis que vinculam, desvinculam e associam (D12); o consultor, só na própria viagem (R-I3). */
export const PERFIS_VINCULO = ["diretor", "operacional", "consultor"] as const;

/**
 * R-I3: Diretor e Operacional em qualquer viagem; consultor só na viagem em que é o `consultor_id`. Viagem excluída
 * ou inexistente → "Viagem não encontrada". Também serve fora de transação (`db`), para conferir antes de chamar a
 * operadora.
 */
export async function viagemPermitidaNa(
  tx: typeof db | Transacao,
  u: UsuarioAtual,
  viagemId: string,
): Promise<{ ok: true } | FalhaVinculo> {
  if (!(PERFIS_VINCULO as readonly string[]).includes(u.perfil)) return SEM_PERMISSAO;
  if (!UUID.test(viagemId)) return VIAGEM_NAO_ENCONTRADA;
  const [v] = await tx
    .select({ consultorId: viagens.consultorId })
    .from(viagens)
    .where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm)));
  if (!v) return VIAGEM_NAO_ENCONTRADA;
  if (u.perfil === "consultor" && v.consultorId !== u.id) return SEM_PERMISSAO;
  return { ok: true };
}

/** Todos os ids são itens não excluídos da viagem. */
async function itensDaViagemNa(tx: Transacao, viagemId: string, ids: string[]): Promise<boolean> {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return true;
  if (!unicos.every((id) => UUID.test(id))) return false;
  const achados = await tx
    .select({ id: itensViagem.id })
    .from(itensViagem)
    .where(and(inArray(itensViagem.id, unicos), eq(itensViagem.viagemId, viagemId), isNull(itensViagem.excluidoEm)));
  return achados.length === unicos.length;
}

type ErroPg = { code?: string; constraint_name?: string; constraint?: string; cause?: ErroPg };

/**
 * O Drizzle põe a query e os PARÂMETROS na mensagem do erro (URL de arquivo, nomes). Para fora daqui só sai um erro
 * com o código do Postgres.
 */
function erroSemDados(e: unknown): Error {
  let codigo: string | undefined;
  for (let x = e as ErroPg | undefined, n = 0; x && n < 3 && !codigo; x = x.cause, n++) codigo = x.code;
  return Object.assign(new Error(`Falha ao gravar a reserva vinculada (${codigo ?? "desconhecido"})`), { code: codigo });
}

const hashUrl = (url: string) => createHash("sha256").update(url).digest("hex");

/**
 * Grava a leitura da reserva no vínculo: status, nomes, valores, serviços (re-chaveados por `reChavear`, depois upsert
 * por `chave`, SEM tocar em `item_id`) e arquivos novos (por `url_hash`, com `caminho` nulo). Serviço que sumiu fica
 * `REMOVIDO` (linha e associação mantidas); o que reaparece volta ao status real. A única associação que a consulta
 * desfaz é a de serviços gêmeos que deixaram de ser distinguíveis (`gemeosAmbiguos`): ficam "Sem item", com o aviso na
 * tela, em vez de arriscar o item no serviço errado. Zera `erro_consulta`. Sem auditoria (é a consulta).
 */
export async function gravarReserva(tx: Transacao, vinculoId: string, r: ReservaNormalizada, agora: Date): Promise<void> {
  try {
    await gravarReservaSemTratar(tx, vinculoId, r, agora);
  } catch (e) {
    throw erroSemDados(e);
  }
}

async function gravarReservaSemTratar(tx: Transacao, vinculoId: string, r: ReservaNormalizada, agora: Date): Promise<void> {
  await tx
    .update(reservasOperadora)
    .set({
      status: r.status,
      tipo: r.tipo,
      criadaNaOperadora: r.criadaEm,
      nomes: r.nomes,
      moeda: r.moeda,
      valorTotal: r.valorTotal,
      consultadaEm: agora,
      erroConsulta: null,
    })
    .where(eq(reservasOperadora.id, vinculoId));

  // Serviço que continua na reserva com outra chave (localizador que apareceu na confirmação, data que mudou): a linha
  // ganha a chave nova no lugar, ANTES do upsert, e mantém id e item. Sem isso ela viraria REMOVIDO e a nova, "Sem item".
  const gravados = await tx
    .select({
      id: reservasOperadoraServicos.id,
      chave: reservasOperadoraServicos.chave,
      categoria: reservasOperadoraServicos.categoria,
      inicio: reservasOperadoraServicos.inicio,
      descricao: reservasOperadoraServicos.descricao,
      localizador: reservasOperadoraServicos.localizador,
      status: reservasOperadoraServicos.status,
      fim: reservasOperadoraServicos.fim,
      moeda: reservasOperadoraServicos.moeda,
      valorNet: reservasOperadoraServicos.valorNet,
      valorVenda: reservasOperadoraServicos.valorVenda,
      comissao: reservasOperadoraServicos.comissao,
      itemId: reservasOperadoraServicos.itemId,
    })
    .from(reservasOperadoraServicos)
    .where(eq(reservasOperadoraServicos.reservaOperadoraId, vinculoId));
  // Decidido sobre o que estava gravado, antes de qualquer mudança desta leitura.
  const semItem: string[] = gemeosAmbiguos(gravados, r.servicos, STATUS_REMOVIDO);
  // Entre gêmeos a chave segue o conteúdo: a linha acompanha o seu serviço. As chaves podem trocar entre linhas, então
  // em dois tempos (o índice único não aceita duas linhas com a mesma chave nem por um instante).
  const gemeos = reChavearGemeos(gravados, r.servicos, STATUS_REMOVIDO);
  for (const par of gemeos) {
    await tx.update(reservasOperadoraServicos).set({ chave: `~troca~${par.id}` }).where(eq(reservasOperadoraServicos.id, par.id));
  }
  for (const par of gemeos) {
    await tx.update(reservasOperadoraServicos).set({ chave: par.chave, atualizadoEm: agora }).where(eq(reservasOperadoraServicos.id, par.id));
    const linha = gravados.find((g) => g.id === par.id);
    if (linha) linha.chave = par.chave;
  }
  for (const par of reChavear(gravados, r.servicos, STATUS_REMOVIDO)) {
    await tx.update(reservasOperadoraServicos).set({ chave: par.chave, atualizadoEm: agora }).where(eq(reservasOperadoraServicos.id, par.id));
    const linha = gravados.find((g) => g.id === par.id);
    if (linha) linha.chave = par.chave;
  }
  // Com as chaves que as linhas vão ter: a que passa a mostrar OUTRA descrição pode ser outro serviço (um transfer
  // trocado por outro sob o mesmo localizador e dia). O item não vai junto.
  semItem.push(...descricaoTrocada(gravados, r.servicos).filter((id) => !semItem.includes(id)));

  if (r.servicos.length > 0) {
    await tx
      .insert(reservasOperadoraServicos)
      .values(
        r.servicos.map((s) => ({
          reservaOperadoraId: vinculoId,
          chave: s.chave,
          ordem: s.ordem,
          categoria: s.categoria,
          descricao: s.descricao,
          inicio: s.inicio,
          fim: s.fim,
          status: s.status,
          localizador: s.localizador,
          moeda: s.moeda,
          valorNet: s.valorNet,
          valorVenda: s.valorVenda,
          comissao: s.comissao,
        })),
      )
      .onConflictDoUpdate({
        target: [reservasOperadoraServicos.reservaOperadoraId, reservasOperadoraServicos.chave],
        // `item_id` fica de fora de propósito: a associação sobrevive à consulta.
        set: {
          ordem: sql`excluded.ordem`,
          categoria: sql`excluded.categoria`,
          descricao: sql`excluded.descricao`,
          inicio: sql`excluded.inicio`,
          fim: sql`excluded.fim`,
          status: sql`excluded.status`,
          localizador: sql`excluded.localizador`,
          moeda: sql`excluded.moeda`,
          valorNet: sql`excluded.valor_net`,
          valorVenda: sql`excluded.valor_venda`,
          comissao: sql`excluded.comissao`,
          atualizadoEm: agora,
        },
      });
  }

  if (semItem.length > 0) {
    await tx.update(reservasOperadoraServicos).set({ itemId: null, atualizadoEm: agora }).where(inArray(reservasOperadoraServicos.id, semItem));
    console.warn("Serviços da reserva ficaram sem item (gêmeos indistinguíveis ou outro serviço na mesma chave)", { quantos: semItem.length });
  }

  const chaves = r.servicos.map((s) => s.chave);
  await tx
    .update(reservasOperadoraServicos)
    .set({ status: STATUS_REMOVIDO, atualizadoEm: agora })
    .where(
      and(
        eq(reservasOperadoraServicos.reservaOperadoraId, vinculoId),
        sql`${reservasOperadoraServicos.status} is distinct from ${STATUS_REMOVIDO}`,
        chaves.length > 0 ? notInArray(reservasOperadoraServicos.chave, chaves) : undefined,
      ),
    );

  // O banco só aceita `https://` literal; outro formato (ex. "HTTPS://") fica de fora em vez de abortar a gravação.
  // Uma linha por URL; a mesma URL com dois tipos fica com o mais restrito (o que não é voucher), aqui e no banco.
  const porHash = new Map<string, { tipo: TipoArquivoReserva; url: string }>();
  for (const a of r.arquivos) {
    if (!a.url.startsWith("https://")) continue;
    const hash = hashUrl(a.url);
    const atual = porHash.get(hash);
    if (!atual || atual.tipo === "voucher") porHash.set(hash, a);
  }
  if (porHash.size === 0) return;
  const gravadosArq = await tx
    .select({
      id: reservasOperadoraArquivos.id,
      hash: reservasOperadoraArquivos.urlHash,
      caminho: reservasOperadoraArquivos.caminho,
      tipo: reservasOperadoraArquivos.tipo,
    })
    .from(reservasOperadoraArquivos)
    .where(eq(reservasOperadoraArquivos.reservaOperadoraId, vinculoId))
    .orderBy(reservasOperadoraArquivos.criadoEm, reservasOperadoraArquivos.id);
  const conhecidos = new Set(gravadosArq.map((a) => a.hash));
  // URLs novas desta leitura, o voucher primeiro (é o que todo perfil abre).
  const novas = [...porHash].filter(([hash]) => !conhecidos.has(hash)).sort((a, b) => Number(b[1].tipo === "voucher") - Number(a[1].tipo === "voucher"));
  // Teto de linhas por vínculo (a operadora pode mandar uma URL nova a cada leitura). Sem vaga, sai o VOUCHER que não
  // está mais na reserva e nunca foi copiado, do mais antigo para o mais novo: o arquivo atual tem prioridade sobre um
  // link que a operadora já não manda. Arquivo com cópia não é apagado aqui, e documento restrito (confirmação,
  // contrato, recibo) nunca sai: a linha é a memória de que aquela URL é restrita (se saísse, a mesma URL poderia
  // voltar depois como voucher, aberta a todos).
  const falta = gravadosArq.length + novas.length - MAXIMO_ARQUIVOS;
  const saem = falta > 0 ? gravadosArq.filter((a) => a.tipo === "voucher" && a.caminho === null && !porHash.has(a.hash)).slice(0, falta) : [];
  if (saem.length > 0) {
    await tx.delete(reservasOperadoraArquivos).where(inArray(reservasOperadoraArquivos.id, saem.map((a) => a.id)));
  }
  const vagas = MAXIMO_ARQUIVOS - (gravadosArq.length - saem.length);
  if (novas.length > vagas) console.warn("Arquivos da reserva além do teto do vínculo ficaram de fora", { quantos: novas.length - vagas });
  // As já conhecidas entram sempre (é aqui que o tipo é reclassificado); as novas, até onde há vaga.
  const linhas = [...[...porHash].filter(([hash]) => conhecidos.has(hash)), ...novas.slice(0, Math.max(0, vagas))];
  if (linhas.length === 0) return;
  await tx
    .insert(reservasOperadoraArquivos)
    .values(linhas.map(([hash, a]) => ({ reservaOperadoraId: vinculoId, tipo: a.tipo, urlHash: hash, urlOrigem: a.url })))
    .onConflictDoUpdate({
      target: [reservasOperadoraArquivos.reservaOperadoraId, reservasOperadoraArquivos.urlHash],
      // O arquivo que era voucher e passou a vir como confirmação, contrato ou recibo fica restrito (Ruling J). O
      // contrário não: uma vez restrito, continua (o conteúdo pode trazer valores).
      set: {
        tipo: sql`case when ${reservasOperadoraArquivos.tipo} = 'voucher' then excluded.tipo else ${reservasOperadoraArquivos.tipo} end`,
      },
    });
}

/** Violação do índice único parcial da reserva ativa (no erro ou no `cause` que o Drizzle embrulha). */
function ehReservaJaVinculada(e: unknown): boolean {
  for (let x = e as ErroPg | undefined, n = 0; x && n < 3; x = x.cause, n++) {
    if (x.code === "23505" && (x.constraint_name ?? x.constraint) === "reservas_operadora_ativa_unica") return true;
  }
  return false;
}

async function mensagemJaVinculadaNa(tx: Transacao, operadora: OperadoraInfotera, reservaId: string, viagemId: string): Promise<FalhaVinculo> {
  const [v] = await tx
    .select({ codigo: clientes.codigo, seq: viagens.seq, viagemId: viagens.id })
    .from(reservasOperadora)
    .innerJoin(viagens, eq(viagens.id, reservasOperadora.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(
      and(eq(reservasOperadora.operadora, operadora), eq(reservasOperadora.reservaId, reservaId), isNull(reservasOperadora.desvinculadaEm)),
    );
  if (v?.viagemId === viagemId) return { ok: false, erro: "Esta reserva já está vinculada a esta viagem" };
  return {
    ok: false,
    erro: v ? `Esta reserva já está vinculada à ${formatarCodigoViagem(v.codigo, v.seq)}` : "Esta reserva já está vinculada a outra viagem",
  };
}

/**
 * Vínculo ativo da mesma reserva numa viagem EXCLUÍDA não prende a reserva: é desvinculado aqui (com auditoria
 * `excluir`), na mesma transação e antes do insert. Viagem não excluída continua decidida pelo índice único.
 */
async function liberarDeViagemExcluidaNa(
  tx: Transacao,
  u: UsuarioAtual,
  operadora: OperadoraInfotera,
  reservaId: string,
  agora: Date,
): Promise<void> {
  const presos = await tx
    .select({ id: reservasOperadora.id, viagemId: reservasOperadora.viagemId })
    .from(reservasOperadora)
    .innerJoin(viagens, eq(viagens.id, reservasOperadora.viagemId))
    .where(
      and(
        eq(reservasOperadora.operadora, operadora),
        eq(reservasOperadora.reservaId, reservaId),
        isNull(reservasOperadora.desvinculadaEm),
        isNotNull(viagens.excluidoEm),
      ),
    )
    .for("update", { of: reservasOperadora });
  for (const p of presos) {
    const soltos = await tx
      .update(reservasOperadora)
      .set({ desvinculadaEm: agora, desvinculadaPor: u.id })
      .where(and(eq(reservasOperadora.id, p.id), isNull(reservasOperadora.desvinculadaEm)))
      .returning({ id: reservasOperadora.id });
    if (soltos.length === 0) continue;
    await registrarAuditoria(tx, {
      usuarioId: u.id,
      tabela: "reservas_operadora",
      registroId: p.id,
      acao: "excluir",
      antes: { operadora, reservaId, viagemId: p.viagemId, desvinculadaEm: null, motivo: "viagem excluída" },
      depois: { desvinculadaEm: agora, desvinculadaPor: u.id },
    });
  }
}

/**
 * Vincula a reserva (já lida da operadora, fora da transação) à viagem: confere viagem e permissão (R-I3) e os itens
 * escolhidos, grava vínculo, serviços, arquivos pendentes e a auditoria. A reserva ativa em outra viagem é decidida
 * pelo índice único parcial (savepoint), mesmo com duas pessoas ao mesmo tempo.
 */
export async function vincularNa(
  tx: Transacao,
  u: UsuarioAtual,
  entrada: {
    viagemId: string;
    operadora: OperadoraInfotera;
    reserva: ReservaNormalizada;
    associacoes: Record<string, string | null>;
  },
): Promise<{ ok: true; vinculoId: string } | FalhaVinculo> {
  const { viagemId, operadora, reserva } = entrada;
  const permitida = await viagemPermitidaNa(tx, u, viagemId);
  if (!permitida.ok) return permitida;
  if (!OPERADORAS_INFOTERA.includes(operadora) || !/^\d+$/.test(reserva.reservaId)) return RESERVA_INVALIDA;

  const chaves = new Set(reserva.servicos.map((s) => s.chave));
  const associacoes = Object.entries(entrada.associacoes).filter((par): par is [string, string] => par[1] !== null);
  // Um item escolhido para um serviço que não está na leitura de agora não é descartado em silêncio.
  if (associacoes.some(([chave]) => !chaves.has(chave))) return { ok: false, erro: RESERVA_MUDOU };
  if (!(await itensDaViagemNa(tx, viagemId, associacoes.map(([, id]) => id)))) return ITEM_NAO_ENCONTRADO;

  const agora = new Date();
  await liberarDeViagemExcluidaNa(tx, u, operadora, reserva.reservaId, agora);
  let vinculoId: string;
  try {
    vinculoId = await tx.transaction(async (sp) => {
      const [linha] = await sp
        .insert(reservasOperadora)
        .values({ operadora, reservaId: reserva.reservaId, viagemId, status: reserva.status, vinculadaPor: u.id, vinculadaEm: agora })
        .returning({ id: reservasOperadora.id });
      return linha.id;
    });
  } catch (e) {
    if (ehReservaJaVinculada(e)) return mensagemJaVinculadaNa(tx, operadora, reserva.reservaId, viagemId);
    throw erroSemDados(e);
  }

  await gravarReserva(tx, vinculoId, reserva, agora);
  for (const [chave, itemId] of associacoes) {
    await tx
      .update(reservasOperadoraServicos)
      .set({ itemId, atualizadoEm: agora })
      .where(and(eq(reservasOperadoraServicos.reservaOperadoraId, vinculoId), eq(reservasOperadoraServicos.chave, chave)));
  }

  await registrarAuditoria(tx, {
    usuarioId: u.id,
    tabela: "reservas_operadora",
    registroId: vinculoId,
    acao: "criar",
    depois: { operadora, reservaId: reserva.reservaId, viagemId, status: reserva.status, associacoes: Object.fromEntries(associacoes) },
  });
  return { ok: true, vinculoId };
}

/** Troca o item de um serviço (ou "Sem item" com `null`), com auditoria. */
export async function associarNa(
  tx: Transacao,
  u: UsuarioAtual,
  servicoId: string,
  itemId: string | null,
): Promise<{ ok: true } | FalhaVinculo> {
  if (!UUID.test(servicoId)) return SERVICO_NAO_ENCONTRADO;
  const [s] = await tx
    .select({
      id: reservasOperadoraServicos.id,
      itemId: reservasOperadoraServicos.itemId,
      viagemId: reservasOperadora.viagemId,
      desvinculadaEm: reservasOperadora.desvinculadaEm,
    })
    .from(reservasOperadoraServicos)
    .innerJoin(reservasOperadora, eq(reservasOperadora.id, reservasOperadoraServicos.reservaOperadoraId))
    .where(eq(reservasOperadoraServicos.id, servicoId))
    .for("update", { of: reservasOperadoraServicos });
  if (!s) return SERVICO_NAO_ENCONTRADO;
  const permitida = await viagemPermitidaNa(tx, u, s.viagemId);
  if (!permitida.ok) return permitida;
  if (s.desvinculadaEm) return VINCULO_DESFEITO;
  if (itemId !== null && !(await itensDaViagemNa(tx, s.viagemId, [itemId]))) return ITEM_NAO_ENCONTRADO;
  if (s.itemId === itemId) return { ok: true };

  await tx.update(reservasOperadoraServicos).set({ itemId, atualizadoEm: new Date() }).where(eq(reservasOperadoraServicos.id, servicoId));
  await registrarAuditoria(tx, {
    usuarioId: u.id,
    tabela: "reservas_operadora_servicos",
    registroId: servicoId,
    acao: "alterar",
    antes: { itemId: s.itemId },
    depois: { itemId },
  });
  return { ok: true };
}

/** Desvincula (grava `desvinculada_em`), com auditoria. Serviços e arquivos ficam como histórico. */
export async function desvincularNa(tx: Transacao, u: UsuarioAtual, vinculoId: string): Promise<{ ok: true } | FalhaVinculo> {
  if (!UUID.test(vinculoId)) return VINCULO_NAO_ENCONTRADO;
  const [v] = await tx
    .select({ viagemId: reservasOperadora.viagemId, desvinculadaEm: reservasOperadora.desvinculadaEm, operadora: reservasOperadora.operadora, reservaId: reservasOperadora.reservaId })
    .from(reservasOperadora)
    .where(eq(reservasOperadora.id, vinculoId))
    .for("update");
  if (!v) return VINCULO_NAO_ENCONTRADO;
  const permitida = await viagemPermitidaNa(tx, u, v.viagemId);
  if (!permitida.ok) return permitida;
  if (v.desvinculadaEm) return VINCULO_DESFEITO;

  const agora = new Date();
  await tx
    .update(reservasOperadora)
    .set({ desvinculadaEm: agora, desvinculadaPor: u.id })
    .where(eq(reservasOperadora.id, vinculoId));
  await registrarAuditoria(tx, {
    usuarioId: u.id,
    tabela: "reservas_operadora",
    registroId: vinculoId,
    acao: "excluir",
    antes: { operadora: v.operadora, reservaId: v.reservaId, viagemId: v.viagemId, desvinculadaEm: null },
    depois: { desvinculadaEm: agora, desvinculadaPor: u.id },
  });
  return { ok: true };
}

import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { MAXIMO_ARQUIVOS, OPERADORAS_INFOTERA, descricaoTrocada, gemeosAmbiguos, reChavear, reChavearGemeos, type OperadoraInfotera, type ReservaNormalizada, type TipoArquivoReserva } from "@/domain/infotera";
import { formatarCodigoViagem } from "@/domain/viagens";
import { registrarAuditoria } from "@/server/auditoria";
import type { UsuarioAtual } from "@/server/auth";
import type { db, Transacao } from "@/server/db/client";
import { marcaDaLinha } from "./previa";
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
export async function gravarReserva(tx: Transacao, vinculoId: string, r: ReservaNormalizada, agora: Date): Promise<{ objetosSoltos: string[] }> {
  try {
    return { objetosSoltos: await gravarReservaSemTratar(tx, vinculoId, r, agora) };
  } catch (e) {
    throw erroSemDados(e);
  }
}

/** Devolve os caminhos no Storage das cópias cujas linhas saíram (quem chama remove os objetos DEPOIS do commit). */
async function gravarReservaSemTratar(tx: Transacao, vinculoId: string, r: ReservaNormalizada, agora: Date): Promise<string[]> {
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
      // Uma vez inconclusiva, fica: a leitura seguinte é conclusiva sobre os próprios arquivos, não sobre os restritos
      // que a inconclusiva deixou de guardar (um deles pode voltar como voucher). Só um vínculo novo começa do zero.
      arquivosIncompletos: r.classificacaoIncompleta ? true : sql`${reservasOperadora.arquivosIncompletos}`,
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
    .where(eq(reservasOperadoraServicos.reservaOperadoraId, vinculoId))
    // Trava as linhas: uma associação feita pela tela (`associarNa`) entra antes ou depois desta gravação, nunca no meio.
    .for("update");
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
  const { objetosSoltos, incompleta } = await gravarArquivos(tx, vinculoId, r, porHash);
  if (incompleta) await tx.update(reservasOperadora).set({ arquivosIncompletos: true }).where(eq(reservasOperadora.id, vinculoId));
  return objetosSoltos;
}

/**
 * Lista de arquivos do vínculo (no máximo `MAXIMO_ARQUIVOS` linhas) e a memória, fora dela, das URLs restritas.
 * `incompleta`: a memória não coube (`MAXIMO_FORA_DA_LISTA`); o vínculo passa a tratar voucher como restrito.
 */
async function gravarArquivos(
  tx: Transacao,
  vinculoId: string,
  r: ReservaNormalizada,
  porHash: Map<string, { tipo: TipoArquivoReserva; url: string }>,
): Promise<{ objetosSoltos: string[]; incompleta: boolean }> {
  const doVinculo = eq(reservasOperadoraArquivos.reservaOperadoraId, vinculoId);
  const restritasFora = new Map(r.restritasForaDoTeto.filter((a) => a.url.startsWith("https://")).map((a) => [hashUrl(a.url), a]));
  // As linhas da lista e as que têm a URL de algum arquivo desta leitura (as demais, fora da lista, só são contadas).
  const deInteresse = [...porHash.keys(), ...restritasFora.keys()];
  const gravadosArq = await tx
    .select({
      id: reservasOperadoraArquivos.id,
      hash: reservasOperadoraArquivos.urlHash,
      caminho: reservasOperadoraArquivos.caminho,
      tipo: reservasOperadoraArquivos.tipo,
      foraDaLista: reservasOperadoraArquivos.foraDaLista,
    })
    .from(reservasOperadoraArquivos)
    .where(and(doVinculo, deInteresse.length > 0 ? or(eq(reservasOperadoraArquivos.foraDaLista, false), inArray(reservasOperadoraArquivos.urlHash, deInteresse)) : eq(reservasOperadoraArquivos.foraDaLista, false)))
    .orderBy(reservasOperadoraArquivos.criadoEm, reservasOperadoraArquivos.id);
  const [{ quantas }] = await tx
    .select({ quantas: sql<number>`count(*)::int` })
    .from(reservasOperadoraArquivos)
    .where(and(doVinculo, eq(reservasOperadoraArquivos.foraDaLista, true)));
  let foraDaLista = quantas;
  let incompleta = false;
  const objetosSoltos: string[] = [];

  // ANTES de mexer na lista: a linha que esta leitura classifica como restrita (mesmo fora do teto) deixa de ser
  // voucher já. Sem isso ela poderia sair da lista como voucher (apagada) e a restrição se perderia.
  for (const tipo of ["confirmacao", "contrato", "recibo"] as const) {
    const alvos = gravadosArq.filter((a) => a.tipo === "voucher" && restritasFora.get(a.hash)?.tipo === tipo);
    if (alvos.length === 0) continue;
    await tx
      .update(reservasOperadoraArquivos)
      .set({ tipo })
      .where(and(doVinculo, eq(reservasOperadoraArquivos.tipo, "voucher"), inArray(reservasOperadoraArquivos.id, alvos.map((a) => a.id))));
    for (const a of alvos) a.tipo = tipo;
  }

  const naLista = gravadosArq.filter((a) => !a.foraDaLista);
  const hashesNaLista = new Set(naLista.map((a) => a.hash));
  // O que desta leitura ainda não está na lista (URL nova, ou linha que estava fora dela), o voucher primeiro.
  const entram = [...porHash].filter(([hash]) => !hashesNaLista.has(hash)).sort((a, b) => Number(b[1].tipo === "voucher") - Number(a[1].tipo === "voucher"));
  foraDaLista -= entram.filter(([hash]) => gravadosArq.some((a) => a.foraDaLista && a.hash === hash)).length;
  // Teto de `MAXIMO_ARQUIVOS` linhas na lista. Sem vaga, sai o que não está mais na reserva, nesta ordem: voucher sem
  // cópia, voucher com cópia, documento restrito; em cada grupo, do mais antigo para o mais novo. Como tudo o que não
  // está na leitura pode sair, sempre há lugar para os arquivos da leitura atual, inclusive o voucher de hoje.
  // - O voucher que sai é apagado.
  // - O documento restrito que sai NÃO é esquecido: a linha vai para fora da lista (sem a cópia) e continua guardando
  //   que a URL é restrita. Se a memória fora da lista estiver cheia, a linha é apagada e a leitura fica `incompleta`.
  // Os objetos das cópias saem do Storage depois do commit.
  const falta = naLista.length + entram.length - MAXIMO_ARQUIVOS;
  const antigos = naLista.filter((a) => !porHash.has(a.hash));
  const saem = falta > 0
    ? [
        ...antigos.filter((a) => a.tipo === "voucher" && a.caminho === null),
        ...antigos.filter((a) => a.tipo === "voucher" && a.caminho !== null),
        ...antigos.filter((a) => a.tipo !== "voucher"),
      ].slice(0, falta)
    : [];
  if (saem.length > 0) {
    const restritas = saem.filter((a) => a.tipo !== "voucher");
    const cabem = restritas.slice(0, Math.max(0, MAXIMO_FORA_DA_LISTA - foraDaLista));
    if (cabem.length < restritas.length) incompleta = true;
    const guardar = new Set(cabem.map((a) => a.id));
    // O tipo é conferido de novo no próprio comando (a linha pode ter sido restringida entre a leitura acima e agora:
    // nesse caso ela não é apagada como voucher, só não sai desta vez).
    if (guardar.size > 0) {
      await tx
        .update(reservasOperadoraArquivos)
        .set({ foraDaLista: true, caminho: null, mime: null, tamanho: null, baixadoEm: null })
        .where(and(inArray(reservasOperadoraArquivos.id, [...guardar]), ne(reservasOperadoraArquivos.tipo, "voucher")));
      foraDaLista += guardar.size;
    }
    const apagar = saem.filter((a) => !guardar.has(a.id));
    const vouchers = apagar.filter((a) => a.tipo === "voucher").map((a) => a.id);
    const semMemoria = apagar.filter((a) => a.tipo !== "voucher").map((a) => a.id);
    if (vouchers.length > 0) {
      await tx.delete(reservasOperadoraArquivos).where(and(inArray(reservasOperadoraArquivos.id, vouchers), eq(reservasOperadoraArquivos.tipo, "voucher")));
    }
    if (semMemoria.length > 0) await tx.delete(reservasOperadoraArquivos).where(inArray(reservasOperadoraArquivos.id, semMemoria));
    objetosSoltos.push(...saem.map((a) => a.caminho).filter((c): c is string => c !== null));
  }
  const vagas = MAXIMO_ARQUIVOS - (naLista.length - saem.length);
  if (entram.length > vagas) console.warn("Arquivos da reserva além do teto do vínculo ficaram de fora", { quantos: entram.length - vagas });
  // As que já estão na lista entram sempre (é aqui que o tipo é restringido); as outras, até onde há vaga. Quem entra
  // volta para a lista (`fora_da_lista = false`), mas o tipo restrito de uma linha nunca volta a voucher.
  const linhas = [...[...porHash].filter(([hash]) => hashesNaLista.has(hash)), ...entram.slice(0, Math.max(0, vagas))];
  if (linhas.length > 0) {
    await tx
      .insert(reservasOperadoraArquivos)
      .values(linhas.map(([hash, a]) => ({ reservaOperadoraId: vinculoId, tipo: a.tipo, urlHash: hash, urlOrigem: a.url })))
      .onConflictDoUpdate({
        target: [reservasOperadoraArquivos.reservaOperadoraId, reservasOperadoraArquivos.urlHash],
        set: { tipo: TIPO_MAIS_RESTRITO, foraDaLista: false },
      });
  }

  // Restrita que não coube na leitura e ainda não tem linha (as que têm já foram restringidas acima): entra FORA DA
  // LISTA (não aparece, não é copiada, não conta no teto), até o limite da memória.
  if (restritasFora.size > 0) {
    const comLinha = new Set(gravadosArq.map((a) => a.hash));
    const semLinha = [...restritasFora].filter(([hash]) => !comLinha.has(hash));
    const cabem = semLinha.slice(0, Math.max(0, MAXIMO_FORA_DA_LISTA - foraDaLista));
    if (cabem.length < semLinha.length) incompleta = true;
    if (cabem.length > 0) {
      await tx
        .insert(reservasOperadoraArquivos)
        .values(cabem.map(([hash, a]) => ({ reservaOperadoraId: vinculoId, tipo: a.tipo, urlHash: hash, urlOrigem: a.url, foraDaLista: true })))
        .onConflictDoUpdate({ target: [reservasOperadoraArquivos.reservaOperadoraId, reservasOperadoraArquivos.urlHash], set: { tipo: TIPO_MAIS_RESTRITO } });
    }
  }
  return { objetosSoltos, incompleta };
}

/** Quantas URLs restritas um vínculo guarda fora da lista (a memória da classificação não cresce sem fim). */
export const MAXIMO_FORA_DA_LISTA = 2000;

/**
 * Quando a gravação da leitura falhou (ou a leitura veio vazia), a parte que restringe documentos entra assim mesmo,
 * fora da transação: o arquivo que era voucher e a leitura classifica como restrito deixa de ser voucher, e uma
 * leitura inconclusiva restringe os vouchers do vínculo. Não cria linha. Melhor esforço: nunca lança.
 */
export async function restringirArquivosDaLeitura(banco: typeof db, vinculoId: string, r: ReservaNormalizada): Promise<void> {
  try {
    const restritas = [...r.arquivos, ...r.restritasForaDoTeto].filter((a) => a.tipo !== "voucher" && a.url.startsWith("https://"));
    for (const tipo of ["confirmacao", "contrato", "recibo"] as const) {
      const hashes = [...new Set(restritas.filter((a) => a.tipo === tipo).map((a) => hashUrl(a.url)))];
      if (hashes.length === 0) continue;
      await banco
        .update(reservasOperadoraArquivos)
        .set({ tipo })
        .where(and(eq(reservasOperadoraArquivos.reservaOperadoraId, vinculoId), eq(reservasOperadoraArquivos.tipo, "voucher"), inArray(reservasOperadoraArquivos.urlHash, hashes)));
    }
    if (r.classificacaoIncompleta) await banco.update(reservasOperadora).set({ arquivosIncompletos: true }).where(eq(reservasOperadora.id, vinculoId));
  } catch (e) {
    console.error("Falha ao restringir os arquivos da leitura", { code: erroSemDados(e).message });
  }
}

/**
 * No conflito por URL: o arquivo que era voucher e passou a vir como confirmação, contrato ou recibo fica restrito
 * (Ruling J). O contrário não: uma vez restrito, continua (o conteúdo pode trazer valores).
 */
const TIPO_MAIS_RESTRITO = sql`case when ${reservasOperadoraArquivos.tipo} = 'voucher' then excluded.tipo else ${reservasOperadoraArquivos.tipo} end`;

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

  // A memória de documentos restritos acompanha a RESERVA, não o vínculo: desvincular e vincular de novo não a apaga
  // (senão quem não pode ver um documento restrito poderia reabri-lo assim). O mesmo para a leitura inconclusiva.
  await tx.execute(sql`
    insert into reservas_operadora_arquivos (reserva_operadora_id, tipo, url_hash, url_origem, fora_da_lista)
    select ${vinculoId}::uuid, x.tipo, x.url_hash, x.url_origem, true
    from (
      select distinct on (a.url_hash) a.tipo, a.url_hash, a.url_origem, a.criado_em
      from reservas_operadora_arquivos a
      join reservas_operadora antigo on antigo.id = a.reserva_operadora_id
      where antigo.operadora = ${operadora} and antigo.reserva_id = ${reserva.reservaId} and antigo.id <> ${vinculoId}::uuid and a.tipo <> 'voucher'
      order by a.url_hash, a.criado_em desc
    ) x
    order by x.criado_em desc
    limit ${MAXIMO_FORA_DA_LISTA}
    on conflict do nothing`);
  await tx.execute(sql`
    update reservas_operadora set arquivos_incompletos = true
    where id = ${vinculoId}::uuid and exists (
      select 1 from reservas_operadora antigo
      where antigo.operadora = ${operadora} and antigo.reserva_id = ${reserva.reservaId} and antigo.id <> ${vinculoId}::uuid and antigo.arquivos_incompletos)`);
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

/** A linha passou a mostrar outra coisa depois que a tela foi carregada. */
export const SERVICO_MUDOU = "Este serviço mudou na operadora. Atualize a página e confira de novo.";
export const SERVICO_REMOVIDO = "Este serviço saiu da reserva na operadora: não dá para associar um item a ele.";

/**
 * Troca o item de um serviço (ou "Sem item" com `null`), com auditoria. `marcaVista`: a marca da linha como a tela a
 * mostrava (`marcaDaLinha`: descrição, datas, localizador, status). Conferida sob a trava da linha: se uma consulta
 * mudou qualquer um desses dados (ou tirou o serviço da reserva), a associação é recusada em vez de ir para um serviço
 * que a pessoa não viu. Serviço removido não recebe item novo (o que ele tinha pode ser tirado).
 */
export async function associarNa(
  tx: Transacao,
  u: UsuarioAtual,
  servicoId: string,
  itemId: string | null,
  marcaVista?: string,
): Promise<{ ok: true } | FalhaVinculo> {
  if (!UUID.test(servicoId)) return SERVICO_NAO_ENCONTRADO;
  const [s] = await tx
    .select({
      id: reservasOperadoraServicos.id,
      itemId: reservasOperadoraServicos.itemId,
      categoria: reservasOperadoraServicos.categoria,
      descricao: reservasOperadoraServicos.descricao,
      inicio: reservasOperadoraServicos.inicio,
      fim: reservasOperadoraServicos.fim,
      localizador: reservasOperadoraServicos.localizador,
      status: reservasOperadoraServicos.status,
      moeda: reservasOperadoraServicos.moeda,
      valorNet: reservasOperadoraServicos.valorNet,
      valorVenda: reservasOperadoraServicos.valorVenda,
      comissao: reservasOperadoraServicos.comissao,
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
  if (marcaVista !== undefined && marcaVista !== marcaDaLinha(s)) return { ok: false, erro: SERVICO_MUDOU };
  if (itemId !== null && s.status === STATUS_REMOVIDO) return { ok: false, erro: SERVICO_REMOVIDO };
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

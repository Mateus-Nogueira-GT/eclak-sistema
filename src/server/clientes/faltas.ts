import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { faltasComNomes, faltasParaFaturar, textoDasFaltas, type FaltasParaFaturar, type PessoaParaFaturar } from "@/domain/clientes";
import { formatarCodigoViagem } from "@/domain/viagens";
import { db, type Transacao } from "@/server/db/client";
import { clientes, pessoas, viagemPassageiros, viagens } from "@/server/db/schema";

type Leitor = Transacao | typeof db;

const colunas = {
  nome: pessoas.nome,
  cpf: pessoas.cpf,
  passaporte: pessoas.passaporte,
  validadePassaporte: pessoas.validadePassaporte,
};

/**
 * Faltas de cada viagem: titular não removido do cliente da viagem e passageiros não removidos (ordem da pessoa).
 * Com `travar`, lê as pessoas `for share of pessoas` (transação da fatura, depois de `travarViagem`); nunca trava
 * clientes nem viagens. Toda viagem encontrada tem entrada no mapa, com ou sem faltas.
 */
export async function faltasDasViagens(
  leitor: Leitor,
  viagemIds: string[],
  opcoes: { travar?: boolean } = {},
): Promise<Map<string, FaltasParaFaturar>> {
  const mapa = new Map<string, FaltasParaFaturar>();
  if (viagemIds.length === 0) return mapa;
  const vs = await leitor.select({ id: viagens.id, clienteId: viagens.clienteId }).from(viagens).where(inArray(viagens.id, viagemIds));
  if (vs.length === 0) return mapa;

  const titularesQ = leitor
    .select({ clienteId: pessoas.clienteId, ...colunas })
    .from(pessoas)
    .where(and(inArray(pessoas.clienteId, [...new Set(vs.map((v) => v.clienteId))]), eq(pessoas.titular, true), isNull(pessoas.removidoEm)))
    .orderBy(asc(pessoas.clienteId), asc(pessoas.ordem));
  const titulares = opcoes.travar ? await titularesQ.for("share") : await titularesQ;

  const paxQ = leitor
    .select({ viagemId: viagemPassageiros.viagemId, ...colunas })
    .from(viagemPassageiros)
    .innerJoin(pessoas, eq(pessoas.id, viagemPassageiros.pessoaId))
    .where(and(inArray(viagemPassageiros.viagemId, vs.map((v) => v.id)), isNull(pessoas.removidoEm)))
    .orderBy(asc(pessoas.clienteId), asc(pessoas.ordem));
  const pax = opcoes.travar ? await paxQ.for("share", { of: pessoas }) : await paxQ;

  for (const v of vs) {
    const titular: PessoaParaFaturar | null = titulares.find((t) => t.clienteId === v.clienteId) ?? null;
    mapa.set(v.id, faltasParaFaturar(titular, pax.filter((p) => p.viagemId === v.id)));
  }
  return mapa;
}

export type ViagemComFaltas = {
  viagemId: string;
  /** Código da viagem (ECL-NNNN-SS). */
  viagem: string;
  faltas: FaltasParaFaturar;
  /** `textoDasFaltas` (contagem). */
  texto: string;
  /** `faltasComNomes` (nomes). */
  comNomes: string;
};

/** Viagens `vendida`, não excluídas e não conciliadas do cliente, com faltas (texto e nomes já montados). */
export async function viagensComFaltas(leitor: Leitor, clienteId: string): Promise<ViagemComFaltas[]> {
  const vs = await leitor
    .select({ id: viagens.id, seq: viagens.seq, codigoCliente: clientes.codigo })
    .from(viagens)
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(and(eq(viagens.clienteId, clienteId), eq(viagens.status, "vendida"), isNull(viagens.excluidoEm), isNull(viagens.conciliadaEm)))
    .orderBy(asc(viagens.seq));
  const faltas = await faltasDasViagens(leitor, vs.map((v) => v.id));
  return vs.flatMap((v) => {
    const f = faltas.get(v.id);
    const texto = f ? textoDasFaltas(f) : null;
    const comNomes = f ? faltasComNomes(f) : null;
    // texto e comNomes só são null sem faltas: a viagem fica de fora.
    if (!f || texto === null || comNomes === null) return [];
    return [{ viagemId: v.id, viagem: formatarCodigoViagem(v.codigoCliente, v.seq), faltas: f, texto, comNomes }];
  });
}

import "server-only";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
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
 * Toda viagem encontrada tem entrada no mapa, com ou sem faltas.
 *
 * Com `travar` (transação da fatura, depois de `travarViagem`): primeiro trava `for share` todas as pessoas dos
 * clientes e todas as passageiras das viagens (removidas inclusive), e só depois lê o titular e os passageiros.
 * Ler já travando, em duas consultas ou numa só, não basta em READ COMMITTED: um `salvarCliente` concorrente que
 * troca o titular (tira `titular` da antiga, põe na nova) faz a consulta que esperou a trava rechecar a linha antiga
 * (não é mais titular) sem enxergar a nova no seu retrato, e a leitura acusaria "Falta o CPF do titular" sem faltar.
 * Travando antes, a espera acontece numa consulta própria e as leituras seguintes, com retrato novo, veem o
 * `salvarCliente` inteiro (ou nada dele: ele espera a fatura no `for update` das pessoas). Nunca trava clientes nem
 * viagens. Ordem: viagem → fatura → pessoas → contador.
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
  const clienteIds = [...new Set(vs.map((v) => v.clienteId))];
  const vIds = vs.map((v) => v.id);

  if (opcoes.travar) {
    const passageiras = leitor.select({ id: viagemPassageiros.pessoaId }).from(viagemPassageiros).where(inArray(viagemPassageiros.viagemId, vIds));
    await leitor
      .select({ id: pessoas.id })
      .from(pessoas)
      .where(or(inArray(pessoas.clienteId, clienteIds), inArray(pessoas.id, passageiras)))
      // A mesma ordem do `for update` de `salvarCliente` (cliente, depois `ordem`): ordens diferentes nas duas
      // transações podem dar deadlock.
      .orderBy(asc(pessoas.clienteId), asc(pessoas.ordem), asc(pessoas.id))
      .for("share");
  }

  const titulares = await leitor
    .select({ clienteId: pessoas.clienteId, ...colunas })
    .from(pessoas)
    .where(and(inArray(pessoas.clienteId, clienteIds), eq(pessoas.titular, true), isNull(pessoas.removidoEm)))
    .orderBy(asc(pessoas.clienteId), asc(pessoas.ordem));

  const pax = await leitor
    .select({ viagemId: viagemPassageiros.viagemId, ...colunas })
    .from(viagemPassageiros)
    .innerJoin(pessoas, eq(pessoas.id, viagemPassageiros.pessoaId))
    .where(and(inArray(viagemPassageiros.viagemId, vIds), isNull(pessoas.removidoEm)))
    .orderBy(asc(pessoas.clienteId), asc(pessoas.ordem));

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

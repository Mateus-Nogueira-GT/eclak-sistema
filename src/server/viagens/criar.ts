import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { formatarCodigoCliente, hojeEmCuiaba, nomeDoGrupo } from "@/domain/clientes";
import { FILIAL_UNICA, type Filial } from "@/domain/perfis";
import { formatarCodigoViagem } from "@/domain/viagens";
import { MSG_PASSAGEIRO_ALHEIO, type viagemClienteNovoSchema } from "@/domain/viagens-entrada";
import { registrarAuditoria } from "@/server/auditoria";
import { agregado } from "@/server/clientes/agregado";
import type { Transacao } from "@/server/db/client";
import { clientes, pessoas, viagemPassageiros, viagens } from "@/server/db/schema";

export type CamposViagem = {
  destino: string;
  inicio: string;
  fim: string;
  observacoes: string | null;
  internacional?: boolean;
};

export type ViagemClienteNovoValidada = z.output<typeof viagemClienteNovoSchema>;

export type TelefoneEmUso = { id: string; codigo: string; grupo: string; titular: string; preCadastro: boolean };

/** Chave fixa do advisory lock que serializa a checagem de telefone repetido entre transações. */
const LOCK_TELEFONE = 727_002;

type ViagemLinha = typeof viagens.$inferSelect;

/** Viagem auditada: sem id e datas de controle, com os ids dos passageiros. */
export function agregadoViagem(v: ViagemLinha, passageiros: string[]) {
  const omitidos = new Set(["id", "criadoEm", "atualizadoEm"]);
  return { ...Object.fromEntries(Object.entries(v).filter(([k]) => !omitidos.has(k))), passageiros };
}

/** Passageiros ativos deste cliente; algum fora disso → falha. */
export async function conferirPassageiros(
  tx: Transacao,
  clienteId: string,
  ids: string[],
): Promise<{ ok: false; erro: string } | null> {
  const achadas = await tx
    .select({ id: pessoas.id })
    .from(pessoas)
    .where(and(inArray(pessoas.id, ids), eq(pessoas.clienteId, clienteId), isNull(pessoas.removidoEm)));
  return achadas.length === ids.length ? null : { ok: false, erro: MSG_PASSAGEIRO_ALHEIO };
}

/** Trava o cliente (for update), seq = proxima_viagem, insere viagem e passageiros, audita `viagens`. */
export async function criarViagemNa(
  tx: Transacao,
  usuarioId: string,
  clienteId: string,
  campos: CamposViagem,
  passageiros: string[],
): Promise<{ id: string; codigo: string } | { ok: false; erro: string }> {
  // A trava na linha do cliente serializa o sequencial das viagens dele.
  const [cli] = await tx
    .select()
    .from(clientes)
    .where(and(eq(clientes.id, clienteId), isNull(clientes.excluidoEm)))
    .for("update");
  if (!cli) return { ok: false, erro: "Cliente não encontrado" };
  const alheio = await conferirPassageiros(tx, cli.id, passageiros);
  if (alheio) return alheio;
  const seq = cli.proximaViagem;
  await tx.update(clientes).set({ proximaViagem: seq + 1 }).where(eq(clientes.id, cli.id));
  const agora = new Date();
  const [v] = await tx
    .insert(viagens)
    .values({ ...campos, clienteId: cli.id, seq, filial: FILIAL_UNICA, consultorId: usuarioId, criadoEm: agora, atualizadoEm: agora })
    .returning();
  await tx.insert(viagemPassageiros).values(passageiros.map((pessoaId) => ({ viagemId: v.id, pessoaId })));
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "viagens",
    registroId: v.id,
    acao: "criar",
    depois: agregadoViagem(v, passageiros),
  });
  return { id: v.id, codigo: formatarCodigoViagem(cli.codigo, seq) };
}

/** Clientes não excluídos com o mesmo telefone (mesmo DDD e mesmos 8 últimos dígitos). */
export async function clientesComTelefone(tx: Transacao, telefone: string): Promise<TelefoneEmUso[]> {
  const d = telefone.replace(/\D/g, "");
  if (d.length < 10) return [];
  const linhas = await tx
    .select({
      id: clientes.id,
      codigo: clientes.codigo,
      grupo: clientes.grupo,
      preCadastro: clientes.preCadastro,
      titular: pessoas.nome,
    })
    .from(clientes)
    .leftJoin(pessoas, and(eq(pessoas.clienteId, clientes.id), eq(pessoas.titular, true), isNull(pessoas.removidoEm)))
    .where(
      and(
        isNull(clientes.excluidoEm),
        sql`left(${clientes.telefone}, 2) = ${d.slice(0, 2)}`,
        sql`right(${clientes.telefone}, 8) = ${d.slice(-8)}`,
      ),
    )
    .orderBy(clientes.codigo);
  return linhas.map((l) => ({
    id: l.id,
    codigo: formatarCodigoCliente(l.codigo),
    grupo: l.grupo,
    titular: l.titular ?? l.grupo,
    preCadastro: l.preCadastro,
  }));
}

/** Dados já validados pelo schema. Cliente em pré-cadastro + pessoas + viagem, tudo na transação. */
export async function criarViagemComClienteNovoNa(
  tx: Transacao,
  usuario: { id: string; filial: Filial },
  dados: Omit<ViagemClienteNovoValidada, "cliente"> & { cliente: Omit<ViagemClienteNovoValidada["cliente"], "filial"> & { filial?: Filial } },
): Promise<
  | { viagemId: string; codigo: string; clienteId: string; codigoCliente: string }
  | { ok: false; erro: "Já existe cliente com este telefone"; telefoneEmUso: TelefoneEmUso[] }
> {
  const { cliente, mesmoAssim, ...campos } = dados;
  // Serializa os envios do atalho: o segundo vê o cliente do primeiro e é recusado.
  await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_TELEFONE})`);
  if (!mesmoAssim) {
    const emUso = await clientesComTelefone(tx, cliente.telefone);
    if (emUso.length > 0) return { ok: false, erro: "Já existe cliente com este telefone", telefoneEmUso: emUso } as const;
  }

  const agora = new Date();
  const [linha] = await tx
    .insert(clientes)
    .values({
      tipo: "individual",
      grupo: nomeDoGrupo("individual", cliente.nome),
      filial: FILIAL_UNICA,
      telefone: cliente.telefone.replace(/\D/g, ""),
      clienteDesde: hojeEmCuiaba(),
      preCadastro: true,
      criadoEm: agora,
      atualizadoEm: agora,
    })
    .returning();
  const nomes = [cliente.nome, ...cliente.acompanhantes.map((a) => a.nome)];
  const gravadas = await tx
    .insert(pessoas)
    .values(nomes.map((nome, ordem) => ({ clienteId: linha.id, nome, ordem, titular: ordem === 0, atualizadoEm: agora })))
    .returning();
  gravadas.sort((a, b) => a.ordem - b.ordem);
  await registrarAuditoria(tx, {
    usuarioId: usuario.id,
    tabela: "clientes",
    registroId: linha.id,
    acao: "criar",
    depois: agregado(linha, gravadas),
  });

  const v = await criarViagemNa(tx, usuario.id, linha.id, campos, gravadas.map((p) => p.id));
  if ("erro" in v) throw new Error(v.erro);
  return { viagemId: v.id, codigo: v.codigo, clienteId: linha.id, codigoCliente: formatarCodigoCliente(linha.codigo) };
}

import "server-only";
import { and, asc, desc, eq, gte, inArray, isNull, ne, notExists, sql } from "drizzle-orm";
import {
  alertasDoCliente,
  type ViagemAlerta,
  formatarCodigoCliente,
  formatarCpf,
  formatarTelefone,
  hojeEmCuiaba,
  type AlertaCliente,
  type TipoCliente,
} from "@/domain/clientes";
import type { Filial } from "@/domain/perfis";
import { formatarCodigoViagem } from "@/domain/viagens";
import { ehUuid } from "@/server/acesso";
import { exigirPerfil } from "@/server/auth";
import { viagensComFaltas } from "@/server/clientes/faltas";
import { db } from "@/server/db/client";
import { auditoria, clientes, parcelasReceber, pessoas, vendas, viagemPassageiros, viagens } from "@/server/db/schema";

export type PessoaFicha = {
  id: string;
  nome: string;
  titular: boolean;
  parentesco: string | null;
  nascimento: string | null;
  cpf: string | null;
  passaporte: string | null;
  validadePassaporte: string | null;
};

export type ClienteFicha = {
  id: string;
  codigo: string;
  grupo: string;
  tipo: TipoCliente;
  filial: Filial;
  telefone: string;
  email: string | null;
  prefQuarto: string | null;
  prefAlimentacao: string | null;
  prefAssento: string | null;
  observacoes: string | null;
  clienteDesde: string;
  /** ISO em milissegundos; devolvido em `salvarCliente` para controle de concorrência. */
  atualizadoEm: string;
  pessoas: PessoaFicha[];
  alertas: AlertaCliente[];
  excluidoEm: string | null;
  /** Tipo e filial ainda no padrão do atalho "Cliente novo": ninguém revisou o cadastro. */
  preCadastro: boolean;
  /** Viagens vendidas não conciliadas com dados para faturar faltando (a mesma leitura de `salvarCliente`). */
  faltasPorViagem: { viagemId: string; viagem: string; texto: string; comNomes: string }[];
  /** Pessoas ativas que não são passageiras de uma viagem vendida do cliente que ainda não terminou. */
  foraDaViagem: { pessoa: string; viagem: string }[];
};

export type ClienteLista = {
  id: string;
  codigo: string;
  grupo: string;
  tipo: TipoCliente;
  filial: Filial;
  titular: string;
  acompanhantes: number;
  telefone: string;
  email: string | null;
  alertas: AlertaCliente[];
  preCadastro: boolean;
};

/** Escapa curingas do LIKE para a busca ser literal. */
const literal = (t: string) => t.replace(/[\\%_]/g, "\\$&");

const AVISOS_DOCUMENTOS: AlertaCliente["tipo"][] = ["sem_passaporte", "passaporte_vencido", "passaporte_volta"];

/** Viagens `aprovado`/`vendida` que ainda não terminaram, por cliente, para o aviso de passaporte × volta. */
async function viagensParaAlerta(ids: string[], hoje: string): Promise<Map<string, ViagemAlerta[]>> {
  const mapa = new Map<string, ViagemAlerta[]>();
  if (ids.length === 0) return mapa;
  const vs = await db
    .select({ id: viagens.id, clienteId: viagens.clienteId, destino: viagens.destino, fim: viagens.fim, internacional: viagens.internacional })
    .from(viagens)
    .where(and(inArray(viagens.clienteId, ids), inArray(viagens.status, ["aprovado", "vendida"]), gte(viagens.fim, hoje), isNull(viagens.excluidoEm)));
  if (vs.length === 0) return mapa;
  const pax = await db
    .select({ viagemId: viagemPassageiros.viagemId, pessoaId: viagemPassageiros.pessoaId })
    .from(viagemPassageiros)
    .where(inArray(viagemPassageiros.viagemId, vs.map((v) => v.id)));
  for (const v of vs) {
    const lista = mapa.get(v.clienteId) ?? [];
    lista.push({
      destino: v.destino,
      fim: v.fim,
      internacional: v.internacional,
      passageiros: pax.filter((p) => p.viagemId === v.id).map((p) => p.pessoaId),
    });
    mapa.set(v.clienteId, lista);
  }
  return mapa;
}

async function pessoasDe(ids: string[]) {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(pessoas)
    .where(and(inArray(pessoas.clienteId, ids), isNull(pessoas.removidoEm)))
    .orderBy(asc(pessoas.clienteId), asc(pessoas.ordem));
}

/** `ECL-0002`, `ecl2`, `ECL 2`: busca pelo código do cliente. */
const CODIGO = /^\s*ECL-?\s*(\d{1,6})\s*$/i;

/**
 * Clientes não excluídos, por grupo. Busca pelo código (`ECL-0002`); ou sem acento e sem caixa em grupo,
 * nome das pessoas e e-mail, e por dígitos em CPF e telefone (com 3 dígitos ou mais). Pessoas removidas
 * não contam. Exige login.
 */
export async function listarClientes(
  filtro: { busca?: string; tipo?: TipoCliente; aviso?: "documentos" | "aniversario" | "pre_cadastro" } = {},
): Promise<ClienteLista[]> {
  await exigirPerfil();
  const condicoes = [isNull(clientes.excluidoEm)];
  const busca = filtro.busca?.trim();
  const codigo = busca ? CODIGO.exec(busca) : null;
  if (codigo) {
    condicoes.push(eq(clientes.codigo, Number(codigo[1])));
  } else if (busca) {
    const padrao = `%${literal(busca)}%`;
    const digitos = busca.replace(/\D/g, "");
    const partes = [
      sql`extensions.unaccent(${clientes.grupo}) ilike extensions.unaccent(${padrao})`,
      sql`extensions.unaccent(coalesce(${clientes.email}, '')) ilike extensions.unaccent(${padrao})`,
      sql`exists (select 1 from ${pessoas} p where p.cliente_id = ${clientes.id} and p.removido_em is null and extensions.unaccent(p.nome) ilike extensions.unaccent(${padrao}))`,
    ];
    if (digitos.length >= 3) {
      const d = `%${digitos}%`;
      partes.push(sql`${clientes.telefone} like ${d}`);
      partes.push(sql`exists (select 1 from ${pessoas} p where p.cliente_id = ${clientes.id} and p.removido_em is null and p.cpf like ${d})`);
    }
    condicoes.push(sql`(${sql.join(partes, sql` or `)})`);
  }
  if (filtro.tipo) condicoes.push(eq(clientes.tipo, filtro.tipo));
  if (filtro.aviso === "pre_cadastro") condicoes.push(eq(clientes.preCadastro, true));

  const linhas = await db
    .select()
    .from(clientes)
    .where(and(...condicoes))
    .orderBy(asc(clientes.grupo), asc(clientes.codigo));
  const todas = await pessoasDe(linhas.map((c) => c.id));
  const hoje = hojeEmCuiaba();
  const futuras = await viagensParaAlerta(linhas.map((c) => c.id), hoje);

  const lista: ClienteLista[] = [];
  for (const c of linhas) {
    const doCliente = todas.filter((p) => p.clienteId === c.id);
    const alertas = alertasDoCliente({ tipo: c.tipo, pessoas: doCliente }, hoje, futuras.get(c.id));
    if (filtro.aviso === "documentos" && !alertas.some((a) => AVISOS_DOCUMENTOS.includes(a.tipo))) continue;
    if (filtro.aviso === "aniversario" && !alertas.some((a) => a.tipo === "aniversario")) continue;
    lista.push({
      id: c.id,
      codigo: formatarCodigoCliente(c.codigo),
      grupo: c.grupo,
      tipo: c.tipo,
      filial: c.filial,
      titular: doCliente.find((p) => p.titular)?.nome ?? "",
      acompanhantes: doCliente.filter((p) => !p.titular).length,
      telefone: formatarTelefone(c.telefone),
      email: c.email,
      alertas,
      preCadastro: c.preCadastro,
    });
  }
  return lista;
}

/**
 * Nomes de pessoas do cliente pelo id, inclusive as que saíram do cadastro (os passageiros propostos numa
 * negociação). Ids de outro cliente ou inválidos ficam de fora. Exige login (só nomes, como a ficha da viagem).
 */
export async function nomesDePessoasDoCliente(clienteId: string, ids: string[]): Promise<{ id: string; nome: string }[]> {
  await exigirPerfil();
  const validos = [...new Set(ids.filter(ehUuid))];
  if (!ehUuid(clienteId) || validos.length === 0) return [];
  return db
    .select({ id: pessoas.id, nome: pessoas.nome })
    .from(pessoas)
    .where(and(eq(pessoas.clienteId, clienteId), inArray(pessoas.id, validos)))
    .orderBy(asc(pessoas.ordem), asc(pessoas.nome));
}

/** Inclui excluídos (com `excluidoEm` preenchido). Exige login. */
export async function obterCliente(id: string): Promise<ClienteFicha | null> {
  await exigirPerfil();
  if (!ehUuid(id)) return null;
  const [c] = await db.select().from(clientes).where(eq(clientes.id, id)).limit(1);
  if (!c) return null;
  const ps = await pessoasDe([c.id]);
  const hoje = hojeEmCuiaba();
  return {
    id: c.id,
    codigo: formatarCodigoCliente(c.codigo),
    grupo: c.grupo,
    tipo: c.tipo,
    filial: c.filial,
    telefone: formatarTelefone(c.telefone),
    email: c.email,
    prefQuarto: c.prefQuarto,
    prefAlimentacao: c.prefAlimentacao,
    prefAssento: c.prefAssento,
    observacoes: c.observacoes,
    clienteDesde: c.clienteDesde,
    atualizadoEm: c.atualizadoEm.toISOString(),
    pessoas: ps.map((p) => ({
      id: p.id,
      nome: p.nome,
      titular: p.titular,
      parentesco: p.parentesco,
      nascimento: p.nascimento,
      cpf: p.cpf ? formatarCpf(p.cpf) : null,
      passaporte: p.passaporte,
      validadePassaporte: p.validadePassaporte,
    })),
    alertas: alertasDoCliente({ tipo: c.tipo, pessoas: ps }, hoje, (await viagensParaAlerta([c.id], hoje)).get(c.id)),
    excluidoEm: c.excluidoEm ? c.excluidoEm.toISOString() : null,
    preCadastro: c.preCadastro,
    faltasPorViagem: (await viagensComFaltas(db, c.id)).map(({ viagemId, viagem, texto, comNomes }) => ({ viagemId, viagem, texto, comNomes })),
    foraDaViagem: await foraDaViagem(c.id, c.codigo, ps, hoje),
  };
}

/**
 * Uma linha por pessoa ativa e viagem `vendida` (não excluída, `fim >= hoje`) em que ela não é passageira
 * e que é pessoa nova: não estava no cadastro na hora da venda (último retrato da auditoria em `vendida_em`).
 * Sem `vendida_em` ou sem retrato até a venda, a viagem não lista ninguém. Fora também a viagem conciliada e a venda
 * em cartão direto, em que a negociação é sempre recusada.
 */
async function foraDaViagem(
  clienteId: string,
  codigoCliente: number,
  ativas: { id: string; nome: string }[],
  hoje: string,
): Promise<{ pessoa: string; viagem: string }[]> {
  const vs = await db
    .select({ id: viagens.id, seq: viagens.seq, vendidaEm: viagens.vendidaEm })
    .from(viagens)
    .where(
      and(
        eq(viagens.clienteId, clienteId),
        eq(viagens.status, "vendida"),
        gte(viagens.fim, hoje),
        isNull(viagens.excluidoEm),
        // A negociação é recusada (R1) em viagem conciliada e (R2) em venda no cartão do fornecedor: não sugerir.
        isNull(viagens.conciliadaEm),
        // Mesma regra de `vendaCartaoDireto`: parcela `cartao_fornecedor` não cancelada.
        notExists(
          db
            .select({ um: sql`1` })
            .from(vendas)
            .innerJoin(parcelasReceber, eq(parcelasReceber.vendaId, vendas.id))
            .where(and(eq(vendas.viagemId, viagens.id), eq(parcelasReceber.meio, "cartao_fornecedor"), ne(parcelasReceber.status, "cancelada"))),
        ),
      ),
    )
    .orderBy(asc(viagens.inicio), asc(viagens.seq));
  if (vs.length === 0) return [];
  const pax = await db
    .select({ viagemId: viagemPassageiros.viagemId, pessoaId: viagemPassageiros.pessoaId })
    .from(viagemPassageiros)
    .where(inArray(viagemPassageiros.viagemId, vs.map((v) => v.id)));
  const linhas: { pessoa: string; viagem: string }[] = [];
  for (const v of vs) {
    if (!v.vendidaEm) continue;
    const [retrato] = await db
      .select({ depois: auditoria.depois })
      .from(auditoria)
      .where(and(eq(auditoria.tabela, "clientes"), eq(auditoria.registroId, clienteId), sql`${auditoria.em} <= (select ${viagens.vendidaEm} from ${viagens} where ${viagens.id} = ${v.id})`))
      .orderBy(desc(auditoria.em), desc(auditoria.id))
      .limit(1);
    const listadas = (retrato?.depois as { pessoas?: { id?: string }[] } | null | undefined)?.pessoas;
    if (!Array.isArray(listadas)) continue;
    const naVenda = new Set(listadas.map((p) => p.id));
    const naViagem = new Set(pax.filter((p) => p.viagemId === v.id).map((p) => p.pessoaId));
    const viagem = formatarCodigoViagem(codigoCliente, v.seq);
    for (const p of ativas) if (!naViagem.has(p.id) && !naVenda.has(p.id)) linhas.push({ pessoa: p.nome, viagem });
  }
  return linhas;
}

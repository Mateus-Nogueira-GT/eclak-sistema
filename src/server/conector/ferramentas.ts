import "server-only";
import { and, asc, count, desc, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";
import { hojeEmCuiaba } from "@/domain/clientes";
import {
  LIMITES_PESQUISA,
  PERFIS_CONECTOR,
  decimalDeCentavos,
  lerCodigoViagem,
  mascararNomesEmails,
  passageirosParaPesquisa,
  prepararTexto,
  pesquisaSchema,
} from "@/domain/conector";
import { protegerTexto } from "@/domain/ia-privacidade";
import { ROTULOS_STATUS_ORCAMENTO, formatarCodigoViagem, type StatusOrcamento } from "@/domain/viagens";
import { registrarAuditoria } from "@/server/auditoria";
import { comUsuarioValidado, type UsuarioAtual } from "@/server/auth";
import { db } from "@/server/db/client";
import {
  clientes,
  cotacoes,
  fornecedores,
  itensViagem,
  pesquisasHoteis,
  pessoas,
  viagemPassageiros,
  viagens,
} from "@/server/db/schema";
import { conhecidosDoSistema } from "@/server/ia/alcance";

// Ferramentas do Conector do Claude (spec 2026-12-18-conector-claude-pesquisa-hoteis §6.4, R-C6 a R-C10, Q18).
// Alcance mais restrito que a tela: viagem não excluída; o consultor só as dele; Diretor e Operacional, todas. Fora do
// alcance e inexistente dão a mesma resposta. Sai só o que a pesquisa de hotéis precisa: nunca nome, documento,
// telefone, nascimento, observações, preço de venda, câmbio, comissão ou margem. Todo texto livre passa pela máscara
// (a do chat mais nomes e e-mails do cliente da viagem).

export const MSG_FORMATO = "Use o código da viagem, como ECL-0147-01.";
export const MSG_NAO_ENCONTRADA = "Viagem não encontrada";

export type SituacaoBusca = "em_edicao" | "devolvido" | "todas";

export type ViagemResumo = { codigo: string; destino: string; inicio: string; fim: string; situacao: StatusOrcamento };

export type ViagemParaPesquisa = ViagemResumo & {
  adultos: number;
  idadesCriancas: number[];
  passageirosSemNascimento: number;
  preferencias: { quarto: string | null; alimentacao: string | null };
  itens: {
    tipo: string;
    servico: string;
    cidade: string | null;
    checkin: string | null;
    checkout: string | null;
    diarias: number | null;
    cotacoes: { fornecedor: string | null; moeda: string; valor: string; escolhida: boolean }[];
  }[];
  pesquisas: { criadaEm: string; operadora: string; hoteis: string[] }[];
};

type Falha = { ok: false; erro: string };

/** Até quantas viagens a busca devolve e quantas pesquisas anteriores a leitura lista (as mais novas). */
const MAX_VIAGENS = 20;
const MAX_PESQUISAS_LIDAS = 20;

const SITUACOES_SALVAR: readonly StatusOrcamento[] = ["em_edicao", "devolvido"];

function perfilDoConector(u: UsuarioAtual): boolean {
  return (PERFIS_CONECTOR as readonly string[]).includes(u.perfil);
}

/** Viagens que a pessoa alcança pelo conector (R-C6). */
function alcance(u: UsuarioAtual): SQL | undefined {
  return and(isNull(viagens.excluidoEm), u.perfil === "consultor" ? eq(viagens.consultorId, u.id) : undefined);
}

type Mascara = (t: string) => string;
type MascaraOpcional = (t: string | null) => string | null;

type Privados = { nomes: string[]; emails: string[]; telefones: string[] };

/**
 * Nomes e contatos de cada cliente: o grupo, o nome de cada pessoa do cadastro (inclusive as removidas, que continuam
 * sendo dado pessoal), o nome de quem viaja nas viagens dele vindo de outro cadastro, o e-mail e o telefone.
 */
async function privadosDosClientes(clienteIds: string[]): Promise<Map<string, Privados>> {
  const ids = [...new Set(clienteIds)];
  const porCliente = new Map<string, Privados>();
  if (ids.length === 0) return porCliente;
  const cs = await db
    .select({ id: clientes.id, grupo: clientes.grupo, email: clientes.email, telefone: clientes.telefone })
    .from(clientes)
    .where(inArray(clientes.id, ids));
  for (const c of cs) {
    porCliente.set(c.id, { nomes: [c.grupo], emails: c.email ? [c.email] : [], telefones: c.telefone ? [c.telefone] : [] });
  }
  const ps = await db
    .select({ clienteId: pessoas.clienteId, nome: pessoas.nome })
    .from(pessoas)
    .where(inArray(pessoas.clienteId, ids));
  for (const p of ps) porCliente.get(p.clienteId)?.nomes.push(p.nome);
  // Passageiro que viaja numa viagem do cliente mas está no cadastro de outro: o nome dele também é da viagem.
  const viajantes = await db
    .select({ clienteId: viagens.clienteId, nome: pessoas.nome })
    .from(viagemPassageiros)
    .innerJoin(viagens, eq(viagens.id, viagemPassageiros.viagemId))
    .innerJoin(pessoas, eq(pessoas.id, viagemPassageiros.pessoaId))
    .where(and(inArray(viagens.clienteId, ids), ne(pessoas.clienteId, viagens.clienteId)));
  for (const v of viajantes) porCliente.get(v.clienteId)?.nomes.push(v.nome);
  return porCliente;
}

/**
 * Máscara de uma viagem: a do chat (`protegerTexto`, com os nascimentos e documentos conhecidos e o telefone do
 * cliente) e, depois, os e-mails e os nomes do cliente da viagem (`mascararNomesEmails`).
 */
function mascaraDaViagem(
  conhecidos: { nascimentos: string[]; documentos: string[] },
  privados: Privados | undefined,
): { texto: Mascara; opcional: MascaraOpcional } {
  const p = privados ?? { nomes: [], emails: [], telefones: [] };
  const sistema = { nascimentos: conhecidos.nascimentos, documentos: [...conhecidos.documentos, ...p.telefones] };
  // Prepara uma vez, antes das duas camadas: um CPF em dígitos de largura total ou um passaporte com caractere
  // invisível no meio não pode escapar do `protegerTexto` e depois sair limpo.
  const texto = (t: string) => mascararNomesEmails(protegerTexto(prepararTexto(t), sistema), p.nomes, p.emails);
  return { texto, opcional: (t) => (t === null ? null : texto(t)) };
}

/** Máscaras por cliente (nascimentos e documentos conhecidos lidos uma vez por chamada). */
async function mascaras(u: UsuarioAtual, clienteIds: string[]) {
  const conhecidos = await comUsuarioValidado(u, () => conhecidosDoSistema());
  const privados = await privadosDosClientes(clienteIds);
  return (clienteId: string) => mascaraDaViagem(conhecidos, privados.get(clienteId));
}

const colunasResumo = {
  id: viagens.id,
  clienteId: viagens.clienteId,
  clienteCodigo: clientes.codigo,
  seq: viagens.seq,
  destino: viagens.destino,
  inicio: viagens.inicio,
  fim: viagens.fim,
  status: viagens.status,
} as const;

type LinhaViagem = { id: string; clienteId: string; clienteCodigo: number; seq: number; destino: string; inicio: string; fim: string; status: StatusOrcamento };

function resumo(v: LinhaViagem, m: Mascara): ViagemResumo {
  return {
    codigo: formatarCodigoViagem(v.clienteCodigo, v.seq),
    destino: m(v.destino),
    inicio: v.inicio,
    fim: v.fim,
    situacao: v.status,
  };
}

/**
 * A viagem do código, dentro do alcance. Código sem a sequência (`ECL-0147`) vale quando a pessoa alcança uma viagem só
 * daquele cliente; com mais de uma, pede o código completo (listando só as que ela alcança).
 */
async function resolverViagem(u: UsuarioAtual, codigo: string): Promise<{ ok: true; viagem: LinhaViagem } | Falha> {
  const c = lerCodigoViagem(codigo);
  if (!c) return { ok: false, erro: MSG_FORMATO };
  if (!perfilDoConector(u)) return { ok: false, erro: MSG_NAO_ENCONTRADA };
  const linhas = await db
    .select(colunasResumo)
    .from(viagens)
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(and(alcance(u), eq(clientes.codigo, c.cliente), c.seq === null ? undefined : eq(viagens.seq, c.seq)))
    .orderBy(asc(viagens.seq))
    .limit(MAX_VIAGENS + 1);
  if (linhas.length === 0) return { ok: false, erro: MSG_NAO_ENCONTRADA };
  if (linhas.length > 1) {
    const codigos = linhas.slice(0, MAX_VIAGENS).map((v) => formatarCodigoViagem(v.clienteCodigo, v.seq));
    return { ok: false, erro: `Há mais de uma viagem com esse código (${codigos.join(", ")}). Use o código completo.` };
  }
  return { ok: true, viagem: linhas[0] };
}

/**
 * Até 20 viagens no alcance, pelo início. Com `codigo` (que já chega no formato certo), as daquele cliente ou aquela
 * viagem, em qualquer situação; sem ele, pela `situacao` (padrão: em edição e devolvida).
 */
export async function buscarViagensConector(
  u: UsuarioAtual,
  e: { codigo?: string; situacao?: SituacaoBusca },
): Promise<{ viagens: ViagemResumo[] }> {
  if (!perfilDoConector(u)) return { viagens: [] };
  let filtro: SQL | undefined;
  if (e.codigo !== undefined) {
    const c = lerCodigoViagem(e.codigo);
    if (!c) return { viagens: [] };
    filtro = and(eq(clientes.codigo, c.cliente), c.seq === null ? undefined : eq(viagens.seq, c.seq));
  } else if (e.situacao !== "todas") {
    filtro = e.situacao ? eq(viagens.status, e.situacao) : inArray(viagens.status, ["em_edicao", "devolvido"]);
  }
  const linhas = await db
    .select(colunasResumo)
    .from(viagens)
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(and(alcance(u), filtro))
    .orderBy(asc(viagens.inicio), asc(clientes.codigo), asc(viagens.seq))
    .limit(MAX_VIAGENS);
  if (linhas.length === 0) return { viagens: [] };
  // Cada viagem com os nomes do próprio cliente.
  const mascaraDe = await mascaras(u, linhas.map((v) => v.clienteId));
  return { viagens: linhas.map((v) => resumo(v, mascaraDe(v.clienteId).texto)) };
}

export async function lerViagemConector(
  u: UsuarioAtual,
  codigo: string,
): Promise<{ ok: true; viagem: ViagemParaPesquisa } | Falha> {
  const r = await resolverViagem(u, codigo);
  if (!r.ok) return r;
  const v = r.viagem;

  const [prefs] = await db
    .select({ quarto: clientes.prefQuarto, alimentacao: clientes.prefAlimentacao })
    .from(viagens)
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(eq(viagens.id, v.id));
  const nascimentos = await db
    .select({ nascimento: pessoas.nascimento })
    .from(viagemPassageiros)
    .innerJoin(pessoas, eq(pessoas.id, viagemPassageiros.pessoaId))
    .where(and(eq(viagemPassageiros.viagemId, v.id), isNull(pessoas.removidoEm)))
    .orderBy(asc(pessoas.ordem));
  const itens = await db
    .select({
      id: itensViagem.id,
      tipo: itensViagem.tipo,
      servico: itensViagem.servico,
      cidade: itensViagem.cidade,
      checkin: itensViagem.checkin,
      checkout: itensViagem.checkout,
      diarias: itensViagem.diarias,
    })
    .from(itensViagem)
    // A taxa automática é do sistema (não foi lançada nem cotada com fornecedor): fica de fora.
    .where(and(eq(itensViagem.viagemId, v.id), isNull(itensViagem.excluidoEm), eq(itensViagem.automatico, false)))
    .orderBy(asc(itensViagem.ordem));
  const cots =
    itens.length === 0
      ? []
      : await db
          .select({
            itemId: cotacoes.itemId,
            fornecedor: fornecedores.nome,
            moeda: cotacoes.moeda,
            valorOriginal: cotacoes.valorOriginal,
            escolhida: cotacoes.escolhida,
          })
          .from(cotacoes)
          .leftJoin(fornecedores, eq(fornecedores.id, cotacoes.fornecedorId))
          .where(and(inArray(cotacoes.itemId, itens.map((i) => i.id)), isNull(cotacoes.excluidoEm)))
          .orderBy(asc(cotacoes.criadoEm), asc(cotacoes.id));
  const pesquisas = await db
    .select({ criadaEm: pesquisasHoteis.criadaEm, operadora: pesquisasHoteis.operadora, fichas: pesquisasHoteis.fichas })
    .from(pesquisasHoteis)
    .where(and(eq(pesquisasHoteis.viagemId, v.id), isNull(pesquisasHoteis.excluidaEm)))
    .orderBy(desc(pesquisasHoteis.criadaEm), desc(pesquisasHoteis.id))
    .limit(MAX_PESQUISAS_LIDAS);

  const m = (await mascaras(u, [v.clienteId]))(v.clienteId);
  const passageiros = passageirosParaPesquisa(
    nascimentos.map((p) => p.nascimento),
    v.inicio,
  );
  return {
    ok: true,
    viagem: {
      ...resumo(v, m.texto),
      adultos: passageiros.adultos,
      idadesCriancas: passageiros.idadesCriancas,
      passageirosSemNascimento: passageiros.semNascimento,
      preferencias: { quarto: m.opcional(prefs?.quarto ?? null), alimentacao: m.opcional(prefs?.alimentacao ?? null) },
      itens: itens.map((i) => ({
        tipo: i.tipo,
        servico: m.texto(i.servico),
        cidade: m.opcional(i.cidade),
        checkin: i.checkin,
        checkout: i.checkout,
        diarias: i.diarias,
        cotacoes: cots
          .filter((c) => c.itemId === i.id)
          .map((c) => ({
            fornecedor: m.opcional(c.fornecedor),
            moeda: c.moeda,
            valor: decimalDeCentavos(c.valorOriginal),
            escolhida: c.escolhida,
          })),
      })),
      pesquisas: pesquisas.map((p) => ({
        criadaEm: p.criadaEm.toISOString(),
        operadora: m.texto(p.operadora),
        hoteis: nomesDosHoteis(p.fichas).map(m.texto),
      })),
    },
  };
}

/** Nomes das fichas gravadas (o JSON foi validado na gravação; aqui só lê o que for texto). */
function nomesDosHoteis(fichas: unknown): string[] {
  if (!Array.isArray(fichas)) return [];
  return fichas.flatMap((f) =>
    typeof f === "object" && f !== null && typeof (f as { nome?: unknown }).nome === "string"
      ? [(f as { nome: string }).nome]
      : [],
  );
}

/**
 * Grava uma pesquisa nova (nunca substitui as anteriores). Ordem das recusas: código, alcance, situação, conteúdo e
 * limite do dia (criações, inclusive as já apagadas). A situação e o limite são reconferidos com a viagem travada, na mesma transação da auditoria.
 */
export async function salvarPesquisaHoteis(
  u: UsuarioAtual,
  entrada: unknown,
): Promise<{ ok: true; codigo: string; caminho: string } | Falha> {
  const codigo =
    typeof entrada === "object" && entrada !== null ? (entrada as { codigo?: unknown }).codigo : undefined;
  if (typeof codigo !== "string") return { ok: false, erro: MSG_FORMATO };
  const r = await resolverViagem(u, codigo);
  if (!r.ok) return r;
  const v = r.viagem;
  if (!SITUACOES_SALVAR.includes(v.status)) return { ok: false, erro: msgSituacao(v.status) };
  // O zod descarta as chaves fora da pesquisa (inclusive `codigo`): grava só o que foi validado.
  const p = pesquisaSchema.safeParse(entrada);
  if (!p.success) return { ok: false, erro: p.error.issues.map((i) => i.message).join("; ") };

  return db.transaction(async (tx) => {
    const [atual] = await tx
      .select({ status: viagens.status, excluidoEm: viagens.excluidoEm })
      .from(viagens)
      .where(eq(viagens.id, v.id))
      .for("update");
    if (!atual || atual.excluidoEm) return { ok: false as const, erro: MSG_NAO_ENCONTRADA };
    if (!SITUACOES_SALVAR.includes(atual.status)) return { ok: false as const, erro: msgSituacao(atual.status) };
    // O limite (R-C10) é de criações: as apagadas hoje também contam, senão apagar e salvar de novo o contornaria.
    const [{ hoje }] = await tx
      .select({ hoje: count() })
      .from(pesquisasHoteis)
      .where(
        and(
          eq(pesquisasHoteis.viagemId, v.id),
          sql`(${pesquisasHoteis.criadaEm} at time zone 'America/Cuiaba')::date = ${hojeEmCuiaba()}::date`,
        ),
      );
    if (hoje >= LIMITES_PESQUISA.porViagemPorDia) {
      return {
        ok: false as const,
        erro: `Esta viagem já tem ${LIMITES_PESQUISA.porViagemPorDia} pesquisas salvas hoje, o limite por dia. Tente amanhã.`,
      };
    }
    const [nova] = await tx
      .insert(pesquisasHoteis)
      .values({
        viagemId: v.id,
        operadora: p.data.operadora,
        dataCotacao: p.data.data_cotacao ?? null,
        resumo: p.data.resumo,
        fichas: p.data.fichas,
        criadaPor: u.id,
      })
      .returning({ id: pesquisasHoteis.id });
    await registrarAuditoria(tx, {
      usuarioId: u.id,
      tabela: "pesquisas_hoteis",
      registroId: nova.id,
      acao: "criar",
      depois: { viagemId: v.id, operadora: p.data.operadora, fichas: p.data.fichas.length },
    });
    return {
      ok: true as const,
      codigo: formatarCodigoViagem(v.clienteCodigo, v.seq),
      caminho: `/viagens/${v.id}#pesquisas-hoteis`,
    };
  });
}

function msgSituacao(status: StatusOrcamento): string {
  return `A pesquisa só pode ser salva com a viagem em edição ou devolvida. Esta viagem está: ${ROTULOS_STATUS_ORCAMENTO[status]}.`;
}

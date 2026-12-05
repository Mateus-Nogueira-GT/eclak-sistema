import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { rotuloForma, type ResultadoVersao } from "@/domain/aprovacoes";
import { REGRAS_INICIAIS } from "@/domain/regras";
import { db } from "@/server/db/client";
import { auditoria, cotacoes, fornecedores, itensViagem, usuarios, versoesPrecificacao, viagens } from "@/server/db/schema";
import { salvarCliente, type ClienteEntrada } from "@/server/actions/clientes";
import { salvarRegras } from "@/server/actions/regras";
import { aprovarComAjuste, enviarParaAprovacao } from "@/server/actions/aprovacoes";
import {
  alterarOrcamento,
  criarOrcamento,
  criarViagemComClienteNovo,
  escolherCotacao,
  removerCotacao,
  removerItem,
  salvarCotacao,
  salvarItem,
  type ItemEntrada,
} from "@/server/actions/viagens";
import { obterCliente } from "@/server/queries/clientes";
import { regrasVigentes } from "@/server/queries/regras";
import {
  cadastroDaViagem,
  consultoresDasViagens,
  listarOrcamentos,
  obterPrecificacao,
  obterProposta,
  type CamadaEstrategica,
  type FichaPrecificacao,
} from "@/server/queries/viagens";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { fornecedorPadrao } from "../helpers/venda";

const souza: ClienteEntrada = {
  tipo: "familia",
  filial: "RS",
  telefone: "(66) 9 9123-4567",
  titular: { nome: "Marcos Souza" },
  acompanhantes: [{ nome: "Júlia Souza", parentesco: "Esposa" }],
};

const AGUARDANDO = "Orçamento aguardando aprovação. Peça ao Diretor para devolver antes de alterar.";
const AUTOMATICA = "A taxa de roteiro é automática";

/** JSON com bigint como string. */
const json = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v));

/** Todas as chaves de um objeto, em qualquer nível. */
function chaves(x: unknown, acc = new Set<string>()): Set<string> {
  if (Array.isArray(x)) x.forEach((v) => chaves(v, acc));
  else if (x !== null && typeof x === "object") {
    for (const [k, v] of Object.entries(x)) {
      acc.add(k);
      chaves(v, acc);
    }
  }
  return acc;
}

async function cenario(perfil: "consultor" | "diretor" = "consultor", cliente: ClienteEntrada = souza) {
  const u = await criarUsuarioTeste(perfil);
  const c = await comSessao(u.id, () => salvarCliente(cliente));
  if (!c.ok) throw new Error(c.erro);
  const ficha = (await comSessao(u.id, () => obterCliente(c.id)))!;
  return { u, clienteId: c.id, pessoas: ficha.pessoas.map((p) => p.id) };
}

async function novoOrcamento(uid: string, clienteId: string, pessoas: string[], extra: Record<string, unknown> = {}) {
  const r = await comSessao(uid, () =>
    criarOrcamento({ clienteId, destino: "Itália", inicio: "2027-08-14", fim: "2027-09-01", passageiros: pessoas, ...extra }),
  );
  if (!r.ok) throw new Error(r.erro);
  return r;
}

async function item(uid: string, viagemId: string, dados: Partial<ItemEntrada> = {}, itemId?: string) {
  const r = await comSessao(uid, () => salvarItem(viagemId, { tipo: "Passeio", servico: "Passeio", ...dados }, itemId));
  if (!r.ok) throw new Error(r.erro);
  return r.id;
}

async function cotacao(uid: string, itemId: string, dados: Record<string, unknown> = {}, cotacaoId?: string) {
  const fornecedorId = dados.fornecedorId === undefined ? await fornecedorPadrao(uid) : dados.fornecedorId;
  const r = await comSessao(uid, () => salvarCotacao(itemId, { moeda: "BRL", valor: "1.000,00", ...dados, fornecedorId } as never, cotacaoId));
  if (!r.ok) throw new Error(r.erro);
  return r.id;
}

const ativosDa = (viagemId: string) =>
  db
    .select()
    .from(itensViagem)
    .where(and(eq(itensViagem.viagemId, viagemId), isNull(itensViagem.excluidoEm)));

describe("orçamentos", () => {
  beforeEach(limparBanco);

  it("dois orçamentos do mesmo cliente: ECL-0001-01 e ECL-0001-02; filial do cliente, consultor atual, auditoria", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const a = await novoOrcamento(u.id, clienteId, pessoas);
    const b = await novoOrcamento(u.id, clienteId, [pessoas[0]]);
    expect([a.codigo, b.codigo]).toEqual(["ECL-0001-01", "ECL-0001-02"]);
    const [v] = await db.select().from(viagens).where(eq(viagens.id, a.id));
    expect(v).toMatchObject({ seq: 1, filial: "RS", consultorId: u.id, status: "em_edicao", destino: "Itália" });
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, a.id));
    expect(aud.map((x) => [x.acao, x.tabela])).toEqual([["criar", "viagens"]]);
    expect((aud[0].depois as { passageiros: string[] }).passageiros).toHaveLength(2);
  });

  it("criação concorrente não repete o sequencial", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const rs = await Promise.all(
      Array.from({ length: 5 }, () =>
        comSessao(u.id, () =>
          criarOrcamento({ clienteId, destino: "Itália", inicio: "2027-08-14", fim: "2027-09-01", passageiros: pessoas }),
        ),
      ),
    );
    const codigos = rs.map((r) => (r.ok ? r.codigo : r.erro)).sort();
    expect(codigos).toEqual(["ECL-0001-01", "ECL-0001-02", "ECL-0001-03", "ECL-0001-04", "ECL-0001-05"]);
  });

  it("validação: destino, datas, passageiros; passageiro de outro cliente ou removido recusado", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const outro = await comSessao(u.id, () => salvarCliente({ ...souza, titular: { nome: "Ana Lima" }, acompanhantes: [] }));
    if (!outro.ok) throw new Error(outro.erro);
    const alheia = (await comSessao(u.id, () => obterCliente(outro.id)))!.pessoas[0].id;
    const base = { clienteId, destino: "Itália", inicio: "2027-08-14", fim: "2027-09-01", passageiros: pessoas };
    const c = (x: Record<string, unknown>) => comSessao(u.id, () => criarOrcamento({ ...base, ...x } as typeof base));
    expect(await c({ destino: "  " })).toMatchObject({ ok: false, erro: "Informe o destino", campos: { destino: "Informe o destino" } });
    expect(await c({ inicio: "2027-02-30" })).toMatchObject({ ok: false, erro: "Data inválida", campos: { inicio: "Data inválida" } });
    expect(await c({ fim: "2027-08-13" })).toMatchObject({
      ok: false,
      erro: "A volta não pode ser antes da ida",
      campos: { fim: "A volta não pode ser antes da ida" },
    });
    expect(await c({ passageiros: [] })).toMatchObject({ ok: false, erro: "Escolha ao menos um passageiro" });
    expect(await c({ passageiros: [pessoas[0], alheia] })).toEqual({ ok: false, erro: "Passageiro não pertence a este cliente" });
    expect(await c({ passageiros: ["nao-e-uuid"] })).toMatchObject({ ok: false, erro: "Passageiro não pertence a este cliente" });
    expect(await c({ clienteId: "00000000-0000-0000-0000-000000000000" })).toEqual({ ok: false, erro: "Cliente não encontrado" });
    // pessoa removida do cliente
    const ficha = (await comSessao(u.id, () => obterCliente(clienteId)))!;
    const r = await comSessao(u.id, () =>
      salvarCliente({ ...souza, titular: { ...souza.titular, id: pessoas[0] }, acompanhantes: [] }, clienteId, ficha.atualizadoEm),
    );
    expect(r.ok).toBe(true);
    expect(await c({ passageiros: [pessoas[1]] })).toEqual({ ok: false, erro: "Passageiro não pertence a este cliente" });
    expect(await db.select().from(viagens)).toHaveLength(0);
  });

  it("sem sessão: actions devolvem 'Sem permissão' e queries recusam", async () => {
    const { clienteId, pessoas } = await cenario();
    const semPermissao = { ok: false, erro: "Sem permissão" };
    const id = "00000000-0000-0000-0000-000000000000";
    expect(await criarOrcamento({ clienteId, destino: "X", inicio: "2027-01-01", fim: "2027-01-02", passageiros: pessoas })).toEqual(semPermissao);
    expect(await alterarOrcamento(id, { destino: "X", inicio: "2027-01-01", fim: "2027-01-02", passageiros: pessoas }, "x")).toEqual(semPermissao);
    expect(await salvarItem(id, { tipo: "Passeio", servico: "X" })).toEqual(semPermissao);
    expect(await removerItem(id)).toEqual(semPermissao);
    expect(await salvarCotacao(id, { moeda: "BRL", valor: "1,00" })).toEqual(semPermissao);
    expect(await removerCotacao(id)).toEqual(semPermissao);
    expect(await escolherCotacao(id)).toEqual(semPermissao);
    await expect(listarOrcamentos()).rejects.toThrow("Sem permissão");
    await expect(obterPrecificacao(id)).rejects.toThrow("Sem permissão");
  });

  it("alterarOrcamento: concorrência com atualizadoEm, passageiros trocados, auditoria antes/depois", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const f = (await comSessao(u.id, () => obterPrecificacao(id)))!;
    const dados = { destino: "Itália e Suíça", inicio: "2027-08-14", fim: "2027-09-02", passageiros: [pessoas[0]] };
    expect(await comSessao(u.id, () => alterarOrcamento(id, dados, f.atualizadoEm))).toEqual({ ok: true, id });
    const msg = "Este orçamento foi alterado por outra pessoa. Recarregue a página.";
    expect(await comSessao(u.id, () => alterarOrcamento(id, dados, f.atualizadoEm))).toEqual({ ok: false, erro: msg, conflito: true });
    expect(await comSessao(u.id, () => alterarOrcamento(id, dados, "não é data"))).toEqual({ ok: false, erro: msg, conflito: true });
    const g = (await comSessao(u.id, () => obterPrecificacao(id)))!;
    expect(g).toMatchObject({ destino: "Itália e Suíça", fim: "2027-09-02", dias: 20, noites: 19 });
    expect(g.passageiros.map((p) => p.nome)).toEqual(["Marcos Souza"]);
    expect(await comSessao(u.id, () => alterarOrcamento("00000000-0000-0000-0000-000000000000", dados, g.atualizadoEm))).toEqual({
      ok: false,
      erro: "Orçamento não encontrado",
    });
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, id)).orderBy(auditoria.id);
    expect(aud.map((a) => a.acao)).toEqual(["criar", "alterar"]);
    expect((aud[1].antes as { destino: string }).destino).toBe("Itália");
    expect((aud[1].depois as { destino: string }).destino).toBe("Itália e Suíça");
  });
});

describe("itens e cotações", () => {
  beforeEach(limparBanco);

  it("cotação em EUR usa o câmbio dos Parâmetros; mudar o câmbio depois não altera a antiga (Review Focus 2)", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const d = await criarUsuarioTeste("diretor");
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const i = await item(u.id, id, { tipo: "Hotelaria", servico: "Palazzo Barocci", cidade: "Roma", diarias: 3 });
    // o cliente não consegue mandar câmbio
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "EUR", valor: "1.000,00", cambio: "1.0000" } as never))).toMatchObject({
      ok: false,
    });
    const c1 = await cotacao(u.id, i, { moeda: "EUR", valor: "1.000,00" });
    const [a] = await db.select().from(cotacoes).where(eq(cotacoes.id, c1));
    expect(a).toMatchObject({
      moeda: "EUR",
      valorOriginal: 100000n,
      cambioComercial: "5.8930",
      cambioAplicado: "6.1582",
      cambioData: "2026-11-06",
      valorBrl: 615820n,
      escolhida: true,
    });

    const vig = await comSessao(d.id, () => regrasVigentes());
    const r = await comSessao(d.id, () =>
      salvarRegras({ ...vig.valores, cambio: { ...vig.valores.cambio, EUR: { comercial: "6.0000", data: "2026-11-20" } } }),
    );
    expect(r.ok).toBe(true);
    const c2 = await cotacao(u.id, i, { moeda: "EUR", valor: "1.000,00" });
    const [velha] = await db.select().from(cotacoes).where(eq(cotacoes.id, c1));
    const [nova] = await db.select().from(cotacoes).where(eq(cotacoes.id, c2));
    expect(velha).toMatchObject({ cambioAplicado: "6.1582", valorBrl: 615820n });
    expect(nova).toMatchObject({ cambioComercial: "6.0000", cambioAplicado: "6.2700", cambioData: "2026-11-20", valorBrl: 627000n, escolhida: false });
    // editar a comissão da antiga mantém o câmbio gravado
    await cotacao(u.id, i, { moeda: "EUR", valor: "1.000,00", comissao: "4" }, c1);
    const [editada] = await db.select().from(cotacoes).where(eq(cotacoes.id, c1));
    expect(editada).toMatchObject({ cambioAplicado: "6.1582", valorBrl: 615820n, comissaoPct: "4.000" });
    // editar sem informar a moeda é recusado e nada muda (não vira reais)
    const fornPadrao = await fornecedorPadrao(u.id);
    const semMoeda = await comSessao(u.id, () => salvarCotacao(i, { valor: "2.000,00", fornecedorId: fornPadrao } as never, c1));
    expect(semMoeda).toMatchObject({ ok: false, erro: "Escolha a moeda", campos: { moeda: "Escolha a moeda" } });
    const [intacta] = await db.select().from(cotacoes).where(eq(cotacoes.id, c1));
    expect(intacta).toEqual(editada);
    // BRL grava câmbio nulo
    const c3 = await cotacao(u.id, i, { valor: "R$ 2.500,50" });
    const [brl] = await db.select().from(cotacoes).where(eq(cotacoes.id, c3));
    expect(brl).toMatchObject({ moeda: "BRL", valorOriginal: 250050n, valorBrl: 250050n, cambioComercial: null, cambioAplicado: null, cambioData: null });
  });

  it("fornecedor obrigatório e cadastrado; cotação antiga sem fornecedor ainda pode ser escolhida e removida", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const i = await item(u.id, id);
    const MSG = "Escolha um fornecedor cadastrado";
    const recusa = { ok: false, erro: MSG, campos: { fornecedorId: MSG } };
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "1,00" } as never))).toEqual(recusa);
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "1,00", fornecedorId: null } as never))).toEqual(recusa);
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "1,00", fornecedorId: "" }))).toEqual(recusa);
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "1,00", fornecedorId: "x" }))).toEqual(recusa);
    expect(await db.select().from(cotacoes).where(eq(cotacoes.itemId, i))).toHaveLength(0);

    // fornecedor excluído do cadastro: não encontrado
    const f = await fornecedorPadrao(u.id);
    await db.update(fornecedores).set({ excluidoEm: new Date() }).where(eq(fornecedores.id, f));
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "1,00", fornecedorId: f }))).toEqual({
      ok: false,
      erro: "Fornecedor não encontrado",
    });
    expect(await db.select().from(cotacoes).where(eq(cotacoes.itemId, i))).toHaveLength(0);
  });

  it("antes da venda, editar a cotação mantendo o fornecedor excluído do cadastro continua recusado", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const i = await item(u.id, id);
    const f = await fornecedorPadrao(u.id);
    const c = await cotacao(u.id, i, { valor: "100,00", fornecedorId: f });
    await db.update(fornecedores).set({ excluidoEm: new Date() }).where(eq(fornecedores.id, f));
    const [antes] = await db.select().from(cotacoes).where(eq(cotacoes.id, c));
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "90,00", fornecedorId: f }, c))).toEqual({
      ok: false,
      erro: "Fornecedor não encontrado",
    });
    expect((await db.select().from(cotacoes).where(eq(cotacoes.id, c)))[0]).toEqual(antes);
  });

  it("cotação antiga sem fornecedor (legado): editar exige fornecedor; escolher e remover seguem valendo", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const i = await item(u.id, id);
    const a = await cotacao(u.id, i, { valor: "100,00" });
    const b = await cotacao(u.id, i, { valor: "120,00" });
    await db.update(cotacoes).set({ fornecedorId: null }).where(eq(cotacoes.itemId, i));
    const MSG = "Escolha um fornecedor cadastrado";
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "90,00" } as never, a))).toEqual({
      ok: false,
      erro: MSG,
      campos: { fornecedorId: MSG },
    });
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "90,00", fornecedorId: null } as never, a))).toMatchObject({ ok: false, erro: MSG });
    const [intacta] = await db.select().from(cotacoes).where(eq(cotacoes.id, a));
    expect(intacta).toMatchObject({ valorOriginal: 10000n, fornecedorId: null });
    expect(await comSessao(u.id, () => escolherCotacao(b))).toEqual({ ok: true });
    expect(await comSessao(u.id, () => removerCotacao(b))).toEqual({ ok: true });
    // escolhendo o fornecedor, a edição passa
    const fornPadrao = await fornecedorPadrao(u.id);
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "90,00", fornecedorId: fornPadrao }, a))).toEqual({ ok: true, id: a });
  });

  it("validação de item e cotação", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    expect(await comSessao(u.id, () => salvarItem(id, { tipo: "Passeio", servico: " " }))).toMatchObject({
      ok: false,
      erro: "Informe o serviço",
      campos: { servico: "Informe o serviço" },
    });
    expect(await comSessao(u.id, () => salvarItem(id, { tipo: "Taxa", servico: "Taxa" }))).toMatchObject({ ok: false, erro: "Tipo inválido" });
    expect(await comSessao(u.id, () => salvarItem("00000000-0000-0000-0000-000000000000", { tipo: "Passeio", servico: "X" }))).toEqual({
      ok: false,
      erro: "Orçamento não encontrado",
    });
    const i = await item(u.id, id);
    const fornecedorId = await fornecedorPadrao(u.id);
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "", fornecedorId }))).toMatchObject({ ok: false, erro: "Informe o valor" });
    for (const valor of ["abc", "-5,00", "1,234"]) {
      expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor, fornecedorId }))).toMatchObject({ ok: false, erro: "Valor inválido" });
    }
    expect(await comSessao(u.id, () => salvarCotacao("00000000-0000-0000-0000-000000000000", { moeda: "BRL", valor: "1,00", fornecedorId }))).toEqual({
      ok: false,
      erro: "Item não encontrado",
    });
    expect(await comSessao(u.id, () => removerItem("00000000-0000-0000-0000-000000000000"))).toEqual({ ok: false, erro: "Item não encontrado" });
  });

  it("primeira cotação é a escolhida; escolher outra troca; remover a escolhida promove a mais antiga restante", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const i = await item(u.id, id);
    const a = await cotacao(u.id, i, { valor: "100,00" });
    const b = await cotacao(u.id, i, { valor: "120,00" });
    const c = await cotacao(u.id, i, { valor: "130,00" });
    const escolhidas = async () =>
      (await db.select().from(cotacoes).where(and(eq(cotacoes.itemId, i), eq(cotacoes.escolhida, true), isNull(cotacoes.excluidoEm)))).map(
        (x) => x.id,
      );
    expect(await escolhidas()).toEqual([a]);
    expect(await comSessao(u.id, () => escolherCotacao(b))).toEqual({ ok: true });
    expect(await escolhidas()).toEqual([b]);
    expect(await comSessao(u.id, () => removerCotacao(b))).toEqual({ ok: true });
    expect(await escolhidas()).toEqual([a]);
    expect(await comSessao(u.id, () => removerCotacao(b))).toEqual({ ok: false, erro: "Cotação não encontrada" });
    expect(c).toBeTruthy();
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, b)).orderBy(auditoria.id);
    expect(aud.map((x) => x.acao)).toEqual(["criar", "alterar", "excluir"]);
  });

  it("taxa de roteiro aparece com o 6º item (sem contar aéreo) e some ao remover; não pode ser editada", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const ids: string[] = [];
    for (let n = 1; n <= 5; n++) ids.push(await item(u.id, id, { servico: `Passeio ${n}` }));
    await item(u.id, id, { tipo: "Aéreo", servico: "GRU-FCO" });
    const taxa = async () => (await ativosDa(id)).filter((x) => x.tipo === "Taxa");
    expect(await taxa()).toEqual([]);
    ids.push(await item(u.id, id, { servico: "Passeio 6" }));
    const [t] = await taxa();
    expect(t).toMatchObject({ automatico: true, servico: "Taxa de roteiro" });
    const ct = await db.select().from(cotacoes).where(eq(cotacoes.itemId, t.id));
    expect(ct.map((x) => [x.moeda, x.valorBrl, x.escolhida])).toEqual([["BRL", 25000n, true]]);
    expect(ct[0].fornecedorId).toBeNull(); // a taxa automática nasce sem fornecedor
    // continua uma só ao salvar mais
    await item(u.id, id, { servico: "Passeio 7" });
    expect(await taxa()).toHaveLength(1);
    expect(await comSessao(u.id, () => salvarItem(id, { tipo: "Outro", servico: "Mudar" }, t.id))).toEqual({ ok: false, erro: AUTOMATICA });
    expect(await comSessao(u.id, () => removerItem(t.id))).toEqual({ ok: false, erro: AUTOMATICA });
    const fornPadrao = await fornecedorPadrao(u.id);
    expect(await comSessao(u.id, () => salvarCotacao(t.id, { moeda: "BRL", valor: "1,00", fornecedorId: fornPadrao }))).toEqual({ ok: false, erro: AUTOMATICA });
    expect(await comSessao(u.id, () => removerCotacao(ct[0].id))).toEqual({ ok: false, erro: AUTOMATICA });
    // remove dois: fica com 5 → a taxa sai (exclusão lógica)
    expect(await comSessao(u.id, () => removerItem(ids[0]))).toEqual({ ok: true });
    expect(await taxa()).toHaveLength(1);
    expect(await comSessao(u.id, () => removerItem(ids[1]))).toEqual({ ok: true });
    expect(await taxa()).toEqual([]);
    const [apagada] = await db.select().from(itensViagem).where(eq(itensViagem.id, t.id));
    expect(apagada.excluidoEm).toBeInstanceOf(Date);
    const audTaxa = await db.select().from(auditoria).where(eq(auditoria.registroId, t.id)).orderBy(auditoria.id);
    expect(audTaxa.map((x) => x.acao)).toEqual(["criar", "excluir"]);
  });

  it("aprovado/devolvido: alterar item volta para em_edicao mantendo a versão aprovada; aguardando recusa", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const i = await item(u.id, id);
    const c = await cotacao(u.id, i);
    const vig = await comSessao(u.id, () => regrasVigentes());
    const [ver] = await db
      .insert(versoesPrecificacao)
      .values({
        viagemId: id,
        numero: 1,
        status: "aprovada",
        snapshot: {},
        preco: 100000n,
        forma: {},
        dias: 19,
        regrasVersaoId: vig.versaoId,
        rateio: "por_dia",
        resultado: {},
        enviadoPor: u.id,
      })
      .returning();
    await db.update(viagens).set({ status: "aprovado", versaoAprovadaId: ver.id }).where(eq(viagens.id, id));
    const [antes] = await db.select().from(viagens).where(eq(viagens.id, id));
    await item(u.id, id, { servico: "Passeio alterado" }, i);
    const [depois] = await db.select().from(viagens).where(eq(viagens.id, id));
    expect(depois).toMatchObject({ status: "em_edicao", versaoAprovadaId: ver.id });
    expect(depois.atualizadoEm.getTime()).toBeGreaterThan(antes.atualizadoEm.getTime());

    await db.update(viagens).set({ status: "devolvido" }).where(eq(viagens.id, id));
    await cotacao(u.id, i, { valor: "900,00" });
    expect((await db.select().from(viagens).where(eq(viagens.id, id)))[0].status).toBe("em_edicao");

    await db.update(viagens).set({ status: "aguardando_aprovacao" }).where(eq(viagens.id, id));
    const recusa = { ok: false, erro: AGUARDANDO };
    expect(await comSessao(u.id, () => salvarItem(id, { tipo: "Passeio", servico: "Novo" }))).toEqual(recusa);
    expect(await comSessao(u.id, () => salvarItem(id, { tipo: "Passeio", servico: "Novo" }, i))).toEqual(recusa);
    expect(await comSessao(u.id, () => removerItem(i))).toEqual(recusa);
    const fornPadrao = await fornecedorPadrao(u.id);
    expect(await comSessao(u.id, () => salvarCotacao(i, { moeda: "BRL", valor: "1,00", fornecedorId: fornPadrao }))).toEqual(recusa);
    expect(await comSessao(u.id, () => removerCotacao(c))).toEqual(recusa);
    expect(await comSessao(u.id, () => escolherCotacao(c))).toEqual(recusa);
    const f = (await comSessao(u.id, () => obterPrecificacao(id)))!;
    expect(
      await comSessao(u.id, () => alterarOrcamento(id, { destino: "X", inicio: "2027-08-14", fim: "2027-09-01", passageiros: pessoas }, f.atualizadoEm)),
    ).toEqual(recusa);
    expect(await ativosDa(id)).toHaveLength(1);
  });
});

describe("precificação", () => {
  beforeEach(limparBanco);

  it("consultor não recebe nenhum campo estratégico; fin_operacional recebe (Review Focus 3)", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const f = await criarUsuarioTeste("fin_operacional");
    const op = await criarUsuarioTeste("operacional");
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const hotel = await item(u.id, id, { tipo: "Hotelaria", servico: "Palazzo Barocci", cidade: "Roma", diarias: 3 });
    await cotacao(u.id, hotel, { valor: "3.106,00", comissao: "4", descontoAVista: "4" });
    await cotacao(u.id, hotel, { valor: "3.300,00" });
    const passeio = await item(u.id, id, { servico: "Coliseu" });
    await item(u.id, id, { servico: "Sem cotação ainda" });
    const aereo = await item(u.id, id, { tipo: "Aéreo", servico: "GRU-FCO" });
    await cotacao(u.id, aereo, { valor: "8.000,00", comissao: "6", tarifaFixa: "120,00" });
    await cotacao(u.id, passeio, { valor: "500,00" });

    for (const quem of [u.id, op.id]) {
      const ficha = (await comSessao(quem, () => obterPrecificacao(id)))!;
      const k = chaves(ficha);
      for (const proibida of ["estrategico", "precificacao", "custo", "margem", "custoLiquido", "venda", "compensacao", "margemExtra"]) {
        expect(k.has(proibida), proibida).toBe(false);
      }
      const s = json(ficha);
      expect(s).not.toContain('"margem');
      expect(s).not.toContain('"custoLiquido"');
      expect(s).not.toContain('"custo');
      for (const proibida of ["porForma", "precoPorForma", "somaVendas", "compensacao"]) expect(k.has(proibida), proibida).toBe(false);
      expect(ficha.referencia).toMatchObject({ forma: "Crédito 2x a 6x (referência)" });
      expect(BigInt(ficha.referencia!.precoCliente)).toBeGreaterThan(0n);
      // operacional: valor do fornecedor, comissão e desconto aparecem
      expect(ficha.itens.find((x) => x.id === hotel)!.cotacoes.map((c) => [c.valorBrl, c.comissaoPct, c.descontoAVistaPct, c.escolhida])).toEqual([
        [310600n, "4.000", "4.000", true],
        [330000n, "0.000", null, false],
      ]);
      expect(ficha.itensSemCotacao.map((x) => x.servico)).toEqual(["Sem cotação ainda"]);
      expect(ficha.aereo).toHaveLength(1);
      expect(ficha.aereo[0].cotacoes[0]).toMatchObject({ valorBrl: 800000n, comissaoPct: "6.000", tarifaFixa: 12000n });
      expect(ficha.itens.some((x) => x.tipo === "Aéreo")).toBe(false);
      expect(ficha).toMatchObject({ codigo: "ECL-0001-01", cliente: "Família Souza", dias: 19, noites: 18, status: "em_edicao" });
    }

    const ficha = (await comSessao(f.id, () => obterPrecificacao(id)))!;
    const e = ficha.estrategico as CamadaEstrategica;
    expect(e).toBeDefined();
    // pior custo do hotel: 3.300,00 (0%) > 2.981,76; passeio 500,00
    expect(e.precificacao.custo).toBe(330000n + 50000n);
    expect(e.custoEscolhidas).toBe(298176n + 50000n);
    expect(e.margemExtra).toBe(330000n - 298176n);
    expect(e.precificacao.itens.map((x) => x.id).sort()).toEqual([hotel, passeio].sort());
    expect(e.precificacao.porForma).toHaveLength(5);
    expect(json(ficha)).toContain('"custoLiquido"');
    expect(ficha.referencia!.precoCliente).toBe(e.precificacao.porForma[2].precoCliente.toString());
  });

  it("sugestão de custo de referência: média de outras viagens com mesmo tipo, serviço e cidade (sem acento/caixa)", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const valores = ["1.000,00", "1.100,00", "1.300,01"];
    for (const v of valores) {
      const { id } = await novoOrcamento(u.id, clienteId, pessoas);
      const i = await item(u.id, id, { tipo: "Hotelaria", servico: "Hotel Lungarno", cidade: "Florença" });
      await cotacao(u.id, i, { valor: v });
    }
    // não conta: outra cidade, outro tipo, item removido
    const { id: x } = await novoOrcamento(u.id, clienteId, pessoas);
    await cotacao(u.id, await item(u.id, x, { tipo: "Hotelaria", servico: "Hotel Lungarno", cidade: "Roma" }), { valor: "9.000,00" });
    await cotacao(u.id, await item(u.id, x, { tipo: "Passeio", servico: "Hotel Lungarno", cidade: "Florença" }), { valor: "9.000,00" });
    const removido = await item(u.id, x, { tipo: "Hotelaria", servico: "Hotel Lungarno", cidade: "Florença" });
    await cotacao(u.id, removido, { valor: "9.000,00" });
    await comSessao(u.id, () => removerItem(removido));

    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const i = await item(u.id, id, { tipo: "Hotelaria", servico: "hotel lungarno", cidade: "FLORENCA" });
    await cotacao(u.id, i, { valor: "5.000,00" }); // a própria viagem não conta
    const outro = await item(u.id, id, { tipo: "Hotelaria", servico: "Hotel Novo", cidade: "Florença" });
    const ficha = (await comSessao(u.id, () => obterPrecificacao(id)))!;
    expect(ficha.itens.find((z) => z.id === i)!.sugestao).toEqual({ quantidade: 3, media: 113334n });
    expect(ficha.itens.find((z) => z.id === outro)!.sugestao).toBeNull();
  });

  it("listarOrcamentos: busca, status; preço e margem só para a camada estratégica", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const d = await criarUsuarioTeste("diretor");
    const a = await novoOrcamento(u.id, clienteId, pessoas, { destino: "Itália" });
    const b = await novoOrcamento(u.id, clienteId, [pessoas[0]], { destino: "Portugal" });
    await cotacao(u.id, await item(u.id, a.id, { servico: "Coliseu" }), { valor: "500,00" });
    await db.update(viagens).set({ status: "devolvido" }).where(eq(viagens.id, b.id));

    const l = (uid: string, f?: Parameters<typeof listarOrcamentos>[0]) => comSessao(uid, () => listarOrcamentos(f));
    const todos = await l(u.id);
    expect(todos.map((x) => x.codigo)).toEqual(["ECL-0001-02", "ECL-0001-01"]);
    expect(todos[1]).toMatchObject({
      cliente: "Família Souza",
      destino: "Itália",
      inicio: "2027-08-14",
      fim: "2027-09-01",
      passageiros: ["Marcos Souza", "Júlia Souza"],
      consultor: "Teste consultor",
      status: "em_edicao",
      versaoAprovada: null,
    });
    expect(chaves(todos).has("estrategico")).toBe(false);
    expect(json(todos)).not.toContain('"margem');
    expect((await l(u.id, { busca: "portugal" })).map((x) => x.codigo)).toEqual(["ECL-0001-02"]);
    expect((await l(u.id, { busca: "julia" })).map((x) => x.codigo)).toEqual(["ECL-0001-01"]);
    expect((await l(u.id, { busca: "ECL-0001-01" })).map((x) => x.codigo)).toEqual(["ECL-0001-01"]);
    expect((await l(u.id, { busca: "souza" })).map((x) => x.codigo)).toHaveLength(2);
    expect(await l(u.id, { busca: "%" })).toEqual([]);
    expect((await l(u.id, { status: "devolvido" })).map((x) => x.codigo)).toEqual(["ECL-0001-02"]);

    const doDiretor = await l(d.id);
    const ita = doDiretor.find((x) => x.codigo === "ECL-0001-01")!;
    const est = ita.estrategico as { preco: bigint; margemPct: string };
    expect(est.preco).toBeGreaterThan(50000n);
    expect(est.margemPct).toBe("19.0");
    expect(doDiretor.find((x) => x.codigo === "ECL-0001-02")!.estrategico).toEqual({ preco: null, margemPct: null });
  });

  it("listarOrcamentos: linha que não dá para calcular não derruba a lista", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const d = await criarUsuarioTeste("diretor");
    const a = await novoOrcamento(u.id, clienteId, pessoas);
    const b = await novoOrcamento(u.id, clienteId, pessoas);
    await cotacao(u.id, await item(u.id, a.id), { valor: "500,00" });
    const vig = await comSessao(d.id, () => regrasVigentes());
    expect((await comSessao(d.id, () => salvarRegras({ ...vig.valores, margemAlvoPct: "93.000" }))).ok).toBe(true);
    const lista = await comSessao(d.id, () => listarOrcamentos());
    expect(lista.find((x) => x.id === a.id)!.estrategico).toEqual({ erro: "Não foi possível calcular" });
    expect(lista.find((x) => x.id === b.id)!.estrategico).toEqual({ preco: null, margemPct: null });
  });

  it("listarOrcamentos: a margem da lista é a do cartão da ficha (forma de referência, pior custo), mesmo com escolhida ≠ pior", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const d = await criarUsuarioTeste("diretor");
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const hotel = await item(u.id, id, { tipo: "Hotelaria", servico: "Palazzo Barocci", diarias: 3 });
    await cotacao(u.id, hotel, { valor: "3.106,00", comissao: "4" }); // escolhida (mais barata)
    await cotacao(u.id, hotel, { valor: "3.300,00" }); // pior custo
    await cotacao(u.id, await item(u.id, id, { servico: "Coliseu" }), { valor: "500,00" });
    const ficha = (await comSessao(d.id, () => obterPrecificacao(id)))!;
    const e = ficha.estrategico as CamadaEstrategica;
    expect(e.custoEscolhidas).toBeLessThan(e.precificacao.custo);
    const cartao = e.precificacao.porForma[2];
    const linha = (await comSessao(d.id, () => listarOrcamentos())).find((x) => x.id === id)!;
    expect(linha.estrategico).toEqual({ preco: cartao.preco, margemPct: cartao.margemLiquidaPct });
  });

  it("valor de referência que não calcula: aviso para todos os perfis; Aéreo sem cotação entra nos itens sem cotação", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const d = await criarUsuarioTeste("diretor");
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    await cotacao(u.id, await item(u.id, id, { servico: "Coliseu" }), { valor: "500,00" });
    const aereo = await item(u.id, id, { tipo: "Aéreo", servico: "GRU-FCO" });
    const ok = (await comSessao(u.id, () => obterPrecificacao(id)))!;
    expect(ok.referenciaErro).toBe(false);
    expect(ok.itensSemCotacao).toEqual([{ id: aereo, servico: "GRU-FCO" }]);

    const vig = await comSessao(d.id, () => regrasVigentes());
    expect((await comSessao(d.id, () => salvarRegras({ ...vig.valores, margemAlvoPct: "93.000" }))).ok).toBe(true);
    const f = (await comSessao(u.id, () => obterPrecificacao(id)))!;
    expect(f).toMatchObject({ referencia: null, referenciaErro: true });
    expect("estrategico" in f).toBe(false);
    // sem item cotado não é erro
    const { id: vazio } = await novoOrcamento(u.id, clienteId, pessoas);
    expect((await comSessao(u.id, () => obterPrecificacao(vazio)))!).toMatchObject({ referencia: null, referenciaErro: false });
  });

  it("obterPrecificacao: id inválido ou inexistente → null", async () => {
    const { u } = await cenario();
    expect(await comSessao(u.id, () => obterPrecificacao("x"))).toBeNull();
    expect(await comSessao(u.id, () => obterPrecificacao("00000000-0000-0000-0000-000000000000"))).toBeNull();
    expect(REGRAS_INICIAIS.taxaRoteiro.minimoItens).toBe(6);
  });
});

describe("pré-cadastro na viagem", () => {
  beforeEach(limparBanco);

  it("cadastroDaViagem (orçamento, vendida, conciliada) e preCadastro em listarOrcamentos", async () => {
    const { u, clienteId, pessoas } = await cenario();
    const normal = await novoOrcamento(u.id, clienteId, pessoas);
    const pre = await comSessao(u.id, () =>
      criarViagemComClienteNovo({
        cliente: { nome: "Helena Prado", telefone: "(66) 9 8123-4567", acompanhantes: [{ nome: "Rui Prado" }] },
        destino: "Lisboa",
        inicio: "2027-05-01",
        fim: "2027-05-10",
      }),
    );
    if (!pre.ok) throw new Error(pre.erro);
    const cad = (id: string) => comSessao(u.id, () => cadastroDaViagem(id));
    expect(await cad(pre.viagemId)).toEqual({ clienteId: pre.clienteId, preCadastro: true, clienteExcluido: false, faltas: null });
    expect(await cad(normal.id)).toEqual({ clienteId, preCadastro: false, clienteExcluido: false, faltas: null });
    expect(await cad("00000000-0000-0000-0000-000000000000")).toBeNull();
    expect(await cad("nao-e-uuid")).toBeNull();

    await db.update(viagens).set({ status: "vendida", vendidaEm: new Date() }).where(eq(viagens.id, pre.viagemId));
    expect(await cad(pre.viagemId)).toEqual({
      clienteId: pre.clienteId,
      preCadastro: true,
      clienteExcluido: false,
      faltas: { cpfTitular: true, semPassaporte: ["Helena Prado", "Rui Prado"] },
    });
    await db.update(viagens).set({ conciliadaEm: new Date() }).where(eq(viagens.id, pre.viagemId));
    expect(await cad(pre.viagemId)).toEqual({ clienteId: pre.clienteId, preCadastro: true, clienteExcluido: false, faltas: null });

    const lista = await comSessao(u.id, () => listarOrcamentos());
    expect(Object.fromEntries(lista.map((l) => [l.codigo, l.preCadastro]))).toEqual({ "ECL-0001-01": false, "ECL-0002-01": true });
    await expect(cadastroDaViagem(pre.viagemId)).rejects.toThrow("Sem permissão");
  });

  it.each(["consultor", "operacional", "diretor", "fin_operacional", "fin_estrategico"] as const)("perfil %s lê cadastroDaViagem", async (perfil) => {
    const { clienteId, pessoas, u } = await cenario();
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const x = await criarUsuarioTeste(perfil);
    expect(await comSessao(x.id, () => cadastroDaViagem(id))).toMatchObject({ clienteId, preCadastro: false });
  });
});

describe("lista de viagens: filtros", () => {
  beforeEach(limparBanco);

  async function dois() {
    const a = await cenario();
    const b = await cenario("consultor", { ...souza, titular: { nome: "Paula Lima" }, acompanhantes: [], telefone: "(66) 9 9222-3333" });
    await db.update(usuarios).set({ nome: "Ana Consultora" }).where(eq(usuarios.id, a.u.id));
    await db.update(usuarios).set({ nome: "Bruno Consultor" }).where(eq(usuarios.id, b.u.id));
    return { a, b };
  }
  const ids = async (f?: Parameters<typeof listarOrcamentos>[0]) => {
    const { u } = await cenario("diretor", { ...souza, titular: { nome: "Diretor Leitor" }, acompanhantes: [], telefone: "(66) 9 9333-4444" });
    return (await comSessao(u.id, () => listarOrcamentos(f))).map((x) => x.id);
  };

  it("consultor, período por sobreposição, conciliadas e combinações", async () => {
    const { a, b } = await dois();
    const v1 = await novoOrcamento(a.u.id, a.clienteId, a.pessoas, { destino: "Paris", inicio: "2027-05-10", fim: "2027-05-20" });
    const v2 = await novoOrcamento(a.u.id, a.clienteId, a.pessoas, { destino: "Roma", inicio: "2027-08-01", fim: "2027-08-10" });
    const v3 = await novoOrcamento(b.u.id, b.clienteId, b.pessoas, { destino: "Paris", inicio: "2027-05-12", fim: "2027-05-15" });
    await db.update(viagens).set({ status: "vendida", conciliadaEm: new Date() }).where(eq(viagens.id, v2.id));
    const v4 = await novoOrcamento(a.u.id, a.clienteId, a.pessoas, { destino: "Lima", inicio: "2027-09-01", fim: "2027-09-05" });
    await db.update(viagens).set({ status: "vendida" }).where(eq(viagens.id, v4.id));

    const todos = await ids();
    expect(todos.sort()).toEqual([v1.id, v2.id, v3.id, v4.id].sort());
    expect((await ids({})).join()).toBe((await ids()).join());

    expect((await ids({ consultorId: a.u.id })).sort()).toEqual([v1.id, v2.id, v4.id].sort());
    expect(await ids({ consultorId: b.u.id })).toEqual([v3.id]);
    expect((await ids({ consultorId: "nao-e-uuid" })).sort()).toEqual(todos.sort());

    expect(await ids({ de: "2027-05-20", ate: "2027-05-20" })).toEqual([v1.id]);
    expect((await ids({ de: "2027-05-20" })).sort()).toEqual([v1.id, v2.id, v4.id].sort());
    expect(await ids({ de: "2027-05-21", ate: "2027-07-01" })).toEqual([]);
    expect((await ids({ ate: "2027-05-10" })).sort()).toEqual([v1.id]);
    expect(await ids({ ate: "2027-05-09" })).toEqual([]);
    expect((await ids({ de: "2027-05-21" })).sort()).toEqual([v2.id, v4.id].sort());
    // de > ate: ignora os dois
    expect((await ids({ de: "2027-12-01", ate: "2027-01-01" })).sort()).toEqual(todos.sort());
    // data inválida ignorada
    expect((await ids({ de: "2027-02-31" })).sort()).toEqual(todos.sort());

    const sem = await ids({ incluirConciliadas: false });
    expect(sem).not.toContain(v2.id);
    expect(sem).toContain(v4.id);
    expect(sem).toHaveLength(3);
    expect(await ids({ incluirConciliadas: false, busca: "Paris", consultorId: a.u.id, de: "2027-05-01", ate: "2027-05-31" })).toEqual([v1.id]);

    // Consultor e operacional: o filtro esconde o que eles veem como "Concluída" (conciliada ou já terminada). A
    // terminada sem conciliação sai junto, para a lista não separar as terminadas conciliadas das que não são.
    const v5 = await novoOrcamento(a.u.id, a.clienteId, a.pessoas, { destino: "Quito", inicio: "2027-10-01", fim: "2027-10-05" });
    await db.update(viagens).set({ status: "vendida", inicio: "2020-01-01", fim: "2020-01-05" }).where(eq(viagens.id, v5.id));
    for (const perfil of ["consultor", "operacional"] as const) {
      const c = await criarUsuarioTeste(perfil);
      const lista = (await comSessao(c.id, () => listarOrcamentos({ incluirConciliadas: false }))).map((x) => x.id);
      expect(lista.sort()).toEqual([v1.id, v3.id, v4.id].sort());
      const tudo = (await comSessao(c.id, () => listarOrcamentos({ incluirConciliadas: true }))).map((x) => x.id);
      expect(tudo.sort()).toEqual([v1.id, v2.id, v3.id, v4.id, v5.id].sort());
    }
    expect(await ids({ incluirConciliadas: false })).toContain(v5.id);
  });

  it("consultoresDasViagens: distintos, inclui desativado, exclui quem não tem viagem, por nome", async () => {
    const { a, b } = await dois();
    const sem = await criarUsuarioTeste("consultor");
    await db.update(usuarios).set({ nome: "Zeca Sem Viagem" }).where(eq(usuarios.id, sem.id));
    await novoOrcamento(b.u.id, b.clienteId, b.pessoas);
    await novoOrcamento(a.u.id, a.clienteId, a.pessoas);
    await novoOrcamento(a.u.id, a.clienteId, a.pessoas);
    await db.update(usuarios).set({ ativo: false }).where(eq(usuarios.id, b.u.id));
    const r = await comSessao(a.u.id, () => consultoresDasViagens());
    expect(r).toEqual([
      { id: a.u.id, nome: "Ana Consultora" },
      { id: b.u.id, nome: "Bruno Consultor" },
    ]);
  });
});

describe("três números", () => {
  beforeEach(limparBanco);

  const CHAVES_REFERENCIA = ["forma", "numeroVersao", "opcoes", "origem", "porPessoa", "precoCliente", "precoPacote", "taxaServico"];
  // Chaves estratégicas que a ficha nunca entrega a consultor e operacional, em nenhum nível.
  const PROIBIDAS = ["margemLiquida", "margemLiquidaPct", "imposto", "taxaPct", "taxas", "compensacao", "custo", "custoAVista", "final", "finalPct"];

  /** Consultor e operacional: sem camada estratégica, sem margem da versão, sem chave proibida em nenhum nível. */
  function semEstrategico(ficha: FichaPrecificacao) {
    expect("estrategico" in ficha).toBe(false);
    expect("margemDaVersao" in ficha).toBe(false);
    const k = chaves(ficha);
    for (const proibida of PROIBIDAS) expect(k.has(proibida), proibida).toBe(false);
    expect(Object.keys(ficha.referencia!).sort()).toEqual(CHAVES_REFERENCIA);
  }

  async function viagemCotada() {
    const { u, clienteId, pessoas } = await cenario();
    const op = await criarUsuarioTeste("operacional");
    const d = await criarUsuarioTeste("diretor");
    const { id } = await novoOrcamento(u.id, clienteId, pessoas);
    const hotel = await item(u.id, id, { tipo: "Hotelaria", servico: "Palazzo Barocci", cidade: "Roma", diarias: 3 });
    await cotacao(u.id, hotel, { valor: "3.106,00", comissao: "4", descontoAVista: "4" });
    await cotacao(u.id, hotel, { valor: "3.300,00" });
    const passeio = await item(u.id, id, { servico: "Coliseu" });
    await cotacao(u.id, passeio, { valor: "500,00" });
    return { u, op, d, id, passeio };
  }

  it("em edição: preço do pacote, taxa de serviço e as 4 formas da proposta, do cálculo atual; nada estratégico", async () => {
    const { u, op, d, id } = await viagemCotada();
    const diretor = (await comSessao(d.id, () => obterPrecificacao(id)))!;
    const e = diretor.estrategico as CamadaEstrategica;
    const ref = e.precificacao.porForma[2];
    expect("margemDaVersao" in diretor).toBe(false);

    for (const quem of [u.id, op.id]) {
      const ficha = (await comSessao(quem, () => obterPrecificacao(id)))!;
      semEstrategico(ficha);
      const r = ficha.referencia!;
      expect(r).toMatchObject({
        forma: "Crédito 2x a 6x (referência)",
        precoCliente: ref.precoCliente.toString(),
        precoPacote: ref.preco.toString(),
        taxaServico: (19n * 15000n).toString(),
        origem: "calculo",
        numeroVersao: null,
      });
      expect(r.taxaServico).toBe(ref.taxaServico.toString());
      expect(r.opcoes).toHaveLength(4);
      for (const o of r.opcoes) expect(Object.keys(o).sort()).toEqual(["porPessoa", "precoCliente", "precoPacote", "rotulo"]);
      expect(r.opcoes.map((o) => o.rotulo)).toEqual([
        "Pix / cartão direto no fornecedor",
        "Crédito 1x",
        "Crédito 2x a 6x (referência)",
        "Crédito 7x a 10x",
      ]);
      expect(r.opcoes.some((o) => o.rotulo.includes("antecipação"))).toBe(false);
      const formas = [0, 1, 2, 3].map((i) => e.precificacao.porForma[i]);
      expect(r.opcoes.map((o) => [o.precoPacote, o.precoCliente, o.porPessoa])).toEqual(
        formas.map((f) => [f.preco.toString(), f.precoCliente.toString(), ((f.precoCliente + 1n) / 2n).toString()]),
      );
    }
  });

  it("enviada e aprovada com preço do Diretor: os números da versão, iguais aos da proposta; margem da versão só para a gestão", async () => {
    const { u, op, d, id, passeio } = await viagemCotada();
    const formula = ((await comSessao(d.id, () => obterPrecificacao(id)))!.estrategico as CamadaEstrategica).precificacao.porForma[2].preco;
    // Diretor envia com preço informado e forma fora da referência: difere do cálculo atual.
    const env = await comSessao(d.id, () => enviarParaAprovacao(id, { forma: { tipo: "boleto", parcelas: 4 }, preco: "50.000,00", alteracao: "" }));
    if (!env.ok) throw new Error(env.erro);
    const [v1] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, env.id));
    const r1 = v1.resultado as ResultadoVersao;
    for (const quem of [u.id, op.id]) {
      const ficha = (await comSessao(quem, () => obterPrecificacao(id)))!;
      expect(ficha.status).toBe("aguardando_aprovacao");
      semEstrategico(ficha);
      expect(ficha.referencia).toEqual({
        forma: rotuloForma({ tipo: "boleto", parcelas: 4 }),
        precoCliente: r1.precoCliente,
        porPessoa: r1.porPessoa,
        precoPacote: "5000000",
        taxaServico: r1.taxaServico,
        opcoes: [],
        origem: "versao",
        numeroVersao: 1,
      });
    }
    const dAguardando = (await comSessao(d.id, () => obterPrecificacao(id)))!;
    expect(dAguardando.margemDaVersao).toEqual({ final: r1.final, finalPct: r1.finalPct });

    // Aprovada com ajuste: nova versão (V2) com preço do Diretor, diferente da fórmula.
    const aj = await comSessao(d.id, () => aprovarComAjuste(env.id, { preco: "7.000,01", forma: { tipo: "credito", parcelas: 6 } }));
    if (!aj.ok) throw new Error(aj.erro);
    const [v2] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, aj.id));
    const r2 = v2.resultado as ResultadoVersao;
    expect(v2.preco).toBe(700001n);
    expect(v2.preco).not.toBe(formula);
    const p = await comSessao(u.id, () => obterProposta(id));
    if (!p.ok) throw new Error(p.erro);
    for (const quem of [u.id, op.id]) {
      const ficha = (await comSessao(quem, () => obterPrecificacao(id)))!;
      expect(ficha.status).toBe("aprovado");
      semEstrategico(ficha);
      expect(ficha.referencia).toEqual({
        forma: p.proposta.forma,
        precoCliente: p.proposta.total.toString(),
        porPessoa: p.proposta.porPessoa.toString(),
        precoPacote: "700001",
        taxaServico: p.proposta.taxaServico.toString(),
        opcoes: [],
        origem: "versao",
        numeroVersao: 2,
      });
    }
    const dAprovado = (await comSessao(d.id, () => obterPrecificacao(id)))!;
    expect(dAprovado.margemDaVersao).toEqual({ final: r2.final, finalPct: r2.finalPct });
    expect(dAprovado.margemDaVersao!.finalPct).not.toBe(r1.finalPct);

    // Versão antiga, sem os valores ao cliente gravados: a ficha recalcula como a proposta.
    const antigo: ResultadoVersao = { ...r2 };
    delete antigo.taxaServico;
    delete antigo.precoCliente;
    delete antigo.porPessoa;
    await db.update(versoesPrecificacao).set({ resultado: antigo }).where(eq(versoesPrecificacao.id, v2.id));
    const pAntiga = await comSessao(u.id, () => obterProposta(id));
    if (!pAntiga.ok) throw new Error(pAntiga.erro);
    expect(pAntiga.proposta).toEqual(p.proposta);
    const fAntiga = (await comSessao(u.id, () => obterPrecificacao(id)))!;
    expect(fAntiga.referencia).toMatchObject({ precoCliente: p.proposta.total.toString(), porPessoa: p.proposta.porPessoa.toString(), taxaServico: p.proposta.taxaServico.toString() });

    // Editada depois da aprovação: volta ao cálculo atual.
    await item(u.id, id, { servico: "Coliseu noturno" }, passeio);
    const editada = (await comSessao(u.id, () => obterPrecificacao(id)))!;
    expect(editada.status).toBe("em_edicao");
    expect(editada.referencia).toMatchObject({ origem: "calculo", numeroVersao: null });
    expect(editada.referencia!.opcoes).toHaveLength(4);
    expect("margemDaVersao" in (await comSessao(d.id, () => obterPrecificacao(id)))!).toBe(false);
  });
});

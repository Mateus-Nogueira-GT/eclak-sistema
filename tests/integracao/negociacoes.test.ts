// Negociação depois da venda (etapa 4, spec §6.4): abrir, editar, passageiros, desistir e a montagem da versão.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { MSG_SEM_FORNECEDOR } from "@/domain/aprovacoes";
import { dataEmCuiaba, hojeEmCuiaba } from "@/domain/clientes";
import type { FotoNegociacao } from "@/domain/negociacao";
import { somarDias } from "@/domain/venda";
import {
  MSG_DATAS_DEPOIS_DA_VENDA,
  MSG_DESISTIR_ENVIADA,
  MSG_NEGOCIACAO_ENVIADA,
  MSG_VIAGEM_VENDIDA,
  msgNegociacaoEmAndamento,
} from "@/domain/venda-entrada";
import { MSG_PASSAGEIRO_ALHEIO, MSG_SEM_PASSAGEIRO } from "@/domain/viagens-entrada";
import { db } from "@/server/db/client";
import {
  auditoria,
  comissoes,
  contasPagar,
  cotacoes,
  fornecedores,
  itensViagem,
  negociacoes,
  pagamentosFornecedor,
  parcelasReceber,
  versoesPrecificacao,
  viagemPassageiros,
  viagens,
} from "@/server/db/schema";
import { salvarCliente } from "@/server/actions/clientes";
import { definirPassageirosDaNegociacao, desistirNegociacao } from "@/server/actions/negociacoes";
import { salvarRegras } from "@/server/actions/regras";
import { registrarNegociacao } from "@/server/actions/vendas";
import { alterarOrcamento, escolherCotacao, removerItem, salvarCotacao, salvarItem } from "@/server/actions/viagens";
import { obterCliente } from "@/server/queries/clientes";
import { regrasVigentes } from "@/server/queries/regras";
import { listarOrcamentos } from "@/server/queries/viagens";
import { travarViagem } from "@/server/trava-viagem";
import { montarVersaoNa, type VersaoMontada } from "@/server/vendas/montar-versao";
import { negociacaoEmAndamentoNa } from "@/server/vendas/negociacao";
import { lerItens } from "@/server/viagens/itens";
import { versaoVigenteNa } from "@/server/viagens/versoes";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { negociada } from "../helpers/negociacao";
import { souza, vendida, type Fixture } from "../helpers/venda";

const MOTIVO = "Cliente quer trocar o passeio do Coliseu";
const VENDIDA = { ok: false, erro: MSG_VIAGEM_VENDIDA };
const R1 = "Viagem conciliada: a negociação depende do Diretor desfazer a conciliação.";
const R2 = "Venda paga no cartão do fornecedor: a negociação depois da venda é feita com o financeiro, fora do sistema.";

const json = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v));

const viagem = async (id: string) => (await db.select().from(viagens).where(eq(viagens.id, id)))[0];
const negociacaoDa = async (viagemId: string) => (await db.select().from(negociacoes).where(eq(negociacoes.viagemId, viagemId)))[0];
const cotacaoDoItem = async (itemId: string) => (await db.select().from(cotacoes).where(eq(cotacoes.itemId, itemId)))[0];

/** As linhas financeiras da venda, inteiras (nada pode mudar com a negociação aberta). */
async function financeiro(f: Fixture) {
  const contas = await db.select().from(contasPagar).where(eq(contasPagar.viagemId, f.viagemId)).orderBy(asc(contasPagar.id));
  return json({
    contas,
    pagamentos: await db.select().from(pagamentosFornecedor).where(inArray(pagamentosFornecedor.contaId, contas.map((c) => c.id))).orderBy(asc(pagamentosFornecedor.id)),
    parcelas: await db.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, f.vendaId)).orderBy(asc(parcelasReceber.id)),
    comissoes: await db.select().from(comissoes).where(eq(comissoes.viagemId, f.viagemId)).orderBy(asc(comissoes.id)),
  });
}

/** Itens e cotações ativos da viagem, linhas inteiras. */
async function ativos(viagemId: string) {
  const itens = await db
    .select()
    .from(itensViagem)
    .where(and(eq(itensViagem.viagemId, viagemId), isNull(itensViagem.excluidoEm)))
    .orderBy(asc(itensViagem.id));
  const cots = await db
    .select()
    .from(cotacoes)
    .where(and(inArray(cotacoes.itemId, itens.map((i) => i.id)), isNull(cotacoes.excluidoEm)))
    .orderBy(asc(cotacoes.id));
  return json({ itens, cots });
}

/** Itens lidos no formato da foto (dinheiro em texto). */
async function comoFoto(viagemId: string): Promise<FotoNegociacao> {
  const itens = await db.transaction((tx) => lerItens(tx, viagemId));
  return {
    itens: itens.map((i) => ({
      ...i,
      cotacoes: i.cotacoes.map((c) => ({ ...c, valorOriginal: c.valorOriginal.toString(), valorBrl: c.valorBrl.toString(), tarifaFixa: c.tarifaFixa.toString() })),
    })),
  };
}

class Desfaz extends Error {
  constructor(readonly valor: unknown) {
    super("desfaz");
  }
}

/** `montarVersaoNa` na negociação aberta, como `uid`, numa transação desfeita no fim (nada fica gravado). */
async function montar(uid: string, viagemId: string): Promise<VersaoMontada | { ok: false; erro: string }> {
  try {
    await comSessao(uid, () =>
      db.transaction(async (tx) => {
        const v = (await travarViagem(tx, viagemId))!;
        const vigente = await versaoVigenteNa(tx, v);
        const n = await negociacaoEmAndamentoNa(tx, v.id);
        const forma = (vigente!.forma as VersaoMontada["forma"]);
        const m = await montarVersaoNa(tx, v, { forma, valorNegociado: null, tipo: "negociacao_cliente", precoEstrategico: null }, { vigente, negociacao: n, usuarioId: uid });
        throw new Desfaz(m);
      }),
    );
  } catch (e) {
    if (e instanceof Desfaz) return e.valor as VersaoMontada;
    throw e;
  }
  throw new Error("inalcançável");
}

describe("abrir a negociação depois da venda", () => {
  beforeEach(limparBanco);

  it("consultor abre: negociação aberta, foto com os 5 itens, notaCliente; a viagem fica vendida; auditado", async () => {
    const f = await vendida();
    const antes = await comoFoto(f.viagemId);
    expect(await comSessao(f.u.id, () => listarOrcamentos())).toMatchObject([{ id: f.viagemId, negociacaoAberta: false }]);
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, `  ${MOTIVO}  `))).toEqual({ ok: true });
    const n = await negociacaoDa(f.viagemId);
    expect(n).toMatchObject({ situacao: "aberta", motivo: MOTIVO, vendaId: f.vendaId, abertaPor: f.u.id, passageiros: null, versaoId: null, encerradaEm: null });
    expect(n.foto.itens).toHaveLength(5);
    expect(n.foto.itens.filter((i) => i.automatico)).toHaveLength(1);
    expect(n.foto).toEqual(antes);
    expect(await viagem(f.viagemId)).toMatchObject({ status: "vendida", notaCliente: MOTIVO });
    const aud = await db.select().from(auditoria).where(inArray(auditoria.registroId, [n.id, f.viagemId])).orderBy(asc(auditoria.id));
    expect(aud.slice(-2)).toMatchObject([
      { tabela: "negociacoes", acao: "criar", depois: { situacao: "aberta", motivo: MOTIVO } },
      { tabela: "viagens", acao: "alterar", antes: { notaCliente: null }, depois: { notaCliente: MOTIVO } },
    ]);
    // O selo da lista, para todos os perfis, sem margem.
    const op = await criarUsuarioTeste("operacional");
    for (const uid of [f.u.id, op.id, f.d.id]) {
      expect(await comSessao(uid, () => listarOrcamentos())).toMatchObject([{ id: f.viagemId, negociacaoAberta: true }]);
    }
    expect(json(await comSessao(op.id, () => listarOrcamentos()))).not.toMatch(/margem|custo|estrategico/i);
    // Enviada ao Diretor: o selo de "aberta" sai.
    await db.update(negociacoes).set({ situacao: "enviada" }).where(eq(negociacoes.id, n.id));
    expect(await comSessao(f.u.id, () => listarOrcamentos())).toMatchObject([{ id: f.viagemId, negociacaoAberta: false }]);
  });

  it("R6: registrar de novo recusa com quem abriu e o dia", async () => {
    const f = await vendida();
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const n = await negociacaoDa(f.viagemId);
    const r6 = { ok: false, erro: msgNegociacaoEmAndamento("Teste consultor", dataEmCuiaba(n.abertaEm)) };
    expect(r6.erro).toMatch(/^Já há uma negociação em andamento nesta viagem, aberta por Teste consultor em \d{2}\/\d{2}\.$/);
    expect(await comSessao(f.d.id, () => registrarNegociacao(f.viagemId, "Outro pedido do cliente"))).toEqual(r6);
    // Também com a negociação no Diretor: o estado real tem a versão `aguardando` da negociação.
    const [venda] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, f.viagemId));
    const { id: _id, ...base } = venda;
    void _id;
    const [enviada] = await db
      .insert(versoesPrecificacao)
      .values({ ...base, numero: 2, status: "aguardando", tipo: "negociacao_cliente", motivo: MOTIVO, vendaId: f.vendaId, decididoPor: null, decididoEm: null })
      .returning();
    await db.update(negociacoes).set({ situacao: "enviada", versaoId: enviada.id }).where(eq(negociacoes.id, n.id));
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, "Outro pedido do cliente"))).toEqual(r6);
    expect(await db.select().from(negociacoes).where(eq(negociacoes.viagemId, f.viagemId))).toHaveLength(1);
  });

  it("R2: venda de cartão direto; R1: viagem conciliada; nada gravado", async () => {
    const c = await vendida({ cartao: "hotel" });
    expect(await comSessao(c.u.id, () => registrarNegociacao(c.viagemId, MOTIVO))).toEqual({ ok: false, erro: R2 });
    expect(await db.select().from(negociacoes)).toHaveLength(0);
    expect((await viagem(c.viagemId)).notaCliente).toBeNull();

    await limparBanco();
    const f = await vendida();
    await db.update(viagens).set({ conciliadaEm: new Date() }).where(eq(viagens.id, f.viagemId));
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: false, erro: R1 });
    expect(await db.select().from(negociacoes)).toHaveLength(0);
  });

  it("C8: com a viagem em andamento, a negociação é aceita", async () => {
    const f = await vendida();
    await db.update(viagens).set({ inicio: somarDias(hojeEmCuiaba(), -3) }).where(eq(viagens.id, f.viagemId));
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    expect((await negociacaoDa(f.viagemId)).situacao).toBe("aberta");
  });
});

describe("editar a vendida", () => {
  beforeEach(limparBanco);

  it("sem negociação: R11; com ela: itens e cotações mudam e o financeiro não; enviada: travada", async () => {
    const f = await vendida();
    const cotHotel = await cotacaoDoItem(f.hotel.itemId);
    const editar = (uid: string) => ({
      salvar: () => comSessao(uid, () => salvarCotacao(f.hotel.itemId, { moeda: "BRL", valor: "2.900,00", comissao: "4", descontoAVista: "4", fornecedorId: f.fornecedores.palazzo }, cotHotel.id)),
      remover: () => comSessao(uid, () => removerItem(f.passeio.itemId)),
      escolher: () => comSessao(uid, () => escolherCotacao(cotHotel.id)),
    });
    const e = editar(f.u.id);
    expect(await e.salvar()).toEqual(VENDIDA);
    expect(await e.remover()).toEqual(VENDIDA);
    expect(await e.escolher()).toEqual(VENDIDA);

    const fin = await financeiro(f);
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    expect(await e.salvar()).toEqual({ ok: true, id: cotHotel.id });
    const nova = await comSessao(f.u.id, () =>
      salvarCotacao(f.transfer.itemId, { moeda: "BRL", valor: "4.000,00", fornecedorId: f.fornecedores.euro }),
    );
    expect(nova.ok).toBe(true);
    expect(await comSessao(f.u.id, () => escolherCotacao((nova as { id: string }).id))).toEqual({ ok: true });
    expect(await e.remover()).toEqual({ ok: true });
    expect((await cotacaoDoItem(f.hotel.itemId)).valorOriginal).toBe(290000n);
    expect((await viagem(f.viagemId)).status).toBe("vendida");
    expect(await financeiro(f)).toBe(fin);

    // R9: destino e datas não mudam, nem com a negociação aberta.
    const v = await viagem(f.viagemId);
    const passageiros = (await db.select().from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, f.viagemId))).map((p) => p.pessoaId);
    expect(
      await comSessao(f.u.id, () =>
        alterarOrcamento(f.viagemId, { destino: "Itália", inicio: "2027-08-20", fim: "2027-09-01", passageiros }, v.atualizadoEm.toISOString()),
      ),
    ).toEqual({ ok: false, erro: MSG_DATAS_DEPOIS_DA_VENDA });

    // Enviada ao Diretor: edição e desistência travadas.
    await db.update(negociacoes).set({ situacao: "enviada" }).where(eq(negociacoes.viagemId, f.viagemId));
    expect(await e.salvar()).toEqual({ ok: false, erro: MSG_NEGOCIACAO_ENVIADA });
    expect(await comSessao(f.u.id, () => salvarItem(f.viagemId, { tipo: "Passeio", servico: "Vaticano" }))).toEqual({ ok: false, erro: MSG_NEGOCIACAO_ENVIADA });
    expect(await comSessao(f.u.id, () => definirPassageirosDaNegociacao(f.viagemId, passageiros))).toEqual({ ok: false, erro: MSG_NEGOCIACAO_ENVIADA });
    expect(await comSessao(f.u.id, () => desistirNegociacao(f.viagemId))).toEqual({ ok: false, erro: MSG_DESISTIR_ENVIADA });
    expect(await financeiro(f)).toBe(fin);
  });

  it("R9 também sem negociação", async () => {
    const f = await vendida();
    const v = await viagem(f.viagemId);
    const passageiros = (await db.select().from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, f.viagemId))).map((p) => p.pessoaId);
    expect(
      await comSessao(f.u.id, () =>
        alterarOrcamento(f.viagemId, { destino: "Grécia", inicio: "2027-08-14", fim: "2027-09-01", passageiros }, v.atualizadoEm.toISOString()),
      ),
    ).toEqual({ ok: false, erro: MSG_DATAS_DEPOIS_DA_VENDA });
  });
});

describe("passageiros da negociação", () => {
  beforeEach(limparBanco);

  it("R13: vazia e de outro cliente recusadas; válida grava na negociação e viagem_passageiros não muda", async () => {
    const f = await vendida();
    const atuais = async () =>
      (await db.select().from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, f.viagemId))).map((p) => p.pessoaId).sort();
    const antes = await atuais();
    expect(antes).toHaveLength(2);
    // Sem negociação: R11.
    expect(await comSessao(f.u.id, () => definirPassageirosDaNegociacao(f.viagemId, antes))).toEqual(VENDIDA);
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });

    expect(await comSessao(f.u.id, () => definirPassageirosDaNegociacao(f.viagemId, []))).toEqual({
      ok: false,
      erro: MSG_SEM_PASSAGEIRO,
      campos: { passageiros: MSG_SEM_PASSAGEIRO },
    });
    const outro = await comSessao(f.u.id, () =>
      salvarCliente({ ...souza, telefone: "(65) 9 9888-7777", titular: { nome: "Ana Lima" }, acompanhantes: [] }),
    );
    if (!outro.ok) throw new Error(outro.erro);
    const alheia = (await comSessao(f.u.id, () => obterCliente(outro.id)))!.pessoas[0].id;
    expect(await comSessao(f.u.id, () => definirPassageirosDaNegociacao(f.viagemId, [antes[0], alheia]))).toEqual({ ok: false, erro: MSG_PASSAGEIRO_ALHEIO });
    expect((await negociacaoDa(f.viagemId)).passageiros).toBeNull();

    expect(await comSessao(f.u.id, () => definirPassageirosDaNegociacao(f.viagemId, [antes[0], antes[0]]))).toEqual({ ok: true });
    const n = await negociacaoDa(f.viagemId);
    expect(n.passageiros).toEqual([antes[0]]);
    expect(await atuais()).toEqual(antes);
    const [aud] = await db.select().from(auditoria).where(and(eq(auditoria.registroId, n.id), eq(auditoria.acao, "alterar")));
    expect(aud).toMatchObject({ tabela: "negociacoes", antes: { passageiros: null }, depois: { passageiros: [antes[0]] } });

    // A montagem usa a lista da negociação.
    const m = await montar(f.u.id, f.viagemId);
    if ("ok" in m) throw new Error(m.erro);
    expect(m.snapshot.passageiros.map((p) => p.id)).toEqual([antes[0]]);
  });
});

describe("desistir da negociação", () => {
  beforeEach(limparBanco);

  it("itens e cotações voltam à foto; o criado depois sai; desistida e notaCliente nulo; auditado", async () => {
    const f = await vendida();
    // Item excluído antes da negociação, com a cotação ainda ativa e escolhida: a desistência não o toca.
    const [velho] = await db
      .insert(itensViagem)
      .values({ viagemId: f.viagemId, ordem: 99, tipo: "Passeio", servico: "Antigo", excluidoEm: new Date("2026-11-01T12:00:00Z") })
      .returning();
    const [cotVelha] = await db
      .insert(cotacoes)
      .values({ itemId: velho.id, moeda: "BRL", valorOriginal: 10000n, valorBrl: 10000n, escolhida: true, fornecedorId: f.fornecedores.roma })
      .returning();
    const linhasAntes = await ativos(f.viagemId);
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const fin = await financeiro(f);
    const cotHotel = await cotacaoDoItem(f.hotel.itemId);
    // Edita o valor do hotel, remove o passeio, cria um item com cotação e troca a escolhida do transfer.
    expect(
      (await comSessao(f.u.id, () =>
        salvarCotacao(f.hotel.itemId, { moeda: "BRL", valor: "2.500,00", comissao: "4", descontoAVista: "4", fornecedorId: f.fornecedores.palazzo }, cotHotel.id),
      )).ok,
    ).toBe(true);
    expect(await comSessao(f.u.id, () => removerItem(f.passeio.itemId))).toEqual({ ok: true });
    const novo = await comSessao(f.u.id, () => salvarItem(f.viagemId, { tipo: "Passeio", servico: "Vaticano", cidade: "Roma" }));
    if (!novo.ok) throw new Error(novo.erro);
    const cotNova = await comSessao(f.u.id, () => salvarCotacao(novo.id, { moeda: "BRL", valor: "700,00", fornecedorId: f.fornecedores.roma }));
    if (!cotNova.ok) throw new Error(cotNova.erro);
    const outraTransfer = await comSessao(f.u.id, () => salvarCotacao(f.transfer.itemId, { moeda: "BRL", valor: "3.000,00", fornecedorId: f.fornecedores.euro }));
    if (!outraTransfer.ok) throw new Error(outraTransfer.erro);
    expect(await comSessao(f.u.id, () => escolherCotacao(outraTransfer.id))).toEqual({ ok: true });
    expect(await ativos(f.viagemId)).not.toBe(linhasAntes);

    const op = await criarUsuarioTeste("operacional");
    expect(await comSessao(op.id, () => desistirNegociacao(f.viagemId))).toEqual({ ok: true });
    expect(await ativos(f.viagemId)).toBe(linhasAntes);
    const n = await negociacaoDa(f.viagemId);
    expect(await comoFoto(f.viagemId)).toEqual(n.foto);
    expect(n).toMatchObject({ situacao: "desistida", encerradaPor: op.id, encerradaEm: expect.any(Date) });
    expect(await viagem(f.viagemId)).toMatchObject({ status: "vendida", notaCliente: null });
    const [itemNovo] = await db.select().from(itensViagem).where(eq(itensViagem.id, novo.id));
    expect(itemNovo.excluidoEm).not.toBeNull();
    const [cotacaoNova] = await db.select().from(cotacoes).where(eq(cotacoes.id, outraTransfer.id));
    expect(cotacaoNova).toMatchObject({ excluidoEm: expect.any(Date), escolhida: false });
    expect(await financeiro(f)).toBe(fin);
    expect(json(await db.select().from(cotacoes).where(eq(cotacoes.id, cotVelha.id)))).toBe(json([cotVelha]));
    expect(json(await db.select().from(itensViagem).where(eq(itensViagem.id, velho.id)))).toBe(json([velho]));
    const aud = await db.select().from(auditoria).where(eq(auditoria.usuarioId, op.id)).orderBy(asc(auditoria.id));
    expect(aud.some((a) => a.registroId === cotVelha.id || a.registroId === velho.id)).toBe(false);
    expect(aud.map((a) => `${a.tabela}:${a.acao}`)).toEqual(
      expect.arrayContaining(["itens_viagem:excluir", "itens_viagem:alterar", "cotacoes:excluir", "cotacoes:alterar", "negociacoes:alterar", "viagens:alterar"]),
    );
    expect(aud.find((a) => a.tabela === "negociacoes")).toMatchObject({ antes: { situacao: "aberta" }, depois: { situacao: "desistida" } });

    // Pode abrir outra depois.
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    // Sem negociação aberta, desistir recusa.
    await limparBanco();
    const g = await vendida();
    expect(await comSessao(g.u.id, () => desistirNegociacao(g.viagemId))).toEqual({ ok: false, erro: "Não há negociação aberta nesta viagem" });
  });
});

describe("montar a versão depois da venda", () => {
  beforeEach(limparBanco);

  it("usa as regras da versão da venda mesmo com os Parâmetros alterados; a Margem mínima é a vigente", async () => {
    const f = await vendida();
    const [venda] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, f.viagemId));
    const vig = await comSessao(f.d.id, () => regrasVigentes());
    const g = await comSessao(f.d.id, () =>
      salvarRegras({ ...vig.valores, taxaServicoPorDia: String(BigInt(vig.valores.taxaServicoPorDia) + 5000n), margemMinimaPct: "7.500" }),
    );
    expect(g.ok).toBe(true);
    const novas = await comSessao(f.d.id, () => regrasVigentes());
    expect(novas.versaoId).not.toBe(venda.regrasVersaoId);
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const m = await montar(f.u.id, f.viagemId);
    if ("ok" in m) throw new Error(m.erro);
    expect(m.regrasVersaoId).toBe(venda.regrasVersaoId);
    expect(m.margemMinimaPct).toBe("7.500");
    expect(m.rateio).toBe(venda.rateio);
    // Nada mudou nos itens: o snapshot e o resultado são os da venda (regras da venda).
    // (comparação estrutural: o jsonb reordena as chaves)
    expect(JSON.parse(json(m.snapshot.itens))).toEqual((venda.snapshot as VersaoMontada["snapshot"]).itens);
    expect(JSON.parse(json(m.resultado))).toEqual(venda.resultado);
  });

  it("taxa de roteiro na edição segue as regras da venda (mesmo id e valor), com os Parâmetros alterados", async () => {
    const f = await vendida();
    const [venda] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, f.viagemId));
    const taxaVenda = (venda.snapshot as VersaoMontada["snapshot"]).itens.find((i) => i.automatico)!;
    const vig = await comSessao(f.d.id, () => regrasVigentes());
    const valorVenda = BigInt(vig.valores.taxaRoteiro.valor);
    // Depois da venda: mínimo de itens e valor da taxa mudam nos Parâmetros.
    const g = await comSessao(f.d.id, () =>
      salvarRegras({ ...vig.valores, taxaRoteiro: { ...vig.valores.taxaRoteiro, minimoItens: 4, valor: String(valorVenda + 10000n) } }),
    );
    expect(g.ok).toBe(true);
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const cotHotel = await cotacaoDoItem(f.hotel.itemId);
    expect(
      (await comSessao(f.u.id, () =>
        salvarCotacao(f.hotel.itemId, { moeda: "BRL", valor: "2.900,00", comissao: "4", descontoAVista: "4", fornecedorId: f.fornecedores.palazzo }, cotHotel.id),
      )).ok,
    ).toBe(true);
    // Hotel e transfer: 2 itens, o mínimo da venda (o vigente, 4, tiraria a taxa).
    expect(await comSessao(f.u.id, () => removerItem(f.passeio.itemId))).toEqual({ ok: true });
    const taxas = await db.select().from(itensViagem).where(and(eq(itensViagem.viagemId, f.viagemId), eq(itensViagem.automatico, true)));
    expect(taxas.map((t) => [t.id, t.excluidoEm])).toEqual([[taxaVenda.id, null]]);
    const cotTaxa = await cotacaoDoItem(taxaVenda.id);
    expect([cotTaxa.valorOriginal, cotTaxa.valorBrl, cotTaxa.excluidoEm]).toEqual([valorVenda, valorVenda, null]);
    const m = await montar(f.u.id, f.viagemId);
    if ("ok" in m) throw new Error(m.erro);
    expect(m.snapshot.itens.filter((i) => i.automatico).map((i) => [i.id, i.escolhida.valorBrl])).toEqual([[taxaVenda.id, valorVenda.toString()]]);
  });

  it("C9: aéreo sem fornecedor ou com fornecedor excluído recusa", async () => {
    const f = await vendida();
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const cot = await cotacaoDoItem(f.aereo.itemId);
    await db.update(cotacoes).set({ fornecedorId: null }).where(eq(cotacoes.id, cot.id));
    expect(await montar(f.u.id, f.viagemId)).toEqual({ ok: false, erro: MSG_SEM_FORNECEDOR(["GRU-FCO"]) });
    await db.update(cotacoes).set({ fornecedorId: cot.fornecedorId }).where(eq(cotacoes.id, cot.id));
    await db.update(fornecedores).set({ excluidoEm: new Date() }).where(eq(fornecedores.id, cot.fornecedorId!));
    expect(await montar(f.u.id, f.viagemId)).toEqual({ ok: false, erro: MSG_SEM_FORNECEDOR(["GRU-FCO (fornecedor excluído do cadastro)"]) });
  });

  it("helper negociada: versão aprovada automática com venda_id, dentro dos CHECKs; viagem e venda não mudam", async () => {
    const g = await vendida();
    const fin = await financeiro(g);
    const aprovadaAntes = (await viagem(g.viagemId)).versaoAprovadaId;
    const cot = await cotacaoDoItem(g.passeio.itemId);
    const r = await negociada(g, async (x) => {
      const s = await comSessao(x.u.id, () => salvarCotacao(x.passeio.itemId, { moeda: "BRL", valor: "650,00", fornecedorId: x.fornecedores.roma }, cot.id));
      if (!s.ok) throw new Error(s.erro);
    });
    const [ver] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, r.versaoId));
    expect(ver).toMatchObject({
      numero: 2,
      status: "aprovada",
      tipo: "negociacao_cliente",
      vendaId: g.vendaId,
      aprovadaAutomaticamente: true,
      decididoPor: null,
      aplicadaEm: null,
    });
    expect((await negociacaoDa(g.viagemId)).versaoId).toBe(r.versaoId);
    expect(await viagem(g.viagemId)).toMatchObject({ status: "vendida", versaoAprovadaId: aprovadaAntes });
    expect(await financeiro(g)).toBe(fin);
  });
});

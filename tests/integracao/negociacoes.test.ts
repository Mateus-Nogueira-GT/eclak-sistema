// Negociação depois da venda (etapa 4, spec §6.4): abrir, editar, passageiros, desistir e a montagem da versão.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { MOTIVO_SUBSTITUIDA, MSG_JA_DECIDIDO, MSG_SEM_FORNECEDOR } from "@/domain/aprovacoes";
import { formatarReais } from "@/domain/dinheiro";
import type { FormaPagamento } from "@/domain/precificacao";
import type { Regras } from "@/domain/regras";
import type { LinhaPonte, MargemReal } from "@/domain/venda";
import { dataEmCuiaba, hojeEmCuiaba } from "@/domain/clientes";
import type { FotoNegociacao } from "@/domain/negociacao";
import { somarDias } from "@/domain/venda";
import {
  MSG_DATAS_DEPOIS_DA_VENDA,
  MSG_DESISTIR_ENVIADA,
  MSG_DIFERENCA_RECEBIDA,
  MSG_NEGOCIACAO_CONFERIDA,
  MSG_NEGOCIACAO_ENVIADA,
  MSG_NOTA_CONFERENCIA,
  MSG_ORDEM_VENCIMENTOS,
  MSG_PARCELA_CANCELADA,
  MSG_PARCELAS_MUDARAM,
  MSG_VENCIMENTO_ANTES_DO_ACEITE,
  MSG_VENCIMENTOS_NA_VENDA_A_COMPLETAR,
  MSG_VIAGEM_VENDIDA,
  msgNegociacaoEmAndamento,
} from "@/domain/venda-entrada";
import { MSG_PASSAGEIRO_ALHEIO, MSG_SEM_PASSAGEIRO } from "@/domain/viagens-entrada";
import { db } from "@/server/db/client";
import {
  anexos,
  auditoria,
  comissoes,
  contasPagar,
  cotacoes,
  faturas,
  fornecedores,
  itensViagem,
  negociacoes,
  pagamentosFornecedor,
  parcelasReceber,
  pessoas,
  vendas,
  versoesPrecificacao,
  viagemPassageiros,
  viagens,
} from "@/server/db/schema";
import { aprovar, aprovarComAjuste, devolver, enviarParaAprovacao } from "@/server/actions/aprovacoes";
import { avisosDaCentral, avisosDeNegociacoes } from "@/server/avisos";
import { cancelarFatura, emitirFatura } from "@/server/actions/faturas";
import { MSG_CONTA_CANCELADA, PAGAMENTO_NAO_ENCONTRADO, PARCELA_NAO_ENCONTRADA } from "@/server/financeiro/baixas-viagem";
import { baixarPagamento, baixarParcela, definirFormaFornecedor, desfazerBaixaPagamento } from "@/server/actions/financeiro-viagem";
import { obterViagemVendida } from "@/server/queries/vendas";
import { salvarCliente } from "@/server/actions/clientes";
import { conferirNegociacao, definirPassageirosDaNegociacao, desistirNegociacao } from "@/server/actions/negociacoes";
import { salvarRegras } from "@/server/actions/regras";
import { registrarNegociacao } from "@/server/actions/vendas";
import { alterarOrcamento, criarOrcamento, escolherCotacao, removerItem, salvarCotacao, salvarItem } from "@/server/actions/viagens";
import { obterCliente } from "@/server/queries/clientes";
import { regrasVigentes } from "@/server/queries/regras";
import { listarOrcamentos, listarPedidosAprovacao, obterPedido, obterPrecificacao } from "@/server/queries/viagens";
import { compararVersoes, comparacaoPadrao, detalheDaConferencia, negociacoesAConferir, previaDaNegociacao } from "@/server/queries/negociacoes";
import { ErroAcesso } from "@/server/auth";
import { travarViagem } from "@/server/trava-viagem";
import { montarVersaoNa, type VersaoMontada } from "@/server/vendas/montar-versao";
import { negociacaoEmAndamentoNa } from "@/server/vendas/negociacao";
import { lerItens } from "@/server/viagens/itens";
import { versaoVigenteNa } from "@/server/viagens/versoes";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { negociada } from "../helpers/negociacao";
import { cartaoCorporativo, contaBancaria, cotacao, cpfDeTeste, fornecedor, item, souza, vendida, type Fixture } from "../helpers/venda";

const MOTIVO = "Cliente quer trocar o passeio do Coliseu";
const VENDIDA = { ok: false, erro: MSG_VIAGEM_VENDIDA };
const R1_ESTRATEGICO = "Viagem conciliada: a negociação depende do Diretor desfazer a conciliação.";
const R1_COMERCIAL = "Esta viagem não aceita mais negociação. Fale com o financeiro.";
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
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: false, erro: R1_COMERCIAL });
    expect(await db.select().from(negociacoes)).toHaveLength(0);
    // O Diretor (camada estratégica) recebe o texto com a conciliação.
    expect(await comSessao(f.d.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: false, erro: R1_ESTRATEGICO });
    expect(await db.select().from(negociacoes)).toHaveLength(0);
  });

  it("R1 no envio: a viagem conciliada depois de aberta a negociação; o consultor recebe o texto sem a conciliação, nada gravado", async () => {
    const f = await vendida();
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    await db.update(viagens).set({ conciliadaEm: new Date() }).where(eq(viagens.id, f.viagemId));
    const versoes = (await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, f.viagemId))).length;
    const total = (await db.select().from(vendas).where(eq(vendas.id, f.vendaId)))[0].total;
    const envio = { forma: { tipo: "boleto", parcelas: 2 } as FormaPagamento, alteracao: "Pedido do cliente", valorNegociado: formatarReais(total - 10000n) };
    expect(await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, envio))).toEqual({ ok: false, erro: R1_COMERCIAL });
    expect(await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, f.viagemId))).toHaveLength(versoes);
    expect(await negociacaoDa(f.viagemId)).toMatchObject({ situacao: "aberta", versaoId: null });
    // O Diretor (camada estratégica) recebe o texto com a conciliação.
    expect(await comSessao(f.d.id, () => enviarParaAprovacao(f.viagemId, envio))).toEqual({ ok: false, erro: R1_ESTRATEGICO });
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

  it("C9: aéreo sem fornecedor recusa; fornecedor excluído só é tolerado na cotação da versão da venda", async () => {
    const f = await vendida();
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const cot = await cotacaoDoItem(f.aereo.itemId);
    await db.update(cotacoes).set({ fornecedorId: null }).where(eq(cotacoes.id, cot.id));
    expect(await montar(f.u.id, f.viagemId)).toEqual({ ok: false, erro: MSG_SEM_FORNECEDOR(["GRU-FCO"]) });
    await db.update(cotacoes).set({ fornecedorId: cot.fornecedorId }).where(eq(cotacoes.id, cot.id));
    // O fornecedor da cotação vendida excluído do cadastro depois da venda: a mesma cotação, o mesmo fornecedor, passa.
    await db.update(fornecedores).set({ excluidoEm: new Date() }).where(eq(fornecedores.id, cot.fornecedorId!));
    expect(await montar(f.u.id, f.viagemId)).not.toHaveProperty("ok");
    // A mesma cotação com outro fornecedor excluído (o do transfer): recusa só o aéreo; o transfer, vendido com ele, passa.
    await db.update(cotacoes).set({ fornecedorId: f.fornecedores.euro }).where(eq(cotacoes.id, cot.id));
    await db.update(fornecedores).set({ excluidoEm: new Date() }).where(eq(fornecedores.id, f.fornecedores.euro));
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

// ---------------------------------------------------------------------------------------------------------------
// Task 14: envio pós-venda, decisões do Diretor e corrida (spec §6.4, §6.7; Review Focus 1 e 3)
// ---------------------------------------------------------------------------------------------------------------

describe("envio e decisão da negociação depois da venda", () => {
  beforeEach(limparBanco);

  const BOLETO2: FormaPagamento = { tipo: "boleto", parcelas: 2 };
  const DEVOLUCAO = "Desconto alto demais: rever com o cliente";
  const R3_CONSULTOR = "O novo valor não cabe na venda como está. Fale com o financeiro.";

  const lerVenda = async (id: string) => (await db.select().from(vendas).where(eq(vendas.id, id)))[0];
  const lerVersao = async (id: string) => (await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, id)))[0];
  const versoesDa = (viagemId: string) => db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, viagemId)).orderBy(asc(versoesPrecificacao.numero));
  const lerParcelas = (vendaId: string) => db.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, vendaId)).orderBy(asc(parcelasReceber.numero));
  const soma = (xs: bigint[]) => xs.reduce((a, x) => a + x, 0n);
  /** Versões aplicadas da venda (Review Focus 1: sempre uma por corrida). */
  const aplicadas = async (f: Fixture) => (await versoesDa(f.viagemId)).filter((v) => v.aplicadaEm !== null && v.vendaId === f.vendaId);

  /** `vendida()` com custo fixo zero antes do primeiro envio (N17) e a Margem mínima `margem` nos Parâmetros. */
  async function vendidaSemFixo(margem: string) {
    const f = await vendida({ regras: { custoFixoMensal: "0" } });
    const vig = await comSessao(f.d.id, () => regrasVigentes());
    const patch: Partial<Regras> = { margemMinimaPct: margem };
    const g = await comSessao(f.d.id, () => salvarRegras({ ...vig.valores, ...patch }));
    if (!g.ok) throw new Error(g.erro);
    return f;
  }

  async function abrir(f: Fixture) {
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
  }

  /** Envio sem sessão própria (para rodar dentro de `comSessao`): `delta` em centavos sobre o total da venda. */
  async function envio(f: Fixture, delta: bigint, forma: FormaPagamento = BOLETO2) {
    const total = (await lerVenda(f.vendaId)).total;
    return () => enviarParaAprovacao(f.viagemId, { forma, alteracao: "Pedido do cliente", valorNegociado: formatarReais(total + delta) });
  }

  const editar = (f: Fixture) => comSessao(f.u.id, () => salvarItem(f.viagemId, { tipo: "Passeio", servico: "Vaticano" }));

  /** A ponte da viagem (Diretor): não é erro e termina na margem real. */
  async function ponteFecha(f: Fixture) {
    const v = await comSessao(f.d.id, () => obterViagemVendida(f.viagemId));
    const e = v!.estrategico!;
    expect(e.ponte).not.toHaveProperty("erro");
    expect(e.real).not.toHaveProperty("erro");
    expect((e.ponte as LinhaPonte[]).at(-1)).toEqual({ rotulo: "Margem real", valor: (e.real as MargemReal).final });
  }

  it("consultor envia dentro da margem: aprovada e aplicada na mesma transação; a viagem fica vendida", async () => {
    const f = await vendidaSemFixo("0.000");
    await abrir(f);
    const r = await comSessao(f.u.id, await envio(f, -20000n));
    expect(Object.keys(r).sort()).toEqual(["id", "numero", "ok", "situacao"]);
    expect(r).toMatchObject({ ok: true, numero: 2, situacao: "aprovada" });
    const id = (r as { id: string }).id;
    expect(await lerVersao(id)).toMatchObject({ status: "aprovada", aprovadaAutomaticamente: true, vendaId: f.vendaId, tipo: "negociacao_cliente", motivo: MOTIVO });
    expect((await lerVersao(id)).aplicadaEm).not.toBeNull();
    expect((await lerVenda(f.vendaId)).versaoId).toBe(id);
    expect(await viagem(f.viagemId)).toMatchObject({ status: "vendida", versaoAprovadaId: id, notaCliente: null });
    expect(await negociacaoDa(f.viagemId)).toMatchObject({ situacao: "aplicada", versaoId: id });
    expect(soma((await lerParcelas(f.vendaId)).map((p) => p.valor))).toBe((await lerVenda(f.vendaId)).total);
    // Sem negociação aberta, outro envio é R11.
    expect(await comSessao(f.u.id, await envio(f, -100n))).toEqual(VENDIDA);
  });

  it("fora da margem: aguardando no Diretor, viagem vendida, edição travada; devolver reabre; reenviar e aprovar aplicam", async () => {
    const f = await vendidaSemFixo("99.000");
    await abrir(f);
    const versaoDaVenda = (await lerVenda(f.vendaId)).versaoId;
    const r = await comSessao(f.u.id, await envio(f, -20000n));
    expect(Object.keys(r).sort()).toEqual(["id", "numero", "ok", "situacao"]);
    expect(r).toMatchObject({ ok: true, numero: 2, situacao: "diretor" });
    const id = (r as { id: string }).id;
    expect(await lerVersao(id)).toMatchObject({ status: "aguardando", vendaId: f.vendaId, aplicadaEm: null });
    expect(await viagem(f.viagemId)).toMatchObject({ status: "vendida", notaCliente: MOTIVO });
    expect((await lerVenda(f.vendaId)).versaoId).toBe(versaoDaVenda);
    expect(await negociacaoDa(f.viagemId)).toMatchObject({ situacao: "enviada", versaoId: id });
    const pedidos = await comSessao(f.d.id, () => listarPedidosAprovacao());
    expect(pedidos.aguardando.map((p) => p.versaoId)).toContain(id);
    const avisos = (await comSessao(f.d.id, () => avisosDaCentral({}))).abertos.filter((a) => a.tipo === "aprovacao");
    expect(avisos.map((a) => a.titulo)).toEqual(["1 pedido aguardando aprovação"]);
    expect(await editar(f)).toEqual({ ok: false, erro: MSG_NEGOCIACAO_ENVIADA });
    // Enviada: outro envio também é recusado.
    expect(await comSessao(f.u.id, await envio(f, -100n))).toEqual({ ok: false, erro: MSG_NEGOCIACAO_ENVIADA });

    expect(await comSessao(f.d.id, () => devolver(id, DEVOLUCAO))).toEqual({ ok: true });
    expect(await lerVersao(id)).toMatchObject({ status: "devolvida", comentario: DEVOLUCAO });
    expect(await negociacaoDa(f.viagemId)).toMatchObject({ situacao: "aberta" });
    expect((await viagem(f.viagemId)).status).toBe("vendida");
    // Edição liberada (um item sem cotação recusaria o envio: a cotação do passeio muda).
    const cot = await cotacaoDoItem(f.passeio.itemId);
    expect((await comSessao(f.u.id, () => salvarCotacao(f.passeio.itemId, { moeda: "BRL", valor: "450,00", fornecedorId: f.fornecedores.roma }, cot.id))).ok).toBe(true);

    const r2 = await comSessao(f.u.id, await envio(f, -10000n));
    expect(r2).toEqual({ ok: true, id: expect.any(String), numero: 3, situacao: "diretor" });
    const id2 = (r2 as { id: string }).id;
    expect(id2).not.toBe(id);
    expect(await comSessao(f.d.id, () => aprovar(id2))).toEqual({ ok: true });
    expect(await lerVersao(id2)).toMatchObject({ status: "aprovada", decididoPor: f.d.id });
    expect((await lerVersao(id2)).aplicadaEm).not.toBeNull();
    expect((await lerVenda(f.vendaId)).versaoId).toBe(id2);
    expect(await viagem(f.viagemId)).toMatchObject({ status: "vendida", versaoAprovadaId: id2, notaCliente: null });
    expect(await negociacaoDa(f.viagemId)).toMatchObject({ situacao: "aplicada", versaoId: id2 });
    expect(soma((await lerParcelas(f.vendaId)).map((p) => p.valor))).toBe((await lerVenda(f.vendaId)).total);
    await ponteFecha(f);
  });

  it("aprovarComAjuste: a nova aprovada_com_ajuste com venda_id é a aplicada", async () => {
    const f = await vendidaSemFixo("99.000");
    await abrir(f);
    const r = await comSessao(f.u.id, await envio(f, -20000n));
    const id = (r as { id: string }).id;
    const ver = await lerVersao(id);
    const aj = await comSessao(f.d.id, () => aprovarComAjuste(id, { preco: formatarReais(ver.preco + 5000n), forma: BOLETO2 }));
    expect(aj).toMatchObject({ ok: true, numero: 3 });
    const nova = await lerVersao((aj as { id: string }).id);
    expect(nova).toMatchObject({ status: "aprovada_com_ajuste", vendaId: f.vendaId, tipo: "negociacao_cliente", motivo: MOTIVO, preco: ver.preco + 5000n });
    expect(nova.aplicadaEm).not.toBeNull();
    expect(await lerVersao(id)).toMatchObject({ status: "devolvida", comentario: MOTIVO_SUBSTITUIDA, aplicadaEm: null });
    expect((await lerVenda(f.vendaId)).versaoId).toBe(nova.id);
    expect(await viagem(f.viagemId)).toMatchObject({ status: "vendida", versaoAprovadaId: nova.id });
    expect(await negociacaoDa(f.viagemId)).toMatchObject({ situacao: "aplicada", versaoId: nova.id });
    expect(await aplicadas(f)).toHaveLength(1);
  });

  it("R4 entre o envio e a aprovação: o Diretor recebe a mensagem detalhada e a versão continua aguardando", async () => {
    const f = await vendidaSemFixo("99.000");
    await abrir(f);
    const r = await comSessao(f.u.id, await envio(f, -20000n, { tipo: "boleto", parcelas: 1 }));
    expect(r).toMatchObject({ ok: true, situacao: "diretor" });
    const id = (r as { id: string }).id;
    await db.insert(anexos).values({
      donoTipo: "parcela",
      donoId: f.parcelas[1].id,
      caminho: `parcela/${f.parcelas[1].id}/boleto.pdf`,
      nome: "boleto.pdf",
      mime: "application/pdf",
      tamanho: 100,
      enviadoPor: f.fin.id,
    });
    const venda = await lerVenda(f.vendaId);
    const parcelas = json(await lerParcelas(f.vendaId));
    expect(await comSessao(f.d.id, () => aprovar(id))).toEqual({ ok: false, erro: "Remova o anexo da parcela 2 de 2 antes de aplicar a negociação." });
    expect(await lerVersao(id)).toMatchObject({ status: "aguardando", decididoPor: null, aplicadaEm: null });
    expect(await negociacaoDa(f.viagemId)).toMatchObject({ situacao: "enviada", versaoId: id });
    expect(await lerVenda(f.vendaId)).toEqual(venda);
    expect(json(await lerParcelas(f.vendaId))).toBe(parcelas);
  });

  it.each(["0.000", "99.000"])("R3 (Margem mínima %s): consultor recebe a mensagem sem valores, o Diretor a detalhada; nada gravado", async (margem) => {
    const f = await vendidaSemFixo(margem);
    const cb = await contaBancaria(f.fin.id);
    for (const p of f.parcelas) {
      expect(await comSessao(f.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: hojeEmCuiaba(), valorRecebido: formatarReais(p.valor) }))).toEqual({ ok: true });
    }
    await abrir(f);
    const antes = await versoesDa(f.viagemId);
    const fin = await financeiro(f);
    const r = await comSessao(f.u.id, await envio(f, -100n));
    expect(r).toEqual({ ok: false, erro: R3_CONSULTOR });
    expect(json(r)).not.toMatch(/R\$/);
    const op = await criarUsuarioTeste("operacional");
    expect(await comSessao(op.id, await envio(f, -100n))).toEqual({ ok: false, erro: R3_CONSULTOR });
    const d = await comSessao(f.d.id, await envio(f, -100n));
    expect(d).toMatchObject({ ok: false, erro: expect.stringMatching(/^O novo total \(R\$ .+\) é menor que o já recebido e cancelado \(R\$ .+\)\./) });
    expect(await versoesDa(f.viagemId)).toEqual(antes);
    expect(await negociacaoDa(f.viagemId)).toMatchObject({ situacao: "aberta", versaoId: null });
    expect(await financeiro(f)).toBe(fin);
  });

  it("R10: V3 sem nada mudado em relação à V2 vendida é recusada (as duas Margens)", async () => {
    const f = await vendidaSemFixo("0.000");
    await abrir(f);
    const total = (await lerVenda(f.vendaId)).total;
    const enviar = () => enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "Desconto", valorNegociado: formatarReais(total - 20000n) });
    expect(await comSessao(f.u.id, enviar)).toMatchObject({ ok: true, numero: 2, situacao: "aprovada" });
    await abrir(f);
    const antes = await versoesDa(f.viagemId);
    const R10 = { ok: false, erro: "Nada mudou em relação à versão vendida." };
    expect(await comSessao(f.u.id, enviar)).toEqual(R10);
    const vig = await comSessao(f.d.id, () => regrasVigentes());
    expect((await comSessao(f.d.id, () => salvarRegras({ ...vig.valores, margemMinimaPct: "99.000" }))).ok).toBe(true);
    expect(await comSessao(f.u.id, enviar)).toEqual(R10);
    expect(await versoesDa(f.viagemId)).toEqual(antes);
    const [aberta] = await db.select().from(negociacoes).where(and(eq(negociacoes.viagemId, f.viagemId), eq(negociacoes.situacao, "aberta")));
    expect(aberta).toMatchObject({ versaoId: null });
  });

  it("segunda negociação depois de uma V2 aplicada: aprovar e devolver acham a enviada (não a antiga); motivo padrão da negociação", async () => {
    const f = await vendidaSemFixo("0.000");
    await abrir(f);
    expect(await comSessao(f.u.id, await envio(f, -20000n))).toMatchObject({ ok: true, numero: 2, situacao: "aprovada" });
    const vig = await comSessao(f.d.id, () => regrasVigentes());
    expect((await comSessao(f.d.id, () => salvarRegras({ ...vig.valores, margemMinimaPct: "99.000" }))).ok).toBe(true);
    await abrir(f);
    // Tipo informado sem motivo: depois da venda vale o motivo da negociação aberta.
    const total = (await lerVenda(f.vendaId)).total;
    const r = await comSessao(f.u.id, () =>
      enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "Outro desconto", tipo: "negociacao_cliente", valorNegociado: formatarReais(total - 10000n) }),
    );
    expect(r).toMatchObject({ ok: true, numero: 3, situacao: "diretor" });
    const id = (r as { id: string }).id;
    expect(await lerVersao(id)).toMatchObject({ motivo: MOTIVO });
    expect(await comSessao(f.d.id, () => devolver(id, DEVOLUCAO))).toEqual({ ok: true });
    const emAndamento = async () => (await db.select().from(negociacoes).where(and(eq(negociacoes.viagemId, f.viagemId), inArray(negociacoes.situacao, ["aberta", "enviada"]))));
    expect(await emAndamento()).toMatchObject([{ situacao: "aberta" }]);
    const r2 = await comSessao(f.u.id, await envio(f, -15000n));
    expect(r2).toMatchObject({ ok: true, numero: 4, situacao: "diretor" });
    const id2 = (r2 as { id: string }).id;
    expect(await comSessao(f.d.id, () => aprovar(id2))).toEqual({ ok: true });
    expect(await aplicadas(f)).toHaveLength(2);
    expect((await lerVenda(f.vendaId)).versaoId).toBe(id2);
    expect(await emAndamento()).toEqual([]);
    const ns = await db.select().from(negociacoes).where(eq(negociacoes.viagemId, f.viagemId));
    expect(ns.map((n) => n.situacao).sort()).toEqual(["aplicada", "aplicada"]);
    expect(soma((await lerParcelas(f.vendaId)).map((p) => p.valor))).toBe((await lerVenda(f.vendaId)).total);
  });

  it("desistir com a negociação enviada ao Diretor: R12", async () => {
    const f = await vendidaSemFixo("99.000");
    await abrir(f);
    expect(await comSessao(f.u.id, await envio(f, -20000n))).toMatchObject({ ok: true, situacao: "diretor" });
    expect(await comSessao(f.u.id, () => desistirNegociacao(f.viagemId))).toEqual({ ok: false, erro: MSG_DESISTIR_ENVIADA });
    expect(await negociacaoDa(f.viagemId)).toMatchObject({ situacao: "enviada" });
  });

  it("corrida 1: dois envios dentro da margem — um aprovado, o outro R11; uma aplicação", async () => {
    const f = await vendidaSemFixo("0.000");
    await abrir(f);
    const e = await envio(f, -20000n);
    // Uma sessão só para as duas (o mock de sessão é um global).
    const rs = await comSessao(f.u.id, () => Promise.all([e(), e()]));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.find((r) => r.ok)).toMatchObject({ situacao: "aprovada" });
    expect(rs.find((r) => !r.ok)).toEqual(VENDIDA);
    expect(await aplicadas(f)).toHaveLength(1);
    expect(soma((await lerParcelas(f.vendaId)).map((p) => p.valor))).toBe((await lerVenda(f.vendaId)).total);
  }, 60_000);

  it("corrida 2: duas aprovações da mesma versão — uma ok, a outra MSG_JA_DECIDIDO; uma aplicação", async () => {
    const f = await vendidaSemFixo("99.000");
    await abrir(f);
    const id = ((await comSessao(f.u.id, await envio(f, -20000n))) as { id: string }).id;
    const rs = await comSessao(f.d.id, () => Promise.all([aprovar(id), aprovar(id)]));
    expect(rs).toContainEqual({ ok: true });
    expect(rs).toContainEqual({ ok: false, erro: MSG_JA_DECIDIDO });
    expect(await aplicadas(f)).toHaveLength(1);
    expect(soma((await lerParcelas(f.vendaId)).map((p) => p.valor))).toBe((await lerVenda(f.vendaId)).total);
  }, 60_000);

  it("corrida 3: baixa da parcela 2 junto da aprovação de uma V2 maior — Σ parcelas = total, a parcela 1 intacta", async () => {
    const f = await vendidaSemFixo("99.000");
    const cb = await contaBancaria(f.fin.id);
    const [p1, p2] = f.parcelas;
    expect(await comSessao(f.fin.id, () => baixarParcela(p1.id, { contaBancariaId: cb, recebidaEm: hojeEmCuiaba(), valorRecebido: formatarReais(p1.valor) }))).toEqual({ ok: true });
    const recebida = (await lerParcelas(f.vendaId))[0];
    await abrir(f);
    // Total maior e mesma forma: a baixa vencedora nunca leva a R3.
    const id = ((await comSessao(f.u.id, await envio(f, 50000n))) as { id: string }).id;
    const [baixa, aprovacao] = await comSessao(f.d.id, () =>
      Promise.all([baixarParcela(p2.id, { contaBancariaId: cb, recebidaEm: hojeEmCuiaba(), valorRecebido: formatarReais(p2.valor) }), aprovar(id)]),
    );
    expect(aprovacao).toEqual({ ok: true });
    const ps = await lerParcelas(f.vendaId);
    expect(soma(ps.map((p) => p.valor))).toBe((await lerVenda(f.vendaId)).total);
    expect(ps.find((p) => p.id === p1.id)).toEqual(recebida);
    const p2depois = ps.find((p) => p.id === p2.id)!;
    // Ou a baixa venceu (a 2 recebida pelo valor antigo e o novo total numa parcela nova), ou a aprovação venceu
    // (a 2 alterada em aberto antes da baixa).
    const baixaVenceu = p2depois.status === "recebida" && p2depois.valor === p2.valor;
    if (baixaVenceu) {
      expect(baixa).toEqual({ ok: true });
      expect(ps.length).toBeGreaterThan(2);
    } else {
      expect(p2depois.valor).not.toBe(p2.valor);
      // A baixa perdedora acha a linha nova (o valor antigo agora difere: pede a observação), ou não acha a parcela.
      // A cancelada fica coberta por segurança: a aplicação pode cancelar a parcela em aberto.
      expect(baixa.ok).toBe(false);
      expect([PARCELA_NAO_ENCONTRADA.erro, MSG_DIFERENCA_RECEBIDA, MSG_PARCELA_CANCELADA]).toContain((baixa as { erro: string }).erro);
    }
    expect(await aplicadas(f)).toHaveLength(1);
  }, 60_000);

  it("corrida 4: baixa do pagamento do passeio junto da aprovação que retira o passeio — retirada paga ou cancelada sem baixa; a ponte fecha", async () => {
    const f = await vendidaSemFixo("99.000");
    const cb = await contaBancaria(f.fin.id);
    await abrir(f);
    expect(await comSessao(f.u.id, () => removerItem(f.passeio.itemId))).toEqual({ ok: true });
    const id = ((await comSessao(f.u.id, await envio(f, -20000n))) as { id: string }).id;
    const [baixa, aprovacao] = await comSessao(f.d.id, () =>
      Promise.all([baixarPagamento(f.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "500,00", contaBancariaId: cb }), aprovar(id)]),
    );
    expect(aprovacao).toEqual({ ok: true });
    const [conta] = await db.select().from(contasPagar).where(eq(contasPagar.id, f.passeio.id));
    const linhas = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, f.passeio.id));
    expect(conta.retiradaVersaoId).toBe(id);
    if (baixa.ok) {
      expect(conta).toMatchObject({ status: "paga", previstoVendaBrl: 0n });
      expect(linhas).toHaveLength(1);
      expect(linhas[0]).toMatchObject({ status: "pago" });
    } else {
      expect(conta.status).toBe("cancelada");
      expect([MSG_CONTA_CANCELADA, PAGAMENTO_NAO_ENCONTRADO.erro]).toContain(baixa.erro);
      expect(linhas.every((l) => l.status !== "pago")).toBe(true);
    }
    expect(await aplicadas(f)).toHaveLength(1);
    await ponteFecha(f);
  }, 60_000);
});

describe("conferência da negociação pelo financeiro (§6.9)", () => {
  beforeEach(limparBanco);

  const BOLETO2: FormaPagamento = { tipo: "boleto", parcelas: 2 };
  const NOTA = "Conferi as parcelas e as contas";
  const lerVenda = async (id: string) => (await db.select().from(vendas).where(eq(vendas.id, id)))[0];
  const versoesDa = (viagemId: string) => db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, viagemId)).orderBy(asc(versoesPrecificacao.numero));
  const abertas = async (vendaId: string) =>
    (await db.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, vendaId)).orderBy(asc(parcelasReceber.numero))).filter((p) => p.status === "a_receber");

  /** `vendida()` (ou a completar) com custo fixo zero e a Margem mínima 0: a negociação é aprovada sem o Diretor. */
  async function vendidaAutomatica(o: { aCompletar?: boolean } = {}) {
    const f = await vendida({ regras: { custoFixoMensal: "0" }, ...o });
    const vig = await comSessao(f.d.id, () => regrasVigentes());
    const g = await comSessao(f.d.id, () => salvarRegras({ ...vig.valores, margemMinimaPct: "0.000" }));
    if (!g.ok) throw new Error(g.erro);
    return f;
  }

  /** Abre a negociação e envia com o total da venda + `delta` (centavos): aprovada e aplicada. Devolve a versão. */
  async function negociarEAplicar(f: Fixture, delta: bigint): Promise<string> {
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const total = (await lerVenda(f.vendaId)).total;
    const r = await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "Pedido do cliente", valorNegociado: formatarReais(total + delta) }));
    expect(r).toMatchObject({ ok: true, situacao: "aprovada" });
    return (r as { id: string }).id;
  }

  it("consultor e operacional: Sem permissão, nada gravado", async () => {
    const f = await vendidaAutomatica();
    const id = await negociarEAplicar(f, -20000n);
    const op = await criarUsuarioTeste("operacional");
    for (const uid of [f.u.id, op.id]) expect(await comSessao(uid, () => conferirNegociacao(id, { nota: NOTA }))).toEqual({ ok: false, erro: "Sem permissão" });
    expect((await versoesDa(f.viagemId)).find((v) => v.id === id)).toMatchObject({ conferidaEm: null, conferidaPor: null, notaConferencia: null });
  }, 60_000);

  it("conferir a V3 confere também a V2 com o mesmo carimbo; a nota fica na V3; auditado; de novo: já conferida", async () => {
    const f = await vendidaAutomatica();
    const v2 = await negociarEAplicar(f, -20000n);
    const v3 = await negociarEAplicar(f, -15000n);
    expect(await comSessao(f.fin.id, () => conferirNegociacao(v3, { nota: "a".repeat(501) }))).toMatchObject({ ok: false, erro: MSG_NOTA_CONFERENCIA });
    expect(await comSessao(f.fin.id, () => conferirNegociacao(v3, { nota: `  ${NOTA}  ` }))).toEqual({ ok: true });
    const vs = await versoesDa(f.viagemId);
    const [a, b] = [vs.find((v) => v.id === v2)!, vs.find((v) => v.id === v3)!];
    expect(b).toMatchObject({ conferidaPor: f.fin.id, notaConferencia: NOTA });
    expect(a).toMatchObject({ conferidaPor: f.fin.id, notaConferencia: null });
    expect(b.conferidaEm).toBeInstanceOf(Date);
    expect(a.conferidaEm).toEqual(b.conferidaEm);
    // A V1 (revisão interna da venda) não é marcada.
    expect(vs[0]).toMatchObject({ numero: 1, conferidaEm: null });
    // Nenhuma aplicada fica a conferir (o predicado da fatura e da conciliação).
    expect(vs.filter((v) => v.aplicadaEm !== null && v.conferidaEm === null)).toEqual([]);
    // A aplicação também audita as versões: aqui só as entradas da conferência.
    const aud = (await db.select().from(auditoria).where(and(eq(auditoria.tabela, "versoes_precificacao"), inArray(auditoria.registroId, [v2, v3])))).filter(
      (x) => (x.depois as Record<string, unknown> | null)?.conferidaPor === f.fin.id,
    );
    expect(aud).toHaveLength(2);
    expect(aud.find((x) => x.registroId === v3)).toMatchObject({ usuarioId: f.fin.id, acao: "alterar", antes: { conferidaEm: null, notaConferencia: null }, depois: { notaConferencia: NOTA } });
    expect(await comSessao(f.fin.id, () => conferirNegociacao(v2, {}))).toEqual({ ok: false, erro: MSG_NEGOCIACAO_CONFERIDA });
  }, 90_000);

  it("vencimentos (N14): fora de ordem, antes do aceite e conjunto diferente recusados sem gravar; válido grava só o vencimento", async () => {
    const f = await vendidaAutomatica();
    const id = await negociarEAplicar(f, -20000n);
    const [p1, p2] = await abertas(f.vendaId);
    expect(p2).toBeDefined();
    const conferir = (parcelas: { id: string; vencimento: string }[]) => comSessao(f.fin.id, () => conferirNegociacao(id, { parcelas }));
    expect(await conferir([{ id: p1.id, vencimento: "2027-02-10" }, { id: p2.id, vencimento: "2027-01-10" }])).toMatchObject({ ok: false, erro: MSG_ORDEM_VENCIMENTOS });
    expect(await conferir([{ id: p1.id, vencimento: "2026-11-01" }, { id: p2.id, vencimento: "2027-01-10" }])).toMatchObject({ ok: false, erro: MSG_VENCIMENTO_ANTES_DO_ACEITE });
    expect(await conferir([{ id: p1.id, vencimento: "2027-01-10" }])).toMatchObject({ ok: false, erro: MSG_PARCELAS_MUDARAM });
    expect(await abertas(f.vendaId)).toEqual([p1, p2]);
    expect((await versoesDa(f.viagemId)).find((v) => v.id === id)!.conferidaEm).toBeNull();

    expect(await conferir([{ id: p2.id, vencimento: "2027-02-15" }, { id: p1.id, vencimento: "2027-01-15" }])).toEqual({ ok: true });
    const depois = await abertas(f.vendaId);
    expect(depois).toEqual([
      { ...p1, vencimento: "2027-01-15" },
      { ...p2, vencimento: "2027-02-15" },
    ]);
    expect((await versoesDa(f.viagemId)).find((v) => v.id === id)!.conferidaEm).toBeInstanceOf(Date);
    const aud = await db.select().from(auditoria).where(and(eq(auditoria.tabela, "parcelas_receber"), eq(auditoria.registroId, p1.id)));
    expect(aud.at(-1)).toMatchObject({ usuarioId: f.fin.id, antes: { vencimento: p1.vencimento }, depois: { vencimento: "2027-01-15" } });
    // O primeiro vencimento da venda acompanha a primeira parcela em aberto, auditado.
    const vendaAntes = (await db.select().from(auditoria).where(and(eq(auditoria.tabela, "vendas"), eq(auditoria.registroId, f.vendaId)))).at(-1);
    expect((await lerVenda(f.vendaId)).primeiroVencimento).toBe("2027-01-15");
    expect(vendaAntes).toMatchObject({ usuarioId: f.fin.id, antes: { primeiroVencimento: p1.vencimento }, depois: { primeiroVencimento: "2027-01-15" } });
  }, 90_000);

  it("venda a completar: vencimentos vão para Venda a completar; sem eles, a conferência só registra", async () => {
    const f = await vendidaAutomatica({ aCompletar: true });
    const id = await negociarEAplicar(f, -20000n);
    const ps = await abertas(f.vendaId);
    const parcelas = ps.map((p) => ({ id: p.id, vencimento: p.vencimento }));
    expect(await comSessao(f.fin.id, () => conferirNegociacao(id, { parcelas }))).toMatchObject({ ok: false, erro: MSG_VENCIMENTOS_NA_VENDA_A_COMPLETAR });
    expect((await versoesDa(f.viagemId)).find((v) => v.id === id)!.conferidaEm).toBeNull();
    expect(await comSessao(f.fin.id, () => conferirNegociacao(id, {}))).toEqual({ ok: true });
    expect((await versoesDa(f.viagemId)).find((v) => v.id === id)!.conferidaEm).toBeInstanceOf(Date);
    expect(await abertas(f.vendaId)).toEqual(ps);
    expect((await lerVenda(f.vendaId)).conferidaEm).toBeNull();
  }, 90_000);

  it("negociação antes da venda: aviso 'antes da venda' com os totais ao cliente; conferir tira o aviso", async () => {
    const u = await criarUsuarioTeste("consultor");
    const d = await criarUsuarioTeste("diretor");
    const fin = await criarUsuarioTeste("fin_estrategico");
    const vig = await comSessao(d.id, () => regrasVigentes());
    expect((await comSessao(d.id, () => salvarRegras({ ...vig.valores, custoFixoMensal: "0", margemMinimaPct: "0.000" }))).ok).toBe(true);
    const c = await comSessao(u.id, () => salvarCliente({ ...souza, titular: { ...souza.titular, cpf: cpfDeTeste() } }));
    if (!c.ok) throw new Error(c.erro);
    const pessoas = (await comSessao(u.id, () => obterCliente(c.id)))!.pessoas.map((p) => p.id);
    const o = await comSessao(u.id, () => criarOrcamento({ clienteId: c.id, destino: "Itália", inicio: "2027-08-14", fim: "2027-08-24", passageiros: pessoas }));
    if (!o.ok) throw new Error(o.erro);
    const roma = await fornecedor(u.id, "Roma Tours", "net", ["Passeio guiado"]);
    await cotacao(u.id, await item(u.id, o.id, { servico: "Coliseu", cidade: "Roma" }), { valor: "5.000,00", fornecedorId: roma });
    const e1 = await comSessao(u.id, () => enviarParaAprovacao(o.id, { forma: BOLETO2, alteracao: "Primeira versão" }));
    if (!e1.ok) throw new Error(e1.erro);
    expect(await comSessao(d.id, () => aprovar(e1.id))).toEqual({ ok: true });
    const [v1] = await versoesDa(o.id);
    const antes = BigInt((v1.resultado as { precoCliente: string }).precoCliente);
    expect((await comSessao(u.id, () => registrarNegociacao(o.id, MOTIVO))).ok).toBe(true);
    const r = await comSessao(u.id, () =>
      enviarParaAprovacao(o.id, { forma: BOLETO2, alteracao: "", tipo: "negociacao_cliente", motivo: MOTIVO, valorNegociado: formatarReais(antes - 10000n) }),
    );
    expect(r).toMatchObject({ ok: true, numero: 2, situacao: "aprovada" });
    const v2 = (r as { id: string }).id;
    const avisos = await comSessao(fin.id, () => avisosDeNegociacoes());
    expect(avisos).toEqual([
      {
        chave: `negociacao_a_conferir:${v2}`,
        tipo: "negociacao_a_conferir",
        titulo: `Negociação a conferir: ${o.codigo} (V2)`,
        detalhe: `Aprovada sem o Diretor · antes da venda · total de ${formatarReais(antes)} para ${formatarReais(antes - 10000n)}`,
        passo: "Conferir a negociação",
        setor: "Financeiro",
        href: "/financeiro/negociacoes",
        dispensavel: true,
      },
    ]);
    // Sem venda: nenhuma parcela a conferir.
    expect(await comSessao(fin.id, () => conferirNegociacao(v2, { parcelas: [{ id: v2, vencimento: "2027-01-10" }] }))).toMatchObject({ ok: false, erro: MSG_PARCELAS_MUDARAM });
    expect(await comSessao(fin.id, () => conferirNegociacao(v2, { parcelas: [] }))).toEqual({ ok: true });
    expect(await comSessao(fin.id, () => avisosDeNegociacoes())).toEqual([]);
  }, 60_000);
});

describe("leituras: comparação, versões, lista a conferir e prévia (Task 17)", () => {
  beforeEach(limparBanco);

  const BOLETO2: FormaPagamento = { tipo: "boleto", parcelas: 2 };
  const R4_DIRETOR = "Remova o anexo da parcela 2 de 2 antes de aplicar a negociação.";
  /** Chaves da camada estratégica que consultor e operacional nunca recebem (em qualquer nível). */
  const PROIBIDAS = ["custo", "imposto", "taxa", "final", "finalPct", "margemMinimaPct", "estrategico", "margem", "aplicacao", "resultado"];

  /** Todas as chaves do objeto, em qualquer nível (arrays inclusive). */
  function chaves(x: unknown, out = new Set<string>()): Set<string> {
    if (Array.isArray(x)) for (const y of x) chaves(y, out);
    else if (x && typeof x === "object" && !(x instanceof Date)) {
      for (const [k, v] of Object.entries(x)) {
        out.add(k);
        chaves(v, out);
      }
    }
    return out;
  }
  const semChavesProibidas = (rotulo: string, x: unknown) => {
    const achadas = [...chaves(x)].filter((k) => PROIBIDAS.includes(k));
    expect([rotulo, achadas]).toEqual([rotulo, []]);
  };

  const lerVenda = async (id: string) => (await db.select().from(vendas).where(eq(vendas.id, id)))[0];
  const versoesDa = (viagemId: string) => db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, viagemId)).orderBy(asc(versoesPrecificacao.numero));

  async function vendidaComMargem(margem: string) {
    const f = await vendida({ regras: { custoFixoMensal: "0" } });
    const vig = await comSessao(f.d.id, () => regrasVigentes());
    const g = await comSessao(f.d.id, () => salvarRegras({ ...vig.valores, margemMinimaPct: margem }));
    if (!g.ok) throw new Error(g.erro);
    return f;
  }

  /** Abre, muda o passeio (450,00) e envia com o total da venda + `delta`. */
  async function negociar(f: Fixture, delta: bigint, forma: FormaPagamento = BOLETO2) {
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const cot = await cotacaoDoItem(f.passeio.itemId!);
    const c = await comSessao(f.u.id, () => salvarCotacao(f.passeio.itemId!, { moeda: "BRL", valor: "450,00", fornecedorId: f.fornecedores.roma }, cot.id));
    expect(c.ok).toBe(true);
    const total = (await lerVenda(f.vendaId)).total;
    const r = await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma, alteracao: "Pedido do cliente", valorNegociado: formatarReais(total + delta) }));
    if (!r.ok) throw new Error(r.erro);
    return r as { ok: true; id: string; numero: number; situacao: string };
  }

  it("comparação: consultor e operacional sem a camada estratégica (varredura de chaves); Σ preço no pacote = preço; Diretor com a diferença da final", async () => {
    const f = await vendidaComMargem("0.000");
    const r = await negociar(f, -20000n);
    expect(r).toMatchObject({ numero: 2, situacao: "aprovada" });
    const [v1, v2] = await versoesDa(f.viagemId);
    const op = await criarUsuarioTeste("operacional");
    for (const [perfil, uid] of [["consultor", f.u.id], ["operacional", op.id]] as const) {
      const c = (await comSessao(uid, () => compararVersoes(f.viagemId, 1, 2)))!;
      expect(c).not.toHaveProperty("estrategico");
      semChavesProibidas(`${perfil}: compararVersoes`, c);
      expect(c.de).toMatchObject({ numero: 1, tipo: "revisao_interna", forma: "Boleto em 2x" });
      expect(c.para).toMatchObject({ numero: 2, tipo: "negociacao_cliente", precoCliente: (v2.resultado as { precoCliente: string }).precoCliente });
      const soma = c.itens.reduce((a, i) => a + (i.precoNoPacote[1] ? BigInt(i.precoNoPacote[1]) : 0n), 0n);
      expect(soma).toBe(v2.preco);
      expect(c.itens.reduce((a, i) => a + (i.precoNoPacote[0] ? BigInt(i.precoNoPacote[0]) : 0n), 0n)).toBe(v1.preco);
      const passeio = c.itens.find((i) => i.itemId === f.passeio.itemId)!;
      expect(passeio).toMatchObject({ situacao: "mudou", campos: ["valor"], servico: "Coliseu", fornecedor: ["Roma Tours", "Roma Tours"] });
      const aereo = c.itens.find((i) => i.tipo === "Aéreo")!;
      expect(aereo.precoNoPacote).toEqual([null, null]);
      expect(c.itens.find((i) => i.tipo === "Hotelaria")).toMatchObject({ situacao: "igual", diarias: [3, 3] });
    }
    const d = (await comSessao(f.d.id, () => compararVersoes(f.viagemId, 1, 2)))!;
    const final = (x: typeof v1) => BigInt((x.resultado as { final: string }).final);
    expect(d.estrategico!.diferencaFinal).toBe((final(v2) - final(v1)).toString());
    expect(d.estrategico!.de.finalPct).toBe((v1.resultado as { finalPct: string }).finalPct);
    expect(await comSessao(f.fin.id, () => compararVersoes(f.viagemId, 1, 2))).toHaveProperty("estrategico");
    // Números inválidos ou inexistentes; viagem inválida.
    for (const [a, b] of [[0, 2], [1, 9], [1.5, 2], [Number.NaN, 2]]) expect(await comSessao(f.u.id, () => compararVersoes(f.viagemId, a, b))).toBeNull();
    expect(await comSessao(f.u.id, () => compararVersoes("x", 1, 2))).toBeNull();
    expect(await comSessao(f.u.id, () => comparacaoPadrao(f.viagemId))).toEqual({ de: 1, para: 2 });
  }, 90_000);

  it("versões da ficha: selos para todos, sem margemMinimaPct para consultor; tipo e motivo sugeridos; negociação em andamento", async () => {
    const f = await vendidaComMargem("0.000");
    await negociar(f, -20000n);
    const op = await criarUsuarioTeste("operacional");
    for (const [perfil, uid] of [["consultor", f.u.id], ["operacional", op.id]] as const) {
      const ficha = (await comSessao(uid, () => obterPrecificacao(f.viagemId)))!;
      semChavesProibidas(`${perfil}: obterPrecificacao`, ficha.versoes);
      for (const v of ficha.versoes) expect(v).not.toHaveProperty("margemMinimaPct");
      expect(ficha.versoes[0]).toMatchObject({
        numero: 2,
        tipo: "negociacao_cliente",
        motivo: MOTIVO,
        aprovadaAutomaticamente: true,
        depoisDaVenda: true,
        aplicadaEm: expect.any(String),
        conferida: null,
      });
      expect(ficha.versoes[1]).toMatchObject({ numero: 1, tipo: "revisao_interna", depoisDaVenda: false, aplicadaEm: null });
      expect(ficha).toMatchObject({ tipoSugerido: "negociacao_cliente", motivoSugerido: null, negociacao: null });
    }
    // Conferida: o nome de quem conferiu.
    const v2 = (await versoesDa(f.viagemId))[1].id;
    expect(await comSessao(f.fin.id, () => conferirNegociacao(v2, {}))).toEqual({ ok: true });
    const conferida = (await comSessao(f.u.id, () => obterPrecificacao(f.viagemId)))!.versoes[0].conferida;
    expect(conferida).toEqual({ por: "Teste fin_operacional", em: expect.any(String) });
    // Negociação aberta: o motivo e quem abriu.
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, "Cliente quer outro hotel em Roma"))).toEqual({ ok: true });
    const ficha = (await comSessao(op.id, () => obterPrecificacao(f.viagemId)))!;
    expect(ficha).toMatchObject({
      tipoSugerido: "negociacao_cliente",
      motivoSugerido: "Cliente quer outro hotel em Roma",
      negociacao: { situacao: "aberta", motivo: "Cliente quer outro hotel em Roma", abertaPor: "Teste consultor", abertaEm: expect.any(String), passageiros: null },
    });
  }, 90_000);

  it("lista a conferir: consultor e operacional recusados; duas versões a conferir na viagem → uma linha (a mais recente); detalhe; conferidas", async () => {
    const f = await vendidaComMargem("0.000");
    const op = await criarUsuarioTeste("operacional");
    for (const uid of [f.u.id, op.id]) {
      await expect(comSessao(uid, () => negociacoesAConferir("a_conferir"))).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(uid, () => negociacoesAConferir("conferidas"))).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(uid, () => detalheDaConferencia(f.vendaId))).rejects.toBeInstanceOf(ErroAcesso);
    }
    const r2 = await negociar(f, -20000n);
    const total2 = (await lerVenda(f.vendaId)).total;
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const r3 = await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "x", valorNegociado: formatarReais(total2 - 5000n) }));
    expect(r3).toMatchObject({ ok: true, numero: 3, situacao: "aprovada" });
    const v3 = (r3 as { id: string }).id;

    const lista = await comSessao(f.fin.id, () => negociacoesAConferir("a_conferir"));
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({
      versaoId: v3,
      viagemId: f.viagemId,
      numero: 3,
      depoisDaVenda: true,
      aprovadaAutomaticamente: true,
      enviadoPor: "Teste consultor",
      motivo: MOTIVO,
      totalDe: total2.toString(),
      totalPara: (total2 - 5000n).toString(),
      conferida: null,
    });
    expect(lista[0].codigo).toMatch(/^ECL-\d{4}-\d{2}$/);
    expect(await comSessao(f.fin.id, () => negociacoesAConferir("conferidas"))).toEqual([]);

    const det = (await comSessao(f.d.id, () => detalheDaConferencia(v3)))!;
    expect(det.linha.versaoId).toBe(v3);
    expect(det.comparacao!.de.numero).toBe(2);
    expect(det.comparacao!.estrategico).toBeDefined();
    expect(det.aplicacao).toMatchObject({ totalAntes: total2.toString(), totalDepois: (total2 - 5000n).toString() });
    expect(det.venda).toMatchObject({ aCompletar: false, aceiteEm: "2026-11-20" });
    expect(det.venda!.parcelasEmAberto).toHaveLength(2);
    // Sem fatura emitida: nenhuma pendência (a falta de fatura aparece na fila "Para faturar").
    expect(det.pendencias).toEqual([]);
    expect(det.linha.pendencias).toBe(det.pendencias.length);
    // Versão que não é negociação (a V1) ou id inválido: nulo.
    const v1 = (await versoesDa(f.viagemId))[0].id;
    expect(await comSessao(f.d.id, () => detalheDaConferencia(v1))).toBeNull();
    expect(await comSessao(f.d.id, () => detalheDaConferencia("x"))).toBeNull();

    expect(await comSessao(f.fin.id, () => conferirNegociacao(v3, {}))).toEqual({ ok: true });
    expect(await comSessao(f.fin.id, () => negociacoesAConferir("a_conferir"))).toEqual([]);
    const conferidas = await comSessao(f.fin.id, () => negociacoesAConferir("conferidas"));
    expect(conferidas.map((l) => [l.versaoId, l.conferida?.por])).toEqual([[v3, "Teste fin_operacional"]]);
    expect(r2.id).not.toBe(v3);
  }, 120_000);

  /** A pendência de fatura desatualizada do detalhe da versão e a contagem da linha na lista (têm de bater). */
  async function pendenciaDeFatura(f: Fixture, versaoId: string, aba: "a_conferir" | "conferidas" = "a_conferir") {
    const det = (await comSessao(f.fin.id, () => detalheDaConferencia(versaoId)))!;
    const linha = (await comSessao(f.fin.id, () => negociacoesAConferir(aba))).find((l) => l.versaoId === versaoId)!;
    expect(linha.pendencias).toBe(det.pendencias.length);
    expect(det.linha.pendencias).toBe(det.pendencias.length);
    return { det, fatura: det.pendencias.filter((p) => p.tipo === "fatura_desatualizada") };
  }
  const faturaAtiva = async (vendaId: string) => (await db.select().from(faturas).where(and(eq(faturas.vendaId, vendaId), isNull(faturas.canceladaEm))))[0];

  it("fatura desatualizada: segue a fatura ativa de hoje (V2 muda o total → aparece; fatura cancelada → some; nova fatura desatualizada de novo → volta)", async () => {
    const f = await vendidaComMargem("0.000");
    expect(await comSessao(f.fin.id, () => emitirFatura(f.vendaId))).toEqual({ ok: true, numero: 1405 });
    const r2 = await negociar(f, -20000n);
    expect(r2.situacao).toBe("aprovada");
    // (a) Fatura ativa e V2 que muda o total: a pendência aparece, na lista e no detalhe.
    const a = await pendenciaDeFatura(f, r2.id);
    expect(a.det.aplicacao!.faturaEmitida).toBe(true);
    expect(a.fatura).toEqual([{ tipo: "fatura_desatualizada", texto: "Fatura emitida desatualizada: Reemitir" }]);
    // (b) A fatura cancelada antes de conferir: a pendência some (o resumo gravado continua dizendo que havia fatura).
    const f1 = (await faturaAtiva(f.vendaId))!;
    expect(await comSessao(f.fin.id, () => cancelarFatura(f1.id, "Emitida antes da negociação"))).toEqual({ ok: true, numero: 1405 });
    const b = await pendenciaDeFatura(f, r2.id);
    expect(b.det.aplicacao!.faturaEmitida).toBe(true);
    expect(b.fatura).toEqual([]);
    expect(b.det.pendencias.length).toBe(a.det.pendencias.length - 1);
    // Conferida a V2, uma nova fatura (retrato de hoje) e uma V3 que muda o total: a pendência volta, pela fatura nova.
    expect(await comSessao(f.fin.id, () => conferirNegociacao(r2.id, {}))).toEqual({ ok: true });
    expect(await comSessao(f.fin.id, () => emitirFatura(f.vendaId))).toEqual({ ok: true, numero: 1406 });
    expect((await pendenciaDeFatura(f, r2.id, "conferidas")).fatura).toEqual([]);
    const r3 = await negociar(f, -10000n);
    expect(r3.situacao).toBe("aprovada");
    expect((await pendenciaDeFatura(f, r3.id)).fatura).toEqual([{ tipo: "fatura_desatualizada", texto: "Fatura emitida desatualizada: Reemitir" }]);
  }, 180_000);

  it("fatura desatualizada: V2 que muda só os passageiros (total, forma e parcelas iguais) não deixa a fatura desatualizada", async () => {
    const f = await vendidaComMargem("0.000");
    expect(await comSessao(f.fin.id, () => emitirFatura(f.vendaId))).toEqual({ ok: true, numero: 1405 });
    const antes = await lerVenda(f.vendaId);
    const atuais = (await db.select().from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, f.viagemId))).map((p) => p.pessoaId);
    expect(atuais.length).toBeGreaterThan(1);
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    expect(await comSessao(f.u.id, () => definirPassageirosDaNegociacao(f.viagemId, atuais.slice(0, -1)))).toEqual({ ok: true });
    const r = await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "x", valorNegociado: formatarReais(antes.total) }));
    expect(r).toMatchObject({ ok: true, situacao: "aprovada" });
    expect((await lerVenda(f.vendaId)).total).toBe(antes.total);
    // (c) O resumo gravado diz que havia fatura, mas o retrato não mudou: sem pendência.
    const c = await pendenciaDeFatura(f, (r as { id: string }).id);
    expect(c.det.aplicacao!.faturaEmitida).toBe(true);
    expect(c.det.aplicacao!.passageirosSaem).toHaveLength(1);
    expect(c.fatura).toEqual([]);
  }, 120_000);

  it("pendência da conferência: passeio pago e retirado na negociação → reembolso com a conta pré-escolhida", async () => {
    const f = await vendidaComMargem("0.000");
    const cb = await contaBancaria(f.fin.id);
    const pago = await comSessao(f.fin.id, () => baixarPagamento(f.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "500,00", contaBancariaId: cb }));
    expect(pago).toEqual({ ok: true });
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    expect(await comSessao(f.u.id, () => removerItem(f.passeio.itemId!))).toEqual({ ok: true });
    const total = (await lerVenda(f.vendaId)).total;
    const r = await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "x", valorNegociado: formatarReais(total - 50000n) }));
    expect(r).toMatchObject({ ok: true, situacao: "aprovada" });
    const det = (await comSessao(f.fin.id, () => detalheDaConferencia((r as { id: string }).id)))!;
    const reembolso = det.pendencias.find((p) => p.tipo === "reembolso");
    expect(reembolso).toMatchObject({
      tipo: "reembolso",
      fornecedor: "Roma Tours",
      valor: "50000",
      contaId: f.passeio.id,
      href: `/financeiro/reembolsos?nova=1&viagem=${f.viagemId}&conta=${f.passeio.id}`,
    });
    // Só no banco: nenhum estorno do cartão.
    expect(det.pendencias.filter((p) => p.tipo === "estorno_cartao")).toEqual([]);
    const linha = (await comSessao(f.fin.id, () => negociacoesAConferir("a_conferir")))[0];
    expect(linha.pendencias).toBe(det.pendencias.length);
    expect(linha.pendencias).toBeGreaterThan(0);
  }, 90_000);

  /** Abre a negociação, aplica `mexer` e envia com o total da venda − 500,00 (dentro da Margem mínima de 0%). */
  async function enviarRetirando(f: Fixture, mexer: () => Promise<void>, forma: FormaPagamento = BOLETO2) {
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    await mexer();
    const total = (await lerVenda(f.vendaId)).total;
    const r = await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma, alteracao: "x", valorNegociado: formatarReais(total - 50000n) }));
    expect(r).toMatchObject({ ok: true, situacao: "aprovada" });
    return (await comSessao(f.fin.id, () => detalheDaConferencia((r as { id: string }).id)))!;
  }
  const hotelNoCartao = async (f: Fixture) => {
    const cb = await contaBancaria(f.fin.id);
    const k = await cartaoCorporativo(f.fin.id, cb);
    expect(await comSessao(f.fin.id, () => definirFormaFornecedor(f.hotel.id, { tipo: "cartao_corporativo", vencimento: "2027-07-10", cartaoId: k }))).toEqual({ ok: true });
    const linhas = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, f.hotel.id));
    expect(linhas.every((l) => l.faturaCartaoId !== null && l.status === "a_pagar")).toBe(true);
    return { cb, noCartao: linhas.reduce((t, l) => t + l.valorBrlPrevisto, 0n) };
  };

  it("pendência da conferência: hotel retirado com a linha no cartão (fatura aberta, nada pago) → 'peça o estorno', sem reembolso", async () => {
    const f = await vendidaComMargem("0.000");
    const { noCartao } = await hotelNoCartao(f);
    const det = await enviarRetirando(f, async () => {
      expect(await comSessao(f.u.id, () => removerItem(f.hotel.itemId!))).toEqual({ ok: true });
    });
    expect(det.aplicacao!.contasRetiradas).toEqual([{ fornecedor: "Palazzo Hotels", pago: "0", noCartao: true, noCartaoValor: noCartao.toString(), pagoNoBanco: "0", contaId: f.hotel.id }]);
    expect(det.pendencias.filter((p) => p.tipo === "estorno_cartao" || p.tipo === "reembolso")).toEqual([
      {
        tipo: "estorno_cartao",
        fornecedor: "Palazzo Hotels",
        valor: noCartao.toString(),
        texto: `Palazzo Hotels: linha no cartão de item retirado (${formatarReais(noCartao)}): peça o estorno`,
      },
    ]);
  }, 90_000);

  it("pendência da conferência: passeio pago no banco e hotel no cartão, os dois retirados → reembolso com a conta e estorno", async () => {
    const f = await vendidaComMargem("0.000");
    const { cb, noCartao } = await hotelNoCartao(f);
    expect(await comSessao(f.fin.id, () => baixarPagamento(f.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "500,00", contaBancariaId: cb }))).toEqual({ ok: true });
    const det = await enviarRetirando(f, async () => {
      expect(await comSessao(f.u.id, () => removerItem(f.hotel.itemId!))).toEqual({ ok: true });
      expect(await comSessao(f.u.id, () => removerItem(f.passeio.itemId!))).toEqual({ ok: true });
    });
    const tipos = det.pendencias.filter((p) => p.tipo === "estorno_cartao" || p.tipo === "reembolso");
    expect(tipos).toHaveLength(2);
    expect(tipos).toContainEqual(expect.objectContaining({ tipo: "estorno_cartao", fornecedor: "Palazzo Hotels", valor: noCartao.toString() }));
    expect(tipos).toContainEqual(
      expect.objectContaining({
        tipo: "reembolso",
        fornecedor: "Roma Tours",
        valor: "50000",
        contaId: f.passeio.id,
        href: `/financeiro/reembolsos?nova=1&viagem=${f.viagemId}&conta=${f.passeio.id}`,
      }),
    );
  }, 90_000);

  it("pendência da conferência: passageiro novo sem passaporte (link do cliente) e parcela nova com vencimento provisório", async () => {
    const f = await vendidaComMargem("0.000");
    const v = await viagem(f.viagemId);
    const atuais = (await db.select().from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, f.viagemId))).map((p) => p.pessoaId);
    const [nova] = await db.insert(pessoas).values({ clienteId: v.clienteId, ordem: 99, nome: "Ana Souza Nova" }).returning();
    const det = await enviarRetirando(
      f,
      async () => {
        expect(await comSessao(f.u.id, () => definirPassageirosDaNegociacao(f.viagemId, [...atuais, nova.id]))).toEqual({ ok: true });
      },
      { tipo: "boleto", parcelas: 3 },
    );
    expect(det.pendencias).toContainEqual({
      tipo: "passageiro_sem_documento",
      nome: "Ana Souza Nova",
      href: `/clientes/${v.clienteId}`,
      texto: "Ana Souza Nova: falta o documento (a fatura espera)",
    });
    const novas = det.aplicacao!.parcelasDepois.filter((p) => p.id === null);
    expect(novas.length).toBeGreaterThan(0);
    expect(det.pendencias.filter((p) => p.tipo === "vencimento_provisorio")).toEqual(
      novas.map((p) => ({ tipo: "vencimento_provisorio", numero: p.numero, vencimento: p.vencimento, texto: `Parcela ${p.numero}: vencimento provisório` })),
    );
  }, 90_000);

  it("I1: V2 retira o passeio pago e ninguém confere; V3 só desconto → a linha da V3 traz o reembolso da V2 (V2), o contador bate; conferir marca as duas e nada muda", async () => {
    const f = await vendidaComMargem("0.000");
    const cb = await contaBancaria(f.fin.id);
    expect(await comSessao(f.fin.id, () => baixarPagamento(f.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "500,00", contaBancariaId: cb }))).toEqual({ ok: true });
    const d2 = await enviarRetirando(f, async () => {
      expect(await comSessao(f.u.id, () => removerItem(f.passeio.itemId!))).toEqual({ ok: true });
    });
    const v2 = d2.linha.versaoId;
    expect(d2.pendencias.filter((p) => p.tipo === "reembolso")).toHaveLength(1);
    // V3: só desconto.
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const total = (await lerVenda(f.vendaId)).total;
    const r3 = await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "x", valorNegociado: formatarReais(total - 5000n) }));
    expect(r3).toMatchObject({ ok: true, numero: 3, situacao: "aprovada" });
    const v3 = (r3 as { id: string }).id;

    const lista = await comSessao(f.fin.id, () => negociacoesAConferir("a_conferir"));
    expect(lista.map((l) => l.versaoId)).toEqual([v3]);
    const det = (await comSessao(f.fin.id, () => detalheDaConferencia(v3)))!;
    expect(det.pendencias.filter((p) => p.tipo === "reembolso")).toEqual([
      {
        tipo: "reembolso",
        versao: 2,
        fornecedor: "Roma Tours",
        valor: "50000",
        contaId: f.passeio.id,
        href: `/financeiro/reembolsos?nova=1&viagem=${f.viagemId}&conta=${f.passeio.id}`,
        texto: `V2 · Roma Tours: ${formatarReais(50000n)} já pagos a item retirado. Registrar reembolso`,
      },
    ]);
    // Fatura desatualizada (estado da venda): no máximo uma, nunca uma por versão.
    expect(det.pendencias.filter((p) => p.tipo === "fatura_desatualizada").length).toBeLessThanOrEqual(1);
    expect(lista[0].pendencias).toBe(det.pendencias.length);
    expect(det.linha.pendencias).toBe(det.pendencias.length);

    expect(await comSessao(f.fin.id, () => conferirNegociacao(v3, {}))).toEqual({ ok: true });
    const vs = await versoesDa(f.viagemId);
    expect(vs.find((v) => v.id === v2)).toMatchObject({ conferidaPor: f.fin.id });
    expect(vs.find((v) => v.id === v3)).toMatchObject({ conferidaPor: f.fin.id });
    // Depois da conferência, o detalhe e a aba "Conferidas" mostram o mesmo lote (o mesmo carimbo).
    const depois = (await comSessao(f.fin.id, () => detalheDaConferencia(v3)))!;
    expect(depois.pendencias).toEqual(det.pendencias);
    const conferidas = await comSessao(f.fin.id, () => negociacoesAConferir("conferidas"));
    expect(conferidas.map((l) => [l.versaoId, l.pendencias])).toEqual([[v3, det.pendencias.length]]);
  }, 120_000);

  it("I1: pago acima de uma V2 não conferida aparece na linha da V3 (só desconto) pelo excesso de hoje, uma vez", async () => {
    const f = await vendidaComMargem("0.000");
    const cb = await contaBancaria(f.fin.id);
    expect(await comSessao(f.fin.id, () => baixarPagamento(f.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "500,00", contaBancariaId: cb }))).toEqual({ ok: true });
    await negociar(f, -20000n); // V2: passeio 450,00 com 500,00 já pagos
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const total = (await lerVenda(f.vendaId)).total;
    const r3 = await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "x", valorNegociado: formatarReais(total - 5000n) }));
    expect(r3).toMatchObject({ ok: true, numero: 3, situacao: "aprovada" });
    const v3 = (r3 as { id: string }).id;
    const det = (await comSessao(f.fin.id, () => detalheDaConferencia(v3)))!;
    expect(det.pendencias.filter((p) => p.tipo === "pago_acima")).toEqual([
      { tipo: "pago_acima", versao: 2, fornecedor: "Roma Tours", valor: "5000", texto: `V2 · Roma Tours: pago ${formatarReais(5000n)} acima do novo valor` },
    ]);
    const lista = await comSessao(f.fin.id, () => negociacoesAConferir("a_conferir"));
    expect(lista.map((l) => [l.versaoId, l.pendencias])).toEqual([[v3, det.pendencias.length]]);
  }, 120_000);

  it("M-2: baixa desfeita depois do piso da V2 → a linha da V3 não mostra pago acima que não existe mais", async () => {
    const f = await vendidaComMargem("0.000");
    const cb = await contaBancaria(f.fin.id);
    expect(await comSessao(f.fin.id, () => baixarPagamento(f.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "500,00", contaBancariaId: cb }))).toEqual({ ok: true });
    await negociar(f, -20000n); // V2: passeio 450,00 com 500,00 já pagos
    expect(await comSessao(f.fin.id, () => desfazerBaixaPagamento(f.pagPasseio.id))).toEqual({ ok: true });
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const total = (await lerVenda(f.vendaId)).total;
    const r3 = await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "x", valorNegociado: formatarReais(total - 5000n) }));
    expect(r3).toMatchObject({ ok: true, numero: 3, situacao: "aprovada" });
    const det = (await comSessao(f.fin.id, () => detalheDaConferencia((r3 as { id: string }).id)))!;
    expect(det.pendencias.filter((p) => p.tipo === "pago_acima")).toEqual([]);
  }, 120_000);

  it("M3: duas contas retiradas do mesmo fornecedor → dois reembolsos com a conta certa em cada link; resumo antigo sem contaId cai no nome", async () => {
    const f = await vendidaComMargem("0.000");
    const cb = await contaBancaria(f.fin.id);
    // V2 acrescenta um segundo passeio da Roma Tours.
    let vaticano = "";
    await enviarRetirando(f, async () => {
      vaticano = await item(f.u.id, f.viagemId, { servico: "Vaticano", cidade: "Roma" });
      await cotacao(f.u.id, vaticano, { valor: "300,00", fornecedorId: f.fornecedores.roma });
    });
    const contas = await db.select().from(contasPagar).where(and(eq(contasPagar.viagemId, f.viagemId), eq(contasPagar.fornecedorId, f.fornecedores.roma)));
    const nova = contas.find((c) => c.id !== f.passeio.id)!;
    expect(nova).toBeDefined();
    const [pagNova] = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, nova.id));
    expect(await comSessao(f.fin.id, () => baixarPagamento(f.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "500,00", contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await comSessao(f.fin.id, () => baixarPagamento(pagNova.id, { pagoEm: "2026-11-21", valorOriginalPago: "300,00", contaBancariaId: cb }))).toEqual({ ok: true });
    // V3 retira os dois.
    const det = await enviarRetirando(f, async () => {
      expect(await comSessao(f.u.id, () => removerItem(f.passeio.itemId!))).toEqual({ ok: true });
      expect(await comSessao(f.u.id, () => removerItem(vaticano))).toEqual({ ok: true });
    });
    const reembolsos = det.pendencias.flatMap((p) => (p.tipo === "reembolso" ? [p] : []));
    expect(reembolsos.map((p) => [p.fornecedor, p.valor, p.contaId, p.href]).sort()).toEqual(
      [
        ["Roma Tours", "50000", f.passeio.id, `/financeiro/reembolsos?nova=1&viagem=${f.viagemId}&conta=${f.passeio.id}`],
        ["Roma Tours", "30000", nova.id, `/financeiro/reembolsos?nova=1&viagem=${f.viagemId}&conta=${nova.id}`],
      ].sort(),
    );
    // Resumo gravado antes do contaId: o link ainda aponta para uma conta retirada do fornecedor (pelo nome).
    const ver = (await versoesDa(f.viagemId)).find((v) => v.id === det.linha.versaoId)!;
    const ap = ver.aplicacao as { contasRetiradas: Record<string, unknown>[] };
    const antigo = { ...ap, contasRetiradas: ap.contasRetiradas.map((c) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== "contaId"))) };
    await db.update(versoesPrecificacao).set({ aplicacao: antigo }).where(eq(versoesPrecificacao.id, ver.id));
    const legado = (await comSessao(f.fin.id, () => detalheDaConferencia(ver.id)))!;
    for (const p of legado.pendencias.flatMap((x) => (x.tipo === "reembolso" ? [x] : []))) {
      expect([f.passeio.id, nova.id]).toContain(p.contaId);
      expect(p.href).toBe(`/financeiro/reembolsos?nova=1&viagem=${f.viagemId}&conta=${p.contaId}`);
    }
  }, 150_000);

  it("prévia: consultor e operacional recusados; pedido ao Diretor com o efeito na venda, a Margem mínima e a R4 detalhada; nada gravado", async () => {
    const f = await vendidaComMargem("99.000");
    const op = await criarUsuarioTeste("operacional");
    for (const uid of [f.u.id, op.id]) await expect(comSessao(uid, () => previaDaNegociacao(f.viagemId))).rejects.toBeInstanceOf(ErroAcesso);
    // Sem negociação em andamento: nada a mostrar.
    expect(await comSessao(f.d.id, () => previaDaNegociacao(f.viagemId))).toBeNull();

    const r = await negociar(f, -20000n, { tipo: "boleto", parcelas: 1 });
    expect(r).toMatchObject({ situacao: "diretor" });
    const lista = await comSessao(f.d.id, () => listarPedidosAprovacao());
    expect(lista.aguardando.find((p) => p.versaoId === r.id)).toMatchObject({ margemMinimaPct: "99.000", tipo: "negociacao_cliente", motivo: MOTIVO });

    const pedido = (await comSessao(f.d.id, () => obterPedido(r.id)))!;
    expect(pedido).toMatchObject({ depoisDaVenda: true, margemMinimaPct: "99.000", tipo: "negociacao_cliente", previa: { recusas: [] } });
    const total = (await lerVenda(f.vendaId)).total;
    expect(pedido.previa!.plano).toMatchObject({ totalAntes: total.toString(), totalDepois: (total - 20000n).toString() });
    expect(pedido.previa!.plano!.parcelasDepois).toHaveLength(1);
    expect(await comSessao(f.fin.id, () => previaDaNegociacao(f.viagemId))).toEqual(pedido.previa);

    await db.insert(anexos).values({
      donoTipo: "parcela",
      donoId: f.parcelas[1].id,
      caminho: `parcela/${f.parcelas[1].id}/boleto.pdf`,
      nome: "boleto.pdf",
      mime: "application/pdf",
      tamanho: 100,
      enviadoPor: f.fin.id,
    });
    const versoes = json(await versoesDa(f.viagemId));
    const fin = await financeiro(f);
    const n = json(await negociacaoDa(f.viagemId));
    expect(await comSessao(f.d.id, () => previaDaNegociacao(f.viagemId))).toEqual({ plano: null, recusas: [R4_DIRETOR] });
    expect(await comSessao(f.d.id, () => previaDaNegociacao(f.viagemId, r.id))).toEqual({ plano: null, recusas: [R4_DIRETOR] });
    expect((await comSessao(f.d.id, () => obterPedido(r.id)))!.previa).toEqual({ plano: null, recusas: [R4_DIRETOR] });
    expect(json(await versoesDa(f.viagemId))).toBe(versoes);
    expect(await financeiro(f)).toBe(fin);
    expect(json(await negociacaoDa(f.viagemId))).toBe(n);
    // Versão de outra viagem ou inválida: nulo.
    const v1 = (await versoesDa(f.viagemId))[0].id;
    expect(await comSessao(f.d.id, () => previaDaNegociacao(f.viagemId, v1))).toBeNull();
    expect(await comSessao(f.d.id, () => previaDaNegociacao(f.viagemId, "x"))).toBeNull();
  }, 90_000);

  it("prévia da negociação aberta (helper negociada, ainda não aplicada): R4 detalhada; e a aberta sem envio monta dos itens vivos sem gravar", async () => {
    const f = await vendida();
    const { versaoId } = await negociada(f, async () => {}, { forma: { tipo: "boleto", parcelas: 1 } });
    expect((await comSessao(f.d.id, () => previaDaNegociacao(f.viagemId)))!.plano).not.toBeNull();
    await db.insert(anexos).values({
      donoTipo: "parcela",
      donoId: f.parcelas[1].id,
      caminho: `parcela/${f.parcelas[1].id}/boleto.pdf`,
      nome: "boleto.pdf",
      mime: "application/pdf",
      tamanho: 100,
      enviadoPor: f.fin.id,
    });
    expect(await comSessao(f.d.id, () => previaDaNegociacao(f.viagemId))).toEqual({ plano: null, recusas: [R4_DIRETOR] });
    expect(await comSessao(f.fin.id, () => previaDaNegociacao(f.viagemId, versaoId))).toEqual({ plano: null, recusas: [R4_DIRETOR] });

    // Aberta sem envio: monta a versão dos itens vivos (forma da venda, preço da fórmula), desfeita no fim.
    const g = await vendida();
    expect(await comSessao(g.u.id, () => registrarNegociacao(g.viagemId, MOTIVO))).toEqual({ ok: true });
    expect((await comSessao(g.u.id, () => salvarItem(g.viagemId, { tipo: "Passeio", servico: "Vaticano" }))).ok).toBe(true);
    const itensAntes = await ativos(g.viagemId);
    const versoesAntes = json(await versoesDa(g.viagemId));
    const audAntes = (await db.select({ id: auditoria.id }).from(auditoria)).length;
    // O Vaticano não tem cotação: a montagem recusa e a prévia mostra a recusa.
    const sem = (await comSessao(g.d.id, () => previaDaNegociacao(g.viagemId)))!;
    expect(sem.plano).toBeNull();
    expect(sem.recusas).toHaveLength(1);
    const vat = (await db.select().from(itensViagem).where(and(eq(itensViagem.viagemId, g.viagemId), eq(itensViagem.servico, "Vaticano"))))[0];
    expect((await comSessao(g.u.id, () => salvarCotacao(vat.id, { moeda: "BRL", valor: "300,00", fornecedorId: g.fornecedores.roma }))).ok).toBe(true);
    const itensComCot = await ativos(g.viagemId);
    const audComCot = (await db.select({ id: auditoria.id }).from(auditoria)).length;
    const p = (await comSessao(g.fin.id, () => previaDaNegociacao(g.viagemId)))!;
    expect(p.recusas).toEqual([]);
    expect(p.plano!.contasCriadas).toEqual(["Roma Tours"]);
    expect(await ativos(g.viagemId)).toBe(itensComCot);
    expect(json(await versoesDa(g.viagemId))).toBe(versoesAntes);
    expect((await db.select({ id: auditoria.id }).from(auditoria)).length).toBe(audComCot);
    expect(itensAntes).not.toBe(itensComCot);
    expect(audAntes).toBeLessThan(audComCot);
  }, 120_000);
});

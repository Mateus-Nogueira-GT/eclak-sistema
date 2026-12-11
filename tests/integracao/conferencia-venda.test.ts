import { and, asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { formatarReais } from "@/domain/dinheiro";
import { msgConferenciaComFatura } from "@/domain/faturas";
import { cancelarFatura, emitirFatura } from "@/server/actions/faturas";
import { definirFornecedorCartao } from "@/server/actions/financeiro";
import { baixarParcela, baixarPagamento, cancelarParcela, conciliar } from "@/server/actions/financeiro-viagem";
import { completarVenda, desfazerConferencia } from "@/server/actions/vendas";
import { db } from "@/server/db/client";
import { auditoria, clientes, faturas, fornecedores, lancamentosFinanceiros, parcelasReceber, pessoas, vendas, viagens } from "@/server/db/schema";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { contaBancaria, vendida, type Fixture } from "../helpers/venda";

const FATURA = { faturaNome: "  Marcos Souza  ", faturaDocumento: "529.982.247-25" };
const MUDARAM = "As parcelas mudaram: recarregue a página";
const SEM_PERMISSAO = { ok: false, erro: "Sem permissão" };
const lerVenda = async (id: string) => (await db.select().from(vendas).where(eq(vendas.id, id)))[0];
const lerParcelas = (id: string) => db.select().from(parcelasReceber)
  .where(eq(parcelasReceber.vendaId, id)).orderBy(asc(parcelasReceber.numero));
const alteracoes = (id: string) => db.select().from(auditoria)
  .where(and(eq(auditoria.registroId, id), eq(auditoria.acao, "alterar"))).orderBy(asc(auditoria.id));
const dados = (x: Fixture) => ({
  ...FATURA,
  parcelas: x.parcelas.map((p) => ({ id: p.id, vencimento: p.vencimento })),
});

async function receberNoAceite(x: Fixture) {
  const cb = await contaBancaria(x.fin.id);
  const venda = await lerVenda(x.vendaId);
  const parcela = x.parcelas[0];
  expect(await comSessao(x.fin.id, () => baixarParcela(parcela.id, {
    contaBancariaId: cb,
    recebidaEm: venda.aceiteEm,
    valorRecebido: formatarReais(parcela.valor),
  }))).toEqual({ ok: true });
}

describe("conferência da venda", () => {
  beforeEach(limparBanco);

  it("CPF da fatura no nome do titular sem CPF: grava o CPF no cadastro; outro nome ou titular com CPF não muda (revisão 11/12/2026)", async () => {
    const titularDe = async (f: Fixture) => {
      const [v] = await db.select({ clienteId: viagens.clienteId }).from(viagens).where(eq(viagens.id, f.viagemId));
      return and(eq(pessoas.clienteId, v.clienteId), eq(pessoas.titular, true));
    };
    const cpfDoTitular = async (f: Fixture) => (await db.select({ cpf: pessoas.cpf }).from(pessoas).where(await titularDe(f)))[0].cpf;
    const x = await vendida({ aCompletar: true });
    await db.update(pessoas).set({ cpf: null }).where(await titularDe(x));
    expect(await comSessao(x.fin.id, () => completarVenda(x.vendaId, dados(x)))).toEqual({ ok: true });
    expect(await cpfDoTitular(x)).toBe("52998224725");

    const y = await vendida({ aCompletar: true });
    await db.update(pessoas).set({ cpf: null }).where(await titularDe(y));
    expect(await comSessao(y.fin.id, () => completarVenda(y.vendaId, { ...dados(y), faturaNome: "Empresa do Marcos Ltda" }))).toEqual({ ok: true });
    expect(await cpfDoTitular(y)).toBeNull();
  }, 60_000);

  it("confere só as abertas e audita o vencimento sem mexer em nenhuma outra coluna da parcela", async () => {
    const x = await vendida({ aCompletar: true, forma: { tipo: "boleto", parcelas: 3 } });
    await receberNoAceite(x);
    expect(await comSessao(x.fin.id, () => cancelarParcela(x.parcelas[2].id, "Cliente e financeiro acertaram o cancelamento"))).toEqual({ ok: true });
    const antes = await lerParcelas(x.vendaId);
    const venda = await lerVenda(x.vendaId);
    const novoVencimento = "2027-01-10";
    const completar = () => completarVenda(x.vendaId, { ...FATURA, parcelas: [{ id: antes[1].id, vencimento: novoVencimento }] });
    for (const usuario of [x.u, await criarUsuarioTeste("operacional")]) {
      expect(await comSessao(usuario.id, completar)).toEqual(SEM_PERMISSAO);
      expect(await comSessao(usuario.id, () => desfazerConferencia(x.vendaId))).toEqual(SEM_PERMISSAO);
    }
    expect(await comSessao(x.fin.id, () => completarVenda(x.vendaId, dados(x))))
      .toMatchObject({ ok: false, erro: MUDARAM });
    expect(await comSessao(x.fin.id, completar)).toEqual({ ok: true });
    // A recebida passa a vencer na data em que foi recebida; a cancelada não muda.
    expect(await lerParcelas(x.vendaId)).toEqual([
      { ...antes[0], vencimento: venda.aceiteEm }, { ...antes[1], vencimento: novoVencimento }, antes[2],
    ]);
    // A baixa também é uma alteração auditada; a da conferência é a última.
    expect((await alteracoes(antes[0].id)).at(-1)).toMatchObject({
      usuarioId: x.fin.id, antes: { vencimento: antes[0].vencimento }, depois: { vencimento: venda.aceiteEm },
    });
    expect(await lerVenda(x.vendaId)).toEqual({
      ...venda,
      faturaNome: "Marcos Souza",
      faturaDocumento: "52998224725",
      primeiroVencimento: novoVencimento,
      conferidaEm: expect.any(Date),
      conferidaPor: x.fin.id,
    });
    expect(await alteracoes(antes[1].id)).toMatchObject([{
      usuarioId: x.fin.id, antes: { vencimento: antes[1].vencimento }, depois: { vencimento: novoVencimento },
    }]);
  });

  it("valida os IDs e a ordem real das parcelas sob a trava", async () => {
    const x = await vendida({ aCompletar: true });
    const e = dados(x);
    const enviar = (parcelas: typeof e.parcelas) => comSessao(x.fin.id, () => completarVenda(x.vendaId, { ...FATURA, parcelas }));
    expect(await enviar([])).toEqual({ ok: false, erro: MUDARAM, campos: { parcelas: MUDARAM } });
    for (const parcelas of [[e.parcelas[0]], [e.parcelas[0], e.parcelas[0]]]) {
      expect(await enviar(parcelas)).toMatchObject({ ok: false, erro: MUDARAM });
    }
    expect(await enviar([
      { id: e.parcelas[1].id, vencimento: e.parcelas[0].vencimento },
      { id: e.parcelas[0].id, vencimento: e.parcelas[1].vencimento },
    ])).toMatchObject({ ok: false, erro: "Os vencimentos têm de seguir a ordem das parcelas" });
    expect(await lerParcelas(x.vendaId)).toEqual(x.parcelas);
    expect(await alteracoes(x.vendaId)).toEqual([]);

    const primeira = { id: e.parcelas[0].id, vencimento: "2026-12-01" };
    const segunda = { id: e.parcelas[1].id, vencimento: "2027-01-10" };
    expect(await enviar([segunda, primeira])).toEqual({ ok: true });
    expect(await lerParcelas(x.vendaId)).toMatchObject([primeira, segunda]);
    expect(await lerVenda(x.vendaId)).toMatchObject({ primeiroVencimento: primeira.vencimento });
  });

  it("confere os dados da fatura depois de receber o Pix da parcela única, preservando tudo da baixa", async () => {
    const x = await vendida({ aCompletar: true, forma: { tipo: "pix", parcelas: 1 } });
    await receberNoAceite(x);
    const antes = await lerParcelas(x.vendaId);
    const venda = await lerVenda(x.vendaId);
    expect(antes[0]).toMatchObject({ status: "recebida", recebidaEm: venda.aceiteEm });
    expect(await comSessao(x.fin.id, () => completarVenda(x.vendaId, dados(x)))).toMatchObject({ ok: false, erro: MUDARAM });
    expect(await comSessao(x.fin.id, () => completarVenda(x.vendaId, { ...FATURA, parcelas: [] }))).toEqual({ ok: true });
    expect(antes[0].vencimento).not.toBe(venda.aceiteEm);
    expect(await lerVenda(x.vendaId)).toMatchObject({
      primeiroVencimento: venda.aceiteEm,
      conferidaPor: x.fin.id,
      faturaDocumento: "52998224725",
    });
    // Só o vencimento muda (para a data do recebimento); a baixa fica intacta.
    expect(await lerParcelas(x.vendaId)).toEqual([{ ...antes[0], vencimento: venda.aceiteEm }]);
  });

  it("cartão direto exige fornecedor com conta ativa e recusa fornecedor já pago pela ECLAK", async () => {
    const x = await vendida({ aCompletar: true, cartao: "hotel" });
    const e = dados(x);
    const completar = (fornecedorCartaoId?: string) => comSessao(x.fin.id, () => completarVenda(x.vendaId, { ...e, fornecedorCartaoId }));
    const escolha = { ok: false, erro: "Escolha o fornecedor que recebeu no cartão" };
    expect(await completar()).toMatchObject(escolha);
    const [outro] = await db.insert(fornecedores).values({ nome: "Sem conta na viagem", tipos: ["Hotelaria"], modalidade: "net" }).returning();
    expect(await completar(outro.id)).toMatchObject(escolha);
    expect(await comSessao(x.fin.id, () => definirFornecedorCartao(x.viagemId, x.fornecedores.roma))).toEqual({ ok: true });
    const cb = await contaBancaria(x.fin.id);
    expect(await comSessao(x.fin.id, () => baixarPagamento(x.pagHotel.id, {
      contaBancariaId: cb,
      pagoEm: "2026-11-20",
      valorOriginalPago: formatarReais(x.pagHotel.valorOriginal),
    }))).toEqual({ ok: true });
    expect(await completar(x.fornecedores.palazzo)).toMatchObject({ ok: false, erro: "Este fornecedor já tem pagamento feito pela ECLAK: desfaça a baixa antes" });
    expect(await completar()).toEqual({ ok: true });
    expect(await lerVenda(x.vendaId)).toMatchObject({ fornecedorCartaoId: x.fornecedores.roma });
  });

  it("cartão direto com a parcela do cartão cancelada antes da conferência não exige fornecedor", async () => {
    const x = await vendida({ aCompletar: true, cartao: "hotel" });
    const doCartao = (await lerParcelas(x.vendaId)).filter((p) => p.meio === "cartao_fornecedor");
    expect(doCartao.length).toBeGreaterThan(0);
    for (const p of doCartao) {
      expect(await comSessao(x.fin.id, () => cancelarParcela(p.id, "Cliente trocou a forma de pagamento"))).toEqual({ ok: true });
    }
    const abertas = (await lerParcelas(x.vendaId)).filter((p) => p.status === "a_receber");
    const r = await comSessao(x.fin.id, () => completarVenda(x.vendaId, {
      ...FATURA,
      parcelas: abertas.map((p) => ({ id: p.id, vencimento: p.vencimento })),
    }));
    expect(r).toEqual({ ok: true });
    expect(await lerVenda(x.vendaId)).toMatchObject({ fornecedorCartaoId: null, faturaDocumento: "52998224725" });
    expect((await lerVenda(x.vendaId)).conferidaEm).not.toBeNull();
  });

  it("serializa duas conferências e grava uma única auditoria de transição", async () => {
    const x = await vendida({ aCompletar: true });
    const e = dados(x);
    const r = await comSessao(x.fin.id, () => Promise.all([completarVenda(x.vendaId, e), completarVenda(x.vendaId, e)]));
    expect(r.filter((acao) => acao.ok)).toHaveLength(1);
    expect(r.find((acao) => !acao.ok)).toEqual({ ok: false, erro: "Esta venda já foi conferida" });
    expect(await alteracoes(x.vendaId)).toMatchObject([{
      usuarioId: x.fin.id, antes: { conferidaEm: null }, depois: { conferidaPor: x.fin.id },
    }]);
  });

  it("recusa conciliar uma venda a completar e alterar a conferência de viagem conciliada", async () => {
    const x = await vendida({ aCompletar: true });
    const fin = x.fin.id;
    expect(await comSessao(fin, () => conciliar(x.viagemId))).toEqual({ ok: false, erro: "Complete a venda antes de conciliar" });
    await db.update(viagens).set({ conciliadaEm: new Date() }).where(eq(viagens.id, x.viagemId));
    const recusa = { ok: false, erro: "Viagem conciliada: desfaça a conciliação para alterar" };
    expect(await comSessao(fin, () => completarVenda(x.vendaId, dados(x)))).toEqual(recusa);
    expect(await comSessao(fin, () => desfazerConferencia(x.vendaId))).toEqual(recusa);
  });

  it("desfaz conferência antiga, mantém dados da fatura e recusa depois da emissão", async () => {
    const x = await vendida();
    const fin = x.fin.id;
    const venda = await lerVenda(x.vendaId);
    await db.update(vendas).set({ conferidaEm: venda.criadoEm, conferidaPor: null }).where(eq(vendas.id, x.vendaId));
    expect(await comSessao(fin, () => desfazerConferencia(x.vendaId))).toEqual({ ok: true });
    expect(await lerVenda(x.vendaId)).toEqual({ ...venda, conferidaEm: null, conferidaPor: null });
    expect(await comSessao(fin, () => desfazerConferencia(x.vendaId))).toEqual({ ok: false, erro: "Esta venda ainda não foi conferida" });
    expect(await comSessao(fin, () => completarVenda(x.vendaId, dados(x)))).toEqual({ ok: true });
    expect(await comSessao(fin, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    expect(await comSessao(fin, () => desfazerConferencia(x.vendaId))).toEqual({ ok: false, erro: msgConferenciaComFatura(1405) });
    const [f] = await db.select({ id: faturas.id }).from(faturas).where(eq(faturas.vendaId, x.vendaId));
    expect(await comSessao(fin, () => cancelarFatura(f.id, "Emitida por engano"))).toEqual({ ok: true, numero: 1405 });
    expect(await comSessao(fin, () => desfazerConferencia(x.vendaId))).toEqual({ ok: true });
  });

  it("a view conserva as datas provisórias e usa o grupo na pessoa apenas para parcelas sem nome", async () => {
    const x = await vendida({ aCompletar: true });
    const [cliente] = await db.select({ grupo: clientes.grupo }).from(clientes)
      .innerJoin(viagens, eq(viagens.clienteId, clientes.id)).where(eq(viagens.id, x.viagemId));
    const linhas = await db.select().from(lancamentosFinanceiros).where(eq(lancamentosFinanceiros.viagemId, x.viagemId));
    const parcelas = linhas.filter((l) => l.origem === "parcela");
    expect(parcelas).toHaveLength(x.parcelas.length);
    for (const parcela of x.parcelas) {
      expect(parcelas.find((l) => l.id === parcela.id)).toMatchObject({
        pessoa: cliente.grupo, vendaACompletar: true, vencimento: parcela.vencimento, dataCaixa: parcela.vencimento,
      });
    }
    const outras = linhas.filter((l) => l.origem !== "parcela");
    expect(outras.length).toBeGreaterThan(0);
    expect(outras.every((l) => !l.vendaACompletar)).toBe(true);
  });
});

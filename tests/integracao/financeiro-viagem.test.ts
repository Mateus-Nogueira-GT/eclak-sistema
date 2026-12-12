import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, desc, eq, gt, inArray } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { converter } from "@/domain/cambio";
import { hojeEmCuiaba } from "@/domain/clientes";
import { arredondar } from "@/domain/decimal";
import { db } from "@/server/db/client";
import { auditoria, comissoes, contasPagar, pagamentosFornecedor, parcelasReceber, pessoas, vendas, versoesPrecificacao, viagens } from "@/server/db/schema";
import {
  atualizarPrevisto,
  baixarPagamento,
  baixarParcela,
  cancelarParcela,
  comissaoNaoRecebida,
  conciliar,
  contestar,
  definirComissaoTipo,
  definirFormaFornecedor,
  desfazerBaixaPagamento,
  desfazerBaixaParcela,
  desfazerComissao,
  desfazerConciliacao,
  registrarComissao,
} from "@/server/actions/financeiro-viagem";
import { desativarContaBancaria } from "@/server/actions/financeiro";
import { enviarParaAprovacao } from "@/server/actions/aprovacoes";
import { conferirNegociacao } from "@/server/actions/negociacoes";
import { salvarRegras } from "@/server/actions/regras";
import { completarVenda, registrarNegociacao } from "@/server/actions/vendas";
import { formatarReais } from "@/domain/dinheiro";
import { MSG_NEGOCIACAO_A_CONFERIR, MSG_NEGOCIACAO_EM_ANDAMENTO } from "@/domain/venda-entrada";
import { regrasVigentes } from "@/server/queries/regras";
import { ErroAcesso } from "@/server/auth";
import { margensVendidas, obterVendaOperacional, obterViagemVendida } from "@/server/queries/vendas";
import { listarOrcamentos } from "@/server/queries/viagens";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { cartaoCorporativo, contaBancaria, vendida as vendidaSemConta, type Fixture } from "../helpers/venda";

const SEM_PERMISSAO = { ok: false, erro: "Sem permissão" };
const CONCILIADA = { ok: false, erro: "Viagem conciliada: desfaça a conciliação para alterar" };

/** Conta bancária ativa do teste em curso (o banco é limpo a cada teste; criada junto com a viagem vendida). */
let cb = "";
/** Cartão corporativo ativo do teste em curso (debitado em `cb`). */
let kc = "";

/** Viagem vendida e uma conta bancária ativa (`cb`) para as baixas. */
async function vendida(o?: Parameters<typeof vendidaSemConta>[0]): Promise<Fixture> {
  const x = await vendidaSemConta(o);
  cb = await contaBancaria(x.fin.id);
  kc = await cartaoCorporativo(x.fin.id, cb);
  return x;
}

/** Centavos → "1234,56" (entrada das actions). */
const reais = (c: bigint) => `${c / 100n},${(c % 100n).toString().padStart(2, "0")}`;

/** JSON com bigint (para inspecionar as chaves da resposta). */
const json = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));

const BAIXA_PARCELA = { recebidaEm: "2026-11-21", valorRecebido: "1,00", observacao: "Teste com valor simbólico" };
const BAIXA_PAGAMENTO = { pagoEm: "2026-11-21", valorOriginalPago: "500,00" };

/** Todas as actions do financeiro da viagem, com entradas válidas. */
function todasAsActions(x: Fixture) {
  return {
    definirFormaFornecedor: () => definirFormaFornecedor(x.passeio.id, { tipo: "cartao_corporativo", vencimento: "2027-07-01", cartaoId: kc }),
    definirComissaoTipo: () => definirComissaoTipo(x.hotel.id, { tipo: "descontada" }),
    atualizarPrevisto: () => atualizarPrevisto(x.passeio.id, "600,00", "Fornecedor reajustou"),
    contestar: () => contestar(x.passeio.id, "Cobrança indevida"),
    baixarParcela: () => baixarParcela(x.parcelas[0].id, { ...BAIXA_PARCELA, contaBancariaId: cb }),
    desfazerBaixaParcela: () => desfazerBaixaParcela(x.parcelas[0].id),
    cancelarParcela: () => cancelarParcela(x.parcelas[0].id, "Cliente desistiu"),
    baixarPagamento: () => baixarPagamento(x.pagPasseio.id, { ...BAIXA_PAGAMENTO, contaBancariaId: cb }),
    desfazerBaixaPagamento: () => desfazerBaixaPagamento(x.pagPasseio.id),
    registrarComissao: () => registrarComissao(x.comissao.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: "124,24" }),
    comissaoNaoRecebida: () => comissaoNaoRecebida(x.comissao.id, "Hotel não pagou"),
    desfazerComissao: () => desfazerComissao(x.comissao.id),
    conciliar: () => conciliar(x.viagemId),
    desfazerConciliacao: () => desfazerConciliacao(x.viagemId),
  };
}

async function estadoFinanceiro(viagemId: string) {
  const contas = await db.select().from(contasPagar).where(eq(contasPagar.viagemId, viagemId)).orderBy(asc(contasPagar.id));
  return json({
    viagem: await db.select().from(viagens).where(eq(viagens.id, viagemId)),
    parcelas: await db.select().from(parcelasReceber).where(eq(parcelasReceber.viagemId, viagemId)).orderBy(asc(parcelasReceber.id)),
    contas,
    pagamentos: await db
      .select()
      .from(pagamentosFornecedor)
      .where(inArray(pagamentosFornecedor.contaId, contas.map((c) => c.id)))
      .orderBy(asc(pagamentosFornecedor.id)),
    comissoes: await db.select().from(comissoes).where(eq(comissoes.viagemId, viagemId)).orderBy(asc(comissoes.id)),
    auditoria: (await db.select().from(auditoria)).length,
  });
}

const ficha = (uid: string, viagemId: string) => comSessao(uid, () => obterViagemVendida(viagemId));

/** Ficha de quem vê a camada estratégica, com margem real e ponte calculadas. */
async function estrategico(uid: string, viagemId: string) {
  const f = await ficha(uid, viagemId);
  const e = f!.estrategico!;
  if ("erro" in e.real) throw new Error(e.real.erro);
  if ("erro" in e.ponte) throw new Error(e.ponte.erro);
  return { f: f!, real: e.real, ponte: e.ponte, planejada: e.planejada };
}


/** Último id da auditoria: separa o que a fixture gravou (a conferência da venda) do que o teste faz. */
async function ultimaAuditoria(): Promise<number> {
  return (await db.select({ id: auditoria.id }).from(auditoria).orderBy(desc(auditoria.id)).limit(1))[0]?.id ?? 0;
}

describe("financeiro da viagem: perfis (Review Focus 4)", () => {
  beforeEach(limparBanco);

  it("consultor e operacional chamando cada action → 'Sem permissão', nada gravado", async () => {
    const x = await vendida();
    const op = await criarUsuarioTeste("operacional");
    const antes = await estadoFinanceiro(x.viagemId);
    for (const uid of [x.u.id, op.id]) {
      for (const [nome, acao] of Object.entries(todasAsActions(x))) {
        expect([nome, await comSessao(uid, acao)]).toEqual([nome, SEM_PERMISSAO]);
      }
    }
    expect(await estadoFinanceiro(x.viagemId)).toBe(antes);
  });

  it("desfazer a conciliação é só do Diretor", async () => {
    const x = await vendida();
    await db.update(viagens).set({ conciliadaEm: new Date() }).where(eq(viagens.id, x.viagemId));
    const fe = await criarUsuarioTeste("fin_estrategico");
    expect(await comSessao(x.fin.id, () => desfazerConciliacao(x.viagemId))).toEqual(SEM_PERMISSAO);
    expect(await comSessao(fe.id, () => desfazerConciliacao(x.viagemId))).toEqual(SEM_PERMISSAO);
    expect(await comSessao(x.d.id, () => desfazerConciliacao(x.viagemId))).toEqual({ ok: true });
    const [v] = await db.select().from(viagens).where(eq(viagens.id, x.viagemId));
    expect(v.conciliadaEm).toBeNull();
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, x.viagemId)).orderBy(asc(auditoria.id));
    expect(aud.at(-1)).toMatchObject({ usuarioId: x.d.id, acao: "alterar", depois: { conciliadaEm: null } });
    expect(await comSessao(x.d.id, () => desfazerConciliacao(x.viagemId))).toEqual({ ok: false, erro: "A viagem não está conciliada" });
  });

  it("ids inexistentes ou inválidos → não encontrado, nada gravado", async () => {
    const x = await vendida();
    const antes = await estadoFinanceiro(x.viagemId);
    const outro = "00000000-0000-4000-8000-000000000000";
    const f = (acao: () => Promise<unknown>) => comSessao(x.fin.id, acao);
    expect(await f(() => baixarParcela(outro, { ...BAIXA_PARCELA, contaBancariaId: cb }))).toEqual({ ok: false, erro: "Parcela não encontrada" });
    expect(await f(() => baixarParcela("x", { ...BAIXA_PARCELA, contaBancariaId: cb }))).toEqual({ ok: false, erro: "Parcela não encontrada" });
    expect(await f(() => baixarPagamento(outro, { ...BAIXA_PAGAMENTO, contaBancariaId: cb }))).toEqual({ ok: false, erro: "Pagamento não encontrado" });
    expect(await f(() => registrarComissao(outro, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: "1,00" }))).toEqual({
      ok: false,
      erro: "Comissão não encontrada",
    });
    expect(await f(() => contestar(outro, "x"))).toEqual({ ok: false, erro: "Conta não encontrada" });
    expect(await f(() => conciliar(outro))).toEqual({ ok: false, erro: "Viagem não encontrada" });
    // conta excluída logicamente: nem ela nem seus pagamentos
    await db.update(contasPagar).set({ excluidoEm: new Date() }).where(eq(contasPagar.id, x.aereo.id));
    const antes2 = await estadoFinanceiro(x.viagemId);
    expect(await f(() => contestar(x.aereo.id, "x"))).toEqual({ ok: false, erro: "Conta não encontrada" });
    expect(await f(() => baixarPagamento(x.pagAereo.id, { ...BAIXA_PAGAMENTO, contaBancariaId: cb }))).toEqual({ ok: false, erro: "Pagamento não encontrado" });
    expect(await estadoFinanceiro(x.viagemId)).toBe(antes2);
    expect(antes2).not.toBe(antes);
  });

  it("viagem que não está vendida: recusado", async () => {
    const x = await vendida();
    await db.update(viagens).set({ status: "aprovado" }).where(eq(viagens.id, x.viagemId));
    expect(await comSessao(x.fin.id, () => baixarParcela(x.parcelas[0].id, { ...BAIXA_PARCELA, contaBancariaId: cb }))).toEqual({
      ok: false,
      erro: "A viagem ainda não foi vendida",
    });
    expect(await comSessao(x.fin.id, () => conciliar(x.viagemId))).toEqual({ ok: false, erro: "A viagem ainda não foi vendida" });
    expect(await ficha(x.fin.id, x.viagemId)).toBeNull();
  });
});

describe("baixa de parcela", () => {
  beforeEach(limparBanco);

  it("Review Focus 5: baixar, desfazer, baixar com outro valor → um registro, 3 linhas de auditoria, margem real com o último", async () => {
    const x = await vendida();
    const p = x.parcelas[0];
    const desde = await ultimaAuditoria();
    const r0 = await estrategico(x.fin.id, x.viagemId);

    expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-20", valorRecebido: "1.000,00", taxaEfetiva: "10,00", observacao: "Recebido em partes" }))).toEqual({
      ok: true,
    });
    expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { ...BAIXA_PARCELA, contaBancariaId: cb }))).toEqual({ ok: false, erro: "Parcela já recebida" });
    expect(await comSessao(x.fin.id, () => desfazerBaixaParcela(p.id))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => desfazerBaixaParcela(p.id))).toEqual({ ok: false, erro: "Esta parcela não foi baixada" });
    expect(
      await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: p.valor.toString().replace(/(\d\d)$/, ",$1"), taxaEfetiva: "25,00" })),
    ).toEqual({ ok: true });

    const linhas = await db.select().from(parcelasReceber).where(eq(parcelasReceber.viagemId, x.viagemId));
    expect(linhas).toHaveLength(2);
    expect(linhas.find((l) => l.id === p.id)).toMatchObject({ status: "recebida", recebidaEm: "2026-11-21", valorRecebido: p.valor, taxaEfetiva: 2500n });

    const aud = await db.select().from(auditoria).where(and(eq(auditoria.registroId, p.id), eq(auditoria.acao, "alterar"), gt(auditoria.id, desde))).orderBy(asc(auditoria.id));
    expect(aud).toHaveLength(3);
    expect(aud.map((a) => a.usuarioId)).toEqual([x.fin.id, x.fin.id, x.fin.id]);
    expect(aud[0]).toMatchObject({ antes: { status: "a_receber", valorRecebido: null }, depois: { status: "recebida", valorRecebido: "100000", taxaEfetiva: "1000" } });
    expect(aud[1]).toMatchObject({ antes: { status: "recebida", taxaEfetiva: "1000" }, depois: { status: "a_receber", taxaEfetiva: null } });
    expect(aud[2]).toMatchObject({ depois: { status: "recebida", taxaEfetiva: "2500" } });

    const r1 = await estrategico(x.fin.id, x.viagemId);
    expect(r1.real.taxas).toBe(r0.real.taxas - p.taxaPrevista + 2500n);
    expect(r1.f.resumo).toMatchObject({ recebido: p.valor, aReceber: x.parcelas[1].valor });
  });

  it("cancelar parcela: motivo obrigatório; sai do a receber; desfazer volta", async () => {
    const x = await vendida();
    const p = x.parcelas[1];
    expect(await comSessao(x.fin.id, () => cancelarParcela(p.id, " "))).toMatchObject({ ok: false, erro: "Escreva o motivo" });
    expect(await comSessao(x.fin.id, () => cancelarParcela(p.id, "Cliente pagou à parte"))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { ...BAIXA_PARCELA, contaBancariaId: cb }))).toEqual({ ok: false, erro: "Parcela cancelada" });
    const f = (await ficha(x.fin.id, x.viagemId))!;
    expect(f.resumo.aReceber).toBe(x.parcelas[0].valor);
    expect(f.parcelas.find((l) => l.id === p.id)).toMatchObject({ status: "cancelada", observacao: "Cliente pagou à parte" });
    expect(await comSessao(x.fin.id, () => desfazerBaixaParcela(p.id))).toEqual({ ok: true });
    // desfazer o cancelamento mantém o motivo na observação (histórico)
    expect((await db.select().from(parcelasReceber).where(eq(parcelasReceber.id, p.id)))[0]).toMatchObject({ status: "a_receber", observacao: "Cliente pagou à parte" });
  });

  it("validações da baixa", async () => {
    const x = await vendida();
    const p = x.parcelas[0];
    expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "", valorRecebido: "1,00" }))).toMatchObject({ ok: false, erro: "Informe a data" });
    expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2999-01-01", valorRecebido: "1,00" }))).toMatchObject({
      ok: false,
      erro: "Data no futuro",
    });
    expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: "" }))).toMatchObject({
      ok: false,
      erro: "Informe o valor",
      campos: { valorRecebido: "Informe o valor" },
    });
  });
});

describe("recebimento diferente do valor e parcela cancelada na margem real", () => {
  beforeEach(limparBanco);

  it("valor diferente exige observação; R$ 100 a menos reduz a margem real exatamente; ponte 'Recebido a menos'", async () => {
    const x = await vendida();
    const p = x.parcelas[0];
    const r0 = await estrategico(x.fin.id, x.viagemId);
    const menos = reais(p.valor - 10000n);
    expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: menos }))).toEqual({
      ok: false,
      erro: "Explique a diferença do valor recebido",
      campos: { observacao: "Explique a diferença do valor recebido" },
    });
    expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: menos, observacao: "  " }))).toMatchObject({
      ok: false,
      erro: "Explique a diferença do valor recebido",
    });
    expect((await db.select().from(parcelasReceber).where(eq(parcelasReceber.id, p.id)))[0].status).toBe("a_receber");
    expect(
      await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: menos, observacao: "Cliente descontou a tarifa do boleto" })),
    ).toEqual({ ok: true });
    expect((await db.select().from(parcelasReceber).where(eq(parcelasReceber.id, p.id)))[0]).toMatchObject({
      status: "recebida",
      valorRecebido: p.valor - 10000n,
      observacao: "Cliente descontou a tarifa do boleto",
    });

    const r1 = await estrategico(x.fin.id, x.viagemId);
    const total = x.parcelas.reduce((a, q) => a + q.valor, 0n);
    const efeito = arredondar(10000n * r0.real.receita, total);
    expect(r1.real.receita).toBe(r0.real.receita - efeito);
    expect(r1.real.final).toBe(r0.real.final - efeito + (r0.real.imposto - r1.real.imposto));
    expect(r1.ponte).toContainEqual({ rotulo: "Recebido a menos", valor: -efeito });
    expect(r1.ponte.slice(1, -1).reduce((a, l) => a + l.valor, 0n)).toBe(r1.real.final - r1.planejada.final);
    // o resumo mostra o caixa e a diferença; a divergência conta
    expect(r1.f.resumo).toMatchObject({ recebido: p.valor - 10000n, aReceber: x.parcelas[1].valor, diferencaRecebimento: -10000n });
    expect(r1.f.divergencias).toBe(r0.f.divergencias + 1);
    // igual ao valor: observação opcional
    expect(await comSessao(x.fin.id, () => baixarParcela(x.parcelas[1].id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: reais(x.parcelas[1].valor) }))).toEqual({ ok: true });
  });

  describe("recebimento parcial (revisão 11/12/2026)", () => {
    const parcelasDa = (vendaId: string) => db.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, vendaId)).orderBy(asc(parcelasReceber.numero));

    it("divide a parcela: a recebida fica com o valor pago e nasce a do saldo, no mesmo meio e vencimento; a soma não muda", async () => {
      const x = await vendida();
      const p = x.parcelas[1];
      const antes = await parcelasDa(x.vendaId);
      const somaAntes = antes.reduce((a, q) => a + q.valor, 0n);
      const taxaAntes = antes.reduce((a, q) => a + q.taxaPrevista, 0n);
      expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: "1000,00", parcial: true }))).toEqual({ ok: true });
      const depois = await parcelasDa(x.vendaId);
      expect(depois).toHaveLength(antes.length + 1);
      expect(depois.reduce((a, q) => a + q.valor, 0n)).toBe(somaAntes);
      expect(depois.reduce((a, q) => a + q.taxaPrevista, 0n)).toBe(taxaAntes);
      const recebida = depois.find((q) => q.id === p.id)!;
      expect(recebida).toMatchObject({ status: "recebida", valor: 100000n, valorRecebido: 100000n });
      const saldo = depois.at(-1)!;
      expect(saldo).toMatchObject({ status: "a_receber", valor: p.valor - 100000n, vencimento: p.vencimento, meio: p.meio, numero: antes.length + 1 });
      for (const q of depois) expect(q.totalParcelas).toBe(antes.length + 1);
      // O resumo mostra o saldo a receber, sem diferença no recebimento.
      const r = await estrategico(x.fin.id, x.viagemId);
      expect(r.f.resumo.diferencaRecebimento).toBe(0n);
      expect(r.f.resumo.aReceber).toBe(somaAntes - 100000n);
      // Desfazer a baixa da parte recebida: volta a receber com o valor dela; o saldo continua.
      expect(await comSessao(x.fin.id, () => desfazerBaixaParcela(p.id))).toEqual({ ok: true });
      const desfeita = await parcelasDa(x.vendaId);
      expect(desfeita.find((q) => q.id === p.id)).toMatchObject({ status: "a_receber", valor: 100000n });
      expect(desfeita.reduce((a, q) => a + q.valor, 0n)).toBe(somaAntes);
    });

    it("parcial na parcela 1: o saldo vira a 2 e as seguintes sobem um número; a conferência aceita os vencimentos", async () => {
      const x = await vendida({ aCompletar: true });
      const [p1, p2] = x.parcelas;
      expect(await comSessao(x.fin.id, () => baixarParcela(p1.id, { contaBancariaId: cb, recebidaEm: hojeEmCuiaba(), valorRecebido: "1000,00", parcial: true }))).toEqual({ ok: true });
      const depois = await parcelasDa(x.vendaId);
      expect(depois.map((q) => [q.numero, q.status, q.vencimento])).toEqual([
        [1, "recebida", p1.vencimento],
        [2, "a_receber", p1.vencimento],
        [3, "a_receber", p2.vencimento],
      ]);
      const abertas = depois.filter((q) => q.status === "a_receber");
      expect(await comSessao(x.fin.id, () => completarVenda(x.vendaId, {
        faturaNome: "Marcos Souza", faturaDocumento: "529.982.247-25",
        parcelas: abertas.map((q) => ({ id: q.id, vencimento: q.vencimento })),
      }))).toEqual({ ok: true });
    });

    it("parcial com valor igual ou maior que a parcela é recusado; sem a marca, o valor menor continua sendo diferença", async () => {
      const x = await vendida();
      const p = x.parcelas[1];
      expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: reais(p.valor), parcial: true }))).toMatchObject({
        ok: false,
        erro: "O recebimento parcial precisa ser menor que o valor da parcela",
      });
      expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: "1000,00" }))).toMatchObject({ ok: false });
      expect(await parcelasDa(x.vendaId)).toHaveLength(x.parcelas.length);
    });
  });

  it("parcela cancelada sai da receita (parte do pacote) e das taxas; ponte 'Parcela cancelada: 2 de 2'", async () => {
    const x = await vendida();
    const p = x.parcelas[1];
    const r0 = await estrategico(x.fin.id, x.viagemId);
    expect(await comSessao(x.fin.id, () => cancelarParcela(p.id, "Cliente pagou à parte"))).toEqual({ ok: true });
    const r1 = await estrategico(x.fin.id, x.viagemId);
    const total = x.parcelas.reduce((a, q) => a + q.valor, 0n);
    const efeito = arredondar(p.valor * r0.real.receita, total);
    expect(r1.real.receita).toBe(r0.real.receita - efeito);
    expect(r1.real.taxas).toBe(r0.real.taxas - p.taxaPrevista);
    expect(r1.ponte).toContainEqual({ rotulo: "Parcela cancelada: 2 de 2", valor: -efeito });
    expect(r1.ponte.slice(1, -1).reduce((a, l) => a + l.valor, 0n)).toBe(r1.real.final - r1.planejada.final);
    expect(r1.f.divergencias).toBe(r0.f.divergencias + 1);
    expect(r1.f.resumo.diferencaRecebimento).toBe(0n);
  });
});

describe("baixa de pagamento ao fornecedor", () => {
  beforeEach(limparBanco);

  it("Review Focus 5 no pagamento: baixar, desfazer, baixar com outro valor → margem real com o último", async () => {
    const x = await vendida();
    const r0 = await estrategico(x.fin.id, x.viagemId);
    expect(await comSessao(x.fin.id, () => baixarPagamento(x.pagPasseio.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "500,00" }))).toEqual({ ok: true });
    let [conta] = await db.select().from(contasPagar).where(eq(contasPagar.id, x.passeio.id));
    expect(conta.status).toBe("paga");
    expect(await comSessao(x.fin.id, () => baixarPagamento(x.pagPasseio.id, { ...BAIXA_PAGAMENTO, contaBancariaId: cb }))).toEqual({ ok: false, erro: "Pagamento já baixado" });
    expect(await comSessao(x.fin.id, () => desfazerBaixaPagamento(x.pagPasseio.id))).toEqual({ ok: true });
    [conta] = await db.select().from(contasPagar).where(eq(contasPagar.id, x.passeio.id));
    expect(conta.status).toBe("a_pagar");
    expect(await comSessao(x.fin.id, () => desfazerBaixaPagamento(x.pagPasseio.id))).toEqual({ ok: false, erro: "Este pagamento não foi baixado" });
    expect(await comSessao(x.fin.id, () => baixarPagamento(x.pagPasseio.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "520,00", cambioEfetivo: "5,5" }))).toEqual({
      ok: true,
    });

    const pags = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, x.passeio.id));
    expect(pags).toHaveLength(1);
    expect(pags[0]).toMatchObject({ status: "pago", pagoEm: "2026-11-21", valorOriginalPago: 52000n, cambioEfetivo: null, valorBrlPago: 52000n });
    const aud = await db.select().from(auditoria).where(and(eq(auditoria.registroId, x.pagPasseio.id), eq(auditoria.acao, "alterar")));
    expect(aud).toHaveLength(3);

    const r1 = await estrategico(x.fin.id, x.viagemId);
    expect(r1.real.custo).toBe(r0.real.custo + 2000n);
    expect(r1.ponte).toContainEqual({ rotulo: "Roma Tours: valor pago diferente", valor: -2000n });
    expect(r1.ponte.map((l) => l.rotulo)).not.toContain("Roma Tours: valor atualizado");
    expect(r1.f.resumo.pagoFornecedores).toBe(52000n);
  });

  it("duas baixas do mesmo pagamento ao mesmo tempo → uma; a outra 'Pagamento já baixado'", async () => {
    const x = await vendida();
    const rs = await comSessao(x.fin.id, () =>
      Promise.all([baixarPagamento(x.pagPasseio.id, { ...BAIXA_PAGAMENTO, contaBancariaId: cb }), baixarPagamento(x.pagPasseio.id, { contaBancariaId: cb, ...BAIXA_PAGAMENTO, valorOriginalPago: "510,00" })]),
    );
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.find((r) => !r.ok)).toEqual({ ok: false, erro: "Pagamento já baixado" });
    const aud = await db.select().from(auditoria).where(and(eq(auditoria.registroId, x.pagPasseio.id), eq(auditoria.acao, "alterar")));
    expect(aud).toHaveLength(1);
  });

  it("EUR com câmbio efetivo maior que o da venda: valor em reais maior e 'Diferença de câmbio' na ponte", async () => {
    const x = await vendida();
    expect(x.transfer.moeda).toBe("EUR");
    const aplicado = x.transfer.cambioAplicado!;
    expect(await comSessao(x.fin.id, () => baixarPagamento(x.pagTransfer.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "1.000,00" }))).toEqual({
      ok: false,
      erro: "Informe o câmbio efetivo",
      campos: { cambioEfetivo: "Informe o câmbio efetivo" },
    });
    expect(await comSessao(x.fin.id, () => baixarPagamento(x.pagTransfer.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "1.000,00", cambioEfetivo: "6,5000" }))).toEqual({
      ok: true,
    });
    const [p] = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.id, x.pagTransfer.id));
    expect(p).toMatchObject({ valorOriginalPago: 100000n, cambioEfetivo: "6.5000", valorBrlPago: converter(100000n, "6.5000") });
    expect(p.valorBrlPago!).toBeGreaterThan(p.valorBrlPrevisto);
    expect(converter(100000n, aplicado)).toBe(p.valorBrlPrevisto);

    const { ponte } = await estrategico(x.fin.id, x.viagemId);
    expect(ponte).toContainEqual({ rotulo: "Diferença de câmbio", valor: -(p.valorBrlPago! - p.valorBrlPrevisto) });
    expect(ponte.map((l) => l.rotulo)).not.toContain("Euro Transfer: valor pago diferente");
  });

  it("EUR pago com desconto e câmbio maior: desconto em 'valor pago diferente', câmbio separado", async () => {
    const x = await vendida();
    const aplicado = x.transfer.cambioAplicado!;
    expect(await comSessao(x.fin.id, () => baixarPagamento(x.pagTransfer.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "960,00", cambioEfetivo: "6,5000" }))).toEqual({
      ok: true,
    });
    const pago = converter(96000n, "6.5000");
    const { ponte, real, planejada } = await estrategico(x.fin.id, x.viagemId);
    expect(ponte).toContainEqual({ rotulo: "Diferença de câmbio", valor: -(pago - converter(96000n, aplicado)) });
    expect(ponte).toContainEqual({ rotulo: "Euro Transfer: valor pago diferente", valor: -(converter(96000n, aplicado) - x.transfer.previstoBrl) });
    expect(ponte.slice(1, -1).reduce((a, l) => a + l.valor, 0n)).toBe(real.final - planejada.final);
  });
});

describe("comissões", () => {
  beforeEach(limparBanco);

  it("a receber pendente aparece na ponte e entra na margem real só quando recebida", async () => {
    const x = await vendida();
    expect(x.comissao).toMatchObject({ status: "prevista", valorPrevisto: 12424n });
    const r0 = await estrategico(x.fin.id, x.viagemId);
    expect(r0.ponte).toContainEqual({ rotulo: "Comissão pendente: Palazzo Hotels", valor: -12424n });
    expect(r0.f.comissoes).toMatchObject([{ id: x.comissao.id, status: "prevista", pendente: true }]);

    expect(await comSessao(x.fin.id, () => registrarComissao(x.comissao.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: "124,24" }))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => registrarComissao(x.comissao.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: "124,24" }))).toEqual({
      ok: false,
      erro: "Comissão já registrada",
    });
    const r1 = await estrategico(x.fin.id, x.viagemId);
    expect(r1.real.custo).toBe(r0.real.custo - 12424n);
    expect(r1.ponte.map((l) => l.rotulo)).not.toContain("Comissão pendente: Palazzo Hotels");
    expect(r1.real.final).toBeGreaterThan(r0.real.final);

    expect(await comSessao(x.fin.id, () => desfazerComissao(x.comissao.id))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => desfazerComissao(x.comissao.id))).toEqual({ ok: false, erro: "Esta comissão não foi registrada" });
    expect(await comSessao(x.fin.id, () => comissaoNaoRecebida(x.comissao.id, ""))).toMatchObject({ ok: false, erro: "Escreva o motivo" });
    expect(await comSessao(x.fin.id, () => comissaoNaoRecebida(x.comissao.id, "Hotel não pagou"))).toEqual({ ok: true });
    const r2 = await estrategico(x.fin.id, x.viagemId);
    expect(r2.ponte).toContainEqual({ rotulo: "Comissão não recebida: Palazzo Hotels", valor: -12424n });
    expect(r2.real.final).toBe(r0.real.final);
    expect((await db.select().from(comissoes).where(eq(comissoes.id, x.comissao.id)))[0]).toMatchObject({ status: "nao_recebida", motivo: "Hotel não pagou" });
  });

  it("definirComissaoTipo: recalcula o previsto e cria/cancela a comissão; previsto na venda não muda; recusado depois de baixa", async () => {
    const x = await vendida();
    expect(x.hotel).toMatchObject({ comissaoTipo: "a_receber", comissaoTipoVenda: "a_receber", previstoBrl: 310600n, previstoVendaBrl: 310600n });
    const r0 = await estrategico(x.fin.id, x.viagemId);
    const valorDe = (ponte: { rotulo: string; valor: bigint }[], rotulo: string) => ponte.find((l) => l.rotulo === rotulo)?.valor;
    expect(await comSessao(x.fin.id, () => definirComissaoTipo(x.hotel.id, { tipo: "descontada" }))).toEqual({ ok: true });
    let [c] = await db.select().from(contasPagar).where(eq(contasPagar.id, x.hotel.id));
    expect(c).toMatchObject({ comissaoTipo: "descontada", previstoBrl: 298176n, previstoVendaBrl: 310600n });
    // a comissão não é apagada: fica cancelada e some da ficha, da margem e da conciliação
    const canc = await db.select().from(comissoes).where(eq(comissoes.contaId, x.hotel.id));
    expect(canc).toHaveLength(1);
    expect(canc[0]).toMatchObject({ id: x.comissao.id, status: "cancelada" });
    const semComissao = await estrategico(x.fin.id, x.viagemId);
    expect(semComissao.f.comissoes).toHaveLength(0);
    expect(semComissao.f.contas.find((k) => k.id === x.hotel.id)!.comissao).toBeNull();
    expect(semComissao.f.divergencias).toBe(1); // só o hotel (previsto atual ≠ o da venda); a comissão cancelada não conta
    expect(semComissao.ponte.map((l) => l.rotulo).some((r) => r.startsWith("Comissão"))).toBe(false);
    // sem linhas fantasma: "Fornecedores escolhidos" não mexe, nada de "valor atualizado"; a troca (cheio → líquido,
    // sem comissão) não muda a margem, então a ponte é só planejada → real
    expect(valorDe(semComissao.ponte, "Fornecedores escolhidos")).toBe(valorDe(r0.ponte, "Fornecedores escolhidos"));
    expect(semComissao.ponte.map((l) => l.rotulo).some((r) => r.endsWith("valor atualizado"))).toBe(false);
    expect(semComissao.ponte.slice(1, -1).reduce((a, l) => a + l.valor, 0n)).toBe(semComissao.real.final - semComissao.planejada.final);
    // margem real sobe: a comissão pendente deixou de ser um custo a recuperar
    expect(semComissao.real.final - r0.real.final).toBe(
      -(valorDe(r0.ponte, "Comissão pendente: Palazzo Hotels") ?? 0n) + (valorDe(semComissao.ponte, "Imposto") ?? 0n) - (valorDe(r0.ponte, "Imposto") ?? 0n),
    );
    expect(await comSessao(x.fin.id, () => registrarComissao(x.comissao.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: "1,00" }))).toEqual({
      ok: false,
      erro: "Comissão cancelada",
    });
    expect(await comSessao(x.fin.id, () => comissaoNaoRecebida(x.comissao.id, "x"))).toEqual({ ok: false, erro: "Comissão cancelada" });
    expect(await comSessao(x.fin.id, () => desfazerComissao(x.comissao.id))).toEqual({ ok: false, erro: "Comissão cancelada" });
    expect(await comSessao(x.fin.id, () => conciliar(x.viagemId))).toEqual({
      ok: false,
      erro: "Ainda há valores em aberto: Parcela 1/2, Parcela 2/2, Palazzo Barocci e mais 3",
    });
    // valor velho na linha cancelada: a reativação recalcula
    await db.update(comissoes).set({ valorPrevisto: 1n, baseBrl: 1n }).where(eq(comissoes.id, x.comissao.id));
    let [p] = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, x.hotel.id));
    // líquido 298176 com 4% à vista
    expect(p).toMatchObject({ valorOriginal: 286249n, valorBrlPrevisto: 286249n });

    expect(await comSessao(x.fin.id, () => definirComissaoTipo(x.hotel.id, { tipo: "a_receber", previstaPara: "2027-09-30" }))).toEqual({ ok: true });
    [c] = await db.select().from(contasPagar).where(eq(contasPagar.id, x.hotel.id));
    expect(c).toMatchObject({ comissaoTipo: "a_receber", previstoBrl: 310600n, previstoVendaBrl: 310600n });
    const cs = await db.select().from(comissoes).where(eq(comissoes.contaId, x.hotel.id));
    expect(cs).toHaveLength(1);
    expect(cs[0]).toMatchObject({ id: x.comissao.id, valorPrevisto: 12424n, previstaPara: "2027-09-30", status: "prevista", baseBrl: 310600n });
    [p] = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, x.hotel.id));
    expect(p).toMatchObject({ valorOriginal: 298176n, valorBrlPrevisto: 298176n });
    // de volta ao tipo vendido: a ponte é a mesma do começo
    const r2 = await estrategico(x.fin.id, x.viagemId);
    expect(r2.ponte).toEqual(r0.ponte);
    expect(r2.real).toEqual(r0.real);
    const aud = await db.select().from(auditoria).where(eq(auditoria.tabela, "comissoes")).orderBy(asc(auditoria.id));
    expect(aud.map((a) => a.acao)).toEqual(["criar", "alterar", "alterar"]);
    expect(aud[1]).toMatchObject({ antes: { status: "prevista" }, depois: { status: "cancelada" } });
    expect(aud[2]).toMatchObject({ antes: { status: "cancelada", valorPrevisto: "1" }, depois: { status: "prevista", valorPrevisto: "12424" } });
    expect((await ficha(x.fin.id, x.viagemId))!.comissoes).toMatchObject([{ id: x.comissao.id, pendente: true }]);

    // sem fornecedor não há comissão a receber (conta antiga, de antes de o fornecedor ser obrigatório na cotação)
    await db.update(contasPagar).set({ fornecedorId: null }).where(eq(contasPagar.id, x.aereo.id));
    expect(await comSessao(x.fin.id, () => definirComissaoTipo(x.aereo.id, { tipo: "a_receber" }))).toEqual({
      ok: false,
      erro: "Conta sem fornecedor: a comissão só pode ser descontada",
    });

    expect(await comSessao(x.fin.id, () => baixarPagamento(p.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "2.981,76" }))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => definirComissaoTipo(x.hotel.id, { tipo: "descontada" }))).toEqual({
      ok: false,
      erro: "Já há pagamento baixado nesta conta",
    });
  });
});

describe("contas a pagar", () => {
  beforeEach(limparBanco);

  it("definirFormaFornecedor: parcelado refaz as linhas; soma conferida; recusado depois de baixa", async () => {
    const x = await vendida();
    const f = (forma: Parameters<typeof definirFormaFornecedor>[1]) => comSessao(x.fin.id, () => definirFormaFornecedor(x.passeio.id, forma));
    expect(await f({ tipo: "parcelado", parcelas: [{ vencimento: "2027-06-01", valor: "200,00" }] })).toMatchObject({
      ok: false,
      erro: "A soma das parcelas deve ser igual ao valor previsto",
    });
    expect(
      await f({
        tipo: "parcelado",
        parcelas: [
          { vencimento: "2027-06-01", valor: "200,00" },
          { vencimento: "2027-07-01", valor: "300,00" },
        ],
      }),
    ).toEqual({ ok: true });
    const linhas = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, x.passeio.id)).orderBy(asc(pagamentosFornecedor.numero));
    expect(linhas.map((l) => [l.numero, l.vencimento, l.valorOriginal, l.valorBrlPrevisto, l.status])).toEqual([
      [1, "2027-06-01", 20000n, 20000n, "a_pagar"],
      [2, "2027-07-01", 30000n, 30000n, "a_pagar"],
    ]);
    expect((await db.select().from(contasPagar).where(eq(contasPagar.id, x.passeio.id)))[0].forma).toBe("parcelado");
    expect(await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.id, x.pagPasseio.id))).toHaveLength(0);
    const aud = await db.select().from(auditoria).where(eq(auditoria.tabela, "pagamentos_fornecedor"));
    expect(aud.filter((a) => a.acao === "excluir").map((a) => a.registroId)).toEqual([x.pagPasseio.id]);

    // conta parcelada: paga só quando todas as linhas pagas
    expect(await comSessao(x.fin.id, () => baixarPagamento(linhas[0].id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "200,00" }))).toEqual({ ok: true });
    expect((await db.select().from(contasPagar).where(eq(contasPagar.id, x.passeio.id)))[0].status).toBe("a_pagar");
    expect(await f({ tipo: "a_vista" })).toEqual({ ok: false, erro: "Já há pagamento baixado nesta conta" });
    expect(await comSessao(x.fin.id, () => baixarPagamento(linhas[1].id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "300,00" }))).toEqual({ ok: true });
    expect((await db.select().from(contasPagar).where(eq(contasPagar.id, x.passeio.id)))[0].status).toBe("paga");

    // cartão corporativo e à vista (mantém o vencimento) em outra conta
    expect(await comSessao(x.fin.id, () => definirFormaFornecedor(x.hotel.id, { tipo: "cartao_corporativo", vencimento: "2027-07-20", cartaoId: kc }))).toEqual({ ok: true });
    let [h] = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, x.hotel.id));
    expect(h).toMatchObject({ vencimento: "2027-07-20", valorOriginal: 310600n, valorBrlPrevisto: 310600n });
    expect(await comSessao(x.fin.id, () => definirFormaFornecedor(x.hotel.id, { tipo: "a_vista" }))).toEqual({ ok: true });
    [h] = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, x.hotel.id));
    expect(h).toMatchObject({ vencimento: "2027-07-20", valorOriginal: 298176n, valorBrlPrevisto: 298176n });
  });

  it("atualizarPrevisto com motivo, linhas em aberto reescaladas, divergência; contestar", async () => {
    const x = await vendida();
    expect(await comSessao(x.fin.id, () => atualizarPrevisto(x.passeio.id, "684,00", " "))).toMatchObject({
      ok: false,
      erro: "Escreva o motivo da alteração",
    });
    expect(await comSessao(x.fin.id, () => atualizarPrevisto(x.passeio.id, "x", "Reajuste"))).toMatchObject({ ok: false, erro: "Valor inválido" });
    // abaixo do já pago: recusado
    expect(await comSessao(x.fin.id, () => baixarPagamento(x.pagAereo.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "7.520,00" }))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => atualizarPrevisto(x.aereo.id, "7.519,99", "Reembolso"))).toEqual({
      ok: false,
      erro: "O valor previsto não pode ser menor que o já pago (R$ 7.520,00)",
      campos: { valorBrl: "O valor previsto não pode ser menor que o já pago (R$ 7.520,00)" },
    });
    expect(await comSessao(x.fin.id, () => atualizarPrevisto(x.aereo.id, "7.520,00", "Valor final"))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => atualizarPrevisto(x.passeio.id, "684,00", "Fornecedor cobrou R$ 184 a mais"))).toEqual({ ok: true });
    const [c] = await db.select().from(contasPagar).where(eq(contasPagar.id, x.passeio.id));
    expect(c).toMatchObject({ previstoBrl: 68400n, previstoVendaBrl: 50000n, motivoPrevisto: "Fornecedor cobrou R$ 184 a mais" });
    const [p] = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, x.passeio.id));
    expect(p).toMatchObject({ valorOriginal: 68400n, valorBrlPrevisto: 68400n });

    // EUR: previsto em reais muda e o original da linha acompanha
    expect(await comSessao(x.fin.id, () => atualizarPrevisto(x.transfer.id, "7.000,00", "Mudou o veículo"))).toEqual({ ok: true });
    const [t] = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, x.transfer.id));
    expect(t.valorBrlPrevisto).toBe(700000n);
    expect(t.valorOriginal).toBe(arredondar(100000n * 700000n, x.transfer.previstoBrl));

    expect(await comSessao(x.fin.id, () => contestar(x.hotel.id, " "))).toMatchObject({ ok: false, erro: "Escreva a contestação" });
    expect(await comSessao(x.fin.id, () => contestar(x.hotel.id, "Cobraram uma diária a mais"))).toEqual({ ok: true });
    const [h] = await db.select().from(contasPagar).where(eq(contasPagar.id, x.hotel.id));
    expect(h.contestacao).toBe("Cobraram uma diária a mais");
    expect(h.contestadaEm).toBeInstanceOf(Date);

    const f = (await ficha(x.fin.id, x.viagemId))!;
    expect(f.contas.find((k) => k.id === x.passeio.id)).toMatchObject({ divergente: true, contestada: false, motivoPrevisto: "Fornecedor cobrou R$ 184 a mais" });
    expect(f.contas.find((k) => k.id === x.hotel.id)).toMatchObject({ divergente: false, contestada: true });
    // passeio e transfer divergentes, hotel contestado, comissão do hotel pendente
    expect(f.divergencias).toBe(4);
    const { ponte } = await estrategico(x.fin.id, x.viagemId);
    expect(ponte).toContainEqual({ rotulo: "Roma Tours: valor atualizado", valor: -18400n });
  });
});

describe("previsto acima do já pago, sem linha em aberto", () => {
  beforeEach(limparBanco);

  it("Florença 4.100 pago inteiro → 5.940: nova linha em aberto de 1.840, conta a pagar, margem cai 1.840 (+ imposto); conciliar recusado", async () => {
    const x = await vendida({ florenca: true });
    const conta = x.florenca!;
    const fin = (acao: () => Promise<unknown>) => comSessao(x.fin.id, acao);
    const [pag] = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, conta.id));
    expect(pag.valorBrlPrevisto).toBe(410000n);
    expect(await fin(() => baixarPagamento(pag.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "4.100,00" }))).toEqual({ ok: true });
    expect((await db.select().from(contasPagar).where(eq(contasPagar.id, conta.id)))[0].status).toBe("paga");
    const r0 = await estrategico(x.fin.id, x.viagemId);

    expect(await fin(() => atualizarPrevisto(conta.id, "5.940,00", "Hotel cobrou R$ 1.840 a mais"))).toEqual({ ok: true });
    const linhas = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, conta.id)).orderBy(asc(pagamentosFornecedor.numero));
    expect(linhas).toHaveLength(2);
    expect(linhas[0]).toMatchObject({ id: pag.id, status: "pago", valorBrlPago: 410000n });
    expect(linhas[1]).toMatchObject({ numero: 2, status: "a_pagar", valorOriginal: 184000n, valorBrlPrevisto: 184000n, vencimento: hojeEmCuiaba() });
    const [c] = await db.select().from(contasPagar).where(eq(contasPagar.id, conta.id));
    expect(c).toMatchObject({ status: "a_pagar", previstoBrl: 594000n, previstoVendaBrl: 410000n });
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, linhas[1].id));
    expect(aud).toHaveLength(1);
    expect(aud[0]).toMatchObject({ usuarioId: x.fin.id, acao: "criar", tabela: "pagamentos_fornecedor" });
    const audConta = await db.select().from(auditoria).where(eq(auditoria.registroId, conta.id)).orderBy(asc(auditoria.id));
    expect(audConta.some((a) => (a.depois as Record<string, unknown>)?.status === "a_pagar")).toBe(true);

    const r1 = await estrategico(x.fin.id, x.viagemId);
    expect(r1.real.custo).toBe(r0.real.custo + 184000n);
    expect(r1.real.imposto).toBe(r0.real.imposto - arredondar(184000n * 7n, 100n));
    expect(r1.real.final).toBe(r0.real.final - 184000n + (r0.real.imposto - r1.real.imposto));
    expect(r1.ponte).toContainEqual({ rotulo: "Lungarno Hotels: valor atualizado", valor: -184000n });

    // em aberto: a conciliação lista a linha nova
    for (const p of x.parcelas) expect(await fin(() => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: (p.valor / 100n).toString() + "," + (p.valor % 100n).toString().padStart(2, "0") }))).toEqual({ ok: true });
    expect(await fin(() => baixarPagamento(x.pagHotel.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "2.981,76" }))).toEqual({ ok: true });
    expect(await fin(() => baixarPagamento(x.pagPasseio.id, { ...BAIXA_PAGAMENTO, contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await fin(() => baixarPagamento(x.pagAereo.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "7.520,00" }))).toEqual({ ok: true });
    expect(await fin(() => baixarPagamento(x.pagTransfer.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "1.000,00", cambioEfetivo: "6,1" }))).toEqual({ ok: true });
    expect(await fin(() => comissaoNaoRecebida(x.comissao.id, "Hotel não pagou"))).toEqual({ ok: true });
    expect(await fin(() => conciliar(x.viagemId))).toEqual({ ok: false, erro: "Ainda há valores em aberto: Palazzo Lungarno Nove (2/2)" });

    // paga a linha nova: a conta volta a paga e a margem não muda
    const antesDaBaixa = await estrategico(x.fin.id, x.viagemId);
    expect(await fin(() => baixarPagamento(linhas[1].id, { contaBancariaId: cb, pagoEm: hojeEmCuiaba(), valorOriginalPago: "1.840,00" }))).toEqual({ ok: true });
    expect((await db.select().from(contasPagar).where(eq(contasPagar.id, conta.id)))[0].status).toBe("paga");
    const r2 = await estrategico(x.fin.id, x.viagemId);
    expect(r2.real.final).toBe(antesDaBaixa.real.final);
    expect(await fin(() => conciliar(x.viagemId))).toEqual({ ok: true });
    expect(await comSessao(x.d.id, () => desfazerConciliacao(x.viagemId))).toEqual({ ok: true });

    // reenviar o mesmo previsto (ou baixar dentro do já pago) não cria linha
    expect(await fin(() => atualizarPrevisto(conta.id, "5.940,00", "Conferido"))).toEqual({ ok: true });
    expect(await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, conta.id))).toHaveLength(2);
  });

  it("EUR pago inteiro: a linha nova volta para a moeda pelo câmbio da conta; à vista com desconto: só o aumento", async () => {
    const x = await vendida();
    const fin = (acao: () => Promise<unknown>) => comSessao(x.fin.id, acao);
    expect(await fin(() => baixarPagamento(x.pagTransfer.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "1.000,00", cambioEfetivo: "6,1" }))).toEqual({ ok: true });
    const novo = x.transfer.previstoBrl + 61000n;
    expect(await fin(() => atualizarPrevisto(x.transfer.id, (novo / 100n).toString() + "," + (novo % 100n).toString().padStart(2, "0"), "Hora extra do motorista"))).toEqual({ ok: true });
    const lt = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, x.transfer.id)).orderBy(asc(pagamentosFornecedor.numero));
    expect(lt).toHaveLength(2);
    // pago 6.100,00; o aumento (610,00) cabe inteiro acima do pago
    expect(lt[1].valorBrlPrevisto).toBe(61000n);
    expect(lt[1].valorOriginal).toBe(arredondar(61000n * 10_000n, BigInt(x.transfer.cambioAplicado!.replace(".", ""))));

    // hotel à vista com 4% de desconto: pago 2.981,76 sobre 3.106,00; previsto sobe 100,00 → linha de 100,00
    expect(await fin(() => baixarPagamento(x.pagHotel.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "2.981,76" }))).toEqual({ ok: true });
    expect(await fin(() => atualizarPrevisto(x.hotel.id, "3.206,00", "Diária extra"))).toEqual({ ok: true });
    const lh = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, x.hotel.id)).orderBy(asc(pagamentosFornecedor.numero));
    expect(lh.map((l) => [l.numero, l.status, l.valorBrlPrevisto])).toEqual([
      [1, "pago", 298176n],
      [2, "a_pagar", 10000n],
    ]);
  });
});

describe("conciliar", () => {
  beforeEach(limparBanco);

  it("com algo em aberto: recusado com a lista curta; com tudo baixado grava a data e trava as alterações", async () => {
    const x = await vendida();
    const r = await comSessao(x.fin.id, () => conciliar(x.viagemId));
    expect(r).toEqual({
      ok: false,
      erro: "Ainda há valores em aberto: Parcela 1/2, Parcela 2/2, Palazzo Barocci e mais 4",
    });

    const fin = (acao: () => Promise<unknown>) => comSessao(x.fin.id, acao);
    for (const p of x.parcelas) expect(await fin(() => baixarParcela(p.id, { ...BAIXA_PARCELA, contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await fin(() => baixarPagamento(x.pagHotel.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "2.981,76" }))).toEqual({ ok: true });
    expect(await fin(() => baixarPagamento(x.pagPasseio.id, { ...BAIXA_PAGAMENTO, contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await fin(() => baixarPagamento(x.pagAereo.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "7.520,00" }))).toEqual({ ok: true });
    expect(await fin(() => conciliar(x.viagemId))).toEqual({ ok: false, erro: "Ainda há valores em aberto: Transfer FCO, Comissão Palazzo Hotels" });
    expect(await fin(() => baixarPagamento(x.pagTransfer.id, { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: "1.000,00", cambioEfetivo: "6,1" }))).toEqual({ ok: true });
    expect(await fin(() => comissaoNaoRecebida(x.comissao.id, "Hotel não pagou"))).toEqual({ ok: true });
    expect((await db.select().from(viagens).where(eq(viagens.id, x.viagemId)))[0].conciliadaEm).toBeNull();

    expect(await fin(() => conciliar(x.viagemId))).toEqual({ ok: true });
    const [v] = await db.select().from(viagens).where(eq(viagens.id, x.viagemId));
    expect(v.conciliadaEm).toBeInstanceOf(Date);
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, x.viagemId)).orderBy(asc(auditoria.id));
    expect(aud.at(-1)).toMatchObject({ usuarioId: x.fin.id, acao: "alterar", antes: { conciliadaEm: null } });
    expect((await ficha(x.fin.id, x.viagemId))!.status).toBe("conciliada");

    // conciliada: nada muda
    const antes = await estadoFinanceiro(x.viagemId);
    for (const [nome, acao] of Object.entries(todasAsActions(x))) {
      if (nome === "desfazerConciliacao") continue;
      expect([nome, await fin(acao)]).toEqual([nome, CONCILIADA]);
    }
    expect(await estadoFinanceiro(x.viagemId)).toBe(antes);

    expect(await comSessao(x.d.id, () => desfazerConciliacao(x.viagemId))).toEqual({ ok: true });
    expect(await fin(() => desfazerComissao(x.comissao.id))).toEqual({ ok: true });
  });
});

describe("obterViagemVendida", () => {
  beforeEach(limparBanco);

  it("somente financeiros recebem a ficha financeira e os comerciais recebem a projeção operacional exata", async () => {
    const x = await vendida();
    const op = await criarUsuarioTeste("operacional");
    for (const uid of [x.u.id, op.id]) {
      await expect(ficha(uid, x.viagemId)).rejects.toBeInstanceOf(ErroAcesso);
      const v = await comSessao(uid, () => obterVendaOperacional(x.viagemId));
      expect(v).toEqual({
        id: x.viagemId, codigo: expect.any(String), cliente: expect.any(String),
        destino: "Itália", inicio: "2027-08-14", fim: "2027-09-01",
        passageiros: expect.arrayContaining(["Marcos Souza", "Júlia Souza"]), consultor: "Teste consultor",
        status: "vendida", rotuloStatus: "Vendida", filial: "MT", somenteLeitura: false,
        venda: {
          aceiteEm: "2026-11-20", registradaPor: "Teste consultor", registradaEm: expect.any(Date),
          forma: "Boleto em 2x", precoProposta: x.parcelas.reduce((s, p) => s + p.valor, 0n),
          comprovante: null, observacao: null, conferidaEm: expect.any(Date),
        },
      });
    }

    const f = (await ficha(x.fin.id, x.viagemId))!;
    const total = x.parcelas.reduce((a, p) => a + p.valor, 0n);
    expect(f).toMatchObject({
      id: x.viagemId,
      codigo: expect.stringMatching(/^ECL-\d{4}-01$/),
      destino: "Itália",
      inicio: "2027-08-14",
      fim: "2027-09-01",
      passageiros: expect.arrayContaining(["Marcos Souza", "Júlia Souza"]),
      consultor: "Teste consultor",
      status: "vendida",
      rotuloStatus: "Vendida",
      conciliadaEm: null,
      venda: { aceiteEm: "2026-11-20", forma: "Boleto em 2x", parcelas: 2, faturaNome: "Marcos Souza", faturaDocumento: "529.982.247-25" },
      resumo: {
        valorVendido: total,
        recebido: 0n,
        aReceber: total,
        pagoFornecedores: 0n,
        aPagar: x.pagHotel.valorBrlPrevisto + x.pagPasseio.valorBrlPrevisto + x.pagTransfer.valorBrlPrevisto + x.pagAereo.valorBrlPrevisto,
      },
      divergencias: 1,
    });
    expect(f.parcelas.map((p) => [p.numero, p.status, p.rotuloMeio])).toEqual([
      [1, "a_receber", "Boleto"],
      [2, "a_receber", "Boleto"],
    ]);
    expect(f.contas).toHaveLength(4);
    const hotel = f.contas.find((c) => c.id === x.hotel.id)!;
    expect(hotel).toMatchObject({
      descricao: "Palazzo Barocci",
      fornecedor: "Palazzo Hotels",
      comissaoTipo: "a_receber",
      pagamentos: [{ id: x.pagHotel.id, status: "a_pagar" }],
      comissao: { id: x.comissao.id, valorPrevisto: 12424n },
    });
    expect(f.comissoes).toHaveLength(1);

    const e = await estrategico(x.fin.id, x.viagemId);
    expect(e.f.parcelas[0]).toHaveProperty("taxaPrevista");
    expect(e.planejada.final).toBe(e.ponte[0].valor);
    expect(e.ponte[0].rotulo).toBe("Margem planejada");
    expect(e.ponte.at(-1)).toEqual({ rotulo: "Margem real", valor: e.real.final });
    const d = await estrategico(x.d.id, x.viagemId);
    expect(d.real).toEqual(e.real);
  });

  it("cartão direto cancelado: a conferência não pede o fornecedor do cartão (mesma regra da action)", async () => {
    const x = await vendida({ aCompletar: true, cartao: "hotel" });
    expect(await comSessao(x.fin.id, () => cancelarParcela(x.parcelas[0].id, "Pedido do cliente"))).toEqual({ ok: true });
    const f = (await ficha(x.fin.id, x.viagemId))!;
    expect(f.cartaoFornecedor).toBeNull();
    expect(f.venda.cartaoDireto).toBeNull();
    expect(f.venda).toMatchObject({ faturaNome: null, faturaDocumento: null, conferidaEm: null, conferidaPor: null, faturaEmitida: false });
    const lista = await comSessao(x.fin.id, () => listarOrcamentos());
    expect(lista[0].vendaACompletar).toBe(true);
  });

  it("titular com CPF preenche a conferência; conferida, a ficha traz quem conferiu pelo nome", async () => {
    const x = await vendida({ aCompletar: true });
    const [{ clienteId }] = await db.select({ clienteId: viagens.clienteId }).from(viagens).where(eq(viagens.id, x.viagemId));
    await db.update(pessoas).set({ cpf: "52998224725" }).where(and(eq(pessoas.clienteId, clienteId), eq(pessoas.titular, true)));
    const antes = (await ficha(x.fin.id, x.viagemId))!;
    expect(antes.venda).toMatchObject({
      titularNome: "Marcos Souza", titularDocumento: "529.982.247-25",
      faturaNome: null, faturaDocumento: null, conferidaEm: null, conferidaPor: null,
    });
    const r = await comSessao(x.fin.id, () =>
      completarVenda(x.vendaId, {
        faturaNome: antes.venda.titularNome!, faturaDocumento: antes.venda.titularDocumento!,
        parcelas: x.parcelas.map((p) => ({ id: p.id, vencimento: p.vencimento })),
      }),
    );
    expect(r.ok).toBe(true);
    const depois = (await ficha(x.fin.id, x.viagemId))!;
    expect(depois.venda).toMatchObject({
      faturaNome: "Marcos Souza", faturaDocumento: "529.982.247-25",
      conferidaEm: expect.any(Date), conferidaPor: "Teste fin_operacional", faturaEmitida: false,
    });
  });

  it("conciliada aparece como concluída na lista e na ficha operacional dos dois perfis", async () => {
    const x = await vendida();
    const op = await criarUsuarioTeste("operacional");
    await db.update(viagens).set({ conciliadaEm: new Date() }).where(eq(viagens.id, x.viagemId));
    for (const u of [x.u, op]) {
      const linha = (await comSessao(u.id, () => listarOrcamentos()))[0];
      expect(linha.statusViagem).toEqual({ status: "concluida", rotulo: "Concluída" });
      for (const k of ["margemVendida", "estrategico", "vendaACompletar"]) expect(linha).not.toHaveProperty(k);
      expect(await comSessao(u.id, () => obterVendaOperacional(x.viagemId))).toMatchObject({ status: "concluida", somenteLeitura: true });
    }
    expect((await comSessao(x.fin.id, () => listarOrcamentos()))[0]).toMatchObject({ vendaACompletar: false, statusViagem: { status: "conciliada" } });
  });

  it("inexistente → null; não logado → erro", async () => {
    const x = await vendida();
    expect(await ficha(x.fin.id, "00000000-0000-4000-8000-000000000000")).toBeNull();
    expect(await ficha(x.fin.id, "x")).toBeNull();
    await expect(obterViagemVendida(x.viagemId)).rejects.toThrow();
  });
});

describe("margens das viagens vendidas em lote", () => {
  beforeEach(limparBanco);

  it("listarOrcamentos e margensVendidas dão a mesma margem da ficha; sem camada estratégica, nada", async () => {
    const x = await vendida();
    expect(await comSessao(x.fin.id, () => atualizarPrevisto(x.passeio.id, "684,00", "Reajuste"))).toEqual({ ok: true });
    const e = await estrategico(x.fin.id, x.viagemId);
    const lote = await margensVendidas([x.viagemId, x.viagemId, "00000000-0000-4000-8000-000000000000"]);
    expect([...lote.keys()]).toEqual([x.viagemId]);
    expect(lote.get(x.viagemId)).toEqual(e.f.estrategico);

    const lista = await comSessao(x.fin.id, () => listarOrcamentos());
    const linha = lista.find((l) => l.id === x.viagemId)!;
    expect(linha.margemVendida).toEqual({ planejadaPct: e.planejada.finalPct, realPct: e.real.finalPct });
    expect(linha.statusViagem?.status).toBe("vendida");
    const doConsultor = (await comSessao(x.u.id, () => listarOrcamentos())).find((l) => l.id === x.viagemId)!;
    expect(doConsultor.margemVendida).toBeUndefined();
    expect(doConsultor.estrategico).toBeUndefined();
  });
});

describe("restrições da venda (0018)", () => {
  beforeEach(limparBanco);

  /** Código do erro do Postgres (o drizzle embrulha o erro do driver em `cause`). */
  async function codigoDoErro(p: Promise<unknown>): Promise<string | undefined> {
    try {
      await p;
    } catch (e) {
      const x = e as { code?: string; cause?: { code?: string } };
      return x.cause?.code ?? x.code;
    }
    return undefined;
  }

  const semId = <T extends { id: string }>(x: T): Omit<T, "id"> => Object.fromEntries(Object.entries(x).filter(([k]) => k !== "id")) as Omit<T, "id">;

  it("comissão por conta, parcela por (venda, número), pagamento por (conta, número) e conta ativa por item são únicos", async () => {
    const x = await vendida();
    const comissao = semId(x.comissao);
    expect(await codigoDoErro(db.insert(comissoes).values(comissao))).toBe("23505");
    const parcela = semId(x.parcelas[0]);
    expect(await codigoDoErro(db.insert(parcelasReceber).values(parcela))).toBe("23505");
    const pagamento = semId(x.pagPasseio);
    expect(await codigoDoErro(db.insert(pagamentosFornecedor).values(pagamento))).toBe("23505");
    const conta = semId(x.passeio);
    expect(await codigoDoErro(db.insert(contasPagar).values(conta))).toBe("23505");
    // excluída logicamente, outra conta ativa do mesmo item é aceita
    await db.update(contasPagar).set({ excluidoEm: new Date() }).where(eq(contasPagar.id, x.passeio.id));
    expect(await codigoDoErro(db.insert(contasPagar).values(conta))).toBeUndefined();
  });
});

describe("conta bancária nas baixas da viagem (4a)", () => {
  beforeEach(limparBanco);

  const ESCOLHA = { ok: false, erro: "Escolha a conta bancária", campos: { contaBancariaId: "Escolha a conta bancária" } };

  it("sem conta, conta inexistente ou desativada → 'Escolha a conta bancária' no campo; nada gravado", async () => {
    const x = await vendida();
    const inativa = await contaBancaria(x.fin.id, "Conta antiga");
    expect((await comSessao(x.fin.id, () => desativarContaBancaria(inativa))).ok).toBe(true);
    const antes = await estadoFinanceiro(x.viagemId);
    const fin = (acao: () => Promise<unknown>) => comSessao(x.fin.id, acao);
    const p = x.parcelas[0].id;
    for (const conta of [{}, { contaBancariaId: "" }, { contaBancariaId: "00000000-0000-4000-8000-000000000000" }, { contaBancariaId: inativa }]) {
      expect(await fin(() => baixarParcela(p, { recebidaEm: "2026-11-21", valorRecebido: reais(x.parcelas[0].valor), ...conta } as never))).toEqual(ESCOLHA);
      expect(await fin(() => baixarPagamento(x.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "500,00", ...conta } as never))).toEqual(ESCOLHA);
      expect(await fin(() => registrarComissao(x.comissao.id, { recebidaEm: "2026-11-21", valorRecebido: "124,24", ...conta } as never))).toEqual(ESCOLHA);
    }
    expect(await estadoFinanceiro(x.viagemId)).toBe(antes);
    // a regra da linha vem antes da conta: parcela já recebida continua "Parcela já recebida"
    expect(await fin(() => baixarParcela(p, { recebidaEm: "2026-11-21", valorRecebido: reais(x.parcelas[0].valor), contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await fin(() => baixarParcela(p, { recebidaEm: "2026-11-21", valorRecebido: reais(x.parcelas[0].valor), contaBancariaId: inativa }))).toEqual({
      ok: false,
      erro: "Parcela já recebida",
    });
  });

  it("com conta: grava conta_bancaria_id na parcela, no pagamento e na comissão; desfazer limpa", async () => {
    const x = await vendida();
    const desde = await ultimaAuditoria();
    const fin = (acao: () => Promise<unknown>) => comSessao(x.fin.id, acao);
    const p = x.parcelas[0];
    expect(await fin(() => baixarParcela(p.id, { recebidaEm: "2026-11-21", valorRecebido: reais(p.valor), contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await fin(() => baixarPagamento(x.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "500,00", contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await fin(() => registrarComissao(x.comissao.id, { recebidaEm: "2026-11-21", valorRecebido: "124,24", contaBancariaId: cb }))).toEqual({ ok: true });
    expect((await db.select().from(parcelasReceber).where(eq(parcelasReceber.id, p.id)))[0]).toMatchObject({ status: "recebida", contaBancariaId: cb });
    expect((await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.id, x.pagPasseio.id)))[0]).toMatchObject({ status: "pago", contaBancariaId: cb });
    expect((await db.select().from(comissoes).where(eq(comissoes.id, x.comissao.id)))[0]).toMatchObject({ status: "recebida", contaBancariaId: cb });
    const aud = await db.select().from(auditoria).where(and(eq(auditoria.registroId, p.id), eq(auditoria.acao, "alterar"), gt(auditoria.id, desde))).orderBy(asc(auditoria.id));
    expect(aud[0]).toMatchObject({ antes: { contaBancariaId: null }, depois: { contaBancariaId: cb } });

    expect(await fin(() => desfazerBaixaParcela(p.id))).toEqual({ ok: true });
    expect(await fin(() => desfazerBaixaPagamento(x.pagPasseio.id))).toEqual({ ok: true });
    expect(await fin(() => desfazerComissao(x.comissao.id))).toEqual({ ok: true });
    expect((await db.select().from(parcelasReceber).where(eq(parcelasReceber.id, p.id)))[0]).toMatchObject({ status: "a_receber", contaBancariaId: null });
    expect((await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.id, x.pagPasseio.id)))[0]).toMatchObject({ status: "a_pagar", contaBancariaId: null });
    expect((await db.select().from(comissoes).where(eq(comissoes.id, x.comissao.id)))[0]).toMatchObject({ status: "prevista", contaBancariaId: null });
  });

  it("observação: a nova entra em linha nova; desfazer mantém a anterior e o motivo do cancelamento", async () => {
    const x = await vendida();
    const fin = (acao: () => Promise<unknown>) => comSessao(x.fin.id, acao);
    const obs = async (id: string) => (await db.select().from(parcelasReceber).where(eq(parcelasReceber.id, id)))[0].observacao;
    const [p, q] = x.parcelas;
    const cheio = (v: bigint) => ({ recebidaEm: "2026-11-21", valorRecebido: reais(v), contaBancariaId: cb });

    expect(await fin(() => baixarParcela(p.id, { ...cheio(p.valor), observacao: "A" }))).toEqual({ ok: true });
    expect(await fin(() => desfazerBaixaParcela(p.id))).toEqual({ ok: true });
    expect(await obs(p.id)).toBe("A");
    expect(await fin(() => baixarParcela(p.id, { ...cheio(p.valor), observacao: "B" }))).toEqual({ ok: true });
    expect(await obs(p.id)).toBe("A\nB");
    // sem observação nova: mantém a que havia
    expect(await fin(() => desfazerBaixaParcela(p.id))).toEqual({ ok: true });
    expect(await fin(() => baixarParcela(p.id, cheio(p.valor)))).toEqual({ ok: true });
    expect(await obs(p.id)).toBe("A\nB");

    // cancelada → desfeita → baixada: o motivo continua
    expect(await fin(() => cancelarParcela(q.id, "Cliente pediu"))).toEqual({ ok: true });
    expect(await fin(() => desfazerBaixaParcela(q.id))).toEqual({ ok: true });
    expect(await obs(q.id)).toBe("Cliente pediu");
    // valor diferente exige explicação nova, mesmo havendo observação anterior
    expect(await fin(() => baixarParcela(q.id, cheio(q.valor - 100n)))).toMatchObject({ ok: false, erro: "Explique a diferença do valor recebido" });
    expect(await fin(() => baixarParcela(q.id, { ...cheio(q.valor), observacao: "B" }))).toEqual({ ok: true });
    expect(await obs(q.id)).toBe("Cliente pediu\nB");
  });

  it("achado 5: o motivo do cancelamento é anexado à observação que havia (não a sobrescreve)", async () => {
    const x = await vendida();
    const fin = (acao: () => Promise<unknown>) => comSessao(x.fin.id, acao);
    const p = x.parcelas[0];
    expect(await fin(() => baixarParcela(p.id, { recebidaEm: "2026-11-21", valorRecebido: reais(p.valor), contaBancariaId: cb, observacao: "Pago em duas transferências" }))).toEqual({ ok: true });
    expect(await fin(() => desfazerBaixaParcela(p.id))).toEqual({ ok: true });
    expect(await fin(() => cancelarParcela(p.id, "Cliente pediu o cancelamento"))).toEqual({ ok: true });
    expect((await db.select().from(parcelasReceber).where(eq(parcelasReceber.id, p.id)))[0].observacao).toBe("Pago em duas transferências\nCliente pediu o cancelamento");
  });

  it("margem real idêntica à da 3b para o mesmo cenário (núcleo com conta × colunas gravadas à mão, sem conta)", async () => {
    const x = await vendida();
    const fin = (acao: () => Promise<unknown>) => comSessao(x.fin.id, acao);
    const p = x.parcelas[0];
    // pelo núcleo (action com conta)
    expect(await fin(() => baixarParcela(p.id, { recebidaEm: "2026-11-20", valorRecebido: reais(p.valor - 10000n), taxaEfetiva: "10,00", observacao: "Desconto", contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await fin(() => baixarPagamento(x.pagTransfer.id, { pagoEm: "2026-11-21", valorOriginalPago: "960,00", cambioEfetivo: "6,5000", contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await fin(() => registrarComissao(x.comissao.id, { recebidaEm: "2026-11-21", valorRecebido: "100,00", contaBancariaId: cb }))).toEqual({ ok: true });
    const comConta = await estrategico(x.fin.id, x.viagemId);

    // desfaz pelo núcleo e grava o mesmo cenário à mão, como a 3b gravava (colunas da baixa, sem conta bancária)
    expect(await fin(() => desfazerBaixaParcela(p.id))).toEqual({ ok: true });
    expect(await fin(() => desfazerBaixaPagamento(x.pagTransfer.id))).toEqual({ ok: true });
    expect(await fin(() => desfazerComissao(x.comissao.id))).toEqual({ ok: true });
    await db
      .update(parcelasReceber)
      .set({ status: "recebida", recebidaEm: "2026-11-20", valorRecebido: p.valor - 10000n, taxaEfetiva: 1000n })
      .where(eq(parcelasReceber.id, p.id));
    await db
      .update(pagamentosFornecedor)
      .set({ status: "pago", pagoEm: "2026-11-21", valorOriginalPago: 96000n, cambioEfetivo: "6.5000", valorBrlPago: converter(96000n, "6.5000") })
      .where(eq(pagamentosFornecedor.id, x.pagTransfer.id));
    await db.update(contasPagar).set({ status: "paga" }).where(eq(contasPagar.id, x.transfer.id));
    await db.update(comissoes).set({ status: "recebida", recebidaEm: "2026-11-21", valorRecebido: 10000n }).where(eq(comissoes.id, x.comissao.id));
    const semConta = await estrategico(x.fin.id, x.viagemId);

    expect(json(comConta.real)).toBe(json(semConta.real));
    expect(json(comConta.ponte)).toBe(json(semConta.ponte));
    expect(json(comConta.f.estrategico)).toBe(json(semConta.f.estrategico));
    // e os números são os da 3b: parcela a menos, taxa efetiva, câmbio e comissão
    expect(comConta.real.final).not.toBe(comConta.planejada.final);
    expect(comConta.ponte).toContainEqual({ rotulo: "Recebido a menos", valor: expect.any(BigInt) });
  });
});

describe("conta retirada na negociação e conta cancelada (etapa 4)", () => {
  beforeEach(limparBanco);

  /** Cria a V2 da viagem (cópia da V1) e marca a conta como retirada nela. */
  async function retirarNaV2(x: Fixture, contaId: string, cancelada = false) {
    const [v1] = await db.select().from(versoesPrecificacao).where(and(eq(versoesPrecificacao.viagemId, x.viagemId), eq(versoesPrecificacao.numero, 1)));
    const [v2] = await db.insert(versoesPrecificacao).values({ ...v1, id: undefined, numero: 2, status: "devolvida", comentario: "Teste" }).returning();
    await db
      .update(contasPagar)
      .set({ retiradaVersaoId: v2.id, retiradaEm: new Date(), ...(cancelada ? { status: "cancelada" as const } : {}) })
      .where(eq(contasPagar.id, contaId));
    return v2;
  }

  const RETIRADA = { ok: false, erro: "Conta retirada na negociação V2: use Reembolsos ou a contestação" };

  it("previsto, forma de pagamento e tipo de comissão da conta retirada: recusados com a versão, nada gravado", async () => {
    const x = await vendida();
    await retirarNaV2(x, x.hotel.id);
    const antes = await estadoFinanceiro(x.viagemId);
    expect(await comSessao(x.fin.id, () => atualizarPrevisto(x.hotel.id, "600,00", "Fornecedor reajustou"))).toEqual(RETIRADA);
    expect(await comSessao(x.fin.id, () => definirFormaFornecedor(x.hotel.id, { tipo: "a_vista", vencimento: "2027-07-01" }))).toEqual(RETIRADA);
    expect(await comSessao(x.fin.id, () => definirComissaoTipo(x.hotel.id, { tipo: "descontada" }))).toEqual(RETIRADA);
    expect(await estadoFinanceiro(x.viagemId)).toBe(antes);
    // A contestação continua (a mensagem manda para ela).
    expect(await comSessao(x.fin.id, () => contestar(x.hotel.id, "Cobrança depois da retirada"))).toEqual({ ok: true });
  });

  it("conta cancelada na negociação: previsto, forma e tipo de comissão recusados com o texto próprio, nada gravado", async () => {
    const x = await vendida();
    await retirarNaV2(x, x.passeio.id, true);
    const antes = await estadoFinanceiro(x.viagemId);
    const CANCELADA = { ok: false, erro: "Conta cancelada na negociação V2" };
    expect(await comSessao(x.fin.id, () => atualizarPrevisto(x.passeio.id, "600,00", "Fornecedor reajustou"))).toEqual(CANCELADA);
    expect(await comSessao(x.fin.id, () => definirFormaFornecedor(x.passeio.id, { tipo: "a_vista", vencimento: "2027-07-01" }))).toEqual(CANCELADA);
    expect(await comSessao(x.fin.id, () => definirComissaoTipo(x.passeio.id, { tipo: "descontada" }))).toEqual(CANCELADA);
    expect(await estadoFinanceiro(x.viagemId)).toBe(antes);
  });

  it("baixa de pagamento de conta cancelada: recusada, nada gravado", async () => {
    const x = await vendida();
    await db.update(contasPagar).set({ status: "cancelada" }).where(eq(contasPagar.id, x.passeio.id));
    const antes = await estadoFinanceiro(x.viagemId);
    expect(await comSessao(x.fin.id, () => baixarPagamento(x.pagPasseio.id, { ...BAIXA_PAGAMENTO, contaBancariaId: cb }))).toEqual({
      ok: false,
      erro: "Conta cancelada na negociação: não há o que pagar",
    });
    expect(await estadoFinanceiro(x.viagemId)).toBe(antes);
  });

  it("desfazer a baixa de linha paga de conta retirada (e cancelada): aceito; a conta continua cancelada", async () => {
    const x = await vendida();
    expect(await comSessao(x.fin.id, () => baixarPagamento(x.pagPasseio.id, { ...BAIXA_PAGAMENTO, contaBancariaId: cb }))).toEqual({ ok: true });
    await retirarNaV2(x, x.passeio.id, true);
    expect(await comSessao(x.fin.id, () => desfazerBaixaPagamento(x.pagPasseio.id))).toEqual({ ok: true });
    const [p] = await db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.id, x.pagPasseio.id));
    expect(p.status).toBe("a_pagar");
    const [c] = await db.select().from(contasPagar).where(eq(contasPagar.id, x.passeio.id));
    expect(c.status).toBe("cancelada");
  });
});

describe("conciliação e negociação (etapa 4, C8)", () => {
  beforeEach(limparBanco);

  /** Baixa tudo o que está em aberto na viagem: parcelas, pagamentos (EUR a 6,1) e comissões (não será recebida). */
  async function quitarTudo(x: Fixture) {
    const fin = (acao: () => Promise<unknown>) => comSessao(x.fin.id, acao);
    for (const p of await db.select().from(parcelasReceber).where(and(eq(parcelasReceber.vendaId, x.vendaId), eq(parcelasReceber.status, "a_receber")))) {
      expect(await fin(() => baixarParcela(p.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: reais(p.valor) }))).toEqual({ ok: true });
    }
    const contas = await db.select().from(contasPagar).where(and(eq(contasPagar.viagemId, x.viagemId), inArray(contasPagar.status, ["a_pagar", "paga"])));
    for (const c of contas) {
      for (const pg of await db.select().from(pagamentosFornecedor).where(and(eq(pagamentosFornecedor.contaId, c.id), eq(pagamentosFornecedor.status, "a_pagar")))) {
        const baixa = { contaBancariaId: cb, pagoEm: "2026-11-21", valorOriginalPago: reais(pg.valorOriginal), ...(c.moeda === "BRL" ? {} : { cambioEfetivo: "6,1" }) };
        expect(await fin(() => baixarPagamento(pg.id, baixa))).toEqual({ ok: true });
      }
    }
    for (const c of await db.select().from(comissoes).where(and(eq(comissoes.viagemId, x.viagemId), eq(comissoes.status, "prevista")))) {
      expect(await fin(() => comissaoNaoRecebida(c.id, "Hotel não pagou"))).toEqual({ ok: true });
    }
  }

  it("negociação aberta: em andamento; aplicada e não conferida: a conferir; conferida e quitada: concilia", async () => {
    const x = await vendida({ regras: { custoFixoMensal: "0" } });
    const vig = await comSessao(x.d.id, () => regrasVigentes());
    expect((await comSessao(x.d.id, () => salvarRegras({ ...vig.valores, margemMinimaPct: "0.000" }))).ok).toBe(true);
    const fin = () => comSessao(x.fin.id, () => conciliar(x.viagemId));

    expect(await comSessao(x.u.id, () => registrarNegociacao(x.viagemId, "Cliente pediu desconto no hotel"))).toEqual({ ok: true });
    expect(await fin()).toEqual({ ok: false, erro: MSG_NEGOCIACAO_EM_ANDAMENTO });

    const [venda] = await db.select().from(vendas).where(eq(vendas.id, x.vendaId));
    const r = await comSessao(x.u.id, () =>
      enviarParaAprovacao(x.viagemId, { forma: { tipo: "boleto", parcelas: 2 }, alteracao: "Desconto", valorNegociado: formatarReais(venda.total - 20000n) }),
    );
    expect(r).toMatchObject({ ok: true, situacao: "aprovada" });
    const v2 = (r as { id: string }).id;
    await quitarTudo(x);
    // Tudo baixado: só a conferência segura a conciliação.
    expect(await fin()).toEqual({ ok: false, erro: MSG_NEGOCIACAO_A_CONFERIR });
    expect((await db.select().from(viagens).where(eq(viagens.id, x.viagemId)))[0].conciliadaEm).toBeNull();

    expect(await comSessao(x.fin.id, () => conferirNegociacao(v2, {}))).toEqual({ ok: true });
    expect(await fin()).toEqual({ ok: true });
  }, 90_000);
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { custosDoSnapshot, precoCalculado, type Snapshot } from "@/domain/aprovacoes";
import type { FormaPagamento } from "@/domain/precificacao";
import { db } from "@/server/db/client";
import { parcelasReceber, vendas, versoesPrecificacao } from "@/server/db/schema";
import { aprovar, enviarParaAprovacao } from "@/server/actions/aprovacoes";
import { registrarNegociacao } from "@/server/actions/vendas";
import { baixarParcela } from "@/server/actions/financeiro-viagem";
import { salvarCotacao } from "@/server/actions/viagens";
import { lerRegrasDaVersao } from "@/server/queries/regras";
import { MSG_A_PARTE_SO_INCLUSAO } from "@/server/vendas/montar-versao";
import { comSessao, limparBanco } from "../helpers/db";
import { contaBancaria, cotacao, item, vendida, type Fixture } from "../helpers/venda";

// Revisão de 11/12/2026: o passeio comprado depois da venda é cobrado à parte, sem mexer nas parcelas combinadas.

const PIX: FormaPagamento = { tipo: "pix", parcelas: 1 };
const VENC = "2027-01-05";
const MOTIVO = "Cliente pediu para incluir o passeio na Torre Eiffel";

const parcelasDa = (vendaId: string) =>
  db.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, vendaId)).orderBy(asc(parcelasReceber.numero));
const vendaDe = async (id: string) => (await db.select().from(vendas).where(eq(vendas.id, id)))[0];

/** Abre a negociação, inclui o passeio (R$ 1.500,00) e envia; aprova pelo Diretor se precisar. */
async function incluirPasseio(x: Fixture, o: { aParte?: { forma: FormaPagamento; vencimento: string } | null } = {}) {
  expect((await comSessao(x.u.id, () => registrarNegociacao(x.viagemId, MOTIVO))).ok).toBe(true);
  const passeio = await item(x.u.id, x.viagemId, { tipo: "Passeio", servico: "Torre Eiffel", cidade: "Paris" });
  await cotacao(x.u.id, passeio, { valor: "1.500,00" });
  const venda = await vendaDe(x.vendaId);
  const r = await comSessao(x.u.id, () =>
    enviarParaAprovacao(x.viagemId, { forma: venda.forma as FormaPagamento, alteracao: "", tipo: "negociacao_cliente", motivo: MOTIVO, aParte: o.aParte ?? null }),
  );
  if (!r.ok) return r;
  if (r.situacao === "diretor") {
    const a = await comSessao(x.d.id, () => aprovar(r.id));
    if (!a.ok) return a;
  }
  return r;
}

describe("negociação que só inclui itens, cobrada à parte", () => {
  beforeEach(limparBanco);

  it("a diferença vira parcela nova em Pix; as parcelas combinadas não mudam de valor nem de vencimento; o total é o vendido + a fórmula do item", async () => {
    const x = await vendida();
    const antes = await parcelasDa(x.vendaId);
    const vendaAntes = await vendaDe(x.vendaId);
    const r = await incluirPasseio(x, { aParte: { forma: PIX, vencimento: VENC } });
    expect(r).toMatchObject({ ok: true });

    const [ver] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, (r as { id: string }).id));
    expect(ver.cobrancaAParte).toMatchObject({ forma: PIX, vencimento: VENC });
    // Preço: o da venda + (fórmula com o passeio − fórmula sem ele), nas regras e forma da venda.
    const [vendida0] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, vendaAntes.versaoId));
    const regras = await lerRegrasDaVersao(vendida0.regrasVersaoId);
    const forma = vendaAntes.forma as FormaPagamento;
    const delta =
      precoCalculado(custosDoSnapshot(ver.snapshot as Snapshot).custo, forma, regras)! -
      precoCalculado(custosDoSnapshot(vendida0.snapshot as Snapshot).custo, forma, regras)!;
    expect(delta).toBeGreaterThan(0n);

    const depois = await parcelasDa(x.vendaId);
    expect(depois).toHaveLength(antes.length + 1);
    for (const p of antes) {
      const q = depois.find((d) => d.id === p.id)!;
      expect({ valor: q.valor, vencimento: q.vencimento, meio: q.meio, status: q.status, taxaPrevista: q.taxaPrevista }).toEqual({
        valor: p.valor, vencimento: p.vencimento, meio: p.meio, status: p.status, taxaPrevista: p.taxaPrevista,
      });
    }
    const nova = depois.at(-1)!;
    expect(nova).toMatchObject({ meio: "pix", vencimento: VENC, status: "a_receber", aParte: true });
    const vendaDepois = await vendaDe(x.vendaId);
    expect(vendaDepois.total - vendaAntes.total).toBe(nova.valor);
    expect(nova.valor).toBe(delta);
    expect(depois.reduce((a, p) => a + p.valor, 0n)).toBe(vendaDepois.total);
    // A forma da venda continua a combinada.
    expect(vendaDepois.forma).toEqual(vendaAntes.forma);
  }, 60_000);

  it("à parte com item vendido alterado: recusado com o motivo; sem à parte, a negociação segue o caminho de sempre", async () => {
    const x = await vendida();
    expect((await comSessao(x.u.id, () => registrarNegociacao(x.viagemId, MOTIVO))).ok).toBe(true);
    // Troca o valor do passeio vendido (Coliseu, R$ 500,00).
    const vendaAntes = await vendaDe(x.vendaId);
    const [v0] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, vendaAntes.versaoId));
    const passeioVendido = (v0.snapshot as Snapshot).itens.find((i) => i.tipo === "Passeio")!;
    const c = await comSessao(x.u.id, () => salvarCotacao(passeioVendido.id, { moeda: "BRL", valor: "650,00", fornecedorId: passeioVendido.escolhida.fornecedorId } as never, passeioVendido.escolhida.id));
    expect(c.ok).toBe(true);
    const r = await comSessao(x.u.id, () =>
      enviarParaAprovacao(x.viagemId, { forma: vendaAntes.forma as FormaPagamento, alteracao: "", tipo: "negociacao_cliente", motivo: MOTIVO, aParte: { forma: PIX, vencimento: VENC } }),
    );
    expect(r).toEqual({ ok: false, erro: MSG_A_PARTE_SO_INCLUSAO });
  }, 60_000);

  it("venda em cartão direto no fornecedor: abre a negociação e inclui o passeio à parte; sem à parte, recusa (R2)", async () => {
    const x = await vendida({ cartao: "hotel" });
    const semAParte = await incluirPasseio(x);
    expect(semAParte).toMatchObject({ ok: false });
    const antes = await parcelasDa(x.vendaId);
    const venda = await vendaDe(x.vendaId);
    const r = await comSessao(x.u.id, () =>
      enviarParaAprovacao(x.viagemId, { forma: venda.forma as FormaPagamento, alteracao: "", tipo: "negociacao_cliente", motivo: MOTIVO, aParte: { forma: PIX, vencimento: VENC } }),
    );
    expect(r).toMatchObject({ ok: true });
    if (r.ok && r.situacao === "diretor") expect((await comSessao(x.d.id, () => aprovar(r.id))).ok).toBe(true);
    const depois = await parcelasDa(x.vendaId);
    expect(depois).toHaveLength(antes.length + 1);
    expect(depois.find((p) => p.id === antes[0].id)).toMatchObject({ meio: "cartao_fornecedor", valor: antes[0].valor });
    expect(depois.at(-1)).toMatchObject({ meio: "pix", aParte: true });
  }, 60_000);

  it("uma negociação depois (sem à parte) não reaproveita a parcela à parte em aberto", async () => {
    const x = await vendida();
    expect(await incluirPasseio(x, { aParte: { forma: PIX, vencimento: VENC } })).toMatchObject({ ok: true });
    const comAParte = await parcelasDa(x.vendaId);
    const extra = comAParte.at(-1)!;
    // V3: inclui um transfer e redivide normalmente.
    expect((await comSessao(x.u.id, () => registrarNegociacao(x.viagemId, "Cliente pediu mais um transfer em Paris"))).ok).toBe(true);
    const t = await item(x.u.id, x.viagemId, { tipo: "Transfer", servico: "Transfer Paris", cidade: "Paris" });
    await cotacao(x.u.id, t, { valor: "300,00" });
    const venda = await vendaDe(x.vendaId);
    const r = await comSessao(x.u.id, () =>
      enviarParaAprovacao(x.viagemId, { forma: venda.forma as FormaPagamento, alteracao: "", tipo: "negociacao_cliente", motivo: "Cliente pediu mais um transfer em Paris" }),
    );
    expect(r).toMatchObject({ ok: true });
    if (r.ok && r.situacao === "diretor") expect((await comSessao(x.d.id, () => aprovar(r.id))).ok).toBe(true);
    const depois = await parcelasDa(x.vendaId);
    expect(depois.find((p) => p.id === extra.id)).toMatchObject({ valor: extra.valor, meio: "pix", vencimento: VENC, status: "a_receber" });
    expect(depois.reduce((a, p) => a + p.valor, 0n)).toBe((await vendaDe(x.vendaId)).total);
  }, 60_000);

  it("recebimento parcial da parcela à parte: o saldo continua à parte", async () => {
    const x = await vendida();
    expect(await incluirPasseio(x, { aParte: { forma: PIX, vencimento: VENC } })).toMatchObject({ ok: true });
    const extra = (await parcelasDa(x.vendaId)).at(-1)!;
    const cb = await contaBancaria(x.fin.id);
    expect(await comSessao(x.fin.id, () => baixarParcela(extra.id, { recebidaEm: "2026-11-21", valorRecebido: "100,00", contaBancariaId: cb, parcial: true }))).toEqual({ ok: true });
    expect((await parcelasDa(x.vendaId)).at(-1)).toMatchObject({ aParte: true, status: "a_receber", valor: extra.valor - 10000n, meio: "pix" });
  }, 60_000);
});

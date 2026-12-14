import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import type { Snapshot } from "@/domain/aprovacoes";
import { MSG_R14 } from "@/domain/negociacao";
import type { FormaPagamento } from "@/domain/precificacao";
import { db, sql as pg } from "@/server/db/client";
import { faturas, faturasVersoes, lancamentosFinanceiros, parcelasReceber, vendas, versoesPrecificacao, type DadosFatura } from "@/server/db/schema";
import { aprovar, enviarParaAprovacao } from "@/server/actions/aprovacoes";
import { cancelarFatura, corrigirDadosDaFatura, emitirFatura } from "@/server/actions/faturas";
import { registrarNegociacao } from "@/server/actions/vendas";
import { vendasParaFaturar } from "@/server/queries/faturas";
import { detalheDaConferencia } from "@/server/queries/negociacoes";
import { obterViagemVendida } from "@/server/queries/vendas";
import { comSessao, limparBanco } from "../helpers/db";
import { cotacao, item, vendida, type Fixture } from "../helpers/venda";

// Decisão 14/12/2026 (spec 2026-12-14-fatura-imutavel): depois da fatura, a negociação só inclui itens cobrados à
// parte, que saem numa fatura complementar, só deles. A fatura emitida não muda.

const PIX: FormaPagamento = { tipo: "pix", parcelas: 1 };
const VENC = "2027-01-05";
const MOTIVO = "Cliente pediu para incluir o passeio na Torre Eiffel";

const vendaDe = async (id: string) => (await db.select().from(vendas).where(eq(vendas.id, id)))[0];
const versao = async (id: string) => (await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, id)))[0];
const parcelasDa = (vendaId: string) => db.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, vendaId)).orderBy(asc(parcelasReceber.numero));
const faturaN = async (numero: number) => {
  const [f] = await db.select().from(faturas).where(eq(faturas.numero, numero));
  const [v] = await db.select().from(faturasVersoes).where(eq(faturasVersoes.faturaId, f.id));
  return { f, dados: v.dados as DadosFatura };
};

/** Abre a negociação, inclui o passeio (R$ 1.500,00) e envia; aprova pelo Diretor se precisar. */
async function incluirPasseio(x: Fixture, aParte: { forma: FormaPagamento; vencimento: string } | null) {
  expect((await comSessao(x.u.id, () => registrarNegociacao(x.viagemId, MOTIVO))).ok).toBe(true);
  const passeio = await item(x.u.id, x.viagemId, { tipo: "Passeio", servico: "Torre Eiffel", cidade: "Paris" });
  await cotacao(x.u.id, passeio, { valor: "1.500,00" });
  const venda = await vendaDe(x.vendaId);
  const r = await comSessao(x.u.id, () =>
    enviarParaAprovacao(x.viagemId, { forma: venda.forma as FormaPagamento, alteracao: "", tipo: "negociacao_cliente", motivo: MOTIVO, aParte }),
  );
  if (!r.ok) return r;
  if (r.situacao === "diretor") {
    const a = await comSessao(x.d.id, () => aprovar(r.id));
    if (!a.ok) return a;
  }
  return { ...r, passeio };
}

const conferir = (versaoId: string) => db.update(versoesPrecificacao).set({ conferidaEm: new Date() }).where(eq(versoesPrecificacao.id, versaoId));

describe("fatura complementar", () => {
  beforeEach(limparBanco, 60_000);

  it("inclusão à parte depois da fatura: a fila mostra a complementar; emitida, leva só os itens e as parcelas novas", async () => {
    const x = await vendida();
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    const v1 = await vendaDe(x.vendaId);
    const ver1 = await versao(v1.versaoId);
    const primeira = await faturaN(1405);
    expect(primeira.f.parcelasIds).toEqual(x.parcelas.map((p) => p.id));

    const r = await incluirPasseio(x, { forma: PIX, vencimento: VENC });
    expect(r).toMatchObject({ ok: true });
    const v2 = await vendaDe(x.vendaId);
    const ver2 = await versao(v2.versaoId);
    expect(ver2.id).not.toBe(ver1.id);
    const novas = (await parcelasDa(x.vendaId)).filter((p) => !primeira.f.parcelasIds.includes(p.id));
    expect(novas).toHaveLength(1);
    expect(novas[0]).toMatchObject({ aParte: true, meio: "pix" });

    // Negociação a conferir: a complementar aparece bloqueada, e a pendência da conferência aponta para ela.
    const naFila = await comSessao(x.fin.id, () => vendasParaFaturar());
    expect(naFila).toMatchObject([{ vendaId: x.vendaId, complementarDe: 1405, total: novas[0].valor, forma: "Pix", parcelas: 1 }]);
    expect(naFila[0].bloqueios.map((b) => b.motivo)).toEqual(["negociacao_a_conferir"]);
    const det = await comSessao(x.fin.id, () => detalheDaConferencia(ver2.id));
    expect(det!.pendencias.filter((p) => p.tipo === "fatura_complementar")).toHaveLength(1);
    expect((await comSessao(x.fin.id, () => obterViagemVendida(x.viagemId)))!.venda).toMatchObject({ faturaEmitida: true, aFaturar: true });

    await conferir(ver2.id);
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1406 });
    const comp = await faturaN(1406);
    // Só o que nenhuma fatura ativa cobria: os itens novos (o passeio; a taxa de roteiro, se nasceu agora) e a parcela à parte.
    const itensV1 = new Set((ver1.snapshot as Snapshot).itens.map((i) => i.id));
    const novosItens = (ver2.snapshot as Snapshot).itens.filter((i) => i.tipo !== "Aéreo" && !itensV1.has(i.id)).map((i) => i.id);
    expect(novosItens).toContain((r as { passeio: string }).passeio);
    expect(comp.f).toMatchObject({ itensIds: novosItens, parcelasIds: [novas[0].id], versaoId: ver2.id });
    expect(comp.dados).toMatchObject({ complementarDe: 1405, forma: "Pix", total: novas[0].valor.toString(), canceladas: "0" });
    expect(comp.dados.parcelas.map((p) => p.numero)).toEqual([novas[0].numero]);
    // Os itens já faturados mantêm o preço: o vendido dos novos é a diferença de preço entre as versões.
    expect(comp.dados.itens!.reduce((t, i) => t + BigInt(i.vendido), 0n)).toBe(ver2.preco - ver1.preco);
    const c = comp.dados.composicao!;
    expect(BigInt(c.itens) + BigInt(c.taxaServico)).toBe(novas[0].valor);
    expect(BigInt(c.repasse) + BigInt(c.comissao) + BigInt(c.taxas)).toBe(novas[0].valor);
    expect(v2.total - v1.total).toBe(novas[0].valor);
    // A primeira não mudou.
    expect(await faturaN(1405)).toEqual(primeira);

    // Nada mais a faturar.
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toEqual([]);
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: false, erro: "Esta venda já tem a fatura 1405" });
    expect((await comSessao(x.fin.id, () => detalheDaConferencia(ver2.id)))!.pendencias.filter((p) => p.tipo === "fatura_complementar")).toEqual([]);
    expect((await comSessao(x.fin.id, () => obterViagemVendida(x.viagemId)))!.venda).toMatchObject({
      faturas: [{ numero: 1405 }, { numero: 1406 }],
      aFaturar: false,
    });

    // Lista única (R6): cada parcela com a sua fatura; pagamentos e comissões com a primeira; nenhuma linha repetida.
    const parcelas = await db.select().from(lancamentosFinanceiros).where(and(eq(lancamentosFinanceiros.viagemId, x.viagemId), eq(lancamentosFinanceiros.origem, "parcela")));
    expect(parcelas).toHaveLength(x.parcelas.length + 1);
    expect(new Map(parcelas.map((l) => [l.id, l.faturaNumero]))).toEqual(new Map([...x.parcelas.map((p) => [p.id, 1405] as const), [novas[0].id, 1406]]));
    const outras = await db.select().from(lancamentosFinanceiros).where(and(eq(lancamentosFinanceiros.viagemId, x.viagemId), sql`${lancamentosFinanceiros.origem} <> 'parcela'`));
    expect(outras.length).toBeGreaterThan(0);
    expect(outras.every((l) => l.faturaNumero === 1405)).toBe(true);
    expect(new Set(outras.map((l) => l.id)).size).toBe(outras.length);

    // Correção da primeira (R4): número novo, mesmos itens e parcelas; a complementar segue; a lista acompanha.
    const corr = await comSessao(x.fin.id, () => corrigirDadosDaFatura(primeira.f.id, { faturaNome: "Marcos A. Souza", faturaDocumento: "111.444.777-35" }));
    expect(corr).toMatchObject({ ok: true, numero: 1407, cancelada: 1405 });
    const nova = await faturaN(1407);
    expect(nova.f).toMatchObject({ itensIds: primeira.f.itensIds, parcelasIds: primeira.f.parcelasIds });
    expect(nova.dados).toEqual({ ...primeira.dados, nome: "Marcos A. Souza", documento: "11144477735", substitui: 1405 });
    // A complementar ainda tem o nome antigo no retrato: corrigir com o mesmo nome novo é aceito (compara com o retrato).
    expect(await comSessao(x.fin.id, () => corrigirDadosDaFatura(comp.f.id, { faturaNome: "Marcos A. Souza", faturaDocumento: "111.444.777-35" }))).toMatchObject({
      ok: true,
      numero: 1408,
    });
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toEqual([]);
    const depois = await db.select().from(lancamentosFinanceiros).where(and(eq(lancamentosFinanceiros.viagemId, x.viagemId), eq(lancamentosFinanceiros.origem, "parcela")));
    expect(new Map(depois.map((l) => [l.id, l.faturaNumero]))).toEqual(new Map([...x.parcelas.map((p) => [p.id, 1407] as const), [novas[0].id, 1408]]));
  }, 180_000);

  it("cancelada a primeira com a complementar ativa: a nova emissão é a principal de novo (forma da venda, sem complementarDe, os itens antigos pelo preço de antes)", async () => {
    const x = await vendida();
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    const ver1 = await versao((await vendaDe(x.vendaId)).versaoId);
    const primeira = await faturaN(1405);
    expect(await incluirPasseio(x, { forma: PIX, vencimento: VENC })).toMatchObject({ ok: true });
    await conferir((await vendaDe(x.vendaId)).versaoId);
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1406 });
    expect(await comSessao(x.fin.id, () => cancelarFatura(primeira.f.id, "Emitida por engano"))).toEqual({ ok: true, numero: 1405 });

    const [linha] = await comSessao(x.fin.id, () => vendasParaFaturar());
    expect(linha).toMatchObject({ complementarDe: null, forma: "Boleto em 2x" });
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1407 });
    const nova = await faturaN(1407);
    expect(nova.dados.complementarDe).toBeUndefined();
    expect(nova.dados.forma).toBe(primeira.dados.forma);
    expect(nova.f).toMatchObject({ itensIds: primeira.f.itensIds, parcelasIds: primeira.f.parcelasIds });
    expect(nova.dados.itens!.reduce((t, i) => t + BigInt(i.vendido), 0n)).toBe(ver1.preco);
    expect(nova.dados.total).toBe(primeira.dados.total);
  }, 180_000);

  it("R14 no fluxo real: depois da fatura, incluir item sem cobrar à parte ou trocar a forma é recusado no envio; nada muda", async () => {
    const x = await vendida();
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    const antes = await parcelasDa(x.vendaId);
    expect(await incluirPasseio(x, null)).toEqual({ ok: false, erro: MSG_R14 });
    const venda = await vendaDe(x.vendaId);
    const forma = await comSessao(x.u.id, () =>
      enviarParaAprovacao(x.viagemId, { forma: { tipo: "boleto", parcelas: 4 }, alteracao: "", tipo: "negociacao_cliente", motivo: MOTIVO, aParte: null }),
    );
    expect(forma).toEqual({ ok: false, erro: MSG_R14 });
    expect(await parcelasDa(x.vendaId)).toEqual(antes);
    expect((await vendaDe(x.vendaId)).versaoId).toBe(venda.versaoId);
  }, 120_000);

  it("sem fatura, a inclusão sem cobrar à parte continua aceita (R14 só depois da fatura)", async () => {
    const x = await vendida();
    expect(await incluirPasseio(x, null)).toMatchObject({ ok: true });
  }, 120_000);
});

describe("migração 0076: o que as faturas de antes cobrem", () => {
  beforeEach(limparBanco, 60_000);

  const arquivo = readFileSync(new URL("../../drizzle/0076_fatura_imutavel.sql", import.meta.url), "utf8");
  const backfill = arquivo.slice(arquivo.indexOf("-- backfill:inicio"), arquivo.indexOf("-- backfill:fim"));

  /** Fatura no formato de antes de 14/12/2026: sem o que cobre e com o retrato sem itens. */
  async function faturaAntiga(x: Fixture, numero: number, cancelada: boolean): Promise<string> {
    const [f] = await db
      .insert(faturas)
      .values({
        vendaId: x.vendaId,
        numero,
        emitidaPor: x.fin.id,
        ...(cancelada ? { canceladaEm: new Date(), canceladaPor: x.fin.id, motivoCancelamento: "Emitida por engano" } : {}),
      })
      .returning();
    const venda = await vendaDe(x.vendaId);
    const dados: DadosFatura = {
      nome: "Marcos Souza",
      documento: "52998224725",
      codigoViagem: "ECL-0001-01",
      destino: "Itália",
      inicio: "2027-08-14",
      fim: "2027-09-01",
      total: venda.total.toString(),
      forma: "Boleto em 2x",
      parcelas: x.parcelas.map((p) => ({ numero: p.numero, total: 2, vencimento: p.vencimento, valor: p.valor.toString() })),
    };
    await db.insert(faturasVersoes).values({ faturaId: f.id, versao: 1, emitidaPor: x.fin.id, dados });
    return f.id;
  }

  it("preenche a ativa (itens não aéreos da versão da venda, parcelas da venda, versão); a cancelada fica vazia; idempotente", async () => {
    expect(backfill).toContain("UPDATE");
    const x = await vendida();
    const cancelada = await faturaAntiga(x, 1400, true);
    const ativa = await faturaAntiga(x, 1401, false);
    await pg.unsafe(backfill);

    const venda = await vendaDe(x.vendaId);
    const snap = (await versao(venda.versaoId)).snapshot as Snapshot;
    const [a] = await db.select().from(faturas).where(eq(faturas.id, ativa));
    expect(a).toMatchObject({
      versaoId: venda.versaoId,
      parcelasIds: x.parcelas.map((p) => p.id),
      itensIds: snap.itens.filter((i) => i.tipo !== "Aéreo").map((i) => i.id),
    });
    const [c] = await db.select().from(faturas).where(eq(faturas.id, cancelada));
    expect(c).toMatchObject({ versaoId: null, parcelasIds: [], itensIds: [] });
    await pg.unsafe(backfill);
    expect((await db.select().from(faturas).where(eq(faturas.id, ativa)))[0]).toEqual(a);
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toEqual([]);
    const linhas = await db.select().from(lancamentosFinanceiros).where(and(eq(lancamentosFinanceiros.viagemId, x.viagemId), eq(lancamentosFinanceiros.origem, "parcela")));
    expect(linhas.map((l) => l.faturaNumero)).toEqual([1401, 1401]);
  }, 120_000);

  it("complementar sobre a fatura de antes: os itens já faturados mantêm o preço da versão gravada", async () => {
    const x = await vendida();
    await faturaAntiga(x, 1401, false);
    await pg.unsafe(backfill);
    const ver1 = await versao((await vendaDe(x.vendaId)).versaoId);
    expect(await incluirPasseio(x, { forma: PIX, vencimento: VENC })).toMatchObject({ ok: true });
    const v2 = await vendaDe(x.vendaId);
    await conferir(v2.versaoId);
    const ver2 = await versao(v2.versaoId);
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    const comp = await faturaN(1405);
    expect(comp.dados.complementarDe).toBe(1401);
    expect(comp.dados.itens!.reduce((t, i) => t + BigInt(i.vendido), 0n)).toBe(ver2.preco - ver1.preco);
    expect(await db.select().from(faturas).where(and(eq(faturas.vendaId, x.vendaId), isNull(faturas.canceladaEm)))).toHaveLength(2);
  }, 120_000);
});

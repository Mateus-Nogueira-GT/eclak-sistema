import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { hojeEmCuiaba } from "@/domain/clientes";
import {
  filtroFaturasDaUrl,
  MOTIVO_CORRECAO_DE_DADOS,
  MSG_CORRIGIR_A_COMPLETAR,
  MSG_CORRIGIR_PELA_FATURA,
  MSG_FATURA_CANCELADA_CORRIGIR,
  MSG_FATURA_JA_CANCELADA,
  MSG_MOTIVO_CANCELAMENTO,
  MSG_NADA_MUDOU,
  type FiltroFaturas,
} from "@/domain/faturas";
import type { Snapshot } from "@/domain/aprovacoes";
import { MSG_DOCUMENTO } from "@/domain/venda-entrada";
import { ErroAcesso } from "@/server/auth";
import { db, sql as pg } from "@/server/db/client";
import {
  auditoria,
  clientes,
  parcelasReceber as parcelasReceberTabela,
  faturas,
  faturasContador,
  faturasVersoes,
  lancamentosFinanceiros,
  pessoas,
  usuarios,
  vendas,
  versoesPrecificacao,
  viagens,
  type DadosFatura,
} from "@/server/db/schema";
import { cancelarFatura, corrigirDadosDaFatura, corrigirDadosDaVenda, definirProximoNumeroFatura, emitirFatura } from "@/server/actions/faturas";
import { baixarParcela, cancelarParcela, desfazerBaixaParcela } from "@/server/actions/financeiro-viagem";
import { completarVenda, registrarNegociacao } from "@/server/actions/vendas";
import { desistirNegociacao } from "@/server/actions/negociacoes";
import { emitirFaturaNa, motivosDasVendas } from "@/server/financeiro/faturas";
import { aplicarVersaoNaVendaNa } from "@/server/vendas/aplicar-versao";
import { travarViagem } from "@/server/trava-viagem";
import { intervaloDeMeses } from "@/domain/paineis";
import { lerCandidatas } from "@/server/financeiro/conciliacao";
import { obterFluxoDeCaixa } from "@/server/queries/caixa";
import { listarLancamentos } from "@/server/queries/financeiro";
import { obterViagemVendida } from "@/server/queries/vendas";
import { relatorioContas } from "@/server/queries/paineis";
import { obterCliente } from "@/server/queries/clientes";
import { listarFaturas, obterFatura, proximoNumeroFatura, vendasParaFaturar } from "@/server/queries/faturas";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { negociada } from "../helpers/negociacao";
import { contaBancaria, vendida, type Fixture } from "../helpers/venda";

const SEM_PERMISSAO = { ok: false, erro: "Sem permissão" };
const MSG_A_COMPLETAR = "Venda a conferir: confira vencimentos e dados da fatura antes de emitir";
const A_COMPLETAR = [{ motivo: "venda_a_completar", detalhe: null }];

const contador = async () => (await db.select().from(faturasContador))[0].proximo;
const vendaDe = async (x: Fixture) => (await db.select().from(vendas).where(eq(vendas.viagemId, x.viagemId)))[0].id;

beforeEach(async () => {
  await limparBanco();
}, 60_000);

describe("emitirFatura", () => {
  it("numera a partir de 1405, uma por venda, com retrato das parcelas e auditoria", async () => {
    const x = await vendida();
    const y = await vendida();
    const vx = await vendaDe(x);
    const vy = await vendaDe(y);
    expect((await comSessao(x.fin.id, () => vendasParaFaturar())).map((v) => v.vendaId).sort()).toEqual([vx, vy].sort());

    expect(await comSessao(x.fin.id, () => emitirFatura(vx))).toEqual({ ok: true, numero: 1405 });
    expect(await comSessao(x.fin.id, () => emitirFatura(vy))).toEqual({ ok: true, numero: 1406 });
    expect(await contador()).toBe(1407);
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toEqual([]);

    const [f] = await db.select().from(faturas).where(eq(faturas.vendaId, vx));
    const [v1] = await db.select().from(faturasVersoes).where(eq(faturasVersoes.faturaId, f.id));
    expect(v1.versao).toBe(1);
    // Decisão 14/12/2026: a primeira fatura cobre todos os itens não aéreos da versão vigente e as parcelas não canceladas.
    const [vendaX] = await db.select().from(vendas).where(eq(vendas.id, vx));
    const [verX] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, vendaX.versaoId));
    const naoAereos = (verX.snapshot as Snapshot).itens.filter((i) => i.tipo !== "Aéreo").map((i) => i.id);
    expect((verX.snapshot as Snapshot).itens.some((i) => i.tipo === "Aéreo")).toBe(true);
    expect(f).toMatchObject({ itensIds: naoAereos, parcelasIds: x.parcelas.map((p) => p.id), versaoId: vendaX.versaoId });
    expect(v1.dados.itens!.map((i) => i.id)).toEqual(naoAereos);
    // Σ vendido = preço da versão; total = itens + taxa de serviço = repasse + comissão + taxas = o que as parcelas cobram.
    const c = v1.dados.composicao!;
    expect(v1.dados.itens!.reduce((t, i) => t + BigInt(i.vendido), 0n)).toBe(verX.preco);
    expect(BigInt(c.itens) + BigInt(c.taxaServico)).toBe(vendaX.total);
    expect(BigInt(c.repasse) + BigInt(c.comissao) + BigInt(c.taxas)).toBe(vendaX.total);
    for (const i of v1.dados.itens!.filter((i) => i.tipo !== "Taxa")) expect(BigInt(i.vendido)).toBe(BigInt(i.repasse) + BigInt(i.comissao));
    expect(v1.dados).toEqual({
      nome: "Marcos Souza",
      documento: "52998224725",
      codigoViagem: expect.stringMatching(/^ECL-\d{4}-01$/),
      destino: "Itália",
      inicio: "2027-08-14",
      fim: "2027-09-01",
      total: expect.any(String),
      forma: "Boleto em 2x",
      parcelas: x.parcelas.map((p) => ({ numero: p.numero, total: 2, vencimento: p.vencimento, valor: p.valor.toString() })),
      canceladas: "0",
      parcelasCanceladas: [],
      itens: expect.any(Array),
      composicao: expect.any(Object),
    });
    const [venda] = await db.select().from(vendas).where(eq(vendas.id, vx));
    expect(v1.dados.total).toBe(venda.total.toString());
    expect(await db.select().from(auditoria).where(and(eq(auditoria.tabela, "faturas"), eq(auditoria.registroId, f.id)))).toHaveLength(1);

    // a lista única mostra o número da fatura nas parcelas da viagem
    const linhas = await db.select().from(lancamentosFinanceiros).where(and(eq(lancamentosFinanceiros.viagemId, x.viagemId), eq(lancamentosFinanceiros.origem, "parcela")));
    expect(linhas.map((l) => l.faturaNumero)).toEqual([1405, 1405]);

    const { linhas: lista } = await comSessao(x.fin.id, () => listarFaturas());
    expect(lista.map((l) => l.numero)).toEqual([1406, 1405]);
    expect(lista.find((l) => l.numero === 1405)).toMatchObject({ cliente: expect.any(String), complementarDe: null, substitui: null, recebido: 0n, total: venda.total });
  }, 120_000);

  it("negociação em andamento trava a fatura até ser desistida (decisão 14/12/2026)", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    const aberta = await comSessao(x.u.id, () => registrarNegociacao(x.viagemId, "Cliente quer trocar o hotel"));
    expect(aberta).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({
      ok: false,
      erro: "Negociação em andamento: espere a negociação ser aplicada ou desistida",
    });
    expect(await contador()).toBe(1405);
    const [naFila] = await comSessao(x.fin.id, () => vendasParaFaturar());
    expect(naFila.bloqueios.map((b) => b.motivo)).toEqual(["negociacao_em_andamento"]);
    // A negociação de uma viagem não trava a fatura de outra.
    const y = await vendida();
    expect(await comSessao(y.fin.id, () => emitirFatura(y.vendaId))).toEqual({ ok: true, numero: 1405 });
    expect(await comSessao(x.u.id, () => desistirNegociacao(x.viagemId))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 1406 });
  }, 60_000);

  it("emitir duas vezes a mesma venda é recusado com o número já dado", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 1405 });
    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: false, erro: "Esta venda já tem a fatura 1405" });
    expect(await contador()).toBe(1406);
    expect(await comSessao(x.fin.id, () => emitirFatura("x"))).toEqual({ ok: false, erro: "Venda não encontrada" });
  }, 60_000);

  it("concorrência: três emissões simultâneas dão 1405, 1406 e 1407 sem repetição", async () => {
    const xs = [await vendida(), await vendida(), await vendida()];
    const ids = await Promise.all(xs.map(vendaDe));
    // Uma sessão só para as três (o mock de sessão é um global: comSessao em paralelo vazaria).
    const r = await comSessao(xs[0].fin.id, () => Promise.all(ids.map((id) => emitirFatura(id))));
    expect(r.every((x) => x.ok)).toBe(true);
    expect(r.map((x) => (x as { numero: number }).numero).sort()).toEqual([1405, 1406, 1407]);
    expect(await contador()).toBe(1408);
  }, 180_000);

  it("concorrência na mesma venda: uma emite, a outra é recusada; o contador avança uma vez", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    const r = await comSessao(x.fin.id, () => Promise.all([emitirFatura(v), emitirFatura(v)]));
    expect(r).toContainEqual({ ok: true, numero: 1405 });
    expect(r).toContainEqual({ ok: false, erro: "Esta venda já tem a fatura 1405" });
    expect(await contador()).toBe(1406);
  }, 60_000);

  it("falha depois de ler o contador não consome número", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    // Mesmo núcleo da action, na transação do teste: emite (lê e avança o contador) e então a transação falha.
    await expect(
      db.transaction(async (tx) => {
        const r = await emitirFaturaNa(tx, x.fin.id, v);
        expect(r).toMatchObject({ ok: true, numero: 1405 });
        throw new Error("falha depois do contador");
      }),
    ).rejects.toThrow("falha depois do contador");
    expect(await contador()).toBe(1405);
    expect(await db.select().from(faturas)).toEqual([]);
    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 1405 });
  }, 60_000);

  it("consultor e operacional não emitem nem consultam", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    for (const u of [x.u, await criarUsuarioTeste("operacional")]) {
      expect(await comSessao(u.id, () => emitirFatura(v))).toEqual(SEM_PERMISSAO);
      await expect(comSessao(u.id, () => listarFaturas())).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(u.id, () => vendasParaFaturar())).rejects.toBeInstanceOf(ErroAcesso);
    }
    expect(await contador()).toBe(1405);
  }, 60_000);
});

describe("bloqueio da fatura (etapa 2 dos ajustes, §6.8)", () => {
  it("venda a completar: a fila mostra o bloqueio, a emissão é recusada sem mexer no contador; conferida, emite 1405", async () => {
    const x = await vendida({ aCompletar: true });
    const [cliente] = await db.select({ id: clientes.id }).from(clientes).innerJoin(viagens, eq(viagens.clienteId, clientes.id)).where(eq(viagens.id, x.viagemId));
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toMatchObject([{ vendaId: x.vendaId, clienteId: cliente.id, faturaNome: null, bloqueios: A_COMPLETAR }]);
    expect(await motivosDasVendas(db, [x.vendaId])).toEqual(new Map([[x.vendaId, A_COMPLETAR]]));

    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: false, erro: MSG_A_COMPLETAR });
    // O núcleo recusa sozinho (qualquer caminho futuro, como o lote, passa por ele).
    expect(await db.transaction((tx) => emitirFaturaNa(tx, x.fin.id, x.vendaId))).toEqual({ ok: false, erro: MSG_A_COMPLETAR });
    expect(await contador()).toBe(1405);
    expect(await db.select().from(faturas)).toEqual([]);
    expect(await db.select().from(auditoria).where(eq(auditoria.tabela, "faturas"))).toEqual([]);

    const r = await comSessao(x.fin.id, () =>
      completarVenda(x.vendaId, { faturaNome: "Marcos Souza", faturaDocumento: "529.982.247-25", parcelas: x.parcelas.map((p) => ({ id: p.id, vencimento: p.vencimento })) }),
    );
    expect(r).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toMatchObject([{ vendaId: x.vendaId, faturaNome: "Marcos Souza", bloqueios: [] }]);
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    expect(await contador()).toBe(1406);
  }, 60_000);
});

/** Cliente da viagem, as pessoas ativas na ordem e o `atualizadoEm` da ficha (para o `salvarCliente`). */
async function clienteDa(x: Fixture) {
  const [v] = await db.select({ clienteId: viagens.clienteId }).from(viagens).where(eq(viagens.id, x.viagemId));
  const ps = await db.select().from(pessoas).where(and(eq(pessoas.clienteId, v.clienteId), isNull(pessoas.removidoEm))).orderBy(asc(pessoas.ordem));
  const ficha = await comSessao(x.u.id, () => obterCliente(v.clienteId));
  return { clienteId: v.clienteId, ps, atualizadoEm: ficha!.atualizadoEm };
}

describe("documentos de quem viaja não travam a fatura (revisão 11/12/2026)", () => {
  it("titular sem CPF e passageiro sem passaporte: a fila não bloqueia e a fatura sai (action e núcleo)", async () => {
    const x = await vendida();
    await db.update(pessoas).set({ cpf: null }).where(eq(pessoas.nome, "Marcos Souza"));
    await db.update(pessoas).set({ passaporte: null, validadePassaporte: null }).where(eq(pessoas.nome, "Júlia Souza"));
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toMatchObject([{ vendaId: x.vendaId, bloqueios: [] }]);
    expect(await motivosDasVendas(db, [x.vendaId])).toEqual(new Map([[x.vendaId, []]]));
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    expect(await contador()).toBe(1406);
  }, 60_000);

  it("passaporte apagado depois da emissão não impede a correção de dados", async () => {
    const x = await vendida();
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    const [f] = await db.select().from(faturas).where(eq(faturas.numero, 1405));
    await db.update(pessoas).set({ passaporte: null }).where(eq(pessoas.nome, "Júlia Souza"));
    expect(await comSessao(x.fin.id, () => corrigirDadosDaFatura(f.id, { faturaNome: "Outro Nome", faturaDocumento: "52998224725" }))).toMatchObject({ ok: true, numero: 1406 });
  }, 60_000);
});

// Etapa 4 dos ajustes (N15, §6.9): a V2 aplicada bloqueia a fatura até o financeiro conferir; a forma entra no retrato.
describe("negociação a conferir (etapa 4 dos ajustes, N15)", () => {
  const nada = async () => {};
  const msgConferir = (n: number) => `Negociação a conferir: o financeiro ainda não conferiu a V${n}`;

  /** Aplica a V2 na transação, com a viagem travada (como o envio e a aprovação). */
  const aplicar = (x: Fixture, versaoId: string) =>
    comSessao(x.d.id, () =>
      db.transaction(async (tx) => {
        const v = await travarViagem(tx, x.viagemId);
        if (!v) throw new Error("Viagem não encontrada");
        return aplicarVersaoNaVendaNa(tx, x.d.id, versaoId);
      }),
    );
  const conferir = (versaoId: string) => db.update(versoesPrecificacao).set({ conferidaEm: new Date() }).where(eq(versoesPrecificacao.id, versaoId));
  const emitida = async (x: Fixture) => {
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    return (await db.select().from(faturas).where(eq(faturas.vendaId, x.vendaId)))[0];
  };
  const naLista = async (x: Fixture) => (await comSessao(x.fin.id, () => listarFaturas({ situacao: "todas", pagina: 1 }))).linhas[0];

  it("R14: V2 com a forma trocada depois da fatura é recusada na aplicação; a fatura e as parcelas não mudam", async () => {
    const x = await vendida();
    const f = await emitida(x);
    const antes = await db.select().from(parcelasReceberTabela).where(eq(parcelasReceberTabela.vendaId, x.vendaId));
    const { versaoId } = await negociada(x, nada, { forma: { tipo: "boleto", parcelas: 4 } });
    expect(await aplicar(x, versaoId)).toEqual({ ok: false, recusas: [{ codigo: "R14" }] });
    expect(await db.select().from(parcelasReceberTabela).where(eq(parcelasReceberTabela.vendaId, x.vendaId))).toEqual(antes);
    expect(await db.select().from(faturasVersoes).where(eq(faturasVersoes.faturaId, f.id))).toHaveLength(1);
    expect((await naLista(x)).numero).toBe(1405);
  }, 60_000);

  it("a venda nova na fila: V2 aplicada e não conferida bloqueia a emissão; conferida, emite", async () => {
    const x = await vendida();
    const { versaoId } = await negociada(x, nada, { forma: { tipo: "boleto", parcelas: 4 } });
    expect((await aplicar(x, versaoId)).ok).toBe(true);
    const [{ numero }] = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, versaoId));
    expect((await comSessao(x.fin.id, () => vendasParaFaturar()))[0].bloqueios).toEqual([
      { motivo: "negociacao_a_conferir", detalhe: `o financeiro ainda não conferiu a V${numero}` },
    ]);
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: false, erro: msgConferir(numero) });
    expect(await db.transaction((tx) => emitirFaturaNa(tx, x.fin.id, x.vendaId))).toEqual({ ok: false, erro: msgConferir(numero) });
    expect(await contador()).toBe(1405);
    await conferir(versaoId);
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
  }, 60_000);

  it("V2 só de passageiros depois da fatura: aplicada, a fatura não muda e nada fica a faturar", async () => {
    const x = await vendida();
    const f = await emitida(x);
    const [v] = await db.select().from(viagens).where(eq(viagens.id, x.viagemId));
    const [p3] = await db.insert(pessoas).values({ clienteId: v.clienteId, ordem: 3, nome: "Pedro Souza", nascimento: "1990-08-20", passaporte: "FT000003" }).returning();
    const { versaoId } = await negociada(x, nada, { passageiros: [p3.id] });
    expect((await aplicar(x, versaoId)).ok).toBe(true);
    await conferir(versaoId);
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toEqual([]);
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: false, erro: "Esta venda já tem a fatura 1405" });
    expect(await db.select().from(faturasVersoes).where(eq(faturasVersoes.faturaId, f.id))).toHaveLength(1);
  }, 60_000);

  it("V2 com passageiro novo sem passaporte: depois da conferência, emite", async () => {
    const novo = async (x: Fixture) => {
      const [v] = await db.select().from(viagens).where(eq(viagens.id, x.viagemId));
      const ps = await db.select().from(pessoas).where(eq(pessoas.clienteId, v.clienteId));
      const titular = ps.find((p) => p.titular)!;
      const [p3] = await db.insert(pessoas).values({ clienteId: v.clienteId, ordem: 3, nome: "Pedro Souza", nascimento: "1990-08-20" }).returning();
      return [titular.id, p3.id];
    };
    // Emissão: a venda ainda sem fatura.
    const a = await vendida();
    const va = await negociada(a, nada, { passageiros: await novo(a) });
    expect((await aplicar(a, va.versaoId)).ok).toBe(true);
    await conferir(va.versaoId);
    expect(await comSessao(a.fin.id, () => emitirFatura(a.vendaId))).toEqual({ ok: true, numero: 1405 });
  }, 60_000);
});

describe("parcelas depois da emissão (decisão 14/12/2026: a fatura não muda)", () => {
  it("parcela cancelada depois da emissão: o retrato fica; recebido só das parcelas da fatura", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 1405 });
    const [f] = await db.select().from(faturas).where(eq(faturas.vendaId, v));
    const antes = await comSessao(x.fin.id, () => obterFatura(f.id));

    expect(await comSessao(x.fin.id, () => cancelarParcela(x.parcelas[1].id, "Cliente pagou à parte"))).toEqual({ ok: true });
    const depois = await comSessao(x.fin.id, () => obterFatura(f.id));
    expect(depois!.dados).toEqual(antes!.dados);
    expect(depois).toMatchObject({ numero: 1405, versao: 1, versoes: [1] });
    expect(depois!.parcelas.map((p) => p.status)).toEqual(["a_receber", "cancelada"]);
    // a cancelada não fica pendente de faturar (já estava na fatura)
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toEqual([]);
    expect(await comSessao(x.fin.id, () => obterFatura(f.id, 2))).toBeNull();

    // recebido = Σ das parcelas recebidas da fatura
    const cb = await contaBancaria(x.fin.id);
    const p1 = x.parcelas[0];
    const valor = `${p1.valor / 100n},${(p1.valor % 100n).toString().padStart(2, "0")}`;
    expect(await comSessao(x.fin.id, () => baixarParcela(p1.id, { recebidaEm: hojeEmCuiaba(), valorRecebido: valor, contaBancariaId: cb }))).toEqual({ ok: true });
    expect((await comSessao(x.fin.id, () => listarFaturas())).linhas[0]).toMatchObject({ numero: 1405, recebido: p1.valor });
    expect(await db.select().from(auditoria).where(eq(auditoria.tabela, "faturas_versoes"))).toHaveLength(1);
  }, 60_000);

  it("parcela cancelada antes da emissão fica fora das parcelas e entra em canceladas; o total fecha com a venda", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    expect(await comSessao(x.fin.id, () => cancelarParcela(x.parcelas[0].id, "Paga na agência"))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 1405 });
    const {
      linhas: [l],
    } = await comSessao(x.fin.id, () => listarFaturas());
    const f = await comSessao(x.fin.id, () => obterFatura(l.id));
    expect(f!.dados.parcelas).toEqual([{ numero: 2, total: 2, vencimento: x.parcelas[1].vencimento, valor: x.parcelas[1].valor.toString() }]);
    const [venda] = await db.select().from(vendas).where(eq(vendas.id, v));
    expect(f!.totais).toEqual({ venda: venda.total, canceladas: x.parcelas[0].valor, numerosCancelados: "1/2", aPagar: x.parcelas[1].valor });
    const c = f!.dados.composicao!;
    expect(BigInt(c.repasse) + BigInt(c.comissao) + BigInt(c.taxas)).toBe(venda.total);
    expect(l.total).toBe(x.parcelas[1].valor);
    // A cancelada que o retrato mostra também é da fatura: desfeito o cancelamento, não vira complementar.
    const [fl] = await db.select().from(faturas).where(eq(faturas.id, l.id));
    expect([...fl.parcelasIds].sort()).toEqual([x.parcelas[0].id, x.parcelas[1].id].sort());
    expect(await comSessao(x.fin.id, () => desfazerBaixaParcela(x.parcelas[0].id))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toEqual([]);
    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: false, erro: "Esta venda já tem a fatura 1405" });
  }, 60_000);

  it("recebimento parcial depois da fatura: o saldo entra na mesma fatura (não vira complementar) e leva o número na lista", async () => {
    const x = await vendida();
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    const cb = await contaBancaria(x.fin.id);
    const p1 = x.parcelas[0];
    const metade = p1.valor / 2n;
    const reais = `${metade / 100n},${(metade % 100n).toString().padStart(2, "0")}`;
    expect(await comSessao(x.fin.id, () => baixarParcela(p1.id, { recebidaEm: hojeEmCuiaba(), valorRecebido: reais, contaBancariaId: cb, parcial: true }))).toEqual({ ok: true });
    const ps = await db.select().from(parcelasReceberTabela).where(eq(parcelasReceberTabela.vendaId, x.vendaId));
    expect(ps).toHaveLength(3);
    const [f] = await db.select().from(faturas).where(eq(faturas.vendaId, x.vendaId));
    expect([...f.parcelasIds].sort()).toEqual(ps.map((p) => p.id).sort());
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toEqual([]);
    const linhas = await db.select().from(lancamentosFinanceiros).where(and(eq(lancamentosFinanceiros.viagemId, x.viagemId), eq(lancamentosFinanceiros.origem, "parcela")));
    expect(linhas.map((l) => l.faturaNumero)).toEqual([1405, 1405, 1405]);
    const [aud] = await db.select().from(auditoria).where(and(eq(auditoria.tabela, "faturas"), eq(auditoria.registroId, f.id), eq(auditoria.acao, "alterar")));
    expect((aud.depois as { parcelasIds: string[] }).parcelasIds).toHaveLength(3);
  }, 60_000);
});

describe("definirProximoNumeroFatura", () => {
  it("só o Diretor, só sem faturas, de 1 a 999999", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    expect(await comSessao(x.fin.id, () => definirProximoNumeroFatura(2000))).toEqual(SEM_PERMISSAO);
    const est = await criarUsuarioTeste("fin_estrategico");
    expect(await comSessao(est.id, () => definirProximoNumeroFatura(2000))).toEqual(SEM_PERMISSAO);
    expect(await comSessao(x.d.id, () => definirProximoNumeroFatura(0))).toMatchObject({ ok: false });
    expect(await comSessao(x.d.id, () => definirProximoNumeroFatura(1_000_000))).toMatchObject({ ok: false });
    expect(await comSessao(x.d.id, () => proximoNumeroFatura())).toEqual({ proximo: 1405, haFaturas: false });

    expect(await comSessao(x.d.id, () => definirProximoNumeroFatura(2000))).toEqual({ ok: true });
    expect(await comSessao(x.d.id, () => proximoNumeroFatura())).toEqual({ proximo: 2000, haFaturas: false });
    expect(await db.select().from(auditoria).where(eq(auditoria.tabela, "faturas_contador"))).toHaveLength(1);

    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 2000 });
    expect(await comSessao(x.d.id, () => definirProximoNumeroFatura(3000))).toEqual({ ok: false, erro: "Já há faturas emitidas: a numeração só avança" });
    expect(await comSessao(x.d.id, () => proximoNumeroFatura())).toEqual({ proximo: 2001, haFaturas: true });
  }, 60_000);
});

describe("cancelamento: banco", () => {
  const cancelar = (id: string) =>
    pg`update faturas set cancelada_em = now(), cancelada_por = (select emitida_por from faturas where id = ${id}), motivo_cancelamento = 'Cliente desistiu' where id = ${id}`;
  const outraFatura = (vendaId: string, numero: number, por: string) =>
    pg`insert into faturas (venda_id, numero, emitida_por) values (${vendaId}, ${numero}, ${por})`;

  it("os três campos do cancelamento vêm juntos e o motivo tem de 5 a 500 caracteres", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    await comSessao(x.fin.id, () => emitirFatura(v));
    const [f] = await db.select().from(faturas).where(eq(faturas.vendaId, v));
    await expect(pg`update faturas set cancelada_em = now() where id = ${f.id}`).rejects.toMatchObject({ code: "23514" });
    await expect(
      pg`update faturas set cancelada_em = now(), cancelada_por = ${x.fin.id}, motivo_cancelamento = 'abc' where id = ${f.id}`,
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      pg`update faturas set cancelada_em = now(), cancelada_por = ${x.fin.id}, motivo_cancelamento = ${"a".repeat(501)} where id = ${f.id}`,
    ).rejects.toMatchObject({ code: "23514" });
    await cancelar(f.id);
  }, 60_000);

  it("a venda aceita várias faturas ativas (a primeira e as complementares, decisão 14/12/2026); o número repetido é recusado", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    await comSessao(x.fin.id, () => emitirFatura(v));
    const [f] = await db.select().from(faturas).where(eq(faturas.vendaId, v));
    await cancelar(f.id);
    await outraFatura(v, 1406, x.fin.id);
    await outraFatura(v, 1407, x.fin.id);
    expect(await db.select().from(faturas).where(and(eq(faturas.vendaId, v), isNull(faturas.canceladaEm)))).toHaveLength(2);
    await expect(outraFatura(v, 1405, x.fin.id)).rejects.toMatchObject({ code: "23505" });
  }, 60_000);

  it("não duplica: lista, caixa, contas e candidatas ficam iguais; a fatura nova aparece nas parcelas", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    const conta = await contaBancaria(x.fin.id, "Sicredi");
    const p = x.parcelas[0];
    const reais = `${p.valor / 100n},${(p.valor % 100n).toString().padStart(2, "0")}`;
    expect(await comSessao(x.fin.id, () => baixarParcela(p.id, { recebidaEm: "2026-11-10", valorRecebido: reais, contaBancariaId: conta }))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 1405 });

    const retrato = () =>
      comSessao(x.fin.id, async () => {
        const lista = await listarLancamentos({ lado: "todos", de: "2000-01-01", ate: "2099-12-31", base: "vencimento", pagina: 1 } as Parameters<typeof listarLancamentos>[0]);
        const caixa = await obterFluxoDeCaixa({ viagemId: x.viagemId });
        const contas = await relatorioContas("receber", intervaloDeMeses("2026-01", "2027-12"));
        const cand = await lerCandidatas(conta, "2026-01-01", "2027-12-31", []);
        return {
          lista: { n: lista.totalLinhas, linhas: lista.linhas.length, soma: lista.linhas.reduce((a, l) => a + l.valorPrevisto, 0n), totais: JSON.stringify(lista.totais, (_k, val) => (typeof val === "bigint" ? val.toString() : val)) },
          caixa: JSON.stringify({ s: caixa.saldoAtual, sem: caixa.semanas, mes: caixa.meses }, (_k, val) => (typeof val === "bigint" ? val.toString() : val)),
          contas: JSON.stringify(contas.totais, (_k, val) => (typeof val === "bigint" ? val.toString() : val)),
          contasLinhas: contas.linhas.length,
          cand: cand.candidatas.length,
        };
      });
    const antes = await retrato();
    expect(antes.lista.linhas).toBeGreaterThan(0);
    expect(antes.contasLinhas).toBeGreaterThan(0);
    expect(antes.cand).toBe(1);

    const [f] = await db.select().from(faturas).where(eq(faturas.vendaId, v));
    await cancelar(f.id);
    await pg`insert into faturas (venda_id, numero, emitida_por, parcelas_ids, itens_ids) values (${v}, 1406, ${x.fin.id}, ${f.parcelasIds}, ${f.itensIds})`;
    // R6: com duas faturas ativas na venda (a segunda sem parcela), nenhuma linha se repete.
    await outraFatura(v, 1407, x.fin.id);

    expect(await retrato()).toEqual(antes);
    const [{ n }] = await pg<{ n: number }[]>`select count(*)::int as n from lancamentos_financeiros where origem = 'parcela' and viagem_id = ${x.viagemId}`;
    expect(n).toBe(x.parcelas.length);
    const linhas = await db.select().from(lancamentosFinanceiros).where(and(eq(lancamentosFinanceiros.viagemId, x.viagemId), eq(lancamentosFinanceiros.origem, "parcela")));
    expect(linhas.map((l) => l.faturaNumero)).toEqual([1406, 1406]);
    // pagamento e comissão: a primeira fatura ativa da venda (menor número)
    const outras = await db.select().from(lancamentosFinanceiros).where(and(eq(lancamentosFinanceiros.viagemId, x.viagemId), sql`${lancamentosFinanceiros.origem} <> 'parcela'`));
    expect(outras.length).toBeGreaterThan(0);
    expect(outras.every((l) => l.faturaNumero === 1406)).toBe(true);
  }, 120_000);
});

describe("cancelarFatura", () => {
  const MOTIVO = "Emitida por engano";
  const emitida = async (x: Fixture) => {
    const v = await vendaDe(x);
    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 1405 });
    const [f] = await db.select().from(faturas).where(eq(faturas.vendaId, v));
    return { v, f };
  };
  const ativas = async (v: string) => Number((await pg`select count(*) from faturas where venda_id = ${v} and cancelada_em is null`)[0].count);

  it("grava quem, quando e o motivo, audita, não mexe em parcelas e baixas, e não cancela duas vezes", async () => {
    const x = await vendida();
    const { f } = await emitida(x);
    const antes = await db.select().from(parcelasReceberTabela).where(eq(parcelasReceberTabela.vendaId, f.vendaId));
    expect(await comSessao(x.fin.id, () => cancelarFatura(f.id, MOTIVO))).toEqual({ ok: true, numero: 1405 });
    const [c] = await db.select().from(faturas).where(eq(faturas.id, f.id));
    expect(c).toMatchObject({ canceladaPor: x.fin.id, motivoCancelamento: MOTIVO });
    expect(c.canceladaEm).not.toBeNull();
    const [aud] = await db.select().from(auditoria).where(and(eq(auditoria.tabela, "faturas"), eq(auditoria.registroId, f.id), eq(auditoria.acao, "alterar")));
    expect(aud.antes).toEqual({ canceladaEm: null });
    expect(aud.depois).toMatchObject({ canceladaPor: x.fin.id, motivoCancelamento: MOTIVO, canceladaEm: expect.anything() });
    expect(await db.select().from(parcelasReceberTabela).where(eq(parcelasReceberTabela.vendaId, f.vendaId))).toEqual(antes);

    expect(await comSessao(x.fin.id, () => cancelarFatura(f.id, MOTIVO))).toEqual({ ok: false, erro: MSG_FATURA_JA_CANCELADA });
    expect(await comSessao(x.fin.id, () => cancelarFatura("não-é-uuid", MOTIVO))).toEqual({ ok: false, erro: "Fatura não encontrada" });
  }, 60_000);

  it("motivo vazio ou curto recusa e nada muda; consultor e operacional são recusados", async () => {
    const x = await vendida();
    const { f } = await emitida(x);
    for (const m of ["", "abc"]) {
      expect(await comSessao(x.fin.id, () => cancelarFatura(f.id, m))).toEqual({ ok: false, erro: MSG_MOTIVO_CANCELAMENTO, campos: { motivo: MSG_MOTIVO_CANCELAMENTO } });
    }
    for (const u of [x.u, await criarUsuarioTeste("operacional")]) {
      expect(await comSessao(u.id, () => cancelarFatura(f.id, MOTIVO))).toEqual(SEM_PERMISSAO);
    }
    const [c] = await db.select().from(faturas).where(eq(faturas.id, f.id));
    expect(c).toMatchObject({ canceladaEm: null, canceladaPor: null, motivoCancelamento: null });
  }, 60_000);

  it("viagem conciliada também cancela", async () => {
    const x = await vendida();
    const { f } = await emitida(x);
    await pg`update viagens set conciliada_em = now() where id = ${x.viagemId}`;
    expect(await comSessao(x.fin.id, () => cancelarFatura(f.id, MOTIVO))).toEqual({ ok: true, numero: 1405 });
  }, 60_000);

  it("depois de cancelar: não corrige, a venda volta à fila e a nova fatura leva o próximo número", async () => {
    const x = await vendida();
    const { v, f } = await emitida(x);
    expect(await comSessao(x.fin.id, () => cancelarParcela(x.parcelas[1].id, "Cliente pagou à parte"))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => cancelarFatura(f.id, MOTIVO))).toEqual({ ok: true, numero: 1405 });
    expect(await comSessao(x.fin.id, () => corrigirDadosDaFatura(f.id, { faturaNome: "Outro Nome", faturaDocumento: "52998224725" }))).toEqual({ ok: false, erro: MSG_FATURA_CANCELADA_CORRIGIR });
    expect((await comSessao(x.fin.id, () => vendasParaFaturar())).map((r) => r.vendaId)).toEqual([v]);

    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 1406 });
    expect(await contador()).toBe(1407);
    expect(await ativas(v)).toBe(1);
    expect(await db.select().from(faturas).where(and(eq(faturas.numero, 1405), isNull(faturas.canceladaEm)))).toEqual([]);
  }, 60_000);

  it("corrida com a correção: um dos dois cancela a fatura; nunca fica mais de uma ativa nem versão nova", async () => {
    const x = await vendida();
    const { v, f } = await emitida(x);
    const [r1, r2] = await comSessao(x.fin.id, () =>
      Promise.all([cancelarFatura(f.id, MOTIVO), corrigirDadosDaFatura(f.id, { faturaNome: "Outro Nome", faturaDocumento: "52998224725" })]),
    );
    const cancelouPrimeiro = r1.ok;
    if (cancelouPrimeiro) expect(r2).toEqual({ ok: false, erro: MSG_FATURA_CANCELADA_CORRIGIR });
    else expect(r1).toEqual({ ok: false, erro: MSG_FATURA_JA_CANCELADA });
    const [c] = await db.select().from(faturas).where(eq(faturas.id, f.id));
    expect(c.canceladaEm).not.toBeNull();
    expect(await ativas(v)).toBe(cancelouPrimeiro ? 0 : 1);
    expect(await db.select().from(faturasVersoes).where(eq(faturasVersoes.faturaId, f.id))).toHaveLength(1);
  }, 60_000);

  it("corrida com a emissão: nunca há duas ativas na venda", async () => {
    const x = await vendida();
    const { v, f } = await emitida(x);
    const [r1, r2] = await comSessao(x.fin.id, () => Promise.all([cancelarFatura(f.id, MOTIVO), emitirFatura(v)]));
    expect(r1).toEqual({ ok: true, numero: 1405 });
    expect([{ ok: true, numero: 1406 }, { ok: false, erro: "Esta venda já tem a fatura 1405" }]).toContainEqual(r2);
    expect(await ativas(v)).toBeLessThanOrEqual(1);
  }, 60_000);

  it("a guarda da etapa 2 continua valendo para emitir", async () => {
    const a = await vendida({ aCompletar: true });
    expect(await comSessao(a.fin.id, () => emitirFatura(a.vendaId))).toEqual({ ok: false, erro: MSG_A_COMPLETAR });
    expect(await contador()).toBe(1405);
  }, 60_000);
});

describe("corrigirDadosDaFatura (R4: cancela e emite outra, decisão 14/12/2026)", () => {
  const NOVOS = { faturaNome: "Marcos A. Souza", faturaDocumento: "111.444.777-35" };
  const emitida = async (x: Fixture) => {
    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    const [f] = await db.select().from(faturas).where(eq(faturas.vendaId, x.vendaId));
    return f;
  };

  it("grava na venda, cancela a fatura com o motivo da correção e emite outra com número novo, mesmos itens, parcelas e valores", async () => {
    const x = await vendida();
    const f = await emitida(x);
    const [r1] = await db.select().from(faturasVersoes).where(eq(faturasVersoes.faturaId, f.id));
    const r = await comSessao(x.fin.id, () => corrigirDadosDaFatura(f.id, NOVOS));
    expect(r).toMatchObject({ ok: true, numero: 1406, cancelada: 1405 });
    const novaId = (r as { faturaId: string }).faturaId;

    const [v] = await db.select().from(vendas).where(eq(vendas.id, x.vendaId));
    expect(v).toMatchObject({ faturaNome: "Marcos A. Souza", faturaDocumento: "11144477735" });
    const audits = await db.select().from(auditoria).where(and(eq(auditoria.tabela, "vendas"), eq(auditoria.registroId, x.vendaId), eq(auditoria.acao, "alterar")));
    const aud = audits.find((a) => (a.depois as { faturaNome?: string }).faturaNome === "Marcos A. Souza");
    expect(aud?.antes).toEqual({ faturaNome: "Marcos Souza", faturaDocumento: "52998224725" });

    const [velha] = await db.select().from(faturas).where(eq(faturas.id, f.id));
    expect(velha).toMatchObject({ canceladaPor: x.fin.id, motivoCancelamento: MOTIVO_CORRECAO_DE_DADOS });
    const [nova] = await db.select().from(faturas).where(eq(faturas.id, novaId));
    expect(nova).toMatchObject({ numero: 1406, canceladaEm: null, itensIds: f.itensIds, parcelasIds: f.parcelasIds, versaoId: f.versaoId });
    const [rn] = await db.select().from(faturasVersoes).where(eq(faturasVersoes.faturaId, novaId));
    expect(rn.dados).toEqual({ ...r1.dados, nome: "Marcos A. Souza", documento: "11144477735", substitui: 1405 });
    // a fatura velha não muda
    expect(await db.select().from(faturasVersoes).where(eq(faturasVersoes.faturaId, f.id))).toEqual([r1]);
    expect(await contador()).toBe(1407);
    expect(await comSessao(x.fin.id, () => vendasParaFaturar())).toEqual([]);
    expect(await comSessao(x.fin.id, () => obterFatura(f.id))).toMatchObject({ substituidaPor: { id: novaId, numero: 1406 } });
    // a lista única passa a mostrar a nova
    const linhas = await db.select().from(lancamentosFinanceiros).where(and(eq(lancamentosFinanceiros.viagemId, x.viagemId), eq(lancamentosFinanceiros.origem, "parcela")));
    expect(linhas.map((l) => l.faturaNumero)).toEqual([1406, 1406]);
  }, 120_000);

  it("mesmos dados do retrato recusa sem escrever; a correção falha não deixa a fatura cancelada; documento inválido tem erro por campo", async () => {
    const x = await vendida();
    const f = await emitida(x);
    const auditorias = (await db.select().from(auditoria)).length;
    expect(await comSessao(x.fin.id, () => corrigirDadosDaFatura(f.id, { faturaNome: " Marcos Souza ", faturaDocumento: "52998224725" }))).toEqual({ ok: false, erro: MSG_NADA_MUDOU });
    expect((await db.select().from(faturas).where(eq(faturas.id, f.id)))[0].canceladaEm).toBeNull();
    expect(await db.select().from(auditoria)).toHaveLength(auditorias);
    expect(await contador()).toBe(1406);
    const r = await comSessao(x.fin.id, () => corrigirDadosDaFatura(f.id, { faturaNome: "Marcos", faturaDocumento: "123" }));
    expect(r).toMatchObject({ ok: false, campos: { faturaDocumento: MSG_DOCUMENTO } });
    expect(await comSessao(x.fin.id, () => corrigirDadosDaFatura("não-é-uuid", NOVOS))).toEqual({ ok: false, erro: "Fatura não encontrada" });
  }, 120_000);

  it("viagem conciliada ainda corrige; consultor e operacional são recusados", async () => {
    const x = await vendida();
    const f = await emitida(x);
    for (const u of [x.u, await criarUsuarioTeste("operacional")]) {
      expect(await comSessao(u.id, () => corrigirDadosDaFatura(f.id, NOVOS))).toEqual(SEM_PERMISSAO);
      expect(await comSessao(u.id, () => corrigirDadosDaVenda(x.vendaId, NOVOS))).toEqual(SEM_PERMISSAO);
    }
    await db.update(viagens).set({ conciliadaEm: new Date() }).where(eq(viagens.id, x.viagemId));
    expect(await comSessao(x.fin.id, () => corrigirDadosDaFatura(f.id, NOVOS))).toMatchObject({ ok: true, numero: 1406 });
  }, 60_000);
});

describe("corrigirDadosDaVenda (venda conferida ainda sem fatura)", () => {
  const NOVOS = { faturaNome: "Marcos A. Souza", faturaDocumento: "111.444.777-35" };

  it("só grava na venda; com fatura ativa recusa (a correção é pela fatura); a completar recusa; mesmos dados recusa", async () => {
    const x = await vendida();
    expect(await comSessao(x.fin.id, () => corrigirDadosDaVenda(x.vendaId, { faturaNome: " Marcos Souza ", faturaDocumento: "52998224725" }))).toEqual({ ok: false, erro: MSG_NADA_MUDOU });
    expect(await comSessao(x.fin.id, () => corrigirDadosDaVenda(x.vendaId, NOVOS))).toEqual({ ok: true });
    expect((await db.select().from(vendas).where(eq(vendas.id, x.vendaId)))[0]).toMatchObject({ faturaNome: "Marcos A. Souza", faturaDocumento: "11144477735" });
    expect(await db.select().from(faturas)).toEqual([]);

    expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 });
    expect(await comSessao(x.fin.id, () => corrigirDadosDaVenda(x.vendaId, { faturaNome: "Outro Nome", faturaDocumento: "52998224725" }))).toEqual({ ok: false, erro: MSG_CORRIGIR_PELA_FATURA });
    expect(await comSessao(x.fin.id, () => corrigirDadosDaVenda("não-é-uuid", NOVOS))).toEqual({ ok: false, erro: "Venda não encontrada" });

    const y = await vendida({ aCompletar: true });
    expect(await comSessao(y.fin.id, () => corrigirDadosDaVenda(y.vendaId, NOVOS))).toEqual({ ok: false, erro: MSG_CORRIGIR_A_COMPLETAR });
  }, 120_000);
});

describe("fila", () => {
  it("prontas primeiro, depois as bloqueadas pelo aceite; a venda da fatura cancelada volta com o número; emitida, sai", async () => {
    const pronta = await vendida();
    const aCompletar = await vendida({ aCompletar: true });
    const semPassaporte = await vendida({ aCompletar: true });
    // A pronta tem o aceite mais novo; entre as bloqueadas, a a completar é a mais antiga.
    await db.update(vendas).set({ aceiteEm: "2026-11-25" }).where(eq(vendas.id, pronta.vendaId));
    await db.update(vendas).set({ aceiteEm: "2026-11-10" }).where(eq(vendas.id, aCompletar.vendaId));
    await db.update(vendas).set({ aceiteEm: "2026-11-15" }).where(eq(vendas.id, semPassaporte.vendaId));
    const fila = () => comSessao(pronta.fin.id, () => vendasParaFaturar());

    const antes = await fila();
    expect(antes.map((v) => v.vendaId)).toEqual([pronta.vendaId, aCompletar.vendaId, semPassaporte.vendaId]);
    expect(antes[0]).toMatchObject({ bloqueios: [], ultimaCancelada: null });
    expect(antes[1].bloqueios).toEqual(A_COMPLETAR);
    expect(antes[2].bloqueios).toEqual(A_COMPLETAR);

    expect(await comSessao(pronta.fin.id, () => emitirFatura(pronta.vendaId))).toEqual({ ok: true, numero: 1405 });
    expect((await fila()).map((v) => v.vendaId)).toEqual([aCompletar.vendaId, semPassaporte.vendaId]);
    const [f] = await db.select().from(faturas).where(eq(faturas.numero, 1405));
    expect(await comSessao(pronta.fin.id, () => cancelarFatura(f.id, "Emitida por engano"))).toEqual({ ok: true, numero: 1405 });
    const [c] = await db.select().from(faturas).where(eq(faturas.numero, 1405));

    const depois = await fila();
    expect(depois.map((v) => v.vendaId)).toEqual([pronta.vendaId, aCompletar.vendaId, semPassaporte.vendaId]);
    expect(depois[0].ultimaCancelada).toEqual({ numero: 1405, canceladaEm: c.canceladaEm });
    expect(depois[1].ultimaCancelada).toBeNull();

    expect(await comSessao(pronta.fin.id, () => emitirFatura(pronta.vendaId))).toEqual({ ok: true, numero: 1406 });
    expect((await fila()).map((v) => v.vendaId)).toEqual([aCompletar.vendaId, semPassaporte.vendaId]);
  }, 180_000);
});

describe("arquivo", () => {
  const MOTIVO = "Emitida por engano";
  const arquivo = (x: Fixture, filtro: Partial<FiltroFaturas> = {}) => comSessao(x.fin.id, () => listarFaturas({ situacao: "emitidas", pagina: 1, ...filtro }));
  const numeros = async (x: Fixture, filtro: Partial<FiltroFaturas> = {}) => (await arquivo(x, filtro)).linhas.map((l) => l.numero);

  /** Faturas 1405 a 1407, uma por viagem (ECL-0001-01 a ECL-0003-01); o cliente da 1405 passa a "Família Conceição". */
  async function tresFaturas() {
    const xs = [await vendida(), await vendida(), await vendida()];
    for (const [i, x] of xs.entries()) expect(await comSessao(x.fin.id, () => emitirFatura(x.vendaId))).toEqual({ ok: true, numero: 1405 + i });
    await db.update(clientes).set({ grupo: "Família Conceição" }).where(eq(clientes.id, (await clienteDa(xs[0])).clienteId));
    const fs = await db.select().from(faturas).orderBy(asc(faturas.numero));
    return { xs, fs };
  }

  it("busca por número, pelo código da viagem, pelo cliente sem acento e pelo nome do retrato; curinga é texto", async () => {
    const { xs, fs } = await tresFaturas();
    const x = xs[0];
    expect(await numeros(x)).toEqual([1407, 1406, 1405]);
    expect(await numeros(x, { busca: "1406" })).toEqual([1406]);
    expect(await numeros(x, { busca: "ECL-0002" })).toEqual([1406]);
    expect(await numeros(x, { busca: "0002-01" })).toEqual([1406]);
    expect(await numeros(x, { busca: "conceicao" })).toEqual([1405]);
    expect(await numeros(x, { busca: "souza" })).toEqual([1407, 1406, 1405]);
    expect(await numeros(x, { busca: "%" })).toEqual([]);

    // O nome vem do retrato: corrigido, sai na fatura nova (a 1408); a 1407 cancelada fica com o nome antigo.
    expect(await numeros(x, { busca: "Marcos A." })).toEqual([]);
    const y = xs[2];
    expect(await comSessao(y.fin.id, () => corrigirDadosDaFatura(fs[2].id, { faturaNome: "Marcos A. Souza", faturaDocumento: "111.444.777-35" }))).toMatchObject({ ok: true, numero: 1408 });
    expect(await numeros(x, { busca: "Marcos A." })).toEqual([1408]);
    expect(await numeros(x, { busca: "1407", situacao: "todas" })).toEqual([1407]);
  }, 180_000);

  it("período pela primeira emissão em Cuiabá, pontas incluídas; período invertido na URL vira lista inteira", async () => {
    const { xs } = await tresFaturas();
    const x = xs[0];
    // Datas fixas para as três (nada depende do relógio); a 1405 é 31/03 às 23:30 em Cuiabá (01/04 em UTC).
    await pg`update faturas set emitida_em = '2027-03-31 23:30:00-04' where numero = 1405`;
    await pg`update faturas set emitida_em = '2027-01-15 12:00:00-04' where numero in (1406, 1407)`;
    expect(await numeros(x, { de: "2027-03-31", ate: "2027-03-31" })).toEqual([1405]);
    expect(await numeros(x, { de: "2027-04-01" })).toEqual([]);
    expect(await numeros(x, { ate: "2027-03-30" })).toEqual([1407, 1406]);
    const invertido = filtroFaturasDaUrl({ de: "2027-04-01", ate: "2027-03-01" });
    expect(invertido).toEqual({ situacao: "emitidas", pagina: 1 });
    expect((await comSessao(x.fin.id, () => listarFaturas(invertido))).linhas.map((l) => l.numero)).toEqual([1407, 1406, 1405]);
  }, 180_000);

  it("situação: emitidas, canceladas e todas", async () => {
    const { xs, fs } = await tresFaturas();
    const x = xs[0];
    // A venda da 1405 muda e a fatura é cancelada: não conta como desatualizada.
    expect(await comSessao(x.fin.id, () => cancelarParcela(x.parcelas[1].id, "Cliente pagou à parte"))).toEqual({ ok: true });
    expect(await comSessao(x.fin.id, () => cancelarFatura(fs[0].id, MOTIVO))).toEqual({ ok: true, numero: 1405 });
    expect(await comSessao(xs[1].fin.id, () => cancelarParcela(xs[1].parcelas[1].id, "Cliente pagou à parte"))).toEqual({ ok: true });
    const [{ nome }] = await db.select({ nome: usuarios.nome }).from(usuarios).where(eq(usuarios.id, x.fin.id));

    expect(await arquivo(x)).toMatchObject({ totalLinhas: 2, linhas: [{ numero: 1407 }, { numero: 1406 }] });
    const canceladas = await arquivo(x, { situacao: "canceladas" });
    expect(canceladas.totalLinhas).toBe(1);
    expect(canceladas.linhas).toEqual([
      expect.objectContaining({ numero: 1405, canceladaEm: expect.any(Date), canceladaPor: nome, motivoCancelamento: MOTIVO }),
    ]);
    expect(await numeros(x, { situacao: "todas" })).toEqual([1407, 1406, 1405]);
    expect((await arquivo(x, { situacao: "todas" })).linhas[0]).toMatchObject({ canceladaEm: null, canceladaPor: null, motivoCancelamento: null });

    expect(await comSessao(x.fin.id, () => obterFatura(fs[0].id))).toMatchObject({
      canceladaEm: expect.any(Date),
      canceladaPor: nome,
      motivoCancelamento: MOTIVO,
      vendaId: x.vendaId,
      substituidaPor: null,
    });
    expect(await comSessao(x.fin.id, () => obterFatura(fs[1].id))).toMatchObject({ canceladaEm: null, canceladaPor: null, motivoCancelamento: null, vendaId: xs[1].vendaId });

    for (const u of [x.u, await criarUsuarioTeste("operacional")]) {
      await expect(comSessao(u.id, () => obterFatura(fs[1].id))).rejects.toBeInstanceOf(ErroAcesso);
    }
  }, 180_000);

  it("50 por página, do maior número para o menor", async () => {
    const x = await vendida();
    // 51 faturas da mesma venda: as 50 primeiras canceladas, a 51 ativa.
    const criadas = await db
      .insert(faturas)
      .values(
        Array.from({ length: 51 }, (_, i) => ({
          vendaId: x.vendaId,
          numero: i + 1,
          emitidaPor: x.fin.id,
          ...(i < 50 ? { canceladaEm: new Date(), canceladaPor: x.fin.id, motivoCancelamento: "Teste de páginas" } : {}),
        })),
      )
      .returning({ id: faturas.id });
    const dados: DadosFatura = {
      nome: "Marcos Souza",
      documento: "52998224725",
      codigoViagem: "ECL-0001-01",
      destino: "Itália",
      inicio: "2027-08-14",
      fim: "2027-09-01",
      total: "0",
      forma: "Boleto em 2x",
      parcelas: [],
    };
    await db.insert(faturasVersoes).values(criadas.map((f) => ({ faturaId: f.id, versao: 1, emitidaPor: x.fin.id, dados })));

    const p1 = await arquivo(x, { situacao: "todas" });
    expect(p1.totalLinhas).toBe(51);
    expect(p1.linhas).toHaveLength(50);
    expect(p1.linhas[0].numero).toBe(51);
    expect(await arquivo(x, { situacao: "todas", pagina: 2 })).toMatchObject({ totalLinhas: 51, linhas: [{ numero: 1 }] });
    expect(await arquivo(x)).toMatchObject({ totalLinhas: 1, linhas: [{ numero: 51 }] });
  }, 120_000);
});

describe("links para a fatura", () => {
  const viagem = (x: Fixture) => comSessao(x.fin.id, () => obterViagemVendida(x.viagemId));
  const lancamentos = (x: Fixture, busca?: string) =>
    comSessao(x.fin.id, () => listarLancamentos({ lado: "todos", de: "2000-01-01", ate: "2099-12-31", base: "vencimento", pagina: 1, busca } as Parameters<typeof listarLancamentos>[0]));

  it("a viagem vendida e a lista de lançamentos só conhecem as faturas ativas", async () => {
    const x = await vendida();
    const v = await vendaDe(x);
    expect((await viagem(x))!.venda).toMatchObject({ faturas: [], faturaEmitida: false, aFaturar: true });

    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 1405 });
    const [f1] = await db.select().from(faturas).where(eq(faturas.numero, 1405));
    expect((await viagem(x))!.venda).toMatchObject({ faturas: [{ id: f1.id, numero: 1405 }], faturaEmitida: true, aFaturar: false });
    const antes = await viagem(x);

    expect(await comSessao(x.fin.id, () => cancelarFatura(f1.id, "Emitida por engano"))).toEqual({ ok: true, numero: 1405 });
    expect((await viagem(x))!.venda).toMatchObject({ faturas: [], faturaEmitida: false, aFaturar: true });

    expect(await comSessao(x.fin.id, () => emitirFatura(v))).toEqual({ ok: true, numero: 1406 });
    const [f2] = await db.select().from(faturas).where(eq(faturas.numero, 1406));
    const depois = await viagem(x);
    expect(depois!.venda).toMatchObject({ faturas: [{ id: f2.id, numero: 1406 }], faturaEmitida: true, aFaturar: false });
    expect(depois!.resumo).toEqual(antes!.resumo);
    expect(depois!.parcelas).toEqual(antes!.parcelas);

    const lista = await lancamentos(x);
    lista.linhas = lista.linhas.filter((l) => l.viagemId === x.viagemId);
    expect(lista.linhas.length).toBeGreaterThan(0);
    const receber = lista.linhas.filter((l) => l.faturaNumero !== null);
    expect(receber.length).toBeGreaterThan(0);
    expect(receber.every((l) => l.faturaNumero === 1406)).toBe(true);
    expect(lista.linhas.some((l) => l.faturaNumero === 1405)).toBe(false);
    expect((await lancamentos(x, "1405")).linhas).toEqual([]);
    expect((await lancamentos(x, "1406")).linhas.length).toBe(receber.length);
  }, 120_000);
});

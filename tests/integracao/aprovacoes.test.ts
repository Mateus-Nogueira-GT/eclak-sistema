import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { MOTIVO_SUBSTITUIDA, MSG_MARGEM_NEGATIVA, MSG_SEM_ANTECIPACAO, MSG_SEM_FORNECEDOR, MSG_VALOR_MENOR_TAXA, type ResultadoVersao, type Snapshot } from "@/domain/aprovacoes";
import { formatarReais } from "@/domain/dinheiro";
import { custoLiquido, margemDaAprovacao, precoDoPacote, type FormaPagamento } from "@/domain/precificacao";
import type { Regras } from "@/domain/regras";
import { db } from "@/server/db/client";
import { auditoria, cotacoes, fornecedores, itensViagem, versoesPrecificacao, viagens } from "@/server/db/schema";
import { salvarCliente, type ClienteEntrada } from "@/server/actions/clientes";
import { salvarRegras } from "@/server/actions/regras";
import { aprovar, aprovarComAjuste, devolver, enviarParaAprovacao } from "@/server/actions/aprovacoes";
import { alterarOrcamento, criarOrcamento, escolherCotacao, salvarCotacao, salvarItem, type ItemEntrada } from "@/server/actions/viagens";
import { registrarNegociacao } from "@/server/actions/vendas";
import { ErroAcesso } from "@/server/auth";
import { obterCliente } from "@/server/queries/clientes";
import { regrasVigentes } from "@/server/queries/regras";
import {
  listarPedidosAprovacao,
  obterPedido,
  obterPrecificacao,
  obterProposta,
} from "@/server/queries/viagens";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { fornecedorPadrao, vendida } from "../helpers/venda";

const souza: ClienteEntrada = {
  tipo: "familia",
  filial: "RS",
  telefone: "(66) 9 9123-4567",
  titular: { nome: "Marcos Souza" },
  acompanhantes: [{ nome: "Júlia Souza", parentesco: "Esposa" }],
};

const AGUARDANDO = "Orçamento aguardando aprovação. Peça ao Diretor para devolver antes de alterar.";
const SEM_PERMISSAO = { ok: false, erro: "Sem permissão" };
const DECIDIDO = { ok: false, erro: "Este pedido já foi decidido" };
const CREDITO6: FormaPagamento = { tipo: "credito", parcelas: 6 };

const json = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v));

async function cenario() {
  const u = await criarUsuarioTeste("consultor");
  const d = await criarUsuarioTeste("diretor");
  const c = await comSessao(u.id, () => salvarCliente(souza));
  if (!c.ok) throw new Error(c.erro);
  const pessoas = (await comSessao(u.id, () => obterCliente(c.id)))!.pessoas.map((p) => p.id);
  const r = await comSessao(u.id, () =>
    criarOrcamento({ clienteId: c.id, destino: "Itália", inicio: "2027-08-14", fim: "2027-09-01", passageiros: pessoas }),
  );
  if (!r.ok) throw new Error(r.erro);
  return { u, d, clienteId: c.id, pessoas, viagemId: r.id };
}

async function item(uid: string, viagemId: string, dados: Partial<ItemEntrada> = {}, itemId?: string) {
  const r = await comSessao(uid, () => salvarItem(viagemId, { tipo: "Passeio", servico: "Passeio", ...dados }, itemId));
  if (!r.ok) throw new Error(r.erro);
  return r.id;
}

async function cotacao(uid: string, itemId: string, dados: Record<string, unknown> = {}) {
  const fornecedorId = dados.fornecedorId === undefined ? await fornecedorPadrao(uid) : dados.fornecedorId;
  const r = await comSessao(uid, () => salvarCotacao(itemId, { moeda: "BRL", valor: "1.000,00", ...dados, fornecedorId } as never));
  if (!r.ok) throw new Error(r.erro);
  return r.id;
}

/** Hotel com duas cotações (escolhida a mais barata), um passeio e um aéreo. */
async function cotado(uid: string, viagemId: string) {
  const hotel = await item(uid, viagemId, { tipo: "Hotelaria", servico: "Palazzo Barocci", cidade: "Roma", checkin: "2027-08-14", checkout: "2027-08-17", diarias: 3 });
  const barata = await cotacao(uid, hotel, { valor: "3.106,00", comissao: "4", descontoAVista: "4" });
  const cara = await cotacao(uid, hotel, { valor: "3.300,00" });
  const passeio = await item(uid, viagemId, { servico: "Coliseu", cidade: "Roma" });
  await cotacao(uid, passeio, { valor: "500,00" });
  const aereo = await item(uid, viagemId, { tipo: "Aéreo", servico: "GRU-FCO" });
  await cotacao(uid, aereo, { valor: "8.000,00", comissao: "6", tarifaFixa: "120,00" });
  return { hotel, barata, cara, passeio, aereo };
}

async function enviar(uid: string, viagemId: string, extra: Partial<Parameters<typeof enviarParaAprovacao>[1]> = {}) {
  const r = await comSessao(uid, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "Primeira versão", ...extra }));
  if (!r.ok) throw new Error(r.erro);
  return r.id;
}

const versoesDa = (viagemId: string) =>
  db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, viagemId)).orderBy(asc(versoesPrecificacao.numero));
const viagem = async (id: string) => (await db.select().from(viagens).where(eq(viagens.id, id)))[0];

describe("envio para aprovação", () => {
  beforeEach(limparBanco);

  it("cria a versão 1 aguardando, com snapshot do que foi precificado, preço calculado e resultado; auditoria", async () => {
    const { u, viagemId, pessoas } = await cenario();
    const { hotel, barata, cara, passeio, aereo } = await cotado(u.id, viagemId);
    const vig = await comSessao(u.id, () => regrasVigentes());
    const r = await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "Primeira versão" }));
    expect(r).toMatchObject({ ok: true, numero: 1 });

    const [v] = await versoesDa(viagemId);
    const custo = 330000n + 50000n; // pior custo do hotel (3.300,00 sem comissão) + passeio
    const preco = precoDoPacote(custo, CREDITO6, vig.valores);
    expect(v).toMatchObject({
      numero: 1,
      status: "aguardando",
      preco,
      forma: CREDITO6,
      dias: 19,
      regrasVersaoId: vig.versaoId,
      rateio: "por_dia",
      alteracao: "Primeira versão",
      enviadoPor: u.id,
      decididoPor: null,
    });
    const snap = v.snapshot as Snapshot;
    expect(snap).toMatchObject({ destino: "Itália", inicio: "2027-08-14", fim: "2027-09-01" });
    expect(snap.passageiros.map((p) => p.id).sort()).toEqual([...pessoas].sort());
    expect(snap.itens.map((i) => i.id)).toEqual([hotel, passeio, aereo]);
    const h = snap.itens[0];
    expect(h).toMatchObject({ tipo: "Hotelaria", servico: "Palazzo Barocci", cidade: "Roma", diarias: 3, checkin: "2027-08-14" });
    expect(h.precificada).toMatchObject({ id: cara, valorBrl: "330000", comissaoPct: "0.000", moeda: "BRL" });
    expect(h.escolhida).toMatchObject({ id: barata, valorBrl: "310600", comissaoPct: "4.000", descontoAVistaPct: "4.000" });
    expect(snap.itens[2].precificada).toMatchObject({ valorBrl: "800000", tarifaFixa: "12000", comissaoPct: "6.000" });

    const res = v.resultado as ResultadoVersao;
    const m = margemDaAprovacao(preco, custo, CREDITO6, 19, "por_dia", vig.valores);
    expect(res).toMatchObject({
      custo: custo.toString(),
      antes: m.antes.toString(),
      fixo: m.fixo.toString(),
      final: m.final.toString(),
      finalPct: m.finalPct,
      antesPct: "19.0",
      custoEscolhidas: (custoLiquido({ id: "", tipo: "Hotelaria", nome: "", diarias: 3, valorFornecedor: 310600n, comissaoPct: "4.000", descontoAVistaPct: null }) + 50000n).toString(),
      precoCalculado: preco.toString(),
    });

    expect(await viagem(viagemId)).toMatchObject({ status: "aguardando_aprovacao", versaoAprovadaId: null });
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, v.id));
    expect(aud.map((x) => [x.tabela, x.acao])).toEqual([["versoes_precificacao", "criar"]]);
    const audV = await db.select().from(auditoria).where(eq(auditoria.registroId, viagemId)).orderBy(asc(auditoria.id));
    expect(audV.at(-1)).toMatchObject({ acao: "alterar", antes: { status: "em_edicao" }, depois: { status: "aguardando_aprovacao" } });

    // aguardando: o orçamento não se altera
    expect(await comSessao(u.id, () => salvarItem(viagemId, { tipo: "Passeio", servico: "Novo" }))).toEqual({ ok: false, erro: AGUARDANDO });
  });

  it("preço informado em reais (só a camada estratégica); forma validada pelos Parâmetros", async () => {
    const { u, d, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const e = (x: Partial<Parameters<typeof enviarParaAprovacao>[1]>, uid = d.id) =>
      comSessao(uid, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", ...x } as Parameters<typeof enviarParaAprovacao>[1]));
    expect(await e({ forma: { tipo: "credito", parcelas: 11 } })).toMatchObject({ ok: false, erro: "Parcelas inválidas" });
    expect(await e({ forma: { tipo: "pix", parcelas: 3 } })).toMatchObject({ ok: false, erro: "Parcelas inválidas" });
    expect(await e({ preco: "abc" })).toMatchObject({ ok: false, erro: "Valor inválido" });
    expect(await versoesDa(viagemId)).toHaveLength(0);
    const r = await e({ preco: "50.000,00", forma: { tipo: "boleto", parcelas: 4 } });
    expect(r.ok).toBe(true);
    const [v] = await versoesDa(viagemId);
    expect(v).toMatchObject({ preco: 5000000n, forma: { tipo: "boleto", parcelas: 4 }, alteracao: null });
  });

  it("consultor: o preço informado é ignorado e vale o calculado pela fórmula", async () => {
    const { u, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const r = await comSessao(u.id, () =>
      enviarParaAprovacao(viagemId, { forma: { tipo: "boleto", parcelas: 4 }, preco: "50.000,00", alteracao: "" } as Parameters<typeof enviarParaAprovacao>[1]),
    );
    expect(r.ok).toBe(true);
    const [v] = await versoesDa(viagemId);
    expect(v.preco).not.toBe(5000000n);
    expect(v.preco).toBeGreaterThan(0n);
  });

  it("Review Focus 4: dois envios simultâneos geram uma só versão", async () => {
    const { u, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const rs = await comSessao(u.id, () =>
      Promise.all([
        enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "a" }),
        enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "b" }),
      ]),
    );
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.find((r) => !r.ok)).toEqual({ ok: false, erro: AGUARDANDO });
    expect(await versoesDa(viagemId)).toHaveLength(1);
  });

  it("cotação sem fornecedor cadastrado: envio recusado (passeio, aéreo, fornecedor excluído) sem criar versão", async () => {
    const { u, viagemId } = await cenario();
    const { passeio, aereo } = await cotado(u.id, viagemId);
    const e = () => comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "" }));
    const tudoIntacto = async () => {
      expect(await versoesDa(viagemId)).toHaveLength(0);
      expect((await viagem(viagemId)).status).toBe("em_edicao");
    };

    // cotação "legada" do passeio, sem fornecedor (inserida direto)
    await db.update(cotacoes).set({ fornecedorId: null }).where(eq(cotacoes.itemId, passeio));
    expect(await e()).toEqual({ ok: false, erro: MSG_SEM_FORNECEDOR(["Coliseu"]) });
    expect(MSG_SEM_FORNECEDOR(["Coliseu"])).toBe("Escolha o fornecedor cadastrado das cotações de: Coliseu.");
    await tudoIntacto();

    // o aéreo também conta
    await db.update(cotacoes).set({ fornecedorId: null }).where(eq(cotacoes.itemId, aereo));
    expect(await e()).toEqual({ ok: false, erro: MSG_SEM_FORNECEDOR(["Coliseu", "GRU-FCO"]) });
    await tudoIntacto();

    // volta o fornecedor do passeio e do aéreo; depois o fornecedor é excluído do cadastro
    const f = await fornecedorPadrao(u.id);
    await db.update(cotacoes).set({ fornecedorId: f }).where(inArray(cotacoes.itemId, [passeio, aereo]));
    await db.update(fornecedores).set({ excluidoEm: new Date() }).where(eq(fornecedores.id, f));
    const r = await e();
    expect(r).toMatchObject({ ok: false });
    expect((r as { erro: string }).erro).toBe(
      MSG_SEM_FORNECEDOR(["Palazzo Barocci (fornecedor excluído do cadastro)", "Coliseu (fornecedor excluído do cadastro)", "GRU-FCO (fornecedor excluído do cadastro)"]),
    );
    await tudoIntacto();
    expect(await db.select().from(auditoria).where(eq(auditoria.tabela, "versoes_precificacao"))).toHaveLength(0);
  });

  it("Review Focus 5: sem item cotado ou com item sem cotação, envio recusado", async () => {
    const { u, viagemId } = await cenario();
    const e = () => comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "" }));
    expect(await e()).toEqual({ ok: false, erro: "Inclua ao menos um item cotado" });
    const aereo = await item(u.id, viagemId, { tipo: "Aéreo", servico: "GRU-FCO" });
    await cotacao(u.id, aereo);
    expect(await e()).toEqual({ ok: false, erro: "Inclua ao menos um item cotado" });
    await cotacao(u.id, await item(u.id, viagemId, { servico: "Coliseu" }));
    await item(u.id, viagemId, { tipo: "Trem", servico: "Roma–Florença" });
    expect(await e()).toEqual({ ok: false, erro: "Roma–Florença está sem cotação" });
    expect(await versoesDa(viagemId)).toHaveLength(0);
    expect((await viagem(viagemId)).status).toBe("em_edicao");
    expect(await comSessao(u.id, () => enviarParaAprovacao("00000000-0000-0000-0000-000000000000", { forma: CREDITO6, alteracao: "" }))).toEqual({
      ok: false,
      erro: "Orçamento não encontrado",
    });
    // id inválido é conferido antes da forma
    expect(await comSessao(u.id, () => enviarParaAprovacao("x", { forma: { tipo: "credito", parcelas: 99 }, alteracao: "" }))).toEqual({
      ok: false,
      erro: "Orçamento não encontrado",
    });
  });
});

describe("envio com tipo, motivo e valor negociado (etapa 4, antes da venda)", () => {
  beforeEach(limparBanco);

  const MOTIVO = "Cliente pediu desconto para fechar";
  const MSG_MOTIVO_NEG = "Escreva o motivo da negociação (de 10 a 1.000 caracteres)";

  /** Viagem aprovada (V1) e o preço da fórmula em crédito 6x. */
  async function aprovadaV1() {
    const c = await cenario();
    await cotado(c.u.id, c.viagemId);
    const id1 = await enviar(c.u.id, c.viagemId);
    expect((await comSessao(c.d.id, () => aprovar(id1))).ok).toBe(true);
    const vig = await comSessao(c.u.id, () => regrasVigentes());
    const formula = precoDoPacote(330000n + 50000n, CREDITO6, vig.valores);
    const taxaServico = 19n * BigInt(vig.valores.taxaServicoPorDia);
    expect(taxaServico).toBeGreaterThan(0n);
    return { ...c, id1, formula, taxaServico };
  }

  it("consultor: negociação com valor negociado = preço ao cliente da fórmula − R$ 500,00; resposta só com ok, id, numero e situação", async () => {
    const { u, viagemId, formula, taxaServico } = await aprovadaV1();
    const valor = formula + taxaServico - 50000n;
    const r = await comSessao(u.id, () =>
      enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "Desconto", tipo: "negociacao_cliente", motivo: MOTIVO, valorNegociado: formatarReais(valor) }),
    );
    expect(r).toMatchObject({ ok: true, numero: 2, situacao: "diretor" });
    expect(Object.keys(r).sort()).toEqual(["id", "numero", "ok", "situacao"]);
    const [, v2] = await versoesDa(viagemId);
    expect(v2).toMatchObject({ status: "aguardando", tipo: "negociacao_cliente", motivo: MOTIVO, preco: formula - 50000n, margemMinimaPct: "15.000", aprovadaAutomaticamente: false, vendaId: null });
    expect((v2.resultado as ResultadoVersao).precoCliente).toBe(valor.toString());
  });

  it("revisão interna (explícita ou sem tipo, N6): preço do consultor ignorado, motivo e valor negociado ignorados", async () => {
    const { u, viagemId, formula } = await aprovadaV1();
    const r = await comSessao(u.id, () =>
      enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", tipo: "revisao_interna", preco: "50.000,00", valorNegociado: "10.000,00", motivo: MOTIVO }),
    );
    expect(r).toMatchObject({ ok: true, situacao: "diretor" });
    const [, v2] = await versoesDa(viagemId);
    expect(v2).toMatchObject({ tipo: "revisao_interna", motivo: null, preco: formula });
  });

  it("sem tipo: revisão interna; o Diretor ainda informa o preço (camada estratégica)", async () => {
    const { d, viagemId } = await aprovadaV1();
    const r = await comSessao(d.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", preco: "50.000,00" }));
    expect(r).toMatchObject({ ok: true, situacao: "diretor" });
    expect((await versoesDa(viagemId))[1]).toMatchObject({ tipo: "revisao_interna", motivo: null, preco: 5000000n });
  });

  it("negociação: o preço estratégico é ignorado mesmo para o Diretor; sem valor negociado vale a fórmula (N6)", async () => {
    const { d, viagemId, formula } = await aprovadaV1();
    const r = await comSessao(d.id, () =>
      enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", tipo: "negociacao_cliente", motivo: MOTIVO, preco: "50.000,00" }),
    );
    expect(r).toMatchObject({ ok: true, situacao: "diretor" });
    expect((await versoesDa(viagemId))[1]).toMatchObject({ tipo: "negociacao_cliente", preco: formula });
  });

  it("valor negociado menor que a taxa de serviço: recusa no campo; igual à taxa dá preço do pacote 0 (N7)", async () => {
    const { u, viagemId, taxaServico } = await aprovadaV1();
    const antes = await viagem(viagemId);
    const e = (valor: bigint) =>
      comSessao(u.id, () =>
        enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", tipo: "negociacao_cliente", motivo: MOTIVO, valorNegociado: formatarReais(valor) }),
      );
    expect(await e(taxaServico - 1n)).toEqual({ ok: false, erro: MSG_VALOR_MENOR_TAXA, campos: { valorNegociado: MSG_VALOR_MENOR_TAXA } });
    expect(await versoesDa(viagemId)).toHaveLength(1);
    expect(await viagem(viagemId)).toMatchObject({ status: "aprovado", atualizadoEm: antes.atualizadoEm });
    expect(await e(taxaServico)).toMatchObject({ ok: true, situacao: "diretor" });
    expect((await versoesDa(viagemId))[1].preco).toBe(0n);
  });

  it("negociação sem motivo (ou com menos de 10 caracteres): erro no campo motivo, nada gravado", async () => {
    const { u, viagemId } = await aprovadaV1();
    for (const motivo of [undefined, null, "  ", "123456789"]) {
      const r = await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", tipo: "negociacao_cliente", motivo }));
      expect(r).toEqual({ ok: false, erro: MSG_MOTIVO_NEG, campos: { motivo: MSG_MOTIVO_NEG } });
    }
    expect(await versoesDa(viagemId)).toHaveLength(1);
  });

  it("aprovar com ajuste uma negociação: a nova versão tem o mesmo tipo e motivo", async () => {
    const { u, d, viagemId } = await aprovadaV1();
    const r = await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", tipo: "negociacao_cliente", motivo: MOTIVO }));
    if (!r.ok) throw new Error(r.erro);
    const a = await comSessao(d.id, () => aprovarComAjuste(r.id, { preco: "60.000,00", forma: CREDITO6 }));
    expect(a).toMatchObject({ ok: true, numero: 3 });
    const [, v2, v3] = await versoesDa(viagemId);
    expect(v2).toMatchObject({ status: "devolvida", tipo: "negociacao_cliente", motivo: MOTIVO });
    expect(v3).toMatchObject({ status: "aprovada_com_ajuste", tipo: "negociacao_cliente", motivo: MOTIVO, vendaId: null });
  });
});

describe("aprovação automática da negociação (etapa 4, antes da venda)", () => {
  beforeEach(limparBanco);

  const MOTIVO = "Cliente pediu desconto para fechar";

  /** Grava nos Parâmetros vigentes (relidos agora) só o que muda. */
  async function parametros(did: string, patch: Partial<Regras>) {
    const vig = await comSessao(did, () => regrasVigentes());
    const g = await comSessao(did, () => salvarRegras({ ...vig.valores, ...patch }));
    if (!g.ok) throw new Error(g.erro);
  }

  /** Viagem aprovada (V1, crédito 6x) com custo fixo zero gravado antes do primeiro envio (N17): margem final > 0. */
  async function aprovadaSemFixo() {
    const c = await cenario();
    await parametros(c.d.id, { custoFixoMensal: "0" });
    const cot = await cotado(c.u.id, c.viagemId);
    const id1 = await enviar(c.u.id, c.viagemId);
    expect((await comSessao(c.d.id, () => aprovar(id1))).ok).toBe(true);
    const [v1] = await versoesDa(c.viagemId);
    return { ...c, ...cot, id1, v1 };
  }

  const negociar = (uid: string, viagemId: string, extra: Partial<Parameters<typeof enviarParaAprovacao>[1]> = {}) =>
    comSessao(uid, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", tipo: "negociacao_cliente", motivo: MOTIVO, ...extra }));

  /** "15.000" a partir de milésimos. */
  const pctDe = (m: bigint) => `${m / 1000n}.${String(m % 1000n).padStart(3, "0")}`;

  it("dentro da margem mínima (0,000%): aprovada sem o Diretor, viagem aprovado com a nova, nota do cliente limpa", async () => {
    const { u, d, viagemId, id1 } = await aprovadaSemFixo();
    await parametros(d.id, { margemMinimaPct: "0.000" });
    expect((await comSessao(u.id, () => registrarNegociacao(viagemId, MOTIVO))).ok).toBe(true);
    expect((await viagem(viagemId)).notaCliente).toBe(MOTIVO);

    const r = await negociar(u.id, viagemId);
    expect(r).toMatchObject({ ok: true, numero: 2, situacao: "aprovada" });
    expect(Object.keys(r).sort()).toEqual(["id", "numero", "ok", "situacao"]);
    const [v1, v2] = await versoesDa(viagemId);
    expect(v1).toMatchObject({ id: id1, status: "aprovada" });
    expect(v2).toMatchObject({
      status: "aprovada",
      tipo: "negociacao_cliente",
      motivo: MOTIVO,
      aprovadaAutomaticamente: true,
      decididoPor: null,
      margemMinimaPct: "0.000",
      comentario: null,
    });
    expect(v2.decididoEm).toBeInstanceOf(Date);
    expect(await viagem(viagemId)).toMatchObject({ status: "aprovado", versaoAprovadaId: v2.id, notaCliente: null });
    const audV = await db.select().from(auditoria).where(eq(auditoria.registroId, viagemId)).orderBy(asc(auditoria.id));
    expect(audV.at(-1)).toMatchObject({
      acao: "alterar",
      antes: { status: "em_edicao", versaoAprovadaId: id1, notaCliente: MOTIVO },
      depois: { status: "aprovado", versaoAprovadaId: v2.id, notaCliente: null },
    });

    const l = await comSessao(d.id, () => listarPedidosAprovacao());
    expect(l.aguardando).toHaveLength(0);
    const auto = l.decididos.find((x) => x.versaoId === v2.id)!;
    expect(auto).toMatchObject({ status: "aprovada", aprovadaAutomaticamente: true, tipo: "negociacao_cliente", motivo: MOTIVO, decididoPor: null });
    expect(l.decididos.find((x) => x.versaoId === id1)).toMatchObject({ aprovadaAutomaticamente: false, tipo: "revisao_interna", motivo: null });
    expect(await comSessao(d.id, () => obterPedido(v2.id))).toMatchObject({ aprovadaAutomaticamente: true, tipo: "negociacao_cliente", motivo: MOTIVO });
  });

  it("abaixo da margem mínima (99,000%): vai ao Diretor como hoje", async () => {
    const { u, d, viagemId, id1 } = await aprovadaSemFixo();
    await parametros(d.id, { margemMinimaPct: "99.000" });
    const r = await negociar(u.id, viagemId);
    expect(r).toMatchObject({ ok: true, numero: 2, situacao: "diretor" });
    const [, v2] = await versoesDa(viagemId);
    expect(v2).toMatchObject({ status: "aguardando", aprovadaAutomaticamente: false, decididoPor: null, decididoEm: null, margemMinimaPct: "99.000" });
    expect(await viagem(viagemId)).toMatchObject({ status: "aguardando_aprovacao", versaoAprovadaId: id1 });
    const l = await comSessao(d.id, () => listarPedidosAprovacao());
    expect(l.aguardando.map((x) => [x.versaoId, x.aprovadaAutomaticamente, x.tipo, x.motivo])).toEqual([[v2.id, false, "negociacao_cliente", MOTIVO]]);
  });

  it("limite exato em inteiros: mínima 1 milésimo acima de final/preço vai ao Diretor; igual (truncada) aprova; versão igual à aprovada é aceita antes da venda", async () => {
    const { u, d, viagemId, v1 } = await aprovadaSemFixo();
    const final = BigInt((v1.resultado as ResultadoVersao).final);
    expect(final).toBeGreaterThan(0n);
    const m = (final * 100000n) / v1.preco; // milésimos, truncado
    expect(m).toBeGreaterThan(0n);

    await parametros(d.id, { margemMinimaPct: pctDe(m + 1n) });
    const acima = await negociar(u.id, viagemId);
    expect(acima).toMatchObject({ ok: true, numero: 2, situacao: "diretor" });
    const [, v2] = await versoesDa(viagemId);
    // mesma forma, itens, rateio e preço da fórmula: o resultado é o da V1 (nada mudou, e antes da venda vale)
    expect(v2.preco).toBe(v1.preco);
    expect((v2.resultado as ResultadoVersao).final).toBe(final.toString());
    expect(v2).toMatchObject({ status: "aguardando", margemMinimaPct: pctDe(m + 1n) });
    expect((await comSessao(d.id, () => devolver(v2.id, "Rever o desconto"))).ok).toBe(true);
    expect(await viagem(viagemId)).toMatchObject({ status: "devolvido", versaoAprovadaId: v1.id });

    await parametros(d.id, { margemMinimaPct: pctDe(m) });
    const igual = await negociar(u.id, viagemId);
    expect(igual).toMatchObject({ ok: true, numero: 3, situacao: "aprovada" });
    const [, , v3] = await versoesDa(viagemId);
    expect(v3).toMatchObject({ status: "aprovada", aprovadaAutomaticamente: true, margemMinimaPct: pctDe(m) });
    expect(await viagem(viagemId)).toMatchObject({ status: "aprovado", versaoAprovadaId: v3.id });
  });

  it("Review Focus 4: margem antes do rateio acima de 15% com a final abaixo vai ao Diretor (Parâmetros iniciais)", async () => {
    const c = await cenario();
    await cotado(c.u.id, c.viagemId);
    const id1 = await enviar(c.u.id, c.viagemId);
    await comSessao(c.d.id, () => aprovar(id1));
    const r = await negociar(c.u.id, c.viagemId);
    expect(r).toMatchObject({ ok: true, situacao: "diretor" });
    const [, v2] = await versoesDa(c.viagemId);
    const res = v2.resultado as ResultadoVersao;
    expect(BigInt(res.antes) * 100000n).toBeGreaterThanOrEqual(v2.preco * 15000n);
    expect(BigInt(res.final) * 100000n).toBeLessThan(v2.preco * 15000n);
    expect(v2).toMatchObject({ status: "aguardando", margemMinimaPct: "15.000" });
  });

  it("revisão interna nunca é automática, mesmo com mínima 0,000%", async () => {
    const { u, d, viagemId, id1 } = await aprovadaSemFixo();
    await parametros(d.id, { margemMinimaPct: "0.000" });
    const r = await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "Revisão", tipo: "revisao_interna" }));
    expect(r).toMatchObject({ ok: true, numero: 2, situacao: "diretor" });
    const [, v2] = await versoesDa(viagemId);
    expect(v2).toMatchObject({ status: "aguardando", tipo: "revisao_interna", aprovadaAutomaticamente: false, margemMinimaPct: null });
    expect(await viagem(viagemId)).toMatchObject({ status: "aguardando_aprovacao", versaoAprovadaId: id1 });
  });

  it("negociação sem versão aprovada não é automática", async () => {
    const c = await cenario();
    await parametros(c.d.id, { custoFixoMensal: "0", margemMinimaPct: "0.000" });
    await cotado(c.u.id, c.viagemId);
    const r = await negociar(c.u.id, c.viagemId);
    expect(r).toMatchObject({ ok: true, numero: 1, situacao: "diretor" });
    expect((await versoesDa(c.viagemId))[0]).toMatchObject({ status: "aguardando", aprovadaAutomaticamente: false, margemMinimaPct: "0.000" });
  });

  it("R8: forma antecipada na negociação é recusada, nada gravado", async () => {
    const { u, d, viagemId } = await aprovadaSemFixo();
    await parametros(d.id, { margemMinimaPct: "0.000" });
    const antes = await viagem(viagemId);
    const r = await negociar(u.id, viagemId, { forma: { ...CREDITO6, antecipado: true } });
    expect(r).toMatchObject({ ok: false, erro: MSG_SEM_ANTECIPACAO });
    expect(await versoesDa(viagemId)).toHaveLength(1);
    expect(await viagem(viagemId)).toEqual(antes);
  });

  it("herança do ajuste do Diretor (C6): o hotel não negociado mantém o valor ajustado e a marca; o rateio é o da versão ajustada", async () => {
    const c = await cenario();
    const forn = await fornecedorPadrao(c.u.id);
    const hotel = await item(c.u.id, c.viagemId, { tipo: "Hotelaria", servico: "Palazzo Barocci", cidade: "Roma", diarias: 3 });
    const cotHotel = await cotacao(c.u.id, hotel, { valor: "3.106,00", comissao: "4", descontoAVista: "4" });
    const passeio = await item(c.u.id, c.viagemId, { servico: "Coliseu", cidade: "Roma" });
    const cotPasseio = await cotacao(c.u.id, passeio, { valor: "500,00" });
    const id1 = await enviar(c.u.id, c.viagemId);
    const [v1] = await versoesDa(c.viagemId);
    expect(v1.rateio).toBe("por_dia");
    const aj = await comSessao(c.d.id, () =>
      aprovarComAjuste(id1, { preco: formatarReais(v1.preco), forma: CREDITO6, rateio: "por_viagem", itens: [{ itemId: hotel, valorFornecedor: "2.800,00" }] }),
    );
    expect(aj).toMatchObject({ ok: true, numero: 2 });
    const [d1, v2] = await versoesDa(c.viagemId);
    expect(d1).toMatchObject({ status: "devolvida", comentario: MOTIVO_SUBSTITUIDA });
    expect(v2).toMatchObject({ status: "aprovada_com_ajuste", rateio: "por_viagem" });

    expect((await comSessao(c.u.id, () => registrarNegociacao(c.viagemId, MOTIVO))).ok).toBe(true);
    const ed = await comSessao(c.u.id, () => salvarCotacao(passeio, { moeda: "BRL", valor: "400,00", fornecedorId: forn }, cotPasseio));
    expect(ed.ok).toBe(true);
    const r = await negociar(c.u.id, c.viagemId);
    expect(r).toMatchObject({ ok: true, numero: 3 });
    const [, , v3] = await versoesDa(c.viagemId);
    expect(v3.rateio).toBe("por_viagem");
    const s3 = v3.snapshot as Snapshot;
    const h3 = s3.itens.find((i) => i.id === hotel)!;
    expect(h3.precificada).toMatchObject({ id: cotHotel, valorBrl: "280000", ajustadoPeloDiretor: true });
    expect(h3.escolhida).toMatchObject({ id: cotHotel, valorBrl: "280000", ajustadoPeloDiretor: true });
    const p3 = s3.itens.find((i) => i.id === passeio)!;
    expect(p3.precificada).toMatchObject({ id: cotPasseio, valorBrl: "40000" });
    expect(p3.precificada.ajustadoPeloDiretor).toBeUndefined();
    // a cotação do hotel no banco continua a de antes do ajuste
    expect((await db.select().from(cotacoes).where(eq(cotacoes.id, cotHotel)))[0].valorBrl).toBe(310600n);
    expect((v3.resultado as ResultadoVersao).custo).toBe((custoLiquido({ id: "", tipo: "Hotelaria", nome: "", diarias: 3, valorFornecedor: 280000n, comissaoPct: "4.000", descontoAVistaPct: null }) + 40000n).toString());
  });

  it("herança: hotel negociado (valor mudou) entra com a cotação viva, sem a marca", async () => {
    const c = await cenario();
    const forn = await fornecedorPadrao(c.u.id);
    const hotel = await item(c.u.id, c.viagemId, { tipo: "Hotelaria", servico: "Palazzo Barocci", cidade: "Roma", diarias: 3 });
    const cotHotel = await cotacao(c.u.id, hotel, { valor: "3.106,00", comissao: "4", descontoAVista: "4" });
    await cotacao(c.u.id, await item(c.u.id, c.viagemId, { servico: "Coliseu", cidade: "Roma" }), { valor: "500,00" });
    const id1 = await enviar(c.u.id, c.viagemId);
    const [v1] = await versoesDa(c.viagemId);
    await comSessao(c.d.id, () => aprovarComAjuste(id1, { preco: formatarReais(v1.preco), forma: CREDITO6, itens: [{ itemId: hotel, valorFornecedor: "2.800,00" }] }));
    expect((await comSessao(c.u.id, () => registrarNegociacao(c.viagemId, MOTIVO))).ok).toBe(true);
    await comSessao(c.u.id, () => salvarCotacao(hotel, { moeda: "BRL", valor: "2.900,00", comissao: "4", descontoAVista: "4", fornecedorId: forn }, cotHotel));
    expect(await negociar(c.u.id, c.viagemId)).toMatchObject({ ok: true, numero: 3 });
    const [, , v3] = await versoesDa(c.viagemId);
    const h3 = (v3.snapshot as Snapshot).itens.find((i) => i.id === hotel)!;
    expect(h3.precificada).toMatchObject({ id: cotHotel, valorBrl: "290000" });
    expect(h3.precificada.ajustadoPeloDiretor).toBeUndefined();
  });
});

describe("decisão do Diretor", () => {
  beforeEach(limparBanco);

  it("só o Diretor decide e vê os pedidos", async () => {
    const { u, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const id = await enviar(u.id, viagemId);
    for (const perfil of ["consultor", "operacional", "fin_operacional", "fin_estrategico"] as const) {
      const x = await criarUsuarioTeste(perfil);
      expect(await comSessao(x.id, () => aprovar(id))).toEqual(SEM_PERMISSAO);
      expect(await comSessao(x.id, () => devolver(id, "motivo"))).toEqual(SEM_PERMISSAO);
      expect(await comSessao(x.id, () => aprovarComAjuste(id, { preco: "1.000,00", forma: CREDITO6 }))).toEqual(SEM_PERMISSAO);
      await expect(comSessao(x.id, () => listarPedidosAprovacao())).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(x.id, () => obterPedido(id))).rejects.toBeInstanceOf(ErroAcesso);
    }
    expect((await versoesDa(viagemId))[0].status).toBe("aguardando");
  });

  it("aprovar libera a proposta, só com dados para o cliente", async () => {
    const { u, d, viagemId } = await cenario();
    const { aereo } = await cotado(u.id, viagemId);
    // 6 itens do terrestre → taxa de roteiro automática
    for (let i = 0; i < 4; i++) await cotacao(u.id, await item(u.id, viagemId, { servico: `Passeio ${i}` }), { valor: "100,00" });
    const id = await enviar(u.id, viagemId);
    expect(await comSessao(u.id, () => obterProposta(viagemId))).toEqual({
      ok: false,
      erro: "Proposta disponível só depois da aprovação do Diretor",
    });

    expect(await comSessao(d.id, () => aprovar(id))).toEqual({ ok: true });
    const [v] = await versoesDa(viagemId);
    expect(v).toMatchObject({ status: "aprovada", decididoPor: d.id });
    expect(v.decididoEm).toBeInstanceOf(Date);
    expect(await viagem(viagemId)).toMatchObject({ status: "aprovado", versaoAprovadaId: id });
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, id)).orderBy(asc(auditoria.id));
    expect(aud.map((x) => x.acao)).toEqual(["criar", "alterar"]);
    expect(aud[1]).toMatchObject({ usuarioId: d.id, antes: { status: "aguardando" }, depois: { status: "aprovada" } });

    const p = await comSessao(u.id, () => obterProposta(viagemId));
    if (!p.ok) throw new Error(p.erro);
    const total = v.preco + 19n * 15000n;
    expect(p.proposta).toMatchObject({
      codigo: "ECL-0001-01",
      cliente: "Família Souza",
      destino: "Itália",
      inicio: "2027-08-14",
      fim: "2027-09-01",
      dias: 19,
      noites: 18,
      total,
      porPessoa: (total + 1n) / 2n,
      forma: "Cartão em 6x",
      validade: "Orçamento sem caráter de reserva; os valores podem variar conforme as datas. Não inclui aéreo.",
    });
    expect(p.proposta.passageiros.sort()).toEqual(["Júlia Souza", "Marcos Souza"]);
    expect(p.proposta.itens.map((i) => i.servico)).toEqual([
      "Palazzo Barocci",
      "Coliseu",
      "Passeio 0",
      "Passeio 1",
      "Passeio 2",
      "Passeio 3",
      "Taxa de roteiro",
    ]);
    expect(p.proposta.itens[0]).toEqual({
      tipo: "Hotelaria",
      cidade: "Roma",
      servico: "Palazzo Barocci",
      checkin: "2027-08-14",
      checkout: "2027-08-17",
      diarias: 3,
    });
    const s = json(p).toLowerCase();
    for (const proibida of ["comissao", "custo", "margem", "fornecedor", "valorbrl", "precificada", aereo, "gru-fco"]) {
      expect(s, proibida).not.toContain(proibida);
    }
  });

  it("aprovar com ajuste: versão 2 aprovada_com_ajuste, versão 1 devolvida; itens e cotações intactos", async () => {
    const { u, d, viagemId } = await cenario();
    const { passeio, hotel } = await cotado(u.id, viagemId);
    const id1 = await enviar(u.id, viagemId);
    const antesItens = await db.select().from(itensViagem).where(eq(itensViagem.viagemId, viagemId));
    const antesCots = await db.select().from(cotacoes);

    expect(
      await comSessao(d.id, () =>
        aprovarComAjuste(id1, { preco: "6.000,00", forma: CREDITO6, itens: [{ itemId: "00000000-0000-0000-0000-000000000000", valorFornecedor: "1,00" }] }),
      ),
    ).toEqual({ ok: false, erro: "Item não encontrado" });

    const r = await comSessao(d.id, () =>
      aprovarComAjuste(id1, {
        preco: "6.000,00",
        forma: { tipo: "pix", parcelas: 1 },
        itens: [{ itemId: passeio, valorFornecedor: "400,00", comissaoPct: "10" }],
        rateio: "por_viagem",
      }),
    );
    expect(r).toMatchObject({ ok: true, numero: 2 });
    const [v1, v2] = await versoesDa(viagemId);
    expect(v1).toMatchObject({ status: "devolvida", comentario: "Substituída por ajuste do Diretor", decididoPor: d.id });
    expect(v2).toMatchObject({
      status: "aprovada_com_ajuste",
      alteracao: "Ajuste do Diretor",
      preco: 600000n,
      forma: { tipo: "pix", parcelas: 1 },
      rateio: "por_viagem",
      regrasVersaoId: v1.regrasVersaoId,
      dias: 19,
      decididoPor: d.id,
    });
    const snap = v2.snapshot as Snapshot;
    const p2 = snap.itens.find((i) => i.id === passeio)!;
    expect(p2.ajuste).toBeUndefined();
    expect(p2.precificada).toMatchObject({ valorBrl: "40000", valorOriginal: "40000", comissaoPct: "10.000", ajustadoPeloDiretor: true });
    expect(p2.escolhida).toEqual(p2.precificada);
    expect(snap.itens.find((i) => i.id === hotel)!.cotacoes.some((c) => c.ajustadoPeloDiretor)).toBe(false);
    // custo: hotel 3.300,00 + passeio 400,00 × 0,9 = 360,00
    expect((v2.resultado as ResultadoVersao).custo).toBe((330000n + 36000n).toString());
    expect(await viagem(viagemId)).toMatchObject({ status: "aprovado", versaoAprovadaId: v2.id });
    expect(await db.select().from(itensViagem).where(eq(itensViagem.viagemId, viagemId))).toEqual(antesItens);
    expect(await db.select().from(cotacoes)).toEqual(antesCots);
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, v2.id));
    expect(aud.map((x) => [x.acao, x.usuarioId])).toEqual([["criar", d.id]]);
    expect(await comSessao(d.id, () => aprovar(id1))).toEqual(DECIDIDO);
    expect(await comSessao(d.id, () => aprovar(v2.id))).toEqual(DECIDIDO);
  });

  it("ajuste do Diretor reescolhe o pior custo: preço e margem extra seguem o novo pior", async () => {
    const { u, d, viagemId } = await cenario();
    const passeio = await item(u.id, viagemId, { servico: "Coliseu" });
    const a = await cotacao(u.id, passeio, { valor: "1.000,00" }); // custo 1.000,00 (pior no envio)
    const b = await cotacao(u.id, passeio, { valor: "1.100,00", comissao: "20" }); // custo 880,00
    expect((await comSessao(u.id, () => escolherCotacao(b))).ok).toBe(true);
    const vig = await comSessao(u.id, () => regrasVigentes());
    const id1 = await enviar(u.id, viagemId);
    const [v1] = await versoesDa(viagemId);
    expect((v1.snapshot as Snapshot).itens[0].precificada.id).toBe(a);
    expect((v1.snapshot as Snapshot).itens[0].cotacoes.map((c) => c.id)).toEqual([a, b]);
    expect((v1.resultado as ResultadoVersao).margemExtra).toBe((100000n - 88000n).toString());

    // cotação que não é do item → recusa
    const alheia = "00000000-0000-4000-8000-000000000001";
    expect(await comSessao(d.id, () => aprovarComAjuste(id1, { preco: "2.000,00", forma: CREDITO6, itens: [{ itemId: passeio, cotacaoId: alheia, comissaoPct: "0" }] }))).toEqual({
      ok: false,
      erro: "Cotação não encontrada",
    });
    // comissão 0 só em b: b (1.100,00) passa a ser o pior custo; a não muda
    const r = await comSessao(d.id, () => aprovarComAjuste(id1, { preco: "2.000,00", forma: CREDITO6, itens: [{ itemId: passeio, cotacaoId: b, comissaoPct: "0" }] }));
    expect(r.ok).toBe(true);
    const [, v2] = await versoesDa(viagemId);
    const it2 = (v2.snapshot as Snapshot).itens[0];
    expect(it2.precificada).toMatchObject({ id: b, comissaoPct: "0.000", ajustadoPeloDiretor: true });
    expect(it2.cotacoes.find((c) => c.id === a)).toMatchObject({ valorBrl: "100000", comissaoPct: "0.000" });
    expect(it2.cotacoes.find((c) => c.id === a)!.ajustadoPeloDiretor).toBeUndefined();
    expect(it2.precificada.id).toBe(b);
    expect(it2.escolhida.id).toBe(b);
    const res = v2.resultado as ResultadoVersao;
    expect(res.custo).toBe("110000");
    expect(res.margemExtra).toBe("0");
    expect(res.precoCalculado).toBe(precoDoPacote(110000n, CREDITO6, vig.valores).toString());
  });

  it("ajuste padrão vale só para a cotação precificada: a escolhida fica e a margem extra segue", async () => {
    const { u, d, viagemId } = await cenario();
    const { hotel, barata, cara } = await cotado(u.id, viagemId);
    const id1 = await enviar(u.id, viagemId);
    // hotel: precificada = cara (3.300,00), escolhida = barata (3.106,00 com 4%)
    const r = await comSessao(d.id, () => aprovarComAjuste(id1, { preco: "6.000,00", forma: CREDITO6, itens: [{ itemId: hotel, valorFornecedor: "3.200,00" }] }));
    expect(r.ok).toBe(true);
    const [v1, v2] = await versoesDa(viagemId);
    const h1 = (v1.snapshot as Snapshot).itens.find((i) => i.id === hotel)!;
    const h2 = (v2.snapshot as Snapshot).itens.find((i) => i.id === hotel)!;
    expect(h2.precificada).toMatchObject({ id: cara, valorBrl: "320000", ajustadoPeloDiretor: true });
    expect(h2.escolhida).toEqual(h1.escolhida);
    expect(h2.escolhida.id).toBe(barata);
    const res = v2.resultado as ResultadoVersao;
    const escolhidas = BigInt((v1.resultado as ResultadoVersao).custoEscolhidas);
    expect(res.custoEscolhidas).toBe(escolhidas.toString());
    expect(res.custo).toBe((320000n + 50000n).toString());
    expect(res.margemExtra).toBe((320000n + 50000n - escolhidas).toString());
  });

  it("guarda na versão os valores para o cliente (taxa de serviço, preço ao cliente, por pessoa, passageiros)", async () => {
    const { u, d, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const id1 = await enviar(u.id, viagemId);
    const [v1] = await versoesDa(viagemId);
    const taxa = 19n * 15000n;
    expect(v1.resultado).toMatchObject({
      taxaServico: taxa.toString(),
      precoCliente: (v1.preco + taxa).toString(),
      porPessoa: ((v1.preco + taxa + 1n) / 2n).toString(),
      numeroPassageiros: 2,
    });
    expect((await comSessao(d.id, () => aprovarComAjuste(id1, { preco: "7.000,01", forma: CREDITO6 }))).ok).toBe(true);
    const [, v2] = await versoesDa(viagemId);
    expect(v2.resultado).toMatchObject({ taxaServico: taxa.toString(), precoCliente: (700001n + taxa).toString(), porPessoa: ((700001n + taxa + 1n) / 2n).toString(), numeroPassageiros: 2 });
    // a proposta lê da versão
    await db.update(versoesPrecificacao).set({ resultado: { ...(v2.resultado as ResultadoVersao), precoCliente: "123456", porPessoa: "61728", taxaServico: "1000" } }).where(eq(versoesPrecificacao.id, v2.id));
    const p = await comSessao(u.id, () => obterProposta(viagemId));
    if (!p.ok) throw new Error(p.erro);
    expect(p.proposta).toMatchObject({ total: 123456n, porPessoa: 61728n, taxaServico: 1000n });
  });

  it("devolver exige motivo; pedido já decidido não se decide de novo", async () => {
    const { u, d, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const id = await enviar(u.id, viagemId);
    expect(await comSessao(d.id, () => devolver(id, "   "))).toEqual({
      ok: false,
      erro: "Escreva o motivo da devolução",
      campos: { comentario: "Escreva o motivo da devolução" },
    });
    expect(await comSessao(d.id, () => devolver(id, "Margem baixa no hotel"))).toEqual({ ok: true });
    const [v] = await versoesDa(viagemId);
    expect(v).toMatchObject({ status: "devolvida", comentario: "Margem baixa no hotel", decididoPor: d.id });
    expect(await viagem(viagemId)).toMatchObject({ status: "devolvido", versaoAprovadaId: null });
    expect(await comSessao(d.id, () => aprovar(id))).toEqual(DECIDIDO);
    expect(await comSessao(d.id, () => devolver(id, "outro"))).toEqual(DECIDIDO);
    expect(await comSessao(d.id, () => aprovarComAjuste(id, { preco: "1.000,00", forma: CREDITO6 }))).toEqual(DECIDIDO);
    expect(await comSessao(d.id, () => aprovar("00000000-0000-0000-0000-000000000000"))).toEqual({ ok: false, erro: "Pedido não encontrado" });
    expect(await comSessao(d.id, () => aprovar("x"))).toEqual({ ok: false, erro: "Pedido não encontrado" });
    // devolvido: pode reenviar
    const r = await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "Hotel trocado" }));
    expect(r).toMatchObject({ ok: true, numero: 2 });
  });

  it("Review Focus 1: editar depois da aprovação volta a Em edição e a proposta segue na versão aprovada", async () => {
    const { u, d, viagemId, pessoas } = await cenario();
    const { passeio } = await cotado(u.id, viagemId);
    const id1 = await enviar(u.id, viagemId);
    await comSessao(d.id, () => aprovar(id1));
    const antes = await comSessao(u.id, () => obterProposta(viagemId));

    await item(u.id, viagemId, { servico: "Coliseu noturno" }, passeio);
    const f = (await comSessao(u.id, () => obterPrecificacao(viagemId)))!;
    expect(
      (await comSessao(u.id, () => alterarOrcamento(viagemId, { destino: "Itália e Suíça", inicio: "2027-08-14", fim: "2027-09-03", passageiros: [pessoas[0]] }, f.atualizadoEm))).ok,
    ).toBe(true);
    expect(await viagem(viagemId)).toMatchObject({ status: "em_edicao", versaoAprovadaId: id1 });
    if (!antes.ok) throw new Error(antes.erro);
    expect(antes.proposta.desatualizada).toBe(false);
    const desatualizada = { ok: true, proposta: { ...antes.proposta, desatualizada: true } };
    expect(await comSessao(u.id, () => obterProposta(viagemId))).toEqual(desatualizada);

    const r = await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "Passeio noturno" }));
    expect(r).toMatchObject({ ok: true, numero: 2 });
    const [, v2] = await versoesDa(viagemId);
    expect(v2).toMatchObject({ status: "aguardando", dias: 21 });
    expect((v2.snapshot as Snapshot).itens.find((i) => i.id === passeio)!.servico).toBe("Coliseu noturno");
    expect(await viagem(viagemId)).toMatchObject({ status: "aguardando_aprovacao", versaoAprovadaId: id1 });
    const ainda = await comSessao(u.id, () => obterProposta(viagemId));
    expect(ainda).toEqual(desatualizada);
    if (!ainda.ok) throw new Error(ainda.erro);
    expect(ainda.proposta.itens.map((i) => i.servico)).toContain("Coliseu");
    expect(ainda.proposta.destino).toBe("Itália");
  });

  it("a versão guarda as regras: mudar os Parâmetros depois não altera resultado, pedido nem proposta", async () => {
    const { u, d, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const vig = await comSessao(u.id, () => regrasVigentes());
    const id = await enviar(u.id, viagemId);
    const [v] = await versoesDa(viagemId);
    const pedido = (await comSessao(d.id, () => obterPedido(id)))!;

    expect((await comSessao(d.id, () => salvarRegras({ ...vig.valores, custoFixoMensal: "9999999", taxaServicoPorDia: "99900", margemReferenciaPct: "25.000" }))).ok).toBe(true);
    const [depois] = await versoesDa(viagemId);
    expect(depois.resultado).toEqual(v.resultado);
    expect(depois.regrasVersaoId).toBe(vig.versaoId);
    expect(await comSessao(d.id, () => obterPedido(id))).toEqual(pedido);
    expect(pedido.referenciaPct).toBe("19.000");
    const m = (r: "por_dia" | "por_faturamento" | "por_viagem") => margemDaAprovacao(v.preco, 380000n, CREDITO6, 19, r, vig.valores);
    expect(pedido.margens.por_dia).toEqual(m("por_dia"));
    expect(pedido.margens.por_faturamento).toEqual(m("por_faturamento"));
    expect(pedido.margens.por_viagem).toEqual(m("por_viagem"));

    await comSessao(d.id, () => aprovar(id));
    const p = await comSessao(u.id, () => obterProposta(viagemId));
    if (!p.ok) throw new Error(p.erro);
    expect(p.proposta.total).toBe(v.preco + 19n * 15000n);
  });
});

describe("envio com margem final negativa (revisão 14/12/2026)", () => {
  beforeEach(limparBanco);

  it("com confirmaMargemNegativa false: volta pedindo confirmação e nada é gravado; com true, vai ao Diretor", async () => {
    const { u, d, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const vig = await comSessao(u.id, () => regrasVigentes());
    expect((await comSessao(d.id, () => salvarRegras({ ...vig.valores, custoFixoMensal: "9999999" }))).ok).toBe(true);
    const r = await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", confirmaMargemNegativa: false }));
    expect(r).toEqual({ ok: false, erro: MSG_MARGEM_NEGATIVA, campos: { margemNegativa: MSG_MARGEM_NEGATIVA } });
    expect(await versoesDa(viagemId)).toHaveLength(0);
    expect((await viagem(viagemId)).status).toBe("em_edicao");
    const ok = await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", confirmaMargemNegativa: true }));
    expect(ok).toMatchObject({ ok: true, numero: 1 });
    const [v] = await versoesDa(viagemId);
    expect(BigInt((v.resultado as { final: string }).final) < 0n).toBe(true);
    expect((await viagem(viagemId)).status).toBe("aguardando_aprovacao");
  });

  it("margem positiva: confirmaMargemNegativa false não atrapalha", async () => {
    const { u, d, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const vig = await comSessao(u.id, () => regrasVigentes());
    expect((await comSessao(d.id, () => salvarRegras({ ...vig.valores, custoFixoMensal: "0" }))).ok).toBe(true);
    expect(await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "", confirmaMargemNegativa: false }))).toMatchObject({ ok: true });
  });
});

describe("pedidos e versões", () => {
  beforeEach(limparBanco);

  it("listarPedidosAprovacao: aguardando mais antigo primeiro e decididos nos últimos 30 dias", async () => {
    const { u, d, clienteId, pessoas, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const outra = await comSessao(u.id, () =>
      criarOrcamento({ clienteId, destino: "Portugal", inicio: "2027-05-01", fim: "2027-05-10", passageiros: pessoas }),
    );
    if (!outra.ok) throw new Error(outra.erro);
    await cotado(u.id, outra.id);
    const terceira = await comSessao(u.id, () =>
      criarOrcamento({ clienteId, destino: "Grécia", inicio: "2027-06-01", fim: "2027-06-10", passageiros: pessoas }),
    );
    if (!terceira.ok) throw new Error(terceira.erro);
    await cotado(u.id, terceira.id);

    const a = await enviar(u.id, viagemId);
    const b = await enviar(u.id, outra.id);
    const c = await enviar(u.id, terceira.id);
    await comSessao(d.id, () => devolver(c, "Rever"));
    // decisão antiga sai da lista
    const antiga = await enviar(u.id, terceira.id);
    await comSessao(d.id, () => aprovar(antiga));
    await db.update(versoesPrecificacao).set({ decididoEm: new Date(Date.now() - 31 * 86_400_000) }).where(eq(versoesPrecificacao.id, antiga));

    const l = await comSessao(d.id, () => listarPedidosAprovacao());
    expect(l.aguardando.map((x) => x.versaoId)).toEqual([a, b]);
    expect(l.aguardando[0]).toMatchObject({ codigo: "ECL-0001-01", cliente: "Família Souza", destino: "Itália", numero: 1, forma: "Cartão em 6x", enviadoPor: "Teste consultor" });
    expect(typeof l.aguardando[0].margemFinalPct).toBe("string");
    expect(l.decididos.map((x) => [x.versaoId, x.status, x.comentario, x.decididoPor])).toEqual([[c, "devolvida", "Rever", "Teste diretor"]]);
  });

  it("obterPedido: snapshot, margens nos três rateios e referência; id inexistente → null", async () => {
    const { u, d, viagemId } = await cenario();
    const { hotel } = await cotado(u.id, viagemId);
    const id = await enviar(u.id, viagemId);
    const p = (await comSessao(d.id, () => obterPedido(id)))!;
    expect(p).toMatchObject({ versaoId: id, viagemId, codigo: "ECL-0001-01", numero: 1, status: "aguardando", rateio: "por_dia", forma: CREDITO6, formaRotulo: "Cartão em 6x", custo: 380000n });
    expect(p.snapshot.itens.find((i) => i.id === hotel)!.precificada.valorBrl).toBe("330000");
    expect(Object.keys(p.margens).sort()).toEqual(["por_dia", "por_faturamento", "por_viagem"]);
    expect(await comSessao(d.id, () => obterPedido("00000000-0000-0000-0000-000000000000"))).toBeNull();
    expect(await comSessao(d.id, () => obterPedido("x"))).toBeNull();
  });

  it("obterPrecificacao lista as versões; preço só para a camada estratégica", async () => {
    const { u, d, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const id1 = await enviar(u.id, viagemId);
    await comSessao(d.id, () => devolver(id1, "Rever hotel"));
    await enviar(u.id, viagemId, { alteracao: "Hotel revisto" });

    const doConsultor = (await comSessao(u.id, () => obterPrecificacao(viagemId)))!;
    expect(doConsultor.versoes.map((x) => [x.numero, x.status, x.alteracao, x.comentario])).toEqual([
      [2, "aguardando", "Hotel revisto", null],
      [1, "devolvida", "Primeira versão", "Rever hotel"],
    ]);
    expect(doConsultor.versoes[1]).toMatchObject({ enviadoPor: "Teste consultor", decididoPor: "Teste diretor" });
    expect(doConsultor.versoes.every((x) => !("preco" in x))).toBe(true);
    const { referencia, ...semReferencia } = doConsultor;
    // aguardando_aprovacao: os números vêm da versão enviada (C10), não do cálculo na forma de referência
    expect(referencia).toMatchObject({ forma: "Cartão em 6x", origem: "versao", numeroVersao: 2, opcoes: [] });
    const s = json(semReferencia);
    expect(s).not.toContain('"preco');
    expect(s).not.toContain('"custo');
    expect(s).not.toContain('"margem');

    const doDiretor = (await comSessao(d.id, () => obterPrecificacao(viagemId)))!;
    expect(typeof doDiretor.versoes[0].preco).toBe("bigint");
  });

  it("obterPrecificacao: parâmetros que não permitem calcular → erro na camada estratégica, sem derrubar a ficha", async () => {
    const { u, d, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const vig = await comSessao(d.id, () => regrasVigentes());
    expect((await comSessao(d.id, () => salvarRegras({ ...vig.valores, margemAlvoPct: "93.000" }))).ok).toBe(true);
    const f = (await comSessao(d.id, () => obterPrecificacao(viagemId)))!;
    expect(f.estrategico).toEqual({ erro: "Não foi possível calcular" });
    expect(f.itens).toHaveLength(2);
    // e o envio sem preço informado também não calcula
    expect(await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "" }))).toEqual({
      ok: false,
      erro: "Não foi possível calcular o preço com os Parâmetros vigentes",
    });
  });
});

describe("proposta da viagem vendida (revisão 11/12/2026)", () => {
  beforeEach(limparBanco);

  it("vendida sem negociação: proposta em dia; com negociação aberta: desatualizada", async () => {
    const x = await vendida();
    expect(await comSessao(x.u.id, () => obterProposta(x.viagemId))).toMatchObject({ ok: true, proposta: { desatualizada: false } });
    expect((await comSessao(x.u.id, () => registrarNegociacao(x.viagemId, "Cliente pediu para incluir um passeio"))).ok).toBe(true);
    expect(await comSessao(x.u.id, () => obterProposta(x.viagemId))).toMatchObject({ ok: true, proposta: { desatualizada: true } });
  }, 60_000);
});

describe("integridade da versão aprovada e proposta desatualizada", () => {
  beforeEach(limparBanco);

  it("o banco recusa versão aprovada de outra viagem ou versão não aprovada", async () => {
    const { u, d, clienteId, pessoas, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    const outra = await comSessao(u.id, () => criarOrcamento({ clienteId, destino: "Portugal", inicio: "2027-05-01", fim: "2027-05-10", passageiros: pessoas }));
    if (!outra.ok) throw new Error(outra.erro);
    await cotado(u.id, outra.id);
    const daOutra = await enviar(u.id, outra.id);
    await comSessao(d.id, () => aprovar(daOutra));
    const aguardando = await enviar(u.id, viagemId);

    const apontar = (versaoId: string) => db.update(viagens).set({ versaoAprovadaId: versaoId }).where(eq(viagens.id, viagemId));
    await expect(apontar(daOutra)).rejects.toThrow(); // FK composta (viagem_id, id)
    await expect(apontar(aguardando)).rejects.toThrow(); // gatilho: só aprovada / aprovada_com_ajuste
    expect((await viagem(viagemId)).versaoAprovadaId).toBeNull();
    await comSessao(d.id, () => aprovar(aguardando));
    expect((await viagem(viagemId)).versaoAprovadaId).toBe(aguardando);
  });

  it("proposta desatualizada enquanto o orçamento não volta a ser aprovado; data da aprovação", async () => {
    const { u, d, viagemId } = await cenario();
    const { passeio } = await cotado(u.id, viagemId);
    const id1 = await enviar(u.id, viagemId);
    await comSessao(d.id, () => aprovar(id1));
    const [v1] = await versoesDa(viagemId);
    const p1 = await comSessao(u.id, () => obterProposta(viagemId));
    expect(p1).toMatchObject({ ok: true, proposta: { desatualizada: false, numeroVersao: 1, aprovadaEm: v1.decididoEm } });

    await item(u.id, viagemId, { servico: "Coliseu noturno" }, passeio);
    expect(await comSessao(u.id, () => obterProposta(viagemId))).toMatchObject({ ok: true, proposta: { desatualizada: true, numeroVersao: 1 } });
    const id2 = await enviar(u.id, viagemId, { alteracao: "Passeio noturno" });
    expect(await comSessao(u.id, () => obterProposta(viagemId))).toMatchObject({ ok: true, proposta: { desatualizada: true, numeroVersao: 1 } });
    await comSessao(d.id, () => aprovar(id2));
    expect(await comSessao(u.id, () => obterProposta(viagemId))).toMatchObject({ ok: true, proposta: { desatualizada: false, numeroVersao: 2 } });
  });

  it("envio que falha não altera a taxa de roteiro nem o status (viagem aprovada)", async () => {
    const { u, d, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    for (let i = 0; i < 4; i++) await cotacao(u.id, await item(u.id, viagemId, { servico: `Passeio ${i}` }), { valor: "100,00" });
    const id1 = await enviar(u.id, viagemId);
    await comSessao(d.id, () => aprovar(id1));
    const antesV = await viagem(viagemId);
    expect(antesV.status).toBe("aprovado");
    const [taxaItem] = await db.select().from(itensViagem).where(and(eq(itensViagem.viagemId, viagemId), eq(itensViagem.automatico, true)));
    const taxaCots = () => db.select().from(cotacoes).where(eq(cotacoes.itemId, taxaItem.id));
    const antesTaxa = await taxaCots();
    const antesAud = await db.select().from(auditoria);

    const vig = await comSessao(d.id, () => regrasVigentes());
    const novas = { ...vig.valores, taxaRoteiro: { ...vig.valores.taxaRoteiro, valor: "77700" } };
    expect((await comSessao(d.id, () => salvarRegras({ ...novas, margemAlvoPct: "93.000" }))).ok).toBe(true);
    const audRegras = await db.select().from(auditoria);
    // envio sem preço não calcula → recusa, nada muda
    expect(await comSessao(u.id, () => enviarParaAprovacao(viagemId, { forma: CREDITO6, alteracao: "Taxa" }))).toEqual({
      ok: false,
      erro: "Não foi possível calcular o preço com os Parâmetros vigentes",
    });
    expect(await taxaCots()).toEqual(antesTaxa);
    expect(await viagem(viagemId)).toEqual(antesV);
    expect(await db.select().from(auditoria)).toHaveLength(audRegras.length);
    expect(audRegras.length).toBeGreaterThan(antesAud.length);
    expect(await versoesDa(viagemId)).toHaveLength(1);

    // com Parâmetros que calculam, o envio sincroniza
    expect((await comSessao(d.id, () => salvarRegras(novas))).ok).toBe(true);
    await enviar(u.id, viagemId, { alteracao: "Taxa nova" });
    expect((await taxaCots())[0].valorBrl).toBe(77700n);
  });

  it("envio sincroniza a taxa de roteiro com os Parâmetros vigentes antes do snapshot", async () => {
    const { u, d, viagemId } = await cenario();
    await cotado(u.id, viagemId);
    for (let i = 0; i < 4; i++) await cotacao(u.id, await item(u.id, viagemId, { servico: `Passeio ${i}` }), { valor: "100,00" });
    const vig = await comSessao(d.id, () => regrasVigentes());
    expect((await comSessao(d.id, () => salvarRegras({ ...vig.valores, taxaRoteiro: { ...vig.valores.taxaRoteiro, valor: "77700" } }))).ok).toBe(true);
    // sem editar nada, envia
    await enviar(u.id, viagemId);
    const [v] = await versoesDa(viagemId);
    const taxa = (v.snapshot as Snapshot).itens.find((i) => i.tipo === "Taxa")!;
    expect(taxa.precificada).toMatchObject({ valorBrl: "77700", valorOriginal: "77700" });
    const [cot] = await db.select().from(cotacoes).where(eq(cotacoes.id, taxa.precificada.id));
    expect(cot.valorBrl).toBe(77700n);
  });
});


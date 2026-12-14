// Aplicação da V2 à venda (etapa 4, spec §6.5): venda, parcelas, passageiros e resumo (Task 12).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { MSG_SEM_FORNECEDOR, type ResultadoVersao, type Snapshot } from "@/domain/aprovacoes";
import { converter } from "@/domain/cambio";
import { hojeEmCuiaba } from "@/domain/clientes";
import { arredondar } from "@/domain/decimal";
import { formatarReais } from "@/domain/dinheiro";
import type { FormaPagamento } from "@/domain/precificacao";
import { contaNoTipo, mensagemDaRecusa, type Recusa, type ResumoAplicacao } from "@/domain/negociacao";
import { somarDias, somarMeses, vencimentoPadraoFornecedor, type LinhaPonte, type MargemReal } from "@/domain/venda";
import { db } from "@/server/db/client";
import {
  anexos,
  auditoria,
  comissoes,
  contasPagar,
  cotacoes,
  extratoTransacoes,
  faturasCartao,
  negociacoes,
  pagamentosFornecedor,
  parcelasReceber,
  pessoas,
  vendas,
  versoesPrecificacao,
  viagemPassageiros,
  viagens,
} from "@/server/db/schema";
import { aprovar, enviarParaAprovacao } from "@/server/actions/aprovacoes";
import { salvarCliente } from "@/server/actions/clientes";
import { confirmarPar, importarExtrato } from "@/server/actions/conciliacao";
import { baixarLinha } from "@/server/actions/financeiro";
import {
  atualizarPrevisto,
  baixarPagamento,
  baixarParcela,
  definirComissaoTipo,
  definirFormaFornecedor,
  registrarComissao,
} from "@/server/actions/financeiro-viagem";
import { excluirFornecedor } from "@/server/actions/fornecedores";
import { registrarReembolso } from "@/server/actions/reembolsos";
import { salvarRegras } from "@/server/actions/regras";
import { registrarNegociacao } from "@/server/actions/vendas";
import { escolherCotacao, removerItem, salvarCotacao, salvarItem } from "@/server/actions/viagens";
import { listarLancamentos } from "@/server/queries/financeiro";
import { margensVendidas, obterViagemVendida } from "@/server/queries/vendas";
import { obterCliente } from "@/server/queries/clientes";
import { regrasVigentes } from "@/server/queries/regras";
import { roteiroDaViagem } from "@/server/queries/operacao";
import { obterProposta } from "@/server/queries/viagens";
import { travarViagem } from "@/server/trava-viagem";
import { aplicarVersaoNaVendaNa, lerEstadoDaVendaNa } from "@/server/vendas/aplicar-versao";
import { comSessao, limparBanco } from "../helpers/db";
import { negociada } from "../helpers/negociacao";
import { cartaoCorporativo, contaBancaria, fornecedor, souza, vendida, type Fixture } from "../helpers/venda";

const BOLETO2: FormaPagamento = { tipo: "boleto", parcelas: 2 };

const json = (x: unknown) => JSON.stringify(x, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
const soma = (xs: bigint[]) => xs.reduce((a, x) => a + x, 0n);
const nada = async () => {};

const lerParcelas = (vendaId: string) => db.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, vendaId)).orderBy(asc(parcelasReceber.numero));
const lerVenda = async (id: string) => (await db.select().from(vendas).where(eq(vendas.id, id)))[0];
const lerVersao = async (id: string) => (await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, id)))[0];
const lerViagem = async (id: string) => (await db.select().from(viagens).where(eq(viagens.id, id)))[0];
const lerNegociacao = async (viagemId: string) => (await db.select().from(negociacoes).where(eq(negociacoes.viagemId, viagemId)))[0];
const passageirosDa = async (viagemId: string) =>
  (await db.select().from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, viagemId))).map((p) => p.pessoaId).sort();

/** Aplica a versão na transação, com a viagem travada (como farão o envio e a aprovação). */
function aplicar(f: Fixture, versaoId: string) {
  return comSessao(f.d.id, () =>
    db.transaction(async (tx) => {
      const v = await travarViagem(tx, f.viagemId);
      if (!v) throw new Error("Viagem não encontrada");
      return aplicarVersaoNaVendaNa(tx, f.d.id, versaoId);
    }),
  );
}

/** Recebe a parcela pela action do financeiro, pelo valor cheio. */
async function receber(f: Fixture, parcelaId: string, contaBancariaId: string) {
  const [p] = await db.select().from(parcelasReceber).where(eq(parcelasReceber.id, parcelaId));
  expect(
    await comSessao(f.fin.id, () => baixarParcela(p.id, { contaBancariaId, recebidaEm: hojeEmCuiaba(), valorRecebido: formatarReais(p.valor) })),
  ).toEqual({ ok: true });
}

/** Todas as linhas que a aplicação pode tocar, inteiras (a recusa não muda nenhuma). */
async function tudo(f: Fixture, versaoId: string) {
  const contas = await db.select().from(contasPagar).where(eq(contasPagar.viagemId, f.viagemId)).orderBy(asc(contasPagar.id));
  return json({
    venda: await lerVenda(f.vendaId),
    viagem: await lerViagem(f.viagemId),
    versao: await lerVersao(versaoId),
    negociacao: await lerNegociacao(f.viagemId),
    parcelas: await lerParcelas(f.vendaId),
    contas,
    pagamentos: await db.select().from(pagamentosFornecedor).where(inArray(pagamentosFornecedor.contaId, contas.map((c) => c.id))).orderBy(asc(pagamentosFornecedor.id)),
    comissoes: await db.select().from(comissoes).where(eq(comissoes.viagemId, f.viagemId)).orderBy(asc(comissoes.id)),
    passageiros: await passageirosDa(f.viagemId),
  });
}

/** Σ das parcelas = total da venda = preço ao cliente; Σ taxa prevista das não canceladas = taxa da versão, salvo o excesso já recebido. */
async function conferirDinheiro(f: Fixture, versaoId: string) {
  const res = (await lerVersao(versaoId)).resultado as ResultadoVersao;
  const ps = await lerParcelas(f.vendaId);
  expect(soma(ps.map((p) => p.valor))).toBe((await lerVenda(f.vendaId)).total);
  expect((await lerVenda(f.vendaId)).total).toBe(BigInt(res.precoCliente!));
  const recebidas = soma(ps.filter((p) => p.status === "recebida").map((p) => p.taxaPrevista));
  const taxa = BigInt(res.taxa);
  expect(soma(ps.filter((p) => p.status !== "cancelada").map((p) => p.taxaPrevista))).toBe(taxa > recebidas ? taxa : recebidas);
  return res;
}

describe("aplicar a V2 à venda: venda e parcelas", () => {
  beforeEach(limparBanco);

  it("desconto de R$ 500,00 com a parcela 1 recebida: a 1 não muda, a 2 fecha o total; venda, viagem, negociação e versão", async () => {
    const f = await vendida();
    const cb = await contaBancaria(f.fin.id);
    await receber(f, f.parcelas[0].id, cb);
    const vendaAntes = await lerVenda(f.vendaId);
    const viagemAntes = await lerViagem(f.viagemId);
    const antes = await lerParcelas(f.vendaId);
    const { versaoId } = await negociada(f, nada, { valorNegociado: formatarReais(vendaAntes.total - 50000n) });

    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);

    const res = await conferirDinheiro(f, versaoId);
    const novoTotal = vendaAntes.total - 50000n;
    expect(BigInt(res.precoCliente!)).toBe(novoTotal);
    const depois = await lerParcelas(f.vendaId);
    expect(depois).toHaveLength(2);
    expect(depois[0]).toEqual(antes[0]);
    expect(depois[1]).toMatchObject({ id: antes[1].id, valor: novoTotal - antes[0].valor, vencimento: antes[1].vencimento, status: "a_receber", totalParcelas: 2 });

    const venda = await lerVenda(f.vendaId);
    // A parcela 1 recebida: o primeiro vencimento passa à primeira em aberto (a regra de `completarVenda`).
    expect(vendaAntes.primeiroVencimento).toBe(antes[0].vencimento);
    expect(venda).toEqual({ ...vendaAntes, versaoId, total: novoTotal, primeiroVencimento: antes[1].vencimento });
    expect(venda.versaoInicialId).toBe(vendaAntes.versaoInicialId);
    expect((await lerViagem(f.viagemId)).versaoAprovadaId).toBe(versaoId);
    expect((await lerViagem(f.viagemId)).notaCliente).toBeNull();
    expect(viagemAntes.versaoAprovadaId).not.toBe(versaoId);
    expect(await lerNegociacao(f.viagemId)).toMatchObject({ situacao: "aplicada", versaoId, encerradaPor: f.d.id });
    expect((await lerNegociacao(f.viagemId)).encerradaEm).not.toBeNull();

    const ver = await lerVersao(versaoId);
    expect(ver.aplicadaPor).toBe(f.d.id);
    expect(ver.aplicadaEm).not.toBeNull();
    const aplicacao = ver.aplicacao as ResumoAplicacao;
    expect(aplicacao).toMatchObject({
      totalAntes: vendaAntes.total.toString(),
      totalDepois: novoTotal.toString(),
      parcelasAntes: [{ id: antes[1].id, numero: 2, valor: antes[1].valor.toString(), vencimento: antes[1].vencimento }],
      parcelasDepois: [{ id: antes[1].id, numero: 2, valor: (novoTotal - antes[0].valor).toString(), vencimento: antes[1].vencimento }],
      faturaEmitida: false,
      passageirosEntram: [],
      passageirosSaem: [],
    });
    expect(r).toEqual({ ok: true, resumo: aplicacao });

    // Auditoria na transação: venda e parcela alteradas, com antes e depois.
    const aud = await db.select().from(auditoria).where(and(eq(auditoria.registroId, antes[1].id), eq(auditoria.tabela, "parcelas_receber"), eq(auditoria.acao, "alterar")));
    expect(aud.at(-1)).toMatchObject({ antes: { valor: antes[1].valor.toString() }, depois: { valor: (novoTotal - antes[0].valor).toString() } });
    const audVenda = await db.select().from(auditoria).where(and(eq(auditoria.registroId, f.vendaId), eq(auditoria.acao, "alterar")));
    expect(audVenda.at(-1)).toMatchObject({
      antes: { versaoId: vendaAntes.versaoId, total: vendaAntes.total.toString(), primeiroVencimento: vendaAntes.primeiroVencimento },
      depois: { versaoId, total: novoTotal.toString(), primeiroVencimento: antes[1].vencimento },
    });
  });

  it("troca para boleto 4x com nada recebido: 1–2 alteradas no lugar, 3–4 criadas, total_parcelas 4", async () => {
    const f = await vendida();
    const antes = await lerParcelas(f.vendaId);
    const { versaoId } = await negociada(f, nada, { forma: { tipo: "boleto", parcelas: 4 } });
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    await conferirDinheiro(f, versaoId);
    const depois = await lerParcelas(f.vendaId);
    expect(depois.map((p) => p.numero)).toEqual([1, 2, 3, 4]);
    expect(depois.slice(0, 2).map((p) => p.id)).toEqual(antes.map((p) => p.id));
    expect(depois.every((p) => p.totalParcelas === 4 && p.status === "a_receber" && p.meio === "boleto")).toBe(true);
    // As criadas seguem mês a mês a partir da última reaproveitada (o vencimento da fixture é relativo a hoje).
    expect(depois.map((p) => p.vencimento)).toEqual([antes[0].vencimento, antes[1].vencimento, somarMeses(antes[1].vencimento, 1), somarMeses(antes[1].vencimento, 2)]);
    const venda = await lerVenda(f.vendaId);
    expect(venda).toMatchObject({ parcelas: 4, forma: { tipo: "boleto", parcelas: 4 }, primeiroVencimento: depois[0].vencimento });
    for (const p of depois.slice(2)) {
      const [a] = await db.select().from(auditoria).where(and(eq(auditoria.registroId, p.id), eq(auditoria.acao, "criar")));
      expect(a).toMatchObject({ tabela: "parcelas_receber", usuarioId: f.d.id });
    }
  });

  it("troca para boleto 1x: a parcela 2 é apagada (auditada) e a 1 fica com o total", async () => {
    const f = await vendida();
    const antes = await lerParcelas(f.vendaId);
    const { versaoId } = await negociada(f, nada, { forma: { tipo: "boleto", parcelas: 1 } });
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    await conferirDinheiro(f, versaoId);
    const depois = await lerParcelas(f.vendaId);
    expect(depois).toHaveLength(1);
    expect(depois[0]).toMatchObject({ id: antes[0].id, totalParcelas: 1, vencimento: antes[0].vencimento });
    const [a] = await db.select().from(auditoria).where(and(eq(auditoria.registroId, antes[1].id), eq(auditoria.acao, "excluir")));
    expect(a).toMatchObject({ tabela: "parcelas_receber", depois: null, antes: { numero: 2, valor: antes[1].valor.toString() } });
  });

  it("tudo recebido, mesmo total, forma com taxa maior: nenhuma parcela muda e o resumo mostra a taxa não cobrada", async () => {
    const f = await vendida();
    const cb = await contaBancaria(f.fin.id);
    for (const p of f.parcelas) await receber(f, p.id, cb);
    const antes = await lerParcelas(f.vendaId);
    const total = (await lerVenda(f.vendaId)).total;
    const { versaoId } = await negociada(f, nada, { forma: { tipo: "credito", parcelas: 6 }, valorNegociado: formatarReais(total) });
    const res = (await lerVersao(versaoId)).resultado as ResultadoVersao;
    const recebidas = soma(antes.map((p) => p.taxaPrevista));
    expect(BigInt(res.taxa)).toBeGreaterThan(recebidas);
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    expect(await lerParcelas(f.vendaId)).toEqual(antes);
    expect(soma((await lerParcelas(f.vendaId)).map((p) => p.taxaPrevista))).toBe(recebidas);
    const resumo = (r as { resumo: ResumoAplicacao }).resumo;
    expect(resumo.taxaNaoCobrada).toBe((BigInt(res.taxa) - recebidas).toString());
    expect(resumo.parcelasDepois).toEqual([]);
    expect(((await lerVersao(versaoId)).aplicacao as ResumoAplicacao).taxaNaoCobrada).toBe(resumo.taxaNaoCobrada);
    expect(await lerVenda(f.vendaId)).toMatchObject({ total, parcelas: 6, forma: { tipo: "credito", parcelas: 6 } });
  });

  it("venda a completar continua a completar (C2) e os vencimentos em aberto são reaproveitados", async () => {
    const f = await vendida({ aCompletar: true });
    const vendaAntes = await lerVenda(f.vendaId);
    expect(vendaAntes.conferidaEm).toBeNull();
    const antes = await lerParcelas(f.vendaId);
    const { versaoId } = await negociada(f, nada, { valorNegociado: formatarReais(vendaAntes.total - 50000n) });
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    await conferirDinheiro(f, versaoId);
    const venda = await lerVenda(f.vendaId);
    expect(venda.conferidaEm).toBeNull();
    expect(venda.conferidaPor).toBeNull();
    const depois = await lerParcelas(f.vendaId);
    expect(depois.map((p) => [p.id, p.vencimento])).toEqual(antes.map((p) => [p.id, p.vencimento]));
  });

  it("lerEstadoDaVendaNa sem trava lê o estado da venda", async () => {
    const f = await vendida();
    const e = await db.transaction((tx) => lerEstadoDaVendaNa(tx, f.viagemId, { travar: false }));
    const venda = await lerVenda(f.vendaId);
    expect(e).toMatchObject({ vendaId: f.vendaId, viagemId: f.viagemId, conciliada: false, cartaoDireto: false, total: venda.total, faturaEmitida: false });
    expect(e.versao.id).toBe(venda.versaoId);
    expect(e.parcelas.map((p) => p.id)).toEqual(f.parcelas.map((p) => p.id));
    expect(e.contas).toHaveLength(4);
    expect(e.contas.every((c) => !c.cicloDeHojePago && !c.temReembolso)).toBe(true);
    expect(e.contas.find((c) => c.id === f.hotel.id)).toMatchObject({ fornecedor: "Palazzo Hotels", comissao: { status: "prevista" } });
    expect(e.passageiros).toEqual(await passageirosDa(f.viagemId));
  });
});

describe("aplicar a V2 à venda: passageiros", () => {
  beforeEach(limparBanco);

  it("entram [p3] e saem [p2]: viagem_passageiros = {p1, p3}, duas auditorias; roteiro e proposta seguem a V2", async () => {
    const f = await vendida();
    const v = await lerViagem(f.viagemId);
    const atuais = await db.select().from(pessoas).where(inArray(pessoas.id, await passageirosDa(f.viagemId)));
    const p1 = atuais.find((p) => p.titular)!.id;
    const p2 = atuais.find((p) => !p.titular)!.id;
    const [p3] = await db.insert(pessoas).values({ clienteId: v.clienteId, ordem: 3, nome: "Pedro Souza", nascimento: "1990-08-20" }).returning();
    const { versaoId } = await negociada(f, nada, { passageiros: [p1, p3.id] });
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    expect(await passageirosDa(f.viagemId)).toEqual([p1, p3.id].sort());
    expect((r as { resumo: ResumoAplicacao }).resumo).toMatchObject({ passageirosEntram: [p3.id], passageirosSaem: [p2] });

    const aud = await db.select().from(auditoria).where(eq(auditoria.tabela, "viagem_passageiros")).orderBy(asc(auditoria.id));
    expect(aud).toHaveLength(2);
    expect(aud).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ registroId: p2, acao: "excluir", antes: { viagemId: f.viagemId, pessoaId: p2 } }),
        expect.objectContaining({ registroId: p3.id, acao: "criar", depois: { viagemId: f.viagemId, pessoaId: p3.id } }),
      ]),
    );

    const roteiro = await comSessao(f.d.id, () => roteiroDaViagem(f.viagemId));
    expect(roteiro!.aniversarios.map((a) => a.pessoaId)).toContain(p3.id);
    const proposta = await comSessao(f.d.id, () => obterProposta(f.viagemId));
    const res = (await lerVersao(versaoId)).resultado as ResultadoVersao;
    expect(proposta.ok && proposta.proposta.porPessoa).toBe(BigInt(res.porPessoa!));
    expect(proposta.ok && proposta.proposta.passageiros).toEqual(expect.arrayContaining(["Pedro Souza"]));
  });
});

describe("aplicar a V2 à venda: recusas antes de qualquer escrita", () => {
  beforeEach(limparBanco);

  it("R4: anexo na parcela que seria apagada → recusa e nenhuma linha muda", async () => {
    const f = await vendida();
    await db.insert(anexos).values({
      donoTipo: "parcela",
      donoId: f.parcelas[1].id,
      caminho: `parcela/${f.parcelas[1].id}/boleto.pdf`,
      nome: "boleto.pdf",
      mime: "application/pdf",
      tamanho: 100,
      enviadoPor: f.fin.id,
    });
    const { versaoId } = await negociada(f, nada, { forma: { tipo: "boleto", parcelas: 1 } });
    const antes = await tudo(f, versaoId);
    const auditorias = (await db.select().from(auditoria)).length;
    expect(await aplicar(f, versaoId)).toEqual({ ok: false, recusas: [{ codigo: "R4", numero: 2, totalParcelas: 2 }] });
    expect(await tudo(f, versaoId)).toBe(antes);
    expect((await db.select().from(auditoria)).length).toBe(auditorias);
  });

  it("R13: passageiro removido do cliente depois da negociação → recusa (alheio) e nada gravado", async () => {
    const f = await vendida();
    const v = await lerViagem(f.viagemId);
    const atuais = await db.select().from(pessoas).where(inArray(pessoas.id, await passageirosDa(f.viagemId)));
    const p1 = atuais.find((p) => p.titular)!.id;
    const [p3] = await db.insert(pessoas).values({ clienteId: v.clienteId, ordem: 3, nome: "Pedro Souza" }).returning();
    const { versaoId } = await negociada(f, nada, { passageiros: [p1, p3.id] });
    await db.update(pessoas).set({ removidoEm: new Date() }).where(eq(pessoas.id, p3.id));
    const antes = await tudo(f, versaoId);
    const auditorias = (await db.select().from(auditoria)).length;
    expect(await aplicar(f, versaoId)).toEqual({ ok: false, recusas: [{ codigo: "R13", alheio: true }] });
    expect(await tudo(f, versaoId)).toBe(antes);
    expect((await db.select().from(auditoria)).length).toBe(auditorias);
  });

  it("R13: pessoa de outro cliente na lista da negociação → recusa (alheio) e nada gravado", async () => {
    const f = await vendida();
    const outro = await comSessao(f.u.id, () =>
      salvarCliente({ ...souza, telefone: "(65) 9 9888-7777", titular: { nome: "Ana Lima" }, acompanhantes: [] }),
    );
    if (!outro.ok) throw new Error(outro.erro);
    const alheia = (await comSessao(f.u.id, () => obterCliente(outro.id)))!.pessoas[0].id;
    const p1 = (await passageirosDa(f.viagemId))[0];
    const { versaoId } = await negociada(f, nada, { passageiros: [p1] });
    // A action recusa a pessoa alheia; aqui ela entra direto no banco, como numa corrida com a edição do cliente.
    await db.update(negociacoes).set({ passageiros: [p1, alheia] }).where(eq(negociacoes.viagemId, f.viagemId));
    const antes = await tudo(f, versaoId);
    expect(await aplicar(f, versaoId)).toEqual({ ok: false, recusas: [{ codigo: "R13", alheio: true }] });
    expect(await tudo(f, versaoId)).toBe(antes);
  });

  it("R3: total novo abaixo do já recebido → recusa e nada gravado", async () => {
    const f = await vendida();
    const cb = await contaBancaria(f.fin.id);
    for (const p of f.parcelas) await receber(f, p.id, cb);
    const total = (await lerVenda(f.vendaId)).total;
    const { versaoId } = await negociada(f, nada, { valorNegociado: formatarReais(total - 100n) });
    const antes = await tudo(f, versaoId);
    const auditorias = (await db.select().from(auditoria)).length;
    expect(await aplicar(f, versaoId)).toEqual({ ok: false, recusas: [{ codigo: "R3", total: total - 100n, minimo: total }] });
    expect(await tudo(f, versaoId)).toBe(antes);
    expect((await db.select().from(auditoria)).length).toBe(auditorias);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Task 13: contas a pagar, pagamentos e comissões (spec §6.5.3, uma linha por coluna da tabela §6.6) e a ponte (§6.8)
// ---------------------------------------------------------------------------------------------------------------

const FIM = "2027-09-01";
const campo = (v: bigint) => formatarReais(v).replace("R$ ", "").replace("R$ ", "");
const lerConta = async (id: string) => (await db.select().from(contasPagar).where(eq(contasPagar.id, id)))[0];
const lerComissao = async (id: string) => (await db.select().from(comissoes).where(eq(comissoes.id, id)))[0];
const linhasDa = (contaId: string) => db.select().from(pagamentosFornecedor).where(eq(pagamentosFornecedor.contaId, contaId)).orderBy(asc(pagamentosFornecedor.numero));
const contasDaViagem = (viagemId: string) => db.select().from(contasPagar).where(eq(contasPagar.viagemId, viagemId)).orderBy(asc(contasPagar.id));

/** A cotação escolhida do item. */
async function escolhida(itemId: string) {
  const [c] = await db.select().from(cotacoes).where(and(eq(cotacoes.itemId, itemId), eq(cotacoes.escolhida, true), isNull(cotacoes.excluidoEm)));
  return c;
}

/** `vendida()` com a conta bancária do financeiro e, com `recebida`, a comissão do hotel recebida pelo valor previsto. */
async function vendidaCom(recebida: boolean) {
  const f = await vendida();
  const cb = await contaBancaria(f.fin.id);
  if (recebida) {
    expect(
      await comSessao(f.fin.id, () => registrarComissao(f.comissao.id, { contaBancariaId: cb, recebidaEm: "2026-11-21", valorRecebido: campo(f.comissao.valorPrevisto) })),
    ).toEqual({ ok: true });
  }
  return { f, cb };
}

/** A ponte da viagem (camada estratégica, Diretor): não é erro e termina na margem real. */
async function ponteFecha(f: Fixture): Promise<LinhaPonte[]> {
  const v = await comSessao(f.d.id, () => obterViagemVendida(f.viagemId));
  const e = v!.estrategico!;
  expect(e.ponte).not.toHaveProperty("erro");
  expect(e.real).not.toHaveProperty("erro");
  const linhas = e.ponte as LinhaPonte[];
  expect(linhas.at(-1)).toEqual({ rotulo: "Margem real", valor: (e.real as MargemReal).final });
  return linhas;
}

/** Conta da cotação no snapshot da versão (`contaNoTipo`), no tipo dado. */
async function naVersao(versaoId: string, conta: { itemId: string; fornecedorId: string | null }, tipo: "a_receber" | "descontada") {
  return contaNoTipo((await lerVersao(versaoId)).snapshot as Snapshot, conta, tipo, FIM)!;
}

const pagarPasseio = (f: Fixture, cb: string) =>
  comSessao(f.fin.id, () => baixarPagamento(f.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "500,00", contaBancariaId: cb }));

const novaCotacaoHotel = (valor: string) => async (f: Fixture) => {
  const cot = await escolhida(f.hotel.itemId);
  const r = await comSessao(f.u.id, () =>
    salvarCotacao(f.hotel.itemId, { moeda: "BRL", valor, comissao: "4", descontoAVista: "4", fornecedorId: f.fornecedores.palazzo }, cot.id),
  );
  if (!r.ok) throw new Error(r.erro);
};

const tirarItem = (itemId: string) => async (f: Fixture) => {
  expect(await comSessao(f.u.id, () => removerItem(itemId))).toEqual({ ok: true });
};

describe.each([false, true])("aplicar a V2: contas, pagamentos e comissões (comissão do hotel recebida: %s)", (recebida) => {
  beforeEach(limparBanco);

  it("só a comissão do hotel muda (4% → 5%), o previsto não: o motivo do previsto gravado pelo financeiro fica", async () => {
    const { f } = await vendidaCom(recebida);
    await db.update(contasPagar).set({ motivoPrevisto: "Fornecedor reajustou" }).where(eq(contasPagar.id, f.hotel.id));
    const contaAntes = await lerConta(f.hotel.id);
    const { versaoId } = await negociada(f, async (x) => {
      const cot = await escolhida(x.hotel.itemId);
      const r = await comSessao(x.u.id, () =>
        salvarCotacao(x.hotel.itemId, { moeda: "BRL", valor: "3.106,00", comissao: "5", descontoAVista: "4", fornecedorId: x.fornecedores.palazzo }, cot.id),
      );
      if (!r.ok) throw new Error(r.erro);
    });
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    expect((r as { resumo: ResumoAplicacao }).resumo.contasAjustadas).toEqual(["Palazzo Hotels"]);
    const conta = await lerConta(f.hotel.id);
    expect(conta.previstoBrl).toBe(contaAntes.previstoBrl);
    expect(conta.motivoPrevisto).toBe("Fornecedor reajustou");
    expect(conta.comissaoPct).toBe("5.000");
  });

  it("valores mudam (hotel 2.900,00): previsto na venda da V2, linha em aberto reescalada, comissão com o plano novo", async () => {
    const { f } = await vendidaCom(recebida);
    const comAntes = await lerComissao(f.comissao.id);
    const contaAntes = await lerConta(f.hotel.id);
    const [linhaAntes] = await linhasDa(f.hotel.id);
    const { versaoId } = await negociada(f, novaCotacaoHotel("2.900,00"));
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);

    const g = await naVersao(versaoId, f.hotel, "a_receber");
    const conta = await lerConta(f.hotel.id);
    expect(conta).toMatchObject({ previstoVendaBrl: g.previstoBrl, previstoBrl: g.previstoBrl, valorOriginal: g.valorOriginal, status: "a_pagar", retiradaVersaoId: null });
    expect(conta.motivoPrevisto).toBe(`Negociação com o cliente: V${(await lerVersao(versaoId)).numero}`);
    expect(conta.previstoBrl).not.toBe(contaAntes.previstoBrl);
    const [linha] = await linhasDa(f.hotel.id);
    expect(linha.id).toBe(linhaAntes.id);
    expect(linha.valorBrlPrevisto).toBe(linhaAntes.valorBrlPrevisto + arredondar((g.previstoBrl - contaAntes.previstoBrl) * linhaAntes.valorBrlPrevisto, contaAntes.previstoBrl));

    const com = await lerComissao(f.comissao.id);
    expect(com).toMatchObject({ baseBrl: g.valorBrl, pct: g.comissaoPct, valorPrevisto: g.comissao!.valor });
    // A baixa da comissão não muda.
    expect({ status: com.status, recebidaEm: com.recebidaEm, valorRecebido: com.valorRecebido, contaBancariaId: com.contaBancariaId }).toEqual({
      status: comAntes.status,
      recebidaEm: comAntes.recebidaEm,
      valorRecebido: comAntes.valorRecebido,
      contaBancariaId: comAntes.contaBancariaId,
    });
    expect((r as { resumo: ResumoAplicacao }).resumo.contasAjustadas).toEqual(["Palazzo Hotels"]);

    const ponte = await ponteFecha(f);
    if (recebida) {
      expect(ponte).toContainEqual({ rotulo: "Comissão recebida: Palazzo Hotels", valor: comAntes.valorRecebido! - g.comissao!.valor });
    }
  });

  it("item sai sem nada pago (passeio): conta cancelada e retirada, linha em aberto fica e a lista a mostra cancelada", async () => {
    const { f } = await vendidaCom(recebida);
    const [linhaAntes] = await linhasDa(f.passeio.id);
    const { versaoId } = await negociada(f, tirarItem(f.passeio.itemId));
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    expect(await lerConta(f.passeio.id)).toMatchObject({ status: "cancelada", retiradaVersaoId: versaoId, retiradaEm: expect.any(Date) });
    expect(await linhasDa(f.passeio.id)).toEqual([linhaAntes]);
    expect((r as { resumo: ResumoAplicacao }).resumo.contasCanceladas).toEqual(["Roma Tours"]);
    const canceladas = await comSessao(f.fin.id, () =>
      listarLancamentos({ lado: "pagar", de: "2000-01-01", ate: "2099-12-31", base: "vencimento", situacao: "cancelada", pagina: 1 }),
    );
    expect(canceladas.linhas.map((l) => l.id)).toContain(linhaAntes.id);
    await ponteFecha(f);
  });

  it("item sai com a linha paga (passeio): conta ativa e retirada, previsto na venda 0, ponte com 'Retirado na negociação: Roma Tours'", async () => {
    const { f, cb } = await vendidaCom(recebida);
    expect(await pagarPasseio(f, cb)).toEqual({ ok: true });
    const [paga] = await linhasDa(f.passeio.id);
    const { versaoId } = await negociada(f, tirarItem(f.passeio.itemId));
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    expect(await lerConta(f.passeio.id)).toMatchObject({ status: "paga", retiradaVersaoId: versaoId, previstoVendaBrl: 0n, previstoBrl: paga.valorBrlPago });
    expect(await linhasDa(f.passeio.id)).toEqual([paga]);
    expect((r as { resumo: ResumoAplicacao }).resumo.contasRetiradas).toEqual([
      { fornecedor: "Roma Tours", pago: paga.valorBrlPago!.toString(), noCartao: false, noCartaoValor: "0", pagoNoBanco: paga.valorBrlPago!.toString(), contaId: f.passeio.id },
    ]);
    const ponte = await ponteFecha(f);
    expect(ponte.some((l) => l.rotulo.startsWith("Retirado na negociação: Roma Tours"))).toBe(true);
    const v = await comSessao(f.d.id, () => obterViagemVendida(f.viagemId));
    expect(v!.contas.find((c) => c.id === f.passeio.id)!.retirada).toEqual({ numero: (await lerVersao(versaoId)).numero });
  });

  it("fornecedor trocado (transfer): a antiga cancelada e retirada, conta nova no mesmo item", async () => {
    const { f } = await vendidaCom(recebida);
    const outro = await fornecedor(f.u.id, "Roma Transfer", "net", ["Transfer"]);
    const { versaoId } = await negociada(f, async () => {
      const c = await comSessao(f.u.id, () => salvarCotacao(f.transfer.itemId, { moeda: "BRL", valor: "4.000,00", fornecedorId: outro }));
      if (!c.ok) throw new Error(c.erro);
      expect(await comSessao(f.u.id, () => escolherCotacao(c.id))).toEqual({ ok: true });
    });
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    expect(await lerConta(f.transfer.id)).toMatchObject({ status: "cancelada", retiradaVersaoId: versaoId });
    const doItem = (await contasDaViagem(f.viagemId)).filter((c) => c.itemId === f.transfer.itemId);
    expect(doItem).toHaveLength(2);
    const nova = doItem.find((c) => c.id !== f.transfer.id)!;
    expect(nova).toMatchObject({ fornecedorId: outro, moeda: "BRL", status: "a_pagar", retiradaVersaoId: null, previstoBrl: 400000n, previstoVendaBrl: 400000n });
    await ponteFecha(f);
  });

  it("item entra (passeio no Vaticano, comissionado): conta nova à vista no vencimento padrão e comissão prevista", async () => {
    const { f } = await vendidaCom(recebida);
    const vaticano = await fornecedor(f.u.id, "Vaticano Tours", "comissionado", ["Passeio guiado"]);
    let itemId = "";
    const { versaoId } = await negociada(f, async () => {
      const i = await comSessao(f.u.id, () => salvarItem(f.viagemId, { tipo: "Passeio", servico: "Vaticano", cidade: "Roma" }));
      if (!i.ok) throw new Error(i.erro);
      itemId = i.id;
      const c = await comSessao(f.u.id, () => salvarCotacao(i.id, { moeda: "BRL", valor: "700,00", comissao: "10", fornecedorId: vaticano }));
      if (!c.ok) throw new Error(c.erro);
    });
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    const [conta] = (await contasDaViagem(f.viagemId)).filter((c) => c.itemId === itemId);
    expect(conta).toMatchObject({ fornecedorId: vaticano, forma: "a_vista", status: "a_pagar", comissaoTipo: "a_receber", comissaoTipoVenda: "a_receber" });
    expect(conta.previstoVendaBrl).toBe(conta.previstoBrl);
    const linhas = await linhasDa(conta.id);
    expect(linhas.map((l) => l.vencimento)).toEqual([vencimentoPadraoFornecedor("2027-08-14", hojeEmCuiaba())]);
    const [com] = await db.select().from(comissoes).where(eq(comissoes.contaId, conta.id));
    expect(com).toMatchObject({ status: "prevista", valorPrevisto: 7000n });
    expect((r as { resumo: ResumoAplicacao }).resumo.contasCriadas).toEqual(["Vaticano Tours"]);
    await ponteFecha(f);
  });

  it("hotel com a linha num cartão corporativo (fatura aberta) e retirado: a linha fica e a conta fica retirada", async () => {
    const { f, cb } = await vendidaCom(recebida);
    const k = await cartaoCorporativo(f.fin.id, cb);
    expect(await comSessao(f.fin.id, () => definirFormaFornecedor(f.hotel.id, { tipo: "cartao_corporativo", vencimento: "2027-07-10", cartaoId: k }))).toEqual({ ok: true });
    const linhasAntes = await linhasDa(f.hotel.id);
    expect(linhasAntes.every((l) => l.faturaCartaoId !== null)).toBe(true);
    const { versaoId } = await negociada(f, tirarItem(f.hotel.itemId));
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    expect(await linhasDa(f.hotel.id)).toEqual(linhasAntes);
    expect(await lerConta(f.hotel.id)).toMatchObject({
      status: "a_pagar",
      retiradaVersaoId: versaoId,
      previstoVendaBrl: 0n,
      previstoBrl: soma(linhasAntes.map((l) => l.valorBrlPrevisto)),
    });
    expect((r as { resumo: ResumoAplicacao }).resumo.contasRetiradas).toEqual([
      { fornecedor: "Palazzo Hotels", pago: "0", noCartao: true, noCartaoValor: soma(linhasAntes.map((l) => l.valorBrlPrevisto)).toString(), pagoNoBanco: "0", contaId: f.hotel.id },
    ]);
    const com = await lerComissao(f.comissao.id);
    if (recebida) expect(com).toMatchObject({ status: "recebida", valorPrevisto: 0n, valorRecebido: f.comissao.valorPrevisto });
    else expect(com.status).toBe("cancelada");
    const ponte = await ponteFecha(f);
    if (recebida) expect(ponte).toContainEqual({ rotulo: "Comissão recebida: Palazzo Hotels", valor: f.comissao.valorPrevisto });
  });

  it("R7: fatura do cartão do ciclo de hoje paga e o passeio aumenta → recusa com o nome do cartão, nada gravado", async () => {
    const { f, cb } = await vendidaCom(recebida);
    const hoje = hojeEmCuiaba();
    const k = await cartaoCorporativo(f.fin.id, cb);
    expect(await comSessao(f.fin.id, () => definirFormaFornecedor(f.passeio.id, { tipo: "cartao_corporativo", vencimento: hoje, cartaoId: k }))).toEqual({ ok: true });
    const [fatura] = await db.select().from(faturasCartao).where(eq(faturasCartao.cartaoId, k));
    expect(await comSessao(f.fin.id, () => baixarLinha("fatura_cartao", fatura.id, { data: hoje, contaBancariaId: cb }))).toEqual({ ok: true });
    const { versaoId } = await negociada(f, async () => {
      const cot = await escolhida(f.passeio.itemId);
      const c = await comSessao(f.u.id, () => salvarCotacao(f.passeio.itemId, { moeda: "BRL", valor: "700,00", fornecedorId: f.fornecedores.roma }, cot.id));
      if (!c.ok) throw new Error(c.erro);
    });
    const antes = await tudo(f, versaoId);
    const auditorias = (await db.select().from(auditoria)).length;
    const r = await aplicar(f, versaoId);
    expect(r).toEqual({ ok: false, recusas: [{ codigo: "R7", fornecedor: "Roma Tours", cartao: "Visa empresarial" }] });
    expect(mensagemDaRecusa((r as { recusas: Recusa[] }).recusas[0], true)).toBe(
      "A fatura do cartão Visa empresarial deste ciclo já foi paga: desfaça a baixa da fatura ou acerte o pagamento antes.",
    );
    expect(await tudo(f, versaoId)).toBe(antes);
    expect((await db.select().from(auditoria)).length).toBe(auditorias);
    await ponteFecha(f);
  });

  it("pago acima do novo valor (passeio pago 500,00, V2 300,00): previsto fica no pago e o resumo traz o pago acima", async () => {
    const { f, cb } = await vendidaCom(recebida);
    expect(await pagarPasseio(f, cb)).toEqual({ ok: true });
    const linhas = await linhasDa(f.passeio.id);
    const { versaoId } = await negociada(f, async () => {
      const cot = await escolhida(f.passeio.itemId);
      const c = await comSessao(f.u.id, () => salvarCotacao(f.passeio.itemId, { moeda: "BRL", valor: "300,00", fornecedorId: f.fornecedores.roma }, cot.id));
      if (!c.ok) throw new Error(c.erro);
    });
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    expect(await lerConta(f.passeio.id)).toMatchObject({ previstoBrl: 50000n, previstoVendaBrl: 30000n, status: "paga", retiradaVersaoId: null });
    expect(await linhasDa(f.passeio.id)).toEqual(linhas);
    expect((r as { resumo: ResumoAplicacao }).resumo.pagoAcima).toEqual([{ fornecedor: "Roma Tours", valor: "20000", contaId: f.passeio.id }]);
    expect(((await lerVersao(versaoId)).aplicacao as ResumoAplicacao).pagoAcima).toEqual([{ fornecedor: "Roma Tours", valor: "20000", contaId: f.passeio.id }]);
    await ponteFecha(f);
  });

  it("conta com reembolso da 5b ligado (passeio) que sai: retirada, nunca cancelada", async () => {
    const { f } = await vendidaCom(recebida);
    const hoje = hojeEmCuiaba();
    const reemb = await comSessao(f.fin.id, () =>
      registrarReembolso({
        viagemId: f.viagemId,
        contaPagarId: f.passeio.id,
        servico: "Coliseu",
        ocorridoEm: hoje,
        ocorrido: "O passeio foi cancelado pelo fornecedor.",
        valorCobrar: "100,00",
        valorDevolver: "100,00",
        formaDevolucao: "pix",
        prazoCliente: somarDias(hoje, 10),
        previstoFornecedor: somarDias(hoje, 20),
      }),
    );
    expect(reemb).toMatchObject({ ok: true });
    const { versaoId } = await negociada(f, tirarItem(f.passeio.itemId));
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    const conta = await lerConta(f.passeio.id);
    expect(conta.status).not.toBe("cancelada");
    expect(conta).toMatchObject({ retiradaVersaoId: versaoId, previstoVendaBrl: 0n });
    await ponteFecha(f);
  });

  it("linha paga e conciliada no extrato (6b): a linha e a conciliação ficam iguais campo a campo", async () => {
    const { f, cb } = await vendidaCom(recebida);
    expect(await pagarPasseio(f, cb)).toEqual({ ok: true });
    const ofx = [
      "OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nENCODING:USASCII\nCHARSET:1252\n\n<OFX>\n<BANKMSGSRSV1><STMTTRNRS><STMTRS>\n<CURDEF>BRL\n<BANKACCTFROM>\n",
      "<BANKID>0001\n<ACCTID>12345-6\n<ACCTTYPE>CHECKING\n</BANKACCTFROM>\n<BANKTRANLIST>\n<DTSTART>20261101\n<DTEND>20261130\n",
      "<STMTTRN>\n<TRNTYPE>OTHER\n<DTPOSTED>20261121\n<TRNAMT>-500.00\n<FITID>E4T13-1\n<NAME>ROMA TOURS\n</STMTTRN>\n",
      "</BANKTRANLIST>\n</STMTRS></STMTTRNRS></BANKMSGSRSV1>\n</OFX>\n",
    ].join("");
    const form = new FormData();
    form.append("contaBancariaId", cb);
    form.append("arquivo", new File([new TextEncoder().encode(ofx)], "extrato.ofx", { type: "application/x-ofx" }));
    const imp = await comSessao(f.fin.id, () => importarExtrato(form));
    expect(imp).toMatchObject({ ok: true });
    const [t] = await db.select().from(extratoTransacoes).where(eq(extratoTransacoes.fitid, "E4T13-1"));
    expect(await comSessao(f.fin.id, () => confirmarPar(t.id, "pagamento", f.pagPasseio.id))).toEqual({ ok: true });
    const linhaAntes = json(await linhasDa(f.passeio.id));
    const transacaoAntes = json(await db.select().from(extratoTransacoes).where(eq(extratoTransacoes.id, t.id)));
    expect(transacaoAntes).toContain('"situacao":"conciliada"');

    const { versaoId } = await negociada(f, tirarItem(f.passeio.itemId));
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    expect(json(await linhasDa(f.passeio.id))).toBe(linhaAntes);
    expect(json(await db.select().from(extratoTransacoes).where(eq(extratoTransacoes.id, t.id)))).toBe(transacaoAntes);
    await ponteFecha(f);
  });

  it("só preço ou forma: contas, pagamentos e comissões ficam iguais campo a campo", async () => {
    const { f } = await vendidaCom(recebida);
    const financeiro = async () => {
      const contas = await contasDaViagem(f.viagemId);
      return json({
        contas,
        pagamentos: await db.select().from(pagamentosFornecedor).where(inArray(pagamentosFornecedor.contaId, contas.map((c) => c.id))).orderBy(asc(pagamentosFornecedor.id)),
        comissoes: await db.select().from(comissoes).where(eq(comissoes.viagemId, f.viagemId)).orderBy(asc(comissoes.id)),
      });
    };
    const antes = await financeiro();
    const total = (await lerVenda(f.vendaId)).total;
    const { versaoId } = await negociada(f, nada, { valorNegociado: formatarReais(total - 50000n), forma: { tipo: "boleto", parcelas: 3 } });
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    expect(await financeiro()).toBe(antes);
    await ponteFecha(f);
  });

  it("aéreo com valor novo: ajustado e fora da margem", async () => {
    const { f } = await vendidaCom(recebida);
    const { versaoId } = await negociada(f, async () => {
      const cot = await escolhida(f.aereo.itemId);
      const c = await comSessao(f.u.id, () => salvarCotacao(f.aereo.itemId, { moeda: "BRL", valor: "7.000,00", comissao: "6", fornecedorId: f.aereo.fornecedorId }, cot.id));
      if (!c.ok) throw new Error(c.erro);
    });
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    const g = await naVersao(versaoId, f.aereo, f.aereo.comissaoTipo);
    expect(await lerConta(f.aereo.id)).toMatchObject({ previstoBrl: g.previstoBrl, previstoVendaBrl: g.previstoBrl, valorOriginal: 700000n });
    expect((r as { resumo: ResumoAplicacao }).resumo.contasAjustadas).toEqual(["Aérea Teste"]);
    const ponte = await ponteFecha(f);
    expect(ponte.some((l) => l.rotulo.includes("Aérea Teste"))).toBe(false);
  });

  it("transfer em EUR 1.000,00 → 800,00 (mesmo câmbio): linha em aberto com 800,00 EUR e o previsto novo da conta", async () => {
    const { f } = await vendidaCom(recebida);
    const { versaoId } = await negociada(f, async () => {
      const cot = await escolhida(f.transfer.itemId);
      const c = await comSessao(f.u.id, () => salvarCotacao(f.transfer.itemId, { moeda: "EUR", valor: "800,00", fornecedorId: f.fornecedores.euro }, cot.id));
      if (!c.ok) throw new Error(c.erro);
    });
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    const conta = await lerConta(f.transfer.id);
    expect(conta.cambioAplicado).toBe(f.transfer.cambioAplicado);
    expect(conta.valorOriginal).toBe(80000n);
    expect(conta.previstoBrl).toBe(converter(80000n, f.transfer.cambioAplicado!));
    const linhas = await linhasDa(f.transfer.id);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ valorOriginal: 80000n, valorBrlPrevisto: conta.previstoBrl, status: "a_pagar" });
    await ponteFecha(f);
  });

  it("V3 sobre uma V2 que retirou o passeio (pago), trazendo o passeio de volta: conta nova, a retirada como estava; negociacoes V1, V2, V3", async () => {
    const { f, cb } = await vendidaCom(recebida);
    expect(await pagarPasseio(f, cb)).toEqual({ ok: true });
    const v2 = await negociada(f, tirarItem(f.passeio.itemId));
    expect((await aplicar(f, v2.versaoId)).ok).toBe(true);
    const retirada = json(await lerConta(f.passeio.id));
    const linhasRetirada = json(await linhasDa(f.passeio.id));
    await ponteFecha(f);

    let itemId = "";
    const v3 = await negociada(f, async () => {
      const i = await comSessao(f.u.id, () => salvarItem(f.viagemId, { tipo: "Passeio", servico: "Coliseu", cidade: "Roma" }));
      if (!i.ok) throw new Error(i.erro);
      itemId = i.id;
      const c = await comSessao(f.u.id, () => salvarCotacao(i.id, { moeda: "BRL", valor: "500,00", fornecedorId: f.fornecedores.roma }));
      if (!c.ok) throw new Error(c.erro);
    });
    expect((await aplicar(f, v3.versaoId)).ok).toBe(true);
    expect(json(await lerConta(f.passeio.id))).toBe(retirada);
    expect(json(await linhasDa(f.passeio.id))).toBe(linhasRetirada);
    const [nova] = (await contasDaViagem(f.viagemId)).filter((c) => c.itemId === itemId);
    expect(nova).toMatchObject({ fornecedorId: f.fornecedores.roma, status: "a_pagar", retiradaVersaoId: null, previstoBrl: 50000n, previstoVendaBrl: 50000n });
    const ponte = await ponteFecha(f);
    expect(ponte.some((l) => l.rotulo.startsWith("Retirado na negociação: Roma Tours"))).toBe(true);

    const venda = await lerVenda(f.vendaId);
    const esperado = await Promise.all(
      [venda.versaoInicialId, v2.versaoId, v3.versaoId].map(async (id) => {
        const v = await lerVersao(id);
        const res = v.resultado as ResultadoVersao;
        return { numero: v.numero, final: res.final, finalPct: res.finalPct };
      }),
    );
    expect(esperado.map((x) => x.numero)).toEqual([...esperado.map((x) => x.numero)].sort((a, b) => a - b));
    const m = (await margensVendidas([f.viagemId])).get(f.viagemId)!;
    expect(m.negociacoes).toEqual(esperado);
    const v = await comSessao(f.d.id, () => obterViagemVendida(f.viagemId));
    expect(v!.estrategico!.negociacoes).toEqual(esperado);
  });
});

describe("aplicar a V2 sobre uma venda já mexida pelo financeiro (Review Focus 5)", () => {
  beforeEach(limparBanco);

  it("previsto atualizado pelo financeiro antes da V2: a diferença lançada se mantém", async () => {
    const { f } = await vendidaCom(false);
    const antes = await lerConta(f.hotel.id);
    expect(await comSessao(f.fin.id, () => atualizarPrevisto(f.hotel.id, campo(antes.previstoBrl + 10000n), "Fornecedor cobrou mais"))).toEqual({ ok: true });
    const { versaoId } = await negociada(f, novaCotacaoHotel("2.900,00"));
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    const g = await naVersao(versaoId, f.hotel, "a_receber");
    expect(await lerConta(f.hotel.id)).toMatchObject({ previstoVendaBrl: g.previstoBrl, previstoBrl: g.previstoBrl + 10000n });
    await ponteFecha(f);
  });

  it("tipo de comissão trocado para descontada antes da V2: a comissão fica cancelada e a ponte fecha", async () => {
    const { f } = await vendidaCom(false);
    expect(await comSessao(f.fin.id, () => definirComissaoTipo(f.hotel.id, { tipo: "descontada" }))).toEqual({ ok: true });
    const { versaoId } = await negociada(f, novaCotacaoHotel("2.900,00"));
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    const venda = await naVersao(versaoId, f.hotel, "a_receber");
    expect(await lerConta(f.hotel.id)).toMatchObject({ comissaoTipo: "descontada", previstoVendaBrl: venda.previstoBrl });
    expect((await lerComissao(f.comissao.id)).status).toBe("cancelada");
    // A troca simples (a comissão era a diferença entre cheio e líquido) tem efeito 0: sem linha própria na ponte.
    await ponteFecha(f);
  });
});

describe("aplicar a V2: comissão a receber criada no ajuste (comissaoNova)", () => {
  beforeEach(limparBanco);

  it("conta a receber sem comissão viva (V2 com 0%) e a V3 sobe para 10%: a comissão prevista nasce e a ponte fecha", async () => {
    const { f } = await vendidaCom(false);
    const vaticano = await fornecedor(f.u.id, "Vaticano Tours", "comissionado", ["Passeio guiado"]);
    let itemId = "";
    const v2 = await negociada(f, async () => {
      const i = await comSessao(f.u.id, () => salvarItem(f.viagemId, { tipo: "Passeio", servico: "Vaticano", cidade: "Roma" }));
      if (!i.ok) throw new Error(i.erro);
      itemId = i.id;
      const c = await comSessao(f.u.id, () => salvarCotacao(i.id, { moeda: "BRL", valor: "700,00", comissao: "0", fornecedorId: vaticano }));
      if (!c.ok) throw new Error(c.erro);
    });
    expect((await aplicar(f, v2.versaoId)).ok).toBe(true);
    const [conta] = (await contasDaViagem(f.viagemId)).filter((c) => c.itemId === itemId);
    expect(conta).toMatchObject({ comissaoTipo: "a_receber", status: "a_pagar" });
    expect(await db.select().from(comissoes).where(eq(comissoes.contaId, conta.id))).toEqual([]);
    await ponteFecha(f);

    const v3 = await negociada(f, async () => {
      const cot = await escolhida(itemId);
      const c = await comSessao(f.u.id, () => salvarCotacao(itemId, { moeda: "BRL", valor: "700,00", comissao: "10", fornecedorId: vaticano }, cot.id));
      if (!c.ok) throw new Error(c.erro);
    });
    expect((await aplicar(f, v3.versaoId)).ok).toBe(true);
    const g = await naVersao(v3.versaoId, conta, "a_receber");
    const coms = await db.select().from(comissoes).where(eq(comissoes.contaId, conta.id));
    expect(coms).toHaveLength(1);
    expect(coms[0]).toMatchObject({
      status: "prevista",
      fornecedorId: vaticano,
      baseBrl: g.comissao!.baseBrl,
      pct: g.comissao!.pct,
      valorPrevisto: 7000n,
      previstaPara: g.comissao!.previstaPara,
    });
    const [aud] = await db.select().from(auditoria).where(and(eq(auditoria.registroId, coms[0].id), eq(auditoria.acao, "criar")));
    expect(aud).toMatchObject({ tabela: "comissoes", usuarioId: f.d.id });
    expect(await lerConta(conta.id)).toMatchObject({ previstoBrl: 70000n, previstoVendaBrl: 70000n });
    await ponteFecha(f);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Correções C1 e C2 da revisão: o piso do pago entre versões e o complemento da conta em moeda estrangeira
// ---------------------------------------------------------------------------------------------------------------

const novaCotacaoPasseio = (valor: string) => async (f: Fixture) => {
  const cot = await escolhida(f.passeio.itemId);
  const r = await comSessao(f.u.id, () => salvarCotacao(f.passeio.itemId, { moeda: "BRL", valor, fornecedorId: f.fornecedores.roma }, cot.id));
  if (!r.ok) throw new Error(r.erro);
};

const resumoDe = (r: unknown) => (r as { resumo: ResumoAplicacao }).resumo;

describe("aplicar a V2: o piso do pago não vira diferença do financeiro (C1)", () => {
  beforeEach(limparBanco);

  it("passeio pago 500 → V2 400 (piso) → V3 450: nenhuma linha nova, previsto 500, pago acima 50", async () => {
    const { f, cb } = await vendidaCom(false);
    expect(await pagarPasseio(f, cb)).toEqual({ ok: true });
    const v2 = await negociada(f, novaCotacaoPasseio("400,00"));
    const r2 = await aplicar(f, v2.versaoId);
    expect(resumoDe(r2).pagoAcima).toEqual([{ fornecedor: "Roma Tours", valor: "10000", contaId: f.passeio.id }]);
    expect(await lerConta(f.passeio.id)).toMatchObject({ previstoBrl: 50000n, previstoVendaBrl: 40000n, status: "paga" });
    await ponteFecha(f);

    const v3 = await negociada(f, novaCotacaoPasseio("450,00"));
    const r3 = await aplicar(f, v3.versaoId);
    expect(r3.ok).toBe(true);
    expect(await linhasDa(f.passeio.id)).toHaveLength(1);
    expect(await lerConta(f.passeio.id)).toMatchObject({ previstoBrl: 50000n, previstoVendaBrl: 45000n, status: "paga" });
    expect(resumoDe(r3).pagoAcima).toEqual([{ fornecedor: "Roma Tours", valor: "5000", contaId: f.passeio.id }]);
    await ponteFecha(f);
  });

  it("hotel com 4% à vista pago pela linha (2.981,76 sobre 3.106,00) → V2 2.800 → V3 3.000: nenhuma linha nova, pago acima líquido", async () => {
    const { f, cb } = await vendidaCom(false);
    expect(await comSessao(f.fin.id, () => baixarPagamento(f.pagHotel.id, { pagoEm: "2026-11-21", valorOriginalPago: "2.981,76", contaBancariaId: cb }))).toEqual({ ok: true });
    const r2 = await aplicar(f, (await negociada(f, novaCotacaoHotel("2.800,00"))).versaoId);
    expect(r2.ok).toBe(true);
    // Dívida líquida da V2: 280.000 × 0,96 = 268.800; pagos 298.176 → 29.376 acima. O piso é o bruto que o pago cobre.
    expect(resumoDe(r2).pagoAcima).toEqual([{ fornecedor: "Palazzo Hotels", valor: "29376", contaId: f.hotel.id }]);
    expect(await lerConta(f.hotel.id)).toMatchObject({ previstoBrl: 310600n, excessoPagoBrl: 30600n, status: "paga" });
    await ponteFecha(f);

    const r3 = await aplicar(f, (await negociada(f, novaCotacaoHotel("3.000,00"))).versaoId);
    expect(r3.ok).toBe(true);
    expect(await linhasDa(f.hotel.id)).toHaveLength(1);
    // Dívida líquida da V3: 288.000; pagos 298.176 → 10.176 acima.
    expect(resumoDe(r3).pagoAcima).toEqual([{ fornecedor: "Palazzo Hotels", valor: "10176", contaId: f.hotel.id }]);
    expect(await lerConta(f.hotel.id)).toMatchObject({ previstoBrl: 310600n, excessoPagoBrl: 10600n, status: "paga" });
    await ponteFecha(f);
  });

  it("r5 (1): passeio pago 450 numa linha de 500 e previsto regravado a 450 → V2 400: aplica, previsto 450, pago acima 100", async () => {
    const { f, cb } = await vendidaCom(false);
    expect(await comSessao(f.fin.id, () => baixarPagamento(f.pagPasseio.id, { pagoEm: "2026-11-21", valorOriginalPago: "450,00", contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await comSessao(f.fin.id, () => atualizarPrevisto(f.passeio.id, "450,00", "Fornecedor cobrou menos"))).toEqual({ ok: true });
    const r = await aplicar(f, (await negociada(f, novaCotacaoPasseio("400,00"))).versaoId);
    expect(r.ok).toBe(true);
    expect(await lerConta(f.passeio.id)).toMatchObject({ previstoBrl: 45000n, excessoPagoBrl: 10000n, status: "paga" });
    expect(await linhasDa(f.passeio.id)).toHaveLength(1);
    expect(resumoDe(r).pagoAcima).toEqual([{ fornecedor: "Roma Tours", valor: "10000", contaId: f.passeio.id }]);
    await ponteFecha(f);
  });

  it("r5 (3): hotel 4% pago pela linha e a V2 tira o desconto (3.000,00 sem desconto): linha de 18,24 a pagar, nada acima", async () => {
    const { f, cb } = await vendidaCom(false);
    expect(await comSessao(f.fin.id, () => baixarPagamento(f.pagHotel.id, { pagoEm: "2026-11-21", valorOriginalPago: "2.981,76", contaBancariaId: cb }))).toEqual({ ok: true });
    const r = await aplicar(
      f,
      (
        await negociada(f, async () => {
          const cot = await escolhida(f.hotel.itemId);
          const c = await comSessao(f.u.id, () =>
            salvarCotacao(f.hotel.itemId, { moeda: "BRL", valor: "3.000,00", comissao: "4", fornecedorId: f.fornecedores.palazzo }, cot.id),
          );
          if (!c.ok) throw new Error(c.erro);
        })
      ).versaoId,
    );
    expect(r.ok).toBe(true);
    expect(resumoDe(r).pagoAcima).toEqual([]);
    expect(await lerConta(f.hotel.id)).toMatchObject({ previstoBrl: 300000n, excessoPagoBrl: 0n, status: "a_pagar", descontoAVistaPct: null });
    const linhas = await linhasDa(f.hotel.id);
    expect(linhas.map((l) => [l.status, l.valorBrlPrevisto])).toEqual([["pago", 298176n], ["a_pagar", 1824n]]);
    await ponteFecha(f);
  });

  it("r6: o desconto de 4% do hotel sai (mesmo valor): linha aberta → 3.106,00; linha paga antes → complemento de 124,24; o mesmo devido", async () => {
    const semDesconto = async (f: Fixture) => {
      const cot = await escolhida(f.hotel.itemId);
      const c = await comSessao(f.u.id, () =>
        salvarCotacao(f.hotel.itemId, { moeda: "BRL", valor: "3.106,00", comissao: "4", fornecedorId: f.fornecedores.palazzo }, cot.id),
      );
      if (!c.ok) throw new Error(c.erro);
    };
    const devido = async (f: Fixture) => soma((await linhasDa(f.hotel.id)).map((l) => (l.status === "pago" ? l.valorBrlPago! : l.valorBrlPrevisto)));

    // Linha em aberto na V2.
    const a = await vendidaCom(false);
    expect((await aplicar(a.f, (await negociada(a.f, semDesconto)).versaoId)).ok).toBe(true);
    expect((await linhasDa(a.f.hotel.id)).map((l) => [l.status, l.valorBrlPrevisto])).toEqual([["a_pagar", 310600n]]);
    expect(await devido(a.f)).toBe(310600n);
    await ponteFecha(a.f);

    // Linha paga antes da V2.
    await limparBanco();
    const b = await vendidaCom(false);
    expect(await comSessao(b.f.fin.id, () => baixarPagamento(b.f.pagHotel.id, { pagoEm: "2026-11-21", valorOriginalPago: "2.981,76", contaBancariaId: b.cb }))).toEqual({ ok: true });
    expect((await aplicar(b.f, (await negociada(b.f, semDesconto)).versaoId)).ok).toBe(true);
    expect((await linhasDa(b.f.hotel.id)).map((l) => [l.status, l.valorBrlPrevisto])).toEqual([["pago", 298176n], ["a_pagar", 12424n]]);
    expect(await devido(b.f)).toBe(310600n);
    await ponteFecha(b.f);
  });

  it("r6: o desconto de 4% entra no passeio (mesmo valor): linha aberta → 480,00; linha paga antes → pago acima 20,00; o mesmo devido", async () => {
    const comDesconto = async (f: Fixture) => {
      const cot = await escolhida(f.passeio.itemId);
      const c = await comSessao(f.u.id, () =>
        salvarCotacao(f.passeio.itemId, { moeda: "BRL", valor: "500,00", descontoAVista: "4", fornecedorId: f.fornecedores.roma }, cot.id),
      );
      if (!c.ok) throw new Error(c.erro);
    };

    const a = await vendidaCom(false);
    expect((await aplicar(a.f, (await negociada(a.f, comDesconto)).versaoId)).ok).toBe(true);
    expect((await linhasDa(a.f.passeio.id)).map((l) => [l.status, l.valorBrlPrevisto])).toEqual([["a_pagar", 48000n]]);
    await ponteFecha(a.f);

    await limparBanco();
    const b = await vendidaCom(false);
    expect(await pagarPasseio(b.f, b.cb)).toEqual({ ok: true });
    const r = await aplicar(b.f, (await negociada(b.f, comDesconto)).versaoId);
    expect(r.ok).toBe(true);
    // Pago 500,00 com o devido de 480,00: 20,00 acima, nenhuma linha nova.
    expect(resumoDe(r).pagoAcima).toEqual([{ fornecedor: "Roma Tours", valor: "2000", contaId: b.f.passeio.id }]);
    expect(await linhasDa(b.f.passeio.id)).toHaveLength(1);
    await ponteFecha(b.f);
  });

  it("o piso sobrevive a uma versão em que a conta fica igual: V2 piso, V3 só no hotel, V4 no passeio", async () => {
    const { f, cb } = await vendidaCom(false);
    expect(await pagarPasseio(f, cb)).toEqual({ ok: true });
    expect((await aplicar(f, (await negociada(f, novaCotacaoPasseio("400,00"))).versaoId)).ok).toBe(true);
    const r3 = await aplicar(f, (await negociada(f, novaCotacaoHotel("2.900,00"))).versaoId);
    expect(r3.ok).toBe(true);
    expect(resumoDe(r3).contasAjustadas).not.toContain("Roma Tours");
    const r4 = await aplicar(f, (await negociada(f, novaCotacaoPasseio("450,00"))).versaoId);
    expect(r4.ok).toBe(true);
    expect(await linhasDa(f.passeio.id)).toHaveLength(1);
    expect(await lerConta(f.passeio.id)).toMatchObject({ previstoBrl: 50000n, status: "paga" });
    expect(resumoDe(r4).pagoAcima).toEqual([{ fornecedor: "Roma Tours", valor: "5000", contaId: f.passeio.id }]);
    await ponteFecha(f);
  });

  it("com linha em aberto: passeio 300 pago + 200 em aberto → V2 250 (piso, aberta a 0) → V3 350: a aberta vai a 50", async () => {
    const { f, cb } = await vendidaCom(false);
    const forma = { tipo: "parcelado" as const, parcelas: [{ vencimento: "2027-06-01", valor: "300,00" }, { vencimento: "2027-07-01", valor: "200,00" }] };
    expect(await comSessao(f.fin.id, () => definirFormaFornecedor(f.passeio.id, forma))).toEqual({ ok: true });
    const [l1] = await linhasDa(f.passeio.id);
    expect(await comSessao(f.fin.id, () => baixarPagamento(l1.id, { pagoEm: "2026-11-21", valorOriginalPago: "300,00", contaBancariaId: cb }))).toEqual({ ok: true });
    expect((await aplicar(f, (await negociada(f, novaCotacaoPasseio("250,00"))).versaoId)).ok).toBe(true);
    expect(await lerConta(f.passeio.id)).toMatchObject({ previstoBrl: 30000n, excessoPagoBrl: 5000n });
    expect((await linhasDa(f.passeio.id)).map((l) => [l.status, l.valorBrlPrevisto])).toEqual([["pago", 30000n], ["a_pagar", 0n]]);
    expect((await aplicar(f, (await negociada(f, novaCotacaoPasseio("350,00"))).versaoId)).ok).toBe(true);
    expect(await lerConta(f.passeio.id)).toMatchObject({ previstoBrl: 35000n, excessoPagoBrl: 0n });
    expect((await linhasDa(f.passeio.id)).map((l) => [l.status, l.valorBrlPrevisto])).toEqual([["pago", 30000n], ["a_pagar", 5000n]]);
    await ponteFecha(f);
  });

  it("o financeiro atualiza o previsto depois do piso: o valor dele passa a ser a diferença lançada", async () => {
    const { f, cb } = await vendidaCom(false);
    expect(await pagarPasseio(f, cb)).toEqual({ ok: true });
    expect((await aplicar(f, (await negociada(f, novaCotacaoPasseio("400,00"))).versaoId)).ok).toBe(true);
    expect(await comSessao(f.fin.id, () => atualizarPrevisto(f.passeio.id, "520,00", "Fornecedor cobrou a taxa do guia"))).toEqual({ ok: true });
    expect((await lerConta(f.passeio.id)).excessoPagoBrl).toBe(0n);
    // Diferença do financeiro = 520 − 400 = 120; V3 450 → 570: a linha aberta (20) vai a 70.
    expect((await aplicar(f, (await negociada(f, novaCotacaoPasseio("450,00"))).versaoId)).ok).toBe(true);
    expect(await lerConta(f.passeio.id)).toMatchObject({ previstoBrl: 57000n, excessoPagoBrl: 0n });
    const linhas = await linhasDa(f.passeio.id);
    expect(linhas.map((l) => [l.status, l.valorBrlPrevisto])).toEqual([["pago", 50000n], ["a_pagar", 7000n]]);
    await ponteFecha(f);
  });
});

describe("aplicar a V2: conta em moeda estrangeira com câmbio novo (C2)", () => {
  beforeEach(limparBanco);

  const virgula = (c: string) => c.replace(".", ",");

  /** Câmbio EUR novo nos Parâmetros e uma cotação nova do mesmo fornecedor, escolhida (a mesma cotação guarda o câmbio). */
  const transferComCambioNovo = (valor: string, delta = 0.5) => async (f: Fixture) => {
    const vig = await comSessao(f.d.id, () => regrasVigentes());
    const comercial = vig.valores.cambio.EUR.comercial;
    const g = await comSessao(f.d.id, () =>
      salvarRegras({ ...vig.valores, cambio: { ...vig.valores.cambio, EUR: { ...vig.valores.cambio.EUR, comercial: (Number(comercial) + delta).toFixed(4) } } }),
    );
    if (!g.ok) throw new Error("regras");
    const c = await comSessao(f.u.id, () => salvarCotacao(f.transfer.itemId, { moeda: "EUR", valor, fornecedorId: f.fornecedores.euro }));
    if (!c.ok) throw new Error(c.erro);
    expect(await comSessao(f.u.id, () => escolherCotacao(c.id))).toEqual({ ok: true });
  };

  const pagarTransfer = (f: Fixture, cb: string, pagamentoId: string, valor: string) =>
    comSessao(f.fin.id, () =>
      baixarPagamento(pagamentoId, { pagoEm: "2026-11-21", valorOriginalPago: valor, cambioEfetivo: virgula(f.transfer.cambioAplicado!), contaBancariaId: cb }),
    );

  it("(a) 1.000 EUR pagos e a V2 só muda o câmbio: nenhuma linha nova, a conta segue paga e a ponte fecha", async () => {
    const { f, cb } = await vendidaCom(false);
    expect(await pagarTransfer(f, cb, f.pagTransfer.id, "1.000,00")).toEqual({ ok: true });
    const { versaoId } = await negociada(f, transferComCambioNovo("1.000,00"));
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    const conta = await lerConta(f.transfer.id);
    expect(conta.cambioAplicado).not.toBe(f.transfer.cambioAplicado);
    expect(conta).toMatchObject({ status: "paga", valorOriginal: 100000n, previstoBrl: converter(100000n, conta.cambioAplicado!), excessoPagoBrl: 0n });
    expect(await linhasDa(f.transfer.id)).toHaveLength(1);
    expect(resumoDe(r).pagoAcima).toEqual([]);
    const ponte = await ponteFecha(f);
    expect(ponte.filter((l) => l.rotulo.startsWith("Euro Transfer"))).toEqual([]);
    expect(ponte.some((l) => l.rotulo === "Diferença de câmbio")).toBe(true);
  });

  it("câmbio cai com 1.000 EUR pagos: aplica sem recusa, nenhuma linha nova, nada pago acima e o previsto pelo câmbio novo", async () => {
    const { f, cb } = await vendidaCom(false);
    expect(await pagarTransfer(f, cb, f.pagTransfer.id, "1.000,00")).toEqual({ ok: true });
    const { versaoId } = await negociada(f, transferComCambioNovo("1.000,00", -0.5));
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    const conta = await lerConta(f.transfer.id);
    expect(BigInt(conta.cambioAplicado!.replace(".", ""))).toBeLessThan(BigInt(f.transfer.cambioAplicado!.replace(".", "")));
    expect(conta).toMatchObject({ status: "paga", previstoBrl: converter(100000n, conta.cambioAplicado!), excessoPagoBrl: 0n });
    expect(await linhasDa(f.transfer.id)).toHaveLength(1);
    expect(resumoDe(r).pagoAcima).toEqual([]);
    await ponteFecha(f);
  });

  it("(b) 1.000 → 1.200 EUR com o câmbio novo: uma linha de 200 EUR pelo câmbio novo e a ponte fecha", async () => {
    const { f, cb } = await vendidaCom(false);
    expect(await pagarTransfer(f, cb, f.pagTransfer.id, "1.000,00")).toEqual({ ok: true });
    const { versaoId } = await negociada(f, transferComCambioNovo("1.200,00"));
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    const conta = await lerConta(f.transfer.id);
    expect(conta).toMatchObject({ status: "a_pagar", valorOriginal: 120000n, previstoBrl: converter(120000n, conta.cambioAplicado!) });
    const linhas = await linhasDa(f.transfer.id);
    expect(linhas).toHaveLength(2);
    expect(linhas[1]).toMatchObject({ status: "a_pagar", valorOriginal: 20000n, valorBrlPrevisto: converter(20000n, conta.cambioAplicado!) });
    await ponteFecha(f);
  });

  it("linha em aberto: 500 EUR pagos e 500 em aberto, a V2 só muda o câmbio → a aberta fica 500 EUR pelo câmbio novo", async () => {
    const { f, cb } = await vendidaCom(false);
    const forma = { tipo: "parcelado" as const, parcelas: [{ vencimento: "2027-06-01", valor: "500,00" }, { vencimento: "2027-07-01", valor: "500,00" }] };
    expect(await comSessao(f.fin.id, () => definirFormaFornecedor(f.transfer.id, forma))).toEqual({ ok: true });
    const [l1] = await linhasDa(f.transfer.id);
    expect(await pagarTransfer(f, cb, l1.id, "500,00")).toEqual({ ok: true });
    const { versaoId } = await negociada(f, transferComCambioNovo("1.000,00"));
    expect((await aplicar(f, versaoId)).ok).toBe(true);
    const conta = await lerConta(f.transfer.id);
    const linhas = await linhasDa(f.transfer.id);
    expect(linhas).toHaveLength(2);
    expect(linhas[1]).toMatchObject({ status: "a_pagar", valorOriginal: 50000n, valorBrlPrevisto: converter(50000n, conta.cambioAplicado!) });
    await ponteFecha(f);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Fornecedor excluído do cadastro depois da venda (revisão geral, item 1)
// ---------------------------------------------------------------------------------------------------------------

describe("aplicar a V2: fornecedor excluído na cotação já vendida", () => {
  beforeEach(limparBanco);

  const MOTIVO = "Cliente pediu desconto no hotel";
  const NAO_ENCONTRADO = { ok: false, erro: "Fornecedor não encontrado" };

  it("hotel pago e Palazzo excluído: a cotação vendida muda de valor, enviada e aprovada; a conta fica (valores), sem reembolso", async () => {
    const { f, cb } = await vendidaCom(false);
    expect(await comSessao(f.fin.id, () => baixarPagamento(f.pagHotel.id, { pagoEm: "2026-11-21", valorOriginalPago: "2.981,76", contaBancariaId: cb }))).toEqual({ ok: true });
    expect(await comSessao(f.d.id, () => excluirFornecedor(f.fornecedores.palazzo))).toEqual({ ok: true });
    const linhasAntes = await linhasDa(f.hotel.id);
    const contasAntes = await contasDaViagem(f.viagemId);

    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const cot = await escolhida(f.hotel.itemId);
    expect(
      await comSessao(f.u.id, () =>
        salvarCotacao(f.hotel.itemId, { moeda: "BRL", valor: "2.800,00", comissao: "4", descontoAVista: "4", fornecedorId: f.fornecedores.palazzo }, cot.id),
      ),
    ).toEqual({ ok: true, id: cot.id });
    const total = (await lerVenda(f.vendaId)).total;
    const e = await comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "Desconto no hotel", valorNegociado: formatarReais(total) }));
    expect(e).toMatchObject({ ok: true });
    const id = (e as { id: string }).id;
    if ((e as { situacao: string }).situacao === "diretor") expect(await comSessao(f.d.id, () => aprovar(id))).toEqual({ ok: true });
    const versao = await lerVersao(id);
    expect(versao.aplicadaEm).not.toBeNull();
    expect((await lerVenda(f.vendaId)).versaoId).toBe(id);

    // A conta do hotel é a mesma, ativa e não retirada; nenhuma conta nova; a linha paga não muda.
    const contas = await contasDaViagem(f.viagemId);
    expect(contas.map((c) => c.id)).toEqual(contasAntes.map((c) => c.id));
    expect(contas.filter((c) => c.itemId === f.hotel.itemId)).toHaveLength(1);
    expect(await lerConta(f.hotel.id)).toMatchObject({ status: "paga", retiradaVersaoId: null, retiradaEm: null, fornecedorId: f.fornecedores.palazzo });
    expect(await linhasDa(f.hotel.id)).toEqual(linhasAntes);
    // Classe "valores": o piso do pago (como no hotel pago sem fornecedor excluído), sem retirada nem reembolso.
    const resumo = versao.aplicacao as ResumoAplicacao;
    expect(resumo.contasRetiradas).toEqual([]);
    expect(resumo.contasCanceladas).toEqual([]);
    expect(resumo.contasCriadas).toEqual([]);
    expect(resumo.pagoAcima).toEqual([{ fornecedor: "Palazzo Hotels", valor: "29376", contaId: f.hotel.id }]);
    expect(await lerConta(f.hotel.id)).toMatchObject({ previstoBrl: 310600n, excessoPagoBrl: 30600n });
    await ponteFecha(f);
  });

  it("Palazzo excluído sem mexer no hotel: a montagem tolera a cotação da versão vigente e a V2 é aplicada", async () => {
    const { f } = await vendidaCom(false);
    expect(await comSessao(f.d.id, () => excluirFornecedor(f.fornecedores.palazzo))).toEqual({ ok: true });
    const contaAntes = await lerConta(f.hotel.id);
    const total = (await lerVenda(f.vendaId)).total;
    const { versaoId } = await negociada(f, nada, { valorNegociado: formatarReais(total - 10000n) });
    const r = await aplicar(f, versaoId);
    expect(r.ok).toBe(true);
    expect(await lerConta(f.hotel.id)).toEqual(contaAntes);
    await ponteFecha(f);
  });

  it("alternativa da versão vigente com fornecedor excluído: escolhida na negociação, o envio recusa e nada é aplicado", async () => {
    const { f } = await vendidaCom(false);
    // V2: o hotel ganha uma alternativa (não escolhida) de outro fornecedor, ativo; a V2 passa a ser a vigente.
    const outro = await fornecedor(f.u.id, "Hotéis Roma", "comissionado", ["Hotelaria"]);
    let alternativa = "";
    const v2 = await negociada(f, async () => {
      const c = await comSessao(f.u.id, () =>
        salvarCotacao(f.hotel.itemId, { moeda: "BRL", valor: "3.106,00", comissao: "4", descontoAVista: "4", fornecedorId: outro }),
      );
      if (!c.ok) throw new Error(c.erro);
      alternativa = c.id;
    });
    expect((await aplicar(f, v2.versaoId)).ok).toBe(true);
    const vendidaHotel = await escolhida(f.hotel.itemId);
    expect(vendidaHotel.fornecedorId).toBe(f.fornecedores.palazzo);

    // O Diretor exclui o fornecedor da alternativa; a negociação nova escolhe a alternativa.
    expect(await comSessao(f.d.id, () => excluirFornecedor(outro))).toEqual({ ok: true });
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    expect(await comSessao(f.u.id, () => escolherCotacao(alternativa))).toEqual({ ok: true });
    const versoesAntes = await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, f.viagemId));
    const contasAntes = json(await contasDaViagem(f.viagemId));
    const vendaAntes = json(await lerVenda(f.vendaId));
    const total = (await lerVenda(f.vendaId)).total;
    const enviar = (valor = total) =>
      comSessao(f.u.id, () => enviarParaAprovacao(f.viagemId, { forma: BOLETO2, alteracao: "Troca de hotel", valorNegociado: formatarReais(valor) }));
    expect(await enviar()).toEqual({ ok: false, erro: MSG_SEM_FORNECEDOR(["Palazzo Barocci (fornecedor excluído do cadastro)"]) });
    expect(await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, f.viagemId))).toHaveLength(versoesAntes.length);
    expect(json(await contasDaViagem(f.viagemId))).toBe(contasAntes);
    expect(json(await lerVenda(f.vendaId))).toBe(vendaAntes);
    // A negociação desta rodada (a da V2 está aplicada) continua aberta, sem versão.
    const abertas = await db.select().from(negociacoes).where(and(eq(negociacoes.viagemId, f.viagemId), eq(negociacoes.situacao, "aberta")));
    expect(abertas.map((n) => n.versaoId)).toEqual([null]);

    // De volta à cotação vendida, a alternativa excluída (não escolhida) não trava o envio (com um desconto, para mudar algo).
    expect(await comSessao(f.u.id, () => escolherCotacao(vendidaHotel.id))).toEqual({ ok: true });
    expect(await enviar(total - 10000n)).toEqual({ ok: true, id: expect.any(String), numero: expect.any(Number), situacao: expect.any(String) });
  });

  it("na mesma negociação: cotação nova ou troca para um fornecedor excluído continua recusada", async () => {
    const { f } = await vendidaCom(false);
    const outro = await fornecedor(f.u.id, "Roma Transfer", "net", ["Transfer"]);
    expect(await comSessao(f.d.id, () => excluirFornecedor(outro))).toEqual({ ok: true });
    expect(await comSessao(f.d.id, () => excluirFornecedor(f.fornecedores.palazzo))).toEqual({ ok: true });
    expect(await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, MOTIVO))).toEqual({ ok: true });
    const antes = await db.select().from(cotacoes).orderBy(asc(cotacoes.id));

    // Cotação nova com o outro fornecedor excluído.
    expect(await comSessao(f.u.id, () => salvarCotacao(f.transfer.itemId, { moeda: "BRL", valor: "4.000,00", fornecedorId: outro }))).toEqual(NAO_ENCONTRADO);
    // A cotação vendida do hotel trocando para outro fornecedor excluído.
    const hotel = await escolhida(f.hotel.itemId);
    expect(await comSessao(f.u.id, () => salvarCotacao(f.hotel.itemId, { moeda: "BRL", valor: "2.800,00", fornecedorId: outro }, hotel.id))).toEqual(NAO_ENCONTRADO);
    // A cotação vendida do transfer (fornecedor ativo) trocando para o Palazzo excluído.
    const transfer = await escolhida(f.transfer.itemId);
    expect(
      await comSessao(f.u.id, () => salvarCotacao(f.transfer.itemId, { moeda: "EUR", valor: "1.000,00", fornecedorId: f.fornecedores.palazzo }, transfer.id)),
    ).toEqual(NAO_ENCONTRADO);
    expect(await db.select().from(cotacoes).orderBy(asc(cotacoes.id))).toEqual(antes);
  });
});

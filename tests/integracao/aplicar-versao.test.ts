// Aplicação da V2 à venda (etapa 4, spec §6.5): venda, parcelas, passageiros e resumo (Task 12).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import type { ResultadoVersao } from "@/domain/aprovacoes";
import { hojeEmCuiaba } from "@/domain/clientes";
import { formatarReais } from "@/domain/dinheiro";
import type { ResumoAplicacao } from "@/domain/negociacao";
import { db } from "@/server/db/client";
import {
  anexos,
  auditoria,
  comissoes,
  contasPagar,
  negociacoes,
  pagamentosFornecedor,
  parcelasReceber,
  pessoas,
  vendas,
  versoesPrecificacao,
  viagemPassageiros,
  viagens,
} from "@/server/db/schema";
import { salvarCliente } from "@/server/actions/clientes";
import { baixarParcela } from "@/server/actions/financeiro-viagem";
import { obterCliente } from "@/server/queries/clientes";
import { roteiroDaViagem } from "@/server/queries/operacao";
import { obterProposta } from "@/server/queries/viagens";
import { travarViagem } from "@/server/trava-viagem";
import { aplicarVersaoNaVendaNa, lerEstadoDaVendaNa } from "@/server/vendas/aplicar-versao";
import { comSessao, limparBanco } from "../helpers/db";
import { negociada } from "../helpers/negociacao";
import { contaBancaria, souza, vendida, type Fixture } from "../helpers/venda";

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
    expect(venda).toEqual({ ...vendaAntes, versaoId, total: novoTotal });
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
    expect(audVenda.at(-1)).toMatchObject({ antes: { versaoId: vendaAntes.versaoId, total: vendaAntes.total.toString() }, depois: { versaoId, total: novoTotal.toString() } });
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
    expect(depois.map((p) => p.vencimento)).toEqual([antes[0].vencimento, antes[1].vencimento, "2027-02-10", "2027-03-10"]);
    const venda = await lerVenda(f.vendaId);
    expect(venda).toMatchObject({ parcelas: 4, forma: { tipo: "boleto", parcelas: 4 } });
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

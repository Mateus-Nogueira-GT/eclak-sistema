// Inventário de acesso (etapa 2 dos ajustes, spec §4): os pontos que não tinham teste próprio. Consultor e
// operacional chamam os caminhos permitidos de uma viagem vendida e conferida, e nada financeiro volta (parcelas,
// recebimentos, contas, comissões, situação de pagamento, taxas, margem, nome e documento da fatura); nos caminhos
// financeiros, a recusa vem antes de qualquer trabalho.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { db } from "@/server/db/client";
import { lancamentos, negociacoes, pessoas, versoesPrecificacao, viagemPassageiros, viagens } from "@/server/db/schema";
import { criarRoteiro } from "@/server/actions/roteiros";
import { criarTarefa } from "@/server/actions/tarefas";
import {
  alternarCategoria,
  baixarEmLote,
  baixarLancamento,
  baixarLinha,
  baixarRepasse,
  cancelarLancamento,
  criarLancamento,
  definirFornecedorCartao,
  desativarContaBancaria,
  desfazerBaixaLancamento,
  desfazerBaixaLinha,
  desfazerRepasse,
  editarLancamento,
  salvarCategoria,
  salvarContaBancaria,
} from "@/server/actions/financeiro";
import { ErroAcesso } from "@/server/auth";
import { listarCategorias, listarContasBancarias, listarLancamentos, obterLancamento } from "@/server/queries/financeiro";
import { listarFornecedores } from "@/server/queries/fornecedores";
import {
  cabecalhoDaViagem,
  dailiesDaViagem,
  listarDailies,
  listarRoteiros,
  listarTarefas,
  roteiroDaViagem,
  tarefasDaViagem,
  viagemPorCodigo,
} from "@/server/queries/operacao";
import { obterPrecificacao, obterProposta } from "@/server/queries/viagens";
import { registrarNegociacao } from "@/server/actions/vendas";
import { msgNegociacaoEmAndamento } from "@/domain/venda-entrada";
import { dataEmCuiaba } from "@/domain/clientes";
import { conferirNegociacao, definirPassageirosDaNegociacao, desistirNegociacao } from "@/server/actions/negociacoes";
import { devolver, enviarParaAprovacao } from "@/server/actions/aprovacoes";
import { compararVersoes, detalheDaConferencia, negociacoesAConferir, nomesDasPessoas, previaDaNegociacao } from "@/server/queries/negociacoes";
import { formatarReais } from "@/domain/dinheiro";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { contaBancaria, vendida, type Fixture } from "../helpers/venda";

const SEM_PERMISSAO = { ok: false, erro: "Sem permissão" };
const CPF = "52998224725";

/** JSON com bigint, para procurar chaves e valores na resposta inteira. */
const json = (x: unknown) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));

/** Chaves financeiras que nenhuma resposta comercial pode ter, em qualquer nível. */
const CHAVES_FINANCEIRAS = [
  "parcelas", "parcelasLancadas", "valor", "valorBrl", "valorBrlPrevisto", "valorOriginal", "valorRecebido",
  "recebido", "aReceber", "valorVendido", "pagoFornecedores", "aPagar", "contas", "pagamentos", "comissoes",
  "comissao", "taxaPrevista", "taxaEfetiva", "margem", "margemVendida", "custo", "imposto", "rateio",
  "estrategico", "faturaNome", "faturaDocumento", "conferidaPor", "conciliadaEm", "vendaACompletar",
];

let x: Fixture;
let op: string;
let codigo: string;

/**
 * Sem chave financeira, sem valor de parcela, sem CPF e sem situação de pagamento.
 * Limite: a checagem de chave olha só `"chave":` no JSON; um valor financeiro sob outro nome de
 * chave, ou dentro de texto livre, só é pego pela checagem dos valores das parcelas e do CPF/situação.
 */
function semDadoFinanceiro(rotulo: string, resposta: unknown) {
  const texto = json(resposta);
  for (const k of CHAVES_FINANCEIRAS) expect([rotulo, texto.includes(`"${k}":`)]).toEqual([rotulo, false]);
  for (const p of x.parcelas) {
    expect([rotulo, texto.includes(`"${p.valor}"`) || texto.includes(`:${p.valor}`)]).toEqual([rotulo, false]);
  }
  expect([rotulo, /52998224725|529\.982\.247-25|Recebendo|Conciliada|conciliad/i.test(texto)]).toEqual([rotulo, false]);
}

beforeAll(async () => {
  await limparBanco();
  x = await vendida();
  op = (await criarUsuarioTeste("operacional")).id;
  // Titular com CPF: o documento existe no banco e não pode sair para o comercial.
  const [{ clienteId }] = await db.select({ clienteId: viagens.clienteId }).from(viagens).where(eq(viagens.id, x.viagemId));
  await db.update(pessoas).set({ cpf: CPF }).where(and(eq(pessoas.clienteId, clienteId), eq(pessoas.titular, true)));
  const r = await comSessao(op, () => criarRoteiro(x.viagemId, { idioma: "italiano", fuso: "Europe/Rome" }));
  if (!r.ok) throw new Error(r.erro);
  const t = await comSessao(x.u.id, () =>
    criarTarefa(x.viagemId, { categoria: "ingressos", dia: "2027-08-16", item: "Trem Veneza > Florença", prazo: { tipo: "dias_antes", dias: 15 }, responsavel: { tipo: "customer_care" } }),
  );
  if (!t.ok) throw new Error(t.erro);
  codigo = (await comSessao(x.u.id, () => cabecalhoDaViagem(x.viagemId)))!.codigo;
}, 120_000);

describe("inventário §4: leituras comerciais da viagem vendida", () => {
  it("29–30: tarefas, roteiros, dailies, cabeçalho e busca por código, como consultor e operacional, sem dado financeiro", async () => {
    for (const [perfil, uid] of [["consultor", x.u.id], ["operacional", op]] as const) {
      const tarefasViagem = await comSessao(uid, () => tarefasDaViagem(x.viagemId));
      expect(tarefasViagem!.tarefas.length).toBeGreaterThan(0);
      const lista = await comSessao(uid, () => listarTarefas({ visao: "todas", situacao: "abertas" }));
      expect(lista.length).toBeGreaterThan(0);
      const roteiro = await comSessao(uid, () => roteiroDaViagem(x.viagemId));
      expect(roteiro!.roteiro).not.toBeNull();
      const roteiros = await comSessao(uid, () => listarRoteiros());
      expect(roteiros.map((l) => l.viagemId)).toContain(x.viagemId);
      const dailiesViagem = await comSessao(uid, () => dailiesDaViagem(x.viagemId));
      const dailies = await comSessao(uid, () => listarDailies());
      const cabecalho = await comSessao(uid, () => cabecalhoDaViagem(x.viagemId));
      expect(cabecalho).toMatchObject({ id: x.viagemId, vendida: true, integracoesNaViagem: null });
      const porCodigo = await comSessao(uid, () => viagemPorCodigo(codigo));
      expect(porCodigo).toEqual({ id: x.viagemId, codigo, cliente: expect.any(String) });
      const respostas = { tarefasViagem, lista, roteiro, roteiros, dailiesViagem, dailies, cabecalho, porCodigo };
      for (const [nome, r] of Object.entries(respostas)) semDadoFinanceiro(`${perfil}: ${nome}`, r);
    }
  });

  it("14 e 19: a proposta traz só o preço de apresentação (total, taxa de serviço, por pessoa e forma)", async () => {
    for (const uid of [x.u.id, op]) {
      const r = await comSessao(uid, () => obterProposta(x.viagemId));
      if (!r.ok) throw new Error(r.erro);
      expect(Object.keys(r.proposta).sort()).toEqual([
        "aprovadaEm", "cliente", "codigo", "desatualizada", "destino", "dias", "fim", "forma", "inicio", "itens",
        "noites", "numeroVersao", "passageiros", "porPessoa", "taxaServico", "total", "validade",
      ]);
      expect(r.proposta.total).toBe(x.parcelas.reduce((s, p) => s + p.valor, 0n));
      expect(r.proposta.forma).toBe("Boleto em 2x");
      for (const i of r.proposta.itens) expect(Object.keys(i).sort()).toEqual(["checkin", "checkout", "cidade", "diarias", "servico", "tipo"]);
      expect(json(r)).not.toMatch(/52998224725|529\.982\.247-25|faturaNome|faturaDocumento|margem|custo/);
    }
  });

  it("13 e 24: a precificação da viagem vendida segue sem a camada estratégica e sem o preço das versões", async () => {
    for (const uid of [x.u.id, op]) {
      const f = (await comSessao(uid, () => obterPrecificacao(x.viagemId)))!;
      expect(f.status).toBe("vendida");
      expect(f).not.toHaveProperty("estrategico");
      for (const v of f.versoes) expect(v).not.toHaveProperty("preco");
      expect(json(f)).not.toMatch(/"(margem|margemVendida|imposto|rateio|regras|parcelas|faturaNome|faturaDocumento)":/);
    }
    expect((await comSessao(x.fin.id, () => obterPrecificacao(x.viagemId)))!.estrategico).toBeTruthy();
  });

  it("25: fornecedores sem mudança: comissão % e tarifa fixa (condições de cotação) para os dois perfis", async () => {
    for (const uid of [x.u.id, op]) {
      const l = await comSessao(uid, () => listarFornecedores());
      const palazzo = l.find((f) => f.id === x.fornecedores.palazzo)!;
      expect(Object.keys(palazzo).sort()).toEqual(["cidade", "comissaoPct", "id", "modalidade", "nome", "tarifaFixa", "tipos"]);
    }
  });
});

describe("inventário (etapa 4): registrar negociação é dos cinco perfis (C4)", () => {
  it("consultor abre a negociação na vendida; o operacional chega à R6 (não ao 'Sem permissão'); sem dado financeiro", async () => {
    const r = await comSessao(x.u.id, () => registrarNegociacao(x.viagemId, "Cliente quer trocar o hotel"));
    expect(r).toEqual({ ok: true });
    semDadoFinanceiro("consultor: registrarNegociacao", r);
    const [n] = await db.select().from(negociacoes).where(eq(negociacoes.viagemId, x.viagemId));
    const r6 = await comSessao(op, () => registrarNegociacao(x.viagemId, "Cliente quer trocar o hotel"));
    expect(r6).toEqual({ ok: false, erro: msgNegociacaoEmAndamento("Teste consultor", dataEmCuiaba(n.abertaEm)) });
    semDadoFinanceiro("operacional: registrarNegociacao", r6);
    // Deixa a fixture como estava (sem negociação em andamento) para os outros testes.
    const d = await comSessao(op, () => desistirNegociacao(x.viagemId));
    expect(d).toEqual({ ok: true });
    semDadoFinanceiro("operacional: desistirNegociacao", d);
    expect(await db.select({ status: viagens.status, notaCliente: viagens.notaCliente }).from(viagens).where(eq(viagens.id, x.viagemId))).toEqual([
      { status: "vendida", notaCliente: null },
    ]);
  });
});

describe("inventário (ajustes da revisão): R1 sem citar a conciliação ao comercial", () => {
  it("consultor e operacional recebem a recusa genérica na viagem conciliada, sem a palavra conciliação nem dado financeiro", async () => {
    const antes = await db.select().from(negociacoes).where(eq(negociacoes.viagemId, x.viagemId));
    await db.update(viagens).set({ conciliadaEm: new Date() }).where(eq(viagens.id, x.viagemId));
    try {
      for (const [perfil, uid] of [["consultor", x.u.id], ["operacional", op]] as const) {
        const r = await comSessao(uid, () => registrarNegociacao(x.viagemId, "Cliente quer trocar o hotel"));
        expect(r).toEqual({ ok: false, erro: "Esta viagem não aceita mais negociação. Fale com o financeiro." });
        semDadoFinanceiro(`${perfil}: registrarNegociacao (conciliada)`, r);
      }
      expect(json(await db.select().from(negociacoes).where(eq(negociacoes.viagemId, x.viagemId)))).toBe(json(antes));
    } finally {
      await db.update(viagens).set({ conciliadaEm: null }).where(eq(viagens.id, x.viagemId));
    }
  });
});

describe("inventário §4: caminhos financeiros recusam os dois perfis", () => {
  it("22: actions e queries de lançamentos, contas, categorias e repasse → 'Sem permissão' ou ErroAcesso, nada gravado", async () => {
    const cb = await contaBancaria(x.fin.id);
    const antes = json(await db.select().from(lancamentos));
    const parcela = x.parcelas[0].id;
    const id = "00000000-0000-4000-8000-000000000000";
    const dados = { lado: "pagar", descricao: "Aluguel", valor: "1.000,00", vencimento: "2027-01-10" };
    for (const uid of [x.u.id, op]) {
      const rs = await comSessao(uid, async () => ({
        criarLancamento: await criarLancamento(dados),
        editarLancamento: await editarLancamento(id, dados, "esta"),
        baixarLancamento: await baixarLancamento(id, { pagoEm: "2026-11-21", contaBancariaId: cb, valorPago: "1.000,00" }),
        desfazerBaixaLancamento: await desfazerBaixaLancamento(id),
        cancelarLancamento: await cancelarLancamento(id, "Lançado por engano", "esta"),
        salvarCategoria: await salvarCategoria({ lado: "pagar", grupo: "X", nome: "Y" }),
        alternarCategoria: await alternarCategoria(id, false),
        salvarContaBancaria: await salvarContaBancaria({ nome: "Z", banco: "", saldoInicial: "0", saldoInicialEm: "2026-01-01" }),
        desativarContaBancaria: await desativarContaBancaria(cb),
        baixarRepasse: await baixarRepasse(parcela, { data: "2026-11-21", valorRepassado: "1,00", contaBancariaId: cb }),
        desfazerRepasse: await desfazerRepasse(parcela),
        definirFornecedorCartao: await definirFornecedorCartao(x.viagemId, x.fornecedores.roma),
        baixarLinha: await baixarLinha("parcela", parcela, {}),
        desfazerBaixaLinha: await desfazerBaixaLinha("parcela", parcela),
        baixarEmLote: await baixarEmLote({ itens: [{ origem: "parcela", id: parcela }], data: "2026-11-21", contaBancariaId: cb }),
      }));
      for (const [nome, r] of Object.entries(rs)) expect([nome, r]).toEqual([nome, SEM_PERMISSAO]);
      await expect(comSessao(uid, () => listarCategorias())).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(uid, () => listarContasBancarias())).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(uid, () => obterLancamento(id))).rejects.toBeInstanceOf(ErroAcesso);
      await expect(
        comSessao(uid, () => listarLancamentos({ lado: "receber", de: "2000-01-01", ate: "2099-12-31", base: "vencimento", pagina: 1 } as Parameters<typeof listarLancamentos>[0])),
      ).rejects.toBeInstanceOf(ErroAcesso);
    }
    expect(json(await db.select().from(lancamentos))).toBe(antes);
  });
});

describe("inventário (etapa 4): negociação e comparação para consultor e operacional (Review Focus 3)", () => {
  /** Chaves de margem, custo, imposto, taxa e limite que nenhuma resposta comercial tem, em qualquer nível. */
  const PROIBIDAS = ["custo", "imposto", "taxa", "final", "finalPct", "margemMinimaPct", "margem", "estrategico", "resultado", "aplicacao", "preco"];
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
  function varrer(rotulo: string, resposta: unknown) {
    expect([rotulo, [...chaves(resposta)].filter((k) => PROIBIDAS.includes(k))]).toEqual([rotulo, []]);
    expect([rotulo, /R\$/.test(json(resposta))]).toEqual([rotulo, false]);
  }

  it("registrar, passageiros, desistir e enviar na negociação; comparar versões: nenhuma chave de margem; os caminhos financeiros recusam antes de qualquer trabalho", async () => {
    const pax = (await db.select({ id: viagemPassageiros.pessoaId }).from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, x.viagemId))).map((p) => p.id);
    const motivo = "Cliente quer trocar o passeio do Coliseu";
    const respostas: [string, unknown][] = [];
    respostas.push(["consultor: registrarNegociacao", await comSessao(x.u.id, () => registrarNegociacao(x.viagemId, motivo))]);
    respostas.push(["consultor: definirPassageirosDaNegociacao", await comSessao(x.u.id, () => definirPassageirosDaNegociacao(x.viagemId, pax))]);
    respostas.push(["consultor: desistirNegociacao", await comSessao(x.u.id, () => desistirNegociacao(x.viagemId))]);
    respostas.push(["operacional: registrarNegociacao", await comSessao(op, () => registrarNegociacao(x.viagemId, motivo))]);
    respostas.push(["operacional: definirPassageirosDaNegociacao", await comSessao(op, () => definirPassageirosDaNegociacao(x.viagemId, pax))]);
    for (const [, r] of respostas) expect(r).toEqual({ ok: true });

    // Envio na negociação (a fixture tem custo fixo: a margem final fica abaixo da mínima e vai ao Diretor, N17).
    const [v1] = await db.select({ resultado: versoesPrecificacao.resultado }).from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, x.viagemId));
    const total = BigInt((v1.resultado as { precoCliente: string }).precoCliente);
    const dados = { forma: { tipo: "boleto" as const, parcelas: 2 }, alteracao: "Pedido do cliente", valorNegociado: formatarReais(total - 10000n) };
    const eOp = await comSessao(op, () => enviarParaAprovacao(x.viagemId, dados));
    expect(Object.keys(eOp).sort()).toEqual(["id", "numero", "ok", "situacao"]);
    expect(eOp).toMatchObject({ ok: true, numero: 2, situacao: "diretor" });
    respostas.push(["operacional: enviarParaAprovacao", eOp]);
    expect(await comSessao(x.d.id, () => devolver((eOp as { id: string }).id, "Rever o valor com o cliente"))).toEqual({ ok: true });
    const eCons = await comSessao(x.u.id, () => enviarParaAprovacao(x.viagemId, { ...dados, valorNegociado: formatarReais(total - 5000n) }));
    expect(Object.keys(eCons).sort()).toEqual(["id", "numero", "ok", "situacao"]);
    expect(eCons).toMatchObject({ ok: true, numero: 3, situacao: "diretor" });
    respostas.push(["consultor: enviarParaAprovacao", eCons]);

    for (const [perfil, uid] of [["consultor", x.u.id], ["operacional", op]] as const) {
      for (const [de, para] of [[1, 2], [1, 3], [2, 3]]) {
        const c = await comSessao(uid, () => compararVersoes(x.viagemId, de, para));
        expect(c).not.toBeNull();
        expect(c).not.toHaveProperty("estrategico");
        respostas.push([`${perfil}: compararVersoes(${de}, ${para})`, c]);
      }
    }
    for (const [rotulo, r] of respostas) {
      varrer(rotulo, r);
      // Na comparação, o "por pessoa" da V1 (preço de apresentação, visível a todos) coincide com o valor de uma
      // parcela da fixture (boleto 2x, 2 passageiros): a varredura das parcelas roda sem ele.
      const semPorPessoa = rotulo.includes("compararVersoes") ? JSON.parse(json(r), (k, v) => (k === "porPessoa" ? undefined : v)) : r;
      semDadoFinanceiro(rotulo, semPorPessoa);
    }

    // Conferência, prévia e lista: recusados antes de qualquer trabalho (nada lido além do perfil, nada gravado).
    const versaoId = (eCons as { id: string }).id;
    const antes = json(await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, x.viagemId)));
    for (const uid of [x.u.id, op]) {
      expect(await comSessao(uid, () => conferirNegociacao(versaoId, { nota: "Conferido" }))).toEqual(SEM_PERMISSAO);
      await expect(comSessao(uid, () => previaDaNegociacao(x.viagemId))).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(uid, () => previaDaNegociacao(x.viagemId, versaoId))).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(uid, () => negociacoesAConferir("a_conferir"))).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(uid, () => negociacoesAConferir("conferidas"))).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(uid, () => detalheDaConferencia(versaoId))).rejects.toBeInstanceOf(ErroAcesso);
      // Ids inválidos: a recusa vem antes da validação.
      await expect(comSessao(uid, () => previaDaNegociacao("x"))).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(uid, () => detalheDaConferencia("x"))).rejects.toBeInstanceOf(ErroAcesso);
      await expect(comSessao(uid, () => nomesDasPessoas([]))).rejects.toBeInstanceOf(ErroAcesso);
    }
    expect(json(await db.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, x.viagemId)))).toBe(antes);
  }, 120_000);
});

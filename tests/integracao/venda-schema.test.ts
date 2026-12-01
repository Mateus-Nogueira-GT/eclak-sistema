import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { MOTIVO_NOVA_FORMA_PADRAO } from "@/domain/negociacao";
import { sql } from "@/server/db/client";
import { criarUsuarioTeste, limparBanco } from "../helpers/db";

describe("esquema da venda: restrições", () => {
  let viagemId: string;
  let versaoId: string;
  let usuarioId: string;

  beforeEach(async () => {
    await limparBanco();
    const u = await criarUsuarioTeste("diretor");
    usuarioId = u.id;
    const [c] = await sql`insert into clientes (grupo, tipo, filial, telefone) values ('G', 'familia', 'Rondonópolis', '66999999999') returning id`;
    const [v] = await sql`insert into viagens (cliente_id, seq, destino, inicio, fim, filial, consultor_id) values (${c.id}, 1, 'X', '2027-08-14', '2027-09-01', 'Rondonópolis', ${u.id}) returning id, internacional, status`;
    expect(v.internacional).toBe(true);
    viagemId = v.id;
    const [r] = await sql`insert into regras_versoes (valores) values ('{}') returning id`;
    const [ver] = await sql`insert into versoes_precificacao (viagem_id, numero, snapshot, preco, forma, dias, regras_versao_id, rateio, resultado, enviado_por) values (${v.id}, 1, '{}', 1, '{}', 1, ${r.id}, 'pax', '{}', ${u.id}) returning id`;
    versaoId = ver.id;
  });

  const inserirVenda = (doc: string | null, total = 100n) =>
    sql`insert into vendas (viagem_id, versao_id, versao_inicial_id, aceite_em, forma, parcelas, primeiro_vencimento, total, fatura_nome, fatura_documento, criado_por)
        values (${viagemId}, ${versaoId}, ${versaoId}, '2027-01-01', '{}', 1, '2027-02-01', ${total}, 'N', ${doc}, ${usuarioId})`;

  it("aceita status vendida na viagem", async () => {
    await sql`update viagens set status = 'vendida' where id = ${viagemId}`;
  });

  it("aceita CPF e CNPJ só com dígitos", async () => {
    await inserirVenda("12345678901");
  });

  it("recusa documento com máscara ou tamanho errado", async () => {
    await expect(inserirVenda("123.456.789-01")).rejects.toThrow(/vendas_fatura_documento/);
    await expect(inserirVenda("1234567890")).rejects.toThrow(/vendas_fatura_documento/);
  });

  it("permite uma venda a completar e exige documento e nome ao conferir", async () => {
    await inserirVenda(null);
    await sql`update vendas set fatura_nome = null where viagem_id = ${viagemId}`;
    await expect(sql`update vendas set conferida_em = now() where viagem_id = ${viagemId}`).rejects.toThrow(/vendas_conferida_completa/);
    await expect(sql`update vendas set conferida_por = ${usuarioId} where viagem_id = ${viagemId}`).rejects.toThrow(/vendas_conferida_por/);
    await sql`update vendas set fatura_nome = 'N', fatura_documento = '12345678901', conferida_em = now(), conferida_por = ${usuarioId}
      where viagem_id = ${viagemId}`;
  });

  it("o backfill usa a data de criação para a venda anterior e deixa o autor nulo", async () => {
    const migracao = readFileSync(new URL("../../drizzle/0064_vendas_conferencia.sql", import.meta.url), "utf8");
    const backfill = migracao.split("--> statement-breakpoint")
      .map((trecho) => trecho.split("\n").find((linha) => linha.startsWith('UPDATE "vendas"')))
      .find((linha) => linha !== undefined);
    if (!backfill) throw new Error("Backfill ausente na migração 0064");
    await sql.begin(async (tx) => {
      // O nome temporário faz o UPDATE da migração operar sobre uma venda anterior isolada da tabela real.
      await tx`create temp table vendas (criado_em timestamptz not null, conferida_em timestamptz, conferida_por uuid) on commit drop`;
      await tx`insert into vendas (criado_em) values ('2026-10-10T12:00:00Z')`;
      await tx.unsafe(backfill);
      const [venda] = await tx`select conferida_em = criado_em as data_preservada, conferida_por from vendas`;
      expect(venda).toMatchObject({ data_preservada: true, conferida_por: null });
    });
  });

  it("recusa total negativo", async () => {
    await expect(inserirVenda("12345678901", -1n)).rejects.toThrow(/vendas_total_nao_negativo/);
  });

  it("recusa segunda venda da mesma viagem", async () => {
    await inserirVenda("12345678901");
    await expect(inserirVenda("12345678000199")).rejects.toThrow(/vendas_viagem_unico/);
  });
});

describe("esquema da negociação: restrições", () => {
  let viagemId: string;
  let vendaId: string;
  let usuarioId: string;
  let regrasId: string;
  let versaoId: string;
  let itemId: string;
  let cotacaoId: string;
  let numero: number;

  beforeEach(async () => {
    await limparBanco();
    const u = await criarUsuarioTeste("diretor");
    usuarioId = u.id;
    const [c] = await sql`insert into clientes (grupo, tipo, filial, telefone) values ('G', 'familia', 'Rondonópolis', '66999999999') returning id`;
    const [v] = await sql`insert into viagens (cliente_id, seq, destino, inicio, fim, filial, consultor_id) values (${c.id}, 1, 'X', '2027-08-14', '2027-09-01', 'Rondonópolis', ${u.id}) returning id`;
    viagemId = v.id;
    const [r] = await sql`insert into regras_versoes (valores) values ('{}') returning id`;
    regrasId = r.id;
    numero = 0;
    versaoId = (await inserirVersao({})).id;
    const [venda] = await sql`insert into vendas (viagem_id, versao_id, versao_inicial_id, aceite_em, forma, parcelas, primeiro_vencimento, total, criado_por)
      values (${viagemId}, ${versaoId}, ${versaoId}, '2027-01-01', '{}', 1, '2027-02-01', 100, ${usuarioId}) returning id`;
    vendaId = venda.id;
    const [i] = await sql`insert into itens_viagem (viagem_id, ordem, tipo, servico) values (${viagemId}, 1, 'Hotelaria', 'Hotel') returning id`;
    itemId = i.id;
    const [cot] = await sql`insert into cotacoes (item_id, valor_original, valor_brl) values (${itemId}, 100, 100) returning id`;
    cotacaoId = cot.id;
  });

  type Campos = {
    tipo?: string;
    motivo?: string | null;
    status?: string;
    aprovadaAutomaticamente?: boolean;
    decididoPor?: string | null;
    decididoEm?: string | null;
    conferidaPor?: string | null;
    conferidaEm?: string | null;
    resultado?: Record<string, unknown>;
    alteracao?: string | null;
  };
  const inserirVersao = async (x: Campos) => {
    numero += 1;
    const [ver] = await sql`
      insert into versoes_precificacao (viagem_id, numero, snapshot, preco, forma, dias, regras_versao_id, rateio, resultado, enviado_por,
        tipo, motivo, status, aprovada_automaticamente, decidido_por, decidido_em, conferida_por, conferida_em, alteracao)
      values (${viagemId}, ${numero}, '{}', 1, '{}', 1, ${regrasId}, 'pax', ${JSON.stringify(x.resultado ?? {})}::jsonb, ${usuarioId},
        ${x.tipo ?? "revisao_interna"}, ${x.motivo ?? null}, ${x.status ?? "aguardando"}, ${x.aprovadaAutomaticamente ?? false},
        ${x.decididoPor ?? null}, ${x.decididoEm ?? null}, ${x.conferidaPor ?? null}, ${x.conferidaEm ?? null}, ${x.alteracao ?? null})
      returning id`;
    return ver as { id: string };
  };
  const codigo = async (p: Promise<unknown>) => {
    try {
      await p;
      return "ok";
    } catch (e) {
      return (e as { code?: string }).code;
    }
  };

  it("negociação com o cliente exige motivo de 1 a 1000 caracteres", async () => {
    expect(await codigo(inserirVersao({ tipo: "negociacao_cliente", motivo: null }))).toBe("23514");
    expect(await codigo(inserirVersao({ tipo: "negociacao_cliente", motivo: "" }))).toBe("23514");
    expect(await codigo(inserirVersao({ tipo: "negociacao_cliente", motivo: "x".repeat(1001) }))).toBe("23514");
    expect(await codigo(inserirVersao({ tipo: "negociacao_cliente", motivo: "Cliente pediu desconto" }))).toBe("ok");
    expect(await codigo(inserirVersao({ tipo: "revisao_interna", motivo: null }))).toBe("ok");
  });

  it("aprovada automaticamente exige status aprovada, sem decisor e com data", async () => {
    const base = { tipo: "negociacao_cliente", motivo: "Cliente pediu desconto", aprovadaAutomaticamente: true };
    expect(await codigo(inserirVersao({ ...base, status: "aguardando" }))).toBe("23514");
    expect(await codigo(inserirVersao({ ...base, status: "aprovada", decididoPor: usuarioId, decididoEm: "2027-01-01T12:00:00Z" }))).toBe("23514");
    expect(await codigo(inserirVersao({ ...base, status: "aprovada" }))).toBe("23514");
    expect(await codigo(inserirVersao({ ...base, status: "aprovada", decididoEm: "2027-01-01T12:00:00Z" }))).toBe("ok");
  });

  it("conferida_por exige conferida_em; conferida_em sozinha é aceita (negociações antigas)", async () => {
    expect(await codigo(inserirVersao({ conferidaPor: usuarioId }))).toBe("23514");
    expect(await codigo(inserirVersao({ conferidaEm: "2027-01-01T12:00:00Z" }))).toBe("ok");
    expect(await codigo(inserirVersao({ conferidaPor: usuarioId, conferidaEm: "2027-01-01T12:00:00Z" }))).toBe("ok");
  });

  it("aplicada exige venda e a nota da conferência tem até 500 caracteres", async () => {
    const { id } = await inserirVersao({});
    expect(await codigo(sql`update versoes_precificacao set aplicada_em = now(), aplicada_por = ${usuarioId} where id = ${id}`)).toBe("23514");
    expect(await codigo(sql`update versoes_precificacao set venda_id = ${vendaId}, aplicada_em = now(), aplicada_por = ${usuarioId} where id = ${id}`)).toBe("ok");
    expect(await codigo(sql`update versoes_precificacao set nota_conferencia = ${"x".repeat(501)} where id = ${id}`)).toBe("23514");
    expect(await codigo(sql`update versoes_precificacao set nota_conferencia = ${"x".repeat(500)} where id = ${id}`)).toBe("ok");
  });

  it("a venda grava a versão inicial (obrigatória)", async () => {
    await sql`delete from vendas`;
    expect(await codigo(sql`insert into vendas (viagem_id, versao_id, aceite_em, forma, parcelas, primeiro_vencimento, total, criado_por)
      values (${viagemId}, ${versaoId}, '2027-01-01', '{}', 1, '2027-02-01', 100, ${usuarioId})`)).toBe("23502");
  });

  const inserirConta = () =>
    sql`insert into contas_pagar (viagem_id, item_id, cotacao_id, descricao, moeda, valor_original, previsto_venda_brl, previsto_brl, comissao_tipo, comissao_tipo_venda)
        values (${viagemId}, ${itemId}, ${cotacaoId}, 'Hotel', 'BRL', 100, 100, 100, 'descontada', 'descontada') returning id`;

  it("uma conta vigente por item; a retirada na negociação libera o item", async () => {
    const [primeira] = await inserirConta();
    expect(await codigo(inserirConta())).toBe("23505");
    await sql`update contas_pagar set retirada_versao_id = ${versaoId}, retirada_em = now() where id = ${primeira.id}`;
    expect(await codigo(inserirConta())).toBe("ok");
  });

  const inserirNegociacao = (situacao: string) =>
    sql`insert into negociacoes (viagem_id, venda_id, motivo, situacao, foto, aberta_por, encerrada_por, encerrada_em)
        values (${viagemId}, ${vendaId}, 'Cliente pediu desconto', ${situacao}, '{"itens":[]}', ${usuarioId},
          ${situacao === "aplicada" || situacao === "desistida" ? usuarioId : null},
          ${situacao === "aplicada" || situacao === "desistida" ? new Date().toISOString() : null})`;

  it("uma negociação em andamento por viagem", async () => {
    await inserirNegociacao("aberta");
    expect(await codigo(inserirNegociacao("aberta"))).toBe("23505");
    expect(await codigo(inserirNegociacao("enviada"))).toBe("23505");
    await sql`delete from negociacoes`;
    await inserirNegociacao("aplicada");
    expect(await codigo(inserirNegociacao("aberta"))).toBe("ok");
  });

  it("negociação: motivo de 10 a 1000 e encerrada_em só quando aplicada ou desistida", async () => {
    const com = (motivo: string, situacao: string, encerradaEm: string | null) =>
      sql`insert into negociacoes (viagem_id, venda_id, motivo, situacao, foto, aberta_por, encerrada_em)
          values (${viagemId}, ${vendaId}, ${motivo}, ${situacao}, '{"itens":[]}', ${usuarioId}, ${encerradaEm})`;
    expect(await codigo(com("curto", "aplicada", "2027-01-01T12:00:00Z"))).toBe("23514");
    expect(await codigo(com("x".repeat(1001), "aplicada", "2027-01-01T12:00:00Z"))).toBe("23514");
    expect(await codigo(com("Cliente pediu desconto", "aberta", "2027-01-01T12:00:00Z"))).toBe("23514");
    expect(await codigo(com("Cliente pediu desconto", "desistida", null))).toBe("23514");
    expect(await codigo(com("Cliente pediu desconto", "desistida", "2027-01-01T12:00:00Z"))).toBe("ok");
  });

  it("a migração de dados marca as versões de nova forma como negociação já conferida", async () => {
    const migracao = readdirSync(new URL("../../drizzle/", import.meta.url)).find((f) => /^\d{4}_negociacao\.sql$/.test(f));
    if (!migracao) throw new Error("Migração _negociacao ausente");
    const texto = readFileSync(new URL(`../../drizzle/${migracao}`, import.meta.url), "utf8");
    const updates = texto.split("--> statement-breakpoint")
      .map((trecho) => trecho.split("\n").filter((linha) => !linha.startsWith("--")).join("\n").trim())
      .filter((trecho) => trecho.startsWith('UPDATE "versoes_precificacao"'));
    expect(updates).toHaveLength(1);

    // Estado de antes da migração: tudo com os defaults (revisão interna, sem motivo, sem conferência).
    const longa = await inserirVersao({ resultado: { origem: "nova_forma" }, alteracao: "a".repeat(1500) });
    const curta = await inserirVersao({ resultado: { origem: "nova_forma" }, alteracao: "Cliente prefere cartão em 6x" });
    const vazia = await inserirVersao({ resultado: { origem: "nova_forma" }, alteracao: "  " });
    const nula = await inserirVersao({ resultado: { origem: "nova_forma" }, alteracao: null });
    const comum = await inserirVersao({ resultado: {}, alteracao: "Troca de hotel" });
    for (const u of updates) await sql.unsafe(u);

    const linhas = await sql<{ id: string; tipo: string; motivo: string | null; conferida_em: Date | null; conferida_por: string | null }[]>`
      select id, tipo, motivo, conferida_em, conferida_por from versoes_precificacao`;
    const de = (id: string) => linhas.find((l) => l.id === id)!;
    expect(de(longa.id)).toMatchObject({ tipo: "negociacao_cliente", motivo: "a".repeat(1000), conferida_por: null });
    expect(de(curta.id)).toMatchObject({ tipo: "negociacao_cliente", motivo: "Cliente prefere cartão em 6x", conferida_por: null });
    expect(de(vazia.id)).toMatchObject({ tipo: "negociacao_cliente", motivo: MOTIVO_NOVA_FORMA_PADRAO, conferida_por: null });
    expect(de(nula.id)).toMatchObject({ tipo: "negociacao_cliente", motivo: MOTIVO_NOVA_FORMA_PADRAO, conferida_por: null });
    for (const v of [longa, curta, vazia, nula]) expect(de(v.id).conferida_em).not.toBeNull();
    expect(de(comum.id)).toMatchObject({ tipo: "revisao_interna", motivo: null, conferida_em: null, conferida_por: null });
    expect(de(versaoId)).toMatchObject({ tipo: "revisao_interna", motivo: null, conferida_em: null });
  });
});

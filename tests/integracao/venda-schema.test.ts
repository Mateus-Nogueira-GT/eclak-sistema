import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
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
    sql`insert into vendas (viagem_id, versao_id, aceite_em, forma, parcelas, primeiro_vencimento, total, fatura_nome, fatura_documento, criado_por)
        values (${viagemId}, ${versaoId}, '2027-01-01', '{}', 1, '2027-02-01', ${total}, 'N', ${doc}, ${usuarioId})`;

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

import { beforeEach, describe, expect, it } from "vitest";
import { db, sql } from "@/server/db/client";
import { chatAcoes, chatAnexos, clientes, tarefas, viagens } from "@/server/db/schema";
import { criarUsuarioTeste, limparBanco } from "../helpers/db";

describe("schema chat_acoes e chat_anexos", () => {
  let usuarioId: string;
  let viagemId: string;

  beforeEach(async () => {
    await limparBanco();
    const u = await criarUsuarioTeste("diretor");
    usuarioId = u.id;
    const [c] = await db
      .insert(clientes)
      .values({ grupo: "Família Teste", tipo: "familia", filial: "Rondonópolis", telefone: "66999999999" })
      .returning();
    const [v] = await db
      .insert(viagens)
      .values({
        clienteId: c.id,
        seq: 1,
        destino: "Itália",
        inicio: "2027-08-14",
        fim: "2027-09-01",
        filial: "Rondonópolis",
        consultorId: u.id,
      })
      .returning();
    viagemId = v.id;
  });

  it("recusa tipo fora da lista de ferramentas permitidas", async () => {
    await expect(
      sql`insert into chat_acoes (usuario_id, tipo, viagem_id, alvo, dados, expira_em)
          values (${usuarioId}, 'trello_apagar', ${viagemId}, '{}', '{}', now() + interval '15 minutes')`,
    ).rejects.toThrow();
    await expect(
      sql`insert into chat_acoes (usuario_id, tipo, viagem_id, alvo, dados, expira_em)
          values (${usuarioId}, 'financeiro_baixar', ${viagemId}, '{}', '{}', now() + interval '15 minutes')`,
    ).rejects.toThrow();
  });

  // Os checks do banco ainda listam os tipos do Trello (removido em 04/12/2026) + Drive + as 11 ações do sistema (0077).
  it("aceita viagem_id nulo só nos tipos sem viagem e exige viagem_id nas demais", async () => {
    const expiraEm = new Date(Date.now() + 15 * 60_000);
    for (const tipoSemViagem of [
      "trello_criar_cartao",
      "sistema_criar_comunicado",
      "sistema_resolver_comunicado",
      "sistema_criar_viagem",
      "sistema_criar_fornecedor",
    ]) {
      const [criada] = await db
        .insert(chatAcoes)
        .values({ usuarioId, tipo: tipoSemViagem, viagemId: null, alvo: {}, dados: {}, expiraEm })
        .returning();
      expect(criada.situacao).toBe("pendente");
      expect(criada.viagemId).toBeNull();

      await expect(
        db.insert(chatAcoes).values({ usuarioId, tipo: tipoSemViagem, viagemId, alvo: {}, dados: {}, expiraEm }),
      ).rejects.toThrow();
    }

    for (const tipoComViagem of [
      "drive_criar_pasta",
      "sistema_criar_tarefa",
      "sistema_concluir_tarefa",
      "sistema_atribuir_tarefa",
      "sistema_gerar_daily",
      "sistema_marcar_daily",
      "sistema_adicionar_servico",
      "sistema_registrar_negociacao",
    ]) {
      const [criada] = await db
        .insert(chatAcoes)
        .values({ usuarioId, tipo: tipoComViagem, viagemId, alvo: {}, dados: {}, expiraEm })
        .returning();
      expect(criada.viagemId).toBe(viagemId);

      await expect(
        db.insert(chatAcoes).values({ usuarioId, tipo: tipoComViagem, viagemId: null, alvo: {}, dados: {}, expiraEm }),
      ).rejects.toThrow();
    }

    await expect(
      db.insert(chatAcoes).values({
        usuarioId,
        tipo: "trello_comentar",
        viagemId: null,
        alvo: { cartaoId: "c1", cartao: "ECL-0001-01" },
        dados: { texto: "Oi" },
        expiraEm,
      }),
    ).rejects.toThrow();
  });

  it("exige expira_em obrigatório em chat_acoes", async () => {
    await expect(
      sql`insert into chat_acoes (usuario_id, tipo, viagem_id, alvo, dados)
          values (${usuarioId}, 'trello_criar_cartao', null, '{}', '{}')`,
    ).rejects.toThrow();
  });

  it("chat_anexos exige tamanho entre 1 e 5.242.880 bytes", async () => {
    const expiraEm = new Date(Date.now() + 60 * 60_000);
    const [ok] = await db
      .insert(chatAnexos)
      .values({
        usuarioId,
        nome: "voucher.pdf",
        mime: "application/pdf",
        tamanho: 5_242_880,
        caminho: `chat/${usuarioId}/a1`,
        expiraEm,
      })
      .returning();
    expect(ok.tamanho).toBe(5_242_880);

    await expect(
      db.insert(chatAnexos).values({
        usuarioId,
        nome: "grande.pdf",
        mime: "application/pdf",
        tamanho: 5_242_881,
        caminho: `chat/${usuarioId}/a2`,
        expiraEm,
      }),
    ).rejects.toThrow();

    await expect(
      db.insert(chatAnexos).values({
        usuarioId,
        nome: "vazio.pdf",
        mime: "application/pdf",
        tamanho: 0,
        caminho: `chat/${usuarioId}/a3`,
        expiraEm,
      }),
    ).rejects.toThrow();
  });

  it("tarefas_viagem_ordem_ativa_unica recusa duas tarefas ativas com mesma ordem na viagem", async () => {
    await db.insert(tarefas).values({ viagemId, categoria: "conferir", item: "Primeira", ordem: 1 });
    await expect(
      db.insert(tarefas).values({ viagemId, categoria: "conferir", item: "Duplicada", ordem: 1 }),
    ).rejects.toThrow();
    // Tarefa excluída não colide no índice parcial
    await db.insert(tarefas).values({
      viagemId,
      categoria: "conferir",
      item: "Excluída",
      ordem: 1,
      excluidoEm: new Date(),
    });
  });
});

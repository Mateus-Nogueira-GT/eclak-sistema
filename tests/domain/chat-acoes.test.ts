import { describe, expect, it } from "vitest";
import {
  ehTipoAcaoChat,
  ENTRADAS_ACAO,
  EXECUTANDO_PRESO_MIN,
  linhasDaAcao,
  MAX_ANEXOS_ESPERANDO,
  MAX_PROPOSTAS_POR_PERGUNTA,
  MSG_TAMANHO_ANEXO_CHAT,
  MSG_ACAO_INDISPONIVEL,
  nomeNoDrive,
  resumoDaAcao,
  SITUACOES_ACAO_CHAT,
  TAMANHO_MAXIMO_ANEXO_CHAT,
  TIPOS_ACAO_CHAT,
  tituloDaAcao,
  VALIDADE_ANEXO_MIN,
  VALIDADE_PROPOSTA_MIN,
} from "@/domain/chat-acoes";

describe("constantes de chat-acoes", () => {
  it("limites e enums seguem o spec", () => {
    expect(TIPOS_ACAO_CHAT).toEqual([
      "drive_enviar_arquivo",
      "drive_criar_pasta",
      "drive_renomear",
      "drive_mover",
    ]);
    expect(SITUACOES_ACAO_CHAT).toEqual(["pendente", "executando", "feita", "falhou", "cancelada", "expirada"]);
    expect(VALIDADE_PROPOSTA_MIN).toBe(15);
    expect(VALIDADE_ANEXO_MIN).toBe(60);
    expect(EXECUTANDO_PRESO_MIN).toBe(2);
    expect(MAX_PROPOSTAS_POR_PERGUNTA).toBe(3);
    expect(MAX_ANEXOS_ESPERANDO).toBe(3);
    expect(TAMANHO_MAXIMO_ANEXO_CHAT).toBe(5 * 1024 * 1024);
    expect(MSG_TAMANHO_ANEXO_CHAT).toBe("O arquivo passa de 5 MB");
  });
});

describe("nomeNoDrive", () => {
  it("apara espaços e aceita nome válido", () => {
    expect(nomeNoDrive("  Voucher.pdf ")).toBe("Voucher.pdf");
    expect(nomeNoDrive("Hotel Roma — 2026.pdf")).toBe("Hotel Roma — 2026.pdf");
  });

  it.each(["a/b", "a\\b", "", "   ", "a\u0000", "a\nb", "a\tb", "a\u007fb", ".", ".."])(
    "recusa %j",
    (valor) => {
      expect(nomeNoDrive(valor)).toBeNull();
    },
  );
});

describe("ações antigas do Trello (removido em 04/12/2026)", () => {
  it("tipo trello_* gravado no banco não é tipo conhecido nem tem entrada (a execução recusa)", () => {
    for (const tipo of [
      "trello_comentar",
      "trello_marcar_item",
      "trello_adicionar_item",
      "trello_mover_cartao",
      "trello_definir_prazo",
      "trello_criar_cartao",
    ]) {
      expect(ehTipoAcaoChat(tipo)).toBe(false);
      expect(Object.hasOwn(ENTRADAS_ACAO, tipo)).toBe(false);
    }
    expect(ehTipoAcaoChat("")).toBe(false);
    expect(ehTipoAcaoChat(null)).toBe(false);
    for (const tipo of TIPOS_ACAO_CHAT) expect(ehTipoAcaoChat(tipo)).toBe(true);
    expect(MSG_ACAO_INDISPONIVEL).toBe("Esta ação não está mais disponível. Peça de novo.");
  });
});

describe("ENTRADAS_ACAO", () => {
  it("valida as ações e recusa chaves extras", () => {
    expect(ENTRADAS_ACAO.drive_enviar_arquivo.safeParse({ viagem: "ECL-0001-01", anexo: "a1", destino: "publico", nome: "" }).success).toBe(true);
    expect(ENTRADAS_ACAO.drive_enviar_arquivo.safeParse({ viagem: "ECL-0001-01", anexo: "a1", destino: "interno" }).success).toBe(true);
    expect(ENTRADAS_ACAO.drive_criar_pasta.safeParse({ viagem: "ECL-0001-01", dentroDe: "publico", nome: "Vouchers" }).success).toBe(true);
    expect(ENTRADAS_ACAO.drive_criar_pasta.safeParse({ viagem: "ECL-0001-01", dentroDe: "publico", nome: "a".repeat(121) }).success).toBe(false);
    expect(ENTRADAS_ACAO.drive_criar_pasta.safeParse({ viagem: "ECL-0001-01", dentroDe: "publico", nome: "a/b" }).success).toBe(false);
    expect(ENTRADAS_ACAO.drive_renomear.safeParse({ arquivo: "f1", nome: "Novo.pdf" }).success).toBe(true);
    expect(ENTRADAS_ACAO.drive_renomear.safeParse({ arquivo: "f1", nome: "a\\b" }).success).toBe(false);
    expect(ENTRADAS_ACAO.drive_mover.safeParse({ arquivo: "f1", destino: "interno" }).success).toBe(true);
    expect(ENTRADAS_ACAO.drive_mover.safeParse({ arquivo: "f1", destino: "interno", extra: true }).success).toBe(false);
  });
});

describe("tituloDaAcao, linhasDaAcao e resumoDaAcao", () => {
  it("monta título, linhas e resumo para todas as 4 ações", () => {
    expect(tituloDaAcao("drive_enviar_arquivo")).toBe("Enviar arquivo ao Drive");
    expect(tituloDaAcao("drive_mover")).toBe("Mover no Drive");
    expect(resumoDaAcao("drive_criar_pasta", { viagem: "ECL-0021-01", dentroDe: "Público" })).toBe(
      "Pasta criada em Público (ECL-0021-01)",
    );

    expect(
      linhasDaAcao("drive_enviar_arquivo", { viagem: "ECL-0021-01", pasta: "Público", tamanho: "120 KB" }, { nome: "voucher.pdf" }),
    ).toEqual([
      ["Viagem", "ECL-0021-01"],
      ["Pasta", "Público"],
      ["Arquivo", "voucher.pdf"],
      ["Tamanho", "120 KB"],
    ]);

    expect(linhasDaAcao("drive_criar_pasta", { viagem: "ECL-0021-01", dentroDe: "Público" }, { nome: "Vouchers" })).toEqual([
      ["Viagem", "ECL-0021-01"],
      ["Dentro de", "Público"],
      ["Nova pasta", "Vouchers"],
    ]);

    expect(linhasDaAcao("drive_renomear", { viagem: "ECL-0021-01", arquivo: "doc.pdf" }, { nome: "voucher-roma.pdf" })).toEqual([
      ["Viagem", "ECL-0021-01"],
      ["Arquivo", "doc.pdf"],
      ["Novo nome", "voucher-roma.pdf"],
    ]);

    expect(
      linhasDaAcao("drive_mover", { viagem: "ECL-0021-01", arquivo: "voucher.pdf", de: "Uso interno", para: "Público" }, {}),
    ).toEqual([
      ["Viagem", "ECL-0021-01"],
      ["Arquivo", "voucher.pdf"],
      ["De", "Uso interno"],
      ["Para", "Público"],
    ]);

    for (const tipo of TIPOS_ACAO_CHAT) {
      expect(tituloDaAcao(tipo).length).toBeGreaterThan(0);
      expect(resumoDaAcao(tipo, { viagem: "ECL-0021-01", pasta: "Público", dentroDe: "Público", para: "Público" }).length).toBeGreaterThan(0);
    }
  });
});

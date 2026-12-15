import { describe, expect, it } from "vitest";
import {
  DOMINIOS_LINK_CHAT,
  historicoParaEnviar,
  MAX_CARACTERES_CHAT,
  MAX_MENSAGENS_CHAT,
  notaDeDecisao,
  partesComLink,
  rodapeDoChat,
  saudacaoDoChat,
} from "@/domain/chat";

describe("historicoParaEnviar", () => {
  it("só de/texto, sem os balões de erro", () => {
    expect(
      historicoParaEnviar([
        { de: "eu", texto: "Oi" },
        { de: "ia", texto: "Sem conexão", erro: true },
        { de: "eu", texto: "De novo" },
        { de: "ia", texto: "Resposta" },
        { de: "eu", texto: "Mais" },
      ]),
    ).toEqual([
      { de: "eu", texto: "Oi" },
      { de: "eu", texto: "De novo" },
      { de: "ia", texto: "Resposta" },
      { de: "eu", texto: "Mais" },
    ]);
  });

  it("resposta longa da IA é cortada no limite do servidor (senão a conversa trava)", () => {
    const r = historicoParaEnviar([
      { de: "eu", texto: "Liste" },
      { de: "ia", texto: "x".repeat(9000) },
      { de: "eu", texto: "E agora?" },
    ]);
    expect(r[1].texto).toHaveLength(MAX_CARACTERES_CHAT);
    expect(r.every((m) => m.texto.length <= MAX_CARACTERES_CHAT)).toBe(true);
  });

  it("mais de 30: as últimas, começando numa pergunta", () => {
    const msgs = Array.from({ length: 41 }, (_, i) => ({ de: i % 2 === 0 ? ("eu" as const) : ("ia" as const), texto: String(i) }));
    const r = historicoParaEnviar(msgs);
    expect(r.length).toBeLessThanOrEqual(MAX_MENSAGENS_CHAT);
    expect(r[0].de).toBe("eu");
    expect(r[r.length - 1]).toEqual({ de: "eu", texto: "40" });
  });
});

describe("partesComLink", () => {
  it("só libera os domínios do Google (o Trello saiu em 04/12/2026)", () => {
    expect(DOMINIOS_LINK_CHAT).toEqual(["drive.google.com", "docs.google.com"]);
  });

  it("transforma links permitidos (https) e mantém outros endereços como texto", () => {
    expect(
      partesComLink("Veja a pasta em https://drive.google.com/drive/folders/abc e o doc https://docs.google.com/x."),
    ).toEqual([
      { tipo: "texto", valor: "Veja a pasta em " },
      { tipo: "link", url: "https://drive.google.com/drive/folders/abc" },
      { tipo: "texto", valor: " e o doc " },
      { tipo: "link", url: "https://docs.google.com/x" },
      { tipo: "texto", valor: "." },
    ]);

    expect(partesComLink("Subdomínio https://sub.drive.google.com/file/d/1/view ok")).toEqual([
      { tipo: "texto", valor: "Subdomínio " },
      { tipo: "link", url: "https://sub.drive.google.com/file/d/1/view" },
      { tipo: "texto", valor: " ok" },
    ]);

    for (const recusado of [
      "https://drive.google.com.evil.io/x",
      "http://drive.google.com/file/d/1/view",
      "https://exemplo.com",
      "https://fakedrive.google.com.br/x",
      // O Trello saiu em 04/12/2026: link dele fica como texto.
      "https://trello.com/c/abc",
    ]) {
      expect(partesComLink(`Link: ${recusado}`)).toEqual([{ tipo: "texto", valor: `Link: ${recusado}` }]);
    }
  });
});

describe("saudação, rodapé e nota de decisão", () => {
  it("saudação e rodapé refletem dúvidas, consultas e ações com confirmação", () => {
    expect(saudacaoDoChat({ drive: false })).toBe(
      "Posso tirar dúvidas sobre como usar o sistema, consultar informações do seu nível de acesso e propor ações de operação e comercial. Nada é alterado sem a sua confirmação.",
    );
    expect(saudacaoDoChat({ drive: true })).toBe(
      "Posso tirar dúvidas sobre como usar o sistema, consultar dados e arquivos do Drive no seu nível de acesso e propor ações. Nada é alterado sem a sua confirmação.",
    );
    expect(saudacaoDoChat({ drive: true })).not.toContain("Trello");

    const rodapeEsperado = "Segue o seu nível de acesso. Nenhuma ação é executada sem a sua confirmação. A conversa some ao recarregar a página.";
    expect(rodapeDoChat({ drive: true })).toBe(rodapeEsperado);
    expect(rodapeDoChat({ drive: false })).toBe(rodapeEsperado);
  });

  it("notaDeDecisao", () => {
    expect(notaDeDecisao("confirmou", "Criar pasta no Drive", "feito")).toBe(
      "[A pessoa confirmou: criar pasta no drive. Resultado: feito.]",
    );
    expect(notaDeDecisao("cancelou", "Mover no Drive")).toBe("[A pessoa cancelou: mover no drive.]");
  });
});

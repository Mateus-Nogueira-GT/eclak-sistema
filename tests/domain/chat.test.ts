import { describe, expect, it } from "vitest";
import {
  DOMINIOS_LINK_CHAT,
  historicoParaEnviar,
  MAX_CARACTERES_CHAT,
  MAX_MENSAGENS_CHAT,
  mensagensDaFalha,
  notaDeDecisao,
  partesComLink,
  rodapeDoChat,
  saudacaoDoChat,
} from "@/domain/chat";
import type { Proposta } from "@/domain/chat-acoes";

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

describe("falha da resposta com cartões já registrados", () => {
  const agora = Date.parse("2026-12-21T15:00:00Z");
  const cartao = (id: string, texto: string): Proposta => ({
    id,
    tipo: "sistema_criar_comunicado",
    titulo: "Criar comunicado",
    linhas: [["Setor", "Geral"], ["Comunicado", texto]],
    expiraEm: "2026-12-21T15:15:00Z",
  });
  const erro = "Sem conexão com a IA agora. Tente de novo em instantes.";
  const pergunta = { de: "eu" as const, texto: "Avise a equipe da reunião" };
  const nova = { de: "eu" as const, texto: "E agora?" };

  it("sem cartões: só o balão de erro, com o texto do servidor, fora do histórico", () => {
    const falha = mensagensDaFalha(erro, []);
    expect(falha).toEqual([{ de: "ia", texto: erro, erro: true }]);
    expect(historicoParaEnviar([pergunta, ...falha, nova], agora)).toEqual([pergunta, nova]);
  });

  it("com cartões: diz que a resposta falhou e que as ações valem, sem convite a repetir", () => {
    const propostas = [cartao("a", "Reunião às 15h")];
    for (const e of [
      erro,
      "A IA recusou o pedido. Tente de novo.",
      "A IA não respondeu a este pedido",
      "A resposta demorou demais. Tente uma pergunta mais específica.",
      "Limite de uso da IA atingido. Tente de novo em alguns minutos.",
    ]) {
      const [balao] = mensagensDaFalha(e, propostas);
      expect(balao).toMatchObject({ de: "ia", erro: true, propostas });
      expect(balao.texto).toMatch(/^A resposta falhou/);
      expect(balao.texto).toMatch(/continuam valendo.*confirme ou cancele/i);
      expect(balao.texto).not.toMatch(/tente|de novo/i);
    }
    expect(mensagensDaFalha("Crédito da IA esgotado. Avise o Diretor.", propostas)[0].texto).toContain("Avise o Diretor.");
  });

  it("com cartões: a pergunta seguinte leva ao modelo as ações que aguardam decisão", () => {
    const falha = mensagensDaFalha(erro, [cartao("a", "Reunião às 15h"), cartao("b", "Festa\nna sexta")]);
    const h = historicoParaEnviar([pergunta, ...falha, nova], agora);
    expect(h).toHaveLength(3);
    expect(h[0]).toEqual(pergunta);
    expect(h[2]).toEqual(nova);
    expect(h[1].de).toBe("eu");
    expect(h[1].texto).toMatch(/aguarda.*não proponha de novo/i);
    expect(h[1].texto).toContain("1. Criar comunicado (Setor: Geral; Comunicado: Reunião às 15h)");
    expect(h[1].texto).toContain("2. Criar comunicado (Setor: Geral; Comunicado: Festa na sexta)");
    expect(falha[1].oculto).toBe(true);
  });

  it("textos longos não tiram nenhuma ação da nota nem passam do limite do servidor", () => {
    const falha = mensagensDaFalha(erro, ["a", "b", "c"].map((id) => cartao(id, id.repeat(5000))));
    const nota = historicoParaEnviar([pergunta, ...falha, nova], agora)[1].texto;
    expect(nota.length).toBeLessThan(MAX_CARACTERES_CHAT);
    expect(nota).toContain("3. Criar comunicado (Setor: Geral; Comunicado: ccc");
    expect(nota.endsWith("]")).toBe(true);
  });

  it("depois que os cartões expiram, a nota sai do histórico (a tela manda pedir de novo)", () => {
    const falha = mensagensDaFalha(erro, [cartao("a", "Reunião às 15h")]);
    const depois = Date.parse("2026-12-21T15:15:00Z");
    expect(historicoParaEnviar([pergunta, ...falha, nova], depois)).toEqual([pergunta, nova]);
  });
});

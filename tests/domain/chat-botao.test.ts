import { describe, expect, it } from "vitest";
import { chatRecolhido, LIMITE_RECOLHER_CHAT } from "@/domain/chat-botao";

describe("chatRecolhido", () => {
  it("limite é 120 px", () => expect(LIMITE_RECOLHER_CHAT).toBe(120));
  it("no topo e no limite, com texto", () => {
    expect(chatRecolhido(0, false)).toBe(false);
    expect(chatRecolhido(120, false)).toBe(false);
  });
  it("acima do limite, recolhido", () => expect(chatRecolhido(121, false)).toBe(true));
  it("com foco ou mouse em cima, nunca recolhido", () => expect(chatRecolhido(800, true)).toBe(false));
});

import { describe, expect, it } from "vitest";
import { dividirMenu, type ItemMenu } from "@/domain/menu";

const it_ = (href: string, secundario = false): ItemMenu => ({ href, label: href, secundario });
const nenhum = () => false;

describe("dividirMenu", () => {
  it("secundários vão para o Mais quando são 2 ou mais", () => {
    const r = dividirMenu([it_("/a"), it_("/b", true), it_("/c", true)], nenhum);
    expect(r.linha.map((i) => i.href)).toEqual(["/a"]);
    expect(r.mais.map((i) => i.href)).toEqual(["/b", "/c"]);
    expect(r.maisAtivo).toBe(false);
  });
  it("um secundário só fica na linha, sem Mais", () => {
    const r = dividirMenu([it_("/a"), it_("/b", true)], nenhum);
    expect(r.linha.map((i) => i.href)).toEqual(["/a", "/b"]);
    expect(r.mais).toEqual([]);
  });
  it("Mais fica ativo quando a página atual é secundária", () => {
    const r = dividirMenu([it_("/a"), it_("/b", true), it_("/c", true)], (h) => h === "/c");
    expect(r.maisAtivo).toBe(true);
  });
  it("sem secundários, tudo na linha", () => {
    const r = dividirMenu([it_("/a"), it_("/b")], nenhum);
    expect(r.linha).toHaveLength(2);
    expect(r.mais).toEqual([]);
    expect(r.maisAtivo).toBe(false);
  });
});

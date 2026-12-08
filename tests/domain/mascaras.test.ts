import { describe, expect, it } from "vitest";
import { digitarComMascara, mascararCpf, mascararTelefone } from "@/domain/mascaras";

describe("mascararCpf", () => {
  it.each([
    ["", ""],
    ["123", "123"],
    ["1234", "123.4"],
    ["1234567", "123.456.7"],
    ["1234567890", "123.456.789-0"],
    ["12345678901", "123.456.789-01"],
    ["123.456.789-01999", "123.456.789-01"],
    ["abc123", "123"],
  ])("%s → %s", (e, s) => expect(mascararCpf(e)).toBe(s));
});

describe("mascararTelefone", () => {
  it.each([
    ["", ""],
    ["6", "(6"],
    ["66", "(66"],
    ["669", "(66) 9"],
    ["669999", "(66) 9999"],
    ["6699998", "(66) 9999-8"],
    ["6634221234", "(66) 3422-1234"],
    ["66999998888", "(66) 9 9999-8888"],
    ["+55 (66) 9 9999-8888", "(66) 9 9999-8888"],
  ])("%s → %s", (e, s) => expect(mascararTelefone(e)).toBe(s));
});

describe("digitarComMascara", () => {
  it("formata o que foi digitado", () => {
    expect(digitarComMascara("1234", "123", mascararCpf)).toBe("123.4");
  });
  it("apagar um separador apaga o dígito antes dele (não trava)", () => {
    expect(digitarComMascara("123.4567", "123.456.7", mascararCpf)).toBe("123.457");
    expect(digitarComMascara("(66) 99998", "(66) 9999-8", mascararTelefone)).toBe("(66) 9998");
    expect(digitarComMascara("(66)9", "(66) 9", mascararTelefone)).toBe("(69");
  });
  it("apagar um dígito segue normal", () => {
    expect(digitarComMascara("(66) 9999-", "(66) 9999-8", mascararTelefone)).toBe("(66) 9999");
  });
  it("colar com máscara pronta", () => {
    expect(digitarComMascara("123.456.789-01", "", mascararCpf)).toBe("123.456.789-01");
  });
});

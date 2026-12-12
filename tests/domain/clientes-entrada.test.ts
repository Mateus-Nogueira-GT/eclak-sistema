import { describe, expect, it } from "vitest";
import { clienteRapidoSchema, clienteSchema } from "@/domain/clientes-entrada";

const base = { tipo: "casal", filial: "RS", telefone: "66999990000", titular: { nome: "Ana" }, acompanhantes: [] };
const erros = (v: unknown) => {
  const r = clienteSchema("2026-11-18").safeParse(v);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

describe("clienteSchema: campos ausentes", () => {
  it("aceita entrada mínima", () => {
    expect(erros(base)).toEqual([]);
  });
  it("acompanhantes ausente vira lista vazia", () => {
    const { acompanhantes: _a, ...sem } = base;
    void _a;
    const r = clienteSchema("2026-11-18").safeParse(sem);
    expect(r.success && r.data.acompanhantes).toEqual([]);
  });
  it("titular.nome ausente", () => {
    expect(erros({ ...base, titular: {} })).toEqual(["Informe o nome do titular"]);
  });
  it("titular ausente", () => {
    const { titular: _t, ...sem } = base;
    void _t;
    expect(erros(sem)).toEqual(["Informe o nome do titular"]);
  });
  it("telefone ausente", () => {
    const { telefone: _t, ...sem } = base;
    void _t;
    expect(erros(sem)).toEqual(["Informe o telefone"]);
  });
  it("nome de acompanhante ausente", () => {
    expect(erros({ ...base, acompanhantes: [{}] })).toEqual(["Informe o nome do acompanhante"]);
  });
  it("aceita id de pessoa (uuid) e recusa id inválido", () => {
    const id = "6f1c2a7e-3b4d-4c5e-9f00-112233445566";
    expect(erros({ ...base, titular: { id, nome: "Ana" }, acompanhantes: [{ id, nome: "Bia" }] })).toEqual([]);
    expect(erros({ ...base, titular: { id: "x", nome: "Ana" } })).toEqual(["Pessoa não encontrada neste cliente"]);
  });
});

describe("clienteRapidoSchema", () => {
  const ok = { nome: "Ana", telefone: "66999990000" };
  const msgs = (v: unknown) => {
    const r = clienteRapidoSchema.safeParse(v);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };
  it("aceita o mínimo e acompanhantes viram []", () => {
    const r = clienteRapidoSchema.safeParse(ok);
    expect(r.success && r.data.acompanhantes).toEqual([]);
  });
  it("nome vazio e longo", () => {
    expect(msgs({ ...ok, nome: "" })).toContain("Informe o nome do titular");
    expect(msgs({ ...ok, nome: "a".repeat(201) })).toContain("Texto muito longo");
  });
  it("telefone normalizado e inválido", () => {
    const r = clienteRapidoSchema.safeParse({ ...ok, telefone: "(66) 9 9123-4567" });
    expect(r.success && r.data.telefone).toBe("66991234567");
    expect(msgs({ ...ok, telefone: "669912345" })).toContain("Telefone inválido");
    expect(msgs({ ...ok, telefone: "669912345678" })).toContain("Telefone inválido");
  });
  it("acompanhante sem nome", () => {
    expect(msgs({ ...ok, acompanhantes: [{ nome: "" }] })).toContain("Informe o nome do acompanhante");
  });
  it("chave a mais", () => {
    expect(msgs({ ...ok, cpf: "52998224725" }).length).toBeGreaterThan(0);
  });
  it("filial única: o que vier é ignorado e grava Rondonópolis (revisão 11/12/2026)", () => {
    expect(msgs({ ...ok, filial: "RS" })).toEqual([]);
    expect(clienteRapidoSchema.parse({ ...ok, filial: "RS" }).filial).toBe("Rondonópolis");
  });
});

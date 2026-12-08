import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  deDataWcf,
  ehUniqueIdWooba,
  erroAereo,
  erroVendas,
  notificacaoWoobaSchema,
  paraDataWcf,
  resumirDisponibilidade,
} from "@/domain/wooba";

const disponibilidade = JSON.parse(readFileSync("tests/domain/fixtures/wooba-disponibilidade.json", "utf8"));

describe("datas WCF", () => {
  it("ida e volta", () => {
    const d = new Date("2026-12-20T15:00:00.000Z");
    expect(paraDataWcf(d)).toBe(`/Date(${d.getTime()})/`);
    expect(deDataWcf(paraDataWcf(d))?.toISOString()).toBe(d.toISOString());
  });
  it("aceita o deslocamento e trata o número como UTC", () => {
    expect(deDataWcf("/Date(1765725300000-0300)/")?.toISOString()).toBe("2025-12-14T15:15:00.000Z");
    expect(deDataWcf("/Date(1765725300000+0000)/")?.getTime()).toBe(1765725300000);
  });
  it.each([null, 123, "", "2025-12-14", "/Date(abc)/", "/Date(1)"])("recusa %s", (v) => expect(deDataWcf(v)).toBeNull());
});

describe("erro dentro do 200", () => {
  it("Aéreo", () => {
    expect(erroAereo({ Exception: null, SessaoExpirada: false })).toBeNull();
    expect(erroAereo({ Exception: { Message: "x" }, SessaoExpirada: false })).toBe("recusado");
    expect(erroAereo({ Exception: null, SessaoExpirada: true })).toBe("autenticacao");
    expect(erroAereo(null)).toBe("servidor");
    expect(erroAereo([])).toBe("servidor");
  });
  it("Sales", () => {
    expect(erroVendas({ Success: true, Errors: [] })).toBeNull();
    expect(erroVendas({ Success: false, Errors: [{}] })).toBe("recusado");
    expect(erroVendas({})).toBe("recusado");
    expect(erroVendas("x")).toBe("servidor");
  });
});

describe("resumirDisponibilidade", () => {
  it("resume a resposta do sandbox", () => {
    const voos = resumirDisponibilidade(disponibilidade);
    expect(voos).toHaveLength(2);
    expect(voos[0]).toMatchObject({
      id: 1179687,
      trecho: 1,
      companhia: "LA",
      origem: "GRU",
      destino: "GIG",
      paradas: 0,
      totalCentavos: 27654n,
      moeda: "BRL",
    });
    expect(voos[0].saida.toISOString()).toBe("2025-12-14T15:15:00.000Z");
    expect(voos[0].chegada.toISOString()).toBe("2025-12-14T16:15:00.000Z");
  });
  it("volta vira trecho 2", () => {
    const ida = disponibilidade.ViagensTrecho1[0];
    expect(resumirDisponibilidade({ ViagensTrecho1: null, ViagensTrecho2: [ida] }).map((v) => v.trecho)).toEqual([2]);
  });
  it("ignora viagem incompleta e resposta estranha", () => {
    const ida = disponibilidade.ViagensTrecho1[0];
    expect(resumirDisponibilidade({ ViagensTrecho1: [{ ...ida, Voos: [] }], ViagensTrecho2: null })).toEqual([]);
    expect(resumirDisponibilidade({ ViagensTrecho1: [{ ...ida, Preco: null }] })).toEqual([]);
    expect(resumirDisponibilidade({ ViagensTrecho1: [{ ...ida, Preco: { TotalGeral: -1 } }] })).toEqual([]);
    expect(resumirDisponibilidade(null)).toEqual([]);
    expect(resumirDisponibilidade({ ViagensTrecho1: "x" })).toEqual([]);
  });
});

describe("notificação do Sales", () => {
  const valida = {
    Api: "Travellink-ApiSales",
    TransactionType: 2,
    TransactionTypeDescription: "Hotel",
    Id: 12050,
    UniqueId: "HTL-CE569F58-962A-4B3C-9320-A269AE8AF5B2",
    Locator: "PV_HTL-67AC9A90D5",
    Ticket: "",
    LastUpdate: "11/11/2022 14:57:17",
  };
  it("aceita o exemplo da documentação", () => {
    expect(notificacaoWoobaSchema.safeParse(valida).success).toBe(true);
  });
  it.each([
    { ...valida, UniqueId: "HTL-123" },
    { ...valida, UniqueId: "../../x" },
    { ...valida, TransactionType: "2" },
    { ...valida, TransactionType: 1.5 },
    {},
    null,
  ])("recusa %#", (c) => expect(notificacaoWoobaSchema.safeParse(c).success).toBe(false));
  it("UniqueId", () => {
    expect(ehUniqueIdWooba("AIR-0CC27A59-76C0-4006-8AD2-41E75A253943")).toBe(true);
    expect(ehUniqueIdWooba("AIR0CC27A59")).toBe(false);
  });
});

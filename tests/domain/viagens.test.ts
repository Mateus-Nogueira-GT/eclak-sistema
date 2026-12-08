import { viagemClienteNovoSchema } from "@/domain/viagens-entrada";
import { describe, expect, it } from "vitest";
import {
  margemAbaixo,
  margemDaLinha,
  GRUPOS_VIAGENS,
  ROTULOS_STATUS_ORCAMENTO,
  STATUS_ORCAMENTO,
  agruparViagens,
  diasDaViagem,
  filtroDaListaDeViagens,
  formatarCodigoViagem,
  noites,
} from "@/domain/viagens";

describe("viagens", () => {
  it("formata o código da viagem", () => {
    expect(formatarCodigoViagem(147, 1)).toBe("ECL-0147-01");
    expect(formatarCodigoViagem(1, 12)).toBe("ECL-0001-12");
  });

  it("conta dias (inclusivo) e noites", () => {
    expect(diasDaViagem("2027-08-14", "2027-09-01")).toBe(19);
    expect(noites("2027-08-14", "2027-09-01")).toBe(18);
    expect(diasDaViagem("2027-08-14", "2027-08-14")).toBe(1);
    expect(noites("2027-08-14", "2027-08-14")).toBe(0);
  });

  it("expõe status e rótulos", () => {
    expect(STATUS_ORCAMENTO).toEqual(["em_edicao", "aguardando_aprovacao", "aprovado", "devolvido", "vendida"]);
    expect(ROTULOS_STATUS_ORCAMENTO.aguardando_aprovacao).toBe("Aguardando aprovação");
    expect(ROTULOS_STATUS_ORCAMENTO.em_edicao).toBe("Em edição");
  });
});

describe("viagemClienteNovoSchema", () => {
  const ok = {
    cliente: { nome: "Ana", telefone: "66999990000" },
    destino: "Lisboa",
    inicio: "2027-05-01",
    fim: "2027-05-10",
  };
  it("aceita o mínimo", () => {
    expect(viagemClienteNovoSchema.safeParse(ok).success).toBe(true);
  });
  it("volta antes da ida no caminho fim", () => {
    const r = viagemClienteNovoSchema.safeParse({ ...ok, inicio: "2027-05-10", fim: "2027-05-01" });
    expect(r.success).toBe(false);
    if (!r.success) {
      const i = r.error.issues.find((x) => x.message === "A volta não pode ser antes da ida");
      expect(i?.path).toEqual(["fim"]);
    }
  });
  it("recusa passageiros", () => {
    expect(viagemClienteNovoSchema.safeParse({ ...ok, passageiros: [] }).success).toBe(false);
  });
  it("mesmoAssim opcional", () => {
    expect(viagemClienteNovoSchema.safeParse({ ...ok, mesmoAssim: true }).success).toBe(true);
  });
});

describe("agruparViagens", () => {
  it("segue a ordem dos grupos, ordena por início e código e omite grupos vazios", () => {
    const lista = [
      { status: "vendida" as const, inicio: "2027-01-01", codigo: "ECL-0001-01" },
      { status: "aprovado" as const, inicio: "2027-03-01", codigo: "ECL-0002-02" },
      { status: "em_edicao" as const, inicio: "2027-02-01", codigo: "ECL-0003-01" },
      { status: "aprovado" as const, inicio: "2027-03-01", codigo: "ECL-0002-01" },
      { status: "aprovado" as const, inicio: "2027-01-15", codigo: "ECL-0009-01" },
    ];
    const g = agruparViagens(lista);
    expect(GRUPOS_VIAGENS).toEqual(["em_edicao", "devolvido", "aguardando_aprovacao", "aprovado", "vendida"]);
    expect(g.map((x) => x.status)).toEqual(["em_edicao", "aprovado", "vendida"]);
    expect(g[1].itens.map((i) => i.codigo)).toEqual(["ECL-0009-01", "ECL-0002-01", "ECL-0002-02"]);
  });
});

describe("filtroDaListaDeViagens", () => {
  it("ignora valores inválidos e usa o padrão", () => {
    expect(filtroDaListaDeViagens({ status: "xx" }).status).toBeUndefined();
    expect(filtroDaListaDeViagens({ status: "aprovado" }).status).toBe("aprovado");
    expect(filtroDaListaDeViagens({ consultor: "nao-uuid" }).consultorId).toBeUndefined();
    const id = "123e4567-e89b-12d3-a456-426614174000";
    expect(filtroDaListaDeViagens({ consultor: id }).consultorId).toBe(id);
    expect(filtroDaListaDeViagens({ de: "2027-13-01" }).de).toBeUndefined();
    const f = filtroDaListaDeViagens({ de: "2027-05-01", ate: "2027-04-01" });
    expect(f.de).toBeUndefined();
    expect(f.ate).toBeUndefined();
    expect(filtroDaListaDeViagens({ de: "2027-04-01", ate: "2027-05-01" })).toMatchObject({ de: "2027-04-01", ate: "2027-05-01" });
    expect(filtroDaListaDeViagens({}).incluirConciliadas).toBe(false);
    expect(filtroDaListaDeViagens({ encerradas: "1" }).incluirConciliadas).toBe(true);
    expect(filtroDaListaDeViagens({ busca: ["a", "b"], status: ["vendida", "aprovado"] })).toMatchObject({ busca: "a", status: "vendida" });
  });
});

describe("margemDaLinha", () => {
  it("vendida: planejada → real, abaixo da referência", () => {
    expect(margemDaLinha({ status: "vendida", margemVendida: { planejadaPct: "21.0", realPct: "8.1" } }, "19"))
      .toEqual({ tipo: "vendida", planejadaPct: "21.0", realPct: "8.1", abaixo: true });
  });
  it("vendida sem margem real: real nula e sem destaque", () => {
    expect(margemDaLinha({ status: "vendida", margemVendida: { planejadaPct: "21.0", realPct: null } }, "19"))
      .toEqual({ tipo: "vendida", planejadaPct: "21.0", realPct: null, abaixo: false });
  });
  it("vendida sem margemVendida: vazio", () => {
    expect(margemDaLinha({ status: "vendida" }, "19")).toEqual({ tipo: "vazio" });
  });
  it("em edição com margem calculada: líquida", () => {
    expect(margemDaLinha({ status: "em_edicao", estrategico: { preco: 100n, margemPct: "17.2" } }, "19"))
      .toEqual({ tipo: "liquida", pct: "17.2" });
  });
  it("erro, sem camada ou margem nula: vazio", () => {
    expect(margemDaLinha({ status: "em_edicao", estrategico: { erro: "x" } }, null)).toEqual({ tipo: "vazio" });
    expect(margemDaLinha({ status: "em_edicao" }, null)).toEqual({ tipo: "vazio" });
    expect(margemDaLinha({ status: "em_edicao", estrategico: { preco: null, margemPct: null } }, null)).toEqual({ tipo: "vazio" });
  });
  it("sem referência: nunca abaixo", () => {
    expect(margemDaLinha({ status: "vendida", margemVendida: { planejadaPct: "21.0", realPct: "8.1" } }, null))
      .toMatchObject({ abaixo: false });
  });
  it("margemAbaixo compara texto sem ponto flutuante", () => {
    expect(margemAbaixo("8.1", "19")).toBe(true);
    expect(margemAbaixo("19.000", "19")).toBe(false);
    expect(margemAbaixo("-2", "0")).toBe(true);
  });
});

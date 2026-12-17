import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CATEGORIA_PARA_ITEM,
  type ServicoNormalizado,
  centavos,
  chaveServico,
  custoDaAgencia,
  divergencia,
  ehStatusFinal,
  nomesForaDaViagem,
  normalizarNome,
  normalizarReserva,
  rotuloStatus,
  STATUS_INFOTERA,
  ROTULO_STATUS_INFOTERA,
  sugerirItem,
} from "@/domain/infotera";

const fixture = JSON.parse(readFileSync("tests/domain/fixtures/infotera-reserva.json", "utf8"));

function servico(p: Partial<ServicoNormalizado> = {}): ServicoNormalizado {
  return {
    chave: "hotel|x",
    ordem: 0,
    categoria: "hotel",
    descricao: "Hotel",
    inicio: "2027-06-10",
    fim: null,
    status: "CONFIRMED",
    localizador: "X",
    moeda: "EUR",
    valorNet: 100000n,
    valorVenda: 120010n,
    comissao: null,
    ...p,
  };
}

describe("normalizarReserva", () => {
  const r = normalizarReserva(fixture);
  it("cabeçalho", () => {
    expect(r?.reservaId).toBe("778213");
    expect(r?.status).toBe("CONFIRMED");
    expect(r?.valorTotal).toBe(153450n);
    expect(r?.moeda).toBe("EUR");
    expect(r?.criadaEm?.toISOString()).toBe("2026-12-10T17:03:00.000Z");
  });
  it("4 serviços, o seguro vem do pacote", () => {
    expect(r?.servicos.map((s) => s.categoria)).toEqual(["hotel", "transfer", "passeio", "seguro"]);
    expect(r?.servicos.map((s) => s.ordem)).toEqual([0, 1, 2, 3]);
  });
  it("hotel com valores, datas e localizador", () => {
    const h = r!.servicos[0];
    expect(h.valorVenda).toBe(120010n);
    expect(h.valorNet).toBe(100000n);
    expect(h.comissao).toBe(20010n);
    expect(h.moeda).toBe("EUR");
    expect(h.inicio).toBe("2027-06-10");
    expect(h.fim).toBe("2027-06-14");
    expect(h.localizador).toBe("HTL-55012");
    expect(h.chave).toBe("hotel|HTL-55012");
  });
  it("passeio sem tarifa tem valores nulos", () => {
    const p = r!.servicos[2];
    expect([p.valorNet, p.valorVenda, p.comissao, p.moeda]).toEqual([null, null, null, null]);
    expect(p.chave).toBe("passeio|2027-06-12|passeio por sintra");
  });
  it("seguro com período", () => {
    const s = r!.servicos[3];
    expect([s.inicio, s.fim, s.valorVenda]).toEqual(["2027-06-09", "2027-06-15", 25430n]);
  });
  it("nomes sem documento, nascimento ou idade", () => {
    expect(r?.nomes).toEqual(["Maria Souza", "João Souza"]);
    const json = JSON.stringify(r, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    for (const proibido of ["\"birth\"", "FX123456", "FY654321", "\"document\"", "\"age\"", "1992-03-05"]) {
      expect(json).not.toContain(proibido);
    }
  });
  it("2 arquivos (urlVoucher repetido não duplica)", () => {
    expect(r?.arquivos).toEqual([
      { tipo: "voucher", url: "https://voucher.exemplo.test/778213/voucher.pdf" },
      { tipo: "confirmacao", url: "https://voucher.exemplo.test/778213/confirmacao.pdf" },
    ]);
  });
  it("urlVoucher fora de attachments vira voucher; só https", () => {
    const x = normalizarReserva({
      id: 1,
      status: "RESERVED",
      urlVoucher: "https://a.test/v.pdf",
      attachments: [
        { type: "RECEIPT", url: "http://inseguro.test/r.pdf" },
        { type: "CONTRACT", url: "javascript:alert(1)" },
        { type: "CONTRACT", url: "https://a.test/c.pdf" },
      ],
    });
    expect(x?.arquivos).toEqual([
      { tipo: "contrato", url: "https://a.test/c.pdf" },
      { tipo: "voucher", url: "https://a.test/v.pdf" },
    ]);
  });
  it("anexo com tipo de protótipo é ignorado", () => {
    const x = normalizarReserva({ id: 5, status: "CONFIRMED", attachments: [{ type: "constructor", url: "https://a.test/x" }, { type: "toString", url: "https://a.test/y" }] });
    expect(x?.arquivos).toEqual([]);
  });
  it("lê bookingBusList dentro do pacote", () => {
    const x = normalizarReserva({
      id: 6,
      status: "CONFIRMED",
      bookingBuses: [{ locators: [{ code: "B1" }] }],
      bookingPackages: [{ bookingBusList: [{ locators: [{ code: "B2" }] }] }],
    });
    expect(x?.servicos.map((s) => s.chave)).toEqual(["outro|B1", "outro|B2"]);
  });
  it("soma tarifas; hotel junta quartos e tarifas do topo; ignora valores inválidos", () => {
    const x = normalizarReserva({
      id: 2,
      status: "CONFIRMED",
      bookingHotels: [
        {
          hotel: { name: "H" },
          fares: [{ priceSale: { currency: "BRL", amount: 10 } }],
          rooms: [
            { fares: [{ priceSale: { currency: "BRL", amount: "5.50" }, priceNet: { amount: "x" } }] },
            { fares: [{ priceSale: { amount: 1 }, priceNet: { amount: "abc" } }] },
          ],
        },
      ],
    });
    const h = x!.servicos[0];
    expect(h.valorVenda).toBe(1650n);
    expect(h.valorNet).toBeNull();
    expect(h.moeda).toBe("BRL");
  });
  it("chaves repetidas na reserva ganham #2, #3 na ordem", () => {
    const tour = { dateSelected: "2027-06-12", tour: { name: "Passeio Sintra" } };
    const x = normalizarReserva({ id: 4, status: "CONFIRMED", bookingTours: [tour, tour, tour] });
    expect(x?.servicos.map((s) => s.chave)).toEqual([
      "passeio|2027-06-12|passeio sintra",
      "passeio|2027-06-12|passeio sintra#2",
      "passeio|2027-06-12|passeio sintra#3",
    ]);
  });
  it.each([null, undefined, {}, [], "x", 5, { id: "x" }, { id: 1 }, { id: 1, status: 3 }])("não lança e devolve null com %j", (v) => {
    expect(normalizarReserva(v)).toBeNull();
  });
  it("não lança com listas e campos sujos", () => {
    const x = normalizarReserva({
      id: 3,
      status: "CONFIRMED",
      bookingAmount: { amount: "1534.50" },
      attachments: [null, 1, {}],
      bookingHotels: [null, "x", { fares: null, rooms: [null, { fares: [null, 3], names: [null, {}] }] }],
      bookingTours: [{ fares: null, tour: null }],
      bookingPackages: [null, { bookingInsurances: null }],
    });
    expect(x?.valorTotal).toBe(153450n);
    expect(x?.moeda).toBeNull();
    expect(x?.servicos.length).toBe(2);
    expect(x?.nomes).toEqual([]);
    expect(x?.servicos.every((s) => s.valorVenda === null)).toBe(true);
  });
});

describe("centavos", () => {
  it.each([
    [1534.5, 153450n],
    [0.1 + 0.2, 30n],
    ["12.3", 1230n],
    ["-5", -500n],
    [0, 0n],
  ])("%j", (v, esperado) => expect(centavos(v)).toBe(esperado));
  it.each([Number.NaN, Infinity, "1e3", "", "1,5", "1.234", {}, null, undefined, true])("%j é null", (v) => expect(centavos(v)).toBeNull());
});

describe("status", () => {
  it("rótulos", () => {
    expect(rotuloStatus("CONFIRMED")).toBe("Confirmada");
    expect(rotuloStatus("XPTO")).toBe("Situação XPTO");
    expect(rotuloStatus("REMOVIDO")).toBe("Removido da reserva");
    expect(rotuloStatus("constructor")).toBe("Situação constructor");
  });
  it("todo status conhecido tem rótulo", () => {
    expect(STATUS_INFOTERA).toHaveLength(21);
    for (const s of STATUS_INFOTERA) expect(ROTULO_STATUS_INFOTERA[s]).toBeTruthy();
  });
  it("status final", () => {
    expect(ehStatusFinal("EXPIRED")).toBe(true);
    expect(ehStatusFinal("CONFIRMED")).toBe(false);
  });
});

describe("chaveServico", () => {
  it("com localizador", () => expect(chaveServico("hotel", "ABC", "2027-01-01", "x")).toBe("hotel|ABC"));
  it("sem localizador normaliza a descrição", () => {
    expect(chaveServico("hotel", null, "2027-06-10", "  Hotel  Ápice ")).toBe(chaveServico("hotel", null, "2027-06-10", "hotel apice"));
    expect(chaveServico("hotel", null, null, "Hotel")).toBe("hotel||hotel");
  });
});

describe("CATEGORIA_PARA_ITEM", () => {
  it("mapeia", () => {
    expect(CATEGORIA_PARA_ITEM.hotel).toBe("Hotelaria");
    expect(CATEGORIA_PARA_ITEM.experiencia).toBe("Passeio");
    expect(CATEGORIA_PARA_ITEM.chip).toBe("Outro");
    expect(CATEGORIA_PARA_ITEM.aereo).toBe("Aéreo");
  });
});

describe("sugerirItem", () => {
  const item = (id: string, tipo: "Hotelaria" | "Taxa", checkin: string | null, automatico = false) => ({ id, tipo, checkin, automatico });
  it("item único do tipo", () => expect(sugerirItem(servico(), [item("a", "Hotelaria", null), item("t", "Taxa", null)])).toBe("a"));
  it("vários: o de mesmo checkin", () =>
    expect(sugerirItem(servico(), [item("a", "Hotelaria", "2027-01-01"), item("b", "Hotelaria", "2027-06-10")])).toBe("b"));
  it("vários com o mesmo checkin: ambíguo", () =>
    expect(sugerirItem(servico(), [item("a", "Hotelaria", "2027-06-10"), item("b", "Hotelaria", "2027-06-10")])).toBeNull());
  it("vários sem checkin igual", () => expect(sugerirItem(servico(), [item("a", "Hotelaria", "2027-01-01"), item("b", "Hotelaria", null)])).toBeNull());
  it("ignora automático", () => expect(sugerirItem(servico(), [item("a", "Hotelaria", null, true)])).toBeNull());
  it("sem candidato", () => expect(sugerirItem(servico(), [])).toBeNull());
});

describe("custo e divergência", () => {
  it("custoDaAgencia", () => {
    expect(custoDaAgencia(servico())).toBe(120010n);
    expect(custoDaAgencia(servico({ valorVenda: null }))).toBe(100000n);
    expect(custoDaAgencia(servico({ valorVenda: null, valorNet: null }))).toBeNull();
  });
  it("divergência", () => {
    expect(divergencia(servico(), { moeda: "EUR", valorOriginal: 110000n })).toEqual({ cotado: 110000n, diferenca: 10010n });
    expect(divergencia(servico(), { moeda: "EUR", valorOriginal: 119920n })).toBeNull();
    expect(divergencia(servico(), { moeda: "EUR", valorOriginal: 119910n })).toBeNull();
    expect(divergencia(servico(), { moeda: "BRL", valorOriginal: 110000n })).toBeNull();
    expect(divergencia(servico(), null)).toBeNull();
    expect(divergencia(servico({ valorVenda: null, valorNet: null }), { moeda: "EUR", valorOriginal: 1n })).toBeNull();
  });
  it("diferença negativa acima do limite", () => {
    expect(divergencia(servico(), { moeda: "EUR", valorOriginal: 130010n })).toEqual({ cotado: 130010n, diferenca: -10000n });
  });
});

describe("nomes", () => {
  it("normalizarNome", () => expect(normalizarNome("  JOÃO   Silva ")).toBe("joao silva"));
  it("fora da viagem", () => {
    expect(nomesForaDaViagem(["JOÃO Silva"], ["Joao  silva"])).toEqual([]);
    expect(nomesForaDaViagem(["Ana Lima", "JOÃO Silva"], ["Joao silva"])).toEqual(["Ana Lima"]);
  });
});

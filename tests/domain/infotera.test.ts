import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CATEGORIA_PARA_ITEM,
  MAXIMO_CENTAVOS,
  arquivoVisivel,
  type ServicoNormalizado,
  centavos,
  chaveServico,
  custoDaAgencia,
  divergencia,
  ehStatusFinal,
  gemeosAmbiguos,
  descricaoTrocada,
  MAXIMO_CHAVE,
  reChavearGemeos,
  tipoEfetivo,
  type GemeoGravado,
  nomesForaDaViagem,
  reChavear,
  type ServicoGravado,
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
    expect(h.chave).toBe("hotel|HTL-55012|2027-06-10");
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
    expect(x?.servicos.map((s) => s.chave)).toEqual(["outro|B1|", "outro|B2|"]);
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
    // Uma das vendas veio sem moeda: não dá para somar com as de BRL (2ª revisão). Com a moeda nas três, soma.
    expect(h).toMatchObject({ valorVenda: null, valorNet: null, moeda: null });
    const comMoeda = normalizarReserva({
      id: 2,
      status: "CONFIRMED",
      bookingHotels: [
        {
          hotel: { name: "H" },
          fares: [{ priceSale: { currency: "BRL", amount: 10 } }],
          rooms: [
            { fares: [{ priceSale: { currency: "BRL", amount: "5.50" }, priceNet: { amount: "x" } }] },
            { fares: [{ priceSale: { currency: "BRL", amount: 1 }, priceNet: { amount: "abc" } }] },
          ],
        },
      ],
    })!.servicos[0];
    expect(comMoeda.valorVenda).toBe(1650n);
    expect(comMoeda.valorNet).toBeNull();
    expect(comMoeda.moeda).toBe("BRL");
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
  // ---------- revisão de 18/12: data, texto, moedas, chaves e arquivos ----------
  it("data civil impossível, ano 0001 ou dígito a mais vira null (o Postgres recusaria e travaria o cancelamento)", () => {
    const com = (d: unknown) => normalizarReserva({ id: 7, status: "CANCELED", bookingTours: [{ dateSelected: d, tour: { name: "P" } }] })!.servicos[0].inicio;
    expect(com("2027-13-45")).toBeNull();
    expect(com("2027-02-30T10:00:00")).toBeNull();
    expect(com("0001-01-01T00:00:00")).toBeNull();
    expect(com("0000-00-00")).toBeNull();
    expect(com("2027-06-100")).toBeNull();
    expect(com("2028-02-29T08:00:00")).toBe("2028-02-29");
    expect(com("2027-06-10")).toBe("2027-06-10");
  });
  it("texto da operadora: sem \\u0000 e com tamanho limitado (nada do que ela manda trava a gravação)", () => {
    const longo = "x".repeat(5000);
    const x = normalizarReserva({
      id: 8,
      status: "CONFIR\u0000MED",
      bookingTours: [{ dateSelected: "2027-06-10", tour: { name: `Pas\u0000seio ${longo}` }, locators: [{ code: `L\u00001${longo}` }], names: [{ firstName: "A\u0000na", lastName: longo }] }],
    })!;
    expect(x.status).toBe("CONFIRMED");
    const s = x.servicos[0];
    expect(s.descricao.startsWith("Passeio x")).toBe(true);
    expect(s.descricao.length).toBeLessThanOrEqual(200);
    expect(s.localizador!.length).toBeLessThanOrEqual(80);
    expect(new TextEncoder().encode(s.chave).length).toBeLessThan(2000);
    expect(JSON.stringify(x)).not.toContain("\u0000");
    expect(x.nomes[0].length).toBeLessThanOrEqual(160);
  });
  it("D19: tarifas em moedas diferentes não viram um total (valor e moeda nulos)", () => {
    const x = normalizarReserva({
      id: 9,
      status: "CONFIRMED",
      bookingTours: [{ dateSelected: "2027-06-10", tour: { name: "P" }, fares: [{ priceSale: { currency: "BRL", amount: 100 } }, { priceSale: { currency: "USD", amount: 100 } }] }],
    })!.servicos[0];
    expect(x).toMatchObject({ moeda: null, valorVenda: null, valorNet: null, comissao: null });
    expect(custoDaAgencia(x)).toBeNull();
    expect(divergencia(x, { moeda: "BRL", valorOriginal: 10000n })).toBeNull();
  });
  it("net em outra moeda não contamina a venda: vale a moeda do custo e o net fica nulo", () => {
    const x = normalizarReserva({
      id: 10,
      status: "CONFIRMED",
      bookingTours: [{ dateSelected: "2027-06-10", tour: { name: "P" }, fares: [{ priceSale: { currency: "BRL", amount: 100 }, priceNet: { currency: "USD", amount: 15 }, commission: { currency: "BRL", amount: 5 } }] }],
    })!.servicos[0];
    expect(x).toMatchObject({ moeda: "BRL", valorVenda: 10000n, valorNet: null, comissao: 500n });
  });
  it("venda só em parte das tarifas: o custo não é conhecido e o serviço fica sem valor (nem o net passa por custo)", () => {
    const com = (fares: unknown[]) => normalizarReserva({ id: 11, status: "CONFIRMED", bookingTours: [{ dateSelected: "2027-06-10", tour: { name: "P" }, fares }] })!.servicos[0];
    const brl = (amount: number) => ({ currency: "BRL", amount });
    const a = com([{ priceSale: brl(100), priceNet: brl(80) }, { priceNet: brl(40) }]);
    expect(a).toMatchObject({ valorVenda: null, valorNet: null, moeda: null });
    // Sem venda em nenhuma tarifa, o custo é o net (R-I5).
    expect(com([{ priceNet: brl(80) }, { priceNet: brl(40) }])).toMatchObject({ valorVenda: null, valorNet: 12000n, moeda: "BRL" });
    const b = com([{ priceSale: brl(100) }, { priceNet: brl(40) }]);
    expect(b).toMatchObject({ valorVenda: null, valorNet: null });
    // Tarifa sem preço nenhum (só comissão) não conta como "faltando".
    const c = com([{ priceSale: brl(100) }, { commission: brl(3) }]);
    expect(c).toMatchObject({ valorVenda: 10000n, comissao: 300n });
  });
  it("dois serviços diferentes sob o mesmo localizador e dia: a chave vem do conteúdo, não da posição", () => {
    const ida = { dateSelected: "2027-06-10T08:00:00", locators: [{ code: "TRF-1", type: "SUPPLIER" }], transfer: { name: "Aeroporto - hotel" } };
    const volta = { dateSelected: "2027-06-10T20:00:00", locators: [{ code: "TRF-1", type: "SUPPLIER" }], transfer: { name: "Hotel - aeroporto" } };
    const chaves = (lista: unknown[]) =>
      Object.fromEntries(normalizarReserva({ id: 12, status: "CONFIRMED", bookingTransfers: lista })!.servicos.map((s) => [s.descricao, s.chave]));
    const direta = chaves([ida, volta]);
    expect(direta["Aeroporto - hotel"]).not.toBe(direta["Hotel - aeroporto"]);
    expect(chaves([volta, ida])).toEqual(direta);
    expect(Object.values(direta).some((c) => c.includes("#"))).toBe(false);
    // Sozinho, o serviço fica com a chave curta (resiste a uma descrição editada pela operadora).
    expect(chaves([ida])["Aeroporto - hotel"]).toBe("transfer|TRF-1|2027-06-10");
  });
  it("gêmeos idênticos: #2 pela ordem do conteúdo (valores, depois status), não pela posição na resposta", () => {
    const trem = (amount: number, status = "CONFIRMED") => ({ status, locators: [{ code: "TR-9" }], fares: [{ priceSale: { currency: "EUR", amount } }] });
    const chaves = (lista: unknown[]) =>
      Object.fromEntries(normalizarReserva({ id: 13, status: "CONFIRMED", bookingTrains: lista })!.servicos.map((s) => [`${s.valorVenda}:${s.status}`, s.chave]));
    const a = chaves([trem(50), trem(70)]);
    expect(Object.values(a).sort()).toEqual(["trem|TR-9|", "trem|TR-9|#2"]);
    expect(chaves([trem(70), trem(50)])).toEqual(a);
    const b = chaves([trem(50, "CONFIRMED"), trem(50, "CANCELED")]);
    expect(chaves([trem(50, "CANCELED"), trem(50, "CONFIRMED")])).toEqual(b);
  });
  it("S5: a mesma URL como voucher e como confirmação fica com a classificação mais restrita, em qualquer ordem", () => {
    const u = "https://a.test/doc.pdf";
    const arquivos = (r: object) => normalizarReserva({ id: 14, status: "CONFIRMED", ...r })!.arquivos;
    expect(arquivos({ urlVoucher: u, attachments: [{ type: "CONFIRMATION", url: u }] })).toEqual([{ tipo: "confirmacao", url: u }]);
    expect(arquivos({ attachments: [{ type: "VOUCHER", url: u }, { type: "CONFIRMATION", url: u }] })).toEqual([{ tipo: "confirmacao", url: u }]);
    expect(arquivos({ attachments: [{ type: "CONTRACT", url: u }, { type: "VOUCHER", url: u }] })).toEqual([{ tipo: "contrato", url: u }]);
    expect(arquivos({ urlVoucher: u, attachments: [{ type: "VOUCHER", url: u }] })).toEqual([{ tipo: "voucher", url: u }]);
  });
  // ---------- segunda revisão de 18/12 ----------
  it("valor sem moeda não herda a moeda de outra tarifa nem de outro campo", () => {
    const com = (fares: unknown[]) => normalizarReserva({ id: 20, status: "CONFIRMED", bookingTours: [{ dateSelected: "2027-06-10", tour: { name: "P" }, fares }] })!.servicos[0];
    // Venda BRL 100 + venda "100" solta, numa tarifa cujo net é USD: não vira BRL 200.
    expect(com([{ priceSale: { currency: "BRL", amount: 100 } }, { priceSale: 100, priceNet: { currency: "USD", amount: 70 } }])).toMatchObject({
      moeda: null,
      valorVenda: null,
      valorNet: null,
    });
    // Nenhuma venda traz moeda: o total existe, a moeda não (e a do net não é emprestada); sem moeda não há comparação.
    const semMoeda = com([{ priceSale: 100, priceNet: { currency: "USD", amount: 70 } }, { priceSale: 50, priceNet: { currency: "USD", amount: 30 } }]);
    expect(semMoeda).toMatchObject({ moeda: null, valorVenda: 15000n, valorNet: null });
    expect(divergencia(semMoeda, { moeda: "USD", valorOriginal: 10000n })).toBeNull();
  });
  it("teto de arquivos: a URL já conhecida ainda é reclassificada para o tipo restrito, e o voucher atual sempre entra", () => {
    const url = (i: number) => `https://a.test/${i}.pdf`;
    const quarenta = Array.from({ length: 40 }, (_, i) => ({ type: "VOUCHER", url: url(i) }));
    const reclassificada = normalizarReserva({ id: 21, status: "CONFIRMED", attachments: [...quarenta, { type: "CONFIRMATION", url: url(3) }] })!.arquivos;
    expect(reclassificada).toHaveLength(40);
    expect(reclassificada.find((a) => a.url === url(3))!.tipo).toBe("confirmacao");
    const comVoucher = normalizarReserva({ id: 22, status: "CONFIRMED", urlVoucher: "https://a.test/voucher-atual.pdf", attachments: quarenta.map((a) => ({ ...a, type: "CONTRACT" })) })!.arquivos;
    expect(comVoucher).toHaveLength(40);
    expect(comVoucher).toContainEqual({ tipo: "voucher", url: "https://a.test/voucher-atual.pdf" });
  });
  it("3ª passada: a classificação restrita vale para a lista inteira, mesmo além do teto e quando a URL também é o urlVoucher", () => {
    const url = (i: number) => `https://a.test/${i}.pdf`;
    const U = "https://a.test/doc.pdf";
    const quarenta = Array.from({ length: 40 }, (_, i) => ({ type: i === 0 ? "CONTRACT" : "VOUCHER", url: url(i) }));
    // U só aparece como confirmação depois do teto, e é também o urlVoucher: não pode sair como voucher.
    const r = normalizarReserva({ id: 30, status: "CONFIRMED", urlVoucher: U, attachments: [...quarenta, { type: "CONFIRMATION", url: U }] })!;
    expect(r.arquivos).toHaveLength(40);
    expect(r.arquivos).toContainEqual({ tipo: "confirmacao", url: U });
    expect(r.arquivos.some((a) => a.url === U && a.tipo === "voucher")).toBe(false);
    // URL restrita que não coube na lista vai em `restritasForaDoTeto`, para reclassificar o que já estiver gravado.
    const cheia = normalizarReserva({ id: 31, status: "CONFIRMED", attachments: [...quarenta, { type: "RECEIPT", url: U }] })!;
    expect(cheia.arquivos).toHaveLength(40);
    expect(cheia.restritasForaDoTeto).toEqual([{ tipo: "recibo", url: U }]);
    expect(normalizarReserva(fixture)!.restritasForaDoTeto).toEqual([]);
  });
  it("3ª revisão: a ocorrência que restringe um documento vale em qualquer posição da resposta (sem recorte da lista)", () => {
    const U = "https://a.test/doc.pdf";
    const muitos = Array.from({ length: 2500 }, (_, i) => ({ type: "VOUCHER", url: `https://a.test/v/${i}.pdf` }));
    const r = normalizarReserva({ id: 40, status: "CONFIRMED", urlVoucher: U, attachments: [{ type: "VOUCHER", url: U }, ...muitos, { type: "CONFIRMATION", url: U }] })!;
    expect(r.arquivos.find((a) => a.url === U)).toEqual({ tipo: "confirmacao", url: U });
    expect(r.classificacaoIncompleta).toBe(false);
  });
  it("3ª revisão: quando não dá para guardar todas as restritas, a leitura se declara incompleta", () => {
    const restritas = Array.from({ length: 2100 }, (_, i) => ({ type: "CONTRACT", url: `https://a.test/c/${i}.pdf` }));
    const r = normalizarReserva({ id: 41, status: "CONFIRMED", attachments: restritas })!;
    expect(r.arquivos).toHaveLength(40);
    expect(r.restritasForaDoTeto).toHaveLength(2000);
    expect(r.classificacaoIncompleta).toBe(true);
  });
  it("4ª passada: anexo de tipo desconhecido restringe a URL que também é voucher; o tipo conhecido vale em qualquer caixa", () => {
    const U = "https://a.test/doc.pdf";
    const arquivos = (r: object) => normalizarReserva({ id: 50, status: "CONFIRMED", ...r })!.arquivos;
    expect(arquivos({ urlVoucher: U, attachments: [{ type: "INVOICE", url: U }] })).toEqual([{ tipo: "confirmacao", url: U }]);
    expect(arquivos({ attachments: [{ type: "VOUCHER", url: U }, { type: "Fatura", url: U }] })).toEqual([{ tipo: "confirmacao", url: U }]);
    expect(arquivos({ urlVoucher: U, attachments: [{ type: "confirmation", url: U }] })).toEqual([{ tipo: "confirmacao", url: U }]);
    // Só de tipo desconhecido (sem ser voucher em lugar nenhum): continua fora da lista.
    expect(arquivos({ attachments: [{ type: "INVOICE", url: U }] })).toEqual([]);
  });
  it("revisão de 960ea6b: a mesma URL escrita de outro jeito (caixa do esquema e do host, :443) é o mesmo arquivo", () => {
    const r = normalizarReserva({
      id: 60,
      status: "CONFIRMED",
      urlVoucher: "https://a.test/doc.pdf",
      attachments: [{ type: "CONFIRMATION", url: "HTTPS://A.TEST:443/doc.pdf" }, { type: "VOUCHER", url: "https://a.test/doc.pdf" }],
    })!;
    expect(r.arquivos).toEqual([{ tipo: "confirmacao", url: "https://a.test/doc.pdf" }]);
  });
  it("3ª passada: venda presente mas ilegível em todas as tarifas não deixa o net passar por custo", () => {
    const x = normalizarReserva({
      id: 32,
      status: "CONFIRMED",
      bookingTours: [{ dateSelected: "2027-06-10", tour: { name: "P" }, fares: [{ priceSale: { currency: "EUR", amount: "cem" }, priceNet: { currency: "EUR", amount: 80 } }] }],
    })!.servicos[0];
    expect(x).toMatchObject({ valorVenda: null, valorNet: null, moeda: null });
  });
  it("a chave tem tamanho máximo (o mesmo que a ação de vincular aceita), sem deixar de distinguir os serviços", () => {
    const loc = [{ code: "L".repeat(80), type: "SUPPLIER" }];
    const de = (nome: string) => ({ dateSelected: "2027-06-10", locators: loc, transfer: { name: nome } });
    const chaves = (lista: unknown[]) => normalizarReserva({ id: 23, status: "CONFIRMED", bookingTransfers: lista })!.servicos.map((s) => s.chave);
    const [a, b] = chaves([de("A".repeat(200)), de(`${"A".repeat(199)}B`)]);
    expect(a).not.toBe(b);
    expect(a.length).toBeLessThanOrEqual(MAXIMO_CHAVE);
    expect(b.length).toBeLessThanOrEqual(MAXIMO_CHAVE);
    expect(chaves([de(`${"A".repeat(199)}B`), de("A".repeat(200))]).sort()).toEqual([a, b].sort());
    expect(MAXIMO_CHAVE).toBeLessThanOrEqual(300);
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
  it("limite: até 9e15 centavos (90 trilhões); acima, null (não trava a gravação)", () => {
    expect(centavos("90000000000000")).toBe(MAXIMO_CENTAVOS);
    expect(centavos("-90000000000000")).toBe(-MAXIMO_CENTAVOS);
    expect(centavos("90000000000000.01")).toBeNull();
    expect(centavos("99999999999999999999")).toBeNull();
    expect(centavos(1e17)).toBeNull();
    expect(MAXIMO_CENTAVOS < BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
  });
  it("soma de tarifas acima do limite vira null; o resto da reserva segue", () => {
    const fare = { priceSale: { currency: "EUR", amount: "60000000000000" } };
    const x = normalizarReserva({ id: 9, status: "CANCELED", bookingAmount: { currency: "EUR", amount: "1e30" }, bookingTours: [{ tour: { name: "T" }, fares: [fare, fare] }] });
    expect(x?.status).toBe("CANCELED");
    expect(x?.valorTotal).toBeNull();
    expect(x?.servicos[0].valorVenda).toBeNull();
  });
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
  it("com localizador: categoria, localizador e início", () => {
    expect(chaveServico("hotel", "ABC", "2027-01-01", "x")).toBe("hotel|ABC|2027-01-01");
    // Dois transfers sob o mesmo localizador do fornecedor: a data os separa, não a ordem.
    expect(chaveServico("transfer", "L1", "2027-06-10", "a")).not.toBe(chaveServico("transfer", "L1", "2027-06-15", "a"));
  });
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

describe("nomes: a reserva costuma trazer só o primeiro nome e o último sobrenome", () => {
  const viagem = ["Maria Clara Souza Lima", "João Pedro Souza", "Ana"];
  it("nome da reserva contido no nome completo do passageiro (ou o contrário) não é 'fora da viagem'", () => {
    expect(nomesForaDaViagem(["MARIA LIMA", "Joao Souza", "Maria Clara Souza Lima", "Lima Maria"], viagem)).toEqual([]);
    expect(nomesForaDaViagem(["Maria Clara de Souza Lima Filha"], viagem)).toEqual([]);
  });
  it("continua avisando quem não bate: outro sobrenome, outro primeiro nome, nome de uma palavra só", () => {
    expect(nomesForaDaViagem(["Maria Prado", "Pedro Lima", "Maria", "Carlos Souza"], viagem)).toEqual(["Maria Prado", "Pedro Lima", "Maria", "Carlos Souza"]);
    expect(nomesForaDaViagem(["Ana"], viagem)).toEqual([]);
  });
});

describe("reChavear", () => {
  const gravado = (p: Partial<ServicoGravado> & { id: string; chave: string }): ServicoGravado => ({
    categoria: "transfer",
    inicio: "2027-06-10",
    descricao: "Transfer aeroporto - hotel",
    localizador: null,
    status: "RESERVED",
    ...p,
  });
  const novo = (p: Partial<ServicoNormalizado>) =>
    servico({ categoria: "transfer", descricao: "Transfer aeroporto - hotel", inicio: "2027-06-10", ...p, chave: p.chave ?? chaveServico(p.categoria ?? "transfer", p.localizador ?? null, p.inicio === undefined ? "2027-06-10" : p.inicio, p.descricao ?? "Transfer aeroporto - hotel") });

  it("sem localizador → com localizador: a linha ganha a chave nova", () => {
    const antes = chaveServico("transfer", null, "2027-06-10", "Transfer aeroporto - hotel");
    const depois = novo({ localizador: "TRF-1" });
    expect(reChavear([gravado({ id: "a", chave: antes })], [depois])).toEqual([{ id: "a", chave: depois.chave }]);
  });

  it("chave que continua não é tocada; nada some → nada a fazer", () => {
    const n = novo({ localizador: "TRF-1" });
    expect(reChavear([gravado({ id: "a", chave: n.chave, localizador: "TRF-1" })], [n])).toEqual([]);
  });

  it("data mudou num serviço com localizador: pareia pelo localizador", () => {
    const antes = gravado({ id: "a", chave: chaveServico("transfer", "L1", "2027-06-15", "x"), inicio: "2027-06-15", localizador: "L1" });
    const fica = gravado({ id: "b", chave: chaveServico("transfer", "L1", "2027-06-10", "x"), localizador: "L1" });
    const novos = [novo({ localizador: "L1", inicio: "2027-06-10" }), novo({ localizador: "L1", inicio: "2027-06-16" })];
    expect(fica.chave).toBe(novos[0].chave);
    expect(reChavear([antes, fica], novos)).toEqual([{ id: "a", chave: novos[1].chave }]);
  });

  it("dois candidatos no mesmo dia: a descrição desempata; sem desempate, não pareia", () => {
    const antes = gravado({ id: "a", chave: "transfer|2027-06-10|transfer aeroporto - hotel" });
    const ida = novo({ localizador: "L1", descricao: "Transfer aeroporto - hotel" });
    const volta = novo({ localizador: "L2", descricao: "Transfer hotel - aeroporto" });
    expect(reChavear([antes], [ida, volta])).toEqual([{ id: "a", chave: ida.chave }]);
    const outra = gravado({ id: "a", chave: "transfer|2027-06-10|outro", descricao: "Outro" });
    expect(reChavear([outra], [ida, volta])).toEqual([]);
  });

  it("duas linhas disputando a mesma chave nova: só a de mesma descrição; empate total → nenhuma", () => {
    const n = novo({ localizador: "L1" });
    const igual = gravado({ id: "a", chave: "transfer|2027-06-10|transfer aeroporto - hotel" });
    const diferente = gravado({ id: "b", chave: "transfer|2027-06-10|outro", descricao: "Outro" });
    expect(reChavear([igual, diferente], [n])).toEqual([{ id: "a", chave: n.chave }]);
    const gemea = gravado({ id: "c", chave: "transfer|2027-06-10|transfer aeroporto - hotel#2" });
    expect(reChavear([igual, gemea], [n])).toEqual([]);
  });

  it("empate entre uma linha viva e uma REMOVIDA: fica a viva", () => {
    const n = novo({ localizador: "L1" });
    const viva = gravado({ id: "a", chave: "transfer|2027-06-10|transfer aeroporto - hotel" });
    const removida = gravado({ id: "b", chave: "transfer|2027-06-10|transfer aeroporto - hotel#2", status: "REMOVIDO" });
    expect(reChavear([viva, removida], [n])).toEqual([{ id: "a", chave: n.chave }]);
  });

  it("outra categoria ou outro dia sem localizador em comum: não pareia", () => {
    const antes = gravado({ id: "a", chave: "transfer|2027-06-10|transfer aeroporto - hotel" });
    expect(reChavear([antes], [novo({ categoria: "passeio", localizador: "L1" })])).toEqual([]);
    expect(reChavear([antes], [novo({ inicio: "2027-06-11", localizador: "L1" })])).toEqual([]);
  });

  it("T4: o localizador decide antes da data (o item do serviço retirado não vai para o que só mudou de dia)", () => {
    const retirado = gravado({ id: "a", chave: "transfer|2027-06-10|transfer aeroporto - hotel" });
    const ficou = gravado({ id: "b", chave: chaveServico("transfer", "L2", "2027-06-12", "Outro"), inicio: "2027-06-12", localizador: "L2", descricao: "Outro" });
    const n = novo({ localizador: "L2", inicio: "2027-06-10", descricao: "Outro" });
    expect(reChavear([retirado, ficou], [n])).toEqual([{ id: "b", chave: n.chave }]);
  });

  it("T4: mesmo dia com localizadores conhecidos e diferentes não pareia (é outro serviço)", () => {
    const retirado = gravado({ id: "a", chave: chaveServico("transfer", "L1", "2027-06-10", "x"), localizador: "L1" });
    expect(reChavear([retirado], [novo({ localizador: "L9", descricao: "Outro transfer" })])).toEqual([]);
    expect(reChavear([retirado], [novo({ localizador: "L9" })])).toEqual([]);
  });

  it("T4: sem data dos dois lados, só pareia com a mesma descrição", () => {
    const semData = gravado({ id: "a", chave: "outro||onibus", categoria: "outro", inicio: null, descricao: "Ônibus" });
    expect(reChavear([semData], [novo({ categoria: "outro", inicio: null, descricao: "Sala VIP", localizador: "V1" })])).toEqual([]);
    const mesmo = novo({ categoria: "outro", inicio: null, descricao: "Ônibus", localizador: "B1" });
    expect(reChavear([semData], [mesmo])).toEqual([{ id: "a", chave: mesmo.chave }]);
  });
});

describe("gemeosAmbiguos", () => {
  const g = (p: Partial<GemeoGravado> & { id: string }): GemeoGravado => ({
    categoria: "trem",
    inicio: null,
    descricao: "Trem",
    localizador: "TR-9",
    status: "CONFIRMED",
    fim: null,
    moeda: "EUR",
    valorNet: null,
    valorVenda: 5000n,
    comissao: null,
    itemId: null,
    ...p,
  });
  const n = (p: Partial<ServicoNormalizado> = {}) =>
    servico({ categoria: "trem", inicio: null, descricao: "Trem", localizador: "TR-9", valorNet: null, valorVenda: 5000n, ...p });

  it("serviço único ou gêmeos com o mesmo item: nada a limpar", () => {
    expect(gemeosAmbiguos([g({ id: "a", itemId: "i1" })], [n({ valorVenda: 9000n })])).toEqual([]);
    expect(gemeosAmbiguos([g({ id: "a", itemId: "i1" }), g({ id: "b", itemId: "i1", valorVenda: 7000n })], [n()])).toEqual([]);
    expect(gemeosAmbiguos([g({ id: "a" }), g({ id: "b" })], [n(), n(), n()])).toEqual([]);
  });

  it("mesmos gêmeos (só a ordem ou nada mudou) e mudança de status igual para todos: mantém", () => {
    const gravados = [g({ id: "a", itemId: "i1" }), g({ id: "b", itemId: "i2", valorVenda: 7000n })];
    expect(gemeosAmbiguos(gravados, [n({ valorVenda: 7000n }), n()])).toEqual([]);
    expect(gemeosAmbiguos(gravados, [n({ status: "CANCELED" }), n({ valorVenda: 7000n })])).toEqual([]);
    const iguais = [g({ id: "a", itemId: "i1", status: "RESERVED" }), g({ id: "b", itemId: "i2", status: "RESERVED" })];
    expect(gemeosAmbiguos(iguais, [n(), n()])).toEqual([]);
  });

  it("um gêmeo sumiu, apareceu ou mudou de valor, com itens diferentes: limpa os itens do grupo", () => {
    const gravados = [g({ id: "a", itemId: "i1" }), g({ id: "b", itemId: "i2" })];
    expect(gemeosAmbiguos(gravados, [n()]).sort()).toEqual(["a", "b"]);
    expect(gemeosAmbiguos(gravados, [n(), n({ valorVenda: 8000n })]).sort()).toEqual(["a", "b"]);
    expect(gemeosAmbiguos([g({ id: "a", itemId: "i1" })], [n(), n()])).toEqual(["a"]);
  });

  it("gêmeos de mesmo valor, itens diferentes, e só um muda de status: não dá para saber qual; limpa", () => {
    const gravados = [g({ id: "a", itemId: "i1" }), g({ id: "b", itemId: "i2" })];
    expect(gemeosAmbiguos(gravados, [n(), n({ status: "CANCELED" })]).sort()).toEqual(["a", "b"]);
  });

  it("serviços de identidade diferente não se misturam", () => {
    const gravados = [g({ id: "a", itemId: "i1" }), g({ id: "b", itemId: "i2", localizador: "TR-OUTRO" })];
    expect(gemeosAmbiguos(gravados, [n(), n({ localizador: "TR-OUTRO", valorVenda: 1n })])).toEqual([]);
  });
});

describe("descricaoTrocada: outro serviço sob a mesma chave não herda o item", () => {
  const K = "transfer|TRF-1|2027-06-10";
  const novo = (descricao: string, chave = K) => servico({ categoria: "transfer", localizador: "TRF-1", descricao, chave });
  it("mesma chave e outra descrição: o item da linha é limpo; mesma descrição (sem acento nem caixa) ou linha sem item: nada", () => {
    const linha = { id: "a", chave: K, descricao: "Aeroporto para hotel", itemId: "i1" };
    expect(descricaoTrocada([linha], [novo("Hotel para aeroporto")])).toEqual(["a"]);
    expect(descricaoTrocada([linha], [novo("AEROPORTO  para Hotel")])).toEqual([]);
    expect(descricaoTrocada([{ ...linha, itemId: null }], [novo("Hotel para aeroporto")])).toEqual([]);
    expect(descricaoTrocada([linha], [novo("Hotel para aeroporto", "transfer|OUTRO|2027-06-10")])).toEqual([]);
  });
});

describe("reChavearGemeos: a linha acompanha o conteúdo do gêmeo, não a chave", () => {
  const K = "trem|TR-9|";
  const g = (p: Partial<GemeoGravado> & { id: string; chave: string }): GemeoGravado & { chave: string } => ({
    categoria: "trem", inicio: null, descricao: "Trem", localizador: "TR-9", status: "CONFIRMED", fim: null, moeda: "EUR",
    valorNet: null, valorVenda: 5000n, comissao: null, itemId: null, ...p,
  });
  const n = (chave: string, valorVenda: bigint, p: Partial<ServicoNormalizado> = {}) =>
    servico({ categoria: "trem", inicio: null, descricao: "Trem", localizador: "TR-9", valorNet: null, valorVenda, chave, ...p });
  const aplicar = (gravados: (GemeoGravado & { chave: string })[], novos: ServicoNormalizado[]) => {
    const pares = new Map(reChavearGemeos(gravados, novos).map((x) => [x.id, x.chave]));
    return Object.fromEntries(gravados.map((x) => [x.id, pares.get(x.id) ?? x.chave]));
  };

  it("o de 50 sai e fica o de 70: a linha do 70 passa para a chave que sobrou e a do 50 sai do caminho", () => {
    const gravados = [g({ id: "a", chave: K, valorVenda: 5000n }), g({ id: "b", chave: `${K}#2`, valorVenda: 7000n })];
    const depois = aplicar(gravados, [n(K, 7000n)]);
    expect(depois.b).toBe(K);
    expect(depois.a).not.toBe(K);
    expect(depois.a).not.toBe(`${K}#2`);
  });

  it("nada mudou, só a ordem, ou só o status: nenhuma linha troca de chave", () => {
    const gravados = [g({ id: "a", chave: K, valorVenda: 5000n }), g({ id: "b", chave: `${K}#2`, valorVenda: 7000n })];
    expect(reChavearGemeos(gravados, [n(`${K}#2`, 7000n), n(K, 5000n)])).toEqual([]);
    expect(reChavearGemeos(gravados, [n(K, 5000n, { status: "CANCELED" }), n(`${K}#2`, 7000n, { status: "CANCELED" })])).toEqual([]);
  });

  it("entra um gêmeo mais barato: a linha antiga acompanha o seu valor e a nova chave fica para o que entrou", () => {
    const gravados = [g({ id: "a", chave: K, valorVenda: 5000n })];
    expect(aplicar(gravados, [n(K, 3000n), n(`${K}#2`, 5000n)])).toEqual({ a: `${K}#2` });
  });

  it("um muda de valor: o que continua igual fica na sua linha e o outro, por eliminação, na dele", () => {
    const gravados = [g({ id: "a", chave: K, valorVenda: 5000n }), g({ id: "b", chave: `${K}#2`, valorVenda: 7000n })];
    // 50 → 80: na ordem do conteúdo, o 70 vira a primeira chave e o 80 a segunda.
    expect(aplicar(gravados, [n(K, 7000n), n(`${K}#2`, 8000n)])).toEqual({ a: `${K}#2`, b: K });
  });

  it("serviço sem gêmeo não é tocado", () => {
    expect(reChavearGemeos([g({ id: "a", chave: K })], [n(K, 9000n)])).toEqual([]);
  });

  it("3ª passada: a chave de destino ocupada por uma linha de OUTRA descrição é liberada antes (sem violar o índice único)", () => {
    // A linha "y" ficou com a chave curta numa leitura anterior; o gêmeo de 200, removido, guarda a chave #2.
    const y = g({ id: "y", chave: K, descricao: "Outro trem", valorVenda: 9000n });
    const removido = g({ id: "b", chave: `${K}#2`, valorVenda: 20000n, status: "REMOVIDO" });
    const depois = aplicar([y, removido], [n(K, 20000n), n(`${K}#2`, 30000n)]);
    expect(depois.b).toBe(K);
    expect(depois.y).not.toBe(K);
    expect(new Set(Object.values(depois)).size).toBe(2);
  });
});

describe("tipoEfetivo (memória da reserva)", () => {
  it("a linha voucher com URL restrita na memória vale como restrita; o resto fica como a linha diz", () => {
    expect(tipoEfetivo("voucher", "confirmacao")).toBe("confirmacao");
    expect(tipoEfetivo("voucher", null)).toBe("voucher");
    expect(tipoEfetivo("recibo", null)).toBe("recibo");
    expect(tipoEfetivo("contrato", "confirmacao")).toBe("contrato");
  });
});

describe("arquivoVisivel (Ruling J)", () => {
  it("voucher para todos; confirmação, contrato e recibo só na camada estratégica", () => {
    expect(arquivoVisivel("voucher", false)).toBe(true);
    for (const t of ["confirmacao", "contrato", "recibo"] as const) {
      expect(arquivoVisivel(t, false)).toBe(false);
      expect(arquivoVisivel(t, true)).toBe(true);
    }
  });
});

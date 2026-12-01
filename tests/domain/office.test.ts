import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ErroLeitura, textoDoDocx, textoDoXlsx } from "@/server/integracoes/office";

const NS_W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function docx(corpo: string): Uint8Array {
  return zipSync({
    "[Content_Types].xml": strToU8("<Types/>"),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS_W}><w:body>${corpo}</w:body></w:document>`),
  });
}

const p = (...runs: string[]) => `<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr>${runs.join("")}</w:p>`;
const r = (t: string) => `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${t}</w:t></w:r>`;
const tc = (...ps: string[]) => `<w:tc><w:tcPr><w:tcW w:w="100"/></w:tcPr>${ps.join("")}</w:tc>`;
const tr = (...tcs: string[]) => `<w:tr><w:trPr/>${tcs.join("")}</w:tr>`;
const tbl = (...trs: string[]) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid>${trs.join("")}</w:tbl>`;

describe("textoDoDocx", () => {
  it("parágrafos, quebra e tabela saem na ordem do documento, com entidades decodificadas", () => {
    const bytes = docx(
      p(r("Roteiro "), r("Roma &amp; Paris")) +
        p(r("Linha 1"), "<w:r><w:br/></w:r>", r("Linha 2 &lt;3&gt;")) +
        tbl(tr(tc(p(r("Dia"))), tc(p(r("Cidade")))), tr(tc(p(r("1"))), tc(p(r("Roma"))))) +
        "<w:p/>" +
        p(r("Fim &#233;&#xE7; &amp;lt;")),
    );
    expect(textoDoDocx(bytes)).toBe("Roteiro Roma & Paris\nLinha 1\nLinha 2 <3>\nDia | Cidade\n1 | Roma\n\nFim éç &lt;");
  });

  it("ignora texto fora de w:t (propriedades, w:tab vira tabulação)", () => {
    const bytes = docx(p(r("A"), "<w:r><w:tab/></w:r>", r("B"), "<w:r><w:instrText>PAGE</w:instrText></w:r>"));
    expect(textoDoDocx(bytes)).toBe("A\tB");
  });

  it("sem word/document.xml dá ErroLeitura", () => {
    const bytes = zipSync({ "outra.xml": strToU8("<x/>") });
    expect(() => textoDoDocx(bytes)).toThrow(ErroLeitura);
  });

  it("bytes que não são zip dão ErroLeitura", () => {
    expect(() => textoDoDocx(strToU8("isto não é um zip, é um .docx falso"))).toThrow(ErroLeitura);
    expect(() => textoDoDocx(new Uint8Array(0))).toThrow(ErroLeitura);
  });

  it("total descompactado acima de 20 MB dá ErroLeitura (zip-bomba)", () => {
    const bomba = zipSync({ "word/document.xml": new Uint8Array(21 * 1024 * 1024) });
    expect(bomba.length).toBeLessThan(5 * 1024 * 1024);
    expect(() => textoDoDocx(bomba)).toThrow(ErroLeitura);
  });

  it("DOCTYPE (entidades externas) dá ErroLeitura", () => {
    const bytes = zipSync({
      "word/document.xml": strToU8(`<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><w:document ${NS_W}><w:body>${p(r("&e;"))}</w:body></w:document>`),
    });
    expect(() => textoDoDocx(bytes)).toThrow(ErroLeitura);
  });

  it("XML hostil com milhares de tags sem fechar termina rápido", () => {
    const lixo = "<w:p><w:t>a".repeat(200_000) + "<<<<".repeat(100_000);
    const inicio = Date.now();
    textoDoDocx(docx(lixo));
    expect(Date.now() - inicio).toBeLessThan(3000);
  });

  it("célula de tabela com um milhão de espaços termina rápido", () => {
    const bytes = docx(tbl(tr(tc(p(r(" ".repeat(1_000_000) + "fim"))))));
    const inicio = Date.now();
    expect(textoDoDocx(bytes).endsWith("fim")).toBe(true);
    expect(Date.now() - inicio).toBeLessThan(3000);
  });

  it("tamanho declarado menor que o real: a saída fica limitada ao declarado (não estoura a memória)", () => {
    const real = "<w:p><w:r><w:t>" + "a".repeat(100_000) + "</w:t></w:r></w:p>";
    const zip = docx(real);
    // Altera o tamanho descompactado declarado no diretório central (offset 24 após PK\x01\x02).
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let alterou = false;
    for (let i = 0; i + 46 <= zip.length; i++) {
      if (dv.getUint32(i, true) === 0x02014b50) {
        const nomeLen = dv.getUint16(i + 28, true);
        const nome = new TextDecoder().decode(zip.subarray(i + 46, i + 46 + nomeLen));
        if (nome === "word/document.xml") {
          dv.setUint32(i + 24, 50, true);
          alterou = true;
        }
      }
    }
    expect(alterou).toBe(true);
    let texto = "";
    try {
      texto = textoDoDocx(zip);
    } catch (e) {
      expect(e).toBeInstanceOf(ErroLeitura);
    }
    expect(texto.length).toBeLessThanOrEqual(50);
  });
});

function xlsx(arquivos: Record<string, string>): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries(arquivos).map(([k, v]) => [k, strToU8(v)])));
}

const WORKBOOK = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Custos &amp; Margem" sheetId="1" r:id="rId2"/><sheet name="Vazia" sheetId="2" r:id="rId1"/></sheets></workbook>`;
const RELS = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
const SHARED = `<?xml version="1.0"?><sst count="3" uniqueCount="3"><si><t>Hotel, Roma</t></si><si><r><t>Pa</t></r><r><rPr><b/></rPr><t>rte &quot;2&quot;</t></r><rPh><t>FONETICA</t></rPh></si><si><t>Total</t></si></sst>`;
const SHEET2 = `<?xml version="1.0"?><worksheet><cols><col min="1" max="3"/></cols><sheetData>
<row r="1"><c r="C1" t="s"><v>2</v></c><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
<row r="2"><c r="A2"><v>1234.5</v></c><c r="B2" t="b"><v>1</v></c><c r="C2" t="b"><v>0</v></c></row>
<row r="3"><c r="A3" s="1"><v>46357</v></c><c r="B3"><f>A2*2</f><v>2469</v></c><c r="D3" t="inlineStr"><is><t>texto &lt;direto&gt;</t></is></c></row>
<row r="5"><c r="A5"/><c r="B5" t="str"><f>"x"&amp;"y"</f><v>xy</v></c><c t="e"><v>#DIV/0!</v></c></row>
</sheetData></worksheet>`;
const SHEET1 = `<?xml version="1.0"?><worksheet><sheetData/></worksheet>`;

describe("textoDoXlsx", () => {
  it("abas pelo workbook e pelos relacionamentos; valores de célula; CSV com aspas", () => {
    const bytes = xlsx({
      "xl/workbook.xml": WORKBOOK,
      "xl/_rels/workbook.xml.rels": RELS,
      "xl/sharedStrings.xml": SHARED,
      "xl/worksheets/sheet1.xml": SHEET1,
      "xl/worksheets/sheet2.xml": SHEET2,
    });
    expect(textoDoXlsx(bytes)).toBe(
      [
        "Aba: Custos & Margem",
        '"Hotel, Roma","Parte ""2""",Total',
        "1234.5,VERDADEIRO,FALSO",
        "46357,2469,,texto <direto>",
        ",xy,#DIV/0!",
        "",
        "Aba: Vazia",
      ].join("\n"),
    );
  });

  it("índice de texto compartilhado fora do intervalo fica vazio", () => {
    const bytes = xlsx({
      "xl/workbook.xml": WORKBOOK,
      "xl/_rels/workbook.xml.rels": RELS,
      "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>99</v></c><c r="B1"><v>7</v></c></row></sheetData></worksheet>`,
    });
    expect(textoDoXlsx(bytes)).toBe("Aba: Custos & Margem\n,7\n\nAba: Vazia");
  });

  it("sem xl/workbook.xml dá ErroLeitura", () => {
    expect(() => textoDoXlsx(xlsx({ "xl/worksheets/sheet1.xml": SHEET1 }))).toThrow(ErroLeitura);
  });

  it("bytes que não são zip dão ErroLeitura", () => {
    expect(() => textoDoXlsx(strToU8("PK corrompido"))).toThrow(ErroLeitura);
  });

  it("total descompactado acima de 20 MB dá ErroLeitura", () => {
    const bomba = zipSync({
      "xl/workbook.xml": strToU8(WORKBOOK),
      "xl/worksheets/sheet1.xml": new Uint8Array(11 * 1024 * 1024),
      "xl/worksheets/sheet2.xml": new Uint8Array(11 * 1024 * 1024),
    });
    expect(() => textoDoXlsx(bomba)).toThrow(ErroLeitura);
  });

  it("XML hostil com milhares de células sem fechar termina rápido", () => {
    const lixo = `<worksheet><sheetData><row r="1">${'<c r="A1"><v>1'.repeat(200_000)}</sheetData></worksheet>`;
    const bytes = xlsx({ "xl/workbook.xml": WORKBOOK, "xl/_rels/workbook.xml.rels": RELS, "xl/worksheets/sheet2.xml": lixo });
    const inicio = Date.now();
    textoDoXlsx(bytes);
    expect(Date.now() - inicio).toBeLessThan(3000);
  });

  it("500 mil linhas com só uma célula vazia em XFD terminam rápido e não geram linhas", () => {
    const lixo = `<worksheet><sheetData>${'<row><c r="XFD1"/></row>'.repeat(500_000)}</sheetData></worksheet>`;
    const bytes = xlsx({ "xl/workbook.xml": WORKBOOK, "xl/_rels/workbook.xml.rels": RELS, "xl/worksheets/sheet2.xml": lixo });
    const inicio = Date.now();
    expect(textoDoXlsx(bytes)).toBe("Aba: Custos & Margem\n\nAba: Vazia");
    expect(Date.now() - inicio).toBeLessThan(3000);
  });

  it("milhares de tags de célula com atributo enorme (perto do teto) terminam rápido", () => {
    const lixo = `<worksheet><sheetData><row>${`<c ${"a".repeat(4000)}>`.repeat(3000)}</row></sheetData></worksheet>`;
    const bytes = xlsx({ "xl/workbook.xml": WORKBOOK, "xl/_rels/workbook.xml.rels": RELS, "xl/worksheets/sheet2.xml": lixo });
    const inicio = Date.now();
    textoDoXlsx(bytes);
    expect(Date.now() - inicio).toBeLessThan(3000);
  });

  it("atributos com espaços e aspas simples", () => {
    const bytes = xlsx({
      "xl/workbook.xml": `<workbook><sheets><sheet  name = 'Aba &apos;1&apos;' r:id = "rId1" /></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id='rId1' Target='worksheets/x.xml'/></Relationships>`,
      "xl/worksheets/x.xml": `<worksheet><sheetData><row><c r='B1'><v>5</v></c></row></sheetData></worksheet>`,
    });
    expect(textoDoXlsx(bytes)).toBe("Aba: Aba '1'\n,5");
  });
});

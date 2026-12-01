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
// cellXfs: 0 geral, 1 data embutida (14). O xf de cellStyleXfs vem antes e não conta.
const STYLES = `<?xml version="1.0"?><styleSheet><cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" xfId="0"/><xf numFmtId="14" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`;

describe("textoDoXlsx", () => {
  it("abas pelo workbook e pelos relacionamentos; valores de célula; CSV com aspas", () => {
    const bytes = xlsx({
      "xl/workbook.xml": WORKBOOK,
      "xl/_rels/workbook.xml.rels": RELS,
      "xl/sharedStrings.xml": SHARED,
      "xl/styles.xml": STYLES,
      "xl/worksheets/sheet1.xml": SHEET1,
      "xl/worksheets/sheet2.xml": SHEET2,
    });
    expect(textoDoXlsx(bytes)).toBe(
      [
        "Aba: Custos & Margem",
        '"Hotel, Roma","Parte ""2""",Total',
        "1234.5,VERDADEIRO,FALSO",
        "01/12/2026,2469,,texto <direto>",
        ",xy,#DIV/0!",
        "",
        "Aba: Vazia",
      ].join("\n"),
    );
  });

  describe("datas pelo estilo da célula (xl/styles.xml)", () => {
    // cellXfs (índice = atributo s): 0 geral, 1 embutido 14, 2 próprio data+hora, 3 próprio "dias" entre aspas,
    // 4 próprio [Red], 5 embutido 22, 6 embutido 20 (só hora), 7 próprio texto escapado, 8 moeda com [$R$-416],
    // 9 próprio mmm/yy, 10 próprio só hora (h:mm), 11 id sem numFmt (fica como número), 12 [h]:mm e 13 [mm]:ss (duração).
    // Iscas: o xf de cellStyleXfs vem antes e o numFmt de dxfs (fora de numFmts) reusa o id 165 com formato de data.
    const ESTILOS = `<styleSheet>
<numFmts count="6"><numFmt numFmtId="164" formatCode="dd/mm/yyyy\\ hh:mm"/><numFmt numFmtId="165" formatCode="0.00&quot; dias&quot;"/><numFmt numFmtId="166" formatCode="[Red]0.00"/><numFmt numFmtId="167" formatCode="\\d0"/><numFmt numFmtId="168" formatCode="[$R$-416]\\ #,##0.00"/><numFmt numFmtId="169" formatCode="mmm/yy"/><numFmt numFmtId="170" formatCode="h:mm"/><numFmt numFmtId="171" formatCode="[h]:mm"/><numFmt numFmtId="172" formatCode="[mm]:ss"/></numFmts>
<cellStyleXfs count="2"><xf numFmtId="14"/><xf numFmtId="14"/></cellStyleXfs>
<cellXfs count="12"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/><xf numFmtId="22"/><xf numFmtId="20"/><xf numFmtId="167"/><xf numFmtId="168"/><xf numFmtId="169"/><xf numFmtId="170"/><xf numFmtId="999"/><xf numFmtId="171"/><xf numFmtId="172"/></cellXfs>
<dxfs count="1"><dxf><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/></dxf></dxfs>
</styleSheet>`;
    const umaAba = (linhas: string, workbook = `<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`) =>
      xlsx({
        "xl/workbook.xml": workbook,
        "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
        "xl/styles.xml": ESTILOS,
        "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${linhas}</sheetData></worksheet>`,
      });
    const c = (s: number | null, v: string, t?: string) =>
      `<c${s === null ? "" : ` s="${s}"`}${t ? ` t="${t}"` : ""}><v>${v}</v></c>`;

    it("formatos de data embutidos e próprios saem dd/mm/aaaa; hora só quando o formato tem e a fração não é zero", () => {
      const bytes = umaAba(
        `<row>${c(1, "46357")}${c(2, "46357.75")}${c(2, "46357")}${c(5, "30117.5")}${c(9, "46357")}${c(1, "46357.999999")}</row>`,
      );
      expect(textoDoXlsx(bytes)).toBe("Aba: A\n01/12/2026,01/12/2026 18:00,01/12/2026,15/06/1982 12:00,01/12/2026,02/12/2026");
    });

    it("formatos que não são data ficam como número (aspas, colchetes, escape, moeda, geral, id desconhecido, sem estilo)", () => {
      const bytes = umaAba(`<row>${c(3, "2.5")}${c(4, "46357")}${c(7, "46357")}${c(8, "46357")}${c(0, "46357")}${c(11, "46357")}${c(null, "46357")}${c(42, "46357")}</row>`);
      expect(textoDoXlsx(bytes)).toBe("Aba: A\n2.5,46357,46357,46357,46357,46357,46357,46357");
    });

    it("só hora (embutido 20 e h:mm próprio) sai hh:mm; texto, booleano, erro e valor inválido com estilo de data não mudam", () => {
      const bytes = umaAba(`<row>${c(6, "0.5")}${c(10, "0.75")}${c(1, "1", "s")}${c(1, "1", "b")}${c(1, "#N/A", "e")}${c(1, "-3")}${c(1, "abc")}${c(1, "x", "str")}</row>`);
      expect(textoDoXlsx(bytes)).toBe("Aba: A\n12:00,18:00,,VERDADEIRO,#N/A,-3,abc,x");
    });

    it("duração ([h]:mm, [mm]:ss) não vira data: abaixo de um dia sai hh:mm, acima fica o número", () => {
      const bytes = umaAba(`<row>${c(12, "0.5")}${c(12, "1.5")}${c(13, "0.25")}</row>`);
      expect(textoDoXlsx(bytes)).toBe("Aba: A\n12:00,1.5,06:00");
    });

    it("sistema de datas 1904 (workbookPr date1904)", () => {
      for (const flag of ["1", "true"]) {
        const wb = `<workbook><workbookPr date1904="${flag}"/><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`;
        expect(textoDoXlsx(umaAba(`<row>${c(1, "44895")}${c(2, "44895.25")}</row>`, wb))).toBe("Aba: A\n01/12/2026,01/12/2026 06:00");
      }
      const wb0 = `<workbook><workbookPr date1904="0"/><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>`;
      expect(textoDoXlsx(umaAba(`<row>${c(1, "46357")}</row>`, wb0))).toBe("Aba: A\n01/12/2026");
    });

    it("datas antes de 01/03/1900 (bug do ano bissexto de 1900 do Excel)", () => {
      expect(textoDoXlsx(umaAba(`<row>${c(1, "1")}${c(1, "59")}${c(1, "61")}</row>`))).toBe("Aba: A\n01/01/1900,28/02/1900,01/03/1900");
    });

    it("styles.xml entra no teto de 20 MB descompactados", () => {
      const bomba = zipSync({
        "xl/workbook.xml": strToU8(WORKBOOK),
        "xl/styles.xml": new Uint8Array(21 * 1024 * 1024),
      });
      expect(() => textoDoXlsx(bomba)).toThrow(ErroLeitura);
    });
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

import "server-only";
import { unzipSync } from "fflate";

// Extração de texto de Word (.docx) e Excel (.xlsx) no servidor (usada só por `drive_ler_arquivo`).
// O arquivo chega com no máximo LIMITE_UPLOAD_BYTES (5 MB); aqui só se abrem as partes necessárias do zip, somando o
// tamanho descompactado declarado antes de descompactar (teto de 20 MB). O XML é lido por um varredor linear
// (indexOf, sem regex com retrocesso) sobre as tags conhecidas: só as 5 entidades padrão e as referências numéricas
// são decodificadas; DOCTYPE/ENTITY é recusado, então nenhuma entidade externa é resolvida.

/** Arquivo que não dá para ler (não é zip, corrompido, sem a parte principal ou grande demais descompactado). */
export class ErroLeitura extends Error {
  constructor(motivo: string) {
    super(motivo);
    this.name = "ErroLeitura";
  }
}

const LIMITE_DESCOMPACTADO = 20 * 1024 * 1024;
const MAX_ENTRADAS_ZIP = 5000;
// Teto do texto produzido (bem acima dos 20.000 caracteres que a ferramenta devolve): impede que um arquivo pequeno
// gere texto gigante (ex.: milhares de linhas com uma célula na coluna XFD). Ao atingir o teto, a leitura para.
const MAX_TEXTO = 2_000_000;
const MAX_COLUNA = 16_384;
const MAX_TAG = 4096;

type Orcamento = { total: number };

function abrirZip(bytes: Uint8Array, quer: (nome: string) => boolean, orc: Orcamento): Record<string, Uint8Array> {
  let entradas = 0;
  try {
    return unzipSync(bytes, {
      filter(f) {
        // O número de entradas vem do arquivo (zip64 permite forjar bilhões): limita as voltas.
        if (++entradas > MAX_ENTRADAS_ZIP) throw new ErroLeitura("Zip com entradas demais.");
        if (!quer(f.name)) return false;
        if (f.compression !== 0 && f.compression !== 8) throw new ErroLeitura("Compressão desconhecida.");
        // O fflate aloca `originalSize` logo depois do filtro: a soma é conferida antes de descompactar.
        // Entrada sem compressão é copiada pelo tamanho compactado, por isso vale o maior dos dois.
        orc.total += Math.max(f.size, f.originalSize);
        if (orc.total > LIMITE_DESCOMPACTADO) throw new ErroLeitura("Arquivo grande demais descompactado.");
        return true;
      },
    });
  } catch (e) {
    if (e instanceof ErroLeitura) throw e;
    throw new ErroLeitura("Arquivo não é um zip válido.");
  }
}

function utf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes);
}

const ENTIDADES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodificar(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(amp|lt|gt|quot|apos|#[0-9]{1,7}|#x[0-9a-fA-F]{1,6});/g, (orig, ent: string) => {
    if (ent[0] !== "#") return ENTIDADES[ent];
    const cod = ent[1] === "x" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
    if (cod > 0x10ffff || (cod >= 0xd800 && cod <= 0xdfff)) return orig;
    return String.fromCodePoint(cod);
  });
}

type Atributos = Record<string, string>;

function atributos(tag: string): Atributos {
  // Tag real de célula, aba ou relacionamento tem poucas centenas de caracteres; uma tag enorme é arquivo forjado
  // (e faria a regex abaixo retroceder demais).
  if (tag.length > MAX_TAG) throw new ErroLeitura("Tag grande demais.");
  const out: Atributos = {};
  // Varredura à mão, em uma passada: nome=, espaços opcionais e valor entre aspas simples ou duplas.
  const n = tag.length;
  let i = 0;
  while (i < n) {
    while (i < n && (tag[i] === " " || tag[i] === "\t" || tag[i] === "\n" || tag[i] === "\r" || tag[i] === "/")) i++;
    const ini = i;
    while (i < n && tag[i] !== "=" && tag[i] !== " " && tag[i] !== "\t" && tag[i] !== "\n" && tag[i] !== "\r" && tag[i] !== "/") i++;
    const nome = tag.slice(ini, i);
    while (i < n && (tag[i] === " " || tag[i] === "\t" || tag[i] === "\n" || tag[i] === "\r")) i++;
    if (tag[i] !== "=") continue;
    i++;
    while (i < n && (tag[i] === " " || tag[i] === "\t" || tag[i] === "\n" || tag[i] === "\r")) i++;
    const aspa = tag[i];
    if (aspa !== '"' && aspa !== "'") continue;
    const fim = tag.indexOf(aspa, i + 1);
    if (fim < 0) break;
    if (nome) out[nome] = decodificar(tag.slice(i + 1, fim));
    i = fim + 1;
  }
  return out;
}

type Eventos = {
  abrir(nome: string, tag: string, autoFecha: boolean): void;
  fechar(nome: string): void;
  texto(t: string): void;
};

/** Varre o XML em ordem, em tempo linear: cada caractere é examinado um número constante de vezes. */
function varrerXml(xml: string, ev: Eventos): void {
  const n = xml.length;
  let i = 0;
  let proxGt = -1;
  while (i < n) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      ev.texto(decodificar(xml.slice(i)));
      return;
    }
    if (lt > i) ev.texto(decodificar(xml.slice(i, lt)));
    if (xml.startsWith("<!--", lt)) {
      const fim = xml.indexOf("-->", lt + 4);
      if (fim < 0) return;
      i = fim + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const fim = xml.indexOf("]]>", lt + 9);
      if (fim < 0) return;
      ev.texto(xml.slice(lt + 9, fim));
      i = fim + 3;
      continue;
    }
    if (xml.startsWith("<!", lt)) throw new ErroLeitura("XML com DOCTYPE ou ENTITY não é aceito.");
    if (xml.startsWith("<?", lt)) {
      const fim = xml.indexOf("?>", lt + 2);
      if (fim < 0) return;
      i = fim + 2;
      continue;
    }
    if (proxGt <= lt) proxGt = xml.indexOf(">", lt + 1);
    if (proxGt < 0) return;
    const outroLt = xml.indexOf("<", lt + 1);
    if (outroLt >= 0 && outroLt < proxGt) {
      // "<" solto: trata como lixo e segue do próximo "<".
      i = outroLt;
      continue;
    }
    const tag = xml.slice(lt + 1, proxGt);
    i = proxGt + 1;
    if (tag[0] === "/") {
      ev.fechar(tag.slice(1).trim());
      continue;
    }
    const autoFecha = tag.endsWith("/");
    const m = /^[^\s/]+/.exec(tag);
    if (!m) continue;
    ev.abrir(m[0], tag, autoFecha);
  }
}

class LimiteTexto extends Error {}

class Saida {
  partes: string[] = [];
  tamanho = 0;
  add(s: string) {
    this.tamanho += s.length + 1;
    if (this.tamanho > MAX_TEXTO) throw new LimiteTexto();
    this.partes.push(s);
  }
}

/**
 * Texto de um Word (.docx): cada parágrafo numa linha, quebras (`w:br`) como nova linha, tabulação como "\t" e cada
 * linha de tabela com as células separadas por " | ", tudo na ordem do documento. Lança `ErroLeitura` se não der.
 */
export function textoDoDocx(bytes: Uint8Array): string {
  const arquivos = abrirZip(bytes, (nome) => nome === "word/document.xml", { total: 0 });
  const doc = arquivos["word/document.xml"];
  if (!doc) throw new ErroLeitura("Falta word/document.xml.");

  const saida = new Saida();
  type Tabela = { celulas: string[]; paras: string[] | null };
  const tabelas: Tabela[] = [];
  const pilhaPar: string[] = [];
  let par: string | null = null;
  let dentroT = 0;
  let dentroPPr = 0;

  const emitir = (linha: string) => {
    const t = tabelas[tabelas.length - 1];
    if (t?.paras) t.paras.push(linha);
    else saida.add(linha);
  };
  const quebra = (c: string) => {
    if (par !== null && dentroPPr === 0) par += c;
  };

  try {
    varrerXml(utf8(doc), {
      abrir(nome, _tag, autoFecha) {
        switch (nome) {
          case "w:p":
            if (autoFecha) emitir("");
            else {
              if (par !== null) pilhaPar.push(par);
              par = "";
            }
            break;
          case "w:pPr":
            if (!autoFecha) dentroPPr++;
            break;
          case "w:t":
            if (!autoFecha) dentroT++;
            break;
          case "w:br":
          case "w:cr":
            quebra("\n");
            break;
          case "w:tab":
            quebra("\t");
            break;
          case "w:tbl":
            if (!autoFecha) tabelas.push({ celulas: [], paras: null });
            break;
          case "w:tr":
            if (!autoFecha && tabelas.length) tabelas[tabelas.length - 1].celulas = [];
            break;
          case "w:tc":
            if (!autoFecha && tabelas.length) tabelas[tabelas.length - 1].paras = [];
            break;
        }
      },
      fechar(nome) {
        switch (nome) {
          case "w:p":
            if (par !== null) {
              const t = par;
              par = pilhaPar.pop() ?? null;
              emitir(t);
            }
            break;
          case "w:pPr":
            if (dentroPPr > 0) dentroPPr--;
            break;
          case "w:t":
            if (dentroT > 0) dentroT--;
            break;
          case "w:tbl":
            tabelas.pop();
            break;
          case "w:tr": {
            const t = tabelas[tabelas.length - 1];
            if (!t) break;
            const linha = t.celulas.join(" | ");
            t.celulas = [];
            // Linha de tabela aninhada vai para a célula da tabela de fora.
            const fora = tabelas[tabelas.length - 2];
            if (fora?.paras) fora.paras.push(linha);
            else if (!fora) saida.add(linha);
            break;
          }
          case "w:tc": {
            const t = tabelas[tabelas.length - 1];
            if (!t?.paras) break;
            t.celulas.push(t.paras.join(" ").replaceAll("\n", " "));
            t.paras = null;
            break;
          }
        }
      },
      texto(t) {
        if (dentroT > 0 && par !== null) par += t;
      },
    });
  } catch (e) {
    if (!(e instanceof LimiteTexto)) throw e instanceof ErroLeitura ? e : new ErroLeitura("XML ilegível.");
  }
  return saida.partes.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function semPrefixo(nome: string): string {
  const k = nome.indexOf(":");
  return k < 0 ? nome : nome.slice(k + 1);
}

function caminhoDoAlvo(alvo: string): string {
  const bruto = alvo.startsWith("/") ? alvo.slice(1) : `xl/${alvo}`;
  const partes: string[] = [];
  for (const p of bruto.split("/")) {
    if (p === "" || p === ".") continue;
    if (p === "..") partes.pop();
    else partes.push(p);
  }
  return partes.join("/");
}

function indiceColuna(ref: string): number | null {
  const m = /^[A-Za-z]{1,3}/.exec(ref);
  if (!m) return null;
  let n = 0;
  for (const ch of m[0].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function campoCsv(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function lerTextosCompartilhados(xml: string): string[] {
  const out: string[] = [];
  let atual: string | null = null;
  let dentroT = 0;
  let dentroRPh = 0;
  varrerXml(xml, {
    abrir(nome, _tag, autoFecha) {
      const l = semPrefixo(nome);
      if (l === "si") {
        if (autoFecha) out.push("");
        else atual = "";
      } else if (l === "t" && !autoFecha) dentroT++;
      else if (l === "rPh" && !autoFecha) dentroRPh++;
    },
    fechar(nome) {
      const l = semPrefixo(nome);
      if (l === "si" && atual !== null) {
        out.push(atual);
        atual = null;
      } else if (l === "t" && dentroT > 0) dentroT--;
      else if (l === "rPh" && dentroRPh > 0) dentroRPh--;
    },
    texto(t) {
      // A leitura fonética (rPh) não faz parte do texto da célula.
      if (atual !== null && dentroT > 0 && dentroRPh === 0) atual += t;
    },
  });
  return out;
}

function lerAba(xml: string, compartilhados: string[], saida: Saida): void {
  let linha: string[] | null = null;
  let ultimaCheia = 0; // maior coluna com valor na linha atual (célula vazia não é guardada)
  let coluna = 0;
  let celula: { col: number; tipo: string; v: string; is: string } | null = null;
  let dentroV = 0;
  let dentroIs = 0;
  let dentroT = 0;
  let dentroRPh = 0;

  const fecharCelula = () => {
    if (!linha || !celula) return;
    const { col, tipo, v, is } = celula;
    celula = null;
    if (col < 1 || col > MAX_COLUNA) return;
    let valor: string;
    if (tipo === "s") valor = compartilhados[Number.parseInt(v.trim(), 10)] ?? "";
    else if (tipo === "inlineStr") valor = is;
    else if (tipo === "b") valor = v.trim() === "" ? "" : v.trim() === "1" ? "VERDADEIRO" : "FALSO";
    else valor = v; // número, data (número de série), fórmula (valor em cache), "str" e erro ("e") saem como estão.
    if (valor === "") return;
    linha[col - 1] = valor;
    if (col > ultimaCheia) ultimaCheia = col;
  };
  const fecharLinha = () => {
    if (!linha) return;
    const fim = ultimaCheia;
    if (fim > 0) {
      const campos: string[] = [];
      for (let k = 0; k < fim; k++) campos.push(campoCsv(linha[k] ?? ""));
      saida.add(campos.join(","));
    }
    linha = null;
  };

  varrerXml(xml, {
    abrir(nome, tag, autoFecha) {
      const l = semPrefixo(nome);
      if (l === "row") {
        fecharLinha();
        if (!autoFecha) {
          linha = [];
          ultimaCheia = 0;
          coluna = 0;
        }
      } else if (l === "c" && linha) {
        fecharCelula();
        const a = atributos(tag);
        const col = (a.r ? indiceColuna(a.r) : null) ?? coluna + 1;
        coluna = col;
        celula = { col, tipo: a.t ?? "n", v: "", is: "" };
        if (autoFecha) fecharCelula();
      } else if (!autoFecha && celula) {
        if (l === "v") dentroV++;
        else if (l === "is") dentroIs++;
        else if (l === "t") dentroT++;
        else if (l === "rPh") dentroRPh++;
      }
    },
    fechar(nome) {
      const l = semPrefixo(nome);
      if (l === "row") fecharLinha();
      else if (l === "c") fecharCelula();
      else if (l === "v" && dentroV > 0) dentroV--;
      else if (l === "is" && dentroIs > 0) dentroIs--;
      else if (l === "t" && dentroT > 0) dentroT--;
      else if (l === "rPh" && dentroRPh > 0) dentroRPh--;
    },
    texto(t) {
      if (!celula) return;
      if (dentroV > 0) celula.v += t;
      else if (dentroIs > 0 && dentroT > 0 && dentroRPh === 0) celula.is += t;
    },
  });
  fecharLinha();
}

/**
 * Texto de um Excel (.xlsx): para cada aba, na ordem de `xl/workbook.xml`, a linha `Aba: <nome>` seguida das linhas
 * em CSV; abas separadas por uma linha em branco. A aba é achada pelos relacionamentos (`xl/_rels/workbook.xml.rels`).
 * Valores: texto compartilhado (`t="s"`), texto direto (`inlineStr`), booleano como VERDADEIRO/FALSO, fórmula pelo
 * valor em cache (`<v>`), célula vazia fica vazia e a coluna vem da letra da referência (`C1` antes de `A1` funciona).
 * Datas saem como o número de série guardado no arquivo (ex.: 46357), sem converter: o formato da data fica no
 * estilo da célula e não é lido aqui. Linhas sem valor não geram linha vazia. Lança `ErroLeitura` se não der.
 */
export function textoDoXlsx(bytes: Uint8Array): string {
  const orc: Orcamento = { total: 0 };
  const base = abrirZip(
    bytes,
    (nome) => nome === "xl/workbook.xml" || nome === "xl/_rels/workbook.xml.rels" || nome === "xl/sharedStrings.xml",
    orc,
  );
  const workbook = base["xl/workbook.xml"];
  if (!workbook) throw new ErroLeitura("Falta xl/workbook.xml.");

  const saida = new Saida();
  try {
    const abas: { nome: string; rid: string | null }[] = [];
    varrerXml(utf8(workbook), {
      abrir(nome, tag) {
        if (semPrefixo(nome) !== "sheet") return;
        const a = atributos(tag);
        const chaveRid = Object.keys(a).find((k) => k.endsWith(":id"));
        abas.push({ nome: a.name ?? "", rid: chaveRid ? a[chaveRid] : null });
      },
      fechar() {},
      texto() {},
    });

    const alvos = new Map<string, string>();
    const rels = base["xl/_rels/workbook.xml.rels"];
    if (rels) {
      varrerXml(utf8(rels), {
        abrir(nome, tag) {
          if (semPrefixo(nome) !== "Relationship") return;
          const a = atributos(tag);
          if (a.Id && a.Target && a.TargetMode !== "External") alvos.set(a.Id, caminhoDoAlvo(a.Target));
        },
        fechar() {},
        texto() {},
      });
    }

    const caminhos = abas.map((aba, k) => (aba.rid && alvos.get(aba.rid)) || `xl/worksheets/sheet${k + 1}.xml`);
    const desejados = new Set(caminhos);
    const planilhas = abrirZip(bytes, (nome) => desejados.has(nome), orc);
    const compartilhados = base["xl/sharedStrings.xml"] ? lerTextosCompartilhados(utf8(base["xl/sharedStrings.xml"])) : [];

    abas.forEach((aba, k) => {
      if (k > 0) saida.add("");
      saida.add(`Aba: ${aba.nome}`);
      const xml = planilhas[caminhos[k]];
      if (xml) lerAba(utf8(xml), compartilhados, saida);
    });
  } catch (e) {
    if (!(e instanceof LimiteTexto)) throw e instanceof ErroLeitura ? e : new ErroLeitura("XML ilegível.");
  }
  return saida.partes.join("\n");
}

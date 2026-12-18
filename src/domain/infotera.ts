import type { TipoItem } from "@/domain/precificacao";

// Domínio da integração Infotera (Infotravel): regras puras para vincular reservas das
// operadoras (hoje New Age) às viagens da ECLAK. Sem acesso a banco, rede ou servidor.
// Valores em centavos (`bigint`) na moeda da própria reserva; nada é convertido para real.
// Dados pessoais dos passageiros (documento, nascimento, idade) nunca saem do normalizador:
// só `firstName` + `lastName`.

export const OPERADORAS_INFOTERA = ["newage"] as const;
export type OperadoraInfotera = (typeof OPERADORAS_INFOTERA)[number];
export const NOME_OPERADORA: Record<OperadoraInfotera, string> = { newage: "New Age" };

export const STATUS_INFOTERA = [
  "RESERVED",
  "CONFIRMED",
  "CANCELED",
  "WAITING_LIST",
  "ORDER",
  "INCONSISTENT",
  "DENIED",
  "QUOTATION",
  "EXPIRED",
  "PROCESSING",
  "BLOCKED",
  "IN_PAYMENT_PROCESS",
  "ON_REQUEST",
  "IN_CANCELLATION_PROCESS",
  "MODIFIED",
  "CREATION",
  "EMPTY",
  "NOT_INTEGRATED",
  "ANALYSIS",
  "EDITION",
  "EMISSION",
] as const;

/** "REMOVIDO" não vem da Infotera: é o rótulo do serviço que sumiu da reserva na sincronização. */
export const ROTULO_STATUS_INFOTERA: Record<string, string> = {
  CONFIRMED: "Confirmada",
  RESERVED: "Reservada (aguardando confirmação)",
  CANCELED: "Cancelada",
  EXPIRED: "Expirada",
  DENIED: "Negada",
  PROCESSING: "Em processamento",
  ON_REQUEST: "Sob consulta",
  WAITING_LIST: "Lista de espera",
  IN_CANCELLATION_PROCESS: "Cancelando",
  EMISSION: "Em emissão",
  ORDER: "Pedido registrado",
  INCONSISTENT: "Com inconsistência",
  QUOTATION: "Em cotação",
  BLOCKED: "Bloqueada",
  IN_PAYMENT_PROCESS: "Em pagamento",
  MODIFIED: "Alterada",
  CREATION: "Em criação",
  EMPTY: "Vazia",
  NOT_INTEGRATED: "Não integrada",
  ANALYSIS: "Em análise",
  EDITION: "Em edição",
  REMOVIDO: "Removido da reserva",
};

export function rotuloStatus(codigo: string): string {
  return Object.hasOwn(ROTULO_STATUS_INFOTERA, codigo) ? ROTULO_STATUS_INFOTERA[codigo] : `Situação ${codigo}`;
}

export const STATUS_FINAIS = ["CANCELED", "EXPIRED", "DENIED"] as const;
export type StatusFinal = (typeof STATUS_FINAIS)[number];

export function ehStatusFinal(s: string): s is StatusFinal {
  return (STATUS_FINAIS as readonly string[]).includes(s);
}

/**
 * Maior valor aceito, em centavos (abaixo de `Number.MAX_SAFE_INTEGER` e com folga para somar tarifas no `bigint` do
 * Postgres). Um valor absurdo vira `null` em vez de travar a gravação da reserva inteira (inclusive um cancelamento).
 */
export const MAXIMO_CENTAVOS = 9_000_000_000_000_000n;

const dentroDoLimite = (c: bigint): boolean => (c < 0n ? -c : c) <= MAXIMO_CENTAVOS;

/** Número finito ou string decimal (até 2 casas) para centavos; o resto (e acima de `MAXIMO_CENTAVOS`) é `null`. */
export function centavos(v: unknown): bigint | null {
  let texto: string;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    texto = v.toFixed(2);
  } else if (typeof v === "string") {
    texto = v.trim();
  } else {
    return null;
  }
  if (!/^-?\d+(\.\d{1,2})?$/.test(texto)) return null;
  const negativo = texto.startsWith("-");
  const [inteiro, frac = ""] = (negativo ? texto.slice(1) : texto).split(".");
  const valor = BigInt(inteiro) * 100n + BigInt(frac.padEnd(2, "0"));
  if (!dentroDoLimite(valor)) return null;
  return negativo ? -valor : valor;
}

export type CategoriaServico =
  | "hotel"
  | "transfer"
  | "passeio"
  | "seguro"
  | "aereo"
  | "ingresso"
  | "veiculo"
  | "trem"
  | "experiencia"
  | "chip"
  | "outro";

export type ServicoNormalizado = {
  chave: string;
  ordem: number;
  categoria: CategoriaServico;
  descricao: string;
  inicio: string | null;
  fim: string | null;
  status: string | null;
  localizador: string | null;
  moeda: string | null;
  valorNet: bigint | null;
  valorVenda: bigint | null;
  comissao: bigint | null;
};

export type ReservaNormalizada = {
  reservaId: string;
  status: string;
  tipo: string | null;
  criadaEm: Date | null;
  nomes: string[];
  moeda: string | null;
  valorTotal: bigint | null;
  servicos: ServicoNormalizado[];
  arquivos: { tipo: "voucher" | "confirmacao" | "contrato" | "recibo"; url: string }[];
  /**
   * URLs que a leitura classifica como restritas (confirmação, contrato, recibo) e que não couberam em `arquivos` por
   * causa do teto. Não viram linha nova, mas quem grava reclassifica a linha que já existir com essa URL: o teto nunca
   * deixa um documento restrito continuar aberto como voucher.
   */
  restritasForaDoTeto: { tipo: "confirmacao" | "contrato" | "recibo"; url: string }[];
  /**
   * A classificação dos arquivos desta leitura não é conclusiva (havia mais anexos ou mais URLs restritas do que dá
   * para examinar e guardar). Quem grava trata os vouchers do vínculo como restritos até uma leitura conclusiva.
   */
  classificacaoIncompleta: boolean;
};

/** Serviços por reserva que a prévia mostra e a confirmação aceita (o mesmo teto nos dois caminhos). */
export const MAXIMO_SERVICOS = 300;

export type TipoArquivoReserva = ReservaNormalizada["arquivos"][number]["tipo"];

/**
 * Ruling J: o voucher é de todos os perfis que veem a viagem; confirmação, contrato e recibo costumam imprimir o que a
 * agência pagou, então só a camada estratégica (`veCamadaEstrategica`) os vê e abre (mesma regra dos valores, §3).
 */
export function arquivoVisivel(tipo: TipoArquivoReserva, camadaEstrategica: boolean): boolean {
  return tipo === "voucher" || camadaEstrategica;
}

/**
 * `arquivoVisivel` para um arquivo de um vínculo: com a memória da reserva incompleta (`reservas_operadora_memoria`),
 * não se sabe se um "voucher" é mesmo só voucher, então ele também fica restrito.
 */
export function arquivoAberto(tipo: TipoArquivoReserva, camadaEstrategica: boolean, classificacaoIncompleta: boolean): boolean {
  return camadaEstrategica || (tipo === "voucher" && !classificacaoIncompleta);
}

/**
 * O tipo que vale para um arquivo: o da linha, a não ser que a linha diga "voucher" e a memória da reserva já tenha tido
 * essa URL como restrita (aí vale o da memória). Nunca abre o que a linha restringe.
 */
export function tipoEfetivo(tipoDaLinha: TipoArquivoReserva, tipoNaMemoria: TipoArquivoReserva | null): TipoArquivoReserva {
  return tipoDaLinha === "voucher" && tipoNaMemoria !== null ? tipoNaMemoria : tipoDaLinha;
}

export const CATEGORIA_PARA_ITEM: Record<CategoriaServico, TipoItem> = {
  hotel: "Hotelaria",
  transfer: "Transfer",
  passeio: "Passeio",
  experiencia: "Passeio",
  ingresso: "Ingresso",
  seguro: "Seguro",
  aereo: "Aéreo",
  veiculo: "Carro",
  trem: "Trem",
  chip: "Outro",
  outro: "Outro",
};

// ---------- normalização ----------

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;
}
function lista(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
/**
 * Texto da operadora: sem `\u0000` (o Postgres recusa e a gravação inteira cairia, inclusive um cancelamento) e com
 * tamanho limitado (a `chave` entra num índice único, que tem tamanho máximo de linha).
 */
function texto(v: unknown, maximo = 500): string | null {
  if (typeof v !== "string") return null;
  const t = v.replaceAll("\u0000", "").trim().slice(0, maximo).trim();
  return t === "" ? null : t;
}
const MAXIMO_DESCRICAO = 200;
const MAXIMO_LOCALIZADOR = 80;
const MAXIMO_NOME = 80;
const MAXIMO_NOMES = 100;
const MAXIMO_CODIGO = 40;

/**
 * Data civil "AAAA-MM-DD" a partir de um texto ISO. Data que não existe no calendário ("2027-13-45"), com dígito a mais
 * ou de ano fora de 1900-2999 (o "0001-01-01" de quem não tem data) vira `null`: o banco recusaria a linha e levaria
 * junto a atualização do status da reserva.
 */
function dia(v: unknown): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(texto(v) ?? "");
  if (!m) return null;
  const [ano, mes, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (ano < 1900 || ano > 2999) return null;
  const data = new Date(Date.UTC(ano, mes - 1, d));
  return data.getUTCFullYear() === ano && data.getUTCMonth() === mes - 1 && data.getUTCDate() === d ? m[0] : null;
}
/** Campo de dinheiro: `{ currency, amount }` ou o valor solto. */
function valorDe(m: unknown): unknown {
  const o = obj(m);
  return o ? o.amount : m;
}
function moedaDe(m: unknown): string | null {
  return texto(obj(m)?.currency, 8);
}

type Campo = "priceNet" | "priceSale" | "commission";
type Soma = { total: bigint | null; moeda: string | null; ambigua: boolean; quantas: number };

/**
 * Soma de um campo nas tarifas: quantas o trazem e a moeda. `ambigua`: mais de uma moeda, ou parte dos valores com
 * moeda e parte sem (um valor sem moeda não herda a da tarifa vizinha).
 */
function somar(fares: Obj[], campo: Campo): Soma {
  let total: bigint | null = null;
  let quantas = 0;
  let semMoeda = 0;
  const moedas = new Set<string>();
  for (const f of fares) {
    const c = centavos(valorDe(f[campo]));
    if (c === null) continue;
    total = (total ?? 0n) + c;
    quantas++;
    const m = moedaDe(f[campo]);
    if (m) moedas.add(m);
    else semMoeda++;
  }
  return {
    total: total !== null && dentroDoLimite(total) ? total : null,
    moeda: moedas.size === 1 && semMoeda === 0 ? [...moedas][0] : null,
    ambigua: moedas.size > 1 || (moedas.size === 1 && semMoeda > 0),
    quantas,
  };
}

type Valores = Pick<ServicoNormalizado, "moeda" | "valorNet" | "valorVenda" | "comissao">;
const SEM_VALORES: Valores = { moeda: null, valorNet: null, valorVenda: null, comissao: null };

/**
 * Valores do serviço a partir das tarifas, sem nunca mostrar um total que não existe (D19 compara na mesma moeda):
 * - o custo da agência é a venda (sem venda em nenhuma tarifa, o net). Se esse campo vier em mais de uma moeda, com
 *   moeda só em parte dos valores, ou só em parte das tarifas com preço, o custo não é conhecido e o serviço fica sem
 *   valor nenhum (o net sozinho passaria por custo);
 * - a moeda do serviço é a que o PRÓPRIO campo do custo declara; se ele não declara nenhuma, o total fica sem moeda
 *   (e sem comparação): a moeda de outro campo ou de outra tarifa nunca é emprestada;
 * - net e comissão só ficam se estiverem completos e na mesma moeda do serviço.
 */
function valoresDe(fares: Obj[]): Valores {
  const venda = somar(fares, "priceSale");
  const net = somar(fares, "priceNet");
  const comissao = somar(fares, "commission");
  const comPreco = fares.filter((f) => centavos(valorDe(f.priceSale)) !== null || centavos(valorDe(f.priceNet)) !== null).length;
  // Venda presente mas ilegível (texto, valor absurdo) não é "sem venda": o custo não é conhecido e o net não o substitui.
  const vendaIlegivel = fares.some((f) => f.priceSale !== undefined && f.priceSale !== null && centavos(valorDe(f.priceSale)) === null);
  const custo = venda.quantas > 0 ? venda : net;
  if (vendaIlegivel || custo.ambigua || custo.quantas !== comPreco || custo.total === null) return SEM_VALORES;
  const moeda = custo.moeda;
  const doServico = (s: Soma, completo: boolean) => (!s.ambigua && s.moeda === moeda && (!completo || s.quantas === comPreco) ? s.total : null);
  return {
    moeda,
    valorVenda: custo === venda ? venda.total : null,
    valorNet: custo === net ? net.total : doServico(net, true),
    comissao: doServico(comissao, false),
  };
}

function chaveTexto(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Identidade do serviço dentro da reserva (o banco upserta por ela e a associação ao item fica presa a ela). Com
 * localizador: `categoria|localizador|inicio`; sem: `categoria|inicio|descrição normalizada`. A troca de uma forma para
 * a outra (o localizador aparece na confirmação) é resolvida por `reChavear` na gravação. Quando dois serviços da mesma
 * reserva dão a mesma chave, `normalizarReserva` os separa pelo CONTEÚDO, nunca pela posição na resposta (ver
 * `chavesUnicas`). A Infotravel não documenta um id estável do serviço (portão de homologação): se houver, ele vira a
 * chave.
 */
export function chaveServico(categoria: CategoriaServico, localizador: string | null, inicio: string | null, descricao: string): string {
  if (localizador) return `${categoria}|${localizador}|${inicio ?? ""}`;
  return `${categoria}|${inicio ?? ""}|${chaveTexto(descricao)}`;
}

const identidade = (s: { categoria: string; localizador: string | null; inicio: string | null; descricao: string }): string =>
  JSON.stringify([s.categoria, s.localizador ?? "", s.inicio ?? "", chaveTexto(s.descricao)]);
/** O que distingue dois serviços de mesma identidade sem depender do status: fim, moeda e valores. */
const estavel = (s: Pick<ServicoNormalizado, "fim" | "moeda" | "valorNet" | "valorVenda" | "comissao">): string =>
  JSON.stringify([s.fim ?? "", s.moeda ?? "", String(s.valorNet), String(s.valorVenda), String(s.comissao)]);
const ordemTexto = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Tamanho máximo da `chave` de um serviço: o que o normalizador gera e o que a ação de vincular aceita de volta. */
export const MAXIMO_CHAVE = 200;

/** Resumo curto e determinístico de um texto (não é segredo nem assinatura: só encurta a chave sem repetir). */
function resumo(texto: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < texto.length; i++) {
    const c = texto.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b) + 0x9e3779b9;
  }
  return [a, b].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

/** A chave inteira se couber em `maximo`; senão o começo dela mais o resumo do texto todo. */
function limitada(chave: string, maximo: number): string {
  return chave.length <= maximo ? chave : `${chave.slice(0, maximo - 17)}~${resumo(chave)}`;
}

/**
 * Chave única por reserva, independente da posição do serviço na resposta:
 * 1. chave base só de um serviço: fica como está;
 * 2. base repetida entre serviços de descrição diferente (dois transfers sob o mesmo localizador e dia): cada um ganha
 *    a descrição na chave;
 * 3. gêmeos (mesma categoria, localizador, início e descrição): `#2`, `#3`... na ordem do conteúdo (fim, moeda,
 *    valores e, por último, status). Dois gêmeos idênticos em tudo são intercambiáveis; os que diferem não trocam de
 *    chave quando a operadora muda a ordem. O que essa regra não resolve (um gêmeo some, muda de valor ou só um muda de
 *    status) é tratado por `gemeosAmbiguos` na gravação.
 */
function chavesUnicas(servicos: ServicoNormalizado[]): void {
  const porBase = new Map<string, ServicoNormalizado[]>();
  for (const s of servicos) porBase.set(s.chave, [...(porBase.get(s.chave) ?? []), s]);
  const usadas = new Set<string>();
  for (const [base, grupo] of porBase) {
    const porDescricao = new Map<string, ServicoNormalizado[]>();
    for (const s of grupo) porDescricao.set(chaveTexto(s.descricao), [...(porDescricao.get(chaveTexto(s.descricao)) ?? []), s]);
    for (const [descricao, gemeos] of porDescricao) {
      // Sem localizador a base já termina na descrição.
      // Folga de 12 caracteres para o sufixo dos gêmeos (`#2`, `#3`...).
      const raiz = limitada(porDescricao.size > 1 ? `${base}|${descricao}` : base, MAXIMO_CHAVE - 12);
      const ordenados = [...gemeos].sort((a, b) => ordemTexto(estavel(a), estavel(b)) || ordemTexto(a.status ?? "", b.status ?? "") || a.ordem - b.ordem);
      ordenados.forEach((s, i) => {
        let chave = i === 0 ? raiz : `${raiz}#${i + 1}`;
        for (let n = 2; usadas.has(chave); n++) chave = `${raiz}#${i + 1}.${n}`;
        usadas.add(chave);
        s.chave = chave;
      });
    }
  }
}

/** Serviço gravado no vínculo, com o que `gemeosAmbiguos` precisa. */
export type GemeoGravado = Pick<ServicoNormalizado, "inicio" | "descricao" | "localizador" | "status" | "fim" | "moeda" | "valorNet" | "valorVenda" | "comissao"> & {
  id: string;
  categoria: string;
  itemId: string | null;
};

/**
 * Gêmeos (serviços de mesma identidade: os trens e ônibus, que vêm sem descrição nem data, e ingressos repetidos) não
 * dão para distinguir de uma leitura para outra. Devolve os ids das linhas gravadas cujo item deve ser LIMPO ("Sem
 * item", com o aviso na tela) em vez de arriscar ir para o serviço errado. Mantém quando não há o que trocar:
 * - as linhas do grupo têm todas o mesmo item (ou nenhum);
 * - o conteúdo do grupo não mudou (só a ordem da resposta);
 * - só o status mudou, e igual para os que tinham o mesmo conteúdo (reservados → confirmados).
 * Limpa quando um gêmeo sumiu, apareceu ou mudou de valor, ou quando só um de dois idênticos mudou de status.
 */
export function gemeosAmbiguos(gravados: GemeoGravado[], novos: ServicoNormalizado[], removido = "REMOVIDO"): string[] {
  const agrupar = <T>(lista: T[], chave: (t: T) => string) => {
    const m = new Map<string, T[]>();
    for (const t of lista) m.set(chave(t), [...(m.get(chave(t)) ?? []), t]);
    return m;
  };
  const contagem = (lista: string[]) => JSON.stringify([...lista].sort());
  const novosPor = agrupar(novos, identidade);
  const limpar: string[] = [];
  for (const [id, todos] of agrupar(gravados, identidade)) {
    const vivos = todos.filter((g) => g.status !== removido);
    const chegam = novosPor.get(id) ?? [];
    if (vivos.length <= 1 && chegam.length <= 1) continue;
    const itens = new Set(todos.map((g) => g.itemId));
    if (chegam.length > vivos.length) itens.add(null); // linha nova entra sem item
    if (itens.size <= 1) continue;
    const comItem = (lista: GemeoGravado[]) => lista.filter((g) => g.itemId !== null).map((g) => g.id);
    if (contagem(vivos.map(estavel)) !== contagem(chegam.map(estavel))) {
      limpar.push(...comItem(todos));
      continue;
    }
    const chegamPor = agrupar(chegam, estavel);
    for (const [conteudo, iguais] of agrupar(vivos, estavel)) {
      if (iguais.length <= 1 || new Set(iguais.map((g) => g.itemId)).size <= 1) continue;
      const antes = iguais.map((g) => g.status ?? "");
      const depois = (chegamPor.get(conteudo) ?? []).map((n) => n.status ?? "");
      if (contagem(antes) === contagem(depois)) continue;
      if (new Set(antes).size === 1 && new Set(depois).size === 1) continue;
      limpar.push(...comItem(iguais));
    }
  }
  return limpar;
}

/**
 * A `chave` com localizador não leva a descrição (resiste a uma descrição editada pela operadora). O outro lado disso:
 * um serviço TROCADO por outro sob o mesmo localizador e dia ("Aeroporto para hotel" por "Hotel para aeroporto") cai
 * na mesma chave, e a linha herdaria o item do anterior. Sem um id estável da operadora não dá para distinguir a troca
 * de uma descrição corrigida; então, quando a descrição de uma chave muda (sem contar acento, caixa e espaços), o item
 * é limpo: a linha fica "Sem item", com o aviso na tela, para alguém associar de novo. Devolve os ids dessas linhas
 * (`gravados` já com as chaves que as linhas terão depois das trocas de `reChavear` e `reChavearGemeos`).
 */
export function descricaoTrocada(
  gravados: { id: string; chave: string; descricao: string; itemId: string | null }[],
  novos: Pick<ServicoNormalizado, "chave" | "descricao">[],
): string[] {
  const porChave = new Map(novos.map((n) => [n.chave, n]));
  return gravados
    .filter((g) => {
      const n = porChave.get(g.chave);
      return g.itemId !== null && n !== undefined && chaveTexto(n.descricao) !== chaveTexto(g.descricao);
    })
    .map((g) => g.id);
}

/**
 * Entre gêmeos, a `chave` (`…`, `…#2`) segue a ordem do conteúdo, então muda de dono quando um gêmeo sai, entra ou muda
 * de valor. Para a LINHA gravada continuar mostrando o mesmo serviço (e a que saiu ficar "Removido da reserva" com os
 * dados dela, não com os do que ficou), devolve as trocas de chave a fazer antes do upsert:
 * 1. linha e serviço novo com o mesmo conteúdo (fim, moeda, valores), de preferência na mesma chave;
 * 2. o que sobrou dos dois lados, um a um (o gêmeo que mudou de valor); depois, linha já removida com o mesmo
 *    conteúdo de um serviço que ainda sobrou (o gêmeo que voltou);
 * 3. linha sem par cuja chave foi para outra linha sai do caminho com uma chave própria (o upsert não a toca e ela
 *    fica "Removido da reserva").
 * As chaves podem trocar entre linhas: quem grava aplica em dois tempos (chave provisória, depois a final).
 */
export function reChavearGemeos(
  gravados: (GemeoGravado & { chave: string })[],
  novos: ServicoNormalizado[],
  removido = "REMOVIDO",
): { id: string; chave: string }[] {
  const agrupar = <T>(lista: T[], chave: (t: T) => string) => {
    const m = new Map<string, T[]>();
    for (const t of lista) m.set(chave(t), [...(m.get(chave(t)) ?? []), t]);
    return m;
  };
  const novosPor = agrupar(novos, identidade);
  const trocas: { id: string; chave: string }[] = [];
  for (const [id, todos] of agrupar(gravados, identidade)) {
    const chegam = novosPor.get(id) ?? [];
    if (todos.length <= 1 && chegam.length <= 1) continue;
    let linhas = todos.filter((g) => g.status !== removido).sort((a, b) => ordemTexto(a.chave, b.chave));
    let livres = [...chegam].sort((a, b) => ordemTexto(a.chave, b.chave));
    const destino = new Map<string, string>(); // id da linha → chave do serviço novo
    const casar = (combina: (g: (typeof linhas)[number], n: ServicoNormalizado) => boolean) => {
      for (const g of [...linhas]) {
        const n = livres.find((x) => combina(g, x));
        if (!n) continue;
        destino.set(g.id, n.chave);
        linhas = linhas.filter((x) => x !== g);
        livres = livres.filter((x) => x !== n);
      }
    };
    casar((g, n) => g.chave === n.chave && estavel(g) === estavel(n));
    casar((g, n) => estavel(g) === estavel(n));
    casar(() => true);
    // O gêmeo que tinha saído e voltou igual reaproveita a linha dele (já REMOVIDA), em vez de nascer outra.
    linhas = todos.filter((g) => g.status === removido).sort((a, b) => ordemTexto(a.chave, b.chave));
    casar((g, n) => estavel(g) === estavel(n));
    const donoDaChave = new Map([...destino].map(([linha, chave]) => [chave, linha]));
    for (const g of todos) {
      const nova = destino.get(g.id);
      if (nova !== undefined) {
        if (nova !== g.chave) trocas.push({ id: g.id, chave: nova });
      } else if (donoDaChave.has(g.chave)) {
        trocas.push({ id: g.id, chave: `${g.chave}|fora|${g.id}` });
      }
    }
  }
  // A chave de destino pode estar com uma linha de OUTRA identidade (a chave com localizador não leva a descrição, e
  // essa linha passou a mostrar outro serviço numa leitura anterior): ela também sai do caminho, senão a troca
  // esbarraria no índice único em toda leitura dali em diante.
  const destinos = new Set(trocas.map((t) => t.chave));
  const mexidas = new Set(trocas.map((t) => t.id));
  for (const g of gravados) {
    if (!mexidas.has(g.id) && destinos.has(g.chave)) trocas.push({ id: g.id, chave: `${g.chave}|fora|${g.id}` });
  }
  return trocas;
}

/** Serviço já gravado no vínculo, com o que `reChavear` precisa para reconhecê-lo numa nova leitura. */
export type ServicoGravado = {
  id: string;
  chave: string;
  categoria: string;
  inicio: string | null;
  descricao: string;
  localizador: string | null;
  status: string | null;
};

/**
 * Serviços gravados cuja `chave` sumiu da nova leitura, mas que continuam na reserva com outra chave (o localizador
 * apareceu na confirmação, trocou de tipo ou a data mudou): devolve `{ id, chave nova }` para atualizar a linha no
 * lugar, mantendo id e item. Só pareia quando é inequívoco nos dois sentidos, em dois passos: (1) mesma categoria e
 * mesmo localizador (o critério mais forte vai primeiro); (2) mesma categoria e mesmo início, nunca entre localizadores
 * conhecidos e diferentes (é outro serviço) e, sem data dos dois lados, só com a mesma descrição. Empate: a descrição
 * normalizada decide; depois, a linha não REMOVIDA. Linha já REMOVIDA também pode voltar (é o mesmo serviço
 * reaparecendo com outra chave). Sem par inequívoco, a linha fica REMOVIDA e o serviço novo entra "Sem item".
 */
export function reChavear(
  gravados: ServicoGravado[],
  novos: Pick<ServicoNormalizado, "chave" | "categoria" | "inicio" | "descricao" | "localizador">[],
  removido = "REMOVIDO",
): { id: string; chave: string }[] {
  const chavesNovas = new Set(novos.map((n) => n.chave));
  const chavesGravadas = new Set(gravados.map((g) => g.chave));
  let sumindo = gravados.filter((g) => !chavesNovas.has(g.chave));
  let livres = novos.filter((n) => !chavesGravadas.has(n.chave));
  const pares: { id: string; chave: string }[] = [];
  const mesmaDescricao = (g: ServicoGravado, n: (typeof novos)[number]) => chaveTexto(g.descricao) === chaveTexto(n.descricao);

  const outroLocalizador = (g: ServicoGravado, n: (typeof novos)[number]) =>
    g.localizador !== null && n.localizador !== null && g.localizador !== n.localizador;
  const passos: ((g: ServicoGravado, n: (typeof novos)[number]) => boolean)[] = [
    (g, n) => g.categoria === n.categoria && g.localizador !== null && g.localizador === n.localizador,
    (g, n) => g.categoria === n.categoria && g.inicio === n.inicio && !outroLocalizador(g, n) && (g.inicio !== null || mesmaDescricao(g, n)),
  ];
  for (const casa of passos) {
    // Cada linha que sumiu escolhe o seu único candidato (a descrição desempata)...
    const escolha = new Map<ServicoGravado, (typeof novos)[number]>();
    for (const g of sumindo) {
      let cands = livres.filter((n) => casa(g, n));
      if (cands.length > 1) cands = cands.filter((n) => mesmaDescricao(g, n));
      if (cands.length === 1) escolha.set(g, cands[0]);
    }
    // ...e cada chave nova só fica com uma linha (descrição, depois a não REMOVIDA, desempatam).
    for (const n of new Set(escolha.values())) {
      let quem = [...escolha].filter(([, alvo]) => alvo === n).map(([g]) => g);
      if (quem.length > 1) quem = quem.filter((g) => mesmaDescricao(g, n));
      if (quem.length > 1) quem = quem.filter((g) => g.status !== removido);
      if (quem.length !== 1) continue;
      pares.push({ id: quem[0].id, chave: n.chave });
      sumindo = sumindo.filter((g) => g !== quem[0]);
      livres = livres.filter((x) => x !== n);
    }
  }
  return pares;
}

function localizadorDe(v: unknown): string | null {
  const locs = lista(v)
    .map(obj)
    .filter((l): l is Obj => l !== null)
    .map((l) => ({ code: texto(l.code, MAXIMO_LOCALIZADOR), type: l.type }))
    .filter((l) => l.code !== null);
  const preferido = locs.find((l) => l.type === "SUPPLIER") ?? locs[0];
  return preferido?.code ?? null;
}

function nomesDe(v: unknown, saida: Set<string>): void {
  for (const n of lista(v)) {
    const o = obj(n);
    if (!o) continue;
    const nome = [texto(o.firstName, MAXIMO_NOME), texto(o.lastName, MAXIMO_NOME)].filter(Boolean).join(" ");
    if (nome && saida.size < MAXIMO_NOMES) saida.add(nome);
  }
}

type Extraido = { descricao: string | null; inicio: string | null; fim: string | null };
type Tipo = { chave: string; alias?: string; categoria: CategoriaServico; rotulo: string; extrair: (s: Obj) => Extraido };

const detalhe = (s: Obj, campo: string): Obj => obj(s[campo]) ?? {};
const nomeDe = (o: Obj): string | null => texto(o.name, MAXIMO_DESCRICAO) ?? texto(o.description, MAXIMO_DESCRICAO);

function simples(chave: string, categoria: CategoriaServico, rotulo: string, campo: string, datas?: (s: Obj, d: Obj) => [unknown, unknown]): Tipo {
  return {
    chave,
    categoria,
    rotulo,
    extrair: (s) => {
      const d = detalhe(s, campo);
      const [ini, fim] = datas ? datas(s, d) : [s.dateSelected ?? s.date ?? d.date, d.endDate];
      return { descricao: nomeDe(d), inicio: dia(ini), fim: dia(fim) };
    },
  };
}

const TIPOS: Tipo[] = [
  {
    chave: "bookingHotels",
    categoria: "hotel",
    rotulo: "Hotel",
    extrair: (s) => {
      const quartos = lista(s.rooms).map(obj).filter((q): q is Obj => q !== null);
      const ins = quartos.map((q) => dia(q.checkIn)).filter((d): d is string => d !== null).sort();
      const outs = quartos.map((q) => dia(q.checkOut)).filter((d): d is string => d !== null).sort();
      return { descricao: nomeDe(detalhe(s, "hotel")), inicio: ins[0] ?? null, fim: outs[outs.length - 1] ?? null };
    },
  },
  simples("bookingTransfers", "transfer", "Transfer", "transfer"),
  simples("bookingTours", "passeio", "Passeio", "tour"),
  simples("bookingExperiences", "experiencia", "Experiência", "experience"),
  simples("bookingInsurances", "seguro", "Seguro", "insurance", (s, d) => [d.startDate ?? s.dateSelected, d.endDate]),
  simples("bookingTickets", "ingresso", "Ingresso", "ticket"),
  simples("bookingVehicles", "veiculo", "Veículo", "vehicle", (_s, d) => [d.pickUpDate, d.dropOffDate]),
  {
    chave: "bookingFlights",
    categoria: "aereo",
    rotulo: "Voo",
    extrair: (s) => {
      const voos = lista(s.flights).map(obj).filter((v): v is Obj => v !== null);
      const partidas = voos.map((v) => dia(v.departure)).filter((d): d is string => d !== null).sort();
      const chegadas = voos.map((v) => dia(v.arrival)).filter((d): d is string => d !== null).sort();
      const rota =
        voos.length > 0 ? [texto(voos[0].origin, MAXIMO_NOME), texto(voos[voos.length - 1].destination, MAXIMO_NOME)].filter(Boolean).join(" - ") : "";
      return { descricao: rota || null, inicio: partidas[0] ?? null, fim: chegadas[chegadas.length - 1] ?? null };
    },
  },
  { chave: "bookingTrains", categoria: "trem", rotulo: "Trem", extrair: () => ({ descricao: null, inicio: null, fim: null }) },
  simples("bookingChips", "chip", "Chip", "chip"),
  simples("bookingServicePackages", "outro", "Serviço", "servicePackage"),
  simples("bookingServiceOthers", "outro", "Serviço", "other"),
  simples("bookingVipLounges", "outro", "Sala VIP", "vipLounge"),
  simples("bookingVisaAndPassports", "outro", "Visto e passaporte", "visaAndPassport"),
  simples("bookingCircuits", "outro", "Circuito", "circuit", (s) => [s.date ?? s.dateSelected, s.endDate]),
  { chave: "bookingBuses", alias: "bookingBusList", categoria: "outro", rotulo: "Ônibus", extrair: () => ({ descricao: null, inicio: null, fim: null }) },
];

function coletar(container: Obj, servicos: ServicoNormalizado[], nomes: Set<string>): void {
  for (const tipo of TIPOS) {
    for (const bruto of [...lista(container[tipo.chave]), ...(tipo.alias ? lista(container[tipo.alias]) : [])]) {
      const s = obj(bruto);
      if (!s) continue;
      const e = tipo.extrair(s);
      const descricao = e.descricao ?? tipo.rotulo;
      const fares = lista(s.fares).map(obj).filter((f): f is Obj => f !== null);
      const quartos = lista(s.rooms).map(obj).filter((q): q is Obj => q !== null);
      for (const q of quartos) {
        fares.push(...lista(q.fares).map(obj).filter((f): f is Obj => f !== null));
        nomesDe(q.names, nomes);
      }
      nomesDe(s.names, nomes);
      const localizador = localizadorDe(s.locators);
      servicos.push({
        chave: chaveServico(tipo.categoria, localizador, e.inicio, descricao),
        ordem: servicos.length,
        categoria: tipo.categoria,
        descricao,
        inicio: e.inicio,
        fim: e.fim,
        status: texto(s.status, MAXIMO_CODIGO),
        localizador,
        ...valoresDe(fares),
      });
    }
  }
}

const TIPO_ARQUIVO: Record<string, ReservaNormalizada["arquivos"][number]["tipo"]> = {
  VOUCHER: "voucher",
  CONFIRMATION: "confirmacao",
  CONTRACT: "contrato",
  RECEIPT: "recibo",
};

const MAXIMO_URL = 2000;
/** Arquivos por leitura e por vínculo (a gravação usa o mesmo teto). */
export const MAXIMO_ARQUIVOS = 40;
/**
 * Limites de segurança (a resposta já veio inteira; isto só impede que ela dite o custo da gravação). Passou de
 * qualquer um dos dois, a leitura é `classificacaoIncompleta`: nenhum documento fica aberto por ter sobrado do recorte.
 */
const MAXIMO_ANEXOS_LIDOS = 50_000;
const MAXIMO_RESTRITAS_FORA = 2000;

/**
 * URL de arquivo na forma canônica (`new URL(...).href`: esquema e host em minúsculas, sem a porta padrão, caminho
 * normalizado), só `https:`. A identidade de um arquivo é a URL: duas grafias do mesmo endereço ("HTTPS://A.TEST:443/x"
 * e "https://a.test/x") têm de dar a mesma linha e o mesmo hash na memória da classificação, senão uma restrição numa
 * grafia não valeria para a outra.
 */
function urlDeArquivo(v: unknown): string | null {
  const t = texto(v, MAXIMO_URL);
  if (!t) return null;
  try {
    const u = new URL(t);
    return u.protocol === "https:" && u.href.length <= MAXIMO_URL ? u.href : null;
  } catch {
    return null;
  }
}

/** Nunca lança: devolve `null` quando falta `id` numérico ou `status` em texto. */
export function normalizarReserva(json: unknown): ReservaNormalizada | null {
  try {
    const r = obj(json);
    if (!r || typeof r.id !== "number" || !Number.isFinite(r.id)) return null;
    const status = texto(r.status, MAXIMO_CODIGO);
    if (!status) return null;

    const servicos: ServicoNormalizado[] = [];
    const nomes = new Set<string>();
    coletar(r, servicos, nomes);
    for (const p of lista(r.bookingPackages)) {
      const pacote = obj(p);
      if (pacote) coletar(pacote, servicos, nomes);
    }

    chavesUnicas(servicos);

    // Uma linha por URL. A mesma URL classificada de duas formas (voucher e confirmação, por exemplo) fica com a mais
    // restrita: confirmação, contrato e recibo podem trazer valores (Ruling J), e o conteúdo é o mesmo arquivo. A
    // classificação é decidida sobre a lista INTEIRA, antes do teto: uma ocorrência restrita depois do 40º anexo vale
    // tanto quanto a primeira, inclusive para a URL que também é o `urlVoucher`.
    const todosOsAnexos = lista(r.attachments);
    const lidos = todosOsAnexos
      .slice(0, MAXIMO_ANEXOS_LIDOS)
      .map(obj)
      .map((o) => {
        // O tipo vale em qualquer caixa ("confirmation" é CONFIRMATION).
        const nome = typeof o?.type === "string" ? o.type.trim().toUpperCase() : "";
        return { tipo: Object.hasOwn(TIPO_ARQUIVO, nome) ? TIPO_ARQUIVO[nome] : undefined, url: urlDeArquivo(o?.url) };
      })
      .filter((a): a is { tipo: TipoArquivoReserva | undefined; url: string } => a.url !== null);
    const anexos = lidos.filter((a): a is { tipo: TipoArquivoReserva; url: string } => a.tipo !== undefined);
    const tipoPorUrl = new Map<string, TipoArquivoReserva>();
    for (const a of anexos) {
      const atual = tipoPorUrl.get(a.url);
      if (atual === undefined || atual === "voucher") tipoPorUrl.set(a.url, a.tipo);
    }
    const voucher = urlDeArquivo(r.urlVoucher);
    // Anexo de tipo que o sistema não conhece não entra na lista. Mas, se a mesma URL também é um voucher, não se sabe
    // o que o documento é: ele fica restrito (como confirmação), em vez de aberto a todos por falta de classificação.
    for (const a of lidos) {
      if (a.tipo !== undefined) continue;
      if (tipoPorUrl.get(a.url) === "voucher" || (a.url === voucher && !tipoPorUrl.has(a.url))) tipoPorUrl.set(a.url, "confirmacao");
    }
    // Teto de `MAXIMO_ARQUIVOS`: os anexos na ordem da resposta, com um lugar guardado para o voucher atual
    // (`urlVoucher`), que entra com o tipo que a lista deu a ele (ou voucher, se não estiver nela).
    const escolhidas: string[] = [];
    for (const url of tipoPorUrl.keys()) {
      const guardado = voucher !== null && !escolhidas.includes(voucher) && url !== voucher ? 1 : 0;
      if (escolhidas.length < MAXIMO_ARQUIVOS - guardado) escolhidas.push(url);
    }
    if (voucher !== null && !escolhidas.includes(voucher)) escolhidas.push(voucher);
    const arquivos: ReservaNormalizada["arquivos"] = escolhidas.map((url) => ({ tipo: tipoPorUrl.get(url) ?? "voucher", url }));
    const dentro = new Set(escolhidas);
    const restritasForaDoTeto: ReservaNormalizada["restritasForaDoTeto"] = [];
    let classificacaoIncompleta = todosOsAnexos.length > MAXIMO_ANEXOS_LIDOS;
    for (const [url, tipo] of tipoPorUrl) {
      if (tipo === "voucher" || dentro.has(url)) continue;
      if (restritasForaDoTeto.length < MAXIMO_RESTRITAS_FORA) restritasForaDoTeto.push({ tipo, url });
      else classificacaoIncompleta = true;
    }

    const criada = texto(r.createdAt) ? new Date(r.createdAt as string) : null;
    return {
      reservaId: String(r.id),
      status,
      tipo: texto(r.type, MAXIMO_CODIGO),
      criadaEm: criada && !Number.isNaN(criada.getTime()) ? criada : null,
      nomes: [...nomes],
      moeda: moedaDe(r.bookingAmount),
      valorTotal: centavos(valorDe(r.bookingAmount)),
      servicos,
      arquivos,
      restritasForaDoTeto,
      classificacaoIncompleta,
    };
  } catch {
    return null;
  }
}

// ---------- vínculo com a viagem ----------

export function sugerirItem(
  s: ServicoNormalizado,
  itens: { id: string; tipo: TipoItem; checkin: string | null; automatico: boolean }[],
): string | null {
  const tipo = CATEGORIA_PARA_ITEM[s.categoria];
  const candidatos = itens.filter((i) => i.tipo === tipo && !i.automatico);
  if (candidatos.length === 1) return candidatos[0].id;
  if (candidatos.length > 1 && s.inicio) {
    const iguais = candidatos.filter((i) => i.checkin === s.inicio);
    return iguais.length === 1 ? iguais[0].id : null;
  }
  return null;
}

/** R-I5 (provisório): a agência paga o valor de venda do fornecedor; sem ele, o net. */
export function custoDaAgencia(s: ServicoNormalizado): bigint | null {
  return s.valorVenda ?? s.valorNet;
}

const LIMITE_DIVERGENCIA = 100n;

export function divergencia(
  s: ServicoNormalizado,
  cotacao: { moeda: string; valorOriginal: bigint } | null,
): { cotado: bigint; diferenca: bigint } | null {
  if (!cotacao || !s.moeda || s.moeda !== cotacao.moeda) return null;
  const custo = custoDaAgencia(s);
  if (custo === null) return null;
  const diferenca = custo - cotacao.valorOriginal;
  const abs = diferenca < 0n ? -diferenca : diferenca;
  if (abs <= LIMITE_DIVERGENCIA) return null;
  return { cotado: cotacao.valorOriginal, diferenca };
}

export function normalizarNome(n: string): string {
  return chaveTexto(n);
}

const palavras = (n: string): string[] => normalizarNome(n).split(" ").filter(Boolean);

/**
 * O nome da reserva e o do passageiro são da mesma pessoa: iguais, ou um contido no outro (em qualquer ordem) com pelo
 * menos duas palavras. A reserva na operadora costuma trazer só o primeiro nome e o último sobrenome ("MARIA LIMA")
 * e o cadastro, o nome completo ("Maria Clara Souza Lima"): comparar por igualdade acusaria quase toda reserva.
 */
function mesmaPessoa(a: string[], b: string[]): boolean {
  if (a.join(" ") === b.join(" ")) return true;
  const [menor, maior] = a.length <= b.length ? [a, b] : [b, a];
  if (menor.length < 2) return false;
  const resto = [...maior];
  return menor.every((p) => {
    const i = resto.indexOf(p);
    if (i >= 0) resto.splice(i, 1);
    return i >= 0;
  });
}

/** Nomes da reserva que não batem com nenhum passageiro da viagem (sem acento nem caixa; ver `mesmaPessoa`). */
export function nomesForaDaViagem(nomesReserva: string[], passageiros: string[]): string[] {
  const conhecidos = passageiros.map(palavras);
  return nomesReserva.filter((n) => !conhecidos.some((p) => mesmaPessoa(palavras(n), p)));
}

// ---------- lista e prévia do vínculo (tela "Vincular reserva") ----------

/** R-I6: janela da lista das recentes (dias, por data de criação), quantos detalhes e quantos ao mesmo tempo. */
export const DIAS_RECENTES = 60;
export const LIMITE_RECENTES = 20;
export const CONCORRENCIA_RECENTES = 2;

/** Resumo de uma reserva para escolher qual vincular. SEM valor nem URL de arquivo, para qualquer perfil (§6.3). */
export type ResumoReserva = {
  reservaId: string;
  status: string;
  rotuloStatus: string;
  criadaEm: Date | null;
  nomes: string[];
  inicio: string | null;
  fim: string | null;
  servicos: { chave: string; categoria: CategoriaServico; descricao: string; inicio: string | null; fim: string | null }[];
};

/** Monta o resumo campo a campo (nunca espalha a reserva: ela traz valores e URLs). */
export function resumoDaReserva(r: ReservaNormalizada): ResumoReserva {
  const inicios = r.servicos.map((s) => s.inicio).filter((d): d is string => d !== null).sort();
  const fins = r.servicos.map((s) => s.fim ?? s.inicio).filter((d): d is string => d !== null).sort();
  return {
    reservaId: r.reservaId,
    status: r.status,
    rotuloStatus: rotuloStatus(r.status),
    criadaEm: r.criadaEm,
    nomes: [...r.nomes],
    inicio: inicios[0] ?? null,
    fim: fins[fins.length - 1] ?? null,
    servicos: r.servicos.map((s) => ({ chave: s.chave, categoria: s.categoria, descricao: s.descricao, inicio: s.inicio, fim: s.fim })),
  };
}

/** Item da viagem no seletor da associação (a taxa de roteiro automática fica fora). */
export type ItemParaAssociar = {
  id: string;
  tipo: TipoItem;
  servico: string;
  cidade: string | null;
  checkin: string | null;
  checkout: string | null;
};

/** Serviço da prévia do vínculo, com o item sugerido (`sugerirItem`; null = "Sem item"). Sem valores. */
export type ServicoDaPrevia = {
  chave: string;
  categoria: CategoriaServico;
  descricao: string;
  inicio: string | null;
  fim: string | null;
  localizador: string | null;
  status: string | null;
  sugestao: string | null;
  /**
   * Marca do que a pessoa conferiu (assinada no servidor, sem expor valores): volta no "Vincular" e só vale se o
   * serviço relido for exatamente o mesmo. Entre gêmeos a `chave` pode passar de um serviço para outro; a marca não.
   */
  marca: string;
};

export type PreviaDoVinculo = { ok: true; reserva: ResumoReserva; servicos: ServicoDaPrevia[]; itens: ItemParaAssociar[] };

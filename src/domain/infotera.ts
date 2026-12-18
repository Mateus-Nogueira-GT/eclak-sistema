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
};

export type TipoArquivoReserva = ReservaNormalizada["arquivos"][number]["tipo"];

/**
 * Ruling J: o voucher é de todos os perfis que veem a viagem; confirmação, contrato e recibo costumam imprimir o que a
 * agência pagou, então só a camada estratégica (`veCamadaEstrategica`) os vê e abre (mesma regra dos valores, §3).
 */
export function arquivoVisivel(tipo: TipoArquivoReserva, camadaEstrategica: boolean): boolean {
  return tipo === "voucher" || camadaEstrategica;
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
function texto(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
}
/** Data civil "AAAA-MM-DD" a partir de um texto ISO. */
function dia(v: unknown): string | null {
  const t = texto(v);
  return t && /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null;
}
/** Campo de dinheiro: `{ currency, amount }` ou o valor solto. */
function valorDe(m: unknown): unknown {
  const o = obj(m);
  return o ? o.amount : m;
}
function moedaDe(m: unknown): string | null {
  return texto(obj(m)?.currency);
}

type Campo = "priceNet" | "priceSale" | "commission";

function somar(fares: Obj[], campo: Campo): bigint | null {
  let total: bigint | null = null;
  for (const f of fares) {
    const c = centavos(valorDe(f[campo]));
    if (c !== null) total = (total ?? 0n) + c;
  }
  return total !== null && dentroDoLimite(total) ? total : null;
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
 * localizador: `categoria|localizador|inicio` (dois transfers sob o mesmo localizador do fornecedor se distinguem pela
 * data, não pela ordem); sem: `categoria|inicio|descrição normalizada`. A troca de uma forma para a outra (o
 * localizador aparece na confirmação) é resolvida por `reChavear` na gravação.
 */
export function chaveServico(categoria: CategoriaServico, localizador: string | null, inicio: string | null, descricao: string): string {
  if (localizador) return `${categoria}|${localizador}|${inicio ?? ""}`;
  return `${categoria}|${inicio ?? ""}|${chaveTexto(descricao)}`;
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
 * mesmo início; (2) mesma categoria e mesmo localizador. Empate: a descrição normalizada decide; depois, a linha não
 * REMOVIDA. Linha já REMOVIDA também pode voltar (é o mesmo serviço reaparecendo com outra chave).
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

  const passos: ((g: ServicoGravado, n: (typeof novos)[number]) => boolean)[] = [
    (g, n) => g.categoria === n.categoria && g.inicio === n.inicio,
    (g, n) => g.categoria === n.categoria && g.localizador !== null && g.localizador === n.localizador,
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
    .map((l) => ({ code: texto(l.code), type: l.type }))
    .filter((l) => l.code !== null);
  const preferido = locs.find((l) => l.type === "SUPPLIER") ?? locs[0];
  return preferido?.code ?? null;
}

function nomesDe(v: unknown, saida: Set<string>): void {
  for (const n of lista(v)) {
    const o = obj(n);
    if (!o) continue;
    const nome = [texto(o.firstName), texto(o.lastName)].filter(Boolean).join(" ");
    if (nome) saida.add(nome);
  }
}

type Extraido = { descricao: string | null; inicio: string | null; fim: string | null };
type Tipo = { chave: string; alias?: string; categoria: CategoriaServico; rotulo: string; extrair: (s: Obj) => Extraido };

const detalhe = (s: Obj, campo: string): Obj => obj(s[campo]) ?? {};
const nomeDe = (o: Obj): string | null => texto(o.name) ?? texto(o.description);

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
      const rota = voos.length > 0 ? [texto(voos[0].origin), texto(voos[voos.length - 1].destination)].filter(Boolean).join(" - ") : "";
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
      const moeda =
        fares.map((f) => moedaDe(f.priceSale) ?? moedaDe(f.priceNet) ?? moedaDe(f.price) ?? moedaDe(f.commission)).find((m) => m !== null) ?? null;
      const localizador = localizadorDe(s.locators);
      servicos.push({
        chave: chaveServico(tipo.categoria, localizador, e.inicio, descricao),
        ordem: servicos.length,
        categoria: tipo.categoria,
        descricao,
        inicio: e.inicio,
        fim: e.fim,
        status: texto(s.status),
        localizador,
        moeda,
        valorNet: somar(fares, "priceNet"),
        valorVenda: somar(fares, "priceSale"),
        comissao: somar(fares, "commission"),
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

function ehHttps(u: string): boolean {
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}

/** Nunca lança: devolve `null` quando falta `id` numérico ou `status` em texto. */
export function normalizarReserva(json: unknown): ReservaNormalizada | null {
  try {
    const r = obj(json);
    if (!r || typeof r.id !== "number" || !Number.isFinite(r.id)) return null;
    const status = texto(r.status);
    if (!status) return null;

    const servicos: ServicoNormalizado[] = [];
    const nomes = new Set<string>();
    coletar(r, servicos, nomes);
    for (const p of lista(r.bookingPackages)) {
      const pacote = obj(p);
      if (pacote) coletar(pacote, servicos, nomes);
    }

    // A chave é única por reserva (o banco upserta por ela): repetidas ganham #2, #3... na ordem.
    const usadas = new Set<string>();
    for (const sv of servicos) {
      let chave = sv.chave;
      for (let n = 2; usadas.has(chave); n++) chave = `${sv.chave}#${n}`;
      usadas.add(chave);
      sv.chave = chave;
    }

    const arquivos: ReservaNormalizada["arquivos"] = [];
    for (const a of lista(r.attachments)) {
      const o = obj(a);
      const tipo = typeof o?.type === "string" && Object.hasOwn(TIPO_ARQUIVO, o.type) ? TIPO_ARQUIVO[o.type] : undefined;
      const url = texto(o?.url);
      if (tipo && url && ehHttps(url)) arquivos.push({ tipo, url });
    }
    const voucher = texto(r.urlVoucher);
    if (voucher && ehHttps(voucher) && !arquivos.some((a) => a.url === voucher)) arquivos.push({ tipo: "voucher", url: voucher });

    const criada = texto(r.createdAt) ? new Date(r.createdAt as string) : null;
    return {
      reservaId: String(r.id),
      status,
      tipo: texto(r.type),
      criadaEm: criada && !Number.isNaN(criada.getTime()) ? criada : null,
      nomes: [...nomes],
      moeda: moedaDe(r.bookingAmount),
      valorTotal: centavos(valorDe(r.bookingAmount)),
      servicos,
      arquivos,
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

export function nomesForaDaViagem(nomesReserva: string[], passageiros: string[]): string[] {
  const conhecidos = new Set(passageiros.map(normalizarNome));
  return nomesReserva.filter((n) => !conhecidos.has(normalizarNome(n)));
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
};

export type PreviaDoVinculo = { ok: true; reserva: ResumoReserva; servicos: ServicoDaPrevia[]; itens: ItemParaAssociar[] };

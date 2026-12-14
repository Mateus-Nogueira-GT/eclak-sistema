import { z } from "zod";
import { dataReal } from "./clientes-entrada";
import { somarDias } from "./venda";

export const CATEGORIAS_TAREFA = [
  "ingressos",
  "transfers_passeios",
  "restaurantes",
  "hoteis_carro_voos",
  "conferir",
  "envio",
] as const;
export type CategoriaTarefa = (typeof CATEGORIAS_TAREFA)[number];

export const TIPOS_PRAZO = ["data", "dias_antes"] as const;
export const ORIGENS_TAREFA = ["manual", "venda", "roteiro"] as const;
export type OrigemTarefa = (typeof ORIGENS_TAREFA)[number];

export const ROTULO_CATEGORIA: Record<CategoriaTarefa, string> = {
  ingressos: "Emitir ingressos e bilhetes com horário",
  transfers_passeios: "Transfers e passeios",
  restaurantes: "Reservar restaurantes (cortesia do concierge)",
  hoteis_carro_voos: "Hotéis, carro e voos",
  conferir: "Conferir",
  envio: "Envio e acompanhamento",
};

// ---------- Prazo ----------

export type Prazo = { tipo: "data"; data: string } | { tipo: "dias_antes"; dias: number };

/** Data efetiva do prazo (calculada, nunca gravada); null = sem prazo. */
export function prazoEfetivo(prazo: Prazo | null, inicio: string): string | null {
  if (!prazo) return null;
  return prazo.tipo === "data" ? prazo.data : somarDias(inicio, -prazo.dias);
}

export const dataBr = (iso: string) => iso.split("-").reverse().join("/");

export function rotuloPrazo(prazo: Prazo | null, inicio: string): string {
  const efetivo = prazoEfetivo(prazo, inicio);
  if (!prazo || !efetivo) return "Sem prazo";
  if (prazo.tipo === "data") return `Até ${dataBr(efetivo)}`;
  return `${prazo.dias} ${prazo.dias === 1 ? "dia" : "dias"} antes (${dataBr(efetivo)})`;
}

// ---------- Situação ----------

export const SITUACOES_TAREFA = ["concluida", "vencida", "vence_hoje", "no_prazo", "sem_prazo"] as const;
export type SituacaoTarefa = (typeof SITUACOES_TAREFA)[number];

export const ROTULO_SITUACAO_TAREFA: Record<SituacaoTarefa, string> = {
  concluida: "Concluída",
  vencida: "Vencida",
  vence_hoje: "Vence hoje",
  no_prazo: "No prazo",
  sem_prazo: "Sem prazo",
};

export function situacaoTarefa(t: { prazoEfetivo: string | null; concluida: boolean }, hoje: string): SituacaoTarefa {
  if (t.concluida) return "concluida";
  if (t.prazoEfetivo === null) return "sem_prazo";
  if (t.prazoEfetivo < hoje) return "vencida";
  if (t.prazoEfetivo === hoje) return "vence_hoje";
  return "no_prazo";
}

// ---------- Tarefas automáticas ----------

export type TarefaAutomatica = {
  chave: string;
  categoria: CategoriaTarefa;
  item: string;
  fazer: string;
  prazo: Prazo | null;
  /** Quem recebe a tarefa ao nascer (decisão 14/12/2026): o consultor da viagem ou a operação. */
  responsavel: ResponsavelAutomatica;
};

/**
 * "consultor": o consultor da viagem (o que fala com o cliente). "operacao": o Operacional; se houver exatamente um
 * usuário Operacional ativo, ele; senão a tarefa nasce sem responsável (aparece em Tarefas › Sem responsável).
 */
export type ResponsavelAutomatica = "consultor" | "operacao";

const DA_VENDA: { chave: string; categoria: CategoriaTarefa; item: string; dias: number; responsavel: ResponsavelAutomatica }[] = [
  { chave: "venda.whatsapp", categoria: "envio", item: "Criar grupo no WhatsApp", dias: 1, responsavel: "consultor" },
  { chave: "venda.fatura", categoria: "conferir", item: "Encaminhar ao financeiro nome e CPF/CNPJ da fatura", dias: 2, responsavel: "consultor" },
  { chave: "venda.comparativo", categoria: "conferir", item: "Fazer comparativo de valores de fornecedores", dias: 7, responsavel: "operacao" },
  { chave: "venda.reservas", categoria: "hoteis_carro_voos", item: "Realizar reserva da hotelaria e do transfer", dias: 7, responsavel: "operacao" },
  { chave: "venda.drive", categoria: "envio", item: "Abrir pasta no Google Drive", dias: 1, responsavel: "operacao" },
];

/**
 * Orientação das tarefas automáticas (revisão 14/12/2026): o que fazer e como saber que terminou. Mostrada quando o
 * "O que fazer" da tarefa está vazio; vale também para as tarefas já criadas (é lida pela chave, não gravada).
 */
export const ORIENTACAO_TAREFA: Record<string, string> = {
  "venda.whatsapp": "Criar o grupo da viagem no WhatsApp com o cliente e a equipe e mandar a mensagem de boas-vindas. Conclua quando o grupo estiver criado.",
  "venda.fatura": "Confirmar com o cliente em nome de quem sai a fatura (nome e CPF/CNPJ) e passar ao financeiro. Conclua quando o financeiro tiver os dados.",
  "venda.comparativo": "Comparar os valores dos fornecedores dos itens vendidos (há fornecedor mais barato para o mesmo serviço?). Conclua com o resultado na observação.",
  "venda.reservas": "Reservar os hotéis e os transfers vendidos nos fornecedores escolhidos e guardar as confirmações na pasta da viagem. Conclua quando todas estiverem confirmadas.",
  "venda.drive": "Criar a pasta da viagem no Google Drive (ou conferir a criada pelo sistema) e guardar nela contrato, vouchers e documentos. Conclua quando a pasta existir.",
  "roteiro.passeios": "Reservar os passeios do roteiro aprovado nos fornecedores. Conclua quando todos estiverem confirmados.",
  "roteiro.ingressos": "Comprar os ingressos dos passeios do roteiro (museus, atrações, ex.: Torre Eiffel) nas datas do roteiro. Conclua com os ingressos na pasta da viagem.",
  "roteiro.trem": "Comprar as passagens de trem do roteiro nas datas e horários previstos. Conclua com os bilhetes na pasta da viagem.",
};

/** As 5 tarefas da venda: prazo fixo `venda + N dias`, nunca depois do início da viagem. */
export function tarefasDaVenda(diaDaVenda: string, inicio: string): TarefaAutomatica[] {
  return DA_VENDA.map((t) => {
    const alvo = somarDias(diaDaVenda, t.dias);
    return {
      chave: t.chave,
      categoria: t.categoria,
      item: t.item,
      fazer: "",
      prazo: { tipo: "data", data: alvo > inicio ? inicio : alvo },
      responsavel: t.responsavel,
    };
  });
}

/** As 3 tarefas nascidas da aprovação do roteiro (prazo relativo ao embarque). */
export function tarefasDoRoteiro(): TarefaAutomatica[] {
  return [
    { chave: "roteiro.passeios", categoria: "transfers_passeios", item: "Reserva de passeios", fazer: "", prazo: { tipo: "dias_antes", dias: 60 }, responsavel: "operacao" },
    { chave: "roteiro.ingressos", categoria: "ingressos", item: "Compra de ingressos", fazer: "", prazo: { tipo: "dias_antes", dias: 60 }, responsavel: "operacao" },
    { chave: "roteiro.trem", categoria: "ingressos", item: "Compra de trem", fazer: "", prazo: { tipo: "dias_antes", dias: 90 }, responsavel: "operacao" },
  ];
}

// ---------- Ordenação ----------

/** Categoria; depois "Geral" (dia null) primeiro; depois dia; depois ordem. */
export function ordenarTarefas<T extends { categoria: CategoriaTarefa; dia: string | null; ordem: number }>(ts: T[]): T[] {
  return [...ts].sort((a, b) => {
    const c = CATEGORIAS_TAREFA.indexOf(a.categoria) - CATEGORIAS_TAREFA.indexOf(b.categoria);
    if (c !== 0) return c;
    if (a.dia !== b.dia) {
      if (a.dia === null) return -1;
      if (b.dia === null) return 1;
      return a.dia < b.dia ? -1 : 1;
    }
    return a.ordem - b.ordem;
  });
}

// ---------- Entrada ----------

const MSG_DIAS = "Informe de 0 a 365 dias";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MSG_DATA_PRAZO = "Informe a data do prazo";
const data = z.string({ error: "Data inválida" }).trim().refine(dataReal, "Data inválida");
/** Prazo "em uma data": em branco pede a data; preenchida e inexistente é inválida. */
const dataPrazo = z.string({ error: MSG_DATA_PRAZO }).trim().min(1, { message: MSG_DATA_PRAZO, abort: true }).refine(dataReal, "Data inválida");

const opcional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, "Texto muito longo")
    .nullish()
    .transform((v) => (v ? v : null));

export const tarefaSchema = z.object({
  categoria: z.enum(CATEGORIAS_TAREFA, { error: "Escolha a categoria" }),
  dia: data.nullish().transform((v) => v ?? null),
  item: z.string({ error: "Informe o item" }).trim().min(1, "Informe o item").max(200, "Texto muito longo"),
  fazer: z
    .string()
    .trim()
    .max(2000, "Texto muito longo")
    .nullish()
    .transform((v) => v ?? ""),
  prazo: z
    .discriminatedUnion("tipo", [
      z.object({ tipo: z.literal("data"), data: dataPrazo }),
      z.object({
        tipo: z.literal("dias_antes"),
        dias: z.number({ error: MSG_DIAS }).int(MSG_DIAS).min(0, MSG_DIAS).max(365, MSG_DIAS),
      }),
    ])
    .nullish()
    .transform((v) => v ?? null),
  responsavel: z
    .discriminatedUnion("tipo", [
      z.object({ tipo: z.literal("usuario"), id: z.string({ error: "Responsável inválido" }).regex(UUID, "Responsável inválido") }),
      z.object({ tipo: z.literal("customer_care") }),
    ])
    .nullish()
    .transform((v) => v ?? null),
  observacao: opcional(2000),
});

export type TarefaEntrada = z.input<typeof tarefaSchema>;

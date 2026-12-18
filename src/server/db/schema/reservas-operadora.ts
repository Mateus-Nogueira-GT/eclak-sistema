import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, index, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { OPERADORAS_INFOTERA, type CategoriaServico, type OperadoraInfotera } from "@/domain/infotera";
import { usuarios } from "./usuarios";
import { itensViagem, viagens } from "./viagens";

// Reservas das operadoras (Infotera/New Age) vinculadas a viagens. Só leitura da operadora: nada aqui escreve em
// cotações, vendas ou financeiro. RLS ligado, sem políticas, na migração custom 0080 (acesso só pelo servidor).
const centavos = (nome: string) => bigint(nome, { mode: "bigint" });
const lista = (valores: readonly string[]) => sql.raw(valores.map((v) => `'${v}'`).join(", "));

const CATEGORIAS_SERVICO = ["hotel", "transfer", "passeio", "seguro", "aereo", "ingresso", "veiculo", "trem", "experiencia", "chip", "outro"] as const satisfies readonly CategoriaServico[];
const TIPOS_ARQUIVO = ["voucher", "confirmacao", "contrato", "recibo"] as const;

export const reservasOperadora = pgTable(
  "reservas_operadora",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    operadora: text("operadora").$type<OperadoraInfotera>().notNull(),
    reservaId: text("reserva_id").notNull(),
    viagemId: uuid("viagem_id")
      .notNull()
      .references(() => viagens.id, { onDelete: "restrict" }),
    status: text("status").notNull(),
    tipo: text("tipo"),
    criadaNaOperadora: timestamp("criada_na_operadora", { withTimezone: true }),
    nomes: text("nomes").array().notNull().default(sql`'{}'::text[]`),
    moeda: text("moeda"),
    valorTotal: centavos("valor_total"),
    vinculadaPor: uuid("vinculada_por")
      .notNull()
      .references(() => usuarios.id),
    vinculadaEm: timestamp("vinculada_em", { withTimezone: true }).notNull().defaultNow(),
    desvinculadaPor: uuid("desvinculada_por").references(() => usuarios.id),
    desvinculadaEm: timestamp("desvinculada_em", { withTimezone: true }),
    consultadaEm: timestamp("consultada_em", { withTimezone: true }),
    erroConsulta: text("erro_consulta"),
    // Ordem das consultas do vínculo (cron × aviso da operadora ao mesmo tempo). Cada consulta pega a sua vez em
    // `consulta_pedida` ANTES de chamar a operadora. Duas ordens separadas na hora de gravar:
    // - `consulta_gravada`: a vez da última LEITURA VÁLIDA gravada. Uma leitura só entra se começou depois dela: uma
    //   resposta antiga nunca desfaz um cancelamento já gravado;
    // - `consulta_resultado`: a vez do último RESULTADO mostrado (sucesso ou erro). Um erro só aparece se for da
    //   tentativa mais nova, e nunca impede uma leitura válida mais antiga de entrar (uma falha não traz estado nenhum
    //   da operadora, então não pode esconder um cancelamento lido antes dela).
    consultaPedida: integer("consulta_pedida").notNull().default(0),
    consultaGravada: integer("consulta_gravada").notNull().default(0),
    consultaResultado: integer("consulta_resultado").notNull().default(0),
  },
  (t) => [
    check("reservas_operadora_operadora", sql`${t.operadora} IN (${lista(OPERADORAS_INFOTERA)})`),
    check("reservas_operadora_reserva_id", sql`${t.reservaId} ~ '^[0-9]+$'`),
    check("reservas_operadora_desvinculo", sql`(${t.desvinculadaEm} IS NULL) = (${t.desvinculadaPor} IS NULL)`),
    uniqueIndex("reservas_operadora_ativa_unica").on(t.operadora, t.reservaId).where(sql`${t.desvinculadaEm} IS NULL`),
    index("reservas_operadora_viagem_idx").on(t.viagemId),
  ],
);

export const reservasOperadoraServicos = pgTable(
  "reservas_operadora_servicos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reservaOperadoraId: uuid("reserva_operadora_id")
      .notNull()
      .references(() => reservasOperadora.id, { onDelete: "cascade" }),
    chave: text("chave").notNull(),
    ordem: integer("ordem").notNull(),
    categoria: text("categoria").$type<CategoriaServico>().notNull(),
    descricao: text("descricao").notNull(),
    inicio: date("inicio", { mode: "string" }),
    fim: date("fim", { mode: "string" }),
    status: text("status"),
    localizador: text("localizador"),
    moeda: text("moeda"),
    valorNet: centavos("valor_net"),
    valorVenda: centavos("valor_venda"),
    comissao: centavos("comissao"),
    itemId: uuid("item_id").references(() => itensViagem.id, { onDelete: "set null" }),
    criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
    atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("reservas_operadora_servicos_chave_unica").on(t.reservaOperadoraId, t.chave),
    check("reservas_operadora_servicos_categoria", sql`${t.categoria} IN (${lista(CATEGORIAS_SERVICO)})`),
    index("reservas_operadora_servicos_item_idx").on(t.itemId),
  ],
);

export const reservasOperadoraArquivos = pgTable(
  "reservas_operadora_arquivos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reservaOperadoraId: uuid("reserva_operadora_id")
      .notNull()
      .references(() => reservasOperadora.id, { onDelete: "cascade" }),
    tipo: text("tipo").$type<(typeof TIPOS_ARQUIVO)[number]>().notNull(),
    urlHash: text("url_hash").notNull(),
    urlOrigem: text("url_origem").notNull(),
    caminho: text("caminho").unique(),
    mime: text("mime"),
    tamanho: integer("tamanho"),
    baixadoEm: timestamp("baixado_em", { withTimezone: true }),
    criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("reservas_operadora_arquivos_hash_unico").on(t.reservaOperadoraId, t.urlHash),
    check("reservas_operadora_arquivos_tipo", sql`${t.tipo} IN (${lista(TIPOS_ARQUIVO)})`),
    check("reservas_operadora_arquivos_url_https", sql`${t.urlOrigem} LIKE 'https://%'`),
  ],
);

// Memória da classificação dos documentos, POR RESERVA da operadora (não por vínculo): toda URL que alguma leitura da
// reserva classificou como restrita (confirmação, contrato, recibo), em qualquer caminho (vínculo, consulta periódica,
// aviso, prévia, leitura superada ou que o banco não deixou gravar inteira). Só cresce: uma URL que um dia foi
// restrita nunca volta a abrir como voucher, em nenhum vínculo da reserva. A tela e a abertura do arquivo conferem
// aqui, além do tipo gravado na linha do arquivo. Guarda só o hash da URL.
const TIPOS_RESTRITOS = ["confirmacao", "contrato", "recibo"] as const;

export const reservasOperadoraRestricoes = pgTable(
  "reservas_operadora_restricoes",
  {
    operadora: text("operadora").$type<OperadoraInfotera>().notNull(),
    reservaId: text("reserva_id").notNull(),
    urlHash: text("url_hash").notNull(),
    tipo: text("tipo").$type<(typeof TIPOS_RESTRITOS)[number]>().notNull(),
    criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "reservas_operadora_restricoes_pk", columns: [t.operadora, t.reservaId, t.urlHash] }),
    check("reservas_operadora_restricoes_tipo", sql`${t.tipo} IN (${lista(TIPOS_RESTRITOS)})`),
  ],
);

// `incompleta`: alguma leitura da reserva tinha mais documentos restritos do que a memória guarda, ou a memória não
// pôde ser gravada. Enquanto for verdade (e é para sempre), voucher dessa reserva também é tratado como restrito.
export const reservasOperadoraMemoria = pgTable(
  "reservas_operadora_memoria",
  {
    operadora: text("operadora").$type<OperadoraInfotera>().notNull(),
    reservaId: text("reserva_id").notNull(),
    incompleta: boolean("incompleta").notNull().default(false),
    atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "reservas_operadora_memoria_pk", columns: [t.operadora, t.reservaId] })],
);

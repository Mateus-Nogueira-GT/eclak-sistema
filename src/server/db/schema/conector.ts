import { sql } from "drizzle-orm";
import { check, date, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { usuarios } from "./usuarios";
import { viagens } from "./viagens";

// Conector do Claude (spec 2026-12-18-conector-claude-pesquisa-hoteis §6.1): servidor OAuth próprio e pesquisas de
// hotéis gravadas pelo Claude. RLS ligado, sem políticas, na migração custom 0086 (acesso só pelo servidor).
// Códigos e tokens ficam só como hash SHA-256.

export const conectorClientes = pgTable("conector_clientes", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: text("client_id").notNull().unique(),
  nome: text("nome").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
});

export const conectorCodigos = pgTable("conector_codigos", {
  codigoHash: text("codigo_hash").primaryKey(),
  clienteId: uuid("cliente_id")
    .notNull()
    .references(() => conectorClientes.id, { onDelete: "cascade" }),
  usuarioId: uuid("usuario_id")
    .notNull()
    .references(() => usuarios.id),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scope: text("scope").notNull(),
  resource: text("resource").notNull(),
  expiraEm: timestamp("expira_em", { withTimezone: true }).notNull(),
  usadoEm: timestamp("usado_em", { withTimezone: true }),
  criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
});

export const conectorConcessoes = pgTable(
  "conector_concessoes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    usuarioId: uuid("usuario_id")
      .notNull()
      .references(() => usuarios.id),
    clienteId: uuid("cliente_id")
      .notNull()
      .references(() => conectorClientes.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    resource: text("resource").notNull(),
    criadaEm: timestamp("criada_em", { withTimezone: true }).notNull().defaultNow(),
    expiraEm: timestamp("expira_em", { withTimezone: true }).notNull(),
    revogadaEm: timestamp("revogada_em", { withTimezone: true }),
    revogadaPor: uuid("revogada_por").references(() => usuarios.id),
    ultimoUsoEm: timestamp("ultimo_uso_em", { withTimezone: true }),
  },
  (t) => [index("conector_concessoes_usuario_idx").on(t.usuarioId)],
);

export const conectorTokens = pgTable(
  "conector_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    concessaoId: uuid("concessao_id")
      .notNull()
      .references(() => conectorConcessoes.id, { onDelete: "cascade" }),
    tipo: text("tipo").$type<"acesso" | "renovacao">().notNull(),
    expiraEm: timestamp("expira_em", { withTimezone: true }).notNull(),
    usadoEm: timestamp("usado_em", { withTimezone: true }),
    criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("conector_tokens_tipo_check", sql`${t.tipo} in ('acesso', 'renovacao')`)],
);

export const pesquisasHoteis = pgTable(
  "pesquisas_hoteis",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    viagemId: uuid("viagem_id")
      .notNull()
      .references(() => viagens.id, { onDelete: "restrict" }),
    operadora: text("operadora").notNull(),
    dataCotacao: date("data_cotacao", { mode: "string" }),
    resumo: text("resumo").notNull(),
    fichas: jsonb("fichas").notNull(),
    criadaPor: uuid("criada_por")
      .notNull()
      .references(() => usuarios.id),
    criadaEm: timestamp("criada_em", { withTimezone: true }).notNull().defaultNow(),
    excluidaEm: timestamp("excluida_em", { withTimezone: true }),
    excluidaPor: uuid("excluida_por").references(() => usuarios.id),
  },
  (t) => [index("pesquisas_hoteis_viagem_idx").on(t.viagemId, t.criadaEm)],
);

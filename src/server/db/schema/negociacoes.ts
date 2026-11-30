import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { FotoNegociacao } from "@/domain/negociacao";
import { usuarios } from "./usuarios";
import { vendas } from "./vendas";
import { situacaoNegociacaoEnum, versoesPrecificacao, viagens } from "./viagens";

// Negociação com o cliente depois da venda (etapa 4, spec §5.5). Antes da venda não há linha aqui.
// RLS na migração custom `…_negociacoes_rls.sql`.
export const negociacoes = pgTable(
  "negociacoes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    viagemId: uuid("viagem_id")
      .notNull()
      .references(() => viagens.id, { onDelete: "restrict" }),
    vendaId: uuid("venda_id")
      .notNull()
      .references(() => vendas.id, { onDelete: "restrict" }),
    motivo: text("motivo").notNull(),
    situacao: situacaoNegociacaoEnum("situacao").notNull().default("aberta"),
    /** Itens e cotações ativos ao abrir (formato de `lerItens`, dinheiro como texto): a desistência restaura. */
    foto: jsonb("foto").$type<FotoNegociacao>().notNull(),
    /** Passageiros propostos pela negociação; nulo = sem mudança (aplicados só na aplicação, §6.5.4). */
    passageiros: uuid("passageiros").array(),
    /** Última versão enviada por esta negociação. */
    versaoId: uuid("versao_id").references(() => versoesPrecificacao.id, { onDelete: "restrict" }),
    abertaPor: uuid("aberta_por")
      .notNull()
      .references(() => usuarios.id),
    abertaEm: timestamp("aberta_em", { withTimezone: true }).notNull().defaultNow(),
    encerradaPor: uuid("encerrada_por").references(() => usuarios.id),
    encerradaEm: timestamp("encerrada_em", { withTimezone: true }),
  },
  (t) => [
    check("negociacoes_motivo", sql`char_length(${t.motivo}) BETWEEN 10 AND 1000`),
    check("negociacoes_encerrada", sql`(${t.situacao} IN ('aplicada', 'desistida')) = (${t.encerradaEm} IS NOT NULL)`),
    // Uma negociação em andamento (aberta ou enviada) por viagem.
    uniqueIndex("negociacoes_em_andamento_unico").on(t.viagemId).where(sql`${t.situacao} IN ('aberta', 'enviada')`),
  ],
);

/** Linha de `negociacoes` (inferida do schema; por isso mora aqui, e não em `src/domain/negociacao.ts`). */
export type NegociacaoLinha = typeof negociacoes.$inferSelect;

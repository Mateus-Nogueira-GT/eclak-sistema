import "server-only";
import { isNull, sql } from "drizzle-orm";
import { normalizarBusca } from "@/domain/busca";
import type { FornecedorValidado } from "@/domain/fornecedores";
import { registrarAuditoria } from "@/server/auditoria";
import type { Transacao } from "@/server/db/client";
import { fornecedores } from "@/server/db/schema";

// Núcleo transacional de fornecedores (server-only), compartilhado entre `src/server/actions/fornecedores.ts`
// e `src/server/ia/acoes-sistema.ts`.

export function dadosFornecedorAuditoria(f: typeof fornecedores.$inferSelect) {
  const omitidos = new Set(["id", "criadoEm", "atualizadoEm", "excluidoEm"]);
  return Object.fromEntries(Object.entries(f).filter(([k]) => !omitidos.has(k)));
}

/**
 * Insere novo fornecedor e audita na mesma transação.
 * Serializa criações de mesmo nome normalizado via lock consultivo transacional; quando `exigirNomeUnico` está
 * ativo (usado pelo chat), revalida e recusa se já existir fornecedor ativo com o mesmo nome normalizado.
 */
export async function criarFornecedorNa(
  tx: Transacao,
  usuarioId: string,
  dados: FornecedorValidado,
  opcoes?: { exigirNomeUnico?: boolean },
): Promise<{ id: string } | { ok: false; erro: string }> {
  const chaveNome = normalizarBusca(dados.nome);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`fornecedor:nome:${chaveNome}`}))`);

  if (opcoes?.exigirNomeUnico) {
    const ativos = await tx
      .select({ nome: fornecedores.nome })
      .from(fornecedores)
      .where(isNull(fornecedores.excluidoEm));
    if (ativos.some((e) => normalizarBusca(e.nome) === chaveNome)) {
      return { ok: false, erro: `Já existe um fornecedor ativo cadastrado com o nome "${dados.nome}".` };
    }
  }

  const [novo] = await tx.insert(fornecedores).values(dados).returning();
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "fornecedores",
    registroId: novo.id,
    acao: "criar",
    depois: dadosFornecedorAuditoria(novo),
  });
  return { id: novo.id };
}

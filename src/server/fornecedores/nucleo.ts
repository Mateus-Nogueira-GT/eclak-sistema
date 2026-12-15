import "server-only";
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

/** Insere novo fornecedor e audita na mesma transação. */
export async function criarFornecedorNa(
  tx: Transacao,
  usuarioId: string,
  dados: FornecedorValidado,
): Promise<{ id: string }> {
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

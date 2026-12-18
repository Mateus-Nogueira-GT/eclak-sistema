"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { PERFIS_GERAIS } from "@/domain/perfis";
import { comPerfil, ehUuid } from "@/server/acesso";
import { db } from "@/server/db/client";
import { pesquisasHoteis } from "@/server/db/schema";
import { registrarAuditoria } from "@/server/auditoria";

// Só as Server Actions são exportadas. Apagar é lógico (excluida_em/excluida_por) e vai para a auditoria na mesma
// transação; quem salvou e o Diretor podem (Q20).

const NAO_ENCONTRADA = "Pesquisa não encontrada";
const SEM_PERMISSAO = "Sem permissão";

export async function apagarPesquisaHoteis(id: string): Promise<{ ok: true } | { ok: false; erro: string }> {
  return comPerfil([...PERFIS_GERAIS], async (u) => {
    if (typeof id !== "string" || !ehUuid(id)) return { ok: false as const, erro: NAO_ENCONTRADA };
    const r = await db.transaction(async (tx) => {
      const [p] = await tx
        .select({ viagemId: pesquisasHoteis.viagemId, criadaPor: pesquisasHoteis.criadaPor, operadora: pesquisasHoteis.operadora })
        .from(pesquisasHoteis)
        .where(and(eq(pesquisasHoteis.id, id), isNull(pesquisasHoteis.excluidaEm)))
        .for("update");
      if (!p) return { ok: false as const, erro: NAO_ENCONTRADA };
      if (p.criadaPor !== u.id && u.perfil !== "diretor") return { ok: false as const, erro: SEM_PERMISSAO };
      const agora = new Date();
      await tx.update(pesquisasHoteis).set({ excluidaEm: agora, excluidaPor: u.id }).where(eq(pesquisasHoteis.id, id));
      await registrarAuditoria(tx, {
        usuarioId: u.id,
        tabela: "pesquisas_hoteis",
        registroId: id,
        acao: "excluir",
        antes: { viagemId: p.viagemId, operadora: p.operadora, criadaPor: p.criadaPor },
        depois: { excluidaEm: agora, excluidaPor: u.id },
      });
      return { ok: true as const, viagemId: p.viagemId };
    });
    if (!r.ok) return r;
    revalidatePath(`/viagens/${r.viagemId}`);
    return { ok: true as const };
  });
}

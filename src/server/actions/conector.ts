"use server";

import { revalidatePath } from "next/cache";
import { comPerfil } from "@/server/acesso";
import { db } from "@/server/db/client";
import { revogarConcessaoNa } from "@/server/conector/oauth";

// Só as Server Actions são exportadas. Revogar é do Diretor (R-C12); o token da concessão para de valer no MCP na
// hora (o servidor confere a concessão a cada chamada).

export async function revogarConexaoConector(concessaoId: string): Promise<{ ok: true } | { ok: false; erro: string }> {
  return comPerfil(["diretor"], async (u) => {
    const revogada = await db.transaction((tx) => revogarConcessaoNa(tx, concessaoId, u));
    if (!revogada) return { ok: false as const, erro: "Conexão não encontrada ou já revogada" };
    revalidatePath("/admin/integracoes");
    return { ok: true as const };
  });
}

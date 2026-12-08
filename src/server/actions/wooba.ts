"use server";

import { PERFIS_VENDA } from "@/domain/perfis";
import { buscaVoosSchema, ERRO_WOOBA, type VooResumo } from "@/domain/wooba";
import { comPerfil } from "@/server/acesso";
import { configWoobaAereo } from "@/server/integracoes/config";
import { clienteWoobaAereo } from "@/server/integracoes/wooba";

// Busca de voos na API Aéreo da Wooba (Sakura). Só leitura; a tela que usa isto é da fase 2
// (docs/superpowers/specs/2026-12-08-integracao-wooba-design.md). Só as Server Actions são exportadas.

type Resultado = { ok: true; voos: VooResumo[] } | { ok: false; erro: string };

export async function buscarVoos(entrada: unknown): Promise<Resultado> {
  return comPerfil([...PERFIS_VENDA], async () => {
    const b = buscaVoosSchema.safeParse(entrada);
    if (!b.success) return { ok: false, erro: b.error.issues[0]?.message ?? "Busca inválida" };
    const cfg = configWoobaAereo();
    if (!cfg) return { ok: false, erro: "A busca de voos da Sakura não está configurada" };
    const r = await clienteWoobaAereo(cfg, fetch).disponibilidade(b.data);
    return r.ok ? { ok: true, voos: r.dados } : { ok: false, erro: ERRO_WOOBA[r.classe] };
  });
}

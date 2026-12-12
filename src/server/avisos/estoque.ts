import "server-only";
import { PASSO_AVISO_CENTRAL, perfisDoSetor, SETOR_DO_TIPO, type AvisoCentral } from "@/domain/avisos";
import { exigirPerfil } from "@/server/auth";
import { listarEstoque } from "@/server/queries/estoque";

/**
 * Aviso do setor Financeiro (spec 5b §8.3): produto ativo abaixo do mínimo (sem saldo conta como 0), um por produto,
 * pela ordem da tela do Estoque. Filial única desde 11/12/2026: só o estoque MT. Chave `estoque_minimo:<produto>:MT`.
 */
export async function avisosDeEstoque(): Promise<AvisoCentral[]> {
  await exigirPerfil(...perfisDoSetor("Financeiro"));
  const { produtos } = await listarEstoque({});
  const avisos: AvisoCentral[] = [];
  for (const p of produtos) {
    const s = p.mt;
    if (!s.abaixo) continue;
    avisos.push({
      chave: `estoque_minimo:${p.id}:MT`,
      tipo: "estoque_minimo",
      titulo: `${p.nome} abaixo do mínimo`,
      detalhe: `${s.quantidade} em estoque, mínimo de ${s.minimo}`,
      passo: PASSO_AVISO_CENTRAL.estoque_minimo,
      setor: SETOR_DO_TIPO.estoque_minimo,
      href: "/financeiro/estoque?abaixo=1",
      dispensavel: true,
    });
  }
  return avisos;
}

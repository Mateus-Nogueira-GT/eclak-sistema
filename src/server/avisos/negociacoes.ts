import "server-only";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { PASSO_AVISO_CENTRAL, perfisDoSetor, SETOR_DO_TIPO, type AvisoCentral } from "@/domain/avisos";
import { rotuloForma, type ResultadoVersao } from "@/domain/aprovacoes";
import { formatarReais } from "@/domain/dinheiro";
import type { FormaPagamento } from "@/domain/precificacao";
import { formatarCodigoViagem } from "@/domain/viagens";
import { exigirPerfil } from "@/server/auth";
import { db } from "@/server/db/client";
import { clientes, versoesPrecificacao, viagens } from "@/server/db/schema";
import { filtroNegociacoesAConferir } from "@/server/vendas/negociacao";
import { regrasDaVersao } from "@/server/queries/regras";
import { valoresAoClienteDaVersao } from "@/server/queries/viagens";

type VersaoLinha = typeof versoesPrecificacao.$inferSelect;

const precoAoCliente = async (ver: VersaoLinha) => (await valoresAoClienteDaVersao(ver, () => regrasDaVersao(ver.regrasVersaoId))).precoCliente;

/**
 * Avisos "Negociação a conferir" (etapa 4, spec §6.9): um por viagem, o da negociação mais recente ainda não conferida
 * (`filtroNegociacoesAConferir`), da aprovada há mais tempo para a mais nova. Só o setor Financeiro: o detalhe leva os totais
 * ao cliente (da versão aprovada anterior para esta), nunca margem. Dispensável (N8): dispensar não confere.
 */
export async function avisosDeNegociacoes(): Promise<AvisoCentral<"negociacao_a_conferir">[]> {
  await exigirPerfil(...perfisDoSetor("Financeiro"));
  const linhas = await db
    .select({ ver: versoesPrecificacao, seq: viagens.seq, codigoCliente: clientes.codigo })
    .from(versoesPrecificacao)
    .innerJoin(viagens, eq(viagens.id, versoesPrecificacao.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .where(and(filtroNegociacoesAConferir(), isNull(viagens.excluidoEm)))
    .orderBy(asc(versoesPrecificacao.viagemId), desc(versoesPrecificacao.numero));
  // A mais recente de cada viagem.
  const porViagem = new Map<string, (typeof linhas)[number]>();
  for (const l of linhas) if (!porViagem.has(l.ver.viagemId)) porViagem.set(l.ver.viagemId, l);
  const ultimas = [...porViagem.values()].sort(
    (a, b) => (a.ver.decididoEm?.getTime() ?? 0) - (b.ver.decididoEm?.getTime() ?? 0) || a.ver.numero - b.ver.numero || a.ver.id.localeCompare(b.ver.id),
  );
  if (ultimas.length === 0) return [];

  // A versão aprovada anterior (por número; a substituída por ajuste do Diretor fica `devolvida` e não conta).
  const aprovadas = await db
    .select()
    .from(versoesPrecificacao)
    .where(
      and(
        inArray(versoesPrecificacao.viagemId, ultimas.map((l) => l.ver.viagemId)),
        inArray(versoesPrecificacao.status, ["aprovada", "aprovada_com_ajuste"]),
      ),
    )
    .orderBy(desc(versoesPrecificacao.numero));

  const tipo = "negociacao_a_conferir";
  return Promise.all(
    ultimas.map(async ({ ver, seq, codigoCliente }) => {
      const anterior = aprovadas.find((a) => a.viagemId === ver.viagemId && a.numero < ver.numero) ?? null;
      const depois = await precoAoCliente(ver);
      const antes = anterior ? await precoAoCliente(anterior) : null;
      const quem = ver.aprovadaAutomaticamente ? "Aprovada sem o Diretor" : "Aprovada pelo Diretor";
      const quando = ver.vendaId ? "depois da venda" : "antes da venda";
      // Nova forma de pagamento (mesmo preço): diz o que mudou em vez de "de R$ X para R$ X" (revisão 14/12/2026).
      const soForma = (ver.resultado as ResultadoVersao | null)?.origem === "nova_forma" && anterior !== null;
      const total = soForma
        ? `só a forma de pagamento mudou: ${rotuloForma(anterior.forma as FormaPagamento)} → ${rotuloForma(ver.forma as FormaPagamento)}, total de ${formatarReais(depois)}`
        : antes === null
          ? `total de ${formatarReais(depois)}`
          : `total de ${formatarReais(antes)} para ${formatarReais(depois)}`;
      return {
        chave: `${tipo}:${ver.id}`,
        tipo,
        titulo: `Negociação a conferir: ${formatarCodigoViagem(codigoCliente, seq)} (V${ver.numero})`,
        detalhe: `${quem} · ${quando} · ${total}`,
        passo: PASSO_AVISO_CENTRAL[tipo],
        setor: SETOR_DO_TIPO[tipo],
        href: "/financeiro/negociacoes",
        dispensavel: true,
      };
    }),
  );
}

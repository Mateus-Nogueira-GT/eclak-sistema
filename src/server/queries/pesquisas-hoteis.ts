import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { fichaSchema, type Ficha } from "@/domain/conector";
import { PERFIS_GERAIS } from "@/domain/perfis";
import { ehUuid } from "@/server/acesso";
import { exigirPerfil } from "@/server/auth";
import { db } from "@/server/db/client";
import { pesquisasHoteis, usuarios, viagens } from "@/server/db/schema";
import { configConector } from "@/server/integracoes/config";

// Seção "Pesquisas de hotéis" da viagem (spec §6.5, Q20). Lê: PERFIS_GERAIS. Apaga: quem salvou e o Diretor.

// Na leitura os links são só texto: um link ruim é tirado na tela (que só abre `https:`), sem derrubar a ficha inteira.
const fichaDaTela = fichaSchema.extend({ links: z.array(z.string()) });

export type PesquisaNaViagem = {
  id: string;
  operadora: string;
  dataCotacao: string | null;
  resumo: string;
  fichas: Ficha[];
  criadaEm: Date;
  criadaPorNome: string | null;
};

export type PesquisasDaViagem = {
  /** O conector está ligado neste ambiente (a seção aparece mesmo sem pesquisa). */
  ligado: boolean;
  pesquisas: (PesquisaNaViagem & { podeApagar: boolean })[];
};

/** Da mais nova para a mais antiga; as apagadas não entram. Ficha que não passa no formato atual fica de fora. */
export async function pesquisasDaViagem(viagemId: string): Promise<PesquisasDaViagem> {
  const u = await exigirPerfil(...PERFIS_GERAIS);
  const ligado = configConector() !== null;
  if (typeof viagemId !== "string" || !ehUuid(viagemId)) return { ligado, pesquisas: [] };
  const [viagem] = await db
    .select({ id: viagens.id })
    .from(viagens)
    .where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm)));
  if (!viagem) return { ligado, pesquisas: [] };

  const linhas = await db
    .select({
      id: pesquisasHoteis.id,
      operadora: pesquisasHoteis.operadora,
      dataCotacao: pesquisasHoteis.dataCotacao,
      resumo: pesquisasHoteis.resumo,
      fichas: pesquisasHoteis.fichas,
      criadaEm: pesquisasHoteis.criadaEm,
      criadaPor: pesquisasHoteis.criadaPor,
      criadaPorNome: usuarios.nome,
    })
    .from(pesquisasHoteis)
    .leftJoin(usuarios, eq(usuarios.id, pesquisasHoteis.criadaPor))
    .where(and(eq(pesquisasHoteis.viagemId, viagemId), isNull(pesquisasHoteis.excluidaEm)))
    .orderBy(desc(pesquisasHoteis.criadaEm), desc(pesquisasHoteis.id));

  return {
    ligado,
    pesquisas: linhas.map(({ criadaPor, fichas, ...p }) => ({
      ...p,
      fichas: (Array.isArray(fichas) ? fichas : []).flatMap((f) => {
        const r = fichaDaTela.safeParse(f);
        return r.success ? [r.data] : [];
      }),
      podeApagar: criadaPor === u.id || u.perfil === "diretor",
    })),
  };
}

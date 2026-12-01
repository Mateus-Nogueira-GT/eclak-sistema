"use client";

import Link from "next/link";
import { Badge, Card, CardHeader, Td, Th } from "@/components/ui";
import { formatarReais } from "@/domain/dinheiro";
import type { StatusVersao } from "@/domain/viagens";
import type { VersaoFicha } from "@/server/queries/viagens";
import { dataHora, diaMes } from "../formatos";

const ROTULO: Record<StatusVersao, string> = {
  aguardando: "Aguardando aprovação",
  aprovada: "Aprovada",
  aprovada_com_ajuste: "Aprovada com ajuste",
  devolvida: "Devolvida",
};
const TOM: Record<StatusVersao, "ouro" | "agua" | "cinza"> = { aguardando: "ouro", aprovada: "agua", aprovada_com_ajuste: "agua", devolvida: "cinza" };
const aprovadaStatus = (s: StatusVersao) => s === "aprovada" || s === "aprovada_com_ajuste";

/**
 * Situação da conferência pelo financeiro (spec §6.9), só nas negociações aprovadas (as de depois da venda, só
 * depois de aplicadas), como o filtro de "Negociações a conferir". `null` nas demais versões.
 */
function Conferencia({ v }: { v: VersaoFicha }) {
  if (v.tipo !== "negociacao_cliente" || !aprovadaStatus(v.status) || (v.depoisDaVenda && v.aplicadaEm === null)) return null;
  if (!v.conferida) return <Badge tom="ouro">A conferir</Badge>;
  if (v.conferida.por === null) return <span className="block text-cinza">Anterior ao registro de conferência</span>;
  return <span className="block text-cinza">Conferida por {v.conferida.por} em {diaMes(v.conferida.em)}</span>;
}

/** Cartão "Versões" (spec §7.2). `viagemId` monta o link da comparação com a aprovada anterior. */
export function Versoes({ versoes, viagemId }: { versoes: VersaoFicha[]; viagemId: string }) {
  const preco = versoes.some((v) => v.preco !== undefined);
  // `versoes` vem da mais recente para a mais antiga: a anterior é a primeira aprovada de número menor.
  const anterior = (v: VersaoFicha) => versoes.find((a) => a.numero < v.numero && aprovadaStatus(a.status)) ?? null;
  return (
    <Card className="mb-5">
      <CardHeader eyebrow="Cada envio para aprovação gera uma versão" title="Versões" />
      {versoes.length === 0 ? (
        <p className="px-6 pb-5 pt-3 text-[14px] text-cinza">Nenhuma versão enviada ainda.</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full">
            <thead className="border-y border-linha">
              <tr>
                <Th className="pl-6">Versão</Th>
                <Th>Status</Th>
                {preco && <Th className="text-right">Preço</Th>}
                <Th>Enviada</Th>
                <Th>Decisão</Th>
                <Th>Comentário</Th>
              </tr>
            </thead>
            <tbody>
              {versoes.map((v) => {
                const ant = anterior(v);
                return (
                  <tr key={v.id} className="border-b border-linha/70 align-top last:border-0">
                    <Td className="pl-6">
                      <span className="num block font-semibold">V{v.numero}</span>
                      <span className="mt-1 block">
                        {v.tipo === "negociacao_cliente" ? <Badge tom="terracota">Negociação com o cliente</Badge> : <Badge tom="cinza">Revisão interna</Badge>}
                      </span>
                      {ant && (
                        <Link
                          href={`/viagens/${viagemId}/versoes/comparar?de=${ant.numero}&para=${v.numero}`}
                          className="mt-1 block whitespace-nowrap text-[12.5px] font-semibold text-verde underline decoration-verde/30 underline-offset-[3px] hover:decoration-verde"
                        >
                          Comparar com a anterior
                        </Link>
                      )}
                    </Td>
                    <Td className="text-[13px]">
                      <Badge tom={TOM[v.status]}>{ROTULO[v.status]}</Badge>
                      {v.aprovadaAutomaticamente && <span className="mt-1 block text-texto">Aprovada sem o Diretor</span>}
                      {v.depoisDaVenda && <span className="mt-1 block text-texto">Depois da venda</span>}
                      {v.aplicadaEm && <span className="mt-1 block text-cinza">Aplicada à venda em {diaMes(v.aplicadaEm)}</span>}
                      <span className="mt-1 block"><Conferencia v={v} /></span>
                    </Td>
                    {preco && <Td className="num text-right">{v.preco !== undefined ? formatarReais(v.preco) : ""}</Td>}
                    <Td className="text-[13px]">
                      <span className="num block">{dataHora(v.enviadoEm)}</span>
                      <span className="block text-cinza">{v.enviadoPor}</span>
                      {v.motivo && <span className="mt-1 block text-texto">Motivo: {v.motivo}</span>}
                      {v.alteracao && <span className="mt-1 block text-texto">{v.alteracao}</span>}
                    </Td>
                    <Td className="text-[13px]">
                      {v.decididoEm ? (
                        <>
                          <span className="num block">{dataHora(v.decididoEm)}</span>
                          <span className="block text-cinza">{v.decididoPor ?? (v.aprovadaAutomaticamente ? "Aprovada sem o Diretor" : "")}</span>
                        </>
                      ) : (
                        <span className="text-cinza">Pendente</span>
                      )}
                    </Td>
                    <Td className="whitespace-pre-line text-[13px]">{v.comentario ?? ""}</Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

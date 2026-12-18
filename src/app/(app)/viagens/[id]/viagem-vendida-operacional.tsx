"use client";

import { useState, type ReactNode } from "react";
import { Card, CardHeader, Tabs, Badge } from "@/components/ui";
import { formatarReais } from "@/domain/dinheiro";
import type { VendaOperacional } from "@/server/queries/vendas";
import type { FichaPrecificacao } from "@/server/queries/viagens";
import { SituacaoConferencia } from "../../propostas/situacao-conferencia";
import { dataBr, dataCurta } from "../formatos";
import { Vendas } from "./vendas";
import { Versoes } from "./versoes";

/**
 * `negociacao`: o bloco "Negociação" montado pela página (sem dado financeiro), logo abaixo do bilhete. `reservas`: a
 * seção "Reservas na operadora", fora das abas (o aviso da central leva direto a ela). `pesquisas`: a seção "Pesquisas de hotéis", logo abaixo.
 */
export function ViagemVendidaOperacional({ v, ficha, caixa, negociacao, reservas, pesquisas }: { v: VendaOperacional; ficha: FichaPrecificacao; caixa: ReactNode; negociacao?: ReactNode; reservas?: ReactNode; pesquisas?: ReactNode }) {
  const [aba, setAba] = useState<"venda" | "precificacao">("venda");
  const { venda } = v;
  return (
    <>
      {/* O cabeçalho e as abas da viagem vendida ficam na trilha acima (Viagem, Roteiro, Tarefas, Dailies); aqui, só a situação. */}
      <p className="mb-4 flex items-center gap-2 text-[14px] text-cinza">Situação da venda: <Badge tom={"agua"}>{v.rotuloStatus}</Badge></p>
      {negociacao}
      <div className="mb-4"><Tabs value={aba} onChange={setAba} options={[{ value: "venda", label: "Venda" }, { value: "precificacao", label: "Precificação" }]} /></div>
      {aba === "precificacao" ? (
        <>
          <Versoes versoes={ficha.versoes} viagemId={ficha.id} />
          <Vendas ficha={ficha} fornecedores={[]} limiteDiaria={null} editavel={false} />
        </>
      ) : (
        <>
          <Card className="mb-6">
            <CardHeader title="Venda" right={<SituacaoConferencia conferidaEm={venda.conferidaEm} />} />
            <dl className="grid gap-4 px-6 py-5 sm:grid-cols-2">
              {[
                ["Data do aceite", dataBr(venda.aceiteEm)],
                ["Registrada por", `${venda.registradaPor} em ${dataCurta(venda.registradaEm)}`],
                ["Forma acordada", venda.forma],
                ["Preço da proposta", formatarReais(venda.precoProposta)],
                ["Comprovante", venda.comprovante],
                ["Observação para o financeiro", venda.observacao],
              ].map(([rotulo, valor]) => <div key={rotulo}><dt className="text-[13px] text-cinza">{rotulo}</dt><dd className="whitespace-pre-wrap break-words">{valor ?? "Não informado"}</dd></div>)}
            </dl>
          </Card>
          {caixa}
        </>
      )}
      {reservas}
      {pesquisas}
    </>
  );
}

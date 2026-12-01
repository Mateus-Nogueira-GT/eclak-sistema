"use client";

import { Campo, inputCls } from "@/components/ui";
import { formatarReais } from "@/domain/dinheiro";
import { dataBr } from "../formatos";

export type ParcelaVencimento = {
  id: string;
  numero: number;
  totalParcelas: number;
  valor: bigint;
  rotuloMeio: string;
  status: "a_receber" | "recebida" | "cancelada";
  vencimento: string;
  recebidaEm?: string | null;
};

/**
 * Vencimentos das parcelas na conferência (etapa 2, "Venda a completar"; etapa 4, conferência da negociação): uma
 * linha por parcela, com a data editável só nas em aberto, a partir do aceite. `datas`: id → vencimento digitado.
 */
export function VencimentosDasParcelas({
  parcelas,
  aceiteEm,
  datas,
  aoMudar,
  marcaErro,
}: {
  parcelas: ParcelaVencimento[];
  aceiteEm: string;
  datas: Record<string, string>;
  aoMudar: (datas: Record<string, string>) => void;
  /** Classe do campo com erro (`marca(acao, "parcelas")`). */
  marcaErro: string;
}) {
  return (
    <>
      {parcelas.map((p) => (
        <div key={p.id} className={`grid gap-2 border-b border-linha pb-3 sm:grid-cols-2 sm:items-center ${p.status === "a_receber" ? "" : "text-cinza"}`}>
          <p>Parcela {p.numero}/{p.totalParcelas} · {formatarReais(p.valor)} · {p.rotuloMeio}</p>
          {p.status === "a_receber" ? (
            <Campo label={`Vencimento da parcela ${p.numero}`}>
              <input className={`${inputCls} ${marcaErro}`} type="date" required min={aceiteEm} value={datas[p.id] ?? p.vencimento}
                onChange={(e) => aoMudar({ ...datas, [p.id]: e.target.value })} />
            </Campo>
          ) : p.status === "recebida" ? (
            <p>Recebida em {dataBr(p.recebidaEm ?? p.vencimento)}: o vencimento na fatura passa a ser essa data</p>
          ) : <p>{dataBr(p.vencimento)} · Cancelada</p>}
        </div>
      ))}
    </>
  );
}

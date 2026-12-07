import Link from "next/link";
import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { cx } from "./ui";

export type EtapaViagem = "precificacao" | "aprovacao";

const ETAPAS: { id: string; nome: string }[] = [
  { id: "cotacao", nome: "Cotação" },
  { id: "precificacao", nome: "Precificação" },
  { id: "aprovacao", nome: "Aprovação" },
  { id: "compras", nome: "Compras" },
  { id: "roteiro", nome: "Roteiro" },
  { id: "tarefas", nome: "Tarefas" },
  { id: "dailies", nome: "Dailies" },
];

export type PassageiroBilhete = { nome: string; removido?: boolean };

/**
 * Cabeçalho de viagem, no formato de um bilhete: o código no canhoto azul, os dados da viagem ao lado e, embaixo,
 * em que etapa a viagem está. Precificação (e Cotação, antes da venda) leva à própria página da viagem; Roteiro, Tarefas e Dailies
 * viram links quando a viagem está vendida (antes, desabilitados com a dica "Disponível depois da venda"); Compras
 * ainda não existe ("Em breve").
 */
export function Bilhete({
  codigo,
  cliente,
  destino,
  periodo,
  noites,
  passageiros,
  consultor,
  etapa,
  href,
  vendida = false,
  aoIrParaCotacao,
  right,
}: {
  codigo: string;
  cliente: string;
  destino: string;
  periodo: string;
  noites: number;
  passageiros: PassageiroBilhete[];
  consultor: string;
  etapa: EtapaViagem;
  /** Rota da página da viagem (Cotação e Precificação viram link; com a viagem vendida, Roteiro, Tarefas e Dailies também). */
  href?: string;
  /** Viagem vendida: libera os links de Roteiro, Tarefas e Dailies. */
  vendida?: boolean;
  /** Antes da venda, o clique em Cotação chama esta função (a página abre a aba da cotação e rola até ela). */
  aoIrParaCotacao?: () => void;
  right?: ReactNode;
}) {
  const iAtual = ETAPAS.findIndex((e) => e.id === etapa);
  const n = passageiros.length;
  return (
    <div className="mb-6">
      <div className="flex flex-col overflow-hidden rounded-[6px] border border-linha sm:flex-row">
        <div className="flex shrink-0 items-center justify-between gap-3 border-dashed border-white/60 bg-verde px-5 py-3 text-white sm:w-[176px] sm:flex-col sm:items-start sm:border-r sm:py-4">
          <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-white/75">Código</span>
          <span className="titulo num whitespace-nowrap text-[24px] leading-none">{codigo}</span>
        </div>
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-8 gap-y-4 bg-white px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <h1 className="titulo text-[25px] leading-[1.1] text-texto sm:text-[30px]">{cliente}</h1>
            <dl className="mt-2.5 grid grid-cols-2 gap-x-6 gap-y-2 text-[14px] sm:flex sm:flex-wrap sm:gap-x-8">
              {[
                ["Destino", destino],
                ["Período", periodo],
                ["Noites", String(noites)],
                ["Passageiros", `${String(n).padStart(2, "0")} ${n === 1 ? "pessoa" : "pessoas"}`],
                ["Consultor", consultor],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt className="text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">{k}</dt>
                  <dd className="num font-semibold text-texto">{v}</dd>
                </div>
              ))}
            </dl>
            {n > 0 && (
              <p className="mt-2 text-[13px] text-cinza">
                {passageiros.map((p, i) => (
                  <span key={i}>
                    {i > 0 && ", "}
                    {p.nome}
                    {p.removido && <span className="ml-1 rounded-[3px] bg-ouro/25 px-1.5 py-0.5 text-[11.5px] font-semibold text-texto">Removido do cadastro</span>}
                  </span>
                ))}
              </p>
            )}
          </div>
          {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
        </div>
      </div>

      <nav aria-label="Etapas da viagem" className="mt-3 flex items-center gap-1 overflow-x-auto text-[13.5px]">
        {ETAPAS.map((e, i) => {
          const on = e.id === etapa;
          const operacao = e.id === "roteiro" || e.id === "tarefas" || e.id === "dailies";
          const feita = i < iAtual && (e.id === "precificacao" || e.id === "aprovacao");
          const destino = !href
            ? undefined
            : e.id === "precificacao" || (e.id === "cotacao" && !vendida)
              ? href
              : operacao && vendida
                ? `${href}/${e.id}`
                : undefined;
          const ativa = e.id === "cotacao" || e.id === "precificacao" || e.id === "aprovacao" || (operacao && vendida);
          const dica = e.id === "compras" ? "Em breve" : operacao && !vendida ? "Disponível depois da venda" : undefined;
          const cls = cx(
            "flex items-center gap-1.5 whitespace-nowrap rounded-[5px] px-2.5 py-1.5",
            on ? "bg-verde font-bold text-white" : feita ? "font-semibold text-verde" : ativa ? "font-medium text-texto" : "font-medium text-cinza",
            !ativa && "cursor-not-allowed opacity-60",
          );
          const dentro = (
            <>
              {feita && <Check size={14} strokeWidth={2.6} />}
              {e.nome}
            </>
          );
          return (
            <span key={e.id} className="flex items-center gap-1">
              {e.id === "cotacao" && !vendida && aoIrParaCotacao ? (
                <button type="button" onClick={aoIrParaCotacao} className={cx(cls, !on && "hover:bg-fundo")}>{dentro}</button>
              ) : destino ? (
                <Link href={destino} className={cx(cls, !on && "hover:bg-fundo")} aria-current={on ? "step" : undefined}>{dentro}</Link>
              ) : (
                <span className={cls} aria-disabled={!ativa || undefined} title={dica}>
                  {dentro}
                  {dica && <span className="sr-only">: {dica.toLowerCase()}</span>}
                </span>
              )}
              {i < ETAPAS.length - 1 && <span className="h-px w-5 bg-[#C9CDD1]" />}
            </span>
          );
        })}
      </nav>
    </div>
  );
}

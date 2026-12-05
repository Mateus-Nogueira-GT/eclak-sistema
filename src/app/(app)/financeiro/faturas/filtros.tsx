"use client";

import { FiltroData } from "@/components/filtro-data";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Search } from "lucide-react";
import { Campo, Card, Select, cx, inputCls } from "@/components/ui";
import type { FiltroFaturas, SituacaoFiltroFatura } from "@/domain/faturas";
import { urlDoArquivo } from "./url";

const ROTULO_SITUACAO: Record<SituacaoFiltroFatura, string> = {
  emitidas: "Emitidas",
  desatualizadas: "Desatualizadas",
  canceladas: "Canceladas",
  todas: "Todas",
};

/**
 * Barra de filtros do arquivo. Cada mudança grava a URL (com `aba=arquivo`) e volta à página 1; a fatura aberta
 * passa a ser a primeira do novo resultado.
 */
export function FiltrosDoArquivo({ filtro: f }: { filtro: FiltroFaturas }) {
  const router = useRouter();
  const [busca, setBusca] = useState(f.busca ?? "");
  // A busca da URL mudou (Limpar filtros, link de outra tela, voltar): o campo acompanha, sem remontar (mantém o foco).
  const [buscaDaUrl, setBuscaDaUrl] = useState(f.busca);
  if (buscaDaUrl !== f.busca) {
    setBuscaDaUrl(f.busca);
    setBusca(f.busca ?? "");
  }
  // A busca digitada (ainda não enviada) vai junto com qualquer outra mudança, para não se perder.
  const ir = (mudar: Parameters<typeof urlDoArquivo>[1]) =>
    router.push(urlDoArquivo(f, { pagina: 1, id: undefined, busca: busca.trim() || undefined, ...mudar }));
  const buscar = () => {
    const t = busca.trim();
    if (t !== (f.busca ?? "")) ir({ busca: t || undefined });
  };
  const algumFiltro = Boolean(f.busca || f.de || f.ate || f.situacao !== "emitidas");

  return (
    <Card className="mb-5 p-4">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          buscar();
        }}
      >
        <Campo label="Buscar" className="min-w-0 flex-[1_1_240px]">
          <span className="relative block">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-cinza" />
            <input
              type="search"
              value={busca}
              maxLength={100}
              onChange={(e) => setBusca(e.target.value)}
              onBlur={buscar}
              placeholder="Número, cliente ou código da viagem"
              className={cx(inputCls, "pl-9")}
            />
          </span>
        </Campo>
        <Campo label="Período de" className="w-[calc(50%-6px)] sm:w-[150px]">
          <FiltroData className={cx(inputCls, "num")} valor={f.de ?? ""} max={f.ate} permitirVazio onAplicar={(de) => ir({ de: de || undefined })} />
        </Campo>
        <Campo label="até" className="w-[calc(50%-6px)] sm:w-[150px]">
          <FiltroData className={cx(inputCls, "num")} valor={f.ate ?? ""} min={f.de} permitirVazio onAplicar={(ate) => ir({ ate: ate || undefined })} />
        </Campo>
        <Campo label="Situação" className="w-full sm:w-[170px]">
          <Select value={f.situacao} onChange={(v) => ir({ situacao: v })} className="w-full">
            {(Object.keys(ROTULO_SITUACAO) as SituacaoFiltroFatura[]).map((s) => (
              <option key={s} value={s}>{ROTULO_SITUACAO[s]}</option>
            ))}
          </Select>
        </Campo>
        {algumFiltro && (
          <button
            type="button"
            className="cursor-pointer py-2 text-[13px] font-semibold text-verde hover:underline"
            onMouseDown={(e) => e.preventDefault() /* sem blur da busca: limpar não dispara uma busca antes */}
            onClick={() => router.push(urlDoArquivo({ situacao: "emitidas", pagina: 1 }))}
          >
            Limpar filtros
          </button>
        )}
      </form>
    </Card>
  );
}

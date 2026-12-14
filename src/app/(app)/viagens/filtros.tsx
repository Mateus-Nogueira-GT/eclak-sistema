"use client";

import { FiltroData } from "@/components/filtro-data";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { Botao, Select } from "@/components/ui";
import { ROTULOS_STATUS_ORCAMENTO, STATUS_ORCAMENTO } from "@/domain/viagens";

type Valores = { busca: string; status: string; consultor: string; de: string; ate: string; encerradas: boolean };

const campoData = "rounded-[5px] border border-[#C9CDD1] bg-white px-3 py-2 text-[14px] text-texto outline-none focus:border-verde";

export function Filtros({ inicial, consultores }: { inicial: Valores; consultores: { id: string; nome: string }[] }) {
  const router = useRouter();
  const [v, setV] = useState<Valores>(inicial);

  function aplicar(novo: Valores, substituir = false) {
    setV(novo);
    const q = new URLSearchParams();
    if (novo.busca.trim()) q.set("busca", novo.busca.trim());
    if (novo.status) q.set("status", novo.status);
    if (novo.consultor) q.set("consultor", novo.consultor);
    if (novo.de) q.set("de", novo.de);
    if (novo.ate) q.set("ate", novo.ate);
    if (novo.encerradas) q.set("encerradas", "1");
    const t = q.toString();
    const url = t ? `/viagens?${t}` : "/viagens";
    if (substituir) router.replace(url, { scroll: false });
    else router.push(url);
  }

  // A busca filtra enquanto se digita, depois de uma pausa curta (revisão 14/12/2026; antes, só com Enter).
  useEffect(() => {
    if (v.busca.trim() === inicial.busca.trim()) return;
    const t = setTimeout(() => aplicar(v, true), 450);
    return () => clearTimeout(t);
    // Só a busca dispara; os outros filtros já aplicam na hora.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [v.busca]);

  const algum = !!(v.busca || v.status || v.consultor || v.de || v.ate || v.encerradas);

  return (
    <form
      className="flex flex-wrap items-center gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        aplicar(v);
      }}
    >
      <label className="flex w-full items-center gap-2 rounded-[5px] border border-[#C9CDD1] bg-white px-3 py-2 focus-within:border-verde sm:w-auto">
        <Search size={16} className="text-cinza" />
        <input
          aria-label="Código ou cliente"
          placeholder="Código, cliente, destino ou passageiro"
          className="w-full min-w-0 text-[14px] outline-none sm:w-[240px]"
          value={v.busca}
          onChange={(e) => setV({ ...v, busca: e.target.value })}
          onBlur={() => {
            if (v.busca.trim() !== inicial.busca.trim()) aplicar(v);
          }}
        />
      </label>
      <Select value={v.status} onChange={(x) => aplicar({ ...v, status: x })} className="max-w-full">
        <option value="">Todos os status</option>
        {STATUS_ORCAMENTO.map((x) => <option key={x} value={x}>{ROTULOS_STATUS_ORCAMENTO[x]}</option>)}
      </Select>
      <Select value={v.consultor} onChange={(x) => aplicar({ ...v, consultor: x })} className="max-w-full">
        <option value="">Todos os consultores</option>
        {consultores.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
      </Select>
      {/* De e Até num grupo só: ao quebrar a linha, os dois descem juntos. */}
      <fieldset className="flex flex-wrap items-center gap-2 text-[13px] text-cinza sm:flex-nowrap">
        <legend className="sr-only">Período</legend>
        <span aria-hidden className="font-semibold text-texto">Período</span>
        <label className="flex items-center gap-2">
          De
          <FiltroData aria-label="Viagens de" className={campoData} valor={v.de} permitirVazio onAplicar={(de) => aplicar({ ...v, de })} />
        </label>
        <label className="flex items-center gap-2">
          Até
          <FiltroData aria-label="Viagens até" className={campoData} valor={v.ate} permitirVazio onAplicar={(ate) => aplicar({ ...v, ate })} />
        </label>
      </fieldset>
      <label className="flex cursor-pointer items-center gap-2 text-[14px] text-texto">
        <input type="checkbox" className="h-4 w-4 accent-verde" checked={v.encerradas} onChange={(e) => aplicar({ ...v, encerradas: e.target.checked })} />
        Incluir concluídas
      </label>
      {algum && (
        <Botao type="button" variante="secundario" onClick={() => aplicar({ busca: "", status: "", consultor: "", de: "", ate: "", encerradas: false })}>
          Limpar filtros
        </Botao>
      )}
    </form>
  );
}

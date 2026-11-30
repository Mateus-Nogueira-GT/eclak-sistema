"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Search } from "lucide-react";
import { Botao, Select } from "@/components/ui";
import { ROTULOS_STATUS_ORCAMENTO, STATUS_ORCAMENTO } from "@/domain/viagens";

type Valores = { busca: string; status: string; consultor: string; de: string; ate: string; encerradas: boolean };

const campoData = "rounded-[5px] border border-[#C9CDD1] bg-white px-3 py-2 text-[14px] text-texto outline-none focus:border-verde";

/** Vazia ou com o ano já completo: o input de data do Chrome emite "0002-…", "0202-…" enquanto se digita o ano. */
function dataPronta(x: string): boolean {
  return x === "" || (/^\d{4}-\d{2}-\d{2}$/.test(x) && Number(x.slice(0, 4)) >= 1900);
}

export function Filtros({ inicial, consultores }: { inicial: Valores; consultores: { id: string; nome: string }[] }) {
  const router = useRouter();
  const [v, setV] = useState<Valores>(inicial);

  function aplicar(novo: Valores) {
    setV(novo);
    const q = new URLSearchParams();
    if (novo.busca.trim()) q.set("busca", novo.busca.trim());
    if (novo.status) q.set("status", novo.status);
    if (novo.consultor) q.set("consultor", novo.consultor);
    if (novo.de) q.set("de", novo.de);
    if (novo.ate) q.set("ate", novo.ate);
    if (novo.encerradas) q.set("encerradas", "1");
    const t = q.toString();
    router.push(t ? `/viagens?${t}` : "/viagens");
  }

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
      <label className="flex items-center gap-2 text-[13px] text-cinza">
        De
        <input type="date" aria-label="Viagens de" className={campoData} value={v.de}
          onChange={(e) => {
            const novo = { ...v, de: e.target.value };
            if (dataPronta(novo.de)) aplicar(novo);
            else setV(novo);
          }}
        />
      </label>
      <label className="flex items-center gap-2 text-[13px] text-cinza">
        Até
        <input type="date" aria-label="Viagens até" className={campoData} value={v.ate}
          onChange={(e) => {
            const novo = { ...v, ate: e.target.value };
            if (dataPronta(novo.ate)) aplicar(novo);
            else setV(novo);
          }}
        />
      </label>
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

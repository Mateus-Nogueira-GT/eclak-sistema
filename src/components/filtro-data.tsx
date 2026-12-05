"use client";

import { useState, type InputHTMLAttributes } from "react";
import { dataParaAplicar } from "@/domain/filtro-data";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "defaultValue" | "onChange" | "onBlur" | "onKeyDown"> & {
  /** Data do filtro em vigor ("AAAA-MM-DD" ou ""). */
  valor: string;
  /** Chamado com a data nova ("" = sem filtro, só com `permitirVazio`) quando o campo é confirmado. */
  onAplicar: (data: string) => void;
  permitirVazio?: boolean;
};

/**
 * Data de filtro de lista. O Chrome emite uma data completa a cada segmento digitado ("3" no dia de 31/12 já vira
 * 03/12): aplicar no `onChange` navegava no meio da digitação. Aqui o texto fica local e o filtro só muda ao sair do
 * campo ou com Enter; data incompleta ou inválida volta ao valor em vigor.
 */
export function FiltroData({ valor, onAplicar, permitirVazio = false, ...props }: Props) {
  const [texto, setTexto] = useState(valor);
  const [anterior, setAnterior] = useState(valor);
  /** Última data enviada: Enter e depois o blur (com a navegação ainda em curso) não aplicam duas vezes. */
  const [aplicada, setAplicada] = useState<string | null>(null);
  // O filtro mudou (navegação, atalho de período): o campo mostra o novo valor.
  if (valor !== anterior) {
    setAnterior(valor);
    setTexto(valor);
    setAplicada(null);
  }

  function confirmar() {
    const nova = dataParaAplicar(texto, valor, permitirVazio);
    if (nova === null) {
      setTexto(valor);
      return;
    }
    if (nova === aplicada) return;
    setAplicada(nova);
    onAplicar(nova);
  }

  return (
    <input
      {...props}
      type="date"
      value={texto}
      onChange={(e) => setTexto(e.target.value)}
      onBlur={confirmar}
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        // Enter aplica só esta data (não envia o formulário do filtro com o valor antigo).
        e.preventDefault();
        confirmar();
      }}
    />
  );
}

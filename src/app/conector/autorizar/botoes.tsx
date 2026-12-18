"use client";

import { useActionState } from "react";
import { autorizarConector, recusarConector, type EstadoConsentimento } from "./actions";

const base = "w-full cursor-pointer rounded-[5px] py-3.5 text-[15px] font-bold disabled:opacity-60";

export function BotoesConsentimento({ params }: { params: string }) {
  const [e1, autorizar, autorizando] = useActionState<EstadoConsentimento>(() => autorizarConector(params), null);
  const [e2, recusar, recusando] = useActionState<EstadoConsentimento>(() => recusarConector(params), null);
  const erro = e1?.erro ?? e2?.erro;
  const ocupado = autorizando || recusando;

  return (
    <div>
      {erro && (
        <p role="alert" className="mb-4 text-[14px] font-bold text-texto">{erro}</p>
      )}
      <div className="flex flex-col gap-3 sm:flex-row-reverse">
        <form action={autorizar} className="sm:flex-1">
          <button type="submit" disabled={ocupado} className={base + " bg-terracota-forte text-white hover:brightness-95"}>
            {autorizando ? "Autorizando..." : "Autorizar"}
          </button>
        </form>
        <form action={recusar} className="sm:flex-1">
          <button type="submit" disabled={ocupado} className={base + " border border-linha bg-white text-texto hover:border-verde"}>
            {recusando ? "Recusando..." : "Recusar"}
          </button>
        </form>
      </div>
    </div>
  );
}

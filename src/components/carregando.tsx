/**
 * Estado de carregamento das telas (revisão 14/12/2026): sem ele, telas que levam alguns segundos pareciam não ter
 * respondido ao clique e a pessoa clicava de novo. Usado pelos `loading.tsx` das rotas.
 */
export function Carregando({ texto = "Carregando…" }: { texto?: string }) {
  return (
    <div role="status" aria-live="polite" className="mx-auto flex max-w-[1240px] items-center gap-3 py-16 text-[15px] text-cinza">
      <span className="h-5 w-5 animate-spin rounded-full border-2 border-linha border-t-verde motion-reduce:animate-none" aria-hidden />
      {texto}
    </div>
  );
}

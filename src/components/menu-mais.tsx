"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { ItemMenu } from "@/domain/menu";
import { cx } from "./ui";

// Botão "Mais" do submenu (spec 2026-12-07-ajustes-layout-auditoria §4.1): abre embaixo, alinhado à direita; fecha com
// Esc (foco volta ao botão), clique fora e ao navegar. No celular a faixa rola de lado (e cortaria um menu
// `absolute`), então ali ele abre fixo logo abaixo do cabeçalho (64 + 46 px).
export function MenuMais({ itens, ativo, atual }: { itens: ItemMenu[]; ativo: boolean; atual: (href: string) => boolean }) {
  const [aberto, setAberto] = useState(false);
  const path = usePathname();
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const id = useId();

  const [pathAnterior, setPathAnterior] = useState(path);
  if (path !== pathAnterior) {
    setPathAnterior(path);
    setAberto(false);
  }

  useEffect(() => {
    if (!aberto) return;
    function fora(e: PointerEvent) {
      if (!caixa.current?.contains(e.target as Node)) setAberto(false);
    }
    function tecla(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setAberto(false);
      botao.current?.focus();
    }
    // Foco saiu do botão e do menu (Tab depois do último item): fecha.
    function saiu(e: FocusEvent) {
      if (e.relatedTarget && !caixa.current?.contains(e.relatedTarget as Node)) setAberto(false);
    }
    // Esc no documento (em captura): no Safari e no Firefox do Mac o clique não dá foco ao botão. O stopPropagation
    // impede que o Esc feche também o painel do chat.
    // Ao abrir, o foco vai para o item atual (ou o primeiro), como num menu.
    const itens = () => Array.from(caixa.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    (itens().find((x) => x.getAttribute("aria-current") === "page") ?? itens()[0])?.focus();
    // Setas, Home e End andam entre os itens.
    function setas(e: KeyboardEvent) {
      const lista = itens();
      const i = lista.indexOf(document.activeElement as HTMLElement);
      const alvo =
        e.key === "ArrowDown" ? lista[(i + 1) % lista.length]
        : e.key === "ArrowUp" ? lista[(i - 1 + lista.length) % lista.length]
        : e.key === "Home" ? lista[0]
        : e.key === "End" ? lista[lista.length - 1]
        : null;
      if (!alvo) return;
      e.preventDefault();
      alvo.focus();
    }
    document.addEventListener("pointerdown", fora);
    document.addEventListener("keydown", tecla, true);
    caixa.current?.addEventListener("keydown", setas);
    const el = caixa.current;
    el?.addEventListener("focusout", saiu);
    return () => {
      document.removeEventListener("pointerdown", fora);
      document.removeEventListener("keydown", tecla, true);
      el?.removeEventListener("focusout", saiu);
      el?.removeEventListener("keydown", setas);
    };
  }, [aberto]);

  return (
    <div ref={caixa} className="relative flex items-stretch">
      <button
        ref={botao}
        type="button"
        aria-haspopup="menu"
        aria-expanded={aberto}
        aria-controls={aberto ? id : undefined}
        onClick={() => setAberto((a) => !a)}
        className={cx(
          "flex cursor-pointer items-center gap-1 whitespace-nowrap border-b-2 text-[14px] transition-colors",
          ativo ? "border-verde font-bold text-verde" : "border-transparent font-medium text-cinza hover:text-texto",
        )}
      >
        Mais <ChevronDown size={14} aria-hidden />
      </button>
      {aberto && (
        <div
          id={id}
          role="menu"
          className="z-40 min-w-[220px] max-md:fixed max-md:inset-x-4 max-md:top-[118px] md:absolute md:right-0 md:top-full md:mt-1 rounded-[6px] border border-linha bg-white py-1 shadow-[0_8px_24px_rgba(51,49,50,0.16)]"
        >
          {itens.map((m) => {
            const on = atual(m.href);
            return (
              <Link
                key={m.href}
                href={m.href}
                role="menuitem"
                aria-current={on ? "page" : undefined}
                onClick={() => setAberto(false)}
                className={cx("block px-4 py-2 text-[14px] hover:bg-fundo", on ? "font-bold text-verde" : "text-texto")}
              >
                {m.label}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

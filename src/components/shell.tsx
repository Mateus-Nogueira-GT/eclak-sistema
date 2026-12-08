"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { LogOut, MessagesSquare } from "lucide-react";
import { chatRecolhido } from "@/domain/chat-botao";
import { dividirMenu, type ItemMenu } from "@/domain/menu";
import { podeAcessar, ROTAS_POR_PERFIL, type Perfil } from "@/domain/perfis";
import { sair } from "@/app/(app)/actions";
import { ChatIA } from "./chat-ia";
import { ContadorAvisos } from "./contador-avisos";
import { MenuMais } from "./menu-mais";
import { cx } from "./ui";

const areas: { titulo: string; itens: ItemMenu[] }[] = [
  {
    titulo: "Comercial",
    itens: [
      { href: "/viagens", label: "Viagens" },
      { href: "/clientes", label: "Clientes" },
      { href: "/propostas", label: "Propostas" },
    ],
  },
  {
    titulo: "Operação",
    itens: [
      { href: "/tarefas", label: "Tarefas" },
      { href: "/roteiros", label: "Roteiros" },
      { href: "/dailies", label: "Dailies" },
      { href: "/fornecedores", label: "Fornecedores" },
    ],
  },
  {
    titulo: "Gestão",
    itens: [
      { href: "/visao-geral", label: "Visão geral" },
      { href: "/aprovacoes", label: "Aprovações" },
    ],
  },
  {
    titulo: "Financeiro",
    itens: [
      // À vista: os 6 primeiros. O resto vai para o "Mais" (lista a conferir com a Valeska).
      { href: "/financeiro/lancamentos", label: "Lançamentos" },
      { href: "/financeiro/caixa", label: "Fluxo de caixa" },
      { href: "/financeiro/faturas", label: "Faturas" },
      { href: "/financeiro/notas-fiscais", label: "Notas fiscais" },
      { href: "/financeiro/conciliacao", label: "Conciliação" },
      { href: "/financeiro/relatorios", label: "Relatórios" },
      { href: "/financeiro/negociacoes", label: "Negociações", secundario: true },
      { href: "/financeiro/reembolsos", label: "Reembolsos", secundario: true },
      { href: "/financeiro/estoque", label: "Estoque", secundario: true },
      { href: "/financeiro/cartoes", label: "Cartões corporativos", secundario: true },
      { href: "/financeiro/contas-bancarias", label: "Contas bancárias", secundario: true },
      { href: "/financeiro/categorias", label: "Categorias", secundario: true },
    ],
  },
  {
    titulo: "Administração",
    itens: [
      { href: "/admin/usuarios", label: "Usuários e acessos" },
      { href: "/admin/parametros", label: "Parâmetros" },
      { href: "/admin/integracoes", label: "Integrações" },
    ],
  },
];

function ativo(path: string, href: string) {
  return path === href || path.startsWith(href + "/");
}

export function Shell({
  perfil,
  nome,
  perfilNome,
  iaLigada,
  driveLigado = false,
  children,
}: {
  perfil: Perfil;
  nome: string;
  perfilNome: string;
  /** IA configurada no servidor: só então o botão do chat aparece. */
  iaLigada: boolean;
  driveLigado?: boolean;
  children: ReactNode;
}) {
  const path = usePathname();
  const [chatAberto, setChatAberto] = useState(false);
  // Botão do chat: recolhe para o ícone ao rolar (só a passagem pelo limite muda o estado, não cada pixel).
  const [rolado, setRolado] = useState(false);
  const [chatSobMouse, setChatSobMouse] = useState(false);
  const [chatComFoco, setChatComFoco] = useState(false);
  useEffect(() => {
    function aoRolar() {
      setRolado(chatRecolhido(window.scrollY, false));
    }
    aoRolar();
    window.addEventListener("scroll", aoRolar, { passive: true });
    return () => {
      window.removeEventListener("scroll", aoRolar);
    };
  }, []);
  const recolhido = rolado && !chatSobMouse && !chatComFoco;
  const visiveis = areas
    .map((a) => ({ ...a, itens: a.itens.filter((i) => podeAcessar(perfil, i.href)) }))
    .filter((a) => a.itens.length);
  const casada = visiveis.find((a) => a.itens.some((i) => ativo(path, i.href)));
  // Fora das áreas (por exemplo, /avisos): sem barra de baixo, para não sugerir o submenu de outra área.
  const atual = casada;
  const sub = atual ? dividirMenu(atual.itens, (h) => ativo(path, h)) : null;

  return (
    <div className="flex min-h-screen flex-col bg-white">
      <header className="sticky top-0 z-30 print:hidden">
        <div className="border-b border-linha bg-white">
          <div className="mx-auto flex h-[64px] max-w-[1440px] items-center gap-4 px-4 md:gap-8 md:px-8">
            <Link href={ROTAS_POR_PERFIL[perfil][0]} className="shrink-0" aria-label="ECLAK Viagens, início">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo-eclak.png" alt="ECLAK Viagens" className="h-[34px] w-auto" />
            </Link>
            <nav className="flex h-full min-w-0 items-stretch gap-1 overflow-x-auto" aria-label="Áreas">
              {visiveis.map((a) => {
                const on = a === casada;
                return (
                  <Link key={a.titulo} href={a.itens[0].href} className={cx("relative flex items-center px-3 text-[14.5px] transition-colors", on ? "font-bold text-verde" : "font-medium text-cinza hover:text-verde")}>
                    {a.titulo}
                    {on && <span className="absolute inset-x-3 bottom-0 h-[3px] bg-verde" />}
                  </Link>
                );
              })}
            </nav>
            <div className="ml-auto flex items-center gap-3">
              <ContadorAvisos />
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-verde text-[13px] font-bold text-white">{nome[0]}</span>
              <span className="hidden text-left leading-tight md:block">
                <span className="block text-[13.5px] font-bold text-texto">{nome}</span>
                <span className="block text-[11.5px] text-cinza">{perfilNome}</span>
              </span>
              <form action={sair}>
                <button type="submit" className="flex cursor-pointer items-center gap-2 rounded-[5px] px-3 py-2 text-[14px] font-medium text-texto hover:bg-fundo">
                  <LogOut size={16} className="text-cinza" /> Sair
                </button>
              </form>
            </div>
          </div>
        </div>
        {atual && sub && <div className="bg-fundo shadow-[inset_0_-1px_0_var(--color-linha)]">
          {/* Do md em diante a faixa cabe sem rolar e não corta o menu do "Mais"; no celular, rola de lado. */}
          <nav className="mx-auto flex h-[46px] max-w-[1440px] items-stretch gap-6 overflow-x-auto overflow-y-hidden px-4 md:gap-7 md:overflow-visible md:px-8" aria-label={atual.titulo}>
            {sub.linha.map((m) => {
              const on = ativo(path, m.href);
              return (
                <Link key={m.href} href={m.href} className={cx("flex items-center gap-2 whitespace-nowrap border-b-2 text-[14px] transition-colors", on ? "border-verde font-bold text-verde" : "border-transparent font-medium text-cinza hover:text-texto")}>
                  {m.label}
                </Link>
              );
            })}
            {sub.mais.length > 0 && <MenuMais itens={sub.mais} ativo={sub.maisAtivo} atual={(h) => ativo(path, h)} />}
          </nav>
        </div>}
      </header>
      {iaLigada && (
        <ChatIA
          aberto={chatAberto}
          onFechar={() => setChatAberto(false)}
          perfilNome={perfilNome}
          driveLigado={driveLigado}
        />
      )}
      <main className="mx-auto w-full min-w-0 max-w-[1440px] flex-1 px-4 pb-28 pt-6 md:px-8 md:pt-9 print:max-w-none print:p-0">{children}</main>

      {/* Botão flutuante do chat (como no protótipo): canto inferior direito; no celular vira só o ícone. */}
      {iaLigada && !chatAberto && (
        <button
          type="button"
          onClick={() => {
            // O botão some ao abrir o chat (sem blur nem mouseleave): volta limpo quando o chat fecha.
            setChatSobMouse(false);
            setChatComFoco(false);
            setChatAberto(true);
          }}
          aria-label="Abrir o chat com IA"
          aria-expanded={chatAberto}
          onMouseEnter={() => setChatSobMouse(true)}
          onMouseLeave={() => setChatSobMouse(false)}
          onFocus={() => setChatComFoco(true)}
          onBlur={() => setChatComFoco(false)}
          className={cx(
            // Largura explícita nos dois estados para a transição animar (de `auto` não anima).
            "fixed bottom-5 right-5 z-40 flex h-14 cursor-pointer items-center gap-2 overflow-hidden whitespace-nowrap rounded-full bg-terracota-forte pl-4 pr-5 text-[14.5px] font-bold text-white shadow-[0_8px_24px_rgba(51,49,50,0.28)] transition-[width,padding] duration-150 hover:brightness-95 motion-reduce:transition-none max-md:w-14 max-md:justify-center max-md:p-0 print:hidden",
            recolhido ? "md:w-14 md:pl-[18px] md:pr-0" : "md:w-[156px]",
          )}
        >
          <MessagesSquare size={20} className="shrink-0" /> <span className={cx("max-md:hidden", recolhido && "md:opacity-0")}>Chat com IA</span>
        </button>
      )}
    </div>
  );
}

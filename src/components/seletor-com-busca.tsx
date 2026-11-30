"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { casaBusca } from "@/domain/busca";
import { cx, inputCls } from "@/components/ui";

export type OpcaoSeletor = { valor: string; rotulo: string; busca: string[]; grupo?: string };

type Linha =
  | { tipo: "opcao"; chave: string; valor: string | null; rotulo: string }
  | { tipo: "acao"; chave: string; rotulo: string };

/**
 * Seleção com busca (sem acento, code-aware via `casaBusca`). `vazio` vira a primeira opção (valor null);
 * `acao` é a última linha, também quando nada casa, e recebe o texto digitado; `textoLivre` mostra um valor
 * que não está nas opções. Teclado: setas, Enter, Esc.
 */
export function SeletorComBusca(p: {
  opcoes: OpcaoSeletor[];
  valor: string | null;
  textoLivre?: string;
  aoEscolher(valor: string | null): void;
  vazio?: string;
  placeholder?: string;
  acao?: { rotulo: string; aoEscolher(texto: string): void };
  id?: string;
  invalido?: boolean;
}) {
  const gerado = useId();
  const id = p.id ?? gerado;
  const idLista = `${id}-lista`;
  const [aberto, setAberto] = useState(false);
  const [texto, setTexto] = useState("");
  const [ativo, setAtivo] = useState(0);
  const entrada = useRef<HTMLInputElement>(null);

  const escolhida = p.valor === null ? null : p.opcoes.find((o) => o.valor === p.valor) ?? null;
  const rotuloAtual = escolhida?.rotulo ?? (p.valor === null ? (p.textoLivre ?? p.vazio ?? "") : (p.textoLivre ?? ""));

  const filtradas = useMemo(
    () => p.opcoes.filter((o) => casaBusca(texto, o.rotulo, ...o.busca)),
    [p.opcoes, texto],
  );

  const { linhas, grupos } = useMemo(() => {
    const ls: Linha[] = [];
    if (p.vazio && casaBusca(texto, p.vazio)) ls.push({ tipo: "opcao", chave: "vazio", valor: null, rotulo: p.vazio });
    // Grupos na ordem em que aparecem; opções sem grupo primeiro, na ordem original.
    const nomes: string[] = [];
    for (const o of filtradas) if (o.grupo && !nomes.includes(o.grupo)) nomes.push(o.grupo);
    const grupos: { nome: string | null; inicio: number; fim: number }[] = [];
    const empurrar = (nome: string | null, lista: OpcaoSeletor[]) => {
      if (!lista.length) return;
      const inicio = ls.length;
      for (const o of lista) ls.push({ tipo: "opcao", chave: `o-${o.valor}`, valor: o.valor, rotulo: o.rotulo });
      grupos.push({ nome, inicio, fim: ls.length });
    };
    empurrar(null, filtradas.filter((o) => !o.grupo));
    for (const n of nomes) empurrar(n, filtradas.filter((o) => o.grupo === n));
    if (p.acao) ls.push({ tipo: "acao", chave: "acao", rotulo: p.acao.rotulo });
    return { linhas: ls, grupos };
  }, [filtradas, p.vazio, p.acao, texto]);

  const fechar = () => {
    setAberto(false);
    setTexto("");
  };

  function escolher(l: Linha) {
    if (l.tipo === "acao") p.acao?.aoEscolher(texto.trim());
    else p.aoEscolher(l.valor);
    fechar();
  }

  function aoTeclar(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!aberto) {
        setAberto(true);
        return;
      }
      if (!linhas.length) return;
      setAtivo((a) => (e.key === "ArrowDown" ? (a + 1) % linhas.length : (a - 1 + linhas.length) % linhas.length));
    } else if (e.key === "Enter") {
      if (!aberto) return;
      e.preventDefault();
      const l = linhas[Math.min(ativo, linhas.length - 1)];
      if (l) escolher(l);
    } else if (e.key === "Escape" && aberto) {
      e.preventDefault();
      fechar();
    }
  }

  const idOpcao = (i: number) => `${id}-op-${i}`;
  const linhaAtiva = Math.min(ativo, Math.max(linhas.length - 1, 0));

  useEffect(() => {
    if (aberto) document.getElementById(idOpcao(linhaAtiva))?.scrollIntoView({ block: "nearest" });
  }, [aberto, linhaAtiva]); // eslint-disable-line react-hooks/exhaustive-deps

  const renderLinha = (l: Linha, i: number) => (
    <li
      key={l.chave}
      id={idOpcao(i)}
      role="option"
      aria-selected={l.tipo === "opcao" && l.valor === p.valor}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => escolher(l)}
      onMouseEnter={() => setAtivo(i)}
      className={cx(
        "cursor-pointer px-3 py-2 text-[14px]",
        l.tipo === "acao" ? "border-t border-linha font-semibold text-verde" : "text-texto",
        i === linhaAtiva && "bg-fundo",
        l.tipo === "opcao" && l.valor === p.valor && "font-semibold",
      )}
    >
      {l.rotulo}
    </li>
  );

  return (
    <div className="relative">
      <input
        ref={entrada}
        id={id}
        role="combobox"
        aria-expanded={aberto}
        aria-controls={idLista}
        aria-autocomplete="list"
        aria-invalid={p.invalido || undefined}
        aria-activedescendant={aberto && linhas.length ? idOpcao(linhaAtiva) : undefined}
        autoComplete="off"
        className={cx(inputCls, "pr-9", p.invalido && "!border-ouro")}
        value={aberto ? texto : rotuloAtual}
        placeholder={aberto ? "Digite para buscar" : (p.placeholder ?? p.vazio)}
        onChange={(e) => {
          setTexto(e.target.value);
          setAtivo(0);
          setAberto(true);
        }}
        onFocus={() => {
          setAberto(true);
          setAtivo(0);
        }}
        onClick={() => setAberto(true)}
        onBlur={fechar}
        onKeyDown={aoTeclar}
      />
      <ChevronDown size={16} aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-cinza" />
      {aberto && (
        <ul
          id={idLista}
          role="listbox"
          onMouseDown={(e) => e.preventDefault()}
          // Dentro de um <label> (Campo), o clique numa opção seria repassado ao input e reabriria a lista.
          onClick={(e) => e.preventDefault()}
          className="absolute z-20 mt-1 max-h-72 w-full min-w-[260px] overflow-auto rounded-[5px] border border-linha bg-white py-1 shadow-lg"
        >
          {linhas.length === 0 && <li className="px-3 py-2 text-[13.5px] text-cinza">Nada encontrado</li>}
          {(() => {
            const itens: React.ReactNode[] = [];
            let i = 0;
            // Linhas antes dos grupos (opção vazia).
            const primeiroGrupo = grupos[0]?.inicio ?? linhas.filter((l) => l.tipo === "opcao").length;
            for (; i < primeiroGrupo; i++) itens.push(renderLinha(linhas[i], i));
            for (const g of grupos) {
              const filhos: React.ReactNode[] = [];
              for (let k = g.inicio; k < g.fim; k++) filhos.push(renderLinha(linhas[k], k));
              if (g.nome) {
                itens.push(
                  <li key={`g-${g.nome}`} role="presentation">
                    <ul role="group" aria-label={g.nome}>
                      <li role="presentation" className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">
                        {g.nome}
                      </li>
                      {filhos}
                    </ul>
                  </li>,
                );
              } else itens.push(...filhos);
              i = g.fim;
            }
            for (; i < linhas.length; i++) itens.push(renderLinha(linhas[i], i));
            return itens;
          })()}
        </ul>
      )}
    </div>
  );
}

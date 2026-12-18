"use client";

import { useState } from "react";
import { Badge, Botao, Card, Eyebrow } from "@/components/ui";
import { MOEDAS, type Moeda } from "@/domain/cambio";
import { textoPrecoWeb, type Ficha, type Preco } from "@/domain/conector";
import { apagarPesquisaHoteis } from "@/server/actions/pesquisas-hoteis";
import type { PesquisasDaViagem } from "@/server/queries/pesquisas-hoteis";
import { dataBr, dataHora, formatarMoeda } from "../formatos";
import { useAcao } from "./acao";

// Seção "Pesquisas de hotéis" (spec §6.5): o que o Claude de cada pessoa salvou pelo conector. Só leitura, menos o
// "Apagar" (quem salvou e o Diretor; o servidor confere de novo). Texto sempre como texto (nunca HTML) e link só https.

/** "1234.50" + "EUR" → "EUR 1.234,50"; moeda fora das 5 do sistema: "<MOEDA> 1.234,50". */
function textoPreco(p: Preco): string {
  const [inteiro, frac = ""] = p.valor.split(".");
  const centavos = BigInt(inteiro) * 100n + BigInt(frac.padEnd(2, "0"));
  if ((MOEDAS as readonly string[]).includes(p.moeda)) return formatarMoeda(centavos, p.moeda as Moeda);
  return `${p.moeda} ${formatarMoeda(centavos, "BRL").replace("R$ ", "")}`;
}

const BASE: Record<Preco["base"], string> = { por_noite: "por noite", total: "total da estadia" };

/** O mesmo `https:` do cadastro, conferido de novo na hora de montar o link. */
function linkSeguro(l: string): string | null {
  try {
    const u = new URL(l);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function BlocoPreco({ titulo, preco, detalhe }: { titulo: string; preco: Preco | null; detalhe: string | null }) {
  return (
    <div className="min-w-0 rounded-[5px] border border-linha px-3 py-2.5">
      <Eyebrow>{titulo}</Eyebrow>
      {preco ? (
        <p className="num mt-1 break-words text-[15px] font-bold text-texto">
          {textoPreco(preco)} <span className="text-[12.5px] font-normal text-cinza">{BASE[preco.base]}</span>
        </p>
      ) : (
        <p className="mt-1 text-[14px] text-cinza">Sem preço</p>
      )}
      {detalhe && <p className="mt-0.5 break-words text-[12.5px] text-cinza">{detalhe}</p>}
    </div>
  );
}

function FichaHotel({ f }: { f: Ficha }) {
  const subtitulo = [f.categoria, f.endereco].filter(Boolean).join(" · ");
  const links = f.links.map(linkSeguro).filter((l): l is string => l !== null);
  return (
    <li className="px-6 py-4">
      <p className="break-words text-[15px] font-bold text-texto">{f.nome}</p>
      {subtitulo && <p className="mt-0.5 break-words text-[13px] text-cinza">{subtitulo}</p>}
      {f.avaliacao && (
        <p className="mt-0.5 break-words text-[13px] text-texto">
          Avaliação {f.avaliacao}
          {f.avaliacao_fonte ? ` (${f.avaliacao_fonte})` : ""}
        </p>
      )}
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <BlocoPreco titulo="Preço na web" preco={f.preco_web} detalhe={textoPrecoWeb(f.preco_web)} />
        <BlocoPreco titulo="Preço da cotação" preco={f.preco_cotacao} detalhe={f.preco_cotacao ? null : "não consta na cotação"} />
      </div>
      {f.pontos_atencao && <p className="mt-2.5 break-words text-[13px] text-texto"><b className="font-semibold">Atenção:</b> {f.pontos_atencao}</p>}
      {links.length > 0 && (
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
          {links.map((l, i) => (
            <a key={`${i}-${l}`} href={l} target="_blank" rel="noopener noreferrer nofollow" className="max-w-full break-all font-semibold text-verde hover:underline">
              {l.replace(/^https:\/\//, "").slice(0, 60)}
            </a>
          ))}
        </p>
      )}
    </li>
  );
}

/** Apagar com confirmação na própria tela (sem `confirm()` do navegador). */
function Apagar({ id }: { id: string }) {
  const acao = useAcao();
  const [confirmando, setConfirmando] = useState(false);
  if (!confirmando) {
    return (
      <Botao variante="fantasma" className="!px-2 !py-1 !text-[13px]" onClick={() => setConfirmando(true)}>
        Apagar
      </Botao>
    );
  }
  return (
    <div role="group" aria-label="Confirmar exclusão" className="w-full rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 sm:w-auto sm:max-w-[420px]">
      <p className="text-[13px] text-texto">Apagar esta pesquisa? Ela sai desta tela, e a exclusão fica registrada.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Botao className="!py-1 !text-[13px]" disabled={acao.pendente} onClick={() => acao.executar(() => apagarPesquisaHoteis(id))}>
          {acao.pendente ? "Apagando..." : "Apagar"}
        </Botao>
        <Botao variante="secundario" className="!py-1 !text-[13px]" disabled={acao.pendente} onClick={() => setConfirmando(false)}>
          Cancelar
        </Botao>
      </div>
      {acao.erro && <p role="alert" className="mt-1.5 text-[12.5px] text-texto">{acao.erro}</p>}
    </div>
  );
}

export function PesquisasHoteis({ codigo, dados }: { codigo: string; dados: PesquisasDaViagem }) {
  // Sem pesquisa e com o conector desligado: a seção não aparece.
  if (!dados.ligado && dados.pesquisas.length === 0) return null;
  return (
    <Card id="pesquisas-hoteis" className="mb-6 scroll-mt-28">
      <div className="px-6 pt-5">
        <h2 className="text-[16px] font-bold text-texto">Pesquisas de hotéis</h2>
        <p className="mt-0.5 text-[13px] text-cinza">
          Salvas pelo Claude de cada pessoa, da mais nova para a mais antiga. O preço da web é referência, nunca tarifa garantida.
        </p>
      </div>
      {dados.pesquisas.length === 0 ? (
        <p className="px-6 pb-5 pt-3 text-[14px] text-texto">
          No Claude, com o conector da ECLAK ligado, anexe a cotação da operadora e peça a pesquisa dos hotéis da {codigo}.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-linha border-t border-linha">
          {dados.pesquisas.map((p) => (
            <li key={p.id} className="py-1">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-6 pt-3">
                <div className="min-w-0 flex-1 basis-[260px]">
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="break-words text-[14.5px] font-bold text-texto">{p.operadora}</span>
                    <Badge tom="cinza">{p.dataCotacao ? `Cotação de ${dataBr(p.dataCotacao)}` : "Sem data da cotação"}</Badge>
                  </p>
                  <p className="mt-0.5 text-[12.5px] text-cinza">
                    Salva por {p.criadaPorNome ?? "pessoa removida"} em {dataHora(p.criadaEm)}
                  </p>
                </div>
                {p.podeApagar && <Apagar id={p.id} />}
              </div>
              {p.resumo.trim() && <p className="whitespace-pre-line break-words px-6 pt-2 text-[13.5px] text-texto">{p.resumo}</p>}
              <ul className="mt-1 divide-y divide-linha">
                {p.fichas.map((f, i) => (
                  <FichaHotel key={i} f={f} />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

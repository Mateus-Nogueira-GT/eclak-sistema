"use client";

import type { ReactNode } from "react";
import { Badge, Card, CardHeader, Th, cx } from "@/components/ui";
import { SoGestao } from "@/components/kit";
import { formatarReais } from "@/domain/dinheiro";
import type { DiferencaItem } from "@/domain/negociacao";
import type { Comparacao } from "@/server/queries/negociacoes";
import { dataBr, pct1 } from "../../formatos";

// Comparação de duas versões (spec §7.2), usada pela página da comparação e pelo detalhe da conferência. Só mostra
// o que a query montou: o bloco estratégico existe só para a camada estratégica (a query nem o calcula para os
// demais). Diferenças em `terracota`, só no texto (sem fundo); o "Preço no pacote" muda em todos os itens quando só
// o preço muda, por isso não fica laranja sozinho.

const SELO: Record<Exclude<DiferencaItem["situacao"], "igual">, string> = { entrou: "entrou", saiu: "saiu", mudou: "mudou" };
const CAMPO: Record<DiferencaItem["campos"][number], string> = {
  fornecedor: "fornecedor",
  cotacao: "cotação escolhida",
  valor: "valor da cotação",
  comissao: "comissão da cotação",
  diarias: "diárias",
  datas: "datas",
};

const reais = (c: string) => formatarReais(BigInt(c));
const intervalo = (d: string | null) => {
  if (!d) return null;
  const [a, b] = d.split("/");
  return `${dataBr(a)} a ${dataBr(b)}`;
};

/** Valor de um lado; `de → para` em terracota quando a célula mudou. */
function Par({ de, para, mudou }: { de: ReactNode; para: ReactNode; mudou: boolean }) {
  if (!mudou) return <>{para ?? de}</>;
  return (
    <span className="text-terracota-forte">
      {de ?? <span>sem</span>} <span aria-hidden>→</span>
      <span className="sr-only">para</span> {para ?? <span>sem</span>}
    </span>
  );
}

function Diferente({ mudou, children, className }: { mudou: boolean; children: ReactNode; className?: string }) {
  return <span className={cx(mudou ? "font-semibold text-terracota-forte" : "text-texto", className)}>{children}</span>;
}

export function TabelaComparacao({ c }: { c: Comparacao }) {
  const { de, para } = c;
  const taxaMudou = de.taxaServico !== para.taxaServico;
  const totais: { rotulo: string; de: string; para: string }[] = [
    { rotulo: "Preço de apresentação", de: reais(de.precoCliente), para: reais(para.precoCliente) },
    { rotulo: "Por pessoa", de: reais(de.porPessoa), para: reais(para.porPessoa) },
    { rotulo: "Forma de pagamento", de: de.forma, para: para.forma },
  ];
  const precoNoPacote = (v: string | null, existe: boolean, aereo: boolean) =>
    !existe ? <span className="text-cinza">fora</span> : aereo || v === null ? <span className="text-cinza">vendido à parte</span> : reais(v);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title={`V${de.numero} e V${para.numero}`} eyebrow="Itens casados pelo próprio item. Em laranja, o que mudou." />
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse">
            <thead className="border-y border-linha">
              <tr>
                <Th className="pl-6">Item</Th>
                <Th>Fornecedor escolhido</Th>
                <Th className="text-right">Diárias</Th>
                <Th>Datas</Th>
                <Th className="text-right">Preço no pacote V{de.numero}</Th>
                <Th className="pr-6 text-right">Preço no pacote V{para.numero}</Th>
              </tr>
            </thead>
            <tbody>
              {c.itens.map((i) => {
                const campo = (k: DiferencaItem["campos"][number]) => i.campos.includes(k);
                const aereo = i.tipo === "Aéreo";
                return (
                  <tr key={i.itemId} className="border-b border-linha/70 align-top">
                    <td className="py-3 pl-6 pr-4 text-[14px]">
                      <span className={cx("block font-semibold", i.situacao === "entrou" || i.situacao === "saiu" ? "text-terracota-forte" : "text-texto")}>{i.servico}</span>
                      <span className="block text-[12.5px] text-cinza">
                        {i.tipo}
                        {i.cidade ? ` · ${i.cidade}` : ""}
                      </span>
                      {i.situacao !== "igual" && (
                        <span className="mt-1 block">
                          <Badge tom="terracota">{SELO[i.situacao]}</Badge>
                        </span>
                      )}
                      {i.situacao === "mudou" && i.campos.length > 0 && (
                        <span className="mt-0.5 block text-[12.5px] text-terracota-forte">Mudou: {i.campos.map((k) => CAMPO[k]).join(", ")}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[14px]">
                      <Par de={i.fornecedor[0]} para={i.fornecedor[1]} mudou={i.situacao === "mudou" && (campo("fornecedor") || campo("cotacao"))} />
                    </td>
                    <td className="num px-4 py-3 text-right text-[14px]">
                      <Par de={i.diarias[0]} para={i.diarias[1]} mudou={i.situacao === "mudou" && campo("diarias")} />
                    </td>
                    <td className="num px-4 py-3 text-[13.5px]">
                      <Par de={intervalo(i.datas[0])} para={intervalo(i.datas[1])} mudou={i.situacao === "mudou" && campo("datas")} />
                    </td>
                    <td className="num px-4 py-3 text-right text-[14px] text-texto">{precoNoPacote(i.precoNoPacote[0], i.situacao !== "entrou", aereo)}</td>
                    <td className="num py-3 pl-4 pr-6 text-right text-[14px] text-texto">{precoNoPacote(i.precoNoPacote[1], i.situacao !== "saiu", aereo)}</td>
                  </tr>
                );
              })}
              <tr className="border-b border-linha/70">
                <td colSpan={4} className="py-3 pl-6 pr-4 text-[14px] font-semibold text-texto">Taxa de serviço</td>
                <td className="num px-4 py-3 text-right text-[14px]"><Diferente mudou={taxaMudou}>{reais(de.taxaServico)}</Diferente></td>
                <td className="num py-3 pl-4 pr-6 text-right text-[14px]"><Diferente mudou={taxaMudou}>{reais(para.taxaServico)}</Diferente></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="overflow-x-auto px-6 pb-6 pt-4">
          <table className="w-full min-w-[420px] border-collapse">
            <thead>
              <tr className="border-b-2 border-verde">
                <th className="py-2 pr-4 text-left text-[11px] font-bold uppercase tracking-[0.06em] text-verde">Totais</th>
                <th className="px-4 py-2 text-right text-[11px] font-bold uppercase tracking-[0.06em] text-verde">V{de.numero}</th>
                <th className="py-2 pl-4 text-right text-[11px] font-bold uppercase tracking-[0.06em] text-verde">V{para.numero}</th>
              </tr>
            </thead>
            <tbody>
              {totais.map((t) => {
                const mudou = t.de !== t.para;
                return (
                  <tr key={t.rotulo} className="border-b border-linha/70 last:border-0">
                    <td className="py-2.5 pr-4 text-[14px] text-cinza">{t.rotulo}</td>
                    <td className="num px-4 py-2.5 text-right text-[14px]"><Diferente mudou={mudou}>{t.de}</Diferente></td>
                    <td className="num py-2.5 pl-4 text-right text-[14px]"><Diferente mudou={mudou} className="font-bold">{t.para}</Diferente></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {c.estrategico && <BlocoEstrategico c={c} estrategico={c.estrategico} />}
    </div>
  );
}

function BlocoEstrategico({ c, estrategico: e }: { c: Comparacao; estrategico: NonNullable<Comparacao["estrategico"]> }) {
  const linhas: { rotulo: string; de: string; para: string }[] = [
    { rotulo: "Custo dos itens", de: reais(e.de.custo), para: reais(e.para.custo) },
    { rotulo: "Imposto", de: reais(e.de.imposto), para: reais(e.para.imposto) },
    { rotulo: "Taxa de pagamento", de: reais(e.de.taxa), para: reais(e.para.taxa) },
    { rotulo: "Margem final (R$)", de: reais(e.de.final), para: reais(e.para.final) },
    { rotulo: "Margem final (%)", de: pct1(e.de.finalPct), para: pct1(e.para.finalPct) },
  ];
  const dif = BigInt(e.diferencaFinal);
  return (
    <Card>
      <CardHeader title="Margem das duas versões" eyebrow="Já com o custo fixo rateado." right={<SoGestao>Gestão</SoGestao>} />
      <div className="overflow-x-auto px-6 pb-6 pt-3">
        <table className="w-full min-w-[420px] border-collapse">
          <thead>
            <tr className="border-b-2 border-verde">
              <th className="py-2 pr-4 text-left text-[11px] font-bold uppercase tracking-[0.06em] text-verde" />
              <th className="px-4 py-2 text-right text-[11px] font-bold uppercase tracking-[0.06em] text-verde">V{c.de.numero}</th>
              <th className="py-2 pl-4 text-right text-[11px] font-bold uppercase tracking-[0.06em] text-verde">V{c.para.numero}</th>
            </tr>
          </thead>
          <tbody>
            {linhas.map((l) => {
              const mudou = l.de !== l.para;
              return (
                <tr key={l.rotulo} className="border-b border-linha/70">
                  <td className="py-2.5 pr-4 text-[14px] text-cinza">{l.rotulo}</td>
                  <td className="num px-4 py-2.5 text-right text-[14px]"><Diferente mudou={mudou}>{l.de}</Diferente></td>
                  <td className="num py-2.5 pl-4 text-right text-[14px]"><Diferente mudou={mudou}>{l.para}</Diferente></td>
                </tr>
              );
            })}
            <tr>
              <td className="py-2.5 pr-4 text-[14px] font-bold text-texto">Diferença na margem final</td>
              <td />
              <td className="num py-2.5 pl-4 text-right text-[14px]">
                <Diferente mudou={dif !== 0n} className="font-bold">
                  {dif > 0n ? "+ " : dif < 0n ? "− " : ""}
                  {formatarReais(dif < 0n ? -dif : dif)}
                </Diferente>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </Card>
  );
}

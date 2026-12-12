"use client";

import { useState, type ReactNode } from "react";
import { Badge, Botao, Card, CardHeader, Eyebrow } from "@/components/ui";
import { Grade } from "@/components/kit";
import { formatarPercentual, formatarReais } from "@/domain/dinheiro";
import { FORMAS_SIMULADOR, menoresCustosLiquidos } from "@/domain/precificacao";
import { escolherCotacao } from "@/server/actions/viagens";
import type { FichaPrecificacao, ItemFicha } from "@/server/queries/viagens";
import { formatarMoeda, pct1 } from "../formatos";
import { useAcao } from "./acao";
import { calcDaCotacao, custosDaCotacao, estrategicoOk, NomeFornecedor } from "./vendas";

type Est = NonNullable<ReturnType<typeof estrategicoOk>>;
const formas = FORMAS_SIMULADOR.map((f) => f.rotulo);
const reais = (v: bigint) => formatarReais(v);
const forte = (t: ReactNode) => <span className="font-bold text-verde">{t}</span>;

function matriz(linhas: [string, ReactNode[], boolean?][]) {
  return linhas.map(([rot, vals, f]) => [f ? forte(rot) : rot, ...vals.map((v) => (f ? forte(v) : v))]);
}

/** Pior custo de cada item (o mesmo critério do servidor: maior custo líquido, empate fica com a mais antiga). */
function indicePior(item: ItemFicha): number {
  let pior = 0;
  let max = -1n;
  item.cotacoes.forEach((c, i) => {
    const cl = custosDaCotacao(item, c)?.liquido ?? 0n;
    if (cl > max) [pior, max] = [i, cl];
  });
  return pior;
}

const SUBTITULO_GESTAO = "Várias cotações para o mesmo item. O preço usa o pior custo; a escolhida define o custo esperado.";
const SUBTITULO_CONSULTOR = "Várias cotações para o mesmo item. Escolha a que vai ser contratada.";

function Dado({ rotulo, ajuda, children, className = "" }: { rotulo: string; ajuda?: string; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-[11px] font-bold uppercase tracking-[0.06em] text-cinza" title={ajuda}>{rotulo}</dt>
      <dd className="num mt-0.5 text-[14px] text-texto">{children}</dd>
      {ajuda && <p className="mt-0.5 text-[11.5px] text-cinza">{ajuda}</p>}
    </div>
  );
}

export function Comparacao({ ficha, editavel, fornecedores }: { ficha: FichaPrecificacao; editavel: boolean; fornecedores: { id: string; cidade: string | null }[] }) {
  const est = estrategicoOk(ficha);
  const gestao = Boolean(ficha.estrategico);
  const a = useAcao();
  const itens = ficha.itens.filter((i) => !i.automatico && i.cotacoes.length > 0);
  const precificados = new Map(est?.precificacao.itens.map((x) => [x.id, x]) ?? []);
  const cidadeDe = new Map(fornecedores.map((f) => [f.id, f.cidade]));
  return (
    <Card>
      <CardHeader eyebrow={gestao ? SUBTITULO_GESTAO : SUBTITULO_CONSULTOR} title="Comparação de fornecedores" />
      {a.erro && <p role="alert" className="mx-6 mt-3 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13px] text-texto">{a.erro}</p>}
      {itens.length === 0 ? (
        <p className="px-6 pb-5 pt-3 text-[14px] text-cinza">Nenhum item cotado ainda.</p>
      ) : (
        <div className="space-y-6 px-6 pb-5 pt-4">
          {itens.map((i) => {
            let menores = new Set<string>();
            try {
              menores = menoresCustosLiquidos(i.cotacoes.map((c) => ({ id: c.id, item: calcDaCotacao(i, c) })));
            } catch {
              menores = new Set();
            }
            const x = precificados.get(i.id);
            const base = gestao && x ? i.cotacoes[indicePior(i)] : null;
            return (
              <section key={i.id} aria-label={i.servico}>
                <h3 className="mb-2 text-[14px] font-bold text-texto">{i.servico}</h3>
                <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
                  {i.cotacoes.map((c) => {
                    const cu = custosDaCotacao(i, c);
                    const menor = menores.has(c.id);
                    const ehBase = base?.id === c.id;
                    const cidade = c.fornecedor ? cidadeDe.get(c.fornecedor.id) : null;
                    return (
                      <article key={c.id} className={`flex flex-col rounded-[6px] bg-white p-4 ${menor ? "border-2 border-terracota" : "border border-linha"}`}>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[14px] font-bold text-texto"><NomeFornecedor nome={c.fornecedor?.nome} excluido={c.fornecedor?.excluido} /></p>
                            {cidade && <p className="text-[12.5px] text-cinza">{cidade}</p>}
                          </div>
                          {menor && <span className="shrink-0 text-[11px] font-bold uppercase tracking-[0.06em] text-terracota-forte">Menor custo</span>}
                        </div>
                        {ehBase && (
                          <p className="mt-1 inline-flex items-center gap-1.5 text-[12px] text-texto">
                            <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-ouro" />
                            Base do preço
                          </p>
                        )}
                        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2">
                          <Dado rotulo="Valor na moeda">{formatarMoeda(c.valorOriginal, c.moeda)}</Dado>
                          <Dado rotulo="Valor em reais">{reais(c.valorBrl)}</Dado>
                          <Dado rotulo="Comissão">{formatarPercentual(c.comissaoPct)}</Dado>
                          <Dado rotulo="Desconto à vista">{c.descontoAVistaPct ? formatarPercentual(c.descontoAVistaPct) : ""}</Dado>
                          <Dado rotulo="Custo líquido" ajuda="Valor em reais menos a comissão.">
                            <span className={`text-[16px] font-bold ${menor ? "text-terracota-forte" : "text-verde"}`}>{cu ? reais(cu.liquido) : ""}</span>
                          </Dado>
                          <Dado rotulo="Custo à vista" ajuda="Se a ECLAK pagar à vista.">{cu ? reais(cu.avista) : ""}</Dado>
                          {ehBase && x && (
                            <>
                              <Dado rotulo="Venda">{reais(x.venda)}</Dado>
                              <Dado rotulo="Preço do item">{reais(x.valorFinal)}</Dado>
                            </>
                          )}
                        </dl>
                        <div className="mt-auto pt-3">
                          {c.escolhida ? (
                            <Badge tom="grafite">Escolhida</Badge>
                          ) : editavel ? (
                            <Botao variante="fantasma" className="!px-2 !py-1 !text-[12.5px]" disabled={a.pendente} onClick={() => a.executar(() => escolherCotacao(c.id))}>Escolher</Botao>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
      {est && (
        <div className="grid grid-cols-1 gap-4 border-t border-linha px-6 py-5 sm:grid-cols-2 lg:grid-cols-3">
          <div><Eyebrow>Custo pelo pior caso (base do preço)</Eyebrow><p className="num mt-1 text-[20px] font-bold text-verde">{reais(est.precificacao.custo)}</p></div>
          <div><Eyebrow>Custo com os fornecedores escolhidos</Eyebrow><p className="num mt-1 text-[20px] font-bold text-verde">{reais(est.custoEscolhidas)}</p></div>
          <div><Eyebrow>Margem extra, sem mexer no preço</Eyebrow><p className="num mt-1 text-[20px] font-bold text-verde">{reais(est.margemExtra)}</p></div>
        </div>
      )}
    </Card>
  );
}

export function Simulador({ ficha, est }: { ficha: FichaPrecificacao; est: Est }) {
  const f = est.precificacao.porForma;
  const p = est.precificacao;
  const [completo, setCompleto] = useState(false);
  const linhasCompletas: [string, ReactNode[], boolean?][] = [
    ["Taxa total da forma de pagamento", f.map((x) => `${x.taxaPct.replace(".", ",")}%`)],
    ["Soma dos itens (venda pelas regras por item)", f.map(() => reais(p.somaVendas))],
    ["(+) Linha de compensação", f.map((x) => reais(x.compensacao))],
    ["(=) Preço do pacote", f.map((x) => reais(x.preco)), true],
    ["(-) Custo real", f.map(() => reais(p.custo))],
    ["(-) Imposto sobre a margem", f.map((x) => reais(x.imposto))],
    ["(-) Taxas financeiras", f.map((x) => reais(x.taxas))],
    ["(=) Margem líquida (R$)", f.map((x) => reais(x.margemLiquida)), true],
    ["(=) Margem líquida (%)", f.map((x) => pct1(x.margemLiquidaPct)), true],
    [`Taxa de serviço (${ficha.dias} dias)`, f.map((x) => reais(x.taxaServico))],
    ["Preço apresentado ao cliente", f.map((x) => reais(x.precoCliente)), true],
    ["Margem se a taxa de serviço não for concedida", f.map((x) => pct1(x.margemSemTaxaServicoPct))],
  ];
  const linhasResumo: [string, ReactNode[], boolean?][] = [
    ["(=) Preço do pacote", f.map((x) => reais(x.preco)), true],
    ["(=) Margem líquida (R$ e %)", f.map((x) => `${reais(x.margemLiquida)} · ${pct1(x.margemLiquidaPct)}`), true],
    ["Preço apresentado ao cliente", f.map((x) => reais(x.precoCliente)), true],
  ];
  const linhas = completo ? linhasCompletas : linhasResumo;
  return (
    <Card>
      <CardHeader eyebrow="Preço do pacote por forma de pagamento" title="Simulador" />
      <p className="px-6 pt-2 text-[13.5px] text-texto">
        Mostra quanto o pacote custa ao cliente em cada forma de pagamento (Pix, crédito à vista e parcelado) e quanto sobra de margem
        em cada uma. Use para responder &quot;e se eu pagar no cartão em 6x?&quot;: as taxas de cada forma já estão no preço. Só consulta; o
        envio para o Diretor usa a forma escolhida no &quot;Enviar para aprovação&quot;.
      </p>
      <Grade className="mt-3" right={[1, 2, 3, 4, 5]} head={["Linha", ...formas]} rows={matriz(linhas)} destaque={(i) => completo && i === 2} />
      <div className="px-6 pt-3">
        <Botao variante="fantasma" onClick={() => setCompleto((x) => !x)} aria-expanded={completo}>
          {completo ? "Ocultar o cálculo completo" : "Mostrar o cálculo completo"}
        </Botao>
      </div>
      <p className="px-6 pb-5 pt-3 text-[13px] text-cinza">Ordem de concessão ao negociar: taxa de serviço, desconto à vista, diferença de taxa da forma de pagamento.</p>
    </Card>
  );
}

export function Avista({ est }: { est: Est }) {
  const v = est.precificacao.avista;
  const linhas: [string, ReactNode[], boolean?][] = [
    ["Custo pagando no prazo", formas.map(() => reais(v.custoNoPrazo))],
    ["(-) Desconto à vista dos fornecedores", formas.map(() => reais(v.desconto))],
    ["Custo pagando à vista", formas.map(() => reais(v.custoAVista)), true],
    ["Opção A: manter o preço. Margem com o desconto", v.opcaoAMargemPct.map(pct1)],
    ["Opção B: manter a margem alvo. Preço do pacote", v.opcaoBPreco.map(reais)],
    ["Opção B: redução possível para o cliente", v.opcaoBReducao.map(reais)],
  ];
  return (
    <Card>
      <CardHeader eyebrow="Decisão de compra" title="Fornecedor à vista" />
      <p className="px-6 pt-2 text-[13.5px] text-texto">
        Alguns fornecedores dão desconto se a ECLAK pagar à vista (o &quot;Desconto à vista&quot; da cotação). Esta tabela mostra quanto o custo
        cai pagando assim e dá duas saídas: manter o preço ao cliente e ficar com o desconto como margem (Opção A), ou repassar o desconto
        e baixar o preço mantendo a margem alvo (Opção B). Sem desconto à vista nas cotações, os valores ficam iguais.
      </p>
      <Grade className="mt-3" right={[1, 2, 3, 4, 5]} head={["Linha", ...formas]} rows={matriz(linhas)} />
      <div className="grid grid-cols-1 gap-4 border-t border-linha px-6 py-5 text-[14px] sm:grid-cols-2">
        <p><b className="text-verde">Opção A.</b> O desconto vira margem. Indicada quando a margem de partida está no limite.</p>
        <p><b className="text-verde">Opção B.</b> O desconto vira preço menor para o cliente, mantendo a margem alvo.</p>
      </div>
    </Card>
  );
}

export function PorProduto({ ficha, est }: { ficha: FichaPrecificacao; est: Est }) {
  const p = est.precificacao;
  const rows: ReactNode[][] = [];
  for (const i of ficha.itens) {
    const x = p.itens.find((y) => y.id === i.id);
    if (!x) continue;
    const pior = i.cotacoes[indicePior(i)];
    const escolhida = i.cotacoes.find((c) => c.escolhida) ?? i.cotacoes[0];
    rows.push([
      i.tipo,
      <b key="s" className="font-semibold">{i.servico}</b>,
      <NomeFornecedor key="p" nome={pior?.fornecedor?.nome} excluido={pior?.fornecedor?.excluido} />,
      <NomeFornecedor key="f" nome={escolhida?.fornecedor?.nome} excluido={escolhida?.fornecedor?.excluido} />,
      ...x.precoPorForma.map(reais),
    ]);
  }
  return (
    <Card>
      <CardHeader eyebrow="Valor aberto por item, para quando o cliente pede especificação" title="Por produto" />
      {rows.length === 0 ? (
        <p className="px-6 pb-5 pt-3 text-[14px] text-cinza">Nenhum item cotado ainda.</p>
      ) : (
        <Grade
          className="mt-3"
          compacta
          right={[4, 5, 6, 7, 8]}
          head={["Tipo", "Hotel / serviço", "Precificado com", "Fechado com", ...formas]}
          rows={rows}
          foot={["Total", "", "", "", ...p.porForma.map((f) => reais(f.preco))]}
        />
      )}
    </Card>
  );
}

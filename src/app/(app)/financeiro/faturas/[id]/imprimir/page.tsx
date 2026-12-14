import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { hojeEmCuiaba } from "@/domain/clientes";
import { formatarReais } from "@/domain/dinheiro";
import { nomeArquivoFatura, ROTULO_SITUACAO_PARCELA, situacaoDaParcela } from "@/domain/faturas";
import { formatarDocumento } from "@/domain/venda";
import { obterFatura, type ParcelaDaFatura } from "@/server/queries/faturas";
import { BotaoImprimir } from "../../../../viagens/[id]/proposta/imprimir";
import { dataBr, dataCurta } from "../../../../viagens/formatos";

// Página de impressão da fatura (mesmo padrão da proposta): mostra o retrato fixo da fatura (as faturas reemitidas
// antes de 14/12/2026 têm versões; padrão: a última) e, ao lado de cada parcela do retrato, a situação atual dela (na
// data da impressão, não na da emissão). Decisão 14/12/2026 (R7): os itens vendidos com repasse e comissão e a
// composição do total. Layout provisório do protótipo até chegar o modelo FATURA_1405.

const carregar = cache((id: string, versao?: number) => obterFatura(id, versao));

const versaoValida = (v: string | undefined) => v === undefined || /^[1-9]\d{0,5}$/.test(v);

// O <title> é o nome do arquivo que o navegador sugere ao salvar em PDF.
export async function generateMetadata({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ versao?: string }> }): Promise<Metadata> {
  const { id } = await params;
  const { versao } = await searchParams;
  if (!versaoValida(versao)) return {};
  const f = await carregar(id, versao === undefined ? undefined : Number(versao));
  if (!f) return {};
  const d = f.dados;
  return { title: nomeArquivoFatura({ numero: f.numero, nome: d.nome, destino: d.destino, inicio: d.inicio, fim: d.fim, versao: f.versao }) };
}

export default async function Pagina({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ versao?: string }> }) {
  const { id } = await params;
  const { versao } = await searchParams;
  if (!versaoValida(versao)) notFound();
  const f = await carregar(id, versao === undefined ? undefined : Number(versao));
  if (!f) notFound();
  const d = f.dados;
  const t = f.totais;
  const ultima = f.versao === f.versoes.at(-1);
  const hoje = hojeEmCuiaba();
  const atual = new Map(f.parcelas.map((p) => [p.numero, p]));

  return (
    <article className="mx-auto max-w-[820px] text-texto print:max-w-none">
      <style>{`@page { size: A4; margin: 16mm 14mm; } @media print { html, body { background: #fff !important; } }`}</style>
      <div className="mb-6 flex items-center justify-between gap-4 print:hidden">
        <Link href={`/financeiro/faturas?id=${f.id}`} className="text-[14px] font-semibold text-verde hover:underline">
          Voltar às faturas
        </Link>
        <BotaoImprimir />
      </div>

      {f.canceladaEm && (
        // Visível também na impressão: uma fatura cancelada nunca sai sem a marca.
        <p role="status" className="mb-6 rounded-[5px] border border-ouro bg-ouro/15 px-4 py-3 text-[14px] text-texto print:bg-transparent">
          <b className="font-semibold">CANCELADA em <span className="num">{dataCurta(f.canceladaEm)}</span></b> · Motivo: {f.motivoCancelamento}
        </p>
      )}
      {!ultima && (
        <p role="status" className="mb-6 rounded-[5px] border border-linha bg-fundo px-4 py-3 text-[14px] text-texto print:hidden">
          Esta é a versão {f.versao}. A versão atual é a {f.versoes.at(-1)}.
        </p>
      )}

      <header className="flex items-start justify-between gap-6 border-b-2 border-verde pb-5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-eclak.png" alt="ECLAK Viagens" className="h-[44px] w-auto" />
        <div className="text-right">
          <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">Fatura</p>
          <p className="num text-[24px] font-bold leading-tight text-verde">{f.numero}</p>
          <p className="text-[12.5px] text-cinza">
            {f.versoes.length > 1 ? `Versão ${f.versao} · ` : ""}emitida em <span className="num">{dataCurta(f.emitidaEm)}</span>
          </p>
          {d.complementarDe !== undefined && (
            <p className="text-[12.5px] font-semibold text-texto">
              Fatura complementar da fatura <span className="num">{d.complementarDe}</span>
            </p>
          )}
          {d.substitui !== undefined && (
            <p className="text-[12.5px] text-cinza">
              Substitui a fatura <span className="num">{d.substitui}</span>
            </p>
          )}
        </div>
      </header>

      <section className="mt-6 grid gap-x-8 gap-y-4 sm:grid-cols-2">
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">Fatura em nome de</p>
          <p className="text-[16px] font-semibold">{d.nome}</p>
          <p className="num mt-1 text-[14px] text-cinza">
            {d.documento.length === 14 ? "CNPJ" : "CPF"} {formatarDocumento(d.documento)}
          </p>
        </div>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">Viagem</p>
          <p className="text-[16px] font-semibold">
            {d.destino} <span className="num text-[14px] font-normal text-cinza">· {d.codigoViagem}</span>
          </p>
          <p className="num mt-1 text-[14px] text-cinza">
            {dataBr(d.inicio)} a {dataBr(d.fim)}
          </p>
        </div>
      </section>

      {d.itens && (
        <section className="mt-8">
          <h2 className="mb-2 text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">Itens</h2>
          <table className="w-full border-collapse text-[13.5px]">
            <thead>
              <tr className="border-b border-linha text-left text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">
                <th className="py-2 pr-3">Serviço</th>
                <th className="py-2 pr-3 text-right">Vendido</th>
                <th className="py-2 pr-3 text-right">Repasse</th>
                <th className="py-2 text-right">Comissão</th>
              </tr>
            </thead>
            <tbody>
              {d.itens.map((i) => (
                <tr key={i.id} className="break-inside-avoid border-b border-linha align-top">
                  <td className="py-2 pr-3">
                    <span className="font-medium">{i.servico}</span>
                    <span className="block text-[12px] text-cinza">
                      {i.tipo === "Taxa" ? "Taxa de roteiro" : i.tipo}
                      {i.cidade ? ` · ${i.cidade}` : ""}
                    </span>
                  </td>
                  <td className="num py-2 pr-3 text-right">{formatarReais(BigInt(i.vendido))}</td>
                  <td className="num py-2 pr-3 text-right">{i.tipo === "Taxa" ? "—" : formatarReais(BigInt(i.repasse))}</td>
                  <td className="num py-2 text-right">{i.tipo === "Taxa" ? "—" : formatarReais(BigInt(i.comissao))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="mt-8 break-inside-avoid rounded-[6px] border border-linha p-5">
        <dl className="space-y-2 text-[14.5px]">
          <div className="flex justify-between gap-4">
            <dt>Forma de pagamento</dt>
            <dd className="font-semibold">{d.forma}</dd>
          </div>
          {d.composicao && (
            <>
              <div className="flex justify-between gap-4">
                <dt>Itens</dt>
                <dd className="num font-semibold">{formatarReais(BigInt(d.composicao.itens))}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt>Taxa de serviço</dt>
                <dd className="num font-semibold">{formatarReais(BigInt(d.composicao.taxaServico))}</dd>
              </div>
            </>
          )}
          <div className="flex justify-between gap-4">
            <dt>{d.composicao ? "Total" : "Valor da venda"}</dt>
            <dd className="num font-semibold">{formatarReais(t.venda)}</dd>
          </div>
          {t.canceladas > 0n && (
            <div className="flex justify-between gap-4">
              <dt>
                Parcelas canceladas <span className="num">({t.numerosCancelados})</span>
              </dt>
              <dd className="num font-semibold">− {formatarReais(t.canceladas)}</dd>
            </div>
          )}
          <div className="flex justify-between gap-4 border-t border-linha pt-2 text-[16px]">
            <dt className="font-bold">Total a pagar</dt>
            <dd className="num border-b-2 border-terracota font-bold text-verde">{formatarReais(t.aPagar)}</dd>
          </div>
        </dl>
        {d.composicao && (
          // Base da nota fiscal: a agência não emite NF do repasse (decisão 14/12/2026).
          <dl className="mt-4 space-y-1 border-t border-linha pt-3 text-[13px] text-cinza">
            <p className="text-[11px] font-bold uppercase tracking-[0.06em]">Composição do total</p>
            <div className="flex justify-between gap-4">
              <dt>Repasse a fornecedores</dt>
              <dd className="num">{formatarReais(BigInt(d.composicao.repasse))}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>Comissão</dt>
              <dd className="num">{formatarReais(BigInt(d.composicao.comissao))}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>Taxas</dt>
              <dd className="num">{formatarReais(BigInt(d.composicao.taxas))}</dd>
            </div>
          </dl>
        )}
      </section>

      <section className="mt-8">
        <h2 className="mb-2 text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">Parcelas</h2>
        <table className="w-full border-collapse text-[13.5px]">
          <thead>
            <tr className="border-b border-linha text-left text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">
              <th className="py-2 pr-3">Parcela</th>
              <th className="py-2 pr-3">Vencimento</th>
              <th className="py-2 pr-3 text-right">Valor</th>
              <th className="py-2 pl-3">
                Situação em <span className="num">{dataBr(hoje)}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {d.parcelas.map((p) => (
              <tr key={p.numero} className="break-inside-avoid border-b border-linha">
                <td className="num py-2 pr-3 font-medium">
                  {p.numero}/{p.total}
                </td>
                <td className="num py-2 pr-3">{dataBr(p.vencimento)}</td>
                <td className="num py-2 pr-3 text-right">{formatarReais(BigInt(p.valor))}</td>
                <td className="py-2 pl-3">
                  <SituacaoImpressa parcela={atual.get(p.numero)} hoje={hoje} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[12px] text-cinza">
          Situação de cada parcela na data da impressão (<span className="num">{dataBr(hoje)}</span>); os valores e vencimentos são os da emissão.
        </p>
      </section>
    </article>
  );
}

/** Situação atual da parcela do retrato (por número). Vencida em ouro, com borda (a impressão descarta fundos). */
function SituacaoImpressa({ parcela, hoje }: { parcela: ParcelaDaFatura | undefined; hoje: string }) {
  if (!parcela) return <span className="text-cinza">—</span>;
  const s = situacaoDaParcela(parcela, hoje);
  const rotulo = ROTULO_SITUACAO_PARCELA[s];
  if (s === "vencida") return <span className="rounded-[4px] border border-ouro px-1.5 py-0.5 text-[12.5px] font-semibold text-ouro">{rotulo}</span>;
  if (s === "recebida")
    return (
      <span className="text-[12.5px] font-semibold text-verde">
        {rotulo} <span className="num font-normal text-cinza">em {dataBr(parcela.recebidaEm)}</span>
      </span>
    );
  return <span className={s === "cancelada" ? "text-[12.5px] text-cinza line-through" : "text-[12.5px] text-texto"}>{rotulo}</span>;
}

import Link from "next/link";
import { redirect } from "next/navigation";
import { FileText } from "lucide-react";
import { Badge, Card, CardHeader, Eyebrow, PageHeader } from "@/components/ui";
import { Grade } from "@/components/kit";
import { hojeEmCuiaba } from "@/domain/clientes";
import { formatarReais } from "@/domain/dinheiro";
import {
  FATURAS_POR_PAGINA,
  ROTULO_SITUACAO_PARCELA,
  filtroFaturasDaUrl,
  situacaoDaParcela,
  type FiltroFaturas,
  type SituacaoParcela,
} from "@/domain/faturas";
import { formatarDocumento } from "@/domain/venda";
import type { DadosFatura } from "@/server/db/schema";
import {
  listarFaturas,
  obterFatura,
  proximoNumeroFatura,
  vendasParaFaturar,
  type FaturaDetalhe,
  type FaturaLista,
  type ParcelaDaFatura,
} from "@/server/queries/faturas";
import { dataBr, dataCurta } from "../../viagens/formatos";
import { BotaoCancelarFatura, BotaoCorrigirDados } from "./acoes";
import { FiltrosDoArquivo } from "./filtros";
import { FilaParaFaturar } from "./fila";
import { urlDoArquivo } from "./url";

type Params = Record<string, string | string[] | undefined>;

const primeiro = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

const ABAS = [{ valor: "fila" }, { valor: "arquivo" }] as const;
type Aba = (typeof ABAS)[number]["valor"];

const TOM_SITUACAO: Record<SituacaoParcela, "agua" | "ouro" | "verde" | undefined> = { recebida: "agua", cancelada: undefined, vencida: "ouro", vence_hoje: "verde", a_vencer: undefined };

function Situacao({ p, hoje }: { p: ParcelaDaFatura; hoje: string }) {
  const s = situacaoDaParcela(p, hoje);
  return (
    <Badge tom={TOM_SITUACAO[s]}>
      {ROTULO_SITUACAO_PARCELA[s]}
      {s === "recebida" ? ` em ${dataBr(p.recebidaEm)}` : ""}
    </Badge>
  );
}

type DadosDoArquivo = { filtro: FiltroFaturas; linhas: FaturaLista[]; totalLinhas: number; f: FaturaDetalhe | null };

/** Só a aba Arquivo lê as faturas. `?id=` abre a fatura mesmo fora da página filtrada. */
async function carregarArquivo(sp: Params): Promise<DadosDoArquivo> {
  const filtro = filtroFaturasDaUrl(sp);
  const { linhas, totalLinhas } = await listarFaturas(filtro);
  if (linhas.length === 0 && totalLinhas > 0 && filtro.pagina > 1) {
    redirect(urlDoArquivo(filtro, { pagina: Math.ceil(totalLinhas / FATURAS_POR_PAGINA), id: primeiro(sp.id) }));
  }
  const id = primeiro(sp.id) ?? linhas[0]?.id;
  const f = id ? await obterFatura(id) : null;
  return { filtro, linhas, totalLinhas, f };
}

export default async function Pagina({ searchParams }: { searchParams: Promise<Params> }) {
  const sp = await searchParams;
  const pedida = primeiro(sp.aba);
  const aba: Aba = pedida === "fila" || pedida === "arquivo" ? pedida : primeiro(sp.id) ? "arquivo" : "fila";
  // Aviso da emissão que acabou de acontecer (só número: a URL não carrega outro texto).
  const emitida = /^\d{1,9}$/.test(primeiro(sp.emitida) ?? "") ? primeiro(sp.emitida) : null;
  const [vendas, contador, arquivo] = await Promise.all([vendasParaFaturar(), proximoNumeroFatura(), aba === "arquivo" ? carregarArquivo(sp) : null]);

  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader
        title="Faturas"
        subtitle="Cada venda fechada chega aqui para o financeiro emitir a fatura. A numeração segue em sequência, sem buracos."
        right={
          <p className="text-[14px] text-cinza">
            Próxima fatura: <b className="num text-[18px] text-verde">{contador.proximo}</b>
          </p>
        }
      />

      <nav aria-label="Seções de faturas" className="mb-5 flex gap-1 border-b border-linha">
        {ABAS.map((a) => (
          <Link
            key={a.valor}
            href={`/financeiro/faturas?aba=${a.valor}`}
            aria-current={a.valor === aba ? "page" : undefined}
            className={`-mb-px border-b-2 px-4 py-2.5 text-[14px] font-semibold ${a.valor === aba ? "border-verde text-verde" : "border-transparent text-cinza hover:text-texto"}`}
          >
            {a.valor === "fila" ? `Para faturar (${vendas.length})` : "Arquivo"}
          </Link>
        ))}
      </nav>

      {emitida && (
        <p role="status" className="mb-5 rounded-[5px] border border-linha bg-fundo px-4 py-3 text-[14px] font-semibold text-texto">
          Fatura {emitida} emitida.{" "}
          <Link href={`/financeiro/faturas?aba=arquivo&busca=${emitida}`} className="text-verde underline">Ver no Arquivo</Link>
        </p>
      )}
      {arquivo ? <Arquivo {...arquivo} /> : <FilaParaFaturar vendas={vendas} />}
    </div>
  );
}

function Arquivo({ filtro, linhas, totalLinhas, f }: DadosDoArquivo) {
  const paginas = Math.max(1, Math.ceil(totalLinhas / FATURAS_POR_PAGINA));
  const pagina = Math.min(filtro.pagina, paginas);

  return (
    <>
      <FiltrosDoArquivo filtro={filtro} />

      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px] text-cinza">
        <span>
          <b className="num text-texto">{totalLinhas}</b> {totalLinhas === 1 ? "fatura" : "faturas"}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[400px_1fr]">
        <Card className="min-w-0 self-start p-2">
          {linhas.length === 0 ? (
            <p className="px-4 py-6 text-[14px] text-cinza">Nenhuma fatura encontrada.</p>
          ) : (
            <ul>
              {linhas.map((x) => {
                const cancelada = x.canceladaEm !== null;
                return (
                  <li key={x.id}>
                    <Link
                      href={urlDoArquivo(filtro, { id: x.id })}
                      aria-current={x.id === f?.id ? "true" : undefined}
                      className={`block rounded-[5px] px-4 py-3.5 ${x.id === f?.id ? "bg-verde/[0.08]" : "hover:bg-fundo"}`}
                    >
                      <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <span className={`text-[11px] font-bold uppercase tracking-[0.1em] ${cancelada ? "text-cinza" : "text-verde"}`}>
                          Fatura <span className="num">{x.numero}</span> · emitida em {dataCurta(x.emitidaEm)}
                        </span>
                        {cancelada ? <Badge tom="ouro">Cancelada</Badge> : x.complementarDe !== null && <Badge tom="agua">Complementar</Badge>}
                      </span>
                      <span className="mt-0.5 block break-words text-[15px] font-semibold text-texto">{x.nome}</span>
                      <span className="flex flex-wrap items-center justify-between gap-x-3 text-[13px] text-cinza">
                        <span className="min-w-0 break-words">
                          {x.destino} · <span className="num">{x.codigoViagem}</span>
                        </span>
                        <b className={`num ${cancelada ? "text-cinza" : "text-verde"}`}>{formatarReais(x.total)}</b>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {totalLinhas > 0 && (
            <nav aria-label="Páginas do arquivo" className="flex items-center justify-between gap-2 border-t border-linha px-3 pb-1 pt-3 text-[13px] text-cinza">
              <LinkDePagina filtro={filtro} pagina={pagina - 1} ativo={pagina > 1}>Anterior</LinkDePagina>
              <span>
                Página <span className="num">{pagina}</span> de <span className="num">{paginas}</span>
              </span>
              <LinkDePagina filtro={filtro} pagina={pagina + 1} ativo={pagina < paginas}>Próxima</LinkDePagina>
            </nav>
          )}
        </Card>

        {f && <Detalhe key={f.id} f={f} />}
      </div>
    </>
  );
}

function LinkDePagina({ filtro, pagina, ativo, children }: { filtro: FiltroFaturas; pagina: number; ativo: boolean; children: string }) {
  const cls = "rounded-[5px] border px-3 py-1.5 font-semibold";
  if (!ativo) return <span aria-disabled="true" className={`${cls} border-linha text-cinza`}>{children}</span>;
  return (
    <Link href={urlDoArquivo(filtro, { pagina })} className={`${cls} border-[#C9CDD1] bg-white text-texto hover:border-verde hover:text-verde`}>
      {children}
    </Link>
  );
}

function Detalhe({ f }: { f: FaturaDetalhe }) {
  const hoje = hojeEmCuiaba();
  const cancelada = f.canceladaEm !== null;
  const antiga = f.versoes.length > 1;

  return (
    <div className="min-w-0 space-y-5">
      <Card className="p-6">
        <Eyebrow>
          Fatura <span className="num">{f.numero}</span> · {antiga ? `versão ${f.versao} ` : ""}emitida em {dataCurta(f.emitidaEm)} por {f.emitidaPor}
        </Eyebrow>
        <p className="mt-1 break-words text-[16px] font-semibold text-texto">
          {f.dados.nome} <span className="num text-[14px] font-normal text-cinza">· {formatarDocumento(f.dados.documento)}</span>
        </p>
        <p className="mt-0.5 break-words text-[14px] text-cinza">
          {f.dados.destino} · <Link href={`/viagens/${f.viagemId}`} className="num text-verde hover:underline">{f.dados.codigoViagem}</Link> ·{" "}
          <span className="num">{dataBr(f.dados.inicio)} a {dataBr(f.dados.fim)}</span> · {f.dados.forma}
        </p>
        {(f.dados.complementarDe !== undefined || f.dados.substitui !== undefined) && (
          <p className="mt-1 text-[13.5px] text-texto">
            {f.dados.complementarDe !== undefined && (
              <>
                Complementar da fatura <span className="num">{f.dados.complementarDe}</span>: só os itens incluídos depois e a cobrança deles.{" "}
              </>
            )}
            {f.dados.substitui !== undefined && (
              <>
                Substitui a fatura <span className="num">{f.dados.substitui}</span>, cancelada para corrigir nome ou CPF/CNPJ.
              </>
            )}
          </p>
        )}

        {cancelada && (
          <p role="status" className="mt-4 break-words rounded-[5px] border border-ouro bg-ouro/15 px-4 py-3 text-[14px] text-texto">
            <b>Cancelada</b> em <span className="num">{dataCurta(f.canceladaEm!)}</span> por {f.canceladaPor} · Motivo: {f.motivoCancelamento}
            {f.substituidaPor && (
              <>
                {" "}
                · Substituída pela{" "}
                <Link href={`/financeiro/faturas?aba=arquivo&id=${f.substituidaPor.id}`} className="font-semibold text-verde underline">
                  fatura {f.substituidaPor.numero}
                </Link>
              </>
            )}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-start gap-2">
          <Link
            href={`/financeiro/faturas/${f.id}/imprimir`}
            className="inline-flex items-center gap-2 rounded-[5px] border border-[#C9CDD1] bg-white px-3.5 py-2 text-[14px] font-semibold text-texto hover:border-verde hover:text-verde"
          >
            <FileText size={15} /> Baixar PDF
          </Link>
          {!cancelada && (
            <>
              <BotaoCorrigirDados vendaId={f.vendaId} fatura={{ id: f.id, numero: f.numero }} nome={f.dados.nome} documento={f.dados.documento} />
              <BotaoCancelarFatura faturaId={f.id} numero={f.numero} />
            </>
          )}
        </div>

        <div className={`mt-5 grid grid-cols-1 gap-5 border-t border-linha pt-5 ${antiga ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
          <div>
            <Eyebrow>Total a pagar</Eyebrow>
            <p className="num mt-1 text-[24px] font-bold text-verde">{formatarReais(f.totais.aPagar)}</p>
            <dl className="mt-1 space-y-0.5 text-[13px] text-cinza">
              <div className="flex justify-between gap-3">
                <dt>{f.dados.itens ? "Valor da fatura" : "Valor da venda"}</dt>
                <dd className="num">{formatarReais(f.totais.venda)}</dd>
              </div>
              {f.totais.canceladas > 0n && (
                <div className="flex justify-between gap-3">
                  <dt>
                    Parcelas canceladas <span className="num">({f.totais.numerosCancelados})</span>
                  </dt>
                  <dd className="num">− {formatarReais(f.totais.canceladas)}</dd>
                </div>
              )}
            </dl>
          </div>
          <div>
            <Eyebrow>Recebido</Eyebrow>
            <p className="num mt-1 text-[24px] font-bold text-verde">{formatarReais(f.recebido)}</p>
          </div>
          {antiga && (
            <div>
              <Eyebrow>Versões (reemitidas antes de 14/12/2026)</Eyebrow>
              <p className="mt-2 flex flex-wrap gap-x-3 text-[14px]">
                {f.versoes.map((n) => (
                  <Link key={n} href={`/financeiro/faturas/${f.id}/imprimir?versao=${n}`} className="font-semibold text-verde hover:underline">
                    Versão {n}
                  </Link>
                ))}
              </p>
            </div>
          )}
        </div>
      </Card>

      {f.dados.itens && <ItensDaFatura dados={f.dados} />}

      <Card className="pb-2">
        <CardHeader eyebrow="Situação atual das parcelas desta fatura; as baixas são feitas na viagem ou em Lançamentos." title="Cronograma de recebimentos" />
        <div className="overflow-x-auto">
          <Grade
            className="mt-3"
            right={[2]}
            head={["Parcela", "Vencimento", "Valor", "Situação"]}
            rows={f.parcelas.map((p) => [
              <b key="p" className={p.status === "cancelada" ? "font-semibold text-cinza line-through" : "font-semibold"}>
                Parcela {p.numero} de {p.total}
              </b>,
              <span key="v" className="num">{dataBr(p.vencimento)}</span>,
              formatarReais(p.valor),
              <Situacao key="s" p={p} hoje={hoje} />,
            ])}
          />
        </div>
      </Card>
    </div>
  );
}

/** Itens vendidos e a composição (decisão 14/12/2026): o repasse aos fornecedores e a receita da agência. */
function ItensDaFatura({ dados }: { dados: DadosFatura }) {
  const itens = dados.itens!;
  const c = dados.composicao;
  return (
    <Card className="pb-2">
      <CardHeader eyebrow="O que foi vendido, o que vai aos fornecedores e o que fica com a agência (base da nota fiscal)." title="Itens da fatura" />
      <div className="overflow-x-auto">
        <Grade
          className="mt-3"
          right={[1, 2, 3]}
          head={["Serviço", "Vendido", "Repasse", "Comissão"]}
          rows={itens.map((i) => [
            <span key="s">
              <b className="font-semibold">{i.servico}</b>
              <span className="block text-[12.5px] text-cinza">
                {i.tipo === "Taxa" ? "Taxa de roteiro" : i.tipo}
                {i.cidade ? ` · ${i.cidade}` : ""}
              </span>
            </span>,
            formatarReais(BigInt(i.vendido)),
            i.tipo === "Taxa" ? "—" : formatarReais(BigInt(i.repasse)),
            i.tipo === "Taxa" ? "—" : formatarReais(BigInt(i.comissao)),
          ])}
        />
      </div>
      {c && (
        <dl className="mx-6 mb-4 mt-4 grid grid-cols-1 gap-x-8 gap-y-1 border-t border-linha pt-4 text-[13.5px] sm:grid-cols-2">
          <Linha rotulo="Itens" valor={c.itens} />
          <Linha rotulo="Repasse a fornecedores" valor={c.repasse} />
          <Linha rotulo="Taxa de serviço" valor={c.taxaServico} />
          <Linha rotulo="Comissão" valor={c.comissao} />
          <Linha rotulo="Total" valor={dados.total} forte />
          <Linha rotulo="Taxas" valor={c.taxas} />
        </dl>
      )}
    </Card>
  );
}

function Linha({ rotulo, valor, forte }: { rotulo: string; valor: string; forte?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 ${forte ? "font-bold text-texto" : "text-cinza"}`}>
      <dt>{rotulo}</dt>
      <dd className="num">{formatarReais(BigInt(valor))}</dd>
    </div>
  );
}

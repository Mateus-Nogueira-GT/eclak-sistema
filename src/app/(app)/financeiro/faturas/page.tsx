import Link from "next/link";
import { redirect } from "next/navigation";
import { FileText } from "lucide-react";
import { Badge, Card, CardHeader, Eyebrow, PageHeader } from "@/components/ui";
import { Grade } from "@/components/kit";
import { hojeEmCuiaba } from "@/domain/clientes";
import { formatarReais } from "@/domain/dinheiro";
import {
  FATURAS_POR_PAGINA,
  MSG_FATURA_DESATUALIZADA,
  ROTULO_SITUACAO_PARCELA,
  filtroFaturasDaUrl,
  situacaoDaParcela,
  type FiltroFaturas,
  type SituacaoParcela,
} from "@/domain/faturas";
import { formatarDocumento } from "@/domain/venda";
import {
  contarFaturasDesatualizadas,
  listarFaturas,
  obterFatura,
  proximoNumeroFatura,
  vendasParaFaturar,
  type FaturaDetalhe,
  type FaturaLista,
  type ParcelaDaFatura,
} from "@/server/queries/faturas";
import { dataBr, dataCurta } from "../../viagens/formatos";
import { BotaoCancelarFatura, BotaoCorrigirDados, BotaoReemitir } from "./acoes";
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

type DadosDoArquivo = { filtro: FiltroFaturas; linhas: FaturaLista[]; totalLinhas: number; desatualizadas: number; f: FaturaDetalhe | null };

/** Só a aba Arquivo lê as faturas. `?id=` abre a fatura mesmo fora da página filtrada. */
async function carregarArquivo(sp: Params): Promise<DadosDoArquivo> {
  const filtro = filtroFaturasDaUrl(sp);
  const [{ linhas, totalLinhas }, desatualizadas] = await Promise.all([listarFaturas(filtro), contarFaturasDesatualizadas()]);
  if (linhas.length === 0 && totalLinhas > 0 && filtro.pagina > 1) {
    redirect(urlDoArquivo(filtro, { pagina: Math.ceil(totalLinhas / FATURAS_POR_PAGINA), id: primeiro(sp.id) }));
  }
  const id = primeiro(sp.id) ?? linhas[0]?.id;
  const f = id ? await obterFatura(id) : null;
  return { filtro, linhas, totalLinhas, desatualizadas, f };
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

function Arquivo({ filtro, linhas, totalLinhas, desatualizadas, f }: DadosDoArquivo) {
  const paginas = Math.max(1, Math.ceil(totalLinhas / FATURAS_POR_PAGINA));
  const pagina = Math.min(filtro.pagina, paginas);

  return (
    <>
      <FiltrosDoArquivo filtro={filtro} />

      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[13px] text-cinza">
        <span>
          <b className="num text-texto">{totalLinhas}</b> {totalLinhas === 1 ? "fatura" : "faturas"}
        </span>
        {desatualizadas > 0 && (
          <Link href={urlDoArquivo({ situacao: "desatualizadas", pagina: 1 })} className="font-semibold text-verde hover:underline">
            <span className="num">{desatualizadas}</span> {desatualizadas === 1 ? "desatualizada" : "desatualizadas"}
          </Link>
        )}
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
                        {cancelada ? <Badge tom="ouro">Cancelada</Badge> : x.desatualizada && <Badge tom="ouro">Desatualizada</Badge>}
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

  return (
    <div className="min-w-0 space-y-5">
      <Card className="p-6">
        <Eyebrow>
          Fatura <span className="num">{f.numero}</span> · versão {f.versao} emitida em {dataCurta(f.emitidaEm)} por {f.emitidaPor}
        </Eyebrow>
        <p className="mt-1 break-words text-[16px] font-semibold text-texto">
          {f.dados.nome} <span className="num text-[14px] font-normal text-cinza">· {formatarDocumento(f.dados.documento)}</span>
        </p>
        <p className="mt-0.5 break-words text-[14px] text-cinza">
          {f.dados.destino} · <Link href={`/viagens/${f.viagemId}`} className="num text-verde hover:underline">{f.dados.codigoViagem}</Link> ·{" "}
          <span className="num">{dataBr(f.dados.inicio)} a {dataBr(f.dados.fim)}</span> · {f.dados.forma}
        </p>

        {cancelada && (
          <p role="status" className="mt-4 break-words rounded-[5px] border border-ouro bg-ouro/15 px-4 py-3 text-[14px] text-texto">
            <b>Cancelada</b> em <span className="num">{dataCurta(f.canceladaEm!)}</span> por {f.canceladaPor} · Motivo: {f.motivoCancelamento}
          </p>
        )}
        {f.desatualizada && (
          <p role="status" className="mt-4 rounded-[5px] border border-ouro bg-ouro/15 px-4 py-3 text-[14px] text-texto">
            {MSG_FATURA_DESATUALIZADA} Reemita para gerar a versão {f.versoes.length + 1} com o mesmo número.
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-start gap-2">
          {f.desatualizada && <BotaoReemitir faturaId={f.id} />}
          <Link
            href={`/financeiro/faturas/${f.id}/imprimir`}
            className="inline-flex items-center gap-2 rounded-[5px] border border-[#C9CDD1] bg-white px-3.5 py-2 text-[14px] font-semibold text-texto hover:border-verde hover:text-verde"
          >
            <FileText size={15} /> Baixar PDF
          </Link>
          {!cancelada && (
            <>
              <BotaoCorrigirDados vendaId={f.vendaId} faturaId={f.id} nome={f.vendaNome} documento={f.vendaDocumento} />
              <BotaoCancelarFatura faturaId={f.id} numero={f.numero} />
            </>
          )}
        </div>

        <div className="mt-5 grid grid-cols-1 gap-5 border-t border-linha pt-5 sm:grid-cols-3">
          <div>
            <Eyebrow>Total a pagar</Eyebrow>
            <p className="num mt-1 text-[24px] font-bold text-verde">{formatarReais(f.totais.aPagar)}</p>
            <dl className="mt-1 space-y-0.5 text-[13px] text-cinza">
              <div className="flex justify-between gap-3">
                <dt>Valor da venda</dt>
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
          <div>
            <Eyebrow>Versões</Eyebrow>
            <p className="mt-2 flex flex-wrap gap-x-3 text-[14px]">
              {f.versoes.map((n) => (
                <Link key={n} href={`/financeiro/faturas/${f.id}/imprimir?versao=${n}`} className="font-semibold text-verde hover:underline">
                  Versão {n}
                </Link>
              ))}
            </p>
          </div>
        </div>
      </Card>

      <Card className="pb-2">
        <CardHeader eyebrow="Situação atual das parcelas da venda; as baixas são feitas na viagem ou em Lançamentos." title="Cronograma de recebimentos" />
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

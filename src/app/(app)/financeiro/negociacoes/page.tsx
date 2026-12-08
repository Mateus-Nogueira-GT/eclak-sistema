import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { Badge, PageHeader } from "@/components/ui";
import { Grade } from "@/components/kit";
import { formatarReais } from "@/domain/dinheiro";
import { PERFIS_FINANCEIRO } from "@/domain/perfis";
import { ErroAcesso, exigirPerfil } from "@/server/auth";
import { detalheDaConferencia, negociacoesAConferir, nomesDasPessoas, type LinhaConferencia } from "@/server/queries/negociacoes";
import { dataCurta } from "../../viagens/formatos";
import { DetalheDaNegociacao } from "./detalhe";

type Params = Record<string, string | string[] | undefined>;
type Aba = "a_conferir" | "conferidas";

const BASE = "/financeiro/negociacoes";
const primeiro = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

/**
 * Negociações a conferir (spec §7.4), Diretor e financeiros: `?aba=conferidas` mostra as conferidas nos últimos 90
 * dias; `?v=<versão>` abre o detalhe da conferência (comparação, o que a aplicação fez, pendências e "Marcar como
 * conferida").
 */
export default async function Pagina({ searchParams }: { searchParams: Promise<Params> }) {
  try {
    await exigirPerfil(...PERFIS_FINANCEIRO);
  } catch (e) {
    if (e instanceof ErroAcesso) redirect("/sem-acesso");
    throw e;
  }
  const sp = await searchParams;
  const aba: Aba = primeiro(sp.aba) === "conferidas" ? "conferidas" : "a_conferir";
  const v = primeiro(sp.v);

  if (v) {
    const d = await detalheDaConferencia(v);
    if (!d) notFound();
    const nomes = d.aplicacao ? await nomesDasPessoas([...d.aplicacao.passageirosEntram, ...d.aplicacao.passageirosSaem]) : {};
    return (
      <div className="mx-auto max-w-[1180px]">
        <Link href={`${BASE}${d.linha.conferida ? "?aba=conferidas" : ""}`} className="mb-4 inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-verde hover:underline">
          <ArrowLeft size={15} /> Negociações
        </Link>
        <DetalheDaNegociacao d={d} nomes={nomes} />
      </div>
    );
  }

  const linhas = await negociacoesAConferir(aba);
  return (
    <div className="mx-auto max-w-[1280px]">
      <PageHeader
        title="Negociações"
        subtitle="Toda negociação com o cliente aprovada, pelo Diretor ou sem ele, passa por aqui para o financeiro conferir o que mudou na venda. Enquanto a negociação depois da venda não é conferida, a fatura não sai."
      />
      <nav aria-label="Seções de negociações" className="mb-5 flex gap-1 border-b border-linha">
        {(["a_conferir", "conferidas"] as const).map((a) => (
          <Link
            key={a}
            href={a === "a_conferir" ? BASE : `${BASE}?aba=conferidas`}
            aria-current={a === aba ? "page" : undefined}
            className={`-mb-px whitespace-nowrap border-b-2 px-4 py-2.5 text-[14px] font-semibold ${a === aba ? "border-verde text-verde" : "border-transparent text-cinza hover:text-texto"}`}
          >
            {a === "a_conferir" ? `A conferir${aba === "a_conferir" ? ` (${linhas.length})` : ""}` : "Conferidas"}
          </Link>
        ))}
      </nav>
      {linhas.length === 0 ? (
        <p className="border-y border-linha py-8 text-[14.5px] text-cinza">
          {aba === "a_conferir" ? "Nenhuma negociação a conferir." : "Nenhuma negociação conferida nos últimos 90 dias."}
        </p>
      ) : (
        <Lista linhas={linhas} aba={aba} />
      )}
    </div>
  );
}

function Total({ l }: { l: LinhaConferencia }) {
  const para = BigInt(l.totalPara);
  if (l.totalDe === null) return <span>{formatarReais(para)}</span>;
  const de = BigInt(l.totalDe);
  const dif = para - de;
  return (
    <span className="block">
      <span className="block">
        {formatarReais(de)} → {formatarReais(para)}
      </span>
      {dif !== 0n && (
        <span className="block font-semibold text-terracota-forte">
          {dif > 0n ? "+ " : "− "}
          {formatarReais(dif < 0n ? -dif : dif)}
        </span>
      )}
    </span>
  );
}

function Lista({ linhas, aba }: { linhas: LinhaConferencia[]; aba: Aba }) {
  const conferidas = aba === "conferidas";
  return (
    <Grade
      right={[5, 6]}
      head={["Viagem", "Versão", "Aprovação", "Enviada por", "Motivo", "Total ao cliente", "Pendências", ...(conferidas ? ["Conferida"] : []), ""]}
      rows={linhas.map((l) => [
        <span key="v" className="block min-w-[160px]">
          <Link href={`/viagens/${l.viagemId}`} className="num block text-[13px] font-bold text-verde hover:underline">{l.codigo}</Link>
          <span className="block text-texto">{l.cliente}</span>
        </span>,
        <span key="n" className="block whitespace-nowrap">
          <span className="num block font-semibold">V{l.numero}</span>
          <span className="block text-[12.5px] text-cinza">{l.depoisDaVenda ? "Depois da venda" : "Antes da venda"}</span>
        </span>,
        <span key="a" className="block whitespace-nowrap">
          {l.aprovadaAutomaticamente ? "Aprovada sem o Diretor" : "Pelo Diretor"}
          {l.aprovadaEm && <span className="num block text-[12.5px] text-cinza">{dataCurta(l.aprovadaEm)}</span>}
        </span>,
        l.enviadoPor,
        <span key="m" className="line-clamp-3 block min-w-[180px] max-w-[280px] text-[13px]">{l.motivo ?? ""}</span>,
        <span key="t" className="block whitespace-nowrap">
          <Total l={l} />
        </span>,
        l.pendencias > 0 ? (
          <span key="p" className="flex justify-end">
            <Badge tom="ouro">{l.pendencias}</Badge>
          </span>
        ) : (
          <span key="p" className="text-cinza">0</span>
        ),
        ...(conferidas
          ? [
              <span key="c" className="block whitespace-nowrap text-[13px]">
                {l.conferida?.por ?? "Anterior ao registro de conferência"}
                {l.conferida && <span className="num block text-cinza">{dataCurta(l.conferida.em)}</span>}
              </span>,
            ]
          : []),
        <Link key="o" href={`${BASE}?v=${l.versaoId}`} className="whitespace-nowrap text-[13.5px] font-semibold text-verde underline decoration-verde/30 underline-offset-[3px] hover:decoration-verde">
          Abrir
        </Link>,
      ])}
    />
  );
}

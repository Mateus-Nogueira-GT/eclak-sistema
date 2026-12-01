import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/ui";
import { cabecalhoDaViagem } from "@/server/queries/operacao";
import { comparacaoPadrao, compararVersoes } from "@/server/queries/negociacoes";
import { TabelaComparacao } from "../comparacao";

type Params = Record<string, string | string[] | undefined>;

const primeiro = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
/** Número de versão só com dígitos; o resto vira `null` (a query recusa de novo). */
const numero = (v: string | undefined): number | null => (v && /^\d{1,6}$/.test(v) ? Number(v) : null);

/**
 * Comparação de duas versões (spec §7.2), para os cinco perfis: `?de=<n>&para=<n>`. Sem os dois números, a vigente
 * contra a aprovada anterior. O bloco estratégico só chega para a camada estratégica (montado no servidor).
 */
export default async function Pagina({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Params> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const viagem = await cabecalhoDaViagem(id);
  if (!viagem) notFound();
  const pedidoDe = primeiro(sp.de);
  const pedidoPara = primeiro(sp.para);
  let par: { de: number; para: number } | null;
  if (pedidoDe === undefined && pedidoPara === undefined) {
    par = await comparacaoPadrao(id);
  } else {
    const de = numero(pedidoDe);
    const para = numero(pedidoPara);
    if (de === null || para === null) notFound();
    par = { de, para };
  }
  const c = par ? await compararVersoes(id, par.de, par.para) : null;
  if (par && !c) notFound();

  return (
    <div className="mx-auto max-w-[1180px]">
      <Link href={`/viagens/${id}`} className="mb-4 inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-verde hover:underline">
        <ArrowLeft size={15} /> {viagem.codigo} · {viagem.cliente}
      </Link>
      <PageHeader
        title={c ? `Comparar V${c.de.numero} com V${c.para.numero}` : "Comparar versões"}
        subtitle={`${viagem.destino}. Selos “entrou”, “saiu” e “mudou” por item; em laranja, o que mudou de uma versão para a outra.`}
      />
      {c ? (
        <TabelaComparacao c={c} />
      ) : (
        <p className="border-y border-linha py-8 text-[14.5px] text-cinza">
          Esta viagem ainda não tem duas versões aprovadas para comparar.{" "}
          <Link href={`/viagens/${id}`} className="font-semibold text-verde hover:underline">Voltar à viagem</Link>
        </p>
      )}
    </div>
  );
}

import Link from "next/link";
import { Plus } from "lucide-react";
import { ArrowRight } from "lucide-react";
import { Badge, Card, PageHeader, Td, Th } from "@/components/ui";
import { StatusOrcamentoBadge } from "@/components/status-orcamento";
import { formatarReais } from "@/domain/dinheiro";
import { GRUPOS_VIAGENS, ROTULOS_STATUS_ORCAMENTO, agruparViagens, filtroDaListaDeViagens } from "@/domain/viagens";
import { regrasVigentes } from "@/server/queries/regras";
import { consultoresDasViagens, listarOrcamentos } from "@/server/queries/viagens";
import type { OrcamentoLista } from "@/server/queries/viagens";
import { dataBr, pct1 } from "./formatos";
import { Filtros } from "./filtros";

/** Percentuais em texto ("17.2", "19.000"): a < b sem ponto flutuante. */
function margemAbaixo(a: string, b: string): boolean {
  const m = (p: string) => {
    const neg = p.trim().startsWith("-");
    const [i, d = ""] = p.trim().replace("-", "").split(".");
    const v = BigInt(i || "0") * 1000n + BigInt(d.padEnd(3, "0").slice(0, 3));
    return neg ? -v : v;
  };
  return m(a) < m(b);
}

// Consultor e operacional recebem `concluida` no lugar de `recebendo` e `conciliada`.
const TOM_STATUS_VIAGEM: Record<NonNullable<OrcamentoLista["statusViagem"]>["status"], "ouro" | "grafite" | "agua"> = {
  vendida: "agua", em_viagem: "agua", concluida: "agua", recebendo: "ouro", conciliada: "grafite", orcamento: "agua",
};

type Busca = Record<string, string | string[] | undefined>;

export default async function Pagina({ searchParams }: { searchParams: Promise<Busca> }) {
  const sp = await searchParams;
  const filtro = filtroDaListaDeViagens(sp);
  const [lista, consultores] = await Promise.all([listarOrcamentos(filtro), consultoresDasViagens()]);
  // A coluna de preço e margem só existe quando o servidor devolveu a camada estratégica.
  const estrategico = lista.some((l) => l.estrategico !== undefined);
  const colunas = estrategico ? 10 : 7;
  const referenciaPct = estrategico ? (await regrasVigentes()).valores.margemReferenciaPct : null;
  const grupos = agruparViagens(lista);
  // Grupo vazio só aparece quando é o status filtrado.
  const blocos = GRUPOS_VIAGENS.filter((s) => grupos.some((g) => g.status === s) || s === filtro.status).map((s) => ({
    status: s,
    itens: grupos.find((g) => g.status === s)?.itens ?? [],
  }));
  const valoresFiltro = {
    busca: filtro.busca ?? "",
    status: filtro.status ?? "",
    consultor: filtro.consultorId ?? "",
    de: filtro.de ?? "",
    ate: filtro.ate ?? "",
    encerradas: filtro.incluirConciliadas,
  };

  return (
    <div className="mx-auto max-w-[1240px]">
      <PageHeader
        title="Viagens"
        subtitle={`${lista.length} ${lista.length === 1 ? "viagem" : "viagens"}`}
        right={
          <Link href="/viagens/novo" className="inline-flex items-center gap-2 whitespace-nowrap rounded-[5px] bg-verde px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-[#254B5C]">
            <Plus size={16} /> Nova viagem
          </Link>
        }
      />
      <div className="mb-4">
        <Filtros key={JSON.stringify(valoresFiltro)} inicial={valoresFiltro} consultores={consultores} />
      </div>
      {lista.length === 0 && blocos.length === 0 && (
        <Card>
          <div className="py-12 text-center text-[14px] text-cinza">
            Nenhuma viagem encontrada.{" "}
            <Link href="/viagens/novo" className="font-semibold text-verde hover:underline">Criar nova viagem</Link>
          </div>
        </Card>
      )}
      <div className="space-y-8">
        {blocos.map((g) => (
          <section key={g.status}>
            <h2 className="mb-2 text-[12px] font-bold uppercase tracking-[0.06em] text-cinza">{ROTULOS_STATUS_ORCAMENTO[g.status]} · {g.itens.length}</h2>
            <Card>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="border-b border-linha">
                    <tr>
                      <Th className="pl-6">Código</Th>
                      <Th>Cliente</Th>
                      <Th>Destino</Th>
                      <Th>Período</Th>
                      <Th>Consultor</Th>
                      <Th>Status</Th>
                      <Th>Versão aprovada</Th>
                      {estrategico && <Th className="text-right">Preço</Th>}
                      {estrategico && <Th className="text-right">Margem líquida</Th>}
                      {estrategico && <Th className="text-right">Margem planejada × real</Th>}
                    </tr>
                  </thead>
                  <tbody>
                    {g.itens.map((o) => (
                      <tr key={o.id} className="border-b border-linha/70 last:border-0 hover:bg-fundo">
                        <Td className="num pl-6 font-semibold">
                          <Link href={`/viagens/${o.id}`} className="text-texto hover:text-verde">{o.codigo}</Link>
                        </Td>
                        <Td>
                          <Link href={`/clientes/${o.clienteId}`} className="hover:text-verde">{o.cliente}</Link>
                          {o.preCadastro && <Badge tom="ouro" className="ml-2">Pré-cadastro</Badge>}
                        </Td>
                        <Td>{o.destino}</Td>
                        <Td className="num whitespace-nowrap text-[13px]">{dataBr(o.inicio)} a {dataBr(o.fim)}</Td>
                        <Td>{o.consultor}</Td>
                        <Td>
                          {o.statusViagem ? <Badge tom={TOM_STATUS_VIAGEM[o.statusViagem.status]}>{o.statusViagem.rotulo}</Badge> : <StatusOrcamentoBadge status={o.status} />}
                          {o.negociacaoAberta && <Badge tom="terracota" className="ml-2">Negociação aberta</Badge>}
                        </Td>
                        <Td className="num text-cinza">{o.versaoAprovada ? `Versão ${o.versaoAprovada}` : "-"}</Td>
                        {estrategico && (
                          <Td className="num text-right">
                            {o.estrategico === undefined ? "" : "erro" in o.estrategico ? <span className="text-[12.5px] text-cinza">{o.estrategico.erro}</span> : o.estrategico.preco === null ? <span className="text-cinza">-</span> : formatarReais(o.estrategico.preco)}
                          </Td>
                        )}
                        {estrategico && (
                          <Td className="num text-right">
                            {/* Vendida: a margem de hoje (recalculada) não vale; a coluna ao lado mostra planejada × real. */}
                            {o.status === "vendida" || o.estrategico === undefined || "erro" in o.estrategico || o.estrategico.margemPct === null ? <span className="text-cinza">-</span> : pct1(o.estrategico.margemPct)}
                          </Td>
                        )}
                        {estrategico && (
                          <Td className="num whitespace-nowrap text-right">
                            {o.margemVendida === undefined ? (
                              <span className="text-cinza">-</span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5">
                                {pct1(o.margemVendida.planejadaPct)} <ArrowRight size={13} aria-label="para" />
                                {o.margemVendida.realPct === null ? (
                                  <span className="text-cinza">-</span>
                                ) : (
                                  <span className={referenciaPct !== null && margemAbaixo(o.margemVendida.realPct, referenciaPct) ? "rounded-[3px] bg-ouro/30 px-1.5 font-semibold" : ""}>{pct1(o.margemVendida.realPct)}</span>
                                )}
                              </span>
                            )}
                          </Td>
                        )}
                      </tr>
                    ))}
                    {g.itens.length === 0 && (
                      <tr>
                        <td colSpan={colunas} className="py-8 text-center text-[14px] text-cinza">Nenhuma viagem neste status</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          </section>
        ))}
      </div>
    </div>
  );
}

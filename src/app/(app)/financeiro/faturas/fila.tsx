import Link from "next/link";
import { Badge, Card, CardHeader } from "@/components/ui";
import { Grade } from "@/components/kit";
import { formatarReais } from "@/domain/dinheiro";
import { ONDE_RESOLVER_BLOQUEIO, ROTULO_BLOQUEIO_FATURA } from "@/domain/faturas";
import type { VendaParaFaturar } from "@/server/queries/faturas";
import { dataBr, dataCurta } from "../../viagens/formatos";
import { BotaoEmitir } from "./acoes";

/**
 * Cartão "Para faturar": as prontas (com o botão) e as aguardando, cada uma com o motivo e o caminho para resolver.
 * Uma linha por venda; "Complementar" quando a venda já tem fatura e a linha é só do que foi incluído depois.
 */
export function FilaParaFaturar({ vendas }: { vendas: VendaParaFaturar[] }) {
  const prontas = vendas.filter((v) => v.bloqueios.length === 0).length;
  const aguardando = vendas.length - prontas;

  return (
    <Card className="mb-5 pb-2">
      <CardHeader
        title="Vendas para faturar"
        eyebrow={`${prontas} ${prontas === 1 ? "pronta" : "prontas"} · ${aguardando} aguardando`}
      />
      {vendas.length === 0 ? (
        <p className="px-6 pb-5 pt-3 text-[14px] text-cinza">Nenhuma venda aguardando fatura.</p>
      ) : (
        <div className="overflow-x-auto">
          <Grade
            className="mt-3"
            right={[5]}
            head={["Viagem", "Cliente", "Fatura em nome de", "Venda em", "Forma acordada", "Total", ""]}
            rows={vendas.map((v) => [
              <span key="v">
                <b className="font-semibold">{v.destino}</b> · <Link href={`/viagens/${v.viagemId}`} className="num text-verde hover:underline">{v.codigoViagem}</Link>
                {v.complementarDe !== null && (
                  <span className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-cinza">
                    <Badge tom="agua">Complementar</Badge> da fatura <span className="num">{v.complementarDe}</span>: só os itens incluídos depois
                  </span>
                )}
                {v.ultimaCancelada && (
                  <span className="mt-0.5 block text-[12px] text-cinza">
                    Fatura {v.ultimaCancelada.numero} cancelada em {dataCurta(v.ultimaCancelada.canceladaEm)}
                  </span>
                )}
              </span>,
              v.cliente,
              v.faturaNome ?? <span key="n" className="text-cinza">a definir</span>,
              <span key="d" className="num">{dataBr(v.aceiteEm)}</span>,
              `${v.forma}, 1º vencimento ${dataBr(v.primeiroVencimento)}`,
              formatarReais(v.total),
              v.bloqueios.length > 0 ? (
                <span key="e" className="flex flex-col items-end gap-2">
                  {v.bloqueios.map((b) => {
                    const onde = ONDE_RESOLVER_BLOQUEIO[b.motivo](v);
                    return (
                      <span key={b.motivo} className="flex flex-col items-end gap-0.5">
                        <Badge tom="ouro">{ROTULO_BLOQUEIO_FATURA[b.motivo]}</Badge>
                        {b.detalhe && <span className="text-[12px] text-cinza">{b.detalhe}</span>}
                        <Link href={onde.href} className="text-[13px] font-semibold text-verde hover:underline">
                          {onde.rotulo}
                        </Link>
                      </span>
                    );
                  })}
                </span>
              ) : (
                <span key="e" className="flex justify-end">
                  <BotaoEmitir vendaId={v.vendaId} cliente={v.faturaNome ?? v.cliente} total={v.total} complementarDe={v.complementarDe} />
                </span>
              ),
            ])}
          />
        </div>
      )}
    </Card>
  );
}

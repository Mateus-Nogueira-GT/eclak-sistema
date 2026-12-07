import { Bilhete } from "@/components/bilhete";
import { Badge } from "@/components/ui";
import type { VendaOperacional } from "@/server/queries/vendas";
import { noites } from "@/domain/viagens";
import { dataBr } from "../formatos";

type Cabecalho = Pick<VendaOperacional, "id" | "codigo" | "cliente" | "destino" | "inicio" | "fim" | "passageiros" | "consultor" | "rotuloStatus">;

export function BilheteVenda({ v, tom }: { v: Cabecalho; tom: "agua" | "ouro" | "grafite" | "cinza" }) {
  return (
    <Bilhete
      codigo={v.codigo}
      cliente={v.cliente}
      destino={v.destino}
      periodo={`${dataBr(v.inicio)} a ${dataBr(v.fim)}`}
      noites={noites(v.inicio, v.fim)}
      passageiros={v.passageiros.map((nome) => ({ nome }))}
      consultor={v.consultor}
      etapa="aprovacao"
      href={`/viagens/${v.id}`}
      vendida
      right={<Badge tom={tom}>{v.rotuloStatus}</Badge>}
    />
  );
}

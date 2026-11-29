import { Badge } from "@/components/ui";
import { dataCurta } from "../viagens/formatos";

export function SituacaoConferencia({ conferidaEm }: { conferidaEm: Date | null }) {
  return <Badge tom={conferidaEm ? "agua" : "ouro"}>{conferidaEm ? `Conferida pelo financeiro em ${dataCurta(conferidaEm)}` : "Aguardando conferência do financeiro"}</Badge>;
}

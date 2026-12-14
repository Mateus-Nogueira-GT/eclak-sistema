import Link from "next/link";
import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { Eyebrow } from "@/components/ui";
import type { StatusOrcamento } from "@/domain/viagens";

const BOTAO =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[5px] bg-verde px-3.5 py-2 text-[14px] font-semibold text-white hover:bg-[#254B5C]";

const PASSOS = [
  "Cotar os itens (valor e fornecedor)",
  "Enviar para aprovação",
  "Diretor aprova",
  "Proposta ao cliente e aceite",
] as const;

/**
 * O caminho da viagem até a venda, com o passo atual em destaque e o que fazer agora. Compras, Roteiro, Tarefas e
 * Dailies só abrem com a venda fechada: o quadro diz isso, para a barra de etapas cinza não parecer travada.
 */
export function ProximoPasso({
  status,
  temCotados,
  podeAprovar,
  versaoAguardandoId,
  podeFecharVenda,
}: {
  status: StatusOrcamento;
  temCotados: boolean;
  podeAprovar: boolean;
  versaoAguardandoId: string | null;
  podeFecharVenda: boolean;
}) {
  if (status === "vendida") return null;
  const atual = status === "aprovado" ? 3 : status === "aguardando_aprovacao" ? 2 : temCotados ? 1 : 0;

  let texto: string;
  let acao: ReactNode = null;
  if (status === "aguardando_aprovacao") {
    if (podeAprovar) {
      texto = "O pedido está com você. Abra Aprovações para aprovar (ou devolver com comentário). Enquanto aguarda, a viagem fica bloqueada para alteração.";
      acao = <Link href={versaoAguardandoId ? `/aprovacoes?v=${versaoAguardandoId}` : "/aprovacoes"} className={BOTAO}>Aprovar ou devolver</Link>;
    } else {
      texto = "Pedido enviado. Agora é com o Diretor: ele aprova ou devolve com comentário. Enquanto aguarda, a viagem fica bloqueada para alteração.";
    }
  } else if (status === "aprovado") {
    texto = podeFecharVenda
      ? "Aprovado. Gere o PDF da proposta e envie ao cliente. Quando ele responder, clique em \"Registrar resposta do cliente\": com o aceite, a venda é fechada."
      : "Aprovado. Gere o PDF da proposta e envie ao cliente. O aceite do cliente é registrado em Propostas e fecha a venda.";
  } else if (status === "devolvido") {
    texto = "Devolvido pelo Diretor. Veja o comentário em Versões, ajuste e clique em \"Enviar para aprovação\" de novo.";
  } else if (temCotados) {
    texto = "Confira os itens e clique em \"Enviar para aprovação\" (abaixo, ao lado das abas).";
  } else {
    texto = "Em \"Vendas da viagem\", adicione os itens e informe o valor e o fornecedor de cada um (botão \"Cotação\" na linha do item).";
  }

  return (
    <div role="status" className="mb-5 rounded-[5px] border border-linha bg-fundo px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <Eyebrow>Próximo passo</Eyebrow>
          <p className="mt-1 text-[15px] text-texto">{texto}</p>
        </div>
        {acao}
      </div>
      <ol className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
        {PASSOS.map((p, i) => (
          <li key={p} className={`flex items-center gap-1.5 ${i === atual ? "font-bold text-verde" : i < atual ? "text-verde" : "text-cinza"}`}>
            {i < atual ? <Check size={14} strokeWidth={2.6} aria-hidden /> : <span className="num">{i + 1}.</span>}
            {p}
            {i === atual && <span className="sr-only"> (passo atual)</span>}
          </li>
        ))}
      </ol>
      <p className="mt-2 text-[13px] text-cinza">
        Roteiro, Tarefas e Dailies (as mensagens diárias ao cliente durante a viagem) abrem quando a venda é fechada (aceite do cliente). Compras ainda está em construção.
      </p>
    </div>
  );
}

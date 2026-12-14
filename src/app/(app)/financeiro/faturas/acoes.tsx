"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FileText, RefreshCw } from "lucide-react";
import { Botao, Campo, cx, inputCls } from "@/components/ui";
import { formatarReais } from "@/domain/dinheiro";
import { MSG_NADA_MUDOU } from "@/domain/faturas";
import { formatarDocumento } from "@/domain/venda";
import { cancelarFatura, corrigirDadosDaFatura, emitirFatura, reemitirFatura } from "@/server/actions/faturas";
import { useAcao } from "../../viagens/[id]/acao";
import { ErroAcao, marca } from "../lancamentos/baixa";

function Erro({ erro }: { erro: string | null }) {
  if (!erro) return null;
  return (
    <span role="alert" className="mt-1 block text-[12.5px] text-texto">
      {erro}
    </span>
  );
}

/**
 * Emissão em dois passos (revisão 14/12/2026): a numeração não pode ter buracos, então o primeiro clique só pede a
 * confirmação, dizendo se há negociação em andamento (a fatura vai precisar ser reemitida depois). Emitida, diz o número.
 */
export function BotaoEmitir({
  vendaId,
  cliente,
  total,
  negociacaoEmAndamento = false,
}: {
  vendaId: string;
  cliente: string;
  total: bigint;
  negociacaoEmAndamento?: boolean;
}) {
  const acao = useAcao();
  const router = useRouter();
  const [confirmando, setConfirmando] = useState(false);
  return (
    <span className="inline-flex max-w-[320px] flex-col items-end gap-1.5 text-right">
      {negociacaoEmAndamento && (
        <span className="text-[12px] text-texto">
          <b>Negociação em andamento</b> nesta viagem: se for aplicada, a fatura vai precisar ser reemitida.
        </span>
      )}
      {confirmando ? (
        <>
          <span className="text-[12.5px] text-texto">
            Emitir a fatura para {cliente}, {formatarReais(total)}? O número não pode ser desfeito.
          </span>
          <span className="flex gap-1.5">
            <Botao variante="secundario" className="!px-3 !py-1.5 !text-[13px]" disabled={acao.pendente} onClick={() => setConfirmando(false)}>
              Voltar
            </Botao>
            <Botao
              className="!px-3 !py-1.5 !text-[13px]"
              disabled={acao.pendente}
              onClick={() => {
                let numero: number | null = null;
                acao.executar(
                  async () => {
                    const r = await emitirFatura(vendaId);
                    if (r.ok) numero = r.numero;
                    return r;
                  },
                  // A linha sai da fila: o aviso "Fatura N emitida" fica no topo da página.
                  () => router.replace(`/financeiro/faturas?aba=fila${numero !== null ? `&emitida=${numero}` : ""}`, { scroll: false }),
                );
              }}
            >
              <FileText size={14} /> Confirmar emissão
            </Botao>
          </span>
        </>
      ) : (
        <Botao className="!px-3 !py-1.5 !text-[13px]" disabled={acao.pendente} onClick={() => setConfirmando(true)}>
          <FileText size={14} /> Emitir fatura
        </Botao>
      )}
      <Erro erro={acao.erro} />
    </span>
  );
}

export function BotaoReemitir({ faturaId }: { faturaId: string }) {
  const acao = useAcao();
  return (
    <span className="inline-flex flex-col items-end">
      <Botao variante="secundario" disabled={acao.pendente} onClick={() => acao.executar(() => reemitirFatura(faturaId))}>
        <RefreshCw size={15} /> Reemitir
      </Botao>
      <Erro erro={acao.erro} />
    </span>
  );
}

/**
 * Depois de cancelar, a fatura some do filtro "Emitidas"; a URL passa a apontar para ela (mantendo os filtros)
 * para o detalhe continuar nela e mostrar a faixa de cancelada.
 */
function fixarNaUrl(router: ReturnType<typeof useRouter>, faturaId: string) {
  const u = new URL(window.location.href);
  u.searchParams.set("aba", "arquivo");
  u.searchParams.set("id", faturaId);
  router.replace(`${u.pathname}?${u.searchParams.toString()}`, { scroll: false });
}

/** Painel que ocupa a linha inteira de uma barra de botões `flex-wrap`. */
const PAINEL = "basis-full w-full min-w-0 rounded-[5px] border border-linha bg-fundo/60 p-4";

/**
 * "Cancelar fatura" (secundário). Abre o motivo e a confirmação no lugar do botão, ocupando a linha da barra.
 * O número cancelado nunca volta; a venda volta à fila.
 */
export function BotaoCancelarFatura({ faturaId, numero }: { faturaId: string; numero: number }) {
  const router = useRouter();
  const acao = useAcao();
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState("");

  if (!aberto) {
    return (
      <Botao variante="secundario" onClick={() => setAberto(true)}>
        Cancelar fatura
      </Botao>
    );
  }
  return (
    <div className={PAINEL}>
      <p className="text-[14px] text-texto">
        O número <b className="num">{numero}</b> não será usado de novo. A venda volta para Vendas para faturar. Para corrigir nome ou documento, não cancele: corrija e reemita.
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Campo label="Motivo do cancelamento" className="min-w-0 flex-[1_1_220px]">
          <input
            autoFocus
            maxLength={500}
            className={cx(inputCls, marca(acao, "motivo"))}
            value={motivo}
            onChange={(e) => {
              setMotivo(e.target.value);
              acao.limparCampo("motivo");
            }}
            placeholder="Ex.: emitida para a venda errada"
          />
        </Campo>
        <Botao variante="secundario" disabled={acao.pendente} onClick={() => setAberto(false)}>
          Voltar
        </Botao>
        <Botao disabled={acao.pendente} onClick={() => acao.executar(() => cancelarFatura(faturaId, motivo), () => fixarNaUrl(router, faturaId))}>
          Confirmar cancelamento
        </Botao>
      </div>
      <ErroAcao acao={acao} />
    </div>
  );
}

/**
 * Corrige nome e documento da fatura na venda (usado aqui e na ficha da viagem). Sem fatura ativa (`faturaId`
 * nulo) só salva; com ela, "Salvar e reemitir" grava e reemite no mesmo número. Se o nome e o documento já estão
 * como na tela ("Nada mudou", por exemplo depois de um "Salvar"), "Salvar e reemitir" só reemite.
 */
export function FormCorrigirDados({
  vendaId,
  faturaId,
  nome,
  documento,
  onFechar,
}: {
  vendaId: string;
  faturaId: string | null;
  nome: string | null;
  documento: string | null;
  /** Mostra "Voltar" e é chamado depois de salvar. */
  onFechar?: () => void;
}) {
  const router = useRouter();
  const acao = useAcao();
  const [faturaNome, setFaturaNome] = useState(nome ?? "");
  const [faturaDocumento, setFaturaDocumento] = useState(documento ? formatarDocumento(documento.replace(/\D/g, "")) : "");
  const corrigir = () => corrigirDadosDaFatura(vendaId, { faturaNome, faturaDocumento });

  async function salvarEReemitir() {
    const r = await corrigir();
    const alvo = r.ok ? r.faturaId : r.erro === MSG_NADA_MUDOU ? faturaId : null;
    if (!alvo) return r;
    const re = await reemitirFatura(alvo);
    if (re.ok || !r.ok) return re;
    // A correção ficou gravada mesmo com a reemissão recusada: a tela precisa mostrar a fatura desatualizada.
    router.refresh();
    return { ok: false as const, erro: `Dados salvos, mas a fatura não foi reemitida: ${re.erro}` };
  }

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3">
        <Campo label="Fatura em nome de" className="min-w-0 flex-[2_1_240px]">
          <input
            className={cx(inputCls, marca(acao, "faturaNome"))}
            value={faturaNome}
            maxLength={200}
            onChange={(e) => {
              setFaturaNome(e.target.value);
              acao.limparCampo("faturaNome");
            }}
          />
        </Campo>
        <Campo label="CPF ou CNPJ da fatura" className="min-w-0 flex-[1_1_180px]">
          <input
            className={cx(inputCls, "num", marca(acao, "faturaDocumento"))}
            inputMode="numeric"
            value={faturaDocumento}
            onChange={(e) => {
              setFaturaDocumento(e.target.value);
              acao.limparCampo("faturaDocumento");
            }}
            placeholder="Só números ou com pontuação"
          />
        </Campo>
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {onFechar && (
          <Botao variante="secundario" disabled={acao.pendente} onClick={onFechar}>
            Voltar
          </Botao>
        )}
        <Botao variante={faturaId ? "secundario" : "primario"} disabled={acao.pendente} onClick={() => acao.executar(corrigir, onFechar)}>
          Salvar
        </Botao>
        {faturaId && (
          <Botao disabled={acao.pendente} onClick={() => acao.executar(salvarEReemitir, onFechar)}>
            <RefreshCw size={15} /> Salvar e reemitir
          </Botao>
        )}
      </div>
      <ErroAcao acao={acao} />
    </div>
  );
}

/** "Corrigir nome ou documento" no detalhe da fatura: abre o formulário ocupando a linha da barra. */
export function BotaoCorrigirDados(props: { vendaId: string; faturaId: string; nome: string | null; documento: string | null }) {
  const [aberto, setAberto] = useState(false);
  if (!aberto) {
    return (
      <Botao variante="secundario" onClick={() => setAberto(true)}>
        Corrigir nome ou documento
      </Botao>
    );
  }
  return (
    <div className={PAINEL}>
      <FormCorrigirDados {...props} onFechar={() => setAberto(false)} />
    </div>
  );
}

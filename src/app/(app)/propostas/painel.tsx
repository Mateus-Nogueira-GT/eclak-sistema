"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Check, CircleCheck, Send, Undo2 } from "lucide-react";
import { Badge, Botao, BotaoLink, Campo, Card, CardHeader, Eyebrow, Select, cx, inputCls } from "@/components/ui";
import { formatarReais } from "@/domain/dinheiro";
import { rotuloForma } from "@/domain/aprovacoes";
import { formaAceitaNoFechamento } from "@/domain/negociacao";
import { fechamentoSchema } from "@/domain/venda-entrada";
import type { FormaPagamento } from "@/domain/precificacao";
import { fecharVenda, pedirNovaForma, registrarNegociacao } from "@/server/actions/vendas";
import type { PropostaLista } from "@/server/queries/vendas";
import { dataBr, dataCurta } from "../viagens/formatos";
import { useAcao } from "../viagens/[id]/acao";
import { SituacaoConferencia } from "./situacao-conferencia";
import { ROTULO_ESTADO, TOM_ESTADO } from "./estado";

const TIPOS: { valor: FormaPagamento["tipo"]; rotulo: string }[] = [
  { valor: "pix", rotulo: "Pix" },
  { valor: "boleto", rotulo: "Boleto" },
  { valor: "credito", rotulo: "Cartão de crédito" },
  { valor: "cartao_fornecedor", rotulo: "Cartão direto no fornecedor" },
];

/** `hoje` (Cuiabá) vem do servidor: a renderização do cliente não recalcula a data. */
export function Painel({ p, hoje }: { p: PropostaLista; hoje: string }) {
  return (
    <div className="space-y-5">
      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-[13px] text-cinza">
              {p.codigo} · {p.destino} · {dataBr(p.inicio)} a {dataBr(p.fim)} · {p.passageiros.length}{" "}
              {p.passageiros.length === 1 ? "pessoa" : "pessoas"} · Consultor: {p.consultor}
            </p>
            <h2 className="mt-1 text-[20px] font-bold text-texto">{p.cliente}</h2>
          </div>
          <Badge tom={TOM_ESTADO[p.estado]}>{ROTULO_ESTADO[p.estado]}</Badge>
        </div>
        <div className="mt-5 grid grid-cols-1 gap-5 border-t border-linha pt-5 sm:grid-cols-3">
          <div>
            <Eyebrow>Preço aprovado</Eyebrow>
            <p className="num mt-1 text-[22px] font-bold text-verde">{formatarReais(BigInt(p.precoCliente))}</p>
          </div>
          <div>
            <Eyebrow>Forma aprovada</Eyebrow>
            <p className="mt-1 text-[16px] font-semibold text-texto">{p.forma}</p>
          </div>
          <div>
            <Eyebrow>Aprovação da gestão</Eyebrow>
            <p className="mt-1 text-[16px] font-semibold text-texto">
              {p.aprovadoPor ?? "Diretor"}
              {p.aprovadoEm ? `, ${dataCurta(p.aprovadoEm)}` : ""}
            </p>
            <p className="text-[13px] text-cinza">Versão {p.numeroVersao}</p>
          </div>
        </div>
      </Card>

      {p.estado === "aguardando" && <RespostaCliente p={p} hoje={hoje} />}
      {p.estado === "vendida" && <ComFinanceiro p={p} />}
      {p.estado === "ajustes" && (
        <Card className="p-6">
          <CardHeader title="Negociação registrada" eyebrow="A viagem voltou para a precificação. Envie a nova versão como negociação com o cliente." />
          {p.notaCliente && <p className="mx-6 mt-4 border-l border-linha pl-4 text-[15px] text-texto">{p.notaCliente}</p>}
          <p className="px-6 pb-5 pt-4 text-[14px] text-cinza">
            Próximo passo: refazer a precificação. Responsável: {p.consultor}.{" "}
            <BotaoLink href={`/viagens/${p.id}`}>Abrir a viagem</BotaoLink>
          </p>
        </Card>
      )}
    </div>
  );
}

function RespostaCliente({ p, hoje }: { p: PropostaLista; hoje: string }) {
  const router = useRouter();
  const acao = useAcao();
  const [resp, setResp] = useState<"aprovou" | "ajustes">("aprovou");
  const aprovada = p.formaAprovada;

  const [tipo, setTipo] = useState<FormaPagamento["tipo"]>(aprovada.tipo);
  const [parcelas, setParcelas] = useState(aprovada.parcelas);
  const [aceiteEm, setAceiteEm] = useState(hoje);
  const [comprovante, setComprovante] = useState("");
  const [observacao, setObservacao] = useState("");
  const [notaForma, setNotaForma] = useState("");
  const [pedido, setPedido] = useState("");
  const [localErro, setLocalErro] = useState<string | null>(null);

  const umaParcela = tipo === "pix" || tipo === "cartao_fornecedor";
  const qtd = umaParcela ? 1 : parcelas;
  const forma: FormaPagamento = { tipo, parcelas: qtd };
  const diferente = !formaAceitaNoFechamento(forma, aprovada);
  function mudarTipo(v: string) {
    const novo = v as FormaPagamento["tipo"];
    setTipo(novo);
    if (novo === "pix" || novo === "cartao_fornecedor") setParcelas(1);
    setLocalErro(null);
  }

  function confirmar() {
    setLocalErro(null);
    acao.executar(() =>
      fecharVenda(p.id, {
        aceiteEm,
        forma,
        comprovante,
        observacao,
      }),
    );
  }

  /**
   * Forma diferente da aprovada: grava a nova forma (mesmo preço). Se a margem não piora (ex.: aprovado no cartão,
   * cliente paga no Pix) ela é aprovada na hora e a venda fecha no mesmo clique; se piora, vai para o Diretor.
   */
  function confirmarComNovaForma() {
    setLocalErro(null);
    const dados = { aceiteEm, forma, comprovante, observacao };
    const motivo = notaForma.trim().length >= 10 ? notaForma.trim() : `Cliente escolheu pagar em ${rotuloForma(forma)}${notaForma.trim() ? `: ${notaForma.trim()}` : ""}`;
    let foiAoDiretor = false;
    acao.executar(
      async () => {
        // Dados do aceite inválidos: o fechamento devolve os erros dos campos antes de qualquer gravação.
        if (!fechamentoSchema(hoje).safeParse(dados).success) return fecharVenda(p.id, dados);
        const r = await pedirNovaForma(p.id, { forma, motivo });
        if (!r.ok) return r;
        if (r.situacao === "diretor") {
          foiAoDiretor = true;
          return r;
        }
        return fecharVenda(p.id, dados);
      },
      () => {
        if (foiAoDiretor) router.replace(`/propostas?viagem=${p.id}&aviso=forma-diretor`);
      },
    );
  }

  function enviarNegociacao() {
    if (!pedido.trim()) {
      setLocalErro("Escreva o motivo da negociação");
      return;
    }
    setLocalErro(null);
    acao.executar(() => registrarNegociacao(p.id, pedido.trim()));
  }

  const erroGeral = localErro ?? acao.erro;
  const marca = (k: string) => (acao.campos[k] ? "!border-ouro bg-ouro/15" : "");
  const msgCampo = (k: string) =>
    acao.campos[k] ? <span className="mt-1 block text-[12px] text-texto">{acao.campos[k]}</span> : null;

  return (
    <Card>
      <CardHeader title="Resposta do cliente" eyebrow="Registre o aceite ou a negociação com o cliente." />
      <div className="px-6 pb-6 pt-4">
        <div className="grid grid-cols-2 gap-2 sm:max-w-[420px]" role="radiogroup" aria-label="Resposta do cliente">
          {(["aprovou", "ajustes"] as const).map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={resp === r}
              onClick={() => {
                setResp(r);
                setLocalErro(null);
              }}
              className={cx(
                "cursor-pointer rounded-[5px] border px-3 py-2.5 text-[14px] font-semibold transition-colors",
                resp === r ? "border-verde bg-verde/[0.06] text-verde" : "border-[#C9CDD1] text-texto hover:border-verde",
              )}
            >
              {r === "aprovou" ? "Cliente aprovou" : "Registrar negociação"}
            </button>
          ))}
        </div>

        {resp === "ajustes" ? (
          <div className="mt-6">
            <Campo label="Motivo">
              <textarea
                rows={3}
                className={cx(inputCls, marca("motivo"))}
                value={pedido}
                onChange={(e) => setPedido(e.target.value)}
              />
              {msgCampo("motivo")}
            </Campo>
            {erroGeral && (
              <p role="alert" className="mt-3 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13px] text-texto">{erroGeral}</p>
            )}
            <p className="mt-2 text-[13px] text-cinza">A viagem volta para a precificação. A nova versão é aprovada na hora ou vai para o Diretor.</p>
            <Botao className="mt-4" variante="secundario" onClick={enviarNegociacao} disabled={acao.pendente}>
              <Undo2 size={15} /> Registrar negociação
            </Botao>
          </div>
        ) : (
          <>
            <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Campo label="Data do aceite">
                <input type="date" max={hoje} className={cx(inputCls, marca("aceiteEm"))} value={aceiteEm} onChange={(e) => setAceiteEm(e.target.value)} />
                {msgCampo("aceiteEm")}
              </Campo>
              <Campo label="Forma acordada">
                <Select value={tipo} onChange={mudarTipo} className={cx("w-full", diferente && "!border-ouro")}>
                  {TIPOS.map((t) => (
                    <option key={t.valor} value={t.valor}>{t.rotulo}</option>
                  ))}
                </Select>
                {msgCampo("forma")}
              </Campo>
              <Campo label="Parcelas">
                <Select
                  value={String(qtd)}
                  onChange={(v) => setParcelas(Number(v))}
                  className={cx("w-full", umaParcela && "opacity-60")}
                >
                  {(umaParcela ? [1] : Array.from({ length: 10 }, (_, i) => i + 1)).map((o) => (
                    <option key={o} value={o}>{o === 1 ? "À vista" : `${o}x`}</option>
                  ))}
                </Select>
                {msgCampo("parcelas")}
              </Campo>
              <Campo label="Comprovante do aceite" className="sm:col-span-2 lg:col-span-3">
                <input
                  className={cx(inputCls, marca("comprovante"))}
                  placeholder="Descreva onde está o aceite: WhatsApp, e-mail…"
                  value={comprovante}
                  onChange={(e) => setComprovante(e.target.value)}
                />
                {msgCampo("comprovante")}
              </Campo>
            </div>

            {diferente && (
              <div className="mt-4 border-l border-ouro pl-4">
                <p className="text-[14px] text-texto">
                  A forma acordada ({rotuloForma(forma)}) é diferente da aprovada ({p.forma}). O preço continua o mesmo. Se a margem
                  da ECLAK não piorar (por exemplo, aprovado no cartão e o cliente paga no Pix), a venda é confirmada na hora; se piorar,
                  a nova forma vai para o Diretor aprovar antes.
                </p>
                <Campo label="Por que a forma mudou (opcional)" className="mt-3 max-w-[560px]">
                  <textarea
                    rows={2}
                    className={cx(inputCls, marca("motivo"))}
                    value={notaForma}
                    onChange={(e) => setNotaForma(e.target.value)}
                  />
                  {msgCampo("motivo")}
                </Campo>
              </div>
            )}

            <Campo label="Observação para o financeiro" className="mt-5">
              <textarea rows={2} className={cx(inputCls, marca("observacao"))} value={observacao} onChange={(e) => setObservacao(e.target.value)} />
              <span className="mt-1 block text-[13px] text-cinza">Combine aqui o que o financeiro precisa saber: dia de vencimento preferido, fatura em nome de outra pessoa ou empresa.</span>
              {msgCampo("observacao")}
            </Campo>

            <div className="mt-6 grid grid-cols-1 gap-x-8 gap-y-2 border-t border-linha pt-5 text-[14px] text-texto sm:grid-cols-2">
              <p className="text-[13px] text-cinza sm:col-span-2">Ao confirmar, o sistema faz sozinho:</p>
              <p className="flex gap-2"><Check size={16} className="mt-0.5 shrink-0 text-verde" /> Muda a viagem {p.codigo} para Vendida</p>
              <p className="flex gap-2"><Check size={16} className="mt-0.5 shrink-0 text-verde" /> Cria as tarefas da venda e, se o Google Drive estiver ligado, a pasta da viagem no Drive</p>
              <p className="flex gap-2"><Check size={16} className="mt-0.5 shrink-0 text-verde" /> Avisa o financeiro para conferir vencimentos e dados da fatura, mantendo a forma e o meio aprovados</p>
            </div>

            {erroGeral && (
              <p role="alert" className="mt-4 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13px] text-texto">{erroGeral}</p>
            )}
            <div className="mt-6 flex flex-wrap gap-2">
              {diferente ? (
                <Botao onClick={confirmarComNovaForma} disabled={acao.pendente}>
                  <Send size={15} /> Confirmar venda e avisar o financeiro
                </Botao>
              ) : (
                <Botao onClick={confirmar} disabled={acao.pendente}>
                  <Send size={15} /> Confirmar venda e avisar o financeiro
                </Botao>
              )}
            </div>
          </>
        )}
      </div>
    </Card>
  );
}

function ComFinanceiro({ p }: { p: Extract<PropostaLista, { estado: "vendida" }> }) {
  return (
    <Card>
      <CardHeader
        title="Venda registrada"
        eyebrow={p.vendidaEm ? `Registrada em ${dataCurta(p.vendidaEm)}.` : undefined}
      />
      <div className="px-6 pb-6 pt-4">
        <div className="grid grid-cols-1 gap-x-8 gap-y-2 text-[14px] text-texto sm:grid-cols-2">
          <p className="flex gap-2"><CircleCheck size={16} className="mt-0.5 shrink-0 text-agua" /> Viagem {p.codigo} marcada como Vendida</p>
          <p className="flex gap-2"><CircleCheck size={16} className="mt-0.5 shrink-0 text-agua" /> Tarefas da venda criadas</p>
        </div>
        <div className="mt-3"><SituacaoConferencia conferidaEm={p.conferencia.conferidaEm} /></div>
        <div className="mt-5 border-t border-linha pt-4">
          <Link
            href={`/viagens/${p.id}`}
            className="inline-flex items-center gap-1 text-[13.5px] font-semibold text-verde underline decoration-verde/30 underline-offset-[3px] hover:decoration-verde"
          >
            Abrir a viagem
          </Link>
        </div>
      </div>
    </Card>
  );
}

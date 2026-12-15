"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronDown, ChevronUp, FileText, History, Lock, Pencil, Plus, Send } from "lucide-react";
import { Bilhete } from "@/components/bilhete";
import { StatusOrcamentoBadge } from "@/components/status-orcamento";
import { SoGestao, Semaforo } from "@/components/kit";
import { Botao, Card, Eyebrow, Tabs } from "@/components/ui";
import { formatarReais } from "@/domain/dinheiro";
import { FORMA_REFERENCIA } from "@/domain/precificacao";
import type { FichaPrecificacao } from "@/server/queries/viagens";
import { dataBr, doisDigitos, legendaDaVersao, pct1, taxaPorDia } from "../formatos";
import { FormularioOrcamento, type PessoaOpcao } from "../formulario";
import { Avista, Comparacao, PorProduto, Simulador } from "./analises";
import { Envio } from "./envio";
import { RegistrarNegociacao } from "./negociacao";
import { ProximoPasso } from "./proximo-passo";
import type { FornecedorOpcao } from "./formularios";
import { estrategicoOk, Vendas } from "./vendas";
import { Versoes } from "./versoes";

export type Extras = {
  semCompensacaoPct: string | null;
  diasCobertos: string | null;
  limiteDiaria: bigint;
  /** Parâmetros vigentes do semáforo da margem. */
  margemAlvoPct: string;
  margemReferenciaPct: string;
};
type Aba = "vendas" | "comparacao" | "simulador" | "avista" | "produto";

export function Painel({
  ficha,
  pessoas,
  removidos,
  fornecedores,
  extras,
  podeFecharVenda,
  podeAprovar = false,
  modo = "orcamento",
}: {
  ficha: FichaPrecificacao;
  pessoas: PessoaOpcao[];
  removidos: { id: string; nome: string }[];
  fornecedores: FornecedorOpcao[];
  extras: Extras | null;
  podeFecharVenda: boolean;
  /** Diretor: o próximo passo leva direto ao pedido em Aprovações. */
  podeAprovar?: boolean;
  /**
   * `negociacao`: o editor de itens e cotações da viagem vendida com a negociação aberta (spec §7.1), abaixo do
   * bloco "Negociação": sem o bilhete, sem "Alterar viagem", sem o envio comum, o PDF e o próximo passo. Os
   * passageiros e o envio ficam no bloco.
   */
  modo?: "orcamento" | "negociacao";
}) {
  const est = estrategicoOk(ficha);
  const erroEst = ficha.estrategico && "erro" in ficha.estrategico ? ficha.estrategico.erro : null;
  const gestao = Boolean(ficha.estrategico);
  const erroRef = ficha.referenciaErro || erroEst !== null;
  const [aba, setAba] = useState<Aba>("vendas");
  const [editando, setEditando] = useState(false);
  const [versoes, setVersoes] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [detalhe, setDetalhe] = useState(false);
  /** Resposta do último envio de negociação ("Negociação aprovada: V3" / "A negociação foi para o Diretor"). */
  const [aviso, setAviso] = useState<string | null>(null);
  const negociacao = modo === "negociacao";
  function irParaAba(destino: "vendas" | "comparacao") {
    setAba(destino);
    setEnviando(false);
    const abas = document.getElementById("cotacao");
    abas?.focus({ preventScroll: true });
    abas?.scrollIntoView({ block: "start" });
  }

  const aguardando = ficha.status === "aguardando_aprovacao";
  const editavel = !aguardando;
  const versaoAguardandoId = ficha.versoes.find((v) => v.status === "aguardando")?.id ?? null;
  const idsRemovidos = new Set(removidos.map((r) => r.id));
  const temCotados = ficha.itens.some((i) => !i.automatico && i.cotacoes.length > 0);
  const ref = est?.precificacao.porForma[FORMA_REFERENCIA];
  const daVersao = ficha.referencia?.origem === "versao";
  // Gestão: preço do pacote pelo cálculo atual (como hoje); com a versão enviada ou aprovada, o da versão.
  const precoPacote = !daVersao && ref ? ref.preco : null;
  const margem =
    daVersao && ficha.margemDaVersao
      ? { pct: ficha.margemDaVersao.finalPct, reais: BigInt(ficha.margemDaVersao.final) }
      : ref && temCotados
        ? { pct: ref.margemLiquidaPct, reais: ref.margemLiquida }
        : null;

  const abas: { value: Aba; label: string }[] = [
    { value: "vendas", label: "Itens" },
    { value: "comparacao", label: "Comparação de fornecedores" },
    ...(est
      ? ([
          { value: "simulador", label: "Simulador" },
          { value: "avista", label: "Fornecedor à vista" },
          { value: "produto", label: "Por produto" },
        ] as { value: Aba; label: string }[])
      : []),
  ];

  const pdf = ficha.versaoAprovadaId ? (
    <Link href={`/viagens/${ficha.id}/proposta`} className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[5px] bg-verde px-3.5 py-2 text-[14px] font-semibold text-white hover:bg-[#254B5C]">
      <FileText size={15} /> Gerar PDF da proposta
    </Link>
  ) : (
    <Botao variante="secundario" disabled title="O PDF só pode ser gerado depois da aprovação do Diretor">
      <Lock size={15} /> Gerar PDF da proposta
    </Botao>
  );

  return (
    <div>
      {!negociacao && (<>
      <Bilhete
        codigo={ficha.codigo}
        cliente={ficha.cliente}
        destino={ficha.destino}
        periodo={`${dataBr(ficha.inicio)} a ${dataBr(ficha.fim)}`}
        noites={ficha.noites}
        passageiros={ficha.passageiros.map((p) => ({ nome: p.nome, removido: idsRemovidos.has(p.id) }))}
        consultor={ficha.consultor.nome}
        etapa={ficha.status === "aguardando_aprovacao" || ficha.status === "aprovado" ? "aprovacao" : "precificacao"}
        href={`/viagens/${ficha.id}`}
        aoIrParaCotacao={() => irParaAba("comparacao")}
        right={
          <>
            <StatusOrcamentoBadge status={ficha.status} />
            {editavel && (
              <Botao variante="secundario" onClick={() => irParaAba("vendas")}><Plus size={15} /> Lançar cotação</Botao>
            )}
            <Botao variante="secundario" onClick={() => setVersoes((x) => !x)} aria-expanded={versoes}><History size={15} /> Versões</Botao>
            <Botao variante="secundario" onClick={() => setEditando((x) => !x)} disabled={aguardando} title={aguardando ? "Aguardando aprovação: a viagem só pode ser alterada depois que o Diretor decidir." : undefined}>
              <Pencil size={15} /> Alterar viagem
            </Botao>
          </>
        }
      />

      {editando && editavel && (
        <div className="mb-5">
          <FormularioOrcamento
            key={ficha.atualizadoEm}
            clienteId={ficha.clienteId}
            pessoas={pessoas}
            removidos={removidos}
            id={ficha.id}
            atualizadoEm={ficha.atualizadoEm}
            inicial={{ destino: ficha.destino, inicio: ficha.inicio, fim: ficha.fim, observacoes: ficha.observacoes ?? "", passageiros: ficha.passageiros.map((p) => p.id), internacional: ficha.internacional }}
            onFechar={() => setEditando(false)}
          />
        </div>
      )}
      {versoes && <Versoes versoes={ficha.versoes} viagemId={ficha.id} />}
      {removidos.length > 0 && !editando && (
        <p role="status" className="mb-5 rounded-[5px] border border-ouro bg-ouro/15 px-4 py-3 text-[14px] text-texto">
          {removidos.map((r) => r.nome).join(", ")} {removidos.length === 1 ? "saiu" : "saíram"} do cadastro do cliente. Abra &quot;Alterar viagem&quot; para tirar {removidos.length === 1 ? "essa pessoa" : "essas pessoas"} do orçamento.
        </p>
      )}
      <ProximoPasso
        status={ficha.status}
        temCotados={temCotados}
        podeAprovar={podeAprovar}
        versaoAguardandoId={versaoAguardandoId}
        podeFecharVenda={podeFecharVenda}
      />
      {aviso && (
        <p role="status" className="mb-5 rounded-[5px] border border-linha bg-fundo px-4 py-3 text-[14px] font-semibold text-texto">{aviso}</p>
      )}
      </>)}

      <div className={`grid gap-5 ${gestao ? "grid-cols-1 lg:grid-cols-[2fr_1fr]" : "grid-cols-1"}`}>
        {/* Um preço só ao cliente (revisão 14/12/2026): o pacote e a taxa de serviço aparecem como partes dele. */}
        <Card className="p-6">
          <Eyebrow>Preço ao cliente</Eyebrow>
          {ficha.referencia ? (
            <>
              <p className="num mt-1.5 text-[32px] font-bold tracking-tight text-terracota">{formatarReais(BigInt(ficha.referencia.precoCliente))}</p>
              <p className="mt-1 text-[13px] leading-relaxed text-cinza">
                {formatarReais(BigInt(ficha.referencia.porPessoa))} por pessoa · para {doisDigitos(ficha.passageiros.length)} {ficha.passageiros.length === 1 ? "pessoa" : "pessoas"}.{" "}
                {ficha.referencia.origem === "versao"
                  ? `${legendaDaVersao(ficha.status, ficha.referencia.numeroVersao)}. Forma da proposta: ${ficha.referencia.forma}.`
                  : `Cálculo atual, em ${ficha.referencia.forma}. Não inclui aéreo.`}
              </p>
              <dl className="num mt-3 space-y-1 border-t border-linha pt-3 text-[13.5px] text-texto">
                <div className="flex justify-between gap-3">
                  <dt className="text-cinza">Pacote (hotéis, passeios e demais itens)</dt>
                  <dd>{formatarReais(!negociacao && precoPacote !== null ? precoPacote : BigInt(ficha.referencia.precoPacote))}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-cinza">Taxa de serviço da ECLAK ({ficha.dias} {ficha.dias === 1 ? "dia" : "dias"})</dt>
                  <dd>{formatarReais(BigInt(ficha.referencia.taxaServico))}</dd>
                </div>
              </dl>
              {ficha.referencia.opcoes.length > 0 && (
                <ul className="num mt-3 space-y-1 border-t border-linha pt-3 text-[13px] text-texto">
                  <li className="text-cinza">Em outras formas de pagamento:</li>
                  {ficha.referencia.opcoes.map((o) => (
                    <li key={o.rotulo} className="flex justify-between gap-3"><span className="text-cinza">{o.rotulo}</span><span>{formatarReais(BigInt(o.precoCliente))}</span></li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-[12.5px] text-cinza">Orçamento sem caráter de reserva; os valores podem variar conforme as datas.</p>
            </>
          ) : (
            <>
              <p className="mt-1.5 text-[20px] font-bold text-cinza">{erroRef ? "Indisponível" : "A definir"}</p>
              <p className="mt-1 text-[13px] leading-relaxed text-cinza">
                {erroRef ? "Não foi possível calcular o valor com os Parâmetros vigentes. Fale com o Diretor." : "Cote ao menos um item para ver o valor. Não inclui aéreo."}
              </p>
            </>
          )}
        </Card>

        {gestao && (
          <Card className="p-6">
            <div className="flex items-center justify-between gap-2"><Eyebrow>Margem líquida</Eyebrow><SoGestao>Gestão</SoGestao></div>
            {erroEst && !(daVersao && ficha.margemDaVersao) ? (
              <>
                <p className="mt-1.5 text-[20px] font-bold text-cinza">Indisponível</p>
                <p className="mt-1 text-[13px] text-cinza">Não foi possível calcular com os Parâmetros vigentes. Fale com o Diretor.</p>
              </>
            ) : margem ? (
              <>
                <p className="num mt-1.5 text-[26px] font-bold text-verde">{pct1(margem.pct)}</p>
                <p className="num text-[13px] text-cinza">{formatarReais(margem.reais)}{ficha.margemDaVersao ? "" : " em 2x a 6x"}</p>
                {extras && <div className="mt-2"><Semaforo margemPct={margem.pct} alvoPct={extras.margemAlvoPct} referenciaPct={extras.margemReferenciaPct} /></div>}
              </>
            ) : <p className="mt-1.5 text-[20px] font-bold text-cinza">A definir</p>}
          </Card>
        )}
      </div>

      <div className="mb-6 mt-3">
        <Botao variante="fantasma" onClick={() => setDetalhe((x) => !x)} aria-expanded={detalhe}>
          {detalhe ? <ChevronUp size={15} /> : <ChevronDown size={15} />} Ver detalhamento
        </Botao>
        {detalhe && (
          <div className={`mt-3 grid gap-5 ${est && ref ? "grid-cols-1 lg:grid-cols-4" : "grid-cols-1 lg:grid-cols-2"}`}>
            <Card className="p-6">
              <Eyebrow>Taxa de serviço</Eyebrow>
              {ficha.referencia ? (
                <>
                  <p className="num mt-1.5 text-[26px] font-bold text-verde">{formatarReais(BigInt(ficha.referencia.taxaServico))}</p>
                  <p className="num text-[13px] text-cinza">{ficha.dias} {ficha.dias === 1 ? "dia" : "dias"} × {formatarReais(taxaPorDia(BigInt(ficha.referencia.taxaServico), ficha.dias))}</p>
                </>
              ) : <p className="mt-1.5 text-[14px] text-cinza">Sem itens cotados.</p>}
            </Card>
            <Card className="p-6">
              <Eyebrow>Por pessoa</Eyebrow>
              {ficha.referencia ? (
                <>
                  <p className="num mt-1.5 text-[26px] font-bold text-verde">{formatarReais(BigInt(ficha.referencia.porPessoa))}</p>
                  <p className="text-[13px] text-cinza">{doisDigitos(ficha.passageiros.length)} {ficha.passageiros.length === 1 ? "pessoa" : "pessoas"}, preço de apresentação.</p>
                </>
              ) : <p className="mt-1.5 text-[14px] text-cinza">Sem itens cotados.</p>}
            </Card>
            {est && ref && (
              <>
                <Card className="p-6">
                  <div className="flex items-center justify-between gap-2"><Eyebrow>Compensação</Eyebrow><SoGestao>Gestão</SoGestao></div>
                  {temCotados ? (
                    <>
                      <p className="num mt-1.5 text-[26px] font-bold text-verde">{formatarReais(ref.compensacao)}</p>
                      <p className="text-[13px] text-cinza">{extras?.semCompensacaoPct ? `Só com as regras por item a viagem rende ${pct1(extras.semCompensacaoPct)}.` : "Diferença entre o preço e a soma das vendas por item."}</p>
                    </>
                  ) : <p className="mt-1.5 text-[14px] text-cinza">Sem itens cotados.</p>}
                </Card>
                <Card className="p-6">
                  <div className="flex items-center justify-between gap-2"><Eyebrow>Custo fixo pago</Eyebrow><SoGestao>Gestão</SoGestao></div>
                  {temCotados ? (
                    <>
                      <p className="num mt-1.5 text-[26px] font-bold text-verde">{extras?.diasCobertos ? `${extras.diasCobertos.replace(".", ",")} dias` : "-"}</p>
                      <p className="text-[13px] text-cinza">Mínimo sem autorização: {formatarReais(ref.preco)}.</p>
                    </>
                  ) : <p className="mt-1.5 text-[14px] text-cinza">Sem itens cotados.</p>}
                </Card>
              </>
            )}
          </div>
        )}
      </div>

      {aguardando && (
        <p className="mb-3 rounded-[5px] border border-ouro bg-ouro/15 px-4 py-3 text-[14px] text-texto">
          Você pode comparar as cotações existentes.{" "}
          {podeAprovar ? (
            <>Para liberar a edição, abra o pedido em{" "}<Link className="font-semibold underline" href={versaoAguardandoId ? `/aprovacoes?v=${versaoAguardandoId}` : "/aprovacoes"}>Aprovações</Link> e decida se aprova ou devolve o orçamento.</>
          ) : (
            "Para adicionar ou editar, aguarde a decisão do Diretor."
          )}
        </p>
      )}
      <div id="cotacao" tabIndex={-1} role="region" aria-label="Abas de itens e cotações" className="mb-4 flex scroll-mt-40 flex-wrap items-center justify-between gap-x-4 gap-y-3">
        {/* Trocar de aba fecha o painel de envio, para ele não aparecer em cima do conteúdo da aba. */}
        <Tabs value={aba} onChange={(x) => { setAba(x); setEnviando(false); }} options={abas} />
        {!negociacao && <div className="flex flex-wrap gap-2">
          {!aguardando && (
            <Botao
              variante={ficha.status === "aprovado" ? "secundario" : undefined}
              title={ficha.status === "aprovado" ? "Já aprovado. Use só se mudar algo e precisar de uma nova versão." : undefined}
              onClick={() => {
                const abrir = !enviando;
                setEnviando(abrir);
                // O painel abre abaixo das abas, muitas vezes fora da tela: rola até ele.
                if (abrir) setTimeout(() => document.getElementById("envio")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
              }}
              aria-expanded={enviando}
            ><Send size={15} /> {ficha.status === "aprovado" ? "Enviar nova versão" : "Enviar para aprovação"}</Botao>
          )}
          {ficha.status === "aprovado" && podeFecharVenda && (
            <Link href={`/propostas?viagem=${ficha.id}`} className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-[5px] border border-[#C9CDD1] bg-white px-3.5 py-2 text-[14px] font-semibold text-texto hover:border-verde hover:text-verde">
              Registrar resposta do cliente
            </Link>
          )}
          {ficha.status === "aprovado" && <RegistrarNegociacao viagemId={ficha.id} />}
          {pdf}
        </div>}
      </div>

      {enviando && !aguardando && !negociacao && (
        <div id="envio" className="scroll-mt-28"><Envio key={ficha.atualizadoEm} ficha={ficha} onFechar={() => setEnviando(false)}
          onEnviado={setAviso}
          irParaItens={() => { setEnviando(false); setAba("vendas"); }}
        /></div>
      )}

      {aba === "vendas" && <Vendas ficha={ficha} fornecedores={fornecedores} limiteDiaria={extras?.limiteDiaria ?? null} editavel={editavel} />}
      {aba === "comparacao" && <Comparacao ficha={ficha} editavel={editavel} fornecedores={fornecedores} />}
      {est && aba === "simulador" && <Simulador ficha={ficha} est={est} />}
      {est && aba === "avista" && <Avista est={est} />}
      {est && aba === "produto" && <PorProduto ficha={ficha} est={est} />}
    </div>
  );
}

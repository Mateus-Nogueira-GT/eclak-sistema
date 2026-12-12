"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronDown, ChevronUp, FileText, History, Lock, Pencil, Send } from "lucide-react";
import { Bilhete } from "@/components/bilhete";
import { StatusOrcamentoBadge } from "@/components/status-orcamento";
import { SoGestao, Semaforo } from "@/components/kit";
import { Botao, Card, Eyebrow, Tabs } from "@/components/ui";
import { formatarReais } from "@/domain/dinheiro";
import { FORMA_REFERENCIA } from "@/domain/precificacao";
import type { StatusOrcamento } from "@/domain/viagens";
import type { FichaPrecificacao } from "@/server/queries/viagens";
import { dataBr, doisDigitos, legendaDaVersao, pct1, taxaPorDia } from "../formatos";
import { FormularioOrcamento, type PessoaOpcao } from "../formulario";
import { Avista, Comparacao, PorProduto, Simulador } from "./analises";
import { Envio } from "./envio";
import { RegistrarNegociacao } from "./negociacao";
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

const PROXIMO_PASSO: Record<StatusOrcamento, string> = {
  em_edicao: "Confira as cotações e envie para aprovação. Responsável: Consultor.",
  aguardando_aprovacao: "Pedido enviado. O Diretor aprova ou devolve com comentário. Responsável: Diretor.",
  aprovado: "Proposta liberada. Gere o PDF e envie ao cliente. Responsável: Consultor.",
  devolvido: "Devolvido pelo Diretor. Veja o comentário em Versões, ajuste e envie de novo. Responsável: Consultor.",
  vendida: "Venda fechada. Acompanhe recebimentos e pagamentos a fornecedores. Responsável: Financeiro.",
};

export function Painel({
  ficha,
  pessoas,
  removidos,
  fornecedores,
  extras,
  podeFecharVenda,
  modo = "orcamento",
}: {
  ficha: FichaPrecificacao;
  pessoas: PessoaOpcao[];
  removidos: { id: string; nome: string }[];
  fornecedores: FornecedorOpcao[];
  extras: Extras | null;
  podeFecharVenda: boolean;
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
  /** Cotação, na barra de etapas: abre a comparação de fornecedores e rola até as abas. */
  function irParaCotacao() {
    setAba("comparacao");
    document.getElementById("cotacao")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const aguardando = ficha.status === "aguardando_aprovacao";
  const editavel = !aguardando;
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
    { value: "vendas", label: "Vendas da viagem" },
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
        aoIrParaCotacao={irParaCotacao}
        right={
          <>
            <StatusOrcamentoBadge status={ficha.status} />
            <Botao variante="secundario" onClick={() => setVersoes((x) => !x)} aria-expanded={versoes}><History size={15} /> Versões</Botao>
            <Botao variante="secundario" onClick={() => setEditando((x) => !x)} disabled={aguardando} title={aguardando ? "Aguardando aprovação. Peça ao Diretor para devolver antes de alterar." : undefined}>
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
      {aguardando && (
        <p role="status" className="mb-5 rounded-[5px] border border-linha bg-fundo px-4 py-3 text-[14px] text-texto">
          Orçamento aguardando aprovação. Peça ao Diretor para devolver antes de alterar.
        </p>
      )}
      {aviso && (
        <p role="status" className="mb-5 rounded-[5px] border border-linha bg-fundo px-4 py-3 text-[14px] font-semibold text-texto">{aviso}</p>
      )}
      </>)}

      <div className={`grid gap-5 ${gestao ? "grid-cols-1 lg:grid-cols-3" : "grid-cols-1 lg:grid-cols-2"}`}>
        <Card className="p-6">
          <Eyebrow>Preço do pacote</Eyebrow>
          {ficha.referencia ? (
            <>
              <p className="num mt-1.5 text-[26px] font-bold text-verde">{formatarReais(precoPacote ?? BigInt(ficha.referencia.precoPacote))}</p>
              <p className="mt-1 text-[13px] leading-relaxed text-cinza">
                {ficha.referencia.origem === "versao"
                  ? legendaDaVersao(ficha.status, ficha.referencia.numeroVersao)
                  : negociacao
                    ? "Estimativa nos itens atuais. Em 2x a 6x. Não inclui aéreo."
                    : "Em 2x a 6x. Não inclui aéreo."}
              </p>
            </>
          ) : (
            <>
              <p className="mt-1.5 text-[20px] font-bold text-cinza">{erroRef ? "Indisponível" : "A definir"}</p>
              <p className="mt-1 text-[13px] leading-relaxed text-cinza">
                {erroRef ? "Não foi possível calcular o valor com os Parâmetros vigentes. Fale com o Diretor." : "Cote ao menos um item para ver o valor."}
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

        <Card className="p-6">
          <Eyebrow>Preço de apresentação</Eyebrow>
          {ficha.referencia ? (
            <>
              <p className="num mt-1.5 text-[32px] font-bold tracking-tight text-terracota">{formatarReais(BigInt(ficha.referencia.precoCliente))}</p>
              <p className="mt-1 text-[13px] leading-relaxed text-cinza">
                {formatarReais(BigInt(ficha.referencia.porPessoa))} por pessoa · para {doisDigitos(ficha.passageiros.length)} {ficha.passageiros.length === 1 ? "pessoa" : "pessoas"}. Orçamento sem caráter de reserva; os valores podem variar conforme as datas.
              </p>
              {ficha.referencia.opcoes.length > 0 ? (
                <ul className="num mt-3 space-y-1 border-t border-linha pt-3 text-[13px] text-texto">
                  {ficha.referencia.opcoes.map((o) => (
                    <li key={o.rotulo} className="flex justify-between gap-3"><span className="text-cinza">{o.rotulo}</span><span>{formatarReais(BigInt(o.precoCliente))}</span></li>
                  ))}
                </ul>
              ) : ficha.referencia.origem === "versao" ? (
                <p className="mt-3 border-t border-linha pt-3 text-[13px] text-texto">Forma da proposta: {ficha.referencia.forma}</p>
              ) : null}
            </>
          ) : (
            <>
              <p className="mt-1.5 text-[20px] font-bold text-cinza">{erroRef ? "Indisponível" : "A definir"}</p>
              <p className="mt-1 text-[13px] leading-relaxed text-cinza">
                {erroRef
                  ? "Não foi possível calcular o valor com os Parâmetros vigentes. Fale com o Diretor."
                  : "Cote ao menos um item para ver o valor. Orçamento sem caráter de reserva; os valores podem variar conforme as datas. Não inclui aéreo."}
              </p>
            </>
          )}
        </Card>
      </div>

      {!gestao && !negociacao && (
        <div className="mt-5 rounded-[5px] border border-linha bg-fundo px-4 py-3">
          <Eyebrow>Próximo passo</Eyebrow>
          <p className="mt-1 text-[15px] text-texto">{PROXIMO_PASSO[ficha.status]}</p>
          <p className="mt-1 text-[13px] text-cinza">O preço é calculado pelo sistema e conferido pelo Diretor.</p>
        </div>
      )}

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

      <div id="cotacao" className="mb-4 flex scroll-mt-28 flex-wrap items-center justify-between gap-x-4 gap-y-3">
        {/* Trocar de aba fecha o painel de envio, para ele não aparecer em cima do conteúdo da aba. */}
        <Tabs value={aba} onChange={(x) => { setAba(x); setEnviando(false); }} options={abas} />
        {!negociacao && <div className="flex flex-wrap gap-2">
          {!aguardando && (
            <Botao onClick={() => setEnviando((x) => !x)} aria-expanded={enviando}><Send size={15} /> Enviar para aprovação</Botao>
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
        <Envio key={ficha.atualizadoEm} ficha={ficha} onFechar={() => setEnviando(false)}
          onEnviado={setAviso}
          irParaItens={() => { setEnviando(false); setAba("vendas"); }}
        />
      )}

      {aba === "vendas" && <Vendas ficha={ficha} fornecedores={fornecedores} limiteDiaria={extras?.limiteDiaria ?? null} editavel={editavel} />}
      {aba === "comparacao" && <Comparacao ficha={ficha} editavel={editavel} fornecedores={fornecedores} />}
      {est && aba === "simulador" && <Simulador ficha={ficha} est={est} />}
      {est && aba === "avista" && <Avista est={est} />}
      {est && aba === "produto" && <PorProduto ficha={ficha} est={est} />}
    </div>
  );
}

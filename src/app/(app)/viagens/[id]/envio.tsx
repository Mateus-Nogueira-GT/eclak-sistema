"use client";

import { useRef, useState } from "react";
import { Send } from "lucide-react";
import { Botao, Campo, Card, CardHeader, Select, inputCls } from "@/components/ui";
import { formatarReais } from "@/domain/dinheiro";
import { MSG_SEM_ITEM_COTADO, formaDoRotulo, msgSemCotacao } from "@/domain/aprovacoes";
import type { TipoVersao } from "@/domain/negociacao";
import { FORMAS_SIMULADOR, FORMA_REFERENCIA, INDICES_FORMAS_PROPOSTA, type FormaPagamento } from "@/domain/precificacao";
import { MSG_MOTIVO_NEGOCIACAO } from "@/domain/venda-entrada";
import { enviarParaAprovacao, type ResultadoEnvio } from "@/server/actions/aprovacoes";
import type { FichaPrecificacao } from "@/server/queries/viagens";
import { reaisParaCampo, textoDaNegociacao } from "../formatos";
import { useAcao } from "./acao";
import { estrategicoOk } from "./vendas";

const TIPOS: { valor: TipoVersao; rotulo: string }[] = [
  { valor: "negociacao_cliente", rotulo: "Negociação com o cliente" },
  { valor: "revisao_interna", rotulo: "Revisão interna" },
];

/** Valor da opção "manter a forma vigente" no seletor. */
const MANTER = "manter";

/**
 * Painel de envio: tipo (negociação com o cliente ou revisão interna), motivo, valor negociado (só na negociação),
 * forma de pagamento, preço sugerido (só para a camada estratégica, só na revisão interna: na negociação o servidor
 * o ignora) e o que mudou nesta versão.
 * - `depoisDaVenda`: negociação da viagem vendida; o tipo é sempre negociação (o servidor força).
 * - `ficha.formaVigente` (a da venda, ou a aprovada): oferecida como "Manter a forma …" e enviada exatamente como
 *   está. Na negociação ela vem pré-marcada: um envio só de desconto não troca a forma (nem replaneja as parcelas).
 * - `onEnviado`: na negociação, a frase da resposta ("Negociação aprovada: V3" ou "A negociação foi para o
 *   Diretor"); na revisão interna, `null`. Nenhum número de margem ou limite chega aqui.
 */
export function Envio({
  ficha,
  onFechar,
  onEnviado,
  depoisDaVenda = false,
  bloqueioExtra = null,
  irParaItens,
}: {
  ficha: FichaPrecificacao;
  onFechar: () => void;
  onEnviado?: (texto: string | null) => void;
  depoisDaVenda?: boolean;
  /** Outro motivo que impede o envio (na negociação: passageiros marcados e ainda não salvos). */
  bloqueioExtra?: string | null;
  /** Leva à aba "Vendas da viagem" (para cotar os itens), fechando o painel. */
  irParaItens?: () => void;
}) {
  const est = estrategicoOk(ficha);
  const a = useAcao();
  // A forma vigente vem só como rótulo; o inverso dá o objeto exato que ela tem (tipo, parcelas, antecipação).
  const rotuloVigente = ficha.formaVigente;
  const vigente = rotuloVigente ? formaDoRotulo(rotuloVigente) : null;
  const [tipo, setTipo] = useState<TipoVersao>(depoisDaVenda ? "negociacao_cliente" : ficha.tipoSugerido);
  const primeiroEnvio = !depoisDaVenda && ficha.versoes.length === 0 && ficha.tipoSugerido === "revisao_interna";
  const [motivo, setMotivo] = useState(ficha.motivoSugerido ?? "");
  const [valorNegociado, setValorNegociado] = useState("");
  const [forma, setForma] = useState(vigente && (depoisDaVenda || ficha.tipoSugerido === "negociacao_cliente") ? MANTER : String(FORMA_REFERENCIA));
  const [parcelas, setParcelas] = useState("4");
  const [preco, setPreco] = useState("");
  const [precoMexido, setPrecoMexido] = useState(false);
  // O clique que dá foco ao campo de preço não pode desfazer a seleção (no Safari, o mouseup a desfaz).
  const acabouDeFocar = useRef(false);
  const [alteracao, setAlteracao] = useState("");
  const [localErro, setLocalErro] = useState<string | null>(null);
  // Cobrança à parte (revisão 11/12/2026): sugerida quando a negociação só inclui itens.
  const [aParte, setAParte] = useState(depoisDaVenda && ficha.soInclusao);
  const [aParteTipo, setAParteTipo] = useState<"pix" | "boleto" | "credito">("pix");
  const [aParteParcelas, setAParteParcelas] = useState("1");
  const [aParteVenc, setAParteVenc] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  });

  const negociacao = tipo === "negociacao_cliente";
  const cotados = ficha.itens.filter((i) => !i.automatico && i.cotacoes.length > 0).length;
  // Sem cotação, o sistema não tem custo para calcular o preço: o envio fica parado até cada item ter valor e fornecedor.
  const semItens = ficha.itens.filter((i) => !i.automatico).length === 0;
  const bloqueioItens =
    cotados === 0
      ? semItens
        ? "Para enviar, adicione os itens da viagem e informe o valor e o fornecedor de cada um."
        : `${MSG_SEM_ITEM_COTADO}: informe o valor e o fornecedor de cada item (botão "Cotação" na linha do item).`
      : ficha.itensSemCotacao.length > 0
        ? `${msgSemCotacao(ficha.itensSemCotacao[0].servico)}: informe o valor e o fornecedor (botão "Cotação" na linha do item) ou remova o item.`
        : null;
  const bloqueio = bloqueioItens ?? bloqueioExtra;

  const boleto = forma === "boleto";
  const manter = forma === MANTER && vigente !== null;
  // Sem custo (nada cotado), o cálculo dá zero: o campo fica vazio em vez de "0,00", para o número digitado não grudar no zero.
  const precoDaForma = est && !boleto && !manter ? est.precificacao.porForma[Number(forma)].preco : 0n;
  const sugerido = precoDaForma > 0n ? reaisParaCampo(precoDaForma) : "";
  const campoPreco = precoMexido ? preco : sugerido;

  function montarForma(): FormaPagamento {
    if (manter && vigente) return { ...vigente };
    if (boleto) return { tipo: "boleto", parcelas: Number(parcelas) };
    const f = FORMAS_SIMULADOR[Number(forma)].forma;
    return { ...f };
  }

  function enviar(confirmaMargemNegativa = false) {
    setLocalErro(null);
    if (negociacao && motivo.trim().length < 10) {
      setLocalErro(MSG_MOTIVO_NEGOCIACAO);
      return;
    }
    // Na negociação, o motivo diz o porquê; "o que mudou" é opcional. Na primeira versão não há o que mudou.
    if (!negociacao && ficha.versoes.length > 0 && alteracao.trim().length < 3) {
      setLocalErro("Conte o que mudou nesta versão (mínimo de 3 caracteres)");
      return;
    }
    if (boleto && !(Number.isInteger(Number(parcelas)) && Number(parcelas) >= 1)) {
      setLocalErro("Parcelas inválidas");
      return;
    }
    if (aParte && (!aParteVenc || !(Number.isInteger(Number(aParteParcelas)) && Number(aParteParcelas) >= 1))) {
      setLocalErro("Informe o vencimento e as parcelas da cobrança à parte");
      return;
    }
    // Sem preço digitado, o servidor calcula pela fórmula na forma escolhida. Na negociação, só o valor negociado.
    const enviarPreco = !negociacao && est && precoMexido && preco.trim() ? preco : null;
    let resposta: ResultadoEnvio | null = null;
    a.executar(
      async () => {
        const r = await enviarParaAprovacao(ficha.id, {
          forma: montarForma(),
          preco: enviarPreco,
          alteracao: alteracao.trim(),
          tipo,
          motivo: negociacao ? motivo.trim() : null,
          valorNegociado: negociacao && !aParte && valorNegociado.trim() ? valorNegociado.trim() : null,
          aParte: aParte
            ? { forma: { tipo: aParteTipo, parcelas: aParteTipo === "pix" ? 1 : Number(aParteParcelas) }, vencimento: aParteVenc }
            : null,
          confirmaMargemNegativa,
        });
        if (r.ok) resposta = r;
        return r;
      },
      () => {
        const r = resposta as ResultadoEnvio | null;
        onEnviado?.(negociacao && r ? textoDaNegociacao(r.situacao, r.numero) : null);
        onFechar();
      },
    );
  }

  const erroGeral = localErro ?? a.erro;
  // O servidor recusou por margem negativa: o envio pede confirmação ("Enviar mesmo assim").
  const margemNegativa = !localErro ? (a.campos.margemNegativa ?? null) : null;
  const marca = (k: string, local = false) => (a.campos[k] || local ? "!border-ouro bg-ouro/15" : "");
  const msgCampo = (k: string) => (a.campos[k] ? <span className="mt-1 block text-[12px] text-texto">{a.campos[k]}</span> : null);
  return (
    <Card className="mb-5 pb-6">
      <CardHeader
        eyebrow={negociacao ? "A negociação é aprovada na hora ou vai para o Diretor." : "O Diretor recebe o pedido com o que foi precificado agora."}
        title={depoisDaVenda ? "Enviar negociação" : "Enviar para aprovação"}
      />
      {bloqueio && (
        <div role="status" className="mx-6 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13.5px] text-texto">
          <span>{bloqueio}</span>
          {bloqueioItens && irParaItens && (
            <button type="button" onClick={irParaItens} className="cursor-pointer font-semibold text-verde underline">Ir para Vendas da viagem</button>
          )}
        </div>
      )}
      <div className="mt-4 grid grid-cols-1 gap-4 px-6 sm:grid-cols-2 lg:grid-cols-4">
        <Campo label="Tipo" className="lg:col-span-2">
          {depoisDaVenda ? (
            <p className="py-2 text-[14px] font-semibold text-texto">Negociação com o cliente</p>
          ) : primeiroEnvio ? (
            // Primeiro envio (revisão 14/12/2026): o tipo não se aplica; vai como revisão interna.
            <p className="py-2 text-[14px] font-semibold text-texto">Primeiro envio ao Diretor</p>
          ) : (
            <Select value={tipo} onChange={(v) => { setTipo(v as TipoVersao); a.limparCampo("tipo"); }} className="w-full">
              {TIPOS.map((t) => <option key={t.valor} value={t.valor}>{t.rotulo}</option>)}
            </Select>
          )}
          {msgCampo("tipo")}
          {!depoisDaVenda && !primeiroEnvio && (
            <span className="mt-1 block text-[12.5px] text-cinza">
              Revisão interna: ajuste feito pela equipe, antes de o cliente ver. Negociação com o cliente: o cliente pediu mudança na proposta.
            </span>
          )}
        </Campo>
        {depoisDaVenda && (
          <div className="sm:col-span-2 lg:col-span-4 rounded-[5px] border border-linha bg-fundo/60 px-4 py-3">
            <label className="flex items-center gap-2 text-[14px] font-semibold text-texto">
              <input type="checkbox" checked={aParte} onChange={(e) => { setAParte(e.target.checked); a.limparCampo("aParte"); }} />
              Cobrar a diferença à parte
            </label>
            <p className="mt-1 text-[13px] text-cinza">
              Só para incluir itens: as parcelas já combinadas não mudam e a diferença vira uma cobrança nova. O preço dos itens já vendidos fica o mesmo.
            </p>
            {aParte && (
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Campo label="Forma da cobrança">
                  <Select value={aParteTipo} onChange={(v) => { setAParteTipo(v as "pix" | "boleto" | "credito"); if (v === "pix") setAParteParcelas("1"); }} className="w-full">
                    <option value="pix">Pix</option>
                    <option value="boleto">Boleto</option>
                    <option value="credito">Cartão de crédito</option>
                  </Select>
                </Campo>
                {aParteTipo !== "pix" && (
                  <Campo label="Parcelas">
                    <input inputMode="numeric" className={inputCls} value={aParteParcelas} onChange={(e) => setAParteParcelas(e.target.value)} />
                  </Campo>
                )}
                <Campo label="Vencimento">
                  <input type="date" className={inputCls} value={aParteVenc} onChange={(e) => setAParteVenc(e.target.value)} />
                </Campo>
              </div>
            )}
            {msgCampo("aParte")}
          </div>
        )}
        {negociacao && !aParte && (
          <Campo label="Valor negociado com o cliente (total)" className="lg:col-span-2">
            <input
              inputMode="decimal"
              className={`${inputCls} ${marca("valorNegociado")}`}
              placeholder="Vazio: preço calculado pelo sistema"
              value={valorNegociado}
              onChange={(e) => { setValorNegociado(e.target.value); a.limparCampo("valorNegociado"); }}
            />
            {msgCampo("valorNegociado")}
          </Campo>
        )}
        {negociacao && (
          <Campo label="Motivo" className="sm:col-span-2 lg:col-span-4">
            <textarea
              rows={2}
              className={`${inputCls} ${marca("motivo", localErro === MSG_MOTIVO_NEGOCIACAO)}`}
              value={motivo}
              onChange={(e) => { setMotivo(e.target.value); a.limparCampo("motivo"); }}
              placeholder="Ex.: o cliente pediu desconto para fechar o hotel de Florença"
            />
            {msgCampo("motivo")}
          </Campo>
        )}
        {!aParte && <Campo label="Forma de pagamento proposta" className="lg:col-span-2">
          <Select value={forma} onChange={(v) => { setForma(v); a.limparCampo("forma"); a.limparCampo("forma.parcelas"); }} className="w-full">
            {vigente && <option value={MANTER}>{depoisDaVenda ? "Manter a forma da venda" : "Manter a forma aprovada"}: {rotuloVigente}</option>}
            {INDICES_FORMAS_PROPOSTA.map((i) => <option key={FORMAS_SIMULADOR[i].rotulo} value={String(i)}>{FORMAS_SIMULADOR[i].rotulo}</option>)}
            <option value="boleto">Boleto</option>
          </Select>
          {vigente && !manter && <span className="mt-1 block text-[12px] text-texto">A forma muda: {depoisDaVenda ? "a da venda" : "a aprovada"} é {rotuloVigente}.</span>}
          {msgCampo("forma")}
          {!boleto && msgCampo("forma.parcelas")}
        </Campo>}
        {boleto && !aParte && (
          <Campo label="Parcelas do boleto">
            <input inputMode="numeric" className={inputCls} value={parcelas} onChange={(e) => { setParcelas(e.target.value); a.limparCampo("forma.parcelas"); }} />
            {msgCampo("parcelas")}
            {msgCampo("forma.parcelas")}
          </Campo>
        )}
        {est && !negociacao && (
          <Campo label="Preço sugerido do pacote (R$)">
            <input
              inputMode="decimal"
              className={`${inputCls} ${marca("preco")}`}
              placeholder={boleto || manter || !sugerido ? "Calculado pelo sistema" : undefined}
              value={campoPreco}
              // Ao entrar no campo, o valor sugerido fica selecionado: o que se digita o substitui.
              onFocus={(e) => { e.currentTarget.select(); acabouDeFocar.current = true; }}
              onMouseUp={(e) => { if (acabouDeFocar.current) e.preventDefault(); acabouDeFocar.current = false; }}
              onKeyDown={() => { acabouDeFocar.current = false; }}
              onBlur={() => { acabouDeFocar.current = false; }}
              onChange={(e) => { setPreco(e.target.value); setPrecoMexido(true); a.limparCampo("preco"); }}
            />
            {msgCampo("preco")}
            {ficha.referencia && (
              <span className="mt-1 block text-[12.5px] text-cinza">
                Sem a taxa de serviço ({formatarReais(BigInt(ficha.referencia.taxaServico))}), que é somada no preço ao cliente.
              </span>
            )}
          </Campo>
        )}
        <Campo label={ficha.versoes.length === 0 ? "Observação para o Diretor (opcional)" : "O que mudou nesta versão"} className="sm:col-span-2 lg:col-span-4">
          <textarea
            rows={3}
            className={`${inputCls} ${marca("alteracao", Boolean(localErro) && !negociacao && ficha.versoes.length > 0 && alteracao.trim().length < 3)}`}
            value={alteracao}
            onChange={(e) => { setAlteracao(e.target.value); a.limparCampo("alteracao"); }}
            placeholder="Ex.: troquei o hotel de Florença e incluí o passeio em Capri"
          />
          {msgCampo("alteracao")}
        </Campo>
      </div>
      {!est && (
        <p className="mt-3 px-6 text-[13px] text-cinza">
          {depoisDaVenda ? "O preço é calculado pelo sistema com as regras da venda." : "O preço é calculado pelo sistema com as regras vigentes e conferido pelo Diretor."}
        </p>
      )}
      {margemNegativa ? (
        <div role="alert" className="mx-6 mt-3 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-3 text-[13.5px] text-texto">
          <p><b>Atenção: margem negativa.</b> {margemNegativa} Se mudar o preço ou a forma, clique de novo em &quot;{depoisDaVenda ? "Enviar negociação" : "Enviar para aprovação"}&quot; para conferir.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Botao onClick={() => enviar(true)} disabled={a.pendente}>Enviar mesmo assim</Botao>
          </div>
        </div>
      ) : erroGeral && <p role="alert" className="mx-6 mt-3 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13px] text-texto">{erroGeral}</p>}
      <div className="mt-4 flex gap-2 px-6">
        <Botao variante={margemNegativa ? "secundario" : undefined} onClick={() => enviar()} disabled={a.pendente || bloqueio !== null}><Send size={15} /> {depoisDaVenda ? "Enviar negociação" : "Enviar para aprovação"}</Botao>
        <Botao variante="fantasma" onClick={onFechar} disabled={a.pendente}>Cancelar</Botao>
      </div>
    </Card>
  );
}

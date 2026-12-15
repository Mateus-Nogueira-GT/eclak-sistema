"use client";

import { useState, type ReactNode } from "react";
import { Handshake, Send, Undo2 } from "lucide-react";
import { Badge, Botao, Campo, Card, CardHeader, Eyebrow, cx, inputCls } from "@/components/ui";
import { SoGestao } from "@/components/kit";
import { formatarReais } from "@/domain/dinheiro";
import type { ResumoAplicacao } from "@/domain/negociacao";
import { definirPassageirosDaNegociacao, desistirNegociacao } from "@/server/actions/negociacoes";
import { registrarNegociacao } from "@/server/actions/vendas";
import type { FichaPrecificacao } from "@/server/queries/viagens";
import { dataBr, diaMes } from "../formatos";
import { ListaPassageiros, type PessoaOpcao } from "../formulario";
import { useAcao } from "./acao";
import { Envio } from "./envio";

// Negociação com o cliente na ficha (spec §6.3, §6.4 e §7.1). Consultor e operacional recebem aqui só o que já
// veem na ficha (itens, passageiros, valores ao cliente); a prévia "Efeito na venda" chega pronta da página, e só
// para a camada estratégica.

const FAIXA = "rounded-[6px] border border-ouro bg-ouro/15 px-5 py-4 text-[14px] text-texto";

function Erro({ texto }: { texto: string | null }) {
  return texto ? <p role="alert" className="mt-3 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13px] text-texto">{texto}</p> : null;
}

/**
 * "Registrar negociação" com o motivo (os cinco perfis). Antes da venda (viagem `aprovado`) a viagem volta à
 * precificação com a nota; na vendida, abre a negociação depois da venda. Aberto, ocupa a linha inteira.
 */
export function RegistrarNegociacao({ viagemId, variante = "secundario" }: { viagemId: string; variante?: "primario" | "secundario" }) {
  const a = useAcao();
  const [aberto, setAberto] = useState(false);
  const [motivo, setMotivo] = useState("");
  if (!aberto) {
    return (
      <Botao variante={variante} onClick={() => setAberto(true)}>
        <Handshake size={15} /> Registrar negociação
      </Botao>
    );
  }
  return (
    <div className="w-full basis-full rounded-[5px] border border-linha bg-white p-4">
      <Campo label="Motivo">
        <textarea
          rows={2}
          className={cx(inputCls, a.campos.motivo && "!border-ouro bg-ouro/15")}
          value={motivo}
          onChange={(e) => { setMotivo(e.target.value); a.limparCampo("motivo"); }}
          placeholder="O que o cliente pediu"
        />
        {a.campos.motivo && <span className="mt-1 block text-[12px] text-texto">{a.campos.motivo}</span>}
      </Campo>
      <Erro texto={a.erro} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Botao onClick={() => a.executar(() => registrarNegociacao(viagemId, motivo.trim()), () => { setAberto(false); setMotivo(""); })} disabled={a.pendente}>
          <Handshake size={15} /> Registrar negociação
        </Botao>
        <Botao variante="fantasma" onClick={() => setAberto(false)} disabled={a.pendente}>Cancelar</Botao>
      </div>
    </div>
  );
}

export const MSG_SALVE_PASSAGEIROS = "Salve os passageiros antes de enviar";

const mesmosPassageiros = (a: string[], b: string[]) => a.length === b.length && a.every((m) => b.includes(m));

/**
 * Passageiros propostos pela negociação (a lista de marcar do orçamento), gravados só na negociação. As marcas
 * vivem no `BlocoNegociacao`: o envio lê os passageiros gravados, então ele fica bloqueado com marca não salva.
 */
function PassageirosDaNegociacao({
  viagemId,
  pessoas,
  removidos,
  marcados,
  mudou,
  alternarMarca,
}: {
  viagemId: string;
  pessoas: PessoaOpcao[];
  removidos: { id: string; nome: string }[];
  marcados: string[];
  mudou: boolean;
  alternarMarca: (id: string) => void;
}) {
  const a = useAcao();
  const alternar = (id: string) => {
    alternarMarca(id);
    a.limparCampo("passageiros");
  };
  return (
    <Card className="mt-4 p-5">
      <ListaPassageiros
        pessoas={pessoas}
        removidos={removidos}
        marcados={marcados}
        alternar={alternar}
        dicaRemovido="Removido do cadastro. Desmarque para tirar da negociação."
        erro={a.campos.passageiros ? <span className="mt-1 block text-[12px] text-texto">{a.campos.passageiros}</span> : null}
      />
      <p className="mt-2 text-[13px] text-cinza">Destino e datas não mudam na negociação. Os passageiros da viagem só mudam quando a negociação é aprovada. &quot;Salvar passageiros&quot; só é preciso se você marcou ou desmarcou alguém.</p>
      <Erro texto={a.erro} />
      <Botao className="mt-3" variante="secundario" onClick={() => a.executar(() => definirPassageirosDaNegociacao(viagemId, marcados))} disabled={a.pendente || !mudou}>
        Salvar passageiros
      </Botao>
    </Card>
  );
}

function Desistir({ viagemId }: { viagemId: string }) {
  const a = useAcao();
  const [confirmar, setConfirmar] = useState(false);
  if (!confirmar) {
    return (
      <Botao variante="secundario" onClick={() => setConfirmar(true)}>
        <Undo2 size={15} /> Desistir
      </Botao>
    );
  }
  return (
    <div className="flex w-full basis-full flex-wrap items-center gap-2">
      <span className="text-[13.5px] text-texto">Itens e cotações voltam ao que eram ao abrir a negociação.</span>
      <Botao variante="secundario" onClick={() => a.executar(() => desistirNegociacao(viagemId))} disabled={a.pendente}>Desistir da negociação</Botao>
      <Botao variante="fantasma" onClick={() => setConfirmar(false)} disabled={a.pendente}>Voltar</Botao>
      {a.erro && <div className="w-full"><Erro texto={a.erro} /></div>}
    </div>
  );
}

/**
 * Bloco "Negociação" da viagem vendida (os dois componentes da vendida), nos três estados do §7.1:
 * - sem negociação: "Registrar negociação";
 * - aberta: faixa em ouro com "Enviar negociação" e "Desistir", os passageiros, a prévia e o editor (`editor`);
 * - enviada: "Negociação enviada ao Diretor em dd/mm", sem editor.
 * A resposta do envio fica aqui (o bloco continua montado quando a negociação aplicada some da ficha).
 * `previa`: só para a camada estratégica, montada pela página.
 */
export function BlocoNegociacao({
  ficha,
  pessoas,
  removidos,
  editor,
  previa,
  somenteLeitura = false,
}: {
  ficha: FichaPrecificacao;
  pessoas: PessoaOpcao[];
  removidos: { id: string; nome: string }[];
  editor?: ReactNode;
  previa?: ReactNode;
  /** Viagem conciliada: a negociação depende de desfazer a conciliação (R1); só a situação. */
  somenteLeitura?: boolean;
}) {
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  const n = ficha.negociacao;
  // Marcas de passageiro ainda não salvas, presas aos passageiros gravados: salvas (ou trocadas por outra
  // negociação), a chave muda e as marcas voltam ao que está no banco.
  const gravados = n?.passageiros ?? ficha.passageiros.map((p) => p.id);
  const chave = `${n?.abertaEm ?? ""}|${gravados.join(",")}`;
  const [edicao, setEdicao] = useState<{ chave: string; ids: string[] } | null>(null);
  const marcados = edicao && edicao.chave === chave ? edicao.ids : gravados;
  const passageirosNaoSalvos = !mesmosPassageiros(marcados, gravados);
  const alternarMarca = (id: string) =>
    setEdicao({ chave, ids: marcados.includes(id) ? marcados.filter((p) => p !== id) : [...marcados, id] });
  const avisoEl = aviso && (
    <p role="status" className="mb-4 rounded-[5px] border border-linha bg-fundo px-4 py-3 text-[14px] font-semibold text-texto">{aviso}</p>
  );

  if (!n) {
    if (somenteLeitura) {
      return (
        <div className="mb-6">
          {avisoEl}
          <p className="rounded-[6px] border border-linha bg-white px-5 py-3 text-[14px] text-texto">
            Esta viagem está conciliada. O Financeiro precisa desfazer a conciliação antes de abrir uma negociação para alterar cotações.
          </p>
        </div>
      );
    }
    return (
      <div className="mb-6">
        {avisoEl}
        <div className="flex flex-wrap items-center gap-3 rounded-[6px] border border-linha bg-white px-5 py-3">
          <p className="mr-auto text-[14px] text-texto">
            <span className="font-semibold">Negociação.</span> Para adicionar ou alterar cotações após a venda, clique em Registrar negociação. O editor de itens fica disponível quando a negociação estiver aberta.
          </p>
          <RegistrarNegociacao viagemId={ficha.id} />
        </div>
      </div>
    );
  }

  if (n.situacao === "enviada") {
    const enviada = ficha.versoes.find((v) => v.status === "aguardando" && v.depoisDaVenda);
    return (
      <div className="mb-6">
        {avisoEl}
        <div className={FAIXA}>
          <p className="flex flex-wrap items-center gap-2">
            <Badge tom="terracota">Negociação</Badge>
            <span className="font-semibold">Negociação enviada ao Diretor{enviada ? ` em ${diaMes(enviada.enviadoEm)}` : ""}</span>
          </p>
          <p className="mt-1">{n.motivo}</p>
          <p className="mt-2 text-[13px]">As cotações ficam bloqueadas até a decisão sobre a negociação.</p>
        </div>
        {previa}
      </div>
    );
  }

  return (
    <div className="mb-6">
      {avisoEl}
      <div className={FAIXA}>
        <p className="flex flex-wrap items-center gap-2">
          <Badge tom="terracota">Negociação</Badge>
          <span>
            <span className="font-semibold">Negociação aberta por {n.abertaPor} em {diaMes(n.abertaEm)}:</span> {n.motivo.replace(/[.\s]+$/, "")}. Altere itens, cotações e passageiros abaixo e envie.
          </span>
        </p>
        <p className="mt-2 text-[13px] text-texto">
          Só vai incluir um item (ex.: um passeio)? O preço total abaixo sobe com ele, mas no envio dá para marcar &quot;Cobrar a diferença à
          parte&quot;: as parcelas já combinadas não mudam e o item vira uma cobrança nova.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Botao onClick={() => setEnviando((x) => !x)} aria-expanded={enviando} disabled={passageirosNaoSalvos && !enviando}><Send size={15} /> Enviar negociação</Botao>
          <Desistir viagemId={ficha.id} />
        </div>
        {passageirosNaoSalvos && <p role="status" className="mt-2 text-[13px] font-semibold text-texto">{MSG_SALVE_PASSAGEIROS}</p>}
      </div>
      {enviando && (
        <div className="mt-4">
          <Envio
            key={ficha.atualizadoEm}
            ficha={ficha}
            depoisDaVenda
            onFechar={() => setEnviando(false)}
            onEnviado={setAviso}
            bloqueioExtra={passageirosNaoSalvos ? MSG_SALVE_PASSAGEIROS : null}
          />
        </div>
      )}
      <PassageirosDaNegociacao
        viagemId={ficha.id}
        pessoas={pessoas}
        removidos={removidos}
        marcados={marcados}
        mudou={passageirosNaoSalvos}
        alternarMarca={alternarMarca}
      />
      {previa}
      {editor && <div className="mt-6">{editor}</div>}
    </div>
  );
}

/**
 * Prévia "Efeito na venda" (Diretor e financeiros): o que a aplicação faria agora, ou as recusas no texto
 * detalhado. `estimativa`: negociação aberta e ainda não enviada (a forma da venda e o preço da fórmula: o valor
 * negociado só existe no envio). `nomes`: pessoa → nome, resolvido pela página.
 */
export function PreviaEfeito({
  plano,
  recusas,
  estimativa,
  nomes,
  falhou = false,
}: {
  plano: ResumoAplicacao | null;
  recusas: string[];
  estimativa: boolean;
  nomes: Record<string, string>;
  /** A página não conseguiu montar a prévia (erro inesperado, já logado). */
  falhou?: boolean;
}) {
  return (
    <Card className="mt-4">
      <CardHeader
        title="Efeito na venda"
        eyebrow={estimativa ? "Estimativa com a forma e o preço atuais" : "O que a aplicação da versão enviada faria agora"}
        right={<SoGestao>Gestão</SoGestao>}
      />
      <div className="px-6 pb-6 pt-3">
        {falhou && <p className="text-[14px] text-cinza">Não foi possível montar a prévia</p>}
        <RecusasDaAplicacao recusas={recusas} />
        {plano && <ResumoDaAplicacao plano={plano} nomes={nomes} />}
      </div>
    </Card>
  );
}

/** Recusas da aplicação (§6.7) em ouro; nada sem recusa. */
export function RecusasDaAplicacao({ recusas }: { recusas: string[] }) {
  if (recusas.length === 0) return null;
  return (
    <div role="alert" className={FAIXA}>
      <p className="font-semibold">A aplicação seria recusada:</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">{recusas.map((r, i) => <li key={i}>{r}</li>)}</ul>
    </div>
  );
}

/**
 * O resumo da aplicação (`ResumoAplicacao`): a prévia "Efeito na venda" (§7.3) e, com `feita`, "O que a aplicação
 * fez" na conferência (§7.4). `nomes`: pessoa → nome, resolvido pela página.
 */
export function ResumoDaAplicacao({ plano, nomes, feita = false }: { plano: ResumoAplicacao; nomes: Record<string, string>; feita?: boolean }) {
  const nome = (id: string) => nomes[id] ?? "Passageiro";
  const lista = (titulo: string, itens: string[]) =>
    itens.length > 0 ? (
      <div>
        <Eyebrow>{titulo}</Eyebrow>
        <ul className="mt-1 space-y-0.5 text-[14px] text-texto">{itens.map((t, i) => <li key={i}>{t}</li>)}</ul>
      </div>
    ) : null;
  const parcelas = (titulo: string, ps: ResumoAplicacao["parcelasDepois"]) => (
    <div>
      <Eyebrow>{titulo}</Eyebrow>
      <ul className="num mt-1 space-y-0.5 text-[13.5px] text-texto">
        {ps.length === 0 && <li className="text-cinza">Nenhuma</li>}
        {ps.map((p, i) => (
          <li key={p.id ?? `nova-${i}`}>
            Parcela {p.numero}: {formatarReais(BigInt(p.valor))}, vence {dataBr(p.vencimento)}{p.id === null ? " (nova)" : ""}
          </li>
        ))}
      </ul>
    </div>
  );
  return (
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Eyebrow>Total da venda</Eyebrow>
        <p className="num mt-1 text-[16px] font-semibold text-verde">
          {formatarReais(BigInt(plano.totalAntes))} → {formatarReais(BigInt(plano.totalDepois))}
        </p>
      </div>
      {parcelas("Parcelas em aberto antes", plano.parcelasAntes)}
      {parcelas("Parcelas em aberto depois", plano.parcelasDepois)}
      {lista("Contas novas", plano.contasCriadas)}
      {lista("Contas ajustadas", plano.contasAjustadas)}
      {lista("Contas canceladas", plano.contasCanceladas)}
      {lista(
        "Contas retiradas (já pagas)",
        plano.contasRetiradas.map(
          (c) =>
            `${c.fornecedor}: pago ${formatarReais(BigInt(c.pago))}${c.noCartaoValor && BigInt(c.noCartaoValor) > 0n ? `; ${formatarReais(BigInt(c.noCartaoValor))} no cartão` : c.noCartao ? ", no cartão" : ""}`,
        ),
      )}
      {lista("Pago acima do novo valor", plano.pagoAcima.map((p) => `${p.fornecedor}: ${formatarReais(BigInt(p.valor))}`))}
      {lista("Comissões canceladas", plano.comissoesCanceladas)}
      {lista("Passageiros que entram", plano.passageirosEntram.map(nome))}
      {lista("Passageiros que saem", plano.passageirosSaem.map(nome))}
      {/* Decisão 14/12/2026: a fatura emitida não muda; o que a negociação inclui à parte sai numa fatura nova. */}
      {plano.faturaEmitida && (
        <p className="text-[13.5px] text-texto sm:col-span-2">
          {plano.totalDepois === plano.totalAntes
            ? "Fatura emitida: não muda."
            : feita
              ? "Fatura emitida: não muda. Os itens incluídos saem numa fatura complementar, só deles."
              : "Fatura emitida: não muda. Os itens incluídos vão sair numa fatura complementar, só deles."}
        </p>
      )}
      {BigInt(plano.taxaNaoCobrada) > 0n && (
        <p className="num text-[13.5px] text-texto sm:col-span-2">Taxa não cobrada em nenhuma parcela: {formatarReais(BigInt(plano.taxaNaoCobrada))}.</p>
      )}
    </div>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Botao, Campo, Select, inputCls } from "@/components/ui";
import { SeletorComBusca, type OpcaoSeletor } from "@/components/seletor-com-busca";
import { MOEDAS, type Moeda } from "@/domain/cambio";
import { lerPercentual } from "@/domain/dinheiro";
import {
  MODALIDADES,
  ROTULO_MODALIDADE,
  SERVICO_DO_ITEM,
  TIPOS_SERVICO,
  ordenarFornecedoresParaItem,
  type Modalidade,
  type TipoServico,
} from "@/domain/fornecedores";
import { salvarFornecedor } from "@/server/actions/fornecedores";
import { TIPOS_ITEM_ENTRADA } from "@/domain/viagens-entrada";
import { salvarCotacao, salvarItem } from "@/server/actions/viagens";
import type { CotacaoFicha, ItemFicha } from "@/server/queries/viagens";
import { pctParaCampo, reaisParaCampo } from "../formatos";
import { useAcao } from "./acao";

export type FornecedorOpcao = { id: string; nome: string; comissaoPct: string; tarifaFixa: bigint; tipos: TipoServico[]; cidade: string | null };

function Erro({ texto }: { texto?: string }) {
  return texto ? <span className="mt-1 block text-[12px] text-texto">{texto}</span> : null;
}

function Aviso({ texto }: { texto: string | null }) {
  return texto ? (
    <p role="alert" className="mt-3 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13px] text-texto">{texto}</p>
  ) : null;
}

/** Formulário que acabou de abrir: rola a página o mínimo para ele aparecer inteiro (abria abaixo da dobra). */
function useAparecer<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, []);
  return ref;
}

const diasEntre = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * Item novo (sem `item`) ou edição. `aereo` fixa o tipo em Aéreo. `aoCriar`: item novo gravado, com o id dele (a tela
 * abre na sequência o formulário de valor do item, para já informar a cotação).
 */
export function FormItem({
  viagemId,
  item,
  aereo,
  onFechar,
  aoCriar,
  periodo,
}: {
  viagemId: string;
  item?: ItemFicha;
  aereo: boolean;
  onFechar: () => void;
  aoCriar?: (id: string) => void;
  /** Datas da viagem: o hotel novo já nasce com elas (revisão 14/12/2026). */
  periodo?: { inicio: string; fim: string };
}) {
  const a = useAcao();
  const aparecer = useAparecer<HTMLDivElement>();
  const padrao = !item && !aereo && periodo ? periodo : null;
  const [tipo, setTipo] = useState<string>(item?.tipo ?? (aereo ? "Aéreo" : "Hotelaria"));
  const [servico, setServico] = useState(item?.servico ?? "");
  const [cidade, setCidade] = useState(item?.cidade ?? "");
  const [checkin, setCheckin] = useState(item?.checkin ?? padrao?.inicio ?? "");
  const [checkout, setCheckout] = useState(item?.checkout ?? padrao?.fim ?? "");
  const [diarias, setDiarias] = useState(item?.diarias != null ? String(item.diarias) : padrao ? String(diasEntre(padrao.inicio, padrao.fim)) : "");
  const [diariasMexidas, setDiariasMexidas] = useState(item?.diarias != null);

  function datas(ci: string, co: string) {
    if (!diariasMexidas && ci && co && co >= ci) setDiarias(String(diasEntre(ci, co)));
  }

  function salvar() {
    let criado: string | null = null;
    a.executar(
      async () => {
        const r = await salvarItem(
          viagemId,
          {
            tipo: tipo as (typeof TIPOS_ITEM_ENTRADA)[number],
            servico,
            cidade: cidade.trim() || null,
            checkin: checkin || null,
            checkout: checkout || null,
            diarias: diarias.trim() === "" ? null : Number(diarias),
          },
          item?.id,
        );
        if (r.ok && !item) criado = r.id;
        return r;
      },
      () => (criado && aoCriar ? aoCriar(criado) : onFechar()),
    );
  }

  const marca = (k: string) => (a.campos[k] ? "!border-ouro bg-ouro/15" : "");
  const tipos = TIPOS_ITEM_ENTRADA.filter((t) => (aereo ? t === "Aéreo" : t !== "Aéreo"));
  return (
    <div ref={aparecer} className="scroll-mb-24 rounded-[6px] border border-linha bg-fundo/60 p-4">
      <p className="mb-3 text-[14px] font-bold text-texto">{item ? "Editar item" : aereo ? "Novo item de aéreo" : "Novo item"}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
        {!aereo && (
          <Campo label="Tipo">
            <Select
              value={tipo}
              onChange={(t) => {
                setTipo(t);
                // Item novo que deixa de ser hotel: as datas da viagem, sugeridas para o hotel, saem.
                if (padrao && t !== "Hotelaria" && checkin === padrao.inicio && checkout === padrao.fim) {
                  setCheckin("");
                  setCheckout("");
                  if (!diariasMexidas) setDiarias("");
                }
              }}
              className="w-full"
            >
              {tipos.map((t) => <option key={t} value={t}>{t}</option>)}
            </Select>
            <Erro texto={a.campos.tipo} />
          </Campo>
        )}
        <Campo label={aereo ? "Trecho ou descrição" : tipo === "Hotelaria" ? "Hotel / serviço" : "Serviço"} className={aereo ? "lg:col-span-3" : "lg:col-span-2"}>
          <input className={`${inputCls} ${marca("servico")}`} value={servico} onChange={(e) => { setServico(e.target.value); a.limparCampo("servico"); }} />
          <Erro texto={a.campos.servico} />
        </Campo>
        <Campo label="Cidade">
          <input className={`${inputCls} ${marca("cidade")}`} value={cidade} onChange={(e) => setCidade(e.target.value)} />
          <Erro texto={a.campos.cidade} />
        </Campo>
        <Campo label={rotulosDasDatas(tipo)[0]}>
          <input type="date" className={`${inputCls} ${marca("checkin")}`} value={checkin} onChange={(e) => { setCheckin(e.target.value); datas(e.target.value, checkout); }} />
          <Erro texto={a.campos.checkin} />
        </Campo>
        <Campo label={rotulosDasDatas(tipo)[1]}>
          <input type="date" className={`${inputCls} ${marca("checkout")}`} value={checkout} onChange={(e) => { setCheckout(e.target.value); datas(checkin, e.target.value); }} />
          <Erro texto={a.campos.checkout} />
        </Campo>
        {tipo === "Hotelaria" && (
          <Campo label="Diárias">
            <input inputMode="numeric" className={`${inputCls} ${marca("diarias")}`} value={diarias} onChange={(e) => { setDiarias(e.target.value); setDiariasMexidas(true); }} />
            <Erro texto={a.campos.diarias} />
          </Campo>
        )}
      </div>
      <Aviso texto={a.erro} />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Botao onClick={salvar} disabled={a.pendente}>{item ? "Salvar item" : "Adicionar item"}</Botao>
        <Botao variante="fantasma" onClick={onFechar} disabled={a.pendente}>Cancelar</Botao>
        {!item && aoCriar && <span className="text-[13px] text-cinza">Em seguida você já informa o valor do fornecedor.</span>}
      </div>
    </div>
  );
}

/** Rótulos das duas datas do item: check-in/out só na hotelaria; aéreo e carro com os nomes deles; o resto, "Data". */
function rotulosDasDatas(tipo: string): [string, string] {
  if (tipo === "Hotelaria") return ["Check-in", "Check-out"];
  if (tipo === "Aéreo") return ["Ida", "Volta (opcional)"];
  if (tipo === "Carro") return ["Retirada", "Devolução"];
  return ["Data", "Até (opcional)"];
}

/** Cotação nova (sem `cotacao`) ou edição. Fornecedor preenche comissão (e a tarifa fixa do aéreo) com o padrão dele. */
export function FormCotacao({
  item,
  fornecedores,
  cotacao,
  aereo,
  onFechar,
}: {
  item: ItemFicha;
  fornecedores: FornecedorOpcao[];
  cotacao?: CotacaoFicha;
  aereo: boolean;
  onFechar: () => void;
}) {
  const a = useAcao();
  const aparecer = useAparecer<HTMLDivElement>();
  const [moeda, setMoeda] = useState<Moeda>(cotacao?.moeda ?? "BRL");
  const [valor, setValor] = useState(cotacao ? reaisParaCampo(cotacao.valorOriginal) : "");
  const [fornecedorId, setFornecedorId] = useState(cotacao?.fornecedor?.id ?? "");
  const [novosFornecedores, setNovosFornecedores] = useState<FornecedorOpcao[]>([]);
  const [painelNovo, setPainelNovo] = useState<{ nome: string } | null>(null);
  const [cadastrado, setCadastrado] = useState<string | null>(null);
  const [nNome, setNNome] = useState("");
  const [nTipos, setNTipos] = useState<TipoServico[]>([]);
  const [nModalidade, setNModalidade] = useState<Modalidade | "">("");
  const [nCidade, setNCidade] = useState("");
  const [nComissao, setNComissao] = useState("");
  const novo = useAcao();
  const [comissao, setComissao] = useState(cotacao ? pctParaCampo(cotacao.comissaoPct) : "");
  // A comissão no campo veio do padrão do fornecedor escolhido (e não foi digitada)?
  const [comissaoDoPadrao, setComissaoDoPadrao] = useState(false);
  const [desconto, setDesconto] = useState(cotacao?.descontoAVistaPct ? pctParaCampo(cotacao.descontoAVistaPct) : "");
  const [tarifa, setTarifa] = useState(cotacao && cotacao.tarifaFixa > 0n ? reaisParaCampo(cotacao.tarifaFixa) : "");

  const todos = useMemo(() => [...fornecedores, ...novosFornecedores.filter((n) => !fornecedores.some((f) => f.id === n.id))], [fornecedores, novosFornecedores]);
  const opcoes = useMemo<OpcaoSeletor[]>(() => {
    const { paraOItem, outros } = ordenarFornecedoresParaItem(item.tipo, todos);
    const op = (f: FornecedorOpcao, grupo: string): OpcaoSeletor => ({ valor: f.id, rotulo: f.nome, busca: f.cidade ? [f.cidade] : [], grupo });
    return [...paraOItem.map((f) => op(f, `Para ${item.tipo}`)), ...outros.map((f) => op(f, "Outros fornecedores"))];
  }, [todos, item.tipo]);
  // Fornecedor excluído do cadastro: não está nas opções, mas a cotação continua mostrando o nome.
  const textoLivre = cotacao?.fornecedor && fornecedorId === cotacao.fornecedor.id && !todos.some((f) => f.id === fornecedorId)
    ? `${cotacao.fornecedor.nome} (excluído do cadastro)`
    : undefined;

  function abrirPainel(texto: string) {
    setNNome(texto);
    setNTipos([SERVICO_DO_ITEM[item.tipo]]);
    setNModalidade("");
    setNCidade(item.cidade ?? "");
    setNComissao("");
    setCadastrado(null);
    setPainelNovo({ nome: texto });
  }

  function cadastrarFornecedor() {
    let id = "";
    novo.executar(
      async () => {
        const r = await salvarFornecedor({ nome: nNome, tipos: nTipos, modalidade: (nModalidade || undefined) as Modalidade, cidade: nCidade, comissaoPct: nComissao });
        if (r.ok) id = r.id;
        return r;
      },
      () => {
        const f: FornecedorOpcao = {
          id,
          nome: nNome.trim(),
          comissaoPct: nComissao.trim() ? lerPercentual(nComissao) : "0.000",
          tarifaFixa: 0n,
          tipos: nTipos,
          cidade: nCidade.trim() || null,
        };
        setNovosFornecedores((l) => [...l, f]);
        setFornecedorId(id);
        if (nComissao.trim()) setComissao(nComissao.trim());
        // Sem comissão no cadastro: o padrão do fornecedor anterior não passa para o novo (que fica com 0%).
        else if (comissaoDoPadrao) setComissao(pctParaCampo("0.000"));
        setComissaoDoPadrao(!!nComissao.trim() || comissaoDoPadrao);
        if (aereo) setTarifa("");
        a.limparCampo("fornecedorId");
        setCadastrado(id);
        setPainelNovo(null);
      },
    );
  }

  function escolherFornecedor(id: string) {
    setFornecedorId(id);
    const f = todos.find((x) => x.id === id);
    if (!f) return;
    setComissao(pctParaCampo(f.comissaoPct));
    setComissaoDoPadrao(true);
    if (aereo) setTarifa(f.tarifaFixa > 0n ? reaisParaCampo(f.tarifaFixa) : "");
    a.limparCampo("comissao");
    a.limparCampo("fornecedorId");
  }

  function salvar() {
    a.executar(
      () =>
        salvarCotacao(
          item.id,
          {
            moeda,
            valor,
            fornecedorId: fornecedorId || null,
            comissao: comissao.trim() || null,
            descontoAVista: desconto.trim() || null,
            tarifaFixa: aereo ? tarifa.trim() || null : null,
          },
          cotacao?.id,
        ),
      onFechar,
    );
  }

  const marca = (k: string) => (a.campos[k] ? "!border-ouro bg-ouro/15" : "");
  return (
    <div ref={aparecer} className="scroll-mb-24 rounded-[6px] border border-linha bg-white p-4">
      <p className="mb-3 text-[14px] font-bold text-texto">
        {cotacao ? "Editar cotação" : "Nova cotação"} · {item.servico}
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <Campo label="Moeda">
          <Select value={moeda} onChange={(v) => { setMoeda(v as Moeda); a.limparCampo("moeda"); }} className="w-full">
            {MOEDAS.map((m) => <option key={m} value={m}>{m}</option>)}
          </Select>
          <Erro texto={a.campos.moeda} />
        </Campo>
        <Campo label={`Valor em ${moeda}`}>
          <input inputMode="decimal" placeholder="0,00" className={`${inputCls} ${marca("valor")}`} value={valor} onChange={(e) => { setValor(e.target.value); a.limparCampo("valor"); }} />
          <Erro texto={a.campos.valor} />
          <span className="mt-1 block text-[12px] text-cinza">Valor total deste item, como veio na cotação (todas as diárias e pessoas).</span>
        </Campo>
        <Campo label="Fornecedor" className="lg:col-span-2">
          <SeletorComBusca
            opcoes={opcoes}
            valor={fornecedorId || null}
            textoLivre={textoLivre}
            placeholder="Escolha um fornecedor"
            invalido={!!a.campos.fornecedorId}
            aoEscolher={(v) => { if (v) { escolherFornecedor(v); setCadastrado(null); } }}
            acao={{ rotulo: "+ Cadastrar fornecedor", aoEscolher: abrirPainel }}
          />
          <Erro texto={a.campos.fornecedorId} />
          {cadastrado && (
            <span className="mt-1 block text-[12px] text-texto">
              Fornecedor cadastrado. Complete contato e plantão em{" "}
              <Link href={`/fornecedores/${cadastrado}`} className="font-semibold text-verde underline" target="_blank">Fornecedores</Link> quando puder.
            </span>
          )}
        </Campo>
        <Campo label="Comissão (%)">
          <input inputMode="decimal" placeholder="0" className={`${inputCls} ${marca("comissao")}`} value={comissao} onChange={(e) => { setComissao(e.target.value); setComissaoDoPadrao(false); a.limparCampo("comissao"); }} />
          <Erro texto={a.campos.comissao} />
          {comissaoDoPadrao && <span className="mt-1 block text-[12px] text-cinza">Comissão padrão do fornecedor: o custo fica o valor menos a comissão. Pode mudar.</span>}
        </Campo>
        <Campo label="Desconto à vista (%)">
          <input inputMode="decimal" placeholder="Sem desconto" className={`${inputCls} ${marca("descontoAVista")}`} value={desconto} onChange={(e) => { setDesconto(e.target.value); a.limparCampo("descontoAVista"); }} />
          <Erro texto={a.campos.descontoAVista} />
        </Campo>
        {aereo && (
          <Campo label="Tarifa fixa por bilhete (R$)">
            <input inputMode="decimal" placeholder="0,00" className={`${inputCls} ${marca("tarifaFixa")}`} value={tarifa} onChange={(e) => { setTarifa(e.target.value); a.limparCampo("tarifaFixa"); }} />
            <Erro texto={a.campos.tarifaFixa} />
          </Campo>
        )}
      </div>
      {painelNovo && (
        <div className="mt-3 rounded-[6px] border border-linha bg-fundo p-3">
          <p className="mb-2 text-[13.5px] font-bold text-texto">Novo fornecedor</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Campo label="Nome">
              <input className={inputCls} value={nNome} onChange={(e) => { setNNome(e.target.value); novo.limparCampo("nome"); }} />
              <Erro texto={novo.campos.nome} />
            </Campo>
            <Campo label="Modalidade">
              <Select value={nModalidade} onChange={(v) => { setNModalidade(v as Modalidade | ""); novo.limparCampo("modalidade"); }} className="w-full">
                <option value="">Escolha</option>
                {MODALIDADES.map((m) => <option key={m} value={m}>{ROTULO_MODALIDADE[m]}</option>)}
              </Select>
              <Erro texto={novo.campos.modalidade} />
            </Campo>
            <Campo label="Cidade">
              <input className={inputCls} value={nCidade} onChange={(e) => setNCidade(e.target.value)} />
              <Erro texto={novo.campos.cidade} />
            </Campo>
            <Campo label="Comissão (%)">
              <input inputMode="decimal" placeholder="0" className={inputCls} value={nComissao} onChange={(e) => { setNComissao(e.target.value); novo.limparCampo("comissaoPct"); }} />
              <Erro texto={novo.campos.comissaoPct} />
            </Campo>
          </div>
          <fieldset className="mt-3">
            <legend className="mb-1 text-[12.5px] font-semibold text-cinza">Tipos de serviço</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {TIPOS_SERVICO.map((t) => (
                <label key={t} className="flex items-center gap-1.5 text-[13.5px] text-texto">
                  <input
                    type="checkbox"
                    checked={nTipos.includes(t)}
                    onChange={(e) => { setNTipos((l) => (e.target.checked ? [...l, t] : l.filter((x) => x !== t))); novo.limparCampo("tipos"); }}
                  />
                  {t}
                </label>
              ))}
            </div>
            <Erro texto={novo.campos.tipos} />
          </fieldset>
          <Aviso texto={novo.erro} />
          <div className="mt-3 flex gap-2">
            <Botao onClick={cadastrarFornecedor} disabled={novo.pendente}>Cadastrar fornecedor</Botao>
            <Botao variante="fantasma" onClick={() => setPainelNovo(null)} disabled={novo.pendente}>Cancelar</Botao>
          </div>
        </div>
      )}
      {moeda !== "BRL" && (
        <p className="mt-3 text-[12.5px] text-cinza">
          O câmbio aplicado é o dos Parâmetros vigentes (comercial mais o acréscimo) e fica gravado na cotação.
        </p>
      )}
      <Aviso texto={a.erro} />
      <div className="mt-4 flex gap-2">
        <Botao onClick={salvar} disabled={a.pendente}>{cotacao ? "Salvar cotação" : "Adicionar cotação"}</Botao>
        <Botao variante="fantasma" onClick={onFechar} disabled={a.pendente}>Cancelar</Botao>
      </div>
    </div>
  );
}

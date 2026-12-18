import Link from "next/link";
import { notFound, unstable_rethrow } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { alertasDoCliente, hojeEmCuiaba } from "@/domain/clientes";
import { margemDaAprovacao, FORMA_REFERENCIA, FORMAS_SIMULADOR, resultadoDoPreco } from "@/domain/precificacao";
import { podeAcessar, veCamadaEstrategica } from "@/domain/perfis";
import type { Centro } from "@/domain/financeiro";
import { margemAlteradaDepoisDaConciliacao } from "@/domain/reembolsos";
import { ErroAcesso, exigirPerfil } from "@/server/auth";
import { caixaDaViagem, produtosParaCaixa } from "@/server/queries/caixa-experiencia";
import { nomesDePessoasDoCliente, obterCliente } from "@/server/queries/clientes";
import { listarCartoesAtivos } from "@/server/queries/cartoes";
import { listarContasBancarias } from "@/server/queries/financeiro";
import { listarFornecedores } from "@/server/queries/fornecedores";
import { regrasVigentes } from "@/server/queries/regras";
import { cabecalhoDaViagem } from "@/server/queries/operacao";
import { reembolsosDaViagem } from "@/server/queries/reembolsos";
import { obterVendaOperacional, obterViagemVendida } from "@/server/queries/vendas";
import { previaDaNegociacao } from "@/server/queries/negociacoes";
import { pesquisasDaViagem } from "@/server/queries/pesquisas-hoteis";
import { reservasDaViagem } from "@/server/queries/reservas-operadora";
import { cadastroDaViagem, obterPrecificacao } from "@/server/queries/viagens";
import { ReembolsosDaViagem } from "../../financeiro/reembolsos/reembolsos";
import { CaixaExperiencia } from "./caixa-experiencia";
import { BlocoNegociacao, PreviaEfeito } from "./negociacao";
import { Painel, type Extras } from "./painel";
import { PesquisasHoteis } from "./pesquisas-hoteis";
import { ReservasOperadora } from "./reservas-operadora";
import { SelosDoCliente } from "./selos-cliente";
import { Trilha } from "./trilha";
import { ViagemVendidaOperacional } from "./viagem-vendida-operacional";
import { ViagemVendidaView } from "./viagem-vendida";

type Ficha = NonNullable<Awaited<ReturnType<typeof obterPrecificacao>>>;

/**
 * Dados do editor de orçamento (`Painel`): pessoas ativas do cliente, passageiros que saíram do cadastro,
 * fornecedores e, só com a camada estratégica devolvida pelo servidor, os `extras` dos cartões de gestão.
 */
async function dadosDoEditor(ficha: Ficha) {
  const [cliente, fornecedores] = await Promise.all([obterCliente(ficha.clienteId), listarFornecedores()]);
  const ativas = cliente?.pessoas ?? [];
  const idsAtivos = new Set(ativas.map((p) => p.id));
  const pessoas = ativas.map((p) => ({
    id: p.id,
    nome: p.nome,
    detalhe: p.titular ? (cliente?.tipo === "grupo" ? "Contato do grupo" : "Titular") : p.parentesco || "Acompanhante",
  }));
  const removidos = ficha.passageiros.filter((p) => !idsAtivos.has(p.id));
  // Na negociação, também os propostos que saíram do cadastro depois de marcados (senão ficam marcados sem caixa).
  const idsRemovidos = new Set(removidos.map((p) => p.id));
  const faltam = (ficha.negociacao?.passageiros ?? []).filter((id) => !idsAtivos.has(id) && !idsRemovidos.has(id));
  const removidosNegociacao = [...removidos, ...(faltam.length > 0 ? await nomesDePessoasDoCliente(ficha.clienteId, faltam) : [])];

  // Só com a camada estratégica devolvida pelo servidor: conta auxiliar dos cartões e limite de diária.
  let extras: Extras | null = null;
  const est = ficha.estrategico && !("erro" in ficha.estrategico) ? ficha.estrategico : null;
  if (est) {
    const regras = (await regrasVigentes()).valores;
    const forma = FORMAS_SIMULADOR[FORMA_REFERENCIA].forma;
    const p = est.precificacao;
    const e: Extras = {
      semCompensacaoPct: null,
      diasCobertos: null,
      limiteDiaria: BigInt(regras.limiteDiariaSemReajuste),
      margemAlvoPct: regras.margemAlvoPct,
      margemReferenciaPct: regras.margemReferenciaPct,
    };
    try {
      e.semCompensacaoPct = resultadoDoPreco(p.somaVendas, p.custo, forma, regras).margemLiquidaPct;
      e.diasCobertos = margemDaAprovacao(p.porForma[FORMA_REFERENCIA].preco, p.custo, forma, ficha.dias, regras.rateio.metodo, regras).diasCobertos;
    } catch {
      // Parâmetros que não permitem a conta: os cartões mostram só o que já veio calculado.
    }
    extras = e;
  }
  return {
    pessoas,
    removidos,
    removidosNegociacao,
    fornecedores: fornecedores.map((f) => ({ id: f.id, nome: f.nome, comissaoPct: f.comissaoPct, tarifaFixa: f.tarifaFixa, tipos: f.tipos, cidade: f.cidade })),
    extras,
  };
}

/** Instante da renderização no servidor, para "consultada há N min" (como `hojeEmCuiaba`, o navegador não recalcula). */
const instanteDoServidor = () => Date.now();

/** Itens da viagem para o seletor da associação (a taxa de roteiro automática fica fora, como na prévia do vínculo). */
function itensParaAssociar(ficha: Ficha) {
  return [...ficha.itens, ...ficha.aereo]
    .filter((i) => !i.automatico)
    .map((i) => ({ id: i.id, tipo: i.tipo, servico: i.servico, cidade: i.cidade, checkin: i.checkin, checkout: i.checkout }));
}

/** Passaporte dos passageiros × volta (só orçamento aprovado ou viagem vendida, internacional). */
async function avisosDeEmbarque(ficha: Ficha) {
  if (!ficha.internacional || (ficha.status !== "aprovado" && ficha.status !== "vendida")) return [];
  const cliente = await obterCliente(ficha.clienteId);
  if (!cliente) return [];
  const ids = ficha.passageiros.map((p) => p.id);
  const pessoas = cliente.pessoas.filter((p) => ids.includes(p.id)).map((p) => ({ ...p, validadePassaporte: p.validadePassaporte }));
  return alertasDoCliente(
    { tipo: cliente.tipo, pessoas },
    hojeEmCuiaba(),
    [{ destino: ficha.destino, fim: ficha.fim, internacional: true, passageiros: ids }],
  ).filter((a) => a.tipo !== "aniversario");
}

function BlocoEmbarque({ avisos, ficha }: { avisos: { texto: string }[]; ficha?: string | null }) {
  if (avisos.length === 0) return null;
  return (
    <div className="mb-5 rounded-[6px] border border-ouro bg-ouro/15 px-5 py-4">
      <p className="flex items-center gap-2 text-[14px] font-semibold text-texto"><ShieldAlert size={17} /> Resolver antes do embarque</p>
      <ul className="mt-1.5 space-y-0.5 pl-6 text-[14px] text-texto">
        {avisos.map((a, i) => <li key={i} className="list-disc">{a.texto}</li>)}
      </ul>
      {ficha && <Link href={ficha} className="mt-2 inline-block pl-6 text-[13.5px] font-semibold text-verde hover:underline">Abrir a ficha do cliente</Link>}
    </div>
  );
}

/**
 * A prévia "Efeito na venda" sem derrubar a página: um erro inesperado (de banco, ou uma conta que a regra pura não
 * sabe planejar) vira "falhou", logado só com o código. Os erros de controle do Next e o de acesso seguem.
 */
async function previaProtegida(viagemId: string): Promise<Awaited<ReturnType<typeof previaDaNegociacao>> | "falhou"> {
  try {
    return await previaDaNegociacao(viagemId);
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof ErroAcesso) throw e;
    const x = e as { code?: string; cause?: { code?: string } } | null;
    console.error("Erro ao montar a prévia da negociação", { code: x?.cause?.code ?? x?.code });
    return "falhou";
  }
}

/**
 * A seção "Reservas na operadora" não derruba a página: se a consulta falhar, a seção simplesmente não aparece. Só o
 * nome do erro vai para o log (a mensagem do Drizzle traz os parâmetros da consulta).
 */
async function reservasProtegidas(viagemId: string): Promise<Awaited<ReturnType<typeof reservasDaViagem>> | null> {
  try {
    return await reservasDaViagem(viagemId);
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof ErroAcesso) throw e;
    console.error("Erro ao montar as reservas na operadora da viagem", { erro: e instanceof Error ? e.name : typeof e });
    return null;
  }
}

/** A seção "Pesquisas de hotéis" também não derruba a página: se a consulta falhar, ela não aparece. */
async function pesquisasProtegidas(viagemId: string): Promise<Awaited<ReturnType<typeof pesquisasDaViagem>> | null> {
  try {
    return await pesquisasDaViagem(viagemId);
  } catch (e) {
    unstable_rethrow(e);
    if (e instanceof ErroAcesso) throw e;
    console.error("Erro ao montar as pesquisas de hotéis da viagem", { erro: e instanceof Error ? e.name : typeof e });
    return null;
  }
}

export default async function Pagina({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ criada?: string | string[] }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const usuario = await exigirPerfil();
  const ficha = await obterPrecificacao(id);
  if (!ficha) notFound();
  const [avisos, cadastro] = await Promise.all([avisosDeEmbarque(ficha), cadastroDaViagem(id)]);
  const criada = (Array.isArray(sp.criada) ? sp.criada[0] : sp.criada) === "1" ? ficha.codigo : null;
  const selos = <SelosDoCliente cadastro={cadastro} criada={criada} />;
  const agora = instanteDoServidor();
  const secaoReservas = (dados: Awaited<ReturnType<typeof reservasProtegidas>>) =>
    dados ? <ReservasOperadora viagemId={id} dados={dados} itens={itensParaAssociar(ficha)} agora={agora} /> : null;
  const secaoPesquisas = (dados: Awaited<ReturnType<typeof pesquisasProtegidas>>) =>
    dados ? <PesquisasHoteis codigo={ficha.codigo} dados={dados} /> : null;

  if (ficha.status === "vendida") {
    const estrategico = veCamadaEstrategica(usuario.perfil);
    const negociacao = ficha.negociacao;
    const [cabecalho, caixa, editor, previa, reservas, pesquisas] = await Promise.all([
      cabecalhoDaViagem(id),
      caixaDaViagem(id),
      // Com a negociação em andamento: as pessoas do cliente (passageiros e nomes da prévia) e, aberta, o editor.
      negociacao ? dadosDoEditor(ficha) : null,
      // Prévia "Efeito na venda": só para a camada estratégica (a query exige o perfil).
      negociacao && estrategico ? previaProtegida(id) : null,
      reservasProtegidas(id),
      pesquisasProtegidas(id),
    ]);
    const fichaDoCliente = cadastro && !cadastro.clienteExcluido ? `/clientes/${cadastro.clienteId}` : null;
    const cab = <>{selos}<BlocoEmbarque avisos={avisos} ficha={fichaDoCliente} />{cabecalho && <Trilha viagem={cabecalho} ativa="viagem" />}</>;
    async function blocoCaixa(filial: Centro, somenteLeitura: boolean) {
      const produtos = somenteLeitura ? [] : await produtosParaCaixa(caixa?.filial ?? filial);
      return <CaixaExperiencia viagemId={id} caixa={caixa} produtos={produtos} somenteLeitura={somenteLeitura} />;
    }
    const f = ficha;
    function blocoNegociacao(somenteLeitura: boolean) {
      const ficha = f;
      const nomes = Object.fromEntries([...(editor?.pessoas ?? []), ...(editor?.removidosNegociacao ?? []), ...ficha.passageiros].map((p) => [p.id, p.nome]));
      return (
        <BlocoNegociacao
          ficha={ficha}
          pessoas={editor?.pessoas ?? []}
          removidos={editor?.removidosNegociacao ?? []}
          somenteLeitura={somenteLeitura}
          previa={
            previa === "falhou" ? (
              <PreviaEfeito plano={null} recusas={[]} estimativa={negociacao?.situacao === "aberta"} nomes={nomes} falhou />
            ) : previa ? (
              <PreviaEfeito plano={previa.plano} recusas={previa.recusas} estimativa={negociacao?.situacao === "aberta"} nomes={nomes} />
            ) : null
          }
          editor={
            negociacao?.situacao === "aberta" && editor ? (
              <Painel
                modo="negociacao"
                ficha={ficha}
                pessoas={editor.pessoas}
                removidos={editor.removidos}
                fornecedores={editor.fornecedores}
                extras={editor.extras}
                podeFecharVenda={false}
              />
            ) : null
          }
        />
      );
    }
    if (!estrategico) {
      // Consultor e operacional: nada do financeiro (sem prévia, sem `extras`, sem `obterViagemVendida`).
      const v = await obterVendaOperacional(id);
      if (!v) notFound();
      return (
        <div className="mx-auto max-w-[1240px]">
          {cab}
          <ViagemVendidaOperacional
            v={v}
            ficha={ficha}
            caixa={await blocoCaixa(v.filial, v.somenteLeitura)}
            negociacao={blocoNegociacao(v.somenteLeitura)}
            reservas={secaoReservas(reservas)}
            pesquisas={secaoPesquisas(pesquisas)}
          />
        </div>
      );
    }

    const v = await obterViagemVendida(id);
    if (!v) notFound();
    const [regras, contas, cartoes, reembolsos, bloco] = await Promise.all([
      regrasVigentes(), listarContasBancarias({ ativas: true }), listarCartoesAtivos(),
      reembolsosDaViagem(id), blocoCaixa(v.filial, v.conciliadaEm !== null),
    ]);
    return (
      <div className="mx-auto max-w-[1240px]">
        {cab}
        <ViagemVendidaView
          v={v}
          ficha={ficha}
          podeAgir
          ehDiretor={usuario.perfil === "diretor"}
          margem={{ alvoPct: regras.valores.margemAlvoPct, referenciaPct: regras.valores.margemReferenciaPct }}
          hoje={hojeEmCuiaba()}
          contasBancarias={contas.map((c) => ({ id: c.id, nome: c.nome }))}
          cartoes={cartoes}
          caixa={bloco}
          reembolsos={<ReembolsosDaViagem viagemId={id} casos={reembolsos} />}
          margemAlteradaPorReembolso={margemAlteradaDepoisDaConciliacao(v.conciliadaEm, reembolsos)}
          negociacao={blocoNegociacao(v.conciliadaEm !== null)}
          reservasOperadora={secaoReservas(reservas)}
          pesquisasHoteis={secaoPesquisas(pesquisas)}
        />
      </div>
    );
  }

  const [{ pessoas, removidos, fornecedores, extras }, reservas, pesquisas] = await Promise.all([dadosDoEditor(ficha), reservasProtegidas(id), pesquisasProtegidas(id)]);

  return (
    <div className="mx-auto max-w-[1240px]">
      {selos}
      <BlocoEmbarque avisos={avisos} ficha={cadastro && !cadastro.clienteExcluido ? `/clientes/${cadastro.clienteId}` : null} />
      <Painel
        ficha={ficha}
        pessoas={pessoas}
        removidos={removidos}
        fornecedores={fornecedores}
        extras={extras}
        podeFecharVenda={podeAcessar(usuario.perfil, "/propostas")}
        podeAprovar={usuario.perfil === "diretor"}
      />
      {reservas && <div className="mt-6">{secaoReservas(reservas)}</div>}
      {pesquisas && <div className={reservas ? undefined : "mt-6"}>{secaoPesquisas(pesquisas)}</div>}
    </div>
  );
}

import "server-only";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ResultadoVersao, Snapshot } from "@/domain/aprovacoes";
import { formatarReais } from "@/domain/dinheiro";
import { diferencasEntreVersoes, precoPorItemDaVersao, type DiferencaItem, type ResumoAplicacao, type TipoVersao } from "@/domain/negociacao";
import { PERFIS_FINANCEIRO, veCamadaEstrategica } from "@/domain/perfis";
import type { FormaPagamento, TipoItem } from "@/domain/precificacao";
import { formatarCodigoViagem } from "@/domain/viagens";
import { ehUuid } from "@/server/acesso";
import { exigirPerfil } from "@/server/auth";
import { db } from "@/server/db/client";
import {
  clientes,
  contasPagar,
  dailies,
  fornecedores,
  negociacoes,
  parcelasReceber,
  pessoas,
  roteiros,
  usuarios,
  vendas,
  versoesPrecificacao,
  viagens,
} from "@/server/db/schema";
import { regrasDaVersao } from "@/server/queries/regras";
import { valoresAoClienteDaVersao } from "@/server/queries/viagens";
import { travarViagem } from "@/server/trava-viagem";
import { previaDaAplicacaoNa, previaDaVersaoGravada, previaEmTexto, type PreviaNegociacao } from "@/server/vendas/aplicar-versao";
import { montarVersaoNa } from "@/server/vendas/montar-versao";
import { filtroNegociacoesAConferir } from "@/server/vendas/negociacao";
import { versaoVigenteNa } from "@/server/viagens/versoes";

// Leituras da negociação (etapa 4, spec §6.9, §7.2–7.4): comparação de versões (todos os perfis; a camada estratégica
// só para quem a vê), a lista e o detalhe "Negociações a conferir" e a prévia "Efeito na venda" (Diretor e
// financeiros). Toda resposta é montada campo a campo: a linha da versão (com `margem_minima_pct`, resultado e
// aplicação) nunca sai inteira.

type VersaoLinha = typeof versoesPrecificacao.$inferSelect;

const APROVADAS = ["aprovada", "aprovada_com_ajuste"] as const;
const DIAS_CONFERIDAS = 90;

// ---------------------------------------------------------------------------
// Comparação (§7.2)
// ---------------------------------------------------------------------------

/** Totais ao cliente de um lado da comparação (centavos em texto; `forma` é o rótulo). Todos os perfis. */
export type LadoComparacao = { numero: number; tipo: TipoVersao; precoCliente: string; porPessoa: string; forma: string; taxaServico: string };

type NumerosEstrategicos = { custo: string; imposto: string; taxa: string; final: string; finalPct: string };

/**
 * Comparação de duas versões da viagem. Os pares são `[de, para]`; `null` onde o item não existe no lado.
 * - `datas`: o intervalo ISO "check-in/check-out" (nulo sem as duas datas);
 * - `precoNoPacote`: o preço do pacote da versão repartido entre os itens (`precoPorItemDaVersao`); nulo no Aéreo
 *   ("vendido à parte");
 * - `estrategico`: só montado para quem vê a camada estratégica (ausente, sem a chave, para os demais).
 */
export type Comparacao = {
  de: LadoComparacao;
  para: LadoComparacao;
  itens: (DiferencaItem & {
    servico: string;
    tipo: TipoItem;
    cidade: string | null;
    fornecedor: [string | null, string | null];
    diarias: [number | null, number | null];
    datas: [string | null, string | null];
    precoNoPacote: [string | null, string | null];
  })[];
  estrategico?: { de: NumerosEstrategicos; para: NumerosEstrategicos; diferencaFinal: string };
};

async function lado(ver: VersaoLinha): Promise<LadoComparacao> {
  const val = await valoresAoClienteDaVersao(ver, () => regrasDaVersao(ver.regrasVersaoId));
  return {
    numero: ver.numero,
    tipo: ver.tipo,
    precoCliente: val.precoCliente.toString(),
    porPessoa: val.porPessoa.toString(),
    forma: val.forma,
    taxaServico: val.taxaServico.toString(),
  };
}

function numerosEstrategicos(ver: VersaoLinha): NumerosEstrategicos {
  const r = ver.resultado as ResultadoVersao;
  return { custo: r.custo, imposto: r.imposto, taxa: r.taxa, final: r.final, finalPct: r.finalPct };
}

/** Monta a comparação campo a campo; `estrategico` só com a camada estratégica (nunca calculada para os demais). */
async function montarComparacao(a: VersaoLinha, b: VersaoLinha, estrategico: boolean): Promise<Comparacao> {
  const sa = a.snapshot as Snapshot;
  const sb = b.snapshot as Snapshot;
  const [precoA, precoB] = await Promise.all([
    regrasDaVersao(a.regrasVersaoId).then((r) => precoPorItemDaVersao(sa, a.preco, r)),
    regrasDaVersao(b.regrasVersaoId).then((r) => precoPorItemDaVersao(sb, b.preco, r)),
  ]);
  const deA = new Map(sa.itens.map((i) => [i.id, i]));
  const deB = new Map(sb.itens.map((i) => [i.id, i]));
  const datas = (i: Snapshot["itens"][number] | undefined): string | null => (i?.checkin && i.checkout ? `${i.checkin}/${i.checkout}` : null);
  const itens = diferencasEntreVersoes(sa, sb).map((d) => {
    const ia = deA.get(d.itemId);
    const ib = deB.get(d.itemId);
    const base = (ib ?? ia)!;
    const preco = (m: Map<string, bigint>, i: typeof ia) => (i ? (m.get(i.id)?.toString() ?? null) : null);
    return {
      itemId: d.itemId,
      situacao: d.situacao,
      campos: d.campos,
      servico: base.servico,
      tipo: base.tipo,
      cidade: base.cidade,
      fornecedor: [ia?.escolhida.fornecedor ?? null, ib?.escolhida.fornecedor ?? null] as [string | null, string | null],
      diarias: [ia?.diarias ?? null, ib?.diarias ?? null] as [number | null, number | null],
      datas: [datas(ia), datas(ib)] as [string | null, string | null],
      precoNoPacote: [preco(precoA, ia), preco(precoB, ib)] as [string | null, string | null],
    };
  });
  const out: Comparacao = { de: await lado(a), para: await lado(b), itens };
  if (estrategico) {
    const de = numerosEstrategicos(a);
    const para = numerosEstrategicos(b);
    out.estrategico = { de, para, diferencaFinal: (BigInt(para.final) - BigInt(de.final)).toString() };
  }
  return out;
}

const numeroValido = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 1;

/**
 * Comparação das versões `de` e `para` da viagem (§7.2). Qualquer perfil logado (como a ficha); a camada estratégica
 * só para `veCamadaEstrategica`. `null`: viagem inexistente, número inválido ou versão que não existe.
 */
export async function compararVersoes(viagemId: string, de: number, para: number): Promise<Comparacao | null> {
  const usuario = await exigirPerfil();
  if (!ehUuid(viagemId) || !numeroValido(de) || !numeroValido(para)) return null;
  const [v] = await db.select({ id: viagens.id }).from(viagens).where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm)));
  if (!v) return null;
  const linhas = await db
    .select()
    .from(versoesPrecificacao)
    .where(and(eq(versoesPrecificacao.viagemId, v.id), inArray(versoesPrecificacao.numero, [de, para])));
  const a = linhas.find((l) => l.numero === de);
  const b = linhas.find((l) => l.numero === para);
  if (!a || !b) return null;
  return montarComparacao(a, b, veCamadaEstrategica(usuario.perfil));
}

/**
 * Números padrão da comparação (§7.2): a versão vigente da viagem (a aprovada) contra a aprovada anterior.
 * `null` sem versão vigente ou sem anterior aprovada. Qualquer perfil logado.
 */
export async function comparacaoPadrao(viagemId: string): Promise<{ de: number; para: number } | null> {
  await exigirPerfil();
  if (!ehUuid(viagemId)) return null;
  const [v] = await db
    .select({ vigente: viagens.versaoAprovadaId })
    .from(viagens)
    .where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm)));
  if (!v?.vigente) return null;
  const aprovadas = await db
    .select({ id: versoesPrecificacao.id, numero: versoesPrecificacao.numero })
    .from(versoesPrecificacao)
    .where(and(eq(versoesPrecificacao.viagemId, viagemId), inArray(versoesPrecificacao.status, [...APROVADAS])))
    .orderBy(desc(versoesPrecificacao.numero));
  const vigente = aprovadas.find((x) => x.id === v.vigente);
  const anterior = vigente ? aprovadas.find((x) => x.numero < vigente.numero) : undefined;
  return vigente && anterior ? { de: anterior.numero, para: vigente.numero } : null;
}

// ---------------------------------------------------------------------------
// Negociações a conferir (§6.9, §7.4)
// ---------------------------------------------------------------------------

/** Pendências mostradas na conferência (§6.9), sem bloquear. Dinheiro em centavos (texto). `texto`: a frase pronta. */
export type PendenciaConferencia =
  | { tipo: "reembolso"; fornecedor: string; valor: string; contaId: string | null; href: string; texto: string }
  | { tipo: "pago_acima"; fornecedor: string; valor: string; texto: string }
  | { tipo: "estorno_cartao"; fornecedor: string; valor: string; texto: string }
  | { tipo: "vencimento_provisorio"; numero: number; vencimento: string; texto: string }
  | { tipo: "passageiro_sem_documento"; nome: string; href: string; texto: string }
  | { tipo: "dailies_nomes_antigos"; quantidade: number; texto: string }
  | { tipo: "fatura_desatualizada"; texto: string }
  | { tipo: "taxa_nao_cobrada"; valor: string; texto: string };

export type LinhaConferencia = {
  versaoId: string;
  viagemId: string;
  codigo: string;
  cliente: string;
  numero: number;
  depoisDaVenda: boolean;
  /** Aprovada sem o Diretor (automática) ou pelo Diretor. */
  aprovadaAutomaticamente: boolean;
  /** ISO. */
  aprovadaEm: string | null;
  enviadoPor: string;
  motivo: string | null;
  /** Total ao cliente da versão aprovada anterior (centavos); nulo sem anterior. */
  totalDe: string | null;
  totalPara: string;
  pendencias: number;
  /** ISO. Nulo na aba "A conferir". */
  conferida: { por: string | null; em: string } | null;
};

export type DetalheConferencia = {
  linha: LinhaConferencia;
  /** A comparação completa (com a camada estratégica) contra a aprovada anterior; nula sem anterior. */
  comparacao: Comparacao | null;
  /** "O que a aplicação fez" (só depois da venda). */
  aplicacao: ResumoAplicacao | null;
  pendencias: PendenciaConferencia[];
  notaConferencia: string | null;
  /** Depois da venda: a venda (a completar manda para "Venda a completar") e as parcelas em aberto para os vencimentos. */
  venda: {
    aCompletar: boolean;
    aceiteEm: string;
    parcelasEmAberto: { id: string; numero: number; totalParcelas: number; valor: string; vencimento: string; meio: string }[];
  } | null;
};

const conferente = alias(usuarios, "conferente");

type LinhaLida = { ver: VersaoLinha; v: typeof viagens.$inferSelect; codigoCliente: number; cliente: string; enviadoPor: string; conferidaPor: string | null };

async function lerLinhas(filtro: ReturnType<typeof and>): Promise<LinhaLida[]> {
  return db
    .select({
      ver: versoesPrecificacao,
      v: viagens,
      codigoCliente: clientes.codigo,
      cliente: clientes.grupo,
      enviadoPor: usuarios.nome,
      conferidaPor: conferente.nome,
    })
    .from(versoesPrecificacao)
    .innerJoin(viagens, eq(viagens.id, versoesPrecificacao.viagemId))
    .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
    .innerJoin(usuarios, eq(usuarios.id, versoesPrecificacao.enviadoPor))
    .leftJoin(conferente, eq(conferente.id, versoesPrecificacao.conferidaPor))
    .where(and(filtro, isNull(viagens.excluidoEm)))
    .orderBy(asc(versoesPrecificacao.viagemId), desc(versoesPrecificacao.numero));
}

/** A aprovada anterior por número (a mesma regra do aviso: a substituída por ajuste fica `devolvida` e não conta). */
async function anterioresAprovadas(viagemIds: string[]): Promise<VersaoLinha[]> {
  if (viagemIds.length === 0) return [];
  return db
    .select()
    .from(versoesPrecificacao)
    .where(and(inArray(versoesPrecificacao.viagemId, viagemIds), inArray(versoesPrecificacao.status, [...APROVADAS])))
    .orderBy(desc(versoesPrecificacao.numero));
}

const anteriorDe = (aprovadas: VersaoLinha[], ver: VersaoLinha) => aprovadas.find((a) => a.viagemId === ver.viagemId && a.numero < ver.numero) ?? null;

const precoAoCliente = async (ver: VersaoLinha) => (await valoresAoClienteDaVersao(ver, () => regrasDaVersao(ver.regrasVersaoId))).precoCliente;

/** Pendências da conferência (§6.9) a partir do resumo da aplicação gravado na versão. */
async function pendenciasDe(ver: VersaoLinha, v: typeof viagens.$inferSelect): Promise<PendenciaConferencia[]> {
  const ap = ver.aplicacao as ResumoAplicacao | null;
  if (!ap || ver.vendaId === null) return [];
  const out: PendenciaConferencia[] = [];

  // Contas retiradas nesta versão (para o link do reembolso com a conta pré-escolhida).
  // Resumos gravados antes de `noCartaoValor`/`pagoNoBanco`: todo o pago fica no cartão (com linha no cartão) ou no banco.
  const partes = ap.contasRetiradas.map((c) => ({
    fornecedor: c.fornecedor,
    noCartao: BigInt(c.noCartaoValor ?? (c.noCartao ? c.pago : "0")),
    noBanco: BigInt(c.pagoNoBanco ?? (c.noCartao ? "0" : c.pago)),
  }));
  const retiradas = partes.some((c) => c.noBanco > 0n)
    ? await db
        .select({ id: contasPagar.id, descricao: contasPagar.descricao, fornecedorId: contasPagar.fornecedorId })
        .from(contasPagar)
        .where(eq(contasPagar.retiradaVersaoId, ver.id))
    : [];
  const nomes = new Map(
    retiradas.some((r) => r.fornecedorId)
      ? (
          await db
            .select({ id: fornecedores.id, nome: fornecedores.nome })
            .from(fornecedores)
            .where(inArray(fornecedores.id, retiradas.map((r) => r.fornecedorId).filter((x): x is string => x !== null)))
        ).map((f) => [f.id, f.nome])
      : [],
  );
  const contaDe = (rotulo: string) => retiradas.find((r) => (r.fornecedorId ? nomes.get(r.fornecedorId) : r.descricao) === rotulo)?.id ?? null;

  // Uma conta retirada pode ter as duas: o pago no banco pede reembolso; a linha no cartão (paga ou não), o estorno.
  for (const c of partes) {
    if (c.noBanco > 0n) {
      const contaId = contaDe(c.fornecedor);
      const href = `/financeiro/reembolsos?nova=1&viagem=${v.id}${contaId ? `&conta=${contaId}` : ""}`;
      out.push({ tipo: "reembolso", fornecedor: c.fornecedor, valor: c.noBanco.toString(), contaId, href, texto: `${c.fornecedor}: ${formatarReais(c.noBanco)} já pagos a item retirado. Registrar reembolso` });
    }
    if (c.noCartao > 0n) {
      out.push({ tipo: "estorno_cartao", fornecedor: c.fornecedor, valor: c.noCartao.toString(), texto: `${c.fornecedor}: linha no cartão de item retirado (${formatarReais(c.noCartao)}): peça o estorno` });
    }
  }
  for (const p of ap.pagoAcima) {
    out.push({ tipo: "pago_acima", fornecedor: p.fornecedor, valor: p.valor, texto: `${p.fornecedor}: pago ${formatarReais(BigInt(p.valor))} acima do novo valor` });
  }
  for (const p of ap.parcelasDepois.filter((x) => x.id === null)) {
    out.push({ tipo: "vencimento_provisorio", numero: p.numero, vencimento: p.vencimento, texto: `Parcela ${p.numero}: vencimento provisório` });
  }
  if (ap.passageirosEntram.length > 0) {
    // A mesma regra da fatura (M2): passaporte e validade de quem viaja.
    const novos = await db
      .select({ nome: pessoas.nome, passaporte: pessoas.passaporte, validade: pessoas.validadePassaporte })
      .from(pessoas)
      .where(inArray(pessoas.id, ap.passageirosEntram))
      .orderBy(asc(pessoas.ordem), asc(pessoas.nome));
    for (const p of novos.filter((x) => !x.passaporte || !x.validade)) {
      out.push({ tipo: "passageiro_sem_documento", nome: p.nome, href: `/clientes/${v.clienteId}`, texto: `${p.nome}: falta o documento (a fatura espera)` });
    }
  }
  if ((ap.passageirosEntram.length > 0 || ap.passageirosSaem.length > 0) && ver.aplicadaEm) {
    const [r] = await db.select({ id: roteiros.id }).from(roteiros).where(eq(roteiros.viagemId, v.id));
    if (r) {
      const gerados = await db
        .select({ id: dailies.id })
        .from(dailies)
        .where(and(eq(dailies.roteiroId, r.id), isNotNull(dailies.geradoEm), lte(dailies.geradoEm, ver.aplicadaEm)));
      if (gerados.length > 0) {
        out.push({ tipo: "dailies_nomes_antigos", quantidade: gerados.length, texto: `${gerados.length} ${gerados.length === 1 ? "daily já gerado" : "dailies já gerados"} com os nomes antigos` });
      }
    }
  }
  if (ap.faturaEmitida) out.push({ tipo: "fatura_desatualizada", texto: "Fatura emitida desatualizada: Reemitir" });
  if (BigInt(ap.taxaNaoCobrada) > 0n) {
    out.push({ tipo: "taxa_nao_cobrada", valor: ap.taxaNaoCobrada, texto: `Taxa de ${formatarReais(BigInt(ap.taxaNaoCobrada))} que nenhuma parcela leva` });
  }
  return out;
}

async function montarLinha(l: LinhaLida, anterior: VersaoLinha | null, pendencias: number): Promise<LinhaConferencia> {
  const { ver, v } = l;
  return {
    versaoId: ver.id,
    viagemId: v.id,
    codigo: formatarCodigoViagem(l.codigoCliente, v.seq),
    cliente: l.cliente,
    numero: ver.numero,
    depoisDaVenda: ver.vendaId !== null,
    aprovadaAutomaticamente: ver.aprovadaAutomaticamente,
    aprovadaEm: ver.decididoEm?.toISOString() ?? null,
    enviadoPor: l.enviadoPor,
    motivo: ver.motivo,
    totalDe: anterior ? (await precoAoCliente(anterior)).toString() : null,
    totalPara: (await precoAoCliente(ver)).toString(),
    pendencias,
    conferida: ver.conferidaEm ? { por: l.conferidaPor ?? null, em: ver.conferidaEm.toISOString() } : null,
  };
}

/**
 * Lista "Negociações a conferir" (§7.4), Diretor e financeiros.
 * - `a_conferir`: o predicado da conferência (`filtroNegociacoesAConferir`), uma linha por viagem (a versão mais
 *   recente), da aprovada há mais tempo para a mais nova;
 * - `conferidas`: conferidas por alguém nos últimos 90 dias (as marcadas pela migração ficam fora), uma linha por
 *   conferência (a versão mais recente de cada carimbo), da conferida mais recente para a mais antiga.
 */
export async function negociacoesAConferir(aba: "a_conferir" | "conferidas"): Promise<LinhaConferencia[]> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  const desde = new Date(Date.now() - DIAS_CONFERIDAS * 86_400_000);
  const linhas =
    aba === "a_conferir"
      ? await lerLinhas(filtroNegociacoesAConferir())
      : await lerLinhas(
          and(
            eq(versoesPrecificacao.tipo, "negociacao_cliente"),
            inArray(versoesPrecificacao.status, [...APROVADAS]),
            isNotNull(versoesPrecificacao.conferidaPor),
            gte(versoesPrecificacao.conferidaEm, desde),
          ),
        );
  // Já em (viagem, número desc): a primeira de cada grupo é a mais recente.
  const grupos = new Map<string, LinhaLida>();
  for (const l of linhas) {
    const chave = aba === "a_conferir" ? l.ver.viagemId : `${l.ver.viagemId}:${l.ver.conferidaEm?.getTime()}`;
    if (!grupos.has(chave)) grupos.set(chave, l);
  }
  const ultimas = [...grupos.values()];
  const aprovadas = await anterioresAprovadas([...new Set(ultimas.map((l) => l.ver.viagemId))]);
  const out = await Promise.all(ultimas.map(async (l) => montarLinha(l, anteriorDe(aprovadas, l.ver), (await pendenciasDe(l.ver, l.v)).length)));
  const t = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);
  return aba === "a_conferir"
    ? out.sort((a, b) => t(a.aprovadaEm) - t(b.aprovadaEm) || a.numero - b.numero || a.versaoId.localeCompare(b.versaoId))
    : out.sort((a, b) => t(b.conferida?.em) - t(a.conferida?.em) || b.numero - a.numero || a.versaoId.localeCompare(b.versaoId));
}

/**
 * Detalhe da conferência (§7.4) de uma versão de negociação aprovada: a comparação estratégica com a aprovada
 * anterior, o que a aplicação fez, as pendências e as parcelas em aberto. Diretor e financeiros. `null` se não é
 * uma negociação aprovada (ou a pós-venda ainda não foi aplicada).
 */
export async function detalheDaConferencia(versaoId: string): Promise<DetalheConferencia | null> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  if (!ehUuid(versaoId)) return null;
  const [l] = await lerLinhas(
    and(
      eq(versoesPrecificacao.id, versaoId),
      eq(versoesPrecificacao.tipo, "negociacao_cliente"),
      inArray(versoesPrecificacao.status, [...APROVADAS]),
    ),
  );
  if (!l || (l.ver.vendaId !== null && l.ver.aplicadaEm === null)) return null;
  const anterior = anteriorDe(await anterioresAprovadas([l.ver.viagemId]), l.ver);
  const pendencias = await pendenciasDe(l.ver, l.v);
  let venda: DetalheConferencia["venda"] = null;
  if (l.ver.vendaId !== null) {
    const [vd] = await db.select().from(vendas).where(eq(vendas.id, l.ver.vendaId));
    if (vd) {
      const abertas = await db
        .select()
        .from(parcelasReceber)
        .where(and(eq(parcelasReceber.vendaId, vd.id), eq(parcelasReceber.status, "a_receber")))
        .orderBy(asc(parcelasReceber.numero));
      venda = {
        aCompletar: vd.conferidaEm === null,
        aceiteEm: vd.aceiteEm,
        parcelasEmAberto: abertas.map((p) => ({ id: p.id, numero: p.numero, totalParcelas: p.totalParcelas, valor: p.valor.toString(), vencimento: p.vencimento, meio: p.meio })),
      };
    }
  }
  return {
    linha: await montarLinha(l, anterior, pendencias.length),
    comparacao: anterior ? await montarComparacao(anterior, l.ver, true) : null,
    aplicacao: (l.ver.aplicacao as ResumoAplicacao | null) ?? null,
    pendencias,
    notaConferencia: l.ver.notaConferencia,
    venda,
  };
}

// ---------------------------------------------------------------------------
// Prévia "Efeito na venda" (§7.1, §7.3)
// ---------------------------------------------------------------------------

/** Desfaz a transação da prévia montada (nada que `montarVersaoNa` escreve fica). */
class DesfazerPrevia extends Error {
  constructor(readonly valor: PreviaNegociacao | null) {
    super("prévia");
  }
}

/**
 * Prévia da aplicação da negociação depois da venda (Diretor e financeiros; as recusas no texto detalhado, N12).
 * - com `versaoId`: essa versão da viagem (a `aguardando`, ou a aprovada ainda não aplicada);
 * - sem: a versão da negociação em andamento quando ela aponta para uma `aguardando` ou aprovada não aplicada; senão
 *   (negociação aberta sem envio, ou devolvida) a versão montada dos itens vivos, com a forma da venda e o preço da
 *   fórmula (o valor negociado só existe no envio).
 * O estado da venda é lido sem trava. A versão montada passa por `montarVersaoNa`, que sincroniza a taxa de roteiro
 * (escreve) e pede a viagem travada: essa leitura trava a viagem e desfaz a transação no fim.
 * `null`: viagem inexistente, não vendida, sem negociação em andamento (sem `versaoId`) ou versão que não serve.
 */
export async function previaDaNegociacao(viagemId: string, versaoId?: string): Promise<PreviaNegociacao | null> {
  const usuario = await exigirPerfil(...PERFIS_FINANCEIRO);
  if (!ehUuid(viagemId) || (versaoId !== undefined && !ehUuid(versaoId))) return null;
  const [v] = await db.select().from(viagens).where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm)));
  if (!v || v.status !== "vendida") return null;
  const [n] = await db
    .select()
    .from(negociacoes)
    .where(and(eq(negociacoes.viagemId, v.id), inArray(negociacoes.situacao, ["aberta", "enviada"])));

  const alvoId = versaoId ?? n?.versaoId ?? null;
  if (alvoId) {
    const [ver] = await db.select().from(versoesPrecificacao).where(and(eq(versoesPrecificacao.id, alvoId), eq(versoesPrecificacao.viagemId, v.id)));
    const serve = ver && ver.aplicadaEm === null && (ver.status === "aguardando" || ver.status === "aprovada" || ver.status === "aprovada_com_ajuste");
    if (serve) return previaDaVersaoGravada(ver, n && n.versaoId === ver.id ? n.passageiros : null);
    if (versaoId !== undefined) return null;
  }
  if (!n) return null;

  try {
    await db.transaction(async (tx) => {
      const travada = await travarViagem(tx, v.id);
      if (!travada) throw new DesfazerPrevia(null);
      const vigente = await versaoVigenteNa(tx, travada);
      if (!vigente) throw new DesfazerPrevia(null);
      const m = await montarVersaoNa(
        tx,
        travada,
        { forma: vigente.forma as FormaPagamento, valorNegociado: null, tipo: "negociacao_cliente", precoEstrategico: null },
        { vigente, negociacao: n, usuarioId: usuario.id },
      );
      if ("ok" in m) throw new DesfazerPrevia({ plano: null, recusas: [m.erro] });
      const r = await previaDaAplicacaoNa(
        tx,
        v.id,
        { id: n.id, numero: 0, snapshot: m.snapshot, preco: m.preco, forma: m.forma, resultado: m.resultado, regrasVersaoId: m.regrasVersaoId, dias: m.dias, vendaId: n.vendaId, aplicadaEm: null },
        n.passageiros,
      );
      throw new DesfazerPrevia(r === null ? null : previaEmTexto(r));
    });
  } catch (e) {
    if (e instanceof DesfazerPrevia) return e.valor;
    throw e;
  }
  return null;
}

/** Nomes das pessoas (passageiros que entram e saem no resumo da aplicação). Diretor e financeiros. */
export async function nomesDasPessoas(ids: string[]): Promise<Record<string, string>> {
  await exigirPerfil(...PERFIS_FINANCEIRO);
  const validos = [...new Set(ids.filter(ehUuid))];
  if (validos.length === 0) return {};
  const rs = await db.select({ id: pessoas.id, nome: pessoas.nome }).from(pessoas).where(inArray(pessoas.id, validos));
  return Object.fromEntries(rs.map((r) => [r.id, r.nome]));
}

"use server";

import { asc, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import {
  ajustarSnapshot,
  ajusteSchema,
  envioSchema,
  itensComCotacaoSemFornecedor,
  itensDoSnapshot,
  motivoSchema,
  MOTIVO_SUBSTITUIDA,
  MSG_JA_DECIDIDO,
  MSG_NAO_CALCULA,
  MSG_SEM_ANTECIPACAO,
  MSG_SEM_FORNECEDOR,
  MSG_VALOR_MENOR_TAXA,
  precoCalculado,
  custosDoSnapshot,
  resultadoDaVersao,
  type ResultadoVersao,
  type Snapshot,
} from "@/domain/aprovacoes";
import { dentroDaMargemMinima, herdarAjustes, type TipoVersao } from "@/domain/negociacao";
import { veCamadaEstrategica } from "@/domain/perfis";
import type { FormaPagamento, Rateio } from "@/domain/precificacao";
import type { Regras } from "@/domain/regras";
import { motivoNegociacaoSchema, MSG_VIAGEM_VENDIDA } from "@/domain/venda-entrada";
import { diasDaViagem } from "@/domain/viagens";
import { comPerfil, ehUuid, errosDeCampo } from "@/server/acesso";
import { registrarAuditoria } from "@/server/auditoria";
import { db, type Transacao } from "@/server/db/client";
import { pessoas, versoesPrecificacao, viagemPassageiros, viagens } from "@/server/db/schema";
import { regrasDaVersao, regrasVigentes } from "@/server/queries/regras";
import { sincronizarTaxaRoteiro } from "@/server/taxa-roteiro";
import { travarViagem } from "@/server/trava-viagem";
import { lerItens } from "@/server/viagens/itens";
import { substituidasNa, versaoVigenteNa } from "@/server/viagens/versoes";

// Só as Server Actions são exportadas (todo export de um arquivo "use server" vira endpoint).
//
// Ordem das travas (igual em todas as actions daqui): lock consultivo da viagem → viagem `for update` →
// versão `for update`. As actions de itens/cotações travam a viagem `for update`, então o envio e as
// decisões ficam serializados com elas.

export type EnvioEntrada = {
  /** Reais em formato brasileiro ("71.273,78"); vazio = preço calculado pela fórmula na forma escolhida. */
  preco?: string | null;
  forma: FormaPagamento;
  /** "O que mudou" desde a versão anterior. */
  alteracao: string;
  /** Padrão: `revisao_interna` (N6). */
  tipo?: TipoVersao;
  /** Obrigatório na negociação (de 10 a 1.000 caracteres); ignorado na revisão interna. */
  motivo?: string | null;
  /**
   * Só na negociação: preço ao cliente acordado, em reais ("71.273,78"); o pacote é ele menos a taxa de serviço.
   * Vazio = preço da fórmula na forma.
   */
  valorNegociado?: string | null;
};

/**
 * Resposta do envio, igual para todos os perfis: nada de margem, preço ou limite (consultor e operacional nunca
 * recebem esses dados). `situacao`: "aprovada" (sem o Diretor, dentro da margem mínima) ou "diretor".
 */
export type ResultadoEnvio = { ok: true; id: string; numero: number; situacao: "aprovada" | "diretor" };

export type AjusteEntrada = {
  /** Reais em formato brasileiro. */
  preco: string;
  forma: FormaPagamento;
  /** Padrão: o rateio da versão ajustada. */
  rateio?: Rateio;
  /**
   * Ajustes por item, só no snapshot da nova versão (itens e cotações não mudam). Cada um vale para uma cotação
   * do item (padrão: a precificada no momento). Valor em reais; comissão "4,5".
   */
  itens?: { itemId: string; cotacaoId?: string; valorFornecedor?: string; comissaoPct?: string }[];
};

type Falha = { ok: false; erro: string; campos?: Record<string, string> };
const ORCAMENTO_NAO_ENCONTRADO: Falha = { ok: false, erro: "Orçamento não encontrado" };
const PEDIDO_NAO_ENCONTRADO: Falha = { ok: false, erro: "Pedido não encontrado" };
const DECIDIDO: Falha = { ok: false, erro: MSG_JA_DECIDIDO };
const NAO_CALCULA: Falha = { ok: false, erro: MSG_NAO_CALCULA };
const VENDIDA: Falha = { ok: false, erro: MSG_VIAGEM_VENDIDA };
const AGUARDANDO: Falha = {
  ok: false,
  erro: "Orçamento aguardando aprovação. Peça ao Diretor para devolver antes de alterar.",
};

type ViagemLinha = typeof viagens.$inferSelect;
type VersaoLinha = typeof versoesPrecificacao.$inferSelect;

/** Recusa dentro da transação que precisa desfazer o que já foi gravado; vira a `falha` fora dela. */
class Desfazer extends Error {
  constructor(readonly falha: Falha) {
    super(falha.erro);
  }
}

const ehFalha = (x: unknown): x is Falha => typeof x === "object" && x !== null && "ok" in x;

/** Erro de banco inesperado: loga só o código (sem parâmetros) e relança genérico. */
function erroDeBanco(mensagem: string, e: unknown): Error {
  const x = e as { code?: string; cause?: { code?: string } } | null;
  console.error(mensagem, { code: x?.cause?.code ?? x?.code });
  return new Error(mensagem);
}

function falhaDeValidacao(erro: import("zod").ZodError): Falha {
  return { ok: false, erro: erro.issues[0].message, campos: errosDeCampo(erro) };
}

const semId = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== "id"));

async function proximoNumero(tx: Transacao, viagemId: string): Promise<number> {
  const [r] = await tx
    .select({ max: sql<number>`coalesce(max(${versoesPrecificacao.numero}), 0)::int` })
    .from(versoesPrecificacao)
    .where(eq(versoesPrecificacao.viagemId, viagemId));
  return r.max + 1;
}

async function mudarStatusViagem(
  tx: Transacao,
  usuarioId: string,
  v: ViagemLinha,
  depois: Pick<ViagemLinha, "status"> & Partial<Pick<ViagemLinha, "versaoAprovadaId" | "notaCliente">>,
  agora: Date,
): Promise<void> {
  await tx
    .update(viagens)
    .set({ ...depois, atualizadoEm: agora })
    .where(eq(viagens.id, v.id));
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "viagens",
    registroId: v.id,
    acao: "alterar",
    antes: {
      status: v.status,
      ...("versaoAprovadaId" in depois ? { versaoAprovadaId: v.versaoAprovadaId } : {}),
      ...("notaCliente" in depois ? { notaCliente: v.notaCliente } : {}),
    },
    depois,
  });
}

function revalidar(viagemId: string) {
  revalidatePath("/viagens");
  revalidatePath(`/viagens/${viagemId}`);
  revalidatePath("/aprovacoes");
}

// ---------------------------------------------------------------------------
// Envio
// ---------------------------------------------------------------------------

/**
 * Envia o orçamento para o Diretor: nova versão (`numero` = última + 1) `aguardando`, com o snapshot do que foi
 * precificado (pior custo e escolhida de cada item), as regras vigentes e o rateio vigente. Qualquer perfil.
 * Tipo (N6): na revisão interna só a camada estratégica informa o preço; na negociação com o cliente o motivo é
 * obrigatório e o preço sai só do valor negociado (menos a taxa de serviço) ou da fórmula.
 *
 * Negociação com versão vigente (spec §6.2): o rateio é o da vigente e as cotações não negociadas herdam o ajuste do
 * Diretor (`herdarAjustes`). Dentro da Margem mínima vigente, a versão nasce `aprovada` sem o Diretor e a viagem fica
 * `aprovado` com ela (`situacao: "aprovada"`); fora, vai ao Diretor como hoje. Revisão interna nunca é automática.
 * A forma antecipada é recusada pelo `formaSchema` (R8, `MSG_SEM_ANTECIPACAO`).
 */
export async function enviarParaAprovacao(viagemId: string, dados: EnvioEntrada): Promise<ResultadoEnvio | Falha> {
  return comPerfil([], async (usuario) => {
    if (!ehUuid(viagemId)) return ORCAMENTO_NAO_ENCONTRADO;
    const vig = await regrasVigentes();
    const regras = vig.valores;
    const p = envioSchema(regras.parcelamentoMaximo).safeParse(dados);
    if (!p.success) return falhaDeValidacao(p.error);
    const { forma, alteracao, tipo } = p.data;
    const negociacao = tipo === "negociacao_cliente";
    let motivo: string | null = null;
    if (negociacao) {
      const m = motivoNegociacaoSchema.safeParse(p.data.motivo ?? "");
      if (!m.success) return { ok: false, erro: m.error.issues[0].message, campos: { motivo: m.error.issues[0].message } };
      motivo = m.data;
    }

    let r: { id: string; numero: number; situacao: ResultadoEnvio["situacao"] } | Falha;
    try {
      r = await db.transaction(async (tx) => {
        const v = await travarViagem(tx, viagemId);
        if (!v) return ORCAMENTO_NAO_ENCONTRADO;
        if (v.status === "aguardando_aprovacao") return AGUARDANDO;
        if (v.status === "vendida") return VENDIDA;
        // A versão vigente (a aprovada, antes da venda) só importa para a negociação: rateio, herança e automática.
        const vigente = negociacao ? await versaoVigenteNa(tx, v) : null;
        const dias = diasDaViagem(v.inicio, v.fim);
        // Valor negociado: o pacote é o valor menos a taxa de serviço (a mesma de `resultadoDaVersao`). Recusa antes
        // de qualquer escrita; igual à taxa dá pacote 0, aceito (N7).
        let precoNegociado: bigint | null = null;
        if (negociacao && p.data.valorNegociado !== null) {
          precoNegociado = p.data.valorNegociado - BigInt(dias) * BigInt(regras.taxaServicoPorDia);
          if (precoNegociado < 0n) return { ok: false, erro: MSG_VALOR_MENOR_TAXA, campos: { valorNegociado: MSG_VALOR_MENOR_TAXA } };
        }
        const agora = new Date();
        // A taxa de roteiro acompanha os Parâmetros vigentes antes do snapshot (mudou desde a última edição?).
        // Daqui em diante, recusa desfaz a transação (Desfazer): envio que falha não muda nada.
        await sincronizarTaxaRoteiro(tx, viagemId, regras, usuario.id, agora);
        const lidos = await lerItens(tx, viagemId);
        const semFornecedor = itensComCotacaoSemFornecedor(lidos);
        if (semFornecedor.length > 0) throw new Desfazer({ ok: false, erro: MSG_SEM_FORNECEDOR(semFornecedor) });
        const vivos = itensDoSnapshot(lidos);
        if ("erro" in vivos) throw new Desfazer({ ok: false, erro: vivos.erro });
        const itens = vigente ? herdarAjustes(vigente.snapshot as Snapshot, await substituidasNa(tx, viagemId), vivos) : vivos;
        const passageiros = await tx
          .select({ id: pessoas.id, nome: pessoas.nome })
          .from(viagemPassageiros)
          .innerJoin(pessoas, eq(pessoas.id, viagemPassageiros.pessoaId))
          .where(eq(viagemPassageiros.viagemId, viagemId))
          .orderBy(asc(pessoas.ordem), asc(pessoas.nome));
        const snapshot: Snapshot = { destino: v.destino, inicio: v.inicio, fim: v.fim, passageiros, itens };
        // Negociação: o rateio da vigente (pode ser o que o Diretor escolheu no ajuste, C6); senão, o vigente.
        const rateio = vigente ? (vigente.rateio as Rateio) : regras.rateio.metodo;
        // Revisão interna: só perfis com camada estratégica podem informar um preço diferente da fórmula; os demais
        // sempre usam o calculado. Negociação: só o valor negociado (o `preco` estratégico é ignorado, N6).
        const precoInformado = negociacao ? precoNegociado : veCamadaEstrategica(usuario.perfil) ? p.data.preco : null;
        const preco = precoInformado ?? precoCalculado(custosDoSnapshot(snapshot).custo, forma, regras);
        if (preco === null) throw new Desfazer(NAO_CALCULA);
        let resultado: ResultadoVersao;
        try {
          resultado = resultadoDaVersao(snapshot, preco, forma, dias, rateio, regras);
        } catch {
          throw new Desfazer(NAO_CALCULA);
        }
        // Margem mínima: a vigente no envio (política de hoje), gravada em toda negociação. Comparação exata em
        // inteiros sobre a margem final (depois do rateio) e o preço do pacote.
        const margemMinimaPct = negociacao ? regras.margemMinimaPct : null;
        const automatica =
          vigente !== null && margemMinimaPct !== null && dentroDaMargemMinima(BigInt(resultado.final), preco, margemMinimaPct);

        const [ver] = await tx
          .insert(versoesPrecificacao)
          .values({
            viagemId,
            numero: await proximoNumero(tx, viagemId),
            status: automatica ? "aprovada" : "aguardando",
            snapshot,
            preco,
            forma,
            dias,
            regrasVersaoId: vig.versaoId,
            rateio,
            resultado,
            alteracao,
            tipo,
            motivo,
            margemMinimaPct,
            aprovadaAutomaticamente: automatica,
            enviadoPor: usuario.id,
            enviadoEm: agora,
            // Aprovada sem o Diretor: decidida agora, sem decisor (CHECK `versoes_aprovada_automaticamente`).
            ...(automatica ? { decididoEm: agora } : {}),
          })
          .returning();
        await registrarAuditoria(tx, {
          usuarioId: usuario.id,
          tabela: "versoes_precificacao",
          registroId: ver.id,
          acao: "criar",
          depois: semId(ver),
        });
        if (automatica) {
          await mudarStatusViagem(tx, usuario.id, v, { status: "aprovado", versaoAprovadaId: ver.id, notaCliente: null }, agora);
          return { id: ver.id, numero: ver.numero, situacao: "aprovada" as const };
        }
        // O pedido de ajustes do cliente foi atendido por esta versão.
        const depois = v.notaCliente === null ? {} : { notaCliente: null };
        await mudarStatusViagem(tx, usuario.id, v, { status: "aguardando_aprovacao", ...depois }, agora);
        return { id: ver.id, numero: ver.numero, situacao: "diretor" as const };
      });
    } catch (e) {
      if (e instanceof Desfazer) return e.falha;
      throw erroDeBanco("Erro ao enviar para aprovação", e);
    }
    if (ehFalha(r)) return r;
    revalidar(viagemId);
    // Só os quatro campos, montados à mão: nada da linha da versão sai para o cliente (Review Focus 3).
    return { ok: true, id: r.id, numero: r.numero, situacao: r.situacao };
  });
}

// ---------------------------------------------------------------------------
// Decisão do Diretor
// ---------------------------------------------------------------------------

/** Viagem da versão (sem trava), para travar a viagem antes da versão. */
async function versaoSemTrava(versaoId: string): Promise<Pick<VersaoLinha, "viagemId" | "regrasVersaoId"> | null> {
  if (!ehUuid(versaoId)) return null;
  const [x] = await db
    .select({ viagemId: versoesPrecificacao.viagemId, regrasVersaoId: versoesPrecificacao.regrasVersaoId })
    .from(versoesPrecificacao)
    .where(eq(versoesPrecificacao.id, versaoId));
  return x ?? null;
}

/** Trava viagem e versão; só a última versão da viagem, e só `aguardando`, pode ser decidida. */
async function travarPedido(tx: Transacao, versaoId: string, viagemId: string): Promise<{ v: ViagemLinha; ver: VersaoLinha } | Falha> {
  const v = await travarViagem(tx, viagemId);
  if (!v) return PEDIDO_NAO_ENCONTRADO;
  if (v.status === "vendida") return VENDIDA;
  const [ver] = await tx.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, versaoId)).for("update");
  if (!ver) return PEDIDO_NAO_ENCONTRADO;
  if (ver.status !== "aguardando") return DECIDIDO;
  if (ver.numero !== (await proximoNumero(tx, viagemId)) - 1) return DECIDIDO;
  return { v, ver };
}

async function decidirVersao(
  tx: Transacao,
  usuarioId: string,
  ver: VersaoLinha,
  status: "aprovada" | "devolvida",
  comentario: string | null,
  agora: Date,
): Promise<void> {
  const depois = { status, decididoPor: usuarioId, decididoEm: agora, comentario };
  await tx.update(versoesPrecificacao).set(depois).where(eq(versoesPrecificacao.id, ver.id));
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "versoes_precificacao",
    registroId: ver.id,
    acao: "alterar",
    antes: { status: ver.status, decididoPor: ver.decididoPor, decididoEm: ver.decididoEm, comentario: ver.comentario },
    depois,
  });
}

/** Roda uma decisão sobre a versão `aguardando` mais recente. */
async function decidir<T extends object>(
  versaoId: string,
  fn: (tx: Transacao, ctx: { v: ViagemLinha; ver: VersaoLinha; agora: Date }) => Promise<T | Falha>,
  mensagemErro: string,
  ref?: Pick<VersaoLinha, "viagemId"> | null,
): Promise<({ ok: true } & T) | Falha> {
  const alvo = ref === undefined ? await versaoSemTrava(versaoId) : ref;
  if (!alvo) return PEDIDO_NAO_ENCONTRADO;
  let r: T | Falha;
  try {
    r = await db.transaction(async (tx) => {
      const p = await travarPedido(tx, versaoId, alvo.viagemId);
      if (ehFalha(p)) return p;
      return fn(tx, { ...p, agora: new Date() });
    });
  } catch (e) {
    throw erroDeBanco(mensagemErro, e);
  }
  if (ehFalha(r)) return r;
  revalidar(alvo.viagemId);
  return { ok: true, ...r };
}

/** Aprova a versão: viagem `aprovado` com `versao_aprovada_id` = esta. Só o Diretor. */
export async function aprovar(versaoId: string): Promise<{ ok: true } | Falha> {
  return comPerfil(["diretor"], (usuario) =>
    decidir(
      versaoId,
      async (tx, { v, ver, agora }) => {
        if ((ver.forma as FormaPagamento).antecipado) return { ok: false, erro: MSG_SEM_ANTECIPACAO };
        await decidirVersao(tx, usuario.id, ver, "aprovada", null, agora);
        await mudarStatusViagem(tx, usuario.id, v, { status: "aprovado", versaoAprovadaId: ver.id }, agora);
        return {};
      },
      "Erro ao aprovar",
    ),
  );
}

/**
 * Devolve a versão com o motivo (obrigatório): viagem `devolvido`; a última versão aprovada, se houver, fica.
 * Nova forma recusada (`resultado.origem = "nova_forma"`): a viagem volta a `aprovado` com a versão aprovada
 * anterior (a forma original continua valendo para fechar a venda).
 */
export async function devolver(versaoId: string, comentario: string): Promise<{ ok: true } | Falha> {
  return comPerfil(["diretor"], async (usuario) => {
    const m = motivoSchema.safeParse(comentario);
    if (!m.success) return { ok: false, erro: m.error.issues[0].message, campos: { comentario: m.error.issues[0].message } };
    return decidir(
      versaoId,
      async (tx, { v, ver, agora }) => {
        await decidirVersao(tx, usuario.id, ver, "devolvida", m.data, agora);
        const novaForma = (ver.resultado as ResultadoVersao).origem === "nova_forma" && v.versaoAprovadaId !== null;
        await mudarStatusViagem(tx, usuario.id, v, { status: novaForma ? "aprovado" : "devolvido" }, agora);
        return {};
      },
      "Erro ao devolver",
    );
  });
}

/**
 * Aprova com ajuste: cria a versão seguinte `aprovada_com_ajuste` (snapshot copiado com os ajustes, mesmas
 * regras e dias da versão ajustada), marca a ajustada `devolvida` (MOTIVO_SUBSTITUIDA) e
 * aprova a viagem com a nova. Itens e cotações não mudam. Só o Diretor.
 */
export async function aprovarComAjuste(
  versaoId: string,
  dados: AjusteEntrada,
): Promise<{ ok: true; id: string; numero: number } | Falha> {
  return comPerfil(["diretor"], async (usuario) => {
    const ref = await versaoSemTrava(versaoId);
    if (!ref) return PEDIDO_NAO_ENCONTRADO;
    const regras: Regras = await regrasDaVersao(ref.regrasVersaoId);
    const p = ajusteSchema(regras.parcelamentoMaximo).safeParse(dados);
    if (!p.success) return falhaDeValidacao(p.error);
    const { preco, forma } = p.data;

    return decidir(
      versaoId,
      async (tx, { v, ver, agora }) => {
        const snapshot = ajustarSnapshot(ver.snapshot as Snapshot, p.data.itens ?? []);
        if ("erro" in snapshot) return { ok: false, erro: snapshot.erro } satisfies Falha;
        const rateio = p.data.rateio ?? (ver.rateio as Rateio);
        let resultado: ResultadoVersao;
        try {
          resultado = resultadoDaVersao(snapshot, preco, forma, ver.dias, rateio, regras);
        } catch {
          return NAO_CALCULA;
        }
        const [nova] = await tx
          .insert(versoesPrecificacao)
          .values({
            viagemId: v.id,
            numero: ver.numero + 1,
            status: "aprovada_com_ajuste",
            snapshot,
            preco,
            forma,
            dias: ver.dias,
            regrasVersaoId: ver.regrasVersaoId,
            rateio,
            resultado,
            alteracao: "Ajuste do Diretor",
            // A nova herda da ajustada o tipo, o motivo e a venda (spec §6.1).
            tipo: ver.tipo,
            motivo: ver.motivo,
            vendaId: ver.vendaId,
            enviadoPor: usuario.id,
            enviadoEm: agora,
            decididoPor: usuario.id,
            decididoEm: agora,
          })
          .returning();
        await registrarAuditoria(tx, {
          usuarioId: usuario.id,
          tabela: "versoes_precificacao",
          registroId: nova.id,
          acao: "criar",
          depois: semId(nova),
        });
        await decidirVersao(tx, usuario.id, ver, "devolvida", MOTIVO_SUBSTITUIDA, agora);
        await mudarStatusViagem(tx, usuario.id, v, { status: "aprovado", versaoAprovadaId: nova.id }, agora);
        return { id: nova.id, numero: nova.numero };
      },
      "Erro ao aprovar com ajuste",
      ref,
    );
  });
}

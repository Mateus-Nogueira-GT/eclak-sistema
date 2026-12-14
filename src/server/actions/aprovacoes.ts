"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import {
  ajustarSnapshot,
  ajusteSchema,
  envioSchema,
  MSG_MARGEM_NEGATIVA,
  motivoSchema,
  MOTIVO_SUBSTITUIDA,
  MSG_JA_DECIDIDO,
  MSG_NAO_CALCULA,
  MSG_SEM_ANTECIPACAO,
  resultadoDaVersao,
  type ResultadoVersao,
  type Snapshot,
} from "@/domain/aprovacoes";
import { dentroDaMargemMinima, mensagemDaRecusa, type Recusa, type TipoVersao } from "@/domain/negociacao";
import { veCamadaEstrategica } from "@/domain/perfis";
import type { FormaPagamento, Rateio } from "@/domain/precificacao";
import type { Regras } from "@/domain/regras";
import { motivoNegociacaoSchema, MSG_NEGOCIACAO_ENVIADA, MSG_VIAGEM_VENDIDA } from "@/domain/venda-entrada";
import { comPerfil, ehUuid, errosDeCampo } from "@/server/acesso";
import { registrarAuditoria } from "@/server/auditoria";
import { db, type Transacao } from "@/server/db/client";
import { negociacoes, versoesPrecificacao, viagens, type NegociacaoLinha, vendas } from "@/server/db/schema";
import { Desfazer } from "@/server/financeiro/baixas-viagem";
import { regrasDaVersao, regrasVigentes } from "@/server/queries/regras";
import { travarViagem } from "@/server/trava-viagem";
import { aplicarVersaoNaVendaNa, recusasDaAplicacaoNa } from "@/server/vendas/aplicar-versao";
import { montarVersaoNa } from "@/server/vendas/montar-versao";
import { negociacaoEmAndamentoNa } from "@/server/vendas/negociacao";
import { versaoVigenteNa } from "@/server/viagens/versoes";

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
  /**
   * Só depois da venda, numa negociação que apenas inclui itens (revisão 11/12/2026): cobrar a diferença à parte, na
   * forma e a partir do vencimento escolhidos, sem mexer nas parcelas combinadas. A forma da versão fica a da venda.
   */
  aParte?: { forma: FormaPagamento; vencimento: string } | null;
  /** A tela manda `false` e depois `true` ("Enviar mesmo assim"); com `false` e margem final negativa, volta com `campos.margemNegativa`. */
  confirmaMargemNegativa?: boolean;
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
const NEGOCIACAO_ENVIADA: Falha = { ok: false, erro: MSG_NEGOCIACAO_ENVIADA };
const AGUARDANDO: Falha = {
  ok: false,
  erro: "Orçamento aguardando aprovação. Peça ao Diretor para devolver antes de alterar.",
};

type ViagemLinha = typeof viagens.$inferSelect;
type VersaoLinha = typeof versoesPrecificacao.$inferSelect;

/**
 * Falha do envio ou da decisão que desfaz a transação, com uma mensagem que pode ir a qualquer perfil: a da montagem
 * da versão (sem valores) ou a recusa da aplicação (§6.7) já pelo perfil (N12). Qualquer outro `Desfazer` (o de
 * `@/server/financeiro/baixas-viagem`, lançado pelo núcleo depois de escrever) pode carregar valores.
 */
class FalhaDoEnvio extends Desfazer {}

const ehFalha = (x: unknown): x is Falha => typeof x === "object" && x !== null && "ok" in x && (x as Falha).ok === false;

/** Mensagem da recusa (a primeira, na ordem do §6.7) pelo perfil: sem valores para consultor e operacional (N12). */
function recusaPeloPerfil(recusas: Recusa[], estrategico: boolean): FalhaDoEnvio {
  return new FalhaDoEnvio({ ok: false, erro: mensagemDaRecusa(recusas[0], estrategico) });
}

/**
 * Falha de um `Desfazer` capturado fora da transação. A recusa da aplicação já vem pelo perfil; outra falha do núcleo
 * (depois de escrever: previsto abaixo do pago, repasse do cartão) pode citar valores, então consultor e operacional
 * recebem o texto sem valores da R3 (D2).
 */
function falhaDoDesfazer(e: Desfazer, estrategico: boolean): Falha {
  if (e instanceof FalhaDoEnvio || estrategico) return e.falha;
  return { ok: false, erro: mensagemDaRecusa({ codigo: "R3", total: 0n, minimo: 0n }, false) };
}

/** Aplica a versão aprovada à venda (núcleo, sob a trava); a recusa desfaz a transação com a mensagem pelo perfil. */
async function aplicarNaVendaNa(tx: Transacao, usuarioId: string, versaoId: string, estrategico: boolean): Promise<void> {
  const r = await aplicarVersaoNaVendaNa(tx, usuarioId, versaoId);
  if (!r.ok) throw recusaPeloPerfil(r.recusas, estrategico);
}

/** Grava a negociação (situação e versão), auditada com antes e depois. */
async function mudarNegociacao(
  tx: Transacao,
  usuarioId: string,
  n: NegociacaoLinha,
  depois: Partial<Pick<NegociacaoLinha, "situacao" | "versaoId">>,
): Promise<void> {
  await tx.update(negociacoes).set(depois).where(eq(negociacoes.id, n.id));
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "negociacoes",
    registroId: n.id,
    acao: "alterar",
    antes: Object.fromEntries(Object.keys(depois).map((k) => [k, n[k as keyof typeof depois]])),
    depois,
  });
}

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
    const p = envioSchema((await regrasVigentes()).valores.parcelamentoMaximo).safeParse(dados);
    if (!p.success) return falhaDeValidacao(p.error);
    const { alteracao } = p.data;
    let forma = p.data.forma;
    const estrategico = veCamadaEstrategica(usuario.perfil);
    // Motivo da negociação: obrigatório (de 10 a 1.000); depois da venda, sem ele vale o da negociação aberta.
    const lerMotivo = (padrao: string | null): string | Falha => {
      if (padrao !== null && (p.data.motivo ?? "").trim() === "") return padrao;
      const m = motivoNegociacaoSchema.safeParse(p.data.motivo ?? "");
      return m.success ? m.data : { ok: false, erro: m.error.issues[0].message, campos: { motivo: m.error.issues[0].message } };
    };

    let r: { id: string; numero: number; situacao: ResultadoEnvio["situacao"] } | Falha;
    try {
      r = await db.transaction(async (tx) => {
        const v = await travarViagem(tx, viagemId);
        if (!v) return ORCAMENTO_NAO_ENCONTRADO;
        if (v.status === "aguardando_aprovacao") return AGUARDANDO;
        const vendida = v.status === "vendida";
        // Depois da venda (§6.4): a versão vigente é a da venda (travada antes da negociação); só com a negociação
        // aberta (R11), que o envio força.
        let n: NegociacaoLinha | null = null;
        const vigenteVenda = vendida ? await versaoVigenteNa(tx, v) : null;
        if (vendida) {
          n = await negociacaoEmAndamentoNa(tx, v.id);
          if (!n || !vigenteVenda) return VENDIDA;
          if (n.situacao !== "aberta") return NEGOCIACAO_ENVIADA;
        }
        const tipo: TipoVersao = vendida ? "negociacao_cliente" : p.data.tipo;
        const negociacao = tipo === "negociacao_cliente";
        const motivoLido = negociacao ? lerMotivo(n ? n.motivo : null) : null;
        if (motivoLido !== null && typeof motivoLido !== "string") return motivoLido;
        const motivo = motivoLido;
        // A versão vigente (a aprovada antes da venda; a da venda depois) só importa para a negociação: rateio,
        // herança e automática.
        const vigente = vendida ? vigenteVenda : negociacao ? await versaoVigenteNa(tx, v) : null;
        // Cobrança à parte (revisão 11/12/2026): só depois da venda; a forma da versão fica a da venda.
        const aParte = vendida && n ? p.data.aParte : null;
        if (aParte && n) {
          const [venda] = await tx.select({ forma: vendas.forma }).from(vendas).where(eq(vendas.id, n.vendaId));
          forma = venda.forma as FormaPagamento;
        }
        const agora = new Date();
        // Revisão interna: só perfis com camada estratégica podem informar um preço diferente da fórmula; os demais
        // sempre usam o calculado. Negociação: só o valor negociado (o `preco` estratégico é ignorado, N6).
        // A montagem sincroniza a taxa de roteiro (escreve): daqui em diante, recusa desfaz a transação (Desfazer).
        const m = await montarVersaoNa(
          tx,
          v,
          { forma, tipo, valorNegociado: negociacao && !aParte ? p.data.valorNegociado : null, precoEstrategico: !negociacao && estrategico ? p.data.preco : null, aParte },
          { vigente, negociacao: n, usuarioId: usuario.id },
        );
        if ("ok" in m) throw new FalhaDoEnvio(m);
        const { snapshot, preco, dias, rateio, resultado } = m;
        // Margem mínima: a vigente no envio (política de hoje), gravada em toda negociação. Comparação exata em
        // inteiros sobre a margem final (depois do rateio) e o preço do pacote.
        const margemMinimaPct = negociacao ? m.margemMinimaPct : null;
        const automatica =
          vigente !== null && margemMinimaPct !== null && dentroDaMargemMinima(BigInt(resultado.final), preco, margemMinimaPct);
        // Margem final negativa: só vai ao Diretor com a confirmação de quem envia (revisão 14/12/2026).
        if (!automatica && BigInt(resultado.final) < 0n && p.data.confirmaMargemNegativa === false) {
          throw new FalhaDoEnvio({ ok: false, erro: MSG_MARGEM_NEGATIVA, campos: { margemNegativa: MSG_MARGEM_NEGATIVA } });
        }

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
            regrasVersaoId: m.regrasVersaoId,
            rateio,
            resultado,
            alteracao,
            tipo,
            motivo,
            margemMinimaPct,
            aprovadaAutomaticamente: automatica,
            cobrancaAParte: m.cobrancaAParte,
            // Depois da venda, a versão é da venda (aplicada a ela na aprovação).
            vendaId: n ? n.vendaId : null,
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

        if (n) {
          // Depois da venda a viagem fica `vendida` (nada de `mudarStatusViagem`). Toda recusa da aplicação recusa o
          // envio, com a mensagem pelo perfil; a transação inteira é desfeita.
          if (automatica) {
            await mudarNegociacao(tx, usuario.id, n, { versaoId: ver.id });
            await aplicarNaVendaNa(tx, usuario.id, ver.id, estrategico);
            return { id: ver.id, numero: ver.numero, situacao: "aprovada" as const };
          }
          await mudarNegociacao(tx, usuario.id, n, { situacao: "enviada", versaoId: ver.id });
          const recusas = await recusasDaAplicacaoNa(tx, ver.id);
          if (recusas.length > 0) throw recusaPeloPerfil(recusas, estrategico);
          return { id: ver.id, numero: ver.numero, situacao: "diretor" as const };
        }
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
      if (e instanceof Desfazer) return falhaDoDesfazer(e, estrategico);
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

/**
 * Trava viagem e versão; só a última versão da viagem, e só `aguardando`, pode ser decidida. Na vendida, só a versão
 * da negociação (`venda_id`), com a negociação `enviada` apontando para ela (`n`). Tudo conferido antes de qualquer
 * escrita: duas decisões ao mesmo tempo dão `MSG_JA_DECIDIDO` à segunda, nunca um erro do núcleo da aplicação.
 */
async function travarPedido(
  tx: Transacao,
  versaoId: string,
  viagemId: string,
): Promise<{ v: ViagemLinha; ver: VersaoLinha; n: NegociacaoLinha | null } | Falha> {
  const v = await travarViagem(tx, viagemId);
  if (!v) return PEDIDO_NAO_ENCONTRADO;
  const [ver] = await tx.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, versaoId)).for("update");
  if (!ver || ver.viagemId !== v.id) return PEDIDO_NAO_ENCONTRADO;
  if (v.status === "vendida" && !ver.vendaId) return VENDIDA;
  if (ver.status !== "aguardando") return DECIDIDO;
  if (ver.numero !== (await proximoNumero(tx, viagemId)) - 1) return DECIDIDO;
  if (!ver.vendaId) return { v, ver, n: null };
  // Lida sob a trava da viagem (toda escrita na negociação a segura): a `for update` fica com o núcleo, na ordem.
  // A viagem pode ter negociações antigas (aplicadas ou desistidas): só a enviada com esta versão serve.
  const [enviada] = await tx
    .select()
    .from(negociacoes)
    .where(and(eq(negociacoes.viagemId, v.id), eq(negociacoes.versaoId, ver.id), eq(negociacoes.situacao, "enviada")));
  if (v.status !== "vendida" || !enviada) return DECIDIDO;
  return { v, ver, n: enviada };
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
  fn: (tx: Transacao, ctx: { v: ViagemLinha; ver: VersaoLinha; n: NegociacaoLinha | null; agora: Date }) => Promise<T | Falha>,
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
    // Recusa da aplicação sob a trava (o estado mudou desde o envio): a decisão inteira é desfeita e o Diretor vê a
    // mensagem detalhada.
    if (e instanceof Desfazer) return e.falha;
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
      async (tx, { v, ver, n, agora }) => {
        if ((ver.forma as FormaPagamento).antecipado) return { ok: false, erro: MSG_SEM_ANTECIPACAO };
        await decidirVersao(tx, usuario.id, ver, "aprovada", null, agora);
        // Depois da venda: aplica à venda sob a trava, que reconfere as recusas (a viagem continua `vendida`).
        if (n) await aplicarNaVendaNa(tx, usuario.id, ver.id, veCamadaEstrategica(usuario.perfil));
        else await mudarStatusViagem(tx, usuario.id, v, { status: "aprovado", versaoAprovadaId: ver.id }, agora);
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
      async (tx, { v, ver, n, agora }) => {
        await decidirVersao(tx, usuario.id, ver, "devolvida", m.data, agora);
        // Depois da venda: a negociação volta a `aberta` (edição liberada); a viagem não muda.
        if (n) {
          await mudarNegociacao(tx, usuario.id, n, { situacao: "aberta" });
          return {};
        }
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
      async (tx, { v, ver, n, agora }) => {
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
            // A nova herda da ajustada o tipo, o motivo, a venda e a cobrança à parte (spec §6.1).
            tipo: ver.tipo,
            motivo: ver.motivo,
            vendaId: ver.vendaId,
            cobrancaAParte: ver.cobrancaAParte,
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
        if (n) {
          // Depois da venda: a negociação passa a apontar para a ajustada, que é aplicada à venda sob a trava.
          await mudarNegociacao(tx, usuario.id, n, { versaoId: nova.id });
          await aplicarNaVendaNa(tx, usuario.id, nova.id, veCamadaEstrategica(usuario.perfil));
        } else {
          await mudarStatusViagem(tx, usuario.id, v, { status: "aprovado", versaoAprovadaId: nova.id }, agora);
        }
        return { id: nova.id, numero: nova.numero };
      },
      "Erro ao aprovar com ajuste",
      ref,
    );
  });
}

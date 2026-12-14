"use server";

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { MSG_NAO_CALCULA, resultadoDaVersao, type ResultadoVersao, type Snapshot } from "@/domain/aprovacoes";
import { msgConferenciaComFatura } from "@/domain/faturas";
import { dentroDaMargemMinima, formaAceitaNoFechamento, mesmaForma } from "@/domain/negociacao";
import { PERFIS_FINANCEIRO, PERFIS_VENDA } from "@/domain/perfis";
import { taxaDaForma, type FormaPagamento, type Rateio } from "@/domain/precificacao";
import {
  alteracaoNovaForma,
  dadosDaConferenciaSchema,
  fechamentoSchema,
  MSG_AGUARDANDO_DIRETOR,
  MSG_FORMA_DIFERENTE,
  MSG_FORMA_IGUAL,
  MSG_FORNECEDOR_CARTAO,
  MSG_JA_VENDIDA,
  MSG_MUDOU_DEPOIS_DA_APROVACAO,
  MSG_NAO_APROVADO,
  MSG_ORDEM_VENCIMENTOS,
  MSG_PARCELAS_MUDARAM,
  MSG_VIAGEM_VENDIDA,
  motivoNegociacaoSchema,
  novaFormaSchema,
  vencimentosEmOrdem,
} from "@/domain/venda-entrada";
import { hojeEmCuiaba } from "@/domain/clientes";
import { tarefasDaVenda } from "@/domain/tarefas";
import { comPerfil, ehUuid, errosDeCampo } from "@/server/acesso";
import { registrarAuditoria } from "@/server/auditoria";
import { LOCK_CPF } from "@/server/clientes/travas";
import { normalizarBusca } from "@/domain/busca";
import { db, type Transacao } from "@/server/db/client";
import {
  clientes,
  faturas,
  parcelasReceber,
  pessoas,
  vendas,
  versoesPrecificacao,
  viagens,
} from "@/server/db/schema";
import { auditarAlteracao, Desfazer, ehFalha, falha, naViagemVendidaNa, validarFornecedorCartaoNa, type Falha, type Feito, type Ok } from "@/server/financeiro/baixas-viagem";
import { lancarVendaNa } from "@/server/financeiro/venda";
import { agendarEnvios, enfileirarPastaDaViagem } from "@/server/integracoes/eventos";
import { criarTarefasAutomaticas } from "@/server/operacao/tarefas-automaticas";
import { lerRegrasDaVersao, regrasDaVersao, regrasVigentes } from "@/server/queries/regras";
import { travarViagem } from "@/server/trava-viagem";
import { abrirNegociacaoNa } from "@/server/vendas/negociacao";

// Só as Server Actions são exportadas (todo export de um arquivo "use server" vira endpoint).
//
// Trava (mesma ordem da 3a): lock consultivo da viagem → viagem `for update` → versão aprovada `for update`,
// antes de qualquer escrita em venda, parcelas, contas, pagamentos e comissões. Respostas só com ids.

export type FechamentoEntrada = {
  /** "AAAA-MM-DD". */
  aceiteEm: string;
  /** Tem de ser a forma da versão aprovada (tipo, antecipação e parcelas). */
  forma: FormaPagamento;
  /** Comprovante do aceite, como texto. */
  comprovante?: string | null;
  /** Observação para o financeiro. */
  observacao?: string | null;
};

export type CompletarVendaEntrada = {
  parcelas: { id: string; vencimento: string }[];
  faturaNome: string;
  faturaDocumento: string;
  fornecedorCartaoId?: string | null;
};

export type NovaFormaEntrada = {
  forma: FormaPagamento;
  /** Obrigatório: de 10 a 1.000 caracteres (é uma negociação com o cliente). */
  motivo?: string | null;
};

const ORCAMENTO_NAO_ENCONTRADO: Falha = { ok: false, erro: "Orçamento não encontrado" };
const JA_VENDIDA: Falha = { ok: false, erro: MSG_JA_VENDIDA };
const VENDIDA: Falha = { ok: false, erro: MSG_VIAGEM_VENDIDA };
const MUDOU: Falha = { ok: false, erro: MSG_MUDOU_DEPOIS_DA_APROVACAO };
const NAO_APROVADO: Falha = { ok: false, erro: MSG_NAO_APROVADO };
const AGUARDANDO: Falha = { ok: false, erro: MSG_AGUARDANDO_DIRETOR };
const FORMA_DIFERENTE: Falha = { ok: false, erro: MSG_FORMA_DIFERENTE };
const FORMA_IGUAL: Falha = { ok: false, erro: MSG_FORMA_IGUAL };
const NAO_CALCULA: Falha = { ok: false, erro: MSG_NAO_CALCULA };
const VENDA_NAO_ENCONTRADA = falha("Venda não encontrada");
const PARCELAS_MUDARAM = falha(MSG_PARCELAS_MUDARAM, "parcelas");
const FORNECEDOR_CARTAO = falha(MSG_FORNECEDOR_CARTAO, "fornecedorCartaoId");

type ViagemLinha = typeof viagens.$inferSelect;
type VersaoLinha = typeof versoesPrecificacao.$inferSelect;
type VendaLinha = typeof vendas.$inferSelect;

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

/**
 * Viagem travada em `aprovado`, com a versão aprovada travada. `vendida` → `vendidaFalha`; editada depois da
 * aprovação (em edição ou devolvida, com versão aprovada) → "O orçamento mudou…".
 */
async function travarAprovada(
  tx: Transacao,
  viagemId: string,
  vendidaFalha: Falha,
): Promise<{ v: ViagemLinha; ver: VersaoLinha } | Falha> {
  const v = await travarViagem(tx, viagemId);
  if (!v) return ORCAMENTO_NAO_ENCONTRADO;
  return aprovadaTravada(tx, v, vendidaFalha);
}

/** Núcleo de `travarAprovada`, com a viagem já travada. */
async function aprovadaTravada(
  tx: Transacao,
  v: ViagemLinha,
  vendidaFalha: Falha,
): Promise<{ v: ViagemLinha; ver: VersaoLinha } | Falha> {
  if (v.status === "vendida") return vendidaFalha;
  if (v.status === "aguardando_aprovacao") return AGUARDANDO;
  if (v.status !== "aprovado" || !v.versaoAprovadaId) return v.versaoAprovadaId ? MUDOU : NAO_APROVADO;
  const [ver] = await tx.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, v.versaoAprovadaId)).for("update");
  if (!ver) return NAO_APROVADO;
  return { v, ver };
}

async function mudarViagem(
  tx: Transacao,
  usuarioId: string,
  v: ViagemLinha,
  depois: Partial<Pick<ViagemLinha, "status" | "vendidaEm" | "notaCliente" | "versaoAprovadaId">>,
  agora: Date,
): Promise<void> {
  await tx
    .update(viagens)
    .set({ ...depois, atualizadoEm: agora })
    .where(eq(viagens.id, v.id));
  const antes = Object.fromEntries(Object.keys(depois).map((k) => [k, v[k as keyof ViagemLinha]]));
  await registrarAuditoria(tx, { usuarioId, tabela: "viagens", registroId: v.id, acao: "alterar", antes, depois });
}

function revalidar(viagemId: string) {
  revalidatePath("/propostas");
  revalidatePath("/viagens");
  revalidatePath(`/viagens/${viagemId}`);
  revalidatePath("/aprovacoes");
  revalidatePath("/tarefas");
  revalidatePath("/financeiro", "layout");
  revalidatePath("/financeiro/faturas");
  revalidatePath("/avisos");
  revalidatePath("/visao-geral");
}

// ---------------------------------------------------------------------------
// Fechamento
// ---------------------------------------------------------------------------

/**
 * Fecha a venda da versão aprovada: venda, parcelas a receber (preço ao cliente da versão em `parcelas` meses a
 * partir do primeiro vencimento, taxa financeira da aprovação repartida), uma conta a pagar por item não-Taxa
 * com a cotação escolhida (pagamento à vista padrão, 30 dias antes do início e nunca antes do aceite), comissões
 * a receber dos fornecedores comissionados. Marca a viagem como vendida, pendente de conferência financeira.
 */
export async function fecharVenda(viagemId: string, dados: FechamentoEntrada): Promise<{ ok: true; id: string } | Falha> {
  return comPerfil([...PERFIS_VENDA], async (usuario) => {
    if (!ehUuid(viagemId)) return ORCAMENTO_NAO_ENCONTRADO;
    const p = fechamentoSchema().safeParse(dados);
    if (!p.success) return falhaDeValidacao(p.error);
    const e = p.data;

    let r: { id: string } | Falha;
    let enfileirou = false;
    try {
      r = await db.transaction(async (tx) => {
        const t = await travarAprovada(tx, viagemId, JA_VENDIDA);
        if (ehFalha(t)) return t;
        const { v, ver } = t;
        const [jaHa] = await tx.select({ id: vendas.id }).from(vendas).where(eq(vendas.viagemId, viagemId));
        if (jaHa) return JA_VENDIDA;
        const aprovadaForma = ver.forma as FormaPagamento;
        if (!formaAceitaNoFechamento(e.forma, aprovadaForma)) return FORMA_DIFERENTE;
        if (!mesmaForma(e.forma, aprovadaForma)) {
          // Pix e cartão direto só trocam entre si quando a taxa das duas é a mesma nos Parâmetros da versão.
          const regras = await lerRegrasDaVersao(ver.regrasVersaoId, tx);
          const [ta, tb] = [taxaDaForma(e.forma, regras), taxaDaForma(aprovadaForma, regras)];
          if (ta.pct !== tb.pct || ta.fixo !== tb.fixo) return FORMA_DIFERENTE;
        }

        const venda = await lancarVendaNa(tx, usuario.id, v, { ...ver, forma: e.forma }, {
          aceiteEm: e.aceiteEm,
          comprovante: e.comprovante,
          observacao: e.observacao,
        });
        const agora = venda.criadoEm;
        await mudarViagem(tx, usuario.id, v, { status: "vendida", vendidaEm: agora }, agora);
        // As 5 tarefas da venda nascem na mesma transação (viagem travada); "venda" = o dia de `vendidaEm` em Cuiabá.
        const daVenda = tarefasDaVenda(hojeEmCuiaba(agora), v.inicio);
        await criarTarefasAutomaticas(tx, usuario.id, v, daVenda, "venda");
        // Pastas no Drive (se ligado): entram na fila nesta transação; a chamada vai depois do commit.
        const pasta = await enfileirarPastaDaViagem(tx, viagemId);
        enfileirou = pasta !== null;
        return { id: venda.id };
      });
    } catch (x) {
      if (x instanceof Desfazer) return x.falha;
      throw erroDeBanco("Erro ao fechar a venda", x);
    }
    if (ehFalha(r)) return r;
    revalidar(viagemId);
    if (enfileirou) agendarEnvios();
    return { ok: true, id: r.id };
  });
}

// ---------------------------------------------------------------------------
// Conferência financeira
// ---------------------------------------------------------------------------

/** Localiza a viagem e trava a venda na ordem compartilhada com baixas, conciliação e faturas. */
async function naVendaVendida(
  vendaId: string,
  mensagemErro: string,
  fn: (tx: Transacao, venda: VendaLinha) => Promise<Ok | Falha>,
): Promise<Ok | Falha> {
  if (!ehUuid(vendaId)) return VENDA_NAO_ENCONTRADA;
  let r: Feito | Falha;
  try {
    r = await db.transaction((tx) => naViagemVendidaNa(
      tx,
      async (t) => {
        const [venda] = await t.select({ viagemId: vendas.viagemId }).from(vendas).where(eq(vendas.id, vendaId));
        return venda?.viagemId ?? null;
      },
      VENDA_NAO_ENCONTRADA,
      async (t, v) => {
        const [venda] = await t.select().from(vendas).where(and(eq(vendas.id, vendaId), eq(vendas.viagemId, v.id))).for("update");
        if (!venda) return VENDA_NAO_ENCONTRADA;
        return fn(t, venda);
      },
    ));
  } catch (e) {
    throw erroDeBanco(mensagemErro, e);
  }
  if (ehFalha(r)) return r;
  revalidar(r.viagemId);
  return { ok: true };
}

export async function completarVenda(vendaId: string, dados: CompletarVendaEntrada): Promise<Ok | Falha> {
  return comPerfil([...PERFIS_FINANCEIRO], (usuario) => naVendaVendida(vendaId, "Erro ao conferir a venda", async (tx, venda) => {
    if (venda.conferidaEm) return falha("Esta venda já foi conferida");
    const parcelas = await tx.select().from(parcelasReceber)
      .where(eq(parcelasReceber.vendaId, venda.id))
      .orderBy(asc(parcelasReceber.numero))
      .for("update");
    const abertas = parcelas.filter((p) => p.status === "a_receber");
    const resultado = dadosDaConferenciaSchema(venda.aceiteEm).safeParse(dados);
    if (!resultado.success) return falhaDeValidacao(resultado.error);
    const e = resultado.data;
    const datasPorId = new Map(e.parcelas.map((p) => [p.id, p.vencimento]));
    if (e.parcelas.length !== abertas.length || abertas.some((p) => !datasPorId.has(p.id))) return PARCELAS_MUDARAM;
    // A ordem enviada pelo cliente não define o número da parcela.
    const ajustes = abertas.map((p) => ({ parcela: p, vencimento: datasPorId.get(p.id)! }));
    // A parcela à parte (revisão 11/12/2026) tem vencimento próprio: fica fora da ordem das combinadas.
    if (!vencimentosEmOrdem(ajustes.filter((a) => !a.parcela.aParte).map((a) => a.vencimento))) return falha(MSG_ORDEM_VENCIMENTOS, "parcelas");

    // Igual à view e a obterViagemVendida: cartão direto = há parcela do cartão não cancelada.
    const cartaoDireto = parcelas.some((p) => p.meio === "cartao_fornecedor" && p.status !== "cancelada");
    if (cartaoDireto && !e.fornecedorCartaoId && !venda.fornecedorCartaoId) return FORNECEDOR_CARTAO;
    if (cartaoDireto && e.fornecedorCartaoId) {
      const parcelasCartao = parcelas.filter((p) => p.meio === "cartao_fornecedor");
      const recusa = await validarFornecedorCartaoNa(tx, venda.viagemId, parcelasCartao, venda.fornecedorCartaoId, e.fornecedorCartaoId);
      if (recusa) return recusa;
    }
    // Parcela recebida antes da conferência: o vencimento provisório (aceite + 7) não pode ir para a fatura;
    // passa a ser a data em que foi recebida.
    const recebidas = parcelas.flatMap((p) =>
      p.status === "recebida" && p.recebidaEm ? [{ parcela: p, vencimento: p.recebidaEm }] : []);
    for (const { parcela, vencimento } of [...recebidas, ...ajustes]) {
      if (vencimento === parcela.vencimento) continue;
      await tx.update(parcelasReceber).set({ vencimento }).where(eq(parcelasReceber.id, parcela.id));
      await auditarAlteracao(tx, usuario.id, "parcelas_receber", parcela, { vencimento });
    }
    const depois = {
      faturaNome: e.faturaNome,
      faturaDocumento: e.faturaDocumento,
      ...(cartaoDireto && e.fornecedorCartaoId ? { fornecedorCartaoId: e.fornecedorCartaoId } : {}),
      primeiroVencimento: ajustes[0]?.vencimento ?? recebidas[0]?.vencimento ?? venda.primeiroVencimento,
      conferidaEm: new Date(),
      conferidaPor: usuario.id,
    };
    await tx.update(vendas).set(depois).where(eq(vendas.id, venda.id));
    await auditarAlteracao(tx, usuario.id, "vendas", venda, depois);
    await cpfDaFaturaNoTitularNa(tx, usuario.id, venda.viagemId, e.faturaNome, e.faturaDocumento);
    return { ok: true };
  }));
}

/**
 * Revisão de 11/12/2026: o CPF digitado na conferência vai para o titular quando a fatura está no nome dele e ele
 * ainda não tem CPF, para não digitar duas vezes. Não mexe se o CPF já for de outra pessoa ativa de outro cliente.
 * Travas na ordem de `salvarCliente` (lock do CPF → cliente → pessoas).
 */
async function cpfDaFaturaNoTitularNa(tx: Transacao, usuarioId: string, viagemId: string, nome: string, documento: string) {
  if (documento.length !== 11) return;
  await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_CPF})`);
  const [v] = await tx.select({ clienteId: viagens.clienteId }).from(viagens).where(eq(viagens.id, viagemId));
  const [cliente] = await tx.select().from(clientes).where(eq(clientes.id, v.clienteId)).for("update");
  const [titular] = await tx
    .select()
    .from(pessoas)
    .where(and(eq(pessoas.clienteId, v.clienteId), eq(pessoas.titular, true), isNull(pessoas.removidoEm)))
    .for("update");
  if (!titular || titular.cpf || normalizarBusca(titular.nome) !== normalizarBusca(nome)) return;
  const [dono] = await tx
    .select({ id: pessoas.id })
    .from(pessoas)
    .innerJoin(clientes, eq(clientes.id, pessoas.clienteId))
    .where(and(eq(pessoas.cpf, documento), isNull(pessoas.removidoEm), isNull(clientes.excluidoEm)))
    .limit(1);
  if (dono) return;
  await tx.update(pessoas).set({ cpf: documento }).where(eq(pessoas.id, titular.id));
  await auditarAlteracao(tx, usuarioId, "pessoas", titular, { cpf: documento });
  // A ficha aberta em outra aba fica velha: o `salvarCliente` dela recusa em vez de apagar o CPF.
  const atualizadoEm = new Date();
  await tx.update(clientes).set({ atualizadoEm }).where(eq(clientes.id, cliente.id));
}

export async function desfazerConferencia(vendaId: string): Promise<Ok | Falha> {
  return comPerfil([...PERFIS_FINANCEIRO], (usuario) => naVendaVendida(vendaId, "Erro ao desfazer a conferência", async (tx, venda) => {
    // Só a fatura ativa trava (C5): a venda de uma fatura cancelada pode ter a conferência revista.
    const [fatura] = await tx.select({ numero: faturas.numero }).from(faturas).where(and(eq(faturas.vendaId, venda.id), isNull(faturas.canceladaEm)));
    if (fatura) return falha(msgConferenciaComFatura(fatura.numero));
    if (!venda.conferidaEm) return falha("Esta venda ainda não foi conferida");
    const depois = { conferidaEm: null, conferidaPor: null };
    await tx.update(vendas).set(depois).where(eq(vendas.id, venda.id));
    await auditarAlteracao(tx, usuario.id, "vendas", venda, depois);
    return { ok: true };
  }));
}

// ---------------------------------------------------------------------------
// Nova forma acordada
// ---------------------------------------------------------------------------

/**
 * Cliente acordou outra forma de pagamento (negociação só de forma, spec §6.3): nova versão `negociacao_cliente`
 * com o motivo, o snapshot, preço, dias, regras e rateio da aprovada e a nova forma (o resultado é recalculado: a
 * taxa muda a margem). Dentro da Margem mínima vigente, nasce `aprovada` sem o Diretor e a viagem continua
 * `aprovado` com ela; fora, fica `aguardando` e a viagem `aguardando_aprovacao` (a aprovada fica até a decisão).
 * A resposta é a mesma do envio (`situacao`), sem margem nem limite.
 */
export async function pedirNovaForma(
  viagemId: string,
  dados: NovaFormaEntrada,
): Promise<{ ok: true; id: string; numero: number; situacao: "aprovada" | "diretor" } | Falha> {
  return comPerfil([...PERFIS_VENDA], async (usuario) => {
    if (!ehUuid(viagemId)) return ORCAMENTO_NAO_ENCONTRADO;
    // O limite é política de hoje (Parâmetros vigentes); o cálculo usa as regras da versão aprovada.
    const { margemMinimaPct } = (await regrasVigentes()).valores;

    let r: { id: string; numero: number; situacao: "aprovada" | "diretor" } | Falha;
    try {
      r = await db.transaction(async (tx) => {
        const t = await travarAprovada(tx, viagemId, VENDIDA);
        if (ehFalha(t)) return t;
        const { v, ver } = t;
        const regras = await regrasDaVersao(ver.regrasVersaoId, tx);
        const p = novaFormaSchema(regras.parcelamentoMaximo).safeParse(dados);
        if (!p.success) return falhaDeValidacao(p.error);
        const { forma, motivo } = p.data;
        if (mesmaForma(forma, ver.forma as FormaPagamento)) return FORMA_IGUAL;
        const snapshot = ver.snapshot as Snapshot;
        let resultado: ResultadoVersao;
        try {
          resultado = { ...resultadoDaVersao(snapshot, ver.preco, forma, ver.dias, ver.rateio as Rateio, regras), origem: "nova_forma" };
        } catch {
          return NAO_CALCULA;
        }
        // Aprovada sem o Diretor quando cabe na margem mínima ou quando a nova forma não piora a margem da versão
        // aprovada (mesmo preço; ex.: aprovado no cartão, cliente paga no Pix). Revisão 14/12/2026.
        const margemAprovada = (ver.resultado as ResultadoVersao | null)?.final;
        const naoPiora = margemAprovada != null && BigInt(resultado.final) >= BigInt(margemAprovada);
        const automatica = naoPiora || dentroDaMargemMinima(BigInt(resultado.final), ver.preco, margemMinimaPct);
        const agora = new Date();
        const [max] = await tx
          .select({ n: sql<number>`coalesce(max(${versoesPrecificacao.numero}), 0)::int` })
          .from(versoesPrecificacao)
          .where(eq(versoesPrecificacao.viagemId, viagemId));
        const [nova] = await tx
          .insert(versoesPrecificacao)
          .values({
            viagemId,
            numero: max.n + 1,
            status: automatica ? "aprovada" : "aguardando",
            snapshot,
            preco: ver.preco,
            forma,
            dias: ver.dias,
            regrasVersaoId: ver.regrasVersaoId,
            rateio: ver.rateio,
            resultado,
            alteracao: alteracaoNovaForma(motivo),
            tipo: "negociacao_cliente",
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
          registroId: nova.id,
          acao: "criar",
          depois: semId(nova),
        });
        if (automatica) {
          await mudarViagem(tx, usuario.id, v, { versaoAprovadaId: nova.id }, agora);
          return { id: nova.id, numero: nova.numero, situacao: "aprovada" as const };
        }
        await mudarViagem(tx, usuario.id, v, { status: "aguardando_aprovacao" }, agora);
        return { id: nova.id, numero: nova.numero, situacao: "diretor" as const };
      });
    } catch (x) {
      throw erroDeBanco("Erro ao enviar a nova forma", x);
    }
    if (ehFalha(r)) return r;
    revalidar(viagemId);
    // Só os quatro campos, montados à mão (Review Focus 3).
    return { ok: true, id: r.id, numero: r.numero, situacao: r.situacao };
  });
}

// ---------------------------------------------------------------------------
// Negociação com o cliente (antes da venda)
// ---------------------------------------------------------------------------

/**
 * Registrar negociação (os cinco perfis, C4). Antes da venda (spec §6.3): na viagem `aprovado`, volta a `em_edicao`
 * com `notaCliente` = motivo (a versão aprovada fica). Na `vendida` (§6.4): abre a negociação depois da venda
 * (`abrirNegociacaoNa`: R1, R2, R6, foto e `notaCliente`); a viagem continua `vendida`.
 */
export async function registrarNegociacao(viagemId: string, motivo: string): Promise<{ ok: true } | Falha> {
  return comPerfil([...PERFIS_VENDA], async (usuario) => {
    if (!ehUuid(viagemId)) return ORCAMENTO_NAO_ENCONTRADO;
    const p = motivoNegociacaoSchema.safeParse(motivo);
    if (!p.success) return { ok: false, erro: p.error.issues[0].message, campos: { motivo: p.error.issues[0].message } };

    let r: Falha | null;
    try {
      r = await db.transaction(async (tx) => {
        const v = await travarViagem(tx, viagemId);
        if (!v) return ORCAMENTO_NAO_ENCONTRADO;
        if (v.status === "vendida") {
          const a = await abrirNegociacaoNa(tx, usuario.id, v, p.data);
          return ehFalha(a) ? a : null;
        }
        const t = await aprovadaTravada(tx, v, VENDIDA);
        if (ehFalha(t)) return t;
        await mudarViagem(tx, usuario.id, t.v, { status: "em_edicao", notaCliente: p.data }, new Date());
        return null;
      });
    } catch (x) {
      throw erroDeBanco("Erro ao registrar a negociação", x);
    }
    if (r) return r;
    revalidar(viagemId);
    return { ok: true };
  });
}

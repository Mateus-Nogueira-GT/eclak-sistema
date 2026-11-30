import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { ResultadoVersao, Snapshot } from "@/domain/aprovacoes";
import { cicloDoCartao } from "@/domain/caixa";
import { hojeEmCuiaba } from "@/domain/clientes";
import {
  planejarAplicacao,
  type ContaEstado,
  type EstadoVenda,
  type ParcelaEstado,
  type Recusa,
  type ResumoAplicacao,
  type VersaoNova,
} from "@/domain/negociacao";
import type { FormaPagamento } from "@/domain/precificacao";
import { registrarAuditoria } from "@/server/auditoria";
import type { Transacao } from "@/server/db/client";
import {
  anexos,
  cartoesCorporativos,
  comissoes,
  contasPagar,
  faturas,
  faturasCartao,
  fornecedores,
  negociacoes,
  pagamentosFornecedor,
  parcelasReceber,
  reembolsos,
  vendas,
  versoesPrecificacao,
  viagemPassageiros,
  viagens,
  type NegociacaoLinha,
} from "@/server/db/schema";
import { auditarAlteracao, vendaCartaoDireto } from "@/server/financeiro/baixas-viagem";
import { regrasDaVersao } from "@/server/queries/regras";
import { negociacaoEmAndamentoNa } from "@/server/vendas/negociacao";
import { conferirPassageiros } from "@/server/viagens/criar";

// Aplicação da versão pós-venda (V2) à venda (spec §6.5). Fora dos arquivos "use server" de propósito: todo export
// de lá vira endpoint. O chamador já travou a viagem (`travarViagem`); daqui em diante as travas seguem a ordem das
// Global Constraints: versão → venda → parcelas (por número) → contas (por id) → pagamentos → comissões → anexos
// (leitura) → faturas do cartão (só na escrita das contas, por `travarFaturasNa`) → negociação → passageiros.
// Toda recusa é decidida antes de qualquer escrita. O resumo e o plano carregam dinheiro: só para quem vê a camada
// estratégica (quem expõe é a action, mais adiante).

type VersaoLinha = typeof versoesPrecificacao.$inferSelect;
type VendaLinha = typeof vendas.$inferSelect;
type ViagemLinha = typeof viagens.$inferSelect;
type ParcelaLinha = typeof parcelasReceber.$inferSelect;

const semId = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== "id"));

type EstadoLido = {
  estado: EstadoVenda;
  viagem: ViagemLinha;
  venda: VendaLinha;
  parcelas: ParcelaLinha[];
  /** A negociação em andamento (aberta ou enviada), travada quando `travar`. */
  negociacao: NegociacaoLinha | null;
};

/**
 * Lê o estado da venda da viagem para `planejarAplicacao`. Com `travar`, trava na ordem das Global Constraints
 * (versão da venda, venda, parcelas, contas, pagamentos, comissões, negociação e passageiros, `for update`); anexos,
 * reembolsos, nomes e faturas são só lidos. Nunca escreve (nem cria fatura do cartão).
 */
async function lerNa(tx: Transacao, viagemId: string, travar: boolean): Promise<EstadoLido> {
  const [viagem] = await tx.select().from(viagens).where(eq(viagens.id, viagemId));
  if (!viagem) throw new Error("Viagem não encontrada");
  const [ref] = await tx.select({ versaoId: vendas.versaoId }).from(vendas).where(eq(vendas.viagemId, viagemId));
  if (!ref) throw new Error("Venda não encontrada");

  const qVersao = tx.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, ref.versaoId));
  const [versao] = travar ? await qVersao.for("update") : await qVersao;
  const qVenda = tx.select().from(vendas).where(eq(vendas.viagemId, viagemId));
  const [venda] = travar ? await qVenda.for("update") : await qVenda;
  if (venda.versaoId !== versao.id) throw new Error("A versão da venda mudou durante a leitura");

  const qParcelas = tx.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, venda.id)).orderBy(asc(parcelasReceber.numero));
  const parcelas = travar ? await qParcelas.for("update") : await qParcelas;

  // Todas as contas ativas da viagem (canceladas e retiradas incluídas: o domínio filtra as vigentes, N11).
  const qContas = tx
    .select()
    .from(contasPagar)
    .where(and(eq(contasPagar.viagemId, viagemId), isNull(contasPagar.excluidoEm)))
    .orderBy(asc(contasPagar.id));
  const contas = travar ? await qContas.for("update") : await qContas;
  const idsContas = contas.map((c) => c.id);

  const qPagamentos = tx
    .select()
    .from(pagamentosFornecedor)
    .where(inArray(pagamentosFornecedor.contaId, idsContas))
    .orderBy(asc(pagamentosFornecedor.contaId), asc(pagamentosFornecedor.numero));
  const pagamentos = idsContas.length === 0 ? [] : travar ? await qPagamentos.for("update") : await qPagamentos;

  const qComissoes = tx
    .select()
    .from(comissoes)
    .where(inArray(comissoes.contaId, idsContas))
    .orderBy(asc(comissoes.id));
  const coms = idsContas.length === 0 ? [] : travar ? await qComissoes.for("update") : await qComissoes;

  // Anexos ativos das parcelas e dos pagamentos (leitura).
  const donos = [...parcelas.map((p) => p.id), ...pagamentos.map((p) => p.id)];
  const comAnexo = new Set(
    donos.length === 0
      ? []
      : (
          await tx
            .select({ donoId: anexos.donoId })
            .from(anexos)
            .where(and(inArray(anexos.donoTipo, ["parcela", "pagamento"]), inArray(anexos.donoId, donos), isNull(anexos.excluidoEm)))
        ).map((a) => a.donoId),
  );

  // Reembolso da 5b ligado à conta: qualquer caso (também o cancelado), a leitura conservadora do spec §6.5.3.
  const comReembolso = new Set(
    idsContas.length === 0
      ? []
      : (await tx.select({ contaId: reembolsos.contaPagarId }).from(reembolsos).where(inArray(reembolsos.contaPagarId, idsContas))).map((r) => r.contaId),
  );

  const idsFornecedores = [...new Set(contas.map((c) => c.fornecedorId).filter((x): x is string => x !== null))];
  const nomes = new Map(
    idsFornecedores.length === 0
      ? []
      : (await tx.select({ id: fornecedores.id, nome: fornecedores.nome }).from(fornecedores).where(inArray(fornecedores.id, idsFornecedores))).map((f) => [f.id, f.nome]),
  );

  const hoje = hojeEmCuiaba();

  // Cartão corporativo: o cartão da última linha com cartão (a mesma regra de `atualizarPrevistoNa`) e a fatura do
  // ciclo de hoje já paga? Só leitura: a fatura que falta não é criada (a trava de verdade é a de `travarFaturasNa`).
  const cicloDeHojePago = async (contaId: string, forma: string | null): Promise<boolean> => {
    if (forma !== "cartao_corporativo") return false;
    const linhas = pagamentos.filter((p) => p.contaId === contaId);
    const cartaoId = [...linhas].reverse().find((l) => l.cartaoId)?.cartaoId ?? null;
    if (!cartaoId) return false;
    const [k] = await tx
      .select({ diaFechamento: cartoesCorporativos.diaFechamento, diaVencimento: cartoesCorporativos.diaVencimento })
      .from(cartoesCorporativos)
      .where(eq(cartoesCorporativos.id, cartaoId));
    if (!k) return false;
    const { fechamento } = cicloDoCartao(hoje, k.diaFechamento, k.diaVencimento);
    const [f] = await tx
      .select({ status: faturasCartao.status })
      .from(faturasCartao)
      .where(and(eq(faturasCartao.cartaoId, cartaoId), eq(faturasCartao.fechamento, fechamento)));
    return f?.status === "baixado";
  };

  const contasEstado: ContaEstado[] = [];
  for (const c of contas) {
    const com = coms.find((x) => x.contaId === c.id) ?? null;
    contasEstado.push({
      id: c.id,
      itemId: c.itemId,
      fornecedorId: c.fornecedorId,
      fornecedor: c.fornecedorId ? (nomes.get(c.fornecedorId) ?? null) : null,
      descricao: c.descricao,
      moeda: c.moeda,
      status: c.status,
      previstoBrl: c.previstoBrl,
      previstoVendaBrl: c.previstoVendaBrl,
      comissaoTipo: c.comissaoTipo,
      comissaoTipoVenda: c.comissaoTipoVenda,
      retiradaVersaoId: c.retiradaVersaoId,
      pagamentos: pagamentos
        .filter((p) => p.contaId === c.id)
        .map((p) => ({
          id: p.id,
          numero: p.numero,
          status: p.status,
          valorOriginal: p.valorOriginal,
          valorBrlPrevisto: p.valorBrlPrevisto,
          valorBrlPago: p.valorBrlPago,
          faturaCartaoId: p.faturaCartaoId,
          repasseParcelaId: p.repasseParcelaId,
          temAnexo: comAnexo.has(p.id),
        })),
      comissao: com ? { id: com.id, status: com.status, valorPrevisto: com.valorPrevisto } : null,
      temReembolso: comReembolso.has(c.id),
      cicloDeHojePago: await cicloDeHojePago(c.id, c.forma),
    });
  }

  const parcelasEstado: ParcelaEstado[] = parcelas.map((p) => ({
    id: p.id,
    numero: p.numero,
    totalParcelas: p.totalParcelas,
    status: p.status,
    valor: p.valor,
    vencimento: p.vencimento,
    meio: p.meio,
    taxaPrevista: p.taxaPrevista,
    temAnexo: comAnexo.has(p.id),
  }));

  const [fatura] = await tx
    .select({ id: faturas.id })
    .from(faturas)
    .where(and(eq(faturas.vendaId, venda.id), isNull(faturas.canceladaEm)))
    .limit(1);
  const cartaoDireto = (await vendaCartaoDireto(tx, viagemId)) !== null;

  // Negociação (travada antes dos passageiros, na ordem das travas).
  let negociacao: NegociacaoLinha | null;
  if (travar) negociacao = await negociacaoEmAndamentoNa(tx, viagemId);
  else {
    const [n] = await tx
      .select()
      .from(negociacoes)
      .where(and(eq(negociacoes.viagemId, viagemId), inArray(negociacoes.situacao, ["aberta", "enviada"])));
    negociacao = n ?? null;
  }

  const qPassageiros = tx
    .select({ pessoaId: viagemPassageiros.pessoaId })
    .from(viagemPassageiros)
    .where(eq(viagemPassageiros.viagemId, viagemId))
    .orderBy(asc(viagemPassageiros.pessoaId));
  const passageiros = (travar ? await qPassageiros.for("update") : await qPassageiros).map((p) => p.pessoaId);

  return {
    estado: {
      vendaId: venda.id,
      viagemId,
      conciliada: viagem.conciliadaEm !== null,
      cartaoDireto,
      total: venda.total,
      forma: venda.forma as FormaPagamento,
      versao: { id: versao.id, numero: versao.numero, snapshot: versao.snapshot as Snapshot, preco: versao.preco },
      parcelas: parcelasEstado,
      contas: contasEstado,
      passageiros,
      faturaEmitida: fatura !== undefined,
      inicio: viagem.inicio,
      fim: viagem.fim,
      hoje,
    },
    viagem,
    venda,
    parcelas,
    negociacao,
  };
}

/**
 * Estado da venda da viagem (spec §6.5) no formato de `planejarAplicacao`. Com `travar`, trava na ordem das Global
 * Constraints (o chamador já travou a viagem); sem, só lê (prévia). `cicloDeHojePago`: conta com forma
 * `cartao_corporativo` → cartão da última linha com `cartaoId` → a fatura desse cartão no ciclo de hoje
 * (`cicloDoCartao`) existe e está `baixado`. Lido sem criar fatura.
 */
export async function lerEstadoDaVendaNa(tx: Transacao, viagemId: string, opcoes: { travar: boolean }): Promise<EstadoVenda> {
  return (await lerNa(tx, viagemId, opcoes.travar)).estado;
}

/** Modalidade atual dos fornecedores das cotações escolhidas nos dois snapshots. */
async function modalidadesNa(tx: Transacao, snapshots: Snapshot[]): Promise<Record<string, "net" | "comissionado">> {
  const ids = [...new Set(snapshots.flatMap((s) => s.itens.map((i) => i.escolhida.fornecedorId)).filter((x): x is string => x !== null))];
  if (ids.length === 0) return {};
  const linhas = await tx.select({ id: fornecedores.id, modalidade: fornecedores.modalidade }).from(fornecedores).where(inArray(fornecedores.id, ids));
  return Object.fromEntries(linhas.map((m) => [m.id, m.modalidade]));
}

/** Preço ao cliente da versão; sem ele (versão antiga), recalculado como em `lancarVendaNa`. */
async function precoClienteDa(tx: Transacao, ver: VersaoLinha): Promise<string> {
  const res = ver.resultado as ResultadoVersao;
  if (res.precoCliente !== undefined) return res.precoCliente;
  const regras = await regrasDaVersao(ver.regrasVersaoId, tx);
  return (ver.preco + BigInt(ver.dias) * BigInt(regras.taxaServicoPorDia)).toString();
}

const ORDEM_RECUSA: Recusa["codigo"][] = ["R1", "R2", "R10", "R13", "R3", "R4", "R5", "R7"];

/**
 * Aplica a versão pós-venda `versaoId` à venda (spec §6.5): venda, versão vigente da viagem, parcelas, passageiros
 * (N16), negociação `aplicada` e a versão com o resumo. O chamador já travou a viagem. Toda recusa (§6.7) vem antes
 * de qualquer escrita. Um plano de contas diferente de `manter` ainda não é aplicado (Task 13).
 * Lança `Error` quando o chamador viola o contrato: versão de outra venda, não aprovada, já aplicada, ou sem a
 * negociação em andamento que a enviou.
 */
export async function aplicarVersaoNaVendaNa(
  tx: Transacao,
  usuarioId: string,
  versaoId: string,
): Promise<{ ok: true; resumo: ResumoAplicacao } | { ok: false; recusas: Recusa[] }> {
  const [ver] = await tx.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, versaoId)).for("update");
  if (!ver) throw new Error("Versão não encontrada");
  if (ver.status !== "aprovada" && ver.status !== "aprovada_com_ajuste") throw new Error("Versão não aprovada");
  if (ver.aplicadaEm !== null) throw new Error("Versão já aplicada");

  const lido = await lerNa(tx, ver.viagemId, true);
  const { estado, viagem, venda, negociacao: n } = lido;
  if (ver.vendaId !== venda.id) throw new Error("Versão de outra venda");
  if (!n || n.versaoId !== ver.id) throw new Error("Negociação da versão não encontrada");

  const snapshot = ver.snapshot as Snapshot;
  const nova: VersaoNova = {
    id: ver.id,
    numero: ver.numero,
    snapshot,
    preco: ver.preco,
    forma: ver.forma as FormaPagamento,
    resultado: { ...(ver.resultado as ResultadoVersao), precoCliente: await precoClienteDa(tx, ver) },
  };
  const modalidades = await modalidadesNa(tx, [estado.versao.snapshot, snapshot]);
  const plano = planejarAplicacao(estado, nova, { modalidades, passageirosNovos: n.passageiros });

  // R13 com pessoa de outro cliente (ou removida): a conferência do orçamento, sobre a lista sem repetidos.
  const recusas: Recusa[] = "recusas" in plano ? [...plano.recusas] : [];
  if (n.passageiros && n.passageiros.length > 0 && !recusas.some((r) => r.codigo === "R13")) {
    const alheio = await conferirPassageiros(tx, viagem.clienteId, [...new Set(n.passageiros)]);
    if (alheio) recusas.push({ codigo: "R13", alheio: true });
  }
  if (recusas.length > 0) {
    recusas.sort((a, b) => ORDEM_RECUSA.indexOf(a.codigo) - ORDEM_RECUSA.indexOf(b.codigo));
    return { ok: false, recusas };
  }
  if ("recusas" in plano) throw new Error("Plano sem recusas e sem plano");
  if (plano.contas.some((c) => c.acao !== "manter")) throw new Error("contas: Task 13");

  const agora = new Date();

  // Venda e versão vigente da viagem (a proposta passa a mostrar a V2). `versao_inicial_id`, aceite e dados da
  // fatura não mudam; a venda a completar continua a completar (C2).
  const depoisVenda = { versaoId: ver.id, total: plano.venda.total, forma: plano.venda.forma, parcelas: plano.venda.parcelas };
  await tx.update(vendas).set(depoisVenda).where(eq(vendas.id, venda.id));
  await auditarAlteracao(tx, usuarioId, "vendas", venda, depoisVenda);
  const depoisViagem = { versaoAprovadaId: ver.id, notaCliente: null, atualizadoEm: agora };
  await tx.update(viagens).set(depoisViagem).where(eq(viagens.id, viagem.id));
  await auditarAlteracao(tx, usuarioId, "viagens", viagem, { versaoAprovadaId: ver.id, notaCliente: null });

  // Parcelas: alteradas no lugar, as que sobram apagadas, as que faltam criadas (§6.5.2). Recebida e cancelada nunca.
  const porId = new Map(lido.parcelas.map((p) => [p.id, p]));
  for (const a of plano.parcelas.alterar) {
    const p = porId.get(a.id)!;
    const depois: Partial<ParcelaLinha> = {};
    if (p.valor !== a.valor) depois.valor = a.valor;
    if (p.vencimento !== a.vencimento) depois.vencimento = a.vencimento;
    if (p.meio !== a.meio) depois.meio = a.meio;
    if (p.taxaPrevista !== a.taxaPrevista) depois.taxaPrevista = a.taxaPrevista;
    if (p.totalParcelas !== a.totalParcelas) depois.totalParcelas = a.totalParcelas;
    if (Object.keys(depois).length === 0) continue;
    await tx.update(parcelasReceber).set(depois).where(eq(parcelasReceber.id, p.id));
    await auditarAlteracao(tx, usuarioId, "parcelas_receber", p, depois);
  }
  for (const id of plano.parcelas.apagar) {
    const p = porId.get(id)!;
    await tx.delete(parcelasReceber).where(eq(parcelasReceber.id, id));
    await registrarAuditoria(tx, { usuarioId, tabela: "parcelas_receber", registroId: id, acao: "excluir", antes: semId(p) });
  }
  if (plano.parcelas.criar.length > 0) {
    const criadas = await tx
      .insert(parcelasReceber)
      .values(plano.parcelas.criar.map((c) => ({ viagemId: viagem.id, vendaId: venda.id, ...c })))
      .returning();
    for (const x of criadas) await registrarAuditoria(tx, { usuarioId, tabela: "parcelas_receber", registroId: x.id, acao: "criar", depois: semId(x) });
  }

  // Passageiros (N16): uma auditoria por linha, `registroId` = a pessoa.
  for (const pessoaId of plano.passageiros.saem) {
    await tx.delete(viagemPassageiros).where(and(eq(viagemPassageiros.viagemId, viagem.id), eq(viagemPassageiros.pessoaId, pessoaId)));
    await registrarAuditoria(tx, { usuarioId, tabela: "viagem_passageiros", registroId: pessoaId, acao: "excluir", antes: { viagemId: viagem.id, pessoaId } });
  }
  for (const pessoaId of plano.passageiros.entram) {
    await tx.insert(viagemPassageiros).values({ viagemId: viagem.id, pessoaId });
    await registrarAuditoria(tx, { usuarioId, tabela: "viagem_passageiros", registroId: pessoaId, acao: "criar", depois: { viagemId: viagem.id, pessoaId } });
  }

  // Negociação aplicada (situação e encerramento juntos: CHECK `negociacoes_encerrada`).
  const depoisN = { situacao: "aplicada" as const, versaoId: ver.id, encerradaPor: usuarioId, encerradaEm: agora };
  await tx.update(negociacoes).set(depoisN).where(eq(negociacoes.id, n.id));
  await auditarAlteracao(tx, usuarioId, "negociacoes", n, depoisN);

  // A versão guarda quem aplicou e o resumo (§6.5.6).
  const depoisVer = { aplicadaPor: usuarioId, aplicadaEm: agora, aplicacao: plano.resumo };
  await tx.update(versoesPrecificacao).set(depoisVer).where(eq(versoesPrecificacao.id, ver.id));
  await auditarAlteracao(tx, usuarioId, "versoes_precificacao", ver, depoisVer);

  return { ok: true, resumo: plano.resumo };
}

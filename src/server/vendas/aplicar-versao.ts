import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { ResultadoVersao, Snapshot } from "@/domain/aprovacoes";
import { cicloDoCartao } from "@/domain/caixa";
import { hojeEmCuiaba } from "@/domain/clientes";
import {
  contaNoTipo,
  mensagemDaRecusa,
  planejarAplicacao,
  type ContaEstado,
  type EstadoVenda,
  type ParcelaEstado,
  type PlanoAplicacao,
  type Recusa,
  type ResumoAplicacao,
  type VersaoNova,
  type CobrancaAParte,
} from "@/domain/negociacao";
import type { FormaPagamento } from "@/domain/precificacao";
import { primeiroVencimentoDasParcelas, vencimentoPadraoFornecedor } from "@/domain/venda";
import { registrarAuditoria } from "@/server/auditoria";
import { db, type Transacao } from "@/server/db/client";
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
import { auditarAlteracao, Desfazer, ehFalha, vendaCartaoDireto } from "@/server/financeiro/baixas-viagem";
import { atualizarPrevistoNa, cancelarComissaoNa, criarContaDaVendaNa } from "@/server/financeiro/contas-viagem";
import { lerRegrasDaVersao } from "@/server/queries/regras";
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
type ContaLinha = typeof contasPagar.$inferSelect;
type PagamentoLinha = typeof pagamentosFornecedor.$inferSelect;
type ComissaoLinha = typeof comissoes.$inferSelect;

const semId = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== "id"));

type EstadoLido = {
  estado: EstadoVenda;
  viagem: ViagemLinha;
  venda: VendaLinha;
  parcelas: ParcelaLinha[];
  contas: ContaLinha[];
  pagamentos: PagamentoLinha[];
  comissoes: ComissaoLinha[];
  /** Nome do cartão em que cairia o complemento da conta (só as contas no cartão corporativo): o texto da R7. */
  cartoes: Map<string, string>;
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
  const cartoes = new Map<string, string>();

  // Cartão corporativo: o cartão da última linha com cartão (a mesma regra de `atualizarPrevistoNa`) e a fatura do
  // ciclo de hoje já paga? Só leitura: a fatura que falta não é criada (a trava de verdade é a de `travarFaturasNa`).
  const cicloDeHojePago = async (contaId: string, forma: string | null): Promise<boolean> => {
    if (forma !== "cartao_corporativo") return false;
    const linhas = pagamentos.filter((p) => p.contaId === contaId);
    const cartaoId = [...linhas].reverse().find((l) => l.cartaoId)?.cartaoId ?? null;
    if (!cartaoId) return false;
    const [k] = await tx
      .select({ nome: cartoesCorporativos.nome, diaFechamento: cartoesCorporativos.diaFechamento, diaVencimento: cartoesCorporativos.diaVencimento })
      .from(cartoesCorporativos)
      .where(eq(cartoesCorporativos.id, cartaoId));
    if (!k) return false;
    cartoes.set(contaId, k.nome);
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
      cambioAplicado: c.cambioAplicado,
      forma: c.forma,
      descontoAVistaPct: c.descontoAVistaPct,
      status: c.status,
      previstoBrl: c.previstoBrl,
      excessoPagoBrl: c.excessoPagoBrl,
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
          valorOriginalPago: p.valorOriginalPago,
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
    aParte: p.aParte,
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
    contas,
    pagamentos,
    comissoes: coms,
    cartoes,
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
async function precoClienteDa(tx: Transacao, ver: Pick<VersaoLinha, "resultado" | "regrasVersaoId" | "preco" | "dias">): Promise<string> {
  const res = ver.resultado as ResultadoVersao;
  if (res.precoCliente !== undefined) return res.precoCliente;
  const regras = await lerRegrasDaVersao(ver.regrasVersaoId, tx);
  return (ver.preco + BigInt(ver.dias) * BigInt(regras.taxaServicoPorDia)).toString();
}

/**
 * Executa o plano das contas (§6.5.3, tabela §6.6). Linha paga, comissão baixada (recebida ou "não será recebida"),
 * linha em fatura do cartão e conciliação nunca mudam nos campos da baixa; da comissão baixada só o plano
 * (`base_brl`, `pct`, `valor_previsto`) é rebaseado. Uma recusa que só aparece aqui (a R7 dentro de
 * `atualizarPrevistoNa`, ou o previsto abaixo do pago numa corrida) desfaz a transação inteira (`Desfazer`).
 */
async function aplicarContasNa(
  tx: Transacao,
  usuarioId: string,
  lido: EstadoLido,
  a: { versao: VersaoLinha; snapshot: Snapshot; plano: PlanoAplicacao["contas"]; agora: Date },
): Promise<void> {
  const { viagem, estado } = lido;
  const contaPorId = new Map(lido.contas.map((c) => [c.id, c]));
  const comissaoDa = (contaId: string) => lido.comissoes.find((c) => c.contaId === contaId) ?? null;
  const retirada = { retiradaVersaoId: a.versao.id, retiradaEm: a.agora };
  const zerada = (id: string | null) => (id ? (lido.comissoes.find((c) => c.id === id) ?? null) : null);

  for (const p of a.plano) {
    if (p.acao === "manter") continue;

    if (p.acao === "criar") {
      await criarContaDaVendaNa(tx, usuarioId, viagem.id, p.gerada, vencimentoPadraoFornecedor(viagem.inicio, estado.hoje));
      continue;
    }

    const conta = contaPorId.get(p.contaId)!;

    if (p.acao === "ajustar") {
      // O previsto atual primeiro, com a linha da conta antes do update (o câmbio antigo converte o previsto antigo).
      // O motivo só muda com o previsto: um ajuste só de descrição ou comissão não apaga o motivo do financeiro.
      const motivo = p.previstoBrl !== conta.previstoBrl ? `Negociação com o cliente: V${a.versao.numero}` : null;
      // O complemento, o previsto na moeda e o excesso do piso vêm do plano (a mesma regra da R7 e do pago acima).
      const r = await atualizarPrevistoNa(
        tx,
        usuarioId,
        viagem,
        conta,
        p.previstoBrl,
        motivo,
        { antes: estado.versao.snapshot, depois: a.snapshot },
        { reprevisao: p.reprevisao, complemento: p.complemento, excesso: p.excesso, cambioNovo: p.campos.cambioAplicado },
      );
      if (ehFalha(r)) throw new Desfazer(r);
      const depois = { ...p.campos, previstoVendaBrl: p.previstoVendaBrl };
      await tx.update(contasPagar).set(depois).where(eq(contasPagar.id, conta.id));
      await auditarAlteracao(tx, usuarioId, "contas_pagar", conta, depois);

      const com = comissaoDa(conta.id);
      if (p.comissaoPlano && com && com.status !== "cancelada") {
        // Só o plano; a baixa (recebida em, valor recebido, conta bancária) nunca muda.
        const plano = { baseBrl: p.comissaoPlano.baseBrl, pct: p.comissaoPlano.pct, valorPrevisto: p.comissaoPlano.valorPrevisto };
        await tx.update(comissoes).set(plano).where(eq(comissoes.id, com.id));
        await auditarAlteracao(tx, usuarioId, "comissoes", com, plano);
      }
      if (p.comissaoNova) {
        // `comissaoNova` só existe com a conta `a_receber`: o vencimento é o da comissão nesse tipo.
        const previstaPara = contaNoTipo(a.snapshot, conta, "a_receber", viagem.fim)!.comissao!.previstaPara;
        const nova = { baseBrl: p.comissaoNova.baseBrl, pct: p.comissaoNova.pct, valorPrevisto: p.comissaoNova.valorPrevisto, previstaPara };
        if (com) {
          // Uma comissão por conta (`comissoes_conta_unico`): a cancelada volta a prevista, como em `definirComissaoTipo`.
          const reativada = { status: "prevista" as const, ...nova };
          await tx.update(comissoes).set(reativada).where(eq(comissoes.id, com.id));
          await auditarAlteracao(tx, usuarioId, "comissoes", com, reativada);
        } else {
          const [x] = await tx
            .insert(comissoes)
            .values({ viagemId: viagem.id, contaId: conta.id, fornecedorId: conta.fornecedorId, ...nova })
            .returning();
          await registrarAuditoria(tx, { usuarioId, tabela: "comissoes", registroId: x.id, acao: "criar", depois: semId(x) });
        }
      }
      continue;
    }

    if (p.acao === "cancelar") {
      // Sem dinheiro comprometido: as linhas em aberto ficam (a lista as mostra "cancelado").
      const depois = { status: "cancelada" as const, ...retirada };
      await tx.update(contasPagar).set(depois).where(eq(contasPagar.id, conta.id));
      await auditarAlteracao(tx, usuarioId, "contas_pagar", conta, depois);
      const com = zerada(p.cancelarComissaoId);
      if (com && com.status === "prevista") await cancelarComissaoNa(tx, usuarioId, com);
      continue;
    }

    // Retirada com dinheiro comprometido: continua ativa; as linhas em aberto fora do cartão são apagadas, as pagas
    // e as do cartão ficam; a versão vigente não planeja esse custo (`previsto_venda_brl = 0`).
    for (const id of p.apagarPagamentos) {
      const linha = lido.pagamentos.find((x) => x.id === id)!;
      await tx.delete(pagamentosFornecedor).where(eq(pagamentosFornecedor.id, id));
      await registrarAuditoria(tx, { usuarioId, tabela: "pagamentos_fornecedor", registroId: id, acao: "excluir", antes: semId(linha) });
    }
    // A retirada sai das vigentes: o excesso do piso deixa de valer.
    const depois = {
      ...retirada,
      previstoBrl: p.previstoBrl,
      previstoVendaBrl: 0n,
      status: p.status,
      ...(conta.excessoPagoBrl !== 0n ? { excessoPagoBrl: 0n } : {}),
    };
    await tx.update(contasPagar).set(depois).where(eq(contasPagar.id, conta.id));
    await auditarAlteracao(tx, usuarioId, "contas_pagar", conta, depois);
    const prevista = zerada(p.cancelarComissaoId);
    if (prevista && prevista.status === "prevista") await cancelarComissaoNa(tx, usuarioId, prevista);
    const baixada = zerada(p.zerarComissaoId);
    if (baixada && baixada.valorPrevisto !== 0n) {
      // O plano da V2 é zero; a baixa fica (a ponte mostra "Comissão recebida" pelo valor recebido).
      const plano = { valorPrevisto: 0n };
      await tx.update(comissoes).set(plano).where(eq(comissoes.id, baixada.id));
      await auditarAlteracao(tx, usuarioId, "comissoes", baixada, plano);
    }
  }
}

const ORDEM_RECUSA: Recusa["codigo"][] = ["R1", "R2", "R14", "R10", "R13", "R3", "R4", "R5", "R7"];

/** O que o plano precisa da versão nova: a linha gravada ou a versão montada da prévia (sem id). */
type VersaoParaPlanejar = Pick<VersaoLinha, "id" | "numero" | "snapshot" | "preco" | "forma" | "resultado" | "regrasVersaoId" | "dias" | "cobrancaAParte">;

/**
 * Planeja a aplicação de `ver` sobre o estado `lido` (sem escrever nada): o plano, ou as recusas do §6.7 em ordem.
 * `passageirosNovos`: os da negociação (nulo: a lista não muda).
 */
async function planejarSobreNa(
  tx: Transacao,
  lido: EstadoLido,
  ver: VersaoParaPlanejar,
  passageirosNovos: string[] | null,
): Promise<{ plano: PlanoAplicacao } | { recusas: Recusa[] }> {
  const { estado, viagem } = lido;
  const snapshot = ver.snapshot as Snapshot;
  const nova: VersaoNova = {
    id: ver.id,
    numero: ver.numero,
    snapshot,
    preco: ver.preco,
    forma: ver.forma as FormaPagamento,
    resultado: { ...(ver.resultado as ResultadoVersao), precoCliente: await precoClienteDa(tx, ver) },
    cobrancaAParte: (ver.cobrancaAParte as CobrancaAParte | null) ?? null,
  };
  const modalidades = await modalidadesNa(tx, [estado.versao.snapshot, snapshot]);
  const plano = planejarAplicacao(estado, nova, { modalidades, passageirosNovos });

  // R13 com pessoa de outro cliente (ou removida): a conferência do orçamento, sobre a lista sem repetidos.
  const recusas: Recusa[] = "recusas" in plano ? [...plano.recusas] : [];
  if (passageirosNovos && passageirosNovos.length > 0 && !recusas.some((r) => r.codigo === "R13")) {
    const alheio = await conferirPassageiros(tx, viagem.clienteId, [...new Set(passageirosNovos)]);
    if (alheio) recusas.push({ codigo: "R13", alheio: true });
  }
  if (recusas.length > 0) {
    // R7 com o nome do cartão em que o complemento cairia (o plano puro não o conhece).
    for (const [i, r] of recusas.entries()) {
      if (r.codigo !== "R7") continue;
      const conta = estado.contas.find((c) => c.cicloDeHojePago && (c.fornecedor ?? c.descricao) === r.fornecedor);
      const cartao = conta ? lido.cartoes.get(conta.id) : undefined;
      if (cartao) recusas[i] = { ...r, cartao };
    }
    recusas.sort((a, b) => ORDEM_RECUSA.indexOf(a.codigo) - ORDEM_RECUSA.indexOf(b.codigo));
    return { recusas };
  }
  if ("recusas" in plano) throw new Error("Plano sem recusas e sem plano");
  return { plano };
}

/**
 * Lê o estado travado e planeja a aplicação de `ver` (sem escrever nada): o plano, ou as recusas do §6.7 em ordem.
 * Lança `Error` para versão de outra venda ou sem a negociação em andamento que a enviou (contrato do chamador).
 */
async function planejarNa(
  tx: Transacao,
  ver: VersaoLinha,
): Promise<{ lido: EstadoLido; n: NegociacaoLinha; plano: PlanoAplicacao } | { recusas: Recusa[] }> {
  const lido = await lerNa(tx, ver.viagemId, true);
  const { venda, negociacao: n } = lido;
  if (ver.vendaId !== venda.id) throw new Error("Versão de outra venda");
  if (!n || n.versaoId !== ver.id) throw new Error("Negociação da versão não encontrada");
  const r = await planejarSobreNa(tx, lido, ver, n.passageiros);
  return "recusas" in r ? r : { lido, n, plano: r.plano };
}

/**
 * Prévia da aplicação (o bloco "Efeito na venda" do Diretor e dos financeiros, spec §7.3), só lendo: o estado da
 * venda é lido sem trava (`lerNa(…, false)`) e nada é escrito. `ver`: a versão gravada (a `aguardando` ou a
 * aprovada ainda não aplicada) ou a montada dos itens vivos. Devolve o resumo da aplicação ou as recusas na ordem
 * do §6.7. `null` quando a viagem não tem venda, a versão é de outra venda ou já foi aplicada. O resumo leva
 * dinheiro: só para a camada estratégica (o chamador confere o perfil).
 */
export async function previaDaAplicacaoNa(
  tx: Transacao,
  viagemId: string,
  ver: VersaoParaPlanejar & { vendaId: string | null; aplicadaEm: Date | null },
  passageirosNovos: string[] | null,
): Promise<{ resumo: ResumoAplicacao } | { recusas: Recusa[] } | null> {
  const [ref] = await tx.select({ id: vendas.id }).from(vendas).where(eq(vendas.viagemId, viagemId));
  if (!ref || ver.vendaId !== ref.id || ver.aplicadaEm !== null) return null;
  const lido = await lerNa(tx, viagemId, false);
  const r = await planejarSobreNa(tx, lido, ver, passageirosNovos);
  return "recusas" in r ? r : { resumo: r.plano.resumo };
}

/** A prévia com as recusas já em texto (o detalhado do §6.7, N12: só Diretor e financeiros a recebem). */
export type PreviaNegociacao = { plano: ResumoAplicacao | null; recusas: string[] };

/** `previaDaAplicacaoNa` com as mensagens detalhadas. O chamador confere o perfil (camada estratégica). */
export function previaEmTexto(r: { resumo: ResumoAplicacao } | { recusas: Recusa[] }): PreviaNegociacao {
  return "recusas" in r ? { plano: null, recusas: r.recusas.map((x) => mensagemDaRecusa(x, true)) } : { plano: r.resumo, recusas: [] };
}

/**
 * Prévia de uma versão gravada (a `aguardando` do pedido ao Diretor, ou a aprovada ainda não aplicada), numa
 * transação só de leitura e sem trava. `null` nos casos de `previaDaAplicacaoNa`.
 */
export async function previaDaVersaoGravada(ver: VersaoLinha, passageirosNovos: string[] | null): Promise<PreviaNegociacao | null> {
  const r = await db.transaction((tx) => previaDaAplicacaoNa(tx, ver.viagemId, ver, passageirosNovos));
  return r === null ? null : previaEmTexto(r);
}

/**
 * As recusas (§6.7, em ordem) que a aplicação da versão `versaoId` teria agora, sem escrever nada: o envio fora da
 * Margem mínima confere a versão `aguardando` antes de mandá-la ao Diretor (toda recusa recusa o envio). O chamador
 * já travou a viagem; a negociação já aponta para a versão (`versao_id`). Vazio = a aplicação passaria.
 */
export async function recusasDaAplicacaoNa(tx: Transacao, versaoId: string): Promise<Recusa[]> {
  const [ver] = await tx.select().from(versoesPrecificacao).where(eq(versoesPrecificacao.id, versaoId)).for("update");
  if (!ver) throw new Error("Versão não encontrada");
  if (ver.aplicadaEm !== null) throw new Error("Versão já aplicada");
  const r = await planejarNa(tx, ver);
  return "recusas" in r ? r.recusas : [];
}

/**
 * Aplica a versão pós-venda `versaoId` à venda (spec §6.5): venda, versão vigente da viagem, parcelas, passageiros
 * (N16), negociação `aplicada` e a versão com o resumo. O chamador já travou a viagem. Toda recusa (§6.7) vem antes
 * de qualquer escrita; contas, pagamentos e comissões seguem o plano (`aplicarContasNa`).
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

  const r = await planejarNa(tx, ver);
  if ("recusas" in r) return { ok: false, recusas: r.recusas };
  const { lido, n, plano } = r;
  const { viagem, venda } = lido;
  const snapshot = ver.snapshot as Snapshot;

  const agora = new Date();

  // Versão vigente da viagem (a proposta passa a mostrar a V2). A venda é gravada depois das parcelas (o primeiro
  // vencimento segue as novas); `versao_inicial_id`, aceite e dados da fatura não mudam; a venda a completar continua
  // a completar (C2).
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

  // A venda depois das parcelas: o primeiro vencimento segue as parcelas novas (a regra de `completarVenda`).
  const parcelasDepois = await tx.select().from(parcelasReceber).where(eq(parcelasReceber.vendaId, venda.id));
  const primeiroVencimento = primeiroVencimentoDasParcelas(parcelasDepois, venda.primeiroVencimento);
  const depoisVenda = {
    versaoId: ver.id,
    total: plano.venda.total,
    forma: plano.venda.forma,
    parcelas: plano.venda.parcelas,
    ...(primeiroVencimento !== venda.primeiroVencimento ? { primeiroVencimento } : {}),
  };
  await tx.update(vendas).set(depoisVenda).where(eq(vendas.id, venda.id));
  await auditarAlteracao(tx, usuarioId, "vendas", venda, depoisVenda);

  // Contas a pagar, pagamentos e comissões (§6.5.3), na ordem do plano: a conta que sai é cancelada ou retirada
  // antes da conta nova do mesmo item (o índice de conta vigente por item).
  await aplicarContasNa(tx, usuarioId, lido, { versao: ver, snapshot, plano: plano.contas, agora });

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

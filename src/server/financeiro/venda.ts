import "server-only";

import { inArray } from "drizzle-orm";
import { MSG_NAO_CALCULA, type ResultadoVersao, type Snapshot } from "@/domain/aprovacoes";
import type { FormaPagamento } from "@/domain/precificacao";
import {
  alocarTaxasPrevistas,
  aplicarFormaFornecedor,
  contasDoSnapshot,
  cronogramaRecebimento,
  meioDaForma,
  primeiroVencimentoProvisorio,
  vencimentoPadraoFornecedor,
} from "@/domain/venda";
import { MSG_PARCELAS } from "@/domain/venda-entrada";
import { registrarAuditoria } from "@/server/auditoria";
import type { Transacao } from "@/server/db/client";
import { comissoes, contasPagar, fornecedores, pagamentosFornecedor, parcelasReceber, vendas, type versoesPrecificacao } from "@/server/db/schema";
import { Desfazer, falha, type ViagemLinha } from "@/server/financeiro/baixas-viagem";
import { regrasDaVersao } from "@/server/queries/regras";

type VersaoLinha = typeof versoesPrecificacao.$inferSelect;
type DadosAceite = {
  aceiteEm: string;
  comprovante?: string | null;
  observacao?: string | null;
};

const semId = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== "id"));

/** Preço ao cliente gravado na versão; versões antigas, sem ele, recalculam com as regras da versão. */
async function totalAReceber(tx: Transacao, ver: VersaoLinha): Promise<bigint> {
  const res = ver.resultado as ResultadoVersao;
  if (res.precoCliente !== undefined) return BigInt(res.precoCliente);
  const regras = await regrasDaVersao(ver.regrasVersaoId, tx);
  return ver.preco + BigInt(ver.dias) * BigInt(regras.taxaServicoPorDia);
}

/** Lança e audita o financeiro da venda com a viagem e a versão já travadas pelo chamador. */
export async function lancarVendaNa(
  tx: Transacao,
  usuarioId: string,
  v: ViagemLinha,
  ver: VersaoLinha,
  dados: DadosAceite,
): Promise<typeof vendas.$inferSelect> {
  const viagemId = v.id;
  const forma = ver.forma as FormaPagamento;
  const total = await totalAReceber(tx, ver);
  if (BigInt(forma.parcelas) > total) throw new Desfazer(falha(MSG_PARCELAS, "parcelas"));
  const primeiroVencimento = primeiroVencimentoProvisorio(dados.aceiteEm);
  const res = ver.resultado as ResultadoVersao;
  const cronograma = cronogramaRecebimento(total, forma.parcelas, primeiroVencimento);
  const taxas = alocarTaxasPrevistas(BigInt(res.taxa), cronograma.map((x) => x.valor));
  const snapshot = ver.snapshot as Snapshot;
  const idsFornecedores = [
    ...new Set(snapshot.itens.map((i) => i.escolhida.fornecedorId).filter((x): x is string => x !== null)),
  ];
  const modalidades =
    idsFornecedores.length === 0
      ? []
      : await tx
          .select({ id: fornecedores.id, modalidade: fornecedores.modalidade })
          .from(fornecedores)
          .where(inArray(fornecedores.id, idsFornecedores));
  const contas = contasDoSnapshot(snapshot, Object.fromEntries(modalidades.map((m) => [m.id, m.modalidade])), v.fim);
  const vencimento = vencimentoPadraoFornecedor(v.inicio, dados.aceiteEm);
  const agora = new Date();
  const audit = (tabela: string, linha: { id: string } & Record<string, unknown>) =>
    registrarAuditoria(tx, { usuarioId, tabela, registroId: linha.id, acao: "criar", depois: semId(linha) });

  const [venda] = await tx
    .insert(vendas)
    .values({
      viagemId,
      versaoId: ver.id,
      // A venda nasce com a versão do aceite como vigente e inicial (etapa 4, spec §5.2).
      versaoInicialId: ver.id,
      aceiteEm: dados.aceiteEm,
      forma,
      parcelas: forma.parcelas,
      primeiroVencimento,
      total,
      comprovante: dados.comprovante,
      observacao: dados.observacao,
      criadoPor: usuarioId,
      criadoEm: agora,
    })
    .returning();
  await audit("vendas", venda);

  const meio = meioDaForma(forma);
  const parcelas = await tx
    .insert(parcelasReceber)
    .values(
      cronograma.map((x, i) => ({
        viagemId,
        vendaId: venda.id,
        numero: x.numero,
        totalParcelas: forma.parcelas,
        vencimento: x.vencimento,
        valor: x.valor,
        meio,
        taxaPrevista: taxas[i],
      })),
    )
    .returning();
  for (const x of parcelas) await audit("parcelas_receber", x);

  for (const c of contas) {
    let linhas;
    try {
      linhas = aplicarFormaFornecedor(c, { tipo: "a_vista", vencimento }, c.descontoAVistaPct);
    } catch {
      throw new Desfazer(falha(MSG_NAO_CALCULA));
    }
    const [conta] = await tx
      .insert(contasPagar)
      .values({
        viagemId,
        itemId: c.itemId,
        cotacaoId: c.cotacaoId,
        fornecedorId: c.fornecedorId,
        descricao: c.descricao,
        aereo: c.aereo,
        moeda: c.moeda,
        valorOriginal: c.valorOriginal,
        cambioAplicado: c.cambioAplicado,
        previstoVendaBrl: c.previstoBrl,
        previstoBrl: c.previstoBrl,
        comissaoPct: c.comissaoPct,
        comissaoTipo: c.comissaoTipo,
        comissaoTipoVenda: c.comissaoTipo,
        descontoAVistaPct: c.descontoAVistaPct,
        forma: "a_vista",
      })
      .returning();
    await audit("contas_pagar", conta);
    const pags = await tx
      .insert(pagamentosFornecedor)
      .values(
        linhas.map((l) => ({
          contaId: conta.id,
          numero: l.numero,
          vencimento: l.vencimento ?? vencimento,
          valorOriginal: l.valorOriginal,
          valorBrlPrevisto: l.valorBrlPrevisto,
        })),
      )
      .returning();
    for (const x of pags) await audit("pagamentos_fornecedor", x);
    if (c.comissao) {
      const [com] = await tx
        .insert(comissoes)
        .values({
          viagemId,
          contaId: conta.id,
          fornecedorId: c.fornecedorId,
          baseBrl: c.comissao.baseBrl,
          pct: c.comissao.pct,
          valorPrevisto: c.comissao.valor,
          previstaPara: c.comissao.previstaPara,
        })
        .returning();
      await audit("comissoes", com);
    }
  }

  return venda;
}

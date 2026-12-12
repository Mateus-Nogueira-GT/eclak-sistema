import "server-only";
import { asc, eq, inArray } from "drizzle-orm";
import {
  custosDoSnapshot,
  itensComCotacaoSemFornecedor,
  itensDoSnapshot,
  MSG_NAO_CALCULA,
  MSG_SEM_FORNECEDOR,
  MSG_VALOR_MENOR_TAXA,
  precoCalculado,
  resultadoDaVersao,
  type ResultadoVersao,
  type CotacaoSnapshot,
  type Snapshot,
} from "@/domain/aprovacoes";
import { herdarAjustes, soInclusaoDeItens, type CobrancaAParte, type TipoVersao } from "@/domain/negociacao";
import { pct1, resultadoDoPreco, type FormaPagamento, type Rateio } from "@/domain/precificacao";
import { hojeEmCuiaba } from "@/domain/clientes";
import { somarDias } from "@/domain/venda";
import { diasDaViagem } from "@/domain/viagens";
import type { Transacao } from "@/server/db/client";
import { pessoas, viagemPassageiros, viagens, versoesPrecificacao, type NegociacaoLinha } from "@/server/db/schema";
import { lerRegrasDaVersao, lerRegrasVigentes } from "@/server/queries/regras";
import { sincronizarTaxaRoteiro } from "@/server/taxa-roteiro";
import { lerItens } from "@/server/viagens/itens";
import { substituidasNa } from "@/server/viagens/versoes";

// Montagem da versão de preço (snapshot, preço e resultado), comum ao envio para aprovação e à prévia da negociação.
// Fora dos arquivos "use server" de propósito: todo export de lá vira endpoint. A viagem já vem travada.

type Falha = { ok: false; erro: string; campos?: Record<string, string> };
type ViagemLinha = typeof viagens.$inferSelect;
type VersaoLinha = typeof versoesPrecificacao.$inferSelect;

export type VersaoMontada = {
  snapshot: Snapshot;
  preco: bigint;
  forma: FormaPagamento;
  dias: number;
  rateio: Rateio;
  regrasVersaoId: string;
  resultado: ResultadoVersao;
  /** A Margem mínima dos Parâmetros vigentes (política de hoje), também depois da venda. */
  margemMinimaPct: string;
  /** Cobrança à parte (só inclusão de itens depois da venda); nula nas outras versões. */
  cobrancaAParte: CobrancaAParte | null;
};

/** Pedido de cobrança à parte: a forma e o vencimento escolhidos, ou "se couber" (a prévia: Pix em 7 dias, se for só inclusão). */
export type PedidoAParte = { forma: FormaPagamento; vencimento: string } | "se_couber" | null;

export const MSG_A_PARTE_SO_INCLUSAO =
  "Cobrar à parte só vale quando a negociação apenas inclui itens: os itens vendidos, as cotações e os passageiros não podem mudar.";

/**
 * Monta a versão a partir dos itens vivos:
 * - regras: antes da venda, as vigentes; depois (`v` vendida, `ctx.vigente` = a versão da venda), as da versão da
 *   venda (§6.2). A Margem mínima é sempre a vigente;
 * - sincroniza a taxa de roteiro com essas regras (escreve: quem recebe uma `Falha` desfaz a transação);
 * - recusa cotação sem fornecedor cadastrado ou com fornecedor excluído, aéreo incluído (C9); depois da venda, a
 *   cotação da versão vigente com o mesmo fornecedor tolera a exclusão (como a escolhida, só a que já era a escolhida);
 * - com versão vigente, os itens herdam o ajuste do Diretor (`herdarAjustes`, C6/N5) e o rateio é o da vigente;
 * - passageiros: os da negociação quando a lista existe; senão, os de hoje;
 * - preço: na negociação, o valor negociado menos a taxa de serviço ("Valor menor que a taxa de serviço" se ficar
 *   negativo, antes de qualquer escrita); na revisão interna, `precoEstrategico` (o chamador só o passa para a
 *   camada estratégica); sem nenhum, a fórmula na forma.
 */
export async function montarVersaoNa(
  tx: Transacao,
  v: ViagemLinha,
  entrada: { forma: FormaPagamento; valorNegociado: bigint | null; tipo: TipoVersao; precoEstrategico: bigint | null; aParte?: PedidoAParte },
  ctx: { vigente: VersaoLinha | null; negociacao: NegociacaoLinha | null; usuarioId: string },
): Promise<VersaoMontada | Falha> {
  const { vigente, negociacao } = ctx;
  const vig = await lerRegrasVigentes();
  const depoisDaVenda = v.status === "vendida" && vigente !== null;
  const regras = depoisDaVenda ? await lerRegrasDaVersao(vigente.regrasVersaoId, tx) : vig.valores;
  const regrasVersaoId = depoisDaVenda ? vigente.regrasVersaoId : vig.versaoId;
  const dias = diasDaViagem(v.inicio, v.fim);
  const ehNegociacao = entrada.tipo === "negociacao_cliente";

  // Valor negociado: o pacote é o valor menos a taxa de serviço (a mesma de `resultadoDaVersao`). Igual à taxa dá
  // pacote 0, aceito (N7).
  let precoNegociado: bigint | null = null;
  if (ehNegociacao && entrada.valorNegociado !== null) {
    precoNegociado = entrada.valorNegociado - BigInt(dias) * BigInt(regras.taxaServicoPorDia);
    if (precoNegociado < 0n) return { ok: false, erro: MSG_VALOR_MENOR_TAXA, campos: { valorNegociado: MSG_VALOR_MENOR_TAXA } };
  }

  // A taxa de roteiro acompanha as regras da versão antes do snapshot.
  await sincronizarTaxaRoteiro(tx, v.id, regras, ctx.usuarioId, new Date());
  const lidos = await lerItens(tx, v.id);
  // Depois da venda, a cotação vendida (mesma cotação, mesmo fornecedor da versão vigente) aceita o fornecedor excluído
  // do cadastro depois da venda: recusá-la forçaria a troca de fornecedor (retira a conta paga). Como a escolhida de
  // hoje, só a que já era a escolhida do item na vigente; as outras da vigente, só como alternativa. Antes da venda, nada.
  const par = (c: CotacaoSnapshot) => `${c.id}:${c.fornecedorId}`;
  const itensVigentes = depoisDaVenda ? (vigente.snapshot as Snapshot).itens : null;
  const toleradas = itensVigentes
    ? {
        todas: new Set(itensVigentes.flatMap((i) => i.cotacoes).filter((c) => c.fornecedorId !== null).map(par)),
        escolhidas: new Set(itensVigentes.map((i) => i.escolhida).filter((c) => c.fornecedorId !== null).map(par)),
      }
    : undefined;
  const semFornecedor = itensComCotacaoSemFornecedor(lidos, toleradas);
  if (semFornecedor.length > 0) return { ok: false, erro: MSG_SEM_FORNECEDOR(semFornecedor) };
  const vivos = itensDoSnapshot(lidos);
  if ("erro" in vivos) return { ok: false, erro: vivos.erro };
  const itens = vigente ? herdarAjustes(vigente.snapshot as Snapshot, await substituidasNa(tx, v.id), vivos) : vivos;

  const propostos = depoisDaVenda ? (negociacao?.passageiros ?? null) : null;
  const passageiros = propostos
    ? propostos.length === 0
      ? []
      : await tx
          .select({ id: pessoas.id, nome: pessoas.nome })
          .from(pessoas)
          .where(inArray(pessoas.id, propostos))
          .orderBy(asc(pessoas.ordem), asc(pessoas.nome))
    : await tx
        .select({ id: pessoas.id, nome: pessoas.nome })
        .from(viagemPassageiros)
        .innerJoin(pessoas, eq(pessoas.id, viagemPassageiros.pessoaId))
        .where(eq(viagemPassageiros.viagemId, v.id))
        .orderBy(asc(pessoas.ordem), asc(pessoas.nome));
  const snapshot: Snapshot = { destino: v.destino, inicio: v.inicio, fim: v.fim, passageiros, itens };
  // Com versão vigente, o rateio dela (pode ser o que o Diretor escolheu no ajuste, C6); senão, o dos Parâmetros.
  const rateio = vigente ? (vigente.rateio as Rateio) : regras.rateio.metodo;

  // Cobrança à parte (revisão 11/12/2026): o preço é o da venda mais o preço da fórmula do custo a mais (os itens
  // novos), nas regras da venda e na forma escolhida para a cobrança (a taxa dela entra no preço do extra). Assim o
  // desconto ou o ajuste do Diretor na venda ficam como estavam.
  let cobrancaAParte: CobrancaAParte | null = null;
  let precoAParte: bigint | null = null;
  if (entrada.aParte && depoisDaVenda) {
    const vendido = vigente.snapshot as Snapshot;
    if (soInclusaoDeItens(vendido, snapshot)) {
      const escolha = entrada.aParte === "se_couber" ? { forma: { tipo: "pix", parcelas: 1 } as FormaPagamento, vencimento: somarDias(hojeEmCuiaba(), 7) } : entrada.aParte;
      const custoAMais = custosDoSnapshot(snapshot).custo - custosDoSnapshot(vendido).custo;
      const diferenca = custoAMais > 0n ? precoCalculado(custoAMais, escolha.forma, regras) : 0n;
      if (diferenca === null) return { ok: false, erro: MSG_NAO_CALCULA };
      precoAParte = vigente.preco + diferenca;
      const taxa = diferenca > 0n ? resultadoDoPreco(diferenca, 0n, escolha.forma, regras).taxas : 0n;
      cobrancaAParte = { forma: escolha.forma, vencimento: escolha.vencimento, taxa: taxa.toString() };
    } else if (entrada.aParte !== "se_couber") {
      return { ok: false, erro: MSG_A_PARTE_SO_INCLUSAO };
    }
  }

  const precoInformado = precoAParte ?? (ehNegociacao ? precoNegociado : entrada.precoEstrategico);
  const preco = precoInformado ?? precoCalculado(custosDoSnapshot(snapshot).custo, entrada.forma, regras);
  if (preco === null) return { ok: false, erro: MSG_NAO_CALCULA };
  let resultado: ResultadoVersao;
  try {
    resultado = resultadoDaVersao(snapshot, preco, entrada.forma, dias, rateio, regras);
  } catch {
    return { ok: false, erro: MSG_NAO_CALCULA };
  }
  if (cobrancaAParte && depoisDaVenda) {
    // A taxa da versão: a da forma da venda sobre o que já foi vendido mais a da cobrança à parte sobre o extra
    // (não a da forma da venda sobre o total). A margem antes e depois do fixo acompanha.
    const taxaCalculada = BigInt(resultado.taxa);
    const taxaReal = resultadoDoPreco(vigente.preco, 0n, entrada.forma, regras).taxas + BigInt(cobrancaAParte.taxa);
    const ajuste = taxaReal - taxaCalculada;
    const antesN = BigInt(resultado.antes) - ajuste;
    const finalN = BigInt(resultado.final) - ajuste;
    resultado = { ...resultado, taxa: taxaReal.toString(), antes: antesN.toString(), antesPct: pct1(antesN, preco), final: finalN.toString(), finalPct: pct1(finalN, preco) };
  }
  return { snapshot, preco, forma: entrada.forma, dias, rateio, regrasVersaoId, resultado, margemMinimaPct: vig.valores.margemMinimaPct, cobrancaAParte };
}

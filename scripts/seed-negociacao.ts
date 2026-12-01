/**
 * Seed da Etapa 4 (negociação e Proposta V2), depois de todos os outros seeds. Usa os mesmos núcleos do app
 * (`abrirNegociacaoNa`, `montarVersaoNa`, `aplicarVersaoNaVendaNa`) numa transação sob `travarViagem`, na ordem do
 * envio da action; nunca insere em tabela financeira.
 *  - Família Ribeiro (vendida, com entrada recebida e pagamentos pagos): negociação aberta e enviada pelo consultor com um
 *    valor negociado dentro da Margem mínima. A V2 nasce aprovada sem o Diretor, é aplicada à venda e fica A CONFERIR
 *    (o aviso e a aba "A conferir" de /financeiro/negociacoes).
 *  - Família Teixeira (vendida, a completar): negociação `aberta`, sem envio (o selo de negociação na ficha).
 * Idempotente: pula a viagem que já tem negociação. Casal Vasconcelos (conciliada, fatura 1405/1406) não é tocada.
 */
import { eq, sql as sqlDrizzle } from "drizzle-orm";
import type { Sql } from "./seed-orcamentos";

async function negociacaoDe(sql: Sql, grupo: string, destino: string): Promise<{ viagemId: string; temNegociacao: boolean } | null> {
  const [v] = await sql`
    select v.id, v.status, exists (select 1 from negociacoes n where n.viagem_id = v.id) as tem
    from viagens v join clientes c on c.id = v.cliente_id
    where c.grupo = ${grupo} and v.destino = ${destino} and v.status = 'vendida' and v.excluido_em is null`;
  return v ? { viagemId: v.id as string, temNegociacao: v.tem as boolean } : null;
}

/** Devolve quantas negociações foram criadas (a segunda execução devolve 0). */
export async function semearNegociacoes(sql: Sql): Promise<number> {
  const { db } = await import("../src/server/db/client");
  const { travarViagem } = await import("../src/server/trava-viagem");
  const { registrarAuditoria } = await import("../src/server/auditoria");
  const { abrirNegociacaoNa, negociacaoEmAndamentoNa } = await import("../src/server/vendas/negociacao");
  const { montarVersaoNa } = await import("../src/server/vendas/montar-versao");
  const { aplicarVersaoNaVendaNa } = await import("../src/server/vendas/aplicar-versao");
  const { versaoVigenteNa } = await import("../src/server/viagens/versoes");
  const { negociacoes, versoesPrecificacao, vendas } = await import("../src/server/db/schema");
  const { dentroDaMargemMinima } = await import("../src/domain/negociacao");
  type Forma = import("../src/domain/precificacao").FormaPagamento;

  const [consultor] = await sql`select id from usuarios where email = 'consultor@eclak.local'`;
  if (!consultor) throw new Error("Falta o usuário consultor do seed");
  const consultorId = consultor.id as string;
  let criadas = 0;

  // 1) Ribeiro: V2 aplicada e a conferir.
  const ribeiro = await negociacaoDe(sql, "Família Ribeiro", "Portugal e Espanha");
  if (ribeiro && !ribeiro.temNegociacao) {
    await db.transaction(async (tx) => {
      const v = await travarViagem(tx, ribeiro.viagemId);
      if (!v) throw new Error("Viagem da Ribeiro não encontrada");
      const aberta = await abrirNegociacaoNa(tx, consultorId, v, "Cliente pediu para incluir mais um passeio e fechou um novo valor (seed local).");
      if (!aberta.ok) throw new Error(`Negociação do seed recusada: ${aberta.erro}`);
      const vigente = await versaoVigenteNa(tx, v);
      const n = await negociacaoEmAndamentoNa(tx, v.id);
      const [venda] = await tx.select().from(vendas).where(eq(vendas.viagemId, v.id));
      if (!vigente || !n || !venda) throw new Error("Estado da Ribeiro inesperado");
      const forma = venda.forma as Forma;
      // Sobe o valor de 5 em 5% até a V2 ficar dentro da Margem mínima (a fórmula dos Parâmetros iniciais não chega lá, O1).
      for (let pct = 5n; pct <= 300n; pct += 5n) {
        const valorNegociado = (venda.total * (100n + pct)) / 100n;
        const m = await montarVersaoNa(tx, v, { forma, valorNegociado, tipo: "negociacao_cliente", precoEstrategico: null }, { vigente, negociacao: n, usuarioId: consultorId });
        if ("ok" in m) throw new Error(`Montagem do seed recusada: ${m.erro}`);
        if (!dentroDaMargemMinima(BigInt(m.resultado.final), m.preco, m.margemMinimaPct)) continue;
        const [{ max }] = await tx.select({ max: sqlDrizzle<number>`coalesce(max(${versoesPrecificacao.numero}), 0)::int` }).from(versoesPrecificacao).where(eq(versoesPrecificacao.viagemId, v.id));
        const agora = new Date();
        const [ver] = await tx
          .insert(versoesPrecificacao)
          .values({
            viagemId: v.id,
            numero: max + 1,
            status: "aprovada",
            snapshot: m.snapshot,
            preco: m.preco,
            forma,
            dias: m.dias,
            regrasVersaoId: m.regrasVersaoId,
            rateio: m.rateio,
            resultado: m.resultado,
            alteracao: "Novo valor negociado com o cliente.",
            tipo: "negociacao_cliente",
            motivo: n.motivo,
            margemMinimaPct: m.margemMinimaPct,
            aprovadaAutomaticamente: true,
            vendaId: n.vendaId,
            enviadoPor: consultorId,
            enviadoEm: agora,
            decididoEm: agora,
          })
          .returning();
        await registrarAuditoria(tx, {
          usuarioId: consultorId,
          tabela: "versoes_precificacao",
          registroId: ver.id,
          acao: "criar",
          depois: Object.fromEntries(Object.entries(ver).filter(([k]) => k !== "id")),
        });
        await tx.update(negociacoes).set({ versaoId: ver.id }).where(eq(negociacoes.id, n.id));
        await registrarAuditoria(tx, { usuarioId: consultorId, tabela: "negociacoes", registroId: n.id, acao: "alterar", antes: { versaoId: n.versaoId }, depois: { versaoId: ver.id } });
        const r = await aplicarVersaoNaVendaNa(tx, consultorId, ver.id);
        if (!r.ok) throw new Error(`Aplicação do seed recusada: ${r.recusas.map((x) => x.codigo).join(", ")}`);
        return;
      }
      throw new Error("Nenhum valor negociado até +300% ficou dentro da Margem mínima");
    });
    criadas++;
  }

  // 2) Teixeira: negociação aberta.
  const teixeira = await negociacaoDe(sql, "Família Teixeira", "Orlando");
  if (teixeira && !teixeira.temNegociacao) {
    await db.transaction(async (tx) => {
      const v = await travarViagem(tx, teixeira.viagemId);
      if (!v) throw new Error("Viagem da Teixeira não encontrada");
      const r = await abrirNegociacaoNa(tx, consultorId, v, "Cliente quer trocar o resort e incluir mais um dia (seed local).");
      if (!r.ok) throw new Error(`Negociação do seed recusada: ${r.erro}`);
    });
    criadas++;
  }
  return criadas;
}

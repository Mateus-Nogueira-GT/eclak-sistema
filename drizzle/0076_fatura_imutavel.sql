DROP INDEX "faturas_venda_ativa_unico";--> statement-breakpoint
ALTER TABLE "faturas" ADD COLUMN "itens_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "faturas" ADD COLUMN "parcelas_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "faturas" ADD COLUMN "versao_id" uuid;--> statement-breakpoint
ALTER TABLE "faturas" ADD CONSTRAINT "faturas_versao_id_versoes_precificacao_id_fk" FOREIGN KEY ("versao_id") REFERENCES "public"."versoes_precificacao"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "faturas_venda_idx" ON "faturas" USING btree ("venda_id");--> statement-breakpoint
CREATE INDEX "faturas_parcelas_ids_idx" ON "faturas" USING gin ("parcelas_ids") WHERE "faturas"."cancelada_em" IS NULL;--> statement-breakpoint
-- Decisão 14/12/2026 (spec 2026-12-14-fatura-imutavel): o que cada fatura ATIVA de antes cobre. Itens não aéreos do
-- snapshot da versão vigente da venda e as parcelas da venda (também as canceladas, que o retrato mostra: desfeito o
-- cancelamento, a parcela não vira complementar); a versão fica em `versao_id` (base dos preços da complementar).
-- Idempotente: só as ativas ainda sem versão. As canceladas ficam com as listas vazias.
-- backfill:inicio
UPDATE "faturas" f SET
  "versao_id" = ve.versao_id,
  "parcelas_ids" = coalesce(
    (SELECT array_agg(p.id ORDER BY p.numero) FROM parcelas_receber p WHERE p.venda_id = f.venda_id),
    '{}'::uuid[]
  ),
  "itens_ids" = coalesce(
    (SELECT array_agg((i ->> 'id')::uuid ORDER BY o) FROM jsonb_array_elements(vp.snapshot -> 'itens') WITH ORDINALITY AS x(i, o) WHERE i ->> 'tipo' <> 'Aéreo'),
    '{}'::uuid[]
  )
FROM vendas ve
JOIN versoes_precificacao vp ON vp.id = ve.versao_id
WHERE ve.id = f.venda_id AND f.cancelada_em IS NULL AND f.versao_id IS NULL;
-- backfill:fim
--> statement-breakpoint
-- R6: a lista única deixa de juntar "a" fatura ativa da venda (com várias, duplicaria as linhas). Parcela: o número
-- da fatura ativa que a tem em `parcelas_ids`; pagamento e comissão: a primeira fatura ativa da venda. Igual à
-- 0068_view_fatura_ativa.sql no resto.
CREATE OR REPLACE VIEW "lancamentos_financeiros" WITH (security_invoker = true) AS
WITH
  -- Dados da viagem comuns às linhas de viagem. "Cartão direto no fornecedor" é definido só aqui (cartao_direto).
  viagem_info AS NOT MATERIALIZED (
    SELECT
      vi.id AS viagem_id,
      (CASE WHEN vi.filial = 'RS' THEN 'RS' ELSE 'MT' END)::centro_custo AS centro,
      'ECL-' || lpad(cl.codigo::text, greatest(4, length(cl.codigo::text)), '0')
        || '-' || lpad(vi.seq::text, greatest(2, length(vi.seq::text)), '0') AS codigo,
      vi.destino,
      ve.id AS venda_id,
      ve.fatura_nome,
      cl.grupo AS cliente_grupo,
      (ve.id IS NOT NULL AND ve.conferida_em IS NULL) AS venda_a_completar,
      ve.fornecedor_cartao_id,
      fc.nome AS fornecedor_cartao_nome,
      -- Pagamento e comissão: a primeira fatura ativa da venda (menor número), sem JOIN (a venda pode ter várias).
      (SELECT min(fa.numero) FROM faturas fa WHERE fa.venda_id = ve.id AND fa.cancelada_em IS NULL) AS fatura_numero,
      EXISTS (
        SELECT 1 FROM parcelas_receber pr
        WHERE pr.venda_id = ve.id AND pr.meio = 'cartao_fornecedor' AND pr.status <> 'cancelada'
      ) AS cartao_direto
    FROM viagens vi
    JOIN clientes cl ON cl.id = vi.cliente_id
    LEFT JOIN vendas ve ON ve.viagem_id = vi.id
    LEFT JOIN fornecedores fc ON fc.id = ve.fornecedor_cartao_id
  )

-- Manual: os campos do lançamento. Compra numa fatura do cartão corporativo: fora do caixa (sai pela fatura).
SELECT
  'manual'::text AS origem,
  l.id,
  l.lado,
  l.vencimento,
  l.competencia,
  l.valor AS valor_previsto,
  l.valor_pago AS valor_baixado,
  l.baixado_em,
  l.status AS status_base,
  l.categoria_id,
  l.centro,
  coalesce(l.baixa_conta_bancaria_id, l.conta_bancaria_id) AS conta_bancaria_id,
  coalesce(f.nome, c.grupo, l.pessoa_texto, '') AS pessoa,
  l.descricao,
  l.parcela_numero,
  l.parcela_total,
  NULL::uuid AS viagem_id,
  NULL::text AS viagem_codigo,
  NULL::integer AS fatura_numero,
  l.fatura_cartao_id IS NULL AS transita_caixa,
  0::bigint AS taxa,
  l.forma::text AS forma,
  false AS exige_individual,
  false AS repasse,
  l.valor::bigint AS valor_caixa_previsto,
  l.valor_pago::bigint AS valor_caixa_baixado,
  l.vencimento::date AS data_caixa,
  l.fatura_cartao_id AS fatura_cartao_id,
  l.estoque_movimento_id,
  l.reembolso_id,
  false AS venda_a_completar
FROM lancamentos l
LEFT JOIN fornecedores f ON f.id = l.fornecedor_id
LEFT JOIN clientes c ON c.id = l.cliente_id

UNION ALL

-- Parcela do cliente: Vendas de viagem, pessoa = nome da fatura ou grupo do cliente. Cartão direto no fornecedor: vira "Repasse de
-- <fornecedor>" pelo valor da parcela menos o custo das contas ativas desse fornecedor na viagem (pago em BRL se
-- pago, senão previsto); sem fornecedor escolhido, pede a escolha e exige baixa individual.
SELECT
  'parcela'::text,
  p.id,
  'receber'::lado_financeiro,
  p.vencimento,
  to_char(p.vencimento, 'YYYY-MM'),
  CASE
    -- Repasse já recebido: o esperado da época (repassado + retido), não o de hoje.
    WHEN vi.cartao_direto AND vi.fornecedor_cartao_id IS NOT NULL AND p.status = 'recebida' AND p.valor_repassado IS NOT NULL
      THEN p.valor_repassado + coalesce(p.taxa_efetiva, 0)
    WHEN vi.cartao_direto AND vi.fornecedor_cartao_id IS NOT NULL THEN (p.valor - custo.cartao)::bigint
    ELSE p.valor
  END,
  -- Repasse recebido: o que entrou no banco é o valor repassado (esperado − o que o fornecedor reteve a mais).
  (CASE
    WHEN vi.cartao_direto AND vi.fornecedor_cartao_id IS NOT NULL AND p.status = 'recebida'
      THEN coalesce(p.valor_repassado, p.valor - custo.cartao - coalesce(p.taxa_efetiva, 0))
    ELSE p.valor_recebido
  END)::bigint,
  p.recebida_em,
  (CASE p.status WHEN 'recebida' THEN 'baixado' WHEN 'cancelada' THEN 'cancelado' ELSE 'em_aberto' END)::status_lancamento,
  (SELECT id FROM categorias_financeiras WHERE sistema = 'vendas_viagem'),
  vi.centro,
  p.conta_bancaria_id,
  coalesce(vi.fatura_nome, vi.cliente_grupo),
  CASE
    WHEN NOT vi.cartao_direto THEN 'Venda · ' || vi.destino
    WHEN vi.fornecedor_cartao_id IS NULL THEN 'Repasse: escolha o fornecedor na viagem'
    ELSE 'Repasse de ' || vi.fornecedor_cartao_nome
  END,
  p.numero,
  p.total_parcelas,
  p.viagem_id,
  vi.codigo,
  -- A fatura ativa que cobre a parcela (`parcelas_ids`); a parcela ainda não faturada fica sem número.
  (SELECT fa.numero FROM faturas fa WHERE fa.cancelada_em IS NULL AND fa.parcelas_ids @> ARRAY[p.id] ORDER BY fa.numero LIMIT 1),
  true,
  CASE WHEN p.status = 'recebida' THEN coalesce(p.taxa_efetiva, p.taxa_prevista) ELSE p.taxa_prevista END,
  p.meio::text,
  vi.cartao_direto AND vi.fornecedor_cartao_id IS NULL,
  vi.cartao_direto,
  -- Caixa: repasse = as colunas acima (já líquido); crédito e boleto pelo líquido da taxa; pix cheio.
  (CASE
    WHEN vi.cartao_direto AND vi.fornecedor_cartao_id IS NOT NULL AND p.status = 'recebida' AND p.valor_repassado IS NOT NULL
      THEN p.valor_repassado + coalesce(p.taxa_efetiva, 0)
    WHEN vi.cartao_direto AND vi.fornecedor_cartao_id IS NOT NULL THEN p.valor - custo.cartao
    WHEN p.meio IN ('cartao_credito', 'boleto') THEN p.valor - p.taxa_prevista
    ELSE p.valor
  END)::bigint,
  (CASE
    WHEN p.status <> 'recebida' THEN NULL
    WHEN vi.cartao_direto AND vi.fornecedor_cartao_id IS NOT NULL
      THEN coalesce(p.valor_repassado, p.valor - custo.cartao - coalesce(p.taxa_efetiva, 0))
    WHEN p.meio IN ('cartao_credito', 'boleto') THEN p.valor_recebido - coalesce(p.taxa_efetiva, p.taxa_prevista)
    ELSE p.valor_recebido
  END)::bigint,
  -- Cada parcela entra no caixa no seu vencimento: a ECLAK não antecipa recebíveis automaticamente (Augusto,
  -- 23/11/2026); a antecipação é decidida quando falta caixa.
  p.vencimento::date,
  NULL::uuid,
  NULL::uuid,
  NULL::uuid,
  vi.venda_a_completar
FROM parcelas_receber p
JOIN viagem_info vi ON vi.viagem_id = p.viagem_id
CROSS JOIN LATERAL (
  SELECT coalesce(sum(coalesce(CASE WHEN pf.status = 'pago' THEN pf.valor_brl_pago END, pf.valor_brl_previsto)), 0)::bigint AS cartao
  FROM pagamentos_fornecedor pf
  JOIN contas_pagar cp ON cp.id = pf.conta_id
  WHERE vi.cartao_direto
    AND cp.viagem_id = p.viagem_id
    AND cp.fornecedor_id = vi.fornecedor_cartao_id
    AND cp.excluido_em IS NULL
    AND cp.status <> 'cancelada'
) custo

UNION ALL

-- Pagamento a fornecedor: Fornecedores de viagem, pessoa = fornecedor (sem fornecedor, a descrição da conta).
-- Pagamento numa fatura do cartão corporativo: fora do caixa (sai pela fatura).
-- Conta cancelada ou excluída: o que está em aberto sai como cancelado. Contas do fornecedor do cartão direto não
-- transitam pelo caixa (quitadas pelo repasse). Moeda estrangeira exige baixa individual (câmbio efetivo).
SELECT
  'pagamento'::text,
  pf.id,
  'pagar'::lado_financeiro,
  pf.vencimento,
  to_char(pf.vencimento, 'YYYY-MM'),
  pf.valor_brl_previsto,
  pf.valor_brl_pago,
  pf.pago_em,
  (CASE
    WHEN pf.status = 'pago' THEN 'baixado'
    WHEN cp.excluido_em IS NOT NULL OR cp.status = 'cancelada' THEN 'cancelado'
    ELSE 'em_aberto'
  END)::status_lancamento,
  (SELECT id FROM categorias_financeiras WHERE sistema = 'fornecedores_viagem'),
  vi.centro,
  pf.conta_bancaria_id,
  coalesce(f.nome, cp.descricao),
  cp.descricao || CASE WHEN z.no_cartao THEN ' (pago pelo cliente no cartão do fornecedor)' ELSE '' END,
  pf.numero,
  (SELECT count(*) FROM pagamentos_fornecedor x WHERE x.conta_id = pf.conta_id)::integer,
  cp.viagem_id,
  vi.codigo,
  vi.fatura_numero,
  NOT z.no_cartao AND pf.fatura_cartao_id IS NULL,
  0::bigint,
  -- fecharVenda cria toda conta à vista; a coluna é anulável só por histórico.
  coalesce(cp.forma::text, 'a_vista'),
  cp.moeda <> 'BRL',
  false,
  pf.valor_brl_previsto::bigint,
  pf.valor_brl_pago::bigint,
  pf.vencimento::date,
  pf.fatura_cartao_id,
  NULL::uuid,
  NULL::uuid,
  false
FROM pagamentos_fornecedor pf
JOIN contas_pagar cp ON cp.id = pf.conta_id
JOIN viagem_info vi ON vi.viagem_id = cp.viagem_id
LEFT JOIN fornecedores f ON f.id = cp.fornecedor_id
CROSS JOIN LATERAL (
  SELECT coalesce(vi.cartao_direto AND cp.fornecedor_id = vi.fornecedor_cartao_id, false) AS no_cartao
) z

UNION ALL

-- Comissão a receber (a tabela só tem as `a_receber`): Comissões de operadora se o fornecedor tem o tipo
-- "Operadora", senão Comissões de hotel; vence na data prevista. Não recebida ou cancelada sai como cancelado.
SELECT
  'comissao'::text,
  co.id,
  'receber'::lado_financeiro,
  co.prevista_para,
  to_char(co.prevista_para, 'YYYY-MM'),
  co.valor_previsto,
  co.valor_recebido,
  co.recebida_em,
  (CASE
    WHEN co.status = 'recebida' THEN 'baixado'
    WHEN co.status = 'prevista' THEN 'em_aberto'
    ELSE 'cancelado'
  END)::status_lancamento,
  CASE
    WHEN 'Operadora' = ANY (f.tipos) THEN (SELECT id FROM categorias_financeiras WHERE sistema = 'comissoes_operadora')
    ELSE (SELECT id FROM categorias_financeiras WHERE sistema = 'comissoes_hotel')
  END,
  vi.centro,
  co.conta_bancaria_id,
  coalesce(f.nome, cp.descricao),
  'Comissão · ' || cp.descricao,
  NULL::integer,
  NULL::integer,
  co.viagem_id,
  vi.codigo,
  vi.fatura_numero,
  true,
  0::bigint,
  'transferencia',
  false,
  false,
  co.valor_previsto::bigint,
  co.valor_recebido::bigint,
  co.prevista_para::date,
  NULL::uuid,
  NULL::uuid,
  NULL::uuid,
  false
FROM comissoes co
JOIN contas_pagar cp ON cp.id = co.conta_id
JOIN viagem_info vi ON vi.viagem_id = co.viagem_id
LEFT JOIN fornecedores f ON f.id = co.fornecedor_id

UNION ALL

-- Fatura do cartão corporativo: uma linha por fatura com compras ou já paga (a paga não some se as compras forem
-- canceladas depois: a saída no banco continua) (as compras ficam na view, fora do caixa e com
-- fatura_cartao_id; a lista as esconde). Total = compras manuais não canceladas (valor) + pagamentos de viagem de
-- contas ativas (previsto em reais), o mesmo critério de `listarCartoes`. Baixa = a da fatura; conta = a da baixa ou
-- a de débito do cartão. Compra em moeda estrangeira exige baixa individual (o valor em reais cobrado de cada uma).
-- fatura_cartao_id da própria fatura = NULL (a linha não está "dentro" de outra fatura).
SELECT
  'fatura_cartao'::text,
  fa.id,
  'pagar'::lado_financeiro,
  fa.vencimento,
  to_char(fa.fechamento, 'YYYY-MM'),
  compras.total,
  fa.valor_pago,
  fa.pago_em,
  fa.status,
  (SELECT id FROM categorias_financeiras WHERE sistema = 'cartao_corporativo'),
  k.centro,
  coalesce(fa.conta_bancaria_id, k.conta_bancaria_id),
  k.nome || ' · final ' || k."final",
  -- Mês/ano do fechamento em pt-BR ('nov/2026'), como `MESES` de src/domain/caixa.ts (to_char 'Mon' sai em inglês).
  'Fatura do cartão · ' || (ARRAY['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'])[extract(month FROM fa.fechamento)::integer]
    || '/' || extract(year FROM fa.fechamento)::integer::text,
  NULL::integer,
  NULL::integer,
  NULL::uuid,
  NULL::text,
  NULL::integer,
  true,
  0::bigint,
  'cartao_credito'::text,
  compras.estrangeira,
  false,
  compras.total,
  fa.valor_pago::bigint,
  fa.vencimento::date,
  NULL::uuid,
  NULL::uuid,
  NULL::uuid,
  false
FROM faturas_cartao fa
JOIN cartoes_corporativos k ON k.id = fa.cartao_id
CROSS JOIN LATERAL (
  SELECT
    (coalesce(m.total, 0) + coalesce(v.total, 0))::bigint AS total,
    coalesce(v.estrangeira, false) AS estrangeira,
    m.n + v.n > 0 AS tem_compras
  FROM
    (SELECT count(*) AS n, sum(l.valor) AS total
     FROM lancamentos l
     WHERE l.fatura_cartao_id = fa.id AND l.status <> 'cancelado') m,
    (SELECT count(*) AS n, sum(pf.valor_brl_previsto) AS total, bool_or(cp.moeda <> 'BRL') AS estrangeira
     FROM pagamentos_fornecedor pf
     JOIN contas_pagar cp ON cp.id = pf.conta_id
     WHERE pf.fatura_cartao_id = fa.id AND cp.excluido_em IS NULL AND cp.status <> 'cancelada') v
) compras
WHERE compras.tem_compras OR fa.status = 'baixado';--> statement-breakpoint
REVOKE ALL ON "lancamentos_financeiros" FROM anon, authenticated;

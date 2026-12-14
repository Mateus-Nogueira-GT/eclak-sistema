# Spec: fatura imutável, complementar e com o que foi vendido, comissionado e taxado (14/12/2026)

## Origem

Retorno da ECLAK (call de 14/12/2026): "não atualiza a fatura, mas gera uma nova dos novos itens orçados. A invoice é
parte do nosso documento fiscal. Como agência de viagens não emite NF de todo o valor faturado, por conta de repasse,
a invoice precisa acompanhar exatamente o que foi vendido, comissionado e taxado em cada operação. Ela não pode ir e
voltar."

Decisões do Mateus (14/12/2026):

1. **Já faturado não muda.** Depois de a venda ter fatura ativa, a negociação só pode **incluir itens** (cobrados à
   parte); esses itens saem numa **fatura nova, só deles**. Tirar item, dar desconto, mudar preço ou forma de pagamento
   é recusado; devolução vai pelo Reembolso. Negociação só de passageiros (sem efeito em dinheiro) segue permitida.
2. **Correção de nome ou CPF/CNPJ = cancelar e emitir outra** (número novo, mesmos itens e valores). Nenhum documento
   muda depois de emitido; acabou a reemissão em versão nova no mesmo número.
3. **Conteúdo:** a fatura lista os itens vendidos com o valor de cada um e separa o **repasse aos fornecedores** da
   **receita da agência** (comissão + taxas), que é a base da NF.

## Regras

### R1. O que uma fatura cobre

- Cada fatura cobre um conjunto de **itens** da viagem e de **parcelas** a receber da venda, congelados na emissão
  (colunas novas `faturas.itens_ids uuid[]` e `faturas.parcelas_ids uuid[]`, mais o retrato em `dados`).
- **Aéreo nunca entra** (fica fora da precificação do pacote; "Não inclui aéreo").
- **Primeira fatura da venda:** todos os itens não aéreos da versão vigente da venda e todas as parcelas não canceladas.
- **Fatura complementar:** os itens da versão vigente que nenhuma fatura ativa cobre e as parcelas não canceladas que
  nenhuma fatura ativa cobre (as `a_parte` da inclusão). Leva no retrato o número da primeira fatura ativa da venda
  (`complementarDe`).
- Uma venda pode ter várias faturas ativas (sai o índice único parcial `faturas_venda_ativa_unico`). A concorrência
  segue protegida por `travarViagem` + contador `for update`.
- **Pendente de faturar** = venda conferida com item não aéreo ou parcela não cancelada fora de toda fatura ativa. É o
  que a fila mostra (uma linha por venda, com "Complementar" quando já existe fatura ativa).

### R2. Valores de cada item e os totais (centavos, bigint)

Para cada item coberto (não aéreo), com a cotação **escolhida** da versão vigente:

- **Vendido:** preço ao cliente do item.
  - Primeira fatura: `precoPorItemDaVersao(snapshot, preco, regras)`.
  - Complementar: `precoPorItemAParte(base, snapshot, preco, regras)`, com `base` = os vendidos congelados nas
    faturas ativas da venda (o preço dos itens já faturados não muda).
- **Repasse:** `custoLiquido` da escolhida (valor do fornecedor × (1 − comissão)). Item `Taxa` (taxa de roteiro):
  repasse 0.
- **Comissão:** vendido − repasse (intermediação da agência). Item `Taxa`: comissão 0, o vendido vai para **taxas**.

Totais da fatura:
- `itens` = Σ vendido; `taxaServico` = taxa de serviço da operação (primeira: `resultado.taxaServico`; complementar:
  `taxaServico` vigente − Σ `taxaServico` das faturas ativas, nunca negativa);
- `total` = `itens` + `taxaServico` (= Σ das parcelas cobertas; se divergir, a soma das parcelas manda e a diferença
  vai para `taxaServico`, para o documento fechar com o que será cobrado);
- `repasse` = Σ repasse; `comissao` = Σ comissão; `taxas` = `taxaServico` + Σ vendido dos itens `Taxa`;
- invariante: `total = repasse + comissao + taxas`.

### R3. Bloqueio da negociação depois da fatura

`planejarAplicacao` (vale no envio, na aprovação e na aplicação) ganha a recusa **R14** quando a venda tem fatura
ativa (`estado.faturaEmitida`) e a nova versão **não** é cobrança à parte válida, **a menos que** nada de dinheiro mude
(mesmo total, mesma forma, mesmos itens e cotações; só passageiros).
Mensagem: "Esta venda já tem fatura emitida: a negociação só pode incluir itens novos, cobrados à parte, que saem numa
fatura nova. Para tirar item ou devolver valor, use o Reembolso."
Cartão direto no fornecedor com fatura emitida: a inclusão não pode ser à parte (R2 já recusa) → fica recusada.

### R4. Correção de dados

`corrigirDadosDaFatura(faturaId, dados)` (passa a receber a fatura): na mesma transação grava nome/documento na venda,
cancela a fatura com o motivo "Correção de dados da fatura" e emite outra (número novo) com os **mesmos itens,
parcelas e valores** do retrato cancelado, só com nome e documento novos. Recusa se nada mudou. Venda ainda sem fatura:
só corrige a venda (como hoje).

### R5. O que sai

- `reemitirFatura` / `reemitirFaturaNa`, o botão "Reemitir", "Salvar e reemitir", o conceito **desatualizada**
  (filtro, contador, selo, faixas da impressão, `retratoMudou`, `parcelasMudaram`, `situacaoAtualDasVendas` se ficar
  sem uso) e o pendente `fatura_desatualizada` das negociações (vira "Emitir a fatura complementar", com link para a
  fila, quando a venda tiver algo a faturar).
- As faturas antigas com versão 2+ continuam legíveis (histórico); nenhuma versão nova é criada.

### R6. Lista única de lançamentos

A view `lancamentos_financeiros` deixa de juntar "a" fatura ativa da venda (com várias, duplicaria linhas):
- parcela: número da fatura ativa que tem a parcela em `parcelas_ids`;
- pagamento e comissão: número da primeira fatura ativa da venda (menor número), por subconsulta escalar.

### R7. Impressão

Cabeçalho como hoje (número, cliente, CPF/CNPJ, viagem, forma, parcelas) e, quando houver no retrato:
- "Fatura complementar da fatura N" (complementar);
- tabela de itens: Serviço (tipo, serviço, cidade), Vendido, Repasse, Comissão;
- quadro de totais: Itens, Taxa de serviço, **Total**, e a composição Repasse a fornecedores / Comissão / Taxas.

## Migração

`drizzle/0076_fatura_imutavel.sql` (gerar o snapshot com `npm run db:generate` quando couber; a view é SQL custom como a
0068): colunas `itens_ids`, `parcelas_ids` (default `'{}'`), backfill das faturas **ativas** existentes (parcelas não
canceladas da venda; itens não aéreos do snapshot da versão da venda), `DROP INDEX faturas_venda_ativa_unico`, view
recriada (R6).

## Fora do escopo

- Emitir NF (só o documento interno muda).
- Faturar o aéreo.
- Mudar o Reembolso.

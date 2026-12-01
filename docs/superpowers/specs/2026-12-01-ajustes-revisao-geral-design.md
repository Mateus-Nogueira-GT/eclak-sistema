# Correções da revisão geral dos ajustes da call: design

Data: 01/12/2026. Origem: a revisão geral da `main` em `792dbe6` (Etapas 1 a 5 mergeadas), feita a pedido do Mateus.
Ela encontrou um defeito Important e quatro Minor. Nenhum deles é visível no uso comum, e todos nascem da combinação de etapas.
Decisão do Mateus em 01/12/2026: no item 2, vale a regra da Etapa 2 (opção A).

## Por quê

As etapas foram construídas em paralelo e revisadas uma a uma. Cada achado vem de uma etapa que não conhecia a regra de outra.
O objetivo é fechar esses buracos antes do primeiro deploy, sem mudar nenhuma regra que funciona.

## Objetivos

1. **Fornecedor excluído na negociação (Important).**
   - **Hoje:** o Diretor pode excluir do cadastro um fornecedor que está numa venda. Com isso, a negociação depois da venda recusa a cotação vendida (`itensComCotacaoSemFornecedor` em `src/domain/aprovacoes.ts:189`, chamada em `src/server/vendas/montar-versao.ts:81`). A edição da cotação também recusa, porque `salvarCotacao` (`src/server/actions/viagens.ts:450`) só aceita fornecedor não excluído. A única saída é trocar o fornecedor, e a Etapa 4 trata essa troca como "troca": retira a conta paga, cria uma conta nova cheia e uma pendência de reembolso falsa.
   - **Depois:** na negociação depois da venda, uma cotação que já estava na versão vigente (mesmo id de cotação e mesmo fornecedor do snapshot) não é recusada por causa da exclusão. Isso vale no envio e na edição dessa cotação, quando o fornecedor não muda. Cotação nova, ou troca para um fornecedor excluído, continua recusada como hoje. Antes da venda, nada muda.
2. **Recusa "Viagem conciliada" para o comercial (Minor; decisão A).**
   - **Hoje:** a R1 tem um texto só ("Viagem conciliada: a negociação depende do Diretor desfazer a conciliação.") para os cinco perfis. Ela é devolvida ao abrir a negociação (`src/server/vendas/negociacao.ts:83`, que passa `false` fixo) e ao enviar (`src/server/actions/aprovacoes.ts:103`).
   - **Depois:** `mensagemDaRecusa` dá à R1 dois textos. Diretor e financeiros continuam vendo o atual. Consultor e operacional veem **"Esta viagem não aceita mais negociação. Fale com o financeiro."**, sem a palavra "conciliada". `abrirNegociacaoNa` passa a usar o perfil de quem pede, como já faz na R2. O teste `inventario-acesso` ganha o caso, garantindo que nenhuma resposta a consultor ou operacional casa com `/conciliad/i`.
3. **Pendência "Fatura emitida desatualizada: Reemitir" falsa (Minor).**
   - **Hoje:** a pendência vem do `faturaEmitida` gravado no resumo da aplicação (`src/server/queries/negociacoes.ts:447`) e não é relida.
   - **Depois:** a pendência só aparece se, na hora da leitura, a venda tem fatura ativa (`cancelada_em IS NULL`) e essa fatura está desatualizada pela mesma regra do arquivo e da reemissão (`retratoMudou` sobre `situacaoAtualDasVendas`). Se a fatura foi cancelada, ou a V2 não mudou o retrato, a pendência some da lista e do detalhe, e a contagem da linha acompanha. A falta de fatura já aparece na fila "Para faturar".
4. **Ficha do cliente sugere negociação impossível (Minor).**
   - **Hoje:** `foraDaViagem` (`src/server/queries/clientes.ts:239`) lista toda viagem vendida que ainda não acabou.
   - **Depois:** ficam de fora a viagem conciliada e a venda em cartão direto (a mesma regra de `vendaCartaoDireto`, `src/server/financeiro/baixas-viagem.ts:331`). Nessas, a negociação é sempre recusada.
5. **Venda em cartão direto sem fornecedor fica "a completar" para sempre (Minor).**
   - **Hoje:** o aceite (`fecharVenda` → `lancarVendaNa`, `src/server/financeiro/venda.ts:40`) não confere se alguma conta tem fornecedor.
   - **Depois:** quando a forma é cartão do fornecedor e nenhuma conta gerada tem fornecedor, o aceite recusa antes de qualquer escrita, com "Venda no cartão do fornecedor precisa de pelo menos uma cotação com fornecedor cadastrado. Ajuste as cotações antes de fechar."

## Fora do escopo

- Proibir a exclusão de fornecedor no cadastro, ou criar um "reativar" (o Diretor continua limpando duplicados).
- Mudar o tratamento de "troca" de fornecedor na Etapa 4.
- As pendências já listadas no `docs/HANDOFF.md`, as rolagens horizontais em 390 px e o teste intermitente por tempo-limite.

## Anti-objetivos

- Nenhuma conta paga, parcela recebida ou fatura muda de valor por causa destas correções.
- Consultor e operacional não passam a ver nenhuma informação estratégica nova.
- Nenhuma migração.

## Abordagens consideradas

- **Item 1:**
  - **A (escolhida):** tolerar a exclusão só na cotação que já estava na venda. Não retira nenhuma conta, e o cadastro continua livre.
  - **B:** impedir `excluirFornecedor` quando o fornecedor tem conta viva em viagem vendida e não conciliada. Resolve na origem, mas trava a limpeza do cadastro e não cobre a viagem que já está nesse estado.
  - A e B juntas foi descartada por enquanto (B fica como ideia, se o Mateus quiser).
- **Item 2:** A (texto genérico ao comercial, regra da Etapa 2) contra B (texto único, regra da Etapa 4). O Mateus escolheu A.
- **Item 3:** reler a fatura e o retrato na leitura (escolhida) contra gravar de novo o resumo quando a fatura muda (precisaria tocar o cancelamento e a reemissão).

## O que fica a cargo de quem constrói

- Assinaturas exatas dos auxiliares. Por exemplo, `itensComCotacaoSemFornecedor(itens, toleradas?)` recebe um conjunto de pares `cotacaoId:fornecedorId` do snapshot vigente.
- Cada item ganha primeiro um teste que reproduz o defeito (domínio quando a regra é pura, integração com a trava quando passa pelo banco).
- O `docs/HANDOFF.md` ganha um parágrafo com as correções e a decisão do item 2.

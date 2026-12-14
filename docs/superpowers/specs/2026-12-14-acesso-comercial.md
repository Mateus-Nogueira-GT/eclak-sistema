# Spec: acesso Comercial (teste com usuário leigo, 14/12/2026)

Origem: teste com um consultor leigo (relatório 1/4). Concluiu os dois objetivos em 59 ações.

## Problemas e o que muda

| # | Problema visto | Mudança |
|---|---|---|
| C1 | Telas levam 3–6 s sem sinal de carregamento (cliques duplicados) | Indicador de carregamento (`loading.tsx`) em Clientes, Viagem, Propostas, Aprovações, Tarefas e Fornecedores. Não na lista de Viagens, cuja busca agora filtra ao digitar (o indicador trocaria o campo e tiraria o foco). Parte da demora vista era o modo de desenvolvimento compilando a tela |
| C2 | Busca de Viagens só filtra com Enter | Filtra enquanto digita |
| C3 | Primeiro envio pede "Tipo" (Revisão interna/Negociação), que não serve | No primeiro envio, sem o campo Tipo |
| C4 | "Taxa de roteiro · Automática" aparece sem explicação | Linha explica: cobrada a partir de N itens terrestres, sem fornecedor |
| C5 | "Valor em BRL" não diz se é total ou diária | Ajuda: valor total cobrado pelo fornecedor por este item |
| C6 | "Cobrar à parte" só aparece no envio; preço total sobe e assusta | Bloco da negociação explica, desde o início, que inclusão de item pode ser cobrada à parte no envio |
| C7 | Datas do hotel digitadas à mão | Item novo de hotelaria já vem com as datas da viagem |
| C8 | Lista mostra "Versão -" com a V1 enviada | A lista mostra a versão enviada/aprovada |
| C9 | Campo "Hotel / Serviço" para passeio | O campo do item vira "Serviço" quando o tipo não é Hotelaria (a coluna da tabela fica, porque mistura os tipos) |

## Fora do escopo
- ~~Renomear "Vendas da viagem"~~: decidido e feito em 14/12/2026 (aba "Itens", título "Itens da viagem", textos do Próximo passo e do envio).
- Pré-cadastro de tipo de cliente (Família/Casal/Individual).

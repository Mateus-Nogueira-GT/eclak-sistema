# Spec: acesso Financeiro (teste com usuário leigo, 14/12/2026)

Origem: teste com uma analista financeira leiga (relatório 2/4). Concluiu tudo em 23 ações; o risco é terminar achando que acertou.

## Problemas e o que muda

| # | Problema visto | Mudança |
|---|---|---|
| F1 | Emitiu fatura com uma negociação da viagem ainda com o Diretor; só depois viu "ficará desatualizada" | Na fila de Faturas, a venda com negociação em andamento mostra o aviso e a emissão pede confirmação dizendo que a fatura vai ser reemitida depois |
| F2 | "Emitir fatura" não pede confirmação nem diz que emitiu | Confirmação na linha ("Emitir a fatura nº N para X, R$ Y?") e mensagem "Fatura N emitida" com link |
| F3 | Aviso "Negociação a conferir … de R$ 8.241,26 para R$ 8.241,26" sem dizer o que mudou | Quando só a forma mudou: "só a forma de pagamento mudou: Cartão em 6x → Pix" |
| F4 | Conta bancária escolhida no chute nas baixas | A baixa sugere a última conta usada numa baixa, guardada no navegador (a lista de lançamentos, que renderiza no servidor, fica sem sugestão) |
| F5 | Depois de conferir a venda, a viagem não mostra o próximo passo | A venda conferida mostra o link "Emitir a fatura" |
| F6 | "Venda a completar" × botão "Conferir"; "Taxa efetiva" sem explicação | Aviso passa a "Venda a conferir"; a taxa efetiva explica que é a taxa real cobrada pela maquininha/banco |

## Fora do escopo
- Regra de conta bancária por forma de pagamento (precisa de cadastro novo).
- ~~Bloquear de vez a fatura com negociação em andamento~~: decidido e feito em 14/12/2026 (motivo `negociacao_em_andamento` na regra da fatura; trava emitir e reemitir até a negociação ser aplicada ou desistida; o aviso F1 saiu do botão).

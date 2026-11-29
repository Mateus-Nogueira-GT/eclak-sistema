# Item 9 — Solicitação de compra e emissão (notas, sem desenho)

Data: 29/11/2026 · Base: `main` · Pauta: `docs/ajustes-call-2026-11-27.md` §9

**Situação: bloqueado.** O Augusto citou um processo explicado em vídeo numa reunião anterior. O Mateus vai rever o vídeo antes de qualquer desenho. Este arquivo guarda só o que se sabe e as perguntas. **Não há spec nem plano até lá.**

## O que o Augusto pediu (call de 27/11/2026)

Uma funcionalidade para **solicitar a compra e a emissão de ingressos** (e reservas parecidas) que vá direto para a **aprovação do financeiro**, integrada ao fluxo de caixa.

## O que já existe e pode ser reaproveitado

- **Contas a pagar da viagem** (3b): `contas_pagar` e `pagamentos_fornecedor`, nascidas da cotação escolhida na venda.
- **Lista única de lançamentos** (4a): lançamento manual a pagar, com baixa, anexos e categorias. Uma solicitação aprovada deve **virar** um lançamento ou uma conta, sem duplicar.
- **Cartão corporativo** (4b): uma compra no cartão cai na fatura do ciclo.
- **Anexos** (4b): PDF, PNG ou JPEG até 10 MB, que serve para o bilhete emitido.
- **Tarefas** (5a): prazo "N dias antes do embarque", que serve para "aguardar abertura das vendas".
- **Central de avisos** (5b): setor Financeiro, que serve para "solicitações a aprovar".
- **Trello** (6c): fila de envios. O protótipo mostra "Cartão criado/atualizado no Trello", mas a pauta tira a integração com o Trello da entrega de 70%.
- Protótipo: `eclak-mockup/src/app/compras/page.tsx`, com os estados "Compra solicitada", "Aguardar abertura das vendas", data-limite, "Dar baixa", "Decidido por este fornecedor" e "Gerar compra".

## Desenho provável (hipótese da pauta, a confirmar depois do vídeo)

O operacional ou o consultor pede a compra de um item da viagem → o financeiro aprova ou recusa → quem compra registra a compra e a emissão e anexa o bilhete → nasce a conta a pagar, ou ela já é baixada se o pagamento foi feito.

## Perguntas para depois do vídeo

1. Quem pede, quem aprova e quem registra a emissão?
2. A solicitação é de um item que já está na cotação, ou pode ser de algo novo, fora do orçamento? No segundo caso, a margem da viagem muda.
3. Se o item já gerou uma conta a pagar na venda, a solicitação aprova **essa** conta ou cria outra? (Não pode haver duas.)
4. A aprovação do financeiro olha o quê: saldo no caixa, valor ou prazo? Tem limite de valor?
5. Como se paga: cartão corporativo, PIX, ou varia?
6. "Abertura das vendas" e data-limite: quem informa? Gera lembrete para quem?
7. Fica dentro da etapa 2 (o consultor não vê dado financeiro)? O solicitante vê o valor que pediu?
8. Entra na sequência atual de etapas ou depois delas?

# Revisão ponta a ponta — 3 viagens de teste (11/12/2026)

Percurso feito pela tela real (Chrome headless + Playwright), no banco local com o seed, a 1054 px de largura, digitando tecla a tecla, com os perfis reais: consultor, Diretor (só para aprovar) e financeiro operacional (papel da Valeska). Nada foi publicado; as viagens existem só no banco local.

## As 3 viagens

| # | Cenário | Viagem | Resultado |
|---|---|---|---|
| 1 | Cliente novo | ECL-0033-01 · Casal Teste (Fernanda e Paulo Almeida Teste) · Portugal: Lisboa e Porto · 10 a 20/03/2027 · Pix | **Fechou de ponta a ponta**: atalho de cliente novo, 3 itens (1 fornecedor cadastrado na própria cotação), aprovação, aceite, conferência, cadastro completo, fatura 1407, recebimento, 3 pagamentos (2 em EUR), comissão, roteiro aprovado, dailies agendados e **conciliada**. |
| 2 | Cliente que já comprou volta | ECL-0033-02 · mesmo cliente · Bonito (MS), **nacional** · 15 a 20/07/2027 · boleto 3x · filha Lívia (11 anos) incluída | Vendida e conferida (vencimentos dia 10), **mas a fatura não sai**: "Falta o passaporte de Lívia Almeida Teste", numa viagem marcada como nacional. |
| 3 | Cliente compra passeio dentro da viagem | ECL-0034-01 · Ricardo e Ana Mendes Teste · França e Itália · 05 a 17/05/2027 · boleto 2x | Vendida, fatura 1408, 1ª parcela recebida. Passeio "Torre Eiffel com guia" incluído por negociação (V2): Diretor aprovou, financeiro conferiu, fatura reemitida (R$ 60.775,89). **O valor do passeio foi somado à parcela 2 já existente**; não há como lançar um recebimento separado para o passeio. |
| 4 | (extra) Venda em cartão direto + passeio | ECL-0035-01 · Beatriz Lima Teste · Paris · 01 a 06/06/2027 | Vendida; **a negociação é recusada**: "Venda paga no cartão do fornecedor: a negociação depois da venda é feita com o financeiro, fora do sistema." |

## Achados

### Travas reais (decidir no grilling)

1. **Passaporte exigido em viagem nacional.** A regra de "dados para faturar" (`src/server/clientes/faltas.ts`) pede passaporte de todo passageiro mesmo com a viagem desmarcada como internacional. A própria tela diz "Viagem internacional (exige passaporte)". Criança ou cliente sem passaporte numa viagem nacional nunca fatura. Decisão anterior: "também em viagem nacional" (Etapa 3).
2. **Passeio extra não vira um recebimento próprio.** A negociação recalcula a venda inteira e redistribui o total nas parcelas em aberto (`replanejarParcelas`). Com a forma mantida, o extra entra na próxima parcela; trocar a forma redivide todo o saldo (lido no código, não executado). Não existe "parcela nova só do passeio, em Pix, hoje".
3. **Baixa com valor menor vira "recebida com diferença".** Se a Valeska registra só o Pix do passeio (R$ 2.089,62) na parcela de R$ 31.432,76, o sistema marca a parcela inteira como recebida e lança −R$ 29.343,14 como "Diferença no recebimento". O saldo do boleto some do "a receber". Não há recebimento parcial. (Desfeito no teste.)
4. **Venda em cartão direto não aceita o passeio extra.** A negociação é recusada (regra R2), então o cenário 3 não tem caminho nenhum no sistema para essas vendas.
5. **Sem conta bancária cadastrada, nenhuma baixa é possível.** O campo obrigatório mostra "Nenhuma conta ativa" sem dizer onde cadastrar. Contas bancárias só existem pelo seed; em produção dependem de alguém ter cadastrado em Financeiro › Contas bancárias.
6. **Incluir o passeio muda o preço dos outros itens.** Na comparação V1 × V2, os hotéis e o trem ficam mais baratos (ex.: Maison Rivoli R$ 24.040,79 → R$ 23.802,38) porque o custo fixo e a taxa são rateados de novo. O total sobe R$ 2.089,62, mas o passeio "custa" R$ 2.652,28 no pacote.

### Atritos (não travam, mas confundem)

7. **"O que mudou nesta versão" obrigatório na 1ª versão.** O envio da V1 recusa sem esse texto ("Conte o que mudou…").
8. **Passeio, Ingresso e Aéreo com campos "Check-in / Check-out".** Deveria ser "Data" (no aéreo, ida e volta).
9. **CPF digitado duas vezes.** O CPF informado no "Venda a completar" não preenche o CPF do titular no cadastro (o contrário funciona: com o CPF no cadastro, a fatura já vem preenchida).
10. **Nome automático do cliente colide.** Ao escolher o tipo "Casal", o nome vira "Casal <último sobrenome>": os dois clientes de teste viraram "Casal Teste". Com sobrenomes comuns (Silva, Souza), haverá vários iguais na busca.
11. **Cliente existente: acompanhante novo só pela ficha.** Na "Nova viagem" de cliente já cadastrado, só dá para marcar quem já existe; para incluir alguém, é preciso sair, editar o cliente e voltar em "Alterar viagem". Funciona, mas não é óbvio.
12. **Cabeçalho "primeiro vencimento"** passa a mostrar o da parcela em aberto (18/01/2027) depois da conferência da V2, e não o primeiro vencimento da venda.

13. **Cartão direto pede nova aprovação.** A proposta aprovada diz "Pix / cartão direto no fornecedor", mas escolher "Cartão direto" no aceite conta como troca de forma e volta ao Diretor.
14. **Aviso falso na proposta.** Depois da V2 aprovada, aplicada e conferida, a proposta da ECL-0034-01 ainda diz "Há alterações no orçamento ainda não aprovadas".

### Bugs de tela

15. **Erro de console do React** na viagem vendida: lista sem `key` em `BlocoNegociacao` (`src/app/(app)/viagens/[id]/page.tsx:153`).
16. **Sobreposição a 1054 px**: os títulos da subtabela de cotações ("VALOR NA MOEDA / VALOR EM REAIS / COMISSÃO") se encavalam.

### O que funcionou bem

Atalho de cliente novo com máscara de telefone; cadastro de fornecedor dentro da cotação; câmbio dos Parâmetros; mensagens de recusa claras (câmbio efetivo, conciliação); pré-preenchimento do nome e CPF da fatura; fatura com um clique; reemissão da desatualizada; roteiro já nasce com os hotéis; conciliação explica o que falta.

## Cobertura

- Percorrido com cliques: nova viagem (cliente novo e existente), itens, cotações (BRL e EUR, fornecedor novo na cotação), envio, aprovação, aceite (Pix, boleto, cartão direto com nova forma), venda a completar, cadastro do cliente, fila e arquivo de faturas (emitir, reemitir), baixas (recebimento, pagamento em EUR, comissão), negociação (registrar, item novo, enviar, aprovar, conferir), roteiro (criar, salvar, enviado, aprovado), dailies, conciliação, proposta (tela de impressão) e cadastro avulso de cliente.
- Só abertas (sem erro, sem rolagem horizontal a 1440 px, como Diretor e financeiro operacional): as 33 rotas do menu, inclusive Lançamentos, Conciliação bancária, Cartões, Estoque, Reembolsos, Notas fiscais, Relatórios, Fornecedores, Parâmetros, Usuários e Integrações. Os formulários dessas telas não foram exercitados.
- Não feito: venda em cartão de crédito, caixa de experiência, ocorrência de reembolso, 390 px.
- Dependências do seed: contas bancárias e fornecedores. Os Parâmetros nascem sozinhos (`garantirVersaoInicial`).

## Para refazer

Os passos estão em `scratchpad/passos/*.js` desta sessão (Playwright conectado a um Chrome com `--remote-debugging-port=9333`, app em `127.0.0.1:3005`). Um `test:integracao` ou `db reset` apaga as 3 viagens.

## Decisões do grilling (11/12/2026) e o que foi feito

Branch `claude/revisao-ponta-a-ponta`. A queixa da equipe não era erro: era não ter os dados ainda na hora de seguir. Regra adotada: o que não é necessário para o passo seguinte vira aviso.

| Decisão | Feito |
|---|---|
| Fatura sem trava de documentos de quem viaja (Q2, Q8) | A fatura exige só nome e CPF/CNPJ da fatura (venda conferida) e negociação conferida. CPF do titular e passaportes viram aviso "Resolver antes do embarque". Sai o motivo `dados_para_faturar` (fila, selo, ficha e aviso do Comercial). |
| Passeio cobrado à parte (Q3, Q10, Q11, Q17) | Na negociação depois da venda que só inclui itens, "Cobrar a diferença à parte" vem marcado: preço = vendido + (fórmula com os itens novos − sem eles), nas regras e forma da venda; nasce parcela nova na forma e vencimento escolhidos (Pix, boleto ou cartão); as combinadas não mudam; a comparação mostra os itens vendidos com o mesmo preço; a fatura mostra "Boleto em 2x + Pix". Negociações seguintes não mexem na parcela à parte em aberto. Migração `0073_cobranca_a_parte`. |
| Cartão direto (Q12) | A negociação abre; o envio só passa cobrando à parte (R2 para o resto). |
| Recebimento parcial (Q13) | Valor menor na baixa: "Recebimento parcial" (padrão; a parcela fica com o valor pago e o saldo vira parcela nova, mesmo meio e vencimento) ou "Diferença" (como antes). |
| V1 sem "O que mudou" (Q4) | Na primeira versão o campo vira "Observação para o Diretor (opcional)". |
| Cartão direto sem reaprovação (Q5) | Proposta aprovada em Pix fecha em cartão direto (e o contrário) quando a taxa das duas é igual nos Parâmetros da versão. |
| Correções menores (Q6) | Rótulos de data por tipo (Data/Até, Ida/Volta, Retirada/Devolução); proposta da vendida só desatualizada com negociação em andamento; link "Cadastrar conta bancária" na baixa sem conta; CPF da fatura preenche o titular sem CPF; títulos da subtabela de cotações quebram linha. O aviso de `key` do React não foi reproduzido de novo. |
| Viagens de teste (Q7, Q14 a Q16) | `scripts/viagens-teste.mjs`: cria as 3 viagens pela tela, até "vendida e conferida", sem fatura nem baixa, com "TESTE" nos nomes. Uso: `ECLAK_URL=… ECLAK_EMAIL=… ECLAK_SENHA=… node scripts/viagens-teste.mjs` (pede "sim"). Testado no local duas vezes (a segunda não duplica). |

### Fica para depois
- Bombas de data em testes antigos: `avisos-extracao`, `caixa` e `lancamentos-lista` usam vencimentos fixos (10/12/2026) e passaram a falhar em 12/12/2026, sem relação com esta branch.
- A taxa da forma à parte é calculada no envio; se o Diretor aprovar com ajuste mudando o preço, a parcela nova segue a diferença real, com a taxa do envio.
- Ficaram fora: RG para Mercosul, documento numerado próprio do passeio, nome automático "Família <sobrenome>" repetido, campo de acompanhante novo na "Nova viagem" do cliente existente.

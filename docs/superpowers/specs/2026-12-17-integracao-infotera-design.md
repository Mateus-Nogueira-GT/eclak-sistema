# Integração Infotera (Infotravel): reservas da New Age vinculadas à viagem

Data: 17/12/2026.

**Origem:** sessão de perguntas com o Mateus, 23 decisões. A ECLAK compra da operadora New Age, e a New Age usa o Infotravel, que é a plataforma da Infotera. Hoje a reserva é feita no portal da New Age e tudo é relançado à mão no sistema.

**Documentação lida em 17/12/2026:**
- Portal https://developers.infotravel.com.br/, versão 1.6.46, com a especificação `openapi.json` (99 endpoints).
- Artigo do Monde sobre a integração Infotravel.
- Dois artigos da Infotera, de 11/11/2026: "Gestão e liberação de backoffice" e "Como permitir a consulta de Backoffice para agência".

## 1. O que a Infotravel oferece (o que importa aqui)

| Item | Como é |
|---|---|
| Base | `https://<domínio>/infotravel/api/v1`. Cada operadora tem um domínio, e homologação e produção têm domínios diferentes. Não há sandbox público. |
| Login | `POST /authenticate` com `{ username, password, client, agency }`.<br>`client` é a sigla da operadora; `agency` é o número da agência.<br>Resposta: `{ accessToken, type: "Bearer", expire_seconds }`, com validade de 86400 hoje. O token é opaco.<br>Credencial errada volta como **400** com `exceptionCode`, nunca 401: 1217 (agência inválida), 1025 (não encontrado) ou 2109 (senha). |
| Lista de reservas | `GET /backoffice/booking/search?start&end&searchType=CREATION\|CLOSING&bookingStatus`. Devolve só `{ id, status }` de cada reserva. |
| Detalhe | `GET /booking/{id}` devolve `ApiBooking`:<br>• `status`, `createdAt`, `bookingAmount { currency, amount }`, `attachments [{ type: VOUCHER\|CONFIRMATION\|CONTRACT\|RECEIPT, url }]`, `urlVoucher`;<br>• listas por produto (`bookingHotels`, `bookingTransfers`, `bookingTours`, `bookingInsurances`, `bookingFlights`, `bookingTickets`, `bookingVehicles`, `bookingTrains`, `bookingServiceOthers`, `bookingExperiences`, `bookingChips`, `bookingPackages` com serviços dentro…), cada serviço com `status`, `locators`, `names`, `fares [{ priceNet, priceSale, commission }]`. No hotel, as tarifas ficam em `rooms`.<br>Há um segundo formato de detalhe em `GET /backoffice/booking/{id}` (`BackofficeRS`/`Reserva`). Ele **não** é usado nesta fase. |
| Status | São 21: RESERVED, CONFIRMED, CANCELED, WAITING_LIST, ORDER, INCONSISTENT, DENIED, QUOTATION, EXPIRED, PROCESSING, BLOCKED, IN_PAYMENT_PROCESS, ON_REQUEST, IN_CANCELLATION_PROCESS, MODIFIED, CREATION, EMPTY, NOT_INTEGRATED, ANALYSIS, EDITION, EMISSION. |
| Aviso de mudança | **Webhook por status**: é um `GET` sem corpo e sem assinatura, com o id da reserva **concatenado** ao fim da URL cadastrada.<br>• Faz uma tentativa só, com 20 s de prazo.<br>• É cadastrado pela Infotravel, **só em produção**. |
| Limite | 15 chamadas por segundo por credencial em "Ambientes & limites", mas 10 em "Webhooks". Vale o menor. |
| Formatos | Datas em `YYYY-MM-DD` e ISO 8601. Dinheiro em número JSON com moeda ISO. A lista de moedas da Infotravel é bem maior que as 5 do ECLAK. |

**Como a agência acessa** (artigos da Infotera):
1. A Infotera cadastra o sistema da agência como parceiro.
2. A operadora libera o parceiro em Produtos › Conectores › Central de integrações › Distribuição, escolhendo permissões (Backoffice) e unidades.
3. A agência vincula o parceiro na aba "Parceiro" do próprio cadastro.

Não está claro se o nosso caso segue esse caminho ou se a New Age emite uma credencial de API direto para a ECLAK. A pergunta foi enviada ao suporte da Infotera (§8).

## 2. Objetivo

Em qualquer viagem, quem pode vincular escolhe uma reserva já feita no portal da New Age e a liga à viagem. O sistema então:
- traz os serviços, o status, os nomes dos passageiros, os valores e os arquivos (voucher, confirmação);
- associa cada serviço a um item da viagem;
- guarda uma cópia dos arquivos;
- acompanha a reserva até ela acabar, avisando se for cancelada, expirar ou for negada.

## 3. Anti-objetivos (falha mesmo que "funcione")

- **Escrever na Infotravel.** Nada de `POST /booking`, `/checkRate`, `/booking/*/confirm`, `DELETE /booking/*/cancel`, `PUT /backoffice/booking/update` (o `externalId2`), `GET /backoffice/checkBooking/{id}` (responde 202 e marca a reserva como conferida), `GET /backoffice/booking/searchUncheckedBooking`, nem `syncWithProviders=true`.
- **O valor reservado alterar cotação, precificação, versão aprovada, venda ou financeiro.**
- **Consultor ou operacional verem valor reservado ou divergência.** Isso vale na tela, na ação, no aviso e no erro.
- **Guardar documento, nascimento ou idade de passageiro.** Também não se guarda nem loga o JSON bruto da reserva.
- **Credencial ou token no banco, em log, na tela ou em mensagem de erro.** O token fica só em memória.
- **Mandar o token da Infotravel para outro host** ao baixar um arquivo.
- **Fazer chamada externa dentro de transação** ou sob `travarViagem`.
- **Travar o fluxo.** O vínculo é opcional, e fechar venda, aprovar, faturar e conciliar não dependem dele.

## 4. Decisões (das perguntas com o Mateus)

| # | Decisão |
|---|---|
| D1 | "Anexar via Infotera" é **vincular** uma reserva já feita a uma viagem e puxar os dados e o voucher. |
| D2 | Só leitura. |
| D3 | Várias operadoras (uma configuração por operadora), ligando só a New Age agora. |
| D4 | Hoje tudo é lançado à mão: não há Monde nem outro sistema. |
| D5 | O pedido de acesso ao suporte da Infotera foi redigido (§8). |
| D6 | Mesmo padrão da Wooba: pronto, testado contra servidor falso e desligado até haver credencial. |
| D7 | A reserva normalmente é feita depois do aceite, **mas isso não trava o fluxo**. |
| D8 | A reserva fica na viagem. Cada serviço é associado a um item existente, com sugestão e confirmação, sem criar item. |
| D9 | O valor reservado não sobrescreve nada. Aparece ao lado do cotado, com aviso de divergência. |
| D10 | Para achar a reserva: lista das recentes não vinculadas e busca pelo número. |
| D11 | Cópia do voucher e dos demais arquivos no nosso armazenamento privado. |
| D12 | Vinculam: Diretor, consultor dono da viagem e Operacional. O Financeiro só vê. |
| D13 | Consulta periódica pelo agendador, atualizando status e arquivos e avisando quando a reserva cai. |
| D14 | Não gravar o código ECL na Infotravel. |
| D15 | Vínculo opcional e permitido em qualquer status. |
| D16 | Valor só para quem vê a camada estratégica. |
| D17 | Conta a pagar fica para a fase 2. |
| D18 | Cada operadora aponta para um fornecedor do cadastro. A comparação é feita só contra a cotação desse fornecedor. |
| D19 | Compara só na mesma moeda, sem converter. |
| D20 | Só os nomes dos passageiros, para conferência, sem criar nem alterar passageiro. |
| D21 | Uma reserva fica em no máximo uma viagem. Desvincular é permitido, com auditoria, e o arquivo copiado fica. |
| D22 | Serviço sem item correspondente gera aviso e não bloqueia. |
| D23 | O aviso de cancelamento vai ao consultor, ao Operacional e ao Diretor. |

## 5. Rulings do desenho (onde o código ou a documentação obrigaram a ajustar uma decisão; para o Mateus conferir)

| # | Ruling | Por quê | Custo de mudar |
|---|---|---|---|
| R-I1 | **D15:** "qualquer status, menos recusada ou cancelada" vira **qualquer viagem não excluída**. | `STATUS_ORCAMENTO` não tem recusada nem cancelada; o equivalente é `excluido_em`. | Nenhum. |
| R-I2 | **D23:** o aviso entra no setor **Operacional** da central, como os outros avisos de viagem. | A central de avisos é por setor e não tem destinatário por pessoa. Por isso ele aparece para **todos** os consultores, o Operacional e o Diretor, não só para o consultor dono. | Avisos por pessoa (mudança na central). |
| R-I3 | **D12:** "consultor dono" é uma **regra nova**. Hoje qualquer consultor edita qualquer viagem. Aqui o consultor só vincula, desvincula e associa nas viagens em que é o `consultor_id`. | É o que foi decidido. | Uma condição. |
| R-I4 | **Arquivos em tabela própria** (`reservas_operadora_arquivos`), fora de `anexos`. | `anexos` exige `enviado_por` (o agendador não tem usuário) e as ações dela são só do Financeiro. O consultor precisa abrir o voucher. | Unificar depois com um dono novo e `enviado_por` nulo. |
| R-I5 | **Qual valor é o custo da ECLAK: provisório.** `custoDaAgencia(servico)` usa a soma de `priceSale` das tarifas do serviço, ou, sem `priceSale`, a de `priceNet`.<br>A divergência só aparece **depois** que o Diretor liga `INFOTERA_<OP>_COMPARAR_VALORES=1`. Até lá, o valor aparece sem comparação. | A documentação não diz qual campo a agência paga (pergunta 4 ao suporte). Comparar com o campo errado geraria alarme falso em toda viagem. | Trocar uma função. |
| R-I6 | **Lista das recentes:** `GET /backoffice/booking/search` dos últimos 60 dias por data de criação. Tira as já vinculadas e lê o detalhe só das **20 mais recentes**, no máximo 2 ao mesmo tempo. | A busca devolve só `id` e `status`, e o limite é de 10 chamadas por segundo. A busca pelo número cobre as mais antigas. | Constantes. |
| R-I7 | **Detalhe por `GET /booking/{id}` (`ApiBooking`).** Se a credencial liberada for de parceiro backoffice e esse endpoint recusar, o normalizador passa a ler `GET /backoffice/booking/{id}`. | São dois formatos e nenhum exemplo de resposta. Escolhemos o documentado como "detalhe completo" e que traz `urlVoucher`. | Um normalizador. |
| R-I8 | **Ligação operadora → fornecedor por variável** (`INFOTERA_NEWAGE_FORNECEDOR_ID`, o id do fornecedor cadastrado). | Mesmo padrão "configuração só no ambiente". Evita migração em `fornecedores`. | Coluna em `fornecedores` e tela. |
| R-I9 | **Uma integração por operadora** em Admin › Integrações (`infotera_newage`). Outra operadora entra com uma linha em `OPERADORAS_INFOTERA`, uma em `INTEGRACOES` e as variáveis. | `VARIAVEIS` e "Testar conexão" são por integração. | Corrigido na revisão final (18/12): além disso, uma migração para o CHECK `reservas_operadora_operadora` (0079), a chamada da consulta periódica para ela no cron e a tela, que usa `OPERADORAS_INFOTERA[0]`. |
| R-I10 | O cartão `hotelaria` deixa de citar a Infotera e passa a ser só "Expedia TAAP: busca de hotelaria". | A Infotera agora tem integração própria. | Nenhum. |
| R-I11 | O aviso de mudança da Infotravel (webhook) **só antecipa** a consulta. Recebido, ele agenda a consulta daquela reserva com `after()`. A consulta periódica é a garantia. | O aviso é feito uma vez só, sem assinatura, e só existe em produção. | Nenhum. |

## 6. Desenho

### 6.1 Dados (migração própria, RLS ligado sem políticas; acesso só pelo servidor)

**`reservas_operadora`** (o vínculo):
- `id`, `operadora` (text, CHECK na lista), `reserva_id` (text, só dígitos), `viagem_id` (FK).
- `status` (text, o código da Infotravel), `tipo` (text, nulo), `criada_na_operadora` (timestamptz, nulo).
- `nomes` (text[]: nome e sobrenome, sem repetição).
- `moeda` (text, nulo), `valor_total` (bigint em centavos, nulo).
- `vinculada_por`, `vinculada_em`, `desvinculada_por`, `desvinculada_em`.
- `consultada_em`, `erro_consulta` (a classe do erro, nulo).
- Índice único parcial `(operadora, reserva_id) WHERE desvinculada_em IS NULL` (D21).

**`reservas_operadora_servicos`:**
- `id`, `reserva_operadora_id` (FK), `chave` (text, identidade estável entre consultas; único com a reserva), `ordem`.
- `categoria` (text: hotel, transfer, passeio, seguro, aereo, ingresso, veiculo, trem, experiencia, chip, outro).
- `descricao`, `inicio` e `fim` (date, nulos), `status`, `localizador`.
- `moeda`, `valor_net`, `valor_venda`, `comissao` (bigint, nulos).
- `item_id` (FK `itens_viagem`, nulo). Ela sobrevive às novas consultas porque a gravação atualiza por `chave`.

**`reservas_operadora_arquivos`:**
- `id`, `reserva_operadora_id`, `tipo` (voucher, confirmacao, contrato, recibo).
- `url_hash` (sha256 da URL; único com a reserva), `url_origem` (só `https:`).
- `caminho` (no bucket `anexos`, em `reserva_operadora/<vinculo>/<uuid>`; nulo quando não deu para copiar), `mime`, `tamanho`, `baixado_em`.

A auditoria grava vincular, desvincular e associar, com o usuário. A consulta automática atualiza sem auditoria. É a mesma regra das demais escritas do sistema.

### 6.2 Configuração (só no ambiente)

| Variável | Conteúdo |
|---|---|
| `INFOTERA_NEWAGE_URL` | Domínio da New Age, `https://…` (ou loopback HTTP para o servidor falso), sem `/infotravel/api/v1`. |
| `INFOTERA_NEWAGE_USUARIO`, `INFOTERA_NEWAGE_SENHA` | `username` e `password`. |
| `INFOTERA_NEWAGE_CLIENT` | `client`, a sigla. |
| `INFOTERA_NEWAGE_AGENCIA` | `agency`, só dígitos. Outro valor deixa desligada (evita o erro 1217). |
| `INFOTERA_NEWAGE_FORNECEDOR_ID` | Id (uuid) do fornecedor "New Age" no cadastro. |
| `INFOTERA_NEWAGE_COMPARAR_VALORES` | `1` liga a divergência (R-I5). Não conta para "desligada". |
| `INFOTERA_WEBHOOK_SEGREDO` | Pelo menos 32 caracteres. Sem ele a rota do aviso responde 503 e só a consulta periódica funciona. |

### 6.3 Fluxos

**Vincular** (perfis da D12, com a regra R-I3):
1. O botão "Vincular reserva da New Age" fica na seção "Reservas na operadora" da página da viagem, nas três telas: editor, vendida estratégica e vendida operacional.
2. A janela mostra a lista da R-I6 e o campo "Número da reserva". Cada linha traz o número, o status, os nomes, o período e os serviços. **Não** traz valor.
3. Escolhida a reserva, o servidor lê o detalhe de novo. Nunca confia no que veio da tela.
4. A janela propõe a associação: cada serviço com o item sugerido, ou "Sem item". A pessoa confirma.
5. Na transação, sem chamada externa:
   - confere se a viagem existe e não está excluída e se a reserva não está vinculada;
   - grava o vínculo, os serviços e a auditoria.
   - Se a reserva já estiver vinculada, a mensagem é "Esta reserva já está vinculada à ECL-NNNN-NN".
6. Depois da transação, copia os arquivos. Uma falha na cópia não desfaz o vínculo: o arquivo fica com `caminho` nulo e a tela mostra "Abrir na operadora".

**Associar:** cada serviço pode mudar de item ou ir para "Sem item" a qualquer momento, com auditoria.

**Desvincular:** grava `desvinculada_em` com auditoria. Serviços e arquivos ficam, como histórico.

**Consulta periódica** (`/api/cron/integracoes`, a cada 10 min):
- pega até 30 vínculos ativos que:
  - não estão em status final (CANCELED, EXPIRED, DENIED);
  - pertencem a viagem não excluída, com `fim >= hoje − 7` (em Cuiabá);
- ordena pelos que estão há mais tempo sem consulta;
- faz um por vez, com pelo menos 150 ms entre chamadas;
- em cada um, atualiza status, nomes, valores, serviços (por `chave`, mantendo `item_id`) e arquivos novos;
- um serviço que sumiu da reserva não é apagado: fica com status `REMOVIDO` ("Removido da reserva") e mantém a associação;
- grava `consultada_em` e `erro_consulta`.

**Aviso da operadora:** `GET /api/infotera/aviso/<operadora>/<segredo>?reserva=<id>` responde:

| Caso | Resposta |
|---|---|
| Operadora ou segredo do webhook não configurados | 503 |
| Segredo errado (comparação em tempo constante) | 401 |
| `reserva` sem só dígitos | 400 |
| Qualquer outro caso, mesmo reserva não vinculada | 200 |

Com 200 ela agenda, com `after()`, a consulta da reserva vinculada. A rota fica fora do proxy de sessão. URL a cadastrar: `https://<sistema>/api/infotera/aviso/newage/<segredo>?reserva=`.

**Avisos na central:** o tipo novo `reserva_operadora_caiu` fica no setor Operacional. Há um aviso por vínculo ativo em status final de uma viagem não excluída com `fim >= hoje`.

| Campo | Texto |
|---|---|
| Título | "Reserva da New Age {cancelada\|expirada\|negada} na ECL-NNNN-NN" |
| Detalhe | "{cliente} ({destino}): reserva {número}." Sem valor. |
| Próximo passo | "Refazer a reserva ou desvincular" |
| Link | `/viagens/<id>#reservas-operadora` |

O aviso pode ser dispensado.

### 6.4 Tela (seção "Reservas na operadora", `id="reservas-operadora"`)

**Quando aparece:** quando a integração está ligada ou quando já existe vínculo. Desligada e sem vínculo, a seção não aparece.

**Cada reserva mostra:**
- número, operadora, status em pt-BR e "consultada há N min";
- os arquivos: abrir a cópia, com link assinado de 60 s, ou "Abrir na operadora";
- os nomes, com o aviso "Nomes na reserva que não estão na viagem: …" quando algum não bate (sem acento e sem diferença de maiúsculas);
- os serviços, cada um com a categoria, a descrição, o período, o localizador e o item associado (seletor para quem pode associar);
- o aviso "Sem item na viagem" quando o serviço não tem item.

**Só para a camada estratégica:** a coluna "Reservado" (moeda e valor do serviço) e, com a R-I5 ligada, "Cotado" e "Diferença". Divergência é uma diferença maior que 1,00 na moeda.

**Status em pt-BR:**

| Código | Rótulo |
|---|---|
| CONFIRMED | Confirmada |
| RESERVED | Reservada (aguardando confirmação) |
| CANCELED | Cancelada |
| EXPIRED | Expirada |
| DENIED | Negada |
| PROCESSING | Em processamento |
| ON_REQUEST | Sob consulta |
| WAITING_LIST | Lista de espera |
| IN_CANCELLATION_PROCESS | Cancelando |
| EMISSION | Em emissão |

Os demais têm rótulo próprio no domínio. Código desconhecido aparece como "Situação {CÓDIGO}".

### 6.5 Fora do escopo (fase 2 ou depois)

- Lançar conta a pagar (D17).
- Gravar o código ECL na Infotravel (D14).
- Ferramenta no chat de IA.
- O formato `BackofficeRS` (R-I7).
- Outras operadoras além da New Age (só configuração).
- Busca e reserva pela API.

## 7. Testes

- **Domínio:**
  - status (21 e desconhecido);
  - dinheiro de número JSON para centavos `bigint` sem conta em ponto flutuante;
  - normalizador sobre uma fixture **sintética**, montada a partir do esquema `ApiBooking`, com hotel (tarifa em `rooms`), transfer, passeio e um pacote com serviços dentro;
  - nomes sem documento;
  - `chave` estável;
  - sugestão de item;
  - divergência;
  - conferência de nomes.
- **Cliente com `fetch` falso:**
  - corpo do `/authenticate`;
  - reaproveitamento do token;
  - 401 → reautentica uma vez;
  - 400 no login → `autenticacao`;
  - 429 → `limite`;
  - arquivo baixado só por `https:` e sem `Authorization` para outro host;
  - nenhum caminho de escrita é chamado.
- **Rota do aviso:** 503, 401, 400 e 200. O proxy exclui só `/api/infotera/aviso/`.
- **Integração (banco local):**
  - vincular e desvincular;
  - reserva vinculada duas vezes;
  - consultor dono × outro consultor;
  - Financeiro só lê;
  - valores ausentes para consultor e operacional;
  - consulta que mantém a associação e muda o status;
  - aviso na central;
  - RLS das três tabelas.
- **Navegador:** a seção nas três telas, a 1440 e a 390 px, com a integração ligada contra o servidor falso.

**Portão de homologação:** só se liga em produção depois que a primeira resposta real do `GET /booking/{id}` passar pelo normalizador. A fixture vira um recorte dessa resposta, sem dados pessoais, e o R-I5 fica confirmado pela resposta da Infotera.

## 8. Perguntas em aberto (pedido enviado a suporte@infotera.com.br)

1. Para a agência, o acesso é pelo caminho de parceiro backoffice ou por uma credencial de API emitida no Infotravel da New Age?
2. Domínio e credenciais de homologação, só com permissão de consulta.
3. A consulta devolve só as reservas da nossa agência?
4. Qual campo é o valor que a agência paga: `priceNet`, `priceSale` ou `bookingAmount`? (R-I5)
5. Os links de `urlVoucher` e `attachments` exigem login? Expiram?
6. O que o Production Readiness Gate exige para uma integração só de consulta? Dá para cadastrar o webhook por status para confirmada, cancelada, expirada e negada?

# Integração Wooba (Sakura / Travellink)

Data: 08/12/2026. Origem: resposta da Sakura ao Augusto. As APIs da Sakura são da Wooba (Travellink). A integração exige que nós, como desenvolvedores, façamos o cadastro e a homologação na Wooba. As credenciais de produção vêm do consolidador (a Sakura).

Documentação lida em 08/12/2026: coleções públicas do Postman listadas em https://wooba-sandbox.travellink.com.br/TravellinkWebapi/ (Aéreo PT-BR, Hotel, Carro, Ônibus, Seguro, Sales, SSO).

## 1. O que a Wooba oferece

| API | Formato | Endpoint sandbox | Uso para a ECLAK |
|---|---|---|---|
| Aéreo (`AereoNoSession.svc`) | WCF JSON, POST | `https://wooba-sandbox-api.travellink.com.br/wcfTravellinkJson/AereoNoSession.svc/<Serviço>` | Buscar voos e tarifas reais na Cotação |
| Sales | REST JSON, POST | `https://wooba-sandbox.travellink.com.br/TravellinkWebApi/api/v1/sales/<list\|details\|change>` | Trazer as vendas feitas no SakuraClick |
| Hotel, Carro, Ônibus, Seguro | REST JSON, POST | `…/TravellinkWebApi/api/(hotels\|v1/car\|v1/bus\|v1/insurance)/…` | Fases seguintes |

**Autenticação:**
- Em todo pedido vão os headers `Developer-Token` (token do desenvolvedor) e `Developer-Access-Code`.
- O `Developer-Access-Code` é um texto fornecido pela Wooba, cifrado com RSA PKCS#1 v1.5 com a chave pública da Wooba e codificado em base64. A chave chega no formato XML `<RSAKeyValue><Modulus>…</Modulus><Exponent>…</Exponent></RSAKeyValue>`.
- Credencial do ambiente:
  - Aéreo: `Login` e `Senha` no corpo do pedido;
  - Sales: `AccessCredentials.Company.Identifier` e `Password` no corpo.
- O endpoint de produção é passado pelo consolidador.

**Formatos que importam:**
- No Aéreo:
  - datas WCF `/Date(ms±hhmm)/`;
  - erro dentro do HTTP 200, nos campos `Exception`, `ExceptionPorSistema` e `SessaoExpirada`.
- No Sales:
  - `Success: false` e `Errors: […]` dentro do HTTP 200;
  - cada transação tem um `UniqueId`, como `AIR-<GUID>`, `TKT-<GUID>` ou `HTL-<GUID>`.

**Webhook do Sales:**
- O consolidador cadastra uma "Notification Url" e a Wooba manda um POST com `{ Api, TransactionType, TransactionTypeDescription, Id, UniqueId, Locator, Ticket, LastUpdate }` a cada mudança.
- Não há assinatura documentada.

## 2. Escopo desta fase (rotas configuradas, desligadas por padrão)

1. **Configuração por ambiente.** São duas integrações novas em Admin › Integrações:
   - `wooba_aereo` (Busca de voos);
   - `wooba_vendas` (Vendas do SakuraClick).

   Cada uma fica desligada enquanto faltar alguma variável. Os valores só ficam em `process.env`. Os endereços são variáveis porque a produção é por consolidador: só `https:` vale, mais o loopback HTTP para o servidor falso local.
2. **Cliente HTTP** (`src/server/integracoes/wooba.ts`), só com leitura:
   - Aéreo: `Disponibilidade`;
   - Sales: `list` e `details`.

   Usa o `chamar` existente: timeout, erro classificado e corpo de erro descartado. Não registra nem loga corpo de pedido (tem credencial) nem de resposta (tem dados de passageiro).
3. **Busca de voos** como Server Action (`buscarVoos`). É só para os perfis de venda.
   - Entrada: origem e destino IATA, ida, volta opcional e passageiros.
   - Saída: lista resumida de voos com companhia, horários, paradas e total em centavos BRL.
4. **Rota do webhook:** `POST /api/wooba/notificacao/[segredo]`.
   - Fica fora do proxy de sessão.
   - Responde 503 se a integração de vendas ou o `WOOBA_WEBHOOK_SEGREDO` faltar.
   - Responde 401 se o segredo for diferente, comparado em tempo constante.
   - Responde 400 se o corpo for inválido.
   - Responde 202 quando aceita.
   - O corpo é tratado só como aviso: a importação (fase 2) vai buscar `details` pelo `UniqueId`, nunca confia no conteúdo recebido.
   - `GET` responde 405.
5. **Testar conexão** em Admin › Integrações:
   - vendas: `list` das últimas 24 h;
   - aéreo: `RecuperarSistemasPesquisa` SAO → RIO.

## 3. Fora do escopo

- **Serviços que criam reserva ou cobram:** `Reservar`, `Emitir`, `Cancelar`, `GravarReserva`, `GravarVenda` e `change` do Sales (marca a venda como importada).
- **Importar vendas** para Viagens e Lançamentos (fase 2: precisa de tabela, de vínculo com o cliente e de regra de duplicidade).
- **Tela de busca de voos** dentro da Cotação (fase 2, depois de ver respostas reais do sandbox).
- **Hotel, Carro, Ônibus, Seguro.** O espaço reservado `hotelaria` (Expedia/Infotera) continua como está.

## 4. Variáveis de ambiente

| Variável | Integração | Conteúdo |
|---|---|---|
| `WOOBA_DEVELOPER_TOKEN` | as duas | Token do desenvolvedor (Wooba) |
| `WOOBA_DEVELOPER_ACCESS_CODE` | as duas | Texto do access code, antes de cifrar |
| `WOOBA_CHAVE_PUBLICA` | as duas | Chave RSA em XML `RSAKeyValue` |
| `WOOBA_AEREO_URL` | aéreo | Base do `AereoNoSession.svc` (JSON), sem barra no fim |
| `WOOBA_AEREO_LOGIN`, `WOOBA_AEREO_SENHA` | aéreo | Credencial do ambiente (consolidador) |
| `WOOBA_VENDAS_URL` | vendas | Base do `api/v1/sales`, sem barra no fim |
| `WOOBA_VENDAS_IDENTIFICADOR`, `WOOBA_VENDAS_SENHA` | vendas | `AccessCredentials.Company` |
| `WOOBA_WEBHOOK_SEGREDO` | vendas (rota) | Segredo do caminho da Notification Url (≥ 32 caracteres) |

## 5. Perguntas em aberto (para api.travellink@wooba.com.br e para a Sakura)

1. **Texto do access code.** O exemplo é `TESTETESTE|08/01/2021`. Precisamos saber se a data é fixa, enviada pela Wooba, ou se é a data do dia, e em que formato e fuso.
2. **Endereços de produção** do Aéreo e do Sales da Sakura, e se ela habilita a Notification Url para a nossa credencial.
3. **Assinatura do webhook.** Se a Wooba tiver uma, ela substitui o segredo no caminho.
4. **Backoffice homologado.** A Sakura pergunta qual é o backoffice da ECLAK. A resposta define se usamos a credencial de Sales da Sakura direto.

## 6. Critérios de aceite

- Sem as variáveis, as duas integrações aparecem desligadas em Admin › Integrações, com os nomes do que falta. A rota do webhook responde 503.
- Testes de domínio cobrem:
  - datas WCF nos dois sentidos;
  - erro dentro do 200 (Aéreo e Sales);
  - resumo dos voos a partir de uma resposta real do sandbox;
  - validação da notificação;
  - cifra do access code (ida e volta com uma chave de teste);
  - montagem de headers e corpos com `fetch` falso;
  - respostas 503, 401, 400 e 202 da rota;
  - exclusão do proxy só para `/api/wooba/notificacao/`.
- Lint, typecheck, testes de domínio e build passam.

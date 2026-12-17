# Integração Infotera (reservas da New Age) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Vincular a uma viagem ECL uma reserva já feita no Infotravel da New Age. Só leitura e desligada até haver credencial: o sistema puxa serviços, status, nomes, valores e arquivos, associa cada serviço a um item, copia os arquivos e acompanha a reserva.

**Architecture:**
- Regras puras (status, dinheiro, normalizador do `ApiBooking`, chave do serviço, sugestão de item, divergência, nomes) em `src/domain/infotera.ts`.
- Configuração, cliente HTTP com token em memória e rota do aviso em `src/server/integracoes/`.
- Vínculo, cópia de arquivos e consulta periódica em `src/server/infotera/`. Toda chamada externa fica fora da transação.
- Server Actions e query na viagem, uma seção nova na página da viagem e um tipo novo na central de avisos.

**Tech Stack:** Next.js 16.4 App Router: Server Actions, route handler e `after()`. Leia `node_modules/next/dist/docs/01-app/03-api-reference/04-functions/after.md` antes da Task 7. Também Drizzle, Zod, Vitest e Playwright headless (verificação).

**Spec:** `docs/superpowers/specs/2026-12-17-integracao-infotera-design.md` (decisões D1–D23 e rulings R-I1–R-I11). Contexto: `docs/HANDOFF.md`, `docs/superpowers/specs/2026-12-08-integracao-wooba-design.md` (o padrão seguido).

**Branch:** `claude/integracao-infotera`, a partir de `main` (0b8be0d). Nada da `fix/layout-tabela-itens`.

## Global Constraints

- **Só leitura.** Os únicos caminhos chamados são `POST /authenticate`, `GET /backoffice/booking/search` e `GET /booking/{id}` (sem `syncWithProviders` e sem `isDocument`), mais o GET do arquivo. Qualquer outro caminho da Infotravel é proibido, em especial `checkBooking`, `searchUncheckedBooking`, `booking/update`, `/booking` POST, `confirm`, `cancel`, `checkRate` e `cart`.
- **Base** `<INFOTERA_NEWAGE_URL>/infotravel/api/v1`. A URL só vale com `https:` ou loopback HTTP (`urlDeTeste`). `INFOTERA_NEWAGE_AGENCIA` só dígitos. `INFOTERA_NEWAGE_FORNECEDOR_ID` uuid. Qualquer outro valor deixa a integração desligada.
- **Segredos.** Nenhuma credencial, token ou URL de arquivo em log ou mensagem de erro. Nenhuma credencial ou token no banco. O token só em memória, com validade de `expire_seconds − 60 s`.
- **Erros.** Login com 400 → classe `autenticacao`. Com 401 numa leitura: reautentica uma vez e repete.
- **Limite de chamadas.** No máximo 2 chamadas simultâneas na lista. Na consulta periódica, uma por vez, com pelo menos 150 ms entre chamadas.
- **Constantes:** lista com 60 dias e 20 detalhes; lote do cron com 30 vínculos; janela até `fim >= hoje − 7` (Cuiabá); divergência acima de 100 centavos.
- **Fronteira com o resto do sistema.**
  - Nenhuma chamada externa dentro de `db.transaction` ou sob `travarViagem`.
  - O vínculo nunca escreve em `cotacoes`, `versoes_precificacao`, `vendas` nem no financeiro.
  - Valores (`valor_*`, `moeda`, divergência) só saem da query quando `veCamadaEstrategica(perfil)`.
  - Passageiro: só `firstName` + `lastName`. Nunca documento, nascimento ou idade. Nunca guardar nem logar o JSON bruto.
- **Perfis.**
  - Vincular, desvincular e associar: `diretor`, `operacional` e `consultor` (este só se `viagens.consultor_id = u.id`, R-I3).
  - Ver: `PERFIS_GERAIS`.
  - Viagem excluída recusa com "Viagem não encontrada".
- **Banco.** Toda tabela nova tem RLS ligado em migração custom e entra em `tests/integracao/rls.test.ts`.
- **Textos** em pt-BR, como na spec §6.3 e §6.4.
- **Testes.**
  - Domínio: `npm test`.
  - Integração: `npm run test:integracao`. Ele zera o banco local; depois rode `npm run seed:local`.
  - Gate de cada task: `npm run lint && npm run typecheck && npm test`.

## Review Focus

- **Resposta real diferente da fixture sintética.** Campos ausentes, `null` no lugar de lista, `amount` como string, serviço sem `fares`, hotel com tarifa só em `rooms[].fares` ou pacote aninhado precisam virar serviço com valor nulo, nunca exceção.
- **Reconsulta que muda a ordem dos serviços.** A associação a um item precisa ficar presa pela `chave`, não pela posição. Um serviço que some da reserva fica com status "Removido da reserva", sem apagar a linha nem perder a associação.
- **Download de arquivo apontando para outro host, `http:`, HTML no lugar de PDF ou arquivo acima de 10 MB.** O vínculo segue, sem enviar o token a outro host e sem guardar o arquivo.
- **Duas pessoas vinculando a mesma reserva ao mesmo tempo, em viagens diferentes.** O índice único parcial decide. A segunda pessoa recebe "Esta reserva já está vinculada à ECL-…", não um erro 500.
- **Integração desligada com vínculos antigos.** A seção continua visível, só leitura, sem botão de vincular. A consulta periódica pula sem erro.

---

### Task 1: Domínio Infotera

**Files:**
- Create: `src/domain/infotera.ts`
- Create: `tests/domain/fixtures/infotera-reserva.json`. É **sintética**, montada a partir de `ApiBooking` do `openapi.json` v1.6.46, e deve trazer:
  - `id: 778213`, `status: "CONFIRMED"`, `createdAt: "2026-12-10T14:03:00-03:00"`, `bookingAmount: { currency: "EUR", amount: 1534.5 }`;
  - `attachments`: um `VOUCHER` e um `CONFIRMATION`;
  - 1 `bookingHotels`: tarifa em `rooms[0].fares`, `priceSale.amount` 1200.1, `priceNet` 1000, datas de 2027-06-10 a 2027-06-14, `names` com `document`, `birth` e `age` preenchidos;
  - 1 `bookingTransfers` com `fares`;
  - 1 `bookingTours` sem `fares`;
  - 1 `bookingPackages` com um `bookingInsurances` dentro.
- Test: `tests/domain/infotera.test.ts`

**Interfaces (produz):**
- `OPERADORAS_INFOTERA = ["newage"] as const`, `type OperadoraInfotera`, `NOME_OPERADORA: Record<OperadoraInfotera, string>` (`newage: "New Age"`).
- `STATUS_INFOTERA` (os 21), `ROTULO_STATUS_INFOTERA: Record<string, string>`, `rotuloStatus(codigo: string): string`. Código desconhecido devolve `"Situação " + codigo`.
- `STATUS_FINAIS = ["CANCELED", "EXPIRED", "DENIED"] as const`, `ehStatusFinal(s: string): boolean`.
- `centavos(v: unknown): bigint | null`. Aceita número finito ou string decimal; parte de `v.toFixed(2)` / regex `^-?\d+(\.\d{1,2})?$`; o resto devolve `null`.
- `CategoriaServico = "hotel" | "transfer" | "passeio" | "seguro" | "aereo" | "ingresso" | "veiculo" | "trem" | "experiencia" | "chip" | "outro"`.
- `ServicoNormalizado = { chave: string; ordem: number; categoria: CategoriaServico; descricao: string; inicio: string | null; fim: string | null; status: string | null; localizador: string | null; moeda: string | null; valorNet: bigint | null; valorVenda: bigint | null; comissao: bigint | null }`
- `ReservaNormalizada = { reservaId: string; status: string; tipo: string | null; criadaEm: Date | null; nomes: string[]; moeda: string | null; valorTotal: bigint | null; servicos: ServicoNormalizado[]; arquivos: { tipo: "voucher" | "confirmacao" | "contrato" | "recibo"; url: string }[] }`
- `normalizarReserva(json: unknown): ReservaNormalizada | null`. Devolve `null` sem `id` numérico ou sem `status` string. Os serviços aninhados em pacotes também entram. O arquivo só entra com `https:`, e `urlVoucher` vira `voucher` quando não está repetido em `attachments`.
- `chaveServico(categoria, localizador, inicio, descricao): string`: `categoria|localizador`, ou, sem localizador, `categoria|inicio|descricao` normalizada (minúscula, sem acento, espaços colapsados).
- `CATEGORIA_PARA_ITEM: Record<CategoriaServico, TipoItem>`: hotel→Hotelaria, transfer→Transfer, passeio→Passeio, experiencia→Passeio, ingresso→Ingresso, seguro→Seguro, aereo→Aéreo, veiculo→Carro, trem→Trem; chip e outro→Outro.
- `sugerirItem(s: ServicoNormalizado, itens: { id: string; tipo: TipoItem; checkin: string | null; automatico: boolean }[]): string | null`. Considera só os itens do mesmo tipo e não automáticos. Se houver um só, ele. Se houver vários, o de `checkin === s.inicio`. Senão, `null`.
- `custoDaAgencia(s: ServicoNormalizado): bigint | null` = `valorVenda ?? valorNet` (R-I5, provisório).
- `divergencia(s: ServicoNormalizado, cotacao: { moeda: string; valorOriginal: bigint } | null): { cotado: bigint; diferenca: bigint } | null`. Devolve `null` sem cotação, em moeda diferente, sem custo ou com `|diferença| <= 100n`.
- `normalizarNome(n: string): string` e `nomesForaDaViagem(nomesReserva: string[], passageiros: string[]): string[]`.

- [ ] **Step 1: Escrever os testes**
  - `normalizarReserva(fixture)`:
    - `reservaId "778213"` e `valorTotal 153450n`, moeda `"EUR"`;
    - 4 serviços nas categorias hotel, transfer, passeio e seguro (o seguro vem do pacote);
    - hotel com `valorVenda 120010n` e `valorNet 100000n`;
    - passeio com os três valores `null`;
    - `nomes` sem nenhum campo de documento: o JSON do resultado não contém `"birth"` nem o número do documento;
    - 2 arquivos.
  - `normalizarReserva` não lança e devolve `null` ou valores nulos com: `null`, `{}`, `{ id: "x" }`, serviço com `fares: null` e `amount: "1534.50"`.
  - `centavos`: `1534.5` → `153450n`, `0.1 + 0.2` → `30n`, `"12.3"` → `1230n`; `NaN`, `"1e3"` e `{}` → `null`.
  - `rotuloStatus("CONFIRMED") === "Confirmada"`, `rotuloStatus("XPTO") === "Situação XPTO"`, `ehStatusFinal("EXPIRED") === true`.
  - `chaveServico` fica igual com a descrição "  Hotel  Ápice " e "hotel apice".
  - `sugerirItem`:
    - item único do tipo → ele;
    - dois hotéis → o de checkin igual;
    - taxa automática ignorada;
    - nenhum candidato → `null`.
  - `divergencia`:
    - EUR 1200,10 × cotação EUR 1100,00 → `{ cotado: 110000n, diferenca: 10010n }`;
    - diferença de 0,90 → `null`;
    - BRL × EUR → `null`.
  - `nomesForaDaViagem(["JOÃO Silva"], ["Joao  silva"])` → `[]`.
- [ ] **Step 2:** `npm test -- tests/domain/infotera.test.ts`. Deve FALHAR porque o módulo não existe.
- [ ] **Step 3:** Implementar `src/domain/infotera.ts` com as interfaces acima.
- [ ] **Step 4:** `npm test -- tests/domain/infotera.test.ts`. Deve PASSAR.
- [ ] **Step 5:** Commit `feat(infotera): domínio do normalizador de reservas`.

### Task 2: Configuração, cliente HTTP e Admin › Integrações

**Files:**
- Modify: `src/domain/integracoes.ts`: `INTEGRACOES` ganha `"infotera_newage"`.
- Modify: `src/server/integracoes/config.ts`:
  - `VARIAVEIS.infotera_newage = ["INFOTERA_NEWAGE_URL", "INFOTERA_NEWAGE_USUARIO", "INFOTERA_NEWAGE_SENHA", "INFOTERA_NEWAGE_CLIENT", "INFOTERA_NEWAGE_AGENCIA", "INFOTERA_NEWAGE_FORNECEDOR_ID"]`;
  - `type ConfigInfotera = { operadora: OperadoraInfotera; base: string; usuario: string; senha: string; client: string; agencia: string; fornecedorId: string; compararValores: boolean }`;
  - `configInfotera(op: OperadoraInfotera, env?): ConfigInfotera | null`. `base` = URL validada por `urlWooba` (reaproveitar; renomear para `urlBaseIntegracao` com um alias) + `/infotravel/api/v1`;
  - `segredoWebhookInfotera(env?): string | null` (≥ `SEGREDO_WEBHOOK_MIN`).
- Create: `src/server/integracoes/infotera.ts`: `clienteInfotera(cfg: ConfigInfotera, buscar: Buscar = fetch)` com:
  - `testar(): Promise<{ ok: true } | { ok: false; classe: ClasseErro }>` (só o login);
  - `listarIds(inicio: string, fim: string): Promise<{ ok: true; ids: { id: string; status: string }[] } | { ok: false; classe: ClasseErro }>` (`searchType=CREATION`);
  - `detalhe(id: string): Promise<{ ok: true; reserva: ReservaNormalizada } | { ok: false; classe: ClasseErro }>`. Resposta que não normaliza vira `{ ok: false, classe: "servidor" }`;
  - `baixarArquivo(url: string): Promise<RespostaBytes>`. Usa `baixar` com `maxBytes: TAMANHO_MAXIMO_ANEXO`. Manda `Authorization` só se `new URL(url).origin === new URL(cfg.base).origin`; URL que não é `https:` (nem loopback de teste) → `{ ok: false, classe: "recusado", status: null }`.
  - Token: `Map` em módulo, chave `operadora`, com `{ token, expiraEm }`. `esquecerTokensInfotera()` existe para os testes.
- Modify: `src/server/integracoes/testes.ts`: `infotera_newage` → `clienteInfotera(cfg).testar()`.
- Modify: `src/server/queries/integracoes.ts`:
  - `NOMES.infotera_newage = { nome: "Infotera: reservas da New Age", descricao: "Vincula às viagens as reservas feitas no portal da New Age (Infotravel). Só leitura." }`;
  - `NOMES.hotelaria.nome = "Expedia TAAP: busca de hotelaria"` (R-I10).
- Modify: `src/app/(app)/admin/integracoes/page.tsx`: o texto do `hotelaria` vira "Desligada. Aguardando o contrato e a documentação da API da Expedia TAAP.".
- Modify: `src/server/integracoes/hotelaria.ts`: comentário e `nome` sem Infotera.
- Modify: `.env.example`: os nomes, mais `INFOTERA_NEWAGE_COMPARAR_VALORES` e `INFOTERA_WEBHOOK_SEGREDO`, com comentário.
- Modify: `tests/integracao/integracoes-admin.test.ts`: a lista de cartões ganha `"infotera_newage"` no fim.
- Test: `tests/domain/infotera-cliente.test.ts`

**Interfaces:**
- Consome: `normalizarReserva` e `ReservaNormalizada` (Task 1); `chamar`, `baixar` e `Buscar` (`http.ts`).
- Produz: `configInfotera`, `segredoWebhookInfotera`, `clienteInfotera`, `esquecerTokensInfotera` e `ConfigInfotera`.

- [ ] **Step 1: Escrever os testes** (com `fetch` falso que grava URL, método, headers e corpo)
  - O login faz `POST <base>/authenticate` com o corpo exato `{ username, password, client, agency }` e `Content-Type: application/json`.
  - Duas chamadas `detalhe` seguidas fazem 1 login. Com `expire_seconds: 30`, a segunda faz um login novo.
  - Um 401 no `detalhe` gera um novo login e repete uma vez. O segundo 401 → `{ ok: false, classe: "autenticacao" }`.
  - Login com 400 → `autenticacao`. Detalhe com 429 → `limite`.
  - `detalhe("778213")` chama `GET <base>/booking/778213` com `Authorization: Bearer <token>`, sem `syncWithProviders` nem `isDocument` na query.
  - `listarIds("2026-10-18", "2026-12-17")` chama `/backoffice/booking/search?start=2026-10-18&end=2026-12-17&searchType=CREATION`.
  - Nenhuma URL chamada em todos os testes contém `checkBooking`, `searchUncheckedBooking`, `booking/update`, `confirm`, `cancel`, `checkRate` nem `cart`.
  - `baixarArquivo`:
    - mesmo host → leva `Authorization`;
    - `https://outro.com/v.pdf` → sem `Authorization`;
    - `http://outro.com/v.pdf` → `recusado`, sem chamar o fetch.
  - `configInfotera`:
    - fica `null` com `INFOTERA_NEWAGE_URL=http://exemplo.com`, `AGENCIA=SIGLA` ou `FORNECEDOR_ID=abc`;
    - `compararValores` só é `true` com `"1"`.
- [ ] **Step 2:** `npm test -- tests/domain/infotera-cliente.test.ts`. Deve FALHAR.
- [ ] **Step 3:** Implementar config, cliente, teste de conexão, cartões e `.env.example`.
- [ ] **Step 4:** `npm test` e `npm run lint && npm run typecheck`. Devem PASSAR.
- [ ] **Step 5:** Commit `feat(infotera): configuração, cliente só leitura e cartão em Integrações`.

### Task 3: Tabelas e RLS

**Files:**
- Create: `src/server/db/schema/reservas-operadora.ts`, com `reservasOperadora`, `reservasOperadoraServicos` e `reservasOperadoraArquivos`. As colunas, CHECKs e índices são os da spec §6.1:
  - `operadora` com CHECK na lista;
  - `reserva_id ~ '^[0-9]+$'`;
  - `(desvinculada_em IS NULL) = (desvinculada_por IS NULL)`;
  - índice único parcial `reservas_operadora_ativa_unica (operadora, reserva_id) WHERE desvinculada_em IS NULL`;
  - índice `reservas_operadora_viagem_idx (viagem_id)`;
  - `unique (reserva_operadora_id, chave)` em serviços;
  - `unique (reserva_operadora_id, url_hash)` e `caminho` único em arquivos;
  - CHECK de `tipo` em arquivos;
  - `item_id` FK `itens_viagem` com `onDelete: "set null"`.
- Modify: `src/server/db/schema/index.ts` (export).
- Migrações:
  - `npm run db:generate` → `drizzle/0079_*.sql`;
  - `npx drizzle-kit generate --custom --name reservas_operadora_rls` → `0080_reservas_operadora_rls.sql`, com `ENABLE ROW LEVEL SECURITY` nas três tabelas, sem políticas (igual à 0071).
- Modify: `tests/integracao/rls.test.ts`: as três tabelas na lista de "authenticated não lê nem grava".

- [ ] **Step 1:** Acrescentar as três tabelas no `rls.test.ts`. `npm run test:integracao -- rls` deve FALHAR, porque as tabelas não existem.
- [ ] **Step 2:** Escrever o schema, gerar as duas migrações e rodar `npm run db:migrate`.
- [ ] **Step 3:** `npm run test:integracao -- rls` deve PASSAR. Validar do zero com `npx supabase db reset && npm run db:migrate && npm run seed:local`.
- [ ] **Step 4:** Commit `feat(infotera): tabelas de reservas vinculadas com RLS`.

### Task 4: Vínculo, arquivos e consulta periódica

**Files:**
- Create: `src/server/infotera/vinculos.ts` (`import "server-only"`, sem `"use server"`):
  - `gravarReserva(tx, vinculoId: string, r: ReservaNormalizada, agora: Date): Promise<void>`:
    - atualiza status, nomes, moeda, valor, `consultada_em` e `erro_consulta = null`;
    - faz upsert dos serviços por `(vinculo, chave)` **sem tocar em `item_id`**;
    - serviço que sumiu da reserva fica com `status = "REMOVIDO"` (rótulo "Removido da reserva" em `ROTULO_STATUS_INFOTERA`);
    - insere arquivos novos por `url_hash` com `caminho` nulo.
  - `vincularNa(tx, u: UsuarioAtual, entrada: { viagemId: string; operadora: OperadoraInfotera; reserva: ReservaNormalizada; associacoes: Record<string, string | null> }): Promise<{ ok: true; vinculoId: string } | { ok: false; erro: string }>`:
    - confere a viagem não excluída e a permissão R-I3;
    - confere se cada `itemId` é da viagem, não excluído;
    - cuida da duplicidade: `23505` no índice → "Esta reserva já está vinculada à ECL-…";
    - registra auditoria `criar` na tabela `reservas_operadora`.
  - `associarNa(tx, u, servicoId: string, itemId: string | null)` e `desvincularNa(tx, u, vinculoId: string)`, com auditoria `editar` e `excluir`.
- Create: `src/server/infotera/arquivos.ts`: `copiarArquivosPendentes(vinculoId: string, cliente: ReturnType<typeof clienteInfotera>): Promise<void>`. Para cada arquivo com `caminho` nulo e `baixado_em` nulo:
  - chama `baixarArquivo`, confere com `tipoPelosBytes` e faz `subirObjeto("reserva_operadora/<vinculo>/<uuid>")`;
  - grava `caminho`, `mime`, `tamanho` e `baixado_em`;
  - em falha, grava só `baixado_em` (marca "tentado") e remove o objeto se a gravação falhar.
- Create: `src/server/infotera/sincronizar.ts`:
  - `sincronizarVinculo(vinculoId: string, buscar?: Buscar): Promise<"ok" | ClasseErro | "desligada">`: lê o detalhe fora da transação, chama `gravarReserva` numa transação curta e depois `copiarArquivosPendentes`;
  - `sincronizarReservas(opcoes?: { limite?: number; buscar?: Buscar; esperaMs?: number }): Promise<{ consultadas: number; falhas: number }>`, com o lote e a janela da spec §6.3. Em erro, grava `erro_consulta` e `consultada_em`.
- Modify: `src/app/api/cron/integracoes/route.ts`: soma `infotera: await sincronizarReservas()` ao JSON, só se a integração estiver configurada.
- Test: `tests/integracao/infotera.test.ts`. Usa `fetch` falso servindo a fixture da Task 1 e `mockSupabase` para o Storage, como em `anexos.test.ts`.

**Interfaces:**
- Consome: Tasks 1–3.
- Produz: `vincularNa`, `associarNa`, `desvincularNa`, `sincronizarVinculo`, `sincronizarReservas` e `copiarArquivosPendentes`.

- [ ] **Step 1: Escrever os testes**
  - `vincularNa`:
    - grava 1 vínculo e 4 serviços, com o hotel associado ao item escolhido;
    - registra 1 auditoria;
    - consultor de outra viagem → "Sem permissão";
    - viagem excluída → "Viagem não encontrada";
    - a mesma reserva em outra viagem → "Esta reserva já está vinculada à ECL-…".
  - Depois de desvincular, a mesma reserva pode ser vinculada de novo.
  - `sincronizarVinculo` com a fixture alterada:
    - status `CANCELED`, serviços em ordem invertida e transfer removido;
    - resultado: `item_id` do hotel mantido, transfer com `status "REMOVIDO"`, vínculo em `CANCELED`.
  - `sincronizarReservas` não consulta:
    - vínculo em status final;
    - vínculo desvinculado;
    - viagem com `fim` 8 dias atrás.
  - E respeita `limite`.
  - `copiarArquivosPendentes`:
    - um PDF válido → `caminho` preenchido;
    - um HTML → `caminho` nulo, `baixado_em` preenchido e o vínculo intacto.
  - Nenhuma linha de nenhuma tabela contém o número do documento nem o `birth` da fixture.
- [ ] **Step 2:** `npm run test:integracao -- infotera`. Deve FALHAR.
- [ ] **Step 3:** Implementar os três módulos e o cron.
- [ ] **Step 4:** `npm run test:integracao -- infotera` deve PASSAR, e o gate também.
- [ ] **Step 5:** Commit `feat(infotera): vínculo, cópia de arquivos e consulta periódica`.

### Task 5: Server Actions e query da viagem

**Files:**
- Create: `src/server/actions/reservas-operadora.ts` (`"use server"`, só actions exportadas):
  - `reservasRecentes(viagemId: string, operadora: string)`: perfis de vincular; até 20 resumos (R-I6), sem valores, fora as já vinculadas ativas; concorrência 2.
  - `buscarReservaPorNumero(viagemId: string, operadora: string, numero: string)`: só dígitos, senão "Digite só os números da reserva".
  - `previaDoVinculo(viagemId, operadora, reservaId)`: serviços com `sugerirItem` e os itens da viagem para o seletor.
  - `vincularReserva(entrada: { viagemId: string; operadora: string; reservaId: string; associacoes: Record<string, string | null> })`: lê o detalhe de novo, chama `vincularNa` e, depois do commit, `copiarArquivosPendentes` via `after()`.
  - `associarServico(servicoId: string, itemId: string | null)`, `desvincularReserva(vinculoId: string)` e `linkDoArquivoDaReserva(arquivoId: string)` (perfis gerais: link assinado de 60 s, ou `url_origem`).
  - Todas as entradas passam por zod. Integração desligada → "Integração com a New Age desligada". Todas fazem `revalidatePath("/viagens/<id>")`.
- Create: `src/server/queries/reservas-operadora.ts`: `reservasDaViagem(viagemId: string): Promise<{ ligada: boolean; podeVincular: boolean; reservas: ReservaNaViagem[] }>`, com `exigirPerfil(...PERFIS_GERAIS)`.
  - Cada reserva traz número, operadora, status e rótulo, `consultadaEm`, `erroConsulta`, nomes, `nomesFora`, arquivos (id, tipo, `temCopia`) e serviços (categoria, descrição, período, localizador, `itemId`, `itemRotulo`, `semItem`).
  - `valores` aparece só com `veCamadaEstrategica`: `{ moeda, reservado, cotado, diferenca }`, com `cotado` e `diferenca` só quando `compararValores`. A cotação é a do `fornecedorId` da operadora no item associado (a escolhida, se for desse fornecedor; senão a única desse fornecedor; senão `null`).
- Test: estende `tests/integracao/infotera.test.ts`.

- [ ] **Step 1: Escrever os testes**
  - `reservasDaViagem` como consultor e como operacional: nenhuma chave `valores`, nem `reservado` em nenhum lugar do JSON.
  - Como Diretor: `valores.reservado` presente. Com `INFOTERA_NEWAGE_COMPARAR_VALORES` ausente, `cotado` fica `undefined`; com `"1"`, `diferenca` igual à do domínio.
  - `fin_operacional`: `podeVincular: false`; `vincularReserva` → "Sem permissão".
  - `vincularReserva` ignora o resumo enviado pela tela e usa o detalhe do `fetch` falso.
  - `buscarReservaPorNumero(…, "77A")` → "Digite só os números da reserva".
  - Integração desligada: `reservasDaViagem` com `ligada: false` ainda lista os vínculos existentes.
- [ ] **Step 2:** Rodar os testes. Devem FALHAR.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar os testes e o gate. Devem PASSAR.
- [ ] **Step 5:** Commit `feat(infotera): ações e consulta das reservas da viagem`.

### Task 6: Aviso na central

**Files:**
- Modify: `src/domain/avisos.ts`:
  - `TIPOS_AVISO_CENTRAL` ganha `"reserva_operadora_caiu"`;
  - `PASSO_AVISO_CENTRAL`: "Refazer a reserva ou desvincular";
  - `SETOR_DO_TIPO`: `"Operacional"`.
- Create: `src/server/avisos/reservas-operadora.ts`: `avisosDeReservasOperadora(): Promise<AvisoCentral[]>`, com título, detalhe, chave `reserva_operadora_caiu:<vinculoId>` e link como na spec §6.3.
- Modify: `src/server/avisos/central.ts`: no ramo `tem("Operacional")`, soma esta lista.
- Modify: `src/app/(app)/avisos/avisos.tsx` se ele tiver mapa por tipo (ícone ou rótulo). Conferir com `grep venda_a_completar`.
- Test: `tests/integracao/avisos.test.ts`.

- [ ] **Step 1: Escrever o teste**
  - Um vínculo em `EXPIRED` de uma viagem com `fim` amanhã gera, para o consultor e o operacional, o título "Reserva da New Age expirada na ECL-…", sem "R$" nem moeda no detalhe.
  - `fin_operacional` não recebe.
  - Em `CONFIRMED`, ou desvinculado, não gera aviso.
- [ ] **Step 2:** Rodar o teste. Deve FALHAR.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar o teste e o gate. Devem PASSAR.
- [ ] **Step 5:** Commit `feat(infotera): aviso de reserva cancelada, expirada ou negada`.

### Task 7: Rota do aviso da operadora

**Files:**
- Create: `src/server/integracoes/infotera-aviso.ts`: `receberAvisoInfotera(operadora: string, segredo: string, reserva: string | null, env?): { status: 200 | 400 | 401 | 503; vinculoId?: string }`.
  - Segredo comparado como em `wooba-notificacao.ts`, com sha256 e `timingSafeEqual`.
  - Devolve `vinculoId` só quando a reserva estiver vinculada e ativa. O lookup no banco fica numa função separada, `vinculoAtivo(operadora, reservaId)`.
- Create: `src/app/api/infotera/aviso/[operadora]/[segredo]/route.ts`:
  - `GET` → chama `receberAvisoInfotera`; com `vinculoId`, `after(() => sincronizarVinculo(vinculoId))`; responde com corpo vazio;
  - `POST` → 405.
- Modify: `src/server/proxy-caminhos.ts` (`MATCHER_PROXY` e `EXCLUIDOS`), `src/proxy.ts` (o literal do matcher) e o comentário.
- Test: `tests/domain/infotera-aviso.test.ts` e `tests/domain/proxy-caminhos.test.ts`.

- [ ] **Step 1: Escrever os testes**
  - Rota:
    - sem configuração → 503;
    - segredo de 31 caracteres configurado → 503;
    - segredo errado → 401;
    - `reserva=12a` → 400;
    - `reserva=999` não vinculada → 200 sem `vinculoId`;
    - operadora `xpto` → 503.
  - Proxy:
    - exclui `/api/infotera/aviso/newage/x`;
    - protege `/api/infotera` e `/api/infoterax/aviso/x`.
- [ ] **Step 2:** Rodar os testes. Devem FALHAR.
- [ ] **Step 3:** Implementar.
- [ ] **Step 4:** Rodar os testes, o gate e `npm run build`. Devem PASSAR.
- [ ] **Step 5:** Commit `feat(infotera): rota do aviso de mudança da operadora`.

### Task 8: Tela da viagem e documentação

**Files:**
- Create: `src/app/(app)/viagens/[id]/reservas-operadora.tsx`. É um componente cliente que recebe o retorno de `reservasDaViagem` e usa `Botao`, `Badge` e `useAcao` de `./acao`, como `integracoes-viagem.tsx`.
  - Seção `id="reservas-operadora"` com título "Reservas na operadora", nos textos da spec §6.4.
  - Janela "Vincular reserva da New Age":
    - lista das recentes, campo "Número da reserva" e botão "Buscar";
    - na prévia, um seletor por serviço com os itens e "Sem item";
    - botão "Vincular".
  - Estado de carregamento da lista, que pode levar segundos (R-I6).
  - Lista vazia: "Nenhuma reserva recente sem vínculo. Busque pelo número."
- Modify: `src/app/(app)/viagens/[id]/page.tsx`: carregar `reservasDaViagem(id)` no `Promise.all` de cada ramo e renderizar a seção nos **três** ramos (editor, vendida estratégica, vendida operacional). Se `!ligada && reservas.length === 0`, nada aparece.
- Modify: `README.md`, seção de Integrações:
  - linha da Infotera na tabela de variáveis;
  - o parágrafo da Expedia/Infotera corrigido (R-I10);
  - como cadastrar a URL do aviso: `…/api/infotera/aviso/newage/<segredo>?reserva=`.
- Modify: `docs/HANDOFF.md`: uma entrada da fatia com os rulings R-I1–R-I11 e o portão de homologação (spec §7).

- [ ] **Step 1: Verificar no navegador**
  - Subir o servidor falso local da Infotravel: um script no scratchpad que serve `/infotravel/api/v1/*` com a fixture.
  - Variáveis de loopback em `.env.local`; `npm run build && PORT=3000 npm start`.
  - Playwright headless, com capturas a 1440 e 390 px:
    - Diretor numa viagem em edição: vincular pela lista, associar e ver "Reservado".
    - Consultor dono numa vendida: vê a seção sem valores e consegue vincular.
    - Outro consultor: sem botão.
    - Operacional na vendida operacional: vê a seção.
  - Nenhuma rolagem horizontal da página a 390 px.
- [ ] **Step 2:** Gate completo: `npm run lint && npm run typecheck && npm test && npm run test:integracao && npm run build`. Depois `npm run seed:local`.
- [ ] **Step 3:** Commit `feat(infotera): seção de reservas na viagem e documentação`.

### Depois do plano (não executar sem credencial)

- **Homologação:** chegada a credencial, rodar "Testar conexão" e então o primeiro `GET /booking/{id}` real.
  - Recortar a resposta, sem dados pessoais, para substituir a fixture sintética.
  - Ajustar `normalizarReserva` se for preciso.
  - Confirmar o R-I5 com a resposta da Infotera.
  - Só então ligar `INFOTERA_NEWAGE_COMPARAR_VALORES` e ir para produção (push e deploy só com "sim" do Mateus).
- **Fase 2:** conta a pagar a partir do vínculo (D17) e o formato `BackofficeRS`, se a credencial exigir (R-I7).

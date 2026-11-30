# Ajustes 5 — Central de faturas e notas (complementos): Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A fila "Vendas para faturar" diz por que cada venda espera e leva até onde se resolve; o arquivo de faturas ganha busca, período, situação e paginação; a fatura pode ter nome ou documento corrigidos e ser reemitida no mesmo número, ou ser cancelada com motivo (o número nunca volta); a viagem e a lista de lançamentos levam à fatura; as notas ganham busca por número e viagem, "Todo o período" e o PDF a um clique.

**Architecture:** Regras puras novas em `src/domain/faturas.ts` (`retratoMudou`, nome do arquivo, filtro do arquivo, destino de cada bloqueio, mensagens). Uma migração gerada (cancelamento em `faturas` e índice único parcial por fatura ativa) e uma custom (nova versão da view `lancamentos_financeiros` que só junta a fatura ativa). Dois núcleos novos em `src/server/financeiro/faturas.ts` (`cancelarFaturaNa`, `corrigirDadosDaFaturaNa`) com as actions em `src/server/actions/faturas.ts`; todo leitor de "fatura da venda" passa a olhar só a ativa. O resto é tela.

**Tech Stack:** Next.js 16.4 (App Router), React 19.3, Tailwind v4, Drizzle + Supabase local, Zod, Vitest. Nenhuma dependência nova.

**Spec:** `docs/superpowers/specs/2026-11-29-ajustes-5-faturas-design.md`. Leia inteiro antes da sua tarefa; os § citados abaixo são dele. Contratos das etapas 2 e 3: `docs/superpowers/specs/2026-11-29-ajustes-2-acesso-financeiro-venda-design.md` §6.3 e §6.8 e `docs/superpowers/plans/2026-11-29-ajustes-3-viagem-primeiro.md` Task 10.

## Decisões (do controlador, para o Mateus conferir)

Os nomes abaixo foram lidos no código das etapas 2 e 3 (ainda fora da `main` quando este plano foi escrito). Onde o spec diverge, vale o código.

- **F1. `obterViagemVendida` fica em `src/server/queries/vendas.ts`**, não em `queries/viagens.ts`. Ela já faz `leftJoin(faturas)` e devolve `venda.faturaEmitida: boolean`. O `leftJoin` passa a filtrar a fatura ativa, porque com uma cancelada e uma ativa a viagem viria em duas linhas (leitor que a §6.2 não lista). Ganha `venda.fatura: { id: string; numero: number } | null`, e `faturaEmitida` continua, igual a `fatura !== null`.
- **F2. Linhas do spec que mudaram com a etapa 2:** a linha "Aceite em … · Fatura em nome de …" está em `viagem-vendida.tsx` (~740), e o selo "Conferida por …" com "Desfazer conferência" fica em `Conferencia` (~301-307). A view vigente é a da etapa 2, `*_view_venda_a_completar.sql` (`LEFT JOIN faturas fa ON fa.venda_id = ve.id` na linha 27), e não a 0054.
- **F3. Validação da correção.** `completarVendaSchema` é só um apelido de `dadosDaConferenciaSchema(aceiteEm)`, com nome e documento escritos dentro dele. Os dois campos saem para `faturaNomeSchema` e `faturaDocumentoSchema`, exportados de `src/domain/venda-entrada.ts` e usados pelo schema da conferência e por `dadosDaFaturaSchema = z.strictObject({ faturaNome, faturaDocumento }, chaveDesconhecida)`.
- **F4. `situacao=emitidas` (padrão) são todas as ativas, inclusive as desatualizadas.** `desatualizadas` é um subconjunto delas.
- **F5. `?id=` sem `aba` abre o Arquivo.** O detalhe abre mesmo quando a fatura não está na página filtrada.
- **F6. Busca do arquivo:** só dígitos, de 1 a 6, vira `numero = n`. Com mais dígitos, a busca é feita como texto, sem estourar o `integer`. `%` e `_` são escapados como nas notas (`escaparLike`).
- **F7. Onde resolver cada bloqueio** fica num `Record<MotivoBloqueioFatura, …>` do domínio (`ONDE_RESOLVER_BLOQUEIO`). Assim, quando a etapa 4 acrescentar `negociacao_a_conferir`, o compilador cobra o link.
- **F8. `retratoMudou` com nome ou documento nulos na venda dá `true`, por defesa.** Isso só acontece com fatura cancelada, e cancelada é sempre `desatualizada: false`.
- **F9. Ordem das recusas.** `reemitirFaturaNa`: não encontrada → cancelada → regra da etapa 2 → já atualizada. `corrigirDadosDaFaturaNa`: não encontrada → a completar → "Nada mudou". "Nada mudou" compara o nome sem espaços nas pontas e o documento só com os dígitos.
- **F10. Mensagem de `desfazerConferencia` com fatura ativa:** `Fatura <n> emitida: a conferência não pode ser desfeita. Para corrigir nome ou documento, use Corrigir dados da fatura`. É o texto previsto no spec da etapa 2, §6.3. Ela continua usando `naViagemVendidaNa` (recusa a conciliada), como hoje.
- **F11. Notas, "Todo o período" na URL é `?periodo=todo`.** `de` e `ate` ficam opcionais no schema. `?destinatario=` vira `busca` quando não há `busca`.
- **F12. PDF da nota na lista:** helper novo `ultimosAnexosDe(donos)` em `src/server/queries/anexos.ts`, que pega o mais recente não excluído por `enviado_em`. O clique chama `linkDoAnexo(id)` e abre a URL numa aba nova.
- **F13. Nome do PDF:** o `prefixo` de `nomeArquivo` (`src/domain/roteiro.ts`) aceita também `` `FATURA_${number}` ``, e `nomeArquivoFatura` mora no domínio de faturas.
- **F14. O contador "N desatualizadas" tem query própria** (`contarFaturasDesatualizadas`). `listarFaturas` devolve só `{ linhas, totalLinhas }`, como no spec.
- **F15. Seed.** `emitirFaturas` (`scripts/seed-financeiro.ts:123`) passa a contar só a fatura ativa. Um passo novo emite, cancela e refatura uma venda sem bloqueio (nunca a Ribeiro, que a etapa 3 deixa sem passaporte), e não repete se já houver fatura cancelada.

## Global Constraints

- Leia o guia relevante em `node_modules/next/dist/docs/` antes de escrever código Next (AGENTS.md).
- `comPerfil([...PERFIS_FINANCEIRO], …)` é a primeira chamada de toda Server Action nova; `exigirPerfil(...PERFIS_FINANCEIRO)` em toda query nova. Consultor e operacional recebem `{ ok: false, erro: "Sem permissão" }` nas actions e `ErroAcesso` nas queries.
- Auditoria na mesma transação; erros de banco logados só com o código (`erroDeBanco`); "hoje" por `hojeEmCuiaba()`; datas ISO; dinheiro em centavos `bigint` (no retrato, texto).
- Travas: `travarViagem` → fatura `for update` → (pessoas `for share`, etapa 3) → contador, a ordem de hoje. Cancelar e corrigir usam `travarViagem`, **não** `naViagemVendidaNa` (viagem conciliada também cancela e corrige, C5).
- Nada apagado: fatura cancelada fica no arquivo; `faturas_numero_unico` não muda; o contador não muda; sem desfazer cancelamento.
- **Esta etapa não acrescenta regra de bloqueio** (C1): lê `motivosDasVendas` e os mapas únicos `ROTULO_BLOQUEIO_FATURA`/`mensagemDoBloqueio`; nenhum texto novo para um motivo.
- **Migrações:** numeração = o próximo número livre na `main` **na hora de executar** (as etapas 2 e 3 já criaram as suas; não escreva número fixo). Primeiro a gerada (`npm run db:generate`), depois a custom da view (`npx drizzle-kit generate --custom --name view_fatura_ativa`), que **copia inteira a última migração de view da `main`** e muda só o `LEFT JOIN faturas`. HANDOFF §2: o `drizzle-kit migrate` pula entradas do journal mais antigas que a última aplicada. Se a `main` ganhar migração enquanto esta branch existe, apague as suas (SQL, snapshot e entrada do journal), faça o merge e gere de novo. Validar do zero (`db reset` + `db:migrate`).
- Toda versão futura da view mantém `fa.cancelada_em IS NULL` (contrato com a etapa 4); o teste "não duplica" (Task 2) é a guarda.
- Marca: azul `verde` dominante, `terracota` só destaque, alerta e cancelada em `ouro` (nunca vermelho), sem emoji. Reaproveite `src/components/ui.tsx`, `kit.tsx` e `useAcao` (`viagens/[id]/acao`).
- **Banco compartilhado:** testes de integração, `db:migrate` e seeds só assim:
  `until mkdir /tmp/eclak-db.lock 2>/dev/null; do sleep 30; done; npx supabase db reset && npm run db:migrate && npm run test:integracao -- <arquivos>; rmdir /tmp/eclak-db.lock`
  (falhou no meio: `rmdir /tmp/eclak-db.lock` antes de tentar de novo). Nunca suba nem pare o Supabase. Servidor local só na porta 3001 (`npm run dev -- -p 3001`), com `ANTHROPIC_API_KEY=` vazia; pare só o seu, pelo PID.
- Fixtures: `vendida()` de `tests/helpers/venda.ts` (venda conferida, "Marcos Souza", documento `52998224725`, titular com CPF e passaportes) e `vendida({ aCompletar: true })`; operacional por `criarUsuarioTeste("operacional")`.
- Commits em português, terminando com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Sem push, PR ou merge.

## Review Focus

1. **Viagem com uma fatura cancelada e outra ativa:** a ficha da viagem (`obterViagemVendida`) vem numa linha só e mostra a ativa. Teste na Task 6.
2. **Cancelar ao mesmo tempo que reemitir ou emitir na mesma venda:** termina num estado coerente, sem versão depois do cancelamento e sem duas ativas. Teste na Task 3.
3. **Fatura emitida às 23:30 de Cuiabá no último dia do período:** entra com `ate` nesse dia e sai com `de` no dia seguinte. Teste na Task 5.
4. **Nome da fatura de uma palavra só ou de empresa, e destino com barra:** o nome do PDF continua válido (`FATURA_1405_TURISMO_ROMA-FLORENCA_…`). Teste na Task 1.
5. **Busca com `%` ou `_` e período com `de > ate`:** o `%` não lista tudo, e as duas datas são ignoradas. Testes nas Tasks 1 e 5.

---

### Task 0: Base (etapas 2 e 3 na `main`)

**Files:** nenhum (só conferência).

- [ ] **Step 1:** Crie a branch `claude/ajustes-5-faturas` a partir da `main` **depois** do merge das etapas 2 e 3, incluindo a Task 10 da etapa 3. `git log --oneline main | head` tem que mostrar os dois merges.
- [ ] **Step 2: Confira os contratos** com `git grep -n "<nome>" -- src tests drizzle`. **Pare e avise o Mateus se algum item faltar ou tiver outra assinatura.** Nesse caso, não reimplemente.
  - [ ] `src/domain/faturas.ts`: `type MotivoBloqueioFatura` contém `"venda_a_completar" | "dados_para_faturar"`. `type BloqueioFatura = { motivo: MotivoBloqueioFatura; detalhe: string | null }`. Os mapas `ROTULO_BLOQUEIO_FATURA` e `MSG_BLOQUEIO_FATURA` são `Record<MotivoBloqueioFatura, string>`, com `dados_para_faturar: "Faltam dados para faturar"`. Também `mensagemDoBloqueio(b)`, `motivosParaNaoFaturar(s)`, `parcelasMudaram(retrato, atuais)`, `MSG_JA_ATUALIZADA` e `msgJaTemFatura(numero)`.
  - [ ] `src/domain/clientes.ts`: `type FaltasParaFaturar = { cpfTitular: boolean; semPassaporte: string[] }` e `textoDasFaltas(f)`, por exemplo "Falta o passaporte de 2 passageiros".
  - [ ] `src/server/financeiro/faturas.ts`: `motivosDasVendas(leitor, vendaIds): Promise<Map<string, BloqueioFatura[]>>` chama `faltasDasViagens(...)` (etapa 3). Também `parcelasAtuais(leitor, vendaIds): Promise<Map<string, ParcelaRetrato[]>>`, `emitirFaturaNa(tx, usuarioId, vendaId): Promise<Emitida | Falha>` e `reemitirFaturaNa(tx, usuarioId, faturaId): Promise<Reemitida | Falha>`. As duas chamam `recusaDaRegra` depois de `travarViagem`. Exporta ainda `VENDA_NAO_ENCONTRADA` e `FATURA_NAO_ENCONTRADA`.
  - [ ] `src/server/queries/faturas.ts`: `VendaParaFaturar` tem `clienteId: string`, `faturaNome: string | null` e `bloqueios: BloqueioFatura[]`.
  - [ ] `src/domain/venda-entrada.ts`: `dadosDaConferenciaSchema(aceiteEm)` tem os campos `faturaNome` (`obrigatorio(MSG_FATURA_NOME, 200)`) e `faturaDocumento` (só dígitos, `documentoValido`). Também `completarVendaSchema = dadosDaConferenciaSchema`, `chaveDesconhecida` e `MSG_DADOS_INVALIDOS`.
  - [ ] `src/server/actions/vendas.ts`: `completarVenda(vendaId, dados)` e `desfazerConferencia(vendaId)`. A segunda recusa com `` `Fatura ${n} emitida: a conferência não pode ser desfeita` `` ao achar qualquer linha de `faturas` da venda.
  - [ ] `src/server/queries/vendas.ts`: `obterViagemVendida(viagemId)` com `exigirPerfil(...PERFIS_FINANCEIRO)`, `leftJoin(faturas, eq(faturas.vendaId, vendas.id))` e `venda.faturaEmitida: boolean`.
  - [ ] `src/server/db/schema/vendas.ts`: `faturaNome` e `faturaDocumento` anuláveis, e `conferidaEm`/`conferidaPor`. Em `schema/financeiro.ts`: `lancamentosFinanceiros.vendaACompletar`, com o comentário apontando para a migração de view vigente.
  - [ ] `drizzle/`: a última migração de view (hoje `*_view_venda_a_completar.sql`) tem `cliente_grupo`, `venda_a_completar` e `LEFT JOIN faturas fa ON fa.venda_id = ve.id`. `tests/integracao/financeiro-schema.test.ts` espera 31 colunas.
  - [ ] `tests/helpers/venda.ts`: `vendida({ aCompletar? })` devolve `vendaId`, `viagemId`, `u`, `d`, `fin` e `parcelas`, com o cliente gravado com CPF e passaportes (`cpfDeTeste`).
- [ ] **Step 3:** Base verde: `npm run lint && npm run typecheck && npm test`. Com a trava: `tests/integracao/faturas.test.ts tests/integracao/conferencia-venda.test.ts` → PASS.

### Task 1: Domínio das faturas

**Files:** Modify `src/domain/faturas.ts`, `src/domain/roteiro.ts` (tipo do `prefixo`), `src/domain/venda-entrada.ts` · Test `tests/domain/faturas.test.ts`, `tests/domain/venda-entrada.test.ts`

**Interfaces — Produces:**
```ts
// faturas.ts
export type RetratoComparavel = { nome: string; documento: string; total: string; parcelas: readonly ParcelaRetrato[] };
export type VendaAtual = { nome: string | null; documento: string | null; total: string; parcelas: readonly ParcelaRetrato[] };
export function retratoMudou(retrato: RetratoComparavel, atual: VendaAtual): boolean; // parcelasMudaram || nome !== || documento !== || total !==; nulo = true (F8)
export const MSG_FATURA_DESATUALIZADA = "Fatura desatualizada: os dados da venda mudaram depois da última emissão.";
export const MSG_FATURA_JA_CANCELADA = "Fatura já cancelada";
export const MSG_FATURA_CANCELADA_REEMITIR = "Fatura cancelada não pode ser reemitida";
export const MSG_MOTIVO_CANCELAMENTO = "Escreva o motivo do cancelamento (de 5 a 500 caracteres)";
export const motivoCancelamentoFaturaSchema: z.ZodType<string>; // trim, 5..500, MSG_MOTIVO_CANCELAMENTO
export const MSG_CORRIGIR_A_COMPLETAR = "Venda a completar: corrija na conferência";
export const MSG_NADA_MUDOU = "Nada mudou";
export const msgConferenciaComFatura = (numero: number) =>
  `Fatura ${numero} emitida: a conferência não pode ser desfeita. Para corrigir nome ou documento, use Corrigir dados da fatura`;
export const ONDE_RESOLVER_BLOQUEIO: Record<MotivoBloqueioFatura, (v: { viagemId: string; clienteId: string }) => { href: string; rotulo: string }>;
// venda_a_completar → { href: `/viagens/${viagemId}`, rotulo: "Abrir a viagem" }; dados_para_faturar → { href: `/clientes/${clienteId}`, rotulo: "Abrir o cadastro do cliente" }
export const SITUACOES_FATURA = ["emitidas", "desatualizadas", "canceladas", "todas"] as const;
export type SituacaoFiltroFatura = (typeof SITUACOES_FATURA)[number];
export const FATURAS_POR_PAGINA = 50;
export const filtroFaturasSchema: z.ZodType<FiltroFaturas>; // busca ≤100 (trim), de?, ate? (data real), situacao, pagina ≥1
export type FiltroFaturas = { busca?: string; de?: string; ate?: string; situacao: SituacaoFiltroFatura; pagina: number };
export function filtroFaturasDaUrl(params: Record<string, string | string[] | undefined>): FiltroFaturas; // padrão { situacao: "emitidas", pagina: 1 }, sem período; de > ate descarta os dois
export function buscaPorNumero(busca: string): number | null; // /^\d{1,6}$/ → Number; senão null (F6)
export function nomeArquivoFatura(f: { numero: number; nome: string; destino: string; inicio: string; fim: string; versao: number }): string;
// venda-entrada.ts
export const faturaNomeSchema; export const faturaDocumentoSchema; // extraídos, mesmas mensagens
export const dadosDaFaturaSchema; export type DadosDaFaturaEntrada = z.input<typeof dadosDaFaturaSchema>;
```

- [ ] **Step 1: Testes que falham.**
  - `retratoMudou`: mesmos dados → `false`; uma parcela com outro valor → `true`; nome `"Marcos Souza"` → `"Marcos A. Souza"` → `true`; documento `52998224725` → `11144477735` → `true`; total `"1500000"` → `"1500100"` → `true`; nome nulo → `true`. Com o mesmo `nome/documento/total/parcelas` e só outra `forma` no objeto (`{ ...r, forma: "Pix" }`) → `false`.
  - `filtroFaturasDaUrl({})` → `{ situacao: "emitidas", pagina: 1 }`, sem `de`/`ate`/`busca`. `{ situacao: "xx", pagina: "0", de: "2027-13-01" }` → padrão. `{ de: "2027-05-01", ate: "2027-04-01" }` → sem os dois. `{ busca: ["1405", "x"] }` → `busca: "1405"`. Busca com 101 caracteres → sem busca.
  - `buscaPorNumero("1405")` → `1405`; `("ECL-0001")` → `null`; `("12345678901")` → `null`; `(" 14 05")` → `null`.
  - `nomeArquivoFatura({ numero: 1405, nome: "Lúcia Simões", destino: "Itália", inicio: "2027-08-14", fim: "2027-09-01", versao: 1 })` → `"FATURA_1405_SIMOES_ITALIA_20270814-20270901"`. Com `versao: 2` → `"…_20270901_V2"`. Com `nome: "Turismo"`, `destino: "Roma/Florença"` → `"FATURA_1405_TURISMO_ROMA-FLORENCA_20270814-20270901"`.
  - `ONDE_RESOLVER_BLOQUEIO.dados_para_faturar({ viagemId: "v", clienteId: "c" })` → `{ href: "/clientes/c", rotulo: "Abrir o cadastro do cliente" }`.
  - `motivoCancelamentoFaturaSchema`: `"    "` e `"abc"` falham com `MSG_MOTIVO_CANCELAMENTO`; `"Emitida por engano"` passa.
  - `dadosDaFaturaSchema`: `{ faturaNome: " Ana ", faturaDocumento: "529.982.247-25" }` → `{ faturaNome: "Ana", faturaDocumento: "52998224725" }`; documento inválido → `MSG_DOCUMENTO`; chave extra → `MSG_DADOS_INVALIDOS`. Os testes de `completarVendaSchema` continuam verdes.
- [ ] **Step 2:** `npx vitest run tests/domain/faturas.test.ts tests/domain/venda-entrada.test.ts tests/domain/roteiro.test.ts` → FAIL.
- [ ] **Step 3:** Implemente. `nomeArquivoFatura` chama `nomeArquivo(\`FATURA_${numero}\`, nome, destino, inicio, fim)` e acrescenta `_V<n>` quando `versao > 1`. `parcelasMudaram` continua exportada (é usada por `retratoMudou`).
- [ ] **Step 4:** Mesmos testes → PASS; `npm run typecheck`.
- [ ] **Step 5:** Commit `feat(ajustes-5): domínio do arquivo, da correção e do cancelamento de fatura`.

### Task 2: Migrações (cancelamento, único por fatura ativa, view)

**Files:** Modify `src/server/db/schema/financeiro.ts` (`faturas` e o comentário da view) · Create `drizzle/<próximo>_*.sql` (gerada), `drizzle/<próximo+1>_view_fatura_ativa.sql` (custom), snapshots/journal · Test `tests/integracao/faturas.test.ts` (describe novo `"cancelamento: banco"`), `tests/integracao/financeiro-schema.test.ts`

**Interfaces — Produces:** `faturas.canceladaEm: timestamptz | null`, `faturas.canceladaPor: uuid | null → usuarios (restrict)`, `faturas.motivoCancelamento: text | null`; CHECK `faturas_cancelamento` (os três nulos ou os três preenchidos); CHECK `faturas_motivo_cancelamento` (`motivo_cancelamento is null or char_length(motivo_cancelamento) between 5 and 500`); `uniqueIndex("faturas_venda_ativa_unico").on(vendaId).where(cancelada_em is null)` no lugar de `unique("faturas_venda_unico")`; `index("faturas_emitida_em_idx").on(emitidaEm)`; `faturas_numero_unico` sem mudança. View: `LEFT JOIN faturas fa ON fa.venda_id = ve.id AND fa.cancelada_em IS NULL`.

- [ ] **Step 1: Testes que falham** (`vendida()`, `emitirFatura` → 1405):
  - `update faturas set cancelada_em = now()` (sem os outros dois) → erro `23514`. `motivo_cancelamento = 'abc'` com os três preenchidos → `23514`.
  - Com a 1405 marcada como cancelada direto no banco, `insert` de outra fatura da mesma venda com número 1406 → ok. Uma terceira, ativa (1407) → `23505`. Uma nova com `numero = 1405` → `23505`.
  - **Não duplica:** antes de cancelar, guarde `listarLancamentos(filtro da viagem)` (contagem e soma de `valorPrevisto`), `obterFluxoDeCaixa(…)` (totais), `relatorioContas("receber", intervalo)` (total) e `lerCandidatas(conta, de, ate, [])` (contagem). Depois marque a 1405 cancelada e insira a 1406 ativa direto no banco. Os quatro números ficam iguais, e `select count(*) from lancamentos_financeiros where origem = 'parcela' and venda_id = <venda>` = número de parcelas. A `fatura_numero` dessas linhas passa a `1406`.
  - `financeiro-schema.test.ts`: continua com 31 colunas.
- [ ] **Step 2:** Com a trava, `-- tests/integracao/faturas.test.ts tests/integracao/financeiro-schema.test.ts` → FAIL.
- [ ] **Step 3:** Mude o schema e rode `npm run db:generate`. Confira que o SQL gerado tem `DROP CONSTRAINT "faturas_venda_unico"`, `CREATE UNIQUE INDEX … WHERE "faturas"."cancelada_em" IS NULL`, os dois CHECKs e o índice de `emitida_em`. Depois rode `npx drizzle-kit generate --custom --name view_fatura_ativa`, cole a última migração de view da `main` inteira e mude só o `LEFT JOIN faturas`, com um comentário no topo do arquivo. Atualize o comentário de `lancamentosFinanceiros` para o novo arquivo.
- [ ] **Step 4:** Com a trava, `db reset` + `db:migrate` do zero e os mesmos testes → PASS. Rode também `tests/integracao/lancamentos-lista.test.ts tests/integracao/caixa.test.ts tests/integracao/conciliacao.test.ts tests/integracao/paineis.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-5): cancelamento de fatura no banco e view só com a fatura ativa`.

### Task 3: Cancelar fatura (núcleo e action) e os leitores da fatura ativa

**Files:** Modify `src/server/financeiro/faturas.ts`, `src/server/actions/faturas.ts`, `src/server/actions/vendas.ts:284-287`, testes da etapa 2 que conferem a mensagem antiga de `desfazerConferencia` · Test `tests/integracao/faturas.test.ts` (describe `"cancelarFatura"`), `tests/integracao/conferencia-venda.test.ts`

**Interfaces — Produces:**
```ts
export type Cancelada = { ok: true; numero: number; viagemId: string };
export async function cancelarFaturaNa(tx: Transacao, usuarioId: string, faturaId: string, motivo: string): Promise<Cancelada | Falha>;
// actions/faturas.ts
export async function cancelarFatura(faturaId: string, motivo: string): Promise<{ ok: true; numero: number } | Falha>;
```
Núcleo: acha a viagem pela fatura → `travarViagem` → fatura `for update` → `MSG_FATURA_JA_CANCELADA` → grava os três campos → `registrarAuditoria({ tabela: "faturas", acao: "alterar", antes: { canceladaEm: null }, depois: { canceladaEm, canceladaPor, motivoCancelamento } })`. A action valida `motivoCancelamentoFaturaSchema` antes da transação (`falha(msg, "motivo")`) e devolve `FATURA_NAO_ENCONTRADA` para id que não é uuid. `emitirFaturaNa`: o `existente` filtra `isNull(faturas.canceladaEm)`. `reemitirFaturaNa`: recusa `MSG_FATURA_CANCELADA_REEMITIR` logo depois do `for update` (F9). `desfazerConferencia`: procura só a fatura ativa e recusa com `msgConferenciaComFatura(numero)` (F10).

- [ ] **Step 1: Testes que falham.**
  - `cancelarFatura(f.id, "Emitida por engano")` como fin → `{ ok: true, numero: 1405 }`. A linha fica com `canceladaPor = fin.id`, `canceladaEm` não nulo e o motivo. A auditoria tem `acao: "alterar"`, com `antes: { canceladaEm: null }` e o `depois` com os três campos. Parcelas e baixas iguais às de antes.
  - Cancelar de novo → `{ ok: false, erro: "Fatura já cancelada" }`. Motivo `""` ou `"abc"` → `MSG_MOTIVO_CANCELAMENTO`, e nada muda. Consultor e operacional → `SEM_PERMISSAO`. Viagem conciliada (`update viagens set conciliada_em = now()`) → cancela.
  - Depois de cancelar: `reemitirFatura(f.id)` → `MSG_FATURA_CANCELADA_REEMITIR`, mesmo com parcela cancelada antes. `emitirFatura(vendaId)` → `{ ok: true, numero: 1406 }` e contador 1407. Nenhuma fatura de número 1405 é ativa, e `select count(*) … where venda_id = v and cancelada_em is null` = 1.
  - Corrida: `Promise.all([cancelarFatura(f.id, "Emitida por engano"), reemitirFatura(f.id)])` com a fatura desatualizada. A fatura termina cancelada. Ou a reemissão gravou a versão 2 antes do cancelamento, ou foi recusada com `MSG_FATURA_CANCELADA_REEMITIR`; nenhuma versão tem `emitida_em` depois de `cancelada_em`. Com `Promise.all([cancelarFatura, emitirFatura(vendaId)])`, nunca há duas ativas.
  - Guardas da etapa 2 repetidas aqui: venda a completar → `emitirFatura` recusa com a mensagem e o contador não avança. Passageiro sem passaporte (`update pessoas set passaporte = null` num acompanhante) → `emitirFatura` e `reemitirFatura` recusam com `"Faltam dados para faturar"` e o detalhe `"Falta o passaporte de 1 passageiro"` (a mensagem exata é `mensagemDoBloqueio` da etapa 3). O contador não avança.
  - `conferencia-venda.test.ts`: com fatura ativa, `desfazerConferencia` → `{ ok: false, erro: msgConferenciaComFatura(1405) }`. Com a 1405 cancelada e sem outra ativa → `{ ok: true }`.
- [ ] **Step 2:** Com a trava, os dois arquivos → FAIL.
- [ ] **Step 3:** Implemente. `revalidar(viagemId)` na action, como as outras.
- [ ] **Step 4:** Os dois arquivos e `tests/integracao/inventario-acesso.test.ts` → PASS. Acrescente `cancelarFatura` ao inventário de acesso da etapa 2, se ele lista as actions.
- [ ] **Step 5:** Commit `feat(ajustes-5): cancelar fatura com motivo; a venda volta à fila`.

### Task 4: Corrigir nome ou documento (M4) e `retratoMudou` na reemissão

**Files:** Modify `src/server/financeiro/faturas.ts`, `src/server/actions/faturas.ts` · Test `tests/integracao/faturas.test.ts` (describe `"corrigirDadosDaFatura"`)

**Interfaces — Consumes:** `dadosDaFaturaSchema`, `retratoMudou`, `MSG_CORRIGIR_A_COMPLETAR`, `MSG_NADA_MUDOU` (Task 1). **Produces:**
```ts
export async function situacaoAtualDasVendas(leitor: Leitor, vendaIds: string[]): Promise<Map<string, VendaAtual>>; // vendas.fatura_nome, fatura_documento, total::text + parcelasAtuais
export type Corrigida = { ok: true; viagemId: string; faturaId: string | null }; // faturaId = a ativa, se houver
export async function corrigirDadosDaFaturaNa(tx: Transacao, usuarioId: string, vendaId: string, dados: { faturaNome: string; faturaDocumento: string }): Promise<Corrigida | Falha>;
// actions/faturas.ts
export async function corrigirDadosDaFatura(vendaId: string, dados: DadosDaFaturaEntrada): Promise<{ ok: true; faturaId: string | null } | Falha>;
```
Núcleo: viagem da venda → `travarViagem` → venda `for update` → `VENDA_NAO_ENCONTRADA` / `conferidaEm` nulo → `MSG_CORRIGIR_A_COMPLETAR` / iguais → `MSG_NADA_MUDOU` → `update vendas` + `auditarAlteracao(tx, usuarioId, "vendas", venda, { faturaNome, faturaDocumento })`. Não emite nem reemite. A action valida com `dadosDaFaturaSchema` (erros por campo, no padrão de `completarVenda`). `reemitirFaturaNa` troca `parcelasMudaram(…)` por `retratoMudou(ultima.dados, dados)`.

- [ ] **Step 1: Testes que falham** (`vendida()`, 1405 emitida):
  - `corrigirDadosDaFatura(vendaId, { faturaNome: "Marcos A. Souza", faturaDocumento: "111.444.777-35" })` → `{ ok: true, faturaId: f.id }`. A venda fica com `"Marcos A. Souza"`/`"11144477735"`, a auditoria `vendas` `alterar` tem os dois campos no `depois`, e `obterFatura(f.id).desatualizada` → `true`.
  - `reemitirFatura(f.id)` → `{ ok: true, numero: 1405, versao: 2 }`. A versão 2 tem `dados.nome === "Marcos A. Souza"`; a versão 1 continua `"Marcos Souza"`; o contador não muda.
  - `" Marcos A. Souza "` com `"11144477735"` de novo → `MSG_NADA_MUDOU`. `vendida({ aCompletar: true })` → `MSG_CORRIGIR_A_COMPLETAR`. Viagem conciliada → corrige. Consultor e operacional → `SEM_PERMISSAO`. Venda sem fatura (conferida, não faturada) → `{ ok: true, faturaId: null }`. Documento inválido → `campos.faturaDocumento === MSG_DOCUMENTO`.
  - Só o total mudou (`update vendas set total = total + 100` direto) → desatualizada, e a reemissão gera versão.
- [ ] **Step 2:** Com a trava → FAIL.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Com a trava, `tests/integracao/faturas.test.ts` inteiro → PASS. Os testes antigos de reemissão continuam iguais.
- [ ] **Step 5:** Commit `feat(ajustes-5): corrigir nome ou documento da fatura e reemitir no mesmo número`.

### Task 5: Queries da fila e do arquivo

**Files:** Modify `src/server/queries/faturas.ts`, chamadas de `listarFaturas()` em `tests/integracao/faturas.test.ts` (passam a `.linhas`) · Test `tests/integracao/faturas.test.ts` (describes `"fila"` e `"arquivo"`)

**Interfaces — Consumes:** `FiltroFaturas`, `filtroFaturasSchema`, `buscaPorNumero`, `retratoMudou`, `FATURAS_POR_PAGINA` (Task 1); `situacaoAtualDasVendas` (Task 4). **Produces:**
```ts
VendaParaFaturar.ultimaCancelada: { numero: number; canceladaEm: Date } | null;
vendasParaFaturar(): Promise<VendaParaFaturar[]>; // sem fatura ativa; prontas (bloqueios = []) primeiro, depois bloqueadas; cada grupo por aceiteEm, criadoEm
FaturaLista += { canceladaEm: Date | null; canceladaPor: string | null; motivoCancelamento: string | null }; // desatualizada=false se cancelada
listarFaturas(filtro?: FiltroFaturas): Promise<{ linhas: FaturaLista[]; totalLinhas: number }>; // padrão filtroFaturasDaUrl({}); ordem numero desc
contarFaturasDesatualizadas(): Promise<number>; // todas as ativas
FaturaDetalhe += { canceladaEm: Date | null; canceladaPor: string | null; motivoCancelamento: string | null; vendaId: string };
```
Busca: com `buscaPorNumero` → `numero = n`. Sem ele, `OR` de três trechos: o código montado como na view (`'ECL-' || lpad(cl.codigo::text, greatest(4, length(cl.codigo::text)), '0') || '-' || lpad(vi.seq::text, greatest(2, length(vi.seq::text)), '0') ilike`), `extensions.unaccent(clientes.grupo) ilike extensions.unaccent(…)` e o mesmo com `dados->>'nome'` da última versão; `escaparLike` nos três. Período: `(faturas.emitida_em at time zone 'America/Cuiaba')::date` entre `de` e `ate`, pontas incluídas. Situação: `emitidas` = ativas; `canceladas`; `todas`; `desatualizadas` lê a última versão de todas as ativas que passam nos outros filtros, calcula `retratoMudou` em TS e pagina em memória.

- [ ] **Step 1: Testes que falham.**
  - Fila com três vendas: uma pronta com aceite mais novo, uma a completar com aceite mais antigo e uma com passageiro sem passaporte. A ordem é `[pronta, a completar, sem passaporte]` (bloqueadas pelo aceite). O `bloqueios` da terceira é `[{ motivo: "dados_para_faturar", detalhe: "Falta o passaporte de 1 passageiro" }]`. Depois de emitir e cancelar a 1405 da pronta, ela volta com `ultimaCancelada: { numero: 1405, canceladaEm }`. Emitida a 1406, sai da fila.
  - Arquivo com as faturas 1405 a 1407 (clientes "Família Conceição", "Souza" etc., viagens conhecidas):
    - `busca: "1406"` → só a 1406.
    - Busca pelo código `"ECL-0002"` e pelo trecho `"0002-01"` → a da viagem.
    - `"conceicao"` → a de "Família Conceição".
    - Trecho do nome do retrato depois de corrigido e reemitido (`"Marcos A."`) → acha. `"%"` → `[]`.
  - Período: com `emitida_em = '2027-03-31 23:30:00-04'` (update direto), `{ de: "2027-03-31", ate: "2027-03-31" }` → inclui, e `{ de: "2027-04-01" }` → exclui. `{ de: "2027-04-01", ate: "2027-03-01" }` vem de `filtroFaturasDaUrl` sem as datas, e a lista sai inteira.
  - Situação: com uma cancelada e uma desatualizada, `emitidas` → as 2 ativas, `desatualizadas` → 1, `canceladas` → 1 (com `canceladaPor` = nome do fin e o motivo), `todas` → 3. `contarFaturasDesatualizadas()` → 1. A cancelada tem `desatualizada: false`.
  - Paginação: 51 faturas (insert direto de faturas e versões com dados mínimos) → página 1 com 50 linhas e `totalLinhas: 51`; página 2 com 1 linha (o menor número).
  - `obterFatura` da cancelada → os três campos preenchidos.
  - Consultor e operacional → `ErroAcesso` em `contarFaturasDesatualizadas`.
- [ ] **Step 2:** Com a trava → FAIL.
- [ ] **Step 3:** Implemente. O `leftJoin(faturas)` da fila ganha `isNull(faturas.canceladaEm)`; `ultimaCancelada` vem de uma subconsulta (`max(numero)` das canceladas da venda). `obterFatura` e `listarFaturas` calculam `desatualizada` com `retratoMudou` sobre `situacaoAtualDasVendas`.
- [ ] **Step 4:** Mesmo arquivo → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-5): fila com prontas primeiro e arquivo com busca, período, situação e páginas`.

### Task 6: Fatura ativa na viagem vendida e na lista de lançamentos (dados)

**Files:** Modify `src/server/queries/vendas.ts:768-900` (`obterViagemVendida`) · Test `tests/integracao/faturas.test.ts` (describe `"links para a fatura"`)

**Interfaces — Produces:** `ViagemVendida.venda.fatura: { id: string; numero: number } | null` (só a ativa); `venda.faturaEmitida = venda.fatura !== null` (F1). O `leftJoin(faturas, and(eq(faturas.vendaId, vendas.id), isNull(faturas.canceladaEm)))`.

- [ ] **Step 1: Testes que falham.**
  - Sem fatura → `venda.fatura === null`. Emitida a 1405 → `{ id: f1.id, numero: 1405 }`. Cancelada a 1405 → `null` e `faturaEmitida: false`. Emitida a 1406 → `{ id: f2.id, numero: 1406 }`, com a viagem numa linha só (o resumo e as parcelas iguais aos de antes do cancelamento).
  - `listarLancamentos` da viagem: as parcelas têm `faturaNumero: 1406` e nenhuma tem 1405. A busca `"1405"` não traz as parcelas, e `"1406"` traz.
- [ ] **Step 2:** Com a trava → FAIL.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Mesmo arquivo + `tests/integracao/financeiro-viagem.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-5): viagem vendida conhece a fatura ativa`.

### Task 7: Tela — abas e fila "Para faturar"

**Files:** Modify `src/app/(app)/financeiro/faturas/page.tsx` · Create `src/app/(app)/financeiro/faturas/fila.tsx`

**Interfaces — Consumes:** `vendasParaFaturar` (Task 5), `ROTULO_BLOQUEIO_FATURA`, `ONDE_RESOLVER_BLOQUEIO` (Task 1).

- [ ] **Step 1:** A página lê `aba` (`fila` | `arquivo`). O padrão é `fila`, ou `arquivo` quando há `id` (F5). O topo mantém "Próxima fatura" e ganha duas abas-link: "Para faturar (N)" e "Arquivo". Valor desconhecido cai no padrão.
- [ ] **Step 2:** `fila.tsx` (servidor) desenha o cartão da §4.3:
  - cabeçalho "N prontas · M aguardando";
  - linha pronta igual à de hoje, com `BotaoEmitir`;
  - linha bloqueada sem botão, com um selo `ouro` por motivo (`ROTULO_BLOQUEIO_FATURA`), o detalhe embaixo em texto pequeno e o link `ONDE_RESOLVER_BLOQUEIO[motivo](v)`;
  - "a definir" em cinza quando o nome da fatura é nulo;
  - com `ultimaCancelada`, "Fatura <n> cancelada em <dd/mm/aaaa>" pequeno, abaixo da viagem.

  O selo simples da etapa 2 sai. O cartão segue a tabela de hoje (`Grade`), com `overflow-x-auto`, e a 390 px a página não rola na horizontal.
- [ ] **Step 3:** `npm run lint && npm run typecheck` → ok.
- [ ] **Step 4:** Na tela (porta 3001, seed com a trava, como fin): a fila mostra a pronta, a a completar e a da Ribeiro ("Faltam dados para faturar" → `/clientes/<id>`). A contagem do cabeçalho bate.
- [ ] **Step 5:** Commit `feat(ajustes-5): fila para faturar com o motivo de cada bloqueio`.

### Task 8: Tela — Arquivo (filtros, lista, detalhe, corrigir e cancelar)

**Files:** Modify `src/app/(app)/financeiro/faturas/page.tsx`, `src/app/(app)/financeiro/faturas/acoes.tsx` · Create `src/app/(app)/financeiro/faturas/filtros.tsx` ("use client")

**Interfaces — Consumes:** `filtroFaturasDaUrl`, `nomeArquivoFatura`, `MSG_FATURA_DESATUALIZADA` (Task 1); `listarFaturas`, `contarFaturasDesatualizadas`, `obterFatura` (Task 5); `cancelarFatura` (Task 3); `corrigirDadosDaFatura`, `reemitirFatura` (Task 4). **Produces (acoes.tsx):** `BotaoCancelarFatura({ faturaId, numero })` e `FormCorrigirDados({ vendaId, faturaId, nome, documento })`. `FormCorrigirDados` também é usado na Task 10.

- [ ] **Step 1: Filtros** no estilo da lista de notas: "Buscar" (placeholder "Número, cliente ou código da viagem"; envia no Enter ou ao sair do campo), "Período de/até", "Situação" (Emitidas, Desatualizadas, Canceladas, Todas) e "Limpar filtros". Cada mudança grava a URL com `aba=arquivo` e volta para a página 1. Acima da lista vai o link "N desatualizadas" para `situacao=desatualizadas` (some com 0).
- [ ] **Step 2: Lista e paginação:** é o mestre-detalhe de hoje, e os links guardam os filtros e trocam só o `id`. A cancelada mostra o selo "Cancelada" (`ouro`) e o número em cinza, sem riscar. Paginação "Anterior / Página X de Y / Próxima". Sem resultado: "Nenhuma fatura encontrada.".
- [ ] **Step 3: Detalhe da ativa:**
  - "Baixar PDF" (abre `/financeiro/faturas/<id>/imprimir`, no lugar do botão de hoje);
  - "Corrigir nome ou documento" (abre `FormCorrigirDados` com "Fatura em nome de" e "CPF ou CNPJ da fatura" e os botões "Salvar" e "Salvar e reemitir"; o segundo chama `corrigirDadosDaFatura` e, com `ok` e `faturaId`, `reemitirFatura`);
  - "Cancelar fatura" (secundário; abre "Motivo do cancelamento" e "Confirmar cancelamento", no molde de `notas-fiscais/notas.tsx:365-371`, com o texto de apoio exato da §6.5).

  O aviso de desatualizada usa `MSG_FATURA_DESATUALIZADA` com o "Reemitir" de hoje.
- [ ] **Step 4: Detalhe da cancelada:** faixa `ouro` "Cancelada em <dd/mm/aaaa> por <nome> · Motivo: <motivo>". Não mostra "Reemitir", "Corrigir" nem "Cancelar"; as versões e o "Baixar PDF" continuam.
- [ ] **Step 5:** `npm run lint && npm run typecheck`. Na tela (porta 3001, 1440 e 390 px):
  - buscar "ribeiro", um número e um código;
  - corrigir o nome, ver "Desatualizada" e usar "Salvar e reemitir" (versão 2, mesmo número);
  - cancelar com motivo (a venda volta à aba "Para faturar") e emitir de novo (próximo número);
  - recarregar mantém os filtros.

  Commit `feat(ajustes-5): arquivo de faturas com filtros, correção e cancelamento`.

### Task 9: Impressão — nome do arquivo e faixa de cancelada

**Files:** Modify `src/app/(app)/financeiro/faturas/[id]/imprimir/page.tsx`

**Interfaces — Consumes:** `nomeArquivoFatura`, `MSG_FATURA_DESATUALIZADA` (Task 1); `obterFatura` com os campos de cancelamento (Task 5).

- [ ] **Step 1:** `generateMetadata` no molde de `viagens/[id]/roteiro/imprimir/page.tsx:15-20`, com `cache` sobre `obterFatura(id, versao)`. O título é `nomeArquivoFatura({ numero, nome: dados.nome, destino: dados.destino, inicio: dados.inicio, fim: dados.fim, versao })`. Sem fatura → `{}`.
- [ ] **Step 2:** A cancelada tem faixa `ouro` "CANCELADA em <dd/mm/aaaa> · Motivo: <motivo>" no topo, visível também no papel (sem `print:hidden`, como o aviso de desatualizada). O aviso de desatualizada passa a usar `MSG_FATURA_DESATUALIZADA` e não aparece na cancelada.
- [ ] **Step 3:** `npm run lint && npm run typecheck`. Na tela: imprimir uma ativa, uma cancelada e a versão 2, e conferir no diálogo "Salvar como PDF" os nomes `FATURA_1405_…`, `…_V2` e a faixa da cancelada.
- [ ] **Step 4:** Commit `feat(ajustes-5): nome do PDF da fatura e marca de cancelada na impressão`.

### Task 10: Links para a fatura na viagem e na lista de lançamentos

**Files:** Modify `src/app/(app)/viagens/[id]/viagem-vendida.tsx` (~301-307 `Conferencia`, ~740 linha do aceite), `src/app/(app)/financeiro/lancamentos/lista.tsx:386`

**Interfaces — Consumes:** `venda.fatura` (Task 6); `FormCorrigirDados` (Task 8).

- [ ] **Step 1:** Na linha do aceite, quando `venda.fatura` existe, entra o link "Fatura <numero>" para `/financeiro/faturas?aba=arquivo&id=<id>`, depois de "Fatura em nome de …". Em `Conferencia` (conferida), "Corrigir dados da fatura" abre `FormCorrigirDados` com `faturaId = venda.fatura?.id ?? null`. Ele aparece também na viagem conciliada; "Desfazer conferência" continua só sem fatura ativa e sem conciliação.
- [ ] **Step 2:** Na lista de lançamentos, "Fatura {l.faturaNumero}" vira `Link` para `/financeiro/faturas?aba=arquivo&busca=<numero>`, `text-verde hover:underline`.
- [ ] **Step 3:** `npm run lint && npm run typecheck`. Na tela: da viagem da fatura refaturada, o link abre a 1406 no arquivo. Da lista de lançamentos, o link abre o arquivo filtrado com uma linha.
- [ ] **Step 4:** Commit `feat(ajustes-5): links para a fatura na viagem e nos lançamentos`.

### Task 11: Notas fiscais — busca, todo o período, PDF e viagem na lista

**Files:** Modify `src/domain/notas-fiscais.ts:65-91`, `src/server/queries/notas-fiscais.ts:12-63`, `src/server/queries/anexos.ts`, `src/app/(app)/financeiro/notas-fiscais/notas.tsx` (filtros e colunas, ~175), página das notas · Test `tests/domain/notas-fiscais.test.ts`, `tests/integracao/notas-fiscais.test.ts`

**Interfaces — Produces:**
```ts
filtroNotasSchema: { de?: string; ate?: string; busca?: string; pagina: number } // destinatario sai do schema
filtroNotasDaUrl(params, hoje): FiltroNotas; // padrão: mês de hoje; periodo=todo → sem de/ate; destinatario → busca (se não houver busca) (F11)
ultimosAnexosDe(donos: { donoTipo: DonoAnexo; donoId: string }[]): Promise<Map<string, string>>; // chave `${tipo}:${id}` → id do anexo mais recente não excluído (enviado_em desc)
NotaFiscalItem += { viagemCodigo: string | null; ultimoAnexoId: string | null };
```
Busca: `nf.numero ilike`, `unaccent(nf.destinatario) ilike unaccent(…)` ou o código da viagem ligada (`leftJoin viagens/clientes`, mesma expressão da Task 5), com `escaparLike`. Sem `de`/`ate` não filtra data.

- [ ] **Step 1: Testes que falham.**
  - Domínio: `filtroNotasDaUrl({}, "2026-11-29")` → `{ de: "2026-11-01", ate: "2026-11-30", pagina: 1 }`; `{ periodo: "todo" }` → sem `de` e sem `ate`; `{ destinatario: "Souza" }` → `busca: "Souza"`; `{ destinatario: "a", busca: "b" }` → `busca: "b"`.
  - Integração: `busca: "NF-77"` → a nota "NF-77"; o código da viagem ligada (`"ECL-0001-01"`) → as notas dessa viagem; `"jose antonio"` → "José Antônio Pereira", como hoje. Sem período: uma nota de 2025 e uma de hoje voltam juntas. A linha com dois PDFs traz `ultimoAnexoId` do mais recente; sem PDF → `null`; a nota com viagem traz `viagemCodigo`. Os testes antigos que usam `destinatario` no filtro passam a `busca`.
- [ ] **Step 2:** `npx vitest run tests/domain/notas-fiscais.test.ts` e, com a trava, `-- tests/integracao/notas-fiscais.test.ts` → FAIL.
- [ ] **Step 3:** Implemente. Tela:
  - "Destinatário" vira "Buscar" (placeholder "Número, destinatário ou código da viagem");
  - a opção "Todo o período" grava `periodo=todo`;
  - a coluna PDF vira um botão-link "PDF" (`Paperclip`, `text-verde`) que chama `linkDoAnexo(ultimoAnexoId)` e abre a URL numa aba nova; o erro aparece na linha; sem anexo, "sem PDF" como hoje;
  - com viagem, o código aparece como link para `/viagens/<viagemId>`.
- [ ] **Step 4:** Testes → PASS; `npm run lint && npm run typecheck`. Na tela: buscar por número e por código, "Todo o período" e abrir o PDF de uma nota do seed.
- [ ] **Step 5:** Commit `feat(ajustes-5): notas com busca por número e viagem, todo o período e PDF na lista`.

### Task 12: Seed, HANDOFF e verificação final

**Files:** Modify `scripts/seed-financeiro.ts:120-135, 197-205`, `docs/HANDOFF.md` (§2 tabela, §4 convenções, seção "Etapa 5", §6)

**Interfaces — Consumes:** `emitirFaturaNa`, `cancelarFaturaNa` (Task 3), `motivosDasVendas`.

- [ ] **Step 1: Seed (F15).**
  - `emitirFaturas` passa a usar `not exists (… f.venda_id = v.id and f.cancelada_em is null)`.
  - Uma função nova, `cancelarERefaturar(sql)`, só roda se não houver fatura cancelada. Ela escolhe a primeira venda conferida, sem fatura ativa e com `motivosDasVendas` vazio (nunca a Família Ribeiro), emite, cancela com "Emitida com a forma errada (seed)" e emite de novo.
  - `semearFinanceiro` devolve também `canceladas: number`.
- [ ] **Step 2:** Rode com a trava: `db reset`, `db:migrate`, `npm run seed:local` e `npm run seed:local` de novo. Na segunda, a contagem de `faturas`, de `faturas where cancelada_em is not null` (= 1) e de `auditoria` é igual à da primeira.
- [ ] **Step 3: HANDOFF:**
  - a linha `claude/ajustes-5-faturas` na tabela;
  - a convenção nova em §4: "toda versão da view `lancamentos_financeiros` mantém `fa.cancelada_em IS NULL`; todo leitor de fatura por venda olha só a ativa";
  - a seção "Etapa 5 — Central de faturas e notas", com o que entrega, as migrações e as decisões F1–F15;
  - em §2, a lista de migrações atualizada.
- [ ] **Step 4:** `npm run lint && npm run typecheck && npm test` → verde. Com a trava, a suíte de integração inteira → verde, e depois `npm run seed:local` dentro da mesma trava.
- [ ] **Step 5:** Na tela (porta 3001, 1440 e 390 px, console sem erro), como fin e como Diretor:
  - a fila com pronta, a completar e passageiro sem passaporte;
  - o arquivo com a cancelada do seed e uma corrigida (versão 2);
  - a impressão de ativa, cancelada e versão 2 (o nome sugerido);
  - os links da viagem e dos lançamentos;
  - as notas.

  Consultor e operacional abrindo `/financeiro/faturas` não entram.
- [ ] **Step 6:** Commit `docs(ajustes-5): HANDOFF da etapa 5 e seed com fatura cancelada`.

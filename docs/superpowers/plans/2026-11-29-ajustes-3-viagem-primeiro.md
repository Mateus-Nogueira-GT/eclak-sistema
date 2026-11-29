# Etapa 3 — Viagem primeiro, cliente depois: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** o consultor abre a viagem só com o nome e o telefone do cliente (pré-cadastro), completa o cadastro depois, e a fatura só sai com o CPF do titular e o passaporte de todos os passageiros.

**Architecture:** uma coluna nova (`clientes.pre_cadastro`) guarda só o que não dá para derivar (tipo e filial ainda são os padrões do atalho). Os "dados para faturar" são uma função pura (`faltasParaFaturar`) sobre o titular e os passageiros da viagem, lida por **um único leitor no servidor** (`faltasDasViagens`), que serve a ficha do cliente, a viagem, o retorno de `salvarCliente`, o aviso e, na última tarefa, a regra da fatura da Etapa 2. O atalho é uma action nova (`criarViagemComClienteNovo`) que cria cliente, pessoas e viagem numa transação, pelo mesmo núcleo de `criarOrcamento` (extraído para um módulo server-only).

**Tech Stack:** Next.js 16.4 (App Router, Server Actions), React 19.3, Tailwind v4, Drizzle + Postgres (Supabase local), Zod, Vitest, Playwright para a conferência visual.

**Spec:** `docs/superpowers/specs/2026-11-29-ajustes-3-viagem-primeiro-design.md` (aprovado pelo Mateus). Contrato da regra da fatura: `docs/superpowers/specs/2026-11-29-ajustes-2-acesso-financeiro-venda-design.md` §6.6 e §6.8 (a Etapa 2 é dona). Convenções: `docs/HANDOFF.md` §4 e §10; história das migrações: HANDOFF §2.

## Decisões

Do Mateus (no spec): D1, D4, M2, M3. Do Claude (spec §12, valem como estão): C1, C12 e 3 a 17. Perguntas em aberto do spec §16, com o padrão do spec: **Q1** passaporte de todos os passageiros, também em viagem nacional; **Q2** acompanhantes opcionais (só nome) no atalho; **Q3** sem juntar clientes nem mover viagem; **Q4** sem renomear o cartão do Trello nem a pasta do Drive.

Decisões desta execução (para o Mateus conferir; entre parênteses, o custo de trocar):

- **P1. Selos da viagem fora do cabeçalho do painel.** O spec pede o selo "Pré-cadastro" "ao lado do nome do cliente" no cabeçalho. O cabeçalho da viagem vendida é `ViagemVendidaView`, que a Etapa 2 reescreve, e `obterViagemVendida` passa a recusar consultor e operacional na Etapa 2. Para os selos valerem para os cinco perfis e não colidirem no merge, eles ficam numa faixa própria (`SelosDoCliente`) renderizada em `src/app/(app)/viagens/[id]/page.tsx`, logo acima do conteúdo, nos dois ramos (orçamento e vendida), com dados de uma query própria (`cadastroDaViagem`) (custo: mover o componente para o cabeçalho depois do merge).
- **P2. Um leitor só das faltas.** `faltasDasViagens(leitor, viagemIds, { travar })` em `src/server/clientes/faltas.ts` (server-only, sem "use server"). Com `travar: true` lê as pessoas `for share of pessoas` (para a transação da fatura, Task 10) (custo: nenhum).
- **P3. Núcleo da criação da viagem em módulo server-only.** `criarViagemNa` e `criarViagemComClienteNovoNa` ficam em `src/server/viagens/criar.ts`, não em `actions/viagens.ts` (todo export de um arquivo "use server" vira endpoint). O teste de atomicidade chama `criarViagemComClienteNovoNa` direto numa transação com datas invertidas (o "POST que pulou o schema" do spec §14) (custo: nenhum).
- **P4. Datas dos avisos em `dd/mm`**, como o spec escreve ("embarque em dd/mm").
- **P5. Aviso `pre_cadastro`: a viagem mostrada** é a vendida (não excluída) de menor `inicio` com `fim >= hoje`; sem nenhuma assim, a de maior `inicio` (custo: uma ordenação).
- **P6. "Salvo. Para faturar…"**: depois de salvar, o formulário vai para `/clientes/<id>?salvo=1`; a ficha mostra a mensagem ouro "Salvo. Para faturar a viagem <código>, ainda falta …" para cada viagem com faltas (a partir de `faltasPorViagem` da própria ficha, que é a mesma leitura do retorno de `salvarCliente`). Sem faltas, nada (custo: uma linha).
- **P7. CPF dos testes.** O `souza` exportado de `tests/helpers/venda.ts` continua sem CPF (há testes que o salvam depois de `vendida()`, e o CPF é único entre clientes ativos). `vendida()` gera um CPF válido diferente a cada chamada (`cpfDeTeste()`) e grava passaporte com validade `2035-12-31` nas duas pessoas.
- **P8. Seed.** As pessoas que viajam nas vendas do seed ganham passaporte (o que faltar), exceto uma pessoa da Família Ribeiro, que fica sem passaporte de propósito, para a central e (depois da Etapa 2) a fila mostrarem "Faltam dados para faturar". O pré-cadastro do seed é "Helena Prado" (telefone `66981234567`, filial Rondonópolis) com uma viagem em edição para Lisboa.

## Global Constraints

- **Worktree:** todo o trabalho em `/Users/mateusnascimentonogueiradasilva/orca/workspaces/eclak-sistema/ajustes-3-viagem-primeiro`, branch `claude/ajustes-3-viagem-primeiro`. A shell volta sozinha para outro checkout (outra branch): comece cada comando com `cd <worktree> &&` e rode `git branch --show-current` (tem de dar `claude/ajustes-3-viagem-primeiro`) antes de todo commit.
- **Banco local compartilhado (os testes de integração o apagam).** Integração, `db:migrate` e seeds SEMPRE com a trava, e o comando inteiro com `run_in_background: true` (o limite do Bash é 10 min):
  `until mkdir /tmp/eclak-db.lock 2>/dev/null; do sleep 30; done; npx supabase db reset && npm run db:migrate && npm run test:integracao; rmdir /tmp/eclak-db.lock`
  Se falhar depois de pegar a trava, rode `rmdir /tmp/eclak-db.lock` antes de tentar de novo. **Nunca** apague a trava se o seu comando morreu ainda esperando no `until` (a trava é de outra pessoa). Nunca suba nem pare o Supabase. Para rodar só um arquivo, troque `npm run test:integracao` por `npm run test:integracao -- tests/integracao/<arquivo>.test.ts`.
- **Conferência no navegador:** pegue a trava, faça `npx supabase db reset && npm run db:migrate && npm run seed:local`, suba `ANTHROPIC_API_KEY= npm run dev -- -p 3003`, abra `http://localhost:3003`, faça a passada com Playwright (`require('playwright')`), pare o servidor e só então `rmdir /tmp/eclak-db.lock`. Nunca a porta 3000.
- HANDOFF §4: `comPerfil(...)` primeiro em toda Server Action; `exigirPerfil(...)` em toda query; auditoria na mesma transação; erro de banco logado só com o código (`erroDeBanco`); "hoje" por `hojeEmCuiaba()`; datas ISO.
- Nenhuma tabela nem enum novos. Uma coluna: `clientes.pre_cadastro boolean NOT NULL DEFAULT false`, migração **gerada** (`npm run db:generate`), o próximo número livre (0064 hoje). Ela será apagada e gerada de novo depois do merge da Etapa 2 (Task 10).
- Marca: azul #2E5C71 dominante (`verde` no Tailwind do projeto), laranja #F26531 só em destaque, **ouro no lugar de vermelho** em todo aviso e selo (`Badge tom="ouro"`, `border-ouro bg-ouro/15`), sem emoji, textos em pt-BR.
- Textos fixos (copiar exatos): título "Nova viagem"; subtítulo "Escolha o cliente ou cadastre só o nome e o telefone."; rótulo da busca "Nome, telefone, CPF ou código"; botão "Cliente novo"; "Nenhum cliente encontrado." + link "Abrir a viagem com um cliente novo"; "Telefone (WhatsApp)" com placeholder "(66) 9 0000-0000"; "Quem mais viaja (opcional)"; "+ Acompanhante"; nota "O cliente fica em pré-cadastro. Complete depois da venda; a fatura só sai com o CPF do titular e o passaporte de quem viaja."; aviso "Sem sobrenome: o cartão do Trello e a pasta do Drive usam este nome."; bloco "Já existe cliente com este telefone", botões "Usar este cliente" e "Criar cliente novo mesmo assim"; aviso pós-criação "Viagem ECL-NNNN-01 criada. Cliente em pré-cadastro."; faixa "Pré-cadastro: escolha o tipo e revise os dados do cliente." + botão "Completar cadastro"; título do formulário "Completar cadastro de <grupo>"; opção vazia "Escolha o tipo"; marca "necessário para faturar"; selos "Pré-cadastro" e "Faltam dados para faturar"; chip "Pré-cadastro N".
- **Superfície de merge com as Etapas 1 e 2** (que estão sendo feitas ao mesmo tempo): mudanças pequenas e só aditivas em `tests/helpers/venda.ts`, `scripts/seed-vendas.ts` (`fechar` não muda), `src/domain/avisos.ts`, `src/app/(app)/viagens/page.tsx` (só o selo na coluna Cliente; sem mexer em filtros nem agrupamento) e `src/app/(app)/viagens/[id]/viagem-vendida.tsx` (não mexer). **Não** criar `src/domain/faturas.ts`, `motivosParaNaoFaturar` nem `motivosDasVendas` (são da Etapa 2) antes da Task 10.
- Commits em português, terminando com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Sem push, PR, merge (exceto o merge de `main` da Task 10) nem deploy.

## Review Focus

1. **Telefone com máscara, com e sem o 9, e de cliente excluído** no aviso de repetido: `(66) 9 9123-4567` e `6691234567` são o mesmo; cliente excluído não conta; DDD diferente não conta (Task 3, `telefonesIguais`; Task 4, integração).
2. **Pessoa removida do cliente que era passageira** não trava a fatura nem aparece em "falta o passaporte de …" (Task 5, teste do leitor).
3. **Completar com a mesma pessoa** (id estável): quem já era passageiro continua passageiro e, com o passaporte, some da falta; salvar de novo um cliente já revisado não reabre o pré-cadastro (Task 5).
4. **Duplo clique / dois envios do atalho**: o segundo envio sem `mesmoAssim` volta a recusa de telefone repetido em vez de criar outro cliente (Task 4).
5. **"Usar este cliente" leva destino e datas** para `/viagens/novo?cliente=…&destino=…&inicio=…&fim=…` com os campos preenchidos, inclusive com acento e espaço no destino (Task 6, conferência no navegador).

---

### Task 1: Fixtures dos testes com CPF e passaporte

**Files:**
- Modify: `tests/helpers/venda.ts` (só `vendida()` e um helper novo)
- Test: a suíte de integração inteira

**Interfaces:**
- Produces: `export function cpfDeTeste(): string` (11 dígitos, CPF válido, diferente a cada chamada no processo). `vendida()` passa a gravar o cliente com o CPF do titular gerado e `passaporte`/`validadePassaporte: "2035-12-31"` nas duas pessoas. `souza` exportado não muda.

- [ ] **Step 1:** Implementar `cpfDeTeste()` (contador do módulo + dígitos verificadores pela mesma conta de `cpfValido` em `src/domain/clientes.ts`; base que não colida com `52998224725`). Em `vendida()`, salvar `{ ...souza, titular: { ...souza.titular, cpf: cpfDeTeste(), passaporte: "FT000001", validadePassaporte: "2035-12-31" }, acompanhantes: souza.acompanhantes.map((p, i) => ({ ...p, passaporte: \`FT00000${i + 2}\`, validadePassaporte: "2035-12-31" })) }`.
- [ ] **Step 2:** Rodar a integração inteira com a trava (Global Constraints). Esperado: tudo verde. Se algum teste dependia de o titular da fixture não ter CPF ou passaporte (ex.: um aviso de documento esperado), ajustar **o teste** para criar esse estado explicitamente (`db.update(pessoas).set({ passaporte: null, validadePassaporte: null })`), nunca tirar os documentos da fixture.
- [ ] **Step 3:** `npm run lint && npm run typecheck`; commit `test: fixture de venda com CPF do titular e passaporte de quem viaja`.

### Task 2: Coluna `clientes.pre_cadastro`

**Files:**
- Modify: `src/server/db/schema/clientes.ts` (ao lado de `telefone`)
- Create: `drizzle/0064_<nome gerado>.sql` e o snapshot/journal (por `npm run db:generate`)
- Test: `tests/integracao/clientes.test.ts`

**Interfaces:**
- Produces: `clientes.preCadastro: boolean` (Drizzle), coluna `pre_cadastro boolean NOT NULL DEFAULT false`.

- [ ] **Step 1: Teste** em `clientes.test.ts`: `it("cliente criado pelo formulário completo nasce com pre_cadastro = false")` — `salvarCliente(souza)` e `select pre_cadastro` → `false`; e um insert cru (`insert into clientes (grupo, tipo, filial, telefone) values (…)`) também `false`.
- [ ] **Step 2:** Acrescentar `preCadastro: boolean("pre_cadastro").notNull().default(false)` com comentário de uma linha (spec §5.1); `npm run db:generate`; conferir que o SQL é só `ALTER TABLE "clientes" ADD COLUMN "pre_cadastro" boolean DEFAULT false NOT NULL;`.
- [ ] **Step 3:** Rodar `clientes.test.ts` com a trava (o `db reset && db:migrate` aplica a 0064). Esperado: PASS. `npm run typecheck`.
- [ ] **Step 4:** Commit `feat(clientes): coluna pre_cadastro`.

### Task 3: Domínio puro

**Files:**
- Modify: `src/domain/clientes.ts`, `src/domain/clientes-entrada.ts`, `src/domain/viagens-entrada.ts`
- Test: `tests/domain/clientes.test.ts`, `tests/domain/clientes-entrada.test.ts`, `tests/domain/viagens-entrada.test.ts` (criar o que não existir; seguir o padrão dos vizinhos)

**Interfaces (Produces):**
```ts
// src/domain/clientes.ts
export function telefonesIguais(a: string, b: string): boolean; // dígitos; mesmo DDD (2 primeiros) e mesmos 8 últimos
export type PessoaParaFaturar = { nome: string; cpf: string | null; passaporte: string | null; validadePassaporte: string | null };
export type FaltasParaFaturar = { cpfTitular: boolean; semPassaporte: string[] }; // nomes, na ordem recebida
export function faltasParaFaturar(titular: PessoaParaFaturar | null, passageiros: PessoaParaFaturar[]): FaltasParaFaturar;
export const temFaltas: (f: FaltasParaFaturar) => boolean;
/** Contagem: "Falta o CPF do titular" | "Falta o passaporte de 1 passageiro" | "… de 2 passageiros" | "Falta o CPF do titular e o passaporte de 1 passageiro"; null sem faltas. */
export function textoDasFaltas(f: FaltasParaFaturar): string | null;
/** Com nomes, minúsculo, para a ficha: "falta o passaporte de Ana Souza e Pedro Souza" | "falta o CPF do titular e o passaporte de Ana, Pedro e Lia"; null sem faltas. Nomes juntados com ", " e " e " no último. */
export function faltasComNomes(f: FaltasParaFaturar): string | null;

// src/domain/clientes-entrada.ts
export const telefone; // o schema de hoje, agora exportado (o clienteSchema continua usando)
export const MSG_NOME_TITULAR = "Informe o nome do titular";
export const clienteRapidoSchema; // strictObject { nome: 1..200 (MSG_NOME_TITULAR), telefone, filial?: enum FILIAIS, acompanhantes: array(strictObject { nome 1..200, "Informe o nome do acompanhante" }).max(MAX_ACOMPANHANTES).default([]) }

// src/domain/viagens-entrada.ts
export const viagemClienteNovoSchema; // strictObject { cliente: clienteRapidoSchema, destino, inicio, fim, observacoes, internacional (os de camposOrcamento, menos passageiros), mesmoAssim: z.boolean().optional() } + voltaDepoisDaIda
```
Regras: titular nulo ou sem CPF → `cpfTitular: true`; passageiro sem número **ou** sem validade → entra em `semPassaporte`; validade vencida não falta; vale para viagem nacional (a função nem recebe o tipo da viagem).

- [ ] **Step 1: Testes** (spec §14, Domínio), com estes casos e valores:
  - `telefonesIguais("66991234567", "6691234567") === true`; `("66991234567", "65991234567") === false`; `("66991234567", "66991234568") === false`.
  - `faltasParaFaturar(null, [])` → `{ cpfTitular: true, semPassaporte: [] }`; titular sem CPF; passageiro com passaporte e sem validade e vice-versa (os dois em `semPassaporte`); validade `"2020-01-01"` não falta.
  - `textoDasFaltas`: `{true, []}` → "Falta o CPF do titular"; `{false, ["Ana"]}` → "Falta o passaporte de 1 passageiro"; `{false, ["Ana","Pedro"]}` → "Falta o passaporte de 2 passageiros"; `{true, ["Ana"]}` → "Falta o CPF do titular e o passaporte de 1 passageiro"; `{false, []}` → `null`.
  - `faltasComNomes({false, ["Ana Souza","Pedro Souza"]})` → "falta o passaporte de Ana Souza e Pedro Souza"; três nomes com vírgula e "e"; com CPF.
  - `clienteRapidoSchema`: nome vazio → "Informe o nome do titular"; nome com 201 → "Texto muito longo"; `"(66) 9 9123-4567"` → `"66991234567"`; 9 e 12 dígitos → "Telefone inválido"; acompanhante `{ nome: "" }` → "Informe o nome do acompanhante"; chave a mais (`cpf`) recusada.
  - `viagemClienteNovoSchema`: fim antes do início → "A volta não pode ser antes da ida" no caminho `["fim"]`; `passageiros` recusado (chave a mais).
- [ ] **Step 2:** `npm test` → FAIL (não existem).
- [ ] **Step 3:** Implementar. Em `viagens-entrada.ts`, separar `passageiros` de `camposOrcamento` sem mudar `orcamentoSchema` e `novoOrcamentoSchema`.
- [ ] **Step 4:** `npm test && npm run lint && npm run typecheck` → verde. Commit `feat(dominio): telefone repetido, faltas para faturar e schema do atalho`.

### Task 4: `criarViagemComClienteNovo` e o núcleo da criação

**Files:**
- Create: `src/server/viagens/criar.ts` (`import "server-only"`)
- Modify: `src/server/actions/viagens.ts` (`criarOrcamento` passa a chamar o núcleo; action nova)
- Test: `tests/integracao/viagens.test.ts` (ou `tests/integracao/viagem-cliente-novo.test.ts` novo, com os mesmos mocks de `next/cache` e `@/server/supabase`)

**Interfaces:**
- Consumes: Task 2 (`preCadastro`), Task 3 (`viagemClienteNovoSchema`, `telefonesIguais`, `nomeDoGrupo`).
- Produces:
```ts
// src/server/viagens/criar.ts
type CamposViagem = { destino: string; inicio: string; fim: string; observacoes: string | null; internacional?: boolean };
/** Trava o cliente (for update), seq = proxima_viagem, insere viagem e passageiros, audita `viagens`. Extraído de criarOrcamento sem mudar o comportamento. */
export async function criarViagemNa(tx: Transacao, usuarioId: string, clienteId: string, campos: CamposViagem, passageiros: string[]): Promise<{ id: string; codigo: string } | { ok: false; erro: string }>;
export type TelefoneEmUso = { id: string; codigo: string; grupo: string; titular: string; preCadastro: boolean };
/** Clientes não excluídos com o mesmo telefone (telefonesIguais, em SQL: left(telefone,2) e right(telefone,8)). */
export async function clientesComTelefone(tx: Transacao, telefone: string): Promise<TelefoneEmUso[]>;
/** Dados já validados pelo schema. Insere cliente (spec §5.3), pessoas (titular ordem 0, acompanhantes com parentesco nulo), audita `clientes` (acao criar, depois = agregado), cria a viagem por criarViagemNa com todas as pessoas como passageiros. */
export async function criarViagemComClienteNovoNa(tx: Transacao, usuario: { id: string; filial: Filial }, dados: ViagemClienteNovoValidada): Promise<{ viagemId: string; codigo: string; clienteId: string; codigoCliente: string } | { ok: false; erro: string; telefoneEmUso: TelefoneEmUso[] }>;

// src/server/actions/viagens.ts
export type ViagemClienteNovoEntrada = { cliente: { nome: string; telefone: string; filial?: Filial; acompanhantes?: { nome: string }[] }; destino: string; inicio: string; fim: string; observacoes?: string | null; internacional?: boolean; mesmoAssim?: boolean };
export async function criarViagemComClienteNovo(dados: ViagemClienteNovoEntrada): Promise<{ ok: true; viagemId: string; codigo: string; clienteId: string; codigoCliente: string } | Falha | { ok: false; erro: "Já existe cliente com este telefone"; telefoneEmUso: TelefoneEmUso[] }>;
```
  `comPerfil([], …)` (os cinco); valores do cliente: `tipo "individual"`, `grupo = nomeDoGrupo("individual", nome)`, `filial = dados.cliente.filial ?? usuario.filial`, `telefone` só dígitos, `clienteDesde = hojeEmCuiaba()`, `preCadastro: true`. O `agregado` de `actions/clientes.ts` não é exportável de um arquivo "use server": mover a função para `src/server/clientes/agregado.ts` (server-only) e importar dos dois lugares. Sem `LOCK_CPF` (o atalho não recebe CPF). `revalidatePath` em `/viagens`, `/viagens/<id>` e `/clientes`. Falha de validação com `campos` por `errosDeCampo` (caminhos `cliente.nome`, `cliente.telefone`, `cliente.acompanhantes.0.nome`, `fim`…).

- [ ] **Step 1: Testes de integração** (spec §14):
  - cria `ECL-0001` com `pre_cadastro = true`, tipo `individual`, `grupo = "Helena Prado"`, `filial` = a do usuário (`criarUsuarioTeste("consultor", { filial: "RS" })` → `"RS"`); com `filial` informada, ela vale;
  - pessoas: titular + 2 acompanhantes, viagem `ECL-0001-01`, `viagem_passageiros` = as 3 pessoas, `proxima_viagem = 2`, `status em_edicao`;
  - duas auditorias (`clientes`/criar e `viagens`/criar), na mesma transação;
  - a segunda viagem do mesmo cliente por `criarOrcamento` sai `ECL-0001-02`;
  - os cinco perfis criam;
  - telefone repetido: com cliente `(66) 9 9123-4567` existente, `criarViagemComClienteNovo` com `"6691234567"` devolve `{ ok: false, erro: "Já existe cliente com este telefone", telefoneEmUso: [{ id, codigo: "ECL-0001", grupo, titular, preCadastro: false }] }` e não grava cliente, pessoa nem viagem; o mesmo pedido com `mesmoAssim: true` cria; cliente excluído não conta; DDD diferente não conta; **dois envios iguais seguidos sem `mesmoAssim`: o segundo é recusado** (Review Focus 4);
  - atomicidade: `db.transaction(tx => criarViagemComClienteNovoNa(tx, usuario, { …, inicio: "2027-05-10", fim: "2027-05-01" }))` lança (CHECK `viagens_fim_apos_inicio`) e não sobra cliente, pessoa nem viagem (conte as linhas antes e depois);
  - `criarOrcamento`: os testes de hoje de `viagens.test.ts` continuam verdes sem mudança.
- [ ] **Step 2:** Rodar com a trava → FAIL.
- [ ] **Step 3:** Implementar (extrair, depois a action nova).
- [ ] **Step 4:** Rodar `viagens.test.ts`, `clientes.test.ts` e o arquivo novo com a trava → PASS; lint e typecheck. Commit `feat(viagens): viagem com cliente novo em pré-cadastro`.

### Task 5: Leitor das faltas, `salvarCliente` e as queries

**Files:**
- Create: `src/server/clientes/faltas.ts` (`import "server-only"`)
- Modify: `src/server/actions/clientes.ts`, `src/server/queries/clientes.ts`, `src/server/queries/viagens.ts` (`OrcamentoLista` e o `select` de `listarOrcamentos`; query nova `cadastroDaViagem`)
- Test: `tests/integracao/clientes.test.ts`, `tests/integracao/viagens.test.ts`

**Interfaces:**
- Consumes: Task 3 (`faltasParaFaturar`, `temFaltas`, `textoDasFaltas`), Task 4 (pré-cadastro para os testes).
- Produces:
```ts
// src/server/clientes/faltas.ts
type Leitor = Transacao | typeof db;
/** Faltas de cada viagem: titular não removido do cliente da viagem e passageiros não removidos (ordem da pessoa). Com `travar`, lê as pessoas `for share of pessoas` (transação da fatura). */
export async function faltasDasViagens(leitor: Leitor, viagemIds: string[], opcoes?: { travar?: boolean }): Promise<Map<string, FaltasParaFaturar>>;
/** Viagens `vendida`, não excluídas e não conciliadas do cliente, com faltas: { viagemId, viagem (código), faltas }. */
export async function viagensComFaltas(leitor: Leitor, clienteId: string): Promise<{ viagemId: string; viagem: string; faltas: FaltasParaFaturar }[]>;

// salvarCliente: retorno ok passa a { ok: true; id; codigo; faltasPorViagem: { viagem: string; texto: string }[] } (texto = textoDasFaltas)
// ClienteLista += preCadastro: boolean;  listarClientes filtro.aviso += "pre_cadastro" (where pre_cadastro)
// ClienteFicha += preCadastro: boolean; faltasPorViagem: { viagemId: string; viagem: string; texto: string; comNomes: string }[]; foraDaViagem: { pessoa: string; viagem: string }[]
// OrcamentoLista += preCadastro: boolean
/** Para a viagem (cinco perfis, exigirPerfil()): o cliente, se é pré-cadastro e, só em viagem vendida não conciliada, as faltas. null se a viagem não existe. */
export async function cadastroDaViagem(viagemId: string): Promise<{ clienteId: string; preCadastro: boolean; faltas: FaltasParaFaturar | null } | null>;
```
  `salvarCliente`: na edição, se `atual.preCadastro`, o mesmo `update` grava `preCadastro: false` (a auditoria `alterar` mostra a troca); nunca grava `true`. `faltasPorViagem` lido depois do commit por `viagensComFaltas(db, id)`. `foraDaViagem`: pessoas ativas que não são passageiras de uma viagem vendida do cliente com `fim >= hoje` (Cuiabá), uma linha por pessoa e viagem, código da viagem formatado.

- [ ] **Step 1: Testes de integração:**
  - leitor: viagem vendida (fixture `vendida()`) sem faltas → `{ cpfTitular: false, semPassaporte: [] }`; tirar o passaporte da Júlia → `semPassaporte: ["Júlia Souza"]`; tirar o CPF do titular → `cpfTitular: true`; **remover a Júlia do cliente (`removido_em`) → ela não conta** (Review Focus 2); `travar: true` dentro de uma transação devolve o mesmo resultado;
  - `salvarCliente` num pré-cadastro (criado pela Task 4): sem `tipo` → recusa com "Tipo inválido" e `pre_cadastro` continua `true`; com `tipo: "familia"` → `pre_cadastro = false`, grupo `"Família Prado"`, auditoria `alterar` com `antes.preCadastro === true` e `depois.preCadastro === false`; salvar de novo não volta a `true` (Review Focus 3); CPF de outro cliente → "CPF já cadastrado em <grupo>";
  - `faltasPorViagem` (pondo a viagem do pré-cadastro como `vendida` por `db.update`): `[{ viagem: "ECL-0001-01", texto: "Falta o CPF do titular e o passaporte de 3 passageiros" }]`; completando com CPF e passaportes pelas mesmas pessoas (ids) → `[]`, e os passageiros continuam os mesmos ids;
  - `listarClientes({ aviso: "pre_cadastro" })` traz só o pré-cadastro; `preCadastro` na lista e na ficha;
  - `obterCliente`: `faltasPorViagem[0].comNomes === "falta o CPF do titular e o passaporte de Helena Prado, …"`; `foraDaViagem` com uma pessoa nova incluída depois da venda → `[{ pessoa: "Lia Prado", viagem: "ECL-0001-01" }]`;
  - `cadastroDaViagem`: orçamento → `faltas: null`; vendida → as faltas; conciliada → `null`;
  - `listarOrcamentos` → `preCadastro` certo nas duas viagens.
- [ ] **Step 2:** Rodar com a trava → FAIL. **Step 3:** Implementar. **Step 4:** Rodar `clientes.test.ts` e `viagens.test.ts` com a trava → PASS; lint, typecheck. Se outros testes comparavam o retorno inteiro de `salvarCliente`, ajustar para `toMatchObject`.
- [ ] **Step 5:** Commit `feat(clientes): faltas para faturar, fim do pré-cadastro ao completar`.

### Task 6: Telas

**Files:**
- Modify: `src/app/(app)/viagens/novo/page.tsx`; Create: `src/app/(app)/viagens/novo/cliente-novo.tsx` ("use client", padrão de `FormularioOrcamento` em `src/app/(app)/viagens/formulario.tsx`)
- Modify: `src/app/(app)/viagens/formulario.tsx` (só aceitar `destino`/`inicio`/`fim` iniciais, se ainda não aceita pelo `inicial`) e a página com `?cliente=` lendo `destino`, `inicio`, `fim` da URL
- Modify: `src/app/(app)/clientes/page.tsx` (chip e selo), `src/app/(app)/clientes/[id]/page.tsx` (faixa, linhas, `foraDaViagem`, `?salvo=1`), `src/app/(app)/clientes/formulario.tsx` e `valores.ts` (modo completar), `src/app/(app)/clientes/[id]/editar/page.tsx` (passa `preCadastro` e `grupo`)
- Create: `src/app/(app)/viagens/[id]/selos-cliente.tsx`; Modify: `src/app/(app)/viagens/[id]/page.tsx` (P1) e `src/app/(app)/viagens/page.tsx` (só o selo na coluna Cliente)

**Interfaces:**
- Consumes: Task 4 (`criarViagemComClienteNovo`, `TelefoneEmUso`), Task 5 (`preCadastro`, `faltasPorViagem`, `foraDaViagem`, `cadastroDaViagem`, `OrcamentoLista.preCadastro`), Task 3 (`textoDasFaltas`, `faltasComNomes`).

Comportamento (spec §8, textos em Global Constraints):
- `/viagens/novo` sem `cliente`: título "Nova viagem", subtítulo, busca com o rótulo novo, botão azul "Cliente novo" (`?novo=1`) acima da lista; lista vazia com o link "Abrir a viagem com um cliente novo" → `?novo=1&telefone=<dígitos>` se a busca só tem dígitos/máscara, senão `?novo=1&nome=<texto>`.
- `?novo=1`: cartões "Cliente" (nome*, telefone*, filial preenchida com a do usuário, acompanhantes só nome, nota cinza, aviso ouro de uma palavra só) e "Viagem" (destino, ida, volta, internacional, observações, mesmas mensagens). Recusa de telefone: bloco ouro acima do botão com `grupo · titular · código` e selo "Pré-cadastro"; "Usar este cliente" → `/viagens/novo?cliente=<id>&destino=…&inicio=…&fim=…` (URLSearchParams); "Criar cliente novo mesmo assim" reenvia com `mesmoAssim: true`. Sucesso → `/viagens/<id>?criada=1`, e a página da viagem mostra "Viagem <código> criada. Cliente em pré-cadastro." quando `criada=1` e o cliente é pré-cadastro.
- `?cliente=<id>`: como hoje (título "Nova viagem"), com `destino`, `inicio`, `fim` da URL como valores iniciais.
- Lista de clientes: chip "Pré-cadastro N" (`aviso=pre_cadastro`, contagem de `todos`), aceito no parse de `aviso`; na coluna "Atenção", `Badge tom="ouro"` "Pré-cadastro" antes dos outros.
- Ficha: faixa ouro com "Completar cadastro" → `/clientes/<id>/editar`; uma linha ouro por viagem: "Para faturar a viagem <código>, <comNomes>."; com `?salvo=1`, no lugar da linha: "Salvo. Para faturar a viagem <código>, ainda <texto em minúsculo>." (P6); `foraDaViagem`: "<pessoa> não está na viagem <código>. Para incluir, registre uma negociação."
- Formulário em modo completar (`preCadastro`): título "Completar cadastro de <grupo>"; `ValoresCliente.tipo: TipoCliente | ""`, `valoresDe` devolve `""` para pré-cadastro; `<option value="">Escolha o tipo</option>`; marca "necessário para faturar" (cinza, pequena) no CPF do titular e no passaporte/validade de todas as pessoas; depois de salvar → `/clientes/<id>?salvo=1`. `VALORES_VAZIOS.tipo` não muda.
- Viagem (`page.tsx`, P1): `cadastroDaViagem(id)` e `<SelosDoCliente>` nos dois ramos: selo ouro "Pré-cadastro" com link para a ficha; em vendida com `temFaltas`, selo ouro "Faltam dados para faturar" + `textoDasFaltas` + link para a ficha.
- Lista de viagens: `Badge tom="ouro"` "Pré-cadastro" ao lado do nome na coluna Cliente quando `o.preCadastro`. Nada mais nessa página.

- [ ] **Step 1:** Implementar as telas.
- [ ] **Step 2:** `npm run lint && npm run typecheck && npm run build` → ok.
- [ ] **Step 3: Conferência no navegador** (Global Constraints: trava, reset, migrate, seed, porta 3003), em 1440×900 e 390×800, como `consultor@eclak.local` e `fin.operacional@eclak.local` (senha `eclak-local`): criar viagem com cliente novo (2 acompanhantes); repetir com o mesmo telefone sem o 9 e ver o bloco; "Usar este cliente" com destino "São Paulo e Ilhéus" (Review Focus 5); "Criar cliente novo mesmo assim"; ficha em pré-cadastro, completar (tipo vazio recusa; com tipo salva); chip da lista; selos na viagem e na lista de viagens. Sem rolagem horizontal da página em 390. Guardar as capturas no scratchpad.
- [ ] **Step 4:** Commit `feat(telas): nova viagem com cliente novo, pré-cadastro e dados para faturar`.

### Task 7: Avisos `pre_cadastro` e `dados_para_faturar`

**Files:**
- Modify: `src/domain/avisos.ts` (só acrescentar os dois tipos em `TIPOS_AVISO_CENTRAL`, `PASSO_AVISO_CENTRAL` e `SETOR_DO_TIPO`, setor `"Comercial"`), `src/server/avisos/operacao.ts` (`avisosComerciais`)
- Test: `tests/integracao/avisos.test.ts`, `tests/domain/avisos.test.ts` (se houver teste dos mapas)

**Interfaces:**
- Consumes: Task 5 (`faltasDasViagens`), Task 3 (`textoDasFaltas`, `temFaltas`).
- Produces: tipos `"pre_cadastro"` (passo "Completar o cadastro do cliente") e `"dados_para_faturar"` (passo "Cadastrar os documentos de quem viaja"), os dois `dispensavel: true`, link `/clientes/<clienteId>`.
  - `pre_cadastro:<clienteId>`: cliente `pre_cadastro`, não excluído, com viagem `vendida` não excluída (P5); título "Pré-cadastro"; detalhe "<grupo> (<código da viagem>, embarque em dd/mm): escolha o tipo e revise o cadastro."
  - `dados_para_faturar:<viagemId>`: viagem `vendida`, não excluída, `conciliada_em` nulo, `temFaltas`; título "Faltam dados para faturar: <código>"; detalhe "<grupo> · embarque em dd/mm · <textoDasFaltas>."; ordem por `inicio`.
  - Os dois entram em `avisosComerciais` depois do aniversário. Sem valor em reais.

- [ ] **Step 1: Testes:** os dois avisos aparecem na central do consultor e do diretor (chave, título, detalhe, passo, href exatos) e **não** na do `fin_operacional` nem do `fin_estrategico`; somem ao completar (`salvarCliente` com tipo e documentos); conciliada não gera `dados_para_faturar`; o operacional continua sem Comercial até a Task 10 (não mudar `SETORES_DO_PERFIL` aqui). Os testes de hoje que contam os avisos Comerciais continuam verdes (a fixture da Task 1 não tem faltas).
- [ ] **Step 2:** FAIL → implementar → `avisos.test.ts` e `avisos-extracao.test.ts` com a trava → PASS; `npm test`, lint, typecheck. Commit `feat(avisos): pré-cadastro e dados para faturar no Comercial`.

### Task 8: Seeds

**Files:**
- Modify: `scripts/seed-local.ts` (o pré-cadastro Helena Prado, P8), `scripts/seed-orcamentos.ts` (a viagem em edição dela, Lisboa, pelo `inserirOrcamento`), `scripts/seed-vendas.ts` (passaportes dos passageiros das vendas, P8)

- [ ] **Step 1:** Implementar, idempotente como o resto do seed (procura pelo grupo; não duplica). O pré-cadastro tem `pre_cadastro = true`, tipo `individual`, uma pessoa só (sem CPF nem passaporte). Nas vendas, `update pessoas set passaporte = …, validade_passaporte = …` só onde está nulo, para os passageiros de Ribeiro, Vasconcelos e Teixeira, deixando sem passaporte uma pessoa da Ribeiro. Os outros clientes do seed continuam `pre_cadastro = false`.
- [ ] **Step 2:** Com a trava: `npx supabase db reset && npm run db:migrate && npm run seed:local && npm run seed:local` (duas vezes, a segunda não duplica: conferir `select count(*) from clientes where pre_cadastro` = 1 e o número de viagens igual nas duas). Conferir no banco: a central do Comercial teria `dados_para_faturar` da Ribeiro e `pre_cadastro` não (a viagem da Helena não é vendida).
- [ ] **Step 3:** Commit `chore(seed): pré-cadastro de exemplo e passaportes nas vendas`.

### Task 9: Revisão final, correções, nova revisão e HANDOFF

- [ ] **Step 1:** Suíte inteira: `npm run lint && npm run typecheck && npm test && npm run build` e a integração com a trava. Tudo verde.
- [ ] **Step 2:** Revisão final da branch inteira (`git diff claude/ajustes-call-2711...HEAD`) contra o spec e este plano, no modelo mais forte. Uma rodada de correções, nova revisão.
- [ ] **Step 3:** `docs/HANDOFF.md`: seção nova "Etapa 3 — Viagem primeiro" (o que entrega, migração, decisões P1 a P8, o que falta da Task 10) e a linha da tabela de branches (`claude/ajustes-3-viagem-primeiro`, sem PR). Nada mais no HANDOFF. Commit `docs: HANDOFF da etapa 3`.

### Task 10 (depende da Etapa 2 na main)

**Portão:** `cd <worktree> && git fetch origin 2>/dev/null; git grep -n "motivosDasVendas" main -- src; git grep -n "motivosDasVendas" origin/main -- src`. Se nenhum dos dois achar, **pare aqui** e avise o Mateus: "a Task 10 espera a Etapa 2 na main". Não reimplementar a regra.

Se a Etapa 2 estiver na main:
- [ ] **Step 1: Migração de novo (HANDOFF §2).** Num commit só: apagar `drizzle/0064_*.sql`, o `drizzle/meta/0064_snapshot.json` e a entrada 64 de `drizzle/meta/_journal.json` (o schema Drizzle fica com a coluna). Merge de `main`. `npm run db:generate` (gera a coluna com o próximo número, depois das da Etapa 2). Conferir do zero com a trava (`db reset` + `db:migrate`).
- [ ] **Step 2: Motivo `dados_para_faturar`** no `src/domain/faturas.ts` da Etapa 2: `MotivoBloqueioFatura += "dados_para_faturar"`, `ROTULO_BLOQUEIO_FATURA.dados_para_faturar = "Faltam dados para faturar"`, `MSG_BLOQUEIO_FATURA.dados_para_faturar = "Faltam dados para faturar"`, `SituacaoParaFaturar.faltas: FaltasParaFaturar`; `motivosParaNaoFaturar` devolve `{ motivo: "dados_para_faturar", detalhe: textoDasFaltas(faltas) }` quando `temFaltas`, **depois** de `venda_a_completar` e antes de `negociacao_a_conferir`; `mensagemDoBloqueio` com detalhe em `dados_para_faturar` = o detalhe. Testes de domínio do spec da Etapa 3 §14 (detalhe e ordem).
- [ ] **Step 3: Leitura** em `motivosDasVendas` (Etapa 2): `faltasDasViagens(leitor, viagemIds, { travar: leitor !== db })` — dentro da transação da fatura, pessoas `for share`, depois de `travarViagem` (ordem: viagem → fatura → pessoas → contador). Não mexer em `emitirFaturaNa` nem `reemitirFaturaNa`. `vendasParaFaturar` recebe o motivo por esse caminho; o selo da fila (Etapa 2) leva a `/clientes/<clienteId>` para este motivo.
- [ ] **Step 4: Setor Comercial do operacional:** conferir que a Etapa 2 já pôs `SETORES_DO_PERFIL.operacional = ["Comercial", "Operacional", "Geral"]`; acrescentar aos testes da Task 7 que o operacional recebe `pre_cadastro` e `dados_para_faturar`.
- [ ] **Step 5: Testes de integração** (spec §14): venda conferida com titular sem CPF, ou passageiro sem passaporte, é recusada por `emitirFatura` com a mensagem "Falta o passaporte de 1 passageiro" e o contador não avança; com os documentos, emite; apagar um passaporte depois da emissão faz `reemitirFatura` recusar; corrida: `salvarCliente` apagando um passaporte em paralelo com `emitirFatura` termina num dos dois resultados coerentes (fatura emitida e passaporte apagado depois, ou recusa). Seed: a venda da Ribeiro aparece na fila com "Faltam dados para faturar" (conferida pelo `fechar` da Etapa 2).
- [ ] **Step 6:** Suítes inteiras, revisão do delta, correções, HANDOFF (só a seção da Etapa 3), commit.

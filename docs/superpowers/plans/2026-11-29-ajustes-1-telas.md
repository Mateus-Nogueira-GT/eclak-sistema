# Ajustes 1 — Ajustes de tela (itens 1 a 5 da call): Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O comercial abre em Viagens (lista agrupada por status, com filtros), Tarefas ganha seletor de viagem, a cotação fala "Comissão" e "Desconto à vista", o topo da viagem mostra os três números e a cotação só aceita fornecedor cadastrado, com atalho de cadastro e comparação lado a lado.

**Architecture:** Regras puras novas em `src/domain` (grupos e filtro da lista, ordem dos fornecedores, menor custo líquido, cotação sem fornecedor, busca sem acento); queries ganham filtros e campos novos montados no servidor; o resto é tela. Sem migração. Um componente cliente novo, `SeletorComBusca`, serve ao filtro de tarefas e ao fornecedor da cotação.

**Tech Stack:** Next.js 16.4 (App Router), React 19.3, Tailwind v4, Drizzle + Supabase local, Zod, Vitest. Nenhuma dependência nova.

**Spec:** `docs/superpowers/specs/2026-11-29-ajustes-1-telas-design.md`. Leia inteiro antes da sua tarefa; os § citados abaixo são dele.

## Decisões (do controlador, para o Mateus conferir)

- **R1. Helpers de teste com fornecedor padrão.** Os helpers locais `cotacao(...)` dos testes de integração (e `tests/helpers/venda.ts`) criam, uma vez por usuário, um fornecedor "Fornecedor Teste" (comissionado, `tipos: ["Operadora"]`) quando o chamador não passa `fornecedorId`. Testes que precisam de "sem fornecedor" passam `fornecedorId: null` de propósito e esperam a recusa. Custo: nenhum para o produto.
- **R2. Margem da versão para a gestão.** Em `aguardando_aprovacao` e `aprovado` (C10), a gestão vê no cartão "Margem líquida" o `resultado.final`/`finalPct` da versão, entregue num campo novo `margemDaVersao` da ficha, montado só para `veCamadaEstrategica`. O resto da camada estratégica (Simulador, Comparação) segue o cálculo atual, como hoje.
- **R3. Valores ao cliente de uma versão** saem de uma função única `valoresAoClienteDaVersao` extraída de `obterProposta` (mesma regra, inclusive o recálculo das versões antigas), usada pela proposta e pela ficha. Assim os três números e o PDF não divergem.
- **R4. Busca sem acento no navegador** por `normalizarBusca(texto)` (NFD, sem diacríticos, minúsculas, sem hífen e espaços para códigos), em `src/domain/busca.ts`, testada.

## Global Constraints

- Leia o guia relevante em `node_modules/next/dist/docs/` antes de escrever código Next (AGENTS.md).
- `comPerfil` é a primeira chamada de toda Server Action; `exigirPerfil` em toda query nova (aqui, `exigirPerfil()` sem lista: só dados cadastrais).
- Dinheiro em centavos `bigint`; na ficha, centavos como texto (formato atual de `referencia`). "Hoje" por `hojeEmCuiaba()`.
- **Consultor e operacional nunca recebem** margem, imposto, taxa da forma, compensação, custo fixo, preço por item, "base do preço" ou totais da comparação, em nenhuma query ou prop de componente cliente (spec §2).
- Sem migração nesta etapa. `cotacoes.fornecedor_id` continua anulável (spec §9.1).
- Não mexer em `/vendas`, `PERFIS_VENDA` nem no fluxo de `/viagens/novo` (Etapas 2 e 3). Em `/viagens/novo` só o título vira "Nova viagem".
- `listarOrcamentos()` chamado sem filtro (chat: `src/server/ia/ferramentas.ts`) devolve exatamente o mesmo de hoje.
- Parâmetros inválidos da URL caem no padrão sem erro.
- Marca: azul `verde` dominante; laranja `terracota` só no preço de apresentação e no menor custo; alerta em `ouro`, nunca vermelho; sem emoji. Reaproveite `src/components/ui.tsx` e `kit.tsx`.
- **Trabalho em paralelo com as Etapas 2 e 3** (outras worktrees): mudanças em `src/components/shell.tsx`, `src/domain/perfis.ts` e `src/app/(app)/viagens/page.tsx` em linhas próprias, sem reformatar o arquivo.
- **Banco compartilhado:** testes de integração, `db:migrate` e seeds só assim:
  `until mkdir /tmp/eclak-db.lock 2>/dev/null; do sleep 30; done; npx supabase db reset && npm run db:migrate && npm run test:integracao -- <arquivos>; rmdir /tmp/eclak-db.lock`
  (falhou no meio: `rmdir /tmp/eclak-db.lock` antes de tentar de novo). Nunca suba nem pare o Supabase. Servidor local só na porta 3001 (`npm run dev -- -p 3001`), com `ANTHROPIC_API_KEY=` vazia; pare só o seu, pelo PID.
- Commits terminam com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Sem push, PR ou merge.

## Review Focus

1. **Consultor abrindo a ficha de uma viagem em cotação:** nenhuma chave de margem/imposto/taxa/compensação/custo no objeto que chega ao `Painel` (só `referencia` com as chaves do spec §8.1). Teste na Task 6.
2. **Viagem `aprovado` com preço informado pelo Diretor diferente da fórmula:** os três números são os do PDF da proposta, não os do cálculo atual. Teste na Task 6.
3. **Cotação antiga sem fornecedor (Paris do seed):** escolher e remover continuam funcionando; salvar de novo exige fornecedor; reenviar é recusado com o nome do serviço. Testes na Task 8.
4. **Link antigo `/tarefas?viagem=ECL-0001` e texto que não é opção do seletor:** continuam filtrando pelo `ilike`. Teste na Task 5.
5. **Filtro de período com `de > ate`, uuid de consultor inválido, data inválida:** ignorados, lista como sem filtro. Testes nas Tasks 2 e 3.

---

### Task 1: Tela inicial e menu

**Files:** Modify `src/domain/perfis.ts:30-34`, `src/components/shell.tsx:14-31` · Test `tests/domain/perfis.test.ts`

**Interfaces — Produces:** `ROTAS_POR_PERFIL[perfil][0]`: consultor e operacional `"/viagens"`; fin_operacional `"/financeiro/lancamentos"`; diretor e fin_estrategico `"/visao-geral"`.

- [ ] **Step 1: Teste que falha** — `it("tela inicial por perfil")`: `expect(ROTAS_POR_PERFIL.consultor[0]).toBe("/viagens")`, idem operacional; `fin_operacional[0]` `"/financeiro/lancamentos"`; `diretor[0]` e `fin_estrategico[0]` `"/visao-geral"`; `podeAcessar("fin_operacional", "/financeiro/caixa")` continua `true` e `podeAcessar("fin_operacional", "/clientes")` continua `true`.
- [ ] **Step 2:** `npx vitest run tests/domain/perfis.test.ts` → FAIL.
- [ ] **Step 3:** Em `perfis.ts`, consultor e operacional trocam a posição de `/clientes` e `/viagens`; fin_operacional ganha `"/financeiro/lancamentos"` como primeiro item (o resto da lista igual). Em `shell.tsx`, Comercial = `Viagens`, `Clientes`, `Fechamento da venda` (nessa ordem); Operação = `Tarefas`, `Roteiros`, `Dailies`, `Fornecedores` (spec §5.1, §12.6).
- [ ] **Step 4:** `npx vitest run tests/domain/perfis.test.ts tests/domain/proxy-caminhos.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-1): viagens como tela inicial do comercial`.

### Task 2: Domínio da lista de viagens e da busca

**Files:** Modify `src/domain/viagens.ts` · Create `src/domain/busca.ts` · Test `tests/domain/viagens.test.ts`, `tests/domain/busca.test.ts`

**Interfaces — Produces:**
```ts
// viagens.ts
export const GRUPOS_VIAGENS: StatusOrcamento[]; // ["em_edicao","devolvido","aguardando_aprovacao","aprovado","vendida"]
export function agruparViagens<T extends { status: StatusOrcamento; inicio: string; codigo: string }>(lista: T[]): { status: StatusOrcamento; itens: T[] }[]; // só grupos com itens, na ordem de GRUPOS_VIAGENS; itens por inicio asc, depois codigo
export type FiltroListaViagens = { busca?: string; status?: StatusOrcamento; consultorId?: string; de?: string; ate?: string; incluirConciliadas: boolean };
export function filtroDaListaDeViagens(sp: Record<string, string | string[] | undefined>): FiltroListaViagens; // lê busca, status, consultor, de, ate, encerradas=1
// busca.ts
export function normalizarBusca(t: string): string;          // NFD sem diacríticos, minúsculas, trim
export function casaBusca(termo: string, ...campos: string[]): boolean; // termo vazio = true; compara normalizado; para códigos, também sem "-", "ECL" e espaços ("ecl147" e "0147-01" casam "ECL-0147-01")
```

- [ ] **Step 1: Testes que falham** — `agruparViagens`: ordem dos grupos segue `GRUPOS_VIAGENS` mesmo com a entrada embaralhada; dentro do grupo `inicio` asc e empate por `codigo`; status sem item não aparece. `filtroDaListaDeViagens`: `{status:"xx"}` → sem status; `{consultor:"nao-uuid"}` → sem consultorId; `{de:"2027-13-01"}` → sem de; `{de:"2027-05-01", ate:"2027-04-01"}` → sem de e sem ate; `{}` → `incluirConciliadas: false`; `{encerradas:"1"}` → `true`; arrays usam o primeiro valor. `casaBusca`: `("ribeiro", "Família Ribeiro")` true; `("familia", "Família Ribeiro")` true; `("ecl147", "ECL-0147-01")` true; `("0147-01", "ECL-0147-01")` true; `("paris", "Família Ribeiro")` false; `("", "x")` true.
- [ ] **Step 2:** `npx vitest run tests/domain/viagens.test.ts tests/domain/busca.test.ts` → FAIL.
- [ ] **Step 3:** Implementar. Datas por `dataReal` (`src/domain/clientes-entrada.ts`); uuid pela mesma regex usada em `ehUuid`.
- [ ] **Step 4:** Mesmos testes → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-1): grupos, filtro e busca da lista de viagens`.

### Task 3: Filtros de `listarOrcamentos` e `consultoresDasViagens`

**Files:** Modify `src/server/queries/viagens.ts:277-330` · Test `tests/integracao/viagens.test.ts` (describe novo `"lista de viagens: filtros"`)

**Interfaces — Consumes:** `FiltroListaViagens` (Task 2). **Produces:**
```ts
listarOrcamentos(filtro?: { busca?: string; status?: StatusOrcamento; consultorId?: string; de?: string; ate?: string; incluirConciliadas?: boolean }): Promise<OrcamentoLista[]> // incluirConciliadas padrão true
consultoresDasViagens(): Promise<{ id: string; nome: string }[]> // exigirPerfil(); distintos de viagens não excluídas, inclui inativos, por nome
```

- [ ] **Step 1: Testes que falham** (dois consultores A e B, viagens com datas conhecidas, uma vendida conciliada por update direto de `conciliada_em`): por `consultorId` só as de A; `de/ate` por sobreposição — viagem 10–20/05 entra com `de=2027-05-20` e com `ate=2027-05-10`, sai com `de=2027-05-21`; só `de` e só `ate`; `incluirConciliadas:false` tira a conciliada e mantém vendida não conciliada; combinado com `busca`; `listarOrcamentos()` sem filtro devolve os mesmos ids na mesma ordem que antes (inclui a conciliada); `consultoresDasViagens` inclui um consultor desativado depois de criar viagem e não inclui quem não tem viagem.
- [ ] **Step 2:** Rodar com a trava: `… npm run test:integracao -- tests/integracao/viagens.test.ts` → FAIL.
- [ ] **Step 3:** Implementar as condições do spec §5.2 (período por sobreposição; `de > ate` ignora os dois; uuid inválido ignorado; conciliadas: `not (status = 'vendida' and conciliada_em is not null)`). Ordem e colunas não mudam.
- [ ] **Step 4:** Mesmo comando → PASS (inclui os testes antigos do arquivo e `tests/integracao/chat-leitura.test.ts`).
- [ ] **Step 5:** Commit `feat(ajustes-1): filtros da lista de viagens`.

### Task 4: Tela `/viagens`

**Files:** Modify `src/app/(app)/viagens/page.tsx`, `src/app/(app)/viagens/filtros.tsx`, `src/app/(app)/viagens/novo/page.tsx:28,44`

**Interfaces — Consumes:** `filtroDaListaDeViagens`, `agruparViagens`, `GRUPOS_VIAGENS` (Task 2); `listarOrcamentos`, `consultoresDasViagens` (Task 3).

- [ ] **Step 1:** Página: título "Viagens" e subtítulo "<n> viagens"/"1 viagem"; botão principal "Nova viagem" (`bg-verde`, ícone `Plus`) para `/viagens/novo`; vazio "Nenhuma viagem encontrada." com link "Criar nova viagem"; um bloco por grupo com título em caixa alta e contagem ("EM EDIÇÃO · 4"), grupo vazio só aparece quando é o status filtrado ("Nenhuma viagem neste status"); tabela de cada grupo igual à de hoje (colunas da gestão só com `estrategico`), `overflow-x-auto`. No grupo "Vendida", a coluna Status mostra `statusViagem.rotulo`.
- [ ] **Step 2:** `Filtros`: busca "Código ou cliente" (envio ao Enter ou ao sair), Status ("Todos" + 5), Consultor ("Todos" + lista), "de" e "até" (datas), caixa "Incluir concluídas" (`encerradas=1`), "Limpar filtros". Cada mudança grava a URL.
- [ ] **Step 3:** `/viagens/novo`: título "Nova viagem" nas duas linhas citadas. Nada mais nessa página.
- [ ] **Step 4:** `npm run lint && npm run typecheck` → sem erro.
- [ ] **Step 5:** Verificação na tela (porta 3001, seed carregado com a trava): `/` como consultor cai em `/viagens`; cada filtro muda a URL e o resultado; recarregar mantém; 390 px sem rolagem da página (só a tabela rola). Commit `feat(ajustes-1): lista de viagens agrupada por status`.

### Task 5: `SeletorComBusca` e o filtro de viagem em Tarefas

**Files:** Create `src/components/seletor-com-busca.tsx` · Modify `src/server/queries/operacao.ts:334-371`, `src/app/(app)/tarefas/page.tsx`, `src/app/(app)/tarefas/lista.tsx:90-107` · Test `tests/integracao/tarefas.test.ts` (describe novo `"filtro por viagem"`)

**Interfaces — Consumes:** `casaBusca` (Task 2). **Produces:**
```ts
// seletor-com-busca.tsx ("use client")
export type OpcaoSeletor = { valor: string; rotulo: string; busca: string[]; grupo?: string };
export function SeletorComBusca(p: { opcoes: OpcaoSeletor[]; valor: string | null; textoLivre?: string; aoEscolher(valor: string | null): void;
  vazio?: string; placeholder?: string; acao?: { rotulo: string; aoEscolher(texto: string): void }; id?: string; invalido?: boolean }): JSX.Element
// operacao.ts
viagensComTarefas(): Promise<{ id: string; codigo: string; cliente: string; destino: string; inicio: string }[]> // vendidas não excluídas com ≥1 tarefa não excluída, inicio desc
```
`SeletorComBusca`: `role="combobox"`, `aria-expanded`, `aria-controls`, `listbox` com grupos (`role="group"` + rótulo), setas/Enter/Esc, `vazio` vira a primeira opção (valor `null`), `acao` é a última linha e também aparece quando nada casa (recebe o texto digitado); `textoLivre` mostra um valor que não está nas opções. Sem biblioteca.

- [ ] **Step 1: Testes que falham** — `listarTarefas({ visao: "todas", situacao: "abertas", viagem })`: `"ECL-0001"` (código parcial, link antigo) traz as tarefas da viagem; `"ribeiro"` e `"RIBEIRÓ"` (nome do cliente sem acento/caixa) também; `"inexistente"` → `[]`. `viagensComTarefas()` não traz viagem vendida sem tarefa nem viagem em cotação; ordem por `inicio` desc; chaves exatamente `id, codigo, cliente, destino, inicio`.
- [ ] **Step 2:** Com a trava: `… -- tests/integracao/tarefas.test.ts` → FAIL.
- [ ] **Step 3:** `listarTarefas`: o `viagem` casa código **ou** `extensions.unaccent(clientes.grupo) ilike extensions.unaccent('%…%')` (mesmo escape de hoje); comentário de `FiltroTarefas.viagem` atualizado. Criar `viagensComTarefas` e o componente.
- [ ] **Step 4:** Tela (spec §6.2): seletor com "Todas as viagens" + opções "ECL-0147-01 · Família Ribeiro · Itália · 14/08/2027"; escolher grava `?viagem=<código>&visao=todas`; acima da tabela "Tarefas da viagem <código> · <cliente>" e link "Abrir a viagem" (`/viagens/<id>/tarefas`); "Todas as viagens" tira `viagem`; texto da URL fora das opções aparece como `textoLivre`.
- [ ] **Step 5:** Mesmo teste → PASS; `npm run lint && npm run typecheck`; na tela, escolher a Família Ribeiro digitando "ribeiro", recarregar mantém o filtro. Commit `feat(ajustes-1): seletor de viagem em tarefas`.

### Task 6: Os três números na ficha (dados)

**Files:** Modify `src/server/queries/viagens.ts:131-135, 455-480, 720-780` · Test `tests/integracao/viagens.test.ts` (describe novo `"três números"`)

**Interfaces — Produces:**
```ts
export function valoresAoClienteDaVersao(ver: VersaoLinha, regrasDaVersao: () => Promise<Regras>): Promise<{ preco: bigint; taxaServico: bigint; precoCliente: bigint; porPessoa: bigint; forma: string }> // R3: extraído de obterProposta, que passa a usá-la
FichaPrecificacao.referencia: { forma: string; precoCliente: string; porPessoa: string; precoPacote: string; taxaServico: string;
  opcoes: { rotulo: string; precoPacote: string; precoCliente: string; porPessoa: string }[]; origem: "calculo" | "versao"; numeroVersao: number | null } | null
FichaPrecificacao.margemDaVersao?: { final: string; finalPct: string } // R2: só veCamadaEstrategica e origem "versao"
```
Regras: `em_edicao`/`devolvido` → do cálculo atual (`porForma[FORMA_REFERENCIA]`; `opcoes` = `INDICES_FORMAS_PROPOSTA` na ordem, `porPessoa` por opção com o mesmo `arredondar`); `aguardando_aprovacao` → a versão `aguardando` mais recente; `aprovado` → `viagens.versao_aprovada_id`; nesses dois, `opcoes: []`, `origem: "versao"`, `numeroVersao` = número da versão. `precoPacote` = P; `taxaServico` = dias × taxa por dia.

- [ ] **Step 1: Testes que falham** — como consultor e como operacional numa viagem em edição: `estrategico` e `margemDaVersao` ausentes; `Object.keys(referencia).sort()` igual às 8 chaves; cada opção só com as 4 chaves; 4 opções, rótulos sem "6x com antecipação"; `referencia.precoPacote` igual ao `estrategico.precificacao.porForma[2].preco` lido como Diretor; percorrendo o objeto inteiro da ficha (função recursiva no teste), nenhuma chave é `margemLiquida`, `margemLiquidaPct`, `imposto`, `taxaPct`, `taxas`, `compensacao`, `custo`, `custoAVista`, `final` ou `finalPct` (as chaves que a ficha já entrega hoje ao consultor continuam permitidas). Viagem enviada (`aguardando_aprovacao`) e depois aprovada **com preço informado pelo Diretor diferente da fórmula**: `precoCliente`, `porPessoa`, `forma` e `taxaServico` iguais aos de `obterProposta` (aprovada) e `origem: "versao"`, `opcoes: []`; como Diretor, `margemDaVersao.finalPct` igual ao `resultado.finalPct` da versão.
- [ ] **Step 2:** Com a trava: `… -- tests/integracao/viagens.test.ts` → FAIL.
- [ ] **Step 3:** Implementar; `obterProposta` passa a chamar `valoresAoClienteDaVersao` (sem mudar o que devolve).
- [ ] **Step 4:** Mesmo comando + `tests/integracao/aprovacoes.test.ts` + `tests/domain/proposta-pagina.test.tsx` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-1): preço do pacote e preço de apresentação na ficha`.

### Task 7: Os três números na tela e os textos da cotação

**Files:** Modify `src/app/(app)/viagens/[id]/painel.tsx:140-205`, `src/app/(app)/viagens/[id]/analises.tsx:102-126`, `src/app/(app)/viagens/[id]/vendas.tsx:298-299`

**Interfaces — Consumes:** `referencia`, `margemDaVersao` (Task 6).

- [ ] **Step 1:** Primeira fileira do painel (spec §8.2): "Preço do pacote", "Margem líquida" (só gestão: % grande, R$, `Semaforo` atual, `SoGestao`; em origem "versao" usa `margemDaVersao`), "Preço de apresentação" (`precoCliente` em `text-terracota`, por pessoa, lista das opções ou "Forma da proposta: <forma>"). Com origem "versao": legenda "Valores da V<n> enviada ao Diretor" ou "Valores da V<n> aprovada". Grade `lg:grid-cols-3` (gestão) / `lg:grid-cols-2`. Sem item: "A definir"; erro: "Indisponível".
- [ ] **Step 2:** Botão `fantasma` "Ver detalhamento" com `aria-expanded`, fechado por padrão: taxa de serviço (dias × valor) e por pessoa para todos; Compensação e Custo fixo pago para a gestão. `PROXIMO_PASSO` vira faixa abaixo da fileira para consultor e operacional. Textos do spec §7: `painel.tsx:202` "O preço é calculado pelo sistema e conferido pelo Diretor."; `vendas.tsx:298-299` "Comissão" e "Desconto à vista".
- [ ] **Step 3:** Simulador: abre com "(=) Preço do pacote", "(=) Margem líquida (R$ e %)" e "Preço apresentado ao cliente"; "Mostrar o cálculo completo" abre as demais linhas, com os mesmos números de hoje.
- [ ] **Step 4:** `npm run lint && npm run typecheck`; na tela (porta 3001): consultor vê dois cartões e, em "Ver código-fonte", nenhuma margem; Diretor vê três, detalhamento e Simulador recolhido; 390 px em uma coluna.
- [ ] **Step 5:** Commit `feat(ajustes-1): três números no topo da viagem`.

### Task 8: Fornecedor obrigatório na cotação e no envio

**Files:** Modify `src/domain/viagens-entrada.ts:156-160`, `src/domain/aprovacoes.ts`, `src/server/actions/aprovacoes.ts:98-140, 189-215`, `tests/helpers/venda.ts:57`, helpers `cotacao` locais de `tests/integracao/{viagens,aprovacoes,vendas,avisos,avisos-extracao,paineis}.test.ts` · Test `tests/domain/aprovacoes.test.ts`, `tests/integracao/viagens.test.ts`, `tests/integracao/aprovacoes.test.ts`, `tests/integracao/vendas.test.ts`

**Interfaces — Produces:**
```ts
// aprovacoes.ts (domínio)
export function itensComCotacaoSemFornecedor(itens: ItemLido[]): string[]; // serviços de itens não automáticos com cotação ativa sem fornecedorId ou com fornecedorExcluido; aéreo conta; excluído vira "<serviço> (fornecedor excluído do cadastro)"
export const MSG_SEM_FORNECEDOR = (servicos: string[]) => `Escolha o fornecedor cadastrado das cotações de: ${servicos.join(", ")}.`;
CotacaoLida.fornecedorExcluido: boolean // novo; lerItens lê fornecedores.excluido_em
```

- [ ] **Step 1: Testes que falham** — domínio: item automático sem fornecedor não conta; aéreo sem fornecedor conta; fornecedor excluído conta com o sufixo; item sem cotação não conta. Integração: `salvarCotacao` sem `fornecedorId` (criação, e edição de cotação antiga inserida direto sem fornecedor) → `campos.fornecedorId === "Escolha um fornecedor cadastrado"`; fornecedor excluído → `FORNECEDOR_NAO_ENCONTRADO`; taxa automática continua nascendo sem fornecedor; `escolherCotacao` e `removerCotacao` em cotação antiga sem fornecedor continuam ok; `enviarParaAprovacao` recusa com `MSG_SEM_FORNECEDOR(["Passeio"])` (cotação inserida direto), também para aéreo e para fornecedor excluído depois de cotado, sem criar versão; sem nada disso, envia como hoje. `vendas.test.ts:248` (aéreo sem fornecedor) passa a esperar a recusa; `vendas.test.ts:386-387` ganham fornecedor.
- [ ] **Step 2:** Com a trava, os quatro arquivos → FAIL.
- [ ] **Step 3:** `cotacaoSchema.fornecedorId`: `z.string({ error: "Escolha um fornecedor cadastrado" }).regex(UUID, "Escolha um fornecedor cadastrado")`. `lerItens` ganha `fornecedorExcluido`; `enviarParaAprovacao` chama `itensComCotacaoSemFornecedor` logo depois de `lerItens` e recusa com `Desfazer`. **Não** mexer em `itensDoSnapshot`. Helpers de teste conforme R1.
- [ ] **Step 4:** Com a trava, a suíte de integração inteira e `npx vitest run` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-1): cotação só com fornecedor cadastrado`.

### Task 9: Seletor de fornecedor e atalho "Cadastrar fornecedor"

**Files:** Modify `src/domain/fornecedores.ts`, `src/app/(app)/viagens/[id]/formularios.tsx:12, 120-195`, `src/app/(app)/viagens/[id]/page.tsx:96,136` · Test `tests/domain/fornecedores.test.ts` (novo), `tests/integracao/fornecedores.test.ts`

**Interfaces — Consumes:** `SeletorComBusca` (Task 5). **Produces:**
```ts
export const SERVICO_DO_ITEM: Record<TipoItem, TipoServico>; // mesmo nome, exceto Passeio → "Passeio guiado"
export function ordenarFornecedoresParaItem<T extends { nome: string; tipos: TipoServico[] }>(tipoItem: TipoItem, lista: T[]): { paraOItem: T[]; outros: T[] }; // paraOItem: tipos inclui SERVICO_DO_ITEM[tipo] ou "Operadora"; cada grupo por nome (localeCompare pt-BR)
FornecedorOpcao = { id; nome; comissaoPct; tarifaFixa; tipos: TipoServico[]; cidade: string | null }
```

- [ ] **Step 1: Testes que falham** — `SERVICO_DO_ITEM.Passeio === "Passeio guiado"`, `Hotelaria === "Hotelaria"`; `ordenarFornecedoresParaItem("Hotelaria", …)`: hotel e operadora em `paraOItem`, transfer em `outros`, ordem por nome com acento. Integração: `salvarFornecedor` com só nome, tipos, modalidade, cidade e comissão grava a auditoria `criar` (como no cadastro).
- [ ] **Step 2:** `npx vitest run tests/domain/fornecedores.test.ts` e, com a trava, `-- tests/integracao/fornecedores.test.ts` → FAIL.
- [ ] **Step 3:** Implementar o domínio. No formulário, o `Select` vira `SeletorComBusca` sem opção vazia, com grupos "Para <tipo>" e "Outros fornecedores", busca por nome e cidade; escolher preenche comissão (e tarifa no aéreo) como hoje. `acao` "+ Cadastrar fornecedor" abre, dentro do mesmo formulário, o painel "Novo fornecedor" (nome = texto buscado, tipo do item marcado, modalidade obrigatória, cidade do item, comissão) que chama `salvarFornecedor`; com `ok`, o novo entra na lista local já selecionado, comissão preenchida, `router.refresh()`, e a mensagem "Fornecedor cadastrado. Complete contato e plantão em Fornecedores quando puder." com link. O estado da cotação (moeda, valor, desconto) não é tocado. Cotação cujo fornecedor foi excluído mostra "<nome> (excluído do cadastro)".
- [ ] **Step 4:** Testes → PASS; `npm run lint && npm run typecheck`; na tela, digitar valor, cadastrar fornecedor pelo atalho, salvar a cotação: o valor digitado continua lá e a cotação sai com o fornecedor novo.
- [ ] **Step 5:** Commit `feat(ajustes-1): seletor de fornecedor com cadastro rápido`.

### Task 10: Comparação lado a lado com o menor custo líquido

**Files:** Modify `src/domain/precificacao.ts`, `src/app/(app)/viagens/[id]/analises.tsx:34-100, 161-162`, `src/app/(app)/viagens/[id]/vendas.tsx:22-29, 318` · Test `tests/domain/precificacao.test.ts`

**Interfaces — Produces:**
```ts
export function menoresCustosLiquidos(cotacoes: { id: string; item: ItemCalc }[]): Set<string>; // vazio com menos de 2 cotações; empate = todas as empatadas; compara custoLiquido (valorBrl)
```

- [ ] **Step 1: Testes que falham** — uma cotação → `Set` vazio; duas com custos diferentes → só a menor; empate → as duas; desconto à vista que faria a outra ganhar no custo à vista não muda o vencedor; moeda estrangeira compara pelo `valorBrl`.
- [ ] **Step 2:** `npx vitest run tests/domain/precificacao.test.ts` → FAIL.
- [ ] **Step 3:** Implementar (spec §9.5): um bloco por item, cartões em grid (`minmax(220px,1fr)`), cada um com fornecedor e cidade, valor na moeda, valor em reais, Comissão, Desconto à vista, Custo líquido (ajuda "Valor em reais menos a comissão.") e Custo à vista (ajuda "Se a ECLAK pagar à vista."); "Escolhida" ou botão "Escolher" (só orçamento editável). Menor custo: borda 2 px `terracota`, número em `terracota`, rótulo "Menor custo". Só gestão: marca "Base do preço" (ponto `ouro`), venda e preço do item, e o rodapé com os três totais. Subtítulo do spec §7 por perfil. Cotação sem fornecedor: "Sem fornecedor" com ponto `ouro` (aqui e em `vendas.tsx:318`). `custosDaCotacao` (vendas.tsx) perde o comentário "só com a camada estratégica".
- [ ] **Step 4:** Teste → PASS; `npm run lint && npm run typecheck`; na tela, como consultor e como Diretor, a comparação de um item com três cotações e o Paris do seed com "Sem fornecedor".
- [ ] **Step 5:** Commit `feat(ajustes-1): comparação de cotações lado a lado`.

### Task 11: Documentação e verificação final

**Files:** Modify `docs/HANDOFF.md` (§2 tabela de branches, §4 Perfis e acesso, seção nova "Etapa 1 — Ajustes de tela", §6 decisão superada)

- [ ] **Step 1:** HANDOFF: linha `claude/ajustes-1-telas` na tabela; em §4, as telas iniciais por perfil; seção "Etapa 1 — Ajustes de tela" com o que entrega e as decisões C9–C15 e R1–R4; em §6, "Clientes é a tela inicial de todos os perfis" marcada como superada (29/11/2026).
- [ ] **Step 2:** `npm run lint && npm run typecheck && npm test` → verde; com a trava, `npx supabase db reset && npm run db:migrate && npm run test:integracao` (suíte inteira) → verde; depois `npm run seed:local` dentro da mesma trava.
- [ ] **Step 3:** Na tela (porta 3001, 1440 e 390 px, console sem erro): `/` como os cinco perfis do seed; `/viagens` com cada filtro e URL compartilhada; `/tarefas` pela Família Ribeiro; viagem em cotação como consultor e como Diretor; atalho de fornecedor; comparação; Paris com "Sem fornecedor" e a recusa no reenvio.
- [ ] **Step 4:** Commit `docs(ajustes-1): HANDOFF da etapa 1`.

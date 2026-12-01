# Correções da revisão geral dos ajustes da call: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fechar os cinco achados da revisão geral da `main` em `792dbe6`, sem mudar nenhuma regra que funciona.

**Architecture:** São cinco correções pequenas e independentes, cada uma com o teste que reproduz o defeito antes. As regras puras ficam em `src/domain`, e a leitura e as recusas ficam em `src/server`. Não há migração.

**Tech Stack:** Next.js 16 (App Router; todo export de arquivo "use server" é endpoint), TypeScript, Drizzle + Postgres (Supabase local), Zod, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-ajustes-revisao-geral-design.md`. Ler antes de começar. Os relatórios da revisão, com os cenários, estão citados lá.

## Global Constraints

- Branch `claude/ajustes-revisao-geral`, worktree `/Users/mateusnascimentonogueiradasilva/orca/workspaces/eclak-sistema/ajustes-revisao-geral`, a partir da `main` local em `792dbe6`. Nada de push, merge na `main` ou deploy.
- Dinheiro em bigint centavos. Linha paga nunca muda.
- Consultor e operacional nunca recebem margem, custo, taxa, parcela, pagamento nem a situação "conciliada".
- Toda recusa vem antes de qualquer escrita. Escrita sensível é auditada na mesma transação.
- Domínio: `npm test`. **Nunca** `npx vitest run` puro.
- Integração sempre com a trava, e nunca remova uma trava que não é sua:
  `until mkdir /tmp/eclak-db.lock 2>/dev/null; do sleep 30; done; npx supabase db reset && npm run db:migrate && npm run test:integracao -- <arquivos>; rmdir /tmp/eclak-db.lock`
- Nunca subir nem parar o Supabase ou o Docker.
- Texto da R1 para consultor e operacional, exato: `Esta viagem não aceita mais negociação. Fale com o financeiro.`
- Texto da recusa do item 5, exato: `Venda no cartão do fornecedor precisa de pelo menos uma cotação com fornecedor cadastrado. Ajuste as cotações antes de fechar.`
- Commits em pt-BR no padrão `fix(revisao-geral): …`, terminando com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- **Fornecedor excluído com a cotação vendida trocada de valor (não só a forma):** a conta paga continua (classe "valores", nunca "troca"), e não nasce reembolso.
- **Fornecedor excluído numa cotação nova dentro da negociação:** continua recusado.
- **R1 no envio da negociação, além da abertura:** o caminho `enviarParaAprovacao` → `mensagemDaRecusa(recusas[0], estrategico)` também dá o texto genérico ao comercial.
- **Fatura cancelada e depois reemitida como nova fatura, desatualizada de novo:** a pendência volta a aparecer, porque segue a fatura ativa, não a cancelada.
- **Venda em cartão direto com uma cotação com fornecedor e outra sem:** o aceite passa (a regra é "pelo menos uma").

---

### Task 1: R1 por perfil (item 2)

**Files:**
- Modify: `src/domain/negociacao.ts` (`mensagemDaRecusa`, caso `"R1"`)
- Modify: `src/server/vendas/negociacao.ts:83` (`abrirNegociacaoNa`)
- Test: `tests/domain/negociacao.test.ts` (`describe("mensagemDaRecusa (§6.7, N12)")`), `tests/integracao/negociacoes.test.ts` (constante `R1`, linha 74, e o teste da linha 196), `tests/integracao/inventario-acesso.test.ts`

**Interfaces:**
- Produces: `mensagemDaRecusa({ codigo: "R1" }, false)` → texto genérico; com `true` → o texto atual.

- [ ] **Step 1: Testes que falham.**
  - Domínio: `mensagemDaRecusa({ codigo: "R1" }, false)` é `"Esta viagem não aceita mais negociação. Fale com o financeiro."`, e com `true` é `"Viagem conciliada: a negociação depende do Diretor desfazer a conciliação."`.
  - Integração (`negociacoes.test.ts:196`): o consultor recebe o texto genérico ao registrar a negociação numa viagem conciliada, e o Diretor recebe o texto atual. Separar as constantes em `R1_COMERCIAL` e `R1_ESTRATEGICO`.
  - `inventario-acesso.test.ts`: consultor e operacional chamam `registrarNegociacao` numa viagem conciliada, e a resposta passa pelo mesmo verificador de texto (linha 83) que rejeita `/conciliad/i`.
- [ ] **Step 2:** Rodar `npm test` e a integração dos dois arquivos com a trava. Esperado: FAIL nos novos casos.
- [ ] **Step 3: Implementar.**
  - Em `mensagemDaRecusa`, o caso R1 passa a depender de `estrategico`.
  - Em `abrirNegociacaoNa`, ler o perfil de quem pede uma vez, antes da R1, e usar `veCamadaEstrategica` na R1 e na R2.
  - O envio (`src/server/actions/aprovacoes.ts:103`) já passa `estrategico` e não muda.
- [ ] **Step 4:** Rodar os mesmos testes. Esperado: PASS.
- [ ] **Step 5:** Commit `fix(revisao-geral): recusa da viagem conciliada sem citar a conciliação ao comercial`.

### Task 2: Fornecedor excluído na cotação já vendida (item 1)

**Files:**
- Modify: `src/domain/aprovacoes.ts:189` (`itensComCotacaoSemFornecedor`)
- Modify: `src/server/vendas/montar-versao.ts:79-82`
- Modify: `src/server/actions/viagens.ts:450-456` (`salvarCotacao`, checagem do fornecedor)
- Test: `tests/domain/aprovacoes.test.ts` (`describe("itensComCotacaoSemFornecedor")`), `tests/integracao/aplicar-versao.test.ts`

**Interfaces:**
- Produces: `itensComCotacaoSemFornecedor(itens: ItemLido[], toleradas?: ReadonlySet<string>): string[]`. `toleradas` traz pares `` `${cotacaoId}:${fornecedorId}` ``. Uma cotação com `fornecedorExcluido` cujo par está em `toleradas` não conta. Sem `toleradas`, o comportamento é o de hoje.

- [ ] **Step 1: Testes que falham.**
  - Domínio:
    - cotação com fornecedor excluído e o par em `toleradas` → `[]`;
    - o mesmo id de cotação com outro fornecedor, ou um par ausente → `["<serviço> (fornecedor excluído do cadastro)"]`;
    - cotação sem fornecedor continua recusada mesmo com `toleradas`.
  - Integração (`aplicar-versao.test.ts`), usando os auxiliares de `tests/helpers/negociacao.ts`:
    1. vender e pagar a conta do hotel;
    2. o Diretor exclui o fornecedor do hotel (`excluirFornecedor`);
    3. o consultor registra a negociação e **edita o valor da cotação vendida** sem trocar o fornecedor (`salvarCotacao` aceita);
    4. enviar, o Diretor aprova e a versão é aplicada.
    - Esperado: a conta do hotel continua a mesma (não é retirada), não existe pendência de reembolso, e a diferença de valor segue a regra da classe "valores".
  - Segundo caso: uma cotação **nova**, com outro fornecedor excluído, na mesma negociação → `salvarCotacao` recusa com `FORNECEDOR_NAO_ENCONTRADO`, como hoje.
- [ ] **Step 2:** Rodar. Esperado: FAIL.
- [ ] **Step 3: Implementar.**
  - Em `montar-versao.ts`, com `vigente` presente (negociação depois da venda), montar `toleradas` a partir de `(vigente.snapshot as Snapshot).itens.flatMap(i => i.cotacoes)` e passar para `itensComCotacaoSemFornecedor`.
  - Em `salvarCotacao`, quando `cotacaoId` existe e o `fornecedorId` enviado é igual ao da cotação gravada, pular a checagem de exclusão. Fazer isso só com a viagem vendida em negociação; antes da venda, nada muda.
  - Ler a cotação atual dentro da transação, já travada.
- [ ] **Step 4:** Rodar `npm test` e a integração de `aplicar-versao.test.ts` e `aprovacoes.test.ts` com a trava. Esperado: PASS.
- [ ] **Step 5:** Commit `fix(revisao-geral): fornecedor excluído não força a troca da cotação já vendida`.

### Task 3: Pendência de fatura desatualizada relida (item 3)

**Files:**
- Modify: `src/server/queries/negociacoes.ts:446-448` (e quem conta as pendências da linha, que usa o mesmo auxiliar)
- Consumes: `situacaoAtualDasVendas(leitor, vendaIds)` (`src/server/financeiro/faturas.ts:55`), `retratoMudou(retrato, atual)` (`src/domain/faturas.ts:161`)
- Test: `tests/integracao/negociacoes.test.ts`

- [ ] **Step 1: Testes que falham.** Em todos os casos, a contagem de pendências da linha na lista acompanha o detalhe.
  - (a) Fatura ativa e V2 que muda o total: a pendência `fatura_desatualizada` aparece (o comportamento de hoje continua).
  - (b) A mesma V2 com a fatura cancelada (`cancelarFatura`) antes de conferir: a pendência some.
  - (c) Fatura ativa e V2 que muda só passageiros: não há pendência.
  - Ajustar a asserção da linha 1080, que hoje depende de `aplicacao.faturaEmitida`, para a regra nova.
- [ ] **Step 2:** Rodar. Esperado: FAIL em (b) e (c).
- [ ] **Step 3: Implementar.**
  - Ao montar as pendências, ler a fatura ativa da venda (`cancelada_em IS NULL`) e mostrar a pendência só se `retratoMudou(fatura.dados, atual)` for verdadeiro.
  - Na lista, uma leitura em lote para todas as vendas, sem consulta por linha.
- [ ] **Step 4:** Rodar. Esperado: PASS.
- [ ] **Step 5:** Commit `fix(revisao-geral): pendência de fatura desatualizada segue a fatura ativa`.

### Task 4: Ficha do cliente sem viagem que não aceita negociação (item 4)

**Files:**
- Modify: `src/server/queries/clientes.ts:239-250` (`foraDaViagem`)
- Test: `tests/integracao/clientes.test.ts` (`describe("foraDaViagem: só pessoa nova depois da venda")`, linha 557)

- [ ] **Step 1: Testes que falham.** Partir do cenário da linha 548, em que a pessoa aparece fora da viagem.
  - Com a viagem conciliada (`conciliada_em` preenchido), `foraDaViagem` dá `[]`.
  - Com a venda em cartão direto (parcela `cartao_fornecedor` não cancelada), também dá `[]`.
- [ ] **Step 2:** Rodar. Esperado: FAIL.
- [ ] **Step 3: Implementar.**
  - Acrescentar `isNull(viagens.conciliadaEm)` ao filtro.
  - Excluir as viagens com parcela `cartao_fornecedor` não cancelada, com a mesma regra de `vendaCartaoDireto`, num `NOT EXISTS` ou num filtro em lote.
- [ ] **Step 4:** Rodar. Esperado: PASS.
- [ ] **Step 5:** Commit `fix(revisao-geral): ficha do cliente não sugere negociação recusada`.

### Task 5: Aceite em cartão direto sem fornecedor (item 5)

**Files:**
- Modify: `src/server/financeiro/venda.ts` (`lancarVendaNa`, depois de `contasDoSnapshot`, antes do primeiro `insert`)
- Test: `tests/integracao/vendas.test.ts` (perto do caso com `cartao_fornecedor`, linha 357)

- [ ] **Step 1: Testes que falham.**
  - Versão aprovada com forma `{ tipo: "cartao_fornecedor", parcelas: 1 }` e todas as cotações escolhidas sem fornecedor, gravadas direto no banco como uma versão anterior à Etapa 4. `fecharVenda` → `{ ok: false, erro: <texto exato da recusa> }`, sem `vendas`, parcelas ou contas gravadas.
  - Uma cotação com fornecedor e outra sem: o aceite passa.
- [ ] **Step 2:** Rodar. Esperado: FAIL.
- [ ] **Step 3: Implementar.** Se `forma.tipo === "cartao_fornecedor"` e `contas.every((c) => c.fornecedorId === null)`, `throw new Desfazer(falha(MSG_CARTAO_SEM_FORNECEDOR))`, no mesmo padrão do `MSG_PARCELAS` acima.
- [ ] **Step 4:** Rodar. Esperado: PASS.
- [ ] **Step 5:** Commit `fix(revisao-geral): aceite em cartão direto exige uma cotação com fornecedor`.

### Task 6: HANDOFF e verificação final

**Files:**
- Modify: `docs/HANDOFF.md`, na seção dos ajustes da call: um parágrafo "Revisão geral (01/12/2026)" com os cinco itens, a decisão A do item 2, a ideia B do item 1 deixada de fora e o teste intermitente por tempo-limite.

- [ ] **Step 1:** Escrever o parágrafo.
- [ ] **Step 2:** `npm run lint`, `npm run typecheck` e `npm test`. Esperado: limpos e todos passando.
- [ ] **Step 3:** Integração completa com a trava (`npm run test:integracao` sem argumentos). Esperado: todos passando. Um tempo-limite isolado se confirma rodando o arquivo sozinho, também com a trava.
- [ ] **Step 4:** Passada no navegador (`npm run dev -- -p 3004`, `http://localhost:3004`, credenciais do seed, banco com a trava e seed):
  - o consultor tenta abrir negociação numa viagem conciliada e vê o texto genérico;
  - a conferência da Ribeiro no financeiro mostra as pendências coerentes com a fatura ativa.
- [ ] **Step 5:** Commit `docs(revisao-geral): HANDOFF com as correções da revisão geral`.

# Ajustes 4 — Negociação com o cliente e Proposta V2: Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Toda versão passa a ser revisão interna ou negociação com o cliente, com motivo. O consultor informa o valor negociado, e a negociação dentro da Margem mínima (margem final, em inteiros) é aprovada sem o Diretor. Depois da venda, a V2 completa é aplicada à venda numa transação só: refaz parcelas, contas a pagar, comissões e passageiros e não toca em nada baixado. O financeiro confere a negociação, e até lá a fatura e a conciliação esperam.

**Architecture:** As regras ficam puras em `src/domain/negociacao.ts`: margem mínima, herança do ajuste do Diretor, "nada mudou", replanejamento das parcelas, classificação de cada conta, plano da aplicação com as recusas e comparação de versões. Elas são testadas antes de qualquer I/O. O núcleo `aplicarVersaoNaVendaNa` (`src/server/vendas/aplicar-versao.ts`) lê o estado da venda com as travas na ordem do spec §6.5, chama `planejarAplicacao` e executa o plano pelos núcleos do financeiro, que são extraídos sem mudar o comportamento. O envio, a aprovação do Diretor e a prévia usam as mesmas peças. A viagem fica `vendida` o tempo todo, e o estado da negociação pós-venda mora na tabela nova `negociacoes`.

**Tech Stack:** Next.js 16.4 (App Router), React 19.3, Tailwind v4, Drizzle + Supabase local, Zod, Vitest. Nenhuma dependência nova.

**Spec:** `docs/superpowers/specs/2026-11-29-ajustes-4-negociacao-v2-design.md`. Leia o spec inteiro antes da sua tarefa: os § citados aqui são dele, e as tabelas §6.6 (casos) e §6.7 (recusas, com o texto exato) são a fonte dos testes. Nos contratos com as etapas 2, 3 e 5 vale o **código** que está na `main` (Task 0), e não o nome do spec.

## Decisões (do controlador, para o Mateus conferir)

Os nomes foram lidos no código das etapas 1 (`main`, `4f4cdfd`), 2 (worktree `ajustes-2-acesso-financeiro-venda`, `b290433`, com mudanças ainda não commitadas em `venda-entrada.ts` e `actions/vendas.ts`) e 3 (worktree `ajustes-3-viagem-primeiro`, `240420b`, com a Task 10 ainda não feita), e no plano da etapa 5 (`docs/superpowers/plans/2026-11-29-ajustes-5-faturas.md`).

- **N1. A ficha é `obterPrecificacao`,** não `obterFicha` (`src/server/queries/viagens.ts`). As versões da ficha saem de `versoesDe(viagemId, estrategico)`.
- **N2. `conferirPassageiros` é o da etapa 3,** exportado de `src/server/viagens/criar.ts` (`(tx, clienteId, ids) => { ok:false; erro } | null`, com a mensagem `MSG_PASSAGEIRO_ALHEIO`). A lista vazia é recusada pela regra de "pelo menos um" do schema do orçamento (`viagens-entrada.ts`), que é reaproveitada aqui.
- **N3. `lerItens` sai de `actions/aprovacoes.ts`** para `src/server/viagens/itens.ts` (server-only, exportada). A foto da negociação, o envio e a prévia precisam dela, e todo export de um arquivo `"use server"` vira endpoint.
- **N4. `atualizarPrevistoNa` recebe os snapshots base explicitamente** (`bases: { antes: Snapshot; depois: Snapshot }`) em vez de ler `snapshotDaVenda`. Na aplicação, "antes" é o snapshot da versão antiga e "depois" o da nova. Se ele lesse `vendas.versao_id`, os dois seriam o mesmo snapshot, conforme a ordem do update. A action `atualizarPrevisto` passa `snapshotDaVenda(...)`, como faz hoje.
- **N5. Herança do ajuste (C6):** a base de uma cotação marcada é a primeira ocorrência **sem** `ajustadoPeloDiretor` da mesma cotação nas versões `devolvida` com `comentario = MOTIVO_SUBSTITUIDA` da viagem, da mais recente para a mais antiga. "A versão de número − 1" deixa de servir quando a vigente é uma V2 que herdou a marca. Item com o `ajuste` legado (no nível do item) não herda.
- **N6. `EnvioEntrada` ganha só campos opcionais** (`tipo?`, `motivo?`, `valorNegociado?`). Sem `tipo`, o envio antes da venda é `revisao_interna`, como hoje, e por isso `vendida()` e os testes atuais não mudam. O diálogo pré-marca o tipo pelo §6.1. Depois da venda, o servidor força `negociacao_cliente`. Na negociação, o preço sai só de `valorNegociado`, e o `preco` estratégico é ignorado. Na revisão interna, vale a regra de hoje.
- **N7. Valor negociado igual à taxa de serviço** dá preço do pacote 0. É aceito no envio, e `dentroDaMargemMinima` devolve `false` sempre que `preco <= 0`, então a versão vai ao Diretor. Só "menor que" é recusado ("Valor menor que a taxa de serviço"), como no spec.
- **N8. O aviso `negociacao_a_conferir` é dispensável** (`dispensavel: true`), como o spec pede (§6.9). Isso difere do `venda_a_completar` da etapa 2, que não é. Dispensar não confere.
- **N9. A margem mínima é um `default` do schema, e não uma migração** (spec §5.4). A Task 1 cuida disso, e a Task 7 não tem migração de Parâmetros.
- **N10. As linhas de uma conta `cancelada` não são baixadas.** `baixarPagamentoNa` recusa "Conta cancelada na negociação: não há o que pagar". Hoje nenhuma action cancela conta, e sem essa recusa um pagamento feito por engano sairia do custo real (a margem filtra a conta cancelada). Desfazer a baixa continua aceito.
- **N11. A conta retirada não entra na V3.** O plano casa os itens só com as contas **vigentes** (`status <> 'cancelada'` e `retirada_versao_id is null`). Se um item retirado voltar, ele ganha uma conta nova.
- **N12. A mensagem da recusa depende de quem chama:** `mensagemDaRecusa(r, estrategico)` monta o texto do §6.7. Consultor e operacional recebem a coluna sem valores. A prévia e o painel do Diretor recebem a coluna detalhada.
- **N13. `nadaMudou` (R10) compara:** itens do snapshot (id e campos de item; cotações por id e por todos os campos de `CotacaoSnapshot`, já com a herança), ids dos passageiros ordenados, `preco` e `forma` (`tipo`, `parcelas`, `antecipado`). A ordem dos itens não conta.
- **N14. A conferência valida os vencimentos com a regra por parcela da etapa 2** (`dadosDaConferenciaSchema(aceiteEm).shape.parcelas`), mais `vencimentosEmOrdem` e o mesmo teste de conjunto de `completarVenda` (`MSG_PARCELAS_MUDARAM`). O nome e o documento da fatura não entram.
- **N15. `retratoMudou` da etapa 5 ganha `forma: string`** em `RetratoComparavel` e `VendaAtual`. O retrato já grava o rótulo da forma. `situacaoAtualDasVendas` passa a ler `vendas.forma` → `rotuloForma`. `ONDE_RESOLVER_BLOQUEIO.negociacao_a_conferir` = `{ href: "/financeiro/negociacoes", rotulo: "Conferir a negociação" }`.
- **N16. Auditoria de `viagem_passageiros`:** uma entrada por linha, com tabela `viagem_passageiros`, `registroId = pessoaId`, `acao` `criar`/`excluir` e `{ viagemId, pessoaId }`.
- **N17. Alavanca dos testes da aprovação automática.** Na fixture `vendida()` (19 dias, rateio por dia), a margem final da fórmula é **negativa** (fixo ≈ R$ 4.375,51), então nem `margemMinimaPct "0.000"` aprova sozinho. `vendida()` ganha a opção aditiva `regras?: Partial<Regras>`, gravada por `salvarRegras` **antes** do primeiro envio. Os testes de aprovação automática usam `vendida({ regras: { custoFixoMensal: "0" } })`: depois da venda, o cálculo usa as regras da versão da venda, e mudar Parâmetros depois não move a `final`. O limite é movido por `margemMinimaPct` ("0.000" aprova; "99.000" vai ao Diretor).
- **N18. CHECK do motivo** é `tipo <> 'negociacao_cliente' or char_length(motivo) between 1 and 1000`. O mínimo de 10 fica no schema da action. A migração de dados copia `left(alteracao, 1000)`, já que `alteracao` aceita até 2000.
- **O1. Observação para o Mateus (não muda o código):** com os Parâmetros iniciais, o preço da fórmula fica **abaixo** de 15% de margem final em viagens pequenas. Custo R$ 10.000,00, 10 dias, Pix, rateio por dia: final 0,7%. Custo R$ 30.000,00, 18 dias, crédito 6x: final 8,5%. Custo R$ 100.000,00, 10 dias: 17,3%. Por isso a maior parte das negociações vai ao Diretor até a Margem mínima ser ajustada em Parâmetros (spec §11 item 13).

## Global Constraints

- Leia o guia relevante em `node_modules/next/dist/docs/` antes de escrever código Next (AGENTS.md).
- **Base:** a branch `claude/ajustes-4-negociacao-v2` parte da `main` **depois** dos merges das etapas 2, 3 (com a Task 10) e 5. Pare na Task 0 se um contrato divergir.
- HANDOFF §4: `comPerfil([...])` é a primeira chamada de toda Server Action; `exigirPerfil(...)` com lista em toda query de dado restrito; camada estratégica montada **só** para `veCamadaEstrategica` (nunca calcular e esconder); auditoria na mesma transação, com `antes` e `depois`; erro de banco logado só com o código (`erroDeBanco`); "hoje" por `hojeEmCuiaba()`; datas ISO.
- **Dinheiro:** centavos `bigint`; percentuais como string `"15.000"`; nenhuma conta em ponto flutuante; repartições truncadas, com a última absorvendo a diferença (`cronogramaRecebimento`, `alocarTaxasPrevistas`).
- **Linha baixada nunca muda** nos campos da baixa (data, valor recebido ou pago, câmbio efetivo, conta bancária, repasse, fatura), nem no `total_parcelas`. Vale para parcela recebida, pagamento pago, comissão recebida e baixa conciliada. Só o **plano** da comissão (`valor_previsto`, `base_brl`, `pct`) é rebaseado (§6.5.3). Parcela em aberto é alterada no lugar ou apagada, **nunca** cancelada e recriada. Pagamento em aberto fora de fatura do cartão pode ser apagado: é a exceção do HANDOFF §4.
- **Travas:** `travarViagem` → versão `for update` → venda `for update` → parcelas (por número) → contas (por id) → pagamentos → comissões → anexos (leitura) → `travarFaturasNa` → negociação → `viagem_passageiros`. Nenhuma chamada externa dentro da transação. Na aplicação, toda recusa vem **antes** de qualquer escrita. Se a recusa só aparece depois (a R7 dentro de `atualizarPrevistoNa`), use `throw new Desfazer(falha)`.
- Núcleos do financeiro numa `tx` (`…Na`); nunca `insert` cru em `lancamentos`. Contas da venda só por `criarContaDaVendaNa`.
- **Consultor e operacional nunca recebem** margem, limite (`margem_minima_pct`), custo, imposto, taxa, parcela, pagamento ou situação de pagamento, nem na tela, nem na resposta da action, nem na mensagem de erro (D2, P2). O envio devolve a eles só `{ ok, id, numero, situacao: "aprovada" | "diretor" }`.
- Mensagens do §6.7 copiadas **exatas**. Textos fixos: "Registrar negociação"; "Negociação aprovada: V{n}"; "A negociação foi para o Diretor"; "Valor menor que a taxa de serviço"; "Negociação enviada ao Diretor. Aguarde a decisão."; "Há uma negociação em andamento nesta viagem"; "Há uma negociação a conferir nesta viagem"; rótulo do motivo de bloqueio da fatura "Negociação a conferir"; título do aviso "Negociação a conferir: <código> (V{n})"; passo "Conferir a negociação"; ponte "Retirado na negociação: <fornecedor>" e "Negociação V{n}"; "Aprovada sem o Diretor"; "Anterior ao registro de conferência"; "Conta retirada na negociação V{n}: use Reembolsos ou a contestação".
- Enum novo em migração própria. Toda tabela nova com `ENABLE ROW LEVEL SECURITY` numa migração custom e entrada em `tests/integracao/rls.test.ts`.
- **Migrações:** o número é o próximo livre na `main` **na hora de executar** (não escreva número fixo). Ordem: enums (gerada só com os `pgEnum`), tabelas e colunas (gerada e editada), RLS (custom). HANDOFF §2: o `drizzle-kit migrate` pula entradas do journal mais antigas que a última aplicada. Se a `main` ganhar migração enquanto esta branch existir, apague as suas (SQL, snapshot e entrada do journal), faça o merge e gere de novo. Valide do zero (`db reset` + `db:migrate`) e sobre banco com seed.
- Toda versão nova da view `lancamentos_financeiros` copia a vigente e mantém `fa.cancelada_em IS NULL` (contrato da etapa 5). Esta etapa **não** cria versão da view.
- Marca: azul `verde` dominante; laranja `terracota` só nas diferenças da comparação e nos selos de negociação; alerta em `ouro`, nunca vermelho; sem emoji. Reaproveite `src/components/ui.tsx`, `kit.tsx` e `useAcao`.
- **Banco compartilhado:** testes de integração, `db:migrate` e seeds só assim, com `run_in_background: true`:
  `until mkdir /tmp/eclak-db.lock 2>/dev/null; do sleep 30; done; npx supabase db reset && npm run db:migrate && npm run test:integracao -- <arquivos>; rmdir /tmp/eclak-db.lock`
  Se falhar depois de pegar a trava, rode `rmdir /tmp/eclak-db.lock` antes de tentar de novo. Nunca apague a trava de outra pessoa. Nunca suba nem pare o Supabase. Servidor local só na porta 3001 (`ANTHROPIC_API_KEY= npm run dev -- -p 3001`); pare só o seu, pelo PID.
- Fixtures: `vendida()` de `tests/helpers/venda.ts` dá uma venda conferida em boleto 2x com hotel Palazzo (comissionado, 4%, desconto à vista 4%), passeio Roma Tours (net), transfer em EUR e aéreo. `vendida({ aCompletar: true })` dá a venda a completar. O helper novo `tests/helpers/negociacao.ts` vem da Task 11.
- Commits em português, terminando com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Sem push, PR ou merge.

## Review Focus

1. **Corrida sob `travarViagem`:** duas aprovações ou dois envios da mesma negociação ao mesmo tempo, e `baixarParcela` ou `baixarPagamento` junto da aplicação. Termina com **uma** aplicação só (`count(versoes where aplicada_em is not null and venda_id = v) = 1`). Σ das parcelas = `vendas.total`. As linhas baixadas antes da corrida ficam iguais em todos os campos. A baixa que perdeu a corrida ou acha a linha nova, ou recebe `PARCELA_NAO_ENCONTRADA` / `PAGAMENTO_NAO_ENCONTRADO`. Asserte o invariante, não o vencedor. Testes na Task 14.
2. **Dinheiro exato:** depois de qualquer aplicação, Σ `valor` de todas as parcelas (canceladas inclusive) = novo `precoCliente`, e Σ `taxa_prevista` das não canceladas = `resultado.taxa` (salvo o excesso já recebido). Nenhuma linha recebida, cancelada, paga, de fatura do cartão ou conciliada muda. A ponte fecha sem lançar erro. Testes nas Tasks 3, 12 e 13.
3. **Consultor e operacional nunca veem margem:** a resposta de toda action e query desta etapa é percorrida recursivamente (envio, recusas R3/R4/R5/R7, `versoesDe` com `margem_minima_pct`, `compararVersoes`, a lista de viagens), e nenhuma chave de margem, custo, imposto, taxa ou limite aparece. A mensagem de recusa ao consultor não tem "R$". A resposta do envio tem só `ok, id, numero, situacao`. Testes nas Tasks 9, 14 e 17.
4. **Arredondamento na margem mínima:** um preço cujo `finalPct` mostra "15.0", mas que fica 1 centavo abaixo na comparação em inteiros, vai ao Diretor. Uma margem antes do rateio acima de 15% com final abaixo também vai. Testes nas Tasks 1 e 10.
5. **V2 sobre uma venda já mexida pelo financeiro:** previsto atualizado (a diferença lançada se mantém), tipo de comissão trocado, parcela com vencimento ajustado (reaproveitado), pagamento pago acima do novo valor (o previsto fica no pago, com pendência), conta retirada numa V2 anterior (não volta) e item que volta numa V3 (ganha conta nova). Testes nas Tasks 4 e 13.

---

### Task 0: Base

**Files:** nenhum (só conferência).

- [ ] **Step 1:** Crie `claude/ajustes-4-negociacao-v2` a partir da `main` com os merges das etapas 2, 3 (Task 10 incluída) e 5. `git log --oneline main | head -20` tem que mostrar os três.
- [ ] **Step 2: Confira cada contrato** com `git grep -n "<nome>" -- src tests drizzle`. **Pare e avise o Mateus se algum faltar ou tiver outra assinatura.** Nesse caso, não reimplemente.
  - Etapa 2 (lida no código):
    - [ ] `src/server/financeiro/venda.ts`: `lancarVendaNa(tx, usuarioId, v: ViagemLinha, ver: VersaoLinha, dados: { aceiteEm: string; comprovante?: string | null; observacao?: string | null }): Promise<typeof vendas.$inferSelect>`, com o laço interno que cria conta, pagamentos e comissão por `ContaGerada`.
    - [ ] `src/domain/venda.ts`: `DIAS_VENCIMENTO_PROVISORIO = 7` e `primeiroVencimentoProvisorio(aceiteEm)`.
    - [ ] `src/server/db/schema/vendas.ts`: `vendas.conferidaEm` e `conferidaPor`; `faturaNome`/`faturaDocumento` anuláveis.
    - [ ] `src/domain/faturas.ts`: `MotivoBloqueioFatura`, `BloqueioFatura`, `ROTULO_BLOQUEIO_FATURA` e `MSG_BLOQUEIO_FATURA` (`Record`), `mensagemDoBloqueio(b)` (`"${MSG}: ${detalhe}"`), `SituacaoParaFaturar` e `motivosParaNaoFaturar(s)`.
    - [ ] `src/server/financeiro/faturas.ts`: `motivosDasVendas(leitor, vendaIds): Promise<Map<string, BloqueioFatura[]>>`, chamada por `emitirFaturaNa` e `reemitirFaturaNa` através de `recusaDaRegra`.
    - [ ] `src/server/actions/vendas.ts`: `fecharVenda` (chama `lancarVendaNa`), `completarVenda(vendaId, dados)`, `desfazerConferencia(vendaId)`, `pedirNovaForma(viagemId, dados)` e `registrarAjustesCliente(viagemId, nota)`.
    - [ ] `src/domain/venda-entrada.ts`: `dadosDaConferenciaSchema(aceiteEm)` (com `.shape.parcelas`), `vencimentosEmOrdem`, `MSG_PARCELAS_MUDARAM`, `MSG_ORDEM_VENCIMENTOS` e `novaFormaSchema(parcelamentoMaximo)` com `nota`.
    - [ ] `src/domain/perfis.ts`: `PERFIS_VENDA` com os cinco perfis e `PERFIS_FINANCEIRO`.
    - [ ] `src/server/actions/financeiro-viagem.ts` `conciliar`: recusa "Complete a venda antes de conciliar".
    - [ ] `src/domain/avisos.ts`: `TIPOS_AVISO_CENTRAL` contém `venda_a_completar`; `PASSO_AVISO_CENTRAL`, `SETOR_DO_TIPO`, `perfisDoSetor`. `src/server/avisos/vendas.ts`: `avisosDeVendas()`, registrada em `central.ts` (`automaticos`).
    - [ ] `src/app/(app)/propostas/painel.tsx` (chama `registrarAjustesCliente`), `viagens/[id]/viagem-vendida-operacional.tsx` (`ViagemVendidaOperacional({ v, ficha, caixa })`), `viagem-vendida.tsx` (`ViagemVendidaView`) e `queries/vendas.ts` (`obterVendaOperacional`, `obterViagemVendida`, `margensVendidas`, `MargensVendida`, a função interna `calcularMargens`).
    - [ ] `tests/helpers/venda.ts`: `vendida({ aCompletar? })` devolve `u, d, fin, viagemId, vendaId, fornecedores, hotel, passeio, transfer, aereo, pagHotel…, parcelas, comissao`.
  - Etapa 3:
    - [ ] `src/server/clientes/faltas.ts` `faltasDasViagens(leitor, viagemIds, { travar? })`; `src/server/viagens/criar.ts` `conferirPassageiros(tx, clienteId, ids)` exportado.
    - [ ] (Task 10 da etapa 3, **não vista no código**) `MotivoBloqueioFatura` contém `"dados_para_faturar"`; `SituacaoParaFaturar.faltas`; `motivosDasVendas` lê `faltasDasViagens(…, { travar: true })`.
  - Etapa 5 (plano, **não visto no código**):
    - [ ] `src/domain/faturas.ts`: `RetratoComparavel`, `VendaAtual`, `retratoMudou(retrato, atual)` e `ONDE_RESOLVER_BLOQUEIO: Record<MotivoBloqueioFatura, …>`. `src/server/financeiro/faturas.ts`: `situacaoAtualDasVendas(leitor, vendaIds)`. `faturas.canceladaEm`; a view filtra a fatura ativa.
  - Etapa 1 (`main`):
    - [ ] `itensComCotacaoSemFornecedor`, `MSG_SEM_FORNECEDOR` e `CotacaoLida.fornecedorExcluido` em `src/domain/aprovacoes.ts`; `valoresAoClienteDaVersao` em `queries/viagens.ts`.
- [ ] **Step 3:** Base verde: `npm run lint && npm run typecheck && npm test`. Com a trava, a suíte de integração inteira → PASS. Anote o próximo número de migração livre (`ls drizzle/*.sql | tail -1`).

### Task 1: Margem mínima (domínio)

**Files:** Modify `src/domain/regras.ts` · Create `src/domain/negociacao.ts` · Test `tests/domain/regras.test.ts`, `tests/domain/negociacao.test.ts` (novo)

**Interfaces — Produces:**
```ts
// regras.ts
RegrasSchema.margemMinimaPct: pct.default("15.000"); REGRAS_INICIAIS.margemMinimaPct = "15.000"
CAMPOS: c("margemMinimaPct", "Margem mínima", "pct", "regras", "Negociação", "<texto do spec §5.4>") logo depois de margemReferenciaPct
// negociacao.ts
export function milesimos(pct: string): bigint;                                     // "15.000" → 15000n
export function dentroDaMargemMinima(final: bigint, preco: bigint, minimaPct: string): boolean; // preco <= 0 → false; final*100000n >= preco*milesimos(minima)
```

- [ ] **Step 1: Testes que falham.**
  - `normalizarRegras(valoresSemMargemMinima).margemMinimaPct === "15.000"`. Sem cambio e sem margem mínima, os dois são completados.
  - `CAMPOS` tem "Margem mínima" logo depois de "Margem de referência".
  - `dentroDaMargemMinima(150000n, 1000000n, "15.000") === true` e `(149999n, 1000000n, "15.000") === false`.
  - `(0n, 0n, "15.000") === false` e `(-1n, -10n, "0.000") === false`.
  - Com `margemDaAprovacao(P, 1000000n, { tipo: "pix", parcelas: 1 }, 10, "por_dia", REGRAS_INICIAIS)`:
    - `P = 1487552n` → `final 223133n`, `finalPct "15.0"` e `true`;
    - `P = 1487551n` → `final 223132n`, `finalPct "15.0"` e **`false`**;
    - `P = 1256757n` (preço da fórmula) → `antesPct "19.0"`, `final 8494n` e `false`.
- [ ] **Step 2:** `npx vitest run tests/domain/regras.test.ts tests/domain/negociacao.test.ts` → FAIL.
- [ ] **Step 3:** Implemente. A comparação usa `final` e `preco` em `bigint` (do `resultado` da versão e da coluna `preco`), nunca o `finalPct`.
- [ ] **Step 4:** Mesmo comando + `npx vitest run tests/domain/aprovacoes.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): parâmetro Margem mínima e comparação exata`.

### Task 2: Herança do ajuste do Diretor e "nada mudou" (domínio)

**Files:** Modify `src/domain/aprovacoes.ts` (exportar `piorCotacao`), `src/domain/negociacao.ts` · Test `tests/domain/negociacao.test.ts`

**Interfaces — Produces:**
```ts
export function cotacaoIgualABase(viva: CotacaoSnapshot, base: CotacaoSnapshot): boolean; // moeda, valorOriginal, cambioAplicado, comissaoPct, descontoAVistaPct, tarifaFixa, fornecedorId
export function herdarAjustes(vigente: Snapshot, substituidas: Snapshot[] /* mais recente primeiro */, itensVivos: ItemSnapshot[]): ItemSnapshot[];
export function nadaMudou(a: { snapshot: Snapshot; preco: bigint; forma: FormaPagamento }, b: { snapshot: Snapshot; preco: bigint; forma: FormaPagamento }): boolean; // N13
```
Regra de `herdarAjustes`:
- Para cada cotação de `vigente` com `ajustadoPeloDiretor`, a base é a primeira ocorrência do mesmo id sem a marca em `substituidas` (N5).
- O item vivo de mesmo id herda quando a cotação viva é `cotacaoIgualABase` e a escolhida do item vivo tem o mesmo id da escolhida do item na vigente. Nesse caso, a cotação viva é trocada pela marcada da vigente, em `cotacoes` e em `escolhida`, e `precificada` é recalculada por `piorCotacao`.
- Sem base, ou com a cotação diferente da base, a cotação viva entra sem a marca.

- [ ] **Step 1: Testes que falham** (snapshots montados no teste, valores em centavos como texto):
  - herda: a vigente tem X `valorBrl "85000"` marcada, a substituída tem X `"100000"` e a viva tem X `"100000"`, escolhida em I. O resultado tem X `"85000"` com `ajustadoPeloDiretor: true`, e `precificada` é recalculada.
  - não herda quando a viva muda (`"95000"`), quando a comissão muda ou quando a escolhida de I passa para Y.
  - dois ajustes seguidos: `substituidas = [S2 com X "90000" marcada, S1 com X "100000"]`, vigente X `"85000"` marcada, viva `"100000"`. Herda `"85000"`: a base vem de S1.
  - sem nenhuma substituída: nada herda.
  - `nadaMudou`:
    - V2 = vigente com a herança → `true`;
    - mesma coisa com os itens em outra ordem → `true`;
    - passageiros `[p1]` → `[p1, p2]` → `false`;
    - `preco` + 1 → `false`;
    - `forma.parcelas` 2 → 3 → `false`.
- [ ] **Step 2:** `npx vitest run tests/domain/negociacao.test.ts` → FAIL.
- [ ] **Step 3:** Implemente (`piorCotacao` passa a ser exportada sem mudar).
- [ ] **Step 4:** Mesmo teste + `tests/domain/aprovacoes.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): herança do ajuste do Diretor e detecção de nada mudou`.

### Task 3: Replanejamento das parcelas (domínio)

**Files:** Modify `src/domain/negociacao.ts` (move `mesmaForma` de `actions/vendas.ts` para cá e reexporta) · Test `tests/domain/negociacao.test.ts`

**Interfaces — Produces:**
```ts
export const mesmaForma: (a: FormaPagamento, b: FormaPagamento) => boolean;
export type ParcelaEstado = { id: string; numero: number; totalParcelas: number; status: StatusParcela; valor: bigint; vencimento: string; meio: MeioRecebimento; taxaPrevista: bigint; temAnexo: boolean };
export type PlanoParcelas = {
  mudou: boolean;
  alterar: { id: string; valor: bigint; vencimento: string; meio: MeioRecebimento; taxaPrevista: bigint; totalParcelas: number }[];
  apagar: string[];
  criar: { numero: number; valor: bigint; vencimento: string; meio: MeioRecebimento; taxaPrevista: bigint; totalParcelas: number }[];
  provisorias: number[]; // números das parcelas com vencimento novo (pendência da conferência)
};
export type RecusaParcelas = { codigo: "R3"; total: bigint; minimo: bigint } | { codigo: "R4"; numero: number; totalParcelas: number };
export function replanejarParcelas(e: { parcelas: ParcelaEstado[]; totalNovo: bigint; formaAntiga: FormaPagamento; formaNova: FormaPagamento; taxaNova: bigint; hoje: string }): PlanoParcelas | RecusaParcelas;
```
Algoritmo (os testes não decidem tudo):
```ts
const rec = parcelas.filter(p => p.status === "recebida"), can = parcelas.filter(p => p.status === "cancelada");
const abertas = parcelas.filter(p => p.status === "a_receber").sort(porNumero);
const R = soma(rec.valor), C = soma(can.valor), A = totalNovo - R - C;
if (A < 0n) return { codigo: "R3", total: totalNovo, minimo: R + C };
const igual = mesmaForma(formaAntiga, formaNova);
if (igual && totalNovo === soma(parcelas.valor)) return { mudou: false, alterar: [], apagar: [], criar: [], provisorias: [] };
let k = A === 0n ? 0 : Math.max(1, igual ? abertas.length : formaNova.parcelas - rec.length - can.length);
if (BigInt(k) > A) k = Number(A);
const valores = k === 0 ? [] : cronogramaRecebimento(A, k, hoje).map(x => x.valor);
// vencimentos: i < abertas.length → abertas[i].vencimento; senão, base = último reaproveitado (ou, sem nenhum,
// a primeira nova vence em somarDias(hoje, DIAS_VENCIMENTO_PROVISORIO) e é a base), e somarMeses(base, j) j = 1, 2…
// meio: formaAntiga.tipo === formaNova.tipo ? (reaproveitada: o seu; nova: o da última aberta ?? meioDaForma(nova)) : meioDaForma(formaNova)
const taxas = alocarTaxasPrevistas(max0(taxaNova - soma(rec.taxaPrevista)), valores);
const N = rec.length + can.length + k;
// alterar = abertas[0..min(k, abertas.length)); apagar = abertas.slice(k) (temAnexo → R4 com numero e totalParcelas da linha)
// criar: números a partir de max(numero de todas) + 1; provisorias = números das criadas
```

- [ ] **Step 1: Testes que falham.** Base: total 1.000.000 em boleto 4x de 250.000 (vencimentos 2026-12-10, 2027-01-10, 02-10, 03-10, meio `boleto`, taxa 0), a parcela 1 recebida e `hoje = "2026-12-15"`.
  - mesma forma, total 900.000 e `taxaNova 9000n`: altera as parcelas 2, 3 e 4 para `216666n, 216666n, 216668n`, com os vencimentos de hoje, `taxaPrevista [2999n, 2999n, 3002n]`, `totalParcelas 4` e nada apagado ou criado.
  - forma 6x, mesmo total: as parcelas 2–4 viram 150.000, mais as 5 (`2027-04-10`) e 6 (`2027-05-10`) com 150.000, `totalParcelas 6` e `provisorias [5, 6]`.
  - forma 2x: a parcela 2 fica com 750.000 em `2027-01-10`, as 3 e 4 são apagadas, `totalParcelas 2`.
  - `totalNovo = 250000n` (A = 0): as parcelas 2–4 são apagadas e `alterar` fica vazio.
  - `totalNovo = 249999n` → `{ codigo: "R3", total: 249999n, minimo: 250000n }`.
  - parcela 3 cancelada (250.000) e total 900.000 na mesma forma: `A = 400000n`, `k = 2`, a 3 não aparece em nenhuma lista.
  - todas recebidas (4), total 1.100.000 na mesma forma: `k = 1`, cria a parcela 5 com 100.000, vencendo em `2026-12-22` (`hoje + 7`).
  - `A = 2n` e `k` calculado 3 → 2 parcelas de 1 centavo.
  - troca de boleto para Pix: todas com `meio "pix"`.
  - a parcela 4 com `temAnexo` na troca para 2x → `{ codigo: "R4", numero: 4, totalParcelas: 4 }`.
  - mesma forma e mesmo total → `mudou: false`.
  - **invariantes** num laço sobre os casos aceitos:
    - (a) Σ das recebidas + canceladas + alteradas + criadas = `totalNovo`;
    - (b) com `k > 0`, Σ `taxaPrevista` das não canceladas = `max(taxaNova, Σ taxa recebidas)`. Com `k = 0`, a taxa ainda não recebida simplesmente some (não há parcela para levar), e o resumo a mostra como pendência;
    - (c) nenhuma recebida ou cancelada em `alterar` ou `apagar`.
- [ ] **Step 2:** `npx vitest run tests/domain/negociacao.test.ts` → FAIL.
- [ ] **Step 3:** Implemente. `actions/vendas.ts` importa `mesmaForma` daqui.
- [ ] **Step 4:** `npx vitest run tests/domain` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): replanejamento das parcelas da V2`.

### Task 4: Classificação e plano das contas (domínio)

**Files:** Modify `src/domain/negociacao.ts` · Test `tests/domain/negociacao.test.ts`

**Interfaces — Produces:**
```ts
export type PagamentoEstado = { id: string; numero: number; status: StatusPagamento; valorOriginal: bigint; valorBrlPrevisto: bigint; valorBrlPago: bigint | null;
  faturaCartaoId: string | null; repasseParcelaId: string | null; temAnexo: boolean };
export type ComissaoEstado = { id: string; status: StatusComissao; valorPrevisto: bigint };
export type ContaEstado = { id: string; itemId: string; fornecedorId: string | null; fornecedor: string | null; descricao: string; moeda: Moeda; status: StatusConta;
  previstoBrl: bigint; previstoVendaBrl: bigint; comissaoTipo: ComissaoTipo; comissaoTipoVenda: ComissaoTipo; retiradaVersaoId: string | null;
  pagamentos: PagamentoEstado[]; comissao: ComissaoEstado | null; temReembolso: boolean; cicloDeHojePago: boolean };
export function comprometida(c: ContaEstado): boolean; // pago | faturaCartaoId | repasse | comissão recebida/nao_recebida | reembolso
export type Classe = "igual" | "valores" | "troca" | "sai" | "entra";
export function classificarConta(antes: ContaGerada | null, depois: ContaGerada | null): Classe;
// igual: cotacaoId, valorOriginal, cambioAplicado, comissaoPct, descontoAVistaPct, valorBrl e descricao iguais; troca: fornecedorId ou moeda diferentes
export type PlanoConta =
  | { acao: "manter"; contaId: string }
  | { acao: "ajustar"; contaId: string; campos: { cotacaoId: string; valorOriginal: bigint; cambioAplicado: string | null; comissaoPct: string; descontoAVistaPct: string | null; descricao: string };
      previstoVendaBrl: bigint; previstoBrl: bigint; pagoAcima: bigint; comissaoPlano: { baseBrl: bigint; pct: string; valorPrevisto: bigint } | null }
  | { acao: "cancelar"; contaId: string; cancelarComissaoId: string | null }
  | { acao: "retirar"; contaId: string; apagarPagamentos: string[]; previstoBrl: bigint; status: "a_pagar" | "paga"; pago: bigint;
      cancelarComissaoId: string | null; zerarComissaoId: string | null; noCartao: boolean }
  | { acao: "criar"; gerada: ContaGerada };
export type RecusaContas = { codigo: "R5"; fornecedor: string } | { codigo: "R7"; fornecedor: string };
export function planejarContas(e: { contas: ContaEstado[]; antes: Snapshot; depois: Snapshot; modalidades: Record<string, "net" | "comissionado">; fim: string }): PlanoConta[] | RecusaContas;
```
Regras (spec §6.5.3, tabela §6.6):
- Só as contas vigentes entram (N11).
- Previstos por tipo pela modalidade derivada do tipo da conta (o padrão de `contaBase`).
- `ajustar`:
  - `previstoBrl = max(pago, novoNoTipoAtual + (atual − antigoNoTipoAtual))` e `pagoAcima = max(0, pago − (novo + diferença))`;
  - `previstoVendaBrl` = novo no `comissaoTipoVenda`;
  - `comissaoPlano` = `contasDoSnapshot(depois, {f: "comissionado"})` do item (`baseBrl`, `pct`, `valor`) se a comissão existe e não está `cancelada`.
- R7: `ajustar` cujo aumento vira complemento (nenhuma linha em aberto) com `cicloDeHojePago`.
- `retirar` (comprometida):
  - apaga as linhas `a_pagar` sem `faturaCartaoId` (com anexo → R5);
  - `previstoBrl` = Σ pago + Σ das linhas que ficam;
  - `status` = `paga` se todas as que ficam estão pagas;
  - comissão `prevista` → cancelar, e `recebida`/`nao_recebida` → zerar.
- `cancelar` (não comprometida): comissão `prevista` → cancelar.
- Item novo e conta nova da `troca`: `criar` com a `ContaGerada` do depois e as modalidades atuais.

- [ ] **Step 1: Testes que falham.** Hotel antes: `valorBrl 310600n`, a receber, comissão `12424n`. Depois: `280000n`, comissão `11200n`.
  - `classificarConta`: as mesmas gerada → `"igual"`; o hotel com outro valor → `"valores"`; outro `fornecedorId` → `"troca"`; moeda BRL → EUR → `"troca"`; `depois null` → `"sai"`; `antes null` → `"entra"`; a cotação herdada com `ajustadoPeloDiretor` igual nas duas → `"igual"`.
  - `ajustar` com o financeiro tendo lançado +1.000 (`previstoBrl 311600n`): `previstoBrl 281000n`, `previstoVendaBrl 280000n`, `comissaoPlano { baseBrl: 280000n, pct: "4.000", valorPrevisto: 11200n }`, `pagoAcima 0n`.
  - o mesmo com um pagamento pago de `300000n`: `previstoBrl 300000n`, `pagoAcima 19000n`.
  - comissão `recebida`: `comissaoPlano.valorPrevisto 11200n` (o plano é rebaseado).
  - conta trocada de tipo para descontada depois da venda: o previsto atual usa o líquido nos dois snapshots.
  - "sai" sem nada comprometido → `cancelar`, com `cancelarComissaoId` da prevista.
  - "sai" com uma linha paga de `100000n` e uma aberta de `210600n` sem fatura → `retirar`, `apagarPagamentos` = [a aberta], `previstoBrl 100000n`, `status "paga"`, `pago 100000n`.
  - "sai" com a linha aberta numa fatura do cartão (`faturaCartaoId`) → `retirar`, nada apagado, `noCartao true`, `status "a_pagar"`, `previstoBrl` = Σ das duas.
  - "sai" com a comissão recebida e nenhum pagamento pago → `retirar` (comprometida), `zerarComissaoId`.
  - "sai" com `temReembolso` → `retirar`, nunca `cancelar`.
  - "troca" → `[retirar|cancelar, criar]`, nessa ordem.
  - a linha aberta a apagar com `temAnexo` → `{ codigo: "R5", fornecedor: "Palazzo Hotels" }`.
  - "sai" sem comprometida e com uma linha com anexo → `cancelar` (a linha fica).
  - "valores" sem linha em aberto, com aumento e `cicloDeHojePago` → `{ codigo: "R7", … }`.
  - uma conta com `retiradaVersaoId` e um item com o mesmo `itemId` no depois → a retirada não aparece no plano, e o item vira `criar`.
  - "Só preço ou forma" (snapshots iguais) → só `manter`.
- [ ] **Step 2:** `npx vitest run tests/domain/negociacao.test.ts` → FAIL.
- [ ] **Step 3:** Implemente com `contasDoSnapshot` e `custoLiquido`, sem I/O.
- [ ] **Step 4:** Mesmo teste → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): classificação e plano das contas a pagar na V2`.

### Task 5: Plano da aplicação, recusas e mensagens (domínio)

**Files:** Modify `src/domain/negociacao.ts` · Test `tests/domain/negociacao.test.ts`

**Interfaces — Consumes:** Tasks 2–4. **Produces:**
```ts
export type EstadoVenda = { vendaId: string; viagemId: string; conciliada: boolean; cartaoDireto: boolean; total: bigint; forma: FormaPagamento;
  versao: { id: string; numero: number; snapshot: Snapshot; preco: bigint }; parcelas: ParcelaEstado[]; contas: ContaEstado[];
  passageiros: string[]; faturaEmitida: boolean; inicio: string; fim: string; hoje: string };
export type VersaoNova = { id: string; numero: number; snapshot: Snapshot; preco: bigint; forma: FormaPagamento; resultado: ResultadoVersao };
export type Recusa = { codigo: "R1" | "R2" | "R10" | "R13" } | RecusaParcelas | RecusaContas;
export type ResumoAplicacao = { totalAntes: string; totalDepois: string; parcelasAntes: { id: string; numero: number; valor: string; vencimento: string }[];
  parcelasDepois: { id: string | null; numero: number; valor: string; vencimento: string }[]; contasCriadas: string[]; contasAjustadas: string[];
  contasCanceladas: string[]; contasRetiradas: { fornecedor: string; pago: string; noCartao: boolean }[]; pagoAcima: { fornecedor: string; valor: string }[];
  comissoesCanceladas: string[]; passageirosEntram: string[]; passageirosSaem: string[]; faturaEmitida: boolean };
export type PlanoAplicacao = { venda: { versaoId: string; total: bigint; forma: FormaPagamento; parcelas: number }; parcelas: PlanoParcelas; contas: PlanoConta[];
  passageiros: { entram: string[]; saem: string[] }; resumo: ResumoAplicacao };
export function planejarAplicacao(estado: EstadoVenda, nova: VersaoNova, ctx: { modalidades: Record<string, "net" | "comissionado">; passageirosNovos: string[] | null }): PlanoAplicacao | { recusas: Recusa[] };
export function mensagemDaRecusa(r: Recusa, estrategico: boolean, nomes?: { cartao?: string }): string; // textos exatos do §6.7
```
Ordem das recusas: R1, R2 (`cartaoDireto` ou `nova.forma.tipo === "cartao_fornecedor"`), R10 (`nadaMudou`), R13 (`passageirosNovos` vazio), depois parcelas e contas. Todas são acumuladas. `total` novo = `BigInt(nova.resultado.precoCliente!)`.

- [ ] **Step 1: Testes que falham.**
  - Cada recusa sozinha (R1, R2 pela venda e pela forma nova, R3, R4, R5, R7, R10, R13) devolve `{ recusas: [ {codigo…} ] }`.
  - R3 + R5 juntas → as duas.
  - V2 só de passageiros: snapshot igual, `passageirosNovos` diferente → plano com `parcelas.mudou false`, só `manter` e `passageiros.entram = [p3]`. **Não** é R10.
  - V2 igual com o ajuste herdado (`nadaMudou` sobre a herança) → R10.
  - `resumo.totalDepois` = `precoCliente`.
  - `mensagemDaRecusa({codigo:"R3", total: 900000n, minimo: 950000n}, false)` = "O novo valor não cabe na venda como está. Fale com o financeiro.". Com `true`, o texto do §6.7 com "R$ 9.000,00" e "R$ 9.500,00" (`formatarReais`).
  - R4 com `false` = a mensagem do documento anexado; com `true` = "Remova o anexo da parcela 4 de 4 antes de aplicar a negociação.".
  - Nenhuma mensagem de recusa com `estrategico=false` contém "R$".
- [ ] **Step 2:** `npx vitest run tests/domain/negociacao.test.ts` → FAIL.
- [ ] **Step 3:** Implemente.
- [ ] **Step 4:** Mesmo teste → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): plano da aplicação da V2 com recusas`.

### Task 6: Comparação de versões (domínio)

**Files:** Modify `src/domain/negociacao.ts` · Test `tests/domain/negociacao.test.ts`

**Interfaces — Produces:**
```ts
export function precoPorItemDaVersao(snapshot: Snapshot, preco: bigint, regras: Regras): Map<string, bigint>; // todos os itens menos o Aéreo (a Taxa entra); peso = precificar(...).itens[k].porForma[FORMA_REFERENCIA]; truncado, o último absorve; Σ = preco
export type DiferencaItem = { itemId: string; situacao: "entrou" | "saiu" | "mudou" | "igual"; campos: ("fornecedor" | "cotacao" | "valor" | "comissao" | "diarias" | "datas")[] };
export function diferencasEntreVersoes(a: Snapshot, b: Snapshot): DiferencaItem[]; // casados por item.id, na ordem de b e depois os que saíram
```

- [ ] **Step 1: Testes que falham.**
  - `precoPorItemDaVersao`: Σ dos valores = `preco` exato com três itens e um aéreo, e o aéreo ausente do mapa. A última absorve o resto (`preco = 100001n` com pesos iguais → `33333n, 33333n, 33335n`).
  - `diferencasEntreVersoes`:
    - item novo → `entrou`; item removido → `saiu`;
    - escolhida trocada → `mudou` com `["cotacao", "fornecedor"]`;
    - diárias 3 → 4 → `["diarias"]`;
    - só o preço da versão mudou → todos `igual`.
- [ ] **Step 2:** FAIL. **Step 3:** Implemente (reusa `precificar` e `calcDe`). **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): diferenças entre versões e preço por item`.

### Task 7: Dados (migrações, schema, versão inicial da venda)

**Files:** Modify `src/server/db/schema/viagens.ts` (enums, `versoesPrecificacao`), `src/server/db/schema/vendas.ts` (`vendas.versaoInicialId`, `contasPagar.retiradaVersaoId`/`retiradaEm`, índice), novo `src/server/db/schema/negociacoes.ts` + `index.ts`, `src/domain/negociacao.ts` (`TIPOS_VERSAO`, `SITUACOES_NEGOCIACAO`, `MOTIVO_NOVA_FORMA_PADRAO`), `src/server/financeiro/venda.ts` (`lancarVendaNa` grava `versaoInicialId`) · Create 3 migrações + snapshots/journal · Test `tests/integracao/venda-schema.test.ts`, `tests/integracao/rls.test.ts`, `tests/integracao/vendas.test.ts`

**Interfaces — Produces:**
- Enums `tipo_versao` (`revisao_interna`, `negociacao_cliente`) e `situacao_negociacao` (`aberta`, `enviada`, `aplicada`, `desistida`).
- `versoes_precificacao`:
  - colunas `tipo` (default `revisao_interna`), `motivo`, `venda_id → vendas`, `aprovada_automaticamente` (default false), `margem_minima_pct numeric(6,3)`, `conferida_por → usuarios`, `conferida_em`, `nota_conferencia`, `aplicada_por → usuarios`, `aplicada_em`, `aplicacao jsonb`;
  - CHECKs `versoes_negociacao_motivo` (N18), `versoes_aprovada_automaticamente` (true → `status='aprovada' and decidido_por is null and decidido_em is not null`), `versoes_conferida` (`conferida_por is null or conferida_em is not null`), `versoes_aplicada` (`aplicada_em is null or venda_id is not null`) e `versoes_nota_conferencia` (≤ 500).
- `vendas.versao_inicial_id uuid not null → versoes_precificacao`.
- `contas_pagar`: `retirada_versao_id → versoes_precificacao` e `retirada_em`; índice `contas_pagar_viagem_item_ativa_unico … where excluido_em is null and retirada_versao_id is null`.
- `negociacoes`:
  - colunas do §5.5;
  - CHECKs de motivo 10..1000 e `(situacao in ('aplicada','desistida')) = (encerrada_em is not null)`;
  - `uniqueIndex("negociacoes_em_andamento_unico").on(viagemId).where(situacao in ('aberta','enviada'))`.
- Tipos TS: `NegociacaoLinha` e `FotoNegociacao = { itens: (ItemFoto & { cotacoes: CotacaoFoto[] })[] }`, com o dinheiro como texto.

- [ ] **Step 1: Testes que falham.**
  - `venda-schema`: inserir versão `negociacao_cliente` sem motivo → `23514`; `aprovada_automaticamente=true` com `status 'aguardando'` → `23514`; `conferida_por` sem `conferida_em` → `23514`.
  - duas contas ativas no mesmo item → `23505`, mas com a primeira `retirada_versao_id` preenchida → aceita.
  - duas negociações `aberta` na mesma viagem → `23505`; uma `aplicada` e uma `aberta` → aceita.
  - `vendas.test.ts`: `fecharVenda` grava `versaoInicialId === versaoId`.
  - migração de dados, aplicada sobre o seed: versão com `resultado->>'origem' = 'nova_forma'` → `tipo 'negociacao_cliente'`, `motivo` = `left(alteracao, 1000)` (ou `MOTIVO_NOVA_FORMA_PADRAO`), `conferida_em` não nula e `conferida_por` nula. As demais ficam `revisao_interna`.
  - `rls.test.ts` inclui `negociacoes`.
- [ ] **Step 2:** Com a trava → FAIL.
- [ ] **Step 3: Migrações.**
  - (a) Declare só os dois `pgEnum` e rode `npm run db:generate -- --name negociacao_enums`. O SQL tem só os `CREATE TYPE`.
  - (b) Colunas, tabela e índices, e `npm run db:generate -- --name negociacao`. **Edite o SQL gerado**:
    - `versao_inicial_id` nasce anulável, seguida de `UPDATE vendas SET versao_inicial_id = versao_id` e `SET NOT NULL`;
    - os `UPDATE` de dados das versões (§5.1) vêm **antes** dos `ADD CONSTRAINT` de versões;
    - confira que o índice de contas sai como `DROP INDEX` + `CREATE UNIQUE INDEX … AND retirada_versao_id IS NULL` (se o gerador não emitir, acrescente à mão).
  - (c) `npx drizzle-kit generate --custom --name negociacoes_rls` com `ALTER TABLE "negociacoes" ENABLE ROW LEVEL SECURITY;`.
  - Valide do zero e sobre o seed.
- [ ] **Step 4:** Com a trava, `venda-schema`, `rls`, `vendas` e `financeiro-viagem` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): tabelas e colunas da negociação`.

### Task 8: Núcleos extraídos e recusas da conta retirada

**Files:** Create `src/server/viagens/itens.ts` (`lerItens`), `src/server/financeiro/contas-viagem.ts` · Modify `src/server/actions/aprovacoes.ts`, `src/server/financeiro/venda.ts`, `src/server/actions/financeiro-viagem.ts`, `src/server/financeiro/baixas-viagem.ts` · Test `tests/integracao/financeiro-viagem.test.ts`, `tests/integracao/vendas.test.ts`

**Interfaces — Produces:**
```ts
// itens.ts (server-only)
export async function lerItens(tx: Transacao, viagemId: string): Promise<ItemLido[]>;
// contas-viagem.ts (server-only)
export async function criarContaDaVendaNa(tx: Transacao, usuarioId: string, viagemId: string, c: ContaGerada, vencimento: string): Promise<ContaLinha>; // conta, pagamentos à vista, comissão; audita
export async function atualizarPrevistoNa(tx: Transacao, usuarioId: string, v: ViagemLinha, conta: ContaLinha, novo: bigint, motivo: string,
  bases: { antes: Snapshot; depois: Snapshot }): Promise<Ok | Falha>; // o corpo de hoje; Desfazer na R7
export async function cancelarComissaoNa(tx: Transacao, usuarioId: string, comissao: ComissaoLinha): Promise<void>; // prevista → cancelada, auditado
export const msgContaRetirada = (n: number) => `Conta retirada na negociação V${n}: use Reembolsos ou a contestação`;
export const MSG_CONTA_CANCELADA = "Conta cancelada na negociação: não há o que pagar";
```
Regras:
- `lancarVendaNa` passa a chamar `criarContaDaVendaNa` no laço.
- `atualizarPrevisto` chama `atualizarPrevistoNa(…, { antes: s, depois: s })` com `s = snapshotDaVenda` (N4). Na aplicação, `antes` é o snapshot antigo e `depois` o novo, e o `contaBase` de "antes" e de "depois" sai de cada um.
- `definirComissaoTipo` usa `cancelarComissaoNa`.
- `atualizarPrevisto`, `definirFormaFornecedor` e `definirComissaoTipo` recusam conta com `retiradaVersaoId` (`msgContaRetirada(numero)`).
- `baixarPagamentoNa` recusa linha de conta `cancelada` (N10).

- [ ] **Step 1: Testes que falham** (as recusas novas):
  - conta com `retirada_versao_id` setada por update → as três actions devolvem `msgContaRetirada(2)`;
  - `baixarPagamento` na linha de uma conta com `status 'cancelada'` → `MSG_CONTA_CANCELADA`;
  - desfazer a baixa de uma linha paga de conta retirada → ok.
- [ ] **Step 2:** Com a trava → FAIL.
- [ ] **Step 3:** Extraia sem mudar o comportamento. `lerItens` sai de `aprovacoes.ts`.
- [ ] **Step 4:** Com a trava, a suíte de integração **inteira** → PASS (prova a extração).
- [ ] **Step 5:** Commit `refactor(ajustes-4): núcleos de conta e previsto e recusas da conta retirada`.

### Task 9: Antes da venda — tipo, motivo, valor negociado e "Registrar negociação"

**Files:** Modify `src/domain/aprovacoes.ts` (`envioSchema`), `src/server/actions/aprovacoes.ts`, `src/server/actions/vendas.ts`, `src/domain/venda-entrada.ts` (`motivoNegociacaoSchema`) · Test `tests/integracao/aprovacoes.test.ts`, `tests/integracao/vendas.test.ts`, `tests/domain/aprovacoes.test.ts`

**Interfaces — Produces:**
```ts
export type EnvioEntrada = { preco?: string | null; forma: FormaPagamento; alteracao: string; tipo?: TipoVersao; motivo?: string | null; valorNegociado?: string | null };
export type ResultadoEnvio = { ok: true; id: string; numero: number; situacao: "aprovada" | "diretor" };
export const motivoNegociacaoSchema; // trim, 10..1000, "Escreva o motivo da negociação (de 10 a 1.000 caracteres)"
export const MSG_VALOR_MENOR_TAXA = "Valor menor que a taxa de serviço";
export async function registrarNegociacao(viagemId: string, motivo: string): Promise<{ ok: true } | Falha>; // PERFIS_VENDA; substitui registrarAjustesCliente
```
Regras:
- Negociação: `motivo` obrigatório. `valorNegociado` → `preco = valor − dias × taxaServicoPorDia`, ou a fórmula quando vazio (N6, N7). A versão grava `tipo` e `motivo`.
- `aprovarComAjuste` copia `tipo`, `motivo` e `vendaId` da ajustada.
- `registrarNegociacao` na viagem `aprovado`: `em_edicao` com `notaCliente = motivo` (o que `registrarAjustesCliente` faz). Na `vendida`, chama `abrirNegociacao` (Task 11; até lá, `MSG_VIAGEM_VENDIDA`).
- `registrarAjustesCliente` sai. `/propostas` passa a importar `registrarNegociacao` (texto na Task 18).
- Nesta task, toda versão nasce `aguardando` (`situacao: "diretor"`).

- [ ] **Step 1: Testes que falham.**
  - Consultor envia `negociacao_cliente` com `valorNegociado` igual ao precoCliente da fórmula − R$ 500,00: a versão tem `preco` = fórmula − 50000, `tipo`, `motivo` e `resultado.precoCliente` = o valor informado.
  - Consultor envia `revisao_interna` com `preco` → ignorado (fórmula), como hoje.
  - `valorNegociado` menor que a taxa de serviço → `MSG_VALOR_MENOR_TAXA` no campo `valorNegociado`.
  - Negociação sem motivo → erro no campo `motivo`.
  - Sem `tipo` → `revisao_interna` (N6).
  - Resposta ao consultor: `Object.keys(r).sort()` = `["id","numero","ok","situacao"]`.
  - `aprovarComAjuste` de uma negociação → a nova tem o mesmo `tipo` e `motivo`.
  - `registrarNegociacao` com motivo de 9 caracteres → recusa; com motivo válido numa viagem `aprovado` → `em_edicao` com `notaCliente`; operacional e fin_estrategico também registram (C4).
- [ ] **Step 2:** Com a trava → FAIL. **Step 3:** Implemente. **Step 4:** Com a trava, `aprovacoes`, `vendas` e `inventario-acesso` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): tipo, motivo e valor negociado no envio`.

### Task 10: Aprovação automática antes da venda, nova forma e herança

**Files:** Modify `src/server/actions/aprovacoes.ts`, `src/server/actions/vendas.ts` (`pedirNovaForma`), `src/domain/venda-entrada.ts` (`novaFormaSchema`: `nota` → `motivo` obrigatório), `src/server/queries/viagens.ts` (`listarPedidosAprovacao`: `aprovadaAutomaticamente` nos decididos) · Test `tests/integracao/aprovacoes.test.ts`, `tests/integracao/vendas.test.ts`

**Interfaces — Consumes:** `dentroDaMargemMinima`, `herdarAjustes`, `nadaMudou` (Tasks 1–2). **Produces:**
```ts
async function versaoVigenteNa(tx, v): Promise<VersaoLinha | null>;              // aprovada (antes) ou a da venda (depois)
async function substituidasNa(tx, viagemId): Promise<Snapshot[]>;                 // devolvidas com MOTIVO_SUBSTITUIDA, numero desc
PedidoLista.aprovadaAutomaticamente: boolean; PedidoLista.tipo: TipoVersao; PedidoLista.motivo: string | null
```
Regras (§6.2, §6.3):
- Negociação com versão aprovada: rateio da vigente; `itens = herdarAjustes(vigente.snapshot, substituidas, itensDoSnapshot(lidos))`.
- Forma antecipada → `MSG_SEM_ANTECIPACAO` (R8).
- `margem_minima_pct` = `regrasVigentes().margemMinimaPct`.
- Dentro da margem: a versão nasce `aprovada` com `aprovada_automaticamente`, `decidido_em = agora` e `decidido_por = null`; a viagem fica `aprovado` com `versaoAprovadaId` = nova e `notaCliente` nulo; `situacao "aprovada"`.
- Fora da margem: o fluxo de hoje.
- Revisão interna nunca é automática.
- `pedirNovaForma`: `negociacao_cliente` com o motivo e a mesma regra; dentro da margem, a viagem continua `aprovado` com a nova.

- [ ] **Step 1: Testes que falham** (fixture `vendida({ regras: { custoFixoMensal: "0" } })` ou o fluxo até `aprovado` com essas regras, N17; `margemMinimaPct` ajustada pelo Diretor em `salvarRegras` para cair de cada lado):
  - negociação com `margemMinimaPct "0.000"` → aprovada automática, viagem `aprovado`, `versaoAprovadaId` nova, `decididoPor null`, `margemMinimaPct "0.000"` gravada;
  - com `"99.000"` → `aguardando`, viagem `aguardando_aprovacao`;
  - **limite exato:** `margemMinimaPct` = o `final/preco` da versão em milésimos arredondado para cima +1 → Diretor; para baixo → automática (o teste lê `resultado` de uma primeira versão para calcular);
  - revisão interna com `"0.000"` → `aguardando`;
  - forma antecipada na negociação → `MSG_SEM_ANTECIPACAO`, nenhuma versão criada;
  - Diretor ajusta o valor do hotel (V2 `aprovada_com_ajuste`), consultor registra a negociação, reduz o passeio e envia: o hotel da V3 tem o valor ajustado e a marca; o rateio é o da V2;
  - V3 sem mudar nada, preço e forma iguais → recusa "Nada mudou em relação à versão vendida." **só depois da venda** (antes da venda, a igualdade é aceita, como hoje);
  - `pedirNovaForma` com motivo e `"0.000"` → `aprovada` automática, viagem `aprovado`; sem motivo → erro no campo `motivo`; com `"99.000"` → `aguardando`, e devolvida → `aprovado` com a anterior (hoje);
  - `listarPedidosAprovacao().decididos` traz a automática com `aprovadaAutomaticamente: true`.
- [ ] **Step 2:** FAIL. **Step 3:** Implemente. **Step 4:** Com a trava, `aprovacoes`, `vendas` e `paineis` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): aprovação automática da negociação pela margem mínima`.

### Task 11: Depois da venda — abrir, editar, passageiros, desistir e a montagem da versão

**Files:** Create `src/server/actions/negociacoes.ts`, `src/server/vendas/negociacao.ts`, `src/server/vendas/montar-versao.ts`, `tests/helpers/negociacao.ts` · Modify `tests/helpers/venda.ts` (opção `regras`, N17), `src/server/queries/viagens.ts` (`listarOrcamentos`: `negociacaoAberta: boolean`, para o selo da lista, §7.1), `src/server/actions/viagens.ts` (`travarViagemEdicao`, `alterarOrcamento`), `src/server/actions/vendas.ts` (`registrarNegociacao` na vendida), `src/domain/venda-entrada.ts` (`MSG_DATAS_DEPOIS_DA_VENDA`) · Test `tests/integracao/negociacoes.test.ts` (novo)

**Interfaces — Produces:**
```ts
// actions/negociacoes.ts ("use server"; abrir é interno)
export async function definirPassageirosDaNegociacao(viagemId: string, pessoaIds: string[]): Promise<{ ok: true } | Falha>; // PERFIS_VENDA
export async function desistirNegociacao(viagemId: string): Promise<{ ok: true } | Falha>;                                  // PERFIS_VENDA
// server/vendas/negociacao.ts (server-only)
export async function abrirNegociacaoNa(tx, usuarioId, v: ViagemLinha, motivo: string): Promise<{ ok: true } | Falha>; // R1, R2, R6 (nome e dd/mm), versão aguardando; foto; notaCliente
export async function negociacaoEmAndamentoNa(tx, viagemId): Promise<NegociacaoLinha | null>;
// montar-versao.ts (server-only)
export type VersaoMontada = { snapshot: Snapshot; preco: bigint; forma: FormaPagamento; dias: number; rateio: Rateio; regrasVersaoId: string; resultado: ResultadoVersao; margemMinimaPct: string };
export async function montarVersaoNa(tx, v: ViagemLinha, entrada: { forma: FormaPagamento; valorNegociado: bigint | null; tipo: TipoVersao; precoEstrategico: bigint | null },
  ctx: { vigente: VersaoLinha | null; negociacao: NegociacaoLinha | null; usuarioId: string }): Promise<VersaoMontada | Falha>; // usado pelo envio (Tasks 9-10 passam a chamá-la) e pela prévia
// tests/helpers/negociacao.ts
export async function negociada(f: Fixture, mudar: (ctx) => Promise<void>, o?: { forma?: FormaPagamento; valorNegociado?: string; passageiros?: string[] }): Promise<{ versaoId: string }>;
// abre, roda `mudar` (actions de item/cotação), monta e insere a versão `aprovada` automática com venda_id (só para os testes do núcleo, Tasks 12–13)
```
Regras (§6.4):
- `travarViagemEdicao` aceita `vendida` com negociação `aberta`. Sem ela → `MSG_VIAGEM_VENDIDA` (R11); `enviada` → "Negociação enviada ao Diretor. Aguarde a decisão.".
- `alterarOrcamento` na vendida → `MSG_DATAS_DEPOIS_DA_VENDA` (R9).
- Depois da venda, `montarVersaoNa` usa as regras da versão da venda e o limite das vigentes, e `snapshot.passageiros` vem de `negociacoes.passageiros` quando a lista existe.
- `desistirNegociacao` (R12 com `enviada`):
  - restaura itens e cotações da foto (campos, `excluido_em`, `escolhida`);
  - exclui logicamente o que foi criado depois;
  - roda `sincronizarTaxaRoteiro` com as regras da venda;
  - grava `desistida` e `notaCliente` nulo, tudo auditado.

- [ ] **Step 1: Testes que falham.**
  - consultor registra a negociação numa vendida → negociação `aberta`, foto com 5 itens (4 da fixture + taxa), `notaCliente`;
  - registrar de novo → R6 "Já há uma negociação em andamento nesta viagem, aberta por <nome> em dd/mm.";
  - venda de cartão direto (`vendida({ cartao: "hotel" })`) → R2; viagem conciliada → R1;
  - negociação aberta com a viagem em andamento (`inicio` no passado por update) → aceita (C8);
  - `salvarCotacao`, `removerItem` e `escolherCotacao` na vendida sem negociação → `MSG_VIAGEM_VENDIDA`; com negociação → ok, e nenhuma linha de `contas_pagar`, `pagamentos_fornecedor`, `parcelas_receber` ou `comissoes` muda (comparação das linhas inteiras antes e depois);
  - `alterarOrcamento` com datas na vendida → R9;
  - `definirPassageirosDaNegociacao([])` → a mensagem de "pelo menos um"; com uma pessoa de outro cliente → `MSG_PASSAGEIRO_ALHEIO`; válida → `negociacoes.passageiros` gravado e `viagem_passageiros` **sem mudança**;
  - `desistirNegociacao` depois de editar valor, remover o passeio e criar um item → os itens e cotações ativos ficam iguais à foto (comparação campo a campo), o item criado fica excluído, a negociação `desistida` e `notaCliente` nulo;
  - `montarVersaoNa` depois da venda usa `regrasVersaoId` da versão da venda mesmo com os Parâmetros vigentes alterados;
  - aéreo sem fornecedor ou com fornecedor excluído → `MSG_SEM_FORNECEDOR` (C9).
- [ ] **Step 2:** FAIL. **Step 3:** Implemente. O envio das Tasks 9–10 passa a usar `montarVersaoNa`. **Step 4:** Com a trava, `negociacoes`, `aprovacoes` e `viagens` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): negociação depois da venda (abrir, editar, passageiros, desistir)`.

### Task 12: Núcleo da aplicação I — estado, venda, parcelas, passageiros e resumo

**Files:** Create `src/server/vendas/aplicar-versao.ts` · Test `tests/integracao/aplicar-versao.test.ts` (novo)

**Interfaces — Consumes:** `planejarAplicacao` (Task 5), `negociada` (Task 11). **Produces:**
```ts
export async function lerEstadoDaVendaNa(tx: Transacao, viagemId: string, opcoes: { travar: boolean }): Promise<EstadoVenda>; // travas na ordem das Global Constraints
// cicloDeHojePago: conta com forma cartao_corporativo → cartão da última linha com cartaoId; fatura (cartão, ciclo de hoje por cicloDoCartao) existente com status 'baixado'. Leitura sem criar fatura; a trava de verdade fica em travarFaturasNa dentro de atualizarPrevistoNa
export async function aplicarVersaoNaVendaNa(tx: Transacao, usuarioId: string, versaoId: string): Promise<{ ok: true; resumo: ResumoAplicacao } | { ok: false; recusas: Recusa[] }>;
// chamador já travou a viagem; recusa antes de qualquer escrita
```
O que a aplicação escreve:
- `vendas` (`versao_id`, `total`, `forma`, `parcelas`) e `viagens.versao_aprovada_id`;
- as parcelas: altera no lugar, apaga e cria, sempre auditando;
- os passageiros (N16), conferindo de novo com `conferirPassageiros` (falha → R13);
- a negociação (`aplicada`, `versao_id`, `encerrada_*`) e `notaCliente` nulo;
- a versão (`aplicada_por`, `aplicada_em`, `aplicacao = resumo`).

As contas são a Task 13. Nesta task, um plano de contas diferente de `manter` lança "contas: Task 13".

- [ ] **Step 1: Testes que falham.**
  - desconto de R$ 500,00 com a parcela 1 recebida (baixa pela action): a parcela 1 fica igual campo a campo, a parcela 2 = total novo − valor da 1, Σ = `vendas.total` = `resultado.precoCliente`, e Σ `taxa_prevista` = `resultado.taxa` (salvo o excesso);
  - troca para boleto 4x com nada recebido: parcelas 1–2 alteradas, 3–4 criadas, `total_parcelas 4`;
  - a venda a completar (`aCompletar`) continua `conferida_em` nula depois de aplicar (C2), e os vencimentos em aberto são reaproveitados;
  - passageiros: `entram [p3]`, `saem [p2]` → `viagem_passageiros` = `{p1, p3}`, duas auditorias; `roteiroDaViagem` lê p3; o "por pessoa" de `obterProposta` = `resultado.porPessoa` da V2;
  - R4: anexo (`anexos` dono `parcela`) na parcela que seria apagada → `{ ok: false, recusas: [{ codigo: "R4", … }] }` e nenhuma linha mudou;
  - R3: total abaixo do recebido → recusa, nada gravado;
  - `aplicacao` tem `totalAntes`, `totalDepois`, `parcelasAntes`, `parcelasDepois` e `faturaEmitida`;
  - `vendas.versaoInicialId` não muda.
- [ ] **Step 2:** FAIL. **Step 3:** Implemente. **Step 4:** Com a trava → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): aplicação da V2 nas parcelas e passageiros`.

### Task 13: Núcleo da aplicação II — contas, pagamentos, comissões e a ponte

**Files:** Modify `src/server/vendas/aplicar-versao.ts`, `src/server/queries/vendas.ts` (`calcularMargens`, `ContaVendida.retirada`, `MargensVendida.negociacoes`, leitura das versões aplicadas) · Test `tests/integracao/aplicar-versao.test.ts`, `tests/integracao/financeiro-viagem.test.ts`

**Interfaces — Consumes:** `criarContaDaVendaNa`, `atualizarPrevistoNa`, `cancelarComissaoNa` (Task 8). **Produces:**
```ts
ContaVendida.retirada: { numero: number } | null
MargensVendida.negociacoes: { numero: number; final: string; finalPct: string }[] // a inicial e as aplicadas, por numero
```
Execução de cada `PlanoConta`:
- `ajustar`:
  - chama `atualizarPrevistoNa(…, previstoBrl, "Negociação com o cliente: V{n}", { antes, depois })` com a linha da conta **antes** do update dos campos (o `cambioAplicado` antigo converte o previsto antigo na moeda);
  - depois grava os campos e `previstoVendaBrl`, com uma auditoria;
  - na comissão não cancelada, só o plano (`baseBrl`, `pct`, `valorPrevisto`).
- `cancelar`: `status 'cancelada'`, `retirada_*` e `cancelarComissaoNa`.
- `retirar`:
  - apaga as linhas da lista e grava `retirada_*`, `previstoBrl`, `previstoVendaBrl 0` e o status;
  - cancela a comissão prevista, ou zera o `valorPrevisto` da recebida.
- `criar`: `criarContaDaVendaNa` com `vencimentoPadraoFornecedor(inicio, hoje)`.

Em `calcularMargens`, a conta retirada não chama `naVenda`: `comissaoNaVenda 0`, sem `trocaDeTipo` e com o rótulo "Retirado na negociação: <fornecedor>".

- [ ] **Step 1: Testes que falham.** Uma linha por coluna da tabela §6.6. Em **cada caso**, `obterViagemVendida(...).estrategico.ponte` não é erro e o último valor = `real.final`, com e sem a comissão do hotel recebida.
  - hotel com valor novo (continua): `previsto_venda_brl` da V2; linha em aberto reescalada; comissão com o plano novo; com a comissão recebida, a ponte mostra "Comissão recebida: Palazzo Hotels" com a diferença;
  - passeio retirado sem nada pago → conta `cancelada`, linha em aberto fica, `listarLancamentos` a mostra "cancelado";
  - passeio retirado com a linha paga → conta ativa, `retirada_versao_id`, `previsto_venda_brl 0`, ponte com "Retirado na negociação: Roma Tours";
  - transfer trocado de fornecedor → a antiga retirada ou cancelada, uma conta nova no mesmo item, e o índice aceita;
  - item novo (passeio no Vaticano) → conta nova à vista, vencendo em `vencimentoPadraoFornecedor`, e comissão se o fornecedor é comissionado;
  - hotel com a linha num cartão corporativo, fatura aberta, retirado → a linha fica e a conta fica retirada;
  - fatura do cartão paga e aumento → R7, nada gravado;
  - pagamento pago acima do novo valor → previsto = pago e `aplicacao.pagoAcima` com o valor;
  - conta com reembolso da 5b ligado → retirada, nunca cancelada;
  - linha paga e conciliada no extrato (6b) → a linha e a conciliação ficam iguais campo a campo;
  - só preço ou forma → as contas ficam iguais campo a campo;
  - aéreo com valor novo → ajustado, fora da margem;
  - transfer em EUR com valor novo (`1.000,00` → `800,00`, mesmo câmbio) → a linha em aberto fica com `valor_original 80000n` e `valor_brl_previsto` = o previsto novo da conta (EUR × câmbio aplicado, sem o desconto);
  - V3 sobre uma V2 que retirou o passeio, trazendo o passeio de volta → conta nova, e a retirada continua como estava;
  - `margensVendidas` depois de duas aplicações → `negociacoes` com três entradas (V inicial, V2, V3), em ordem.
- [ ] **Step 2:** FAIL. **Step 3:** Implemente. **Step 4:** Com a trava, `aplicar-versao`, `financeiro-viagem`, `paineis`, `cartoes`, `conciliacao` e `reembolsos` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): aplicação da V2 nas contas e comissões, ponte com retirada`.

### Task 14: Envio pós-venda, decisões do Diretor e corrida

**Files:** Modify `src/server/actions/aprovacoes.ts` (`enviarParaAprovacao`, `travarPedido`, `decidir` captura `Desfazer`, `aprovar`, `aprovarComAjuste`, `devolver`) · Test `tests/integracao/negociacoes.test.ts`

**Interfaces — Consumes:** `montarVersaoNa`, `aplicarVersaoNaVendaNa`, `mensagemDaRecusa`.

Regras (§6.4):
- O envio na vendida exige a negociação aberta (R11), força a negociação e grava `venda_id`. R10 vem do plano.
- **Toda recusa do plano recusa o envio**, com a mensagem pelo perfil (N12).
- Dentro da margem: versão `aprovada` e a aplicação na mesma transação.
- Fora da margem: versão `aguardando` e negociação `enviada`, com `versao_id`.
- A viagem nunca sai de `vendida`.
- `travarPedido` aceita a vendida se `ver.vendaId`.
- `aprovar`/`aprovarComAjuste` com `venda_id`: aplicam sob a trava; a recusa vira `Desfazer` com a mensagem detalhada; `mudarStatusViagem` **não** é chamada.
- `devolver` com `venda_id`: negociação `aberta`.

- [ ] **Step 1: Testes que falham.**
  - (fixture `vendida({ regras: { custoFixoMensal: "0" } })`, N17, em todos os casos desta task) consultor envia com desconto dentro da margem (`"0.000"`) → `{ situacao: "aprovada" }`, as chaves exatas, `vendas.versao_id` = nova, viagem `vendida`, negociação `aplicada`;
  - com `"99.000"` → `situacao "diretor"`, viagem `vendida`, `listarPedidosAprovacao().aguardando` contém a versão e o aviso `aprovacao` conta 1; editar → "Negociação enviada ao Diretor. Aguarde a decisão.";
  - `devolver` → negociação `aberta`, edição liberada; reenviar → versão nova;
  - `aprovar` → aplicada; `aprovarComAjuste` → a nova `aprovada_com_ajuste` com `venda_id` é a aplicada;
  - entre o envio e a aprovação, o financeiro anexa um documento na parcela que seria apagada → `aprovar` devolve a mensagem detalhada R4 e a versão continua `aguardando`;
  - consultor numa negociação que cairia em R3 → a mensagem do §6.7 sem "R$";
  - desistir com a negociação `enviada` → R12;
  - **corrida 1:** `Promise.all([enviar, enviar])` dentro da margem → uma `situacao "aprovada"`, a outra `MSG_VIAGEM_VENDIDA`; uma versão com `aplicada_em`;
  - **corrida 2:** `Promise.all([aprovar(id), aprovar(id)])` → uma ok, a outra `MSG_JA_DECIDIDO`, uma aplicação;
  - **corrida 3:** a parcela 1 recebida antes; `Promise.all([baixarParcela(parcela 2), aprovar(id)])` com uma V2 de total **maior** e na mesma forma (para a baixa vencedora nunca levar a R3) → Σ parcelas = `vendas.total`, a parcela 1 igual campo a campo, e a parcela 2 recebida pelo valor antigo (o novo total cai numa parcela nova) ou alterada em aberto (os dois finais aceitos);
  - **corrida 4:** `Promise.all([baixarPagamento(pagPasseio), aprovar(id que retira o passeio)])` → ou a conta fica retirada com a linha paga e `previsto_venda_brl 0`, ou a conta fica cancelada e a baixa recusada (`MSG_CONTA_CANCELADA` ou `PAGAMENTO_NAO_ENCONTRADO`); a ponte fecha.
- [ ] **Step 2:** FAIL. **Step 3:** Implemente. **Step 4:** Com a trava, `negociacoes`, `aprovacoes`, `aplicar-versao` e `avisos` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): envio e decisão da V2 depois da venda`.

### Task 15: Fatura — motivo `negociacao_a_conferir` e a forma no retrato

**Files:** Modify `src/domain/faturas.ts`, `src/server/financeiro/faturas.ts` (`motivosDasVendas`, `situacaoAtualDasVendas`) · Test `tests/domain/faturas.test.ts`, `tests/integracao/faturas.test.ts`

**Interfaces — Produces:**
- `MotivoBloqueioFatura` com `"negociacao_a_conferir"`; `ROTULO_BLOQUEIO_FATURA.negociacao_a_conferir = "Negociação a conferir"`; `MSG_BLOQUEIO_FATURA.negociacao_a_conferir = "Negociação a conferir"`.
- `SituacaoParaFaturar.negociacaoAConferir: number | null` (o maior `numero` das versões da venda com `aplicada_em` não nulo e `conferida_em` nulo); o detalhe é `o financeiro ainda não conferiu a V${n}`.
- `ONDE_RESOLVER_BLOQUEIO.negociacao_a_conferir` (N15); `RetratoComparavel.forma` e `VendaAtual.forma` (N15).

- [ ] **Step 1: Testes que falham.**
  - domínio: o teste da etapa 5 "só outra `forma` → `false`" é **invertido** (passa a `true`, N15); `motivosParaNaoFaturar({ …conferida, negociacaoAConferir: 3 })` → `[{ motivo: "negociacao_a_conferir", detalhe: "o financeiro ainda não conferiu a V3" }]`; `mensagemDoBloqueio` = "Negociação a conferir: o financeiro ainda não conferiu a V3"; `retratoMudou` com só a `forma` diferente → `true`.
  - integração:
    - fatura emitida, V2 aplicada → `listarFaturas` a mostra desatualizada, e `reemitirFatura` → a mensagem do bloqueio; depois de `conferirNegociacao` (Task 16; aqui por update direto de `conferida_em`) → reemite no mesmo número;
    - V2 só de passageiros → a fatura não fica desatualizada;
    - V2 com um passageiro novo sem passaporte → `emitirFatura` e `reemitirFatura` recusam pelo `dados_para_faturar` da etapa 3 depois da conferência.
- [ ] **Step 2:** FAIL. **Step 3:** Implemente. **Step 4:** Com a trava, `faturas` e `conferencia-venda` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): fatura espera a conferência da negociação`.

### Task 16: Conferência pelo financeiro, aviso e conciliação

**Files:** Modify `src/server/actions/negociacoes.ts` (`conferirNegociacao`), `src/domain/avisos.ts`, `src/server/avisos/central.ts` + `index.ts`, `src/server/actions/financeiro-viagem.ts` (`conciliar`) · Create `src/server/avisos/negociacoes.ts` · Test `tests/integracao/negociacoes.test.ts`, `tests/integracao/avisos.test.ts`, `tests/domain/avisos.test.ts`

**Interfaces — Produces:**
```ts
export type ConferenciaEntrada = { nota?: string | null; parcelas?: { id: string; vencimento: string }[] };
export async function conferirNegociacao(versaoId: string, dados: ConferenciaEntrada): Promise<{ ok: true } | Falha>; // PERFIS_FINANCEIRO
export async function avisosDeNegociacoes(): Promise<AvisoCentral<"negociacao_a_conferir">[]>; // exigirPerfil(...perfisDoSetor("Financeiro"))
export const MSG_NEGOCIACAO_EM_ANDAMENTO = "Há uma negociação em andamento nesta viagem";
export const MSG_NEGOCIACAO_A_CONFERIR = "Há uma negociação a conferir nesta viagem";
```
Regras (§6.9):
- `conferirNegociacao` trava a viagem e marca esta versão e as negociações anteriores não conferidas da viagem com o mesmo `conferida_por`/`conferida_em`. A nota tem até 500 caracteres. Vencimentos (N14) só com a venda conferida; com a venda a completar → "Venda a completar: confira os vencimentos em Venda a completar". Tudo auditado.
- O aviso é um por viagem (a versão mais recente), com o título e o passo exatos, detalhe "Aprovada sem o Diretor|Aprovada pelo Diretor · antes da venda|depois da venda · total de R$ X para R$ Y" (totais ao cliente), `href "/financeiro/negociacoes"` e `dispensavel: true` (N8).
- `conciliar` recusa `MSG_NEGOCIACAO_EM_ANDAMENTO` com negociação `aberta`/`enviada` e `MSG_NEGOCIACAO_A_CONFERIR` com uma pós-venda aplicada e não conferida.

- [ ] **Step 1: Testes que falham.**
  - consultor e operacional em `conferirNegociacao` → "Sem permissão";
  - financeiro confere a V3 → V2 e V3 com o mesmo `conferida_em`;
  - parcelas fora de ordem → `MSG_ORDEM_VENCIMENTOS`; vencimento antes do aceite → a mensagem da etapa 2; o conjunto diferente → `MSG_PARCELAS_MUDARAM`; válido → vencimentos gravados, valor e meio iguais;
  - aviso: fin_operacional recebe; consultor não recebe; dispensar não confere; conferir tira o aviso;
  - `conciliar` com negociação aberta → `MSG_NEGOCIACAO_EM_ANDAMENTO`; com aplicada e não conferida → `MSG_NEGOCIACAO_A_CONFERIR`; depois de conferir e quitar → concilia.
- [ ] **Step 2:** FAIL. **Step 3:** Implemente. **Step 4:** Com a trava, `negociacoes`, `avisos`, `financeiro-viagem` e `npx vitest run tests/domain/avisos.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): conferência da negociação, aviso e trava da conciliação`.

### Task 17: Leituras — comparação, lista a conferir, prévia e inventário de acesso

**Files:** Create `src/server/queries/negociacoes.ts` · Modify `src/server/queries/viagens.ts` (`versoesDe`, `obterPrecificacao`: `tipoSugerido`, `motivoSugerido`, `negociacao`), `obterPedido` (selo e prévia) · Test `tests/integracao/negociacoes.test.ts`, `tests/integracao/inventario-acesso.test.ts`

**Interfaces — Produces:**
```ts
export async function compararVersoes(viagemId: string, de: number, para: number): Promise<Comparacao | null>; // exigirPerfil(); estrategico só p/ veCamadaEstrategica
export type Comparacao = { de: LadoComparacao; para: LadoComparacao; itens: (DiferencaItem & { servico: string; tipo: TipoItem; cidade: string | null; fornecedor: [string|null, string|null];
  diarias: [number|null, number|null]; datas: [string|null, string|null]; precoNoPacote: [string|null, string|null] })[];
  estrategico?: { de: { custo: string; imposto: string; taxa: string; final: string; finalPct: string }; para: { … }; diferencaFinal: string } };
type LadoComparacao = { numero: number; tipo: TipoVersao; precoCliente: string; porPessoa: string; forma: string; taxaServico: string };
export async function negociacoesAConferir(aba: "a_conferir" | "conferidas"): Promise<LinhaConferencia[]>; // PERFIS_FINANCEIRO; uma por viagem; conferidas dos últimos 90 dias
export async function detalheDaConferencia(versaoId: string): Promise<DetalheConferencia | null>; // comparação estratégica, aplicacao, pendências (§6.9)
export async function previaDaNegociacao(viagemId: string, versaoId?: string): Promise<{ plano: ResumoAplicacao | null; recusas: string[] } | null>; // diretor + financeiros; mensagens detalhadas
VersaoFicha += { tipo; motivo; aprovadaAutomaticamente; depoisDaVenda; aplicadaEm: string | null; conferida: { por: string | null; em: string } | null }
FichaPrecificacao += { tipoSugerido: TipoVersao; motivoSugerido: string | null; negociacao: { situacao; motivo; abertaPor; abertaEm; passageiros: string[] | null } | null }
```
Padrão da comparação: a vigente contra a aprovada anterior. Números inválidos → `null`.

- [ ] **Step 1: Testes que falham.**
  - comparação como consultor → sem a chave `estrategico`; percorrendo o objeto inteiro, nenhuma chave `custo`, `imposto`, `taxa`, `final`, `finalPct`, `margemMinimaPct`; Σ `precoNoPacote` de `para` = `preco` da versão;
  - como Diretor → `estrategico.diferencaFinal` = `final(para) − final(de)`;
  - `versoesDe` como consultor → sem `margemMinimaPct`;
  - `negociacoesAConferir` como consultor → `ErroAcesso`; com duas versões a conferir na mesma viagem → uma linha (a mais recente);
  - `previaDaNegociacao` como consultor → `ErroAcesso`; como Diretor, numa negociação aberta com anexo na parcela a apagar → `recusas` com o texto detalhado R4;
  - `inventario-acesso.test.ts` ganha `registrarNegociacao`, `definirPassageirosDaNegociacao`, `desistirNegociacao`, `enviarParaAprovacao` na negociação e `compararVersoes` para consultor e operacional, com a mesma varredura recursiva de chaves, e `conferirNegociacao`, `previaDaNegociacao` e `negociacoesAConferir` recusados antes de qualquer trabalho.
- [ ] **Step 2:** FAIL. **Step 3:** Implemente. **Step 4:** Com a trava, `negociacoes`, `inventario-acesso` e `viagens` → PASS.
- [ ] **Step 5:** Commit `feat(ajustes-4): leituras de comparação, conferência e prévia`.

### Task 18: Telas da negociação (ficha, Propostas, vendida, envio, versões)

**Files:** Modify `src/app/(app)/propostas/painel.tsx` + `estado.ts`, `src/app/(app)/viagens/[id]/page.tsx`, `painel.tsx`, `envio.tsx`, `versoes.tsx`, `viagem-vendida.tsx`, `viagem-vendida-operacional.tsx` · Create `src/app/(app)/viagens/[id]/negociacao.tsx`

**Interfaces — Consumes:** Tasks 9–11, 14 e 17.

- [ ] **Step 1:** Propostas e ficha (§7.1): "Cliente pediu ajustes" vira "Registrar negociação" com o motivo; na ficha, o botão fica ao lado de "Registrar resposta do cliente".
- [ ] **Step 2:** O bloco "Negociação" vai em `ViagemVendidaOperacional` e em `ViagemVendidaView`. Os três estados do §7.1 têm a faixa `ouro`, "Enviar negociação" e "Desistir". Com a negociação aberta, `page.tsx` monta o `Painel` de edição a partir de `obterPrecificacao`, sem o envio comum. No cabeçalho, só os passageiros (a lista de marcar de `FormularioOrcamento`, que grava por `definirPassageirosDaNegociacao`). Para quem vê a camada estratégica, a prévia "Efeito na venda" (`previaDaNegociacao`).
- [ ] **Step 3:** `envio.tsx`:
  - campos "Tipo", "Motivo" e "Valor negociado com o cliente (total)" (só na negociação), além da forma;
  - pré-marcados por `tipoSugerido`/`motivoSugerido`;
  - na resposta, só "Negociação aprovada: V{n}" ou "A negociação foi para o Diretor";
  - nenhum número de margem ou limite para consultor e operacional.
- [ ] **Step 4:** `versoes.tsx`:
  - "V{n}", o selo do tipo (laranja / cinza), "Aprovada sem o Diretor", "Depois da venda" e "Aplicada à venda em dd/mm";
  - "Conferida por <nome> em dd/mm", "A conferir" (`ouro`) ou "Anterior ao registro de conferência";
  - o motivo e "Comparar com a anterior".
- [ ] **Step 5:** `npm run lint && npm run typecheck`. Na tela (porta 3001, seed com a trava), 1440 e 390 px, console sem erro: consultor registra a negociação pós-venda, edita, troca um passageiro e envia com desconto. Em "Ver código-fonte" e no payload RSC, nenhuma margem. Commit `feat(ajustes-4): telas da negociação`.

### Task 19: Telas de comparação, Aprovações, Negociações a conferir e ponte

**Files:** Create `src/app/(app)/viagens/[id]/versoes/comparar/page.tsx`, `src/app/(app)/financeiro/negociacoes/page.tsx` (+ `detalhe.tsx`) · Modify `src/app/(app)/aprovacoes/painel.tsx`, `src/components/shell.tsx` (item "Negociações" depois de "Faturas"), o bloco da ponte em `viagem-vendida.tsx`, `src/app/(app)/financeiro/faturas/page.tsx` (link do selo)

- [ ] **Step 1:** Comparação (§7.2):
  - linhas por item, selos "entrou"/"saiu"/"mudou" com a célula em `terracota` (sem fundo);
  - "Preço no pacote" para todos (aéreo "vendido à parte"), linha "Taxa de serviço" e totais;
  - o bloco estratégico só quando vier.
- [ ] **Step 2:** Aprovações (§7.3):
  - selo "Negociação com o cliente" e motivo; "Depois da venda" e "Efeito na venda";
  - recusas pendentes em `ouro`, com "Aprovar" desabilitado;
  - nos Decididos, "Aprovada sem o Diretor (margem final igual ou acima da mínima de 15,0%)", com o valor de `margemMinimaPct` da versão.
- [ ] **Step 3:** `/financeiro/negociacoes` (§7.4):
  - abas "A conferir" e "Conferidas";
  - as colunas do spec, com a diferença em `terracota` e as pendências em `ouro`;
  - o detalhe com a comparação, "O que a aplicação fez", as pendências com links (Reembolsos com a conta pré-escolhida, ficha do cliente, dailies, "Reemitir") e "Marcar como conferida" com nota e vencimentos (o componente da conferência da etapa 2).
- [ ] **Step 4:** Ponte: as linhas "Margem planejada na venda (V1)" e "Negociação V{n}: −R$ z" acima, separadas por um fio (de `negociacoes`). Parâmetros mostra "Margem mínima" sem código novo (`CAMPOS`). O selo "Negociação a conferir" da fila de faturas usa `ONDE_RESOLVER_BLOQUEIO`.
- [ ] **Step 5:** `npm run lint && npm run typecheck`. Na tela: o Diretor vê "Efeito na venda" e aprova; o financeiro confere e reemite a fatura; a comparação como consultor e como Diretor; 1440 e 390 px. Commit `feat(ajustes-4): comparação, aprovações e negociações a conferir`.

### Task 20: Seed, HANDOFF e verificação final

**Files:** Modify `scripts/seed-vendas.ts` (ou `seed-5b`), `docs/HANDOFF.md`

- [ ] **Step 1:** Seed idempotente:
  - uma venda parcelada com uma parcela recebida, um pagamento pago e uma V2 aplicada a conferir;
  - uma negociação aberta noutra vendida;
  - rodar duas vezes não duplica (a segunda cria 0).
- [ ] **Step 2:** HANDOFF:
  - linha da branch;
  - seção "Etapa 4 — Negociação e Proposta V2", com o que a etapa entrega, as decisões N1–N16 e a observação O1;
  - as convenções novas em §4: a conta retirada nunca volta; parcela em aberto alterada no lugar; plano da comissão rebaseado; `aplicarVersaoNaVendaNa` como único caminho que troca `vendas.versao_id`;
  - as migrações em "Organização do código".
- [ ] **Step 3:** `npm run lint && npm run typecheck && npm test`. Com a trava: `db reset`, `db:migrate`, a suíte de integração **inteira**, `seed:local` duas vezes.
- [ ] **Step 4:** Na tela, os cinco perfis do seed, o roteiro do spec §13 "Na tela". Commit `docs(ajustes-4): HANDOFF da etapa 4`.

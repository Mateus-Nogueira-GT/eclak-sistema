# Plano de implementação da Etapa 2 — Acesso financeiro e venda dividida

> **Para agentes:** use superpowers:subagent-driven-development. Cada tarefa tem revisão de especificação e de qualidade antes da conclusão.

**Objetivo.** Registrar o aceite comercial e completar a venda no financeiro, com controle de acesso no servidor e conferência obrigatória para faturar.

**Arquitetura.** O aceite lança os registros existentes na transação da viagem e a conferência atualiza só parcelas abertas e dados de faturamento. A ficha e o chat usam uma projeção comercial fechada. A fila e os núcleos de fatura compartilham os mesmos motivos.

**Stack.** Next.js App Router, React, TypeScript, Zod, Drizzle/Postgres, Supabase Auth e Vitest.

**Spec.** [Etapa 2](../specs/2026-11-29-ajustes-2-acesso-financeiro-venda-design.md), inclusive o inventário §4 e o contrato §6.8.

## Decisões

- D1 e D2 valem com C1, C2, C3, C4, C5, C12, C13 e C16. Os cinco perfis registram o aceite em `/propostas`. Diretor e financeiros conferem e faturam.
- O primeiro vencimento provisório é aceite + 7 dias. O cronograma mensal preserva o total e as taxas aprovadas.
- Conferida é uma situação derivada. Vendas anteriores recebem `conferida_em = criado_em`, sem autor. A view preserva vencimentos provisórios e usa o grupo do cliente como alternativa para pessoa.
- A etapa 2 registra `venda_a_completar`. As etapas 3 e 4 completam `motivosDasVendas` e `motivosParaNaoFaturar`. A etapa 5 consome os motivos e define o tratamento de faturas canceladas.
- A caixa de experiência usa uma mensagem genérica de bloqueio nas operações para consultor e operacional, em linha com o booleano de somente leitura da ficha. O financeiro continua vendo a razão.
- O aceite valida um objeto estrito. A conferência valida os IDs e a ordem real das parcelas sob a trava. O schema padrão exige de uma a dez parcelas. Sob a trava, quando todas já tiverem sido recebidas ou canceladas, a action aceita lista vazia para gravar os dados da fatura e preserva o primeiro vencimento. Isso mantém faturável a venda com Pix integral baixado antes da conferência.

## Global Constraints

- Base `75ff256`, worktree própria e branch `claude/ajustes-2-acesso-financeiro-venda`. Branch local, sem push, PR, merge ou deploy.
- Dinheiro em centavos bigint. Hoje em America/Cuiaba. Datas ISO.
- Server Actions começam com `comPerfil`. Queries chamam `exigirPerfil`, com lista explícita para dados restritos.
- Consultor e operacional recebem só o contrato comercial. Conferir a resposta e as props no servidor. Preço de apresentação, forma e valores de cotação seguem o spec.
- Auditoria na mesma transação. Escritas de venda usam `travarViagem`. Nenhuma chamada externa dentro da transação.
- Migrações a partir da 0064 pelo Drizzle. Preservar segurança e o contrato das colunas anteriores da view.
- Integração, migração e seed exclusivamente com `/tmp/eclak-db.lock`. Rodar `npx supabase db reset && npm run db:migrate && npm run test:integracao` sob a trava e removê-la ao concluir, inclusive em falha. Supabase já em serviço. Dev exclusivamente na porta 3002.
- pt-BR, azul predominante, ouro nos avisos. Edições localizadas em `shell.tsx`, `perfis.ts` e na lista de viagens.

## Review Focus

1. Payload de aceite antigo com chave financeira é recusado por ambos os perfis comerciais.
2. Parcela quitada no dia do aceite permanece íntegra após tentativa de conferência. Exercitar também quando ela é a única parcela.
3. Duas conferências concorrentes gravam uma única transição e auditoria.
4. Uma viagem conciliada não entrega o status financeiro no HTML, nas props, na lista ou no chat de nenhum perfil comercial.
5. Um motivo de faturamento futuro barra a reemissão antes de comparar o retrato. O contador só avança após venda faturável.

### Task 1 — Migração, aceite e conferência

**Arquivos.** `src/server/db/schema/vendas.ts`, `src/server/db/schema/financeiro.ts`, `drizzle/0064*`, `drizzle/0065*`, `src/domain/{venda,venda-entrada,perfis,tarefas}.ts`, `src/server/actions/{vendas,financeiro-viagem}.ts`, `src/server/financeiro/{venda,baixas-viagem}.ts`, `scripts/seed-vendas.ts` e fixtures que fecham venda.

**Interfaces.** Produz `PERFIS_VENDA`, `primeiroVencimentoProvisorio(aceiteEm)`, `lancarVendaNa(tx, usuarioId, v, ver, dados)`, `completarVenda(vendaId, dados)` e `desfazerConferencia(vendaId)`. Produz `vendas.conferidaEm`, `vendas.conferidaPor` e `lancamentosFinanceiros.vendaACompletar`.

- [ ] Escrever testes para schema estrito, datas, backfill/CHECK, aceite pelos dois financeiros, cartão direto sem fornecedor, IDs divergentes, baixa prévia, corrida, conciliação e desfazer com fatura.
- [ ] Rodar os testes de domínio alterados para confirmar a falha anterior.
- [ ] Gerar migração do schema e migração custom da view com o contrato integral §5. Extrair o lançamento, reduzir o aceite e implementar as duas actions sob a trava de viagem. Compartilhar a validação do fornecedor de cartão. Atualizar seed e fixtures.
- [ ] Rodar os testes de domínio e registrar os casos de integração para a execução conjunta sob a trava.
- [ ] Commitar e revisar contrato, dados existentes e ordem de travas.

### Task 2 — Acesso nas rotas, consultas, páginas e chat

**Arquivos.** `src/domain/{perfis,venda}.ts`, `src/components/shell.tsx`, `src/server/queries/{vendas,viagens}.ts`, `src/server/ia/ferramentas.ts`, `src/app/(app)/{vendas,propostas,viagens}`, revalidações restantes e testes de perfis, chat, relatórios, ficha e propostas.

**Interfaces.** `obterViagemVendida(viagemId)` exige `PERFIS_FINANCEIRO`. `obterVendaOperacional(viagemId): Promise<VendaOperacional | null>` implementa exatamente §6.4. `listarPropostas` tem shape fechado sem dados de faturamento ou parcelas. `statusOperacionalDaViagem` projeta um dos três status §6.5.

- [ ] Adicionar testes de recusa e chaves exatas para os dois perfis, inclusive chat, status e saídas CSV/impressão.
- [ ] Rodar testes de perfis para confirmar o comportamento anterior.
- [ ] Mover a tela para `/propostas`, ajustar navegação e revalidações. Implementar as projeções, bifurcar a ficha no servidor e montar a conferência no ramo financeiro. Passar só o booleano da caixa de experiência. Em `src/server/actions/caixa-experiencia.ts`, usar mensagem genérica no bloqueio por conciliação para ambos os perfis comerciais e cobrir salvar, confirmar e cancelar. Proteger as demais superfícies do inventário §4.
- [ ] Rodar testes de perfis e conferir caminhos remanescentes por referências. Conferir HTML autenticado e viewport 1440/390 na validação final.
- [ ] Commitar e revisar a fronteira entre servidor, cliente e ferramentas do chat.

### Task 3 — Faturas, avisos e lançamentos

**Arquivos.** `src/domain/{faturas,avisos}.ts`, `src/server/{financeiro,queries}/faturas.ts`, `src/server/avisos/{vendas,financeiros,central}.ts`, `src/app/(app)/financeiro/{faturas,lancamentos}` e testes associados.

**Interfaces.** `motivosParaNaoFaturar(s: SituacaoParaFaturar): BloqueioFatura[]`, `mensagemDoBloqueio(b)`, `ROTULO_BLOQUEIO_FATURA`, `MSG_BLOQUEIO_FATURA` e `motivosDasVendas(leitor, vendaIds): Promise<Map<string, BloqueioFatura[]>>`. `vendasParaFaturar` entrega `bloqueios`, `faturaNome` anulável e `clienteId`.

- [ ] Escrever testes do motivo, da emissão bloqueada com contador intacto, da reemissão com motivo simulado, da emissão 1405 após conferência e da visibilidade do aviso.
- [ ] Implementar a leitura única e aplicá-la nos dois núcleos sob a trava. Derivar o selo da fila dos motivos. Adicionar aviso por venda e filtro só no aviso de parcela vencida, com selo na lista.
- [ ] Rodar os testes de domínio. Conferir anônimo e autenticado na view e verificar que a coluna nova pertence só às parcelas.
- [ ] Commitar e revisar os contratos das etapas 3 a 5.

### Task 4 — Aceitação e handoff

**Cobertura a confrontar com o inventário §4.** Os testes chamam os caminhos permitidos para detectar chaves ou valores indevidos. Nos demais, verificam recusa antes do trabalho financeiro.

- 1–4 e 10: rota e navegação, resposta direta pelo proxy, tela de Propostas e atalho de resposta na ficha aprovada.
- 5–9: chaves exatas de proposta e venda operacional, recusa da ficha financeira e HTML autenticado do aceite e da ficha.
- 11–13: projeção de status, badge “Concluída” e precificação sem camada estratégica.
- 14, 19 e 24: proposta e impressões abertas só com a informação autorizada. HTML sem parâmetros de precificação.
- 15–16: resumo e busca do chat, por ambos os perfis comerciais.
- 17, 28: avisos por perfil, exclusão da parcela provisória do aviso de vencidos e presença na lista única.
- 18, 21–22 e 26: rotas, CSV, queries e Server Actions financeiras recusam os dois perfis, inclusive a conferência, fatura e reembolso.
- 20: caixa sem custos, HTML e respostas de escrita sem a situação de pagamento.
- 23, 25, 27: aceite comum aos cinco perfis e resposta só com identificador. Cotações retêm os campos aprovados. Tarefa criada mantém a chave e os dados operacionais.
- 29–30: tarefas, roteiros, dailies, trilha e consultas por código sem dados financeiros.

- [ ] Mapear os 30 pontos do inventário a testes de recusa, projeção ou verificação autenticada da superfície, incluindo os casos em que preço de proposta e valores de cotação são autorizados.
- [ ] Rodar lint, typecheck, domínio e integração completa protegida pela trava, incluindo a suíte RLS. Fazer build e conferir o seed e as páginas com consultor, operacional e financeiro em 1440 e 390.
- [ ] Atualizar só a linha da branch, matriz de perfis e a nova seção “Etapa 2 — Acesso financeiro e venda dividida” do HANDOFF.
- [ ] Commitar, revisar a branch toda contra `75ff256`, corrigir os achados e pedir nova revisão. Repetir as validações afetadas e conferir a worktree limpa.

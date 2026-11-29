# Ajustes da call, etapa 2: acesso financeiro e venda dividida (desenho)

Data: 29/11/2026 · Base: `main` (fatias 1 a 6c, 5b e o agente do chat; mesmo commit de `claude/ajustes-call-2711`) · Pauta: `docs/ajustes-call-2026-11-27.md` item 6 e P1 · HANDOFF: `docs/HANDOFF.md` §4 · Branch prevista: `claude/ajustes-2-acesso-financeiro`, a partir de `main` depois da etapa 1.

Pedido: tirar de consultor e operacional todo acesso a dado financeiro e dividir a venda em duas partes. O comercial registra o aceite. O financeiro completa e confere.

Decisões do Mateus (29/11/2026) que valem para esta etapa:
1. **D1. "B. A venda nasce no aceite."**
   - O consultor (ou o operacional) marca "cliente aprovou".
   - O sistema gera, como hoje, venda, parcelas, contas a pagar, comissões, tarefas e envios ao Trello e ao Drive.
   - Os vencimentos são provisórios e os dados da fatura (nome e documento) ficam vazios.
   - O financeiro (diretor, fin_operacional, fin_estrategico) vê a venda em "Vendas a completar", na central de avisos da 5b. Ajusta vencimentos, meio e dados da fatura e marca a venda como conferida. (A C3, a conferir, tira o meio: ficam vencimentos e dados da fatura.)
   - A fatura não pode ser emitida antes dessa conferência.
2. **D2.** O operacional perde o acesso a financeiro igual ao consultor. As duas visões são idênticas.

Decisões do Mateus da segunda rodada (29/11/2026) que tocam esta etapa:
3. **M2.** A fatura só sai com o CPF do titular e o passaporte (número e validade) de todos os passageiros da viagem. A regra é da etapa 3. Aqui só fica o encaixe: o motivo `dados_para_faturar`, com o detalhe do que falta (§6.8).
4. **M3.** A negociação V2 depois da venda pode mudar passageiros. É da etapa 4. Aqui não muda nada.
5. **M4.** Nome ou documento da fatura errados: corrige e reemite no mesmo número. A action de correção é da etapa 5 (§6.8, contratos). Por isso `desfazerConferencia` deixa de ser o caminho para corrigir dados depois da fatura.

Decisões do Claude que esta etapa aplica (a conferir, §7):
- **P2.** Consultor e operacional não veem margem líquida em lugar nenhum. Veem só o preço do pacote e o preço de apresentação. A margem já sai do servidor só para `veCamadaEstrategica`. Esta etapa não muda isso, só confere que continua assim nas telas novas.
- **C1.** Esta etapa é dona da regra da fatura: uma função de motivos, um caminho de leitura para a fila e o núcleo, e a recusa na emissão e na reemissão. Entrega também um selo simples na fila. A tela da fila é da etapa 5.
- **C2.** A V2 depois da venda não devolve a venda para "a completar". A etapa 4 usa o motivo próprio `negociacao_a_conferir`.
- **C3.** Na conferência, o financeiro ajusta só os vencimentos das parcelas em aberto e os dados da fatura (nome, documento e, no cartão direto, o fornecedor do cartão). Meio, forma e valores ficam os aprovados.
- **C4.** Os financeiros também registram o aceite.
- **C5.** `desfazerConferencia` só recusa com fatura ativa.
- **C12.** O operacional passa a receber também o setor Comercial na central de avisos.
- **C13.** A caixa de experiência do consultor e do operacional recebe só `somenteLeitura`, sem a razão.
- **C16.** A venda a completar do seed nasce em `scripts/seed-vendas.ts`, pelo helper `fechar`.

**Onde a pauta diverge do código (vale o código):**
- A query da lista de `/vendas` é `listarPropostas`, não `listarVendas` (`src/server/queries/vendas.ts:108`).
- `PERFIS_VENDA` está na linha 55 de `src/server/actions/vendas.ts`, não na 50.
- `obterViagemVendida` está na linha 724, não na ~604.
- O consultor não informa comissão. A comissão sai do snapshot da versão (`contasDoSnapshot`, `src/domain/venda.ts:226`).
- A pauta diz que "não existe sistema de notificações". A central de avisos da 5b existe (`src/server/avisos/`, `src/domain/avisos.ts`).
- "Vendas para faturar" também já existe (fatia 4a, `src/app/(app)/financeiro/faturas/page.tsx:48`).

## 1. Intenção

- **Acesso:** logado como consultor ou operacional, nenhuma tela, query, action, rota ou ferramenta do chat entrega parcelas, recebimentos, contas a pagar, pagamentos, comissões, situação de pagamento, margem ou valores do caixa. Isso vale também para o HTML e para as props que vão ao navegador, não só para o que aparece na tela. O comercial continua vendo o que o cliente vê: preço de apresentação, forma e proposta.
- **Venda dividida:**
  - O comercial só registra que o cliente aceitou: data, forma acordada, comprovante e observação. Tudo o que depende da venda nasce na hora, como hoje: tarefas, Trello, Drive e as linhas do financeiro.
  - O financeiro recebe a venda "a completar" e acerta os vencimentos de cada parcela em aberto, o nome e o documento da fatura e, no cartão direto, o fornecedor que recebeu. Depois marca a venda como conferida. O meio e a forma continuam os aprovados pelo Diretor (C3).
  - Só a venda conferida vai para a fatura.

## 2. Não-objetivos e anti-objetivos

**Não-objetivos:**
- mudar a fórmula de preço;
- os três cartões do simulador (etapa 1);
- a margem mínima e a negociação depois da venda (etapa 4);
- os dados para faturar do titular e dos passageiros (etapa 3, M2), que aqui só ganham o ponto de encaixe no bloqueio da fatura;
- a tela da central de faturas e notas (etapa 5). Esta etapa só põe o selo simples na fila de hoje (§6.8);
- a correção de nome e documento depois da fatura (etapa 5, M4);
- mudar meio, forma, valores ou número de parcelas na conferência (C3: trocar a forma é `pedirNovaForma`, que vai ao Diretor);
- notificação por e-mail;
- esconder o conteúdo do Trello e do Drive que as pessoas escreveram lá (o acesso a esses serviços é governado por eles; o chat só repassa).

**Anti-objetivos (falha mesmo que "funcione"):**
- Consultor ou operacional recebendo, em qualquer resposta do servidor, `parcelas`, `contas`, `comissoes`, `resumo` (recebido, a receber, pago, a pagar), `taxaPrevista`, margem ou `faturaDocumento`. Esconder com CSS não conta.
- A tela da viagem vendida quebrando para o consultor porque a query passou a recusar o perfil dele.
- Fatura emitida ou reemitida de venda bloqueada, por qualquer caminho: action, núcleo ou lote.
- Venda antiga (anterior a esta etapa) caindo em "a completar" e bloqueando a fatura.
- Parcela com vencimento provisório disparando o aviso "parcela de cliente vencida" antes de o financeiro conferir.
- Conferência que muda o total, o número de parcelas, o valor ou o meio de uma parcela, ou `vendas.forma`.
- Conferência mexendo em parcela já recebida ou cancelada.
- Lista única com `pessoa` vazia ou nula na parcela de uma venda sem nome de fatura.

## 3. Restrições

As do HANDOFF §4:
- dinheiro em centavos `bigint`;
- "hoje" em Cuiabá;
- `comPerfil` primeiro em toda Server Action;
- `exigirPerfil` em toda query, **com a lista** quando o dado é restrito;
- auditoria na mesma transação;
- `travarViagem` em toda escrita na venda;
- viagem `conciliada` não aceita alteração;
- valor novo de enum em migração própria (esta etapa não cria enum);
- marca: azul dominante, laranja só destaque, ouro no lugar de vermelho, sem emoji.

Nenhuma chamada externa dentro da transação. A fila do Trello e do Drive continua sendo gravada na transação do aceite, como hoje (`src/server/actions/vendas.ts:330-333`).

## 4. Inventário: tudo que entrega dado financeiro a consultor e operacional

"Dado financeiro" aqui quer dizer:
- parcelas e recebimentos;
- contas a pagar e pagamentos a fornecedor;
- comissões a receber;
- situação de pagamento, incluindo os status derivados "Recebendo" e "Conciliada";
- taxas, margem, custo de venda, imposto e rateio;
- caixa;
- nome e documento da fatura.

O que **não** entra: o preço de apresentação e a forma (o cliente vê na proposta) e os valores de cotação (custo do fornecedor, comissão % e desconto à vista que o consultor digita). Os valores de cotação são da etapa 1, item 3.

Para cada ponto: onde está, o que faz hoje, o que muda e o teste de recusa.

| # | Onde | Hoje | Muda | Teste de recusa |
|---|---|---|---|---|
| 1 | `ROTAS_POR_PERFIL`, `src/domain/perfis.ts:31-32` | consultor e operacional têm `/vendas` | `/vendas` sai de **todos** os perfis. Entra `/propostas` (§6.1) para os cinco perfis (C4: os financeiros também registram o aceite) | `tests/domain/perfis.test.ts`: `podeAcessar(consultor\|operacional, "/vendas")` false, `"/financeiro"` false, `"/propostas"` true para os cinco. Inverter as linhas 50-54 de hoje |
| 2 | `src/proxy.ts:57` | redireciona para `/sem-acesso` o que não está na lista | sem mudança de código: o item 1 já faz o bloqueio | verificação na tela: consultor abre `/vendas` e `/financeiro/faturas` pela URL e cai em "sem acesso" |
| 3 | Menu, `src/components/shell.tsx:19` | "Fechamento da venda" → `/vendas` no Comercial | vira "Propostas" → `/propostas`. A área Financeiro já é filtrada por `podeAcessar` (linha 90) | o mesmo teste de domínio (o menu deriva de `podeAcessar`) |
| 4 | Página `src/app/(app)/vendas/page.tsx:21` | `exigirPerfil("consultor","operacional","diretor")` | a pasta vira `src/app/(app)/propostas/` e o redirecionamento por `ErroAcesso` continua | coberto pelo 1 e pelo 5 |
| 5 | `listarPropostas`, `src/server/queries/vendas.ts:108-226` | `exigirPerfil()` **sem lista**. Devolve `parcelasLancadas` (cronograma com valores e meio), `titularDocumento` (CPF) e `fornecedores` (para o cartão) a qualquer perfil | `exigirPerfil(...PERFIS_VENDA)`, que passa a ter os cinco perfis (C4). Saem do tipo `PropostaLista` `parcelasLancadas`, `titularNome`, `titularDocumento` e `fornecedores`, para todos. Entra, só no estado `vendida`, `conferencia: { conferidaEm: Date \| null }` | integração: consultor, operacional e fin_operacional chamam → nenhuma linha tem as chaves `parcelasLancadas`, `titularDocumento` ou `fornecedores` (`Object.keys`). O teste de `tests/integracao/vendas.test.ts:551`, que chama como fin_operacional, continua chamando e passa a conferir as chaves |
| 6 | Painel do aceite, `src/app/(app)/vendas/painel.tsx` | cronograma calculado no navegador (`cronogramaRecebimento`, linhas 104-109 e 268-281); campos de primeiro vencimento, fatura e fornecedor do cartão; card "Enviada ao financeiro" com as parcelas lançadas (linhas 324-374) | sai tudo isso (§6.1). O card da venda registrada mostra só o estado da conferência | verificação na tela: o HTML de `/propostas?viagem=<vendida>` como consultor não contém "Vencimento", "Meio" nem valores de parcela |
| 7 | `obterViagemVendida`, `src/server/queries/vendas.ts:724-725` | `exigirPerfil()` sem lista. Monta parcelas, contas, pagamentos, comissões, resumo e repasse para **qualquer** perfil; a margem só para quem tem a camada estratégica | `exigirPerfil(...PERFIS_FINANCEIRO)`. Ganha `venda.conferidaEm`, `venda.conferidaPor` e `venda.faturaNome`/`faturaDocumento` anuláveis | integração: consultor e operacional → `ErroAcesso`. Inverter o teste "base para todos" de `tests/integracao/financeiro-viagem.test.ts:682` |
| 8 | Query nova `obterVendaOperacional(viagemId)` em `src/server/queries/vendas.ts` | não existe | os cinco perfis (§6.4). Só campos não financeiros | integração: como consultor, as chaves do objeto devolvido são exatamente as do tipo (lista fechada no teste) |
| 9 | Ficha da viagem vendida, `src/app/(app)/viagens/[id]/page.tsx:57-93` | chama `obterViagemVendida` para todos e passa o resultado a `ViagemVendidaView`, componente de cliente (`viagem-vendida.tsx`): parcelas, contas e resumo viram props no navegador mesmo sem `podeAgir` | separa por perfil: financeiros seguem como hoje e ganham o bloco "Venda a completar" (§6.3); consultor e operacional recebem `ViagemVendidaOperacional` (§6.4), montado só com `obterVendaOperacional` | verificação na tela: HTML da viagem vendida como consultor e como operacional sem "Recebido", "A receber", "Pago a fornecedores", "A pagar", "Entradas", "Saídas" e "Conciliação", e sem nenhum valor de parcela do seed |
| 10 | `page.tsx:138` e `painel.tsx:213-216` | botão "Registrar resposta do cliente" gated por `podeAcessar(perfil, "/vendas")`, com link para `/vendas?viagem=` | `podeAcessar(perfil, "/propostas")` e o link para `/propostas?viagem=` | coberto pelo 1. Sem isso, o botão some para todos quando `/vendas` sai |
| 11 | `listarOrcamentos`, `src/server/queries/viagens.ts:282-352` | margem e preço já só para a camada estratégica (linhas 322-376). Mas `statusViagem` devolve "Recebendo" e "Conciliada" (situação de pagamento) a todos (linha 351) | para quem não tem a camada estratégica, `statusViagem` sai de `statusOperacionalDaViagem` (§6.5): Vendida, Em viagem, Concluída. Para os financeiros entra `vendaACompletar: boolean` | integração: viagem conciliada listada por consultor → rótulo "Concluída" e nenhuma chave `margemVendida`/`estrategico`/`vendaACompletar` |
| 12 | Lista `src/app/(app)/viagens/page.tsx:81` | tom do badge por `recebendo`/`conciliada` | trata `concluida` (tom `agua`). A etapa 1 refaz esta lista agrupada por status e usa o mesmo campo | tela |
| 13 | `obterPrecificacao`, `src/server/queries/viagens.ts:401-516` | camada estratégica e `preco` das versões só para `veCamadaEstrategica` (linhas 463 e 500). Cotações (valor do fornecedor, comissão %) para todos | **sem mudança nesta etapa**. As cotações são da etapa 1 (item 3) | o teste existente da camada estratégica continua |
| 14 | `obterProposta`, `src/server/queries/viagens.ts:725` | preço ao cliente, taxa de serviço e por pessoa a todos | sem mudança: é o preço de apresentação (P2) | — |
| 15 | Chat, `src/server/ia/ferramentas.ts:152-238` (`resumo_da_viagem`) | chama `obterViagemVendida` para todos (linha 164) e devolve `parcelas`, `valorVendido`, `recebido` e `aReceber` a qualquer perfil (linhas 201-208). `situacao` vem de `statusViagem` (linha 181) | quem não tem a camada estratégica recebe `venda: { aceiteEm, forma, conferidaPeloFinanceiro }` de `obterVendaOperacional`. Os financeiros recebem o de hoje mais `aCompletar`. A descrição da ferramenta (linha 75) passa a dizer "e, se vendida, a data do aceite e as tarefas" | integração (`tests/integracao/ia.test.ts` ou `chat-leitura`): `resumo_da_viagem` como consultor de viagem vendida não falha e não tem as chaves `recebido`, `aReceber`, `valorVendido`, `parcelas`, `pagoAFornecedores` |
| 16 | Chat, `buscar_viagens` (`ferramentas.ts:133-150`) | `situacao` com "Recebendo"/"Conciliada" | herda o item 11 | o mesmo teste do 11, pela ferramenta |
| 17 | Avisos de Comercial e Operacional, `src/server/avisos/operacao.ts` | sem valor em reais (comentário na linha 15). Hoje o único tipo Comercial é `aniversario` (`src/domain/avisos.ts:75`) | o operacional passa a receber o setor Comercial (C12, §6.6). O aviso novo `venda_a_completar` fica só em Financeiro | integração: central do consultor e do operacional sem `venda_a_completar`; o operacional recebe `aniversario` |
| 18 | CSV e impressão: `src/app/(app)/financeiro/relatorios/planilha/route.ts`, `financeiro/relatorios/imprimir`, `financeiro/faturas/[id]/imprimir` | sob `/financeiro` (proxy) e com `exigirPerfil` nas leituras; o CSV responde 403 | sem mudança | já coberto; acrescentar o caso do operacional no teste de relatórios, se faltar |
| 19 | Impressão da proposta e das tarefas (`viagens/[id]/proposta`, `viagens/[id]/tarefas/imprimir`) | proposta com o preço ao cliente; tarefas sem valores (5a) | sem mudança | — |
| 20 | Caixa de experiência, `src/server/queries/caixa-experiencia.ts:50` | sem valores para consultor e operacional (5b §14). O bloco recebe `somenteLeitura` = viagem conciliada (`viagens/[id]/page.tsx:87`) e escreve "Viagem conciliada sem caixa de experiência." (`caixa-experiencia.tsx:63`) | no ramo de consultor e operacional, o componente recebe só o booleano `somenteLeitura`, vindo de `VendaOperacional` (§6.4), e o texto vira "Sem caixa de experiência." (C13) | teste existente; HTML como consultor de viagem conciliada sem a palavra "conciliada" |
| 21 | Reembolsos na viagem, `page.tsx:72` | só com a camada estratégica | sem mudança | teste existente |
| 22 | Actions do financeiro da viagem, `src/server/actions/financeiro-viagem.ts:243-701`; `financeiro.ts` (`FINANCEIRO`); `anexos.ts`; `faturas.ts` | todas com `PERFIS_FINANCEIRO`/`FINANCEIRO` | sem mudança. As duas actions novas (§6.3) também usam `PERFIS_FINANCEIRO` | acrescentar consultor e operacional recusados em `completarVenda` e `desfazerConferencia` |
| 23 | `fecharVenda`, `pedirNovaForma`, `registrarAjustesCliente` (`src/server/actions/vendas.ts`) | `PERFIS_VENDA` (consultor, operacional, diretor); respondem só com ids | continuam com `PERFIS_VENDA` (§6.2 e §6.7), que ganha fin_operacional e fin_estrategico (C4). `PERFIS_VENDA` passa para `src/domain/perfis.ts`, para a query 5 e as actions usarem a mesma lista | inverter o teste de hoje: fin_operacional e fin_estrategico registram o aceite |
| 24 | `regrasVigentes()` e `regrasDaVersao()`, `src/server/queries/regras.ts:29,84` | `exigirPerfil()` sem lista; usadas dentro de queries, inclusive na referência ao cliente de `obterPrecificacao` (linha 419) | sem mudança: não chegam ao navegador para quem não tem a camada estratégica (`page.tsx:62` e `:110` só com `estrategico`). Restringir quebraria o preço de referência do consultor | — |
| 25 | Fornecedores (`/fornecedores`) | comissão % e tarifa fixa a todos | sem mudança: são condições de cotação (etapa 1) | — |
| 26 | `/visao-geral`, `/aprovacoes`, `/financeiro/*`, `/admin/*` | fora das rotas do consultor e do operacional | sem mudança | testes de domínio existentes |
| 27 | Tarefa automática "Encaminhar informações para emissão da fatura" (`src/domain/tarefas.ts:80`) | criada na venda, categoria `conferir` | continua. Passa a ser o caminho para o comercial levar ao financeiro nome e documento da fatura. Proposta de texto em "Para o Mateus conferir" | — |
| 28 | Aviso "parcela de cliente vencida" (`src/server/avisos/financeiros.ts:53`) | qualquer parcela em aberto vencida | ignora as parcelas de venda a completar (coluna nova da view, §5.2) | integração: venda a completar com vencimento provisório no passado não entra na contagem |
| 29 | Tarefas, roteiros e dailies: `tarefasDaViagem`, `listarTarefas`, `roteiroDaViagem`, `listarRoteiros`, `dailiesDaViagem`, `listarDailies` (`src/server/queries/operacao.ts:303, 352, 431, 499, 682, 714`) | `exigirPerfil()` para os cinco perfis; nenhuma leitura de `parcelas_receber`, `contas_pagar`, `comissoes` ou da view (5a: "sem nenhum valor de custo, margem ou comissão") | sem mudança | — |
| 30 | `cabecalhoDaViagem` e `viagemPorCodigo` (`src/server/queries/operacao.ts:110, 128`), trilha (`viagens/[id]/trilha.tsx`) | código, cliente, titular, datas, passageiros; integrações só para o Diretor | sem mudança | — |

## 5. Dados

### 5.1 `vendas` (migração `00NN_vendas_conferencia`, número livre na hora, provavelmente 0064)

- `fatura_nome`: `DROP NOT NULL`.
- `fatura_documento`: `DROP NOT NULL`. O CHECK `vendas_fatura_documento` passa a ser `fatura_documento IS NULL OR fatura_documento ~ '^(\d{11}|\d{14})$'`.
- `conferida_em timestamptz` (nula = a completar).
- `conferida_por uuid` com FK `usuarios(id)` e `on delete restrict`.
- CHECK `vendas_conferida_completa`: `conferida_em IS NULL OR (fatura_nome IS NOT NULL AND fatura_documento IS NOT NULL)`.
- CHECK `vendas_conferida_por`: `conferida_por IS NULL OR conferida_em IS NOT NULL`. `conferida_por` fica nulo nas vendas anteriores.
- **Dados existentes:** `UPDATE vendas SET conferida_em = criado_em`. Todas as vendas de hoje têm nome e documento: nasceram completas e continuam faturáveis. `conferida_por` fica nulo e a tela mostra "Conferida no registro (antes da conferência pelo financeiro)".
- Índice parcial `vendas_a_completar_idx` em `(aceite_em)` `WHERE conferida_em IS NULL`, para o aviso e a lista.
- `primeiro_vencimento` continua `NOT NULL`: guarda o vencimento da parcela 1, primeiro o provisório e depois o conferido.
- **Situação** derivada, sem enum: `a_completar` quando `conferida_em` é nulo; `conferida` quando não é.
- Drizzle (`src/server/db/schema/vendas.ts:46-62`): os dois campos ficam anuláveis e entram as duas colunas e os CHECKs.

### 5.2 View `lancamentos_financeiros` (migração seguinte, cópia da `0054_view_vinculos.sql`)

- No CTE `viagem_info`, entram `cl.grupo AS cliente_grupo` e `(ve.id IS NOT NULL AND ve.conferida_em IS NULL) AS venda_a_completar`.
- No ramo da parcela (linha 95 da 0054), `pessoa` = `coalesce(vi.fatura_nome, vi.cliente_grupo)`. O tipo Drizzle `pessoa` continua `notNull` (`src/server/db/schema/financeiro.ts:226`).
- Coluna nova **no fim**, `venda_a_completar boolean`: o valor do CTE no ramo da parcela e `false` nos outros ramos. Drizzle ganha `vendaACompletar`.
- A lista única (`/financeiro/lancamentos`) mostra o selo "Venda a completar" (ouro) nas parcelas com a coluna verdadeira. O nome do selo vale também para a venda cuja conferência foi desfeita, que pode ter datas já acertadas.
- O aviso `parcela` (item 28) filtra `venda_a_completar = false`. Enquanto a venda está a completar, ela aparece no aviso `venda_a_completar` (§6.6), que já pede a revisão das datas.
- **A lista única e o fluxo de caixa não filtram:** as parcelas entram nas datas provisórias, que são a melhor estimativa até a conferência. Os totais "vencidos" da lista contam essas parcelas, e o link do aviso de parcela pode abrir linhas com o selo que o aviso não contou (ver "Para o Mateus conferir", 21).
- **Contrato com a etapa 5:** a etapa 5 também cria uma versão da view (fatura cancelada fora do `LEFT JOIN faturas`). Pela ordem de construção (2 antes de 5), a migração da etapa 5 copia **esta** versão e mantém `cliente_grupo`, o `coalesce` de `pessoa` e a coluna `venda_a_completar`. Toda versão futura da view também as mantém.

### 5.3 Seed

- O helper `fechar` (`scripts/seed-vendas.ts:126-138`) grava todas as vendas do seed. Ele ganha um parâmetro `aCompletar` no `Fechamento`:
  - padrão: grava `conferida_em = now()`, como as vendas de hoje;
  - `aCompletar: true`: grava `fatura_nome`, `fatura_documento` e `conferida_em` nulos.
- A venda da Família Teixeira nasce em `semearTeixeira` (`scripts/seed-vendas.ts:338-366`), que chama `fechar`. Ela passa `aCompletar: true` e o primeiro vencimento provisório (aceite + 7 dias). O `scripts/seed-5b.ts` só monta a caixa de experiência dessa viagem e não muda. Assim a tela, o aviso e o bloqueio da fatura aparecem no seed local.

## 6. Regras e telas

### 6.1 O aceite (comercial): `/propostas`

- A pasta `src/app/(app)/vendas` vira `src/app/(app)/propostas`. Título "Propostas", subtítulo "Quando o cliente aceita a proposta, registre aqui. O financeiro confere vencimentos e dados da fatura depois."
- Perfis: `PERFIS_VENDA` = os cinco (consultor, operacional, diretor, fin_operacional e fin_estrategico; C4). O item "Propostas" fica no Comercial, e o menu o mostra aos cinco pelo `podeAcessar`.
- `revalidatePath("/vendas")` vira `"/propostas"` em `actions/vendas.ts:162`, `actions/financeiro.ts:393,424` e `actions/financeiro-viagem.ts:117`.
- O redirecionamento `router.replace("/vendas?aviso=nova-forma")` (`painel.tsx:145`) vira `/propostas?aviso=nova-forma`.
- Lista à esquerda igual à de hoje: código, versão, cliente, estado e preço aprovado. O preço aprovado é o de apresentação (P2).
- **"Cliente aprovou"**, nesta ordem:
  - data do aceite (`max` = hoje);
  - forma acordada (tipo e parcelas, como hoje);
  - comprovante do aceite;
  - observação para o financeiro, com o texto de ajuda "Combine aqui o que o financeiro precisa saber: dia de vencimento preferido, fatura em nome de outra pessoa ou empresa."
- Sem cronograma, primeiro vencimento, fatura nem fornecedor do cartão.
- Forma diferente da aprovada: segue para `pedirNovaForma`, como hoje (linhas 263-279).
- "Ao confirmar, o sistema faz sozinho":
  - muda a viagem para Vendida;
  - cria as tarefas da venda e, se ligados, o cartão no Trello e a pasta no Drive;
  - avisa o financeiro, que confere vencimentos e dados da fatura. A forma e o meio ficam os aprovados.
- Botão: "Confirmar venda e avisar o financeiro".
- **Venda registrada** (estado `vendida`): o card "Venda registrada" mostra:
  - "Viagem <código> marcada como Vendida";
  - "Tarefas da venda criadas";
  - a situação "Aguardando conferência do financeiro" (ouro) ou "Conferida pelo financeiro em dd/mm/aaaa" (água).

  Mostra também o link "Abrir a viagem". **Sem** parcelas.
- `ROTULO_ESTADO.vendida` (`src/app/(app)/vendas/estado.ts:5`) vira "Venda registrada, com o financeiro".
- **Como o consultor fica sabendo:**
  - a action responde `ok` e a tela troca para o card acima;
  - a viagem passa a "Vendida" na lista;
  - a ficha da viagem mostra a situação da conferência (§6.4).

  Não há aviso para o Comercial: a informação já está onde ele trabalha.

### 6.2 `fecharVenda` com a entrada reduzida

**Entrada** (`FechamentoEntrada`, `src/server/actions/vendas.ts:57-74`, e `fechamentoSchema`, `src/domain/venda-entrada.ts:54-91`), em `strictObject`:

```ts
{
  aceiteEm: string;
  forma: FormaPagamento;
  comprovante?: string | null;
  observacao?: string | null;
}
```

Saem da entrada:
- `parcelas` (vem de `forma.parcelas`);
- `primeiroVencimento`;
- `faturaNome` e `faturaDocumento`;
- `fornecedorCartaoId`.

Um cliente antigo que mande esses campos recebe erro de validação.

**O que continua igual:**
- `comPerfil(PERFIS_VENDA)`;
- `travarAprovada` (linhas 120-133);
- recusa de venda repetida;
- `FORMA_DIFERENTE` (linha 198);
- `PARCELAS`;
- contas, pagamentos e comissões (linhas 266-323);
- `vendida`, as 5 tarefas, o Trello e o Drive (linhas 325-333).

**Vencimentos provisórios:**
- `primeiroVencimentoProvisorio(aceiteEm) = somarDias(aceiteEm, DIAS_VENCIMENTO_PROVISORIO)`, com `DIAS_VENCIMENTO_PROVISORIO = 7`, em `src/domain/venda.ts`.
- As parcelas seguintes saem de `cronogramaRecebimento(total, forma.parcelas, primeiro)` (`src/domain/venda.ts:95`): mensais, valores iguais e a última absorve. É a mesma função de hoje, com o primeiro vencimento calculado em vez de digitado.
- O meio vem de `meioDaForma`, como hoje.
- `taxaPrevista` sai de `alocarTaxasPrevistas`, como hoje.
- `vendas.primeiro_vencimento` recebe o provisório.

**O que fica nulo até a conferência:**
- `fatura_nome`;
- `fatura_documento`;
- `fornecedor_cartao_id`. Na forma "cartão direto no fornecedor", a recusa `FORNECEDOR_CARTAO` (linha 220) sai do aceite. A venda nasce sem o fornecedor, no caminho que já existe para as vendas antigas: a view mostra "Repasse: escolha o fornecedor na viagem" e `definirFornecedorCartao` (`src/server/actions/financeiro.ts:453`).

**Núcleo para a etapa 4:**
- A parte de `fecharVenda` que grava venda, parcelas, contas, pagamentos e comissões (linhas 200-323) é **extraída** para `lancarVendaNa(tx, usuarioId, v, ver, { aceiteEm, comprovante, observacao })` em `src/server/financeiro/venda.ts` (server-only, sem "use server").
- `fecharVenda` passa a chamar o núcleo e continua com o status, as tarefas e a fila.
- O comportamento não muda além do que está acima.

### 6.3 Completar e conferir (financeiro)

**Domínio** (`src/domain/venda-entrada.ts`): `completarVendaSchema(aceiteEm: string)` em `strictObject`, nesta forma:

```ts
{
  parcelas: { id: uuid; vencimento: data }[]; // 1 a 10, só as em aberto; sem meio (C3)
  faturaNome: string;         // obrigatorio(MSG_FATURA_NOME, 200)
  faturaDocumento: string;    // mesma regra de hoje (linhas 67-71)
  fornecedorCartaoId?: uuid | null; // "" vira undefined
}
```

O meio de cada parcela continua o que `meioDaForma` deu no aceite, e a forma continua a aprovada. Trocar a forma é `pedirNovaForma`, antes da venda, ou uma negociação, depois (etapa 4). As duas vão ao Diretor ou passam pela margem mínima. Assim a conferência nunca muda a taxa prevista nem o rótulo da forma na fatura.

Vencimentos:
- cada vencimento é maior ou igual a `aceiteEm` (`MSG_VENCIMENTO_ANTES_DO_ACEITE`);
- na ordem do número da parcela, os vencimentos não diminuem ("Os vencimentos têm de seguir a ordem das parcelas").

**Action** `completarVenda(vendaId, dados)` em `src/server/actions/vendas.ts`:
- `comPerfil(PERFIS_FINANCEIRO)`.
- Transação por `naViagemVendidaNa` (`src/server/financeiro/baixas-viagem.ts:109`), que trava a viagem, exige `vendida` e recusa conciliada. Depois trava a venda e as parcelas `for update`.
- **Recusas**, nesta ordem:
  1. venda não encontrada;
  2. já conferida ("Esta venda já foi conferida");
  3. os ids de `parcelas` não são exatamente as parcelas `a_receber` da venda ("As parcelas mudaram: recarregue a página"). Recebida e cancelada não entram nem mudam;
  4. cartão direto sem fornecedor (o da venda ou o informado): `MSG_FORNECEDOR_CARTAO`. O fornecedor informado passa pelas mesmas regras de `definirFornecedorCartaoNa` (`baixas-viagem.ts:573-599`): conta ativa na viagem, antes do repasse, sem pagamento no cartão corporativo. Essas regras são extraídas para uma função que as duas chamam, sem travar a viagem de novo.
- **Grava:**
  - `vencimento` das parcelas que mudaram, com auditoria de cada uma (`auditarAlteracao`);
  - na venda: `fatura_nome`, `fatura_documento` (só dígitos), `fornecedor_cartao_id` se informado, `primeiro_vencimento` (o da parcela 1, ou o menor das em aberto se a 1 foi recebida), `conferida_em = now()` e `conferida_por`, com auditoria.
- `meio`, `taxa_prevista` e `valor` **não mudam**, nem `vendas.forma` (C3).
- `revalidar(viagemId)`, mais `/financeiro/faturas` e `/avisos`.
- **Baixa antes da conferência:** continua permitida. Um Pix pode cair no dia do aceite. A parcela recebida sai da conferência, que só mexe nas abertas.

**Action** `desfazerConferencia(vendaId)`:
- `PERFIS_FINANCEIRO`, pelo mesmo `naViagemVendidaNa`.
- Recusa:
  - venda com fatura **ativa** ("Fatura <número> emitida: a conferência não pode ser desfeita"; a etapa 5 acrescenta "Para corrigir nome ou documento, use Corrigir dados da fatura", quando a action existir). Fatura cancelada não conta (C5). Até a etapa 5 existir não há cancelamento, então qualquer fatura recusa; a etapa 5 troca a condição para `cancelada_em is null`;
  - venda não conferida.
- Limpa `conferida_em` e `conferida_por` e mantém nome e documento. Auditoria.
- Serve para rever a conferência enquanto não há fatura ativa. Depois da fatura, nome e documento se corrigem pela action da etapa 5 (M4), que reemite no mesmo número.
- Venda antiga (`conferida_por` nulo) também pode ser desfeita, se estiver sem fatura ativa.

**Conciliar** (`conciliar`, `src/server/actions/financeiro-viagem.ts:675`): passa a recusar a venda a completar ("Complete a venda antes de conciliar"), ao lado da recusa da caixa em rascunho (linha 687).

**Tela**, na ficha da viagem vendida, para os financeiros, acima de "caixa" (`viagem-vendida.tsx:701`): bloco "Venda a completar" com borda ouro.
- Uma linha por parcela em aberto: número, valor e meio (só leitura) e vencimento (data). As recebidas e canceladas aparecem esmaecidas, só leitura.
- "Fatura em nome de" e "CPF ou CNPJ da fatura", preenchidos com o titular do cliente quando há CPF, como o painel de hoje fazia (`painel.tsx:90-91`). Os dados saem de `obterViagemVendida` para os financeiros.
- No cartão direto, o select do fornecedor (o mesmo `EscolhaFornecedorCartao`, linha 263).
- A observação do comercial, em destaque.
- Botão "Conferir e liberar para a fatura".
- Conferida: o bloco vira uma linha "Conferida por <nome> em dd/mm/aaaa" com "Desfazer conferência" (enquanto não há fatura ativa).
- O resumo do topo e as abas Entradas, Saídas e Conciliação continuam como hoje.
- A linha "Aceite em … · fatura em nome de …" (`viagem-vendida.tsx:690-693`) mostra "Fatura: a definir" quando o nome é nulo.

### 6.4 A viagem vendida para consultor e operacional

**Query** `obterVendaOperacional(viagemId)`, com `exigirPerfil()` (os cinco perfis):

```ts
type VendaOperacional = {
  id: string; codigo: string; cliente: string; destino: string; inicio: string; fim: string;
  passageiros: string[]; consultor: string;
  status: StatusViagemOperacional; rotuloStatus: string;   // §6.5
  filial: Centro;
  venda: {
    aceiteEm: string;
    registradaPor: string;   // nome de vendas.criado_por
    registradaEm: Date;
    forma: string;           // "Boleto em 4x": é a forma da proposta
    precoProposta: bigint;   // vendas.total = preço de apresentação (P2)
    comprovante: string | null;
    observacao: string | null;
    conferidaEm: Date | null;
  };
  /** Caixa de experiência só leitura (viagem conciliada), sem a razão (C13). */
  somenteLeitura: boolean;
};
```

Não tem nome nem documento da fatura, parcelas, contas, comissões, resumo, taxas nem margem. Devolve `null` se a viagem não existe ou não está vendida.

**Componente** `ViagemVendidaOperacional`, novo, em `src/app/(app)/viagens/[id]/`:
- Bilhete (o mesmo do `ViagemVendidaView`) com o badge do status;
- cartão "Venda": aceite em, registrada por, forma, preço da proposta, comprovante, observação e a situação da conferência (as mesmas frases de §6.1);
- o bloco da caixa de experiência (5b, já sem valores), com `somenteLeitura` de `VendaOperacional`. O texto "Viagem conciliada sem caixa de experiência." (`caixa-experiencia.tsx:63`) vira "Sem caixa de experiência." para todos os perfis;
- a aba "Precificação" só leitura (`Vendas` com a ficha de `obterPrecificacao`, sem camada estratégica, como hoje na linha 731).

Sem as abas Entradas, Saídas e Conciliação.

**Página** (`page.tsx:57-93`):
- `veCamadaEstrategica(perfil)`: `obterViagemVendida` e `ViagemVendidaView`, como hoje.
- Senão: `obterVendaOperacional` e `ViagemVendidaOperacional`. `obterViagemVendida` não é chamada.

A trilha e o aviso de embarque continuam para todos (`cabecalhoDaViagem`, `src/server/queries/operacao.ts:128`, não tem valores).

### 6.5 Status da viagem sem situação de pagamento

`src/domain/venda.ts`:
- `StatusViagemOperacional = "vendida" | "em_viagem" | "concluida"`, com os rótulos "Vendida", "Em viagem" e "Concluída".
- `statusOperacionalDaViagem(v)` = `statusDaViagem(v)` com `recebendo` e `conciliada` levados a `concluida`.

Usado:
- em `listarOrcamentos` (item 11) para quem não tem a camada estratégica;
- em `obterVendaOperacional`;
- no chat (itens 15 e 16).

Os financeiros continuam com os cinco status de hoje.

**Contrato com a etapa 1** (spec `2026-11-29-ajustes-1-telas-design.md`):
- A lista agrupada por status usa `statusViagem` como a query devolve. No grupo "Vendida", consultor e operacional veem Vendida, Em viagem ou Concluída; os financeiros e o Diretor continuam com Recebendo e Conciliada. A etapa 1 previu essa troca (o item dela sobre o rótulo "Recebendo").
- O filtro da etapa 1 (caixa "Incluir concluídas", `encerradas=1` na URL, C14) continua no servidor, pela coluna `conciliada_em`. Para o consultor, ele esconde ou mostra viagens "Concluídas". Quem marca e desmarca a caixa consegue deduzir quais estão conciliadas, como pela caixa de experiência só leitura (C13). Isso é aceito (§7).
- A etapa 1 põe "Fechamento da venda" (`/vendas`) no Comercial. Esta etapa troca esse item por "Propostas" (`/propostas`), na mesma posição, para os cinco perfis.

### 6.6 Aviso "Vendas a completar"

`src/domain/avisos.ts`:
- `venda_a_completar` entra em `TIPOS_AVISO_CENTRAL`.
- Em `PASSO_AVISO_CENTRAL`: "Conferir vencimentos e dados da fatura".
- Em `SETOR_DO_TIPO`: "Financeiro".
- `avisos_dispensados.tipo` é texto (`src/server/db/schema/avisos.ts:20`): **sem migração**. Não entra nos sete da Visão geral.

`src/server/avisos/vendas.ts`, novo: `avisosDeVendas()`, com `exigirPerfil(...perfisDoSetor("Financeiro"))`. Gera um aviso por venda com `conferida_em` nulo, da mais antiga para a mais nova:
- chave `venda_a_completar:<vendaId>`;
- título "Venda a completar: <código>";
- detalhe "<cliente> · aceite em dd/mm/aaaa · <forma> · <total>";
- link `/viagens/<viagemId>`;
- `dispensavel: false`. Some sozinho quando a venda é conferida e bloqueia a fatura; dispensar só esconderia o problema.

`central.ts:63-70`: `tem("Financeiro") ? avisosDeVendas() : nenhum` entra **antes** de `avisosFinanceiros()`. O contador do sino conta o aviso novo sem mudança.

**Setores do operacional (C12, D2):** `SETORES_DO_PERFIL.operacional` (`src/domain/avisos.ts:16`) passa a `["Comercial", "Operacional", "Geral"]`, igual ao consultor. Hoje o único tipo Comercial é `aniversario`, sem valor em reais. A etapa 3 acrescenta ao Comercial os avisos de pré-cadastro e de dados para faturar.

### 6.7 `pedirNovaForma` e `registrarAjustesCliente`

- Continuam com `PERFIS_VENDA` (agora os cinco, C4) e com o mesmo comportamento (`src/server/actions/vendas.ts:356-449`). Valem só antes da venda: `travarAprovada` recusa `vendida` com `MSG_VIAGEM_VENDIDA`.
- O painel do aceite segue oferecendo "Cliente pediu ajustes" e a nova forma.
- Só muda o caminho revalidado (§6.1).
- A etapa 4 estende os dois: motivo, tipo e negociação depois da venda.

### 6.8 Bloqueio da fatura: a regra que as etapas 3, 4 e 5 reusam

Esta etapa é dona da regra (C1). As etapas 3 e 4 só acrescentam motivo e campo de entrada. A etapa 5 é dona da tela da fila. O contrato abaixo é a fonte. Os specs das etapas 3, 4 e 5 repetem só os nomes e a parte que cada uma acrescenta.

**Domínio** (`src/domain/faturas.ts`), na forma final depois das etapas 3 e 4:

```ts
export type MotivoBloqueioFatura =
  | "venda_a_completar"       // etapa 2
  | "dados_para_faturar"      // etapa 3 (M2)
  | "negociacao_a_conferir";  // etapa 4
/** Um motivo e, quando houver, o que falta ("Falta o passaporte de 2 passageiros"). */
export type BloqueioFatura = { motivo: MotivoBloqueioFatura; detalhe: string | null };
/** Rótulo do selo na fila. Mapa único: nenhuma outra etapa escreve outro texto para o mesmo motivo. */
export const ROTULO_BLOQUEIO_FATURA: Record<MotivoBloqueioFatura, string> = {
  venda_a_completar: "Venda a completar",
  dados_para_faturar: "Faltam dados para faturar",
  negociacao_a_conferir: "Negociação a conferir",
};
/** Começo da mensagem da recusa em `emitirFaturaNa` e `reemitirFaturaNa`. */
export const MSG_BLOQUEIO_FATURA: Record<MotivoBloqueioFatura, string> = {
  venda_a_completar: "Venda a completar: confira vencimentos e dados da fatura antes de emitir",
  dados_para_faturar: "Faltam dados para faturar",      // usado só sem detalhe; com detalhe, a frase é o próprio detalhe
  negociacao_a_conferir: "Negociação a conferir",       // + ": " + detalhe ("o financeiro ainda não conferiu a V3")
};
/** Mensagem completa: o começo e o detalhe depois de dois-pontos. Em `dados_para_faturar`, o detalhe já é a frase inteira ("Falta o passaporte de 2 passageiros"). */
export function mensagemDoBloqueio(b: BloqueioFatura): string;
/** O que a regra lê. A etapa 2 cria com os três primeiros campos; as etapas 3 e 4 acrescentam o seu. */
export type SituacaoParaFaturar = {
  conferidaEm: Date | null;
  faturaNome: string | null;
  faturaDocumento: string | null;
  faltas: FaltasParaFaturar;            // etapa 3: faltasParaFaturar(titular, passageiros)
  negociacaoAConferir: number | null;   // etapa 4: número da versão aplicada e não conferida
};
/** Bloqueios na ordem de exibição (venda, dados, negociação); vazio = pode faturar. */
export function motivosParaNaoFaturar(s: SituacaoParaFaturar): BloqueioFatura[];
export const podeFaturar = (s: SituacaoParaFaturar) => motivosParaNaoFaturar(s).length === 0;
```

- `venda_a_completar` quando `conferidaEm` é nulo **ou** falta nome ou documento (defesa: o CHECK já garante). Detalhe nulo.
- O tipo de entrada se chama `SituacaoParaFaturar`, e não `DadosParaFaturar`, para não confundir com o motivo `dados_para_faturar` da etapa 3.
- Datas como `Date | null` em todos os specs.

**Servidor** (`src/server/financeiro/faturas.ts`): `motivosDasVendas(leitor, vendaIds): Promise<Map<string, BloqueioFatura[]>>`. É o **único caminho de leitura** da regra. Esta etapa lê `vendas`. A etapa 3 acrescenta aqui a leitura do titular e dos passageiros, e a etapa 4 a da negociação a conferir. Dentro da transação da fatura, quem chama passa a `tx`.

Usado em quatro lugares:
- **`emitirFaturaNa`** (`src/server/financeiro/faturas.ts:82`): depois de `travarViagem` e da recusa de fatura repetida, antes do contador. Com bloqueio, devolve `falha(mensagemDoBloqueio(b[0]))`. O núcleo recusa, então nenhum caminho (action, lote futuro, etapa 5) emite sem conferência. `completarVenda` e `desfazerConferencia` usam a mesma trava, e as duas nunca se cruzam.
- **`reemitirFaturaNa`** (`faturas.ts:104`): a mesma recusa, depois de `travarViagem` e da fatura `for update`, antes de comparar o retrato. Hoje nenhum motivo da etapa 2 alcança uma venda com fatura ativa, mas os das etapas 3 e 4 alcançam (passageiro novo sem passaporte, negociação aplicada). A recusa nasce aqui para nenhuma etapa precisar lembrar dela.
- **`vendasParaFaturar`** (`src/server/queries/faturas.ts:36`): cada linha ganha `bloqueios: BloqueioFatura[]`, `faturaNome: string | null` e `clienteId`.
- **`retratoDaVenda`** (`faturas.ts:37`): com nome ou documento nulo, lança erro (não acontece depois do bloqueio, mas o tipo `DadosFatura` exige texto).

**Selo simples na fila** (esta etapa, `financeiro/faturas/page.tsx:48-71`), até a etapa 5 refazer a tela:
- a linha bloqueada mostra, no lugar de "Emitir fatura", um selo ouro por bloqueio com `ROTULO_BLOQUEIO_FATURA` e o detalhe, e o link "Abrir a viagem";
- "Fatura em nome de" mostra "a definir", em cinza, quando o nome é nulo.

O layout, o cabeçalho, os textos e a ordem da fila são da etapa 5.

**Contratos:**
- **Etapa 3 (M2):** acrescenta `dados_para_faturar` e o campo `faltas`. Lê o titular e os passageiros da viagem dentro de `motivosDasVendas`. Na transação da fatura, lê as pessoas `for share`, porque a regra passou a depender de dados que podem mudar. Não mexe em `emitirFaturaNa` nem em `reemitirFaturaNa`. O bloco "Venda a completar" pode vir com o titular sem CPF: os campos ficam vazios e o financeiro preenche.
- **Etapa 5:** dona da tela da fila. Lê `bloqueios` de `vendasParaFaturar`, mostra rótulo e detalhe e leva cada motivo para onde se resolve. Não recalcula a regra. Cria a action de correção de nome e documento (M4) e troca "fatura" por "fatura ativa" nas recusas desta etapa.
- **Etapa 4:** acrescenta `negociacao_a_conferir` e o campo `negociacaoAConferir`. A V2 depois da venda **não** devolve a venda para "a completar" (C2): a conferência dos dados da fatura continua valendo, e a fatura espera pela conferência da negociação.

### 6.9 Matriz de acesso (para o HANDOFF §4, "Perfis e acesso")

| O quê | Diretor | Fin. estratégico | Fin. operacional | Consultor | Operacional |
|---|---|---|---|---|---|
| `/propostas`: registrar aceite, nova forma, ajustes do cliente | sim | sim | sim | sim | sim |
| Viagem vendida: Entradas, Saídas, Conciliação, resumo de valores | sim | sim | sim | não | não |
| Viagem vendida: cartão "Venda" (aceite, forma, preço da proposta, situação da conferência) | (vê a visão completa) | (idem) | (idem) | sim | sim |
| Completar e conferir a venda; desfazer conferência | sim | sim | sim | não | não |
| Aviso "Venda a completar" | sim | sim | sim | não | não |
| Avisos do setor Comercial (aniversário; da etapa 3, pré-cadastro e dados para faturar) | sim | não | não | sim | sim |
| Status Recebendo e Conciliada | sim | sim | sim | não (vê "Concluída") | não (vê "Concluída") |
| Margem, custo, imposto, rateio, ponte (camada estratégica) | sim | sim | sim | não | não |
| Baixas, conciliação, faturas, lançamentos, relatórios | sim | sim | sim | não | não |
| Preço de apresentação e proposta | sim | sim | sim | sim | sim |
| Caixa de experiência (sem valores para consultor e operacional) | sim | sim | sim | sim | sim |

Texto novo do parágrafo do HANDOFF: "Fechar venda (registrar o aceite): os cinco perfis. Completar e conferir a venda: diretor e financeiros. Consultor e operacional não recebem nenhum dado financeiro (parcelas, contas, comissões, situação de pagamento, margem, nome e documento da fatura); a viagem vendida deles é montada por `obterVendaOperacional`."

## 7. Para o Mateus conferir (decisões do Claude, com o custo de trocar)

Decisões da segunda rodada (C*), que esta etapa aplica:

1. **C1. Esta etapa é dona da regra da fatura.** Uma função de motivos (`motivosParaNaoFaturar`), um caminho de leitura (`motivosDasVendas`) para a fila e o núcleo, e a recusa já em `emitirFaturaNa` e em `reemitirFaturaNa`. Entrega também o selo simples na fila. A etapa 5 é dona da tela; as etapas 3 e 4 só acrescentam motivo.
   - Custo de trocar: pôr a recusa da reemissão só na etapa 4 é uma linha a menos aqui, mas a etapa 3 (passageiro sem passaporte) e a 4 teriam de lembrar dela.
2. **C2. A V2 depois da venda não devolve a venda para "a completar".** A etapa 4 usa o motivo `negociacao_a_conferir`. Saiu daqui o `reabrirConferenciaNa`.
   - Custo de trocar: voltar o núcleo de reabrir (pequeno), mas a V2 apagaria a conferência dos dados da fatura, que não mudaram.
3. **C3. A conferência ajusta só os vencimentos em aberto e os dados da fatura** (nome, documento e, no cartão direto, o fornecedor). Meio, forma e valores ficam os aprovados. `vendas.forma` não muda. Trocar a forma é `pedirNovaForma`, que vai ao Diretor.
   - Isto estreita a letra da D1, que dizia "vencimentos, meio e dados da fatura". O ganho: a taxa prevista e o rótulo da forma na fatura nunca divergem do que o Diretor aprovou.
   - Custo de devolver a troca de meio ao financeiro: o campo e a recusa voltam (meio dia), a taxa prevista fica velha até a baixa, e a etapa 5 volta a comparar a forma no retrato.
4. **C4. Os financeiros também registram o aceite**, a nova forma e os ajustes do cliente. `PERFIS_VENDA` passa a ter os cinco perfis.
   - Custo de trocar: a lista de perfis e os testes de recusa.
5. **C5. `desfazerConferencia` só recusa com fatura ativa.** Fatura cancelada (etapa 5) não conta, e a venda pode ser revista e faturada de novo, com outro número.
   - Custo de trocar: recusar com qualquer fatura é a condição de hoje, mas a venda de uma fatura cancelada ficaria presa à conferência antiga.
6. **C12. O operacional recebe também o setor Comercial**, como o consultor (D2). Hoje o Comercial só tem o aniversário, sem valor.
   - Custo de trocar: uma linha em `SETORES_DO_PERFIL`.
7. **C13. A caixa de experiência do consultor e do operacional recebe só `somenteLeitura`, sem a razão.** O texto deixa de dizer "conciliada". Ainda assim, quem vê a caixa só leitura consegue deduzir que a viagem está conciliada, e o mesmo vale para a caixa "Incluir concluídas" da etapa 1. É aceito: não revela valor nem situação de pagamento parcela a parcela.
   - Custo de esconder de vez: deixar a caixa editável para eles e recusar só no servidor, com uma mensagem genérica.
8. **C16. A venda a completar do seed** nasce em `semearTeixeira` (`scripts/seed-vendas.ts:338-366`), pelo helper `fechar` com o parâmetro novo `aCompletar`.
   - É correção de referência: o primeiro desenho apontava `scripts/seed-5b.ts`. Não há custo de trocar.

Decisões do desenho desta etapa:

9. **Rota `/propostas` no lugar de `/vendas`**. O aceite fica numa tela do Comercial com o nome "Propostas", e `/vendas` dá "sem acesso" para todos.
   - Custo de trocar: levar o aceite para dentro da ficha da viagem e apagar a rota (uma tarde); ou manter o nome `/vendas` só para o comercial (uma linha em `perfis.ts`, mas contraria o "pronto quando" da pauta).
10. **Primeiro vencimento provisório = aceite + 7 dias**, mensais depois. Enquanto a venda está a completar, a parcela não conta no aviso de parcela vencida.
    - Custo: uma constante (`DIAS_VENCIMENTO_PROVISORIO`).
11. **Conferência em um passo só** ("Conferir e liberar para a fatura" grava tudo e marca conferida), com "Desfazer conferência" enquanto não há fatura ativa.
    - Custo de um "salvar sem conferir": um botão e um ramo na action.
12. **Vendas antigas** ficam conferidas na migração (`conferida_em = criado_em`, sem `conferida_por`).
    - Custo de mandá-las para a fila: apagar o `UPDATE`, mas aí todas ficam sem poder faturar até alguém conferir.
13. **Consultor e operacional veem a situação da conferência** ("Aguardando conferência do financeiro" ou "Conferida em…"), sem nenhum valor.
    - Custo de esconder: uma condição no cartão.
14. **"Recebendo" e "Conciliada" viram "Concluída"** para consultor e operacional. A etapa 1 usa o mesmo nome na caixa "Incluir concluídas" (C14).
    - Custo de voltar: tirar a troca em `listarOrcamentos`.
15. **Preço da proposta e forma** aparecem na viagem vendida do comercial (são o preço de apresentação, P2).
    - Custo de tirar: dois campos.
16. **Aviso "Venda a completar" não pode ser dispensado** e é um por venda.
    - Custo de agrupar ("3 vendas a completar") ou de deixar dispensar: o formato do `avisoAgregado` ou um booleano.
17. **Baixa de parcela antes da conferência continua permitida**, e a conferência só mexe nas parcelas em aberto.
    - Custo de bloquear: uma recusa em `baixarParcelaNa`, mas um Pix que chega no dia do aceite fica sem baixa.
18. **Conciliar exige venda conferida.**
    - Custo de tirar: uma linha.
19. **Texto da tarefa automática** "Encaminhar informações para emissão da fatura" passa a "Encaminhar ao financeiro nome e CPF/CNPJ da fatura" (só nas tarefas novas; a chave `venda.fatura` não muda).
    - Custo de manter o texto antigo: nenhum.
20. **`fornecedorCartaoId` sai do aceite** e fica com o financeiro na conferência, que é obrigatória no cartão direto. Depois da conferência, a troca segue por `definirFornecedorCartao` (`src/server/actions/financeiro.ts:453`), que já existe.
    - Custo de devolver ao consultor: um campo no aceite, mas é informação de pagamento.
21. **Parcelas a completar fora só do aviso de parcela vencida.** A lista única e o fluxo de caixa mostram essas parcelas nas datas provisórias, com o selo "Venda a completar". Os totais "vencidos" da lista as contam. O aviso de parcela não as conta, porque a venda já está no aviso "Venda a completar". O link do aviso de parcela pode abrir mais linhas do que a contagem diz.
    - Custo de alinhar: um filtro `venda_a_completar = false` no link e na lista (meio dia), ou parar de excluir do aviso (uma linha).
22. **"Desfazer conferência" volta a venda inteira para "a completar".** O selo volta, as parcelas saem de novo do aviso de parcela vencida e o aviso "Venda a completar" reaparece, mesmo que as datas já estejam acertadas. É intencional: a venda está de novo em revisão pelo financeiro.
    - Custo de trocar: uma coluna a mais na venda (por exemplo `vencimentos_conferidos`), para separar as datas acertadas da conferência.

## 8. Abordagens

**Quando nasce a venda**
1. **No aceite, com vencimentos provisórios e conferência do financeiro (escolhida, D1).** Tarefas, Trello e Drive saem na hora, e o financeiro já vê as linhas no fluxo de caixa.
2. Só depois do financeiro: o aceite grava um "aceite pendente" sem parcelas. Atrasa tarefas e integrações e deixa o caixa sem a venda; contraria D1.

**Como guardar o estado "a completar"**
1. **`conferida_em` e `conferida_por` na venda, situação derivada (escolhida).** Sem enum novo e sem estado que possa divergir dos dados. O CHECK garante nome e documento na conferida.
2. Enum `situacao_venda`. Duas migrações (enum e coluna) e um estado a mais para manter coerente.

**Onde o comercial registra o aceite**
1. **Tela própria `/propostas`, a mesma de hoje com outro nome e sem o financeiro (escolhida).** É a menor mudança e mantém a fila de propostas à espera do cliente.
2. Dentro da ficha da viagem. Menos uma tela, mas move o painel inteiro e depende da lista da etapa 1 para a fila.
3. Manter `/vendas` só sem os campos. Contraria o pedido ("a URL /vendas dá sem acesso") e o nome confunde com o financeiro.

**A viagem vendida para quem não é do financeiro**
1. **Query e componente separados, com tipo fechado (escolhida).** O servidor não tem como mandar parcela por engano, e o teste confere a lista de chaves.
2. A mesma `obterViagemVendida` com os campos nulos por perfil. Menos código, mas qualquer campo novo no tipo vaza por padrão para o consultor.

**Onde barrar a fatura**
1. **Função de bloqueios no domínio, aplicada nos núcleos `emitirFaturaNa` e `reemitirFaturaNa` e exibida pela query (escolhida).** Um lugar para a regra: as etapas 3 e 4 só acrescentam motivo, e a etapa 5 só lê.
2. Só na action e na tela. Um caminho novo (lote, etapa 5) poderia esquecer.

## 9. Testes e verificação

**Domínio** (`tests/domain`):
- `perfis.test.ts`: `/vendas` fora de todos, `/propostas` para os cinco, e `PERFIS_VENDA` com os cinco.
- `primeiroVencimentoProvisorio`, incluindo virada de mês e ano.
- `completarVendaSchema`:
  - vencimento antes do aceite;
  - ordem;
  - documento inválido;
  - lista vazia;
  - campo extra recusado, inclusive `meio`.
- `statusOperacionalDaViagem`: os cinco status de entrada.
- `motivosParaNaoFaturar`: conferida, não conferida e sem nome; `mensagemDoBloqueio` com e sem detalhe.
- Aviso: setor e passo de `venda_a_completar`; `SETORES_DO_PERFIL.operacional` igual ao do consultor.

**Integração** (`tests/integracao`):
- **Recusas:**
  - consultor e operacional em `obterViagemVendida` (`ErroAcesso`), `completarVenda`, `desfazerConferencia`, `vendasParaFaturar` e `emitirFatura`;
  - lista fechada de chaves de `obterVendaOperacional`, de `listarPropostas` e do `resumo_da_viagem` como consultor e como operacional.
- **Aceite:**
  - fin_operacional e fin_estrategico registram o aceite (C4);
  - a venda nasce com nome, documento e fornecedor do cartão nulos, `conferida_em` nulo e parcelas a partir de aceite + 7 dias, somando o total;
  - contas, comissões, tarefas e fila iguais às de hoje (os testes atuais, com a entrada nova);
  - cartão direto sem fornecedor é aceito;
  - entrada com `primeiroVencimento` é recusada.
- **Conferência:**
  - muda vencimento, grava nome e documento e marca conferida, com auditoria de cada linha; `meio`, `taxa_prevista`, `valor` e `vendas.forma` iguais aos de antes;
  - lista de parcelas diferente das abertas → recusa;
  - parcela recebida antes fica como está;
  - cartão direto exige fornecedor;
  - conciliada → recusa;
  - duas conferências simultâneas → uma passa;
  - desfazer com fatura → recusa (a etapa 5 troca para "fatura ativa" e acrescenta o caso da cancelada).
- **Fatura:**
  - `emitirFatura` de venda a completar → recusa com a mensagem, contador intacto;
  - depois da conferência, emite 1405;
  - `reemitirFatura` passa por `motivosDasVendas` (teste com um bloqueio forçado no domínio);
  - `vendasParaFaturar` com `bloqueios` e o selo na tela.
- **Migração:**
  - venda criada antes (pelo seed de teste) fica conferida e faturável;
  - o CHECK recusa conferida sem documento.
- **View:**
  - `pessoa` da parcela de venda sem nome = grupo do cliente;
  - `venda_a_completar` só no ramo da parcela;
  - aviso `parcela` ignora a venda a completar.
- **Avisos:**
  - `venda_a_completar` para os três perfis do financeiro, não para consultor e operacional;
  - o operacional recebe `aniversario` (setor Comercial);
  - some depois da conferência;
  - não aceita dispensa.
- **Conciliar:** venda a completar → recusa.

Os testes que mudam de sentido: `financeiro-viagem.test.ts:682` ("base para todos"), `vendas.test.ts:551` (`listarPropostas` como fin_operacional passa a conferir as chaves) e a recusa de fin_operacional em `fecharVenda` (passa a aceitar). As fixtures que chamam `fecharVenda` com a entrada antiga passam a chamar `fecharVenda` e depois `completarVenda` quando precisam de fatura.

**Na tela** (build local, seed):
- como consultor e como operacional:
  - menu sem "Fechamento da venda";
  - `/vendas` e `/financeiro/faturas` pela URL → "sem acesso";
  - aceite em `/propostas` sem campo financeiro;
  - viagem vendida com o cartão "Venda" e sem Entradas, Saídas e Conciliação;
  - `curl` do HTML da viagem vendida do seed com a sessão do consultor, procurando os valores das parcelas do seed e as palavras "Recebido", "A receber", "fatura em nome" e "conciliada": nada;
- como fin_operacional:
  - aviso "Venda a completar" no sino;
  - bloco na viagem;
  - conferir;
  - a linha some do aviso, e "Emitir fatura" aparece em Faturas;
- 1440 e 390 de largura.

## 10. O que fica para quem implementa

- Nomes internos não citados.
- A divisão em arquivos seguindo o padrão (`src/domain`, `src/server/{actions,queries,financeiro,avisos}`, `src/app/(app)`).
- O número exato das migrações (as próximas livres depois da etapa 1).
- Os textos de erro não citados, no tom dos existentes.
- O desenho fino do bloco "Venda a completar" e do cartão "Venda" dentro do estilo atual: azul dominante, ouro nos avisos, laranja só no número principal se houver um.
- Atualizar o HANDOFF (§4 com a matriz, §5 com a etapa) ao fim.

## 11. Perguntas em aberto (para o Mateus ou o Augusto)

As perguntas sobre o meio, o valor das parcelas, quem registra o aceite, o que o comercial vê e os setores de avisos foram respondidas na segunda rodada (C3, C4, C12 e C14). Sobra uma:

1. **Prazo do vencimento provisório:** 7 dias depois do aceite serve, ou o Augusto prefere outro padrão (o dia do aceite, o dia 10 do mês seguinte)? Muda uma constante e os testes de data.

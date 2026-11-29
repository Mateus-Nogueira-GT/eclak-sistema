# Ajustes, etapa 4: Negociação com o cliente e Proposta V2 (desenho)

Data: 29/11/2026 · Base: `main` (`e4f3176`, com as fatias 4a a 6c, a 5b e o agente do chat) · Pauta: `docs/ajustes-call-2026-11-27.md` item 8 e perguntas P4 · HANDOFF: `docs/HANDOFF.md` · Etapas vizinhas: 2 (acesso financeiro e venda dividida), 3 (pré-cadastro) e 5 (`docs/superpowers/specs/2026-11-29-ajustes-5-faturas-design.md`). Ordem de construção prevista: 1, 2, 3, 5, **4**. Esta é a última, então os contratos com as etapas 2, 3 e 5 (§10) valem sobre o código de hoje.

Decisões do Mateus (29/11/2026) que tocam esta etapa:
- **D3:** uma versão negociada que fica **dentro da margem mínima** é aprovada sem o Diretor e aparece para o financeiro conferir. Abaixo dela, vai ao Diretor como hoje.
- **D4:** a negociação **depois da venda** é permitida e é uma "V2 completa". Ela pode trocar itens e fornecedores e refaz parcelas, contas a pagar e comissões.
- **D5:** novo parâmetro versionado **"Margem mínima"** em Admin › Parâmetros, editado pelo Diretor. A "Margem de referência" continua só visual. O valor inicial mudou na segunda rodada (M1).

Decisões do Mateus da segunda rodada (29/11/2026):
- **M1 (margem mínima):** a aprovação automática compara com a margem **final**, depois do rateio do custo fixo. É a mesma `finalPct` que o Diretor vê em Aprovações (`margemDaAprovacao`, `src/domain/precificacao.ts:359-399`). O parâmetro começa em **15,000%**, e o Diretor ajusta. A comparação exata em inteiros continua valendo.
- **M2 (dados para faturar):** a fatura espera o CPF do titular e o passaporte de todos os passageiros (etapa 3). Vale para quem entra pela V2.
- **M3 (passageiros depois da venda):** a V2 **pode** mudar passageiros. Esta etapa cobre o efeito em `viagem_passageiros`, no "por pessoa", no roteiro e nos dailies, nas tarefas, na caixa de experiência, no Trello e no Drive e na trava da fatura (§6.5.4). Destino e datas continuam fora.

Decisões do Claude que esta etapa aplica (a conferir, §11):
- **C2:** a V2 não devolve a venda para "a completar". A fatura espera pelo motivo `negociacao_a_conferir` (§6.9).
- **C3 (etapa 2):** a conferência não muda o meio. `conferirNegociacao` ajusta só vencimentos.
- **C4 (etapa 2):** `PERFIS_VENDA` passa a ter os cinco perfis. Registrar e desistir de negociação seguem essa lista.
- **C6:** a V2 herda o ajuste do Diretor nos itens que não mudaram (§6.2).
- **C7:** item retirado com dinheiro comprometido fica como está no desenho: conta "retirada", custo na margem real e a pendência "registre o reembolso".
- **C8:** negociação permitida até a conciliação, também com a viagem em andamento. Conciliar é recusado enquanto houver negociação a conferir.
- **C9 (etapa 1):** o aéreo também exige fornecedor cadastrado, e fornecedor excluído trava o envio. Vale nas cotações da negociação.
- **C18:** "Proposta V{n}" segue o número da versão, sem renumerar.
- **C19:** o consultor pode sondar a margem reenviando valores. É aceito: fica auditado e sem limite.
- **D1 e D2** (são da etapa 2; aqui só como contrato): a venda nasce no aceite e o financeiro confere a venda depois. Consultor e operacional não têm acesso a dado financeiro.
- Propostas do Claude, já em vigor: **P2**, consultor e operacional não veem margem líquida em lugar nenhum; **P3**, a fórmula v7 e a margem alvo ficam intactas.

## 1. Intenção

Depois que a proposta sai, o cliente negocia: pede desconto, tira um passeio, troca um hotel ou muda a forma de pagamento. Hoje o sistema já faz um novo envio, mas o resultado se perde:
- não se sabe se foi negociação ou revisão interna;
- o consultor não consegue registrar um valor com desconto;
- toda mudança espera o Diretor;
- o financeiro não fica sabendo;
- depois da venda, nada pode mudar.

Esta etapa:
- **marca** cada versão como revisão interna ou negociação com o cliente, com o motivo;
- deixa o consultor **informar o valor negociado**;
- **aprova sozinha** a negociação que respeita a margem mínima, que é calculada no servidor e nunca mostrada ao consultor;
- **avisa o financeiro** e guarda quem conferiu e quando;
- **compara** as duas versões;
- **depois da venda**, aplica a nova versão à venda existente numa transação só. Preserva tudo o que já foi baixado e refaz só o que está em aberto, com regras explícitas para o que já foi pago.

## 2. Não-objetivos e anti-objetivos

**Não-objetivos:**
- Mudar destino ou datas depois da venda. A V2 pós-venda muda itens, fornecedores, cotações, preço, forma e passageiros (M3). As datas movem tarefas, roteiro, dailies e os nomes do cartão no Trello e da pasta no Drive. Isso fica para depois, se pedirem.
- Negociação pós-venda numa venda de cartão direto no fornecedor (§6.7, recusa R2).
- Reembolso ao cliente gerado automaticamente quando o novo total fica abaixo do já recebido. Fica recusado (R3) e o financeiro usa Reembolsos da 5b.
- Desfazer uma V2 já aplicada. Uma nova negociação (V3) é o caminho.
- "Desistir" de uma negociação antes da venda. Hoje o orçamento em edição também não volta sozinho a aprovado.
- Notificação por e-mail ou WhatsApp. O aviso fica na central da 5b.
- Desfazer a conferência.
- Kanban, que é assunto da etapa 1.

**Anti-objetivos (falha mesmo que "funcione"):**
- Linha já baixada que muda nos campos da baixa: data, valor recebido ou pago, câmbio efetivo, conta bancária, repasse e fatura. Isso vale para parcela recebida, pagamento pago, comissão recebida e baixa conciliada no extrato (6b). O **plano** de uma comissão (`valor_previsto`, `base_brl`, `pct`) é rebaseado para a nova versão mesmo depois de recebida, porque a ponte exige que ele bata com o snapshot vigente (§6.5.3).
- Dinheiro já pago a um fornecedor que some da margem real ou da lista porque o item saiu da V2.
- Parcela refeita que vira "Parcela cancelada" na ponte e derruba a receita.
- Consultor ou operacional vendo margem, custo real pago, imposto, taxa, parcela ou pagamento. Isso vale para a tela, para a resposta da action e para a mensagem de erro.
- Negociação aprovada sem o Diretor com margem abaixo da mínima por causa de arredondamento.
- Venda em duas versões ao mesmo tempo: parcelas de uma e contas de outra.
- Viagem pós-venda que sai de `vendida` enquanto espera o Diretor. Isso faria as baixas pararem: `naViagemVendidaNa` exige `vendida` (`src/server/financeiro/baixas-viagem.ts:109-124`).
- Fatura ao cliente que continua "em dia" depois da V2.
- Fatura emitida ou reemitida antes de o financeiro conferir a negociação.
- Passageiro trocado na viagem antes de a V2 ser aplicada. Durante a negociação aberta, `viagem_passageiros` não muda.
- Margem mínima comparada com a margem antes do rateio do custo fixo.

## 3. Restrições

As do HANDOFF §4:
- dinheiro em centavos `bigint`;
- "hoje" em Cuiabá;
- `comPerfil([...])` primeiro em toda Server Action;
- `exigirPerfil([...])` com lista em toda query de dado restrito;
- camada estratégica montada só para `veCamadaEstrategica`;
- auditoria na mesma transação;
- `travarViagem` em toda escrita de viagem, venda ou financeiro, na ordem viagem → filhos;
- núcleos do financeiro numa `tx` (`…Na`), nunca `insert` cru em `lancamentos`;
- RLS em toda tabela nova, com entrada em `rls.test.ts`;
- enum novo em migração própria;
- nenhuma chamada externa dentro da transação;
- marca: azul #2E5C71 dominante; laranja #F26531 só no destaque (aqui, nas diferenças); ouro no lugar de vermelho; sem emoji.

Os números de migração são o próximo livre na hora de construir, porque as etapas 2, 3 e 5 vêm antes.

## 4. O que já existe (conferido no código; vale o código onde a pauta diverge)

| Pauta (levantada na 3b) | Código hoje | Consequência aqui |
|---|---|---|
| "Status do orçamento: em_edicao … vendida" | Igual: `src/domain/viagens.ts:3`. Versão: `aguardando`, `aprovada`, `aprovada_com_ajuste`, `devolvida` (`:14`). | Não há enum novo de status. A aprovação automática usa `aprovada` com uma marca (§5.1), porque o gatilho da `drizzle/0012` só aceita `aprovada` e `aprovada_com_ajuste` em `versao_aprovada_id` (linhas 19-22). |
| "Editar aprovado volta a em_edicao e mantém a versão aprovada" | Igual: `marcarAlterada` (`src/server/actions/viagens.ts:133-147`) e `alterarOrcamento` (`:248`). `travarViagemEdicao` recusa `aguardando_aprovacao` e `vendida` (`:121-131`). | Antes da venda, nada muda no mecanismo. Depois da venda, a edição passa a ser aceita só com negociação aberta (§6.4). |
| A pauta não cita | **Já existe** "Ajustes pedidos pelo cliente" (`registrarAjustesCliente`, `src/server/actions/vendas.ts:428-449`): aprovado vira `em_edicao` com `notaCliente`, que `enviarParaAprovacao` limpa no envio seguinte (`aprovacoes.ts:259-261`). Também existe "Nova forma acordada" (`pedirNovaForma`, `vendas.ts:356-421`, `resultado.origem = "nova_forma"`). Os dois só são chamados de `/vendas/painel.tsx:13,144,155`. | São a negociação de hoje, sem tipo nem conferência. Esta etapa os absorve (§6.3). A etapa 2 troca `/vendas` por `/propostas`, que fica para os cinco perfis (C4) com "nova forma" e "ajustes do cliente" (spec da etapa 2, §6.1 e matriz). O botão de antes da venda fica lá e na ficha (§7.1). |
| A pauta não cita | O preço informado só vale para a camada estratégica: `precoInformado = veCamadaEstrategica(...) ? p.data.preco : null` (`aprovacoes.ts:224`). | Hoje o consultor **não consegue registrar um desconto**. Esta etapa abre o campo de valor só nas negociações (§6.2). |
| "Versão N" visível | `versoes.tsx:40` mostra "Versão N" e `alteracao`. O preço só aparece com `estrategico` (`queries/viagens.ts:494-507`). | Passa a mostrar "V{n}", o tipo, a forma de aprovação e a conferência (§7.2). |
| "Margem de referência só visual" | `CAMPOS` (`src/domain/regras.ts:164`). `normalizarRegras` só completa `cambio` em versões antigas (`:201-204`). | `margemMinimaPct` precisa de `.default("15.000")` no `RegrasSchema`, senão toda versão antiga de Parâmetros deixa de ser lida (§5.4). |
| A pauta não cita | O preço da fórmula fica na margem alvo **antes** do custo fixo: `precoDoPacote` (`src/domain/precificacao.ts:175-185`) põe no denominador o imposto, a taxa da forma e a margem alvo, e o único fixo é a tarifa da forma. O rateio do custo fixo só entra depois, em `margemDaAprovacao` (`:359-399`): `final = antes − fixo`. | Com a margem alvo em 19,000% (`regras.ts:104`), a margem final do preço da fórmula fica **abaixo** de 19%, pela parte do rateio. A margem mínima compara com essa margem final (M1). |
| A pauta não cita | O snapshot guarda o ajuste do Diretor só como marca na cotação (`ajustadoPeloDiretor`, `src/domain/aprovacoes.ts:43-44`), com os valores já trocados. A cotação viva não muda (`aprovarComAjuste`, `src/server/actions/aprovacoes.ts:382-440`). A versão substituída pelo ajuste fica `devolvida` com o snapshot de antes. | Uma V2 montada só das cotações vivas perderia o ajuste (§6.2, C6). |
| "Depois de vendida, recusa a edição (VENDIDA)" | `travarViagemEdicao` (`viagens.ts:129`), `alterarOrcamento` (`:236`), `enviarParaAprovacao` (`aprovacoes.ts:207`) e `travarPedido` (`:292`) recusam `vendida`. | A V2 pós-venda abre caminhos novos nesses pontos **sem tirar a viagem de `vendida`**. |
| "Ela mexe nas parcelas e na margem real da 3b" | A venda aponta para a versão em `vendas.versao_id` (`schema/vendas.ts:38-40`). Tudo o que é "planejado" vem dela: `margensVendidas` (`queries/vendas.ts:680`), `obterViagemVendida` (`:724`), `linhasVendidas` (`queries/margens-vendidas.ts:40-64`) e `snapshotDaVenda` (`actions/financeiro-viagem.ts:171-178`). | Aplicar a V2 = trocar `vendas.versao_id` e reconciliar as linhas (§6.5). |
| A pauta não cita | `contasDoSnapshot` acha a conta pelo `itemId` (`domain/venda.ts:226`). `contaBase` (`financeiro-viagem.ts:181-193`) e `calcularMargens.naVenda` (`queries/vendas.ts:491`) **lançam erro** se a conta ativa não tem o item no snapshot da versão vendida. | A conta de um item que saiu não pode continuar "normal" (§6.5.3). |
| A pauta não cita | Índice único `contas_pagar_viagem_item_ativa_unico` por (viagem, item) onde `excluido_em is null` (`schema/vendas.ts:138`). Nenhuma action cancela uma conta hoje, mas a view já mostra as linhas de conta `cancelada` como "cancelado" (`drizzle/0045_view_sem_antecipacao.sql:155-159`). A baixa da fatura do cartão ignora conta cancelada (`financeiro/fatura-cartao.ts:66-82`). | O índice muda (§5.3). Conta com linha em fatura do cartão nunca é cancelada (§6.5.3). |
| A pauta não cita | `efeitosDoRecebimento` conta a parcela cancelada como receita perdida (`domain/venda.ts:374-389`). O retrato da fatura lista as canceladas (`financeiro/faturas.ts:55-71`). Há um único por (venda, número) (`schema/vendas.ts:94`). | Parcela refeita **não** pode ser cancelada e recriada. É alterada no lugar ou removida (§6.5.2). |
| "Não existe sistema de notificações" | A central de avisos da 5b existe (`src/server/avisos/`, `src/domain/avisos.ts`), com o sino e os setores. | O aviso novo entra nela (§6.9). |
| A pauta não cita | Fatura desatualizada = `parcelasMudaram` (`domain/faturas.ts:19-24`), que só compara as parcelas. | A etapa 5 troca por `retratoMudou` (parcelas, nome, documento e total, M4). Esta etapa acrescenta a forma (§10). |
| A pauta não cita | O cartão do Trello e a pasta do Drive só levam código, sobrenome do **titular do cliente**, destino e datas, sem valor (`integracoes/eventos.ts:19-48`, `domain/trello.ts:22-23`, `domain/drive.ts:24-25`). Os passageiros não entram. | Como a V2 pós-venda não muda datas nem destino, e os passageiros não entram no nome, nada vai ao Trello nem ao Drive (§6.10). |
| A pauta não cita | Os passageiros alimentam o "por pessoa" da versão (`resultado.porPessoa` e `numeroPassageiros`, `src/domain/aprovacoes.ts:280-296`, a partir de `snapshot.passageiros`, `actions/aprovacoes.ts:214-220`), os aniversários do roteiro (`roteiroDaViagem`, `queries/operacao.ts:431-462`), a saudação do daily, lida na geração (`nomesDaViagem`, `operacao/dailies.ts:81-98` e `:124`), os avisos de passaporte e de aniversário e a máscara da IA (`actions/ia.ts:75-94`). Tarefas (`domain/tarefas.ts`) e caixa de experiência (`schema/estoque.ts:104-145`) não leem passageiros. | §6.5.4 |

## 5. Dados

### 5.1 `versoes_precificacao` (colunas novas)

- Enum `tipo_versao`: `revisao_interna`, `negociacao_cliente`, numa migração própria.
- Colunas novas:
  - `tipo tipo_versao not null default 'revisao_interna'`;
  - `motivo text`: obrigatório na negociação, de 10 a 1.000 caracteres;
  - `venda_id uuid null references vendas`: preenchido só na versão criada **depois** da venda;
  - `aprovada_automaticamente boolean not null default false`;
  - `margem_minima_pct numeric(6,3)`: o limite usado no envio, gravado para a história;
  - `conferida_por uuid references usuarios` e `conferida_em timestamptz`;
  - `nota_conferencia text`: até 500 caracteres, opcional;
  - `aplicada_por uuid references usuarios` e `aplicada_em timestamptz`: quando a versão pós-venda foi aplicada à venda;
  - `aplicacao jsonb`: resumo do que a aplicação fez (§6.5.6).
- CHECKs:
  - `tipo = 'negociacao_cliente'` exige `motivo`;
  - `aprovada_automaticamente` exige `status = 'aprovada'`, `decidido_por is null` e `decidido_em is not null`;
  - `conferida_por` exige `conferida_em` (o contrário é aceito só para as versões antigas, abaixo);
  - `aplicada_em` exige `venda_id`.
- Migração de dados: as versões com `resultado->>'origem' = 'nova_forma'` viram `negociacao_cliente`, com `motivo = alteracao` (ou "Nova forma de pagamento acordada com o cliente" quando vazia). As demais ficam `revisao_interna`. As negociações antigas ficam **sem conferência pendente**: `conferida_em = now()` e `conferida_por = null`. A tela mostra "Anterior ao registro de conferência". A action `conferirNegociacao` sempre grava as duas colunas.

### 5.2 `vendas`

- `versao_inicial_id uuid not null references versoes_precificacao`: a versão do aceite. A migração copia `versao_id`. Quem cria a venda (o `fecharVenda` de hoje ou o "cliente aprovou" da etapa 2) grava as duas iguais.
- `versao_id` passa a ser "a versão vigente da venda". O resto não muda: `total`, `forma` e `parcelas` são atualizados na aplicação. `primeiro_vencimento` e `aceite_em` ficam como história.

### 5.3 `contas_pagar`

- `retirada_versao_id uuid references versoes_precificacao` e `retirada_em timestamptz`: a conta cujo item saiu, ou cujo fornecedor ou moeda mudou, numa V2 pós-venda.
  - Sem dinheiro comprometido, ela fica `status = 'cancelada'`.
  - Com dinheiro comprometido, fica no status que tinha (`a_pagar` ou `paga`), "retirada" (§6.5.3).
- O índice `contas_pagar_viagem_item_ativa_unico` é recriado como `where excluido_em is null and retirada_versao_id is null` (migração custom). Isso permite uma conta nova no mesmo item quando o fornecedor é trocado.

### 5.4 Parâmetros

- `RegrasSchema.margemMinimaPct: pct.default("15.000")` (M1). Fica em `REGRAS_INICIAIS` e em `CAMPOS`:
  - grupo "regras";
  - rótulo "Margem mínima";
  - onde: "Negociação";
  - obs: "Negociação com o cliente com margem final (depois do rateio do custo fixo, a mesma de Aprovações) igual ou acima desta é aprovada sem o Diretor. Abaixo, vai para Aprovações."
- Não há migração: o valor mora no JSON da versão, e o `default` faz as versões antigas serem lidas com 15,000%. O histórico de Parâmetros mostra a mudança como qualquer outro campo.

### 5.5 `negociacoes` (tabela nova, só pós-venda)

- Enum `situacao_negociacao`: `aberta`, `enviada`, `aplicada`, `desistida`.
- Colunas:
  - `id`;
  - `viagem_id` e `venda_id`;
  - `motivo` (10 a 1.000 caracteres);
  - `situacao`;
  - `foto jsonb`: itens e cotações ativos no momento de abrir, no formato de `lerItens` (`aprovacoes.ts:99-140`);
  - `passageiros uuid[] null`: a lista de passageiros proposta pela negociação (M3). Nulo = sem mudança. Fica aqui, e não em `viagem_passageiros`, até a aplicação (§6.5.4);
  - `versao_id`: a última versão enviada por esta negociação;
  - `aberta_por` e `aberta_em`;
  - `encerrada_por` e `encerrada_em`.
- Índice único parcial: **uma** negociação `aberta` ou `enviada` por viagem.
- Migração de RLS e entrada em `rls.test.ts`.
- Antes da venda não há linha aqui: a negociação usa o `notaCliente` e o `em_edicao` de hoje (§6.3).

## 6. Regras

### 6.1 Tipo e motivo

- Toda versão tem um tipo. O tipo é escolhido **no envio** e vem pré-marcado:
  - `negociacao_cliente` quando a viagem tem `notaCliente`, versão aprovada ou negociação aberta;
  - `revisao_interna` nos demais casos.
- O motivo vem pré-preenchido com o `notaCliente` ou com o motivo da negociação aberta.
- `aprovarComAjuste` copia `tipo`, `motivo` e `venda_id` da versão ajustada para a nova.
- `pedirNovaForma` grava `negociacao_cliente`. A nota, opcional hoje (`venda-entrada.ts:96-101`), passa a ser o motivo obrigatório.

### 6.2 Valor negociado e Margem mínima

- **Valor negociado:** só em versão `negociacao_cliente`, qualquer perfil de `PERFIS_VENDA` (os cinco, C4) informa o **preço de apresentação** (o total ao cliente, `precoCliente`). O servidor tira a taxa de serviço (`dias × taxaServicoPorDia`, `domain/aprovacoes.ts:278-279`) e obtém o preço do pacote.
  - Recusa: "Valor menor que a taxa de serviço".
  - Vazio = preço da fórmula na forma, como hoje.
  - Na revisão interna, o preço informado continua só para a camada estratégica (`aprovacoes.ts:224`).
- **Dentro da margem mínima** (função pura `dentroDaMargemMinima`, M1):
  - a conta é `final × 100000 ≥ preco × mínima`, em que `final` e `preco` vêm do `resultado` da versão. `final` é a margem **depois do rateio do custo fixo** (`margemDaAprovacao`, `precificacao.ts:359-399`), pelo pior custo: a mesma `finalPct` que o Diretor vê em Aprovações. `mínima` está em milésimos de ponto (15,000% = 15000);
  - é uma comparação exata entre inteiros, nunca o `finalPct` arredondado a 1 casa (`precificacao.ts:103,396`).
- **Ajuste do Diretor herdado (C6).** Quando a versão vigente (a aprovada, antes da venda, ou a da venda, depois) tem cotações com `ajustadoPeloDiretor` (`domain/aprovacoes.ts:43-44`), o envio monta o snapshot assim:
  - **base de comparação** de cada cotação ajustada: a mesma cotação na versão que o último ajuste do Diretor substituiu (a `devolvida` com `MOTIVO_SUBSTITUIDA`, `actions/aprovacoes.ts:438`), que guarda os valores de antes do ajuste;
  - se a cotação viva é igual à base (moeda, valor, câmbio, comissão, desconto à vista, tarifa e fornecedor) e continua escolhida no mesmo item, ela **não foi negociada**: o snapshot novo copia a cotação ajustada da versão vigente, com a marca;
  - se mudou, entra a cotação viva, sem a marca.
  - Assim a margem não se mexe por algo que não foi negociado. A função pura é `herdarAjustes(vigente, substituida, itensVivos)`, em `src/domain/negociacao.ts`, chamada antes de `resultadoDaVersao`.
  - `classificarConta` (§6.5.3) compara a cotação herdada com a da versão da venda: são iguais, então a conta "continua" sem mudança.
  - A R10 ("Nada mudou") compara o snapshot já com os ajustes herdados. Sem isso, uma V2 sem mudança nunca seria "igual", porque a cotação viva não tem o ajuste.
- **Aprovação automática** acontece quando todas estas condições valem:
  1. `tipo = negociacao_cliente`;
  2. a viagem já tem versão aprovada (antes da venda) ou venda (depois);
  3. a forma não é antecipada (a recusa `MSG_SEM_ANTECIPACAO` de `aprovar`, `aprovacoes.ts:350`, também vale aqui: a negociação antecipada é recusada no envio);
  4. o resultado está dentro da margem mínima.

  A versão nasce `aprovada`, com `aprovada_automaticamente = true`, `decidido_em = agora`, `decidido_por = null` e `margem_minima_pct` gravada. Se alguma condição falha, nasce `aguardando` e vai para Aprovações como hoje.
- **Quais Parâmetros valem:**
  - Antes da venda: os vigentes, para tudo, como em `enviarParaAprovacao` hoje.
  - **Método de rateio (C6):** a V2 usa o `rateio` gravado na versão vigente, que pode ser o que o Diretor escolheu no ajuste (`aprovarComAjuste` usa `p.data.rateio ?? ver.rateio`, `actions/aprovacoes.ts:404`). O envio de hoje usa `regras.rateio.metodo` (`:222`); na negociação, isso mudaria a margem final por algo que não foi negociado. Na revisão interna, continua o de hoje.
  - Depois da venda: o cálculo (imposto, taxas, taxa de serviço, taxa de roteiro) usa **as regras da versão vigente da venda**, como já fazem `pedirNovaForma` (`vendas.ts:369`) e `aprovarComAjuste` (`aprovacoes.ts:394`). Assim a margem só muda pelo que foi negociado. O **limite** (`margemMinimaPct`) vem dos Parâmetros vigentes no envio, porque é política de hoje. Cotações novas usam o câmbio vigente, como `salvarCotacao` já faz (`actions/viagens.ts:397-401,458,473`).
- **O que o consultor e o operacional veem:** só "Negociação aprovada (V{n})" ou "A negociação foi para o Diretor". Nenhuma action devolve margem, custo ou limite para esses perfis.

### 6.3 Antes da venda

1. Viagem `aprovado`. O botão **"Registrar negociação"** fica na ficha da viagem e pede o motivo. Ele é o `registrarAjustesCliente` renomeado, com o mesmo efeito: `em_edicao` e `notaCliente = motivo`. O texto "Cliente pediu ajustes" sai da tela.
2. O consultor altera itens e cotações (ou nada, se for só desconto) e envia. O diálogo de envio (`envio.tsx`) traz tipo, motivo e "Valor negociado com o cliente".
3. Pelo §6.2, a versão é aprovada automaticamente (viagem `aprovado` com `versao_aprovada_id` = nova) ou fica `aguardando`. O `notaCliente` é limpo como hoje.
4. **"Nova forma acordada"** (`pedirNovaForma`) continua como atalho de negociação só de forma. Aprovada automaticamente, a viagem volta a `aprovado` com a nova versão. Indo ao Diretor e devolvida, a regra de hoje se mantém: volta a `aprovado` com a anterior (`aprovacoes.ts:373-374`).
5. Toda versão `negociacao_cliente` aprovada entra em "Negociações a conferir" (§6.9).

### 6.4 Depois da venda: abrir, editar, enviar, decidir, desistir

A viagem **fica `vendida` o tempo todo**. Baixas, caixa de experiência, reembolsos, roteiro e tarefas seguem funcionando.

- **Abrir** (`abrirNegociacao(viagemId, motivo)`, para `PERFIS_VENDA`, os cinco, C4):
  - trava a viagem;
  - exige `vendida`;
  - recusa R1 (conciliada), R2 (cartão direto) e R6 (negociação em andamento);
  - recusa versão `aguardando` da viagem;
  - cria `negociacoes` `aberta` com a **foto** dos itens e cotações ativos;
  - grava `notaCliente = motivo`.
- **Editar:** `travarViagemEdicao` aceita `vendida` **se** há negociação `aberta`. `salvarItem`, `removerItem`, `salvarCotacao`, `removerCotacao` e `escolherCotacao` funcionam como antes. `marcarAlterada` não muda o status de uma vendida (já é assim, `viagens.ts:135`). As contas da venda não leem a cotação viva: copiaram os valores na venda (`vendas.ts:273-292`) e o resto vem do snapshot. Por isso editar o vivo não mexe no financeiro até a aplicação.
- **Passageiros (M3):** a action nova `definirPassageirosDaNegociacao(viagemId, pessoaIds)` grava a lista em `negociacoes.passageiros`, com a mesma regra de `conferirPassageiros` (`actions/viagens.ts:109-115`: pelo menos um, só pessoas ativas do cliente). `viagem_passageiros` **não muda** até a aplicação (§6.5.4). `alterarOrcamento` continua recusando a vendida para destino, datas e observações, com a mensagem nova "Depois da venda, a negociação muda itens, fornecedores, preço, forma de pagamento e passageiros. Datas e destino não mudam por aqui."
- **Enviar** (`enviarParaAprovacao`, mesmo ponto de entrada, para qualquer perfil):
  - com negociação aberta, aceita a vendida, força `negociacao_cliente` e grava `venda_id`;
  - usa as regras da versão da venda (§6.2);
  - não muda o status da viagem (nada de `aguardando_aprovacao`);
  - monta `snapshot.passageiros` a partir de `negociacoes.passageiros` quando a lista existe; senão, dos passageiros de hoje. O "por pessoa" da versão sai dessa lista (`resultadoDaVersao`, `domain/aprovacoes.ts:280-296`);
  - herda o ajuste do Diretor nos itens que não mudaram (C6, §6.2);
  - recusa "Nada mudou em relação à versão vendida" quando o snapshot (itens, cotações com os ajustes herdados e passageiros), o preço e a forma são iguais aos da versão da venda. Uma V2 só de passageiros é uma mudança válida;
  - roda `planejarAplicacao` (§6.5): **qualquer recusa da aplicação recusa o envio**, e nada é gravado;
  - dentro da margem mínima, cria a versão `aprovada` e **aplica na mesma transação**: negociação `aplicada`, `notaCliente` nulo;
  - fora dela, cria a versão `aguardando` e a negociação fica `enviada`, com a edição travada ("Negociação enviada ao Diretor. Aguarde a decisão.").
- **Decidir** (Diretor, em Aprovações): `travarPedido` aceita a vendida quando a versão tem `venda_id`.
  - `aprovar`: versão `aprovada`; `viagens.versao_aprovada_id` = nova; chama o núcleo da aplicação, que reconfere as recusas sob a trava. O estado pode ter mudado desde o envio. Se a aplicação recusar, a aprovação inteira é desfeita e o Diretor vê a mensagem detalhada, para devolver ou esperar o financeiro.
  - `aprovarComAjuste`: igual, sobre a versão ajustada.
  - `devolver`: versão `devolvida`, negociação de volta a `aberta` e edição liberada. A viagem não muda.
- **Desistir** (`desistirNegociacao(viagemId)`, para `PERFIS_VENDA`, os cinco):
  - só com a negociação `aberta`;
  - restaura itens e cotações a partir da **foto**: campos, `excluido_em`, `escolhida`, e exclusão lógica do que foi criado depois. Os passageiros não precisam de restauração: a lista proposta some com a negociação;
  - sincroniza a taxa de roteiro com as regras da venda;
  - negociação `desistida`, `notaCliente` nulo;
  - tudo auditado.

  A restauração usa a foto, não o snapshot da venda, porque o snapshot pode ter o ajuste do Diretor (`ajustadoPeloDiretor`, `domain/aprovacoes.ts:44`), que nunca esteve na cotação viva.
- **Até quando (C8):** a negociação vale até a conciliação, também com a viagem em andamento ou terminada. Depois do fim, o caminho natural é o reembolso, mas o sistema não recusa.
- **Conciliar** a viagem passa a recusar com negociação `aberta` ou `enviada` ("Há uma negociação em andamento nesta viagem") e com negociação pós-venda aplicada e não conferida ("Há uma negociação a conferir nesta viagem"), ao lado da recusa da venda a completar da etapa 2.

### 6.5 Aplicar a versão à venda (núcleo)

Duas peças:
- `planejarAplicacao(estado, versao, contexto)` em `src/domain/negociacao.ts`: pura, devolve um plano ou as recusas;
- `aplicarVersaoNaVendaNa(tx, usuarioId, versaoId)` em `src/server/vendas/aplicar-versao.ts`: `server-only`, sem `"use server"`.

As mesmas peças servem ao envio (prévia e aplicação automática), ao painel do Diretor (prévia) e à aprovação. O núcleo usa os núcleos que já existem e extrai o que falta:
- `atualizarPrevistoNa`, de `atualizarPrevisto` (`financeiro-viagem.ts:434-507`);
- `criarContaDaVendaNa`, o pedaço "uma conta, os pagamentos e a comissão" de dentro de `lancarVendaNa`. A etapa 2 extrai `lancarVendaNa` do `fecharVenda` para `src/server/financeiro/venda.ts` (spec da etapa 2, §6.2); sem ela, sai do laço de `fecharVenda` (`vendas.ts:266-323`);
- o cancelamento de comissão de `definirComissaoTipo` (`financeiro-viagem.ts:384-388`).

As actions atuais passam a chamar os núcleos, sem mudar de comportamento (como a 5b fez).

**Ordem das travas:** `travarViagem` → versão `for update` → venda `for update` → parcelas (por número) → contas (por id) → linhas de pagamento → comissões → anexos (leitura) → `travarFaturasNa` (cartões e faturas, a ordem de `financeiro/cartoes.ts`) → negociação → `viagem_passageiros` (as linhas da viagem).

#### 6.5.1 Venda

- `vendas.versao_id`, `total` (= `precoCliente` da nova), `forma` e `parcelas` (o número da nova forma) são atualizados.
- `viagens.versao_aprovada_id` = nova, para a proposta mostrar a V2 (`queries/viagens.ts:736-737`).
- `versao_inicial_id`, `aceite_em`, `fatura_nome` e `fatura_documento` não mudam.

#### 6.5.2 Parcelas a receber

Invariantes depois da aplicação:
- (a) Σ `valor` de todas as parcelas, canceladas inclusive, = novo total;
- (b) Σ `taxa_prevista` das não canceladas = `taxa` da nova versão, salvo quando as recebidas já passam dela (o excesso aparece em "Taxas financeiras" na ponte);
- (c) nenhuma parcela `recebida` ou `cancelada` é tocada.

Com a convenção de hoje (`efeitosDoRecebimento` usa como base Σ de todas as parcelas), (a) faz a ponte e a margem real fecharem sem regra nova.

Cálculo:
- `R` = Σ valor das recebidas e `C` = Σ valor das canceladas.
- **Em aberto novo** `A = total novo − R − C`. Se `A < 0`, recusa R3.
- **Quantas em aberto:** `k = max(1, parcelas da nova forma − nº de recebidas − nº de canceladas)`, limitado a `A` centavos. Se a forma não mudou, `k` é o número em aberto de hoje. Com `A = 0`, não sobra nenhuma em aberto.
- **Valores:** `cronogramaRecebimento(A, k, …)` (`domain/venda.ts:95`): truncado, e a última absorve.
- **Vencimentos:** as primeiras `k` reaproveitam, em ordem de número, os vencimentos das parcelas em aberto de hoje, que podem ter sido ajustados pelo financeiro ou ser os provisórios da etapa 2. As que faltam vencem mês a mês depois da última (`somarMeses`). Sem nenhuma em aberto, a primeira vence em `somarDias(hoje, DIAS_VENCIMENTO_PROVISORIO)`: a constante de 7 dias da etapa 2 (`primeiroVencimentoProvisorio`, spec da etapa 2, §6.2), contada de hoje e não do aceite.
- **Meio:** se o tipo da forma não mudou, cada parcela reaproveitada mantém o seu meio e as novas usam o da última. Se mudou, todas usam `meioDaForma(nova forma)`.
- **Taxa prevista:** `alocarTaxasPrevistas(max(0, taxa nova − Σ taxa_prevista das recebidas), valores em aberto)` (`domain/venda.ts:112`).
- **Linhas:** as `min(k, em aberto)` primeiras parcelas em aberto são **alteradas no lugar** (valor, vencimento, meio, taxa prevista, `total_parcelas`). As que sobram são **apagadas**. Esta é a mesma exceção aceita no HANDOFF §4 para previsões de pagamento ainda não pagas; se a parcela tem anexo, vale a recusa R4. As que faltam são criadas com número depois do maior da venda. `total_parcelas` das alteradas e criadas = nº de recebidas + nº de canceladas + `k`. As recebidas e canceladas mantêm o seu, porque linha baixada não muda.
- Conciliação do extrato (6b) e baixas não são afetadas: só existem em linhas baixadas, e essas não mudam.

#### 6.5.3 Contas a pagar, pagamentos e comissões

Cada item **não Taxa** da versão da venda (antes) e da nova (depois) é comparado pelo `item.id`, com `contasDoSnapshot` aplicado aos dois snapshots com as modalidades atuais dos fornecedores.

- **Comprometida:** uma conta tem dinheiro comprometido se tem pelo menos um destes:
  - pagamento `pago`;
  - pagamento com `fatura_cartao_id`, em fatura aberta ou paga (a compra no cartão já aconteceu);
  - pagamento quitado por repasse;
  - comissão `recebida` ou `nao_recebida`;
  - reembolso da 5b ligado pela `conta_pagar_id` (`schema/reembolsos.ts:24`).
- **Continua:** mesmo item, mesmo fornecedor e mesma moeda.
- **Sai:** o item não está na nova versão, ou o fornecedor ou a moeda mudaram. Nesse caso a conta antiga é **retirada** e, se o item continua, nasce uma conta nova.

O que acontece em cada situação está na tabela do §6.6. As regras gerais:
- **Conta que continua com valores mudados** (valor, comissão, desconto, câmbio, diárias ou cotação escolhida):
  - `cotacao_id`, `valor_original`, `cambio_aplicado`, `comissao_pct`, `desconto_a_vista_pct` e `descricao` vêm da nova versão;
  - `previsto_venda_brl` passa ao previsto da nova versão no `comissao_tipo_venda` (é a base da ponte e tem de bater com o snapshot vigente);
  - o previsto atual passa a `novo + (previsto atual − previsto antigo no tipo atual)`, mantendo a diferença que o financeiro já tinha lançado (o mesmo padrão de `definirComissaoTipo`, `financeiro-viagem.ts:369-372`), e nunca abaixo do já pago;
  - o resultado é aplicado por `atualizarPrevistoNa`, com o motivo "Negociação com o cliente: V{n}". Isso reescala as linhas em aberto (`reprevisarLinhas`), cria o complemento quando não há linha em aberto e respeita o cartão e o repasse como hoje;
  - a comissão (qualquer status, menos `cancelada`) recebe o **plano** novo: `base_brl`, `pct` e `valor_previsto`, calculados como a ponte os lê (`naVenda` com o snapshot novo, `queries/vendas.ts:485-493`). `recebida_em`, `valor_recebido` e `conta_bancaria_id` não mudam.
  - Por que rebasear a recebida: a ponte usa `comissaoNaVenda` (do snapshot vigente) no custo da venda e `valor_previsto` (da linha) nas linhas de comissão. Ela só fecha se os dois forem iguais, e senão lança erro (`domain/venda.ts:572-656`). Exemplo: na V1 a comissão é R$ 500 e foi recebida R$ 500; na V2 o hotel cai e ela vira R$ 400. Sem rebasear, a soma sai R$ 100 errada. Rebaseando, aparece "Comissão recebida: <f> +R$ 100", que é o certo: veio mais do que a V2 planeja.
- **Conta retirada sem dinheiro comprometido:**
  - `status = 'cancelada'`, `retirada_versao_id` e `retirada_em`;
  - as linhas em aberto ficam e a view já as mostra "cancelado";
  - a comissão `prevista` passa a `cancelada`;
  - sai da margem (`queries/vendas.ts:479`).
- **Conta retirada com dinheiro comprometido:**
  - continua ativa e ganha `retirada_versao_id` e `retirada_em`;
  - linhas em aberto **fora** de fatura do cartão são apagadas (a exceção do HANDOFF §4; com anexo, recusa R5);
  - as linhas em fatura do cartão e as pagas ficam;
  - o previsto atual = Σ pago + Σ das linhas que ficaram;
  - o status segue `acertarStatusConta` (`baixas-viagem.ts:290-296`): `paga` se todas as linhas que ficaram estão pagas, senão `a_pagar`;
  - `previsto_venda_brl = 0`, porque a versão vigente não planeja esse custo;
  - a comissão `prevista` passa a `cancelada`. A `recebida` ou `nao_recebida` fica, com `valor_previsto = 0` (o plano da V2 é zero e a ponte lê `comissaoNaVenda = 0`). A ponte mostra "Comissão recebida: <f>" pelo valor recebido.

  O dinheiro pago continua no custo real e na lista, e a ponte mostra a linha "Retirado na negociação: <fornecedor>" (§6.8). O financeiro decide o que fazer: Reembolsos da 5b (cobrar o fornecedor), contestação, ou aceitar a perda. A conferência mostra isso como pendência (§6.9). Ações da conta retirada:
  - `atualizarPrevisto`, `definirFormaFornecedor` e `definirComissaoTipo` recusam "Conta retirada na negociação V{n}: use Reembolsos ou a contestação";
  - baixar e desfazer a baixa das linhas que ficaram continuam aceitos, porque não leem o snapshot.
- **Item novo:** `criarContaDaVendaNa` faz a conta como `fecharVenda`: à vista, vencendo em `vencimentoPadraoFornecedor(inicio, hoje)`, que é 30 dias antes do início e nunca antes de hoje (`domain/venda.ts:692`). Comissão a receber se o fornecedor é comissionado. `previsto_venda_brl = previsto` e `comissao_tipo_venda = comissao_tipo`.
- **Aéreo** tem conta e segue as mesmas regras (fica fora da margem). A **Taxa de roteiro** não tem conta; muda só no snapshot e na margem.

#### 6.5.4 Passageiros, caixa de experiência, reembolsos e tarefas

**Passageiros (M3).** Só quando `negociacoes.passageiros` não é nulo. Na aplicação, sob a mesma trava:
- **`viagem_passageiros`:** apaga as linhas de quem saiu e insere as de quem entrou, com auditoria de cada uma (a tabela é de ligação, sem exclusão lógica, `schema/viagens.ts:67-78`; a edição do orçamento de hoje apaga e insere, `actions/viagens.ts:254-255`). Antes da aplicação, nada muda: dailies, roteiro e avisos não veem um rascunho.
- **"Por pessoa":** vem do `resultado` da nova versão, que já contou a lista nova (§6.4). A proposta mostra a V2 porque `viagens.versao_aprovada_id` passa a ela (§6.5.1).
- **Total e margem:** passageiros não entram no custo. Se o cliente pagar mais por um passageiro novo, é porque a negociação também mudou itens ou o preço.
- **Roteiro:** o conteúdo não é reescrito. Os aniversários são lidos dos passageiros vivos (`roteiroDaViagem`, `queries/operacao.ts:431-462`) e passam a valer na hora.
- **Dailies:** a saudação é lida na geração (`nomesDaViagem`, `operacao/dailies.ts:81-98`). Os dailies já gerados ficam como estão; o próximo, ou "Gerar de novo", sai com os nomes novos. A conferência lista os dailies já gerados dos próximos dias como pendência do operacional.
- **Tarefas:** não mudam. Nenhuma tarefa automática depende dos passageiros (`domain/tarefas.ts`).
- **Caixa de experiência:** não muda. Ela é da viagem e não lê passageiros (`schema/estoque.ts:104-145`). Se a quantidade precisar mudar, o operacional ajusta o rascunho.
- **Trello e Drive:** não mudam. O nome do cartão e o da pasta usam o titular do cliente, não os passageiros (`integracoes/eventos.ts:19-48`).
- **Trava da fatura (M2):** um passageiro novo sem passaporte trava a emissão e a reemissão pelo motivo `dados_para_faturar` da etapa 3, até alguém cadastrar o documento. A conferência mostra isso como pendência (§6.9).

**Outros:**
- **Caixa de experiência (custo):** não muda. Não depende dos itens, e o custo entra em `ajustes`.
- **Reembolsos:** não mudam. A conta ligada a um caso é sempre "comprometida", então nunca é cancelada por baixo do caso.
- **Tarefas da venda:** não mudam. São idempotentes por chave e não são recriadas.

#### 6.5.5 Fatura do cliente

- Se a venda tem fatura emitida, a aplicação **não** emite nem reemite. O retrato fica diferente (parcelas, total, forma), e a fatura aparece "Desatualizada" com "Reemitir" no mesmo número (mecanismo da 4a e da etapa 5).
- A reemissão espera a conferência (motivo `negociacao_a_conferir`, §6.9) e, se entrou passageiro sem passaporte, os dados para faturar (etapa 3).
- Mudar só passageiros não muda o retrato: a fatura não fica desatualizada, mas a reemissão continua sujeita aos bloqueios.

#### 6.5.6 Auditoria e resumo

- Cada linha alterada, apagada ou criada é auditada na transação, com `antes` e `depois`. A versão ganha `aplicada_por`, `aplicada_em` e `aplicacao`.
- `aplicacao` guarda:
  - total antes e depois;
  - ids e valores das parcelas antes e depois;
  - contas criadas, ajustadas, canceladas e retiradas com dinheiro comprometido (quanto já foi pago);
  - comissões canceladas;
  - passageiros que entraram e que saíram;
  - se havia fatura emitida.

  É o que o financeiro lê na conferência, sem refazer a conta.

### 6.6 Tabela de casos (cada linha financeira × o que a V2 faz)

| Linha e situação | Item igual | Valores mudam (mesmo fornecedor e moeda) | Fornecedor ou moeda trocados | Item sai | Item entra | Só preço ou forma |
|---|---|---|---|---|---|---|
| **Parcela recebida** | não muda | não muda | não muda | não muda | não muda | não muda |
| **Parcela cancelada** | não muda (conta em `C`) | idem | idem | idem | idem | idem |
| **Parcela em aberto** | refeita só se total ou forma mudaram (§6.5.2) | refeita se o total mudou | refeita se o total mudou | refeita se o total mudou | refeita se o total mudou | refeita: alterada no lugar, as que sobram apagadas (anexo: R4) |
| **Conta sem nada comprometido** | não muda | continua; valores, previsto e linhas novos (§6.5.3) | antiga **cancelada** (retirada); nova conta criada | **cancelada** (retirada) | — | não muda |
| **Pagamento em aberto** (fora de fatura) | não muda | reescalado (`reprevisarLinhas`) | fica na conta cancelada, aparece "cancelado" | idem | — | não muda |
| **Pagamento pago** | não muda | não muda; se o novo previsto < pago, o previsto fica no pago e a diferença é pendência ("pago acima do novo valor") | conta **retirada** e ativa, linha fica; nova conta para o novo fornecedor; pendência "registre o reembolso" | conta **retirada** e ativa; pendência | — | não muda |
| **Pagamento em fatura do cartão aberta** | não muda | reescalado como em `atualizarPrevisto` hoje (a linha em aberto absorve) | linha fica (compra feita); conta retirada; pendência "peça o estorno no cartão ou registre o reembolso" | idem | — | não muda |
| **Pagamento em fatura do cartão paga** | não muda | não muda; o aumento vira complemento no cartão, recusado se a fatura do ciclo de hoje já foi paga (R7) | linha fica; conta retirada; pendência | idem | — | não muda |
| **Pagamento quitado por repasse** | — (a V2 é recusada antes: R2) | — | — | — | — | — |
| **Pagamento com anexo, em aberto** | não muda | reescalado (o anexo fica) | conta sem nada comprometido: cancelada, a linha fica com o anexo; conta comprometida (a linha seria apagada): recusa R5 | idem | — | não muda |
| **Comissão prevista** | não muda | base, percentual e valor novos | **cancelada** | **cancelada** | nova comissão se o fornecedor é comissionado | não muda |
| **Comissão recebida ou "não será recebida"** | não muda | baixa não muda; plano (`valor_previsto`, base, %) rebaseado para a V2, e a ponte mostra a diferença | conta retirada e ativa (comprometida); baixa fica; `valor_previsto = 0` | idem | — | não muda |
| **Conta com reembolso da 5b ligado** | não muda | continua | conta retirada e ativa (nunca cancelada) | idem | — | não muda |
| **Baixa conciliada no extrato (6b)** | não muda (só linha baixada é conciliada e ela não muda) | não muda | não muda | não muda | — | não muda |
| **Fatura ao cliente emitida** | — | desatualizada, se as parcelas mudaram | idem | idem | idem | desatualizada; reemitir depois da conferência |
| **Caixa de experiência** | não muda | não muda | não muda | não muda | não muda | não muda |
| **Tarefas, roteiro, dailies, Trello e Drive** | não mudam | não mudam | não mudam | não mudam | não mudam (o roteiro não é repreenchido) | não mudam |

Passageiros são uma coluna à parte, porque não dependem dos itens:

| Linha e situação | Passageiro entra ou sai |
|---|---|
| `viagem_passageiros` | linhas apagadas e inseridas na aplicação, auditadas |
| "Por pessoa" da proposta | o da nova versão |
| Roteiro (aniversários) e avisos de passaporte e aniversário | seguem os passageiros vivos |
| Dailies já gerados | ficam; os próximos saem com os nomes novos |
| Tarefas, caixa de experiência, Trello e Drive | não mudam |
| Fatura | não fica desatualizada; passageiro sem passaporte trava a emissão e a reemissão (M2) |

### 6.7 O que é recusado, com a mensagem e o porquê

Para consultor e operacional, a mensagem nunca cita valor nem a situação de um pagamento (D2). O texto detalhado aparece para o Diretor e os financeiros: no painel de Aprovações, na prévia da negociação e na tela da viagem.

| # | Quando | Mensagem ao consultor e ao operacional | Mensagem ao Diretor e ao financeiro | Por quê |
|---|---|---|---|---|
| R1 | Viagem conciliada | "Viagem conciliada: a negociação depende do Diretor desfazer a conciliação." | igual | Conciliada = contas fechadas; `naViagemVendidaNa` já recusa escrita nela (`baixas-viagem.ts:121`). |
| R2 | Venda de cartão direto no fornecedor (parcela `cartao_fornecedor` não cancelada), ou nova forma com `cartao_fornecedor` | "Venda paga no cartão do fornecedor: a negociação depois da venda é feita com o financeiro, fora do sistema." | "Cartão direto: o repasse liga a parcela às contas do fornecedor (`vendaCartaoDireto`, `pagoNoCartao`); refazer quebraria o repasse esperado." | O repasse depende da parcela e das contas daquele fornecedor (`baixas-viagem.ts:331-353`, view 0045). |
| R3 | Novo total < já recebido + cancelado | "O novo valor não cabe na venda como está. Fale com o financeiro." | "O novo total (R$ X) é menor que o já recebido e cancelado (R$ Y). Envie a negociação com total de pelo menos R$ Y e registre a devolução da diferença ao cliente em Reembolsos (Pix, transferência ou crédito)." | As parcelas em aberto ficariam negativas, e a margem contaria a diferença duas vezes. |
| R4 | Parcela em aberto que seria apagada tem anexo | "Há um documento anexado a uma cobrança desta venda. Fale com o financeiro." | "Remova o anexo da parcela n de N antes de aplicar a negociação." | Apagar a parcela perderia o anexo. É o padrão de `definirFormaFornecedor` (`financeiro-viagem.ts:296-303`). |
| R5 | Linha de pagamento em aberto que seria apagada tem anexo | igual à R4 | "Remova os anexos dos pagamentos de <fornecedor> antes de aplicar a negociação." | Idem. |
| R6 | Já há negociação `aberta` ou `enviada` | "Já há uma negociação em andamento nesta viagem, aberta por <nome> em dd/mm." | igual | Uma negociação por vez, garantida pelo índice único parcial. |
| R7 | O complemento iria para uma fatura do cartão já paga | igual à R4 | "A fatura do cartão <nome> deste ciclo já foi paga: desfaça a baixa da fatura ou acerte o pagamento antes." | É a recusa que `atualizarPrevisto` já faz (`financeiro-viagem.ts:470-475`). |
| R8 | Forma antecipada | `MSG_SEM_ANTECIPACAO` | igual | Regra de 24/11/2026 (`aprovacoes.ts:350`). |
| R9 | Mudar destino ou datas de vendida | "Depois da venda, a negociação muda itens, fornecedores, preço, forma de pagamento e passageiros. Datas e destino não mudam por aqui." | igual | Não-objetivo (§2). |
| R10 | Nada mudou (itens, cotações com o ajuste herdado, passageiros, preço e forma) | "Nada mudou em relação à versão vendida." | igual | Evita versão vazia na fila do financeiro. |
| R13 | Lista de passageiros vazia ou com pessoa que não é do cliente | as mensagens de hoje de `conferirPassageiros` | igual | A regra do orçamento (`actions/viagens.ts:109-115`). |
| R11 | Enviar ou editar a vendida sem negociação aberta | `MSG_VIAGEM_VENDIDA` (a de hoje) | igual | Toda mudança pós-venda passa pela negociação, com motivo e foto. |
| R12 | Desistir com a negociação `enviada` | "A negociação está com o Diretor. Peça para ele devolver antes de desistir." | igual | O Diretor decide sobre a versão que recebeu. |

Todas são avaliadas **antes de qualquer escrita**. No envio, sob a trava, nada é gravado. Na aprovação do Diretor, a transação é desfeita (`Desfazer`).

### 6.8 Margem planejada × real e a ponte

- **Margem planejada = a versão vigente da venda.** `margensVendidas` e `obterViagemVendida` já leem `vendas.versao_id`, então passam à V2 sem mudar a query. Isso afeta:
  - o DRE, pelo mês do aceite (R3 da 6a);
  - o "vendido" (`vendas.total`);
  - a margem do relatório e a média da Visão geral.

  **Meses já fechados mudam** quando há negociação depois da venda, como já mudam com as baixas (§11).
- **A ponte começa na V2** e continua fechando exatamente: `previsto_venda_brl` das contas que continuam foi rebaseado para a V2, as contas novas nascem com o previsto da V2, as retiradas têm 0, e as parcelas fecham pelo invariante (a) do §6.5.2.
- **A negociação aparece acima da ponte**, fora da soma conferida:
  - "Margem planejada na venda (V1): R$ x (y%)";
  - uma linha por negociação aplicada, "Negociação V3: −R$ z", que é a diferença entre as margens planejadas;
  - depois a ponte de hoje, a partir de "Margem planejada (V3)".

  `MargensVendida` ganha `negociacoes: { numero, final, finalPct }[]`: a versão inicial e as aplicadas, em ordem. `ponteDaMargem` não muda.
- **Conta retirada** em `calcularMargens` (`queries/vendas.ts:459-563`):
  - não chama `naVenda` (o item pode não estar no snapshot);
  - `comissaoNaVenda = 0` e sem `trocaDeTipo`;
  - rótulo "Retirado na negociação: <fornecedor>";
  - o custo pago continua no real. Com `previsto_venda_brl = 0`, a linha "valor atualizado" mostra exatamente o que foi pago;
  - a comissão dela, se recebida, entra com `valor_previsto = 0` (§6.5.3), então soma o recebido sem desequilibrar.
- **Teste obrigatório:** a ponte fecha em cada linha da tabela do §6.6, com e sem comissão recebida.
- Só a camada estratégica vê, como hoje.

### 6.9 Conferência pelo financeiro ("Negociações a conferir")

- **Entra na lista** toda versão com:
  - `tipo = negociacao_cliente`;
  - status `aprovada` ou `aprovada_com_ajuste`;
  - `conferida_em` nulo;
  - e, se for pós-venda, `aplicada_em` preenchido.

  A aprovação pode ter sido automática ou do Diretor. Fica **uma linha por viagem**, a da versão mais recente.
- **Conferir** (`conferirNegociacao(versaoId, { nota?, parcelas? })`, para Diretor e os dois financeiros):
  - trava a viagem;
  - marca esta versão e as negociações anteriores da mesma viagem ainda não conferidas com o mesmo `conferida_por` e `conferida_em`;
  - aceita nota opcional;
  - fica auditado.
- **Pendências mostradas na conferência**, sem bloquear: tirar a pendência é trabalho do financeiro, e a conferência registra que ele viu.
  - pagamentos já feitos a itens retirados, com o link "Registrar reembolso" para `/financeiro/reembolsos` com a conta pré-escolhida;
  - pago acima do novo valor;
  - linha no cartão de item retirado ("peça o estorno");
  - vencimentos de parcela nova (provisórios);
  - passageiro novo sem CPF ou passaporte, com o link para a ficha do cliente (a fatura espera, M2);
  - dailies já gerados com os nomes antigos;
  - fatura desatualizada ("Reemitir").
- **Vencimentos na conferência:** a ferramenta da etapa 2 (`completarVenda`) só serve à venda **a completar** e recusa a já conferida (spec da etapa 2, §6.3). Por isso `conferirNegociacao` aceita também `parcelas: { id, vencimento }[]` das parcelas **em aberto**, com as mesmas regras de `completarVendaSchema`: vencimento a partir do aceite, em ordem, sem mudar valor, meio nem taxa (C3). O meio das parcelas é o que a aplicação deu (§6.5.2). O formulário é o mesmo componente. Se a venda ainda está a completar, a tela manda para "Venda a completar" e a conferência da negociação só registra.
- **Bloqueio da fatura (C2):** enquanto houver negociação pós-venda aplicada e não conferida, a venda não emite nem reemite fatura. É o motivo `negociacao_a_conferir` da regra da etapa 2 (§10), com o detalhe "o financeiro ainda não conferiu a V{n}". A venda **não** volta para "a completar": a conferência dos dados da fatura continua valendo. A negociação antes da venda não bloqueia nada: ainda não há fatura.
- **Bloqueio da conciliação (C8):** a mesma negociação a conferir também recusa a conciliação (§6.4).
- **Aviso** na central da 5b:
  - tipo `negociacao_a_conferir`, setor **Financeiro** (recebem Diretor, financeiro estratégico e financeiro operacional, `domain/avisos.ts:11-17`);
  - chave `negociacao_a_conferir:<versaoId>`;
  - título "Negociação a conferir: ECL-0147-01 (V3)";
  - detalhe "Aprovada sem o Diretor · depois da venda · total de R$ X para R$ Y" (totais ao cliente; nada de margem);
  - passo "Conferir a negociação";
  - link para a lista;
  - pode ser dispensado com justificativa, como os outros, mas a dispensa não confere.

  A função fica em `src/server/avisos/negociacoes.ts`, com `exigirPerfil(...perfisDoSetor("Financeiro"))`. O pedido ao Diretor continua no aviso `aprovacao`, que já conta as versões `aguardando` pelo status da versão e não da viagem (`avisos/gestao.ts:29`). Por isso a versão pós-venda já entra nele sem mudança.

### 6.10 Integrações

- **Trello e Drive:** nada é enviado. O cartão e a pasta não levam valor, itens nem passageiros, e a V2 pós-venda não muda datas nem destino (§4).
- **Roteiro:** hotéis e voos são lidos dos itens vivos ao criar o roteiro (`actions/roteiros.ts:126`) e no botão "Trazer hotéis e voos" (`:181-191`). Depois de aplicada a V2, o operacional usa esse botão. Durante a negociação aberta, o botão traria o rascunho (§7.1). Os passageiros não são rascunho: só mudam na aplicação. Um comunicado automático ao Operacional quando a V2 é aplicada fica para depois.

## 7. Telas

### 7.1 Ficha da viagem e Propostas

- **Antes da venda**, status aprovado: em `/propostas` (etapa 2), "Cliente pediu ajustes" vira **"Registrar negociação"**, com o motivo. A ficha ganha o mesmo botão ao lado de "Registrar resposta do cliente" (`painel.tsx:213-216`, que a etapa 2 aponta para `/propostas`).
- **Depois da venda**, hoje `page.tsx:57-93` troca a ficha inteira por `ViagemVendidaView`, sem o editor de itens e cotações. A etapa 2 separa o que consultor e operacional recebem: `ViagemVendidaOperacional`, montado com `obterVendaOperacional`, sem dado financeiro. Esta etapa põe nos dois componentes um bloco **"Negociação"**:
  - sem negociação: botão "Registrar negociação";
  - aberta: faixa em ouro "Negociação aberta por <nome> em dd/mm: <motivo>. Altere itens, cotações e passageiros abaixo e envie." com "Enviar negociação" e "Desistir". **Abaixo da faixa, a página monta o editor de orçamento de hoje** (o `Painel` de `painel.tsx` com `formularios.tsx`, a partir de `obterFicha`), com itens e cotações e sem o envio comum. Do cabeçalho, só os passageiros ficam editáveis, com a mesma lista de marcar de `FormularioOrcamento`, gravando em `negociacoes.passageiros`; destino e datas ficam travados. A camada estratégica do editor só aparece para quem já a vê;
  - enviada: "Negociação enviada ao Diretor em dd/mm", sem editor.
- **Quem lê os itens vivos durante a negociação aberta**, e por isso pode mostrar o rascunho:
  - a lista de viagens, na camada estratégica: preço e margem da linha saem dos itens vivos (`queries/viagens.ts:356-371`), mas a margem da vendida vem da venda (`margemVendida`, `:343-352`);
  - "Trazer hotéis e voos" do roteiro (`actions/roteiros.ts:181-191`);
  - a sugestão de custo de outras viagens (`sugestoesDe`).

  Isso é aceito: o rascunho é o que se está negociando. A faixa de negociação aberta aparece na lista de viagens ao lado do status.
- **Diálogo de envio** (`envio.tsx`):
  - "Tipo: Negociação com o cliente | Revisão interna";
  - "Motivo";
  - "Valor negociado com o cliente (total)", que é o preço de apresentação, só na negociação;
  - forma de pagamento.

  Consultor e operacional não veem margem nem limite. A resposta é uma frase: "Negociação aprovada: V3" ou "A negociação foi para o Diretor".
- **Diretor e financeiros**, na viagem vendida com negociação aberta, veem a prévia "Efeito na venda" (§7.3).

### 7.2 Versões e comparação

- **Cartão "Versões"** (`versoes.tsx`):
  - "V{n}" no lugar de "Versão N";
  - selo do tipo: "Negociação com o cliente" em laranja, "Revisão interna" em cinza;
  - "Aprovada sem o Diretor" quando automática;
  - "Depois da venda" e "Aplicada à venda em dd/mm";
  - "Conferida por <nome> em dd/mm" ou "A conferir" em ouro;
  - motivo;
  - link "Comparar com a anterior".
- **Comparação** (`/viagens/[id]/versoes/comparar?de=<n>&para=<n>`), para os cinco perfis. Padrão: a vigente contra a anterior aprovada.
  - Linhas por item, casadas pelo id: tipo, cidade, serviço, fornecedor escolhido, diárias e datas de check-in e check-out.
  - Selo "entrou", "saiu" ou "mudou", com a célula alterada em **laranja** (texto #F26531, sem fundo vermelho). "Mudou" quer dizer que mudou o próprio item: fornecedor, cotação escolhida, valor ou comissão da cotação, diárias ou datas.
  - Coluna **"Preço no pacote"** para todos: o preço do pacote da versão repartido entre os itens na proporção de `precoPorForma` da forma de referência (`domain/precificacao.ts:225-236`), truncado, com a última absorvendo. Hoje esse número só existe dentro de `CamadaEstrategica` (`queries/viagens.ts:88-95`), então esta etapa o calcula à parte, sem o resto da camada. Ele muda em todos os itens quando só o preço muda, por isso **não** fica laranja sozinho: o destaque vai só nos itens que mudaram e nos totais. Aéreo aparece como "vendido à parte". Uma linha "Taxa de serviço".
  - Totais para todos: preço de apresentação, por pessoa e forma.
  - **Só a camada estratégica**, montada no servidor: custo do item na versão, imposto, taxa, margem final em R$ e %, e a diferença entre as versões. O custo líquido e o custo à vista de cada cotação o consultor já vê na comparação de fornecedores da etapa 1 (C15), sem os totais.
- **Query** `compararVersoes(viagemId, de, para)` com `exigirPerfil()` (qualquer perfil logado vê a viagem, como a ficha). O bloco estratégico só é montado com `veCamadaEstrategica`. Funções puras: `diferencasEntreVersoes(a, b)` e `precoPorItemDaVersao(snapshot, preco, regras)`.

### 7.3 Aprovações (Diretor)

- No painel do pedido: selo "Negociação com o cliente" e o motivo.
- Na versão pós-venda:
  - selo "Depois da venda";
  - bloco **"Efeito na venda"** (prévia de `planejarAplicacao`): total antes e depois; parcelas em aberto antes e depois, com o vencimento; contas que entram, mudam, são canceladas ou retiradas com dinheiro já pago (fornecedor e valor pago); comissões canceladas; passageiros que entram e saem; "Fatura emitida: ficará desatualizada";
  - recusas pendentes em ouro (por exemplo R4: "Remova o anexo da parcela 3 de 6"), com "Aprovar" desabilitado e a recusa também no servidor.
- "Decididos" passa a mostrar as aprovadas sem o Diretor: "Aprovada sem o Diretor (margem final igual ou acima da mínima de 15,0%)".

### 7.4 Negociações a conferir (`/financeiro/negociacoes`, Diretor e financeiros)

- Menu Financeiro, item "Negociações", depois de "Faturas".
- Abas "A conferir" e "Conferidas", com as dos últimos 90 dias.
- Linha: código, cliente, V{n}, antes ou depois da venda, como foi aprovada (Diretor ou automática), quem enviou, motivo, total de → para (diferença em laranja), pendências (contagem em ouro), "Abrir".
- Detalhe:
  - a comparação completa (estratégica);
  - "O que a aplicação fez" (`aplicacao`);
  - as pendências com os links do §6.9;
  - "Marcar como conferida", com nota opcional.

### 7.5 Admin › Parâmetros e ponte

- **Parâmetros:** o campo "Margem mínima" no grupo Regras, depois de "Margem de referência", com o texto do §5.4.
- **Ponte** (viagem vendida, camada estratégica): as linhas da negociação acima, separadas por um fio, e "Retirado na negociação: <fornecedor>" no meio.

## 8. Perfis

| Ação ou dado | Diretor | Fin. estratégico | Fin. operacional | Consultor | Operacional |
|---|---|---|---|---|---|
| Registrar negociação (antes e depois da venda), mudar passageiros nela, desistir | sim | sim | sim | sim | sim |
| Enviar com valor negociado | sim | sim | sim | sim (só na negociação) | sim (só na negociação) |
| Saber se foi aprovada ou foi ao Diretor | sim | sim | sim | sim | sim |
| Ver margem, limite, custo e efeito na venda | sim | sim | sim | não | não |
| Aprovar, aprovar com ajuste, devolver | sim | não | não | não | não |
| Comparar versões (itens, preço no pacote, totais) | sim | sim | sim | sim | sim |
| Comparar versões (custo, comissão, margem) | sim | sim | sim | não | não |
| Lista e aviso "Negociações a conferir"; conferir | sim | sim | sim | não | não |
| Editar "Margem mínima" | sim | não (rota `/admin/parametros` só do Diretor, `domain/perfis.ts:30`) | não | não | não |

Registrar segue `PERFIS_VENDA` (`vendas.ts:55`, que a etapa 2 move para `domain/perfis.ts`). Com a C4, a lista tem os cinco perfis, então os financeiros também registram.

## 9. Funções e actions (resumo)

| Peça | Onde | Perfis | Faz |
|---|---|---|---|
| `registrarNegociacao(viagemId, motivo)` | `actions/vendas.ts` (substitui `registrarAjustesCliente`) | `PERFIS_VENDA` (os cinco) | Aprovado vira `em_edicao` com `notaCliente`. Na vendida, chama `abrirNegociacao`. |
| `abrirNegociacao` (interno), `definirPassageirosDaNegociacao(viagemId, pessoaIds)` e `desistirNegociacao(viagemId)` | `actions/negociacoes.ts` | `PERFIS_VENDA` (os cinco) | §6.4 |
| `enviarParaAprovacao` (estendida) | `actions/aprovacoes.ts` | todos | Tipo, motivo, valor negociado, margem mínima; vendida com negociação aberta; aplicação automática. |
| `aprovar`, `aprovarComAjuste`, `devolver` (estendidas) | `actions/aprovacoes.ts` | Diretor | Versão com `venda_id`: aplicar ou reabrir a negociação. |
| `pedirNovaForma` (estendida) | `actions/vendas.ts` | `PERFIS_VENDA` (os cinco) | Negociação de forma, com a margem mínima. |
| `conferirNegociacao(versaoId, { nota?, parcelas? })` | `actions/negociacoes.ts` | Diretor, financeiros | §6.9 (marca a conferência e, se vierem, ajusta o vencimento das parcelas em aberto) |
| `planejarAplicacao`, `dentroDaMargemMinima`, `herdarAjustes`, `replanejarParcelas`, `classificarConta`, `diferencasEntreVersoes`, `precoPorItemDaVersao` | `domain/negociacao.ts` | (puro) | §6.2, §6.5, §7.2 |
| `aplicarVersaoNaVendaNa` | `server/vendas/aplicar-versao.ts` | (núcleo) | §6.5 |
| `atualizarPrevistoNa`, `criarContaDaVendaNa` | extraídos para `server/financeiro/baixas-viagem.ts` (ou um `contas-viagem.ts`) | (núcleo) | Sem mudar o comportamento das actions atuais. |
| `compararVersoes`, `negociacoesAConferir`, `previaDaNegociacao` | `queries/negociacoes.ts` | qualquer um, com o bloco estratégico condicionado; financeiros; Diretor e financeiros | §7 |
| `avisosDeNegociacoes` | `server/avisos/negociacoes.ts` | setor Financeiro | §6.9 |

## 10. Contratos com as outras etapas

A etapa 4 é construída por último, então tudo abaixo é **feito por esta etapa** sobre o que as etapas 1, 2, 3 e 5 já terão entregado. Os nomes vêm dos specs delas, de 29/11/2026. Se mudarem na construção, vale o que foi construído.

- **Etapa 1 (tela):**
  - a cotação com fornecedor cadastrado obrigatório (item 5) vale também nas cotações editadas na negociação, aéreo incluído (C9). Fornecedor excluído do cadastro também trava o envio da negociação;
  - os três cartões do simulador e a margem oculta (P2) valem no diálogo de envio;
  - esta etapa não mexe no formulário de cotação.
- **Etapa 2 (D1, D2 e a regra da fatura), o que esta etapa usa e o que acrescenta:**
  - usa `lancarVendaNa` (`src/server/financeiro/venda.ts`) e, **dentro dele**, passa a gravar `versao_inicial_id = versao_id` (a coluna nasce aqui, com a cópia das vendas existentes);
  - usa `DIAS_VENCIMENTO_PROVISORIO` (`src/domain/venda.ts`). Se não existir, usa 7 dias e cria a constante;
  - usa `vendas.conferida_em` e as regras de vencimento de `completarVendaSchema`, sem o meio (C3). A venda **a completar** aceita negociação: a aplicação reaproveita vencimentos e meios em aberto, a venda **continua a completar**, e `completarVenda` confere o resultado. Depois de conferida, os vencimentos da V2 se ajustam em `conferirNegociacao` (§6.9);
  - a V2 **não** devolve a venda para "a completar" (C2). Não existe `reabrirConferenciaNa`;
  - acrescenta "Registrar negociação" em `/propostas` (no lugar de "ajustes do cliente") e o bloco "Negociação" em `ViagemVendidaOperacional` e na visão dos financeiros;
  - registrar, mudar passageiros e desistir seguem `PERFIS_VENDA`, que a etapa 2 levou aos cinco perfis (C4);
  - conciliar já recusa a venda a completar (etapa 2); esta etapa acrescenta ao lado as recusas da negociação em andamento e da negociação a conferir (C8);
  - **regra da fatura:** acrescenta o motivo `negociacao_a_conferir` ao mapa único (rótulo "Negociação a conferir"; mensagem "Negociação a conferir: o financeiro ainda não conferiu a V{n}") e o campo `negociacaoAConferir: number | null` a `SituacaoParaFaturar`, lido em `motivosDasVendas`. A recusa na emissão e na reemissão já existe desde a etapa 2;
  - nenhuma resposta das actions desta etapa leva dado financeiro a consultor ou operacional, a mesma regra da etapa 2.
- **Etapa 3 (pré-cadastro e dados para faturar):**
  - o passageiro que entra pela V2 entra na regra `faltasParaFaturar` sem mudança. Se não tiver passaporte ou o titular não tiver CPF, a fatura espera pelo motivo `dados_para_faturar` (M2);
  - a troca de passageiros acontece sob `travarViagem`, e a fatura lê as pessoas `for share` depois da mesma trava, então as duas ficam em fila;
  - o aviso da ficha do cliente ("Para incluir, registre uma negociação") leva a esta etapa (M3).
- **Etapa 5 (faturas):**
  - a fila mostra `negociacao_a_conferir` pelo mapa único. Esta etapa acrescenta o link do selo para `/financeiro/negociacoes`;
  - "desatualizada" (`retratoMudou`, da etapa 5: parcelas, nome, documento e total) passa a comparar também a `forma` do retrato, porque a V2 pode trocar a forma com as mesmas parcelas;
  - toda versão nova da view `lancamentos_financeiros` mantém o filtro da fatura ativa da etapa 5.

## 11. Para o Mateus conferir (decisões do Claude, cada uma com o custo de trocar)

Decisões da segunda rodada que esta etapa aplica:

1. **C2. A V2 não devolve a venda para "a completar".** A fatura espera pelo motivo `negociacao_a_conferir`, e a conferência dos dados da fatura continua valendo.
   - Custo de trocar: reabrir a conferência na aplicação (pequeno), mas o financeiro confere de novo nome e documento que não mudaram.
2. **C6. A V2 herda o ajuste do Diretor** nos itens que não mudaram, comparando a cotação viva com a versão que o ajuste substituiu (§6.2).
   - Custo de não herdar: some `herdarAjustes`, mas toda V2 de uma venda ajustada mexe na margem por algo que não foi negociado, e a R10 nunca dispara.
3. **C7. Item retirado com dinheiro comprometido** (pago, no cartão em fatura aberta ou paga, por repasse, com comissão recebida ou com caso de reembolso) fica "retirado": a conta continua ativa, o pago continua no custo real, e o financeiro recebe a pendência "registre o reembolso" (Reembolsos da 5b).
   - Custo de tratar a fatura aberta do cartão como "ainda dá para tirar" (como `definirFormaFornecedor` faz): uma condição, mas a fatura do sistema deixa de bater com a do banco. Crédito com fornecedor como saldo seria escopo novo.
4. **C8. Negociação até a conciliação**, também com a viagem em andamento ou terminada. Conciliar recusa negociação em andamento e negociação a conferir.
   - Custo de recusar depois do início da viagem: uma condição em `abrirNegociacao`. Custo de não travar a conciliação: tirar uma recusa.
5. **C18. "Proposta V{n}" usa o número da versão**, que inclui as devolvidas e as revisões internas. O cliente pode receber a "V4" logo depois da "V2".
   - Custo de um contador só de propostas enviadas: uma coluna e a troca no PDF.
6. **C19. O consultor pode sondar a margem** reenviando valores e vendo "aprovada" ou "foi ao Diretor". Toda tentativa vira versão auditada, sem limite.
   - Custo de limitar (por exemplo, 2 envios por dia por viagem): uma regra pequena.
7. **C4. Os financeiros também registram negociação**, porque a etapa 2 levou `PERFIS_VENDA` aos cinco.
   - Custo de tirar só deles: uma lista própria de perfis nesta etapa.

Decisões do desenho:

8. **A viagem fica `vendida` durante a negociação pós-venda**, e o estado mora em `negociacoes`. Trocar para um status novo da viagem custaria mexer em `naViagemVendidaNa` e em dezenas de filtros `status = 'vendida'`: alto.
9. **Editar a V2 pós-venda nos itens e cotações vivos, com foto para desistir.** Trocar para um editor separado, só no snapshot, custaria uma tela nova de cotação: alto.
10. **Passageiros da V2 guardados na negociação e aplicados só na aplicação** (M3). Itens são vivos; passageiros não, porque dailies, roteiro e avisos os leem direto.
    - Custo de deixar os passageiros vivos também: menos uma coluna, mas o daily das 07:00 sairia com o rascunho, e a foto teria de guardar os passageiros.
11. **Passageiro novo sem passaporte não recusa o envio nem a aplicação.** A fatura espera (M2), e a conferência mostra a pendência.
    - Custo de recusar: uma condição em `planejarAplicacao`, mas trava a negociação por um documento que pode chegar depois.
12. **Margem mínima medida como a do Diretor (M1):** margem final, depois do rateio do custo fixo, sobre o preço do pacote, pelo pior custo, comparada em inteiros. Trocar para "pelas escolhidas" é uma linha.
13. **O que 15,000% deixa passar.** O preço da fórmula fica na margem alvo **antes** do custo fixo (`precoDoPacote`, `precificacao.ts:175-185`). A margem final do preço da fórmula fica abaixo dos 19% da margem alvo, pela parte do rateio. Quanto desconto cabe até os 15% depende do rateio de cada viagem (por dia, por faturamento ou por viagem). Mudar o valor é Parâmetros, sem código.
14. **Depois da venda, o cálculo usa as regras da versão vendida; o limite usa as vigentes.** Trocar o cálculo para as vigentes faria a margem mudar por causa dos Parâmetros, não da negociação: uma linha.
15. **A versão antes da venda conta como negociação** quando há versão aprovada ou nota do cliente (pré-marcado). Revisão interna nunca é automática. Trocar é a condição do §6.2.
16. **Novo total menor que o já recebido + cancelado: recusado (R3).** Gerar o reembolso ao cliente automaticamente custa uma integração com Reembolsos: médio.
17. **Parcelas canceladas antes da V2 continuam perdidas** (entram em `C`). Se a ideia for "a V2 cobra de novo o que foi cancelado", muda só a conta de `A`, mas a ponte passa a precisar de uma linha nova: pequeno a médio.
18. **Trocar o fornecedor ou a moeda = retirar a conta e criar outra.** O índice único muda para permitir isso. Manter a conta e trocar o fornecedor nela é menor no código, mas mistura dois credores numa linha: não recomendo.
19. **O previsto da conta que continua mantém a diferença que o financeiro já tinha lançado.** Zerar e usar só o valor da V2 é uma linha, mas apaga o "o fornecedor cobrou diferente".
20. **Linhas baixadas nunca mudam**, nem `total_parcelas` ("1 de 6" na recebida, "3 de 5" na nova). Atualizar o rótulo nas recebidas é uma linha, mas mexe em linha baixada.
21. **A ponte começa na V2, com as negociações acima dela.** Começar na V1 exigiria refazer a conta da ponte com duas bases: médio.
22. **DRE e "vendido" de meses passados mudam** quando a V2 é aplicada, porque a competência é a do aceite. Lançar a diferença no mês da negociação exige uma linha de ajuste no DRE: médio.
23. **Cartão direto no fornecedor: recusado (R2).** Suportar custaria refazer o repasse esperado e a escolha do fornecedor do cartão: alto.
24. **Datas e destino não mudam depois da venda.** Permitir mexe em tarefas, roteiro, dailies, Trello e Drive: alto.
25. **A conferência bloqueia a fatura (emitir e reemitir) e a conciliação (C8).** As pendências só aparecem.
26. **Uma linha por viagem na lista de conferência**, e conferir a última confere as anteriores. Conferir uma a uma é uma condição na query.
27. **Quem conferiu antes desta etapa:** as versões antigas ficam como "anteriores ao registro" e não aparecem na lista. Trazê-las ao financeiro é tirar uma linha da migração.
28. **Comparação mostra "Preço no pacote" por item a todos.** Não existe preço de venda por item na versão; ele é a parte do item no preço do pacote, pela proporção de `precoPorForma`, que hoje só vai à camada estratégica. O consultor já vê as cotações (`queries/viagens.ts:51-70`), então preço por item mais cotação permite estimar a margem do item. Tirar a coluna do consultor é uma condição.

## 12. Abordagens

**Onde mora a negociação depois da venda**
1. **Tabela `negociacoes`, com a viagem sempre `vendida` (escolhida).** Baixas, caixa, reembolsos e relatórios seguem sem mudança, e a história fica com motivo e foto.
2. Status novo da viagem (`em_negociacao`). É mais visível, mas tira a viagem de todos os filtros `vendida` e trava as baixas.
3. Colunas na `viagens`. Sem histórico e sem foto.

**Como a nova versão chega à venda**
1. **A venda aponta para a nova versão e as linhas abertas são reconciliadas no lugar (escolhida).** Uma venda só, as baixas intactas, a ponte fechando pelos mesmos invariantes.
2. Cancelar a venda e criar outra. Simples de explicar, mas `vendas_viagem_unico` impede, as parcelas recebidas ficariam órfãs e a fatura mudaria de número.
3. Cancelar as parcelas abertas e recriar. A ponte contaria as canceladas como receita perdida, e a fatura mostraria "canceladas".

**Como editar a V2 pós-venda**
1. **Itens e cotações vivos, com foto para desistir (escolhida).** Reaproveita toda a tela de cotação (e a da etapa 1).
2. Editor só no snapshot. Nada vivo muda até aplicar, mas é uma tela nova e uma segunda forma de cotar.

**Aprovação automática**
1. **Margem final da aprovação contra a Margem mínima, no servidor, comparada em inteiros (escolhida).**
2. Desconto máximo em % sobre o preço da fórmula. É mais fácil de explicar ao consultor, mas não olha o custo e deixa passar troca de fornecedor que derruba a margem.

**A ponte com negociação**
1. **A ponte da versão vigente, com as negociações acima (escolhida).** `ponteDaMargem` não muda.
2. A ponte desde a V1, com uma linha "Negociação" no meio. Mais contínua, mas a ponte passaria a ter duas bases de custo planejado.

## 13. Testes e verificação

- **Domínio:**
  - `dentroDaMargemMinima`: exatamente no limite, um centavo abaixo, o `finalPct` arredondado que mostraria 15,0% abaixo do limite, e um caso com margem antes do rateio acima de 15% e final abaixo (recusa);
  - `herdarAjustes`: cotação ajustada sem mudança (herda), com mudança (não herda), escolhida trocada (não herda), dois ajustes seguidos (vale o último);
  - rateio: V2 de uma versão em que o Diretor trocou o método usa o método da versão, e a margem final não muda sem mudança negociada;
  - `replanejarParcelas`: forma igual, mais ou menos parcelas, `A = 0`, `A < 0` (recusa), canceladas em `C`, reaproveitamento de vencimento e meio, taxa alocada, invariantes (a), (b) e (c);
  - `classificarConta`: cada coluna da tabela do §6.6, e a cotação herdada do ajuste como "item igual";
  - `planejarAplicacao`: todas as recusas, a R10 com ajuste herdado e a V2 só de passageiros (não é "nada mudou");
  - `diferencasEntreVersoes` e `precoPorItemDaVersao`: soma igual ao preço do pacote, aéreo à parte;
  - `normalizarRegras` lendo uma versão sem `margemMinimaPct`;
  - `calcularMargens` com conta retirada: sem erro, a ponte fecha, o rótulo certo.
- **Integração:**
  - permissões de cada action: consultor e operacional recusados em conferir, aprovar e na prévia; os cinco perfis registram (C4);
  - nenhuma resposta a consultor com margem;
  - antes da venda: negociação automática, para o Diretor e de nova forma;
  - depois da venda: abrir, editar, enviar (automática e para o Diretor), devolver, reenviar, desistir (itens restaurados iguais à foto), aprovar com ajuste;
  - passageiros: a lista fica na negociação e `viagem_passageiros` não muda até a aplicação; aplicada, entra e sai quem foi pedido, auditado; o "por pessoa" da proposta é o da V2; o próximo daily sai com os nomes novos; passageiro novo sem passaporte trava a emissão e a reemissão com o detalhe da etapa 3;
  - venda com ajuste do Diretor: V2 sem mudança recusa com R10; V2 que muda um item mantém o ajuste nos outros;
  - aplicação com cada linha da tabela do §6.6, incluindo pagamento pago, fatura do cartão aberta e paga, comissão recebida, reembolso ligado e baixa conciliada inalterada;
  - a margem real e a ponte fecham depois; o DRE muda só pela V2;
  - fatura desatualizada; emissão e reemissão recusadas até conferir;
  - conciliar recusado com negociação em andamento e com negociação a conferir;
  - negociação aberta com a viagem em andamento é aceita (C8);
  - cotação de aéreo sem fornecedor ou com fornecedor excluído recusa o envio (C9);
  - corrida: duas aprovações ou envios simultâneos resultam numa aplicação só; a baixa simultânea à aplicação espera a trava;
  - aviso por perfil;
  - RLS de `negociacoes`.
- **Na tela** (build local, seed com uma venda parcelada com uma parcela recebida e um pagamento pago):
  - consultor registra a negociação pós-venda e envia com desconto;
  - Diretor vê "Efeito na venda" e aprova;
  - financeiro confere e reemite a fatura;
  - comparação como consultor e como Diretor;
  - larguras de 1440 e 390.

## 14. O que fica para quem implementa

- nomes internos e a divisão em arquivos no padrão das fatias anteriores;
- os textos de erro não citados, no tom dos existentes;
- o desenho fino das telas, dentro do estilo atual;
- a forma do CHECK de conferência das versões antigas (§5.1);
- o seed: uma venda com V2 aplicada e uma negociação aberta.

## 15. Perguntas em aberto (ranqueadas: as primeiras mudam mais o que se constrói)

A margem mínima (M1), os passageiros depois da venda (M3), o item já pago (C7), a negociação com a viagem em andamento (C8), a numeração das propostas (C18), a sondagem da margem (C19) e o bloqueio da conciliação (C8) foram respondidos na segunda rodada. Sobram estas:

1. **(Augusto)** Negociação de venda no **cartão direto do fornecedor** acontece? O desenho recusa (R2). Se acontecer, é preciso refazer o repasse esperado: alto.
2. **(Mateus)** Quando o novo total fica **abaixo do já recebido**, recusar (R3) basta, ou o sistema deve gerar o reembolso ao cliente? Gerar custa uma integração com Reembolsos: médio.

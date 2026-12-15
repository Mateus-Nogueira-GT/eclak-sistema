# Ampliação da atuação da IA no chat (desenho)

Data: 15/12/2026 · Base: `main` (depois da migração `0076_fatura_imutavel` e da remoção do Trello em 04/12/2026) · HANDOFF: `docs/HANDOFF.md` · Desenhos anteriores do chat: `2026-11-24-fatia-6b-6c-design.md` §5.4 e `2026-11-25-agente-chat-trello-drive-design.md`

Pedido do Mateus (15/12/2026): ampliar a atuação da IA para responder dúvidas dos usuários do sistema e executar ações com segurança.

Decisões do Mateus (15/12/2026):
1. **Pacote ("Completo seguro"):**
   - **Guia de uso do sistema:** ensinar fluxos, telas e regras da ECLAK conforme o perfil logado.
   - **Leitura de todo o sistema:** ampliar consultas para clientes, fornecedores, avisos, roteiros, tarefas da equipe, propostas e — somente para perfis autorizados — Gestão (Visão geral, DRE, aprovações) e Financeiro (lançamentos, fluxo de caixa, faturas, notas fiscais, conciliação, reembolsos, estoque, cartões e negociações a conferir).
   - **Ações no sistema:** habilitar execução em **Operação** (tarefas, dailies, comunicados) e **Comercial/Cadastros** (fornecedor, nova viagem para cliente existente, adicionar serviço, registrar negociação/retorno do cliente), mantendo **Gestão (aprovações) e Financeiro somente leitura**.
2. **Confirmação:** toda ação (no sistema ou no Drive) passa pelo cartão **"Confirmar e executar"** na tela antes de gravar qualquer coisa.
3. **Experiência e perfis:** mesmo chat lateral flutuante, respeitando o perfil atual, sem histórico persistido no banco (R-C5 mantido) e sem acesso para o perfil `"roteiros"` ("Somente roteiros").

---

## 1. Intenção

Hoje o chat da IA só consulta 4 ferramentas do sistema (`buscar_viagens`, `resumo_da_viagem`, `minhas_tarefas`, `dailies_da_semana`) e age apenas no Google Drive (quando configurado). Ele não consegue orientar um usuário que tem dúvida de como usar o sistema, não consulta clientes, fornecedores, avisos, roteiros ou o financeiro, e não executa nenhuma ação operacional ou comercial no próprio sistema.

Com esta ampliação, o assistente passa a:
- **tirar dúvidas de uso** ("como faço para cancelar e emitir outra fatura?", "onde cadastro o passaporte do passageiro?", "o que preciso preencher para mandar um orçamento para aprovação?"), sempre adaptado às telas que o perfil da pessoa pode acessar;
- **responder sobre todo o sistema** respeitando rigorosamente o nível de acesso do perfil (ex.: Consultor consulta clientes, fornecedores, viagens, roteiros, tarefas da equipe e avisos comerciais/operacionais; Financeiro consulta contas a pagar/receber, fluxo de caixa, faturas, conciliação, reembolsos e estoque; Diretor consulta também Visão geral, DRE e fila de aprovações);
- **executar ações de Operação e Comercial/Cadastros** diretamente no sistema (criar/concluir/atribuir tarefas, gerar/marcar dailies, criar/resolver comunicados, criar fornecedor, criar viagem para cliente cadastrado, adicionar serviço ao orçamento, registrar retorno/negociação do cliente), sempre por meio de proposta confirmada explicitamente na tela e auditada na mesma transação.

Sucesso: a equipe resolve perguntas de rotina, tira dúvidas sobre como usar o sistema e dispara ações operacionais/comerciais pelo chat sem abrir várias telas — e nada muda no banco sem a pessoa conferir os dados exatos e clicar em "Confirmar e executar".

---

## 2. Objetivos, não-objetivos e anti-objetivos

**Objetivos**
- Ferramenta `guia_do_sistema` com base curada em código (`src/domain/ia-guia.ts`), filtrada por perfil (`podeAcessar`), sem depender de scraping ou arquivos externos.
- Ferramentas de leitura cobrindo todos os módulos do sistema, expostas ao modelo **somente conforme o perfil logado** (R-A5) e apoiadas nas queries existentes (`exigirPerfil`).
- 11 ferramentas de ação no sistema (7 de Operação + 4 de Comercial/Cadastros) usando a infraestrutura já existente de `chat_acoes`, cartão de confirmação e `confirmarAcaoChat`.
- Execução atômica para ações locais do sistema (uma única `db.transaction` com trava, gravação de domínio, atualização de `chat_acoes` e `registrarAuditoria`), mantendo o fluxo fora de transação para as ações do Google Drive.
- Cartão de confirmação capaz de abrir o resultado tanto no sistema (`Abrir no sistema`, rota interna segura) quanto no Drive (`Abrir no Drive`).

**Não-objetivos (ficam para depois)**
- Ações de escrita no **Financeiro** (lançar conta, baixar parcela/pagamento, conciliar extrato, emitir/cancelar fatura, movimentar estoque, reembolso) e em **Gestão/Administração** (aprovar/devolver precificação, alterar parâmetros, gerenciar usuários/integrações).
- Criar **cliente novo** (ou pré-cadastro com telefone/CPF/passaporte) pelo chat — ver §10 (Abordagens): exige telefone (dado pessoal mascarado antes de chegar ao modelo). A IA orienta a abrir `/clientes/novo` ou `/viagens/novo`.
- Editar textos longos de roteiro completo, lançar cotações de fornecedor com valores/câmbio ou fechar venda (`fecharVenda`) pelo chat — fluxos multi-campo/estratégicos que continuam nas telas.
- Excluir qualquer registro pelo chat (viagem, cliente, fornecedor, tarefa).
- Histórico de conversas salvo no banco (R-C5 continua) ou liberar chat para perfil `"roteiros"`.
- Voz/áudio ou leitura direta do conteúdo de arquivos anexados no chat antes de subir ao Drive.

**Anti-objetivos (falha mesmo que "funcione")**
- Qualquer escrita no banco do sistema sem a confirmação explícita da pessoa via `confirmarAcaoChat(id)`, ou com dados diferentes dos mostrados no cartão.
- Modelo, histórico vindo do navegador ou texto lido de banco/Drive conseguir confirmar, alterar ou disparar uma ação sem clique humano.
- Consultor ou Operacional receber qualquer dado da camada estratégica ou dos módulos Financeiro/Gestão (custo, preço do pacote estratégico, margem, valores vendido/recebido/a receber, detalhamento de parcelas, contas a pagar/receber, caixa, faturas, notas, estoque, reembolsos, aprovações), ou receber campos financeiros em qualquer ferramenta nova desta ampliação (como `listar_propostas`, que omite preço ao cliente, forma e conferência para esses perfis) — preservando em `resumo_da_viagem` apenas o contrato comercial já existente em `main` (`valorDeReferenciaAoCliente` e `venda: { aceiteEm, forma, conferidaPeloFinanceiro }`, sem custo, margem, recebimentos ou pagamentos) — nem sequer ver ferramentas financeiras/de gestão na lista enviada ao modelo.
- Financeiro operacional acessar Visão geral/DRE de gestão ou pedidos de aprovação (exclusivo Diretor).
- Qualquer UUID interno do banco chegar ao modelo em saída de ferramenta ou ser exigido como entrada do modelo (R-A6).
- CPF, CNPJ de pessoa física/cliente, passaporte, RG, data de nascimento ou telefone chegar ao modelo sem máscara (R-A3, R-A4, R-A8).
- Duplicação de regra de negócio crítica fora dos núcleos transacionais (`travarViagem`, `criarViagemNa`, `gerarDailyNaTransacao`, `abrirNegociacaoNa`, `sincronizarTaxaRoteiro`, `registrarAuditoria`).
- Ação executada duas vezes por clique duplo/concorrência ou resposta dizendo "feito" para ação apenas proposta ou que falhou.

---

## 3. Restrições

Permanecem válidas todas as restrições do HANDOFF §4, da 6c (R-C1 a R-C8, exceto R-C6 que é substituída por R-A7 abaixo) e do agente de 25/11 (R-A1 a R-A4):
- `comPerfil` primeiro em toda Server Action; `exigirPerfil` em toda query; `registrarAuditoria` na mesma transação de toda gravação.
- Dinheiro em `bigint` centavos (formatado em pt-BR ao sair para o modelo); "hoje" em `America/Cuiaba`; datas ISO `AAAA-MM-DD` internamente e `dd/mm/aaaa` nas respostas.
- **Nenhuma chamada externa dentro de `db.transaction` nem sob `travarViagem`.**
- Nenhum teste, seed ou verificação chama OpenRouter ou Google Drive reais.
- Marca ECLAK: azul `verde` dominante, laranja `terracota` só destaque, erro em `ouro` (nunca vermelho), sem emoji, sem ícone de estrelinha.

Regras atualizadas/novas deste desenho:
- **R-A5 (Ferramentas por perfil).** `ferramentasDoChat(perfil)` monta a lista enviada ao modelo filtrando por perfil: ferramentas financeiras só entram para `PERFIS_FINANCEIRO` (`diretor`, `fin_operacional`, `fin_estrategico`); Visão geral/DRE só para `diretor` e `fin_estrategico`; aprovações só para `diretor`; Drive só com `configDrive() !== null`. Além disso, `executarFerramenta` e cada query continuam conferindo o perfil no servidor (defesa em profundidade).
- **R-A6 (Zero UUID no modelo).** Nenhuma ferramenta de leitura devolve UUIDs de tabela do banco (`viagemId`, `clienteId`, `tarefaId`, `dailyId`, `fornecedorId`, `comunicadoId`, `usuarioId`). O modelo referencia entidades exclusivamente por identificadores humanos/naturais: código da viagem (`ECL-0001-02`), código do cliente (`ECL-0001`), `(viagem, ordem)` para tarefa, `(viagem, data)` para daily, `(setor, trecho)` para comunicado aberto, `nome` para usuário/fornecedor. Os UUIDs resolvidos ficam apenas no servidor (`chat_acoes.viagem_id` e `chat_acoes.dados`).
- **R-A7 (Escritas no sistema só por proposta confirmada e atômica).** Substitui R-C6 ("chat só lê o sistema"): o chat pode propor escritas nas 11 ações permitidas de Operação e Comercial/Cadastros (§6), nunca em Gestão/Financeiro/Administração. Toda ação do sistema passa por `proporAcao` → `chat_acoes` (`pendente`, 15 min) → cartão na tela → `confirmarAcaoChat(id)` → execução em **uma única `db.transaction`** que trava `chat_acoes`, revalida estado/alcance, executa a gravação de domínio e audita tanto a tabela de domínio quanto `chat_acoes`.
- **R-A8 (Privacidade reforçada nas novas leituras).** As ferramentas `buscar_clientes`, `ficha_do_cliente`, `buscar_fornecedores` e `consultar_faturas_e_notas` **nunca** retornam os campos `cpf`, `cnpj`, `passaporte`, `rg`, `nascimento`, `telefone` nem `contatoTelefone` (em `ficha_do_cliente`, documentos saem apenas como indicadores booleanos `temCpf`, `temPassaporte` e `validadePassaporte`, mais os alertas já calculados). Todos os campos de texto livre (observações, notas, descrições, nomes, textos de roteiro/daily/comunicado) continuam passando por `protegerTexto(..., conhecidos)` antes da serialização.

---

## 4. Guia de uso do sistema (`guia_do_sistema`)

Para que a IA tire dúvidas reais sobre "como fazer X no sistema" sem alucinar telas ou vazar módulos restritos, o sistema ganha um catálogo puro em `src/domain/ia-guia.ts` e a ferramenta `guia_do_sistema`.

- **Entrada:** `{ topico, busca }`
  - `topico`: enum `"visao_geral" | "viagens_orcamentos" | "propostas_vendas" | "negociacao_v2" | "clientes_fornecedores" | "tarefas" | "roteiros_dailies" | "avisos" | "financeiro" | "aprovacoes" | "drive_chat" | "todos"`
  - `busca`: texto opcional (até 100 caracteres, `""` para listar pelo tópico) para filtrar entradas sem acento/caixa.
- **Conteúdo por tópico:** cada entrada traz `{ titulo, caminho, perfis, resumo, passos[], regras[], noChat }`:
  - `caminho`: rota principal da tela (ex.: `/clientes/novo`, `/viagens`, `/financeiro/faturas`).
  - `perfis`: lista de perfis que podem ver aquela entrada (alinhada a `ROTAS_POR_PERFIL` e `podeAcessar` em `src/domain/perfis.ts`). Se o perfil logado não tem acesso ao tópico (ex.: Consultor perguntando sobre `"financeiro"` ou `"aprovacoes"`), a ferramenta devolve apenas as entradas permitidas ou aviso: *"O seu perfil não tem acesso a esse módulo no sistema."*
  - `passos`: passo a passo curto e fiel às telas atuais (ex.: faturas imutáveis — para corrigir nome/documento, usar o botão "Corrigir nome ou documento" no detalhe da fatura em vez de cancelar manualmente; viagem primeiro / cliente novo em `/viagens/novo`; negociação V2 em viagem vendida; pré-cadastro de cliente e alerta de passaporte). Em `drive_chat`, as instruções de anexos (clipe) e Drive só aparecem quando `configDrive() !== null`.
  - `regras`: regras de negócio importantes (ex.: o que trava edição, quem aprova precificação, quando tarefas automáticas nascem, o que exige conferência do financeiro).
  - `noChat`: indica claramente o que pode ser pedido direto no chat (ex.: criar/concluir tarefa, criar viagem para cliente existente) vs o que precisa ser feito na tela (ex.: cliente novo com telefone/CPF, cotações, baixar lançamento, aprovar precificação).
- **Regra no system prompt:** quando a pessoa perguntar "como faço...", "onde fica...", "como funciona..." ou "por que não consigo...", a IA **deve** chamar `guia_do_sistema` antes de responder, nunca inventar caminhos ou botões.

---

## 5. Ferramentas de leitura por perfil

Todas devolvem JSON montado campo a campo, com limites rígidos, sem UUIDs do banco (R-A6) e com `protegerTexto` aplicado em todo texto livre (R-A3, R-A4, R-A8).

### 5.1 Todos os 5 perfis gerais (`PERFIS_GERAIS`)

| Ferramenta | Query / origem | Entrada | Saída resumida e limites |
|---|---|---|---|
| `guia_do_sistema` | `src/domain/ia-guia.ts` | `{ topico, busca }` | Entradas filtradas por `perfil` (máx. 8 por chamada). |
| `buscar_viagens` *(existente)* | `listarOrcamentos` | `{ busca, situacao }` | Total + até 20 viagens (camada estratégica só se `veCamadaEstrategica`). |
| `resumo_da_viagem` *(existente, enriquecida)* | `listarOrcamentos`, `obterPrecificacao`, `cabecalhoDaViagem`, `obterViagemVendida`/`obterVendaOperacional`, `tarefasDaViagem`, `roteiroDaViagem`, `caixaDaViagem` | `{ codigo }` | Mantém o contrato já existente em `main` (para Consultor/Operacional: `valorDeReferenciaAoCliente` e `venda: { aceiteEm, forma, conferidaPeloFinanceiro }`, sem custo, margem, parcelas, contas nem recebimentos) + acrescenta `roteiro: { status, idioma, dias }` (se houver) e `caixaExperiencia: { situacao, itens }` (se vendida e houver caixa; sem custos para quem não vê camada estratégica). |
| `minhas_tarefas` *(existente)* | `listarTarefas({ visao: "minhas", situacao: "abertas" })` | `{}` | Mantida para compatibilidade; passa a incluir o campo `ordem` (número da tarefa na viagem) em cada item. |
| `buscar_tarefas` *(nova)* | `listarTarefas` / `tarefasDaViagem` | `{ visao ("minhas" \| "sem_responsavel" \| "todas"), situacao ("abertas" \| "vencidas" \| "concluidas"), viagem ("" ou código), responsavel ("" ou nome) }` | Total + até 30 tarefas: `{ viagem, ordem, destino, categoria, dia, item, fazer, prazo, prazoEm, situacao, responsavel, customerCare, observacao }`. |
| `dailies_da_semana` *(existente)* | `listarDailies` | `{}` | Mantida sem quebra (hoje até +3 dias, até 40). |
| `consultar_roteiro_e_dailies` *(nova)* | `viagemPorCodigo`, `roteiroDaViagem`, `dailiesDaViagem` | `{ viagem (código) }` | Status/idioma/fuso/abertura (até 1.000 chars) + resumo dos dias do roteiro (`data, cidade, titulo, atividades`; até 30 dias) + lista dos dailies da viagem (`data, dia, cidade, trocaDeHotel, programadoParaEnviarEm, enviadoEm, enviadoPor, situacao, plantao, texto` até 1.500 chars cada, protegido). |
| `buscar_clientes` *(nova)* | `listarClientes` | `{ busca, aviso ("" \| "documentos" \| "aniversario" \| "pre_cadastro") }` | Total + até 20 clientes: `{ codigo, grupo, tipo, titular, acompanhantes, email, preCadastro, alertas }` (**sem telefone/CPF/passaporte**). |
| `ficha_do_cliente` *(nova)* | `listarClientes` (por código) + `obterCliente` | `{ codigo (ECL-XXXX) }` | `{ codigo, grupo, tipo, email, preCadastro, clienteDesde, preferencias: { quarto, alimentacao, assento }, observacoes, alertas, pessoas: [{ nome, titular, parentesco, temCpf, temPassaporte, validadePassaporte }], foraDaViagem }` (**zero PII**). |
| `buscar_fornecedores` *(nova)* | `listarFornecedores` + detalhes (sem telefone) | `{ busca, tipo ("" ou TipoServico) }` | Total + até 20 fornecedores: `{ nome, tipos, cidade, modalidade, comissaoPct, tarifaFixa, descontoAVista, contatoNome, contatoEmail, plantao, observacoes }`. Nota: `comissaoPct` e `tarifaFixa` já são visíveis na tela `/fornecedores` para todos os perfis gerais. |
| `listar_avisos` *(nova)* | `avisosDaCentral` | `{ setor ("" \| "Gestão" \| "Financeiro" \| "Comercial" \| "Operacional" \| "Geral" \| "todos") }` | Até 30 avisos automáticos abertos (`setor, tipo, titulo, detalhe, passo, dispensavel`) + até 20 comunicados abertos (`setor, texto, passo, por, criadoEm`), sempre filtrados pelo perfil (`setor` fora do perfil é ignorado pela própria `avisosDaCentral`). |
| `listar_propostas` *(nova)* | `listarPropostas` | `{}` | Total + até 25 propostas de `/propostas` (`codigo, cliente, destino, inicio, fim, passageiros, consultor, estado, versao, notaCliente`; `forma`, `valorAoCliente` e `conferidaPeloFinanceiro` enviados apenas quando `veCamadaEstrategica(perfil)` e omitidos para Consultor e Operacional). |

### 5.2 Perfis financeiros (`PERFIS_FINANCEIRO`: `diretor`, `fin_operacional`, `fin_estrategico`) — Somente leitura

| Ferramenta | Query / origem | Entrada | Saída resumida e limites |
|---|---|---|---|
| `consultar_lancamentos` | `listarLancamentos` | `{ lado ("" \| "receber" \| "pagar"), situacao ("" \| "vencida" \| "vence_hoje" \| "a_vencer" \| "baixada" \| "cancelada"), de ("" ou AAAA-MM-DD), ate ("" ou AAAA-MM-DD), busca }` | Totais por lado (`vencidos, venceHoje, aVencer, baixados`) + `totalLinhas` + até 20 linhas (`origem, lado, vencimento, situacao, valorPrevisto, valorBaixado, pessoa, descricao, categoria, contaBancaria, viagemCodigo, faturaNumero, forma, vendaACompletar`). |
| `consultar_caixa` | `obterFluxoDeCaixa`, `pendentesParaAviso` | `{}` | `{ hoje, saldoAtual, contas: [{ nome, saldoAtual }], reserva: { meta, mesesCobertos, atingidaEm }, semanas (8), meses (até 12), conciliacaoPendente: { qtd, valor, contas } }`. |
| `consultar_faturas_e_notas` | `vendasParaFaturar`, `listarFaturas`, `listarNotasFiscais` | `{ visao ("a_faturar" \| "faturas" \| "notas_fiscais"), busca, situacao ("" \| "emitidas" \| "canceladas" \| "todas") }` | Até 25 registros conforme a visão: pendentes de faturar (`viagem, cliente, valorPendente, aCompletar`), faturas (`numero, viagem, nomeFatura, emitidaEm, total, recebido, cancelada, canceladaEm, motivoCancelamento, complementarDe`; com `situacao: ""`, usa `"todas"` quando há `busca` e `"emitidas"` sem busca) ou notas fiscais (`numero, viagem, destinatario, emitidaEm, valor, situacao`). Sem CPF/CNPJ. |
| `consultar_reembolsos_e_negociacoes` | `listarReembolsos`, `negociacoesAConferir` | `{ visao ("reembolsos_abertos" \| "reembolsos_concluidos" \| "negociacoes_a_conferir") }` | Resumo + até 20 casos de reembolso (`viagem, cliente, servico, fornecedor, situacao, valorCliente, valorFornecedor`) ou até 20 negociações aguardando conferência (`viagem, cliente, versaoAnterior, versaoNova, motivo, diferenca`). |
| `consultar_estoque_e_cartoes` | `listarEstoque`, `caixasProximas`, `listarCartoes` | `{ visao ("estoque" \| "caixas_proximas" \| "cartoes") }` | Estoque (`valorTotal, abaixoDoMinimo`, até 30 produtos com saldo/mínimo/custo médio), caixas próximas de montar (até 20 viagens) ou cartões corporativos (nome, fechamento, vencimento, faturas em aberto/fechadas). |

### 5.3 Gestão (`diretor`, `fin_estrategico`) — Somente leitura

| Ferramenta | Query / origem | Entrada | Saída resumida e limites |
|---|---|---|---|
| `visao_geral_gestao` | `obterVisaoGeral`, `relatorioDre` | `{ periodo ("mes" \| "trimestre" \| "ano" \| "tudo"), incluirDre (bool) }` | Indicadores do painel (`vendido, viagensVendidas, variacaoVendidoPct, margemRealPct, margemPlanejadaPct, recebido, pago, resultadoCaixa, reserva, perdas (até 6), avisos (até 8)`) e, se `incluirDre`, resumo da DRE por grupo/resultado líquido. |

### 5.4 Diretor exclusivo (`diretor`) — Somente leitura

| Ferramenta | Query / origem | Entrada | Saída resumida e limites |
|---|---|---|---|
| `pedidos_de_aprovacao` | `listarPedidosAprovacao` | `{}` | `{ aguardando (até 20), decididosRecentes (até 10) }` com código da viagem, cliente, destino, consultor, preço de referência, margem líquida %, margem mínima %, tipo de pedido e observação. |

### 5.5 Google Drive (todos os 5 perfis gerais, somente quando `configDrive() !== null`)

Mantidas exatamente como existem hoje: `drive_listar`, `drive_buscar`, `drive_ler_arquivo` (leitura) e `drive_enviar_arquivo`, `drive_criar_pasta`, `drive_renomear`, `drive_mover` (ação).

**Limites da conversa:**
- `MAX_VOLTAS` permanece `8` (suficiente para consultar 2–3 fontes e propor até 3 ações) e `PRAZO_CHAT_MS` permanece `180_000` (3 min).
- `MAX_PROPOSTAS_POR_PERGUNTA` permanece `3`.

---

## 6. Ações no sistema: propor, confirmar, executar

### 6.1 Fluxo (mesmo modelo de segurança do Drive)

1. A pessoa pede uma ação no chat (ex.: *"cria uma tarefa na ECL-0021-01 para o João confirmar o transfer até 20/12"*).
2. O modelo chama a ferramenta `sistema_*`. O servidor **não altera nada no domínio**: valida o schema Zod `.strict()`, resolve referências naturais (código de viagem/cliente, ordem da tarefa, data do daily, nome do responsável, comunicado único), confere pré-condições de negócio (ex.: viagem vendida para tarefa/daily; viagem `em_edicao`/`devolvido` para adicionar serviço; tarefa aberta para concluir/atribuir), aplica `protegerTexto` em textos livres e grava uma linha `pendente` em `chat_acoes` (validade: 15 minutos).
3. O `tool_result` devolvido ao modelo é sempre a frase fixa `MSG_PROPOSTA_REGISTRADA`: *"Proposta registrada. Nada foi executado: a pessoa precisa confirmar na tela."*
4. O servidor devolve em `conversar` a lista `propostas: [{ id, titulo, linhas, expiraEm }]` montada exclusivamente pelo servidor.
5. A pessoa revisa o cartão na tela e clica em **"Confirmar e executar"** (`confirmarAcaoChat(id)`) ou **"Cancelar"** (`cancelarAcaoChat(id)`).
6. Na confirmação, o servidor executa a escrita de forma atômica (§8) e devolve `{ ok: true, texto, link }` (com link interno para a tela do sistema, ex.: `/viagens/<id>/tarefas`) ou erro amigável em `ouro`.

### 6.2 Catálogo das 11 ações do sistema (todos os 5 perfis gerais)

#### Operação (7 ações)

| Ferramenta | Entrada (Zod `.strict()`) | O que executa na confirmação | Linhas do cartão | Link retornado |
|---|---|---|---|---|
| `sistema_criar_tarefa` | `viagem` (código), `categoria` (`CATEGORIAS_TAREFA`), `item` (1–200), `fazer` (0–1000), `prazoData` (`""` ou `AAAA-MM-DD`), `prazoDiasAntes` (`null` ou 0–365; exclusivo com `prazoData`), `dia` (`""` ou `AAAA-MM-DD`), `responsavel` (`""`, `"customer_care"` ou nome de usuário ativo), `observacao` (0–1000) | Cria tarefa manual em viagem vendida (mesma regra de `criarTarefa`: `ordem = max + 1`, `origem = "manual"`, auditoria em `tarefas`). | Viagem, Categoria, Item, O que fazer, Prazo, Responsável, Observação (só preenchidos) | `/viagens/<id>/tarefas` |
| `sistema_concluir_tarefa` | `viagem` (código), `ordem` (int ≥ 1) | Marca a tarefa aberta como concluída pelo usuário logado (`concluidaEm = now()`, `concluidaPor = usuario.id`), recusando se já foi concluída por alguém. | Viagem, Tarefa (`#<ordem> · <item>`), Responsável atual, Prazo | `/viagens/<id>/tarefas` |
| `sistema_atribuir_tarefa` | `viagem` (código), `ordem` (int ≥ 1), `responsavel` (`""` manter/remover conforme `alterarResponsavel`, `"customer_care"` ou nome), `prazoData` (`""` ou `AAAA-MM-DD`, opcional), `prazoDiasAntes` (`null` ou 0–365, opcional) | Atualiza responsável e/ou prazo de uma tarefa aberta, conferindo `atualizadoEm` (concorrência) ou que a tarefa segue aberta e não excluída; audita antes/depois em `tarefas`. | Viagem, Tarefa, Novo responsável (se mudou), Novo prazo (se mudou) | `/viagens/<id>/tarefas` |
| `sistema_gerar_daily` | `viagem` (código), `data` (`AAAA-MM-DD`) | Chama `gerarDailyNaTransacao` com o encerramento de `regrasVigentes()`. Recusa se viagem não vendida, sem roteiro, data fora do roteiro ou daily já enviado. | Viagem, Data (`dd/mm/aaaa`), Cidade, Situação atual | `/viagens/<id>/dailies` |
| `sistema_marcar_daily` | `viagem` (código), `data` (`AAAA-MM-DD`), `estado` (`"revisado" \| "enviado"`) | Guarda `estadoEsperado` e `atualizadoEmEsperado` exibidos no cartão e os revalida sob trava em `mudarEstadoDailyNa` antes de avançar o estado (recusa se `pendente`, já no estado/enviado ou alterado/regerado desde a proposta). | Viagem, Data (`dd/mm/aaaa`), De, Para (`Pronto para enviar` / `Enviado`) | `/viagens/<id>/dailies` |
| `sistema_criar_comunicado` | `setor` (`SETORES`), `texto` (5–500), `passo` (0–200) | Insere em `avisos_comunicados` (`criadoPor = usuario.id`), audita em `avisos_comunicados` e limpa cache do contador de avisos. | Setor, Comunicado, Próximo passo (se houver) | `/avisos` |
| `sistema_resolver_comunicado` | `setor` (`SETORES`), `trecho` (3–120) | Resolve o comunicado aberto único encontrado na proposta (reconferindo que segue aberto e que o usuário recebe o setor ou criou), audita e limpa cache do contador. | Setor, Comunicado, Criado por | `/avisos` |

#### Comercial e cadastros (4 ações)

| Ferramenta | Entrada (Zod `.strict()`) | O que executa na confirmação | Linhas do cartão | Link retornado |
|---|---|---|---|---|
| `sistema_criar_viagem` | `cliente` (código `ECL-XXXX`), `destino` (1–200), `inicio` (`AAAA-MM-DD`), `fim` (`AAAA-MM-DD`), `passageiros` (`["todos"]` ou lista de nomes exatos das pessoas ativas do cliente), `internacional` (bool), `observacoes` (0–4000) | Chama `criarViagemNa(tx, usuario.id, clienteId, campos, passageiroIds)` (gera próximo `seq`, vincula passageiros, audita em `viagens`). | Cliente, Destino, Período (`dd/mm/aaaa` a `dd/mm/aaaa`), Passageiros, Internacional, Observações (se houver) | `/viagens/<id>` |
| `sistema_adicionar_servico` | `viagem` (código), `tipo` (`TIPOS_ITEM_ENTRADA`), `servico` (1–200), `cidade` (0–120), `checkin` (`""` ou `AAAA-MM-DD`), `checkout` (`""` ou `AAAA-MM-DD`), `diarias` (`null` ou int 1–365) — *`itens_viagem` não possui coluna `observacoes`* | Sob `travarViagem`, confere viagem editável (`em_edicao` ou `devolvido`) tanto na proposta quanto na confirmação, insere em `itens_viagem`, audita, chama `sincronizarTaxaRoteiro` e `marcarAlterada`. | Viagem, Tipo, Serviço, Cidade, Datas/Diárias (se houver) | `/viagens/<id>` |
| `sistema_registrar_negociacao` | `viagem` (código), `motivo` (10–1000) | Grava `modoEsperado` (`pre_venda` ou `pos_venda`) exibido no cartão e o revalida sob `travarViagem`: se `aprovado` + `pre_venda`, volta a `em_edicao` com `notaCliente = motivo` (mantendo `versaoAprovadaId`); se `vendida` + `pos_venda`, chama `abrirNegociacaoNa`; se o estado mudou entre proposta e confirmação, recusa sem mutar. | Viagem, Situação atual, Ação (`Voltar orçamento para edição` ou `Abrir negociação pós-venda (V2)`), Motivo do cliente | `/viagens/<id>` |
| `sistema_criar_fornecedor` | `nome` (1–200), `tipos` (array não vazio de `TIPOS_SERVICO`), `cidade` (0–120), `modalidade` (`"net" \| "comissionado"`), `comissaoPct` (string opcional, ex.: `"10"`), `tarifaFixa` (string opcional, ex.: `"150,00"`), `contatoNome` (0–200), `contatoEmail` (0–254), `observacoes` (0–2000) | Valida com `FornecedorSchema` (com `contatoTelefone: undefined`), serializa pelo nome normalizado via lock consultivo transacional, revalida unicidade do nome ativo na confirmação, insere em `fornecedores` e audita. | Fornecedor, Tipos, Cidade, Modalidade, Comissão/Tarifa (se houver), Contato (se houver) | `/fornecedores/<id>` |

### 6.3 Regras de resolução e proteção nas ações do sistema

- **Responsável de tarefa por nome:** compara sem acento/caixa contra `usuarios` ativos (`perfil <> 'roteiros'`). 0 resultados → erro de ferramenta listando os usuários ativos (apenas nomes); > 1 resultado ambíguo → erro pedindo nome mais específico.
- **Passageiros em `sistema_criar_viagem`:** `["todos"]` seleciona todas as pessoas ativas do cliente; caso contrário, casa cada nome sem acento/caixa contra as pessoas ativas do cliente (erro claro se algum nome não existir ou for ambíguo).
- **Resolução de tarefa por `(viagem, ordem)`:** consulta tarefas ativas (`excluido_em IS NULL`) da viagem com aquela `ordem`; se não existir, já estiver concluída ou houver mais de uma linha ativa com mesma ordem, retorna erro claro ao modelo.
- **Resolução de comunicado por `(setor, trecho)`:** busca comunicados abertos visíveis ao usuário naquele `setor` cujo texto contenha `trecho` (sem acento/caixa). Exige correspondência única; se houver mais de um, devolve os textos resumidos para desambiguar.
- **Concorrência / mudança de estado entre proposta e confirmação:** `confirmarAcaoChat` sempre revalida na transação (viagem não excluída, status compatível, tarefa ainda aberta, daily não enviado, comunicado ainda aberto, responsável ainda ativo). Se algo mudou, não aplica nada, fecha `chat_acoes` como `falhou` (`classe: "alcance"`) com a mensagem clara (ex.: *"Tarefa já concluída por Ana em 15/12/2026"*) e audita `chat_acoes`.
- **Proteção de texto livre e auditoria:** textos livres nas propostas passam por `protegerTexto` (exceto campos estruturados como datas/códigos/enums) e são revalidados pelos schemas de domínio após a máscara (garantindo os limites mínimos/máximos do banco mesmo quando marcadores alteram o comprimento do texto). Na auditoria de `chat_acoes`, gravam-se apenas os metadados seguros (`nomesDoAlvo` + `resultado`); os dados da entidade de domínio seguem a auditoria padrão da própria tabela de domínio (como já ocorre nas telas do sistema).

---

## 7. Dados e migração

Migrações `drizzle/0077_chat_acoes_sistema.sql` (apenas os dois CHECKs de `chat_acoes`, mantendo todos os tipos históricos do Trello para compatibilidade com linhas antigas) e `drizzle/0078_tarefas_ordem_unica.sql` (deduplicação + índice único de `tarefas`):

- `0077_chat_acoes_sistema.sql`:
  - Atualiza `chat_acoes_tipo` para incluir os 11 novos tipos `sistema_*` junto aos 4 `drive_*` e aos 6 `trello_*` legados:
    - `sistema_criar_tarefa`, `sistema_concluir_tarefa`, `sistema_atribuir_tarefa`, `sistema_gerar_daily`, `sistema_marcar_daily`, `sistema_criar_comunicado`, `sistema_resolver_comunicado`, `sistema_criar_viagem`, `sistema_adicionar_servico`, `sistema_registrar_negociacao`, `sistema_criar_fornecedor`.
  - Atualiza `chat_acoes_viagem_coerente`:
    - `viagem_id IS NULL` permitido (e exigido) para tipos sem viagem pré-existente: `trello_criar_cartao`, `sistema_criar_comunicado`, `sistema_resolver_comunicado`, `sistema_criar_viagem`, `sistema_criar_fornecedor`.
    - `viagem_id IS NOT NULL` exigido para todos os demais (os 4 `drive_*`, os 5 `trello_*` de cartão e os 7 `sistema_*` de viagem: tarefas, dailies, serviço, negociação).
- `0078_tarefas_ordem_unica.sql`:
  - Normaliza eventuais ordens duplicadas em `tarefas` ativas e cria índice único parcial `tarefas_viagem_ordem_ativa_unica` em `(viagem_id, ordem) WHERE excluido_em IS NULL` (somado à serialização por lock consultivo transacional na criação de tarefas).
- `src/server/db/schema/chat.ts` espelha exatamente os mesmos dois CHECKs.
- Nenhuma tabela nova é criada; RLS de `chat_acoes` e `chat_anexos` permanece inalterado (só service role).

---

## 8. Execução (`confirmarAcaoChat`)

`confirmarAcaoChat(id)` em `src/server/actions/chat-acoes.ts` divide a execução em dois caminhos limpos conforme a origem da ação:

1. **Ações do Google Drive (`drive_*`) — mantido idêntico:**
   - Transação 1: `pendente` → `executando` com `tomado_em = now()`.
   - Fora da transação: revalida Drive/alcance e faz a chamada HTTP externa.
   - Transação 2: fecha como `feita` ou `falhou` (fencing por `tomado_em`) + `registrarAuditoria` de `chat_acoes`.
2. **Ações do sistema (`sistema_*`) — execução atômica em transação única:**
   - Pré-leitura fora da transação apenas quando necessário sem trava (ex.: `regrasVigentes()` para `sistema_gerar_daily` e `sistema_adicionar_servico`, pois `regrasVigentes` pode abrir transação própria para garantir versão inicial).
   - Dentro de **uma única `db.transaction(tx)`**:
     1. Tenta travar e tomar a linha de `chat_acoes`: `SELECT ... FROM chat_acoes WHERE id = $1 AND usuario_id = $2 FOR UPDATE`. Se não existir → `NAO_ENCONTRADA`; se não for `pendente` ou `expira_em <= now()` → marca `expirada` (se vencida) e retorna o motivo exato.
     2. Confere novamente que o perfil do usuário tem permissão para o tipo (defesa em profundidade).
     3. Chama o núcleo transacional `executarAcaoSistemaNa(tx, usuario, acao, extras)` (que usa `travarViagem` quando toca viagem/serviço/negociação, trava tarefa/daily/comunicado `for update`, grava e audita a tabela de domínio).
     4. Se o núcleo retornar sucesso `{ link, caminhosRevalidar, alvoAtualizado }`: atualiza `chat_acoes` para `situacao = 'feita'`, `decidido_em = now()`, `resultado = { link }` e registra auditoria de `chat_acoes` **na mesma transação**.
     5. Se o núcleo retornar falha de negócio `{ erro }`: nenhuma tabela de domínio foi escrita (ou usamos savepoint se necessário; como toda validação precede o `insert`/`update`, basta retornar antes de gravar); atualiza `chat_acoes` para `situacao = 'falhou'`, `decidido_em = now()`, `resultado = { classe: "alcance", status: null }` e audita `chat_acoes` na mesma transação.
   - Depois que a transação commitar: chama `revalidatePath` para todas as rotas afetadas (e limpa cache do contador de avisos quando mexer em comunicados).

Vantagem: ações locais **nunca** ficam presas em `executando` ("resultado desconhecido") e nunca há risco de o domínio gravar sem marcar a ação como `feita` (ou vice-versa).

### Reaproveitamento dos núcleos transacionais (sem duplicar regras)

Para não duplicar código nem quebrar a regra de que Server Actions começam com `comPerfil`, extraímos/reaproveitamos funções `server-only` puramente transacionais (`...Na(tx, ...)`):
- **Já existem e serão reutilizadas diretamente:** `criarViagemNa` (`src/server/viagens/criar.ts`), `gerarDailyNaTransacao` (`src/server/operacao/dailies.ts`), `abrirNegociacaoNa` (`src/server/vendas/negociacao.ts`), `travarViagem` (`src/server/trava-viagem.ts`).
- **Pequenas extrações para `server-only` (chamadas tanto pelas Server Actions existentes quanto por `executarAcaoSistemaNa`):**
  - `src/server/operacao/tarefas-nucleo.ts`: `criarTarefaNa`, `concluirTarefaNa`, `atribuirTarefaNa`.
  - `src/server/operacao/dailies.ts`: acrescentar `mudarEstadoDailyNa` (usada por `marcarRevisado` / `marcarEnviado` / chat).
  - `src/server/avisos/comunicados.ts`: `criarComunicadoNa`, `resolverComunicadoNa` + export de `invalidarCacheAvisos` (ou manter o cache num módulo `server-only` importado por `actions/avisos.ts` e `actions/chat-acoes.ts`).
  - `src/server/viagens/itens-nucleo.ts`: `criarItemViagemNa` (trava viagem editável, insere item, audita, sincroniza taxa de roteiro, marca alterada).
  - `src/server/vendas/negociacao.ts`: acrescentar `registrarNegociacaoNa` (cobre tanto `aprovado` → `em_edicao` quanto `vendida` → `abrirNegociacaoNa`).
  - `src/server/fornecedores/nucleo.ts`: `criarFornecedorNa`.

---

## 9. Tela e textos do chat

Em `src/domain/chat.ts`, `src/domain/chat-acoes.ts` e `src/components/chat-ia.tsx`:
- **Saudação inicial (`saudacaoDoChat`):**
  - Sem Drive: *"Posso tirar dúvidas sobre como usar o sistema, consultar informações do seu nível de acesso e propor ações de operação e comercial. Nada é alterado sem a sua confirmação."*
  - Com Drive: *"Posso tirar dúvidas sobre como usar o sistema, consultar dados e arquivos do Drive no seu nível de acesso e propor ações. Nada é alterado sem a sua confirmação."*
- **Rodapé (`rodapeDoChat`):**
  - *"Segue o seu nível de acesso. Nenhuma ação é executada sem a sua confirmação. A conversa some ao recarregar a página."*
- **Placeholder:** sempre *"Pergunte, tire uma dúvida ou peça uma ação"* (pois agora o chat sempre tem ações disponíveis mesmo sem Drive).
- **Links no cartão de confirmação (`CartaoProposta`):**
  - Se `link` for rota interna válida (`linkInternoSeguro(link)`: começa com `/`, não começa com `//`, sem protocolo, sem caracteres de controle, dentro dos prefixos conhecidos `/viagens/`, `/fornecedores`, `/avisos`, `/tarefas`, `/dailies`, `/clientes`), renderiza `<Link href={link}>Abrir no sistema</Link>` (e opcionalmente fecha o painel lateral ao clicar, para a pessoa ver a tela aberta).
  - Se `link` for `https://` de `drive.google.com` ou `docs.google.com`, continua renderizando `<a target="_blank" rel="noopener noreferrer">Abrir no Drive</a>`.
- **System prompt (`sistema` em `src/server/actions/chat.ts`):**
  - Atualiza o escopo dinamicamente conforme o perfil do usuário (lista só as áreas que o perfil enxerga).
  - Instrui explicitamente:
    - Para perguntas de "como fazer / onde fica / regras do sistema", consultar `guia_do_sistema`.
    - Para alterações no sistema: apenas as ferramentas `sistema_*` podem propor ações; financeiro, aprovações, cadastro de cliente novo (por conter telefone/documentos) e exclusões continuam sendo feitos nas telas do sistema (orientar o caminho usando o guia).
    - Chamar uma ferramenta `sistema_*` ou `drive_*` só registra proposta pendente; nunca dizer que já foi executado.
    - Manter texto simples (sem Markdown, sem tabelas, sem emoji), datas em `dd/mm/aaaa`, curto e direto.

---

## 10. Abordagens consideradas

**1. Como referenciar tarefas e comunicados sem expor UUIDs do banco ao modelo (R-A6)**
- **Escolhida: identificadores naturais (`(viagem, ordem)` para tarefa; `(setor, trecho)` para comunicado; código `ECL-XXXX` / `ECL-XXXX-XX` para cliente/viagem; `(viagem, data)` para daily; `nome` para usuário/fornecedor).**
  - Prós: 100% compatível com chat stateless (R-C5), zero UUID vazado ao provedor de IA, legível nas mensagens e imune a reordenação.
  - Contras: se houver dois comunicados quase idênticos no mesmo setor, o modelo precisa mandar um trecho mais específico (tratado com mensagem de desambiguação).
- Alternativa descartada: tokens opacos efêmeros por turno (quebram entre Turno 1 "liste" e Turno 2 "conclua", porque não há sessão de chat no banco) ou enviar UUIDs ao modelo (viola o anti-objetivo de não vazar ids internos).

**2. Por que não incluir `sistema_criar_cliente` nesta etapa**
- **Escolhida: orientar via `guia_do_sistema` para `/clientes/novo` ou `/viagens/novo`.**
  - Motivo técnico real: `clienteSchema` exige `telefone` obrigatório, e `conversar` mascara todo telefone (`[TELEFONE]`), CPF (`[CPF]`), passaporte (`[PASSAPORTE]`) e nascimento (`[NASCIMENTO]`) antes de enviar a mensagem ao modelo. Sem quebrar a privacidade ou quebrar o contrato de `confirmarAcaoChat(id)` (que não aceita payload editável do navegador), o modelo não tem o telefone real para propor o cadastro.
  - Alternativa futura (se o Mateus pedir depois): um cartão de confirmação com campo local de telefone preenchido no navegador e enviado direto ao servidor sem passar pelo modelo.

**3. Execução das ações locais: transação única vs chamar Server Actions existentes**
- **Escolhida: núcleos `...Na(tx, ...)` dentro da mesma `db.transaction` de `confirmarAcaoChat`.**
  - Prós: atomicidade real (impossível executar a ação no domínio e falhar ao marcar `chat_acoes = feita`, ou deixar `executando` preso); evita re-validar `supabase.auth.getUser()` duas vezes; reaproveita 100% da lógica sem duplicar regras.
  - Contras: exige extrair 5 pequenos módulos `server-only` (`tarefas-nucleo`, `comunicados`, `itens-nucleo`, `fornecedores/nucleo`, mais `mudarEstadoDailyNa` e `registrarNegociacaoNa`).

**4. Organização das ferramentas de leitura**
- **Escolhida: agrupar leituras correlatas do financeiro/operação em ferramentas coesas (~22–29 ferramentas por perfil sem Drive), mantendo as 4 ferramentas legadas sem quebra.**
  - Prós: melhora precisão da escolha de ferramenta pelo modelo, reduz tokens de schema por turno e mantém testes existentes verdes.

---

## 11. Testes e verificação

- **Domínio (`tests/domain/`):**
  - `ia-guia.test.ts`: filtro por perfil (Consultor/Operacional nunca recebem entradas de Financeiro/Gestão/Aprovações; Diretor recebe tudo; busca sem acento).
  - `chat-acoes.test.ts`: schemas `.strict()` de todas as 11 novas ações, validação de `prazoData` vs `prazoDiasAntes`, `tituloDaAcao`, `linhasDaAcao`, `resumoDaAcao`, `ehAcaoSistema` vs `ehAcaoDrive`, `linkInternoSeguro` (bloqueia `//evil.com`, `javascript:`, `http://`, caminhos fora da whitelist).
  - `chat.test.ts`: novas saudações e rodapés (com e sem Drive).
- **Integração (`tests/integracao/`):**
  - `chat-schema.test.ts`: migração `0077`, todos os 11 novos tipos aceitos, `chat_acoes_viagem_coerente` recusando `viagem_id` nulo em ação de viagem e recusando `viagem_id` preenchido em ação sem viagem.
  - `chat-leitura-ampliada.test.ts`:
    - Matriz de perfis (R-A5): verificar que `ferramentasDoChat(perfil)` **não inclui** ferramentas financeiras/gestão/aprovações para `consultor` e `operacional`, **não inclui** gestão/aprovações para `fin_operacional`, **não inclui** aprovações para `fin_estrategico`, e inclui tudo para `diretor`.
    - Defesa em profundidade: tentativa direta via `executarFerramenta` de ferramenta restrita com perfil não autorizado → erro `"Sem permissão para esta consulta."`.
    - Privacidade (R-A6, R-A8): nenhuma saída contém UUID de tabela (`/[0-9a-f]{8}-.../`), CPF, passaporte, nascimento ou telefone cru; textos livres mascarados.
    - Cobertura de todas as novas ferramentas de leitura + `guia_do_sistema`.
  - `chat-acoes-sistema.test.ts`:
    - Ciclo completo `conversar` (proposta) → `confirmarAcaoChat` → efeito real no banco + `chat_acoes.situacao = 'feita'` + auditoria na tabela de domínio e em `chat_acoes` + `link` interno correto, para **todas as 11 ações**.
    - Cancelamento, expiração, confirmação por outro usuário, confirmação concorrente (duas chamadas simultâneas → só uma executa), mudança de estado entre proposta e confirmação (tarefa já concluída, viagem mudou de status, comunicado já resolvido → `falhou` sem mutação).
    - Prompt injection: texto de observação/comunicado tentando mandar executar ação nunca executa sem confirmação.
  - Regressão: rodar `chat.test.ts`, `chat-leitura.test.ts`, `chat-propostas.test.ts`, `chat-execucao.test.ts`, `tarefas.test.ts`, `dailies.test.ts`, `avisos.test.ts`, `viagens.test.ts`, `vendas.test.ts`, `fornecedores.test.ts` e `rls.test.ts`.
- **Tela (build local com chave falsa de IA):**
  - Verificar painel do chat em 1440px e 390px: nova saudação/placeholder, cartão de proposta de ação do sistema, estados pendente/executando/feito (com link "Abrir no sistema")/cancelado/erro/expirado.

---

## 12. Para o Mateus conferir (decisões assumidas)

1. **Cadastro de cliente novo continua na tela (`/clientes/novo` ou `/viagens/novo`):** como o telefone é obrigatório no cliente e a privacidade do chat mascara telefones/CPFs/passaportes antes de chegar à IA, a IA orienta o passo a passo e o caminho em vez de propor criação de cliente. (Para clientes já cadastrados, a IA cria novas viagens normalmente via `sistema_criar_viagem`.)
2. **Nenhuma exclusão pelo chat:** nem tarefas, nem itens, nem fornecedores são excluídos pelo chat — só criação e avanços de estado seguros.
3. **Fornecedor pelo chat sem telefone:** `sistema_criar_fornecedor` cria o fornecedor com nome, tipos, cidade, modalidade, comissão/tarifa, contato nome/e-mail e observações (sem telefone, pela mesma regra de privacidade).
4. **Identificadores humanos em vez de UUIDs:** tarefas são referenciadas por `(viagem, ordem)` e comunicados por `(setor, trecho)`, mantendo a regra de nunca enviar ids internos do banco ao modelo.
5. **Reaproveitamento das regras atuais:** as 11 ações do sistema respeitam exatamente as mesmas validações, travas e auditoria das telas (inclusive `travarViagem`, taxa automática de roteiro e abertura de negociação V2).

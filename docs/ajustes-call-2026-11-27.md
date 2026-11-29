# Ajustes da call de alinhamento com o Augusto (27/11/2026)

**Fonte:** anotações automáticas do Gemini da reunião "Alinhamento Projeto Eclak". Participaram Mateus Nogueira e Augusto Kraemer.

**Referência no código:** levantamento feito em 29/11/2026 na branch `claude/fatia-3b-venda` do `eclak-sistema` e na branch `claude/tender-feynman-ffq4fo` do `eclak-mockup`.

**Para quem é:** a sessão que continua o desenvolvimento a partir da fatia 4. Leia junto com `docs/HANDOFF.md`.

---

## Resumo

São 12 ajustes, agrupados por esforço:

- **A. Só tela (itens 1 a 5):** comercial abrindo em Viagens, filtro de tarefas por viagem, cotação por comissão e desconto, simulador com três números e comparação só entre fornecedores cadastrados.
- **B. Tela e backend (itens 6 a 8):** tirar o financeiro do consultor, criar a viagem antes do cliente e registrar a negociação depois do envio.
- **C. Escopo novo (itens 9 a 12):** solicitação de compra e emissão com aprovação do financeiro, Dailies e estoque, central de faturas e notas, e white label. O white label fica fora até haver decisão.

**Ordem sugerida:**
1. Uma **fatia de ajustes**, com os grupos A e B, antes de seguir a fatia 4.
2. Na **fatia 4**: central de faturas (11) e solicitação de compra (9). O item 9 depende do Mateus rever o vídeo da reunião anterior.
3. **Depois:** Dailies e estoque (10), quando os formatos do Augusto chegarem.

**Antes de começar, confirmar com o Mateus os pontos da seção "Perguntas em aberto".** Os dois que mais mudam o trabalho:
- A data de entrega anotada, "5 de setembro", já passou. Provavelmente é erro de transcrição.
- O consultor registra a venda hoje, e a venda tem parcelas e pagamento. Isso conflita com a regra nova de que ele não pode ver nada do financeiro.

---

## A. Só tela

### 1. Comercial abre em Viagens, não em Clientes

**O que o Augusto pediu:** a primeira página da aba comercial deve mostrar viagens, não clientes. A equipe já trabalha assim no Trello, onde o cartão é a viagem.

**Como está hoje:**
- A navegação lista `/clientes` antes de `/viagens` para todos os perfis (`src/domain/perfis.ts`, `ROTAS_POR_PERFIL`).
- `src/app/(app)/page.tsx` é a página inicial depois do login.
- `src/app/(app)/viagens/page.tsx` já lista as viagens com seus orçamentos.

**O que fazer:**
- Ordem do menu: **Viagens** primeiro, depois Clientes, para consultor, operacional e diretor. Os perfis financeiros podem manter a ordem atual. Confirmar se eles também querem Viagens primeiro.
- Página inicial do comercial: redirecionar ou exibir a lista de viagens.
- A lista de viagens deve se parecer com um quadro do Trello:
  - filtros por status (em edição, aguardando aprovação, aprovado, devolvido, vendida), consultor e período da viagem;
  - busca por código `ECL-NNNN-NN` e por nome do cliente.
  - Visual em colunas (kanban) é opcional. Uma lista agrupada por status já cumpre o pedido. Perguntar ao Mateus se quer o kanban.
- Botão principal da tela: **"Nova viagem"** (ver item 7).

**Backend:** nenhum. A query de viagens já existe (`src/server/queries/viagens.ts`). Talvez seja preciso acrescentar filtros à query.

**Pronto quando:**
- o consultor entra e cai na lista de viagens;
- "Nova viagem" fica a um clique;
- clientes continua acessível pelo menu.

---

### 2. Filtro de tarefas por viagem na área de operações

**O que o Augusto pediu:** na área de operações, escolher uma viagem e ver só as tarefas dela. O Mateus propôs filtrar pelo código da viagem e o Augusto aprovou.

**Como está hoje:**
- Não existe módulo de tarefas no `eclak-sistema`.
- Só existe no protótipo: `eclak-mockup/src/app/tarefas/page.tsx`. Lá as tarefas têm prazo ("Até 15 dias antes", "Até 30/04/2027"), descrição e detalhes operacionais, como voo e check-in.

**O que fazer:**
- **Quando o módulo de tarefas for construído**, o filtro por viagem precisa nascer junto:
  - seletor com busca por código `ECL-NNNN-NN` ou nome do cliente;
  - "todas as viagens" como padrão;
  - a escolha fica na URL (`?viagem=ECL-0147-01`), para poder compartilhar o link e não perder o filtro ao recarregar.
- **Agora:** aplicar o filtro também na tela do protótipo, para o Augusto validar.

**Backend:** quando houver tabela de tarefas, ela precisa de `viagem_id` indexado. Por enquanto não há backend.

**Pronto quando:** escolher uma viagem mostra só as tarefas dela, e o filtro continua aplicado ao recarregar a página.

---

### 3. Cotação: hotel, serviço, comissão e desconto à vista (sem margem)

**O que o Augusto pediu:** na cotação, a equipe preenche hotel, serviço, **comissão** e **desconto à vista**. O conceito de "margem" sai da tela do consultor. O Mateus confirmou que a margem será substituída pela comissão na interface.

**Como está hoje:**
- O domínio da fatia 3a já tem, por item de cotação:
  - comissão;
  - `descontoAVistaPct` (`src/domain/precificacao.ts`, linhas ~37, ~63-79 e ~134-138).
- Custo efetivo = custo líquido × (1 − desconto à vista).
- A margem existe em dois lugares:
  - como **parâmetro** (`margemAlvoPct` nas regras versionadas);
  - na fórmula do preço do pacote, P = ((1−imposto)·C + fixo)/((1−imposto) − taxa% − margem).
- Ela também aparece nas telas de aprovação e de margem real.

**O que fazer:**
- No formulário de item de cotação, mostrar apenas:
  - fornecedor, já cadastrado (ver item 5);
  - tipo (hotel, serviço etc.);
  - valor e moeda;
  - **comissão**;
  - **desconto à vista**.
- Nenhum campo de margem para o consultor ou o operacional.
- Os rótulos devem usar a linguagem da equipe: "Comissão" e "Desconto à vista".
- A margem alvo **continua** como parâmetro do diretor (`/admin/parametros`) e continua entrando na fórmula. Só deixa de ser editável e visível na cotação.

**Backend:** nenhum, se a fórmula continuar a mesma.
- **Atenção:** se o Augusto quiser dizer que o preço é formado *só* por custo, comissão e desconto, sem margem alvo, a fórmula oficial (planilha v7, Aprovações) muda.
- Não mudar a fórmula sem confirmação. Ver a pergunta P3.

**Pronto quando:**
- o consultor cota um hotel informando valor, comissão e desconto à vista;
- ele não vê nem edita margem;
- o preço calculado bate com a planilha v7.

---

### 4. Simulador com três números

**O que o Augusto pediu:** a tela do simulador deve mostrar o **preço do pacote**, a **margem líquida** e o **preço de apresentação ao cliente**.

**Como está hoje:**
- `precoDoPacote` e o cálculo de imposto, taxas e margem líquida já existem em `src/domain/precificacao.ts`, linhas ~164-193.
- O "preço de apresentação" é o valor que vai na proposta, por forma de pagamento: à vista, parcelado.
- A proposta já existe em `src/app/(app)/viagens/[id]/proposta/page.tsx`.

**O que fazer:**
- Mostrar três cartões em destaque no topo do simulador ou da viagem:
  1. **Preço do pacote** (P);
  2. **Margem líquida**, em R$ e %;
  3. **Preço de apresentação**: o que o cliente vê, com as opções de pagamento.
- O resto do detalhamento (imposto, taxas, rateio de fixo) fica recolhido, abrindo por clique.
- Cores:
  - azul #2E5C71 dominante;
  - laranja #F26531 só no número principal;
  - nada em vermelho para margem baixa. Usar o semáforo atual, que já não usa vermelho.

**Visibilidade:** a margem líquida é dado financeiro. Pelo item 6, o consultor não vê dados financeiros. Ver a pergunta P2: quem enxerga o cartão de margem líquida?
- **Sugestão:** o consultor vê só o preço do pacote e o preço de apresentação.
- Os três cartões aparecem para diretor e financeiros (`veCamadaEstrategica`).
- O operacional segue o que for decidido para o consultor, porque o Augusto disse que as duas visões são idênticas (item 6).

**Backend:** nenhum. Se a margem ficar oculta para o consultor, ela **não pode nem ser enviada** para o navegador dele: o cálculo é condicionado no servidor, não só escondido no CSS.

**Pronto quando:** os três números aparecem para quem pode ver; para quem não pode, a margem não chega nem à resposta do servidor.

---

### 5. Comparação de fornecedores só com fornecedores cadastrados

**O que o Augusto pediu:** a comparação de fornecedores na cotação exige que o fornecedor esteja cadastrado antes no sistema.

**Como está hoje:**
- O cadastro de fornecedores existe desde a fatia 1: `/fornecedores`, com `src/server/queries/fornecedores.ts` e `src/server/actions/fornecedores.ts`.
- A cotação já tem várias cotações por item e a escolha de uma (`salvarCotacao` e `escolherCotacao` em `src/server/actions/viagens.ts`).

**O que fazer:**
- O campo de fornecedor na cotação passa a ser seleção com busca entre os fornecedores ativos. Sem texto livre.
- Atalho "Cadastrar fornecedor": abre o cadastro e volta para a cotação com o fornecedor novo já selecionado.
- A tela de comparação põe lado a lado as cotações do mesmo item: fornecedor, valor, comissão, desconto à vista e custo efetivo.
  - A cotação de menor custo efetivo fica destacada em laranja.
  - Botão "Escolher" em cada cotação.

**Backend:** verificar se `cotacoes` já exige `fornecedor_id` (FK). Se aceitar nome livre, criar uma migração que torne o campo obrigatório para as cotações novas, sem quebrar as antigas do seed.

**Pronto quando:** não é possível salvar uma cotação sem fornecedor cadastrado, e a comparação mostra as cotações do item lado a lado.

---

## B. Tela e backend

### 6. Consultor sem nenhum acesso a dados financeiros

**O que o Augusto pediu:**
- Os consultores não podem ver dados financeiros nem de pagamentos.
- A aba e **qualquer acesso** a financeiro saem do perfil consultor.
- O Augusto também disse que as visões de consultor e operacional são idênticas.

**Como está hoje:**
- `ROTAS_POR_PERFIL.consultor` inclui `/vendas` (`src/domain/perfis.ts:24`).
- `/vendas` mostra a lista de vendas, com parcelas e situação de pagamento (`src/server/queries/vendas.ts`).
- O consultor **registra a venda**: `PERFIS_VENDA = ["consultor", "operacional", "diretor"]` em `src/server/actions/vendas.ts:50`. O registro inclui parcelas, meio de recebimento e comissão.
- As ações financeiras da viagem (baixas, contas a pagar, conciliação) já excluem o consultor: `PERFIS_FINANCEIRO` em `src/server/actions/financeiro-viagem.ts:64`.
- A camada estratégica (margem, imposto, rateio) já é calculada só para `veCamadaEstrategica`: diretor, fin_operacional e fin_estrategico.

**O que fazer:**
- **Navegação:** remover `/vendas` das rotas do consultor (e do operacional, se a pergunta P1 confirmar).
  - O `proxy.ts` e `podeAcessar` já bloqueiam a rota quando ela sai da lista.
  - Testar o acesso direto pela URL: deve redirecionar para `/sem-acesso`.
- **Na ficha da viagem** (`src/app/(app)/viagens/[id]/page.tsx`): nada de parcelas, recebimentos, contas a pagar, comissões pagas, situação de pagamento ou margem para o consultor.
  - Isso vale para tudo o que a página monta: tirar da tela não basta, o dado não pode nem ser buscado para esse perfil.
- **Queries:** cada query que devolve dado financeiro (vendas, parcelas, contas, comissões, margem) precisa checar o perfil com `exigirPerfil([...])` e a lista de perfis permitidos.
  - Hoje várias queries chamam `exigirPerfil()` sem lista, o que aceita qualquer perfil logado. Revisar `src/server/queries/vendas.ts` linhas ~95 e ~604, e `src/server/queries/viagens.ts`.
- **Ações:** depende da pergunta P1, sobre quem registra a venda.
  - Se o consultor continuar marcando "cliente aprovou / vendido", essa ação fica com ele, mas **sem** os campos financeiros. O financeiro completa parcelas e meio de recebimento depois.
  - Se a venda passar inteira para o financeiro, tirar `consultor` de `PERFIS_VENDA`.
- **Testes de integração:** para cada rota, query e ação financeira, um teste provando que o consultor recebe recusa. Seguir o padrão dos testes de permissão das fatias anteriores.
- **Atualizar a matriz de acesso** no `docs/HANDOFF.md` e na spec.

**Pronto quando:**
- logado como `consultor@eclak.local`:
  - não existe aba financeira;
  - a URL `/vendas` dá "sem acesso";
  - a ficha da viagem não mostra nem traz no HTML nenhum valor de pagamento ou de margem;
- os testes de recusa passam.

---

### 7. Viagem primeiro, cliente depois (só nome e telefone)

**O que o Augusto pediu, e está alinhado:**
- O cadastro começa pela **viagem**, não pelo cliente completo, porque os dados completos só chegam depois que a venda fecha.
- Para abrir uma viagem nova bastam o **nome** e o **telefone** do cliente.

**Como está hoje:**
- O cadastro de cliente exige, pelo `clienteSchema` em `src/domain/clientes-entrada.ts` (linha ~101):
  - `tipo`;
  - `filial`;
  - `titular` completo, com as validações de pessoa;
  - telefone e e-mail com regras próprias.
- `viagens.cliente_id` é obrigatório (`src/server/db/schema/viagens.ts`).
- O código da viagem `ECL-NNNN-NN` **depende do código do cliente** `ECL-NNNN` (`src/domain/viagens.ts`, linha ~17). O código do cliente vem da sequência `cliente_codigo_seq` (`src/server/db/schema/clientes.ts`).
- O fluxo atual é: cadastrar cliente → abrir viagem (`/viagens/novo` pede um cliente existente).

**O que fazer (recomendado: cliente "pré-cadastro"):**
- **Não** tornar `cliente_id` opcional na viagem: isso quebraria o código `ECL-NNNN-NN` e as consultas por cliente.
- Criar um **cadastro rápido de cliente** com só nome e telefone, que já gera o `ECL-NNNN`.
  - O cliente fica marcado como **"cadastro incompleto"**: uma coluna nova, ou algo derivado dos campos que faltam.
- **Nova viagem** (`/viagens/novo`):
  - campo "Cliente" com busca;
  - se o cliente não existir, a opção "Novo cliente: nome + telefone" cria o pré-cadastro e a viagem **na mesma transação**, com a auditoria dos dois.
- **Validação:** criar um `clienteRapidoSchema` com nome do titular (obrigatório) e telefone (obrigatório, mesma regra de formato e o mesmo CHECK no banco).
  - `tipo` e `filial`: usar padrões. A filial pode vir do usuário que cria. O tipo pode ter um valor padrão, ou o campo passar a aceitar nulo enquanto o cadastro estiver incompleto.
  - Decidir isso olhando o enum `tipo_cliente`, e lembrar da regra: um valor novo de enum vai numa migração separada.
- **Completar o cadastro:**
  - a ficha do cliente mostra um aviso "Cadastro incompleto" com um botão para completar, usando o `clienteSchema` atual;
  - na venda (item 6 e pergunta P1), exigir o cadastro completo antes de emitir a fatura. Os dados do titular são necessários para a nota.
- **Lista de clientes:** filtro "incompletos".
- **Duplicidade:** ao criar um pré-cadastro, avisar quando já existe cliente com o mesmo telefone (sugerir o existente). Não bloquear.

**Backend:**
- migração para o pré-cadastro (coluna `cadastro_completo` ou o relaxamento de colunas `not null`);
- schema de entrada novo;
- ação `criarViagemComClienteRapido`;
- testes de integração: código gerado, auditoria, telefone duplicado e completar o cadastro depois.

**Pronto quando:**
- o consultor cria uma viagem nova digitando só nome e telefone;
- a viagem recebe o código `ECL-NNNN-01`;
- o cliente aparece como incompleto;
- a fatura não sai enquanto o cadastro não for completado.

---

### 8. Negociação depois do envio (estado de ajuste ou proposta V2)

**O que foi discutido:**
- Depois que a proposta é enviada, o cliente às vezes negocia e o valor muda.
- É preciso registrar essa negociação.
- O Mateus sugeriu um "estado de ajustes" ou uma "proposta V2" que **avise o financeiro** dos valores negociados.

**Como está hoje:**
- Status do orçamento: `em_edicao`, `aguardando_aprovacao`, `aprovado`, `devolvido`, `vendida` (`src/domain/viagens.ts:3`).
- Status da versão: `aguardando`, `aprovada`, `aprovada_com_ajuste`, `devolvida`.
  - O `aprovada_com_ajuste` é o ajuste feito pelo **diretor** na aprovação, não uma negociação com o cliente.
- Editar um orçamento `aprovado` faz ele voltar a `em_edicao` e **mantém a versão aprovada** (`src/server/actions/viagens.ts`, linhas ~133-135 e ~248). Ao reenviar, nasce uma nova versão para aprovação.
- Ou seja, o versionamento já existe. Faltam três coisas:
  - o motivo "negociação com o cliente";
  - o histórico V1 → V2 visível;
  - o aviso ao financeiro.

**O que fazer:**
- Na viagem com proposta aprovada ou enviada, botão **"Registrar negociação"**:
  - pede o motivo (texto) e o que mudou: desconto concedido, item retirado ou trocado, forma de pagamento;
  - gera uma nova versão marcada como **negociação**;
  - o rótulo de versão passa a ser visível: "Proposta V1", "V2"…
- **Aprovação:**
  - se a nova versão ficar abaixo da margem mínima, vai para o diretor como hoje;
  - se ficar dentro, confirmar com o Mateus se vai direto (pergunta P4).
- **Aviso ao financeiro:**
  - a versão negociada aparece numa lista "Negociações a conferir" para fin_operacional e fin_estrategico;
  - o financeiro marca como conferido;
  - se a venda já estiver registrada, as parcelas previstas precisam ser revistas (ligação com a fatia 4).
  - Não existe sistema de notificações no `eclak-sistema` hoje. O protótipo tem `eclak-mockup/src/app/notificacoes/page.tsx`.
  - Para esta fatia basta a lista com contador no menu. Notificação por e-mail fica para depois.
- **Comparação V1 × V2:** tela simples com o valor de cada item e o total. As diferenças aparecem em laranja, nunca em vermelho.

**Backend:**
- campo `motivo` e `tipo` (`revisao_interna` | `negociacao_cliente`) na versão;
- estado de "conferido pelo financeiro" (quem e quando);
- query da lista para o financeiro;
- auditoria na mesma transação;
- **cuidado com a venda já registrada:**
  - se a negociação acontece depois de `vendida`, hoje o orçamento recusa a edição (`VENDIDA`);
  - decidir com o Mateus se a negociação depois da venda é permitida. Se for, ela mexe nas parcelas e na margem real da 3b e precisa usar `travarViagem`.

**Pronto quando:**
- dá para registrar a negociação com motivo;
- a V2 fica visível ao lado da V1;
- o financeiro vê a negociação na sua lista e marca como conferida;
- tudo fica auditado.

---

## C. Escopo novo

### 9. Solicitação de compra e emissão (ingressos, reservas) com aprovação do financeiro

**O que o Augusto pediu:**
- Uma funcionalidade para **solicitar a compra e a emissão de ingressos** (e similares) que vá direto para **aprovação do financeiro**, integrada ao fluxo de caixa.
- Ele citou discussões anteriores em vídeo.
- **Tarefa do Mateus:** rever o vídeo da reunião anterior para entender o processo. **Não implementar antes disso.**

**Como está hoje:**
- No sistema não existe.
- No protótipo há referência em `eclak-mockup/src/app/compras/page.tsx` ("Compras · ECL-0147"), com:
  - estados como "Compra solicitada", "Aguardar abertura das vendas" ("Bilhetes à venda 120 dias antes"), data-limite, "Dar baixa";
  - ações "Decidido por este fornecedor" e "Gerar compra";
  - registro de comandos com resposta do Trello ("Cartão criado no Trello", "Cartão atualizado no Trello").
- A integração com o Trello está **fora** da entrega de 70% (ver item "Prazo").

**Desenho provável, a confirmar depois do vídeo:**
- **Fluxo:** o operacional ou o consultor pede a compra de um item da viagem (ingresso, reserva) → o financeiro aprova ou recusa → quem compra registra a compra e a emissão (anexa o bilhete) → nasce a conta a pagar, ou ela é baixada se já foi paga.
- **Data de abertura de vendas e data-limite:** quando o ingresso só abre X dias antes, a solicitação fica "aguardando abertura", com um lembrete.
- **Ligação com o que já existe:** a conta a pagar ao fornecedor da 3b e a lista única de lançamentos da fatia 4 (estilo Conta Azul). **Sem duplicar:** a solicitação aprovada vira o lançamento.
- **Perfis:** solicitar (consultor ou operacional?), aprovar (fin_operacional, fin_estrategico, diretor), registrar a emissão (operacional?). Confirmar.

**Pronto quando:** fica definido depois do vídeo. Entra na fatia 4 ou logo depois dela.

---

### 10. Dailies (mensagens diárias da viagem) e controle de estoque

**O que o Augusto relatou:**
- A equipe **aprovou** os **relatórios diários gerados automaticamente a partir dos dados do Drive**.
- O **controle de estoque** é crítico.
- O sistema precisa se adaptar ao modelo de **agência personalizada (boutique)**.

**Interpretação, a confirmar:** os dois já estão desenhados no protótipo.
- **"Relatórios diários" = Dailies:** `eclak-mockup/src/app/dailies/page.tsx` ("Dailies · ECL-0147").
  - São as mensagens que o cliente recebe a cada dia da viagem, geradas a partir do roteiro.
  - Têm saudação do país ("Buongiorno"), cidade do dia, programação por horário, check-in e check-out, contato do hotel e do fornecedor e o encerramento padrão da ECLAK.
  - Ficam agendadas ("Gera em 16/08").
  - "A partir dos dados do Drive": o roteiro (`RT_<CLIENTE>_<DESTINO>_<datas>`) vem do Google Drive.
  - Regra da marca: **sem emoji** nas mensagens ao cliente.
- **"Controle de estoque" = Caixa de experiência:** `eclak-mockup/src/app/estoque/page.tsx` e `caixa-experiencia/page.tsx`.
  - É o estoque dos produtos da caixa de presente que a ECLAK entrega aos clientes.
  - Campos: nome do produto, fornecedor ou loja, onde foi comprado, quantidade, valor unitário, total em estoque.

**O que fazer agora:** nada de código. Esperar os **formatos e detalhes que o Augusto ficou de enviar**, que são a tarefa dele na call.
- Quando chegarem, cada um vira uma fatia própria.
- O Dailies depende de acesso ao Drive, que é uma integração externa. Exige decisão de credenciais e de ambiente, e tem custo de integração.

---

### 11. Central de faturas e notas fiscais

**O que o Augusto avaliou:**
- Gostou da seção de **vendas para faturar**.
- A centralização das faturas emitidas resolve um problema de organização da Valeska.
- O Mateus confirmou que todas as notas ficam juntas para consulta retroativa de longo prazo.

**Situação:** já está no escopo da **fatia 4** (ver `docs/HANDOFF.md`, seção 8 e 8.1, referência Conta Azul).
- Protótipos: `eclak-mockup/src/app/faturas/page.tsx` e `notas-fiscais/page.tsx`.

**O que acrescentar à fatia 4 por causa da call:**
- **Fila "Vendas para faturar":** vendas registradas sem fatura emitida.
  - Com o item 7, essa fila precisa mostrar quando o cliente ainda está com cadastro incompleto, que bloqueia a emissão.
- **Arquivo permanente de faturas e notas:**
  - busca por número, cliente, código da viagem e período;
  - download do PDF;
  - **nada é apagado**: só cancelamento, com motivo e auditoria.
- **Numeração sem buracos com contador travado.** Já estava pendente. Número inicial a confirmar: **1405 em uso hoje × 1502 no protótipo**.

---

### 12. White label por assinatura, em módulos

**Status:** **precisa de mais conversa**. A ideia foi bem recebida, mas não há definição contratual.
- O Augusto quer vender o sistema a outras agências boutique.
- O Mateus explicou que dá para estruturar em módulos com gestão de assinaturas.

**O que fazer agora:** **nada**. A decisão vigente da spec é que **só a ECLAK usa**.
- Transformar em vários clientes (multi-tenant) mexe em todas as tabelas, no RLS, na autenticação e nos códigos `ECL-…`.
- **Não antecipar** essa arquitetura.
- Só evitar *piorar* a situação: não espalhar "ECLAK" fixo em lugares novos quando um parâmetro resolve igual.

---

## Prazo

- A anotação do Gemini diz que 70% do sistema seriam entregues em **"5 de setembro"**, sem a integração com o Trello, para a equipe testar o fluxo de trabalho.
- A call foi em 27/11/2026, então essa data **já passou**. É quase certo que seja erro de transcrição.
- **Confirmar a data correta com o Mateus antes de planejar** (pergunta P5).
- O Augusto confirmou que vai testar ativamente com a equipe.
- **Implicação:** para o teste da equipe ser útil, a fatia de ajustes (A e B) precisa estar pronta e **publicada**. O deploy no Railway e no Supabase ainda não foi feito e depende do "sim" do Mateus.

---

## Perguntas em aberto (confirmar com o Mateus antes de planejar)

1. **P1. Quem registra a venda?** Hoje o consultor registra a venda com parcelas e meio de recebimento. Com a regra nova, existem duas opções:
   - (a) o consultor só marca "cliente aprovou", e o financeiro registra parcelas e meio de recebimento;
   - (b) a venda passa inteira para o financeiro.

   Junto vem a dúvida: o **operacional** perde o acesso a financeiro também? O Augusto disse que as visões de consultor e operacional são idênticas.
2. **P2.** O consultor vê o cartão de **margem líquida** no simulador?
   - Sugestão: não. Ele vê só o preço do pacote e o preço de apresentação.
3. **P3.** "Substituir margem por comissão" é **só de tela**, com a margem alvo continuando como parâmetro e a fórmula v7 intacta? Ou muda a fórmula de preço?
4. **P4.** Uma versão negociada **dentro** da margem mínima precisa passar de novo pelo diretor?
   - Pode haver negociação **depois** de a venda estar registrada?
5. **P5.** Qual é a data correta da entrega dos 70%?
6. **P6.** Na lista de viagens, o Augusto quer o **kanban em colunas**, como no Trello, ou basta a lista agrupada por status?
7. **P7.** Depois do vídeo: qual é o fluxo exato da solicitação de compra (quem pede, quem aprova, quem emite)? Ela deve entrar na fatia 4?
8. **P8.** Os formatos do Augusto (Dailies e estoque) já chegaram?

Pendências antigas continuam valendo (ver `docs/HANDOFF.md`): taxa de roteiro, 6x antecipação, número inicial da fatura e as perguntas sobre o Conta Azul.

---

## Regras que continuam valendo

- pt-BR; respostas diretas, com resumo primeiro.
- **Marca:**
  - azul #2E5C71 dominante;
  - laranja #F26531 só em destaque;
  - texto #333132;
  - sem vermelho, sem gradiente, sem emoji (principalmente nas mensagens ao cliente), sem estrelinha de IA, sem a etiqueta "Fase 2".
- **Permissões:**
  - toda Server Action começa com `comPerfil([...])`;
  - toda query chama `exigirPerfil([...])` **com a lista de perfis** quando o dado é restrito;
  - a camada estratégica só é calculada para `veCamadaEstrategica`.
- Dinheiro em centavos `bigint`.
- Auditoria na mesma transação.
- Valor novo de enum vai em migração separada.
- Alteração na viagem com dinheiro envolvido usa `travarViagem`.
- Processo das fatias anteriores:
  - brainstorming → plano → subagentes com revisão por tarefa;
  - revisão final → correções → nova revisão;
  - testes de domínio e de integração verdes.
- **Nada de deploy, merge ou publicação sem o "sim" do Mateus.**

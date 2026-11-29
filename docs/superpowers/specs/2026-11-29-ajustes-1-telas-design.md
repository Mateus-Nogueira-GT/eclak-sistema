# Ajustes 1: Ajustes de tela, itens 1 a 5 da call (desenho)

Data: 29/11/2026 · Base: `main` (fatias 1 a 6c, 5b e agente do chat; migrações até `0063`) · Pauta: `docs/ajustes-call-2026-11-27.md`, itens 1 a 5 · HANDOFF: `docs/HANDOFF.md` · Branch prevista: `claude/ajustes-1-telas`, a partir de `main`, com PR próprio. É a primeira etapa da ordem 1, 2, 3, 5, 4.

Pedido do Mateus (29/11/2026): uma spec e um plano para cada etapa dos ajustes da call de 27/11/2026 com o Augusto. Esta é a Etapa 1: ajustes de tela. Quase tudo é tela. As três exceções são uma query com filtros novos, um campo novo na leitura da ficha e a regra de fornecedor obrigatório na cotação. Esta etapa não tem migração (§9.1).

**Decisão do Mateus que toca esta etapa (29/11/2026):**
- **D2.** As visões de consultor e operacional são idênticas. Aqui isso quer dizer: a mesma tela inicial, o mesmo menu e o mesmo recorte dos três números. A retirada do financeiro dos dois perfis é da Etapa 2 (§11).

**Decisões do Claude da segunda rodada (29/11/2026), a conferir em §12:**
- **C9.** O aéreo também exige fornecedor cadastrado. Só a taxa de roteiro automática fica isenta. Fornecedor excluído do cadastro também trava o envio para aprovação.
- **C10.** Os três números vêm da versão enviada ou aprovada quando a viagem está em `aguardando_aprovacao` ou `aprovado`, e do cálculo atual em `em_edicao` ou `devolvido`.
- **C11.** O fin_operacional abre em `/financeiro/lancamentos`, a ferramenta diária da Valeska. Consultor e operacional abrem em `/viagens`.
- **C14.** As viagens conciliadas ficam fora da lista por padrão, com a caixa "Incluir concluídas" (`encerradas=1` na URL). O consultor vê todas as viagens por padrão.
- **C15.** O destaque laranja da comparação usa o custo líquido, que é o que o preço usa. O custo à vista aparece ao lado.

**Propostas do Claude que já valem (conferir em §12):**
- **P2.** Consultor e operacional não veem margem líquida em lugar nenhum. Veem só o preço do pacote e o preço de apresentação.
- **P3.** "Substituir margem por comissão" é só de tela. A fórmula v7 e a margem alvo ficam intactas.
- **P6.** A lista de viagens é agrupada por status, com filtros. Sem kanban.

## 1. Intenção

- **Viagens primeiro (item 1).** A equipe trabalha no Trello, onde o cartão é a viagem. O comercial passa a entrar numa lista de viagens agrupada por etapa, com filtros por status, consultor e período e busca por código ou cliente. "Nova viagem" fica a um clique.
- **Tarefas de uma viagem (item 2).** Na área de operação, escolher uma viagem por código ou nome do cliente e ver só as tarefas dela. O link compartilhado mantém o filtro.
- **Cotação na língua da equipe (item 3).** Hotel ou serviço, valor, **Comissão** e **Desconto à vista**. Nenhuma margem aparece para quem cota.
- **Três números (item 4).** No topo da viagem em cotação ficam o preço do pacote, a margem líquida (só para a gestão) e o preço de apresentação ao cliente. O resto do cálculo fica recolhido.
- **Só fornecedor cadastrado (item 5).** A cotação nasce sempre de um fornecedor do cadastro. Um atalho cadastra o fornecedor sem perder a cotação. A comparação mostra as cotações de cada item lado a lado, com o menor custo líquido em laranja (C15).

## 2. Não-objetivos e anti-objetivos

**Não-objetivos:**
- Kanban em colunas e arrastar cartões (P6; a lista agrupada deixa o kanban fácil depois).
- Paginação da lista de viagens.
- Mudar a fórmula v7, a margem alvo ou a "Margem de referência" (P3).
- Criar a "Margem mínima" (D5, Etapa 4).
- Tirar `/vendas` do consultor e do operacional (D2, Etapa 2).
- Mudar o que `/viagens/novo` faz (pré-cadastro, Etapa 3).
- Mudar o protótipo (`eclak-mockup`). O mockup não precisa mais de ajuste.
- Filtro de tarefas por cliente sem viagem.
- Importar fornecedores ou deduplicar o cadastro.

**Anti-objetivos (falha mesmo que "funcione"):**
- Margem, imposto, taxas, compensação, custo fixo ou preço por item chegando ao navegador do consultor ou do operacional, mesmo escondidos por CSS.
- Uma cotação nova, ou editada, salva sem fornecedor cadastrado.
- Um **novo envio** para aprovação com cotação sem fornecedor ou com fornecedor excluído do cadastro, aéreo incluído (C9). As versões que já existem, como o Paris do seed, que está em `aguardando_aprovacao`, seguem o fluxo atual (§9.2.4).
- Os três números de uma viagem em `aguardando_aprovacao` ou `aprovado` diferentes dos do PDF da proposta (C10).
- Preço do pacote ou margem diferente do que mostram hoje, para qualquer perfil.
- O cadastro rápido de fornecedor perdendo o que já foi digitado na cotação.
- A busca do chat (`buscar_viagens`) mudando de resultado por causa dos filtros novos.
- Vermelho em qualquer destaque. O menor custo é laranja e os alertas são ouro.

## 3. Restrições

Valem as do HANDOFF §4:
- dinheiro em centavos `bigint`;
- "hoje" em Cuiabá;
- `comPerfil` primeiro em toda Server Action;
- `exigirPerfil` em toda query;
- auditoria na mesma transação;
- a camada estratégica é montada só para `veCamadaEstrategica`, no servidor (`src/domain/perfis.ts:43-45`).

Marca:
- o azul #2E5C71 é o token `verde`, que também responde por `petroleo` e `grafite`;
- o laranja #F26531 é `terracota`, usado só como destaque;
- os alertas usam `ouro`, nunca vermelho (`src/app/globals.css:6-15`);
- sem emoji.

Parâmetros inválidos na URL caem no padrão sem erro, como na 6b.

## 4. Onde a pauta diverge do código (vale o código)

| Pauta | Código em `main` |
|---|---|
| "A navegação lista `/clientes` antes de `/viagens`" (`ROTAS_POR_PERFIL`) | A ordem de `ROTAS_POR_PERFIL` (`src/domain/perfis.ts:29-35`) só decide a **tela inicial**: o primeiro item, usado em `src/app/(app)/page.tsx:8` e no logo (`src/components/shell.tsx:101`). O menu vem de `areas` em `shell.tsx:14-63`. Ali, **Viagens está em "Operação"** (linha 25) e "Comercial" tem só Clientes e "Fechamento da venda" (linhas 18-19). A aba de área leva ao primeiro item visível dela (linha 109). |
| Item 2: "não existe módulo de tarefas" | A fatia 5a construiu `/tarefas`. Já existe filtro `?viagem=` por texto, um `ilike` parcial no código (`src/server/queries/operacao.ts:369-370`), digitado num campo livre (`src/app/(app)/tarefas/lista.tsx:90-107`). O índice `tarefas_viagem_idx` também já existe (migração `0036_operacao_rls.sql`). Falta o seletor com busca por nome. |
| Item 3: "no formulário, mostrar apenas…" | O formulário já não tem campo de margem (`src/app/(app)/viagens/[id]/formularios.tsx:163-193`). Os campos são moeda, valor, fornecedor, "Comissão (%)", "Desconto à vista (%)" e, no aéreo, a tarifa fixa. O tipo fica no item (`FormItem`). Sobram rótulos abreviados ("Com.", "Desc. à vista") e textos que citam margem para quem não é da gestão (§7). |
| Item 4: "Backend: nenhum" | Quem não é da gestão recebe só `referencia { precoCliente, porPessoa, forma }` (`src/server/queries/viagens.ts:131-135` e `463-478`). O **preço do pacote** e as opções de pagamento precisam de campos novos na leitura (§8.1). |
| Item 5: "verificar se `cotacoes` exige `fornecedor_id`" | `cotacoes.fornecedor_id` é uma FK **anulável** (`src/server/db/schema/viagens.ts:102`). O schema de entrada aceita nulo (`src/domain/viagens-entrada.ts:156-160`), e o formulário oferece "Sem fornecedor (a informar)" (`formularios.tsx:175`). Há cotações legítimas sem fornecedor: a **taxa de roteiro automática** (`src/server/taxa-roteiro.ts:49-52`) e três linhas do seed de Paris (`scripts/seed-orcamentos.ts:65-67`). |

## 5. Item 1: Viagens primeiro

### 5.1 Tela inicial e menu

**`ROTAS_POR_PERFIL`** (`src/domain/perfis.ts:30-34`). Só muda o primeiro item de cada lista:

| Perfil | Hoje | Passa a ser |
|---|---|---|
| Diretor | `/visao-geral` | `/visao-geral` (sem mudança, R7) |
| Financeiro estratégico | `/visao-geral` | `/visao-geral` (sem mudança, R7) |
| Consultor | `/clientes` | **`/viagens`** |
| Operacional | `/clientes` | **`/viagens`** (D2) |
| Financeiro operacional | `/clientes` | **`/financeiro/lancamentos`** (C11) |

Na prática:
- consultor e operacional: troca-se a posição de `/clientes` e `/viagens`;
- fin_operacional: `/financeiro/lancamentos` entra como primeiro item. A lista já tem `/financeiro`, e `podeAcessar` casa por prefixo (`src/domain/perfis.ts:37-41`), então o acesso não muda. A tela inicial (`src/app/(app)/page.tsx:8`) e o logo (`shell.tsx:101`) usam o primeiro item.

O resto das listas continua igual. A Etapa 2 é quem tira `/vendas`.

**Menu** (`shell.tsx:14-31`):
- **Comercial:** `Viagens`, `Clientes`, `Fechamento da venda`, nessa ordem. A aba "Comercial" passa a levar a `/viagens`.
- **Operação:** `Tarefas`, `Roteiros`, `Dailies`, `Fornecedores`. Viagens sai daqui e fica num lugar só (§12.6).
- O filtro por `podeAcessar` (`shell.tsx:89-91`) continua escondendo o que o perfil não acessa. Quando a Etapa 2 tirar `/vendas`, "Fechamento da venda" some sozinho para consultor e operacional.

**Documentação:** a decisão "Clientes é a tela inicial de todos os perfis" (`docs/HANDOFF.md:286`) fica superada e o HANDOFF registra isso.

### 5.2 Dados: filtros da lista

`listarOrcamentos` (`src/server/queries/viagens.ts:282`) ganha filtros, todos opcionais:

```ts
listarOrcamentos(filtro: {
  busca?: string;                // como hoje: código ECL-NNNN(-NN), cliente, destino, passageiro, sem acento
  status?: StatusOrcamento;      // como hoje
  consultorId?: string;          // uuid; inválido = ignorado
  de?: string;                   // AAAA-MM-DD
  ate?: string;                  // AAAA-MM-DD
  incluirConciliadas?: boolean;  // padrão true (o chat chama sem filtro e não pode mudar); a tela manda false sem `encerradas=1`
} = {})
```

Regras dos filtros:
- **Período:** é por **sobreposição** com a viagem. Entra a viagem com `viagens.inicio <= ate` e `viagens.fim >= de`. Só `de` dá `fim >= de`, e só `ate` dá `inicio <= ate`. Com `de > ate`, os dois são ignorados.
- **Consultor:** `viagens.consultor_id = consultorId`.
- **Conciliadas:** `incluirConciliadas: false` acrescenta `not (status = 'vendida' and conciliada_em is not null)`.
- **O resto não muda:** ordem (`criado_em desc, seq desc`, linha 318), colunas e camada estratégica. Quem agrupa e ordena para a tela é a página (§5.3). Assim, `buscarViagens` e `resumoDaViagem` do chat (`src/server/ia/ferramentas.ts:133-153`) seguem idênticos.

Query nova em `src/server/queries/viagens.ts`:
- `consultoresDasViagens(): Promise<{ id: string; nome: string }[]>`, com `exigirPerfil()` e os cinco perfis;
- devolve os usuários distintos que são `consultor_id` de alguma viagem não excluída, ordenados por nome;
- inclui usuários inativos, para filtrar viagens antigas.

**Domínio puro** (`src/domain/viagens.ts`):
- `GRUPOS_VIAGENS: StatusOrcamento[] = ["em_edicao", "devolvido", "aguardando_aprovacao", "aprovado", "vendida"]`, na ordem do fluxo, da esquerda para a direita como num quadro;
- `agruparViagens<T extends { status; inicio; codigo }>(lista): { status, itens: T[] }[]`, em que cada grupo vem por `inicio` crescente e depois por `codigo`;
- `filtroDaListaDeViagens(sp)`, que lê a URL: `busca`, `status`, `consultor`, `de`, `ate` e `encerradas=1`. Valores inválidos caem no padrão. O padrão do consultor é "Todos", também para o próprio consultor (C14).

### 5.3 Tela `/viagens`

**Cabeçalho** (`src/app/(app)/viagens/page.tsx:39-47`):
- o título passa a ser "Viagens", com o subtítulo "<n> viagens" (ou "1 viagem");
- o botão principal passa a ser **"Nova viagem"** (`bg-verde`, ícone `Plus`), ainda para `/viagens/novo`;
- o estado vazio diz "Nenhuma viagem encontrada." e oferece o link "Criar nova viagem".

**Filtros** (`filtros.tsx`, que hoje tem só busca e status, linhas 9-53):
- busca: "Código ou cliente". O texto de ajuda segue o atual, porque a busca também acha destino e passageiro;
- Status: "Todos" mais os 5 status;
- Consultor: "Todos" mais a lista de `consultoresDasViagens`;
- Período da viagem: dois campos de data, "de" e "até";
- caixa "Incluir concluídas", desmarcada por padrão (C14). O rótulo serve aos dois lados: para consultor e operacional, a Etapa 2 mostra a viagem conciliada como "Concluída"; para a gestão, o grupo "Vendida" mostra "Conciliada";
- "Limpar filtros".

Cada mudança vai para a URL. A busca vai ao enviar ou ao sair do campo, como hoje.

**Grupos:**
- um bloco por status de `GRUPOS_VIAGENS` com o título em caixa alta e a contagem: "EM EDIÇÃO · 4";
- grupo vazio não aparece, exceto quando é o status filtrado. Nesse caso aparece "Nenhuma viagem neste status".
- Dentro do grupo, a tabela é a de hoje: Código, Cliente, Destino, Período, Consultor, Status e Versão aprovada.
  - Os 3 números da gestão continuam só para `veCamadaEstrategica` (linhas 63-65 e 84-110).
- No grupo "Vendida", a coluna Status mostra o status que a query devolve. Hoje é o derivado: Vendida, Em viagem, Recebendo ou Conciliada (`statusDaViagem`, `src/domain/venda.ts:673-685`). Com a Etapa 2, consultor e operacional passam a ver Vendida, Em viagem ou Concluída. O tom `agua` vale também para "Concluída".
- Em 390 px de largura, a tabela rola na horizontal dentro do bloco, como hoje (`overflow-x-auto`).

**Telas vizinhas:** `/viagens/novo` só troca o título "Novo orçamento" por "Nova viagem" (`src/app/(app)/viagens/novo/page.tsx:28` e `44`). O fluxo é da Etapa 3.

## 6. Item 2: Tarefas de uma viagem

### 6.1 Dados

Query nova em `src/server/queries/operacao.ts`:

```ts
viagensComTarefas(): Promise<{ id: string; codigo: string; cliente: string; destino: string; inicio: string }[]>
```

- Usa `exigirPerfil()` com os cinco perfis e traz só dados cadastrais, como `cabecalhoDaViagem`.
- Entram as viagens `vendida` não excluídas com ao menos uma tarefa não excluída, ordenadas por `inicio` decrescente.

`listarTarefas` (`operacao.ts:352`). O filtro `viagem` passa a casar com o **código** (`ilike`, como hoje, linha 370) **ou** com o **nome do cliente**:

```sql
extensions.unaccent(clientes.grupo) ilike extensions.unaccent('%…%')
```

- O link antigo `?viagem=ECL-0001` continua valendo, e `?viagem=Ribeiro` também passa a funcionar.
- `FiltroTarefas.viagem` não muda de tipo, só o comentário.

### 6.2 Tela `/tarefas`

O campo "Viagem" (`lista.tsx:90-107`) vira um **seletor com busca**: o componente `SeletorComBusca`, novo e compartilhado com o item 5 (§9.4).
- **Opções:** "Todas as viagens", que é o padrão, mais `viagensComTarefas`. Cada opção mostra "ECL-0147-01 · Família Ribeiro · Itália · 14/08/2027".
- **Busca:** filtra no navegador por código (aceita `ecl147`, `0147-01`) e por cliente ou destino, sem acento e sem caixa.
- **Escolher uma viagem:**
  - grava `?viagem=<código completo>` e também `visao=todas` (§12.8);
  - a lista mostra só as tarefas dela.
  - Acima da tabela aparece "Tarefas da viagem ECL-0147-01 · Família Ribeiro" e o link "Abrir a viagem", que leva a `/viagens/<id>/tarefas`.
- **"Todas as viagens"** tira o `viagem` da URL.
- **Texto da URL que não está nas opções** (link antigo, digitado à mão): o seletor mostra o texto como está e o filtro aplica o `ilike`.

## 7. Item 3: Cotação com Comissão e Desconto à vista

Nada de dado e nada de regra muda. Só textos:

| Onde | Hoje | Passa a ser |
|---|---|---|
| `vendas.tsx:298` (cabeçalho das cotações) | "Com." | "Comissão" |
| `vendas.tsx:299` | "Desc. à vista" | "Desconto à vista" |
| `analises.tsx:86` (comparação) | "Com." | "Comissão" (a tela é refeita em §9.5) |
| `formularios.tsx:180` e `184` | "Comissão (%)", "Desconto à vista (%)" | sem mudança |
| `painel.tsx:202` (cartão do consultor) | "Custos, margens e compensação ficam visíveis só para a gestão." | "O preço é calculado pelo sistema e conferido pelo Diretor." |
| `analises.tsx:77` (subtítulo da comparação, para todos) | "…O preço usa o pior custo; a escolhida define o custo esperado." | Gestão: igual. Consultor e operacional: "Várias cotações para o mesmo item. Escolha a que vai ser contratada." |

**Conferido no código:**
- Nenhum campo de margem aparece no item, na cotação, no envio, nas versões ou na proposta.
- O envio só mostra o "Preço sugerido" para a gestão (`envio.tsx:73`).
- As versões e a proposta não citam margem.

## 8. Item 4: Os três números

### 8.1 Dados

`FichaPrecificacao.referencia` (`src/server/queries/viagens.ts:131-135`) passa a ser:

```ts
referencia: {
  forma: string;          // como hoje: rótulo da forma de referência (2x a 6x)
  precoCliente: string;   // como hoje: preço de apresentação = P + taxa de serviço, forma de referência
  porPessoa: string;      // como hoje
  precoPacote: string;    // novo: P na forma de referência
  taxaServico: string;    // novo: dias × taxa de serviço por dia (a proposta já mostra ao cliente)
  opcoes: { rotulo: string; precoPacote: string; precoCliente: string; porPessoa: string }[];
                          // novo: as formas de INDICES_FORMAS_PROPOSTA (Pix, 1x, 2x a 6x, 7x a 10x),
                          // sem "6x com antecipação", que é só referência; vazio com a viagem enviada ou aprovada (C10)
  origem: "calculo" | "versao";  // novo (C10): cálculo atual ou versão enviada/aprovada
  numeroVersao: number | null;   // novo (C10): a versão de onde vieram os números
} | null;
```

- **De onde vêm os números (C10):**
  - **`em_edicao` e `devolvido`:** do cálculo atual, no mesmo bloco de hoje (linhas 463-478), a partir de `camadaEstrategica(...).precificacao.porForma`. É a mesma conta, pelo pior custo, e nada novo é calculado;
  - **`aguardando_aprovacao` e `aprovado`:** da versão enviada (a `aguardando`) ou da aprovada (`viagens.versao_aprovada_id`): preço do pacote = `versao.preco`, preço de apresentação = `resultado.precoCliente`, por pessoa = `resultado.porPessoa`, forma = a da versão. São os números do PDF da proposta (`obterProposta`, linhas 736-760). Para a gestão, a margem do cartão é `resultado.final` e `resultado.finalPct`, a mesma de Aprovações;
  - a versão guarda uma forma só, então `opcoes` vem vazio nesses dois estados, e o cartão diz "Forma da proposta: <forma>";
  - `referencia` ganha `origem: "calculo" | "versao"` e `numeroVersao: number | null`, para a tela dizer "Valores da V3 enviada ao Diretor" ou "Valores da V3 aprovada".
  - Centavos vão como texto, igual ao formato atual.
- **Sigilo:** nenhum desses valores é sigiloso. O cliente recebe preço e taxa de serviço na proposta (`Proposta.total` e `taxaServico`, linhas 706-709). A página da proposta já mostra "Taxa de serviço (<n> dias)" e calcula `pacote = total − taxaServico` (`src/app/(app)/viagens/[id]/proposta/page.tsx:25` e `103-104`). Margem, imposto, taxas da forma, compensação e custo continuam só em `estrategico`.
- **Preços por forma (C10):** a decisão da segunda rodada diz que a proposta já mostra ao cliente o preço por forma. **O código não confirma:** o PDF mostra uma forma só, a da versão ("Forma de pagamento: <forma>", `proposta/page.tsx:118`). O preço nas outras formas é o que o consultor oferece ao cliente na conversa, e ele já o obtém enviando a versão em outra forma (C19, etapa 4). Por isso o desenho trata as quatro formas como preço de apresentação, e não como dado novo de gestão. Ver "Para o Mateus conferir" 3.
- **Chat:** `ferramentas.ts:196-197` lê `referencia` campo a campo e não passa a expor nada novo.

### 8.2 Tela: topo da viagem em cotação (`painel.tsx:140-205`)

A primeira fileira passa a ter os três números:

| Cartão | Gestão (diretor, fin_operacional, fin_estrategico) | Consultor e operacional |
|---|---|---|
| **Preço do pacote** | `estrategico…porForma[FORMA_REFERENCIA].preco`, com a forma "em 2x a 6x" | `referencia.precoPacote` |
| **Margem líquida** | % grande, R$ embaixo e o `Semaforo` atual (`kit.tsx:99-108`, que usa `agua` e `ouro`, sem vermelho), com a marca `SoGestao` | **não existe** (P2) |
| **Preço de apresentação** | `precoCliente` em **`terracota`**, o único número laranja da tela, mais "por pessoa" e a lista das 4 formas (rótulo e total). Com a viagem enviada ou aprovada, só a forma da versão (C10) | igual, a partir de `referencia` |

Detalhes do topo:
- **Grade:** gestão em `lg:grid-cols-3`, consultor e operacional em `lg:grid-cols-2`. No celular, uma coluna.
- **Sem item cotado:** "A definir" e o texto atual de "Cote ao menos um item…".
- **Erro de parâmetros:** "Indisponível" e o texto atual.
- **"Ver detalhamento":** o botão fica abaixo da fileira, é `fantasma` e usa `aria-expanded`. Abre:
  - para todos, taxa de serviço (dias × valor) e por pessoa;
  - para a gestão, também os cartões que existem hoje, Compensação (linhas 174-182) e Custo fixo pago (linhas 183-191).
  - Fica fechado por padrão, e o estado não é guardado.
- **Próximo passo:** para consultor e operacional, `PROXIMO_PASSO` (linhas 32-38) sai de cartão e vira uma faixa abaixo da fileira.

**Aba Simulador** (`analises.tsx:102-126`, só para a gestão):
- a tabela abre mostrando só três linhas por forma: "(=) Preço do pacote", "(=) Margem líquida (R$ e %)" e "Preço apresentado ao cliente";
- "Mostrar o cálculo completo" abre as outras linhas: taxa total, soma dos itens, compensação, custo, imposto, taxas, taxa de serviço e margem sem a taxa de serviço;
- os números e as linhas são os de hoje.

O detalhe dos números fica com quem implementa.

## 9. Item 5: Só fornecedor cadastrado, e a comparação

### 9.1 Banco: nada muda (decisão e motivo)

`cotacoes.fornecedor_id` continua anulável e **não há migração**.

**Por que não um CHECK:**
- A taxa de roteiro automática nasce sem fornecedor (`taxa-roteiro.ts:49-52`).
- O "automático" mora em `itens_viagem.automatico`, e um CHECK de `cotacoes` não enxerga outra tabela.
- **CHECK `NOT VALID` também não serve:**
  - O Postgres só pula a checagem das linhas antigas no momento de criar a restrição.
  - Todo `UPDATE` posterior de uma linha antiga é conferido.
  - `escolherCotacao`, `trocarEscolhida` e `removerCotacao` (`src/server/actions/viagens.ts:502-619`) atualizam `escolhida` e `excluido_em` em cotações antigas sem fornecedor, como as do seed de Paris. Eles passariam a falhar com `23514`.

A regra fica nas três portas por onde uma cotação entra ou segue adiante.

### 9.2 Regras

1. **`cotacaoSchema.fornecedorId`** (`viagens-entrada.ts:156-160`) passa a ser obrigatório.
   - Formato: `z.string({ error: "Escolha um fornecedor cadastrado" }).regex(UUID, "Escolha um fornecedor cadastrado")`.
   - Vale também na edição. A cotação antiga sem fornecedor só é salva depois de ganhar um.
2. **`salvarCotacao`** (`viagens.ts:409`): a conferência de fornecedor não excluído (linhas 431-437) continua e devolve `FORNECEDOR_NAO_ENCONTRADO`.
   - A cotação cujo fornecedor foi excluído depois mostra "<nome> (excluído do cadastro)". Para salvar, é preciso escolher outro.
   - Item automático continua recusado antes, com `TAXA_AUTOMATICA` (linha 350).
3. **`enviarParaAprovacao`** (`src/server/actions/aprovacoes.ts:189`): depois de `lerItens`, recusa quando alguma cotação ativa de item **não automático**, aéreo incluído (C9), está sem fornecedor **ou com fornecedor excluído do cadastro** (C9).
   - Mensagem: "Escolha o fornecedor cadastrado das cotações de: <serviços>." O serviço de fornecedor excluído aparece como "<serviço> (fornecedor excluído do cadastro)".
   - A função pura é nova, `itensComCotacaoSemFornecedor(itens: ItemLido[]): string[]`, em `src/domain/aprovacoes.ts`.
   - `lerItens` (`aprovacoes.ts:98-140`) já junta `fornecedores` para o nome, mas não lê `excluido_em` (linhas 105-110). Ganha `fornecedorExcluido: boolean` em cada cotação lida, sem ir ao snapshot.
   - Ela **não** entra em `itensDoSnapshot`, porque o seed usa essa função com cotações sem fornecedor para calcular preços (`seed-orcamentos.ts:150-186`).
4. **Ficam como estão, para as cotações antigas sem fornecedor:**
   - escolher e remover continuam permitidos;
   - a tela mostra "Sem fornecedor" com ponto `ouro` no lugar do "A informar" de hoje (`vendas.tsx:318`, `analises.tsx:58,161-162`);
   - a aprovação, a venda e a margem seguem o comportamento atual.

### 9.3 Seletor de fornecedor no formulário da cotação

O `Select` com "Sem fornecedor (a informar)" (`formularios.tsx:173-178`) vira um `SeletorComBusca` sem opção vazia.
- **Dados:** `FornecedorOpcao` (`formularios.tsx:12`) ganha `tipos` e `cidade`. A página já carrega `listarFornecedores()` (`viagens/[id]/page.tsx:96,136`), que só devolve os não excluídos.
- **Ordem:**
  - primeiro, sob o título "Para <tipo do item>", os fornecedores cujos `tipos` incluem o tipo do item. O mapa `TipoItem → TipoServico` repete o nome, exceto Passeio, que vira "Passeio guiado";
  - quem tem o tipo "Operadora" também entra no primeiro grupo, em qualquer item, porque uma operadora vende de tudo;
  - depois, sob "Outros fornecedores", o resto, por nome.
  - Quem implementa pode refinar o mapa, mas a regra fica numa função pura testada.
- **Busca:** por nome e cidade, sem acento.
- **Escolha:** preenche a comissão (e a tarifa do aéreo) com o padrão do fornecedor, como hoje (linhas 128-135).

### 9.4 Atalho "Cadastrar fornecedor"

A última linha do seletor é "+ Cadastrar fornecedor". Ela também aparece quando a busca não acha nada, com o texto buscado já no nome.
- **Painel:** a linha abre, **dentro do próprio formulário da cotação**, um painel "Novo fornecedor" com:
  - nome, preenchido com o texto buscado;
  - tipos de serviço, com o tipo do item já marcado;
  - modalidade (Net ou Comissionado, obrigatória);
  - cidade, preenchida com a cidade do item;
  - comissão (%).
- **Salvar:**
  - chama a mesma `salvarFornecedor` (`src/server/actions/fornecedores.ts:27`), com o mesmo `FornecedorSchema` e a mesma auditoria. Ela já devolve `{ ok, id }`;
  - com `ok`, o fornecedor entra na lista local já selecionado e a comissão é preenchida. Depois roda `router.refresh()`;
  - o painel fecha com "Fornecedor cadastrado. Complete contato e plantão em Fornecedores quando puder.", com link.
- **O que o usuário digitou na cotação não se perde.** É o mesmo componente e o mesmo estado.
- **Componente novo `SeletorComBusca`** (`src/components/seletor-com-busca.tsx`, cliente):
  - `role="combobox"` com `aria-expanded` e `aria-controls`;
  - `listbox` com grupos;
  - setas, Enter e Esc;
  - opção de ação no fim (`acao?: { rotulo; aoEscolher(texto) }`);
  - sem biblioteca;
  - também usado no filtro de tarefas (§6.2).

### 9.5 Tela de comparação (aba "Comparação de fornecedores", `analises.tsx:34-100`)

A tabela de hoje dá lugar a **um bloco por item cotado**, com as cotações **lado a lado**:
- **Layout:** cartões em `grid` com colunas de pelo menos 220 px. No celular, um embaixo do outro.
- **Cada cartão:** fornecedor (nome e cidade), valor na moeda, valor em reais, **Comissão**, **Desconto à vista**, **Custo líquido** e, ao lado, **Custo à vista**.
  - O custo líquido é `custoLiquido`: valor em reais × (1 − comissão) (`src/domain/precificacao.ts:136-140`). É o custo que o preço usa. Ajuda: "Valor em reais menos a comissão."
  - O custo à vista é `custoAVista`: o custo líquido × (1 − desconto à vista) (`precificacao.ts:142-147`). Ajuda: "Se a ECLAK pagar à vista." Sem desconto, igual ao líquido.
  - No rodapé do cartão fica "Escolhida" (`Badge` grafite) ou o botão "Escolher" (`escolherCotacao`, só com o orçamento editável, como hoje).
- **Menor custo líquido** (só com 2 ou mais cotações no item, C15):
  - borda de 2 px `terracota`, o número do custo líquido em `terracota` e o rótulo "Menor custo";
  - no empate, todas as empatadas ganham o destaque;
  - a função pura nova é `menoresCustosLiquidos(item): Set<cotacaoId>`, em `src/domain/precificacao.ts`, que não tem I/O.
- **Só para a gestão, no mesmo cartão:**
  - a marca "Base do preço" (o pior custo líquido, critério do servidor, `src/server/queries/viagens.ts:237-260`, ponto `ouro`);
  - na cotação base, venda e preço do item.
  - O rodapé com os três totais (linhas 91-97) continua.
- **Critério (C15):** o destaque e o preço falam do mesmo custo, o líquido. O preço usa o **pior** custo líquido do item; o destaque mostra o **menor**. O "Melhor custo" de hoje (linha 44) já usava o custo líquido. O custo à vista fica ao lado, sem destaque.
- **Visibilidade do custo líquido e do custo à vista:** aparecem para **todos os perfis**, por cotação (§12.9).
  - Os dois saem só de números que consultor e operacional já recebem e veem na aba Vendas: valor em reais, comissão e desconto (`vendas.tsx:296-299`, `queries/viagens.ts:207-221`).
  - Nenhum dado novo vai ao navegador deles. A conta roda no cliente com o domínio puro (`custosDaCotacao`, `vendas.tsx:22-29`, que perde o comentário "só com a camada estratégica").
  - Continuam só da gestão: a marca "Base do preço", a venda e o preço do item e os totais.

## 10. Perfis

| O quê | Diretor | Fin. estratégico | Fin. operacional | Consultor | Operacional |
|---|---|---|---|---|---|
| Tela inicial | Visão geral | Visão geral | Lançamentos | Viagens | Viagens |
| Lista de viagens, filtros e grupos | sim | sim | sim | sim | sim |
| Preço e margem na lista | sim | sim | sim | não | não |
| Seletor de viagem em Tarefas | sim | sim | sim | sim | sim |
| Preço do pacote e preço de apresentação | sim | sim | sim | sim | sim |
| Margem líquida, compensação, custo fixo, Simulador | sim | sim | sim | não | não |
| Cotar, cadastrar fornecedor pelo atalho, escolher cotação | sim | sim | sim | sim | sim |
| Custo líquido, custo à vista e destaque na comparação | sim | sim | sim | sim | sim |
| Base do preço, preço do item, totais | sim | sim | sim | não | não |

Nenhuma action ou query muda de lista de perfis. `salvarCotacao`, `escolherCotacao` e `salvarFornecedor` seguem com `comPerfil([])`. As queries novas usam `exigirPerfil()`, porque devolvem só dados cadastrais.

## 11. Fronteiras com as outras etapas (contratos)

- **Etapa 2 (acesso financeiro e venda dividida):**
  - esta etapa põe "Fechamento da venda" em Comercial e não mexe em `/vendas`. A Etapa 2 tira `/vendas` de todos os perfis e troca o item por "Propostas" → `/propostas`, para os cinco perfis (C4 de lá). Muda só a linha `shell.tsx:19` e `podeFecharVenda` (`viagens/[id]/page.tsx:138`);
  - o status do grupo "Vendida" é o que `listarOrcamentos` devolver. Para consultor e operacional, a Etapa 2 troca para Vendida, Em viagem ou Concluída (`statusOperacionalDaViagem`, §6.5 de lá). A gestão continua com Recebendo e Conciliada;
  - a caixa "Incluir concluídas" (`encerradas=1`) filtra por `conciliada_em` no servidor e serve aos dois lados (C14);
  - a tela inicial do fin_operacional é Lançamentos (C11), e não a "Vendas a completar" da Etapa 2;
  - **Lacuna das versões que não passam pelo envio:** a volta ao Diretor por forma diferente e o ajuste do Diretor (§13). Se a conferência do financeiro precisar de fornecedor em toda conta a pagar, a Etapa 2 recusa na venda o que o envio desta etapa não pegou;
  - a Etapa 2 conta com a migração `0064`. Esta etapa não tem migração e não disputa o número.
- **Etapa 3 (pré-cadastro):** dona de `/viagens/novo`. Esta etapa só troca o título para "Nova viagem" e mantém o botão "Nova viagem" apontando para essa rota.
  - O rascunho da Etapa 3 (§8.1 e item 1 da lista de contratos de lá) diz o mesmo e acrescenta o selo "Pré-cadastro" na coluna Cliente da lista. Não há conflito: o filtro e os grupos não dependem do cadastro do cliente.
  - Se a Etapa 3 precisar de um seletor de cliente com busca, o `SeletorComBusca` desta etapa serve.
- **Etapa 4 (negociação e V2, margem mínima):**
  - o cartão "Margem líquida" usa o `Semaforo` com `alvoPct` e `referenciaPct`. A Etapa 4 pode acrescentar `minimaPct` (15,000%, comparada com a margem final) sem mexer no layout;
  - o grupo de status da lista segue `GRUPOS_VIAGENS`. Um status novo de orçamento entra nessa constante e em `ROTULOS_STATUS_ORCAMENTO`;
  - a regra de fornecedor obrigatório, com o aéreo e o fornecedor excluído (C9), vale também para a V2 que troca fornecedor, porque passa pelas mesmas actions.
- **Etapa 5 (faturas):** sem contato.

## 12. Para o Mateus conferir (decisões do Claude, com o custo de trocar)

Decisões da segunda rodada que esta etapa aplica:

1. **C11. O fin_operacional abre em Lançamentos** (`/financeiro/lancamentos`), a ferramenta diária da Valeska. Diretor e fin_estrategico seguem em Visão geral (R7). Consultor e operacional abrem em Viagens.
   - *Custo de trocar:* um item em `perfis.ts:33` e um teste.
2. **C9. Fornecedor obrigatório também no aéreo**, e fornecedor excluído trava o envio. Só a taxa de roteiro automática fica isenta. O teste `tests/integracao/vendas.test.ts:248` (aéreo com `fornecedorId: null`) muda.
   - *Custo de trocar:* um filtro `tipo !== "Aéreo"` em `itensComCotacaoSemFornecedor` e um `refine` no schema, que precisaria saber o tipo do item.
3. **C10. Os três números seguem a versão** em `aguardando_aprovacao` e `aprovado` e o cálculo atual em `em_edicao` e `devolvido`. Assim batem com o PDF da proposta.
   - A decisão diz que a proposta já mostra o preço por forma. O código não confirma: o PDF mostra uma forma só (`proposta/page.tsx:118`). Mostrar as quatro formas ao consultor é, então, mostrar algo que ele hoje vê só enviando uma versão em cada forma. Aceito como preço de apresentação, porque é o que ele oferece ao cliente.
   - *Custo de trocar:* `opcoes` vazio para quem não é da gestão (uma condição na montagem); ou mostrar sempre o cálculo atual (tirar o ramo da versão).
4. **C14. Conciliadas fora da lista por padrão**, com a caixa "Incluir concluídas" (`encerradas=1`). O consultor vê todas as viagens por padrão, porque o sistema não separa viagens por consultor (HANDOFF §6, 5b item 17). Quem marca e desmarca a caixa consegue deduzir quais estão conciliadas; é aceito (Etapa 2, C13).
   - *Custo de trocar:* o padrão de `filtroDaListaDeViagens`, por perfil.
5. **C15. O destaque laranja usa o custo líquido**, o mesmo que o preço usa, com o custo à vista ao lado. Os dois aparecem para todos, por cotação.
   - *Custo de trocar:* a função pura e uma classe.

Decisões do desenho:

6. **Viagens sai de "Operação" e fica só em "Comercial".** O item em duas áreas faria a aba ativa ser sempre a primeira (`shell.tsx:93`), o que confunde.
   - **Efeito colateral:**
     - `/viagens/<id>/tarefas`, `/roteiro` e `/dailies` casam com a área pelo prefixo `/viagens` (`shell.tsx:65-67`, `93`);
     - depois da mudança, essas telas acendem "Comercial" e mostram o submenu dele, e não mais "Operação".
     - A trilha **Viagem · Roteiro · Tarefas · Dailies** da 5a continua na página, mas a aba de cima muda.
     - Aceitei isso porque são páginas da viagem.
   - *Custo de trocar:* voltar uma linha em `areas`. Para manter Operação acesa nessas três telas, basta uma regra de área ativa por sufixo em `ativo()` ou na escolha de `casada`, umas poucas linhas.
7. **Grupos pelos 5 status do orçamento,** com o status derivado só como etiqueta dentro de "Vendida". Os 4 status derivados não viraram grupos.
   - *Custo de trocar:* `GRUPOS_VIAGENS` e `agruparViagens`, ambos puros.
8. **Escolher uma viagem em Tarefas muda a visão para "Todas".** "Minhas" com viagem mostraria só uma parte das tarefas dela.
   - *Custo de trocar:* tirar `visao=todas` do link do seletor.
9. **Custo líquido e custo à vista visíveis para consultor e operacional na comparação** (só por cotação, sem totais, base do preço ou preço do item). Eles saem de números que eles já digitam e veem.
   - *Custo de trocar:* para mostrar só o destaque laranja sem os números, uma condição no cartão.
10. **O cadastro rápido pede só nome, tipos, modalidade, cidade e comissão.** Contato, plantão e observações ficam para depois, no cadastro.
    - *Custo de trocar:* mostrar o formulário inteiro no painel, reaproveitando os campos de `fornecedores/formulario.tsx`.
11. **O laranja vai no preço de apresentação** (o que o cliente vê), e não no preço do pacote.
    - *Custo de trocar:* uma classe.
12. **Período por sobreposição** com a viagem, e não por "início dentro do período".
    - *Custo de trocar:* duas condições na query.
13. Já valem e estão aqui para conferir: **P2** (o consultor e o operacional não veem margem; *custo:* acrescentar o cartão para eles e mandar `margemLiquidaPct` em `referencia`), **P3** (só tela; mudar a fórmula exigiria nova validação contra a planilha v7 e o caso Itália) e **P6** (lista agrupada; o kanban reaproveita `agruparViagens` como colunas).

## 13. Abordagens

**Como garantir o fornecedor na cotação**
1. **Escolhida: schema, action e recusa no envio, sem mudar o banco.**
   - Cobre toda escrita, porque o banco só é alcançado pelo servidor e o RLS bloqueia o resto.
   - Mantém a taxa automática e as cotações antigas funcionando.
   - Nenhum novo envio leva cotação sem fornecedor.
   - **Limite:** uma versão enviada antes da etapa ainda pode ser aprovada e vendida com cotação sem fornecedor, que é o caso do Paris no seed.
   - A volta ao Diretor por forma diferente (`src/server/actions/vendas.ts:387`) e o ajuste do Diretor (`aprovacoes.ts:412`) criam versões sem passar por `enviarParaAprovacao`. Por isso a recusa não os cobre.
   - Se isso importar, quem fecha a lacuna é a Etapa 2 (§11).
2. **Gatilho `BEFORE INSERT OR UPDATE OF fornecedor_id`,** que recusa nulo quando o item não é automático.
   - Garante no banco, mas o seed de Paris (`seed-orcamentos.ts:65-67`) precisaria de fornecedores, e o caso "cotação antiga" deixaria de existir localmente.
   - Fica como reforço, se o Mateus quiser: é uma migração `0064` e não quebra as actions.
3. **CHECK, com ou sem `NOT VALID`.** Descartado em §9.1: quebra a taxa automática e o "Escolher" das cotações antigas.
4. **Coluna `automatica` em `cotacoes` + CHECK.** Duplica um dado do item e tem o mesmo problema do `NOT VALID` nas cotações antigas.

**Atalho "Cadastrar fornecedor"**
1. **Escolhida: painel dentro do formulário da cotação,** com a mesma action. O estado do formulário (`useState` no `Painel`) não se perde e não há ida e volta.
2. Ir para `/fornecedores/novo?voltar=/viagens/<id>&item=<id>` e voltar com `?fornecedor=<id>`. Perde o que foi digitado, a menos que se guarde no navegador. Exige aceitar só caminhos internos no `voltar` e mexe em `FormularioFornecedor` (que hoje vai para `/fornecedores`, linha 44).
3. Abrir o cadastro em nova aba e atualizar a lista ao voltar. É simples, mas o usuário precisa achar e escolher o novo fornecedor sozinho.

**Lista de viagens**
1. **Escolhida: agrupada por status, com filtros na URL** (P6).
2. Kanban em colunas: mais largo que a tela com 5 colunas e tabelas, ruim em 390 px. Fica para depois.
3. Lista plana com filtro de status: não dá a leitura de quadro que o Augusto pediu.

**Preço do pacote para quem não é da gestão**
1. **Escolhida: campos novos em `referencia`,** montados no servidor pela mesma conta.
2. Calcular no navegador: impossível sem regras e custos, que são camada estratégica.
3. Uma query nova só para os três números: duplicaria `obterPrecificacao`.

## 14. Testes e verificação

**Domínio** (`tests/domain`):
- `perfis.test.ts`: consultor e operacional com `/viagens` como primeira rota; fin_operacional com `/financeiro/lancamentos`; diretor e fin_estrategico com `/visao-geral`. Os outros testes de acesso não mudam.
- `viagens.test.ts`:
  - `agruparViagens`, com ordem dos grupos, ordem por início e código, e grupos vazios;
  - `filtroDaListaDeViagens`, com uuid inválido, data inválida e `de > ate` ignorados, e `encerradas` padrão desligado.
- `precificacao.test.ts`: `menoresCustosLiquidos`, com empate, item de uma cotação, desconto à vista que não muda o vencedor e moeda estrangeira por `valorBrl`.
- `aprovacoes.test.ts`: `itensComCotacaoSemFornecedor`, em que o item automático não conta, o aéreo conta e o fornecedor excluído conta.
- Mapa `TipoItem → TipoServico` e a ordem dos fornecedores do seletor.

**Integração** (`tests/integracao`):
- `listarOrcamentos`:
  - por consultor;
  - por período (sobreposição nas bordas);
  - com e sem conciliadas;
  - combinado com busca;
  - sem filtro, o resultado é igual ao de hoje, garantia do chat.
- `consultoresDasViagens`, que inclui usuário inativo.
- `listarTarefas` com `viagem` por código (o link antigo) e por nome do cliente sem acento. `viagensComTarefas` só traz vendidas com tarefa.
- `obterPrecificacao`, como consultor e como operacional:
  - `estrategico` ausente;
  - `referencia` com exatamente as chaves `forma`, `precoCliente`, `porPessoa`, `precoPacote`, `taxaServico`, `opcoes`, `origem` e `numeroVersao`, e cada opção só com `rotulo`, `precoPacote`, `precoCliente` e `porPessoa`;
  - com a viagem em `aguardando_aprovacao` e em `aprovado`, os números são os da versão (os mesmos de `obterProposta`) e `opcoes` vem vazio; em `em_edicao`, são os do cálculo atual;
  - nenhuma chave com margem, imposto, taxa da forma, compensação ou custo;
  - `precoPacote` igual ao `preco` da gestão.
- `salvarCotacao`:
  - sem fornecedor recusa com o campo `fornecedorId`, na criação e na edição de uma cotação antiga;
  - com fornecedor excluído devolve `FORNECEDOR_NAO_ENCONTRADO`;
  - a taxa automática continua nascendo sem fornecedor.
- `escolherCotacao` e `removerCotacao` em cotação antiga sem fornecedor (inserida direto no teste) continuam funcionando.
- `enviarParaAprovacao` recusa com a mensagem e a lista de serviços, também para o aéreo e para o fornecedor excluído depois de cotado. Sem nada disso, envia como hoje.
- `salvarFornecedor` pelo atalho grava a auditoria como no cadastro.
- **Testes que mudam por causa do fornecedor obrigatório:**
  - os helpers que chamam `salvarCotacao` sem `fornecedorId`: `tests/helpers/venda.ts:57`, `tests/integracao/viagens.test.ts:74`, `aprovacoes.test.ts:59` e `vendas.test.ts:68`. Todos passam a criar ou receber um fornecedor (o helper `fornecedor()` de `tests/helpers/venda.ts:44` já existe);
  - `vendas.test.ts:386-387` (espera `VENDIDA` sem fornecedor) passaria a receber a falha de validação, porque o `safeParse` roda antes da trava. Esses testes ganham um fornecedor;
  - o `vendas.test.ts:248` (aéreo sem fornecedor) passa a esperar a recusa (C9).

**Na tela** (build local, dados do seed), em 1440 px e 390 px de largura, sem erros no console:
- `/` como cada um dos cinco perfis;
- `/viagens` com cada filtro e com a URL compartilhada;
- `/tarefas` escolhendo a Família Ribeiro pelo nome;
- a viagem em cotação como consultor (dois cartões; conferir no HTML, por "Ver código-fonte", que não há margem) e como Diretor (três cartões, detalhamento e Simulador recolhido);
- a cotação nova com o atalho de fornecedor, sem perder o valor digitado;
- a comparação com o destaque laranja;
- o orçamento de Paris (seed), com "Sem fornecedor" e a recusa no reenvio.

## 15. O que fica para quem implementa

- Os nomes internos.
- A divisão em arquivos, no padrão das fatias: `src/domain`, `src/server/{actions,queries}`, `src/app/(app)` e `src/components`.
- Os textos de erro e de ajuda não citados aqui, no tom dos existentes.
- O desenho fino dos cartões e do seletor dentro do estilo atual.
- Atualizar `docs/HANDOFF.md`:
  - §4 (perfis e tela inicial);
  - §5 (esta etapa);
  - §6, marcando como superada a decisão "Clientes é a tela inicial de todos os perfis" e acrescentando as decisões de §12.

## 16. Perguntas em aberto

As cinco perguntas do primeiro desenho foram respondidas na segunda rodada: o aéreo (C9), a primeira tela do fin_operacional (C11), o filtro do consultor e as conciliadas (C14) e o custo do destaque (C15). Não sobra pergunta que mude o que se constrói nesta etapa.

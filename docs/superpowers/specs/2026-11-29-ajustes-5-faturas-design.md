# Ajustes 5: Central de faturas e notas, complementos (desenho)

Data: 29/11/2026 · Base: `main` (com as fatias 4a a 6c, 5b e o agente do chat; última migração `0063`) · Pauta: `docs/ajustes-call-2026-11-27.md` item 11 · Desenho original: `docs/superpowers/specs/2026-11-22-fatia-4-financeiro-design.md` §6.4 e §6.5 · Protótipo: `eclak-mockup/src/app/{faturas,notas-fiscais}/page.tsx` · Branch prevista: `claude/ajustes-5-faturas`, a partir de `main` **depois** das etapas 2 e 3 (ordem de construção 1, 2, 3, 5, 4).

Pedido da call (27/11/2026): o Augusto gostou da fila "Vendas para faturar"; a Valeska precisa das faturas emitidas centralizadas; tudo fica guardado para consulta de longo prazo. A pauta foi levantada na fatia 3b e trata o item como "a fazer na fatia 4". **A 4a e a 4b já entregaram quase tudo** (§1.1). Esta etapa é pequena e cobre só o que a call acrescentou.

Decisões do Mateus que tocam esta etapa:
- **D1 (venda nasce no aceite):** a venda chega sem os dados da fatura (nome e documento) e com vencimentos provisórios. **A fatura não pode ser emitida antes de o financeiro marcar a venda como conferida.** A etapa 2 cria a conferência e a regra; esta etapa mostra o bloqueio na fila (§4).
- **Fatura começa em 1405:** já decidido no HANDOFF e já implementado (contador travado). Não há o que decidir.

Decisões do Mateus da segunda rodada (29/11/2026):
- **M2:** a fatura também espera o CPF do titular e o passaporte de todos os passageiros. É o motivo `dados_para_faturar` da etapa 3. Aqui a fila mostra o motivo e o detalhe do que falta.
- **M4 (nome ou documento errados):** corrige e reemite no **mesmo número**. Esta etapa cria a action de correção (§6.6). `retratoMudou` compara nome, documento, parcelas e total, e a fatura fica "desatualizada". Cancelar fica para erro de verdade, e o número cancelado nunca volta.

Decisões do Claude que esta etapa aplica (a conferir, §9):
- **C1:** a etapa 2 é dona da regra e da recusa na emissão e na reemissão. Esta etapa é dona da **tela** da fila: layout, textos e cabeçalho.
- **C5:** cancelar fatura é permitido aos três perfis financeiros, mesmo em viagem conciliada, porque não mexe em dinheiro. A venda volta à fila, e `desfazerConferencia` passa a olhar só a fatura ativa.
- **C17:** hoje não existem links `?id=` para a fatura a partir da viagem nem da lista de lançamentos. Esta etapa os cria.

## 1. Intenção

Fechar o que falta na tela Faturas para ela servir de arquivo da Valeska:
- na fila, dizer **por que** uma venda ainda não pode ser faturada (venda a completar, faltam dados para faturar, negociação a conferir), com o detalhe do que falta, e levar até onde se resolve;
- achar qualquer fatura antiga por número, cliente, código da viagem e período;
- baixar o PDF com um nome de arquivo que identifica a fatura;
- corrigir nome ou documento de uma fatura e reemitir no mesmo número (M4);
- cancelar uma fatura com motivo e auditoria, sem apagar nada e sem reaproveitar o número, quando ela não deve mais valer;
- chegar à fatura a partir da viagem e da lista de lançamentos.

Nas notas fiscais, a mesma busca do arquivo (número e código da viagem, além do destinatário) e o PDF a um clique na lista.

### 1.1 O que já está pronto (não pedir de novo)

| Pedido da call | Situação na `main` | Onde |
|---|---|---|
| Fila "Vendas para faturar" | **Pronta.** Vendas sem fatura, da mais antiga para a mais nova, com viagem, cliente, nome da fatura, data do aceite, forma e 1º vencimento, total e o botão "Emitir fatura". | `src/server/queries/faturas.ts:36` (`vendasParaFaturar`), `src/app/(app)/financeiro/faturas/page.tsx:48-72` |
| Emissão numerada sem buracos | **Pronta.** Contador de uma linha (`faturas_contador`) lido com `for update` depois de `travarViagem`; rollback não consome número; número único; três emissões simultâneas dão 1405, 1406 e 1407 (testado). | `src/server/financeiro/faturas.ts:82-99`, `src/server/db/schema/financeiro.ts:150-173`, `tests/integracao/faturas.test.ts:76-109` |
| Começar em 1405 | **Pronto.** O Diretor ajusta o próximo número em Admin › Parâmetros só enquanto não há fatura; depois só avança. | `src/server/actions/faturas.ts:66-84`, `src/app/(app)/admin/parametros/numeracao-faturas.tsx` |
| Retrato fixo e reemissão | **Pronta.** Cada emissão grava `faturas_versoes.dados` (nome, documento, viagem, total, forma, parcelas, canceladas). Mudou parcela: "Fatura desatualizada" e "Reemitir" com o **mesmo número** (versão 2, 3…). Versões antigas continuam abertas para impressão. | `src/server/financeiro/faturas.ts:104-125`, `src/domain/faturas.ts:19-24` |
| Lista de faturas emitidas | **Pronta, sem busca.** Todas as faturas, da maior para a menor, com detalhe ao lado (totais, recebido, versões, cronograma com a situação de hoje). | `src/server/queries/faturas.ts:91-130`, `page.tsx:74-194` |
| Impressão | **Pronta.** Página de impressão A4 com "Imprimir / salvar em PDF" (o navegador gera o PDF); aviso de desatualizada também no papel. Layout provisório do protótipo até chegar o modelo `FATURA_1405`. | `src/app/(app)/financeiro/faturas/[id]/imprimir/page.tsx` |
| Número da fatura na lista de lançamentos | **Pronto.** A parcela mostra "Fatura 1405" e a busca da lista acha pelo número. | `drizzle/0054_view_vinculos.sql:18,27`, `src/server/queries/financeiro.ts:162`, `src/app/(app)/financeiro/lancamentos/lista.tsx:386` |
| Notas fiscais | **Prontas.** Cadastro (número, emissão, competência, valor, destinatário, CPF/CNPJ validado, fornecedor ou cliente, viagem opcional, observação), PDF anexo no Storage privado (URL assinada de 60 s), cancelar com motivo (não apaga), filtros período e destinatário, 50 por página. | `src/server/db/schema/notas-fiscais.ts`, `src/server/actions/notas-fiscais.ts:118-145`, `src/server/queries/notas-fiscais.ts:32-63`, `src/app/(app)/financeiro/notas-fiscais/` |
| Nada apagado | **Pronto** para notas (cancelada fica, marcada) e anexos (`excluido_em`, o objeto fica no Storage). Fatura nunca é apagada nem renumerada (`onDelete: "restrict"`). | `src/server/actions/anexos.ts:123-145` |
| Acesso | **Pronto.** Faturas e notas só para Diretor e financeiros (`PERFIS_FINANCEIRO`), nas queries e nas actions. | `src/domain/perfis.ts:9`, todas as funções citadas acima |

**O que falta (o delta desta etapa):** a tela da razão de bloqueio na fila (a regra e a recusa são da etapa 2); busca, filtros e paginação no arquivo de faturas; nome de arquivo do PDF; correção de nome e documento com reemissão (M4); cancelamento de fatura (hoje **não existe**: nenhuma action, nenhuma coluna); links para a fatura na viagem e na lista de lançamentos (hoje **não existem**: `viagem-vendida.tsx:691` mostra só o nome da fatura, e `lancamentos/lista.tsx:386` só o texto "Fatura 1405"); busca por número e viagem nas notas e PDF direto na lista.

## 2. Não-objetivos e anti-objetivos

**Não-objetivos:**
- Gerar o PDF no servidor e guardá-lo (§5.3: fica para quando o modelo `FATURA_1405` chegar).
- Layout final da fatura (aguarda o modelo).
- Ligar a nota fiscal a uma fatura (a nota já se liga à viagem, e a viagem tem uma venda com uma fatura ativa).
- Colunas da `PLANILHA NOTAS FISCAIS.xlsx` (não recebida).
- Desfazer o cancelamento de uma fatura (o número fica queimado; quem cancelou por engano emite outra).
- Enviar a fatura por e-mail ou WhatsApp.
- Aviso automático "venda conferida sem fatura há N dias" na central de avisos (fácil depois, se a Valeska pedir).
- Cancelamento da venda (não existe no sistema; continua fora).

**Anti-objetivos (falha mesmo que "funcione"):**
- Número de fatura reaproveitado, pulado ou repetido.
- Fatura emitida ou reemitida de venda bloqueada por qualquer motivo da etapa 2 (venda a completar, dados para faturar, negociação a conferir), mesmo por POST direto na action.
- Uma venda com duas faturas ativas ao mesmo tempo.
- **Parcela duplicada na lista de lançamentos, no fluxo de caixa, nos relatórios ou na conciliação** porque a venda tem uma fatura cancelada e outra ativa (a view `lancamentos_financeiros` junta `faturas` por `venda_id`). O DRE das viagens lê `margemReal`, não a view, e não é afetado.
- Fatura cancelada sumindo do arquivo, ou cancelada sem motivo e sem quem e quando.
- Fatura com nome ou documento corrigidos depois da emissão sem aviso de desatualizada.
- Correção de nome ou documento que gera número novo. O número só muda quando a fatura é cancelada.
- Consultor ou operacional vendo a fila, o arquivo ou a razão do bloqueio.

## 3. Restrições

As do HANDOFF §4: `comPerfil` primeiro em toda Server Action; `exigirPerfil(...PERFIS_FINANCEIRO)` em toda query; auditoria na mesma transação; `travarViagem` antes de tocar fatura e contador (ordem viagem → fatura → contador, a de hoje); "hoje" em Cuiabá; datas ISO; erros de banco logados só com o código; nada apagado; enum novo em migração própria (aqui não há enum novo); migração de view copia a versão vigente inteira; marca (azul dominante, laranja só destaque, ouro no lugar de vermelho, sem emoji). Números de migração: o próximo livre na hora de construir (as etapas 2 e 3 vêm antes e também criam migrações).

## 4. Fila "Vendas para faturar": razão do bloqueio

### 4.1 Contrato com as etapas 2, 3 e 4

Esta etapa **não define** quando uma venda pode ser faturada: só lê (C1). O contrato é o da etapa 2 (`2026-11-29-ajustes-2-acesso-financeiro-venda-design.md` §6.8), que é a fonte. Aqui ficam só os nomes que esta etapa lê:

```ts
// src/domain/faturas.ts (etapa 2 cria; etapa 3 acrescenta "dados_para_faturar"; etapa 4, "negociacao_a_conferir")
export type MotivoBloqueioFatura = "venda_a_completar" | "dados_para_faturar" | "negociacao_a_conferir";
export type BloqueioFatura = { motivo: MotivoBloqueioFatura; detalhe: string | null };
export const ROTULO_BLOQUEIO_FATURA: Record<MotivoBloqueioFatura, string>;
// "Venda a completar", "Faltam dados para faturar", "Negociação a conferir"
export function mensagemDoBloqueio(b: BloqueioFatura): string;
export type SituacaoParaFaturar = {
  conferidaEm: Date | null;            // etapa 2
  faturaNome: string | null;           // etapa 2
  faturaDocumento: string | null;      // etapa 2
  faltas: FaltasParaFaturar;           // etapa 3
  negociacaoAConferir: number | null;  // etapa 4
};
export function motivosParaNaoFaturar(s: SituacaoParaFaturar): BloqueioFatura[]; // [] = pode faturar
```

- A leitura é `motivosDasVendas` (`src/server/financeiro/faturas.ts`, etapa 2), o único caminho, usado pela fila e pelos núcleos.
- **A recusa já está nos dois núcleos** desde a etapa 2: `emitirFaturaNa` e `reemitirFaturaNa` devolvem `falha(mensagemDoBloqueio(b[0]))` depois de `travarViagem` e antes de gravar. Esta etapa não acrescenta recusa. Só confere, com teste, que as duas existem.
- **Rótulos e mensagens:** esta etapa usa o mapa único da etapa 2 e não escreve outro texto para o mesmo motivo.
- **Dados nulos (D1):** com a etapa 2, `vendas.fatura_nome` e `vendas.fatura_documento` deixam de ser sempre texto (hoje `notNull` e CHECK em `src/server/db/schema/vendas.ts:46-48,62`). O que hoje assume texto:
  - `retratoDaVenda` (`src/server/financeiro/faturas.ts:37-73`): só é chamado depois da recusa, então recebe texto; a etapa 2 mantém uma conferência explícita (`throw` se nulo, que nunca deve acontecer).
  - `DadosFatura.nome` e `.documento` (`schema/financeiro.ts:176-189`): **continuam `string`** (o retrato só nasce com os dados preenchidos).
  - `VendaParaFaturar.faturaNome` (`queries/faturas.ts:25`): passa a `string | null`; a tela mostra "a definir" em cinza.
  - A impressão usa `d.documento.length` (`imprimir/page.tsx:66`): lê o retrato, que nunca é nulo. Sem mudança.

### 4.2 Query

`vendasParaFaturar` (`src/server/queries/faturas.ts:36`), que a etapa 2 já fez devolver `bloqueios: BloqueioFatura[]`, `faturaNome: string | null` e `clienteId`, passa a:
- considerar "sem fatura" = sem fatura **ativa** (`faturas.cancelada_em is null` no `leftJoin`, §6), para a venda de uma fatura cancelada voltar à fila;
- trazer, quando houver, a última fatura cancelada da venda (número e data), para a linha da §4.3;
- ordenar: **prontas primeiro**, depois as bloqueadas; dentro de cada grupo, pela data do aceite (como hoje).

### 4.3 Tela (esta etapa é dona, C1)

No cartão "Vendas para faturar" (`page.tsx:48-72`), no lugar do selo simples da etapa 2:
- Cabeçalho do cartão: "N prontas · M aguardando".
- Linha pronta: igual a hoje, com "Emitir fatura".
- Linha bloqueada: no lugar do botão, um selo ouro por motivo, com o rótulo do mapa único, o detalhe embaixo (quando houver) e um link para onde se resolve:
  - "Venda a completar" → `/viagens/<viagemId>`, no bloco "Venda a completar" da etapa 2;
  - "Faltam dados para faturar" (por exemplo, "Falta o passaporte de 2 passageiros") → `/clientes/<clienteId>`, onde ficam os documentos (etapa 3);
  - "Negociação a conferir" → a lista de negociações da etapa 4. A etapa 4 é construída depois desta e acrescenta o link; até lá o motivo não existe.
- Coluna "Fatura em nome de": "a definir" em cinza quando nula.
- Linha de fatura cancelada que voltou à fila: texto pequeno "Fatura <n> cancelada em <data>" abaixo da viagem, para a Valeska saber que é a segunda emissão.

## 5. Arquivo de faturas

### 5.1 Busca, filtros e paginação

Hoje `listarFaturas()` (`queries/faturas.ts:91`) não tem filtro nem paginação e a página carrega todas.

- `filtroFaturasSchema` (domínio, no molde de `filtroNotasSchema`, `src/domain/notas-fiscais.ts:65-71`) e `filtroFaturasDaUrl(params)`:
  - `busca` (até 100): número (só dígitos → `numero = n`), código da viagem (trecho, no formato `ECL-NNNN-NN` montado como na view 0054:10-11) ou cliente (trecho, sem acento e sem caixa, em `clientes.grupo` **e** no nome do retrato `dados->>'nome'`);
  - `de`, `ate` (opcionais): pela data da **primeira emissão** em Cuiabá, `(faturas.emitida_em at time zone 'America/Cuiaba')::date`, pontas incluídas. **Padrão: sem período** (o arquivo abre com todas, da mais nova para a mais antiga);
  - `situacao`: `emitidas` (padrão) | `desatualizadas` | `canceladas` | `todas`;
  - `pagina` (50 por página, como as notas).
- `listarFaturas(filtro)` devolve `{ linhas, totalLinhas }`; `desatualizada` continua calculada na leitura, só para as linhas da página (canceladas: sempre `false`).
- `situacao` ganha também `desatualizadas`: lê a última versão de todas as ativas que passam nos outros filtros, calcula `retratoMudou` em TS e pagina o resultado em memória.
- Topo do arquivo: contador "N desatualizadas" (sobre todas as ativas), com link para `situacao=desatualizadas`. O volume da ECLAK (centenas de faturas por ano) permite ler a última versão de todas as ativas; se crescer, vira coluna gravada.
- Índice novo: `faturas (emitida_em)`.

### 5.2 Tela

`/financeiro/faturas` ganha duas abas na URL (`?aba=fila` padrão, `?aba=arquivo`):
- **Para faturar (N):** o cartão da §4.3.
- **Arquivo:** barra de filtros (Buscar, Período de/até, Situação) e o mesmo mestre-detalhe de hoje (lista à esquerda, detalhe à direita), com paginação. A fatura cancelada aparece na lista com o selo "Cancelada" (ouro) e o número em cinza, sem riscar (o número continua sendo a identidade dela).
- `?id=` continua abrindo uma fatura. Hoje só a própria página (`page.tsx:85`) e a impressão (`[id]/imprimir/page.tsx:31`) usam esse link.
- **Links novos para a fatura (C17):**
  - na viagem vendida, a linha "Aceite em … · fatura em nome de …" (`viagem-vendida.tsx:690-693`) ganha o texto "Fatura 1405", que leva a `/financeiro/faturas?aba=arquivo&id=<id>`. `obterViagemVendida` passa a devolver `venda.fatura: { id; numero } | null`, só a fatura ativa;
  - na lista de lançamentos, o texto "Fatura 1405" da parcela (`lancamentos/lista.tsx:386`) vira link para `/financeiro/faturas?aba=arquivo&busca=1405`. A view já expõe o número (`fatura_numero`, `drizzle/0054_view_vinculos.sql:18`) e, com o filtro da §6.2, só o da fatura ativa. Ela não precisa expor o número cancelado: quem procura uma cancelada usa o arquivo de faturas.
- Contador "Próxima fatura" no topo, como hoje.

### 5.3 PDF: imprimir × gerar e guardar

**Hoje:** a impressão do navegador é o PDF ("Imprimir / salvar em PDF"). A página **não define `<title>`**, então o navegador sugere um nome genérico.

**Escolhido: continuar com a impressão, com nome de arquivo e marca de cancelada.**
- `generateMetadata` na página de impressão, no molde do roteiro (`src/app/(app)/viagens/[id]/roteiro/imprimir/page.tsx:15-20`, `nomeArquivo` em `src/domain/roteiro.ts:232`): `FATURA_<numero>_<SOBRENOME>_<DESTINO>_<inicio>-<fim>`, igual ao nome do modelo que a ECLAK usa (`FATURA_1405_ANGELOTHUM_ITALIA_…`). Versão maior que 1 ganha `_V<n>` no fim. O sobrenome é o último nome do **nome da fatura** do retrato. Generalizar `nomeArquivo` para aceitar o prefixo `FATURA_<n>` (ou uma função irmã no domínio de faturas).
- Botão no detalhe passa a "Baixar PDF" (abre a impressão, que já tem "Imprimir / salvar em PDF").
- O retrato é imutável: imprimir a versão 1 daqui a cinco anos reproduz os mesmos dados. A única coluna que muda é "Situação em <hoje>" das parcelas, que é proposital (o papel diz a data).

**Por que não gerar no servidor agora:** exige um gerador que não está no projeto (`package.json` só tem `unpdf`, que lê PDF), Chromium no Railway ou um segundo layout em `@react-pdf`, um dono novo nos anexos, e seria refeito quando o modelo `FATURA_1405` chegar. Fica para essa hora (ver Perguntas).

## 6. Cancelamento de fatura

Hoje **não existe**: `faturas` não tem situação, nem motivo (`schema/financeiro.ts:159-173`), e não há action. O desenho da 4a previa "se existir cancelamento da venda, a fatura fica cancelada com o número preservado" (`2026-11-22-fatia-4-financeiro-design.md:105`).

### 6.1 Dados (uma migração)
- `faturas`: `cancelada_em timestamptz null`, `cancelada_por uuid null → usuarios`, `motivo_cancelamento text null`; CHECK `faturas_cancelamento`: os três nulos ou os três preenchidos; CHECK de motivo com 5 a 500 caracteres.
- Trocar `faturas_venda_unico` (`unique(venda_id)`, `schema/financeiro.ts:172`) por **índice único parcial** `faturas_venda_ativa_unico on (venda_id) where cancelada_em is null`: no máximo uma fatura ativa por venda.
- **`faturas_numero_unico` fica como está:** o número cancelado continua ocupado para sempre. (As notas fazem o contrário, e de propósito: o número da nota vem de fora e cancelar libera o número para corrigir um cadastro errado, `src/server/db/schema/notas-fiscais.ts:37`. A fatura é numerada pelo sistema; reaproveitar o número faria dois documentos diferentes com o mesmo número no arquivo e nas mãos do cliente.)
- O contador não muda.

### 6.2 Quem lê "uma fatura por venda" e passa a filtrar a ativa
| Onde | Hoje | Passa a |
|---|---|---|
| View `lancamentos_financeiros`, `LEFT JOIN faturas fa ON fa.venda_id = ve.id` (`drizzle/0054_view_vinculos.sql:27`) | uma linha por venda | `… AND fa.cancelada_em IS NULL`. **Migração nova copiando a versão vigente da view inteira**: a da etapa 2, que acrescenta `cliente_grupo`, o `coalesce` de `pessoa` e a coluna `venda_a_completar` (spec da etapa 2, §5.2). Esta versão mantém os três. Sem isso, a venda com fatura cancelada e outra ativa duplica as parcelas em todos os leitores da view: a lista de lançamentos (`queries/financeiro.ts`), o fluxo de caixa (`queries/caixa.ts`), os relatórios (`queries/paineis.ts`), a conciliação (`financeiro/conciliacao.ts`), os avisos financeiros (`avisos/financeiros.ts`) e as baixas (`financeiro/baixas-viagem.ts`). A 0054 é a versão vigente; as migrações de view anteriores (0021 a 0045) foram substituídas por ela. |
| `vendasParaFaturar` (`queries/faturas.ts:56-57`) | `isNull(faturas.id)` | só a fatura ativa conta |
| `emitirFaturaNa`, conferência `existente` (`financeiro/faturas.ts:86-87`) | qualquer fatura da venda | só a ativa |
| `listarFaturas`, `obterFatura` | — | devolvem `canceladaEm`, `canceladaPor` (nome), `motivoCancelamento` |
| `desfazerConferencia` (etapa 2), recusa "Fatura <número> emitida" | qualquer fatura da venda | só a ativa (C5): a venda de uma fatura cancelada pode ter a conferência revista |
| `obterViagemVendida`, `venda.fatura` (novo, §5.2) | — | só a ativa |

**Contrato com a etapa 4 (construída depois desta) e com qualquer migração futura da view:** toda nova versão de `lancamentos_financeiros` copia a desta etapa e mantém `fa.cancelada_em IS NULL` no `LEFT JOIN faturas`. O teste de "não duplica" (§11) é a guarda: se ele quebrar, a view perdeu o filtro.

### 6.3 Regras
- **Action `cancelarFatura(faturaId, motivo)`** em `src/server/actions/faturas.ts`, `comPerfil([...PERFIS_FINANCEIRO])`; núcleo `cancelarFaturaNa(tx, usuarioId, faturaId, motivo)` em `src/server/financeiro/faturas.ts`: `travarViagem` → fatura `for update` → recusa se já cancelada ("Fatura já cancelada") → grava os três campos → auditoria (`tabela: "faturas"`, `acao: "alterar"`, antes `{ canceladaEm: null }`, depois `{ canceladaEm, canceladaPor, motivoCancelamento }`), na mesma transação.
- **Não mexe em dinheiro:** parcelas, baixas e recebimentos continuam como estão (a fatura é o documento, não o recebível). Pode cancelar com parcelas já recebidas; a próxima fatura mostra a situação delas.
- **Viagem conciliada também cancela** (C5). O núcleo usa `travarViagem`, como a emissão, e não `naViagemVendidaNa`, que recusa conciliada. A venda volta à fila; a nova emissão continua sujeita aos bloqueios da etapa 2.
- **A venda volta à fila** e pode receber outra fatura, com o **próximo número** do contador (o cancelado não volta).
- **Fatura cancelada:** não reemite ("Fatura cancelada não pode ser reemitida"), não aparece como desatualizada, continua no arquivo e imprime com a faixa "CANCELADA em <data> · Motivo: <motivo>" em ouro, também no papel (como o aviso de desatualizada, `imprimir/page.tsx:37-42`).
- **Reemissão é o caminho para dados mudados** (mesmo número): parcelas, total, nome ou documento (M4, §6.4 e §6.6). Cancelar é para erro de verdade, quando o documento não deve mais valer: emitida por engano, ou de uma venda que não devia ter fatura.
- Sem desfazer.

### 6.4 "Desatualizada" passa a olhar nome, documento e total
Hoje só compara parcelas (`parcelasMudaram`, `src/domain/faturas.ts:19-24`), e `reemitirFaturaNa` usa a mesma função (`src/server/financeiro/faturas.ts:120`). Com a M4, o financeiro corrige nome e documento depois da emissão (§6.6); sem esta mudança, nada avisaria e a reemissão seria recusada com `MSG_JA_ATUALIZADA`.
- Nova função de domínio `retratoMudou(retrato, atual)`: **parcelas** (a regra de hoje) **ou nome ou documento ou total** diferentes (M4). `listarFaturas`, `obterFatura` e `reemitirFaturaNa` passam a usá-la. A mensagem do aviso passa a "os dados da venda mudaram depois da última emissão".
- **A forma não entra.** Pela C3 (etapa 2), a conferência não muda a forma, e o rótulo da forma no retrato não diverge. A etapa 4 acrescenta a forma a esta mesma função, porque a V2 pode trocar a forma.
- O fornecedor do cartão não está no retrato (`DadosFatura`, `schema/financeiro.ts:176-189`), então trocá-lo não deixa a fatura desatualizada.

### 6.5 Tela
- Detalhe da fatura ativa: "Corrigir nome ou documento" (§6.6) e o botão secundário "Cancelar fatura", ao lado de "Baixar PDF".
- "Cancelar fatura" abre o campo "Motivo do cancelamento" e o botão "Confirmar cancelamento", no molde do cancelamento da nota (`notas-fiscais/notas.tsx:365-371`). Texto de apoio: "O número <n> não será usado de novo. A venda volta para Vendas para faturar. Para corrigir nome ou documento, não cancele: corrija e reemita."
- Detalhe da cancelada: faixa ouro com quem, quando e o motivo; sem "Reemitir", "Corrigir" nem "Cancelar"; as versões continuam abertas.

### 6.6 Corrigir nome ou documento da fatura (M4)

**Action `corrigirDadosDaFatura(vendaId, { faturaNome, faturaDocumento })`** em `src/server/actions/faturas.ts`, `comPerfil([...PERFIS_FINANCEIRO])`. Núcleo `corrigirDadosDaFaturaNa(tx, usuarioId, vendaId, dados)` em `src/server/financeiro/faturas.ts`.
- **Validação:** as mesmas regras de nome e documento de `completarVendaSchema` (etapa 2), num `strictObject` só com os dois campos.
- **Ordem:** `travarViagem` → venda `for update`.
- **Recusas**, nesta ordem:
  1. venda não encontrada;
  2. venda a completar ("Venda a completar: corrija na conferência", porque a etapa 2 já cobre esse caso);
  3. nome e documento iguais aos de hoje ("Nada mudou").
- **Grava** `fatura_nome` e `fatura_documento` (só dígitos), com `auditarAlteracao` na mesma transação.
- **Não emite nem reemite sozinha.** Com fatura ativa, ela fica "Desatualizada" (`retratoMudou`, §6.4), e o detalhe mostra "Reemitir" com o mesmo número. A tela oferece "Salvar e reemitir", que chama as duas actions em sequência.
- **Viagem conciliada também corrige**, como o cancelamento (C5): não mexe em dinheiro.
- **Sem fatura ativa**, a correção também vale, para a venda conferida que ainda não foi faturada.
- **Fornecedor do cartão:** não entra. Ele não está no retrato, e `definirFornecedorCartao` (`src/server/actions/financeiro.ts:453`, núcleo `baixas-viagem.ts:573-599`) já deixa trocar o fornecedor da venda conferida enquanto não há repasse.
- **Onde aparece:** no detalhe da fatura ativa e, na ficha da viagem, na linha "Conferida por …" da etapa 2, como "Corrigir dados da fatura".
- **Contrato com a etapa 2:** `desfazerConferencia` continua recusando com fatura ativa. A mensagem dela aponta para esta action.

## 7. Notas fiscais: complementos

- **Busca:** o filtro "destinatário" (`filtroNotasSchema.destinatario`, `queries/notas-fiscais.ts:36`) vira "Buscar": trecho do **número**, do destinatário (sem acento e sem caixa, como hoje) ou do **código da viagem** ligada. O parâmetro antigo `?destinatario=` continua aceito (links salvos).
- **Período:** continua com o mês atual como padrão; ganha "Todo o período" (sem `de` e `ate`), para a consulta retroativa da Valeska.
- **PDF na lista:** a coluna "PDF" (`notas.tsx:175`) vira link quando há anexo: abre o mais recente pela URL assinada que já existe (`linkDoAnexo`, `src/server/actions/anexos.ts:151`). Sem anexo, "sem PDF" como hoje.
- **Viagem na lista:** quando a nota tem viagem, a linha mostra o código com link para `/viagens/<id>`.
- Cancelamento das notas: **sem mudança** (já tem motivo, auditoria e nunca apaga).

## 8. Perfis

Sem mudança: fila, arquivo, impressão, correção, cancelamento e notas só para `diretor`, `fin_operacional` e `fin_estrategico` (`PERFIS_FINANCEIRO`), em query e action. Consultor e operacional continuam sem `/financeiro` (`src/domain/perfis.ts:31-32`; a etapa 2 tira também `/vendas`). Corrigir e cancelar fatura: os mesmos três perfis que emitem (C5).

## 9. Para o Mateus conferir (decisões do Claude, com o custo de trocar)

Decisões da segunda rodada que esta etapa aplica:

1. **C1. A etapa 2 é dona da regra; esta etapa é dona da tela da fila.** Esta etapa não recalcula a regra nem acrescenta recusa.
   - Custo de trocar: a regra voltaria a ter dois donos.
2. **C5. Os três perfis financeiros cancelam, mesmo em viagem conciliada.** Cancelar não mexe em dinheiro, e a venda volta à fila.
   - Custo de trocar para só o Diretor: uma linha na action e no teste. Custo de recusar na conciliada: trocar `travarViagem` por `naViagemVendidaNa` no núcleo.
3. **C17. Links novos para a fatura** na viagem vendida e na lista de lançamentos, como texto. A view não expõe o número cancelado.
   - Custo de tirar: só tela.

Decisões do desenho:

4. **Correção de nome ou documento num núcleo próprio (M4),** que grava e deixa a fatura desatualizada. A reemissão continua um passo separado, com "Salvar e reemitir" como atalho na tela.
   - Custo de reemitir sempre junto: uma chamada a mais no núcleo, mas some a chance de revisar antes.
5. **A correção vale também em viagem conciliada**, pelo mesmo motivo do cancelamento.
   - Custo de recusar: trocar a trava, como no item 2.
6. **O fornecedor do cartão fica fora da correção**, porque não está no retrato e `definirFornecedorCartao` já cobre a troca.
   - Custo de juntar na mesma tela: só tela, chamando a action que já existe.
7. **`retratoMudou` sem a forma.** A C3 tirou a troca de meio da conferência. A etapa 4 acrescenta a forma.
   - Custo de comparar a forma já aqui: um campo, sem efeito até a etapa 4.
8. **Fatura cancelada devolve a venda à fila e a nova fatura recebe o próximo número.** Custo de trocar para "cancelar só sem nova emissão": pequeno (volta o `unique(venda_id)`, a view nem precisa mudar), mas a venda faturada por engano ficaria presa.
9. **O número cancelado nunca é reaproveitado** (ao contrário das notas). Trocar para reaproveitar: médio (o único vira parcial), e passa a haver dois documentos com o mesmo número; não recomendo.
10. **Sem desfazer cancelamento.** Acrescentar depois: pequeno (limpar os três campos, recusar se a venda já tem outra fatura ativa).
11. **PDF pela impressão do navegador, com nome `FATURA_<n>_<SOBRENOME>_<DESTINO>_<datas>`** e `_V<n>` a partir da versão 2; sobrenome do nome da fatura. Trocar o nome: uma função. Trocar para PDF gerado e guardado no servidor: grande (gerador, Chromium ou segundo layout, anexo novo), e melhor fazer junto com o modelo `FATURA_1405`.
12. **Fila com prontas primeiro**, depois as bloqueadas, cada grupo pela data do aceite. Trocar a ordem: uma linha.
13. **Duas abas ("Para faturar" e "Arquivo")** no lugar da página única de hoje. Voltar à página única: só tela.
14. **Arquivo abre sem período** (todas, mais nova primeiro, 50 por página); período pela primeira emissão em Cuiabá. Trocar para o ano atual por padrão: uma linha.
15. **Notas: "Buscar" por número, destinatário e código da viagem, e "Todo o período"**; sem ligar nota a fatura. Ligar a nota à fatura depois: uma coluna e um seletor.

## 10. Abordagens

**Cancelar a fatura**
1. **Situação na própria `faturas` (três colunas) e único parcial por venda ativa (escolhida).** O número fica queimado pelo único que já existe; a venda pode ser faturada de novo; o custo é filtrar a fatura ativa nos leitores e na view.
2. Cancelar e não permitir outra fatura da venda. Mais simples (nada muda na view), mas uma venda faturada por engano ficaria presa à fatura errada.

**Corrigir nome ou documento (M4)**
1. **Corrigir na venda e reemitir no mesmo número (escolhida, M4).** O retrato antigo fica na versão anterior, e o cliente recebe o mesmo número corrigido.
2. Cancelar e emitir com número novo. Descartado pela M4: deixa um número cancelado para cada erro de digitação.
3. Cancelar como nova "versão" do retrato com marca de cancelada. Reaproveita `faturas_versoes`, mas mistura documento e estado e complica "última versão" em todas as leituras.

**PDF**
1. **Impressão do navegador com nome de arquivo (escolhida).** Zero dependência nova, o retrato imutável já garante a reprodução fiel.
2. PDF gerado no servidor e guardado nos anexos (dono `fatura`). Guarda o arquivo exato enviado, mas pede gerador e layout que serão refeitos com o modelo `FATURA_1405`.
3. Anexar à fatura o PDF enviado ao cliente (upload manual, dono `fatura`). Barato (o componente `Anexos` existe), mas duplica o que a impressão já reproduz; fica como opção se a Valeska quiser guardar a cópia enviada.

**Bloqueio da emissão**
1. **Regra pura no domínio, lida pela fila e conferida no núcleo sob a trava (escolhida).** Uma regra só, sem caminho que fure.
2. Só esconder o botão na fila. Fura por POST direto na action (anti-objetivo).

## 11. Testes e verificação

- **Domínio:** `retratoMudou` (parcelas, nome, documento, total, nada mudou; a forma sozinha não conta até a etapa 4); `filtroFaturasDaUrl` (inválidos viram padrão; só dígitos = número); nome do arquivo (acentos, versão 1 sem sufixo, versão 2 com `_V2`).
- **Integração** (em `tests/integracao/faturas.test.ts`, no padrão de hoje). As fixtures de cliente gravam CPF do titular e passaporte de quem viaja (etapa 3, M2), senão nenhuma fatura sai:
  - emitir e reemitir venda bloqueada (venda a completar; passageiro sem passaporte): recusado com a mensagem e o detalhe; contador não avança. São os testes da etapa 2 e da 3, repetidos aqui como guarda;
  - fila: bloqueadas com os motivos e o detalhe, prontas primeiro; venda de fatura cancelada volta;
  - cancelar: grava quem, quando e motivo e audita; cancelar duas vezes recusa; motivo vazio recusa; consultor e operacional recusados; viagem conciliada cancela;
  - `desfazerConferencia` com fatura cancelada e sem outra ativa: passa;
  - corrigir nome ou documento: grava e audita; a fatura fica desatualizada; a reemissão gera a versão 2 com o mesmo número; venda a completar recusa; "nada mudou" recusa; viagem conciliada corrige; consultor e operacional recusados;
  - depois do cancelamento, emitir de novo dá o **próximo** número (ex.: 1405 cancelada, nova 1406); o 1405 nunca volta; duas faturas ativas da mesma venda são impossíveis (o banco recusa mesmo sem a action);
  - **a lista de lançamentos, o fluxo de caixa, os relatórios e a conciliação não duplicam** parcelas de venda com uma fatura cancelada e outra ativa (contagem e totais iguais aos de antes do cancelamento);
  - reemitir fatura cancelada recusa;
  - links: a viagem vendida abre a fatura ativa; a lista de lançamentos abre o arquivo com a busca pelo número;
  - arquivo: busca por número, por código da viagem, por cliente sem acento, período nas pontas em Cuiabá, situação, paginação;
  - notas: busca por número e por código da viagem; "todo o período".
- Na tela (build local, seed): fila com uma venda pronta, uma a completar e uma com passageiro sem passaporte; arquivo com uma cancelada e uma corrigida (versão 2); impressão de ativa, cancelada e versão 2 (conferir o nome sugerido ao salvar em PDF); 1440 e 390 de largura. Seed ganha uma fatura cancelada com a venda refaturada.

## 12. O que fica para quem implementa

Nomes internos, a divisão em arquivos no padrão da 4a (`src/domain/faturas.ts`, `src/server/financeiro/faturas.ts`, `src/server/{actions,queries}/faturas.ts`, `src/app/(app)/financeiro/faturas/`), o número das migrações (o próximo livre depois das etapas 2 e 3), a cópia da versão vigente da view no momento, os textos de erro não citados (no tom dos existentes) e o desenho fino dos filtros dentro do estilo da lista de notas.

## 13. Perguntas em aberto (ranqueadas pelo quanto mudam o que se constrói)

A pergunta sobre o que a Valeska faz com uma fatura errada foi respondida (M4: corrige e reemite no mesmo número), e a de quem cancela também (C5). Sobram estas:

1. **Modelo `FATURA_1405_…pdf`** (pedido desde a 4a, não recebido): com ele vem o layout final e a decisão de gerar o PDF no servidor. Também diz se o nome do arquivo usa o sobrenome do titular ou outro dado.
2. **A Valeska quer guardar a cópia exata enviada ao cliente** (upload do PDF na fatura), além da impressão reproduzível?
3. **`PLANILHA NOTAS FISCAIS.xlsx`:** as colunas dela podem pedir ligar nota a fatura ou outros filtros nas notas.

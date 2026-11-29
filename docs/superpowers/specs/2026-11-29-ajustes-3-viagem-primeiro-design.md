# Ajustes da call, etapa 3: viagem primeiro, cliente depois (desenho)

Data: 29/11/2026 · Base: `main` (fatias 4a a 6c, 5b e o agente do chat) · Pauta: `docs/ajustes-call-2026-11-27.md` item 7 · HANDOFF: `docs/HANDOFF.md` §3, §4 e §5 (fatia 2) · Branch prevista: `claude/ajustes-3-viagem-primeiro`, a partir de `main`, depois das etapas 1 e 2 · Contratos com as etapas 1, 2, 4 e 5 em §10.

Pedido do Augusto (call de 27/11/2026): o cadastro começa pela **viagem**. Os dados completos do cliente só chegam depois que a venda fecha. Para abrir uma viagem bastam o **nome** e o **telefone** do cliente.

Decisões do Mateus (29/11/2026) que tocam esta etapa:
- **D1 (venda no aceite):** a venda nasce quando o cliente aprova e não tem os dados da fatura. O financeiro confere a venda, e a fatura só sai depois dessa conferência. Esta etapa acrescenta uma segunda condição à mesma regra: **os dados para faturar da viagem têm de estar completos** (M2, §7). A função é da etapa 2.
- **D4 (negociação depois da venda, "V2 completa"):** é o único caminho para mudar os passageiros de uma viagem vendida (§6.4).

Decisões do Mateus da segunda rodada (29/11/2026):
- **M2 (dados que liberam a fatura):** a fatura só sai com o **CPF do titular** e o **passaporte (número e validade) de todos os passageiros da viagem**. A regra passa a depender da viagem, não só do cliente. Esta etapa separa duas coisas (§5):
  - **pré-cadastro:** estado do cliente, para a tela e para o aviso;
  - **dados para faturar:** função pura sobre o titular e os passageiros da viagem, lida dentro da trava da fatura.
- **M3 (passageiros depois da venda):** a negociação V2 da etapa 4 pode mudar passageiros. O aviso da ficha que manda "registre uma negociação" passa a valer (§6.4).

Decisões do Claude que esta etapa aplica (a conferir, §12):
- **C1.** A etapa 2 é dona da regra da fatura. Esta etapa só acrescenta o motivo `dados_para_faturar`, com o detalhe do que falta.
- **C12.** O operacional passa a receber o setor Comercial (etapa 2). Os avisos de pré-cadastro e de dados para faturar vão para o Comercial.

## 1. Intenção

- O consultor recebe o contato pelo WhatsApp e abre a viagem na hora, com o nome e o telefone. O sistema cria o cliente como **pré-cadastro** e dá a ele o código `ECL-NNNN`. A viagem recebe `ECL-NNNN-01`, e tudo acontece numa transação só.
- O cliente fica marcado como **pré-cadastro** em todos os lugares onde aparece: lista, ficha, viagem e central de avisos. Qualquer pessoa da equipe completa o cadastro depois, no formulário de hoje.
- A **fatura não sai** enquanto faltar o CPF do titular ou o passaporte de algum passageiro da viagem (M2). A tela diz o que falta: "Falta o passaporte de 2 passageiros".
- Quando já existe um cliente com o mesmo telefone, o sistema avisa e sugere o existente. **Não bloqueia.**

## 2. Não-objetivos e anti-objetivos

**Não-objetivos:**
- Viagem sem cliente: `viagens.cliente_id` continua `NOT NULL`.
- Pré-cadastro avulso, sem viagem: o pré-cadastro só nasce junto com uma viagem.
- Juntar dois clientes, ou mover uma viagem de um cliente para outro.
- Aviso de duplicidade no cadastro completo (`/clientes/novo`).
- Renomear o cartão do Trello ou a pasta do Drive quando o nome do titular muda.
- Exigir e-mail ou nascimento para faturar.
- Conferir se o passaporte vence antes da volta. O aviso de passaporte × volta de hoje (`alertasDoCliente`, `src/domain/clientes.ts:169-233`) continua cuidando disso, sem travar a fatura.
- Mudar a nota fiscal, que tem destinatário e documento próprios.
- Kanban (etapa 1).

**Anti-objetivos (falha mesmo que "funcione"):**
- Cliente existente virando "pré-cadastro". O pré-cadastro só nasce pelo atalho.
- Fatura emitida ou reemitida com o CPF do titular ou o passaporte de um passageiro faltando, por qualquer caminho.
- Pré-cadastro criado sem viagem, ou viagem com cliente que não existe: as duas coisas nascem juntas ou nenhuma nasce.
- Código de viagem diferente de `ECL-NNNN-01` para o cliente novo.
- Pré-cadastro que volta depois de concluído.
- Telefone fora da regra de hoje (10 ou 11 dígitos) entrando pelo atalho.
- "Completar" que só confirma os valores padrão sem pedir nada (§4.2).

## 3. Restrições

As do HANDOFF §4 que valem aqui:
- `comPerfil(...)` primeiro em toda Server Action;
- `exigirPerfil(...)` em toda query;
- auditoria na mesma transação de toda alteração;
- erro de banco logado só com o código, porque os parâmetros têm nome, telefone e CPF;
- "hoje" em Cuiabá (`hojeEmCuiaba`);
- na fatura, `travarViagem` antes de ler a venda e o contador, na ordem viagem → fatura → contador, a de hoje;
- exclusão lógica: o pré-cadastro também só é "excluído" pelo Diretor (`excluirCliente`, `src/server/actions/clientes.ts:247-249`).

Esta etapa não cria enum nem tabela nova. Por isso não precisa de migração de enum nem de RLS nova, e só entra uma coluna (§5.1). O número da migração é o próximo livre na hora de construir.

Marca: azul #2E5C71 dominante, laranja #F26531 só no destaque, ouro no lugar de vermelho em todo aviso e selo, sem emoji.

## 4. Como está o código (vale sobre a pauta)

### 4.1 O que a pauta acerta
- `viagens.cliente_id` é `NOT NULL` (`src/server/db/schema/viagens.ts:39-41`). O código da viagem vem de `clientes.codigo` + `clientes.proxima_viagem`: `formatarCodigoViagem` em `src/domain/viagens.ts:17-20` e `criarOrcamento` em `src/server/actions/viagens.ts:159-212`, que trava a linha do cliente e incrementa `proxima_viagem` nas linhas 180-181.
- `clientes.grupo`, `tipo`, `filial` e `telefone` são `NOT NULL` (`src/server/db/schema/clientes.ts:24-27`). `codigo` vem de `nextval('cliente_codigo_seq')` (linha 23).
- O telefone tem o CHECK `clientes_telefone_digitos` (`'^\d{10,11}$'`) em `drizzle/0007_rls_clientes.sql:4`. A regra igual no domínio é `telefoneValido` (`src/domain/clientes.ts:39-41`).
- `/viagens/novo` só aceita cliente existente (`src/app/(app)/viagens/novo/page.tsx:13-69`).

### 4.2 O que a pauta erra: o `clienteSchema` de hoje não pede quase nada
`clienteSchema` (`src/domain/clientes-entrada.ts:101-117`) exige só quatro campos:
- `tipo`;
- `filial`;
- `telefone`;
- **nome** do titular.

CPF, nascimento, passaporte e validade são **opcionais** (`pessoa`, linhas 55-68). E-mail também (linhas 86-98). Por isso, "completar com o `clienteSchema` atual" não acrescentaria nada: um pré-cadastro com tipo e filial padrão **já passa** nesse schema.

"Pré-cadastro" e "dados para faturar" precisam de regras próprias, que estão em §5.1 e §5.2.

### 4.3 A fatura não lê o cliente
- O retrato da fatura usa `vendas.fatura_nome` e `vendas.fatura_documento` (`src/server/financeiro/faturas.ts:37-73`). O documento pode ser CPF ou CNPJ, pelo CHECK `vendas_fatura_documento` em `src/server/db/schema/vendas.ts:62`.
- Hoje o titular só **preenche a sugestão** desses campos no fechamento (`src/app/(app)/vendas/painel.tsx:90-91`, a partir de `titularNome` e `titularDocumento` em `src/server/queries/vendas.ts:208-209`).
- Conclusão: a trava "dados para faturar" é **regra de negócio** (os documentos de quem viaja precisam ser colhidos depois da venda), não uma dependência de dado. A fatura continua saindo com o nome e o documento conferidos na venda (etapa 2).

### 4.4 Passageiros
- O orçamento exige pelo menos um passageiro, e só entre as pessoas ativas do cliente (`src/domain/viagens-entrada.ts:47-53` e `conferirPassageiros` em `src/server/actions/viagens.ts:109-115`).
- A viagem vendida não aceita alteração (`travarViagemEdicao`, linhas 121-132, recusa com `VENDIDA`).
- O número de passageiros só entra no **"por pessoa"** (`src/domain/aprovacoes.ts:280` e `296`; `src/server/queries/viagens.ts:468-471` e `750`). O total e a margem não mudam.
- O sistema distingue viagem nacional de internacional: `viagens.internacional` (`src/server/db/schema/viagens.ts:52`, padrão `true`), marcado no orçamento como "Viagem internacional (exige passaporte)" (`src/app/(app)/viagens/formulario.tsx:121-122`). Hoje ele só liga o aviso de passaporte × volta. Ver Q1.
- Os passageiros alimentam também:
  - o aviso de passaporte × volta (`viagensParaAlerta`, `src/server/queries/clientes.ts:69-92`);
  - o aviso de aniversário na viagem (`src/server/avisos/operacao.ts:143-165`);
  - os nomes do daily (`src/server/operacao/dailies.ts:81-98`).

## 5. Dados e regras

### 5.1 Pré-cadastro: coluna `clientes.pre_cadastro`
- `pre_cadastro boolean NOT NULL DEFAULT false`, numa migração gerada pelo drizzle. O número é o próximo livre na hora de construir, porque as etapas 1 e 2 vêm antes.
  - **Default `false` de propósito.** Os clientes que já existem não viram pré-cadastro. Os inserts crus também não: `scripts/seed-local.ts:256` e as fixtures de `tests/integracao/*` não passam a coluna.
  - Só o atalho grava `true`, e de forma explícita.
- No Drizzle, entra em `src/server/db/schema/clientes.ts` ao lado de `telefone`.
- **O que ela marca:** o tipo (`individual`) e a filial foram gravados como padrão e ninguém revisou o cadastro ainda. É o que a tela e o aviso precisam saber. **Não trava a fatura.**
- **Quando acaba:** quando alguém salva o formulário completo do cliente com o tipo escolhido (§8.3). Passa de `true` para `false` e nunca volta.
- Não precisa de CHECK, RLS nova (a tabela já tem RLS) nem índice novo: a tabela é pequena e o filtro é um `where` simples.
- A auditoria já leva a coluna: `agregado` copia todas as colunas, exceto `id` e as datas de controle (`src/server/actions/clientes.ts:54-70`).

**A coluna `cadastro_completo` do primeiro desenho sai.** Ela misturava as duas coisas. Com a M2, o que libera a fatura depende de quem viaja em cada viagem, e um booleano no cliente não sabe isso. A parte da fatura vira toda derivada (§5.2). O que não dá para derivar é só "o tipo e a filial foram escolhidos ou são padrão", e é isso que `pre_cadastro` guarda.

### 5.2 Dados para faturar: uma função pura
Em `src/domain/clientes.ts`:

```ts
export type PessoaParaFaturar = { nome: string; cpf: string | null; passaporte: string | null; validadePassaporte: string | null };
/** O que falta para faturar a viagem: o CPF do titular e os passageiros sem passaporte (nomes). */
export type FaltasParaFaturar = { cpfTitular: boolean; semPassaporte: string[] };
export function faltasParaFaturar(titular: PessoaParaFaturar | null, passageiros: PessoaParaFaturar[]): FaltasParaFaturar;
export const temFaltas = (f: FaltasParaFaturar) => f.cpfTitular || f.semPassaporte.length > 0;
/** "Falta o CPF do titular", "Falta o passaporte de 2 passageiros", "Falta o CPF do titular e o passaporte de 1 passageiro"; null sem faltas. */
export function textoDasFaltas(f: FaltasParaFaturar): string | null;
```

- **Titular:** a pessoa titular não removida do cliente da viagem. Falta quando não tem CPF. Sem titular, conta como falta.
- **Passageiros:** as pessoas de `viagem_passageiros` não removidas (`removido_em is null`, como os dailies, `src/server/operacao/dailies.ts:81-98`). Falta quando não tem número **ou** validade do passaporte.
- **Vale para todos os clientes e todas as viagens**, não só para os pré-cadastros. É a letra da M2.
  - **Consequência:** um cliente antigo, de seed ou de teste, sem CPF ou sem passaporte de quem viaja, fica sem fatura até completar os documentos. Nada está em produção (HANDOFF §4), então isso só afeta seeds e fixtures (§14).
- **Viagem nacional:** a regra exige o passaporte de todos, também quando `viagens.internacional` é falso. Ver Q1.
- **Validade vencida não trava** (não-objetivo). Basta o passaporte estar cadastrado.
- O detalhe da fila e da recusa leva a contagem. A ficha do cliente e a da viagem mostram os nomes.

### 5.3 Valores padrão do pré-cadastro
| Coluna | Valor | Por quê |
|---|---|---|
| `tipo` | `individual` | O enum `tipo_cliente` (`src/domain/clientes.ts:1`) fica como está: sem valor novo e sem migração de enum. Aceitar nulo quebraria `nomeDoGrupo`, `alertasDoCliente`, `NOMES_TIPO_CLIENTE`, o filtro por tipo e os tipos `ClienteFicha` e `ClienteLista`. O tipo é escolhido de novo ao completar (§8.3). |
| `grupo` | `nomeDoGrupo("individual", nome)` = o nome do titular (`src/domain/clientes.ts:62-68`) | Ao completar com tipo `familia`, o nome passa a "Família <sobrenome>" sozinho. `valoresDe` devolve o grupo vazio quando ele é o derivado (`src/app/(app)/clientes/valores.ts:68-71`), e `salvar` recalcula o nome (`src/server/actions/clientes.ts:125`). |
| `filial` | A do usuário que cria (`UsuarioAtual.filial`, `src/server/auth.ts:14`, que vem de `usuarios.filial`, `NOT NULL`), num seletor já preenchido | A viagem copia a filial do cliente na criação (`src/server/actions/viagens.ts:189`) e não tem campo próprio para trocá-la. A filial da viagem decide o estoque da caixa de experiência (5b). Por isso a filial precisa estar certa **já na criação**. |
| `telefone` | O informado, só com os dígitos | Usa o mesmo `telefone` do `clienteSchema` (`clientes-entrada.ts:70-84`), exportado para os dois usos. O CHECK de banco é o mesmo. |
| `cliente_desde` | `hojeEmCuiaba()` | Igual a `salvar` (linha 198). |
| `pre_cadastro` | `true` | §5.1 |

### 5.4 Telefone repetido (avisa, não bloqueia)
- Considera "o mesmo telefone" o cliente **não excluído** com o mesmo DDD (2 primeiros dígitos) e os **mesmos 8 últimos dígitos**. Assim o celular com o 9 e sem o 9 conta como igual. A regra é a função pura `telefonesIguais(a, b)` em `src/domain/clientes.ts`.
- A conferência acontece **na action**, antes de gravar. Achou alguém e o pedido não traz `mesmoAssim: true`: a action devolve a recusa sem gravar nada, com a lista dos encontrados. A tela oferece "Usar este cliente" e "Criar cliente novo mesmo assim" (§8.1).
- Pré-cadastros e clientes revisados entram na busca.

## 6. Actions e queries

### 6.1 `criarViagemComClienteNovo` (nova, em `src/server/actions/viagens.ts`)
```ts
export type ViagemClienteNovoEntrada = {
  cliente: { nome: string; telefone: string; filial?: Filial; acompanhantes?: { nome: string }[] };
  destino: string; inicio: string; fim: string; observacoes?: string | null; internacional?: boolean;
  /** Reenvio depois do aviso de telefone repetido. */
  mesmoAssim?: boolean;
};
type TelefoneEmUso = { id: string; codigo: string; grupo: string; titular: string; preCadastro: boolean };
// ok: { ok: true; viagemId; codigo /* ECL-NNNN-01 */; clienteId; codigoCliente }
// recusa: Falha | { ok: false; erro: "Já existe cliente com este telefone"; telefoneEmUso: TelefoneEmUso[] }
```

- **Perfis:** `comPerfil([], …)`, ou seja, os cinco, como `criarOrcamento` (linha 162) e `salvarCliente` (`actions/clientes.ts:95`).
- **Validação:** schema novo `viagemClienteNovoSchema` em `src/domain/viagens-entrada.ts`. Ele junta duas partes:
  - `clienteRapidoSchema`, em `src/domain/clientes-entrada.ts`:
    - `nome`: obrigatório, de 1 a 200 caracteres, mensagem "Informe o nome do titular";
    - `telefone`: o de hoje;
    - `filial`: opcional, do enum `FILIAIS`;
    - `acompanhantes`: de 0 a `MAX_ACOMPANHANTES`, cada um só com `nome` de 1 a 200;
    - `strictObject`.
  - Os campos do orçamento, menos `passageiros`.
- **Na transação, em ordem:**
  1. Conferir o telefone repetido (§5.4), se o pedido não traz `mesmoAssim`.
  2. Inserir o cliente com os valores de §5.3. A filial vem da informada ou da do usuário.
  3. Inserir as pessoas: titular (`ordem 0`) e acompanhantes, com `parentesco` nulo.
  4. Auditar `clientes` com `acao: "criar"` e `depois: agregado(...)`.
  5. Criar a viagem pelo **mesmo núcleo** de `criarOrcamento`. A parte das linhas 170-205 é extraída para `criarViagemNa(tx, usuarioId, cliente, campos, passageiros)`, que trava o cliente, faz `seq = proxima_viagem`, insere a viagem e os passageiros e audita `viagens`. `criarOrcamento` passa a chamar o núcleo sem mudar o comportamento.
  6. Os **passageiros** são todas as pessoas criadas.
- Qualquer recusa no meio desfaz tudo. O número tirado de `cliente_codigo_seq` fica sem uso, como já acontece hoje quando `salvarCliente` falha. Ver "Para o Mateus conferir" 13.
- Não precisa da trava de CPF (`LOCK_CPF`, `actions/clientes.ts:48` e `151`): o atalho não recebe CPF.
- Erro de banco é logado só com o código, como `erroDeBanco`.
- `revalidatePath` em `/viagens`, `/viagens/<id>` e `/clientes`.

### 6.2 `salvarCliente` (alterada)
- **Cliente com `pre_cadastro = true`:** o formulário exige o tipo (o select começa vazio, §8.3). Ao gravar como hoje, grava também `pre_cadastro = false`, na mesma transação e no mesmo `update`. A auditoria `alterar` mostra a troca em `antes` e `depois`.
- O retorno ganha `faltasPorViagem: { viagem: string; texto: string }[]`: as viagens vendidas e não conciliadas do cliente com dados para faturar faltando. A tela usa isso na mensagem depois de salvar (§8.3).
- **Cliente revisado:** nada muda. Apagar um CPF ou um passaporte segue permitido. A fatura passa a recusar, e o aviso aparece (§8.5).
- **Cliente novo pelo formulário completo:** `pre_cadastro = false` pelo default, como hoje.
- O CPF repetido ao completar continua recusado ("CPF já cadastrado em <grupo>", linhas 171-189). É o sinal de que o pré-cadastro duplicou um cliente existente (Q3).

### 6.3 Queries
- `listarClientes` (`src/server/queries/clientes.ts:111-166`):
  - o filtro `aviso` (linha 112) ganha o valor `"pre_cadastro"` (`where pre_cadastro`), na mesma URL de hoje: `/clientes?aviso=pre_cadastro`;
  - `ClienteLista` ganha `preCadastro: boolean`.
- `obterCliente` (linhas 169-203): `ClienteFicha` ganha `preCadastro` e `faltasPorViagem` (a mesma lista do retorno de `salvarCliente`, com os nomes de quem falta).
  - Ganha também `foraDaViagem: { pessoa: string; viagem: string }[]`: pessoas ativas que não são passageiras de uma viagem vendida do cliente que ainda não terminou. É o aviso da §6.4, lido com `viagemPassageiros`, como `viagensParaAlerta` já faz (linhas 69-92).
- `listarOrcamentos` (`src/server/queries/viagens.ts:282`) e a ficha da viagem: a linha ganha `preCadastro: boolean`, um campo a mais no `select` do join com `clientes`. A ficha da viagem vendida ganha também `faltasParaFaturar: FaltasParaFaturar | null`.
- `motivosDasVendas` (`src/server/financeiro/faturas.ts`, da etapa 2): passa a ler o titular e os passageiros e a montar `faltas` (§7). `vendasParaFaturar` recebe o motivo por esse caminho, sem leitura própria.
- Todas continuam com `exigirPerfil()` sem lista: o cadastro é aberto a todos. A exceção é `motivosDasVendas`, que só é chamada pelo financeiro.

### 6.4 Passageiros de um pré-cadastro
- Na criação, os passageiros são o titular e os acompanhantes que o consultor quiser digitar (só o nome, opcional). Com isso o "por pessoa" da proposta já sai certo antes da venda (§4.4).
- Antes da venda, mudar a lista de passageiros é como hoje:
  1. completar ou editar o cliente para incluir as pessoas;
  2. editar o orçamento e marcar quem viaja.
  - Um orçamento `aprovado` volta a `em_edicao` (`marcarAlterada`, linha 134).
- Completar o cadastro edita as **mesmas pessoas**, pelo id estável (fatia 2). Quem já era passageiro continua passageiro, agora com CPF e passaporte.
- **Depois da venda**, incluir ou tirar um passageiro é pela negociação V2 da etapa 4 (D4 e M3). Até a etapa 4 existir, a viagem vendida fica com os passageiros do aceite. A ficha do cliente avisa quando há uma pessoa nova fora de uma viagem vendida que ainda não terminou: "<nome> não está na viagem <código>. Para incluir, registre uma negociação." Com a M3, essa frase vale.
- Um passageiro que entra pela V2 sem passaporte trava a fatura da viagem (§7) até alguém cadastrar o documento.

## 7. Trava da fatura (contrato com as etapas 2, 4 e 5)

O contrato é o da etapa 2 (`2026-11-29-ajustes-2-acesso-financeiro-venda-design.md` §6.8), dona da regra (C1). Esta etapa só acrescenta o motivo e o campo:

```ts
// src/domain/faturas.ts (a etapa 2 cria; esta etapa acrescenta)
//   MotivoBloqueioFatura += "dados_para_faturar"
//   ROTULO_BLOQUEIO_FATURA.dados_para_faturar = "Faltam dados para faturar"
//   MSG_BLOQUEIO_FATURA.dados_para_faturar   = "Faltam dados para faturar"   // só sem detalhe; com detalhe, a mensagem é textoDasFaltas(faltas)
//   SituacaoParaFaturar.faltas: FaltasParaFaturar
// motivosParaNaoFaturar devolve { motivo: "dados_para_faturar", detalhe: textoDasFaltas(faltas) } quando temFaltas(faltas).
```

- **Mensagem da recusa**, por exemplo: "Falta o passaporte de 2 passageiros." O detalhe é a própria frase e diz o que falta. Os nomes aparecem na ficha do cliente e na da viagem (§8.3 e §8.4).
- **Na fila**, o selo "Faltam dados para faturar", com o detalhe, leva a `/clientes/<clienteId>` (a tela da fila é da etapa 5).
- **Ordem dos motivos:** a venda primeiro, depois os dados para faturar, depois a negociação (etapa 4). A mensagem usa o primeiro, e a fila mostra todos.
- **Onde fica a leitura:** em `motivosDasVendas`, o único caminho de leitura da regra (etapa 2). Ele junta `vendas → viagens → clientes`, o titular (`pessoas.titular`) e `viagem_passageiros → pessoas`.
- **Trava:** a regra deixou de ser monotônica. Alguém pode apagar um passaporte, e a V2 da etapa 4 pode trazer um passageiro novo. Por isso, dentro da transação da fatura, `motivosDasVendas` lê essas pessoas **`for share`**, depois de `travarViagem`:
  - na emissão: viagem → (fatura repetida) → pessoas `for share` → contador;
  - na reemissão: viagem → fatura `for update` → pessoas `for share`.
  - `salvarCliente` trava o cliente e as pessoas, mas nunca a viagem. Por isso não há ciclo. A troca de passageiros da etapa 4 acontece sob `travarViagem` e fica em fila com a fatura.
- **Emissão e reemissão:** as duas recusam, porque a etapa 2 já põe a recusa nos dois núcleos. Uma fatura emitida pode ter a reemissão recusada se depois faltar um documento.
- **Sem bloqueio fora da fatura:** os dados faltando não impedem:
  - o aceite (etapa 2, D1: a venda nasce sem os dados completos);
  - a conferência do financeiro;
  - as baixas, a nota fiscal, o roteiro, as tarefas, o daily, o Trello e o Drive.
- **Sugestão da conferência (etapa 2):** quando os campos da fatura estão vazios, a tela de conferência sugere `titularNome` e `titularDocumento` lidos **na hora de abrir**, como o painel de hoje (`vendas/painel.tsx:90-91`). Se o CPF for cadastrado depois, a sugestão já vem com ele.

## 8. Telas

### 8.1 `/viagens/novo` (esta etapa é dona da página; a etapa 1 é dona do botão "Nova viagem" na lista)
- **Título:** "Nova viagem". **Subtítulo:** "Escolha o cliente ou cadastre só o nome e o telefone."
- A busca de hoje continua (linhas 39-66), e o rótulo do campo muda para "Nome, telefone, CPF ou código".
- Acima da lista, a ação principal é **"Cliente novo"**: um botão azul que abre `?novo=1`.
- Quando a busca não acha ninguém: "Nenhum cliente encontrado." e o link "Abrir a viagem com um cliente novo". O link já leva o que foi digitado: dígitos vão para o telefone, texto vai para o nome.
- **Formulário `?novo=1`, em dois cartões:**
  - **"Cliente"**:
    - Nome do titular*.
    - Telefone (WhatsApp)*, com o placeholder de hoje "(66) 9 0000-0000".
    - Filial, já preenchida com a do usuário.
    - "Quem mais viaja (opcional)": linhas só com o nome e o botão "+ Acompanhante".
    - Nota em cinza: "O cliente fica em pré-cadastro. Complete depois da venda; a fatura só sai com o CPF do titular e o passaporte de quem viaja."
    - Nome de uma palavra só gera um aviso em ouro, sem bloquear: "Sem sobrenome: o cartão do Trello e a pasta do Drive usam este nome."
  - **"Viagem"**: destino, ida, volta, internacional e observações, os mesmos campos e mensagens de `FormularioOrcamento`.
- **Telefone repetido:** um bloco em ouro acima do botão: "Já existe cliente com este telefone". Cada cliente encontrado aparece como `grupo · titular · código`, mais o selo "Pré-cadastro" quando for o caso, e tem duas saídas:
  - "Usar este cliente": vai para `/viagens/novo?cliente=<id>&destino=…&inicio=…&fim=…`, e os campos da viagem vêm preenchidos;
  - "Criar cliente novo mesmo assim": reenvia com `mesmoAssim: true`.
- **Depois de salvar:** a página da viagem, com o aviso "Viagem ECL-NNNN-01 criada. Cliente em pré-cadastro."
- Com cliente escolhido (`?cliente=<id>`), a página fica como hoje. Ela passa a aceitar `destino`, `inicio` e `fim` na URL como valores iniciais.

### 8.2 Lista de clientes (`/clientes`)
- Um terceiro chip, ao lado de "Documentos pendentes" e "Aniversário em 30 dias": **"Pré-cadastro N"** (`aviso=pre_cadastro`). O estilo é o dos chips de hoje (`src/app/(app)/clientes/page.tsx:30-40`), e a contagem sai de `todos`.
- Na coluna "Atenção", o selo ouro "Pré-cadastro" vem antes dos outros.
- Os avisos de documento **continuam iguais**: um pré-cadastro também aparece com "sem passaporte", porque `alertasDoCliente` confere o titular de quem não é grupo (`src/domain/clientes.ts:184`). Ver "Para o Mateus conferir" 9.

### 8.3 Ficha e formulário do cliente
- **Ficha** (`/clientes/[id]`):
  - com `preCadastro`, uma faixa ouro no topo: "Pré-cadastro: escolha o tipo e revise os dados do cliente." O botão "Completar cadastro" leva a `/clientes/[id]/editar`;
  - para cada viagem vendida e não conciliada com dados faltando, uma linha ouro: "Para faturar a viagem ECL-0147-01, falta o passaporte de Ana Souza e Pedro Souza." Aparece também em clientes que não são pré-cadastro.
- **Formulário** em modo completar, quando `preCadastro` é verdadeiro:
  - título "Completar cadastro de <grupo>";
  - o **tipo começa sem escolha** (`valoresDe` devolve `tipo: ""`; o select ganha a opção vazia "Escolha o tipo"), porque o `individual` foi gravado como padrão (§5.3). Salvar exige o tipo, e o pré-cadastro acaba nesse salvamento (§6.2). Por isso o tipo é pedido uma vez só;
  - o CPF do titular e o passaporte de quem viaja ganham a marca "necessário para faturar";
  - os outros campos ficam como hoje.
- **Salvar com dados faltando** grava, encerra o pré-cadastro e volta à ficha com a mensagem ouro "Salvo. Para faturar a viagem <código>, ainda falta o passaporte de 2 passageiros."
- **Salvar sem faltas** grava e volta à ficha sem faixa nem linha.
- `VALORES_VAZIOS.tipo` (`valores.ts:43`) não muda para o cliente novo.

### 8.4 Viagem
- No cabeçalho da viagem, ao lado do nome do cliente, o selo ouro "Pré-cadastro", com link para a ficha. Aparece para os cinco perfis.
- Na viagem vendida com dados faltando, o selo ouro "Faltam dados para faturar", com o detalhe e os nomes, e o link para a ficha. Também para os cinco perfis: são documentos, não dinheiro.
- Na lista de viagens da etapa 1, o selo "Pré-cadastro" na coluna Cliente (§10, item 1).

### 8.5 Central de avisos (5b)
Dois avisos automáticos novos, os dois no setor **Comercial**. Pela C12 (etapa 2), o Comercial passa a ser recebido por Diretor, Consultor e Operacional (`SETORES_DO_PERFIL`, `src/domain/avisos.ts:11-17`).

**`pre_cadastro`:**
- **Condição:** cliente com `pre_cadastro` e uma viagem `vendida`, não excluída. Sai um aviso **por cliente**, com a viagem mais próxima do embarque.
- **Chave:** `pre_cadastro:<cliente>`.
- **Título:** "Pré-cadastro". **Detalhe:** "<grupo> (<código da viagem>, embarque em dd/mm): escolha o tipo e revise o cadastro."
- **Próximo passo:** "Completar o cadastro do cliente". **Link:** a ficha.

**`dados_para_faturar`:**
- **Condição:** viagem `vendida`, não excluída e não conciliada, com `temFaltas`. Sai um aviso **por viagem**.
- **Chave:** `dados_para_faturar:<viagem>`.
- **Título:** "Faltam dados para faturar: <código>". **Detalhe:** "<grupo> · embarque em dd/mm · Falta o passaporte de 2 passageiros."
- **Próximo passo:** "Cadastrar os documentos de quem viaja". **Link:** a ficha do cliente.

Os dois entram em `avisosComerciais` (`src/server/avisos/operacao.ts:139`), ao lado do aniversário, com o tipo em `TIPOS_AVISO_CENTRAL`, `PASSO_AVISO` e o mapa de setores (`src/domain/avisos.ts:26-75`). Não levam valor em reais.
- `avisos_dispensados.tipo` é texto (`drizzle/0060_avisos.sql:19`), então não há migração.
- O financeiro vê o mesmo bloqueio na fila de faturas, então não recebe estes avisos.

## 9. Perfis

| Ação | Diretor | Consultor | Operacional | Fin. operacional | Fin. estratégico |
|---|---|---|---|---|---|
| Pré-cadastro com viagem (`criarViagemComClienteNovo`) | sim | sim | sim | sim | sim |
| Completar ou editar o cadastro (`salvarCliente`) | sim | sim | sim | sim | sim |
| Excluir o cliente (`excluirCliente`) | sim | não | não | não | não |
| Ver os selos "Pré-cadastro" e "Faltam dados para faturar" (lista, ficha, viagem) | sim | sim | sim | sim | sim |
| Receber os avisos `pre_cadastro` e `dados_para_faturar` (setor Comercial) | sim | sim | sim (C12) | não | não |
| Ver o bloqueio na fila de faturas e na recusa da emissão (etapa 5) | sim | não | não | sim | sim |

Os perfis seguem o HANDOFF §4 ("Clientes e fornecedores: todos"; faturas só para Diretor e financeiros). A filial padrão vem de `UsuarioAtual.filial` (`src/server/auth.ts:9-14`), que `comPerfil` e `exigirPerfil` já entregam, então não há leitura extra.

## 10. Fronteiras com as outras etapas

1. **Etapa 1 (lista de viagens):**
   - o botão "Nova viagem" leva a `/viagens/novo`, e a página é desta etapa;
   - a busca por nome do cliente da lista também acha os pré-cadastros, porque o nome do titular é o grupo;
   - esta etapa põe o selo "Pré-cadastro" ao lado do nome do cliente na linha que a etapa 1 desenhou, a partir de `preCadastro`, sem mudar filtros nem agrupamento. É o que diz o spec da etapa 1 (`2026-11-29-ajustes-1-telas-design.md` §11: "o filtro e os grupos não dependem do cadastro do cliente");
   - a etapa 1 já troca o título de `/viagens/novo` para "Nova viagem", e esta etapa mantém o título e muda o resto da página.
2. **Etapa 2 (venda no aceite e dona da regra da fatura, C1):**
   - é dona de `motivosParaNaoFaturar`, `motivosDasVendas`, dos mapas de rótulo e mensagem e da recusa na emissão e na reemissão. Esta etapa acrescenta `dados_para_faturar` e o campo `faltas` (§7);
   - entrega o operacional no setor Comercial (C12), que os avisos daqui usam;
   - o aceite e a conferência não exigem os dados para faturar;
   - a sugestão de nome e documento da fatura lê o titular na hora de abrir a conferência.
3. **Etapa 4 (V2 completa, M3):** a negociação depois da venda pode mudar os passageiros. É o jeito de pôr na viagem vendida um acompanhante que entrou ao completar o cadastro (§6.4). O passageiro novo entra na regra desta etapa sem mudança: se não tiver passaporte, a fatura espera.
4. **Etapa 5 (central de faturas):**
   - a fila lê o motivo `dados_para_faturar` de `vendasParaFaturar`, com o detalhe e o `clienteId`;
   - o selo leva a `/clientes/<clienteId>`, onde ficam os documentos (§8.3).
   - **Entre as duas entregas:** esta etapa sai antes da etapa 5. Até lá, a fila mostra o selo simples da etapa 2, com o rótulo e o detalhe, no lugar de "Emitir fatura".

## 11. Como cada leitor do cliente se comporta com o pré-cadastro

| Leitor | O que lê | Com pré-cadastro |
|---|---|---|
| Avisos da ficha: passaporte e aniversário (`alertasDoCliente`, `src/domain/clientes.ts:173-233`) | Nascimento, passaporte e validade das pessoas | Mostra "não tem passaporte cadastrado" para cada pessoa, e o aniversário não aparece. Sem mudança (§8.2). |
| Aniversário na viagem (central, `src/server/avisos/operacao.ts:143-165`) | `pessoas.nascimento is not null` | Não aparece até completar. É o esperado. |
| Roteiro: aniversário e nome do arquivo `RT_…` (`src/domain/roteiro.ts:232-260`) | Nascimento dos passageiros e sobrenome do titular | Sem aniversário. O arquivo usa o nome que estiver gravado na hora de imprimir e acompanha a correção. |
| Tarefas: impressão `TAREFAS_…` | Sobrenome do titular | Igual ao roteiro. |
| Dailies (`src/server/operacao/dailies.ts:81-98`) | Primeiros nomes dos passageiros ou o grupo | Funciona com o nome do atalho. |
| Trello: nome do cartão (`src/domain/trello.ts:22-23`, a partir de `eventos.ts:19-48`) | `ultimoSobrenome(titular)` no aceite | Nome de uma palavra só vira o "sobrenome". **Não é renomeado depois** (não-objetivo). Para corrigir, é à mão no Trello. O aviso da §8.1 previne. |
| Drive: nome da pasta (`src/domain/drive.ts:24-25`) | Código do cliente e sobrenome do titular | Igual ao Trello. A pasta pode ser renomeada pelo agente do chat (`drive_renomear`, com confirmação). |
| Máscara da IA (`conhecidosDoSistema`, `src/server/ia/alcance.ts:270-283`; `conhecidosDoRoteiro`, `src/server/actions/ia.ts:75-94`) | Nascimentos, CPFs e passaportes gravados | Nada a acrescentar à lista. O telefone é mascarado pelo padrão com DDD (`src/domain/ia-privacidade.ts:34`), que não depende da lista. O nome, como hoje, não é mascarado. |
| Chat: `buscar_viagens` e `resumo_da_viagem` (`src/server/ia/ferramentas.ts:173`) | Grupo e titular | Funciona. Não aparece nenhum CPF, porque não existe. |
| Proposta e aprovação (`obterProposta`, `src/server/queries/viagens.ts:725-760`) | Grupo, código e passageiros | Funciona. O "por pessoa" depende dos acompanhantes digitados (§6.4). |
| Fechamento e conferência da venda (`src/server/queries/vendas.ts:163-209`) | Nome e CPF do titular, como sugestão | Nome sugerido e documento vazio: o financeiro digita (etapa 2). |
| Fatura (`src/server/financeiro/faturas.ts`) | `vendas.fatura_*` no retrato; titular e passageiros na regra | Recusada pela trava enquanto faltar CPF ou passaporte (§7). Vale para qualquer cliente, não só para o pré-cadastro. |
| Nota fiscal (`src/server/actions/notas-fiscais.ts`) | Destinatário e documento próprios, digitados | Sem mudança e sem bloqueio. A nota vem depois da fatura. |
| Listas por grupo (faturas, reembolsos, caixa, cartões, margens, integrações) | `clientes.grupo` | Mostram o nome do titular até completar. |

## 12. Para o Mateus conferir (decisões do Claude, cada uma com o custo de trocar)

Decisões da segunda rodada que esta etapa aplica:

1. **C1. A etapa 2 é dona da regra da fatura.** Esta etapa só acrescenta `dados_para_faturar` e lê as pessoas dentro de `motivosDasVendas`. Não mexe nos núcleos da fatura.
   - Custo de trocar: a recusa ficaria espalhada em dois lugares.
2. **C12. Os dois avisos vão para o setor Comercial**, que o operacional passa a receber (etapa 2).
   - Custo de tirar o operacional: uma linha em `SETORES_DO_PERFIL`, mas contraria a D2.

Decisões do desenho, refeitas pela M2:

3. **Pré-cadastro numa coluna (`pre_cadastro`, default `false`); dados para faturar derivados.** A coluna substitui a `cadastro_completo` do primeiro desenho e guarda só o que não dá para derivar: o tipo e a filial ainda são os padrões do atalho. A fatura não lê a coluna.
   - Trocar o pré-cadastro por derivado ("titular sem CPF"): pequeno no código, mas marcaria clientes antigos sem CPF e não saberia se o tipo foi escolhido.
4. **A regra da M2 vale para todos os clientes e todas as viagens.** Um cliente antigo sem passaporte de quem viaja fica sem fatura até completar. Nada está em produção, então isso só muda seeds e fixtures (§14).
   - Custo de valer só para pré-cadastros: uma condição em `motivosDasVendas`, mas a M2 fala de todos os passageiros.
5. **Passaporte basta estar cadastrado (número e validade).** Validade vencida não trava a fatura; o aviso de passaporte × volta já cuida disso.
   - Custo de exigir validade depois da volta: uma condição em `faltasParaFaturar`, com `viagens.fim`.
6. **Pessoas removidas do cliente não contam** como passageiras para a regra, como nos dailies.
   - Custo de contar: tirar um filtro, mas aí um passageiro removido travaria a fatura para sempre.
7. **As pessoas são lidas `for share` na transação da fatura.** A regra deixou de ser monotônica.
   - Custo de aceitar a corrida e ler sem travar: uma fatura poderia sair no mesmo instante em que alguém apaga um passaporte. É raro, e a fatura não usa o passaporte.
8. **O detalhe da recusa e da fila leva a contagem** ("de 2 passageiros"); os nomes ficam nas fichas.
   - Custo de pôr os nomes no detalhe: um texto, mas fica longo na fila.

Decisões do desenho que continuam:

9. **Avisos de documento continuam iguais para os pré-cadastros**, e eles entram em "Documentos pendentes".
   - Tirar os pré-cadastros desse chip: uma condição em `listarClientes`.
10. **Tipo padrão `individual`**, escolhido de novo no formulário ao completar, em vez de aceitar nulo.
    - Trocar para nulo: médio. Seriam uma migração, cinco leitores de `tipo` e os tipos TypeScript.
11. **Filial padrão = a do usuário, num seletor já preenchido.** Completar o cadastro com outra filial **não muda** a filial das viagens já criadas.
    - Propagar para as viagens não vendidas: pequeno (um `update` na mesma transação, auditado).
    - Propagar para as vendidas: não recomendo, porque mexe no estoque da caixa.
12. **Acompanhantes opcionais, só com o nome, no atalho.** Fogem do "só nome e telefone" do Augusto, mas deixam o "por pessoa" certo e evitam depender da V2 para cada família.
    - Tirar: pequeno (some o bloco). Nesse caso, uma família vendida só ganha passageiros pela etapa 4.
13. **Pré-cadastro só junto com uma viagem.** Uma recusa queima um número de `cliente_codigo_seq`, como já acontece no cadastro de hoje.
    - Atalho avulso em `/clientes`: pequeno (a mesma action sem a viagem).
14. **Telefone repetido = mesmo DDD e mesmos 8 últimos dígitos**, conferido na action, com "mesmo assim".
    - Trocar para igualdade exata: uma função.
    - Levar o aviso também ao cadastro completo: pequeno.
15. **Aviso `pre_cadastro` um por cliente e `dados_para_faturar` um por viagem**, os dois só para viagem vendida.
    - Juntar num aviso só por cliente: o formato do aviso, pequeno.
16. **Sem renomear o cartão do Trello nem a pasta do Drive** quando o nome muda. O atalho só avisa quando o nome tem uma palavra.
    - Renomear ao completar: médio (um evento novo na fila de integrações e um processador para cada serviço).
17. **A nota fiscal não é bloqueada.**
    - Bloquear a nota de viagem com dados faltando: pequeno (a mesma função, chamada na action da nota).

## 13. Abordagens

**Como marcar o que falta**
1. **Pré-cadastro numa coluna e dados para faturar derivados da viagem (escolhida).** Cada coisa mora onde é verdade: o pré-cadastro é do cliente, e os documentos são de quem viaja. A fatura lê o derivado sob a trava.
2. Uma coluna `cadastro_completo` no cliente, como no primeiro desenho. Não sabe quem viaja em cada viagem, então não cobre a M2.
3. Tudo derivado, sem coluna. A fatura fica igual, mas o pré-cadastro não se distingue de um cliente antigo sem CPF, e o formulário não sabe se o tipo foi escolhido.

**Onde nasce o pré-cadastro**
1. **Junto com a viagem, numa action só e numa transação (escolhida).** É o fluxo pedido pelo Augusto, e não sobra cliente sem viagem.
2. Atalho em `/clientes` e, depois, a viagem pelo fluxo de hoje. São dois passos e a transação fica separada: é o que a call quer evitar.

**Telefone repetido**
1. **Conferido na action, com recusa e "mesmo assim" (escolhida).** É o mesmo desenho do "Importar mesmo assim" da 6b, e não corre o risco de perder o aviso.
2. Busca no navegador enquanto se digita. Ajuda, mas não garante nada. Pode vir depois, por cima da opção 1.

**Passageiros de quem ainda não tem cadastro**
1. **Nomes opcionais dos acompanhantes no atalho, e mudanças depois da venda pela etapa 4 (escolhida).**
2. Abrir uma exceção para editar os passageiros de uma viagem vendida. Mexe no retrato aprovado e no "por pessoa" da proposta já aceita, ou seja, é uma negociação disfarçada.

## 14. Testes e verificação

- **Domínio:**
  - `clienteRapidoSchema`: nome vazio, nome longo, telefone com máscara, telefone com 9 e com 12 dígitos, acompanhante sem nome, chave a mais recusada.
  - `viagemClienteNovoSchema`: volta antes da ida.
  - `faltasParaFaturar`: sem titular, titular sem CPF, passageiro sem número, sem validade, com validade vencida (não falta), viagem nacional (falta igual).
  - `textoDasFaltas`: singular, plural, só CPF, CPF e passaporte, nada.
  - `telefonesIguais`: com e sem o 9, DDD diferente.
  - `motivosParaNaoFaturar` com `faltas`, o detalhe e a ordem dos motivos.
- **Integração:**
  - `criarViagemComClienteNovo`:
    - cria o cliente `ECL-NNNN` com `pre_cadastro = true`, tipo `individual`, grupo = nome e a filial do usuário;
    - cria as pessoas, a viagem `ECL-NNNN-01` e os passageiros = todas as pessoas, com `proxima_viagem = 2`;
    - grava duas auditorias na mesma transação;
    - uma recusa depois de gravar o cliente (por exemplo, a viagem recusada pelo CHECK `viagens_fim_apos_inicio` num POST que pulou o schema) não deixa cliente, pessoas nem viagem.
  - A segunda viagem do mesmo cliente por `criarOrcamento` sai `-02`.
  - Os cinco perfis conseguem criar.
  - Telefone repetido: recusa com a lista e sem gravar nada; com `mesmoAssim`, cria; cliente excluído não conta; com e sem o 9 conta.
  - `salvarCliente` num pré-cadastro: sem tipo, recusa; com tipo, `pre_cadastro` vira `false` e devolve `faltasPorViagem`; CPF de outro cliente é recusado.
  - O grupo passa a "Família X" ao escolher `familia`.
  - Cliente criado pelo formulário completo nasce com `pre_cadastro = false`.
  - `emitirFatura` e `reemitirFatura`:
    - venda conferida (etapa 2) com titular sem CPF, ou com um passageiro sem passaporte, é recusada com a mensagem e o detalhe, e o contador não avança;
    - depois de cadastrar os documentos, emite;
    - apagar o passaporte depois da emissão faz a reemissão recusar;
    - por POST direto, também recusa;
    - corrida: `salvarCliente` apagando um passaporte em paralelo com a emissão espera o `for share`, e o resultado é um dos dois na ordem.
  - `listarClientes({ aviso: "pre_cadastro" })`.
  - Avisos `pre_cadastro` e `dados_para_faturar` na central: aparecem para Diretor, Consultor e Operacional, não para os financeiros, e somem ao completar.
  - Os clientes do seed e das fixtures não viram pré-cadastro depois da migração.
- **Fixtures e seeds que mudam pela M2:**
  - o helper de cliente dos testes (`tests/helpers/venda.ts`) passa a gravar CPF do titular e passaporte com validade em todas as pessoas, para os testes de fatura das etapas 2, 4 e 5 continuarem emitindo;
  - as vendas do seed que devem aparecer como "prontas" na fila ganham CPF e passaportes nos passageiros. Hoje parte das pessoas do seed não tem passaporte (`scripts/seed-local.ts:181-187`).
- **Seeds novos:**
  - `scripts/seed-local.ts` ganha um pré-cadastro com uma viagem em edição (por `seed-orcamentos`).
  - `scripts/seed-vendas.ts` ganha uma venda conferida de cliente com um passageiro sem passaporte, pelo helper `fechar` da etapa 2, para a fila mostrar o selo "Faltam dados para faturar".
- **Na tela** (build local, seed), como consultor e como fin_operacional, em 1440 e em 390 de largura:
  - `/viagens/novo` com cliente novo, com telefone repetido e com "Usar este cliente";
  - a ficha em pré-cadastro, a linha "Para faturar a viagem…" e o formulário em modo completar;
  - o chip da lista;
  - os selos na viagem;
  - os avisos na central, também como operacional;
  - a fila de faturas com o bloqueio e o detalhe.

## 15. O que fica para quem implementa

- Nomes internos.
- A extração de `criarViagemNa` sem mudar o comportamento de `criarOrcamento`, conferida pelos testes de hoje.
- A divisão do formulário novo em componente de cliente (`src/app/(app)/viagens/novo/cliente-novo.tsx`), no padrão de `FormularioOrcamento`.
- Os textos de erro não citados aqui, no tom dos que já existem.
- O desenho fino das telas no estilo atual: azul #2E5C71 dominante, laranja #F26531 só no destaque, ouro no lugar de vermelho e sem emoji.

## 16. Perguntas em aberto (ranqueadas pelo quanto mudam o que se constrói)

A pergunta sobre o que libera a fatura foi respondida (M2), e a de quem recebe o aviso também (C12). A de mudar passageiros depois da venda foi respondida pela M3. Sobram estas:

1. **Q1. Exigir o passaporte só nas viagens internacionais?** O sistema já distingue (`viagens.internacional`, `src/server/db/schema/viagens.ts:52`, padrão `true`). O desenho segue a M2 ao pé da letra e exige de todos. Se a resposta for sim, é uma condição em `faltasParaFaturar`, e a viagem nacional fatura só com o CPF do titular. (Mateus ou Augusto.)
2. **Q2. Os acompanhantes no atalho estão OK para o Augusto?** O pedido foi "só nome e telefone". Se a resposta for não, some o bloco, e uma família vendida só ganha passageiros pela negociação da etapa 4, construída por último. (Augusto.)
3. **Q3. Quando o pré-cadastro duplica um cliente que já existe** (descoberto ao completar, porque o CPF já está em outro cliente), é preciso "juntar clientes" ou "mover a viagem para o outro cliente"?
   - Hoje não existe nenhum dos dois. O código da viagem mudaria (`ECL-NNNN-NN` depende do cliente), e o cartão do Trello e a pasta do Drive ficariam com o código antigo. (Mateus.)
4. **Q4. Corrigir o nome do titular deve renomear o cartão do Trello e a pasta do Drive?** Hoje nada é renomeado. (Mateus.)

# Ampliação da atuação da IA no chat — Plano de implementação

> **For agentic workers:** Siga o plano tarefa por tarefa (TDD: teste que falha → implementação mínima → verde → commit). Marque os checkboxes (`- [ ]`) conforme avançar.

**Goal:** Ampliar o chat de IA para (1) tirar dúvidas de uso do sistema via `guia_do_sistema` filtrado por perfil, (2) consultar todos os módulos do sistema respeitando estritamente o perfil logado (inclusive Gestão e Financeiro somente leitura para perfis autorizados) e (3) propor e executar 11 ações de Operação e Comercial/Cadastros no próprio sistema com confirmação explícita na tela e execução atômica.

**Architecture:**
- Catálogo puro do guia em `src/domain/ia-guia.ts` (sem I/O, filtrado por `podeAcessar`).
- Ferramentas de leitura organizadas por camada de acesso (`ferramentasDoChat(perfil)`): gerais (`src/server/ia/ferramentas.ts` + `ferramentas-leitura.ts`), Financeiro/Gestão/Diretor (`ferramentas-financeiro.ts`) e Drive (`ferramentas-drive.ts`). Todas reutilizam as queries existentes (`exigirPerfil`) e mascaram texto livre com `protegerTexto`.
- Ações do sistema (`src/server/ia/acoes-sistema.ts`) seguem o mesmo contrato de `chat_acoes` (`proporAcao` → `pendente` 15 min → cartão na tela → `confirmarAcaoChat`). Na confirmação, ações `sistema_*` executam numa única `db.transaction` usando núcleos transacionais `...Na(tx, ...)` compartilhados com as Server Actions existentes, enquanto ações `drive_*` preservam o fluxo de 2 transações + chamada HTTP fora da transação.

**Tech Stack:** Next.js 16.4 (App Router, Server Actions), React 19.3, Drizzle + Supabase local, Zod, Vitest, adaptador OpenRouter (`src/server/integracoes/ia.ts`).

**Spec:** `docs/superpowers/specs/2026-12-15-ampliacao-ia-chat-design.md` (leia inteiro antes da Task 1; em conflito, vale o spec).

---

## Global Constraints

- Leia `node_modules/next/dist/docs/` antes de alterar código Next (`AGENTS.md`).
- `comPerfil` é sempre a primeira chamada de toda Server Action; `exigirPerfil` em toda query nova.
- Auditoria (`registrarAuditoria`) **na mesma transação** de toda alteração de domínio e do fechamento de `chat_acoes`.
- **Nenhuma chamada externa dentro de `db.transaction` nem sob `travarViagem`.**
- Nenhum teste, seed ou verificação chama OpenRouter ou Google Drive de verdade (todo teste stubba `OPENROUTER_API_KEY = ""` e usa `definirProvedorIAParaTestes` / `definirBuscarDoChatParaTestes`).
- Migração `0077_chat_acoes_sistema.sql`: mantém os 6 tipos históricos `trello_*` no CHECK do banco para compatibilidade com linhas antigas.
- **R-A5:** `ferramentasDoChat(perfil)` só envia ao modelo ferramentas compatíveis com o perfil; `executarFerramenta` e as queries revalidam no servidor.
- **R-A6:** Zero UUID de banco nas saídas ou entradas do modelo (usar código da viagem, código do cliente, `(viagem, ordem)`, `(viagem, data)`, `(setor, trecho)`, `nome`).
- **R-A7:** Nenhuma escrita no sistema acontece sem `confirmarAcaoChat(id)`; execução local sempre em transação única atômica + `revalidatePath` após commit.
- **R-A8:** Zero PII (`cpf`, `cnpj`, `passaporte`, `rg`, `nascimento`, `telefone`, `contatoTelefone`) em saídas de ferramentas; todo texto livre passa por `protegerTexto(..., conhecidos)`.
- Testes de integração só por `npm run test:integracao` (um por vez; truncam o banco); ao final da sessão, rodar `npm run seed:local`.
- Marca ECLAK: azul `verde` dominante, laranja `terracota` só destaque, erro em `ouro` (nunca vermelho), sem emoji, sem ícone de estrelinha.
- Sem merge, push em `main` ou deploy sem o "sim" explícito do Mateus.

## Review Focus

1. **Vazamento por perfil (R-A5):** Consultor e Operacional nunca recebem ferramentas financeiras/gestão/aprovações na lista nem via chamada direta a `executarFerramenta`; `fin_operacional` não vê `visao_geral_gestao` nem `pedidos_de_aprovacao`; `fin_estrategico` não vê `pedidos_de_aprovacao`; `"roteiros"` não acessa `conversar` nem `confirmarAcaoChat`.
2. **Vazamento de UUID ou PII (R-A6, R-A8):** Nenhuma resposta de ferramenta contém UUID (`/[0-9a-f]{8}-[0-9a-f]{4}-.../i`), CPF, passaporte, nascimento ou telefone (inclusive em `buscar_clientes`, `ficha_do_cliente`, `buscar_fornecedores`, `consultar_faturas_e_notas`).
3. **Prompt injection / execução sem confirmação (R-A7):** Texto malicioso em observação de cliente, comunicado ou arquivo do Drive jamais dispara execução sem `confirmarAcaoChat(id)`.
4. **Atomicidade e concorrência:** Dois cliques simultâneos em `confirmarAcaoChat(id)` para uma ação do sistema executam uma única vez; mudança de estado entre proposta e confirmação (tarefa já concluída, viagem saiu de `em_edicao`, daily já enviado, comunicado já resolvido) fecha `chat_acoes` como `falhou` sem alterar o domínio.
5. **Regressão das ações existentes:** A extração dos núcleos `...Na(tx, ...)` não altera nenhum comportamento das telas/actions de tarefas, dailies, avisos, viagens, vendas e fornecedores.

---

### Task 1: Guia de uso do sistema (`src/domain/ia-guia.ts`)

**Files:**
- Create: `src/domain/ia-guia.ts`
- Test: `tests/domain/ia-guia.test.ts`

**Interfaces — Produces:**
```ts
export const TOPICOS_GUIA = [
  "visao_geral",
  "viagens_orcamentos",
  "propostas_vendas",
  "negociacao_v2",
  "clientes_fornecedores",
  "tarefas",
  "roteiros_dailies",
  "avisos",
  "financeiro",
  "aprovacoes",
  "drive_chat",
  "todos",
] as const;
export type TopicoGuia = (typeof TOPICOS_GUIA)[number];

export type EntradaGuia = {
  topico: Exclude<TopicoGuia, "todos">;
  titulo: string;
  caminho: string;
  perfis: readonly Perfil[];
  resumo: string;
  passos: readonly string[];
  regras: readonly string[];
  noChat: string;
};

export function consultarGuia(
  perfil: Perfil,
  filtro: { topico: TopicoGuia; busca?: string },
): { entradas: Omit<EntradaGuia, "perfis">[]; aviso?: string };
```

- [ ] **Step 1: Escrever testes que falham (`tests/domain/ia-guia.test.ts`).**
  - `consultarGuia("consultor", { topico: "financeiro" })` retorna `entradas: []` e `aviso` informando falta de acesso.
  - `consultarGuia("consultor", { topico: "aprovacoes" })` retorna `entradas: []` e `aviso`.
  - `consultarGuia("fin_operacional", { topico: "visao_geral" })` não retorna entradas exclusivas de Diretor/Fin. estratégico.
  - `consultarGuia("diretor", { topico: "todos" })` retorna todas as entradas respeitando limite de 8 por chamada quando sem busca (ou filtradas por busca sem acento/caixa, ex.: `"fatura"`, `"passaporte"`, `"negociacao"`).
  - Toda entrada cujo `caminho` é rota de tela satisfaz `podeAcessar(perfil, entrada.caminho)` para todos os perfis listados em `entrada.perfis`.
- [ ] **Step 2:** `npm test -- ia-guia` → FAIL.
- [ ] **Step 3:** Implementar `src/domain/ia-guia.ts` com entradas curadas e fiéis às telas reais (incluindo faturas imutáveis — cancelar e emitir outra; viagem primeiro / pré-cadastro de cliente em `/viagens/novo` e `/clientes/novo`; negociação V2 pós-venda; tarefas automáticas da venda e do roteiro; dailies; caixa de experiência; reembolsos; conciliação OFX; o que o chat executa vs o que só se faz nas telas). Reutilizar normalização sem acento (`NFD` + strip diacríticos).
- [ ] **Step 4:** `npm test -- ia-guia` → PASS; `npm run typecheck`.
- [ ] **Step 5:** Commit `feat(ia): catálogo do guia de uso do sistema filtrado por perfil`.

---

### Task 2: Domínio das ações do sistema e textos do chat

**Files:**
- Modify: `src/domain/chat-acoes.ts`
- Modify: `src/domain/chat.ts`
- Modify: `tests/domain/chat-acoes.test.ts`
- Modify: `tests/domain/chat.test.ts`

**Interfaces — Produces:**
```ts
// em src/domain/chat-acoes.ts
export const TIPOS_ACAO_DRIVE = [
  "drive_enviar_arquivo",
  "drive_criar_pasta",
  "drive_renomear",
  "drive_mover",
] as const;

export const TIPOS_ACAO_SISTEMA = [
  "sistema_criar_tarefa",
  "sistema_concluir_tarefa",
  "sistema_atribuir_tarefa",
  "sistema_gerar_daily",
  "sistema_marcar_daily",
  "sistema_criar_comunicado",
  "sistema_resolver_comunicado",
  "sistema_criar_viagem",
  "sistema_adicionar_servico",
  "sistema_registrar_negociacao",
  "sistema_criar_fornecedor",
] as const;

export const TIPOS_ACAO_CHAT = [...TIPOS_ACAO_DRIVE, ...TIPOS_ACAO_SISTEMA] as const;
export type TipoAcaoDrive = (typeof TIPOS_ACAO_DRIVE)[number];
export type TipoAcaoSistema = (typeof TIPOS_ACAO_SISTEMA)[number];
export type TipoAcaoChat = (typeof TIPOS_ACAO_CHAT)[number];

export const TIPOS_ACAO_SEM_VIAGEM = [
  "sistema_criar_comunicado",
  "sistema_resolver_comunicado",
  "sistema_criar_viagem",
  "sistema_criar_fornecedor",
] as const;

export function ehAcaoDrive(nome: unknown): nome is TipoAcaoDrive;
export function ehAcaoSistema(nome: unknown): nome is TipoAcaoSistema;
export function linkInternoSeguro(link: unknown): string | null; // só caminhos relativos whitelisted (/viagens/, /fornecedores, /avisos, /tarefas, /dailies, /clientes), sem //, sem controle
```

- [ ] **Step 1: Atualizar testes de domínio (`chat-acoes.test.ts` e `chat.test.ts`).**
  - Schemas `.strict()` das 11 ações `sistema_*`: recusam chaves extras, validam limites de texto, rejeitam `prazoData` + `prazoDiasAntes` simultâneos em `sistema_criar_tarefa`, exigem `fim >= inicio` em `sistema_criar_viagem`, validam enums `CATEGORIAS_TAREFA`, `SETORES`, `TIPOS_ITEM_ENTRADA`, `TIPOS_SERVICO`, `MODALIDADES`, `"revisado" | "enviado"`.
  - `tituloDaAcao`, `linhasDaAcao` e `resumoDaAcao` cobrindo todas as 15 ações (4 Drive + 11 sistema).
  - `linkInternoSeguro`: aceita `"/viagens/abc/tarefas"`, `"/avisos"`, `"/fornecedores/123"`; recusa `"//evil.com"`, `"https://drive.google.com/x"`, `"javascript:alert(1)"`, `"/admin/usuarios"`, `""`.
  - `saudacaoDoChat` e `rodapeDoChat` com `drive: false` e `drive: true`.
- [ ] **Step 2:** `npm test -- chat` → FAIL.
- [ ] **Step 3:** Implementar em `src/domain/chat-acoes.ts` e `src/domain/chat.ts`.
- [ ] **Step 4:** `npm test -- chat` → PASS; `npm run typecheck`.
- [ ] **Step 5:** Commit `feat(chat): domínio das 11 ações do sistema e validação de links internos`.

---

### Task 3: Migração `0077_chat_acoes_sistema.sql` e schema Drizzle

**Files:**
- Create: `drizzle/0077_chat_acoes_sistema.sql` (e entrada correspondente em `drizzle/meta/_journal.json` / snapshot via `npm run db:generate` ou migração custom conforme padrão do repo)
- Modify: `src/server/db/schema/chat.ts`
- Modify: `tests/integracao/chat-schema.test.ts`

**Interfaces — Produces:**
- `chatAcoes` com `TIPOS_ACAO_CHAT_NO_BANCO` contendo os 6 legados `trello_*`, os 4 `drive_*` e os 11 `sistema_*`.
- CHECK `chat_acoes_viagem_coerente` exigindo `viagem_id IS NULL` exatamente para `('trello_criar_cartao', 'sistema_criar_comunicado', 'sistema_resolver_comunicado', 'sistema_criar_viagem', 'sistema_criar_fornecedor')` e `viagem_id IS NOT NULL` para os demais.

- [ ] **Step 1: Atualizar `tests/integracao/chat-schema.test.ts`.**
  - Aceita inserir cada tipo `sistema_*` respeitando `viagem_id` (nulo nos 4 sem viagem; obrigatório nos 7 de viagem).
  - Recusa `sistema_criar_tarefa` com `viagem_id = null` e recusa `sistema_criar_comunicado` com `viagem_id` preenchido.
  - Continua aceitando linhas legadas `trello_*` e recusando tipos desconhecidos (`'financeiro_baixar'`).
- [ ] **Step 2:** `npm run test:integracao -- chat-schema` → FAIL.
- [ ] **Step 3:** Atualizar `src/server/db/schema/chat.ts` e gerar/criar `drizzle/0077_chat_acoes_sistema.sql` com `ALTER TABLE "chat_acoes" DROP CONSTRAINT ...; ALTER TABLE "chat_acoes" ADD CONSTRAINT ...;`. Aplicar com `npm run db:migrate`.
- [ ] **Step 4:** `npm run test:integracao -- chat-schema` e `npm run test:integracao -- rls` → PASS; validar migração do zero (`npx supabase db reset && npm run db:migrate`).
- [ ] **Step 5:** Commit `feat(chat): migração 0077 para tipos de ações do sistema em chat_acoes`.

---

### Task 4: Extração dos núcleos transacionais `...Na(tx)` (sem duplicar regras)

**Files:**
- Create: `src/server/operacao/tarefas-nucleo.ts`
- Create: `src/server/avisos/comunicados.ts`
- Create: `src/server/viagens/itens-nucleo.ts`
- Create: `src/server/fornecedores/nucleo.ts`
- Modify: `src/server/operacao/dailies.ts`
- Modify: `src/server/vendas/negociacao.ts`
- Modify: `src/server/actions/tarefas.ts`, `src/server/actions/dailies.ts`, `src/server/actions/avisos.ts`, `src/server/actions/viagens.ts`, `src/server/actions/vendas.ts`, `src/server/actions/fornecedores.ts`

**Interfaces — Produces:**
```ts
// src/server/operacao/tarefas-nucleo.ts
export async function criarTarefaNa(tx: Transacao, usuarioId: string, viagemId: string, dados: TarefaValidada): Promise<{ id: string; ordem: number } | Falha>;
export async function concluirTarefaNa(tx: Transacao, usuarioId: string, tarefaId: string): Promise<{ viagemId: string } | Falha>;
export async function atribuirTarefaNa(
  tx: Transacao,
  usuarioId: string,
  tarefaId: string,
  mudanca: { responsavel?: ResponsavelEntrada; prazo?: Prazo | null; atualizarResponsavel: boolean; atualizarPrazo: boolean },
): Promise<{ viagemId: string } | Falha>;

// src/server/operacao/dailies.ts (acréscimo)
export async function mudarEstadoDailyNa(
  tx: Transacao,
  usuarioId: string,
  dailyId: string,
  para: "revisado" | "enviado" | "desfazer_envio",
): Promise<{ viagemId: string } | Falha>;

// src/server/avisos/comunicados.ts
export function invalidarCacheAvisos(): void;
export async function criarComunicadoNa(tx: Transacao, usuarioId: string, dados: ComunicadoValidado): Promise<{ id: string }>;
export async function resolverComunicadoNa(tx: Transacao, usuario: UsuarioAtual, comunicadoId: string): Promise<{ ok: true } | Falha>;

// src/server/viagens/itens-nucleo.ts
export async function criarItemViagemNa(tx: Transacao, usuarioId: string, viagemId: string, dados: ItemValidado, regras: Regras): Promise<{ id: string } | Falha>;

// src/server/vendas/negociacao.ts (acréscimo)
export async function registrarNegociacaoNa(tx: Transacao, usuarioId: string, viagemId: string, motivo: string): Promise<{ modo: "pre_venda" | "pos_venda" } | Falha>;

// src/server/fornecedores/nucleo.ts
export async function criarFornecedorNa(tx: Transacao, usuarioId: string, dados: FornecedorValidado): Promise<{ id: string }>;
```

- [ ] **Step 1:** Extrair cada núcleo mantendo 100% das travas (`travarViagem`, `for update`), validações e chamadas de `registrarAuditoria` na mesma transação.
- [ ] **Step 2:** Refatorar as 6 Server Actions correspondentes para delegar aos núcleos (preservando `comPerfil`, `revalidatePath` e todas as mensagens de erro exatamente iguais).
- [ ] **Step 3:** Rodar regressão completa das actions tocadas: `npm run test:integracao -- tarefas`, `dailies`, `avisos`, `viagens`, `vendas`, `negociacoes`, `fornecedores` → TODOS PASS.
- [ ] **Step 4:** `npm run typecheck`.
- [ ] **Step 5:** Commit `refactor(server): extrair núcleos transacionais de operação e comercial para reuso no chat`.

---

### Task 5: Ferramentas de leitura gerais e `guia_do_sistema`

**Files:**
- Create: `src/server/ia/ferramentas-leitura.ts`
- Modify: `src/server/ia/ferramentas.ts`

**Interfaces — Produces:**
- `FERRAMENTAS_LEITURA_GERAIS: FerramentaIA[]` contendo:
  - `guia_do_sistema`
  - `buscar_tarefas`
  - `consultar_roteiro_e_dailies`
  - `buscar_clientes`
  - `ficha_do_cliente`
  - `buscar_fornecedores`
  - `listar_avisos`
  - `listar_propostas`
- Enriquecimento de `minhas_tarefas` (inclui `ordem`) e `resumo_da_viagem` (inclui `roteiro` e `caixaExperiencia`, sem custos fora da camada estratégica).
- `executarLeituraGeral(nome, entrada, ctx): Promise<ResultadoExecucaoFerramenta>` (com serialização protegida por `protegerTexto` e sem nenhum UUID/PII).

- [ ] **Step 1:** Escrever os testes de leitura geral (podem iniciar em `tests/integracao/chat-leitura-ampliada.test.ts` — bloco "Leituras gerais e guia"):
  - `guia_do_sistema` respeita perfil (Consultor não vê guia do financeiro; Diretor vê tudo).
  - `buscar_tarefas` retorna `ordem` e filtra por visão (`minhas`, `sem_responsavel`, `todas`), situação e viagem.
  - `buscar_clientes` e `ficha_do_cliente` retornam código, preferências, alertas e `temCpf`/`temPassaporte`, mas **jamais** retornam telefone, CPF, passaporte, nascimento ou UUIDs.
  - `buscar_fornecedores` não retorna `contatoTelefone` nem UUID.
  - `consultar_roteiro_e_dailies` retorna status/dias do roteiro e dailies protegidos.
  - `listar_avisos` respeita setores do perfil (`consultor` não vê avisos do setor Financeiro/Gestão).
  - `listar_propostas` omite valores estratégicos para Consultor/Operacional.
- [ ] **Step 2:** `npm run test:integracao -- chat-leitura-ampliada` → FAIL.
- [ ] **Step 3:** Implementar `src/server/ia/ferramentas-leitura.ts` e conectar em `src/server/ia/ferramentas.ts`.
- [ ] **Step 4:** `npm run test:integracao -- chat-leitura-ampliada` e `npm run test:integracao -- chat` → PASS.
- [ ] **Step 5:** Commit `feat(ia): ferramentas de guia de uso e leitura geral do sistema`.

---

### Task 6: Ferramentas de leitura Financeiro, Gestão e Diretor + filtro por perfil (R-A5)

**Files:**
- Create: `src/server/ia/ferramentas-financeiro.ts`
- Modify: `src/server/ia/ferramentas.ts`
- Modify: `tests/integracao/chat-leitura-ampliada.test.ts`

**Interfaces — Produces:**
```ts
// em src/server/ia/ferramentas-financeiro.ts
export const FERRAMENTAS_FINANCEIRO: FerramentaIA[]; // consultar_lancamentos, consultar_caixa, consultar_faturas_e_notas, consultar_reembolsos_e_negociacoes, consultar_estoque_e_cartoes
export const FERRAMENTAS_GESTAO: FerramentaIA[];     // visao_geral_gestao
export const FERRAMENTAS_DIRETOR: FerramentaIA[];    // pedidos_de_aprovacao
export function ehLeituraFinanceiroOuGestao(nome: string): boolean;
export function executarLeituraFinanceiroOuGestao(nome: string, entrada: unknown, ctx: ContextoFerramenta): Promise<ResultadoExecucaoFerramenta>;

// em src/server/ia/ferramentas.ts (assinatura atualizada)
export function ferramentasDoChat(perfil: Perfil): FerramentaIA[];
```

- [ ] **Step 1: Adicionar testes da matriz de perfis e leituras financeiras/gestão em `tests/integracao/chat-leitura-ampliada.test.ts`.**
  - `ferramentasDoChat("consultor")` e `ferramentasDoChat("operacional")`: zero ferramentas de `FERRAMENTAS_FINANCEIRO`, `FERRAMENTAS_GESTAO` ou `FERRAMENTAS_DIRETOR`.
  - `ferramentasDoChat("fin_operacional")`: tem `FERRAMENTAS_FINANCEIRO`, mas NÃO tem `visao_geral_gestao` nem `pedidos_de_aprovacao`.
  - `ferramentasDoChat("fin_estrategico")`: tem `FERRAMENTAS_FINANCEIRO` + `visao_geral_gestao`, mas NÃO tem `pedidos_de_aprovacao`.
  - `ferramentasDoChat("diretor")`: tem todas.
  - Defesa em profundidade: chamar `executarFerramenta("consultar_caixa", {}, ctxConsultor)` ou `executarFerramenta("pedidos_de_aprovacao", {}, ctxFinEstrategico)` retorna `{ erro: true, conteudo: "Sem permissão para esta consulta." }`.
  - Cada ferramenta financeira/gestão/diretor retorna os dados formatados em pt-BR, sem UUIDs e sem CPF/CNPJ/telefone crus.
- [ ] **Step 2:** `npm run test:integracao -- chat-leitura-ampliada` → FAIL.
- [ ] **Step 3:** Implementar `src/server/ia/ferramentas-financeiro.ts` e atualizar `ferramentasDoChat(perfil)` + `executarFerramenta` em `src/server/ia/ferramentas.ts` (passando `usuario.perfil` em `src/server/actions/chat.ts`).
- [ ] **Step 4:** `npm run test:integracao -- chat-leitura-ampliada` e `chat-leitura` → PASS; `npm run typecheck`.
- [ ] **Step 5:** Commit `feat(ia): ferramentas de leitura de financeiro, gestão e aprovações por perfil`.

---

### Task 7: Propostas das 11 ações do sistema (`src/server/ia/acoes-sistema.ts`)

**Files:**
- Create: `src/server/ia/acoes-sistema.ts`
- Modify: `src/server/ia/acoes.ts`
- Modify: `src/server/ia/ferramentas.ts`

**Interfaces — Produces:**
```ts
// em src/server/ia/acoes-sistema.ts
export const FERRAMENTAS_ACAO_SISTEMA: FerramentaIA[];
export async function prepararPropostaSistema(
  ctx: ContextoFerramenta,
  tipo: TipoAcaoSistema,
  entradaValidada: unknown,
): Promise<{ viagemId: string | null; alvo: Record<string, unknown>; dados: Record<string, unknown> } | { erro: string }>;
```

- [ ] **Step 1: Escrever testes de proposta (`tests/integracao/chat-acoes-sistema.test.ts` — bloco "Propostas").**
  - Cada uma das 11 ferramentas grava linha `pendente` em `chat_acoes`, devolve `MSG_PROPOSTA_REGISTRADA` ao modelo, **não altera nenhuma tabela de domínio**, e retorna `proposta` com `titulo` e `linhas` montados no servidor.
  - Erros claros de resolução/pré-condição:
    - tarefa em viagem não vendida → erro;
    - concluir/atribuir tarefa já concluída ou ordem inexistente → erro;
    - responsável ambíguo ou inativo → erro listando nomes ativos;
    - daily em data fora do roteiro ou já enviado → erro;
    - comunicado ambíguo (2 comunicados casam com trecho) → erro pedindo trecho mais específico;
    - comunicado de setor que o usuário não recebe nem criou → erro;
    - viagem para cliente inexistente ou passageiro que não pertence ao cliente → erro;
    - adicionar serviço em viagem `vendida` ou `aguardando_aprovacao` → erro;
    - registrar negociação em viagem `em_edicao` → erro;
    - fornecedor com nome duplicado ativo → erro.
  - Limite de 3 propostas por pergunta continua valendo (misturando ações de sistema e Drive).
  - Prompt injection via observação/comunicado não confirma nem executa nada.
- [ ] **Step 2:** `npm run test:integracao -- chat-acoes-sistema` → FAIL.
- [ ] **Step 3:** Implementar `FERRAMENTAS_ACAO_SISTEMA` e `prepararPropostaSistema`, integrar em `proporAcao` (`src/server/ia/acoes.ts`) e incluir `FERRAMENTAS_ACAO_SISTEMA` em `ferramentasDoChat(perfil)` (`src/server/ia/ferramentas.ts`). Atualizar `CHAVES_ALVO_AUDITORIA` em `acoes.ts` com os novos rótulos seguros (nunca texto livre de comunicado/observação/motivo na auditoria de `chat_acoes`).
- [ ] **Step 4:** `npm run test:integracao -- chat-acoes-sistema` (bloco propostas) e `chat-propostas` → PASS.
- [ ] **Step 5:** Commit `feat(ia): propostas das 11 ações de operação e comercial no chat`.

---

### Task 8: Execução atômica das ações do sistema em `confirmarAcaoChat`

**Files:**
- Modify: `src/server/ia/acoes-sistema.ts`
- Modify: `src/server/actions/chat-acoes.ts`
- Modify: `tests/integracao/chat-acoes-sistema.test.ts`

**Interfaces — Produces:**
```ts
// em src/server/ia/acoes-sistema.ts
export type ExtrasExecucaoSistema = { encerramentoDaily?: string; regras?: Regras };
export async function carregarExtrasSistema(tipo: TipoAcaoSistema): Promise<ExtrasExecucaoSistema>;
export async function executarAcaoSistemaNa(
  tx: Transacao,
  usuario: UsuarioAtual,
  acao: ChatAcao,
  extras: ExtrasExecucaoSistema,
): Promise<
  | { ok: true; link: string | null; caminhosRevalidar: string[]; invalidarAvisos?: boolean; alvoAtualizado?: Record<string, string> }
  | { ok: false; erro: string }
>;
```

- [ ] **Step 1: Completar `tests/integracao/chat-acoes-sistema.test.ts` (bloco "Execução, atomicidade e concorrência").**
  - Para **todas as 11 ações**: `proporAcao` → `confirmarAcaoChat` → verifica efeito real na tabela de domínio (`tarefas`, `dailies`, `avisos_comunicados`, `viagens`, `itens_viagem`, `negociacoes`/`viagens`, `fornecedores`), auditoria na tabela de domínio, auditoria em `chat_acoes`, `situacao = 'feita'` e `link` interno seguro.
  - Concorrência: duas chamadas `Promise.all([confirmarAcaoChat(id), confirmarAcaoChat(id)])` → exatamente uma retorna `ok: true` e cria/altera o registro; a outra retorna `ok: false` ("Esta ação já foi executada.").
  - Mudança de estado entre proposta e confirmação:
    - tarefa concluída por outro usuário antes da confirmação → `falhou`, sem alterar a tarefa;
    - viagem excluída ou saída de `em_edicao` antes de confirmar `sistema_adicionar_servico` → `falhou`, sem inserir item;
    - comunicado resolvido antes da confirmação → `falhou`;
    - daily marcado como enviado antes da confirmação → `falhou`.
  - Cancelar, expirar (15 min) e confirmar proposta de outro usuário → recusados sem efeito.
- [ ] **Step 2:** `npm run test:integracao -- chat-acoes-sistema` → FAIL.
- [ ] **Step 3:** Implementar `carregarExtrasSistema` e `executarAcaoSistemaNa` em `src/server/ia/acoes-sistema.ts`; atualizar `confirmarAcaoChat` em `src/server/actions/chat-acoes.ts` para rotear `ehAcaoSistema(acao.tipo)` pelo caminho de transação única atômica + `revalidatePath` + `invalidarCacheAvisos`, preservando intacto o caminho de `drive_*`.
- [ ] **Step 4:** `npm run test:integracao -- chat-acoes-sistema` e `chat-execucao` → PASS; `npm run typecheck`.
- [ ] **Step 5:** Commit `feat(ia): execução atômica das ações do sistema em confirmarAcaoChat`.

---

### Task 9: Orquestração do chat (`chat.ts`) e painel lateral (`chat-ia.tsx`)

**Files:**
- Modify: `src/server/actions/chat.ts`
- Modify: `src/components/chat-ia.tsx`
- Modify: `tests/integracao/chat.test.ts` (se algum assert de texto de sistema/saudação mudou)

**Interfaces — Produces:**
- `sistema(usuario, { drive })` em `src/server/actions/chat.ts`:
  - Monta o escopo exato conforme o perfil (`diretor`, `fin_estrategico`, `fin_operacional`, `consultor`, `operacional`) + Drive se ligado.
  - Regras explícitas sobre: consultar `guia_do_sistema` para dúvidas de uso; usar `sistema_*` apenas para propor ações (nunca dizer que já executou); encaminhar financeiro, aprovações, cliente novo com telefone/documentos e exclusões para as telas; manter texto simples sem Markdown/tabelas/emoji e datas em `dd/mm/aaaa`.
- `CartaoProposta` em `src/components/chat-ia.tsx`:
  - Se `linkInternoSeguro(faseAtual.link)` → renderiza `<Link href={link} onClick={onFechar}>Abrir no sistema</Link>`.
  - Senão, se `faseAtual.link` for `https://` do Drive → mantém `<a href={link} target="_blank" rel="noopener noreferrer">Abrir no Drive</a>`.
- Placeholder atualizado para `"Pergunte, tire uma dúvida ou peça uma ação"`.

- [ ] **Step 1:** Atualizar `src/server/actions/chat.ts` e `src/components/chat-ia.tsx`.
- [ ] **Step 2:** Verificar e ajustar (se necessário) testes em `tests/integracao/chat.test.ts`, `tests/integracao/chat-propostas.test.ts`, `tests/integracao/chat-execucao.test.ts` (sem enfraquecer nenhum teste de segurança).
- [ ] **Step 3:** Rodar `npm test` e `npm run typecheck` → PASS.
- [ ] **Step 4:** Commit `feat(chat): atualizar prompt por perfil e links internos no cartão de confirmação`.

---

### Task 10: Verificação ponta a ponta, build e revisão visual

**Files:**
- Modify: `docs/HANDOFF.md` (seção de organização do código / migração 0077) — somente se o Mateus pedir ou na conclusão do PR.

- [ ] **Step 1:** Rodar todos os testes de domínio: `npm test` → PASS.
- [ ] **Step 2:** Rodar `npm run typecheck` → PASS.
- [ ] **Step 3:** Rodar toda a suíte de integração do chat e dos módulos tocados (um comando por vez, conforme Global Constraints):
  - `npm run test:integracao -- chat-schema`
  - `npm run test:integracao -- chat`
  - `npm run test:integracao -- chat-leitura`
  - `npm run test:integracao -- chat-leitura-ampliada`
  - `npm run test:integracao -- chat-propostas`
  - `npm run test:integracao -- chat-execucao`
  - `npm run test:integracao -- chat-acoes-sistema`
  - `npm run test:integracao -- rls`
- [ ] **Step 4:** Restaurar seed local: `npm run seed:local`.
- [ ] **Step 5:** `npm run build` → PASS.
- [ ] **Step 6:** Subir servidor local com `OPENROUTER_API_KEY=falsa` e `OPENROUTER_API_URL=http://127.0.0.1:...` (provedor falso local) e validar visualmente em **1440px** e **390px**:
  - saudação, rodapé e placeholder;
  - resposta do `guia_do_sistema`;
  - cartão de proposta de ação do sistema nos estados pendente, executando, feito (com link `Abrir no sistema`), cancelado, erro (em `ouro`) e expirado;
  - alternar entre perfis (`diretor`, `consultor`, `fin_operacional`) confirmando a segregação de acesso.

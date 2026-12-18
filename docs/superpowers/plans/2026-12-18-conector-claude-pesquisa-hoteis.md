# Conector do Claude (pesquisa de hotéis) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O sistema vira um conector personalizado do Claude (servidor MCP remoto com OAuth próprio). Pelo conector, o Claude de cada pessoa busca e lê uma viagem e grava nela uma pesquisa de hotéis; a equipe vê a pesquisa na página da viagem.

**Architecture:**
- Regras puras (constantes, lista de retorno, `volta` do login, zod da pesquisa e da ficha, passageiros para a pesquisa, texto do preço) em `src/domain/conector.ts`.
- Servidor OAuth mínimo em `src/server/conector/oauth.ts`. Tokens opacos, guardados só como hash SHA-256; códigos, concessões e tokens no banco.
- Ferramentas do MCP em `src/server/conector/ferramentas.ts`, servidor MCP em `src/server/conector/mcp.ts`, sobre `@modelcontextprotocol/server` v2, sem estado.
- Rotas: `/.well-known/*`, `/api/oauth/*`, `/api/mcp`. Consentimento em `/conector/autorizar`.
- Seção "Pesquisas de hotéis" na página da viagem e cartão "Conector do Claude" em Admin › Integrações.

**Tech Stack:** Next.js 16.4 (route handlers, Server Actions, `proxy.ts`), Drizzle, Zod 4, Vitest, Playwright headless (verificação), `@modelcontextprotocol/server` 2.x. Antes de escrever código, leia em `node_modules/next/dist/docs/` as páginas de route handlers e de proxy (AGENTS.md). Antes da Task 5, leia o README e os tipos de `node_modules/@modelcontextprotocol/server`: a v2 saiu em 27/07/2026, depois do treino do modelo, então nada de API de memória.

**Spec:** `docs/superpowers/specs/2026-12-18-conector-claude-pesquisa-hoteis-design.md` (decisões Q1–Q26, rulings R-C1–R-C12). Padrões seguidos: `docs/superpowers/specs/2026-12-17-integracao-infotera-design.md` (cartão de integração, proxy, RLS) e `src/server/ia/ferramentas.ts` (código ECL e máscara).

**Branch:** `claude/conector-claude`, a partir de `main` (`192c5a6`).

## Global Constraints

- **Nenhuma chamada a modelo de IA.** O sistema só responde ao Claude. Nada de OpenRouter nem de API da Anthropic neste trabalho.
- **Desligado por padrão.** Só liga com `CONECTOR_CLAUDE_LIGADO=1` e `NEXT_PUBLIC_SITE_URL` em `https:` (ou loopback HTTP nos testes). Desligado: `/.well-known/oauth-*`, `/api/oauth/*` e `/api/mcp` respondem **404**; `/conector/autorizar` mostra "Conector desligado".
- **URLs** (`<site>` = `NEXT_PUBLIC_SITE_URL` sem barra no fim):
  - recurso: `<site>/api/mcp`;
  - emissor: `<site>`;
  - metadados do recurso: `<site>/.well-known/oauth-protected-resource/api/mcp` (também em `/.well-known/oauth-protected-resource`);
  - autorização: `<site>/conector/autorizar`; token: `<site>/api/oauth/token`; registro: `<site>/api/oauth/registrar`.
- **OAuth:**
  - escopo `pesquisa-hoteis` (mais `offline_access` aceito); PKCE só `S256`; cliente público (`token_endpoint_auth_method` = `none`);
  - retornos aceitos: só `https://claude.ai/api/mcp/auth_callback` e `https://claude.com/api/mcp/auth_callback`;
  - código: 10 min, uso único. Acesso: 3600 s. Concessão: 30 dias a partir do consentimento, sem prorrogação;
  - refresh trocado a cada uso; reuso de refresh já trocado revoga a concessão;
  - erros no formato do RFC 6749, JSON, com `Cache-Control: no-store`.
- **Perfis** que conectam: `diretor`, `operacional`, `consultor` (`PERFIS_CONECTOR`). O consultor só busca, lê e grava viagens com `viagens.consultor_id = u.id`. Toda chamada ao MCP e toda renovação conferem `usuarioAtivoPorId` e o perfil.
- **Segredos.** Token, código e `client_secret` (não há) nunca em log, auditoria ou mensagem de erro. No banco, só o hash SHA-256. Comparação de hash sem atalho (lookup pela pk do hash).
- **O que o MCP nunca entrega:** nome de cliente ou passageiro, CPF, passaporte, telefone, e-mail, nascimento, `observacoes`, `pref_assento`, preço de venda, margem, câmbio aplicado. Todo texto livre entregue passa por `protegerTexto(texto, await conhecidosDoSistema())`.
- **Gravação.**
  - Só `salvar_pesquisa_hoteis`, só com a viagem em `em_edicao` ou `devolvido`.
  - Até 20 fichas, 10 links por ficha (só `https:`, até 500 caracteres), nome até 200, resumo até 4.000, pontos de atenção até 1.000, operadora até 120.
  - Até 30 pesquisas por viagem por dia (Cuiabá).
  - Moeda: 3 letras maiúsculas. Valor: texto decimal com ponto e até 2 casas (`"1234.50"`).
- **Auditoria** (`registrarAuditoria`, na mesma transação):
  - pesquisa salva: `tabela: "pesquisas_hoteis"`, `acao: "criar"`;
  - pesquisa apagada: `acao: "excluir"`;
  - concessão criada: `tabela: "conector_concessoes"`, `acao: "criar"`;
  - concessão revogada: `acao: "excluir"`.
- **Banco.** Tabelas novas com RLS ligado (migração custom) e nas listas de `tests/integracao/rls.test.ts`.
- **Textos** em pt-BR, como na spec §6.3–§6.5.
- **Testes.**
  - Domínio: `npm test`.
  - Integração: `npm run test:integracao`. Ele zera o banco local; depois rode `npx supabase db reset && npm run db:migrate && npm run seed:local`.
  - Gate de cada task: `npm run lint && npm run typecheck && npm test`, mais o arquivo de integração da task.

## Review Focus

- **Duas renovações ao mesmo tempo com o mesmo refresh** (o Claude repete por falha de rede): exatamente uma recebe tokens novos e a outra `invalid_grant` com a concessão revogada (R-C4). Nunca as duas. O teste fica na Task 3.
- **Código ECL digitado de outro jeito** (`ecl 147-1`, `ECL-0147-01`, `147-01`): as ferramentas aceitam o que o parser do chat aceita (`/^\s*ECL-?\s*(\d{1,6})(?:\s*-\s*(\d{1,4}))?\s*$/i`). O que não reconhecem recusam com o formato esperado. O teste fica na Task 5.
- **Valor em formato brasileiro ou com símbolo** (`"1.234,50"`, `"€ 180"`): a gravação recusa e a mensagem diz o campo e o formato esperado; nunca grava o valor errado. Os testes ficam nas Tasks 1 e 5.
- **Viagem sem passageiros, com passageiro removido** (`pessoas.removido_em`) **ou sem data de nascimento**: `ler_viagem` não quebra. O removido não conta, e quem não tem nascimento vai para `passageirosSemNascimento`. Os testes ficam nas Tasks 1 e 5.
- **Conector desligado depois de alguém conectar:** o MCP responde 404 (não 401, que faria o Claude tentar o login de novo), e o token antigo volta a valer se religar e ainda estiver no prazo. O teste fica na Task 5.

---

### Task 1: Domínio do conector

**Files:**
- Create: `src/domain/conector.ts`
- Test: `tests/domain/conector.test.ts`

**Interfaces:**
- Produces:
  - Constantes:
    - `ESCOPO_CONECTOR = "pesquisa-hoteis"`, `RETORNOS_CLAUDE` (as duas URLs), `PERFIS_CONECTOR = ["diretor","operacional","consultor"] as const`;
    - `DURACAO_ACESSO_S = 3600`, `DURACAO_CODIGO_S = 600`, `DURACAO_CONCESSAO_DIAS = 30`;
    - `LIMITES_PESQUISA = { fichas: 20, links: 10, link: 500, nome: 200, resumo: 4000, pontosAtencao: 1000, operadora: 120, porViagemPorDia: 30 }`.
  - `retornoPermitido(uri: string): boolean`: igualdade exata com `RETORNOS_CLAUDE`.
  - `voltaSegura(v: unknown): string | null`: aceita só caminho que começa com uma barra, sem `//`, sem `\`, sem `://`, até 2.000 caracteres.
  - Esquemas e tipos:
    - `precoSchema` (`{ moeda, valor, base: "por_noite" | "total" }`);
    - `precoWebSchema` (`precoSchema` mais `site`, `consultado_em` como `AAAA-MM-DD`, `datas` texto até 100);
    - `fichaSchema`, `pesquisaSchema` (`{ operadora, data_cotacao?, resumo, fichas }`);
    - tipos `Ficha` e `PesquisaHoteis`.
    - As mensagens zod dizem o campo e o formato (ex.: "fichas[2].preco_web.valor: use número com ponto, como 1234.50").
  - `passageirosParaPesquisa(nascimentos: (string | null)[], inicio: string): { adultos: number; idadesCriancas: number[]; semNascimento: number }`: criança = idade menor que 18 na data `inicio`, usando `idade()` de `src/domain/clientes.ts`.
  - `textoPrecoWeb(p: PrecoWeb | null, formatar: (moeda: string, valor: string) => string): string`: devolve `"encontrado em <site> em <dd/mm/aaaa>, para <datas>"` ou `"não encontrado"`.

- [ ] **Step 1: Escrever os testes**, em `tests/domain/conector.test.ts`:
  - `retornoPermitido`: as duas URLs do Claude valem; recusa `https://claude.ai/api/mcp/auth_callback/` (barra a mais), `http://claude.ai/...`, `https://evil.test/...`, `https://claude.ai.evil.test/api/mcp/auth_callback`.
  - `voltaSegura`:
    - aceita `"/conector/autorizar?client_id=x&state=y"`;
    - recusa `"//evil.test"`, `"https://evil.test"`, `"/\\evil"`, `"javascript:alert(1)"`, `""`, `123`.
  - `pesquisaSchema`:
    - aceita uma pesquisa válida com 1 ficha e `preco_web: null`;
    - recusa 21 fichas, link `http://`, link `javascript:`, moeda `"eur"`, valor `"1.234,50"` e `"€ 180"` (a mensagem contém o caminho do campo), resumo com 4.001 caracteres.
  - `passageirosParaPesquisa`, com `inicio: "2027-06-10"`:
    - `["1990-01-01", "2015-06-10", "2015-06-11", null]` → `{ adultos: 1, idadesCriancas: [12, 11], semNascimento: 1 }`;
    - `[]` → `{ adultos: 0, idadesCriancas: [], semNascimento: 0 }`;
    - quem faz 18 no dia do início é adulto.
  - `textoPrecoWeb`, com `{ moeda: "EUR", valor: "180.00", base: "por_noite", site: "booking.com", consultado_em: "2026-12-18", datas: "10 a 14/06/2027" }` → `"encontrado em booking.com em 18/12/2026, para 10 a 14/06/2027"`; `null` → `"não encontrado"`.
- [ ] **Step 2:** `npm test -- tests/domain/conector.test.ts`. Deve FALHAR (módulo não existe).
- [ ] **Step 3:** Implementar `src/domain/conector.ts` com as interfaces acima.
- [ ] **Step 4:** `npm test -- tests/domain/conector.test.ts`. Deve PASSAR.
- [ ] **Step 5:** Commit `feat(conector): domínio (retornos, volta, pesquisa, passageiros)`.

### Task 2: Configuração, tabelas, proxy

**Files:**
- Modify:
  - `src/server/integracoes/config.ts` (`VARIAVEIS`, `configConector`);
  - `src/domain/integracoes.ts` (`INTEGRACOES` ganha `"conector_claude"` no fim);
  - `src/server/queries/integracoes.ts` (`NOMES.conector_claude`: "Conector do Claude", descrição "Permite que o Claude de cada pessoa leia viagens e salve pesquisas de hotéis.");
  - `tests/setup-env.ts`, `.env.example`;
  - `src/server/proxy-caminhos.ts`, `src/proxy.ts`, `tests/domain/proxy-caminhos.test.ts`;
  - `src/server/db/schema/index.ts`, `tests/integracao/rls.test.ts`, `tests/integracao/integracoes-admin.test.ts` (ordem dos cartões).
- Create: `src/server/db/schema/conector.ts`; migrações `drizzle/0085_*.sql` (gerada e renomeada `0085_conector_claude.sql`) e `drizzle/0086_conector_claude_rls.sql` (custom, com o `_journal.json`).

**Interfaces:**
- Produces:
  - `configConector(env = process.env): { site: string; recurso: string; emissor: string } | null`. Liga com `CONECTOR_CLAUDE_LIGADO === "1"` e `NEXT_PUBLIC_SITE_URL` válido (`https:`, ou `http:` de loopback via `urlBaseIntegracao`). `recurso` = `${site}/api/mcp`, `emissor` = `site`.
  - `VARIAVEIS.conector_claude = ["CONECTOR_CLAUDE_LIGADO", "NEXT_PUBLIC_SITE_URL"]`. Em `estadoIntegracao`, valor diferente de `"1"` aparece como `"CONECTOR_CLAUDE_LIGADO (use 1)"`, como na Infotera.
  - Tabelas Drizzle `conectorClientes`, `conectorCodigos`, `conectorConcessoes`, `conectorTokens`, `pesquisasHoteis`, com as colunas da spec §6.1. Mais:
    - `conector_tokens.tipo` com CHECK em (`acesso`, `renovacao`);
    - índices em `conector_concessoes(usuario_id)` e em `pesquisas_hoteis(viagem_id, criada_em)`;
    - `fichas jsonb not null`.
- Proxy: `EXCLUIDOS`/`MATCHER_PROXY` e o literal de `src/proxy.ts` ganham `\.well-known/|api/mcp(?:/|$)|api/oauth/`. `LIVRES_LOGADO` ganha `/conector/autorizar`. Ao mandar para o login um caminho que começa com `/conector/`, o proxy acrescenta `?volta=<caminho+query>` (codificado).

- [ ] **Step 1: Escrever os testes**
  - `tests/domain/proxy-caminhos.test.ts`:
    - livres: `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/api/mcp`, `/.well-known/oauth-authorization-server`, `/api/mcp`, `/api/oauth/token`, `/api/oauth/registrar`;
    - protegidos: `/conector/autorizar`, `/api/mcpx`, `/api/oauthx`.
  - Em `tests/domain/integracoes.test.ts` ou num teste novo de config:
    - `configConector` com `{ CONECTOR_CLAUDE_LIGADO: "1", NEXT_PUBLIC_SITE_URL: "https://x.test/" }` → `{ site: "https://x.test", recurso: "https://x.test/api/mcp", emissor: "https://x.test" }`;
    - `"0"`, vazio ou site `http://x.test` → `null`;
    - `http://127.0.0.1:3100` → liga.
  - `tests/integracao/rls.test.ts`: as 5 tabelas nas três listas.
  - `tests/integracao/integracoes-admin.test.ts`: a ordem termina em `"conector_claude"`.
- [ ] **Step 2:** `npm test` e `npm run test:integracao -- rls integracoes-admin`. Devem FALHAR.
- [ ] **Step 3:** Implementar config, schema, `npm run db:generate`, renomear a migração, escrever a 0086 (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY` para as 5) e `npx drizzle-kit migrate`; proxy; cartão no `NOMES`; `.env.example` comentado.
- [ ] **Step 4:** Os mesmos comandos. Devem PASSAR.
- [ ] **Step 5:** Commit `feat(conector): configuração, tabelas e proxy`.

### Task 3: Núcleo do OAuth

**Files:**
- Create: `src/server/conector/oauth.ts`
- Test: `tests/integracao/conector-oauth.test.ts`

**Interfaces:**
- Consumes: Task 1 (constantes, `retornoPermitido`), Task 2 (`configConector`, tabelas).
- Produces (todas `import "server-only"`; nenhuma lança para erro de entrada):
  - `type ErroOAuth = { status: 400 | 401; corpo: { error: string; error_description?: string } }`.
  - `registrarCliente(corpo: unknown): Promise<{ ok: true; corpo: { client_id: string; client_name?: string; redirect_uris: string[]; token_endpoint_auth_method: "none"; grant_types: string[]; response_types: ["code"] } } | { ok: false; erro: ErroOAuth }>`. Retorno fora da lista → `invalid_redirect_uri`; `client_id` = 32 bytes aleatórios em base64url.
  - `validarPedido(params: URLSearchParams, cfg): Promise<{ ok: true; pedido: PedidoAutorizacao } | { ok: false; redirecionavel: false; mensagem: string } | { ok: false; redirecionavel: true; url: string }>`:
    - antes de validar `client_id` e `redirect_uri`: nunca redireciona;
    - depois, os erros voltam ao `redirect_uri` com `error`, `state` e `iss`;
    - `PedidoAutorizacao = { clienteId, clientId, redirectUri, codeChallenge, scope, resource, state }`.
  - `emitirCodigo(usuario: UsuarioAtual, pedido: PedidoAutorizacao): Promise<string>`: devolve a URL de retorno com `code`, `state` e `iss`. Grava só o hash.
  - `recusarPedido(pedido): string`: URL com `error=access_denied`.
  - `trocarToken(form: URLSearchParams, cfg): Promise<{ ok: true; corpo: { access_token; token_type: "Bearer"; expires_in: 3600; refresh_token; scope } } | { ok: false; erro: ErroOAuth }>`: `grant_type` `authorization_code` ou `refresh_token`; regras da spec §6.3 e R-C4. No código, cria a concessão e a auditoria (`usuarioId` = dono do código).
  - `validarAcesso(authorization: string | null, cfg): Promise<{ ok: true; usuario: UsuarioAtual; concessaoId: string } | { ok: false }>`: R-C5; atualiza `ultimo_uso_em` no máximo uma vez por minuto.
  - `revogarConcessaoNa(tx, concessaoId: string, por: UsuarioAtual): Promise<boolean>`.
  - `limparClientesSemConcessao(agora?: Date): Promise<number>`: clientes com mais de 24 h e nenhuma concessão.
- Algoritmo:
  - PKCE: `base64url(sha256(code_verifier)) === code_challenge`; `code_verifier` com 43 a 128 caracteres `[A-Za-z0-9-._~]`.
  - Troca de refresh numa transação com `SELECT ... FOR UPDATE` na linha do token: `usado_em` já preenchido → reuso → revoga a concessão e devolve `invalid_grant`.

- [ ] **Step 1: Escrever os testes**, em `tests/integracao/conector-oauth.test.ts`, com `vi.stubEnv` ligando o conector em `http://127.0.0.1:3999` e usuários de `criarUsuarioTeste`:
  - registro: aceita o retorno do claude.ai, recusa o de outro site;
  - pedido:
    - sem `client_id` ou com `redirect_uri` diferente do registrado → `redirecionavel: false`;
    - `code_challenge_method=plain`, `resource` diferente de `<site>/api/mcp` ou `scope=admin` → `redirecionavel: true`, com `error` e o mesmo `state`;
  - fluxo completo:
    - `emitirCodigo` → `trocarToken` (`authorization_code` com o `code_verifier` certo) → `validarAcesso("Bearer <access>")` devolve o usuário;
    - o banco não contém o token nem o código em texto (só hashes de 64 hex);
  - erros do código:
    - código reusado → `invalid_grant`;
    - código vencido (mudar `expira_em` no banco) → `invalid_grant`;
    - `redirect_uri`, `client_id` ou `resource` diferente → `invalid_grant`;
    - verifier errado → `invalid_grant`;
  - refresh:
    - troca e devolve um refresh novo;
    - o antigo reusado → `invalid_grant`, a concessão fica revogada e o access novo deixa de valer;
    - **duas renovações simultâneas com o mesmo refresh (`Promise.all`) → exatamente uma `ok`** (Review Focus);
  - acesso:
    - concessão com `expira_em` no passado → refresh `invalid_grant` e `validarAcesso` `ok: false`;
    - usuário desativado (`usuarios.ativo = false`) → `validarAcesso` `ok: false` na hora, refresh `invalid_grant`;
    - perfil trocado para `fin_operacional` → `ok: false`;
    - access vencido → `ok: false`;
  - `revogarConcessaoNa` → `validarAcesso` `ok: false`; auditoria `excluir`;
  - `limparClientesSemConcessao`: apaga o cliente de 25 h sem concessão, mantém o com concessão e o de 1 h.
- [ ] **Step 2:** `npm run test:integracao -- conector-oauth`. Deve FALHAR.
- [ ] **Step 3:** Implementar `src/server/conector/oauth.ts`.
- [ ] **Step 4:** O mesmo comando. Deve PASSAR.
- [ ] **Step 5:** Commit `feat(conector): servidor OAuth (registro, código, token, renovação, revogação)`.

### Task 4: Rotas OAuth, consentimento e retorno do login

**Files:**
- Create:
  - `src/app/.well-known/oauth-protected-resource/route.ts`;
  - `src/app/.well-known/oauth-protected-resource/api/mcp/route.ts`;
  - `src/app/.well-known/oauth-authorization-server/route.ts`;
  - `src/app/api/oauth/registrar/route.ts`;
  - `src/app/api/oauth/token/route.ts`;
  - `src/app/conector/autorizar/page.tsx`, `src/app/conector/autorizar/actions.ts`.
- Modify: `src/app/login/page.tsx`, `src/app/login/formulario.tsx`, `src/app/login/actions.ts` (campo oculto `volta`, validado por `voltaSegura`; sem `volta` válido, segue para `/`).
- Test: `tests/integracao/conector-rotas.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - os JSONs de metadados exatos da spec §6.3;
  - `POST /api/oauth/registrar` (JSON) → 201 ou 400;
  - `POST /api/oauth/token` (`application/x-www-form-urlencoded`) → 200, 400 ou 401, sempre com `Cache-Control: no-store`;
  - Server Actions `autorizarConector(params: string)` e `recusarConector(params: string)`: revalidam o pedido; perfil fora de `PERFIS_CONECTOR` → "Sem permissão"; devolvem `redirect(url)`.
- Página de consentimento:
  - mesmo visual do login;
  - mostra a pessoa logada e o texto da spec §6.3;
  - botões "Autorizar" e "Recusar";
  - erro não redirecionável em texto: "Pedido de conexão inválido. Volte ao Claude e tente conectar de novo.";
  - desligado: "Conector desligado".

- [ ] **Step 1: Escrever os testes**, chamando os `GET`/`POST` direto, como em `tests/integracao/integracoes-fila.test.ts`:
  - os metadados batem campo a campo com a spec §6.3;
  - com o conector desligado, as 5 rotas → 404;
  - registro → 201 com `client_id`; corpo inválido → 400 `invalid_client_metadata`;
  - token com corpo JSON → 400 `invalid_request`; `grant_type=password` → 400 `unsupported_grant_type`;
  - as actions com `comSessao`:
    - consultor autoriza → a URL tem `code`, `state` e `iss`;
    - `fin_operacional` → "Sem permissão";
    - recusar → `error=access_denied`;
  - login: `voltaSegura` aplicada; `"//evil.test"` cai em `/`. O teste fica em `tests/integracao/senha.test.ts` ou num teste novo da action `entrar`.
- [ ] **Step 2:** `npm run test:integracao -- conector-rotas`. Deve FALHAR.
- [ ] **Step 3:** Implementar rotas, página, actions e o `volta` do login.
- [ ] **Step 4:** O mesmo comando, mais `npm test`. Devem PASSAR.
- [ ] **Step 5:** Commit `feat(conector): rotas OAuth, consentimento e retorno do login`.

### Task 5: Servidor MCP e as três ferramentas

**Files:**
- Create:
  - `src/server/conector/ferramentas.ts`;
  - `src/server/conector/mcp.ts`;
  - `src/app/api/mcp/route.ts`.
- Modify: `package.json` (dependência `@modelcontextprotocol/server` na versão 2.x estável mais recente, com `npm install`).
- Test: `tests/integracao/conector-mcp.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `buscarViagensConector(u: UsuarioAtual, e: { codigo?: string; situacao?: "em_edicao" | "devolvido" | "todas" }): Promise<{ viagens: { codigo; destino; inicio; fim; situacao }[] }>`.
  - `lerViagemConector(u: UsuarioAtual, codigo: string): Promise<{ ok: true; viagem: ViagemParaPesquisa } | { ok: false; erro: string }>`. `ViagemParaPesquisa = { codigo, destino, inicio, fim, situacao, adultos, idadesCriancas, passageirosSemNascimento, preferencias: { quarto, alimentacao }, itens: { tipo, servico, cidade, checkin, checkout, diarias, cotacoes: { fornecedor, moeda, valor, escolhida }[] }[], pesquisas: { criadaEm, operadora, hoteis: string[] }[] }`. Os textos passam por `protegerTexto`.
  - `salvarPesquisaHoteis(u: UsuarioAtual, entrada: unknown): Promise<{ ok: true; codigo: string; caminho: string } | { ok: false; erro: string }>`. Valida com `pesquisaSchema`, aplica o alcance, a situação e o limite diário, grava e audita.
  - `criarServidorMcp(u: UsuarioAtual)`: registra as 3 ferramentas com os títulos e as dicas da spec §6.4 e as instruções do servidor (o que o conector faz e o formato da ficha).
  - `POST /api/mcp`:
    - desligado → 404;
    - sem token ou token inválido → 401 com `WWW-Authenticate: Bearer resource_metadata="<site>/.well-known/oauth-protected-resource/api/mcp", scope="pesquisa-hoteis"`;
    - válido → roda o handler sem estado do SDK dentro de `comUsuarioValidado(usuario, …)`;
    - `GET` e `DELETE` → 405.
- Alcance:
  - viagem não excluída;
  - consultor só com `consultor_id = u.id`;
  - recusa com "Viagem não encontrada" (não diz que existe);
  - código no formato do Review Focus; outro formato → "Use o código da viagem, como ECL-0147-01."

- [ ] **Step 1: Ler** o README e os tipos do pacote em `node_modules/@modelcontextprotocol/server`: o handler sem estado para web Request/Response, o registro de ferramenta com anotações e o formato do resultado de ferramenta. Anotar no relatório da task os nomes exatos usados.
- [ ] **Step 2: Escrever os testes**, com requisições JSON-RPC (`initialize`, `tools/list`, `tools/call`) ao `POST` da rota, levando um token emitido pela Task 3:
  - sem `Authorization` → 401 com o cabeçalho exato; token de outro `resource` → 401;
  - desligado com token válido → 404; religado, o mesmo token volta a valer (ainda no prazo);
  - `tools/list` → os 3 nomes, títulos e dicas;
  - `buscar_viagens`:
    - consultor vê só as dele;
    - Diretor e Operacional veem todas;
    - nenhum nome de cliente na saída;
  - `ler_viagem`:
    - `"ecl 1-1"` resolve a viagem;
    - `"xyz"` → mensagem do formato;
    - outro consultor → "Viagem não encontrada";
    - adultos e idades conferem com os nascimentos;
    - o passageiro removido não conta;
    - cotações com fornecedor, moeda e valor;
    - a saída inteira (`JSON.stringify`) não contém o nome do cliente, o nome de nenhum passageiro, o CPF, o passaporte, o telefone, a data de nascimento nem `observacoes`; um CPF digitado em `servico` sai mascarado;
  - `salvar_pesquisa_hoteis`:
    - grava com a viagem em `em_edicao` e audita (`pesquisas_hoteis`, `criar`, `usuarioId` do token);
    - viagem `vendida` ou `aprovado` → recusa com a mensagem da situação;
    - valor `"1.234,50"` → recusa citando o campo;
    - a 31ª do dia → recusa com o limite;
    - outro consultor → "Viagem não encontrada";
  - usuário desativado entre duas chamadas → a segunda recebe 401.
- [ ] **Step 3:** `npm run test:integracao -- conector-mcp`. Deve FALHAR.
- [ ] **Step 4:** Implementar ferramentas, servidor e rota.
- [ ] **Step 5:** O mesmo comando, mais o gate. Devem PASSAR.
- [ ] **Step 6:** Commit `feat(conector): servidor MCP com buscar, ler e salvar pesquisa`.

### Task 6: Telas, revogação e limpeza

**Files:**
- Create:
  - `src/server/queries/pesquisas-hoteis.ts`;
  - `src/server/actions/pesquisas-hoteis.ts`;
  - `src/app/(app)/viagens/[id]/pesquisas-hoteis.tsx`;
  - `src/server/actions/conector.ts`.
- Modify:
  - `src/app/(app)/viagens/[id]/page.tsx` (seção nas três vistas, protegida como `reservasProtegidas`);
  - `src/app/(app)/admin/integracoes/page.tsx` (cartão com URL, botão de copiar, passo a passo e conexões);
  - `src/server/queries/integracoes.ts` (`conexoesDoConector()` só Diretor);
  - `src/app/api/cron/integracoes/route.ts` (`limparClientesSemConcessao`, sem derrubar a rota, como `consultarInfotera`).
- Test: `tests/integracao/conector-telas.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces:
  - `pesquisasDaViagem(viagemId: string): Promise<{ ligado: boolean; pesquisas: (PesquisaNaViagem & { podeApagar: boolean })[] }>`. Os PERFIS_GERAIS leem; ignora as excluídas; da mais nova para a mais antiga.
  - `apagarPesquisaHoteis(id: string)`: só quem criou ou o Diretor; exclusão lógica com auditoria `excluir`.
  - `revogarConexaoConector(concessaoId: string)`: só Diretor; usa `revogarConcessaoNa`; `revalidatePath("/admin/integracoes")`.
  - `conexoesDoConector()`: `{ id, pessoa, desde, ultimoUso, expiraEm }[]` das concessões vivas.
- Tela: a da spec §6.5.
  - Preço com `formatarMoeda` quando a moeda é uma das 5 do sistema; senão `"<MOEDA> 1.234,50"`.
  - Base "por noite" ou "total da estadia".
  - `textoPrecoWeb` da Task 1.
  - Links só `https:`, com `target="_blank" rel="noopener noreferrer nofollow"`.

- [ ] **Step 1: Escrever os testes**:
  - `pesquisasDaViagem` por perfil (os 5 gerais leem; `podeApagar` só para quem criou e para o Diretor);
  - `apagarPesquisaHoteis`:
    - outro consultor → "Sem permissão";
    - o autor apaga e some da lista; auditoria `excluir`;
  - `revogarConexaoConector`:
    - consultor → "Sem permissão";
    - Diretor revoga e o token deixa de valer no MCP;
  - `conexoesDoConector` não devolve token nem hash;
  - a rota do cron chama a limpeza e continua respondendo se ela lançar;
  - a ordem dos cartões continua com `"conector_claude"` no fim.
- [ ] **Step 2:** `npm run test:integracao -- conector-telas`. Deve FALHAR.
- [ ] **Step 3:** Implementar queries, actions e telas.
- [ ] **Step 4:** O mesmo comando, mais o gate. Devem PASSAR.
- [ ] **Step 5: Verificação no navegador** (`npm run build` e `next start -p 3100`, com o conector ligado em loopback e uma pesquisa gravada pela ferramenta), com Diretor, consultor dono, outro consultor, Operacional e `fin_operacional`, a 1440 e 390 px:
  - a seção e as fichas;
  - os preços lado a lado;
  - "não encontrado";
  - apagar com confirmação;
  - o cartão do Admin com a URL e as conexões;
  - o consentimento logado e não logado (volta ao consentimento depois do login);
  - sem rolagem lateral na seção.
- [ ] **Step 6:** Commit `feat(conector): seção de pesquisas na viagem e cartão no Admin`.

### Task 7: Documentação e gate final

**Files:**
- Modify: `README.md` (seção "Conector do Claude": o que é, como ligar, endereço, como adicionar no Claude, plano Team, o que o Claude recebe e o que nunca recebe, revogação), `docs/HANDOFF.md` (entrada nova com decisões, rulings e o portão de homologação da spec §8), `.env.example`.

- [ ] **Step 1:** Escrever a documentação.
- [ ] **Step 2:** Gate completo: `npm run lint && npm run typecheck && npm test && npm run test:integracao && npm run build`. Tudo deve PASSAR. Depois, `npx supabase db reset && npm run db:migrate && npm run seed:local`.
- [ ] **Step 3:** Commit `docs(conector): README e HANDOFF`.
- [ ] **Step 4 (com o Mateus, depois do deploy com o "sim" dele):** o portão de homologação da spec §8. Ele adiciona o conector no Claude, conecta e testa no claude.ai e no painel do Claude in Chrome. O resultado vai para o HANDOFF.

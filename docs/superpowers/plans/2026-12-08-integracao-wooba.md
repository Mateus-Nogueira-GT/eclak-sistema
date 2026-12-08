# Integração Wooba — fase 1 (rotas configuradas) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ligar o sistema às APIs Aéreo e Sales da Wooba (Sakura) só para leitura, desligado até existirem credenciais, com a rota do webhook pronta.

**Architecture:**
- Regras puras (datas WCF, erros no 200, resumo de voos, notificação) em `src/domain/wooba.ts`.
- Configuração e cliente HTTP em `src/server/integracoes/wooba.ts`, sobre o `chamar` existente.
- A rota do webhook delega a `src/server/integracoes/wooba-notificacao.ts`, que é testável sem Next.
- A busca de voos é uma Server Action.

**Tech Stack:** Next.js App Router (route handlers), TypeScript, zod, `node:crypto`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-08-integracao-wooba-design.md`

## Global Constraints

- Nenhum valor de credencial no código, no banco, em log ou em mensagem de erro. Só os nomes das variáveis aparecem na tela.
- Só leitura. Não implementar `Reservar`, `Emitir`, `Cancelar`, `GravarReserva`, `GravarVenda` nem `change`.
- Endereços: `https:` ou loopback HTTP (`urlDeTeste`). Qualquer outro valor deixa a integração desligada.
- Headers: `Developer-Token` e `Developer-Access-Code` (RSA PKCS#1 v1.5 + base64).
- Testes de domínio: `npm test -- --exclude '.claude/**'`.

## Review Focus

- O segredo do webhook curto ou vazio não pode ligar a rota. Menos de 32 caracteres vale como ausente.
- Uma resposta 200 com `Exception` ou `SessaoExpirada: true` precisa virar erro, não lista vazia.
- O resumo dos voos não pode quebrar com `ViagensTrecho2: null`, `Preco: null` ou `Voos: []`.
- A exclusão do proxy deve valer só para `/api/wooba/notificacao/…`. `/api/wooba` e `/api/woobax` continuam protegidos.
- Chave pública inválida não pode derrubar o processo: a integração fica desligada.

---

### Task 1: Domínio Wooba

**Files:**
- Create: `src/domain/wooba.ts`
- Test: `tests/domain/wooba.test.ts`
- Fixture: `tests/domain/fixtures/wooba-disponibilidade.json` (um recorte da resposta de exemplo do sandbox: 2 viagens no `ViagensTrecho1` e `ViagensTrecho2: null`)

**Interfaces (produz):**
- `paraDataWcf(d: Date): string` gera `/Date(<ms>)/`.
- `deDataWcf(s: unknown): Date | null`.
- `erroAereo(json: unknown): ClasseErro | null`:
  - `SessaoExpirada: true` → `autenticacao`;
  - `Exception` não nulo → `recusado`;
  - objeto ausente → `servidor`.
- `erroVendas(json: unknown): ClasseErro | null`: `Success !== true` → `recusado`.
- `VooResumo = { id: number; identificacao: string; trecho: 1 | 2; companhia: string; origem: string; destino: string; saida: Date; chegada: Date; paradas: number; totalCentavos: bigint; moeda: string }`
- `resumirDisponibilidade(json: unknown): VooResumo[]`
- `notificacaoWoobaSchema` (zod) com `UniqueId` validado por `ehUniqueIdWooba` e `TransactionType` inteiro.
- `ROTULO_TIPO_TRANSACAO` e `ROTULO_ESTADO_TRANSACAO` (pt-BR).

- [ ] Testes: datas nos dois sentidos (inclusive `-0300`); erros; resumo da fixture (2 voos, total 276,54 → `27654n`); notificação válida e inválida.
- [ ] Implementar e rodar os testes.

### Task 2: Configuração e cliente

**Files:**
- Modify: `src/domain/integracoes.ts`: entram `wooba_aereo` e `wooba_vendas` em `INTEGRACOES`. Não muda o enum do banco, que é só da fila.
- Modify: `src/server/integracoes/config.ts`: `VARIAVEIS`, `configWoobaAereo()`, `configWoobaVendas()` e `segredoWebhookWooba()`.
- Create: `src/server/integracoes/wooba.ts`: `codigoDeAcesso(chaveXml, texto)`, `clienteWoobaAereo(cfg, buscar)` e `clienteWoobaVendas(cfg, buscar)`.
- Modify: `src/server/integracoes/testes.ts` e `src/server/queries/integracoes.ts`: nome, descrição e testar conexão.
- Modify: `.env.example`: só os nomes, com comentário.
- Test: `tests/domain/wooba-cliente.test.ts`

- [ ] Testes:
  - `codigoDeAcesso` com um par RSA gerado no teste: decifrar com a chave privada devolve o texto.
  - Com `fetch` falso, os headers e o corpo do `Disponibilidade`, do `list` e do `details` saem certos.
  - Erro dentro do 200 vira `{ ok: false, classe }`.
  - URL `http://exemplo.com` deixa a integração desligada.
- [ ] Implementar e rodar os testes, o lint e o typecheck.

### Task 3: Rota do webhook e Server Action

**Files:**
- Create: `src/server/integracoes/wooba-notificacao.ts`: `receberNotificacao(segredo: string, corpo: unknown, env?): { status: 202 | 400 | 401 | 503; corpo: object }`.
- Create: `src/app/api/wooba/notificacao/[segredo]/route.ts`: `POST` e `GET` (405).
- Modify: `src/server/proxy-caminhos.ts`, `src/proxy.ts` e `tests/domain/proxy-caminhos.test.ts`: excluir `api/wooba/notificacao/`.
- Create: `src/server/actions/wooba.ts`: `buscarVoos(entrada)` com `comPerfil(PERFIS_VENDA)`, entrada validada por zod.
- Test: `tests/domain/wooba-notificacao.test.ts`

- [ ] Testes: 503 sem configuração, 401 com segredo errado, 400 com corpo inválido, 202 quando aceita; proxy exclui `/api/wooba/notificacao/x` e protege `/api/wooba` e `/api/woobax/notificacao/x`.
- [ ] Implementar e rodar o lint, o typecheck, os testes de domínio e o build.

### Fase 2 (outro plano, depois do sandbox)

- Tela "Buscar voos" na Cotação, preenchendo item de aéreo com o voo escolhido.
- Tabela `vendas_wooba`, importação pelo webhook e pelo cron (`list` com `OnlyNotImported`), vínculo com cliente e viagem, `change` para marcar como importada.

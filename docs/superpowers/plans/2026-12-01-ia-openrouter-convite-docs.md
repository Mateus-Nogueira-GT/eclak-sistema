# IA pelo OpenRouter, convite por link e Word/Excel no chat: plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A IA passa a responder pelo OpenRouter (GPT-6.2 Sol), o Diretor convida e redefine senha por link copiado, e o chat lê Word e Excel do Drive.

**Architecture:**
- Um adaptador novo atrás da interface `ProvedorIA`, com tradução interna entre os blocos do sistema e o formato de chat da OpenAI.
- `generateLink` do Supabase no lugar do envio de e-mail, com o link mostrado só ao Diretor.
- Leitura de OOXML com `fflate` e o XML do próprio arquivo.

As três partes são independentes.

**Tech Stack:** Next.js 16 (App Router; todo export de arquivo "use server" é endpoint), React 19, TypeScript, Drizzle + Postgres/Supabase local, Zod, Vitest, Tailwind v4.

**Spec:** `docs/superpowers/specs/2026-12-01-ia-openrouter-convite-docs-design.md`, para ler antes de começar.

## Global Constraints

- **Branch e escopo:** branch `claude/ia-openrouter-convite-docs` na worktree `/Users/mateusnascimentonogueiradasilva/orca/workspaces/eclak-sistema/ia-openrouter`, a partir da `main` local em `2a0113f`. Nada de push, merge na `main` ou deploy.
- **Valores exatos:**
  - modelo padrão `openai/gpt-6.2-sol`;
  - variável `OPENROUTER_API_KEY` (liga a IA);
  - `IA_MODELO` opcional;
  - endereço `https://openrouter.ai/api/v1/chat/completions`;
  - cabeçalho `X-Title: ECLAK Sistema`;
  - corpo com `provider: { data_collection: "deny" }`.
- **Prazos e erros da IA:** 60 s por pedido, 90 s no total, nenhuma nova tentativa. O teto de saída `MAX_TOKENS_IA` continua 16000.
  - O status HTTP 402 (sem crédito) vira a classe `limite`.
  - O resto segue `classificarStatus`; rede e prazo dão `rede`.
  - O erro nunca carrega o corpo da resposta.
- **Testes:**
  - Nenhuma chamada real ao OpenRouter, ao Google ou ao Supabase de fora: o `fetch` é falso.
  - Domínio: `npm test`. **Nunca** `npx vitest run` puro.
  - Integração sempre com a trava, e nunca remova uma trava que não é sua:
    `until mkdir /tmp/eclak-db.lock 2>/dev/null; do sleep 30; done; npx supabase db reset && npm run db:migrate && npm run test:integracao -- <arquivos>; rmdir /tmp/eclak-db.lock`
  - Nunca subir nem parar o Supabase ou o Docker.
- **Segurança:**
  - O link de convite ou de senha é uma credencial: só o Diretor recebe, e ele nunca vai para banco, auditoria ou log.
  - O link é `NEXT_PUBLIC_SITE_URL + "/auth/confirmar?token_hash=" + hashed_token + "&type=" + ("invite" | "recovery")`.
- **Textos exatos:**
  - Texto do link na tela: `Envie este link para a pessoa (por exemplo, pelo WhatsApp). Ele vale por tempo limitado e só uma vez; se expirar, gere outro aqui.`
  - Texto do login no lugar do "Esqueci minha senha": `Peça ao Diretor um link de nova senha.`
- **Word e Excel:** limite de 5 MB por arquivo (`LIMITE_UPLOAD_BYTES`) e teto de 20 MB descompactados.
- **Dependências:** novas só em versão exata (sem `^`), com mais de duas semanas desde a publicação. `fflate@0.8.2` entra e `@anthropic-ai/sdk` sai.
- **Commits:** em pt-BR, terminando com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Conversa com ferramentas em duas rodadas.** O `tool_use` da primeira resposta volta como `tool_calls` com o mesmo id, o `tool_result` vira uma mensagem `role: "tool"` com o `tool_call_id` certo, e os `reasoning_details` voltam intactos.
2. **Resposta com `tool_calls` cujo `arguments` não é JSON válido:** vira um `tool_use` com entrada `{}`, e a validação Zod da ferramenta devolve erro de ferramenta. Não pode derrubar o chat.
3. **Link de convite para um e-mail que já existe em auth** (convidado antes e nunca entrou): devolve um link novo, sem criar duplicado.
4. **`.xlsx` com célula de texto compartilhado, número, data e fórmula** (com o valor em cache): sai o valor certo. Um `.docx` com tabela mantém a ordem do texto.
5. **Arquivo com extensão `.docx` que não é zip:** dá o erro de ferramenta padrão, nunca uma exceção sem tratamento.

---

### Task 1: Adaptador da IA pelo OpenRouter

**Files:**
- Modify: `src/server/integracoes/ia.ts` (reescrever o adaptador), `src/server/integracoes/config.ts` (`VARIAVEIS.ia`, `IA_MODELO_PADRAO`, `configIA`)
- Modify: `src/server/actions/chat.ts` (tirar os ramos `pause_turn` e `fallback`; os tipos vêm do sistema)
- Modify: `src/server/ia/ferramentas.ts`, `ferramentas-drive.ts`, `ferramentas-trello.ts` (só o tipo `FerramentaIA`, se mudar de lugar)
- Modify: `scripts/falso-integracoes.mjs` (OpenRouter falso), `tests/setup-env.ts` (zerar `OPENROUTER_API_KEY` e `OPENROUTER_API_URL` no lugar das variáveis da Anthropic), `.env.example`, `package.json` e o lock (remover `@anthropic-ai/sdk`)
- Test: `tests/integracao/ia.test.ts` (reescrever para o formato novo); os testes do chat que usam `definirProvedorIAParaTestes` continuam passando

**Interfaces:**
- **Produces:**
  - os tipos próprios `MensagemIA`, `BlocoIA`, `FerramentaIA`, `RespostaIA`, com `parada: "end_turn" | "tool_use" | "max_tokens" | "refusal" | null` e `conteudo: BlocoIA[]`;
  - `provedorOpenRouter(cfg, opcoes?)` no lugar de `provedorClaude`;
  - `testarIA` com a mesma assinatura;
  - `ConfigIA = { apiKey: string; modelo: string; url: string }`, em que `url` é a oficial ou `OPENROUTER_API_URL` quando ela é loopback HTTP. Seguir a regra de `TRELLO_API_URL` em `config.ts`.

- [ ] **Step 1: Testes que falham, em `tests/integracao/ia.test.ts`, com `fetch` falso.**
  - O pedido vai para a URL exata e leva `Authorization: Bearer <chave>`, `X-Title: ECLAK Sistema`, `model`, `max_tokens: 16000`, `reasoning: { effort: "low" | "medium" }`, `provider: { data_collection: "deny" }`, a mensagem `system` primeiro, e `tools` mais `tool_choice: "auto"` só quando há ferramentas.
  - Os `finish_reason`, em cada caso: `stop` dá `end_turn` com o texto, `tool_calls` dá `tool_use` com os blocos `tool_use` (`id`, `name`, `input` do JSON), `length` dá `max_tokens`, e `content_filter` ou `refusal` preenchido dá `refusal` com o texto vazio.
  - O caso do Review Focus 1, a conversa em duas rodadas, com a asserção do corpo do segundo pedido.
  - O caso do Review Focus 2, com os `arguments` inválidos.
  - Os erros: 401 dá `autenticacao`, 402 dá `limite`, 429 dá `limite`, 500 dá `servidor`, a falha de rede e o prazo estourado dão `rede`, e a mensagem do erro não contém o corpo.
  - O uso: `tokensEntrada` = `prompt_tokens` e `tokensSaida` = `completion_tokens`, com o `modelo` da resposta.
  - Sem `OPENROUTER_API_KEY`, `provedorIA()` dá `null`. `OPENROUTER_API_URL` não loopback é ignorada.
  - `testarIA` dá ok com 200 e a classe certa nos erros.
- [ ] **Step 2:** Rodar com a trava. Esperado: FAIL.
- [ ] **Step 3: Implementar.**
  - **Adaptador:** usar `fetch`, injetável como hoje, com `AbortSignal.timeout`.
  - **Tradução:** o bloco interno de raciocínio guarda os `reasoning_details` da resposta e é devolvido na mensagem `assistant` seguinte. Na tradução de volta, o texto do assistente com `tool_calls` vai junto na mesma mensagem.
  - **Chat:** tirar os ramos `pause_turn` e `fallback` de `chat.ts`, mantendo o comportamento dos outros ramos.
  - **Integrações:** Admin › Integrações passa a mostrar `OPENROUTER_API_KEY` (vem de `VARIAVEIS`).
  - **OpenRouter falso:** `scripts/falso-integracoes.mjs` ganha a rota `/api/v1/chat/completions`, que responde um texto fixo.
  - **Dependência:** `npm uninstall @anthropic-ai/sdk`.
- [ ] **Step 4:** Rodar a integração com a trava (`ia.test.ts`, `chat*.test.ts`, `integracoes*.test.ts`) e `npm test`. Rodar também `npm run typecheck` e `npm run lint`. Esperado: tudo passa.
- [ ] **Step 5:** Commit `feat(ia): IA pelo OpenRouter (GPT-6.2 Sol por padrão)`.

### Task 2: Convite e nova senha por link

**Files:**
- Modify: `src/server/actions/usuarios.ts` (`criarUsuario`, `reenviarConvite`, ação nova `gerarLinkNovaSenha`)
- Modify: `src/server/actions/senha.ts` (tirar `pedirNovaSenha` e `MSG_PEDIDO`)
- Modify: `src/app/(app)/admin/usuarios/equipe.tsx` e `page.tsx` (diálogo do link com o botão Copiar; os botões "Gerar novo link de convite" e "Gerar link de nova senha")
- Modify: `src/app/login/formulario.tsx` e `page.tsx` (o texto no lugar do pedido por e-mail)
- Test: `tests/integracao/usuarios.test.ts` ou o arquivo que hoje cobre convite e senha. Procurar por `reenviarConvite` e `pedirNovaSenha` em `tests/`.

**Interfaces:**
- **Produces:**
  - `criarUsuario(dados)` → `Resultado<{ id: string; link: string }>`;
  - `reenviarConvite(id)` → `Resultado<{ link: string }>`;
  - `gerarLinkNovaSenha(id)` → `Resultado<{ link: string }>`.
  - As três aceitam só o perfil `diretor`.
  - Uma função interna, `linkDeAcesso(hashedToken, tipo)`, monta o link pela regra das Global Constraints.

- [ ] **Step 1: Testes que falham.**
  - **Criar:** devolve um `link` que começa com `NEXT_PUBLIC_SITE_URL + "/auth/confirmar?token_hash="` e termina com `&type=invite`. Nenhum e-mail sai: o Mailpit local continua vazio para esse endereço, ou o `inviteUserByEmail` não é chamado, conforme o padrão do arquivo de teste. A auditoria de `criar` não contém o link.
  - **Validade do link:** abrir o link (`GET /auth/confirmar`) com o `token_hash` gerado leva a `/definir-senha`, se o teste de rota já existir no projeto. Senão, verificar com `verifyOtp` direto.
  - **Gerar novo link de convite** para quem nunca entrou: link `type=invite` novo, sem duplicar o usuário. Para quem já entrou, a mesma recusa de hoje.
  - **`gerarLinkNovaSenha`** para quem já entrou: link `type=recovery`. A auditoria registra `{ linkNovaSenhaGeradoEm }`, sem o link. Usuário desativado é recusado.
  - **Permissão:** os outros quatro perfis recebem a recusa de permissão nas três ações.
  - **Login:** `pedirNovaSenha` não existe mais. Ajustar o teste que existir.
- [ ] **Step 2:** Rodar com a trava. Esperado: FAIL.
- [ ] **Step 3: Implementar.**
  - **Ações:** usar `admin.auth.admin.generateLink({ type, email, options: { redirectTo: urlConfirmacao() } })` e ler `data.properties.hashed_token`. Na recusa por e-mail já registrado no convite, seguir a lógica atual: para quem nunca entrou, usar `type: "invite"` de novo; se o Supabase recusar, usar `"recovery"`.
  - **Tela do link:** diálogo no padrão dos diálogos de Admin › Usuários, com o link num campo só leitura, o botão **Copiar** (`navigator.clipboard`, com o texto "Copiado" de retorno) e o texto exato das Global Constraints.
  - **Login:** troca o formulário de e-mail pelo texto exato.
  - **README:**
    - em Deploy › Supabase, trocar o passo do SMTP por "Authentication > Email > validade do link (OTP expiry): 86400 (24 h)";
    - marcar os modelos de e-mail como opcionais;
    - na seção "convite/senha", explicar o link.
- [ ] **Step 4:** Rodar o arquivo de teste com a trava, `npm test`, `npm run typecheck` e `npm run lint`. Esperado: tudo passa.
- [ ] **Step 5:** Commit `feat(usuarios): convite e nova senha por link copiado pelo Diretor, sem e-mail`.

### Task 3: Word e Excel no `drive_ler_arquivo`

**Files:**
- Create: `src/server/integracoes/office.ts`, com `textoDoDocx(bytes: Uint8Array): string` e `textoDoXlsx(bytes: Uint8Array): string`. Ambas lançam `ErroLeitura` (ou o equivalente do padrão de `pdf.ts`) quando o arquivo não dá para ler.
- Modify: `src/server/ia/ferramentas-drive.ts` (os dois MIME novos no ramo que baixa bytes, como o PDF), `package.json` (`fflate@0.8.2` exato)
- Test: `tests/domain/office.test.ts` (ou `tests/integracao/` se `pdf.ts` for testado lá; seguir o padrão), com os arquivos montados no teste por `zipSync` do `fflate`; mais um caso em `tests/integracao/chat-drive*.test.ts` (o arquivo que cobre `drive_ler_arquivo`)

**Interfaces:**
- **Produces:** `textoDoDocx` e `textoDoXlsx`.
  - O Excel sai no formato `Aba: <nome>`, seguido das linhas CSV, com as abas separadas por uma linha em branco.
  - O Word sai com os parágrafos em linhas e cada linha de tabela com as células separadas por ` | `.

- [ ] **Step 1: Testes que falham.**
  - **Word:**
    - Parágrafos (`w:p`/`w:t`), quebra (`w:br`) e tabela (`w:tbl`/`w:tr`/`w:tc`), na ordem do documento.
    - As entidades XML decodificadas (`&amp;`, `&lt;`).
  - **Excel:**
    - O nome das abas vem de `xl/workbook.xml`, e as abas são ligadas a `xl/worksheets/sheetN.xml` pelos relacionamentos.
    - Os valores das células:
      - `t="s"` é lido em `sharedStrings`;
      - `t="inlineStr"` é texto direto;
      - número sai como está;
      - `t="b"` sai como VERDADEIRO ou FALSO;
      - a fórmula sai com o valor em cache (`<v>`);
      - a célula vazia fica vazia;
      - uma referência fora de ordem (`C1` antes de `A1`) é posicionada pela letra da coluna.
    - A data sai como o número de série, como está no arquivo. Isso fica registrado no comentário da função.
  - **Proteções:** com o total descompactado acima de 20 MB, não é zip ou falta `word/document.xml` / `xl/workbook.xml`, dá `ErroLeitura`. Esses arquivos-bomba e corrompidos são o Review Focus 5.
  - **Ferramenta:** `drive_ler_arquivo` com o MIME do `.docx` devolve o texto mascarado. Com o `.xlsx` corrompido, devolve o erro de ferramenta padrão.
- [ ] **Step 2:** Rodar. Esperado: FAIL.
- [ ] **Step 3: Implementar.**
  - Usar `unzipSync` com `filter`, abrindo só os caminhos necessários e somando `originalSize` antes de descompactar.
  - Ler o XML com expressões simples sobre as tags conhecidas, sem `eval` e sem resolver entidades externas.
- [ ] **Step 4:** `npm test`, a integração do arquivo do Drive com a trava, `npm run typecheck` e `npm run lint`. Esperado: tudo passa.
- [ ] **Step 5:** Commit `feat(chat): ler Word (.docx) e Excel (.xlsx) do Drive`.

### Task 4: HANDOFF, README e verificação final

**Files:**
- Modify: `docs/HANDOFF.md`. Uma seção "IA pelo OpenRouter, convite por link e Word/Excel (01/12/2026)" com:
  - as decisões do Mateus;
  - o Trello fora de uso (desligado sem variáveis);
  - o checklist do primeiro uso real, que passa a usar `OPENROUTER_API_KEY`;
  - o que ficou de fora.
- Modify: `README.md`, na tabela de Integrações (a IA pelo OpenRouter, onde gerar a chave, o limite de crédito por chave e o custo pago pela ECLAK ao OpenRouter), e a seção de desenvolvimento local, que fala da `ANTHROPIC_API_KEY` na shell.

- [ ] **Step 1:** Escrever.
- [ ] **Step 2:** `npm run lint`, `npm run typecheck`, `npm test`, e a integração completa com a trava (`npm run test:integracao`). Se a máquina estiver carregada, use `-- --testTimeout=60000 --hookTimeout=60000` e diga isso.
- [ ] **Step 3:** Passada no navegador, em `localhost:3004`, com o seed sob a trava e o OpenRouter falso de `scripts/falso-integracoes.mjs`.
  - O Diretor cria um usuário, vê e copia o link, e abre o link numa janela anônima até `/definir-senha`.
  - "Gerar link de nova senha" funciona.
  - O login mostra o texto novo.
  - O chat responde pelo OpenRouter falso.
- [ ] **Step 4:** Commit `docs: HANDOFF e README da IA pelo OpenRouter, convite por link e Word/Excel`.

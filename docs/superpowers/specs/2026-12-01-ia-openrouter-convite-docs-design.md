# IA pelo OpenRouter, convite por link e Word/Excel no chat: design

Data: 01/12/2026. Decisões do Mateus nesta data:
- a IA passa a usar o OpenRouter, começando pelo modelo GPT-6.2 Sol (`openai/gpt-6.2-sol`);
- não haverá SMTP (o sistema é interno), então o convite e a nova senha vão por link que o Diretor copia e manda pelo WhatsApp;
- o chat passa a ler Word e Excel do Drive;
- a integração com o Trello não será usada. Ela fica desligada sem variáveis, e nada muda no código por isso.

## Por quê

A equipe vai ligar a IA e o Drive numa call. A conta será do OpenRouter, uma carteira pré-paga com limite de gasto que deixa trocar de modelo sem mexer no sistema. Sem SMTP, o convite por e-mail do Supabase não chega a ninguém fora da equipe do projeto no Supabase. Parte dos documentos da ECLAK no Drive está em Word e Excel.

## Objetivos

### 1. IA pelo OpenRouter

- **Adaptador:** `src/server/integracoes/ia.ts` passa a chamar `POST https://openrouter.ai/api/v1/chat/completions`, no formato compatível com a OpenAI, com `fetch` (sem SDK). O `@anthropic-ai/sdk` sai das dependências.
- **Interface:** `ProvedorIA`, `PedidoIA` e `RespostaIA` mantêm a mesma forma para quem usa (o chat, as ferramentas, o "Reescrever" e os testes com provedor falso). Os tipos passam a ser próprios do sistema, sem os do SDK. Os blocos continuam com as formas `text`, `tool_use` e `tool_result`, para o laço do chat (`src/server/actions/chat.ts`) mudar o mínimo.
- **Tradução, toda dentro do adaptador:**
  - o `sistema` vira a mensagem `system`;
  - os blocos `tool_use` viram `tool_calls`, e os `tool_result` viram mensagens `role: "tool"`;
  - as ferramentas `{ name, description, input_schema, strict }` viram `{ type: "function", function: { name, description, parameters, strict } }`;
  - o `esforco` vira `reasoning: { effort }`;
  - o `maxTokens` vira `max_tokens` (padrão 16000).
  - O raciocínio que o OpenRouter devolve (`reasoning_details`) volta ao modelo na rodada seguinte de ferramentas, num bloco interno que só o adaptador entende.
- **Parada:**
  - `finish_reason` `tool_calls` vira `tool_use`, `stop` vira `end_turn` e `length` vira `max_tokens`;
  - `content_filter`, ou `refusal` preenchido, vira `refusal`;
  - `pause_turn` e o marcador `fallback` deixam de existir, e o chat perde esses ramos.
- **Privacidade:** o pedido leva `provider: { data_collection: "deny" }`, para nunca usar um provedor que guarda os dados para treino. A máscara de dados pessoais do chat continua como está. Nenhum dado da pessoa vai em cabeçalho; só `X-Title: ECLAK Sistema`.
- **Variáveis:** `OPENROUTER_API_KEY` liga a IA, e `IA_MODELO` é opcional, com padrão `openai/gpt-6.2-sol`. `ANTHROPIC_API_KEY` deixa de ser lida.
- **Admin › Integrações:** mostra a variável nova. O "Testar conexão" faz um pedido mínimo, como hoje.
- **Erros:** continuam como `ErroIntegracao`, com a classe e o status pela regra existente (`classificarStatus`). Rede e prazo dão `rede`. Os mesmos prazos de hoje (60 s por pedido e 90 s no total) valem, sem nova tentativa.
- **Uso (`ia_usos`):** os tokens vêm de `usage.prompt_tokens` e `usage.completion_tokens`, e o modelo é o que respondeu (`model`).
- **Teste local:** uma variável `OPENROUTER_API_URL`, aceita só quando aponta para loopback HTTP (a mesma regra do Trello e do Drive), deixa o `scripts/falso-integracoes.mjs` servir um OpenRouter falso.

### 2. Convite e nova senha por link

- **Criar usuário:** `criarUsuario` gera o convite com `auth.admin.generateLink({ type: "invite", … })`, que não manda e-mail, e devolve ao Diretor o link `NEXT_PUBLIC_SITE_URL + /auth/confirmar?token_hash=<hashed_token>&type=invite`. Esse é o mesmo destino dos modelos de e-mail; a rota `/auth/confirmar` não muda.
- **Na tela:** depois de criar, o Diretor vê o link com o botão **Copiar** e a frase "Envie este link para a pessoa (por exemplo, pelo WhatsApp). Ele vale por tempo limitado e só uma vez; se expirar, gere outro aqui."
- **Para quem ainda não entrou:** "Reenviar convite" passa a se chamar **"Gerar novo link de convite"** e mostra o link do mesmo jeito.
- **Para quem já entrou:** aparece **"Gerar link de nova senha"** (`type: "recovery"`), só para o Diretor, e mostra o link do mesmo jeito. O link é uma credencial: nunca é gravado em banco, auditoria nem log. A auditoria registra só que um link foi gerado.
- **Login:** o "Esqueci minha senha" deixa de pedir e-mail e mostra "Peça ao Diretor um link de nova senha." `pedirNovaSenha` sai.
- **Deploy:** no README, o passo do SMTP sai. Entra "Authentication > Email > validade do link (OTP expiry): 86400 (24 h)", e os modelos de e-mail ficam como opcionais.

### 3. Word e Excel no chat

- **Formatos:** `drive_ler_arquivo` passa a ler `.docx` (`application/vnd.openxmlformats-officedocument.wordprocessingml.document`) e `.xlsx` (`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`).
  - **Word:** devolve o texto dos parágrafos, com as tabelas como linhas.
  - **Excel:** devolve cada aba com o nome e as linhas em CSV, usando os valores que já estão gravados no arquivo, sem recalcular fórmulas.
- **Limites:** os mesmos de hoje, 5 MB por arquivo e a máscara de dados pessoais. Antes de abrir o arquivo, há um teto de 20 MB descompactados contra arquivo-bomba. Um arquivo corrompido devolve o mesmo erro de ferramenta dos outros formatos que não dá para ler.
- **Implementação:** com `fflate` (descompactar) e leitura do XML do próprio arquivo. Sem biblioteca grande nem execução de macro.
- **Fora:** `.doc` e `.xls`, os formatos antigos.

## Fora do escopo

- Tirar o Trello do código ou da tela.
- Ler PDF escaneado (exige leitura de imagem).
- Limite de uso da IA por pessoa.
- Trocar o modelo do "Reescrever" separado do chat.

## Anti-objetivos

- Nenhuma chamada real ao OpenRouter nos testes: tudo com `fetch` falso, como hoje.
- O link de convite ou de senha nunca aparece para quem não é o Diretor, e nunca fica gravado.
- Nada muda para quem não usa o chat.

## Abordagens consideradas

- **IA:**
  - **Escolhida:** um adaptador novo atrás da mesma interface, com tradução interna. O chat mal muda e os testes com provedor falso continuam valendo.
  - Reescrever o chat no formato OpenAI, que mexeria em muito mais código.
  - Manter os dois provedores, descartado por não ter uso hoje: o OpenRouter também dá acesso ao Claude.
- **Convite:**
  - **Escolhida:** link na tela.
  - SMTP gratuito, recusado pelo Mateus.
  - Senha provisória definida pelo Diretor, que o obriga a conhecer a senha de outra pessoa.
- **Word/Excel:**
  - **Escolhida:** `fflate` mais XML. É pequena, sem dependências, e dá para pôr teto na descompactação.
  - `mammoth` e `exceljs`, maiores e sem o teto.
  - Converter pelo Google, que escreveria uma cópia no Drive.

## O que fica a cargo de quem constrói

- Os nomes dos tipos internos e o formato exato do bloco de raciocínio.
- O componente da tela do link, seguindo o padrão de diálogo existente em Admin › Usuários.
- Os testes: o formato exato do pedido ao OpenRouter, cada `finish_reason`, os erros 401, 402, 429 e 500, o prazo, e o vaivém de ferramentas com `reasoning_details`. Também `.docx` e `.xlsx` montados no teste, o arquivo-bomba e o arquivo corrompido. No convite, o link certo, nada gravado, a auditoria e só o Diretor.

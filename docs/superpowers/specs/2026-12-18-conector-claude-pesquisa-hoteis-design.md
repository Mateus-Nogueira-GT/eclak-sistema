# Conector do Claude: pesquisa de hotéis da cotação da operadora

Data: 18/12/2026.

**Origem:** sessão de perguntas com o Mateus em 18/12/2026, com 26 perguntas (Q1 a Q26). Hoje a equipe faz essa pesquisa no Claude (claude.ai e o Claude in Chrome): anexa a cotação da operadora e pede para o Claude pesquisar os hotéis antes de montar a proposta para o cliente. O resultado fica no Claude, e o que interessa é copiado à mão.

**O que este trabalho faz:** o sistema passa a ser um **conector personalizado do Claude** (um servidor MCP remoto). Assim, dentro do Claude de cada pessoa, o Claude lê a viagem no sistema e grava a pesquisa na viagem. A pesquisa em si (imagem, busca na web, navegação no Chrome) roda na conta do Claude de cada pessoa. O sistema não chama nenhum modelo de IA e não tem custo de API.

**Fontes lidas em 18/12/2026:**
- Claude: [conectores personalizados](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp), [como construir](https://claude.com/docs/connectors/building), [autenticação](https://claude.com/docs/connectors/building/authentication) e [critérios de revisão](https://claude.com/docs/connectors/building/review-criteria); [Claude in Chrome](https://support.claude.com/en/articles/12012173-get-started-with-claude-in-chrome) e o [painel lateral com conectores](https://claude.com/changelog/chrome-side-panel-is-cowork) (12/08/2026); termos de uso: [Claude Code legal](https://code.claude.com/docs/en/legal-and-compliance) e [Consumer Terms](https://www.anthropic.com/legal/consumer-terms).
- MCP: [autorização 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization), 2025-11-25 e 2025-06-18; SDK TypeScript `@modelcontextprotocol/server` 2.6.0 (17/12/2026).
- Supabase: [servidor OAuth 2.1](https://supabase.com/docs/guides/auth/oauth-server/getting-started), em beta.

## 1. O que o Claude exige de um conector (o que importa aqui)

| Item | Como é |
|---|---|
| Quem pode usar | Conector personalizado existe em todos os planos do Claude; no gratuito, um só. No Pro, Max e Ultra cada pessoa adiciona o seu. No Team, o dono da conta adiciona e cada pessoa liga o seu. |
| Onde funciona | claude.ai, Claude Desktop e o painel lateral do Claude in Chrome, que carrega os conectores (Max, Ultra e Team; chegando ao Pro). |
| Transporte | Streamable HTTP. O antigo HTTP+SSE está sendo descontinuado. |
| Autenticação | OAuth 2.0 com PKCE S256. O cliente se registra por **registro dinâmico** (DCR, RFC 7591) ou por documento de metadados do cliente (CIMD); o Claude só usa CIMD se o servidor anunciar suporte. Chave fixa também é aceita, mas aí todos entram como a mesma pessoa. |
| Exigências do OAuth | 401 com `WWW-Authenticate` apontando para os metadados do recurso (RFC 9728), cujo `resource` tem de ser **exatamente** a URL que a pessoa cola no Claude. Metadados do servidor de autorização (RFC 8414). Endpoint de token aceita `application/x-www-form-urlencoded` e devolve `invalid_grant` quando o refresh não vale mais. O cliente manda `resource` (RFC 8707) no pedido de autorização e no de token, e o servidor tem de conferir que o token foi emitido para ele. |
| Retorno do login | `https://claude.ai/api/mcp/auth_callback` (web, Desktop, celular). A Anthropic avisa que pode passar a ser `https://claude.com/api/mcp/auth_callback`. |
| Prazos do Claude | 10 s para descoberta, registro e token; 30 s para refresh; 240 s por chamada de ferramenta; cerca de 150.000 caracteres por resultado. Renova o token ao receber 401 ou até 5 min antes de vencer. |
| Ferramentas | Cada ferramenta tem `title` e as dicas `readOnlyHint` (leitura) ou `destructiveHint` (alteração); o Claude usa as dicas para decidir quando pedir confirmação. Leitura e escrita em ferramentas separadas. A descrição da ferramenta não dá ordens ao Claude. |
| Termos | O sistema **não** pode usar a assinatura do claude.ai de ninguém para chamar o modelo ("may not … route requests through Free, Pro, Max, or Ultra plan credentials"). O conector é o caminho permitido: quem chama é o Claude, e o uso fica na conta da pessoa. |
| Não confirmado | Nenhuma página oficial garante que uma imagem anexada, a navegação no Chrome e um conector funcionam juntos na mesma conversa. Fica no portão de homologação (§8). |

## 2. Objetivo

Antes de montar a proposta para o cliente, a pessoa abre o Claude, anexa a cotação que a operadora mandou e pede a pesquisa dos hotéis de uma viagem. Pelo conector, o Claude:
1. acha a viagem no sistema e lê o que precisa para pesquisar (destino, datas, quem viaja, preferências, itens e cotações);
2. pesquisa os hotéis da cotação na web e, se for o painel do Chrome, nos sites com as datas da viagem;
3. grava na viagem uma pesquisa com uma ficha por hotel, que a equipe consulta na página da viagem para montar a proposta.

## 3. Anti-objetivos (falha mesmo que "funcione")

- O sistema chamar o Claude, ou qualquer modelo, com a assinatura de alguém. Também não há botão "Pesquisar" no sistema: a pesquisa começa no Claude.
- O conector entregar ao Claude nome, documento, telefone ou data de nascimento de cliente, ou o preço de venda e a margem da viagem.
- O conector criar ou alterar itens, cotações ou qualquer outra coisa além da pesquisa de hotéis.
- Um consultor ler ou gravar, pelo conector, viagem de outro consultor. Um perfil financeiro ou de roteiros usar o conector.
- Um usuário desativado continuar usando o conector até o token vencer.
- Uma pesquisa nova apagar a anterior.
- Um link que veio da web ser mostrado de forma que execute algo na página (só `https:`, aberto em aba nova, sem `javascript:` nem HTML).

## 4. Decisões (das perguntas com o Mateus)

| # | Decisão |
|---|---|
| Q1 | A imagem é a cotação que a **operadora** mandou para a agência. |
| Q2 | A pesquisa faz tudo: enriquece (descrição, fotos, localização, avaliações), confere dados (o hotel existe, a categoria e o endereço batem) e compara preço. |
| Q3 | Ninguém preenche itens ou cotações a partir da pesquisa: a pessoa lê e lança o que quiser na tela, como hoje. |
| Q4 | Usam: Diretor, Operacional e o consultor (nas viagens dele). |
| Q5 | A imagem pode ir para o provedor de IA. Como fica no Claude de cada pessoa, o sistema nem a recebe. |
| Q6 | A IA pesquisa **os hotéis que estão na cotação** (não sugere opções sem cotação). |
| Q7, Q10, Q11, Q12 | Deixaram de valer com a Q14: a conversa, o anexo, o modelo e o custo ficam no Claude. |
| Q8 | Substituída pela Q20. |
| Q9 | O preço da operadora gravado na pesquisa aparece para todos que veem a viagem. |
| Q13 | O preço da web aparece como "encontrado em <site> em <data>, para <datas>" ou "não encontrado", sempre com o link. É referência, nunca tarifa garantida. |
| Q14 | A pesquisa roda **no Claude de cada pessoa**, e o sistema é um servidor MCP ligado como conector personalizado. |
| Q15 | O plano do Claude da equipe fica fora deste desenho. |
| Q16 | O MCP tem só três ferramentas: **buscar viagens**, **ler a viagem** e **salvar a pesquisa**. |
| Q17 | Ao ligar o conector, cada pessoa entra com o e-mail e a senha do sistema. O MCP respeita o perfil: o consultor só vê e grava nas viagens dele; Diretor e Operacional, em todas. |
| Q18 | O Claude recebe destino, cidades, datas, número de adultos e crianças, **idade das crianças**, **preferências do cliente**, os itens e **as cotações lançadas com fornecedor e valor**. Nunca nome, documento, telefone, nascimento, preço de venda nem margem. |
| Q19 | O que é salvo: **uma ficha por hotel** (nome, categoria, endereço ou bairro, avaliação e fonte, preço da web, preço da cotação, pontos de atenção, links) mais um resumo geral. |
| Q20 | Seção **"Pesquisas de hotéis"** na página da viagem, com histórico da mais nova para a mais antiga, sem sobrescrever. **Salvar:** só com a viagem em edição ou devolvida. **Ler:** todos que veem a viagem, em qualquer status. **Apagar:** quem salvou e o Diretor. |
| Q21 | Desligado até ser configurado. Cartão **"Conector do Claude"** em Admin › Integrações, com o endereço para colar no Claude e a situação. |
| Q22 | Toda gravação pelo conector entra na auditoria, com quem, quando e em que viagem. |
| Q23 | Login uma vez; o acesso se renova sozinho por **30 dias**, depois a pessoa entra de novo. Usuário desativado perde o acesso **na hora**. |
| Q24 | Preço guardado em campos (moeda, valor, **por noite** ou **total da estadia**, site, data da consulta, datas pesquisadas), não em texto livre, para pôr web e cotação lado a lado. |
| Q25 | Cada pesquisa tem um cabeçalho com a **operadora** e a **data da cotação** analisada. |
| Q26 | Autenticação por **OAuth** (login com o e-mail e a senha do sistema), e não por chave pessoal no cabeçalho. Funciona em qualquer plano do Claude, inclusive o Team, onde uma chave fixa seria a mesma para toda a equipe. |

## 5. Rulings do desenho (decididos sem o Mateus; para ele conferir)

| # | Decisão | Por quê | Custo se estiver errada |
|---|---|---|---|
| R-C1 | **Servidor OAuth (Q26) próprio e mínimo dentro do sistema**, com tokens opacos guardados só como hash. | O servidor OAuth do Supabase está em beta e, para servir ao MCP, exigiria trocar as chaves de assinatura do login de **produção** (para RS256/ES256) e um gancho no token, para o `aud` virar a URL do MCP. São mudanças que atingem o login de todo o sistema. O próprio também deixa simples o corte imediato de usuário desativado e a lista de conexões. | Mais código para manter numa área sensível. Se o OAuth do Supabase sair do beta com `aud` configurável, dá para migrar trocando só a validação do token. |
| R-C2 | Registro de cliente **só por DCR**, e só para os endereços de retorno do Claude (`https://claude.ai/api/mcp/auth_callback` e `https://claude.com/api/mcp/auth_callback`). | Sem a lista, qualquer um registraria um "cliente" com retorno para um site próprio e poderia receber o código de quem clicasse num link falso. O CIMD fica para depois: o Claude usa DCR quando o servidor não anuncia CIMD. | O Claude Code (retorno em `localhost`) não conecta. Se a Anthropic trocar o endereço de retorno, é uma linha. |
| R-C3 | O MCP usa o SDK oficial `@modelcontextprotocol/server` (v2), sem estado, numa rota do Next.js (`/api/mcp`). | A v1 (`@modelcontextprotocol/sdk`) está em manutenção e não terá a versão 2026-07-28 do protocolo. A v2 roda direto numa rota (Request → Response), exige zod 4 (o projeto já usa 4.6) e trata os clientes da versão anterior. | Dependência nova e recente. A API exata tem de ser conferida no pacote instalado (`node_modules`), não de memória. |
| R-C4 | Token de acesso vale **1 hora**; a renovação **troca o refresh a cada uso**. A concessão vale **30 dias a contar do login**, sem prorrogação. Reusar um refresh já trocado revoga a concessão inteira. | Atende a Q23 ("renova sozinho por 30 dias") e é o que o Claude espera de um cliente público. Revogar no reuso protege contra um refresh roubado. | Se o Claude repetir um refresh por falha de rede, a pessoa terá de entrar de novo. |
| R-C5 | Toda chamada ao MCP e toda renovação conferem, no banco, se o usuário está **ativo** e se o perfil continua entre Diretor, Operacional e consultor. | Q23: desativado perde o acesso na hora, mesmo com token válido. | Uma consulta a mais por chamada (é a mesma de `usuarioAtivoPorId`). |
| R-C6 | O conector é **mais restrito que a tela**: no sistema, qualquer perfil geral lê qualquer viagem, mas pelo conector o consultor só lê e grava as dele (Q17). Perfis financeiros e de roteiros não conectam. | A Q17 pede isso, e os dados saem do sistema para a conta do Claude de cada pessoa. | Um consultor que precise pesquisar para a viagem de outro pede ao dono, ao Operacional ou ao Diretor. |
| R-C7 | **Criança** é quem tem menos de 18 anos na data de início da viagem. O Claude recebe a idade de cada criança, o número de adultos e quantos passageiros não têm data de nascimento no cadastro. | Hotel cobra e acomoda pela idade, e as faixas variam por hotel; mandar a idade evita o sistema escolher a faixa. | Se a regra de algum hotel for outra, o Claude aplica com as idades que recebeu. |
| R-C8 | Preferências entregues: só `pref_quarto` e `pref_alimentacao` do cliente. `pref_assento` (é de voo) e `observacoes` (texto livre, pode ter dado pessoal) ficam de fora. Todo texto livre que o conector entrega passa por `protegerTexto`, a mesma máscara do chat. | Q18 pede as preferências e proíbe dados pessoais; a máscara cobre o que alguém tenha digitado num campo de texto. | Uma preferência escrita em `observacoes` não chega ao Claude. |
| R-C9 | A pesquisa é guardada numa tabela própria, com as fichas num campo JSON validado na gravação (zod). Valores de dinheiro como texto decimal com moeda ISO de 3 letras, porque o preço da web vem em qualquer moeda, não só nas 5 do sistema. | As fichas só são exibidas, nunca somadas nem cruzadas com o financeiro. | Para filtrar ou somar fichas no futuro, será preciso extrair os campos. |
| R-C10 | Limites de gravação: até 20 fichas por pesquisa; até 10 links por ficha (só `https:`, até 500 caracteres); textos com teto (nome 200, resumo 4.000, pontos de atenção 1.000). Até 30 pesquisas por viagem por dia. | O conteúdo vem da web e de um modelo: o teto impede que uma página maliciosa ou um erro encha a viagem. | Uma pesquisa maior é recusada com a mensagem do limite, e o Claude a divide. |
| R-C11 | A página de autorização (consentimento) fica no próprio sistema, em `/conector/autorizar`, atrás do login normal. O login passa a aceitar `?volta=` (só caminho interno, começando com uma barra e sem `//`) para voltar ao consentimento. | É o fluxo do OAuth: a pessoa vê "o Claude quer acessar suas viagens" e clica em Autorizar. Hoje o login sempre manda para `/`. | Nenhum: o `volta` só aceita caminho do próprio sistema. |
| R-C12 | O cartão do Admin mostra a lista de **conexões ativas** (pessoa, desde quando, último uso, até quando vale), e o Diretor pode **revogar** cada uma. | Num servidor OAuth, revogar é a ferramenta de segurança básica. Desligar o conector no Claude não invalida o token no sistema. | Uma tela a mais no cartão. |

## 6. Desenho

### 6.1 Dados (migração própria; RLS ligado sem políticas, numa migração custom; acesso só pelo servidor)

- `conector_clientes`: `id`, `client_id` (aleatório, único), `nome` (o `client_name` do registro, até 100 caracteres, só para exibir), `redirect_uris text[]`, `criado_em`. Cliente sem nenhuma concessão é apagado 24 h depois do registro (limpeza no cron `integracoes`).
- `conector_codigos`: `codigo_hash` (pk, SHA-256), `cliente_id`, `usuario_id`, `redirect_uri`, `code_challenge`, `scope`, `resource`, `expira_em` (10 min), `usado_em`, `criado_em`. Uso único.
- `conector_concessoes`: `id`, `usuario_id`, `cliente_id`, `scope`, `resource`, `criada_em`, `expira_em` (30 dias), `revogada_em`, `revogada_por`, `ultimo_uso_em`.
- `conector_tokens`: `token_hash` (pk, SHA-256), `concessao_id` (cascade), `tipo` (`acesso` ou `renovacao`), `expira_em`, `usado_em` (refresh já trocado), `criado_em`.
- `pesquisas_hoteis`: `id`, `viagem_id`, `operadora` (texto, até 120), `data_cotacao` (date, opcional), `resumo`, `fichas jsonb`, `criada_por`, `criada_em`, `excluida_em`, `excluida_por`.
- **Ficha** (validada por zod ao gravar):
  - `nome`, `categoria`, `endereco`;
  - `avaliacao` (texto curto, ex.: "8,7/10") e `avaliacao_fonte`;
  - `preco_web`: `{ moeda, valor, base: "por_noite" | "total", site, consultado_em, datas }` ou nulo para "não encontrado";
  - `preco_cotacao`: `{ moeda, valor, base }` ou nulo;
  - `pontos_atencao`;
  - `links` (lista de `https:`).

### 6.2 Configuração (só no ambiente)

- `CONECTOR_CLAUDE_LIGADO=1` liga o conector.
- `NEXT_PUBLIC_SITE_URL` (já existe) precisa ser `https:`, ou loopback nos testes: é a base de todas as URLs públicas.
- Desligado: as rotas do MCP, do token, do registro e dos metadados respondem **404**, e a página de consentimento diz "Conector desligado".
- O cartão "Conector do Claude" entra em `INTEGRACOES`, seguindo o mesmo padrão das outras integrações.

### 6.3 Rotas e fluxos

| Rota | O quê |
|---|---|
| `GET /.well-known/oauth-protected-resource` e `GET /.well-known/oauth-protected-resource/api/mcp` | Metadados do recurso (RFC 9728): `resource` = `<site>/api/mcp`, `authorization_servers` = [`<site>`], `scopes_supported` = [`pesquisa-hoteis`], `bearer_methods_supported` = [`header`]. |
| `GET /.well-known/oauth-authorization-server` | Metadados do servidor (RFC 8414): `issuer` = `<site>`, `authorization_endpoint` = `<site>/conector/autorizar`, `token_endpoint` = `<site>/api/oauth/token`, `registration_endpoint` = `<site>/api/oauth/registrar`, `response_types_supported` = [`code`], `grant_types_supported` = [`authorization_code`, `refresh_token`], `code_challenge_methods_supported` = [`S256`], `token_endpoint_auth_methods_supported` = [`none`], `scopes_supported` = [`pesquisa-hoteis`, `offline_access`], `authorization_response_iss_parameter_supported` = true. |
| `POST /api/oauth/registrar` | DCR (RFC 7591): aceita só `redirect_uris` da lista (R-C2) e `token_endpoint_auth_method` = `none`; devolve `client_id`. Qualquer outro retorno é recusado com `invalid_redirect_uri`. |
| `GET /conector/autorizar` (página) | Confere `response_type=code`, `client_id`, `redirect_uri` exatamente registrado, `code_challenge` com `S256`, `resource` = `<site>/api/mcp` e `scope` dentro do suportado. Se algo falhar **antes** de o retorno ser validado, mostra o erro na página e não redireciona. Pede login se precisar (`/login?volta=…`). Perfil fora de Diretor, Operacional e consultor: "Sem permissão". Mostra "O Claude quer: buscar e ler suas viagens (sem dados pessoais nem valores de venda) e salvar pesquisas de hotéis", com Autorizar e Recusar. |
| Ação "Autorizar" | Server action: grava o código (hash) e redireciona para o `redirect_uri` com `code`, `state` e `iss`. "Recusar" redireciona com `error=access_denied`. A concessão e a recusa vão para a auditoria. |
| `POST /api/oauth/token` | `authorization_code` (código válido, não usado, não vencido; `redirect_uri`, `client_id` e `resource` iguais aos do código; PKCE S256 confere): cria a concessão e devolve `access_token` (1 h), `refresh_token`, `token_type=Bearer`, `expires_in`, `scope`. `refresh_token`: confere concessão viva, usuário ativo e perfil permitido; troca o refresh; refresh reusado revoga a concessão. Erros no formato do RFC 6749 (`invalid_grant`, `invalid_request`, `invalid_client`, `unsupported_grant_type`). Responde em bem menos de 10 s. |
| `POST /api/mcp` | MCP sem estado (SDK v2). Sem token válido: 401 com `WWW-Authenticate: Bearer resource_metadata="<site>/.well-known/oauth-protected-resource/api/mcp", scope="pesquisa-hoteis"`. Valida: hash do token, tipo `acesso`, não vencido, concessão viva, `resource` igual a `<site>/api/mcp`, usuário ativo, perfil permitido (R-C5). Roda as ferramentas com o usuário do token (`comUsuarioValidado`). `GET` e `DELETE` respondem 405. |

O proxy de sessão (`src/proxy.ts` e `src/server/proxy-caminhos.ts`) passa a deixar livres `/.well-known/`, `/api/mcp` e `/api/oauth/`; cada uma confere o próprio acesso. `/conector/autorizar` continua protegida e entra entre as páginas livres para quem está logado. O redirecionamento para o login leva `?volta=` quando o caminho é `/conector/`.

### 6.4 Ferramentas do MCP

As instruções do servidor descrevem o que o conector faz e o formato da pesquisa. Nenhuma ferramenta tem ordens ao Claude na descrição.

| Ferramenta | Dicas | Entrada | Saída |
|---|---|---|---|
| `buscar_viagens` (título "Buscar viagens") | `readOnlyHint` | `codigo` (ECL, opcional) ou `situacao` (`em_edicao`, `devolvido` ou todas). | Até 20 viagens no alcance da pessoa (R-C6): código ECL, destino, início e fim, situação. Sem nome de cliente. |
| `ler_viagem` (título "Ler viagem") | `readOnlyHint` | `codigo` ECL. | Código, destino, início, fim, situação; número de adultos, idades das crianças e passageiros sem nascimento (R-C7); preferências de quarto e alimentação (R-C8); itens (tipo, serviço, cidade, check-in, check-out, diárias); cotações de cada item (fornecedor, moeda, valor, se é a escolhida); as pesquisas já salvas (data, operadora, nomes dos hotéis). Todo texto passa por `protegerTexto`. |
| `salvar_pesquisa_hoteis` (título "Salvar pesquisa de hotéis") | `destructiveHint: false`, `idempotentHint: false` | `codigo`, `operadora`, `data_cotacao` (opcional), `resumo`, `fichas` (§6.1). | Confirmação com o código da viagem e o caminho da seção (`/viagens/<id>#pesquisas-hoteis`). Recusa com mensagem clara: viagem fora do alcance, situação diferente de em edição ou devolvida, limite (R-C10). Grava auditoria (`pesquisas_hoteis`, `criar`, com o usuário). |

### 6.5 Telas

- **Página da viagem (editor, vendida e vendida operacional), seção "Pesquisas de hotéis"** (`id="pesquisas-hoteis"`):
  - aparece quando há pesquisas ou quando o conector está ligado;
  - cada pesquisa mostra cabeçalho (operadora, data da cotação, quem salvou, quando), resumo e as fichas;
  - na ficha, "Preço na web" e "Preço da cotação" ficam lado a lado, com a base (por noite ou total) e, na web, "encontrado em <site> em <data>, para <datas>" ou "não encontrado";
  - links abrem em aba nova (`rel="noopener noreferrer nofollow"`);
  - "Apagar" (quem salvou e o Diretor) pede confirmação na própria tela e grava a exclusão (lógica) na auditoria;
  - sem pesquisa e com o conector ligado: uma linha explicando como usar ("No Claude, com o conector da ECLAK ligado, anexe a cotação da operadora e peça a pesquisa dos hotéis da ECL-…").
- **Admin › Integrações, cartão "Conector do Claude":**
  - situação (Ligado ou Desligado, com o que falta);
  - o endereço `<site>/api/mcp` com botão de copiar e o passo a passo curto de como adicionar no Claude;
  - a lista de conexões ativas, com "Revogar" (R-C12).
- **Página `/conector/autorizar`** (§6.3), no padrão visual do login.

### 6.6 Fora do escopo

- O sistema iniciar a pesquisa (exige API paga e contraria a Q14).
- Criar itens ou cotações a partir da pesquisa (Q3).
- CIMD, Claude Code e outros clientes MCP (R-C2).
- Outras ferramentas no conector: tarefas, dailies, clientes.
- Pesquisa de outros serviços (passeios, transfers).

## 7. Testes

- **Domínio:**
  - PKCE S256 (vetor do RFC 7636);
  - geração e hash de tokens;
  - lista de retorno;
  - validação do `volta`;
  - zod da ficha e da pesquisa (limites, `https:` só, moeda de 3 letras, valor decimal);
  - idades e contagem de adultos e crianças (aniversário no dia do início, sem nascimento);
  - formatação do preço ("encontrado em…", "não encontrado").
- **Integração** (rotas chamadas direto, como as do cron):
  - metadados exatos;
  - registro (aceita os retornos do Claude, recusa outro);
  - autorização (cada erro antes e depois de validar o retorno; sem login; perfil sem permissão; recusar);
  - token (código reusado, vencido, `redirect_uri`, `client_id` ou `resource` diferente, PKCE errado);
  - refresh (troca, reuso revoga, concessão vencida, usuário desativado, perfil trocado);
  - MCP:
    - 401 com o cabeçalho certo;
    - `resource` errado;
    - `tools/list` com as dicas;
    - `buscar_viagens` e `ler_viagem` por perfil (consultor só as dele, financeiro recusado);
    - nenhum nome, CPF, passaporte, telefone, nascimento, preço de venda ou margem na saída;
    - cotações presentes;
    - `salvar_pesquisa_hoteis` por situação e limite;
    - auditoria;
  - revogação pelo Admin;
  - limpeza de clientes sem concessão;
  - RLS das tabelas novas;
  - o proxy deixa passar só as rotas novas.
- **Navegador:** consentimento (logado e não logado), seção na viagem (Diretor, consultor, Operacional, financeiro, a 1440 e 390 px) e cartão do Admin.

## 8. Portão de homologação (antes de anunciar para a equipe)

1. Publicar com `CONECTOR_CLAUDE_LIGADO=1` (com o "sim" do Mateus).
2. O Mateus adiciona o conector no Claude (no plano Team, o dono da conta), faz o login e confirma, no claude.ai e no painel do Claude in Chrome:
   - o Claude acha e lê uma viagem de teste;
   - com uma cotação anexada, pesquisa os hotéis e salva;
   - a pesquisa aparece na viagem.
3. Se o painel do Chrome não juntar imagem, navegação e conector numa conversa, o fluxo continua no claude.ai, com a busca na web do próprio Claude. Isso vai para o HANDOFF.

## Emendas da execução (18/12)

Mudanças de comportamento da revisão final da branch. Valem por cima das seções acima, que ficam como foram desenhadas.

- **Limpeza de clientes (§6.1):** só sai o cliente registrado há mais de 30 dias, sem nenhuma concessão (viva, vencida ou revogada) e sem código criado nos últimos 30 dias (no lugar de "24 h sem concessão").
- **Limpeza de códigos e tokens:** o cron `integracoes` apaga os códigos vencidos há mais de 30 dias e os tokens vencidos há mais de 1 dia. As concessões ficam, como histórico. O JSON do cron traz `conector: { clientesApagados, codigosApagados, tokensApagados }`.
- **Corpo e registro (§6.3):** registro e token aceitam corpo de até 16 KB, pelo `Content-Length` ou contando os bytes lidos (413 `invalid_request` acima). No máximo 60 clientes registrados por hora, somando todos (429 `temporarily_unavailable` acima).
- **`resource` (§6.3):** opcional no pedido de autorização e na troca do código. Ausente, vale o único recurso (`<site>/api/mcp`; na troca, o gravado no código). Informado, tem de ser exatamente ele.
- **`token_endpoint_auth_method` (§6.3):** qualquer valor é aceito no registro, que registra e devolve `none` (RFC 7591 §3.2.1).
- **`volta` do login:** aceita `://` na consulta (o `redirect_uri` do pedido chega cru). Continuam recusados o começo `//`, a barra invertida e os caracteres de controle.
- **Desligado (§6.3):** as rotas do MCP, do OAuth e dos metadados respondem 404 em qualquer método. Ligado, os métodos não atendidos respondem 405 com `Allow` (OPTIONS inclusive). O 401 `invalid_client` não leva mais `WWW-Authenticate: Basic`.
- **Conexões no Admin (§6.5):** as conexões de quem foi desativado continuam listadas, com "pessoa desativada" ao lado do nome (revogar ainda importa se a pessoa for reativada).
- **Máscara de nomes (§3 e §6.4):** o Claude não recebe nome como campo. No texto livre, o grupo do cliente e o nome de cada pessoa do cadastro viram `[NOME]`: nome inteiro, primeiro mais último nome e cada parte sozinha, inclusive nome de uma palavra só (revisão de 21/12: antes as partes soltas passavam). Ficam de fora partículas e a palavra genérica que abre o nome do grupo. Os e-mails viram `[EMAIL]`. A tela de consentimento diz "sem nome, documento, contato nem data de nascimento dos clientes e sem valores de venda (nomes escritos nas descrições viram [NOME])".
- **Revisão de 21/12:** o teto de 60 registros por hora conta e grava sob uma trava (pedidos simultâneos não passam do teto); link de ficha só é aceito se a tela consegue abri-lo (`https:` com endereço do site, mesma regra na gravação e na tela); caracteres de controle (o nulo incluído) saem do texto antes da validação, em vez de derrubar a gravação.
- **Segunda revisão de 21/12:** a máscara de nomes não tem mais exceção para lugar ("são" é verbo; "Santa Maria" vira "Santa [NOME]"), conta em separado as partes de nome com hífen, apóstrofo ou ponto, ignora caractere invisível, largura da letra e plural, e inclui os passageiros da viagem que vêm de outro cadastro. Ficha: com `preco_web` é obrigatório ao menos um link (Q13: "sempre com o link"), `site` e `datas` não podem ser vazios, valor zero não é preço, `avaliacao` exige `avaliacao_fonte`, link não pode ter usuário e senha embutidos nem ficar sem domínio. Texto: Unicode incompleto e caracteres de controle saem antes da validação, e espaços das pontas também; se ainda assim o banco recusar o dado, a ferramenta diz para reescrever o texto em vez de "tente de novo". Antes das duas camadas de máscara (`protegerTexto` e nomes), o texto é preparado uma vez: saem os caracteres invisíveis e as letras e dígitos de outra forma gráfica (largura total) viram os comuns, para documento ou nome disfarçado não escapar; º, ª e ² ficam como estão. Só os marcadores do próprio sistema (`[CPF]`, `[NOME]` etc.) são poupados: um nome entre colchetes é mascarado. Link com Unicode incompleto é recusado.

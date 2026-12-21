# ECLAK Sistema

Sistema financeiro e operacional da ECLAK Viagens (Next.js, TypeScript, Tailwind v4).

## Como rodar

1. Docker em execução (o Supabase local roda em contêineres).
2. `npm install`
3. `npm run db:local` (sobe o Supabase local; detalhes em [Banco local](#banco-local)).
4. Crie `.env.local` com as variáveis de `.env.example` (valores locais em [Banco local](#banco-local)).
5. `npm run db:migrate`
6. `npm run seed:local` (usuários e fornecedores fictícios)
7. `npm run dev` e abra http://127.0.0.1:3000.

O sistema não envia e-mail: o link de convite e o de nova senha aparecem na tela do Diretor (veja "Convite e senha"). O Mailpit local (http://127.0.0.1:54324) só recebe algo se alguém pedir e-mail direto ao Supabase.

## Scripts

- `npm run dev` / `build` / `start`: desenvolvimento, build e produção.
- `npm run lint`: ESLint.
- `npm run typecheck`: verificação de tipos (`tsc --noEmit`).
- `npm test`: testes de domínio (Vitest, `tests/domain`).
- `npm run test:integracao`: testes de integração (`tests/integracao`, exigem o banco local; rodam em sequência, um arquivo por vez). Como truncam o banco, só uma execução por vez: o global setup (`tests/integracao/trava-global.ts`) pega um advisory lock do Postgres numa conexão aberta até o fim e, se outra execução já o tem, falha logo com "Outra execução dos testes de integração está usando o banco local agora". Rode sempre por este script (um `npx vitest run tests/integracao/...` avulso não passa pela trava).
- `npm run db:local`: sobe o Supabase local (Docker). Depois, `npm run db:migrate` aplica as migrações.
- `npm run db:generate`: gera migração a partir do esquema Drizzle (`src/server/db/schema`).
- `npm run db:migrate`: aplica as migrações em `drizzle/` no banco de `DATABASE_URL`.

As variáveis locais ficam em `.env.local`: é o arquivo lido pelos scripts, pelos testes e pelo `drizzle-kit` (não crie `.env`).

## Banco local

1. Docker em execução. Na máquina de nuvem de desenvolvimento (Docker Hub limitado), exporte antes `SUPABASE_INTERNAL_IMAGE_REGISTRY=ghcr.io`; em máquina normal isso não é necessário.
2. `npm run db:local`, depois `npx supabase status -o env` para ver as chaves.
3. Crie `.env.local` (ignorado pelo git) com `DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` e `NEXT_PUBLIC_SITE_URL=http://127.0.0.1:3000` (nomes em `.env.example`). Os testes de integração leem `.env.local`.
4. `npm run db:migrate`.

Os modelos de e-mail de convite e de nova senha ficam em `supabase/templates/` e são ligados em `supabase/config.toml`. São opcionais: o sistema entrega o link pela tela, sem e-mail. Ao alterá-los, reinicie o Supabase local (`npx supabase stop && npm run db:local`).

## Convite e senha

Não há e-mail (sem SMTP). O link aparece na tela do Diretor, com o botão **Copiar**, e ele envia à pessoa (por exemplo, pelo WhatsApp).

- O Diretor cria o usuário em Admin › Usuários e recebe o link de convite: `<NEXT_PUBLIC_SITE_URL>/auth/confirmar?token_hash=…&type=invite`. O link abre `/auth/confirmar`, que valida o token e leva a `/definir-senha`, onde a pessoa cria a senha (mínimo 8 caracteres) e entra.
- O link vale uma vez só e por tempo limitado (a validade do OTP no Supabase; 24 h em produção). Se expirar, o Diretor usa **Gerar novo link de convite** na linha do usuário (aparece enquanto a pessoa nunca entrou). Se o e-mail já estiver confirmado sem nunca ter havido login, sai um link de nova senha (`type=recovery`), que leva ao mesmo lugar.
- Para quem já entrou, o Diretor usa **Gerar link de nova senha** (`type=recovery`), com o mesmo caminho (`/auth/confirmar` e `/definir-senha`).
- Na tela de login, **Esqueci minha senha** só orienta a pedir ao Diretor um link de nova senha.
- O link é uma credencial: só o Diretor o vê, e ele não é gravado em banco, auditoria nem log. A auditoria registra apenas que um link foi gerado (`conviteReenviadoEm` ou `linkNovaSenhaGeradoEm`).

## Regra de RLS

Toda tabela de `public` tem RLS ligado e nenhuma política para `anon`/`authenticated`. **Toda migração nova que cria tabela termina com o `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` dela.** O teste `tests/integracao/rls.test.ts` verifica que `anon` não lê nada; estenda-o ao criar novas tabelas.

## Seed local

`npm run seed:local` (com o banco local no ar e migrado) cria um usuário por perfil, todos com senha `eclak-local`, e os fornecedores fictícios do protótipo: `diretor@eclak.local`, `consultor@eclak.local`, `operacional@eclak.local`, `fin.operacional@eclak.local`, `fin.estrategico@eclak.local`. Também semeia o financeiro (contas Banco do Brasil e Bradesco PJ, lançamentos manuais do protótipo com datas relativas a hoje, alguns já baixados, a fatura do Casal Vasconcelos (a viagem conciliada; a venda da Família Ribeiro fica na fila de faturas com "Negociação a conferir"; Marina Ribeiro está sem passaporte de propósito, o que só gera o aviso de embarque), o cartão "Visa Corporativo" final 4821 com três compras no ciclo atual e uma nota fiscal sem PDF) e a operação (as 5 tarefas da venda em toda viagem vendida; na Família Ribeiro, tarefas manuais do protótipo, roteiro aprovado com Florença e Veneza preenchidos e dois dailies) e a conciliação (um extrato sintético na conta Banco do Brasil com uma transação que confere, uma com diferença de R$ 2,00 e uma tarifa pendente). Da fatia 5b (`scripts/seed-5b.ts`): os 11 produtos do estoque do protótipo com o saldo vindo de uma entrada (cada entrada com a sua conta a pagar; a do Caderno em MT no cartão corporativo), a caixa de experiência confirmada da Família Ribeiro e uma em rascunho na viagem vendida da Família Teixeira (embarque em 20 dias), três reembolsos ("Pedir ao fornecedor", "Reembolsar o cliente" e um concluído na viagem conciliada) e dois comunicados (Operacional e Geral). O seed não apaga nada: o que um teste de integração deixou no banco continua lá (para começar limpo, `npx supabase db reset`, `npm run db:migrate` e o seed). A venda da Família Ribeiro tem aceite 20 dias antes de hoje (com a entrada em Pix recebida no aceite), de modo que a Visão geral (últimos 30 dias) e a DRE do mês corrente mostram vendido, recebido, pago e os dois blocos. O seed deixa a fatura 1405 cancelada ("Emitida com a forma errada (seed)") e a 1406 ativa do Casal Vasconcelos. Roda de novo sem duplicar. Recusa executar se `DATABASE_URL` ou `NEXT_PUBLIC_SUPABASE_URL` não apontarem para `localhost`/`127.0.0.1`.

## Operação

Visível aos cinco perfis (nenhum valor de custo, margem ou comissão aparece nestas telas), só para viagem vendida.

- Rotas: `/tarefas` (minhas e todas, com filtros), `/roteiros` (viagens vendidas não terminadas), `/dailies` (hoje até +3 dias) e, por viagem, `/viagens/[id]/{roteiro,tarefas,dailies}` com a impressão em `/roteiro/imprimir` e `/tarefas/imprimir` (o título da página é o nome do arquivo: `RT_<TITULAR>_<DESTINO>_<ini>-<fim>` e `TAREFAS_…`).
- Tarefas automáticas: 5 ao fechar a venda (prazo venda + 1/2/7 dias, nunca depois do início) e 3 ao aprovar o roteiro (60/60/90 dias antes do embarque), sem duplicar (chave única por viagem).
- Dailies: o texto é gerado sob demanda ("Gerar texto"), e a geração é esperada em D-2 e o envio em D-1 da data do dia; antes de D-2 o botão vira "Gerar agora". O estado vai de A gerar a Gerado (a revisar), Pronto para enviar e Enviado. Com o agendador ligado (ver [Integrações](#integrações)), o sistema gera sozinho, às 07:00 de Cuiabá, o texto dos dias de hoje, amanhã e depois de amanhã (hoje + 2, o D-2) dos roteiros aprovados que ainda não têm texto. Gerar os três dias faz uma execução perdida ser recuperada pela seguinte.
- O texto de encerramento do daily muda em Admin › Parâmetros, card "Operação" (só o Diretor; vale a partir da versão nova, sem código).

## Financeiro

Área só do Diretor e dos perfis financeiros (Financeiro › Lançamentos, Fluxo de caixa, Faturas, Notas fiscais, Cartões, Contas bancárias, Categorias, Estoque e Reembolsos).

- **Lista única de lançamentos** (a pagar e a receber): os lançamentos manuais (únicos, parcelados ou recorrentes) e as linhas das viagens (parcelas, pagamentos a fornecedores e comissões) aparecem juntos. A baixa individual ou em lote é a mesma da tela da viagem: o que se baixa de um lado aparece no outro.
- **Conta bancária obrigatória** em toda baixa nova.
- **Cartão direto no fornecedor** (cliente paga no cartão e o fornecedor repassa): a lista mostra uma linha de repasse; a baixa informa o valor repassado, e a diferença para o esperado vira taxa da forma.
- **Faturas** numeradas a partir de 1405, sem buracos (rollback não consome número). Reemitir mantém o número e guarda um novo retrato. Enquanto não houver nenhuma fatura, o próximo número pode ser ajustado em Admin › Parâmetros.

- **Fluxo de caixa** (`/financeiro/caixa`): saldo atual por conta (saldo inicial mais as baixas desde a data do saldo, só o que transita pelo caixa) e projeção de 8 semanas e 12 meses a partir das linhas em aberto. Cartão de crédito e boleto entram pelo valor líquido da taxa; crédito antecipado entra no primeiro vencimento; vencidas ficam marcadas na semana e no mês atuais. Filtros por centro, viagem e tipo (clientes, fornecedores, comissões, empresa, cartão). A coluna Saldo atual também aparece em Contas bancárias.
- **Reserva**: meta = 6 × custo fixo mensal vigente (Admin › Parâmetros), com o mês em que a projeção a atinge ("atingida em") ou "não atingida em 12 meses".
- **Anexos**: PDF, PNG ou JPEG de até 10 MB (tipo conferido pelos bytes) em qualquer linha da lista, nas faturas do cartão e nas notas fiscais. Ficam no bucket privado `anexos` do Supabase Storage; o download usa URL assinada de 60 segundos.
- **Notas fiscais** (`/financeiro/notas-fiscais`): número único entre as não canceladas, CPF/CNPJ validado, cancelamento com motivo (a nota nunca é apagada), PDF anexo e filtros por período e destinatário.
- **Cartões corporativos** (`/financeiro/cartoes`): cadastro com final, dias de fechamento e vencimento (1 a 28), conta de débito e centro. Compras (lançamento a pagar em Cartão de crédito com o cartão, ou pagamento de viagem na forma Cartão corporativo) caem na fatura do ciclo. A fatura é uma só linha na lista e no caixa; a baixa quita todas as compras com uma saída no banco (compras em moeda estrangeira pedem o valor em reais cobrado, que vira o câmbio efetivo) e pode ser desfeita.

## Painéis (Visão geral e Relatórios)

Só leitura (sem tabela nova). "Hoje" é sempre `America/Cuiaba`.

- **Visão geral** (`/visao-geral`, só Diretor e Financeiro estratégico; é a primeira tela deles): avisos "Para decidir hoje" (caixa negativo, margem abaixo da referência, parcelas e comissões vencidas, contas a pagar vencidas ou a vencer em 7 dias, aprovações pendentes; até 8 e "e mais N avisos"), números do período (vendido, margem real × planejada, recebido, pago, resultado de caixa), reserva de caixa, saldo semana a semana das próximas 8 semanas e as viagens que mais perderam margem. Período por `?periodo=` (`30d`, `90d`, `mes`, `mes_anterior`, `ano`).
- **Relatórios** (`/financeiro/relatorios?rel=…`, Diretor e os dois financeiros): DRE, Contas a pagar, Contas a receber, Volume por banco, Margem por viagem e Vendas por consultor, com período `?de=AAAA-MM&ate=AAAA-MM` (padrão: mês atual; máximo 24 meses). Cada linha abre a lista de lançamentos filtrada ou a viagem. **Planilha** em CSV (`/financeiro/relatorios/planilha?rel=…`: UTF-8 com BOM, `;`, decimal com vírgula) e **PDF** pela impressão do navegador (`/financeiro/relatorios/imprimir?rel=…`).
- Consultor e Operacional não têm acesso a nenhuma das duas telas (`/sem-acesso`).
- Os critérios de período e de DRE estão em `docs/HANDOFF.md` (seção da fatia 6a, rulings R1 a R10).

## Conciliação do extrato

`/financeiro/conciliacao` (Diretor e os dois financeiros; no menu, depois de "Contas bancárias").

- **Como importar:** escolha a conta, o período e envie o arquivo OFX que o banco gera (até 5 MB; aceita OFX 1.x em SGML e 2.x em XML, em UTF-8 ou Windows-1252/ISO-8859-1). O sistema mostra quantas transações são novas e quantas já estavam. Reenviar o mesmo arquivo na mesma conta é recusado; um extrato que se sobrepõe a outro só traz o que ainda não existe (a transação é única por conta e identificador do banco).
- **O que é guardado:** só as transações (data, valor com sinal, descrição, identificador do banco) e o resumo da importação (nome do arquivo, período, quem importou, contagens) com o hash do arquivo para recusar repetição. **O arquivo OFX em si não é guardado.**
- **Conferência:** cada transação é comparada com as baixas da conta (mesmo valor de caixa e até 3 dias de diferença para a sugestão; escolha manual até 10 dias). A Valeska confirma o par, escolhe outra baixa, cria o lançamento a partir da transação (tarifa, IOF, rendimento) ou ignora com um motivo, e pode desfazer. Situações: Confere, Diferença de R$ x, Não conciliado, Ignorado e "A baixa mudou: confira" (a baixa foi desfeita ou alterada depois de conciliar).
- **Fora da tela:** o relatório "Conciliação extrato x sistema" (`/financeiro/relatorios?rel=conciliacao`, com planilha e impressão, por conta opcional) e um aviso na Visão geral quando há transação do extrato sem par há mais de 3 dias (contas ativas).
- **Seed local:** um extrato sintético na conta Banco do Brasil (uma transação que confere, uma com diferença e uma tarifa pendente); rodar o seed de novo não duplica.

## Estoque, Caixa de experiência, Reembolsos e Avisos (fatia 5b)

- **Financeiro › Estoque** (`/financeiro/estoque`, Diretor e os dois financeiros): brindes e papelaria (filial única desde 11/12/2026), com saldo e custo médio. Cartões com o valor em estoque e os produtos abaixo do mínimo; filtros por uso e "só abaixo do mínimo"; por produto: Entrada (compra: gera uma conta a pagar na lista única, na categoria "Caixa de experiência" ou "Papelaria"; valor 0 não gera conta; aceita o cartão corporativo), Saída (com motivo), Ajustar (contagem, com motivo) e Histórico. "Desfazer entrada" só enquanto ela é o último movimento do produto e a conta não foi paga. Produto desativado que ainda tem saldo (devolvido por uma caixa cancelada depois da desativação) mostra Saída e Ajustar para esvaziar; Entrada e a caixa só com produto ativo. A conta de uma entrada não é editada nem cancelada na lista ("desfaça a entrada no Estoque"). Aba **Caixas**: viagens vendidas e não conciliadas que embarcam nos próximos 60 dias, com a situação da caixa.
- **Caixa de experiência** (bloco na página da viagem vendida, os cinco perfis; na viagem conciliada o bloco aparece só para leitura): rascunho com itens do estoque da filial da viagem; confirmar baixa o estoque ao custo médio; cancelar a confirmada devolve ao estoque. Consultor e operacional veem itens, quantidades e o disponível, **sem valores**; Diretor e financeiros veem o valor por item e o total, e o custo entra na margem real (linha "Caixa de experiência" na ponte). Conciliar a viagem é recusado com a caixa em rascunho.
- **Financeiro › Reembolsos** (`/financeiro/reembolsos`, Diretor e os dois financeiros): quando um fornecedor falha, o caso registra o que cobrar dele e o que devolver ao cliente; o registro cria a conta a receber do fornecedor e, em PIX ou transferência, a conta a pagar ao cliente (abatimento e crédito não geram conta). Marcos "Marcar como pedido", "Fornecedor pagou" e "Cliente reembolsado" (os dois últimos são a baixa da conta, a mesma da lista única), editar, cancelar e comprovantes. A diferença entre o devolvido e o recebido é custo da viagem (linha "Reembolsos" na ponte da margem); vale também para viagem já conciliada, com o aviso "Margem alterada por reembolso depois da conciliação" (caso criado, alterado ou cancelado depois da conciliação, ou conta dele baixada a partir do dia da conciliação). Na viagem vendida, bloco "Reembolsos" para Diretor e financeiros.
- **Avisos** (`/avisos`, os cinco perfis) e o **sino** no topo, com o número de avisos abertos "para mim" (recalculado a cada troca de página, guardado por 60 segundos). Avisos automáticos (os sete da Visão geral e mais tarefa vencida, daily a gerar, aniversário na viagem, estoque abaixo do mínimo, caixa a montar e três de reembolso), cada um com o próximo passo e o setor (Gestão, Financeiro, Comercial, Operacional, Geral); quem recebe cada setor depende do perfil, e o Diretor filtra por setor. "Dispensar" pede justificativa (o aviso some para todos enquanto o título e o detalhe forem os mesmos, por até 30 dias; o de caixa negativo não pode ser dispensado); aba "Dispensados" com quem e por quê, e "Desfazer dispensa". "Novo aviso" cria um comunicado para um setor ou para todos, que fica até alguém resolver.

## Integrações

Google Drive, IA (chat e "Reescrever com IA"), o agendador (cron), a Infotera (reservas da New Age, só leitura) e o Conector do Claude (pesquisa de hotéis). Cada uma fica **desligada enquanto faltar alguma das suas variáveis**. Desligada, o sistema funciona como antes: nada entra na fila, o botão do chat e o "Reescrever com IA" não aparecem, e fechar venda e aprovar roteiro gravam normalmente.

**Admin › Integrações** (`/admin/integracoes`, só o Diretor) mostra a situação real de cada uma ("Desligada. Para ligar, preencha no ambiente: …", só os nomes das variáveis, nunca os valores), o botão **Testar conexão** e a fila de envios, com Reenviar para o que falhou. O cartão "Expedia TAAP: busca de hotelaria" aparece desligado, aguardando o contrato e a documentação da API. Ainda não existe código para ela, só a interface `ProvedorHotelaria` em `src/server/integracoes/hotelaria.ts`. A Infotera deixou de estar nesse cartão: tem integração própria, "Infotera: reservas da New Age" (ver [Infotera](#infotera-reservas-da-new-age)).

**O Trello foi removido em 04/12/2026, por decisão do cliente.** Saíram o envio do cartão e dos checklists, o botão "Enviar para o Trello", o link do cartão na viagem, o cartão em Admin › Integrações e as ferramentas e ações do Trello no chat. As variáveis `TRELLO_*` não são mais lidas. O banco não mudou (sem migração): o valor `trello` do enum `integracao_fila` e os tipos `trello_*` aceitos em `chat_acoes` continuam lá, e as linhas antigas são ignoradas (a fila não as manda nem reenvia, as telas não as mostram e uma ação antiga do chat é recusada sem chamar nenhum serviço).

| Integração | Variáveis | Onde conseguir |
|---|---|---|
| Agendador | `CRON_SECRET` | Gere um valor aleatório longo (por exemplo `openssl rand -hex 32`). O serviço cron do Railway chama `POST /api/cron/integracoes` (a cada 10 min) e `POST /api/cron/dailies` (07:00 em Cuiabá). |
| Drive | `GOOGLE_SA_EMAIL`, `GOOGLE_SA_CHAVE`, `GOOGLE_DRIVE_PASTA_RAIZ_ID` | Crie uma conta de serviço no Google Cloud, com a Drive API ativa, e adicione-a como editora do drive compartilhado. `GOOGLE_SA_CHAVE` é a chave privada PEM do JSON da conta e aceita `\n` literais. |
| IA (pelo OpenRouter) | `OPENROUTER_API_KEY`, `IA_MODELO` (opcional, padrão `openai/gpt-6.2-sol`; deixe vazio, salvo para trocar de modelo) | Crie a chave em openrouter.ai › Keys, com um **limite de crédito** na própria chave, e configure um aviso de saldo. O custo é pago pela ECLAK ao OpenRouter. |
| Infotera (reservas da New Age) | `INFOTERA_NEWAGE_URL`, `INFOTERA_NEWAGE_USUARIO`, `INFOTERA_NEWAGE_SENHA`, `INFOTERA_NEWAGE_CLIENT`, `INFOTERA_NEWAGE_AGENCIA`, `INFOTERA_NEWAGE_FORNECEDOR_ID`; opcionais `INFOTERA_NEWAGE_COMPARAR_VALORES`, `INFOTERA_NEWAGE_HOSTS_ARQUIVOS`, `INFOTERA_INTERVALO_MS` e `INFOTERA_WEBHOOK_SEGREDO` | Credencial de API **só de consulta** no Infotravel da New Age, pedida à Infotera (suporte@infotera.com.br). A URL é o domínio da New Age (`https://…`, sem `/infotravel/api/v1`); `CLIENT` é a sigla da operadora; `AGENCIA` é o número da agência, só dígitos; `FORNECEDOR_ID` é o id (uuid) do fornecedor "New Age" no cadastro. `COMPARAR_VALORES=1` liga "Cotado" e "Diferença" (só depois da homologação). `HOSTS_ARQUIVOS`: hosts (separados por vírgula) de onde o servidor pode baixar os arquivos da reserva, além do host da API; perguntar à Infotera. `INFOTERA_INTERVALO_MS`: intervalo entre chamadas (padrão 150; valores abaixo de 125 são elevados a 125, para não passar da cota de 10 chamadas por segundo). `INFOTERA_WEBHOOK_SEGREDO`: valor aleatório de 32+ caracteres (`openssl rand -hex 32`). Se a URL, a agência ou o fornecedor estiverem preenchidos com valor inválido, o cartão em Admin › Integrações mostra "Desligada" e diz qual. |
| Conector do Claude (pesquisa de hotéis) | `CONECTOR_CLAUDE_LIGADO` (use `1`) e `NEXT_PUBLIC_SITE_URL` com `https://` | Não há conta nem chave a pedir: o sistema é o servidor do conector. Veja [Conector do Claude](#conector-do-claude-pesquisa-de-hotéis). Se `CONECTOR_CLAUDE_LIGADO` tiver outro valor que não `1` (o cartão diz "use 1") ou a URL do site não começar com `https://`, o cartão em Admin › Integrações mostra "Desligada" e diz qual variável. |

Todas as variáveis estão em `.env.example`, vazias e comentadas.

### Como ligar cada uma

1. Preencha as variáveis da integração no serviço do Railway (Variables) e faça um novo deploy. O sistema lê o ambiente na hora de cada chamada, sem cache.
2. Abra **Admin › Integrações**. O cartão deve mostrar "Ligada".
3. Clique em **Testar conexão**. O Drive pede o token e lê a pasta raiz, e a IA faz um pedido mínimo ao modelo. O resultado fica auditado e aparece no cartão como último teste: ok, ou a classe do erro (autenticação, limite, recusado, servidor, rede). **O teste do Drive só lê:** passar não prova que o envio funciona, porque o envio escreve. A conta de serviço precisa ser **Editor** (ou Gerente de conteúdo) do drive compartilhado. Confira com uma venda de teste (passo 4).
4. A partir daí, cada venda fechada cria as pastas no Drive (`ECL-NNNN_SOBRENOME_DESTINO_AAAAMMDD-AAAAMMDD`, com "Público" e "Uso interno"). Esses envios entram numa fila na mesma transação do evento e são mandados logo depois da resposta. O que falhar é repetido pelo cron, até 6 tentativas, com espera de 1, 5, 15, 60 e 180 min. Erro de autenticação ou pedido recusado vai direto a "falhou" e espera o Reenviar.
5. **Nada antigo é despejado ao ligar.** Só entra na fila o que acontece com a integração já ligada. Para uma viagem vendida antes de ligar, use o botão **Criar pastas no Drive** na própria viagem (só o Diretor).

**Drive:** a pasta raiz (`GOOGLE_DRIVE_PASTA_RAIZ_ID`) precisa estar num **drive compartilhado**, com a conta de serviço (`GOOGLE_SA_EMAIL`) como **editora**. Conta de serviço não tem cota própria, então numa pasta do "Meu Drive" de alguém a criação falha.

### Serviço cron no Railway

O cron só roda com `CRON_SECRET` definido no serviço do sistema. Sem ele, as duas rotas respondem 503 e nada roda. Cabeçalho ausente ou com o segredo errado dá 401. O proxy deixa `/api/cron/` passar sem sessão, porque é a rota que confere o segredo.

Crie no Railway um serviço separado, de cron, que chame as duas URLs com `Authorization: Bearer $CRON_SECRET`. O agendamento do Railway é em UTC:

| Rota | Quando | Agendamento (UTC) | O que faz |
|---|---|---|---|
| `POST /api/cron/integracoes` | a cada 10 min | `*/10 * * * *` | Manda o que está na fila e cuja próxima tentativa chegou (até 20 por vez), marca propostas vencidas do chat como expiradas e remove anexos vencidos do chat. |
| `POST /api/cron/dailies` | todo dia às 07:00 em Cuiabá | `0 11 * * *` | Gera os dailies de hoje, hoje + 1 e hoje + 2 (D-2) dos roteiros aprovados que ainda não têm texto. |

Cada serviço de cron do Railway roda uma imagem Docker com `curl` (por exemplo **`curlimages/curl`**; Source > Docker Image) e o comando em **Settings > Deploy > Custom Start Command**. O Railway não passa o comando por uma shell, então `$CRON_SECRET` e `$SITE` só são trocados pelos valores se o comando rodar dentro de `sh -c '…'` (sem isso, o cabeçalho vai com o texto literal `$CRON_SECRET` e a rota responde 401). O `-f` faz o `curl` sair com erro em 401 ou 503, e o Railway mostra a falha. Os dois comandos, exatos:

```bash
sh -c 'curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" "$SITE/api/cron/integracoes"'
sh -c 'curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" "$SITE/api/cron/dailies"'
```

Nos dois serviços, defina em Variables `SITE` (o domínio público do sistema, o mesmo de `NEXT_PUBLIC_SITE_URL`, sem barra no fim) e `CRON_SECRET` (o mesmo valor do serviço do sistema; pode ser uma referência `${{<serviço do sistema>.CRON_SECRET}}`). As URLs também aparecem em Admin › Integrações, no cartão do agendador. Sem o agendador, o que ficou na fila só sai no próximo evento (outra venda) ou pelo Reenviar.

**O agendador do daily** gera só o texto de dias sem texto: dia sem linha ou só com a versão interna, de roteiro **aprovado** de viagem **vendida**. Nunca sobrescreve um daily gerado, revisado ou enviado. O daily fica "Gerado, a revisar", com `gerado_por` vazio (sistema), e a auditoria registra o usuário vazio. O envio ao cliente continua manual (WhatsApp). Cada execução cobre hoje, hoje + 1 e hoje + 2: chamar a rota duas vezes no mesmo dia (ou perder um dia) não gera de novo nem sobrescreve nada; os dias que já têm texto contam como `pulados` na resposta.

### Infotera (reservas da New Age)

A reserva continua sendo feita no portal da New Age. Na página da viagem (editor, vendida e vendida operacional), a seção **Reservas na operadora** liga uma reserva já feita à viagem: o botão "Vincular reserva da New Age" abre a lista das recentes sem vínculo (últimos 60 dias, as 20 de maior número; pode levar alguns segundos) e o campo "Número da reserva". Na prévia, cada serviço da reserva vai para um item da viagem (com sugestão) ou fica "Sem item"; o vínculo grava status, nomes dos passageiros (só nome e sobrenome), serviços e arquivos (voucher, confirmação), e copia os arquivos para o armazenamento privado. Arquivo que não deu para copiar abre na operadora; se a falha foi passageira (rede, operadora fora do ar), a próxima consulta tenta copiar de novo. Se a reserva mudar na operadora entre a conferência e o clique em "Vincular", nada é gravado: a janela mostra a leitura nova e pede para conferir de novo.

- **Quem vincula, associa e desvincula:** Diretor, Operacional e o consultor **dono** da viagem. Os outros (e o Financeiro) só veem. Viagem excluída não aceita vínculo.
- **Arquivos:** o voucher aparece para todos que veem a viagem; confirmação, contrato e recibo (que podem trazer o valor pago) só para quem vê a camada estratégica. O mesmo arquivo classificado de duas formas fica com a mais restrita, e essa classificação fica guardada na reserva (em qualquer vínculo, mesmo depois de desvincular e vincular de novo, e mesmo quando o documento sai da lista de 40 arquivos): ele nunca volta como voucher. Quem não vê um documento lê na tela que ele existe e quem pode abri-lo. O servidor só copia arquivo do host da API e dos hosts de `INFOTERA_NEWAGE_HOSTS_ARQUIVOS`; os demais ficam "Abrir na operadora".
- **Valores:** a coluna "Reservado" e o total só aparecem para quem vê a camada estratégica. "Cotado" e "Diferença" (acima de 1,00 na mesma moeda, contra a cotação do fornecedor de `INFOTERA_NEWAGE_FORNECEDOR_ID`) só com `INFOTERA_NEWAGE_COMPARAR_VALORES=1`; vários serviços no mesmo item são comparados pela soma. Serviço com tarifas em moedas diferentes, ou com o valor de venda só em parte das tarifas, fica sem valor ("—"). O valor reservado nunca altera cotação, precificação, venda nem financeiro.
- **Só leitura:** o sistema chama só `POST /authenticate`, `GET /backoffice/booking/search` e `GET /booking/{id}`, mais o download do arquivo (sem o token para outro host). Nada é escrito na Infotravel. Todas as chamadas, do agendador, do aviso e das telas, saem por uma fila única por credencial (150 ms entre uma e outra), abaixo do limite de 10 por segundo.
- **Consulta periódica:** a rota `POST /api/cron/integracoes` (a mesma do agendador, a cada 10 min) consulta até 30 vínculos ativos, um por vez, de viagens com fim há no máximo 7 dias, e atualiza status, serviços (a associação fica) e arquivos. O lote acaba 4 minutos depois do começo da rota (a fila e a limpeza contam) e para antes com login recusado ou limite de uso, na leitura da reserva ou no download de um arquivo, ou com duas falhas de rede seguidas (a resposta da rota traz `interrompida`); falha de rede num arquivo só suspende as cópias do resto do lote (`copiasSuspensas`). Quem ficou de fora vai primeiro na próxima rodada. Se o agendador e o aviso da operadora consultarem a mesma reserva ao mesmo tempo, vale a leitura que começou por último: uma resposta atrasada não desfaz um cancelamento, e uma consulta que falhou não impede uma leitura válida mais antiga de entrar (o erro continua à vista). Reserva cancelada, expirada ou negada vira aviso do setor Operacional na central, com link para `/viagens/<id>#reservas-operadora`.
- **Serviços iguais na mesma reserva** (dois trens sob o mesmo localizador, por exemplo) não dão para distinguir de uma leitura para outra. Se estavam em itens diferentes e um deles some, muda de valor ou só um muda de status, os dois ficam "Sem item" para alguém associar de novo, em vez de o item ir para o serviço errado. O mesmo vale quando a descrição de um serviço muda sob o mesmo localizador e dia (pode ser outro serviço no lugar): a linha passa a mostrar a descrição nova e fica "Sem item".
- **Desligada** (falta alguma variável obrigatória, a URL não é `https:` ou a agência não é só dígitos): a seção some nas viagens sem vínculo; nas que têm, fica só leitura, sem botão de vincular.

**Aviso de mudança (webhook).** Com `INFOTERA_WEBHOOK_SEGREDO` definido, peça à Infotravel (o cadastro é feito por eles, e só em produção) o webhook de mudança de status da reserva com a URL:

```
https://<sistema>/api/infotera/aviso/newage/<segredo>?reserva=
```

A Infotravel acrescenta o número da reserva ao fim da URL. A rota responde 503 sem o segredo configurado, 401 com o segredo errado, 400 se `reserva` não for só dígitos e 200 nos demais casos (mesmo para reserva não vinculada). O aviso só antecipa a consulta daquela reserva; a consulta periódica continua sendo a garantia. O proxy deixa `/api/infotera/aviso/` passar sem sessão.

**Portão de homologação (antes de produção).** Com a credencial, rodar **Testar conexão** e o primeiro `GET /booking/{id}` real. A resposta (recortada, sem dados pessoais) substitui a fixture sintética dos testes, e o normalizador é ajustado se preciso. Só depois de a Infotera confirmar qual campo é o valor que a agência paga (hoje provisório: soma de `priceSale`, ou `priceNet` sem ele) liga-se `INFOTERA_NEWAGE_COMPARAR_VALORES=1`. A lista do que conferir na resposta real (id como número ou texto, id próprio dos serviços, hosts e redirecionamento dos arquivos, se a URL do arquivo muda a cada leitura, busca só da nossa agência, `end` e fuso da busca, tarifa do hotel em dobro, tarifas sem venda ou em outra moeda, localizadores de RESERVED para CONFIRMED, o que significa um 403) está no HANDOFF. Push e deploy só com o "sim" do Mateus.

### Conector do Claude (pesquisa de hotéis)

O sistema é um servidor MCP remoto (`POST <site>/api/mcp`) com um OAuth próprio e mínimo (registro dinâmico de cliente, PKCE S256, tokens opacos guardados só como hash). A equipe o adiciona no Claude como conector personalizado. A pesquisa roda **no Claude de cada pessoa**: o sistema não chama nenhum modelo, não tem botão "Pesquisar" e não paga nada por isso. O Claude lê a viagem, pesquisa os hotéis da cotação que a operadora mandou e salva uma ficha por hotel na seção **Pesquisas de hotéis** da página da viagem. Ninguém preenche itens ou cotações a partir da pesquisa: a pessoa lê e lança o que quiser, como hoje.

**Como ligar.** No serviço do Railway, defina `CONECTOR_CLAUDE_LIGADO=1` e confira que `NEXT_PUBLIC_SITE_URL` começa com `https://`. Faça novo deploy. Em **Admin › Integrações**, o cartão "Conector do Claude" passa a "Ligado" e mostra o endereço para colar no Claude, no formato `<site>/api/mcp` (em produção, `https://eclak-sistema-production.up.railway.app/api/mcp`). Desligado, as rotas do MCP, do OAuth e dos metadados respondem 404 e a página de consentimento diz "Conector desligado".

**Como adicionar no Claude.** No plano Team, o dono da conta adiciona o conector personalizado nas configurações da organização, com esse endereço (o caminho exato do menu no claude.ai: conferir na homologação). Depois, cada pessoa liga o conector na própria conta e entra com o e-mail e a senha **do sistema**; a tela de consentimento é `/conector/autorizar`. O Claude in Chrome usa os mesmos conectores da conta (conferir na homologação).

**Quem pode conectar.** Diretor, Operacional e Consultor. O consultor só vê e grava nas viagens em que é o consultor dono (mais restrito que a tela, que deixa qualquer consultor ler qualquer viagem). Os dois perfis financeiros e "Somente roteiros" não conectam.

**Ferramentas (só três).** `buscar_viagens` e `ler_viagem` (só leitura) e `salvar_pesquisa_hoteis`. Salvar só vale com a viagem em edição ou devolvida; a leitura vale em qualquer status. Cada pesquisa nova entra no histórico, sem apagar a anterior. Apagar uma pesquisa: quem a salvou e o Diretor. Toda gravação e toda concessão ou recusa de acesso ficam na auditoria.

**O que o Claude recebe:** código ECL, destino, cidades, datas, situação, número de adultos, idade de cada criança (menos de 18 anos na data de início), quantos passageiros estão sem nascimento no cadastro, as preferências de quarto e de alimentação do cliente, os itens (tipo, serviço, cidade, check-in, check-out, diárias), as cotações de cada item (fornecedor, moeda, valor, se é a escolhida) e as pesquisas já salvas (de cada uma, só a data, a operadora e os nomes dos hotéis; as 20 mais novas).

**O que o Claude nunca recebe como campo:** nome, e-mail, documento, telefone ou data de nascimento de cliente e de passageiro, preço de venda e margem, comissão, pagamentos, preferência de assento e observações do cliente. **Texto livre** (descrições de itens e cotações) passa por `protegerTexto` e, no conector, também pela troca por `[NOME]` e `[EMAIL]`: cada palavra do nome do grupo do cliente, de toda pessoa do cadastro dele (inclusive as removidas) e de quem viaja numa viagem dele vindo de outro cadastro vira `[NOME]`, sozinha ou em qualquer combinação: nome inteiro, só o primeiro nome, só o sobrenome, cada parte de um nome com hífen ou apóstrofo ("Ana-Maria", "D'Ávila"), com ou sem acento, em maiúsculas, com caractere invisível no meio ou no plural ("os Souzas"). Ficam de fora só as partículas ("de", "da", "dos") e a palavra genérica que abre o nome do grupo ("Família", "Casal", "Grupo"). O e-mail do cliente e qualquer e-mail escrito no texto viram `[EMAIL]`, e o telefone do cliente também é mascarado. **Não há exceção para nome de lugar:** uma palavra comum ou um lugar igual a um nome do cliente também vira `[NOME]` ("Santa Maria" vira "Santa [NOME]" para uma cliente Maria; "Lima" some para um cliente Lima). É o lado seguro, e o Claude ainda tem a cotação e o resto da viagem. O que a máscara não alcança: nome de quem não está no cadastro (um guia, um motorista) e nome colado em outra palavra sem separador ("MariaSilva").

**Limites de gravação.** Até 20 fichas por pesquisa; até 10 links por ficha (só `https:`, até 500 caracteres); nome até 200 caracteres, resumo até 4.000, pontos de atenção até 1.000; até 30 pesquisas por viagem por dia (as apagadas contam). Uma pesquisa maior é recusada com a mensagem do limite, e o Claude a divide. Links abrem em aba nova, sem `javascript:` nem HTML.

**Duração do acesso.** O token de acesso vale 1 hora. A renovação é automática: cada uso do token de renovação devolve um par novo (acesso e renovação). O token de renovação vale até o fim da conexão, nunca além dos 30 dias a contar do login (sem prorrogação), e o de acesso também não passa desse limite; depois a pessoa entra de novo. Reusar um token de renovação já trocado revoga a conexão inteira.

**Revogar.** Em Admin › Integrações, o cartão lista as conexões ativas (pessoa, desde quando, último uso, até quando vale; quem foi desativado aparece com "pessoa desativada", porque a conexão volta a valer se a pessoa for reativada) e o Diretor clica em **Revogar**. Isso funciona mesmo com o conector desligado. Desativar a pessoa no sistema corta o acesso na hora, mesmo com token válido. Desligar o conector no Claude **não** invalida o token no sistema: revogue aqui.

**Desligar de vez (voltar atrás).** Tire `CONECTOR_CLAUDE_LIGADO` (ou deixe vazio) e faça novo deploy: as rotas passam a responder 404 e nenhum token vale enquanto estiver desligado. As pesquisas já salvas continuam na viagem. Se religar, os tokens ainda não vencidos voltam a valer; para impedir, revogue as conexões antes.

### Agente do chat com o Drive

Quando o Google Drive está configurado junto com a IA, o chat passa a ler a pasta raiz do Drive (listar, buscar e ler texto de Google Docs/Planilhas/Apresentações, PDF com texto via `unpdf`, TXT, CSV e Markdown até 5 MB), sempre mascarando dados pessoais conhecidos e por padrão antes de enviar ao modelo.

O agente também propõe ações nas viagens do sistema: enviar arquivo anexado no chat (PDF, PNG ou JPEG até 5 MB), criar subpasta, renomear e mover arquivo ou subpasta dentro da mesma viagem. **Nada é executado sem a pessoa clicar em "Confirmar e executar" na tela**; toda execução reconfere o alcance no servidor e fica auditada (sem gravar nomes novos nem conteúdo de arquivos). Apagar e arquivar ficam de fora.

Permissão exigida:
- **Google Drive:** conta de serviço como **Editor** (ou Gerente de conteúdo) do drive compartilhado da pasta raiz `GOOGLE_DRIVE_PASTA_RAIZ_ID`.

### O que nunca sai do sistema

- **Drive:** nos envios automáticos, só o código, o sobrenome do titular, o destino e as datas (no nome da pasta). No agente do chat, todo texto livre que vira nome no Drive passa por `protegerTexto`; custo, preço do pacote, margem e comissão nunca devem ir para nomes no Drive (regra no prompt + revisão humana no cartão de confirmação).
- **IA:** antes de cada envio, CPF e CNPJ (com ou sem máscara, com ponto, hífen, barra ou espaço), passaporte (`FZ123456`, `FZ 123456`, `FZ-123456`), RG com máscara, telefone com DDD (`(66) 99999-1234`, `+55 66 99999-1234`, `6634211234`), as datas de nascimento conhecidas (em `d/m/aaaa`, `dd-mm-aaaa`, `dd.mm.aaaa` ou ISO) e os documentos conhecidos de todas as pessoas ativas (com ou sem separadores) viram marcadores (`[CPF]`, `[TELEFONE]`, `[PASSAPORTE]`, `[NASCIMENTO]`, `[DOCUMENTO]`…). Datas de viagem, horários, valores e códigos ECL ficam. Qualquer sequência de 11 dígitos sem separador é tratada como CPF, o que pode mascarar um celular escrito sem máscara (vira `[CPF]`, o lado seguro). Para dados do próprio sistema, o chat continua só leitura (custo, margem e pagamentos a fornecedores só aparecem para quem já os vê). A conversa não é guardada no banco e some ao recarregar. O "Reescrever com IA" mostra a sugestão ao lado, e nada é gravado sem o clique.
- **Custo da IA:** é pago pela ECLAK ao OpenRouter (conta da `OPENROUTER_API_KEY`). Cada uso fica em `ia_usos`: quem, quando, recurso, modelo e tokens de entrada e saída, sem o texto da conversa.
- **Conector do Claude:** o Claude da pessoa recebe a viagem sem os campos de nome, e-mail, documento, telefone ou nascimento de cliente e sem preço de venda nem margem; no texto livre, cada palavra dos nomes do cadastro (mesmo sozinha) e os e-mails viram `[NOME]` e `[EMAIL]`; nome de quem não está no cadastro pode passar (detalhe em [Conector do Claude](#conector-do-claude-pesquisa-de-hotéis)). O sistema nunca chama o Claude nem outro modelo por conta própria. Tokens do conector ficam no banco só como hash.
- **Segredos:** ficam só nas variáveis de ambiente. Não vão para o código, o banco, os logs, a auditoria nem a tela. Um erro de serviço externo é registrado só com a integração, a classe do erro e o status HTTP, nunca com o corpo da resposta.

### Testado só contra serviços falsos

Tudo foi testado contra `fetch` falso e provedores de IA falsos: formato exato das chamadas, erros 401, 403, 429 e 500, timeout, repetição, idempotência e confirmação de ações. Para a verificação visual local (`scripts/falso-integracoes.mjs`, que também faz o papel do OpenRouter falso; uma mensagem com "minhas tarefas" dispara a volta de ferramenta), existem três variáveis opcionais de teste (`DRIVE_API_URL`, `GOOGLE_TOKEN_URL` e `OPENROUTER_API_URL`, esta com o endereço completo de chat completions), **aceitas apenas quando apontam para loopback HTTP (`127.0.0.1`, `localhost` ou `[::1]`)**; qualquer outro valor é ignorado e prevalece o endereço oficial. **Nenhuma chamada real foi feita ao Google ou ao OpenRouter, e nenhuma conta, chave ou token foi criado.** A Infotera foi testada da mesma forma: `INFOTERA_NEWAGE_URL` aceita loopback HTTP para o servidor falso local, e nenhuma chamada real foi feita à Infotravel. "Só preencher as variáveis e ligar" fica provado apenas quando o primeiro **Testar conexão** real de cada integração der certo em Admin › Integrações, seguido de uma venda de teste e um arquivo de teste na pasta dela no Drive.

O Conector do Claude também foi testado só contra o nosso próprio servidor e chamadas simuladas (OAuth, MCP e telas): **nenhuma chamada real foi feita pelo claude.ai nem pelo Claude in Chrome**. "Funciona no Claude" só fica provado no portão de homologação (adicionar o conector no Claude, entrar, ler uma viagem de teste, pesquisar com uma cotação anexada e salvar, no claude.ai e no painel do Chrome), listado no HANDOFF.

Em desenvolvimento local: se o seu terminal exporta uma `OPENROUTER_API_KEY` de verdade, suba o servidor com `OPENROUTER_API_KEY= npm run dev`. Senão, cada clique no chat ou no "Reescrever" é uma chamada cobrada. Os testes já forçam a variável vazia.

## Deploy (produção)

Um único ambiente: um projeto Supabase e um serviço no Railway. Dados fictícios nunca vão para produção.

### 1. Supabase (produção)

1. Crie o projeto no Supabase (região mais próxima do Brasil) e guarde a senha do banco.
2. Authentication > Sign In / Providers > Email: desligue **Allow new users to sign up** (sem auto-cadastro; só o Diretor cria usuários).
3. Authentication > URL Configuration: **Site URL** = domínio do Railway (por exemplo `https://eclak-sistema-production.up.railway.app`); em Redirect URLs, inclua `https://<domínio>/auth/confirmar`.
4. (Opcional) Authentication > Email Templates: os modelos do repositório levam o link para `/auth/confirmar`. O sistema não envia e-mail (o Diretor copia o link na tela), então só servem se alguém pedir e-mail direto ao Supabase:
   - **Invite user**: assunto `Convite para o sistema da ECLAK`, corpo = conteúdo de `supabase/templates/invite.html`;
   - **Reset password**: assunto `Crie uma nova senha no sistema da ECLAK`, corpo = conteúdo de `supabase/templates/recovery.html`.
5. Authentication > Email > validade do link (OTP expiry): 86400 (24 h). Não é preciso configurar SMTP: o link de convite e o de nova senha aparecem na tela do Diretor.
6. Database > Backups: confirme que os backups diários estão ativos.
7. Em Connect (ou Project Settings > Database) > Connection string, copie:
   - **Transaction pooler** (porta 6543) para `DATABASE_URL`, acrescentando `?sslmode=require`;
   - **Session pooler** (porta 5432, mesmo host do pooler) para `DATABASE_URL_MIGRACAO`, acrescentando `?sslmode=require`.

   Não use a **Direct connection** (`db.<projeto>.supabase.co`): ela é só IPv6, e muitas redes (inclusive a sua máquina, em geral) só saem por IPv4; o Session pooler é IPv4 e aceita DDL (migrações). Não acrescente `?pgbouncer=true`: esse parâmetro é só do Prisma e o driver usado aqui (postgres.js) o envia ao banco, que recusa a conexão (`unrecognized configuration parameter "pgbouncer"`).
8. Em Project Settings > API, copie a URL do projeto, a chave `anon` e a chave `service_role`.

### 2. Railway

1. Novo serviço a partir do repositório (raiz do repositório). O `railway.json` define: builder Railpack, build `npm run build` (a instalação `npm ci` é feita antes pelo próprio Railpack), pré-deploy `npm run db:migrate`, start `node .next/standalone/server.js` e healthcheck em `/login`. O script `postbuild` copia `public/` e `.next/static` para dentro de `.next/standalone`.
2. Variáveis do serviço:
   - `DATABASE_URL`: Transaction pooler (porta 6543), com `?sslmode=require`
   - `DATABASE_URL_MIGRACAO`: Session pooler (porta 5432), com `?sslmode=require`, usada pelo pré-deploy
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `NEXT_PUBLIC_SITE_URL`: o domínio público do serviço, sem barra no fim (por exemplo `https://eclak-sistema-production.up.railway.app`)
   - `TZ=America/Cuiaba`
   - `HOSTNAME=0.0.0.0`
   - `RAILPACK_NODE_VERSION=22` (recomendado: fixa o Node; o `package.json` exige `>=20.9`, mínimo do Next 16)

   As variáveis das integrações (cron, Drive, IA) são opcionais e estão em [Integrações](#integrações).

   `NEXT_PUBLIC_*` são embutidas no build; ao mudá-las, faça novo deploy. O Railway define `PORT` sozinho. As variáveis precisam existir já no build (o build carrega os módulos do servidor).
3. O pré-deploy roda `drizzle-kit` (dependência de desenvolvimento). No log do primeiro deploy, confirme que as devDependencies foram instaladas e mantidas na imagem (o `npm run db:migrate` precisa achar `drizzle-kit`). Se não estiverem, defina `NPM_CONFIG_PRODUCTION=false` no serviço.
4. Gere o domínio público do serviço e volte aos passos 1.3 (Site URL e Redirect URLs) e 2.2 (`NEXT_PUBLIC_SITE_URL`, que exige novo deploy).

### 2.1 Anexos (Storage) e limite de upload

- A migração `0028` cria o bucket privado `anexos` (insert em `storage.buckets`). No primeiro deploy, confirme no painel do Supabase (Storage) que o bucket existe; se não existir, crie-o como **privado**.
- O upload passa pela Server Action com `serverActions.bodySizeLimit` e `experimental.proxyClientMaxBodySize` em `"11mb"` (`next.config.ts`), para caber o arquivo de 10 MB. Se houver proxy na frente do serviço, ele também precisa aceitar corpos de 11 MB.
- A categoria de sistema "Cartão corporativo" é marcada pela migração `0032` casando por nome (Administrativo › Cartão corporativo); confirme após migrar.

### 3. Primeiro Diretor

Depois do primeiro deploy (migrações aplicadas), uma única vez, na sua máquina. Passe as variáveis de produção na própria linha de comando, sem editar o `.env.local` (o script lê `.env.local` só para o que não vier do ambiente; o que está na linha de comando prevalece):

```bash
DATABASE_URL="<Session pooler, porta 5432, ?sslmode=require>" \
NEXT_PUBLIC_SUPABASE_URL="https://<projeto>.supabase.co" \
SUPABASE_SERVICE_ROLE_KEY="<service_role>" \
NEXT_PUBLIC_SITE_URL="https://<domínio do Railway>" \
npx tsx scripts/criar-diretor.ts "<nome>" <email>
```

Use o Session pooler também aqui: a Direct connection é só IPv6. O script não envia e-mail: ele mostra o link de convite no terminal, uma vez. Envie o link à pessoa, que o abre, define a senha em `/definir-senha` e entra. Novos usuários são criados pelo Diretor em Usuários e acessos.

Se o link se perder ou expirar, ou se o único Diretor esquecer a senha, gere um link de nova senha pelo terminal, com as mesmas variáveis: `npx tsx scripts/link-nova-senha.ts <email>` (só para usuário ativo; mostra o link uma vez e não grava nada).

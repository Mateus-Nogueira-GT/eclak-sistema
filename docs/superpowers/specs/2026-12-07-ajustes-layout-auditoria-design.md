# Ajustes de layout da auditoria de UX (segundo grupo)

Data: 07/12/2026. Origem: auditoria `/impeccable audit` em produção (07/12/2026). O primeiro grupo (contraste do cinza e do chat, abas sem barra de rolagem, sem submenu em Avisos, abas com `aria-selected`) já está em `main` (commit `71ac346`).

## 1. Problema

Num notebook comum (janela de ~1050 px de largura útil), quatro telas pioram a leitura:

1. **Submenu do Financeiro cortado.** São 12 itens numa linha; o último aparece pela metade ("Cartõe…") e a faixa ganha barra de rolagem lateral.
2. **Tabela de Viagens cortada.** Para os perfis que veem a camada estratégica são 10 colunas; "Margem líquida" e "Margem planejada × real" ficam fora da tela e a tabela rola de lado. Nos filtros, "Até" cai sozinho na segunda linha, separado de "De".
3. **Botão "Chat com IA" cobre conteúdo.** O botão flutuante (≈150 × 56 px, canto inferior direito) fica por cima de valores (Visão geral, "Resultado de caixa"), de Propostas e do fim das tabelas enquanto se rola a página.
4. **Filtros de Lançamentos ocupam 3 linhas** (11 controles) antes da tabela.

## 2. Objetivos

- Em 1054 × 719 e em 1280 × 800, nenhuma das quatro telas tem rolagem lateral **da página nem do submenu** e nenhum texto cortado, com o perfil Diretor e os dados do seed local.
- No celular (390 × 844) nada piora: tabelas continuam rolando dentro do próprio quadro (regra atual de `globals.css`), sem rolagem lateral da página.
- Nada muda em permissões, consultas, parâmetros de URL ou no que cada perfil vê. Só apresentação.

## 3. Fora do escopo

- Outros submenus (Comercial, Operação, Gestão, Administração já cabem).
- Outras tabelas largas (Faturas, Notas fiscais, lista de tarefas).
- Trocar o chat flutuante por outro ponto de entrada.
- Contraste do terracota em textos pequenos (achado separado da auditoria).

## 4. Decisões

### 4.1 Submenu do Financeiro: 6 itens à vista e "Mais"

- À vista, nesta ordem: **Lançamentos, Fluxo de caixa, Faturas, Notas fiscais, Conciliação, Relatórios**.
- No botão **"Mais"**, nesta ordem: **Negociações, Reembolsos, Estoque, Cartões corporativos, Contas bancárias, Categorias**.
- O item ganha um campo opcional `secundario: true` no menu do `shell.tsx`; só o Financeiro usa. As outras áreas não mudam.
- "Mais" só aparece se, depois do filtro por perfil, sobrarem **2 ou mais** itens secundários; com 1, ele aparece na linha como os outros.
- Se a página atual é um item secundário, "Mais" fica marcado como ativo (mesmo sublinhado verde e negrito dos itens ativos) e, dentro do menu, o item atual fica marcado com `aria-current="page"`.
- Comportamento do "Mais": botão com `aria-haspopup="menu"` e `aria-expanded`. O menu abre embaixo do botão, alinhado à direita, com fundo branco, borda `linha` e a mesma sombra dos menus do sistema. Os itens são links. O menu fecha com Esc (o foco volta ao botão), com clique fora e ao navegar.
- No celular, a faixa continua rolando de lado como hoje, mas com 7 entradas em vez de 12.
- **A conferir com a Valeska:** quais 6 ficam à vista. A troca é numa lista só.

### 4.2 Tabela de Viagens: 8 colunas

- **Destino** sai da coluna própria e vira uma segunda linha na célula **Cliente** (13 px, `text-cinza`), abaixo do nome e do selo de pré-cadastro.
- **"Margem líquida"** e **"Margem planejada × real"** viram uma coluna só, **"Margem"**:
  - viagem vendida: `planejada → real`, com o destaque atual (`bg-ouro/30`) quando a real está abaixo da referência;
  - viagem não vendida com margem calculada: a margem líquida;
  - erro ou sem cálculo: "-". Erro de cálculo continua aparecendo como hoje na coluna Preço.
- **"Versão aprovada"** passa a se chamar **"Versão"** (o conteúdo, "Versão N", não muda).
- Ordem final: Código, Cliente, Período, Consultor, Status, Versão, Preço, Margem. Consultor e operacional continuam sem Preço e Margem.
- Filtros: "De" e "Até" ficam num único grupo que não se separa ao quebrar a linha, com o rótulo "Período".

### 4.3 Botão do chat: recolhe ao rolar

- No desktop (md em diante), o botão mostra "Chat com IA" quando a página está no topo. Ao rolar mais de **120 px**, ele recolhe para só o ícone (círculo de 56 px). Volta ao formato com texto quando a rolagem fica abaixo de 120 px e enquanto estiver com o mouse em cima ou com foco do teclado.
- O `aria-label` ("Abrir o chat com IA") não muda.
- A largura muda com transição de 150 ms; com `prefers-reduced-motion: reduce`, sem transição.
- O `main` passa de `pb-20` para `pb-28` (112 px), para o fim de qualquer página rolar para além do botão.
- No celular continua como hoje (só o ícone).

### 4.4 Filtros de Lançamentos: uma linha e "Mais filtros"

- **Linha principal:** Busca (ocupa o espaço que sobrar), Situação, Período, De, Até, botão **"Mais filtros"** e, quando houver filtro ativo, "Limpar filtros".
- **"Mais filtros"** abre, logo abaixo, um painel com: Base da data (por vencimento, competência ou baixa), Categoria, Filial (MT e RS), Conta bancária e Origem.
- O botão mostra quantos filtros do painel estão ativos: "Mais filtros (2)". Contam como ativos:
  - Base diferente de "vencimento";
  - categoria ou grupo escolhido;
  - filial escolhida;
  - conta bancária escolhida;
  - origem escolhida.
- O painel começa **aberto** quando a contagem é maior que zero e **fechado** quando é zero. O botão tem `aria-expanded` e `aria-controls`.
- "Limpar filtros" continua limpando exatamente o que limpa hoje (a Base não entra, como hoje).
- O comportamento de cada controle e os parâmetros de URL não mudam.

## 5. Critérios de aceite

- **1054 × 719 e 1280 × 800, perfil Diretor, seed local**, nas telas `/financeiro/lancamentos`, `/financeiro/estoque` (item do "Mais"), `/viagens` e `/visao-geral`:
  - `document.documentElement.scrollWidth <= window.innerWidth`;
  - a faixa do submenu sem rolagem (`scrollWidth <= clientWidth`);
  - em `/viagens`, cada `table` sem rolagem dentro do quadro;
  - em `/financeiro/lancamentos`, os controles da linha principal numa linha só (todos com o mesmo `offsetTop`).
- **390 × 844:** sem rolagem lateral da página nessas telas, e o submenu rola dentro da própria faixa.
- **"Mais":**
  - abre com clique e com Enter;
  - fecha com Esc, devolvendo o foco ao botão;
  - em `/financeiro/estoque`, aparece marcado como ativo.
- **Chat:**
  - em `/visao-geral`, rolando 400 px, a largura do botão é 56 px;
  - no topo, mostra o texto.
- Lint, typecheck, testes de domínio e build passam.

## 6. Riscos

- **O "Mais" esconde telas** que alguém usa todo dia. Mitigação: a lista de itens à vista fica num lugar só e será conferida com a Valeska.
- **Destino na mesma célula do cliente** deixa a linha mais alta. Isso é aceito em troca de não haver rolagem lateral.

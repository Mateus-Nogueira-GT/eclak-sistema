# Ajustes de layout da auditoria (segundo grupo) — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tirar a rolagem lateral e os cortes do submenu do Financeiro, da tabela de Viagens e dos filtros de Lançamentos em notebooks de ~1050 px, e fazer o botão do chat recolher ao rolar.

**Architecture:** Só apresentação. As regras que dá para testar sem navegador viram funções puras em `src/domain/` (dividir o menu, escolher a margem da linha, contar filtros avançados, recolher o chat), com testes de domínio. As telas só consomem essas funções. Cada task termina com uma conferência no navegador local, nos tamanhos do spec.

**Tech Stack:** Next.js (App Router; ler `node_modules/next/dist/docs/` antes de mexer em API do Next), React, Tailwind v4, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-ajustes-layout-auditoria-design.md`

## Global Constraints

- Texto da interface em pt-BR, com os rótulos exatos do spec: "Mais", "Mais filtros", "Mais filtros (N)", "Margem", "Versão", "Período", "Chat com IA".
- Sem cor nova em hexadecimal. Usar os tokens de `src/app/globals.css` (`verde`, `cinza`, `linha`, `fundo`, `texto`, `ouro`, `terracota-forte`).
- Nada muda em permissões (`src/domain/perfis.ts`), consultas (`src/server/`), parâmetros de URL ou no que cada perfil vê.
- ESLint proíbe efeito do React com corpo de expressão: `useEffect(() => { ... })`, sempre com chaves.
- Testes de domínio: `npm test -- --exclude '.claude/**'` (há uma cópia antiga do projeto em `.claude/worktrees/` que o filtro `tests/domain` também pega). Nunca `npx vitest run` solto.
- Testes de integração, se precisar: só pela trava, com `until mkdir /tmp/eclak-db.lock …; npx supabase db reset && npm run db:migrate && npm run test:integracao; rmdir /tmp/eclak-db.lock`.
- Conferência visual em `http://localhost:3004`:
  - servidor rodando com `OPENROUTER_API_KEY=` vazio;
  - login com o usuário do seed (`diretor@eclak.local` e a senha do seed), nunca em produção.
- Commit, push e deploy só com o "sim" do Mateus. Commits terminam com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Perfil que vê poucos itens do Financeiro.** Se sobrar só 1 item secundário depois do filtro por perfil, ele aparece na linha e "Mais" não aparece. Teste em `menu.test.ts`.
2. **Viagem vendida sem margem real calculada.** A célula mostra `planejada → -`, sem destaque. Teste em `viagens.test.ts`.
3. **Base "competência" ou "baixa".** Conta como filtro avançado ativo, e o painel abre sozinho ao carregar a página com `base=baixa` na URL. Teste em `financeiro-entrada.test.ts`.
4. **Rolagem exatamente em 120 px.** No limite, o botão continua com texto e só recolhe acima disso. Teste em `chat-botao.test.ts`.
5. **Esc dentro do menu "Mais".** O menu fecha e o foco volta ao botão, sem fechar outros diálogos abertos. Conferência manual na Task 1, passo 5.

---

### Task 1: Submenu do Financeiro com "Mais"

**Files:**
- Create: `src/domain/menu.ts`
- Create: `src/components/menu-mais.tsx`
- Modify: `src/components/shell.tsx:13-64` (tipo `Item` e itens do Financeiro) e `:130-141` (render da faixa)
- Test: `tests/domain/menu.test.ts`

**Interfaces:**
- Produces:
  - `type ItemMenu = { href: string; label: string; secundario?: boolean }`
  - `dividirMenu(itens: ItemMenu[], ativo: (href: string) => boolean): { linha: ItemMenu[]; mais: ItemMenu[]; maisAtivo: boolean }`
  - `<MenuMais itens={ItemMenu[]} ativo={boolean} atual={(href: string) => boolean} />`

- [ ] **Step 1: Escrever os testes que falham**

```ts
import { describe, expect, it } from "vitest";
import { dividirMenu, type ItemMenu } from "@/domain/menu";

const it_ = (href: string, secundario = false): ItemMenu => ({ href, label: href, secundario });
const nenhum = () => false;

describe("dividirMenu", () => {
  it("secundários vão para o Mais quando são 2 ou mais", () => {
    const r = dividirMenu([it_("/a"), it_("/b", true), it_("/c", true)], nenhum);
    expect(r.linha.map((i) => i.href)).toEqual(["/a"]);
    expect(r.mais.map((i) => i.href)).toEqual(["/b", "/c"]);
    expect(r.maisAtivo).toBe(false);
  });
  it("um secundário só fica na linha, sem Mais", () => {
    const r = dividirMenu([it_("/a"), it_("/b", true)], nenhum);
    expect(r.linha.map((i) => i.href)).toEqual(["/a", "/b"]);
    expect(r.mais).toEqual([]);
  });
  it("Mais fica ativo quando a página atual é secundária", () => {
    const r = dividirMenu([it_("/a"), it_("/b", true), it_("/c", true)], (h) => h === "/c");
    expect(r.maisAtivo).toBe(true);
  });
  it("sem secundários, tudo na linha", () => {
    const r = dividirMenu([it_("/a"), it_("/b")], nenhum);
    expect(r.linha).toHaveLength(2);
    expect(r.mais).toEqual([]);
    expect(r.maisAtivo).toBe(false);
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npm test -- --exclude '.claude/**' tests/domain/menu.test.ts`
Expected: FAIL, "Cannot find module '@/domain/menu'".

- [ ] **Step 3: Implementar `dividirMenu` em `src/domain/menu.ts`**

A função preserva a ordem de entrada nas duas listas.

- [ ] **Step 4: Rodar e ver passar**

Run: `npm test -- --exclude '.claude/**' tests/domain/menu.test.ts`
Expected: PASS (4 testes).

- [ ] **Step 5: Marcar os secundários, criar `MenuMais` e usar no `shell.tsx`**

- **Em `shell.tsx`:**
  - O tipo `Item` vira `ItemMenu` (importado de `@/domain/menu`).
  - No Financeiro, reordenar e marcar conforme o spec §4.1. À vista: Lançamentos, Fluxo de caixa, Faturas, Notas fiscais, Conciliação, Relatórios. Com `secundario: true`: Negociações, Reembolsos, Estoque, Cartões corporativos, Contas bancárias, Categorias.
  - A faixa renderiza `dividirMenu(atual.itens, (h) => ativo(path, h))`: os links de `linha` como hoje e, se `mais.length`, um `<MenuMais>` no fim.
- **`MenuMais`** (`"use client"`):
  - Botão "Mais" com `ChevronDown` de 14 px, `aria-haspopup="menu"` e `aria-expanded`.
  - Quando `ativo`, usa as mesmas classes do link ativo (`border-verde font-bold text-verde`); quando não, as do inativo.
  - O menu é `absolute right-0 top-full z-40 mt-1 min-w-[220px] rounded-[6px] border border-linha bg-white py-1 shadow-[0_8px_24px_rgba(51,49,50,0.16)]`, com os links em `block px-4 py-2 text-[14px] hover:bg-fundo`.
  - O item atual leva `aria-current="page"` e `font-bold text-verde`.
  - Fecha com Esc (foco volta ao botão), com `pointerdown` fora e quando `usePathname()` muda.
  - O wrapper é `relative`. Para o menu não ser cortado, a faixa do submenu passa de `overflow-x-auto overflow-y-hidden` para `overflow-x-auto` em telas menores que md e `md:overflow-visible` a partir de md.

- [ ] **Step 6: Conferir no navegador local**

Nos tamanhos 1054 × 719, 1280 × 800 e 390 × 844, em `/financeiro/lancamentos` e `/financeiro/estoque`:
- a faixa tem `scrollWidth <= clientWidth` em 1054 e em 1280;
- em `/financeiro/estoque`, "Mais" aparece sublinhado;
- "Mais" abre com clique e com Enter;
- Esc fecha o menu e o foco volta ao botão;
- clicar fora fecha o menu;
- clicar em "Reembolsos" navega e fecha o menu.

- [ ] **Step 7: Lint, tipos e commit**

Run: `npm run lint && npm run typecheck`
Expected: sem erros.

```bash
git add src/domain/menu.ts src/components/menu-mais.tsx src/components/shell.tsx tests/domain/menu.test.ts
git commit -m "feat(menu): Financeiro com 6 itens à vista e o resto em Mais"
```

---

### Task 2: Tabela de Viagens em 8 colunas e período junto

**Files:**
- Modify: `src/domain/viagens.ts` (nova função; recebe `margemAbaixo`, que sai de `src/app/(app)/viagens/page.tsx:15`)
- Modify: `src/app/(app)/viagens/page.tsx:84-140` (cabeçalho e células)
- Modify: `src/app/(app)/viagens/filtros.tsx:58-65` (De e Até)
- Test: `tests/domain/viagens.test.ts`

**Interfaces:**
- Produces:
  - `type MargemDaLinha = { tipo: "vazio" } | { tipo: "liquida"; pct: string } | { tipo: "vendida"; planejadaPct: string; realPct: string | null; abaixo: boolean }`
  - `margemDaLinha(o: { status: StatusOrcamento; estrategico?: { preco: bigint | null; margemPct: string | null } | { erro: string }; margemVendida?: { planejadaPct: string; realPct: string | null } }, referenciaPct: string | null): MargemDaLinha`. O tipo é estrutural, para o domínio não importar de `src/server`; `OrcamentoLista` já é compatível.
  - `margemAbaixo(a: string, b: string): boolean`, agora exportada de `@/domain/viagens`.

- [ ] **Step 1: Escrever os testes que falham** (acrescentar em `tests/domain/viagens.test.ts`)

```ts
describe("margemDaLinha", () => {
  it("vendida: planejada → real, abaixo da referência", () => {
    expect(margemDaLinha({ status: "vendida", margemVendida: { planejadaPct: "21.0", realPct: "8.1" } }, "19"))
      .toEqual({ tipo: "vendida", planejadaPct: "21.0", realPct: "8.1", abaixo: true });
  });
  it("vendida sem margem real: real nula e sem destaque", () => {
    expect(margemDaLinha({ status: "vendida", margemVendida: { planejadaPct: "21.0", realPct: null } }, "19"))
      .toEqual({ tipo: "vendida", planejadaPct: "21.0", realPct: null, abaixo: false });
  });
  it("vendida sem margemVendida: vazio", () => {
    expect(margemDaLinha({ status: "vendida" }, "19")).toEqual({ tipo: "vazio" });
  });
  it("em edição com margem calculada: líquida", () => {
    expect(margemDaLinha({ status: "em_edicao", estrategico: { preco: 100n, margemPct: "17.2" } }, "19"))
      .toEqual({ tipo: "liquida", pct: "17.2" });
  });
  it("erro, sem camada ou margem nula: vazio", () => {
    expect(margemDaLinha({ status: "em_edicao", estrategico: { erro: "x" } }, null)).toEqual({ tipo: "vazio" });
    expect(margemDaLinha({ status: "em_edicao" }, null)).toEqual({ tipo: "vazio" });
    expect(margemDaLinha({ status: "em_edicao", estrategico: { preco: null, margemPct: null } }, null)).toEqual({ tipo: "vazio" });
  });
  it("sem referência: nunca abaixo", () => {
    expect(margemDaLinha({ status: "vendida", margemVendida: { planejadaPct: "21.0", realPct: "8.1" } }, null))
      .toMatchObject({ abaixo: false });
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npm test -- --exclude '.claude/**' tests/domain/viagens.test.ts`
Expected: FAIL, "margemDaLinha is not exported".

- [ ] **Step 3: Implementar em `src/domain/viagens.ts`**

Mover `margemAbaixo` (mesmo corpo) e implementar `margemDaLinha` seguindo os testes e o spec §4.2.

- [ ] **Step 4: Rodar e ver passar**

Run: `npm test -- --exclude '.claude/**' tests/domain/viagens.test.ts`
Expected: PASS.

- [ ] **Step 5: Ajustar a tabela e os filtros**

- **Cabeçalho**, nesta ordem: Código, Cliente, Período, Consultor, Status, Versão e, para quem vê a camada estratégica, Preço e "Margem" (alinhados à direita).
- **Célula Cliente:** o link e o selo como hoje; embaixo, `<span className="block text-[13px] text-cinza">{o.destino}</span>`.
- **Célula Margem:** renderiza o `MargemDaLinha` com o mesmo markup de hoje.
  - `vendida`: seta `ArrowRight` com `aria-label="para"` e o destaque `rounded-[3px] bg-ouro/30 px-1.5 font-semibold` quando `abaixo`.
  - `liquida`: `pct1(pct)`.
  - `vazio`: `<span className="text-cinza">-</span>`.
- **Filtros (`filtros.tsx`):**
  - envolver De e Até num `<fieldset className="flex items-center gap-2">`, com `<legend className="sr-only">Período</legend>`;
  - deixar um rótulo visível "Período" antes dos dois campos, com os rótulos visíveis "De" e "Até" mantidos;
  - manter os `aria-label` dos campos.

- [ ] **Step 6: Conferir no navegador local**

Em 1054 × 719 e em 1280 × 800, em `/viagens` como Diretor:
- cada `table` tem `scrollWidth <= clientWidth`;
- "De" e "Até" estão na mesma linha;
- a viagem vendida do seed mostra `planejada → real`.

Em 390 × 844:
- a página não tem rolagem lateral;
- a tabela rola dentro do quadro.

- [ ] **Step 7: Lint, tipos e commit**

Run: `npm run lint && npm run typecheck`
Expected: sem erros.

```bash
git add src/domain/viagens.ts "src/app/(app)/viagens/page.tsx" "src/app/(app)/viagens/filtros.tsx" tests/domain/viagens.test.ts
git commit -m "feat(viagens): tabela em 8 colunas (destino com o cliente, margem numa coluna) e período junto"
```

---

### Task 3: Botão do chat recolhe ao rolar

**Files:**
- Create: `src/domain/chat-botao.ts`
- Modify: `src/components/shell.tsx:151` (`pb-20` vira `pb-28`) e `:153-164` (botão)
- Test: `tests/domain/chat-botao.test.ts`

**Interfaces:**
- Produces:
  - `LIMITE_RECOLHER_CHAT = 120`
  - `chatRecolhido(scrollY: number, emFoco: boolean): boolean`, que devolve true quando `scrollY > 120` e não está em foco ou com o mouse em cima.

- [ ] **Step 1: Escrever os testes que falham**

```ts
import { describe, expect, it } from "vitest";
import { chatRecolhido, LIMITE_RECOLHER_CHAT } from "@/domain/chat-botao";

describe("chatRecolhido", () => {
  it("limite é 120 px", () => expect(LIMITE_RECOLHER_CHAT).toBe(120));
  it("no topo e no limite, com texto", () => {
    expect(chatRecolhido(0, false)).toBe(false);
    expect(chatRecolhido(120, false)).toBe(false);
  });
  it("acima do limite, recolhido", () => expect(chatRecolhido(121, false)).toBe(true));
  it("com foco ou mouse em cima, nunca recolhido", () => expect(chatRecolhido(800, true)).toBe(false));
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npm test -- --exclude '.claude/**' tests/domain/chat-botao.test.ts`
Expected: FAIL, "Cannot find module '@/domain/chat-botao'".

- [ ] **Step 3: Implementar `src/domain/chat-botao.ts`**

- [ ] **Step 4: Rodar e ver passar**

Run: `npm test -- --exclude '.claude/**' tests/domain/chat-botao.test.ts`
Expected: PASS.

- [ ] **Step 5: Usar no `shell.tsx`**

- **Estado:**
  - `scrollY` vem de um `useEffect` com chaves que escuta `scroll` (`{ passive: true }`) e remove o listener na limpeza;
  - `emFoco` vem de `onMouseEnter`, `onMouseLeave`, `onFocus` e `onBlur`.
- **Recolhido** (de md em diante): `md:w-14 md:justify-center md:p-0`, com o texto `md:sr-only`.
- **Aberto:** as classes de hoje.
- **Transição:** `transition-[width,padding] duration-150 motion-reduce:transition-none`.
- **`main`:** `pb-20` vira `pb-28`.
- **Sem mudança:** `aria-label` e o comportamento no celular.

- [ ] **Step 6: Conferir no navegador local**

Em 1280 × 800, em `/visao-geral`:
- no topo, o botão mostra "Chat com IA";
- rolando 400 px, o botão tem 56 px de largura;
- com o mouse em cima, volta a mostrar o texto;
- com Tab até o botão, também mostra o texto;
- rolando até o fim de `/financeiro/lancamentos`, o último conteúdo fica acima do botão.

- [ ] **Step 7: Lint, tipos e commit**

Run: `npm run lint && npm run typecheck`
Expected: sem erros.

```bash
git add src/domain/chat-botao.ts src/components/shell.tsx tests/domain/chat-botao.test.ts
git commit -m "feat(chat): botão recolhe para o ícone ao rolar; mais espaço no fim das páginas"
```

---

### Task 4: Filtros de Lançamentos em uma linha e "Mais filtros"

**Files:**
- Modify: `src/domain/financeiro-entrada.ts` (nova função, perto de `FiltroLancamentos`, linha 251)
- Modify: `src/app/(app)/financeiro/lancamentos/lista.tsx:220-306`
- Test: `tests/domain/financeiro-entrada.test.ts`

**Interfaces:**
- Consumes: `FiltroLancamentos` (`src/domain/financeiro-entrada.ts:251`).
- Produces: `filtrosAvancadosAtivos(f: Pick<FiltroLancamentos, "base" | "categoriaId" | "grupo" | "centro" | "contaBancariaId" | "origem">): number`.

- [ ] **Step 1: Escrever os testes que falham** (acrescentar em `tests/domain/financeiro-entrada.test.ts`)

```ts
describe("filtrosAvancadosAtivos", () => {
  const base = { base: "vencimento" as const };
  it("nada escolhido: 0", () => expect(filtrosAvancadosAtivos(base)).toBe(0));
  it("base competência ou baixa conta 1", () => {
    expect(filtrosAvancadosAtivos({ base: "competencia" })).toBe(1);
    expect(filtrosAvancadosAtivos({ base: "baixa" })).toBe(1);
  });
  it("categoria e grupo contam como um só", () => {
    expect(filtrosAvancadosAtivos({ ...base, categoriaId: "00000000-0000-4000-8000-000000000001" })).toBe(1);
    expect(filtrosAvancadosAtivos({ ...base, grupo: "Fornecedores" })).toBe(1);
  });
  it("filial, conta e origem somam", () => {
    expect(filtrosAvancadosAtivos({ ...base, centro: "MT", contaBancariaId: "00000000-0000-4000-8000-000000000002", origem: "manual" })).toBe(3);
  });
  it("tudo junto: 5", () => {
    expect(filtrosAvancadosAtivos({ base: "baixa", grupo: "X", centro: "RS", contaBancariaId: "00000000-0000-4000-8000-000000000002", origem: "viagem" })).toBe(5);
  });
});
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npm test -- --exclude '.claude/**' tests/domain/financeiro-entrada.test.ts`
Expected: FAIL, "filtrosAvancadosAtivos is not exported".

- [ ] **Step 3: Implementar `filtrosAvancadosAtivos` em `src/domain/financeiro-entrada.ts`**

- [ ] **Step 4: Rodar e ver passar**

Run: `npm test -- --exclude '.claude/**' tests/domain/financeiro-entrada.test.ts`
Expected: PASS.

- [ ] **Step 5: Reorganizar os filtros em `lista.tsx`**

- **Linha principal** (o `<form>` de hoje, que mantém o submit da busca), nesta ordem:
  - busca (`flex-1 min-w-[200px]`);
  - Situação;
  - Período;
  - De e Até (`!w-[150px]` como hoje);
  - botão secundário "Mais filtros", com " (N)" quando N > 0, `aria-expanded` e `aria-controls="filtros-avancados"`;
  - "Limpar filtros", com a mesma condição e o mesmo link de hoje.
- **Painel `id="filtros-avancados"`**, renderizado só quando aberto, com `flex flex-wrap items-end gap-3 px-5 pt-3`. Contém: Base, Categoria, Filial, Conta bancária e Origem. Os controles e `onChange` são os de hoje.
- **Estado de abertura:**
  - `const [avancados, setAvancados] = useState(filtrosAvancadosAtivos(f) > 0)`;
  - um `useEffect` com chaves abre o painel quando a contagem passa a ser maior que zero (por exemplo, ao chegar por um link com `base=baixa`).
- **Rótulo da opção vazia de Filial:** continua "MT e RS".

- [ ] **Step 6: Conferir no navegador local**

Em 1054 × 719 e em 1280 × 800, em `/financeiro/lancamentos`:
- os controles da linha principal têm todos o mesmo `offsetTop`;
- o painel começa fechado;
- escolher "Só MT" mostra "Mais filtros (1)";
- recarregar com `?base=baixa` abre o painel e mostra "(1)";
- "Limpar filtros" volta ao estado de hoje.

Em 390 × 844, a página não tem rolagem lateral.

- [ ] **Step 7: Lint, tipos e commit**

Run: `npm run lint && npm run typecheck`
Expected: sem erros.

```bash
git add src/domain/financeiro-entrada.ts "src/app/(app)/financeiro/lancamentos/lista.tsx" tests/domain/financeiro-entrada.test.ts
git commit -m "feat(lancamentos): filtros numa linha, com Mais filtros e contagem"
```

---

### Task 5: Verificação final

- [ ] **Step 1: Checks completos**

Run: `npm run lint && npm run typecheck && npm test -- --exclude '.claude/**' && npm run build`
Expected: tudo com código 0.

- [ ] **Step 2: Conferência dos critérios de aceite do spec §5**

Rodar todos os critérios no navegador local, nos três tamanhos. Registrar no relatório o resultado de cada um e o que não foi testado.

- [ ] **Step 3: Pedir o "sim" do Mateus**

Pedir o "sim" para push e deploy. Depois do deploy, repetir a conferência do spec §5 em produção (perfil Diretor, 1054 px), sem digitar senha.

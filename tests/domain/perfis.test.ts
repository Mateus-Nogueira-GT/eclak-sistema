import { describe, expect, it } from "vitest";
import { FILIAIS, PERFIS, PERFIS_FINANCEIRO, PERFIS_GERAIS, PERFIS_VALORES, PERFIS_VENDA, podeAcessar, ROTAS_POR_PERFIL, veCamadaEstrategica } from "@/domain/perfis";

describe("perfis", () => {
  it("nomes e listas", () => {
    expect(PERFIS.fin_operacional.nome).toBe("Financeiro operacional");
    expect(PERFIS_VALORES).toHaveLength(6);
    expect(FILIAIS).toEqual(["Rondonópolis", "RS"]);
    expect(Object.keys(ROTAS_POR_PERFIL).sort()).toEqual([...PERFIS_VALORES].sort());
  });
  it("podeAcessar", () => {
    expect(podeAcessar("consultor", "/fornecedores/novo")).toBe(true);
    expect(podeAcessar("consultor", "/fornecedores")).toBe(true);
    expect(podeAcessar("consultor", "/fornecedoresX")).toBe(false);
    expect(podeAcessar("consultor", "/admin/parametros")).toBe(false);
    expect(podeAcessar("diretor", "/admin/usuarios")).toBe(true);
    expect(podeAcessar("diretor", "/admin/parametros/x")).toBe(true);
  });
  it("clientes: todos os perfis acessam", () => {
    for (const p of PERFIS_GERAIS) {
      expect(podeAcessar(p, "/clientes")).toBe(true);
      expect(podeAcessar(p, "/clientes/novo")).toBe(true);
    }
  });
  it("viagens: todos os perfis acessam", () => {
    for (const p of PERFIS_GERAIS) {
      expect(podeAcessar(p, "/viagens")).toBe(true);
      expect(podeAcessar(p, "/viagens/novo")).toBe(true);
      expect(podeAcessar(p, "/viagens/abc/proposta")).toBe(true);
      expect(podeAcessar(p, "/viagensX")).toBe(false);
    }
  });
  it("admin › integrações: só o diretor acessa", () => {
    expect(podeAcessar("diretor", "/admin/integracoes")).toBe(true);
    expect(podeAcessar("diretor", "/admin/integracoesX")).toBe(false);
    for (const p of PERFIS_VALORES.filter((x) => x !== "diretor")) {
      expect(podeAcessar(p, "/admin/integracoes")).toBe(false);
    }
  });
  it("aprovações: só o diretor acessa", () => {
    expect(podeAcessar("diretor", "/aprovacoes")).toBe(true);
    expect(podeAcessar("diretor", "/aprovacoes/x")).toBe(true);
    expect(podeAcessar("diretor", "/aprovacoesX")).toBe(false);
    for (const p of PERFIS_VALORES.filter((x) => x !== "diretor")) {
      expect(podeAcessar(p, "/aprovacoes")).toBe(false);
    }
  });
  it.each(PERFIS_GERAIS)("propostas substitui vendas para %s", (perfil) => {
    expect(podeAcessar(perfil, "/propostas")).toBe(true);
    expect(podeAcessar(perfil, "/vendas")).toBe(false);
    expect(podeAcessar(perfil, "/vendas/x")).toBe(false);
  });
  it("PERFIS_VENDA: os cinco perfis registram o aceite", () => {
    expect([...PERFIS_VENDA].sort()).toEqual([...PERFIS_GERAIS].sort());
  });
  it.each(["consultor", "operacional"] as const)("%s não acessa nenhuma rota do financeiro", (perfil) => {
    for (const rota of ["/financeiro", "/financeiro/faturas", "/financeiro/negociacoes", "/financeiro/lancamentos", "/financeiro/relatorios", "/vendas"]) {
      expect(podeAcessar(perfil, rota)).toBe(false);
    }
  });
  it("Somente roteiros abre a lista, o editor e a impressão", () => {
    const viagem = "/viagens/5124d20b-9c7b-4c5e-a313-60c2d82a8b42";
    expect(ROTAS_POR_PERFIL.roteiros).toEqual(["/roteiros"]);
    for (const rota of ["/roteiros", `${viagem}/roteiro`, `${viagem}/roteiro/imprimir`]) {
      expect(podeAcessar("roteiros", rota)).toBe(true);
    }
    for (const rota of [
      "/viagens", viagem, `${viagem}/tarefas`, `${viagem}/dailies`, `${viagem}/proposta`,
      `${viagem}/roteiro/qualquer-outra-rota`, "/roteiros/qualquer-outra-rota",
      "/viagens/novo/roteiro", "/clientes", "/fornecedores", "/propostas", "/tarefas",
      "/dailies", "/avisos", "/financeiro", "/admin/usuarios",
    ]) {
      expect(podeAcessar("roteiros", rota)).toBe(false);
    }
    expect(veCamadaEstrategica("roteiros")).toBe(false);
    expect(PERFIS_VENDA).not.toContain("roteiros");
  });
  it("veCamadaEstrategica", () => {
    for (const p of ["diretor", "fin_operacional", "fin_estrategico"] as const)
      expect(veCamadaEstrategica(p)).toBe(true);
    for (const p of ["consultor", "operacional"] as const) expect(veCamadaEstrategica(p)).toBe(false);
  });
  it("financeiro: só Diretor e financeiros", () => {
    expect(podeAcessar("fin_operacional", "/financeiro/lancamentos")).toBe(true);
    expect(podeAcessar("fin_estrategico", "/financeiro")).toBe(true);
    expect(podeAcessar("diretor", "/financeiro/faturas")).toBe(true);
    for (const p of PERFIS_FINANCEIRO) expect(podeAcessar(p, "/financeiro/negociacoes")).toBe(true);
    expect(podeAcessar("consultor", "/financeiro/faturas")).toBe(false);
    expect(podeAcessar("operacional", "/financeiro")).toBe(false);
    expect(PERFIS_FINANCEIRO).toEqual(["diretor", "fin_operacional", "fin_estrategico"]);
  });
  it("tarefas, roteiros e dailies: todos os perfis acessam", () => {
    for (const p of PERFIS_GERAIS) {
      expect(podeAcessar(p, "/tarefas")).toBe(true);
      expect(podeAcessar(p, "/roteiros")).toBe(true);
      expect(podeAcessar(p, "/dailies/x")).toBe(true);
    }
  });
  it("avisos: todos os perfis acessam, sem mudar a primeira tela", () => {
    for (const p of PERFIS_GERAIS) {
      expect(podeAcessar(p, "/avisos")).toBe(true);
      expect(podeAcessar(p, "/avisosX")).toBe(false);
      expect(ROTAS_POR_PERFIL[p][0]).not.toBe("/avisos");
    }
  });
  it("visão geral: primeira tela do Diretor e do Financeiro estratégico; relatórios nos três do financeiro", () => {
    expect(ROTAS_POR_PERFIL.diretor[0]).toBe("/visao-geral");
    expect(ROTAS_POR_PERFIL.fin_estrategico[0]).toBe("/visao-geral");
    // Operacional começa em Operação > Tarefas (14/12/2026).
    expect(ROTAS_POR_PERFIL.operacional[0]).toBe("/tarefas");
    for (const p of ["diretor", "fin_estrategico"] as const) expect(podeAcessar(p, "/visao-geral")).toBe(true);
    for (const p of ["fin_operacional", "consultor", "operacional"] as const) expect(podeAcessar(p, "/visao-geral")).toBe(false);
    expect(podeAcessar("fin_operacional", "/financeiro/relatorios")).toBe(true);
    expect(podeAcessar("consultor", "/financeiro/relatorios")).toBe(false);
  });
  it("tela inicial por perfil", () => {
    expect(ROTAS_POR_PERFIL.consultor[0]).toBe("/viagens");
    expect(ROTAS_POR_PERFIL.operacional[0]).toBe("/tarefas");
    expect(ROTAS_POR_PERFIL.fin_operacional[0]).toBe("/financeiro/lancamentos");
    expect(ROTAS_POR_PERFIL.diretor[0]).toBe("/visao-geral");
    expect(ROTAS_POR_PERFIL.fin_estrategico[0]).toBe("/visao-geral");
    expect(podeAcessar("fin_operacional", "/financeiro/caixa")).toBe(true);
    expect(podeAcessar("fin_operacional", "/clientes")).toBe(true);
  });
});

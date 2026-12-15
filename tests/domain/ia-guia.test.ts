import { describe, expect, it } from "vitest";
import { consultarGuia, ENTRADAS_GUIA, TOPICOS_GUIA } from "@/domain/ia-guia";
import { PERFIS_GERAIS, podeAcessar } from "@/domain/perfis";

describe("guia de uso do sistema (ia-guia)", () => {
  it("toda entrada cujo caminho começa com / é acessível por todos os perfis listados nela", () => {
    for (const e of ENTRADAS_GUIA) {
      expect(e.perfis.length).toBeGreaterThan(0);
      if (e.caminho.startsWith("/")) {
        for (const p of e.perfis) {
          expect(podeAcessar(p, e.caminho), `${e.titulo} (${e.caminho}) não acessível por ${p}`).toBe(true);
        }
      }
    }
  });

  it("recusa tópico restrito para consultor e operacional", () => {
    for (const perfil of ["consultor", "operacional"] as const) {
      const fin = consultarGuia(perfil, { topico: "financeiro" });
      expect(fin.entradas).toEqual([]);
      expect(fin.aviso).toMatch(/não tem acesso/i);

      const aprov = consultarGuia(perfil, { topico: "aprovacoes" });
      expect(aprov.entradas).toEqual([]);
      expect(aprov.aviso).toMatch(/não tem acesso/i);

      const vg = consultarGuia(perfil, { topico: "visao_geral" });
      expect(vg.entradas).toEqual([]);
      expect(vg.aviso).toMatch(/não tem acesso/i);
    }
  });

  it("fin_operacional acessa financeiro mas não acessa visão geral nem aprovações", () => {
    const fin = consultarGuia("fin_operacional", { topico: "financeiro" });
    expect(fin.entradas.length).toBeGreaterThan(0);

    expect(consultarGuia("fin_operacional", { topico: "visao_geral" }).entradas).toEqual([]);
    expect(consultarGuia("fin_operacional", { topico: "aprovacoes" }).entradas).toEqual([]);
  });

  it("fin_estrategico acessa visão geral e financeiro mas não aprovações", () => {
    expect(consultarGuia("fin_estrategico", { topico: "visao_geral" }).entradas.length).toBeGreaterThan(0);
    expect(consultarGuia("fin_estrategico", { topico: "financeiro" }).entradas.length).toBeGreaterThan(0);
    expect(consultarGuia("fin_estrategico", { topico: "aprovacoes" }).entradas).toEqual([]);
  });

  it("diretor acessa todos os tópicos e limita a 8 entradas por chamada", () => {
    for (const topico of TOPICOS_GUIA) {
      const r = consultarGuia("diretor", { topico });
      expect(r.entradas.length).toBeGreaterThan(0);
      expect(r.entradas.length).toBeLessThanOrEqual(8);
    }
  });

  it("busca sem acento e sem caixa encontra entradas relevantes e respeita o perfil", () => {
    const faturaDir = consultarGuia("diretor", { topico: "todos", busca: "fatura imutavel" });
    expect(faturaDir.entradas.some((e) => e.caminho === "/financeiro/faturas")).toBe(true);

    const faturaCons = consultarGuia("consultor", { topico: "todos", busca: "fatura imutavel" });
    expect(faturaCons.entradas).toEqual([]);

    const passaporte = consultarGuia("consultor", { topico: "todos", busca: "passaporte" });
    expect(passaporte.entradas.length).toBeGreaterThan(0);

    const negociacao = consultarGuia("operacional", { topico: "todos", busca: "negociacao" });
    expect(negociacao.entradas.some((e) => e.topico === "negociacao_v2")).toBe(true);
  });

  it("todos os perfis gerais recebem orientações sobre o chat e ações", () => {
    for (const p of PERFIS_GERAIS) {
      const r = consultarGuia(p, { topico: "drive_chat" });
      expect(r.entradas.length).toBeGreaterThan(0);
    }
  });

  it("guia de faturas orienta 'Corrigir nome ou documento' em vez de cancelar manualmente", () => {
    const r = consultarGuia("diretor", { topico: "financeiro", busca: "fatura" });
    const texto = r.entradas.map((e) => [...e.passos, ...e.regras].join(" ")).join(" ");
    expect(texto).toContain("Corrigir nome ou documento");
    expect(texto).toMatch(/NÃO use 'Cancelar fatura'/i);
  });

  it("drive_chat só orienta uso do clipe/Drive quando driveAtivo está ligado", () => {
    const semDrive = consultarGuia("consultor", { topico: "drive_chat" });
    const textoSem = semDrive.entradas.map((e) => [e.titulo, e.resumo, ...e.passos, ...e.regras].join(" ")).join(" ");
    expect(textoSem).not.toContain("clique no ícone de clipe");
    expect(textoSem).toMatch(/quando a integração do Google Drive está ativada/i);

    const comDrive = consultarGuia("consultor", { topico: "drive_chat" }, { driveAtivo: true });
    const textoCom = comDrive.entradas.map((e) => [e.titulo, e.resumo, ...e.passos, ...e.regras].join(" ")).join(" ");
    expect(textoCom).toContain("clique no ícone de clipe");
  });

  it("perfil somente roteiros não recebe entradas", () => {
    expect(consultarGuia("roteiros", { topico: "todos" }).entradas).toEqual([]);
  });
});

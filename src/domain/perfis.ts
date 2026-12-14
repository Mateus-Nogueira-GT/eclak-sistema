import { z } from "zod";

export const PERFIS_GERAIS = [
  "diretor",
  "consultor",
  "operacional",
  "fin_operacional",
  "fin_estrategico",
] as const;
/** Quem registra o aceite e os retornos do cliente em Propostas. */
export const PERFIS_VENDA = PERFIS_GERAIS;
export const PERFIS_VALORES = [...PERFIS_GERAIS, "roteiros"] as const;
/** Quem usa as telas e actions do financeiro (fatia 4). */
export const PERFIS_FINANCEIRO = ["diretor", "fin_operacional", "fin_estrategico"] as const;
export const FILIAIS = ["Rondonópolis", "RS"] as const;

export type Perfil = (typeof PERFIS_VALORES)[number];
export type Filial = (typeof FILIAIS)[number];
/** A ECLAK tem uma filial só (revisão 11/12/2026): tudo é gravado nela; "RS" fica só no enum do banco. */
export const FILIAL_UNICA: Filial = "Rondonópolis";
/** Entrada de filial: aceita (e ignora) o que vier e grava sempre a filial única. */
export const filialUnica = z.unknown().optional().transform((): Filial => FILIAL_UNICA);

export const PERFIS: Record<Perfil, { nome: string }> = {
  diretor: { nome: "Diretor" },
  consultor: { nome: "Consultor" },
  operacional: { nome: "Operacional" },
  fin_operacional: { nome: "Financeiro operacional" },
  fin_estrategico: { nome: "Financeiro estratégico" },
  roteiros: { nome: "Somente roteiros" },
};

/** Tarefas, roteiros e dailies (fatia 5): os cinco perfis. */
const OPERACAO = ["/tarefas", "/roteiros", "/dailies"];
/** Central de avisos (fatia 5b): os cinco perfis, cada um com os seus setores. Nunca a primeira tela. */
const AVISOS = "/avisos";

// Fatias seguintes acrescentam rotas aqui.
export const ROTAS_POR_PERFIL: Record<Perfil, string[]> = {
  diretor: ["/visao-geral", "/clientes", "/viagens", "/fornecedores", "/propostas", "/aprovacoes", "/admin/usuarios", "/admin/parametros", "/admin/integracoes", "/financeiro", ...OPERACAO, AVISOS],
  consultor: ["/viagens", "/clientes", "/fornecedores", "/propostas", ...OPERACAO, AVISOS],
  // Primeira tela do Operacional: as tarefas (Operação), não as viagens do Comercial (revisão 14/12/2026).
  operacional: [...OPERACAO, "/viagens", "/clientes", "/fornecedores", "/propostas", AVISOS],
  fin_operacional: ["/financeiro/lancamentos", "/clientes", "/viagens", "/fornecedores", "/propostas", "/financeiro", ...OPERACAO, AVISOS],
  fin_estrategico: ["/visao-geral", "/clientes", "/viagens", "/fornecedores", "/propostas", "/financeiro", ...OPERACAO, AVISOS],
  roteiros: ["/roteiros"],
};

const ROTA_DE_ROTEIRO = /^\/viagens\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/roteiro(?:\/imprimir)?$/i;

export function podeAcessar(perfil: Perfil, caminho: string): boolean {
  if (perfil === "roteiros") return caminho === "/roteiros" || ROTA_DE_ROTEIRO.test(caminho);
  return ROTAS_POR_PERFIL[perfil].some(
    (rota) => caminho === rota || caminho.startsWith(rota + "/"),
  );
}

export function veCamadaEstrategica(perfil: Perfil): boolean {
  return perfil === "diretor" || perfil === "fin_operacional" || perfil === "fin_estrategico";
}

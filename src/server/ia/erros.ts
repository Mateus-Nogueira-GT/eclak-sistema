import "server-only";
import type { ErroIntegracao } from "@/server/integracoes/http";

/** Mensagem para a tela por classe de erro da IA (Reescrever e chat). */
export const ERRO_DA_CLASSE: Record<ErroIntegracao["classe"], string> = {
  rede: "Sem conexão com a IA agora. Tente de novo em instantes.",
  limite: "Limite de uso da IA atingido. Tente de novo em alguns minutos.",
  autenticacao: "A chave da IA foi recusada. Avise o Diretor.",
  recusado: "A IA recusou o pedido. Tente de novo.",
  servidor: "A IA não respondeu agora. Tente de novo em instantes.",
};

/** 402 do OpenRouter: a carteira ficou sem crédito. Esperar não resolve; alguém precisa recarregar. */
export const ERRO_SEM_CREDITO = "Crédito da IA esgotado. Avise o Diretor.";

/**
 * Mensagem para a tela de um erro da IA. O 402 continua na classe `limite` (log e "Testar conexão"), mas tem
 * mensagem própria; o resto segue a classe. Só a classe e o status entram aqui, nunca o corpo da resposta.
 */
export function mensagemDoErroIA(e: Pick<ErroIntegracao, "classe" | "status">): string {
  if (e.classe === "limite" && e.status === 402) return ERRO_SEM_CREDITO;
  return ERRO_DA_CLASSE[e.classe];
}

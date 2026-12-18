import { createMcpHandler } from "@modelcontextprotocol/server";
import { ESCOPO_CONECTOR } from "@/domain/conector";
import { comUsuarioValidado } from "@/server/auth";
import { comConector, json, metodoNaoPermitido } from "@/server/conector/http";
import { criarServidorMcp } from "@/server/conector/mcp";
import { validarAcesso } from "@/server/conector/oauth";

// Servidor MCP do Conector do Claude (spec §6.3): sem estado, um servidor por requisição com o usuário do token.
// Desligado: 404 em qualquer método. Sem token válido: 401 com o desafio que aponta para os metadados do recurso.
export async function POST(request: Request): Promise<Response> {
  return comConector(async (cfg) => {
    const acesso = await validarAcesso(request.headers.get("authorization"), cfg);
    if (!acesso.ok) {
      return json(
        { error: "invalid_token", error_description: "Token ausente, inválido ou vencido." },
        401,
        {
          "WWW-Authenticate": `Bearer resource_metadata="${cfg.site}/.well-known/oauth-protected-resource/api/mcp", scope="${ESCOPO_CONECTOR}"`,
        },
      );
    }
    const { usuario } = acesso;
    const handler = createMcpHandler(() => criarServidorMcp(usuario));
    return comUsuarioValidado(usuario, () => handler.fetch(request));
  });
}

// Os demais métodos: desligado, 404; ligado, 405 (sem sessão, GET e DELETE não têm uso).
const naoPermitido = () => comConector(() => metodoNaoPermitido("POST"));
export const GET = naoPermitido;
export const DELETE = naoPermitido;
export const PUT = naoPermitido;
export const PATCH = naoPermitido;
export const OPTIONS = naoPermitido;

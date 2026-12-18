import { ESCOPO_CONECTOR } from "@/domain/conector";
import { comConector, json, outroMetodo } from "@/server/conector/http";

// Metadados do servidor de autorização (RFC 8414).
export async function GET(): Promise<Response> {
  return comConector((cfg) =>
    json({
      issuer: cfg.emissor,
      authorization_endpoint: `${cfg.site}/conector/autorizar`,
      token_endpoint: `${cfg.site}/api/oauth/token`,
      registration_endpoint: `${cfg.site}/api/oauth/registrar`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [ESCOPO_CONECTOR, "offline_access"],
      authorization_response_iss_parameter_supported: true,
    }),
  );
}

// Os demais métodos: desligado, 404; ligado, 405 (HEAD o Next responde com o GET). Sem estes, o Next responderia 405 ou
// OPTIONS 204 sozinho, sem olhar o interruptor do conector.
const naoPermitido = outroMetodo("GET");
export const POST = naoPermitido;
export const PUT = naoPermitido;
export const PATCH = naoPermitido;
export const DELETE = naoPermitido;
export const OPTIONS = naoPermitido;

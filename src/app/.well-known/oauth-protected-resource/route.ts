import { ESCOPO_CONECTOR } from "@/domain/conector";
import { comConector, json, outroMetodo } from "@/server/conector/http";

// Metadados do recurso protegido (RFC 9728).
export async function GET(): Promise<Response> {
  return comConector((cfg) =>
    json({
      resource: cfg.recurso,
      authorization_servers: [cfg.site],
      scopes_supported: [ESCOPO_CONECTOR],
      bearer_methods_supported: ["header"],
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

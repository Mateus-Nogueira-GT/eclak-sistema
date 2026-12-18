import { comConector, corpoGrande, erroOAuth, json, lerCorpoLimitado, outroMetodo } from "@/server/conector/http";
import { trocarToken } from "@/server/conector/oauth";

// Troca de código e renovação (RFC 6749). Só aceita application/x-www-form-urlencoded, até 16 KB.
export async function POST(request: Request): Promise<Response> {
  return comConector(async (cfg) => {
    const texto = await lerCorpoLimitado(request);
    if (texto === null) return corpoGrande();
    if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) {
      return json({ error: "invalid_request", error_description: "Use application/x-www-form-urlencoded." }, 400);
    }
    const r = await trocarToken(new URLSearchParams(texto), cfg);
    return r.ok ? json(r.corpo) : erroOAuth(r.erro);
  });
}

// Os demais métodos: desligado, 404; ligado, 405 (HEAD o Next responde com o GET).
const naoPermitido = outroMetodo("POST");
export const GET = naoPermitido;
export const PUT = naoPermitido;
export const PATCH = naoPermitido;
export const DELETE = naoPermitido;
export const OPTIONS = naoPermitido;

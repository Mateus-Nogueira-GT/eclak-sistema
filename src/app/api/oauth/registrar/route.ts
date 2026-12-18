import { comConector, corpoGrande, erroOAuth, json, lerCorpoLimitado, outroMetodo } from "@/server/conector/http";
import { registrarCliente } from "@/server/conector/oauth";

// Registro dinâmico de cliente (RFC 7591). Só aceita JSON, até 16 KB.
export async function POST(request: Request): Promise<Response> {
  return comConector(async () => {
    const texto = await lerCorpoLimitado(request);
    if (texto === null) return corpoGrande();
    let corpo: unknown = null;
    if ((request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
      try {
        corpo = JSON.parse(texto);
      } catch {
        corpo = null;
      }
    }
    if (corpo === null) {
      return json({ error: "invalid_client_metadata", error_description: "O corpo precisa ser JSON." }, 400);
    }
    const r = await registrarCliente(corpo);
    return r.ok ? json(r.corpo, 201) : erroOAuth(r.erro);
  });
}

// Os demais métodos: desligado, 404; ligado, 405 (HEAD o Next responde com o GET).
const naoPermitido = outroMetodo("POST");
export const GET = naoPermitido;
export const PUT = naoPermitido;
export const PATCH = naoPermitido;
export const DELETE = naoPermitido;
export const OPTIONS = naoPermitido;

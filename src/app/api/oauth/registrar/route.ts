import { comConector, erroOAuth, json, metodoNaoPermitido } from "@/server/conector/http";
import { registrarCliente } from "@/server/conector/oauth";

// Registro dinâmico de cliente (RFC 7591). Só aceita JSON.
export async function POST(request: Request): Promise<Response> {
  return comConector(async () => {
    let corpo: unknown = null;
    if ((request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
      corpo = await request.json().catch(() => null);
    }
    if (corpo === null) {
      return json({ error: "invalid_client_metadata", error_description: "O corpo precisa ser JSON." }, 400);
    }
    const r = await registrarCliente(corpo);
    return r.ok ? json(r.corpo, 201) : erroOAuth(r.erro);
  });
}

export const GET = () => metodoNaoPermitido("POST");

import { comConector, erroOAuth, json, metodoNaoPermitido } from "@/server/conector/http";
import { trocarToken } from "@/server/conector/oauth";

// Troca de código e renovação (RFC 6749). Só aceita application/x-www-form-urlencoded.
export async function POST(request: Request): Promise<Response> {
  return comConector(async (cfg) => {
    if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) {
      return json({ error: "invalid_request", error_description: "Use application/x-www-form-urlencoded." }, 400);
    }
    const form = new URLSearchParams(await request.text());
    const r = await trocarToken(form, cfg);
    return r.ok ? json(r.corpo) : erroOAuth(r.erro);
  });
}

export const GET = () => metodoNaoPermitido("POST");

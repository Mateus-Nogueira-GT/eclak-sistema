import "server-only";
import type { ErroOAuth } from "@/server/conector/oauth";
import { configConector, type ConfigConector } from "@/server/integracoes/config";

// Respostas das rotas OAuth do Conector do Claude: sempre JSON e sem cache (levam códigos, tokens e metadados do ambiente).

const SEM_CACHE = { "Cache-Control": "no-store" } as const;

export function json(corpo: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(corpo, { status, headers: { ...SEM_CACHE, ...extra } });
}

export function erroOAuth(e: ErroOAuth): Response {
  return json(e.corpo, e.status, e.status === 401 ? { "WWW-Authenticate": 'Basic realm="oauth"' } : {});
}

export const naoEncontrado = (): Response => json({ error: "not_found" }, 404);

export function metodoNaoPermitido(permitido: string): Response {
  return json({ error: "method_not_allowed" }, 405, { Allow: permitido });
}

/** Roda `fn` com a configuração do conector; desligado, responde 404. */
export async function comConector(fn: (cfg: ConfigConector) => Response | Promise<Response>): Promise<Response> {
  const cfg = configConector();
  return cfg ? fn(cfg) : naoEncontrado();
}

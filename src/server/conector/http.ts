import "server-only";
import type { ErroOAuth } from "@/server/conector/oauth";
import { configConector, type ConfigConector } from "@/server/integracoes/config";

// Respostas das rotas OAuth do Conector do Claude: sempre JSON e sem cache (levam códigos, tokens e metadados do ambiente).

const SEM_CACHE = { "Cache-Control": "no-store" } as const;

/** Maior corpo aceito no registro e no token (rotas públicas, fora do proxy). */
export const LIMITE_CORPO_BYTES = 16_384;

export function json(corpo: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(corpo, { status, headers: { ...SEM_CACHE, ...extra } });
}

export function erroOAuth(e: ErroOAuth): Response {
  return json(e.corpo, e.status);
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

/**
 * Os métodos que a rota não atende: desligado, 404; ligado, 405 com `Allow`. A rota exporta todos (OPTIONS inclusive),
 * senão o Next responde 405 ou 204 sozinho, sem olhar o interruptor do conector.
 */
export function outroMetodo(permitido: string): () => Promise<Response> {
  return () => comConector(() => metodoNaoPermitido(permitido));
}

export const corpoGrande = (): Response =>
  json({ error: "invalid_request", error_description: "O corpo do pedido passa do limite de 16 KB." }, 413);

/**
 * Lê o corpo como texto, até `LIMITE_CORPO_BYTES`. `null` quando passa do limite: pelo Content-Length declarado (sem
 * ler nada) ou contando os bytes que chegam (corpo em partes, sem Content-Length), parando de ler no limite.
 */
export async function lerCorpoLimitado(request: Request): Promise<string | null> {
  const declarado = Number(request.headers.get("content-length"));
  if (Number.isFinite(declarado) && declarado > LIMITE_CORPO_BYTES) return null;
  if (!request.body) return "";
  const leitor = request.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    total += value.byteLength;
    if (total > LIMITE_CORPO_BYTES) {
      await leitor.cancel().catch(() => {});
      return null;
    }
    partes.push(value);
  }
  const bytes = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) {
    bytes.set(p, pos);
    pos += p.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

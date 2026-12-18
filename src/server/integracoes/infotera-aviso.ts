import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { OPERADORAS_INFOTERA, type OperadoraInfotera } from "@/domain/infotera";
import { configInfotera, segredoWebhookInfotera } from "./config";

// Aviso de mudança de status da Infotravel: `GET /api/infotera/aviso/<operadora>/<INFOTERA_WEBHOOK_SEGREDO>?reserva=<id>`
// (a Infotravel concatena o id no fim da URL cadastrada, sem corpo e sem assinatura). O segredo vai no caminho e é
// comparado em tempo constante. Função pura: o aviso só dispara a consulta; nada recebido é confiado, logado nem ecoado.

type Ambiente = Record<string, string | undefined>;

export type RespostaAviso = { status: 200 | 400 | 401 | 503; reservaId?: string };

function iguais(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

export function receberAvisoInfotera(
  operadora: string,
  segredo: string,
  reserva: string | null,
  env: Ambiente = process.env,
): RespostaAviso {
  const op = OPERADORAS_INFOTERA.find((o) => o === operadora) as OperadoraInfotera | undefined;
  const esperado = segredoWebhookInfotera(env);
  if (!op || !esperado || !configInfotera(op, env)) return { status: 503 };
  if (!iguais(segredo, esperado)) return { status: 401 };
  if (reserva === null || !/^\d+$/.test(reserva)) return { status: 400 };
  const reservaId = reserva.replace(/^0+/, "");
  if (reservaId === "") return { status: 400 };
  return { status: 200, reservaId };
}

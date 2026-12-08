import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { notificacaoWoobaSchema, type NotificacaoWooba } from "@/domain/wooba";
import { configWoobaVendas, segredoWebhookWooba } from "./config";

// Notificação (webhook) do Sales da Wooba: `POST /api/wooba/notificacao/<WOOBA_WEBHOOK_SEGREDO>`, cadastrada pela
// Sakura como "Notification Url". A Wooba não documenta assinatura, então o segredo vai no caminho e é comparado em
// tempo constante. O corpo é só um aviso: a importação (fase 2) busca `details` pelo `UniqueId` e não confia no
// conteúdo recebido. Nada do corpo é logado nem ecoado.

type Ambiente = Record<string, string | undefined>;

export type RespostaNotificacao = { status: 202 | 400 | 401 | 503; corpo: Record<string, unknown> };

function iguais(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

export function receberNotificacao(
  segredo: string,
  corpo: unknown,
  env: Ambiente = process.env,
): RespostaNotificacao & { notificacao?: NotificacaoWooba } {
  const esperado = segredoWebhookWooba(env);
  if (!esperado || !configWoobaVendas(env)) {
    return { status: 503, corpo: { erro: "Integração de vendas da Wooba desligada" } };
  }
  if (!iguais(segredo, esperado)) return { status: 401, corpo: { erro: "Não autorizado" } };
  const r = notificacaoWoobaSchema.safeParse(corpo);
  if (!r.success) return { status: 400, corpo: { erro: "Notificação inválida" } };
  return { status: 202, corpo: { recebido: true }, notificacao: r.data };
}

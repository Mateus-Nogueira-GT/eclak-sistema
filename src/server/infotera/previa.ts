import "server-only";
import { createHmac } from "node:crypto";
import type { OperadoraInfotera, ReservaNormalizada, ServicoNormalizado } from "@/domain/infotera";

// Marca de cada serviço da prévia do vínculo. A pessoa confere os serviços numa leitura e o "Vincular" relê a reserva:
// a marca diz se o serviço relido é EXATAMENTE o que foi conferido. A `chave` sozinha não basta: entre serviços gêmeos
// ela segue a ordem do conteúdo e pode passar de um serviço para outro quando um valor muda. A marca cobre tudo o que
// o normalizador lê do serviço, inclusive os valores, e por isso é um HMAC com um segredo só do servidor: quem não vê
// valores (consultor, Operacional) recebe a marca e não consegue tirar o valor dela por tentativa.

function segredo(): string {
  const s = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!s) throw new Error("SUPABASE_SERVICE_ROLE_KEY ausente: sem segredo para a marca da prévia");
  return s;
}

/** Marca de um serviço da reserva (22 caracteres). Muda se qualquer dado lido do serviço mudar. */
export function marcaDoServico(operadora: OperadoraInfotera, reservaId: string, s: ServicoNormalizado): string {
  const conteudo = JSON.stringify([
    "infotera:previa:v1",
    operadora,
    reservaId,
    s.chave,
    s.categoria,
    s.descricao,
    s.inicio,
    s.fim,
    s.status,
    s.localizador,
    s.moeda,
    String(s.valorNet),
    String(s.valorVenda),
    String(s.comissao),
  ]);
  return createHmac("sha256", segredo()).update(conteudo).digest("base64url").slice(0, 22);
}

/** A marca de cada serviço, pela `chave`. */
export function marcasDaReserva(operadora: OperadoraInfotera, r: ReservaNormalizada): Record<string, string> {
  return Object.fromEntries(r.servicos.map((s) => [s.chave, marcaDoServico(operadora, r.reservaId, s)]));
}

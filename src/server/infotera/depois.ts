import "server-only";
import { after } from "next/server";
import type { ConfigInfotera } from "@/server/integracoes/config";
import { clienteInfotera } from "@/server/integracoes/infotera";
import { copiarArquivosPendentes } from "./arquivos";

/**
 * Agenda, para depois da resposta (e do commit do vínculo), a cópia dos arquivos da reserva. Nunca lança para quem
 * chama: fora de uma requisição o `after()` recusa e a consulta periódica copia o que ficou pendente.
 */
export function copiarArquivosDepois(vinculoId: string, cfg: ConfigInfotera): void {
  try {
    after(async () => {
      // `copiarArquivosPendentes` não lança; o cliente é criado aqui para usar o `fetch` da hora da cópia.
      await copiarArquivosPendentes(vinculoId, clienteInfotera(cfg));
    });
  } catch (e) {
    console.error("Não agendou a cópia dos arquivos da reserva", { nome: e instanceof Error ? e.name : "desconhecido" });
  }
}

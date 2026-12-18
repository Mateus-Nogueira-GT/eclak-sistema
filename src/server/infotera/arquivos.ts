import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { tipoPelosBytes } from "@/domain/anexos";
import { db } from "@/server/db/client";
import { reservasOperadoraArquivos } from "@/server/db/schema";
import type { clienteInfotera } from "@/server/integracoes/infotera";
import { removerObjeto, subirObjeto } from "@/server/storage";

// Cópia dos arquivos da reserva (voucher, confirmação...) para o bucket privado `anexos`, em
// `reserva_operadora/<vínculo>/<uuid>`. Sempre FORA de transação (baixa da operadora e sobe no Storage). Enquanto não
// há cópia, a tela oferece "Abrir na operadora". Falha nunca desfaz o vínculo, e:
// - host fora da lista de destinos aceitos (`destinoDoArquivo`): o servidor não chama; fica pendente, sem custo, e é
//   copiado quando o host entrar em `INFOTERA_<OP>_HOSTS_ARQUIVOS`;
// - definitiva (404, redirecionamento, acima de 10 MB, 403, 401 fora do host da API, ou os bytes não são PDF/imagem)
//   marca `baixado_em` ("tentado") e não volta a ser tentada;
// - passageira (rede, 5xx, limite, credencial, falha no Storage ou no banco) fica pendente e é tentada de novo na
//   próxima consulta do vínculo (cron ou aviso), uma vez por consulta. O limite natural é a janela da consulta
//   periódica (viagem até 7 dias depois do fim, reserva fora dos status finais).
// A cópia PARA no primeiro limite de uso (429), login recusado, falha de rede ou prazo vencido, e devolve o motivo
// (`parada`) para o agendador decidir o que fazer com o resto do lote. Nada aqui lança, e nenhuma URL vai para log.

type ClienteInfotera = ReturnType<typeof clienteInfotera>;

/** Por que a cópia parou antes de acabar os arquivos do vínculo (`null`: foi até o fim). */
export type ParadaDaCopia = "limite" | "autenticacao" | "rede" | "prazo" | null;

const codigoDe = (e: unknown): string => {
  const x = e as { code?: string; cause?: { code?: string } } | null;
  return x?.cause?.code ?? x?.code ?? "desconhecido";
};

/** Hosts fora da lista de download já avisados neste processo (o aviso sai uma vez por host, só com o nome do host). */
const hostsAvisados = new Set<string>();

function avisarHostForaDaLista(url: string): void {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return;
  }
  if (hostsAvisados.has(host)) return;
  hostsAvisados.add(host);
  console.warn("Arquivo de reserva em host fora da lista de download (INFOTERA_<OP>_HOSTS_ARQUIVOS): não copiado", { host });
}

const pendente = (id: string) =>
  and(eq(reservasOperadoraArquivos.id, id), isNull(reservasOperadoraArquivos.caminho), isNull(reservasOperadoraArquivos.baixadoEm));

/** Marca como tentado, falha definitiva (só se ainda pendente: outra cópia pode ter terminado no meio tempo). */
async function marcarTentado(id: string): Promise<void> {
  try {
    await db.update(reservasOperadoraArquivos).set({ baixadoEm: new Date() }).where(pendente(id));
  } catch (e) {
    console.error("Falha ao marcar o arquivo da reserva como tentado", { code: codigoDe(e) });
  }
}

async function copiarUm(
  vinculoId: string,
  a: { id: string; urlOrigem: string },
  cliente: ClienteInfotera,
  prazoAte: number | undefined,
): Promise<ParadaDaCopia> {
  const destino = cliente.destino(a.urlOrigem);
  if (!destino.permitido) {
    // Pendente, sem chamada: espera o host entrar na lista. O log (só o host) diz a quem configura o que falta.
    avisarHostForaDaLista(a.urlOrigem);
    return null;
  }
  const r = await cliente.baixarArquivo(a.urlOrigem);
  if (!r.ok) {
    // A vez na fila não cabia no prazo: a chamada nem saiu. É falta de tempo, não falha de rede.
    if ("semTempo" in r && r.semTempo) return "prazo";
    console.error("Arquivo da reserva não baixado", { classe: r.classe, status: r.status });
    if (r.classe === "limite" || r.classe === "rede") return r.classe;
    if (r.classe === "autenticacao") {
      // Sem status: o LOGIN foi recusado (para tudo). Com status: 401/403 deste arquivo; num host de terceiros, ou 403
      // em qualquer lugar, o link não volta a valer.
      if (r.status === null) return "autenticacao";
      if (r.status === 403 || !destino.daApi) await marcarTentado(a.id);
      return null;
    }
    if (r.classe === "recusado") await marcarTentado(a.id);
    return null; // `servidor`: pendente.
  }
  // Quem decide o tipo são os bytes (uma página HTML de login no lugar do PDF é recusada).
  const tipo = tipoPelosBytes(r.bytes);
  if (!tipo) {
    console.error("Arquivo da reserva com tipo não aceito");
    await marcarTentado(a.id);
    return null;
  }
  const caminho = `reserva_operadora/${vinculoId}/${randomUUID()}`;
  const subido = await subirObjeto(caminho, r.bytes, tipo, { prazoAte });
  if (!subido.ok) return null; // Storage fora ou prazo vencido: pendente.
  try {
    const gravados = await db
      .update(reservasOperadoraArquivos)
      .set({ caminho, mime: tipo, tamanho: r.bytes.byteLength, baixadoEm: new Date() })
      .where(pendente(a.id))
      .returning({ id: reservasOperadoraArquivos.id });
    // Outra cópia (cron × vínculo) já gravou: o objeto subido aqui sobra. A limpeza não segura quem tem prazo
    // (`removerObjeto` não lança).
    if (gravados.length === 0) void removerObjeto(caminho);
  } catch (e) {
    console.error("Falha ao gravar o arquivo copiado da reserva", { code: codigoDe(e) });
    void removerObjeto(caminho); // banco fora: pendente.
  }
  return null;
}

/**
 * Copia os arquivos do vínculo pendentes (`caminho` e `baixado_em` nulos), um por vez. `prazoAte`: não começa outro
 * arquivo depois dele, e o envio ao Storage também acaba nele. Nunca lança.
 */
export async function copiarArquivosPendentes(
  vinculoId: string,
  cliente: ClienteInfotera,
  opcoes: { prazoAte?: number } = {},
): Promise<{ parada: ParadaDaCopia }> {
  const { prazoAte } = opcoes;
  const semTempo = () => prazoAte !== undefined && Date.now() >= prazoAte;
  let pendentes: { id: string; urlOrigem: string }[];
  try {
    pendentes = await db
      .select({ id: reservasOperadoraArquivos.id, urlOrigem: reservasOperadoraArquivos.urlOrigem })
      .from(reservasOperadoraArquivos)
      .where(
        and(
          eq(reservasOperadoraArquivos.reservaOperadoraId, vinculoId),
          // Linha fora da lista só guarda a classificação da URL: não é copiada.
          eq(reservasOperadoraArquivos.foraDaLista, false),
          isNull(reservasOperadoraArquivos.caminho),
          isNull(reservasOperadoraArquivos.baixadoEm),
        ),
      )
      .orderBy(reservasOperadoraArquivos.criadoEm, reservasOperadoraArquivos.id);
  } catch (e) {
    console.error("Falha ao listar os arquivos pendentes da reserva", { code: codigoDe(e) });
    return { parada: null };
  }
  for (const a of pendentes) {
    if (semTempo()) return { parada: "prazo" };
    try {
      const parada = await copiarUm(vinculoId, a, cliente, prazoAte);
      // A chamada cortada pelo prazo volta como `rede`: aí quem parou foi o prazo. E o prazo pode vencer no envio ao
      // Storage do último arquivo (o arquivo fica pendente): também é parada por prazo, não "foi até o fim".
      if (parada) return { parada: semTempo() ? "prazo" : parada };
      if (semTempo()) return { parada: "prazo" };
    } catch (e) {
      // Erro inesperado: pendente (a próxima consulta tenta de novo).
      console.error("Falha ao copiar o arquivo da reserva", { code: codigoDe(e) });
    }
  }
  return { parada: null };
}

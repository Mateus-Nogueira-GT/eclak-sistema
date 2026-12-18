import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { tipoPelosBytes } from "@/domain/anexos";
import { db } from "@/server/db/client";
import { reservasOperadoraArquivos } from "@/server/db/schema";
import type { clienteInfotera } from "@/server/integracoes/infotera";
import { removerObjeto, subirObjeto } from "@/server/storage";

// Cópia dos arquivos da reserva (voucher, confirmação...) para o bucket privado `anexos`, em
// `reserva_operadora/<vínculo>/<uuid>`. Sempre FORA de transação (baixa da operadora e sobe no Storage). Uma falha
// marca só `baixado_em` ("tentado"; `caminho` fica nulo e a tela oferece "Abrir na operadora") e nunca desfaz o
// vínculo. Nada aqui lança, e nenhuma URL de arquivo vai para log.

type ClienteInfotera = ReturnType<typeof clienteInfotera>;

const codigoDe = (e: unknown): string => {
  const x = e as { code?: string; cause?: { code?: string } } | null;
  return x?.cause?.code ?? x?.code ?? "desconhecido";
};

const pendente = (id: string) =>
  and(eq(reservasOperadoraArquivos.id, id), isNull(reservasOperadoraArquivos.caminho), isNull(reservasOperadoraArquivos.baixadoEm));

/** Marca como tentado (só se ainda pendente: outra cópia pode ter terminado no meio tempo). */
async function marcarTentado(id: string): Promise<void> {
  try {
    await db.update(reservasOperadoraArquivos).set({ baixadoEm: new Date() }).where(pendente(id));
  } catch (e) {
    console.error("Falha ao marcar o arquivo da reserva como tentado", { code: codigoDe(e) });
  }
}

async function copiarUm(vinculoId: string, a: { id: string; urlOrigem: string }, cliente: ClienteInfotera): Promise<void> {
  const r = await cliente.baixarArquivo(a.urlOrigem);
  if (!r.ok) {
    console.error("Arquivo da reserva não baixado", { classe: r.classe, status: r.status });
    return marcarTentado(a.id);
  }
  // Quem decide o tipo são os bytes (uma página HTML de login no lugar do PDF é recusada).
  const tipo = tipoPelosBytes(r.bytes);
  if (!tipo) {
    console.error("Arquivo da reserva com tipo não aceito");
    return marcarTentado(a.id);
  }
  const caminho = `reserva_operadora/${vinculoId}/${randomUUID()}`;
  const subido = await subirObjeto(caminho, r.bytes, tipo);
  if (!subido.ok) return marcarTentado(a.id);
  try {
    const gravados = await db
      .update(reservasOperadoraArquivos)
      .set({ caminho, mime: tipo, tamanho: r.bytes.byteLength, baixadoEm: new Date() })
      .where(pendente(a.id))
      .returning({ id: reservasOperadoraArquivos.id });
    // Outra cópia (cron × vínculo) já gravou: o objeto subido aqui sobra.
    if (gravados.length === 0) await removerObjeto(caminho);
  } catch (e) {
    console.error("Falha ao gravar o arquivo copiado da reserva", { code: codigoDe(e) });
    await removerObjeto(caminho);
    await marcarTentado(a.id);
  }
}

/** Copia os arquivos do vínculo ainda não tentados (`caminho` e `baixado_em` nulos), um por vez. Nunca lança. */
export async function copiarArquivosPendentes(vinculoId: string, cliente: ClienteInfotera): Promise<void> {
  let pendentes: { id: string; urlOrigem: string }[];
  try {
    pendentes = await db
      .select({ id: reservasOperadoraArquivos.id, urlOrigem: reservasOperadoraArquivos.urlOrigem })
      .from(reservasOperadoraArquivos)
      .where(
        and(
          eq(reservasOperadoraArquivos.reservaOperadoraId, vinculoId),
          isNull(reservasOperadoraArquivos.caminho),
          isNull(reservasOperadoraArquivos.baixadoEm),
        ),
      )
      .orderBy(reservasOperadoraArquivos.criadoEm, reservasOperadoraArquivos.id);
  } catch (e) {
    console.error("Falha ao listar os arquivos pendentes da reserva", { code: codigoDe(e) });
    return;
  }
  for (const a of pendentes) {
    try {
      await copiarUm(vinculoId, a, cliente);
    } catch (e) {
      console.error("Falha ao copiar o arquivo da reserva", { code: codigoDe(e) });
      await marcarTentado(a.id);
    }
  }
}

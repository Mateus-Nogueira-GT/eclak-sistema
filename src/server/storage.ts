import "server-only";
import { supabaseAdmin } from "@/server/supabase";
import type { TipoAnexo } from "@/domain/anexos";

// Supabase Storage, só no servidor e só pela service role (nenhuma política em storage.objects). O bucket privado
// `anexos` nasce na migração 0028 (INSERT em storage.buckets, idempotente).
export const BUCKET_ANEXOS = "anexos";

/** Validade da URL assinada de download, em segundos. */
export const VALIDADE_LINK_S = 60;

const bucket = () => supabaseAdmin().storage.from(BUCKET_ANEXOS);

/** Sobe o arquivo; o `contentType` é o tipo reconhecido pelos bytes (o bucket recusa outros). */
export async function subirObjeto(
  caminho: string,
  bytes: Uint8Array,
  tipo: TipoAnexo,
  opcoes: { prazoAte?: number } = {},
): Promise<{ ok: true } | { ok: false }> {
  // Com o prazo já vencido, o envio nem começa (não fica chamada em andamento depois de quem chamou ter terminado).
  if (opcoes.prazoAte !== undefined && Date.now() >= opcoes.prazoAte) {
    console.error("Falha ao subir o anexo no Storage", { code: "prazo" });
    return { ok: false };
  }
  const envio = bucket()
    .upload(caminho, bytes, { contentType: tipo, upsert: false })
    .then(
      (r) => r.error,
      (e: unknown) => (e instanceof Error ? e : new Error("upload")),
    );
  let error: Awaited<typeof envio>;
  if (opcoes.prazoAte === undefined) {
    error = await envio;
  } else {
    // `prazoAte`: quem chama tem hora para acabar (o lote do cron). O cliente do Storage não cancela um envio; passado
    // o prazo, a espera acaba aqui e, se o envio terminar depois, o objeto é removido (ninguém gravou o caminho).
    let relogio: ReturnType<typeof setTimeout> | undefined;
    const prazo = new Promise<"prazo">((r) => (relogio = setTimeout(() => r("prazo"), Math.max(0, opcoes.prazoAte! - Date.now()))));
    const primeiro = await Promise.race([envio, prazo]);
    clearTimeout(relogio);
    if (primeiro === "prazo") {
      void envio.then((erro) => (erro ? undefined : removerObjeto(caminho)));
      console.error("Falha ao subir o anexo no Storage", { code: "prazo" });
      return { ok: false };
    }
    error = primeiro;
  }
  if (error) {
    console.error("Falha ao subir o anexo no Storage", { code: (error as { statusCode?: string }).statusCode ?? error.name });
    return { ok: false };
  }
  return { ok: true };
}

/** Remove o objeto do bucket; devolve `{ ok: false }` se o Storage falhar para permitir nova tentativa. */
export async function removerObjeto(caminho: string): Promise<{ ok: true } | { ok: false }> {
  try {
    const { error } = await bucket().remove([caminho]);
    if (error) {
      console.error("Falha ao remover o anexo do Storage", {
        code: (error as { statusCode?: string }).statusCode ?? error.name,
      });
      return { ok: false };
    }
    return { ok: true };
  } catch (e) {
    console.error("Falha ao remover o anexo do Storage", {
      code: (e as { code?: string; name?: string } | null)?.code ?? (e as { name?: string } | null)?.name ?? "desconhecido",
    });
    return { ok: false };
  }
}

/** URL assinada de download (60 s). */
export async function linkAssinado(caminho: string): Promise<string | null> {
  const { data, error } = await bucket().createSignedUrl(caminho, VALIDADE_LINK_S);
  if (error || !data) {
    console.error("Falha ao assinar o link do anexo", { code: (error as { statusCode?: string } | null)?.statusCode ?? error?.name });
    return null;
  }
  return data.signedUrl;
}

/** Baixa os bytes de um objeto do bucket `anexos`; devolve `null` se não existir ou falhar. */
export async function baixarObjeto(caminho: string): Promise<Uint8Array | null> {
  const { data, error } = await bucket().download(caminho);
  if (error || !data) {
    console.error("Falha ao baixar o anexo do Storage", { code: (error as { statusCode?: string } | null)?.statusCode ?? error?.name });
    return null;
  }
  return new Uint8Array(await data.arrayBuffer());
}

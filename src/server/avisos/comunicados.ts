import "server-only";
import { eq } from "drizzle-orm";
import { recebe, type ComunicadoEntrada, type Setor } from "@/domain/avisos";
import { registrarAuditoria } from "@/server/auditoria";
import type { UsuarioAtual } from "@/server/auth";
import type { Transacao } from "@/server/db/client";
import { avisosComunicados } from "@/server/db/schema";
import { falha, type Falha, type Ok } from "@/server/financeiro/baixas-viagem";

// Núcleo transacional e cache de avisos/comunicados (server-only), compartilhado entre `src/server/actions/avisos.ts`
// e as ações do chat (`src/server/ia/acoes-sistema.ts` / `src/server/actions/chat-acoes.ts`).

const OK: Ok = { ok: true };
const AVISO_NAO_ENCONTRADO = falha("Aviso não encontrado");
const JA_RESOLVIDO = falha("Este aviso já foi resolvido");

/**
 * Contador do topo: o resultado por pessoa vale 60 s (spec §14). Qualquer gravação limpa tudo (a dispensa e o comunicado
 * valem para todos do setor) e avança a geração: um cálculo começado antes da limpeza não é guardado.
 */
const CACHE_MS = 60_000;
const contagens = new Map<string, { valor: number; ate: number }>();
let geracao = 0;

export function invalidarCacheAvisos(): void {
  geracao += 1;
  contagens.clear();
}

export function geracaoCacheAvisos(): number {
  return geracao;
}

export function lerCacheAvisos(usuarioId: string, agora: number): number | null {
  const guardado = contagens.get(usuarioId);
  if (guardado && guardado.ate > agora) return guardado.valor;
  if (guardado) contagens.delete(usuarioId);
  return null;
}

export function gravarCacheAvisos(usuarioId: string, valor: number, geracaoInicio: number, agora: number): void {
  if (geracao === geracaoInicio) contagens.set(usuarioId, { valor, ate: agora + CACHE_MS });
}

export type ComunicadoValidado = { setor: Setor; texto: string; passo: string | null };

/** Cria comunicado para um setor e audita na mesma transação. */
export async function criarComunicadoNa(
  tx: Transacao,
  usuarioId: string,
  dados: ComunicadoValidado | (ComunicadoEntrada & { passo: string | null }),
): Promise<{ id: string }> {
  const [c] = await tx
    .insert(avisosComunicados)
    .values({ setor: dados.setor, texto: dados.texto, passo: dados.passo, criadoPor: usuarioId })
    .returning();
  await registrarAuditoria(tx, {
    usuarioId,
    tabela: "avisos_comunicados",
    registroId: c.id,
    acao: "criar",
    depois: c,
  });
  return { id: c.id };
}

/** Resolve o comunicado: quem recebe o setor ou quem criou. Audita na mesma transação. */
export async function resolverComunicadoNa(
  tx: Transacao,
  usuario: Pick<UsuarioAtual, "id" | "perfil">,
  id: string,
): Promise<Ok | Falha> {
  const [c] = await tx.select().from(avisosComunicados).where(eq(avisosComunicados.id, id)).for("update");
  if (!c || (c.criadoPor !== usuario.id && !recebe(usuario.perfil, c.setor as Setor))) return AVISO_NAO_ENCONTRADO;
  if (c.resolvidoEm) return JA_RESOLVIDO;
  const [depois] = await tx
    .update(avisosComunicados)
    .set({ resolvidoPor: usuario.id, resolvidoEm: new Date() })
    .where(eq(avisosComunicados.id, id))
    .returning();
  await registrarAuditoria(tx, {
    usuarioId: usuario.id,
    tabela: "avisos_comunicados",
    registroId: c.id,
    acao: "alterar",
    antes: c,
    depois,
  });
  return OK;
}

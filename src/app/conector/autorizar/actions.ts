"use server";

import { redirect } from "next/navigation";
import { PERFIS_CONECTOR } from "@/domain/conector";
import { registrarAuditoria } from "@/server/auditoria";
import { usuarioAtual, type UsuarioAtual } from "@/server/auth";
import { emitirCodigo, recusarPedido, validarPedido, type PedidoAutorizacao } from "@/server/conector/oauth";
import { db } from "@/server/db/client";
import { configConector } from "@/server/integracoes/config";

export type EstadoConsentimento = { erro: string } | null;

const INVALIDO = "Pedido de conexão inválido. Volte ao Claude e tente conectar de novo.";

// As duas ações recebem a query string crua da página e a revalidam aqui: só o `pedido` devolvido por `validarPedido`
// segue adiante. Nunca se monta um pedido a partir de campos do formulário.
async function pedidoDoUsuario(
  params: string,
): Promise<{ usuario: UsuarioAtual; pedido: PedidoAutorizacao } | { retorno: EstadoConsentimento } | { url: string }> {
  const cfg = configConector();
  if (!cfg) return { retorno: { erro: "Conector desligado" } };
  const usuario = await usuarioAtual();
  if (!usuario || !(PERFIS_CONECTOR as readonly string[]).includes(usuario.perfil)) {
    return { retorno: { erro: "Sem permissão" } };
  }
  const v = await validarPedido(new URLSearchParams(params), cfg);
  if (v.ok) return { usuario, pedido: v.pedido };
  return v.redirecionavel ? { url: v.url } : { retorno: { erro: INVALIDO } };
}

export async function autorizarConector(params: string): Promise<EstadoConsentimento> {
  const r = await pedidoDoUsuario(params);
  if ("retorno" in r) return r.retorno;
  if ("url" in r) redirect(r.url);
  redirect(await emitirCodigo(r.usuario, r.pedido));
}

export async function recusarConector(params: string): Promise<EstadoConsentimento> {
  const r = await pedidoDoUsuario(params);
  if ("retorno" in r) return r.retorno;
  if ("url" in r) redirect(r.url);
  const { usuario, pedido } = r;
  await db.transaction((tx) =>
    registrarAuditoria(tx, {
      usuarioId: usuario.id,
      tabela: "conector_clientes",
      registroId: pedido.clienteId,
      acao: "alterar",
      depois: { decisao: "recusada" },
    }),
  );
  redirect(recusarPedido(pedido));
}

import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { eq } from "drizzle-orm";
import { cache } from "react";
import type { Filial, Perfil } from "@/domain/perfis";
import { db } from "@/server/db/client";
import { usuarios } from "@/server/db/schema";
import { supabaseServidor } from "@/server/supabase";

export type UsuarioAtual = {
  id: string;
  nome: string;
  email: string;
  perfil: Perfil;
  filial: Filial;
};

export class ErroAcesso extends Error {
  constructor() {
    super("Sem permissão");
    this.name = "ErroAcesso";
  }
}

/** Relê a linha de `usuarios` no banco. `null` se não existe ou está inativo. */
export async function usuarioAtivoPorId(id: string): Promise<UsuarioAtual | null> {
  const [u] = await db
    .select({
      id: usuarios.id,
      nome: usuarios.nome,
      email: usuarios.email,
      perfil: usuarios.perfil,
      filial: usuarios.filial,
      ativo: usuarios.ativo,
    })
    .from(usuarios)
    .where(eq(usuarios.id, id))
    .limit(1);
  if (!u || !u.ativo) return null;
  return { id: u.id, nome: u.nome, email: u.email, perfil: u.perfil, filial: u.filial };
}

async function resolverUsuarioAtual(): Promise<UsuarioAtual | null> {
  const supabase = await supabaseServidor();
  // getUser valida o token no servidor de Auth; getSession só leria o cookie.
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return usuarioAtivoPorId(data.user.id);
}

// `cache` dedupe só dentro de uma renderização; fora dela (testes, actions) relê sempre.
const memo: <T extends () => Promise<unknown>>(fn: T) => T =
  typeof cache === "function" ? cache : (fn) => fn;

export const usuarioAtual: () => Promise<UsuarioAtual | null> = memo(resolverUsuarioAtual);

function conferirPerfil(u: UsuarioAtual | null, perfis: Perfil[]): UsuarioAtual {
  if (!u) throw new ErroAcesso();
  const permitido = perfis.length ? perfis.includes(u.perfil) : u.perfil !== "roteiros";
  if (!permitido) throw new ErroAcesso();
  return u;
}

/**
 * Telas e queries: usuário logado (sem lista, exige um perfil geral). Usa o memo por requisição de `usuarioAtual`,
 * então várias queries da mesma renderização não validam o token de novo; fora da renderização relê sempre.
 */
export async function exigirPerfil(...perfis: Perfil[]): Promise<UsuarioAtual> {
  return conferirPerfil(usuarioDaAction.getStore() ?? (await usuarioAtual()), perfis);
}

/**
 * Usuário que a action já validou na entrada (`comPerfil`). Fora de render o `cache` do React não vale, então cada
 * `exigirPerfil` das queries chamadas pela action ia de novo ao Auth (o contador de avisos fazia uns 10 `getUser` por
 * consulta) e uma falha passageira do Auth no meio virava "Sem permissão" lançado, sem tratamento (erro 500).
 */
const usuarioDaAction = new AsyncLocalStorage<UsuarioAtual>();

/** Roda `fn` com `usuario` (já validado) valendo para os `exigirPerfil` de dentro. O perfil continua conferido. */
export function comUsuarioValidado<T>(usuario: UsuarioAtual, fn: () => Promise<T>): Promise<T> {
  return usuarioDaAction.run(usuario, fn);
}

/** Actions (`comPerfil`): relê sempre o token e a linha de `usuarios`, sem memo. */
export async function exigirPerfilSemMemo(...perfis: Perfil[]): Promise<UsuarioAtual> {
  return conferirPerfil(await resolverUsuarioAtual(), perfis);
}

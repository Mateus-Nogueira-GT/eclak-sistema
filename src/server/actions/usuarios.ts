"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { filialUnica, PERFIS_VALORES, type Filial, type Perfil } from "@/domain/perfis";
import { comPerfil, ehUuid } from "@/server/acesso";
import { registrarAuditoria } from "@/server/auditoria";
import { db } from "@/server/db/client";
import { usuarios } from "@/server/db/schema";
import { urlConfirmacao } from "@/server/site";
import { supabaseAdmin } from "@/server/supabase";

type Resultado<T = object> = ({ ok: true } & T) | { ok: false; erro: string };

class ErroNegocio extends Error {}

const MSG_ULTIMO_DIRETOR = "É preciso manter pelo menos um Diretor ativo";
const MSG_DUPLICADO = "Já existe um usuário com este e-mail";
const RE_JA_REGISTRADO = /already (been )?registered|already exists/i;

type TipoLink = "invite" | "recovery";

/**
 * Link de acesso que o Diretor copia e envia à pessoa (sem e-mail). É uma credencial: só volta ao Diretor e nunca
 * vai para banco, auditoria nem log. Mesmo destino dos modelos de e-mail (`/auth/confirmar`).
 * Não exportada: neste arquivo "use server" toda exportação vira endpoint.
 */
function linkDeAcesso(hashedToken: string, tipo: TipoLink): string {
  return `${urlConfirmacao()}?token_hash=${encodeURIComponent(hashedToken)}&type=${tipo}`;
}

/** Gera o token pelo Supabase sem enviar e-mail. No convite, cria o usuário de auth (ou reaproveita o pendente). */
async function gerarToken(tipo: TipoLink, email: string) {
  const { data, error } = await supabaseAdmin().auth.admin.generateLink({
    type: tipo,
    email,
    options: { redirectTo: urlConfirmacao() },
  });
  const token = data?.properties?.hashed_token;
  if (error || !token) {
    return { ok: false as const, error, jaRegistrado: RE_JA_REGISTRADO.test(error?.message ?? "") };
  }
  return { ok: true as const, token, userId: data.user?.id ?? null };
}

const esquemaNovo = z.object({
  nome: z.string({ error: "Informe o nome" }).trim().min(1, "Informe o nome"),
  email: z
    .string({ error: "E-mail inválido" })
    .trim()
    .toLowerCase()
    .pipe(z.email("E-mail inválido")),
  perfil: z.enum(PERFIS_VALORES, { error: "Nível de acesso inválido" }),
  filial: filialUnica,
});

const esquemaAlterar = z.object({
  id: z.uuid("Usuário inválido"),
  dados: z.object({
    perfil: z.enum(PERFIS_VALORES, { error: "Nível de acesso inválido" }).optional(),
    filial: z.unknown().optional().transform(() => undefined),
    ativo: z.boolean({ error: "Situação inválida" }).optional(),
  }),
});

export async function criarUsuario(dados: {
  nome: string;
  email: string;
  perfil: Perfil;
  /** Ignorada: a ECLAK tem uma filial só (revisão 11/12/2026). */
  filial?: Filial;
}): Promise<Resultado<{ id: string; link: string }>> {
  return comPerfil(["diretor"], (diretor) => criar(diretor.id, dados));
}

async function criar(
  diretorId: string,
  dados: unknown,
): Promise<Resultado<{ id: string; link: string }>> {
  const p = esquemaNovo.safeParse(dados);
  if (!p.success) return { ok: false, erro: p.error.issues[0].message };
  const { nome, email, perfil, filial } = p.data;

  const [existente] = await db
    .select({ id: usuarios.id })
    .from(usuarios)
    .where(sql`lower(${usuarios.email}) = ${email}`)
    .limit(1);
  if (existente) return { ok: false, erro: MSG_DUPLICADO };

  const admin = supabaseAdmin();
  const convite = await gerarToken("invite", email);
  if (!convite.ok || !convite.userId) {
    if (!convite.ok && !convite.jaRegistrado) {
      console.error("Falha ao gerar o convite", { status: convite.error?.status ?? null });
    }
    return {
      ok: false,
      erro:
        !convite.ok && convite.jaRegistrado
          ? MSG_DUPLICADO
          : "Não foi possível gerar o convite. Tente novamente",
    };
  }
  const id = convite.userId;

  try {
    await db.transaction(async (tx) => {
      const [linha] = await tx
        .insert(usuarios)
        .values({ id, nome, email, perfil, filial, ativo: true })
        .returning({
          id: usuarios.id,
          nome: usuarios.nome,
          email: usuarios.email,
          perfil: usuarios.perfil,
          filial: usuarios.filial,
          ativo: usuarios.ativo,
        });
      await registrarAuditoria(tx, {
        usuarioId: diretorId,
        tabela: "usuarios",
        registroId: id,
        acao: "criar",
        depois: linha,
      });
    });
  } catch (e) {
    // Compensação: só apaga o usuário de auth se nenhuma linha de `usuarios` o referencia
    // (o link de convite devolve o usuário existente quando o e-mail já foi convidado).
    const [linha] = await db
      .select({ id: usuarios.id })
      .from(usuarios)
      .where(eq(usuarios.id, id))
      .limit(1)
      .catch(() => []);
    if (linha) return { ok: false, erro: MSG_DUPLICADO };
    try {
      await admin.auth.admin.deleteUser(id);
    } catch (e2) {
      console.error("Falha ao remover usuário de auth na compensação", id, e2);
    }
    if (typeof e === "object" && e && "code" in e && e.code === "23505") {
      return { ok: false, erro: MSG_DUPLICADO };
    }
    return { ok: false, erro: "Não foi possível salvar o usuário. Tente novamente" };
  }

  revalidatePath("/admin/usuarios");
  return { ok: true, id, link: linkDeAcesso(convite.token, "invite") };
}

export async function alterarUsuario(
  id: string,
  dados: { perfil?: Perfil; filial?: Filial; ativo?: boolean },
): Promise<Resultado> {
  return comPerfil(["diretor"], (diretor) => alterar(diretor.id, id, dados));
}

async function alterar(diretorId: string, id: string, dados: unknown): Promise<Resultado> {
  const p = esquemaAlterar.safeParse({ id, dados });
  if (!p.success) return { ok: false, erro: p.error.issues[0].message };
  const alvoId = p.data.id;
  const mud = p.data.dados;

  try {
    await db.transaction(async (tx) => {
      // Trava todos os Diretores ativos: duas alterações concorrentes se serializam aqui.
      const diretores = await tx
        .select({ id: usuarios.id })
        .from(usuarios)
        .where(and(eq(usuarios.perfil, "diretor"), eq(usuarios.ativo, true)))
        .orderBy(usuarios.id)
        .for("update");
      const [antes] = await tx.select().from(usuarios).where(eq(usuarios.id, alvoId)).for("update");
      if (!antes) throw new ErroNegocio("Usuário não encontrado");

      const depois = {
        perfil: mud.perfil ?? antes.perfil,
        filial: mud.filial ?? antes.filial,
        ativo: mud.ativo ?? antes.ativo,
      };
      if (
        depois.perfil === antes.perfil &&
        depois.filial === antes.filial &&
        depois.ativo === antes.ativo
      ) {
        return;
      }

      const eraDiretorAtivo = antes.perfil === "diretor" && antes.ativo;
      const continua = depois.perfil === "diretor" && depois.ativo;
      if (eraDiretorAtivo && !continua && diretores.length <= 1) {
        throw new ErroNegocio(MSG_ULTIMO_DIRETOR);
      }

      await tx
        .update(usuarios)
        .set({ ...depois, atualizadoEm: new Date() })
        .where(eq(usuarios.id, alvoId));
      await registrarAuditoria(tx, {
        usuarioId: diretorId,
        tabela: "usuarios",
        registroId: alvoId,
        acao: antes.ativo && !depois.ativo ? "desativar" : "alterar",
        antes: { perfil: antes.perfil, filial: antes.filial, ativo: antes.ativo },
        depois,
      });
    });
  } catch (e) {
    if (e instanceof ErroNegocio) return { ok: false, erro: e.message };
    throw e;
  }

  revalidatePath("/admin/usuarios");
  return { ok: true };
}

/** Dados do alvo para gerar um link: ativo, existente em `usuarios` e em auth. */
async function alvoDoLink(id: string) {
  const naoEncontrado = { ok: false as const, erro: "Usuário não encontrado" };
  if (!ehUuid(id)) return naoEncontrado;
  const [alvo] = await db
    .select({ id: usuarios.id, email: usuarios.email, ativo: usuarios.ativo })
    .from(usuarios)
    .where(eq(usuarios.id, id))
    .limit(1);
  if (!alvo) return naoEncontrado;
  if (!alvo.ativo) return { ok: false as const, erro: "Usuário desativado" };
  const { data, error } = await supabaseAdmin().auth.admin.getUserById(id);
  if (error || !data.user) return naoEncontrado;
  return { ok: true as const, email: alvo.email, jaEntrou: Boolean(data.user.last_sign_in_at) };
}

/** Registra na auditoria só que um link foi gerado (o link nunca é gravado). */
async function auditarLink(diretorId: string, id: string, depois: Record<string, Date>) {
  try {
    await db.transaction(async (tx) => {
      await registrarAuditoria(tx, {
        usuarioId: diretorId,
        tabela: "usuarios",
        registroId: id,
        acao: "alterar",
        depois,
      });
    });
  } catch (e) {
    const x = e as { code?: string; cause?: { code?: string } } | null;
    console.error("Falha ao auditar a geração do link", { code: x?.cause?.code ?? x?.code });
    throw new Error("Falha ao registrar a geração do link");
  }
}

/**
 * "Gerar novo link de convite" para quem nunca entrou no sistema (o link anterior pode ter expirado). Só o Diretor.
 * Se o e-mail já foi confirmado sem nunca ter havido login, o Supabase recusa o convite e sai um link de nova senha.
 */
export async function reenviarConvite(id: string): Promise<Resultado<{ link: string }>> {
  return comPerfil(["diretor"], (diretor) => reenviar(diretor.id, id));
}

async function reenviar(diretorId: string, id: string): Promise<Resultado<{ link: string }>> {
  const alvo = await alvoDoLink(id);
  if (!alvo.ok) return alvo;
  if (alvo.jaEntrou) return { ok: false, erro: "Este usuário já entrou no sistema" };

  let tipo: TipoLink = "invite";
  let gerado = await gerarToken("invite", alvo.email);
  if (!gerado.ok && gerado.jaRegistrado) {
    tipo = "recovery";
    gerado = await gerarToken("recovery", alvo.email);
  }
  if (!gerado.ok) {
    console.error("Falha ao gerar novo link de convite", { status: gerado.error?.status ?? null });
    return { ok: false, erro: "Não foi possível gerar o link. Tente novamente" };
  }

  await auditarLink(diretorId, id, { conviteReenviadoEm: new Date() });
  revalidatePath("/admin/usuarios");
  return { ok: true, link: linkDeAcesso(gerado.token, tipo) };
}

/** "Gerar link de nova senha" (`type=recovery`) para um usuário ativo. Só o Diretor. */
export async function gerarLinkNovaSenha(id: string): Promise<Resultado<{ link: string }>> {
  return comPerfil(["diretor"], (diretor) => gerarNovaSenha(diretor.id, id));
}

async function gerarNovaSenha(diretorId: string, id: string): Promise<Resultado<{ link: string }>> {
  const alvo = await alvoDoLink(id);
  if (!alvo.ok) return alvo;

  const gerado = await gerarToken("recovery", alvo.email);
  if (!gerado.ok) {
    console.error("Falha ao gerar link de nova senha", { status: gerado.error?.status ?? null });
    return { ok: false, erro: "Não foi possível gerar o link. Tente novamente" };
  }

  await auditarLink(diretorId, id, { linkNovaSenhaGeradoEm: new Date() });
  return { ok: true, link: linkDeAcesso(gerado.token, "recovery") };
}

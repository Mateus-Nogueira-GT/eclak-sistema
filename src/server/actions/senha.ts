"use server";

import { redirect } from "next/navigation";
import { PERFIS_VALORES } from "@/domain/perfis";
import { comPerfil } from "@/server/acesso";
import { supabaseServidor } from "@/server/supabase";

export type EstadoSenha = { erro: string | null };

/** Define a senha do usuário logado (depois do link de convite ou de redefinição). */
export async function definirSenha(_: EstadoSenha, form: FormData): Promise<EstadoSenha> {
  const r = await comPerfil([...PERFIS_VALORES], async (): Promise<EstadoSenha> => {
    const senha = String(form.get("senha") ?? "");
    const confirmacao = String(form.get("confirmacao") ?? "");
    if (senha.length < 8) return { erro: "A senha precisa ter pelo menos 8 caracteres" };
    if (senha !== confirmacao) return { erro: "As senhas não conferem" };

    const supabase = await supabaseServidor();
    const { error } = await supabase.auth.updateUser({ password: senha });
    if (error) {
      return {
        erro:
          error.code === "same_password"
            ? "A nova senha precisa ser diferente da atual"
            : "Não foi possível salvar a senha. Tente novamente",
      };
    }
    // Revoga sessões em outros dispositivos após a troca/redefinição da senha.
    await supabase.auth.signOut({ scope: "others" }).catch(() => {});
    return { erro: null };
  });
  if ("ok" in r) return { erro: r.erro };
  if (r.erro) return r;
  redirect("/");
}

import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { supabaseAdmin } from "@/server/supabase";
import { GET as abrirLink, POST as confirmarLink } from "@/app/auth/confirmar/route";
import { definirSenha } from "@/server/actions/senha";
import { anonClient, comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";

function form(campos: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(campos)) f.set(k, v);
  return f;
}

async function tokenDe(type: "invite" | "recovery", email: string) {
  const { data, error } = await supabaseAdmin().auth.admin.generateLink({ type, email });
  expect(error).toBeNull();
  return data.properties!.hashed_token;
}

describe("link do e-mail -> definir senha -> entrar", () => {
  beforeEach(limparBanco);

  it("convite: verifyOtp, troca de senha e login com a senha nova", async () => {
    const email = `convite-${randomUUID()}@eclak.test`;
    const token_hash = await tokenDe("invite", email);
    const c = anonClient();
    const v = await c.auth.verifyOtp({ type: "invite", token_hash });
    expect(v.error).toBeNull();
    expect(v.data.session).not.toBeNull();
    const u = await c.auth.updateUser({ password: "senha-nova-123" });
    expect(u.error).toBeNull();
    const login = await anonClient().auth.signInWithPassword({ email, password: "senha-nova-123" });
    expect(login.error).toBeNull();
  });

  it("recuperação: verifyOtp, troca de senha e login com a senha nova", async () => {
    const t = await criarUsuarioTeste("consultor");
    const token_hash = await tokenDe("recovery", t.email);
    const c = anonClient();
    expect((await c.auth.verifyOtp({ type: "recovery", token_hash })).error).toBeNull();
    expect((await c.auth.updateUser({ password: "outra-senha-456" })).error).toBeNull();
    const login = await anonClient().auth.signInWithPassword({
      email: t.email,
      password: "outra-senha-456",
    });
    expect(login.error).toBeNull();
    const antiga = await anonClient().auth.signInWithPassword({ email: t.email, password: t.senha });
    expect(antiga.error).not.toBeNull();
  });
});

describe("rota /auth/confirmar", () => {
  beforeEach(limparBanco);
  const BASE = "http://localhost:3000";
  const abrir = (q: string, base = BASE) => abrirLink(new NextRequest(`${base}/auth/confirmar${q}`));
  const clicar = (campos: Record<string, string>, base = BASE) =>
    confirmarLink(new NextRequest(`${base}/auth/confirmar`, { method: "POST", body: form(campos) }));

  it("GET só mostra a página com o botão: não valida nem gasta o token", async () => {
    const token = await tokenDe("invite", `pagina-${randomUUID()}@eclak.test`);
    const r = await abrir(`?token_hash=${token}&type=invite`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("set-cookie")).toBeNull();
    const html = await r.text();
    expect(html).toContain("Criar minha senha");
    expect(html).toMatch(/<form[^>]*method="post"/);
    expect(html).toContain(`name="token_hash" value="${token}"`);
    expect(html).toContain('name="type" value="invite"');
  });

  it("prévia do WhatsApp: GET duas vezes e depois o POST ainda leva a /definir-senha", async () => {
    const token = await tokenDe("invite", `previa-${randomUUID()}@eclak.test`);
    expect((await abrir(`?token_hash=${token}&type=invite`)).status).toBe(200);
    expect((await abrir(`?token_hash=${token}&type=invite`)).status).toBe(200);
    const r = await clicar({ token_hash: token, type: "invite" });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/definir-senha");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });

  it("POST com token válido de recuperação leva a /definir-senha", async () => {
    const t = await criarUsuarioTeste("consultor");
    const token = await tokenDe("recovery", t.email);
    const r = await clicar({ token_hash: token, type: "recovery" });
    expect(r.headers.get("location")).toBe("/definir-senha");
  });

  it.each(["?type=invite", "?token_hash=abc&type=signup", "?token_hash=abc", ""])(
    "GET com link malformado (%s) volta para /login?erro=link",
    async (q) => {
      const r = await abrir(q);
      expect(r.status).toBe(303);
      expect(r.headers.get("location")).toBe("/login?erro=link");
    },
  );

  it("GET escapa o token na página", async () => {
    const r = await abrir(`?token_hash=${encodeURIComponent('"><script>alert(1)</script>')}&type=invite`);
    const html = await r.text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&quot;&gt;&lt;script&gt;");
  });

  it.each([
    { token_hash: "invalido", type: "invite" },
    { type: "invite" },
    { token_hash: "abc", type: "signup" },
    {},
  ])("POST com link inválido (%o) volta para /login?erro=link", async (campos) => {
    const r = await clicar(campos as Record<string, string>);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/login?erro=link");
  });

  it("servidor ligado em 0.0.0.0: Location relativo, sem host", async () => {
    const token = await tokenDe("invite", `bind-${randomUUID()}@eclak.test`);
    const bind = "http://0.0.0.0:3995";
    const ok = await clicar({ token_hash: token, type: "invite" }, bind);
    const erro = await clicar({ token_hash: "x", type: "invite" }, bind);
    const malformado = await abrir("?type=invite", bind);
    expect(ok.headers.get("location")).toBe("/definir-senha");
    for (const r of [ok, erro, malformado]) {
      const loc = r.headers.get("location")!;
      expect(loc.startsWith("/")).toBe(true);
      expect(loc).not.toContain("0.0.0.0");
    }
  });

  it("o mesmo link não serve duas vezes (segundo POST)", async () => {
    const token = await tokenDe("invite", `duas-${randomUUID()}@eclak.test`);
    expect((await clicar({ token_hash: token, type: "invite" })).headers.get("location")).toBe("/definir-senha");
    const r = await clicar({ token_hash: token, type: "invite" });
    expect(r.headers.get("location")).toBe("/login?erro=link");
  });
});

describe("definirSenha", () => {
  beforeEach(limparBanco);
  const inicial = { erro: null };

  it("sem sessão: Sem permissão", async () => {
    const r = await definirSenha(inicial, form({ senha: "12345678", confirmacao: "12345678" }));
    expect(r).toEqual({ erro: "Sem permissão" });
  });

  it("valida tamanho e confirmação", async () => {
    const c = await criarUsuarioTeste("consultor");
    expect(
      await comSessao(c.id, () => definirSenha(inicial, form({ senha: "1234567", confirmacao: "1234567" }))),
    ).toEqual({ erro: "A senha precisa ter pelo menos 8 caracteres" });
    expect(
      await comSessao(c.id, () => definirSenha(inicial, form({ senha: "12345678", confirmacao: "12345679" }))),
    ).toEqual({ erro: "As senhas não conferem" });
  });

  it("senha válida: grava e redireciona para /", async () => {
    const c = await criarUsuarioTeste("consultor");
    const erro = await comSessao(c.id, () =>
      definirSenha(inicial, form({ senha: "senha-valida-1", confirmacao: "senha-valida-1" })),
    ).catch((e) => e);
    expect(String(erro.digest)).toContain("NEXT_REDIRECT");
    expect(String(erro.digest)).toContain(";/;");
    const login = await anonClient().auth.signInWithPassword({ email: c.email, password: "senha-valida-1" });
    expect(login.error).toBeNull();
  });
});

describe("Esqueci minha senha", () => {
  it("o login não pede mais o e-mail: pedirNovaSenha não existe", async () => {
    const mod = await import("@/server/actions/senha");
    expect("pedirNovaSenha" in mod).toBe(false);
  });
});

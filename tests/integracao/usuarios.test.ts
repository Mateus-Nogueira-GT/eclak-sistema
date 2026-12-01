import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { NextRequest } from "next/server";
import { supabaseAdmin } from "@/server/supabase";
import { db } from "@/server/db/client";
import { auditoria, usuarios } from "@/server/db/schema";
import { PERFIS_VALORES } from "@/domain/perfis";
import { GET as abrirLink, POST as confirmarLink } from "@/app/auth/confirmar/route";
import {
  alterarUsuario,
  criarUsuario,
  gerarLinkNovaSenha,
  reenviarConvite,
} from "@/server/actions/usuarios";
import { listarUsuarios } from "@/server/queries/usuarios";
import { anonClient, comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";

const novo = (email: string) => ({
  nome: "Fernanda",
  email,
  perfil: "consultor" as const,
  filial: "Rondonópolis" as const,
});

const SITE = "http://localhost:3999";
const PREFIXO = `${SITE}/auth/confirmar?token_hash=`;
const MAILPIT = "http://127.0.0.1:54324";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/**
 * Abre o link como a pessoa: o GET mostra a página com o botão (sem gastar o token) e o clique em "Criar minha
 * senha" faz o POST com `token_hash` e `type`, que valida e leva a /definir-senha.
 */
async function abrir(link: string) {
  const url = new URL(link);
  const pagina = await abrirLink(new NextRequest(`http://localhost:3000${url.pathname}${url.search}`));
  expect(pagina.status).toBe(200);
  const corpo = new FormData();
  corpo.set("token_hash", url.searchParams.get("token_hash")!);
  corpo.set("type", url.searchParams.get("type")!);
  return confirmarLink(new NextRequest(`http://localhost:3000${url.pathname}`, { method: "POST", body: corpo }));
}

/** Nada da auditoria do usuário contém o token do link. */
async function auditoriaSemLink(registroId: string, link: string) {
  const token = new URL(link).searchParams.get("token_hash")!;
  expect(token.length).toBeGreaterThan(10);
  const linhas = JSON.stringify(await db.select().from(auditoria).where(eq(auditoria.registroId, registroId)));
  expect(linhas).not.toContain(token);
  expect(linhas).not.toContain("token_hash");
}

async function emailsPara(email: string) {
  const r = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
  return ((await r.json()) as { messages: unknown[] }).messages;
}

const OUTROS_PERFIS = PERFIS_VALORES.filter((p) => p !== "diretor");

describe("administração de usuários", () => {
  beforeEach(limparBanco);

  it("Diretor cria consultor: linha em usuarios e auditoria 'criar'", async () => {
    const d = await criarUsuarioTeste("diretor");
    const email = `Novo-${Date.now()}@Eclak.test`;
    const r = await comSessao(d.id, () => criarUsuario(novo(` ${email} `)));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [u] = await db.select().from(usuarios).where(eq(usuarios.id, r.id));
    expect(u.perfil).toBe("consultor");
    expect(u.email).toBe(email.toLowerCase());
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, r.id));
    expect(aud.map((a) => a.acao)).toEqual(["criar"]);
    const lista = await comSessao(d.id, () => listarUsuarios());
    expect(lista.map((x) => x.id)).toContain(r.id);
  });

  it("criar devolve o link de convite ao Diretor, sem e-mail e sem o link na auditoria", async () => {
    const d = await criarUsuarioTeste("diretor");
    const email = `link-${Date.now()}@eclak.test`;
    const r = await comSessao(d.id, () => criarUsuario(novo(email)));
    if (!r.ok) throw new Error(r.erro);
    expect(r.link.startsWith(PREFIXO)).toBe(true);
    expect(r.link.endsWith("&type=invite")).toBe(true);
    await auditoriaSemLink(r.id, r.link);
    await new Promise((ok) => setTimeout(ok, 700));
    expect(await emailsPara(email)).toHaveLength(0);
    const abre = await abrir(r.link);
    expect(abre.headers.get("location")).toBe("/definir-senha");
  });

  it.each(OUTROS_PERFIS)("%s não cria, não gera link de convite nem de nova senha", async (perfil) => {
    const u = await criarUsuarioTeste(perfil);
    const alvo = await criarUsuarioTeste("consultor");
    const negado = { ok: false, erro: "Sem permissão" };
    expect(await comSessao(u.id, () => criarUsuario(novo(`x-${perfil}@eclak.test`)))).toEqual(negado);
    expect(await comSessao(u.id, () => reenviarConvite(alvo.id))).toEqual(negado);
    expect(await comSessao(u.id, () => gerarLinkNovaSenha(alvo.id))).toEqual(negado);
    expect(await db.select().from(auditoria)).toHaveLength(0);
  });

  it("consultor não cria nem altera; nada é gravado", async () => {
    const c = await criarUsuarioTeste("consultor");
    const r1 = await comSessao(c.id, () => criarUsuario(novo("x@eclak.test")));
    expect(r1).toEqual({ ok: false, erro: "Sem permissão" });
    const r2 = await comSessao(c.id, () => alterarUsuario(c.id, { perfil: "diretor" }));
    expect(r2).toEqual({ ok: false, erro: "Sem permissão" });
    const [u] = await db.select().from(usuarios).where(eq(usuarios.id, c.id));
    expect(u.perfil).toBe("consultor");
    expect(await db.select().from(usuarios)).toHaveLength(1);
    expect(await db.select().from(auditoria)).toHaveLength(0);
    await expect(comSessao(c.id, () => listarUsuarios())).rejects.toThrow("Sem permissão");
  });

  it("e-mail repetido (sem diferenciar maiúsculas) é recusado", async () => {
    const d = await criarUsuarioTeste("diretor");
    const r = await comSessao(d.id, () => criarUsuario(novo(d.email.toUpperCase())));
    expect(r).toEqual({ ok: false, erro: "Já existe um usuário com este e-mail" });
  });

  it("valida nome e e-mail em português", async () => {
    const d = await criarUsuarioTeste("diretor");
    const a = await comSessao(d.id, () => criarUsuario({ ...novo("a@eclak.test"), nome: "  " }));
    expect(a).toEqual({ ok: false, erro: "Informe o nome" });
    const b = await comSessao(d.id, () => criarUsuario(novo("não-é-email")));
    expect(b).toEqual({ ok: false, erro: "E-mail inválido" });
  });

  it("único Diretor ativo não pode se rebaixar nem se desativar", async () => {
    const d = await criarUsuarioTeste("diretor");
    const msg = { ok: false, erro: "É preciso manter pelo menos um Diretor ativo" };
    expect(await comSessao(d.id, () => alterarUsuario(d.id, { perfil: "consultor" }))).toEqual(msg);
    expect(await comSessao(d.id, () => alterarUsuario(d.id, { ativo: false }))).toEqual(msg);
    const [u] = await db.select().from(usuarios).where(eq(usuarios.id, d.id));
    expect(u.perfil).toBe("diretor");
    expect(u.ativo).toBe(true);
  });

  it("com dois Diretores, um pode se rebaixar e a auditoria registra antes/depois", async () => {
    const d1 = await criarUsuarioTeste("diretor");
    await criarUsuarioTeste("diretor");
    const r = await comSessao(d1.id, () => alterarUsuario(d1.id, { perfil: "consultor" }));
    expect(r).toEqual({ ok: true });
    const [aud] = await db.select().from(auditoria).where(eq(auditoria.registroId, d1.id));
    expect(aud.acao).toBe("alterar");
    expect((aud.antes as { perfil: string }).perfil).toBe("diretor");
    expect((aud.depois as { perfil: string }).perfil).toBe("consultor");
  });

  it("desativar grava auditoria 'desativar'", async () => {
    const d = await criarUsuarioTeste("diretor");
    const c = await criarUsuarioTeste("consultor");
    expect(await comSessao(d.id, () => alterarUsuario(c.id, { ativo: false }))).toEqual({ ok: true });
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, c.id));
    expect(aud.map((a) => a.acao)).toEqual(["desativar"]);
  });

  it("duas desativações simultâneas dos dois únicos Diretores: só uma passa", async () => {
    const d1 = await criarUsuarioTeste("diretor");
    const d2 = await criarUsuarioTeste("diretor");
    const [r1, r2] = await Promise.all([
      comSessao(d1.id, () => alterarUsuario(d2.id, { ativo: false })),
      comSessao(d2.id, () => alterarUsuario(d1.id, { ativo: false })),
    ]);
    expect([r1.ok, r2.ok].filter(Boolean)).toHaveLength(1);
    const ativos = await db.select().from(usuarios).where(eq(usuarios.ativo, true));
    expect(ativos).toHaveLength(1);
  });

  it("convites simultâneos ao mesmo e-mail não apagam o usuário de auth já gravado", async () => {
    const d = await criarUsuarioTeste("diretor");
    const email = `race-${Date.now()}@eclak.test`;
    const rs = await comSessao(d.id, () =>
      Promise.all([criarUsuario(novo(email)), criarUsuario(novo(email))]),
    );
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    const linhas = await db.select().from(usuarios).where(eq(usuarios.email, email));
    expect(linhas).toHaveLength(1);
    const { data, error } = await supabaseAdmin().auth.admin.getUserById(linhas[0].id);
    expect(error).toBeNull();
    expect(data.user?.id).toBe(linhas[0].id);
  });
});

describe("gerar novo link de convite", () => {
  beforeEach(limparBanco);

  it("para quem nunca entrou: link novo de convite, mesmo usuário, sem duplicar; auditoria com conviteReenviadoEm", async () => {
    const d = await criarUsuarioTeste("diretor");
    await anonClient().auth.signInWithPassword({ email: d.email, password: d.senha });
    const email = `reenvio-${Date.now()}@eclak.test`;
    const r = await comSessao(d.id, () => criarUsuario(novo(email)));
    if (!r.ok) throw new Error(r.erro);
    const lista = await comSessao(d.id, () => listarUsuarios());
    expect(lista.find((u) => u.id === r.id)?.convitePendente).toBe(true);
    expect(lista.find((u) => u.id === d.id)?.convitePendente).toBe(false);

    const n = await comSessao(d.id, () => reenviarConvite(r.id));
    if (!n.ok) throw new Error(n.erro);
    expect(n.link.startsWith(PREFIXO)).toBe(true);
    expect(n.link.endsWith("&type=invite")).toBe(true);
    expect(n.link).not.toBe(r.link);

    // Sem duplicar: um só usuário de auth com o e-mail, o mesmo id da linha de `usuarios`.
    const { data } = await supabaseAdmin().auth.admin.listUsers({ perPage: 1000 });
    expect(data.users.filter((u) => u.email === email).map((u) => u.id)).toEqual([r.id]);
    expect(await db.select().from(usuarios).where(eq(usuarios.email, email))).toHaveLength(1);

    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, r.id));
    expect(aud.map((a) => a.acao)).toEqual(["criar", "alterar"]);
    const depois = aud.find((a) => a.acao === "alterar")!.depois as { conviteReenviadoEm: string };
    expect(Object.keys(depois)).toEqual(["conviteReenviadoEm"]);
    expect(Number.isNaN(Date.parse(depois.conviteReenviadoEm))).toBe(false);
    await auditoriaSemLink(r.id, n.link);
    await new Promise((ok) => setTimeout(ok, 700));
    expect(await emailsPara(email)).toHaveLength(0);

    expect((await abrir(n.link)).headers.get("location")).toBe("/definir-senha");
  });

  it("e-mail já confirmado sem nunca ter entrado: o link vira de nova senha (recovery) e funciona", async () => {
    const d = await criarUsuarioTeste("diretor");
    const c = await criarUsuarioTeste("consultor");
    const n = await comSessao(d.id, () => reenviarConvite(c.id));
    if (!n.ok) throw new Error(n.erro);
    expect(n.link.startsWith(PREFIXO)).toBe(true);
    expect(n.link.endsWith("&type=recovery")).toBe(true);
    await auditoriaSemLink(c.id, n.link);
    expect((await abrir(n.link)).headers.get("location")).toBe("/definir-senha");
  });

  it("quem já entrou no sistema não recebe convite de novo", async () => {
    const d = await criarUsuarioTeste("diretor");
    const c = await criarUsuarioTeste("consultor");
    const login = await anonClient().auth.signInWithPassword({ email: c.email, password: c.senha });
    expect(login.error).toBeNull();
    expect(await comSessao(d.id, () => reenviarConvite(c.id))).toEqual({
      ok: false,
      erro: "Este usuário já entrou no sistema",
    });
    expect(await db.select().from(auditoria).where(eq(auditoria.registroId, c.id))).toHaveLength(0);
  });

  it("id desconhecido ou inválido: Usuário não encontrado", async () => {
    const d = await criarUsuarioTeste("diretor");
    const msg = { ok: false, erro: "Usuário não encontrado" };
    expect(await comSessao(d.id, () => reenviarConvite("nao-e-uuid"))).toEqual(msg);
    expect(await comSessao(d.id, () => reenviarConvite("00000000-0000-4000-8000-000000000000"))).toEqual(msg);
  });
});

describe("gerar link de nova senha", () => {
  beforeEach(limparBanco);

  it("para quem já entrou: link de recovery; auditoria só com linkNovaSenhaGeradoEm; a senha nova vale", async () => {
    const d = await criarUsuarioTeste("diretor");
    const c = await criarUsuarioTeste("consultor");
    await anonClient().auth.signInWithPassword({ email: c.email, password: c.senha });
    const r = await comSessao(d.id, () => gerarLinkNovaSenha(c.id));
    if (!r.ok) throw new Error(r.erro);
    expect(r.link.startsWith(PREFIXO)).toBe(true);
    expect(r.link.endsWith("&type=recovery")).toBe(true);

    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, c.id));
    expect(aud.map((a) => a.acao)).toEqual(["alterar"]);
    expect(aud[0].usuarioId).toBe(d.id);
    const depois = aud[0].depois as { linkNovaSenhaGeradoEm: string };
    expect(Object.keys(depois)).toEqual(["linkNovaSenhaGeradoEm"]);
    expect(Number.isNaN(Date.parse(depois.linkNovaSenhaGeradoEm))).toBe(false);
    await auditoriaSemLink(c.id, r.link);
    await new Promise((ok) => setTimeout(ok, 700));
    expect(await emailsPara(c.email)).toHaveLength(0);

    // O token vale uma vez: confere com verifyOtp, troca a senha e entra com ela.
    const token_hash = new URL(r.link).searchParams.get("token_hash")!;
    const cli = anonClient();
    expect((await cli.auth.verifyOtp({ type: "recovery", token_hash })).error).toBeNull();
    expect((await cli.auth.updateUser({ password: "senha-nova-789" })).error).toBeNull();
    const login = await anonClient().auth.signInWithPassword({ email: c.email, password: "senha-nova-789" });
    expect(login.error).toBeNull();
  });

  it("usuário desativado é recusado, sem auditoria", async () => {
    const d = await criarUsuarioTeste("diretor");
    const c = await criarUsuarioTeste("consultor", { ativo: false });
    expect(await comSessao(d.id, () => gerarLinkNovaSenha(c.id))).toEqual({
      ok: false,
      erro: "Usuário desativado",
    });
    expect(await db.select().from(auditoria).where(eq(auditoria.registroId, c.id))).toHaveLength(0);
  });

  it("id desconhecido ou inválido: Usuário não encontrado", async () => {
    const d = await criarUsuarioTeste("diretor");
    const msg = { ok: false, erro: "Usuário não encontrado" };
    expect(await comSessao(d.id, () => gerarLinkNovaSenha("nao-e-uuid"))).toEqual(msg);
    expect(await comSessao(d.id, () => gerarLinkNovaSenha("00000000-0000-4000-8000-000000000000"))).toEqual(msg);
  });
});

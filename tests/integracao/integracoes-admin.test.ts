import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
// `after()` só existe numa requisição: aqui só se observa que o reenvio agenda a fila.
vi.mock("@/server/integracoes/fila", async (original) => ({
  ...(await original<typeof import("@/server/integracoes/fila")>()),
  processarDepois: vi.fn(),
}));
import { INTEGRACOES } from "@/domain/integracoes";
import type { Perfil } from "@/domain/perfis";
import { chavePasta } from "@/domain/drive";
import { db } from "@/server/db/client";
import { auditoria, integracaoEnvios } from "@/server/db/schema";
import { processarDepois } from "@/server/integracoes/fila";
import { esquecerTokensGoogle } from "@/server/integracoes/google";
import { criarPastasNoDrive, reenviarEnvio, testarConexao } from "@/server/actions/integracoes";
import { obterIntegracoes } from "@/server/queries/integracoes";
import { cabecalhoDaViagem } from "@/server/queries/operacao";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { vendida } from "../helpers/venda";

const TOKEN = "token-falso-secreto";
const EMAIL_SA = "eclak@projeto.iam.gserviceaccount.com";
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const TODAS = [
  "GOOGLE_SA_EMAIL",
  "GOOGLE_SA_CHAVE",
  "GOOGLE_DRIVE_PASTA_RAIZ_ID",
  "OPENROUTER_API_KEY",
  "IA_MODELO",
  "CRON_SECRET",
];

function ligarDrive() {
  vi.stubEnv("GOOGLE_SA_EMAIL", EMAIL_SA);
  vi.stubEnv("GOOGLE_SA_CHAVE", privateKey.replace(/\n/g, "\\n"));
  vi.stubEnv("GOOGLE_DRIVE_PASTA_RAIZ_ID", "raiz");
}

/** `fetch` falso: responde por caminho; `status` força um erro (o corpo ecoa o token, para provar que não é lido). */
function fetchFalso(status: number | "rede" | null = null) {
  const chamadas: string[] = [];
  const f = (async (url: string | URL | Request) => {
    const u = new URL(String(url));
    chamadas.push(u.origin + u.pathname);
    if (status === "rede") throw new TypeError("fetch failed");
    if (status) return new Response(JSON.stringify({ message: `invalid ${TOKEN}` }), { status });
    if (u.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "ya29.falso", expires_in: 3600 });
    if (u.pathname.startsWith("/drive/v3/files/")) return Response.json({ id: "raiz", name: "Viagens ECLAK" });
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  vi.stubGlobal("fetch", f);
  return chamadas;
}

const ler = async (id: string) => (await db.select().from(integracaoEnvios).where(eq(integracaoEnvios.id, id)))[0];
type Linha = Partial<typeof integracaoEnvios.$inferInsert>;
async function inserir(l: Linha = {}) {
  const [r] = await db
    .insert(integracaoEnvios)
    .values({ integracao: "drive", tipo: "pasta_viagem", chave: `pasta:${Math.random()}`, payload: { nome: "x" }, ...l })
    .returning();
  return r;
}

let diretor: { id: string };

beforeEach(async () => {
  await limparBanco();
  vi.mocked(processarDepois).mockReset();
  for (const v of TODAS) vi.stubEnv(v, "");
  esquecerTokensGoogle();
  diretor = await criarUsuarioTeste("diretor");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("perfil", () => {
  const outros: Perfil[] = ["consultor", "operacional", "fin_operacional", "fin_estrategico"];
  it.each(outros)("%s não abre, não testa e não reenvia", async (perfil) => {
    const u = await criarUsuarioTeste(perfil);
    ligarDrive();
    const chamadas = fetchFalso();
    const e = await inserir({ situacao: "falhou", tentativas: 6 });
    await expect(comSessao(u.id, () => obterIntegracoes())).rejects.toThrow("Sem permissão");
    expect(await comSessao(u.id, () => testarConexao("drive"))).toEqual({ ok: false, erro: "Sem permissão" });
    expect(await comSessao(u.id, () => reenviarEnvio(e.id))).toEqual({ ok: false, erro: "Sem permissão" });
    expect(chamadas).toEqual([]);
    expect(await ler(e.id)).toMatchObject({ situacao: "falhou", tentativas: 6 });
    expect(await db.select().from(auditoria).where(eq(auditoria.tabela, "integracoes"))).toEqual([]);
  });
});

describe("obterIntegracoes", () => {
  it("tudo desligado: os sete cartões (sem o Trello), com os nomes das variáveis que faltam e sem teste; fila vazia", async () => {
    const r = await comSessao(diretor.id, () => obterIntegracoes());
    expect(r.cartoes.map((c) => c.integracao)).toEqual([...INTEGRACOES]);
    expect(r.cartoes.map((c) => c.integracao)).toEqual(["drive", "ia", "hotelaria", "agendador", "wooba_aereo", "wooba_vendas", "infotera_newage", "conector_claude"]);
    const por = Object.fromEntries(r.cartoes.map((c) => [c.integracao, c]));
    expect(por.drive.estado.faltam).toEqual(["GOOGLE_SA_EMAIL", "GOOGLE_SA_CHAVE", "GOOGLE_DRIVE_PASTA_RAIZ_ID"]);
    expect(por.ia.estado.faltam).toEqual(["OPENROUTER_API_KEY"]);
    expect(por.hotelaria.estado).toEqual({ configurada: false, faltam: [] });
    expect(por.agendador.estado.faltam).toEqual(["CRON_SECRET"]);
    expect(por.wooba_aereo.estado.faltam).toEqual(["WOOBA_DEVELOPER_TOKEN", "WOOBA_DEVELOPER_ACCESS_CODE", "WOOBA_CHAVE_PUBLICA", "WOOBA_AEREO_URL", "WOOBA_AEREO_LOGIN", "WOOBA_AEREO_SENHA"]);
    expect(por.wooba_vendas.estado.faltam).toEqual(["WOOBA_DEVELOPER_TOKEN", "WOOBA_DEVELOPER_ACCESS_CODE", "WOOBA_CHAVE_PUBLICA", "WOOBA_VENDAS_URL", "WOOBA_VENDAS_IDENTIFICADOR", "WOOBA_VENDAS_SENHA"]);
    for (const c of r.cartoes) {
      expect(c.ultimoTeste).toBeNull();
      expect(c.nome).not.toBe("");
      expect(c.descricao).not.toBe("");
    }
    expect(por.drive.testavel).toBe(true);
    expect(por.ia.testavel).toBe(true);
    expect(por.hotelaria.testavel).toBe(false);
    expect(por.agendador.testavel).toBe(false);
    expect(por.wooba_aereo.testavel).toBe(true);
    expect(por.wooba_vendas.testavel).toBe(true);
    expect(r.fila).toEqual({ pendentes: [], falhas: [], enviadosRecentes: [] });
  });

  it("ligada não mostra valores, só o estado", async () => {
    ligarDrive();
    const r = await comSessao(diretor.id, () => obterIntegracoes());
    expect(r.cartoes.find((c) => c.integracao === "drive")!.estado).toEqual({ configurada: true, faltam: [] });
    expect(JSON.stringify(r)).not.toContain(EMAIL_SA);
    expect(JSON.stringify(r)).not.toContain("PRIVATE KEY");
  });

  it("fila: pendentes (com enviando), falhas e enviados recentes; rótulo do erro; link só https; sem payload", async () => {
    const f = await vendida();
    const pendente = await inserir({
      viagemId: f.viagemId,
      payload: { nome: "Reserva de passeios" },
      tentativas: 1,
      ultimoErro: { classe: "servidor", status: 503 },
    });
    const enviando = await inserir({ situacao: "enviando", tomadoEm: new Date(), tentativas: 1 });
    const falhou = await inserir({ situacao: "falhou", tentativas: 1, ultimoErro: { classe: "autenticacao", status: 401 } });
    const pasta = await inserir({
      chave: chavePasta(f.viagemId),
      viagemId: f.viagemId,
      situacao: "enviado",
      enviadoEm: new Date(),
      resultado: { pastaId: "p1", link: "https://drive.google.com/drive/folders/p1" },
    });
    const semHttps = await inserir({ situacao: "enviado", enviadoEm: new Date(), resultado: { pastaId: "p2", link: "javascript:alert(1)" } });
    const { fila } = await comSessao(diretor.id, () => obterIntegracoes());
    expect(fila.pendentes.map((e) => e.id).sort()).toEqual([pendente.id, enviando.id].sort());
    const e1 = fila.pendentes.find((e) => e.id === pendente.id)!;
    expect(e1).toMatchObject({ integracao: "drive", situacao: "pendente", erro: "Erro no serviço", status: 503 });
    expect(e1.viagem).toMatchObject({ id: f.viagemId });
    expect(e1.viagem!.codigo).toMatch(/^ECL-\d{4}-\d{2}$/);
    expect(fila.falhas).toEqual([expect.objectContaining({ id: falhou.id, erro: "Credencial recusada", status: 401, viagem: null })]);
    const enviados = Object.fromEntries(fila.enviadosRecentes.map((e) => [e.id, e]));
    expect(enviados[pasta.id].link).toBe("https://drive.google.com/drive/folders/p1");
    expect(enviados[semHttps.id].link).toBeNull();
    expect(JSON.stringify(fila)).not.toContain("Reserva de passeios");
  });

  it("envios antigos do Trello (removido em 04/12/2026) ficam no banco e não aparecem nem tomam lugar na fila", async () => {
    const f = await vendida();
    // Mais antigos que o do Drive: um filtro depois do limite os deixaria ocupar a lista.
    await db.insert(integracaoEnvios).values(
      Array.from({ length: 55 }, (_, i) => ({
        integracao: "trello" as const,
        tipo: "cartao_viagem",
        chave: `venda:antigo-${i}`,
        payload: { nome: "x" },
        proximaEm: new Date(Date.now() - (100 + i) * 60_000),
      })),
    );
    await inserir({
      integracao: "trello",
      tipo: "checklist_roteiro",
      chave: `roteiro:${f.viagemId}`,
      viagemId: f.viagemId,
      ultimoErro: { classe: "aguardando", status: null, motivo: "aguardando_cartao" } as unknown as Linha["ultimoErro"],
    });
    await inserir({ integracao: "trello", chave: `venda:falhou`, tipo: "cartao_viagem", situacao: "falhou", tentativas: 6, ultimoErro: { classe: "servidor", status: 500 } });
    await inserir({
      integracao: "trello",
      tipo: "cartao_viagem",
      chave: `venda:${f.viagemId}`,
      viagemId: f.viagemId,
      situacao: "enviado",
      enviadoEm: new Date(),
      resultado: { cartaoId: "c1", url: "https://trello.com/c/c1" },
    });
    const drive = await inserir({ proximaEm: new Date(Date.now() - 60_000) });
    await db.transaction((tx) =>
      tx.insert(auditoria).values({ usuarioId: diretor.id, tabela: "integracoes", registroId: "trello", acao: "criar", depois: { ok: true, classe: null } }),
    );
    const r = await comSessao(diretor.id, () => obterIntegracoes());
    expect(r.cartoes.map((c) => c.integracao)).not.toContain("trello");
    expect(r.fila.pendentes.map((e) => e.id)).toEqual([drive.id]);
    expect(r.fila.falhas).toEqual([]);
    expect(r.fila.enviadosRecentes).toEqual([]);
    expect(JSON.stringify(r)).not.toContain("trello");
  });
});

describe("testarConexao", () => {
  it("desligada: 'Integração desligada', sem chamada nem auditoria; nome desconhecido recusado", async () => {
    const chamadas = fetchFalso();
    for (const i of ["drive", "ia", "hotelaria", "agendador"]) {
      expect(await comSessao(diretor.id, () => testarConexao(i))).toEqual({ ok: false, erro: "Integração desligada" });
    }
    expect(await comSessao(diretor.id, () => testarConexao("xpto"))).toEqual({ ok: false, erro: "Integração desconhecida" });
    // O Trello saiu em 04/12/2026: mesmo com as variáveis antigas no ambiente, não é integração.
    vi.stubEnv("TRELLO_API_KEY", "chave-falsa");
    vi.stubEnv("TRELLO_TOKEN", TOKEN);
    vi.stubEnv("TRELLO_LISTA_ID", "lista-falsa");
    expect(await comSessao(diretor.id, () => testarConexao("trello"))).toEqual({ ok: false, erro: "Integração desconhecida" });
    expect(chamadas).toEqual([]);
    expect(await db.select().from(auditoria).where(eq(auditoria.tabela, "integracoes"))).toEqual([]);
  });

  it("agendador ligado não tem teste de conexão", async () => {
    vi.stubEnv("CRON_SECRET", "segredo");
    expect(await comSessao(diretor.id, () => testarConexao("agendador"))).toEqual({
      ok: false,
      erro: "Esta integração não tem teste de conexão",
    });
  });

  it("Drive ok: audita { ok, classe } com o Diretor e aparece em ultimoTeste", async () => {
    ligarDrive();
    fetchFalso();
    expect(await comSessao(diretor.id, () => testarConexao("drive"))).toEqual({ ok: true, conexao: { ok: true, classe: null } });
    const aud = await db.select().from(auditoria).where(eq(auditoria.tabela, "integracoes"));
    expect(aud).toEqual([
      expect.objectContaining({ usuarioId: diretor.id, registroId: "drive", acao: "criar", antes: null, depois: { ok: true, classe: null } }),
    ]);
    const r = await comSessao(diretor.id, () => obterIntegracoes());
    expect(r.cartoes.find((c) => c.integracao === "drive")!.ultimoTeste).toEqual({ ok: true, classe: null, em: aud[0].em });
    expect(r.cartoes.find((c) => c.integracao === "ia")!.ultimoTeste).toBeNull();
  });

  it("Drive: pede o token e lê a raiz; rede vira classe rede", async () => {
    ligarDrive();
    const chamadas = fetchFalso();
    expect(await comSessao(diretor.id, () => testarConexao("drive"))).toEqual({ ok: true, conexao: { ok: true, classe: null } });
    expect(chamadas).toEqual(["https://oauth2.googleapis.com/token", "https://www.googleapis.com/drive/v3/files/raiz"]);
    esquecerTokensGoogle();
    fetchFalso("rede");
    expect(await comSessao(diretor.id, () => testarConexao("drive"))).toEqual({ ok: true, conexao: { ok: false, classe: "rede" } });
    const aud = await db.select().from(auditoria).where(and(eq(auditoria.tabela, "integracoes"), eq(auditoria.registroId, "drive")));
    expect(aud).toHaveLength(2);
    expect(JSON.stringify(aud)).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(aud)).not.toContain("ya29");
  });
});

describe("reenviarEnvio", () => {
  it("falhou volta a pendente para agora com o Diretor na auditoria e agenda a fila", async () => {
    const e = await inserir({ situacao: "falhou", tentativas: 6, ultimoErro: { classe: "servidor", status: 500 }, resultado: { pastaId: "p1" } });
    expect(await comSessao(diretor.id, () => reenviarEnvio(e.id))).toEqual({ ok: true });
    expect(await ler(e.id)).toMatchObject({ situacao: "pendente", tentativas: 0, resultado: { pastaId: "p1" } });
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, e.id));
    expect(aud).toEqual([expect.objectContaining({ usuarioId: diretor.id, acao: "alterar" })]);
    expect(processarDepois).toHaveBeenCalledTimes(1);
  });

  it("enviado, enviando, inexistente e id inválido são recusados sem mudar nada", async () => {
    const enviado = await inserir({ situacao: "enviado", enviadoEm: new Date() });
    const enviando = await inserir({ situacao: "enviando", tomadoEm: new Date(), tentativas: 1 });
    const NAO = { ok: false, erro: "Este envio não pode ser reenviado agora" };
    expect(await comSessao(diretor.id, () => reenviarEnvio(enviado.id))).toEqual(NAO);
    expect(await comSessao(diretor.id, () => reenviarEnvio(enviando.id))).toEqual(NAO);
    const NAO_ACHOU = { ok: false, erro: "Envio não encontrado" };
    expect(await comSessao(diretor.id, () => reenviarEnvio("00000000-0000-4000-8000-000000000000"))).toEqual(NAO_ACHOU);
    expect(await comSessao(diretor.id, () => reenviarEnvio("x"))).toEqual(NAO_ACHOU);
    expect(await ler(enviado.id)).toMatchObject({ situacao: "enviado" });
    expect(await ler(enviando.id)).toMatchObject({ situacao: "enviando", tentativas: 1 });
    expect(processarDepois).not.toHaveBeenCalled();
  });

  it("envio antigo do Trello (removido em 04/12/2026) não é reenviado nem agenda a fila", async () => {
    const e = await inserir({ integracao: "trello", tipo: "cartao_viagem", chave: "venda:v1", situacao: "falhou", tentativas: 6 });
    expect(await comSessao(diretor.id, () => reenviarEnvio(e.id))).toEqual({ ok: false, erro: "Este envio não pode ser reenviado agora" });
    expect(await ler(e.id)).toMatchObject({ situacao: "falhou", tentativas: 6 });
    expect(await db.select().from(auditoria).where(eq(auditoria.registroId, e.id))).toEqual([]);
    expect(processarDepois).not.toHaveBeenCalled();
  });
});

describe("botões na viagem (cabeçalho)", () => {
  it("tudo desligado: nenhum botão, nenhum link", async () => {
    const f = await vendida();
    const c = (await comSessao(f.d.id, () => cabecalhoDaViagem(f.viagemId)))!;
    expect(c.integracoesNaViagem).toEqual({ drive: "desligada" });
    expect(c.pastaDrive).toBeNull();
  });

  it("ligada e não enviada: só o Diretor vê o botão; depois de pedir, fica na fila; enviado mostra o link a todos", async () => {
    const f = await vendida();
    ligarDrive();
    expect((await comSessao(f.d.id, () => cabecalhoDaViagem(f.viagemId)))!.integracoesNaViagem).toEqual({ drive: "enviar" });
    expect((await comSessao(f.u.id, () => cabecalhoDaViagem(f.viagemId)))!.integracoesNaViagem).toBeNull();
    expect((await comSessao(f.fin.id, () => cabecalhoDaViagem(f.viagemId)))!.integracoesNaViagem).toBeNull();

    expect(await comSessao(f.d.id, () => criarPastasNoDrive(f.viagemId))).toEqual({ ok: true });
    expect((await comSessao(f.d.id, () => cabecalhoDaViagem(f.viagemId)))!.integracoesNaViagem).toEqual({ drive: "pendente" });

    await db
      .update(integracaoEnvios)
      .set({ situacao: "falhou", ultimoErro: { classe: "autenticacao", status: 401 } })
      .where(eq(integracaoEnvios.chave, chavePasta(f.viagemId)));
    expect((await comSessao(f.d.id, () => cabecalhoDaViagem(f.viagemId)))!.integracoesNaViagem).toEqual({ drive: "falhou" });

    await db
      .update(integracaoEnvios)
      .set({ situacao: "enviado", enviadoEm: new Date(), ultimoErro: null, resultado: { pastaId: "p1", link: "https://drive.google.com/drive/folders/p1" } })
      .where(eq(integracaoEnvios.chave, chavePasta(f.viagemId)));
    const d = (await comSessao(f.d.id, () => cabecalhoDaViagem(f.viagemId)))!;
    expect(d.integracoesNaViagem).toEqual({ drive: "enviado" });
    expect(d.pastaDrive).toBe("https://drive.google.com/drive/folders/p1");
    expect((await comSessao(f.u.id, () => cabecalhoDaViagem(f.viagemId)))!.pastaDrive).toBe("https://drive.google.com/drive/folders/p1");
  });

  it("pasta com link que não é https não vira link", async () => {
    const f = await vendida();
    await inserir({ chave: chavePasta(f.viagemId), viagemId: f.viagemId, situacao: "enviado", enviadoEm: new Date(), resultado: { link: "javascript:x" } });
    expect((await comSessao(f.d.id, () => cabecalhoDaViagem(f.viagemId)))!.pastaDrive).toBeNull();
  });

  it("cartão antigo do Trello (removido em 04/12/2026) já enviado: o cabeçalho abre sem link nem botão do Trello", async () => {
    const f = await vendida();
    await inserir({
      integracao: "trello",
      tipo: "cartao_viagem",
      chave: `venda:${f.viagemId}`,
      viagemId: f.viagemId,
      situacao: "enviado",
      enviadoEm: new Date(),
      resultado: { cartaoId: "c1", url: "https://trello.com/c/c1" },
    });
    const c = (await comSessao(f.d.id, () => cabecalhoDaViagem(f.viagemId)))!;
    expect(c.integracoesNaViagem).toEqual({ drive: "desligada" });
    expect(c.pastaDrive).toBeNull();
    expect(JSON.stringify(c)).not.toContain("trello");
  });
});

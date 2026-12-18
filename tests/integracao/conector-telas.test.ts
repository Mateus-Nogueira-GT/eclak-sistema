import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
vi.mock("@/server/conector/oauth", async (orig) => ({
  ...(await orig<typeof import("@/server/conector/oauth")>()),
  limparClientesSemConcessao: vi.fn(),
}));
import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { POST as cronIntegracoes } from "@/app/api/cron/integracoes/route";
import { POST as mcp } from "@/app/api/mcp/route";
import { INTEGRACOES } from "@/domain/integracoes";
import { apagarPesquisaHoteis } from "@/server/actions/pesquisas-hoteis";
import { revogarConexaoConector } from "@/server/actions/conector";
import { usuarioAtivoPorId } from "@/server/auth";
import {
  emitirCodigo,
  limparClientesSemConcessao,
  registrarCliente,
  trocarToken,
  validarPedido,
} from "@/server/conector/oauth";
import { db } from "@/server/db/client";
import { auditoria, clientes, conectorConcessoes, pesquisasHoteis, usuarios, viagens } from "@/server/db/schema";
import { configConector } from "@/server/integracoes/config";
import { obterIntegracoes, conexoesDoConector } from "@/server/queries/integracoes";
import { pesquisasDaViagem } from "@/server/queries/pesquisas-hoteis";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";

const SITE = "http://127.0.0.1:3999";
const RECURSO = `${SITE}/api/mcp`;
const RETORNO = "https://claude.ai/api/mcp/auth_callback";

beforeEach(async () => {
  vi.stubEnv("CONECTOR_CLAUDE_LIGADO", "1");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
  vi.mocked(revalidatePath).mockClear();
  await limparBanco();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const FICHA = {
  nome: "Hotel Lumière",
  categoria: "4 estrelas",
  endereco: "Rue de Paris, 1",
  avaliacao: "8,9",
  avaliacao_fonte: "Booking",
  preco_web: { moeda: "EUR", valor: "1234.50", base: "total", site: "booking.com", consultado_em: "2026-12-18", datas: "10 a 17/06/2027" },
  preco_cotacao: { moeda: "EUR", valor: "180.00", base: "por_noite" },
  pontos_atencao: "Sem café da manhã",
  links: ["https://exemplo.test/hotel"],
};

async function cenario() {
  const [diretor, outroDiretor, consultor, outroConsultor, operacional, finOp, finEstr, roteiros] = await Promise.all([
    criarUsuarioTeste("diretor"),
    criarUsuarioTeste("diretor"),
    criarUsuarioTeste("consultor"),
    criarUsuarioTeste("consultor"),
    criarUsuarioTeste("operacional"),
    criarUsuarioTeste("fin_operacional"),
    criarUsuarioTeste("fin_estrategico"),
    criarUsuarioTeste("roteiros"),
  ]);
  const [c] = await db.insert(clientes).values({ grupo: "Cliente", tipo: "casal", filial: "Rondonópolis", telefone: "65999887766" }).returning();
  const [v] = await db
    .insert(viagens)
    .values({ clienteId: c.id, seq: 1, destino: "Paris", inicio: "2027-06-10", fim: "2027-06-17", filial: "Rondonópolis", consultorId: consultor.id })
    .returning();
  const nova = async (por: string, extra: Partial<typeof pesquisasHoteis.$inferInsert> = {}) =>
    (
      await db
        .insert(pesquisasHoteis)
        .values({ viagemId: v.id, operadora: "Operadora Alfa", dataCotacao: "2026-12-17", resumo: "Resumo", fichas: [FICHA], criadaPor: por, ...extra })
        .returning()
    )[0];
  return { diretor, outroDiretor, consultor, outroConsultor, operacional, finOp, finEstr, roteiros, viagem: v, nova };
}

describe("pesquisasDaViagem", () => {
  it("os 5 perfis gerais leem; podeApagar só para quem criou e para o Diretor", async () => {
    const e = await cenario();
    await e.nova(e.consultor.id);
    const esperado: [{ id: string }, boolean][] = [
      [e.diretor, true],
      [e.consultor, true],
      [e.outroConsultor, false],
      [e.operacional, false],
      [e.finOp, false],
      [e.finEstr, false],
    ];
    for (const [u, pode] of esperado) {
      const r = await comSessao(u.id, () => pesquisasDaViagem(e.viagem.id));
      expect(r.ligado).toBe(true);
      expect(r.pesquisas).toHaveLength(1);
      expect(r.pesquisas[0].podeApagar).toBe(pode);
      expect(r.pesquisas[0].criadaPorNome).toBe("Teste consultor");
    }
  });

  it("perfil só de roteiros não lê", async () => {
    const e = await cenario();
    await expect(comSessao(e.roteiros.id, () => pesquisasDaViagem(e.viagem.id))).rejects.toThrow();
  });

  it("ignora as excluídas, ordena da mais nova e mostra desligado", async () => {
    const e = await cenario();
    const velha = await e.nova(e.consultor.id, { criadaEm: new Date("2026-12-01T12:00:00Z"), resumo: "velha" });
    const nova = await e.nova(e.consultor.id, { criadaEm: new Date("2026-12-10T12:00:00Z"), resumo: "nova" });
    await e.nova(e.consultor.id, { excluidaEm: new Date(), excluidaPor: e.diretor.id, resumo: "apagada" });
    const r = await comSessao(e.diretor.id, () => pesquisasDaViagem(e.viagem.id));
    expect(r.pesquisas.map((p) => p.id)).toEqual([nova.id, velha.id]);
    vi.stubEnv("CONECTOR_CLAUDE_LIGADO", "");
    expect((await comSessao(e.diretor.id, () => pesquisasDaViagem(e.viagem.id))).ligado).toBe(false);
  });
});

describe("apagarPesquisaHoteis", () => {
  it("outro consultor: Sem permissão e nada muda", async () => {
    const e = await cenario();
    const p = await e.nova(e.consultor.id);
    const r = await comSessao(e.outroConsultor.id, () => apagarPesquisaHoteis(p.id));
    expect(r).toEqual({ ok: false, erro: "Sem permissão" });
    expect((await db.select().from(pesquisasHoteis).where(eq(pesquisasHoteis.id, p.id)))[0].excluidaEm).toBeNull();
  });

  it("perfil sem a viagem ou sem autoria: Sem permissão", async () => {
    const e = await cenario();
    const p = await e.nova(e.consultor.id);
    expect(await comSessao(e.roteiros.id, () => apagarPesquisaHoteis(p.id))).toEqual({ ok: false, erro: "Sem permissão" });
    expect(await comSessao(e.finOp.id, () => apagarPesquisaHoteis(p.id))).toEqual({ ok: false, erro: "Sem permissão" });
  });

  it("o autor apaga: some da lista, grava quem e quando, audita excluir e revalida a viagem", async () => {
    const e = await cenario();
    const p = await e.nova(e.consultor.id);
    expect(await comSessao(e.consultor.id, () => apagarPesquisaHoteis(p.id))).toEqual({ ok: true });
    const [linha] = await db.select().from(pesquisasHoteis).where(eq(pesquisasHoteis.id, p.id));
    expect(linha.excluidaPor).toBe(e.consultor.id);
    expect(linha.excluidaEm).not.toBeNull();
    expect((await comSessao(e.diretor.id, () => pesquisasDaViagem(e.viagem.id))).pesquisas).toEqual([]);
    const aud = await db
      .select()
      .from(auditoria)
      .where(and(eq(auditoria.tabela, "pesquisas_hoteis"), eq(auditoria.registroId, p.id), eq(auditoria.acao, "excluir")));
    expect(aud).toHaveLength(1);
    expect(aud[0].usuarioId).toBe(e.consultor.id);
    expect(revalidatePath).toHaveBeenCalledWith(`/viagens/${e.viagem.id}`);
  });

  it("o Diretor apaga a de outra pessoa; apagar de novo ou id ruim: não encontrada", async () => {
    const e = await cenario();
    const p = await e.nova(e.consultor.id);
    expect(await comSessao(e.diretor.id, () => apagarPesquisaHoteis(p.id))).toEqual({ ok: true });
    expect(await comSessao(e.diretor.id, () => apagarPesquisaHoteis(p.id))).toEqual({ ok: false, erro: "Pesquisa não encontrada" });
    expect(await comSessao(e.diretor.id, () => apagarPesquisaHoteis("nao-e-uuid"))).toEqual({ ok: false, erro: "Pesquisa não encontrada" });
  });
});

// Concessão real pelo fluxo OAuth, como no teste do MCP.
async function emitirToken(userId: string): Promise<string> {
  const u = await usuarioAtivoPorId(userId);
  if (!u) throw new Error("usuário inativo");
  const cfg = configConector()!;
  const reg = await registrarCliente({ client_name: "Claude", redirect_uris: [RETORNO] });
  if (!reg.ok) throw new Error("registro falhou");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const pedido = await validarPedido(
    new URLSearchParams({
      response_type: "code",
      client_id: reg.corpo.client_id,
      redirect_uri: RETORNO,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: RECURSO,
      scope: "pesquisa-hoteis offline_access",
      state: "s",
    }),
    cfg,
  );
  if (!pedido.ok) throw new Error("pedido recusado");
  const code = new URL(await emitirCodigo(u, pedido.pedido)).searchParams.get("code")!;
  const r = await trocarToken(
    new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: RETORNO, client_id: reg.corpo.client_id, code_verifier: verifier, resource: RECURSO }),
    cfg,
  );
  if (!r.ok) throw new Error("troca falhou");
  return r.corpo.access_token;
}

const statusMcp = async (token: string) =>
  (
    await mcp(
      new Request(RECURSO, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25", authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    )
  ).status;

describe("conexões do conector", () => {
  it("só o Diretor lista; só as vivas; sem token nem hash", async () => {
    const e = await cenario();
    const token = await emitirToken(e.consultor.id);
    await emitirToken(e.operacional.id);
    const [revogada, vencida] = (await db.select().from(conectorConcessoes)).slice(0, 2);
    // Uma revogada e outra vencida não aparecem.
    await db.update(conectorConcessoes).set({ revogadaEm: new Date(), revogadaPor: e.diretor.id }).where(eq(conectorConcessoes.id, revogada.id));
    await db.update(conectorConcessoes).set({ expiraEm: new Date(Date.now() - 1000) }).where(eq(conectorConcessoes.id, vencida.id));
    await emitirToken(e.outroConsultor.id);
    const lista = await comSessao(e.diretor.id, () => conexoesDoConector());
    expect(lista).toHaveLength(1);
    expect(Object.keys(lista[0]).sort()).toEqual(["ativo", "desde", "expiraEm", "id", "pessoa", "ultimoUso"]);
    expect(lista[0].ativo).toBe(true);
    expect(JSON.stringify(lista)).not.toContain(token);
    await expect(comSessao(e.consultor.id, () => conexoesDoConector())).rejects.toThrow();
  });

  it("consultor não revoga; o Diretor revoga, audita e o token deixa de valer no MCP", async () => {
    const e = await cenario();
    const token = await emitirToken(e.consultor.id);
    expect(await statusMcp(token)).toBe(200);
    const [c] = await db.select().from(conectorConcessoes);
    expect(await comSessao(e.consultor.id, () => revogarConexaoConector(c.id))).toEqual({ ok: false, erro: "Sem permissão" });
    expect(await statusMcp(token)).toBe(200);

    expect(await comSessao(e.diretor.id, () => revogarConexaoConector(c.id))).toEqual({ ok: true });
    expect(revalidatePath).toHaveBeenCalledWith("/admin/integracoes");
    expect(await statusMcp(token)).toBe(401);
    expect(await comSessao(e.diretor.id, () => conexoesDoConector())).toEqual([]);
    expect(await comSessao(e.diretor.id, () => revogarConexaoConector(c.id))).toEqual({ ok: false, erro: "Conexão não encontrada ou já revogada" });
    const aud = await db.select().from(auditoria).where(and(eq(auditoria.tabela, "conector_concessoes"), eq(auditoria.registroId, c.id), eq(auditoria.acao, "excluir")));
    expect(aud).toHaveLength(1);
  });

  it("pessoa desativada continua na lista, com ativo false, e o Diretor ainda revoga", async () => {
    const e = await cenario();
    await emitirToken(e.consultor.id);
    await db.update(usuarios).set({ ativo: false }).where(eq(usuarios.id, e.consultor.id));
    const lista = await comSessao(e.diretor.id, () => conexoesDoConector());
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({ pessoa: "Teste consultor", ativo: false });
    expect(await comSessao(e.diretor.id, () => revogarConexaoConector(lista[0].id))).toEqual({ ok: true });
    expect(await comSessao(e.diretor.id, () => conexoesDoConector())).toEqual([]);
  });
});

describe("conector desligado", () => {
  it("o Diretor ainda lista e revoga as conexões vivas", async () => {
    const e = await cenario();
    const token = await emitirToken(e.consultor.id);
    vi.stubEnv("CONECTOR_CLAUDE_LIGADO", "");
    expect(configConector()).toBeNull();
    const lista = await comSessao(e.diretor.id, () => conexoesDoConector());
    expect(lista).toHaveLength(1);
    expect(lista[0].pessoa).toBe("Teste consultor");
    expect(await comSessao(e.diretor.id, () => revogarConexaoConector(lista[0].id))).toEqual({ ok: true });
    expect(await comSessao(e.diretor.id, () => conexoesDoConector())).toEqual([]);
    // Religado, o token revogado continua sem valer.
    vi.stubEnv("CONECTOR_CLAUDE_LIGADO", "1");
    expect(await statusMcp(token)).toBe(401);
  });
});

describe("cron e cartões", () => {
  const cron = () => {
    vi.stubEnv("CRON_SECRET", "segredo");
    return cronIntegracoes(new Request("http://localhost/api/cron/integracoes", { method: "POST", headers: { authorization: "Bearer segredo" } }));
  };

  it("a rota chama a limpeza e devolve a contagem", async () => {
    vi.mocked(limparClientesSemConcessao).mockResolvedValueOnce(3);
    const r = await cron();
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ conector: { clientesApagados: 3, codigosApagados: 0, tokensApagados: 0 } });
  });

  it("se a limpeza lançar, a rota continua respondendo", async () => {
    vi.mocked(limparClientesSemConcessao).mockRejectedValueOnce(new Error("banco fora"));
    const erro = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await cron();
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ conector: { erro: "servidor" }, enviados: 0 });
    erro.mockRestore();
  });

  it("a ordem dos cartões continua com conector_claude no fim", async () => {
    const e = await cenario();
    expect(INTEGRACOES[INTEGRACOES.length - 1]).toBe("conector_claude");
    const r = await comSessao(e.diretor.id, () => obterIntegracoes());
    expect(r.cartoes[r.cartoes.length - 1].integracao).toBe("conector_claude");
  });
});

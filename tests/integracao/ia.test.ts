import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import type { Perfil } from "@/domain/perfis";
import { db } from "@/server/db/client";
import { auditoria, iaUsos, pessoas, viagemPassageiros } from "@/server/db/schema";
import { conversar } from "@/server/actions/chat";
import { reescreverTexto } from "@/server/actions/ia";
import { testarConexao } from "@/server/actions/integracoes";
import { criarRoteiro } from "@/server/actions/roteiros";
import { configIA, OPENROUTER_URL } from "@/server/integracoes/config";
import { ErroIntegracao } from "@/server/integracoes/http";
import {
  definirProvedorIAParaTestes,
  provedorIA,
  provedorOpenRouter,
  testarIA,
  type MensagemIA,
  type PedidoIA,
  type ProvedorIA,
  type RespostaIA,
} from "@/server/integracoes/ia";
import { obterIntegracoes } from "@/server/queries/integracoes";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { vendida, type Fixture } from "../helpers/venda";

const CHAVE = "sk-or-chave-falsa-secreta";
const MODELO = "openai/gpt-6.2-sol";
const URL_OFICIAL = "https://openrouter.ai/api/v1/chat/completions";
const CFG = { apiKey: CHAVE, modelo: MODELO, url: URL_OFICIAL };

// O ambiente da máquina pode ter uma chave de verdade: todo teste começa com a IA desligada.
beforeEach(() => {
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.stubEnv("OPENROUTER_API_URL", "");
  vi.stubEnv("IA_MODELO", "");
});
afterEach(() => {
  definirProvedorIAParaTestes(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Chamada = { url: string; headers: Headers; body: Record<string, unknown> };

type Mensagem = {
  content?: string | null;
  refusal?: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  reasoning_details?: unknown[];
};

/** Resposta de chat completions do OpenRouter. */
function conclusao(o: { message?: Mensagem; finish_reason?: string | null; model?: string; usage?: Record<string, number> | null } = {}) {
  return {
    id: "gen-falsa",
    object: "chat.completion",
    model: o.model ?? MODELO,
    choices: [
      {
        index: 0,
        finish_reason: o.finish_reason === undefined ? "stop" : o.finish_reason,
        message: { role: "assistant", content: "Texto reescrito.", ...o.message },
      },
    ],
    ...(o.usage === null ? {} : { usage: o.usage ?? { prompt_tokens: 130, completion_tokens: 45, total_tokens: 175 } }),
  };
}

/** `fetch` falso do OpenRouter: guarda os pedidos; cada resposta é o corpo JSON, ou um status de erro (corpo ecoa a chave). */
function apiFalsa(...respostas: (Record<string, unknown> | number | "rede")[]) {
  if (respostas.length === 0) respostas.push(conclusao());
  const chamadas: Chamada[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    chamadas.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    const resposta = respostas[Math.min(chamadas.length - 1, respostas.length - 1)];
    if (resposta === "rede") throw new TypeError("fetch failed");
    if (typeof resposta === "number") return Response.json({ error: { code: resposta, message: `chave inválida ${CHAVE}` } }, { status: resposta });
    return Response.json(resposta);
  }) as typeof fetch;
  return { f, chamadas };
}

const pedido: PedidoIA = {
  sistema: "Sistema de teste",
  mensagens: [{ role: "user", content: "Olá" }],
  esforco: "low",
};

const ferramenta = {
  name: "buscar",
  description: "Busca",
  input_schema: { type: "object" as const, properties: { busca: { type: "string" } }, required: ["busca"], additionalProperties: false },
  strict: true,
};

describe("adaptador OpenRouter (fetch falso)", () => {
  it("pedido: URL, cabeçalhos, modelo, max_tokens, reasoning, provider e a mensagem system primeiro; sem ferramentas, sem tools", async () => {
    const { f, chamadas } = apiFalsa();
    const r = await provedorOpenRouter(CFG, { fetch: f }).responder(pedido);
    expect(chamadas).toHaveLength(1);
    const c = chamadas[0];
    expect(c.url).toBe(URL_OFICIAL);
    expect(c.headers.get("authorization")).toBe(`Bearer ${CHAVE}`);
    expect(c.headers.get("x-title")).toBe("ECLAK Sistema");
    expect(c.headers.get("content-type")).toBe("application/json");
    // Nenhum dado da pessoa nem do site em cabeçalho: só o título.
    expect(c.headers.get("http-referer")).toBeNull();
    expect(c.body).toEqual({
      model: MODELO,
      max_tokens: 16000,
      reasoning: { effort: "low" },
      provider: { data_collection: "deny" },
      messages: [
        { role: "system", content: "Sistema de teste" },
        { role: "user", content: "Olá" },
      ],
    });
    expect(r).toEqual({
      parada: "end_turn",
      texto: "Texto reescrito.",
      conteudo: [{ type: "text", text: "Texto reescrito." }],
      modelo: MODELO,
      tokensEntrada: 130,
      tokensSaida: 45,
    });
  });

  it("esforço médio, max_tokens e ferramentas no formato function com tool_choice auto", async () => {
    const { f, chamadas } = apiFalsa();
    const semStrict = { name: "listar", description: "Lista", input_schema: { type: "object" as const, properties: {}, additionalProperties: false } };
    await provedorOpenRouter(CFG, { fetch: f }).responder({ ...pedido, esforco: "medium", maxTokens: 300, ferramentas: [ferramenta, semStrict] });
    expect(chamadas[0].body).toMatchObject({
      reasoning: { effort: "medium" },
      max_tokens: 300,
      tool_choice: "auto",
      tools: [
        { type: "function", function: { name: "buscar", description: "Busca", parameters: ferramenta.input_schema, strict: true } },
        { type: "function", function: { name: "listar", description: "Lista", parameters: semStrict.input_schema } },
      ],
    });
    expect((chamadas[0].body.tools as { function: object }[])[1].function).not.toHaveProperty("strict");
  });

  it("IA_MODELO troca o modelo; sem ele, openai/gpt-6.2-sol", async () => {
    vi.stubEnv("OPENROUTER_API_KEY", CHAVE);
    expect(configIA()).toEqual({ apiKey: CHAVE, modelo: MODELO, url: URL_OFICIAL });
    vi.stubEnv("IA_MODELO", "anthropic/claude-opus-5.5");
    const { f, chamadas } = apiFalsa();
    await provedorOpenRouter(configIA()!, { fetch: f }).responder(pedido);
    expect(chamadas[0].body.model).toBe("anthropic/claude-opus-5.5");
  });

  it("OPENROUTER_API_URL só vale em loopback HTTP (é o endereço completo)", () => {
    vi.stubEnv("OPENROUTER_API_KEY", CHAVE);
    expect(OPENROUTER_URL).toBe(URL_OFICIAL);
    vi.stubEnv("OPENROUTER_API_URL", "https://evil.io/api/v1/chat/completions");
    expect(configIA()?.url).toBe(URL_OFICIAL);
    vi.stubEnv("OPENROUTER_API_URL", "http://evil.io/api/v1/chat/completions");
    expect(configIA()?.url).toBe(URL_OFICIAL);
    vi.stubEnv("OPENROUTER_API_URL", "http://127.0.0.1:4010/api/v1/chat/completions");
    expect(configIA()?.url).toBe("http://127.0.0.1:4010/api/v1/chat/completions");
  });

  it("tool_calls: parada tool_use com os blocos (id, name, input do JSON), o texto junto e o raciocínio guardado", async () => {
    const detalhes = [{ type: "reasoning.encrypted", data: "cifrado", id: "r1", format: "openai-responses-v1", index: 0 }];
    const { f } = apiFalsa(
      conclusao({
        finish_reason: "tool_calls",
        message: {
          content: "Vou buscar.",
          reasoning_details: detalhes,
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "buscar", arguments: '{"busca":"Itália"}' } },
            { id: "call_2", type: "function", function: { name: "listar", arguments: "{}" } },
          ],
        },
      }),
    );
    const r = await provedorOpenRouter(CFG, { fetch: f }).responder({ ...pedido, ferramentas: [ferramenta] });
    expect(r.parada).toBe("tool_use");
    expect(r.texto).toBe("Vou buscar.");
    expect(r.conteudo).toEqual([
      { type: "raciocinio", detalhes },
      { type: "text", text: "Vou buscar." },
      { type: "tool_use", id: "call_1", name: "buscar", input: { busca: "Itália" } },
      { type: "tool_use", id: "call_2", name: "listar", input: {} },
    ]);
  });

  it.each([
    ["length", "max_tokens"],
    ["content_filter", "refusal"],
    ["error", null],
    [null, null],
  ] as const)("finish_reason %s vira %s", async (finish, parada) => {
    const { f } = apiFalsa(conclusao({ finish_reason: finish, message: { content: "parcial" } }));
    const r = await provedorOpenRouter(CFG, { fetch: f }).responder(pedido);
    expect(r.parada).toBe(parada);
    if (parada === "refusal") expect(r.texto).toBe("");
  });

  it("finish_reason stop com tool_calls (alguns provedores fecham assim): tool_use com os blocos", async () => {
    const { f } = apiFalsa(
      conclusao({ finish_reason: "stop", message: { content: null, tool_calls: [{ id: "c9", type: "function", function: { name: "buscar", arguments: '{"busca":"x"}' } }] } }),
    );
    const r = await provedorOpenRouter(CFG, { fetch: f }).responder({ ...pedido, ferramentas: [ferramenta] });
    expect(r.parada).toBe("tool_use");
    expect(r.conteudo).toEqual([{ type: "tool_use", id: "c9", name: "buscar", input: { busca: "x" } }]);
  });

  it("refusal preenchido: parada refusal e nenhum texto", async () => {
    const { f } = apiFalsa(conclusao({ finish_reason: "stop", message: { content: null, refusal: "Não posso ajudar com isso." } }));
    const r = await provedorOpenRouter(CFG, { fetch: f }).responder(pedido);
    expect(r).toMatchObject({ parada: "refusal", texto: "" });
  });

  it("uso: prompt_tokens e completion_tokens, com o modelo que respondeu; sem usage, zero", async () => {
    const { f } = apiFalsa(
      conclusao({ model: "openai/gpt-6.2-sol-20261115", usage: { prompt_tokens: 900, completion_tokens: 77, total_tokens: 977 } }),
      conclusao({ model: undefined, usage: null }),
    );
    const p = provedorOpenRouter(CFG, { fetch: f });
    expect(await p.responder(pedido)).toMatchObject({ modelo: "openai/gpt-6.2-sol-20261115", tokensEntrada: 900, tokensSaida: 77 });
    expect(await p.responder(pedido)).toMatchObject({ modelo: MODELO, tokensEntrada: 0, tokensSaida: 0 });
  });

  it("Review Focus 1: conversa em duas rodadas — tool_calls com o mesmo id, role tool com o tool_call_id e reasoning_details intactos", async () => {
    const detalhes = [
      { type: "reasoning.summary", summary: "Preciso buscar.", id: "r0", format: "openai-responses-v1", index: 0 },
      { type: "reasoning.encrypted", data: "Zm9vYmFy", id: "r1", format: "openai-responses-v1", index: 1 },
    ];
    const { f, chamadas } = apiFalsa(
      conclusao({
        finish_reason: "tool_calls",
        message: {
          content: "Um momento.",
          reasoning_details: detalhes,
          tool_calls: [
            { id: "call_a", type: "function", function: { name: "buscar", arguments: '{"busca":"Roma"}' } },
            { id: "call_b", type: "function", function: { name: "buscar", arguments: '{"busca":"Paris"}' } },
          ],
        },
      }),
      conclusao({ message: { content: "Achei as duas." } }),
    );
    const p = provedorOpenRouter(CFG, { fetch: f });
    const conversa: MensagemIA[] = [{ role: "user", content: "Busque Roma e Paris" }];
    const r1 = await p.responder({ ...pedido, mensagens: conversa, ferramentas: [ferramenta] });
    conversa.push({ role: "assistant", content: r1.conteudo });
    conversa.push({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "call_a", content: '{"achou":1}' },
        { type: "tool_result", tool_use_id: "call_b", content: "Entrada inválida para buscar.", is_error: true },
      ],
    });
    const r2 = await p.responder({ ...pedido, mensagens: conversa, ferramentas: [ferramenta] });
    expect(r2).toMatchObject({ parada: "end_turn", texto: "Achei as duas." });
    expect(chamadas[1].body.messages).toEqual([
      { role: "system", content: "Sistema de teste" },
      { role: "user", content: "Busque Roma e Paris" },
      {
        role: "assistant",
        content: "Um momento.",
        tool_calls: [
          { id: "call_a", type: "function", function: { name: "buscar", arguments: '{"busca":"Roma"}' } },
          { id: "call_b", type: "function", function: { name: "buscar", arguments: '{"busca":"Paris"}' } },
        ],
        reasoning_details: detalhes,
      },
      // O conteúdo vai como veio (o formato da OpenAI não tem marca de erro; o texto do erro já diz o que houve).
      { role: "tool", tool_call_id: "call_a", content: '{"achou":1}' },
      { role: "tool", tool_call_id: "call_b", content: "Entrada inválida para buscar." },
    ]);
  });

  it("assistente sem texto nem raciocínio: content null e sem reasoning_details; texto do usuário depois dos resultados", async () => {
    const { f, chamadas } = apiFalsa();
    await provedorOpenRouter(CFG, { fetch: f }).responder({
      ...pedido,
      mensagens: [
        { role: "user", content: "Oi" },
        { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "listar", input: {} }] },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "c1", content: "[]" },
            { type: "text", text: "E agora?" },
          ],
        },
        { role: "assistant", content: "Resposta anterior." },
        { role: "user", content: "Obrigado" },
      ],
    });
    expect((chamadas[0].body.messages as unknown[]).slice(1)).toEqual([
      { role: "user", content: "Oi" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "listar", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "[]" },
      { role: "user", content: "E agora?" },
      { role: "assistant", content: "Resposta anterior." },
      { role: "user", content: "Obrigado" },
    ]);
  });

  it.each([["{não é json"], ["[1,2]"], ["null"], ['"texto"'], [""]])("Review Focus 2: arguments %j vira entrada {}", async (args) => {
    const { f } = apiFalsa(
      conclusao({ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "buscar", arguments: args } }] } }),
    );
    const r = await provedorOpenRouter(CFG, { fetch: f }).responder({ ...pedido, ferramentas: [ferramenta] });
    expect(r.parada).toBe("tool_use");
    expect(r.conteudo).toEqual([{ type: "tool_use", id: "c1", name: "buscar", input: {} }]);
  });

  it.each([
    [401, "autenticacao"],
    [402, "limite"],
    [403, "autenticacao"],
    [429, "limite"],
    [400, "recusado"],
    [500, "servidor"],
    [502, "servidor"],
  ] as const)("HTTP %i vira %s; nem a mensagem nem o log têm o corpo ou a chave", async (status, classe) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { f } = apiFalsa(status);
    const erro = await provedorOpenRouter(CFG, { fetch: f })
      .responder(pedido)
      .catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroIntegracao);
    expect(erro).toMatchObject({ classe, status });
    expect(String((erro as Error).message)).not.toContain(CHAVE);
    expect(String((erro as Error).message)).not.toContain("inválida");
    expect(JSON.stringify(log.mock.calls)).not.toContain(CHAVE);
    expect(JSON.stringify(log.mock.calls)).not.toContain("inválida");
  });

  it("200 sem choices (erro dentro do corpo) ou corpo que não é JSON: servidor, sem o corpo na mensagem", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { f } = apiFalsa({ error: { code: 502, message: `provedor caiu ${CHAVE}` } });
    const erro = await provedorOpenRouter(CFG, { fetch: f })
      .responder(pedido)
      .catch((e: unknown) => e);
    expect(erro).toMatchObject({ classe: "servidor" });
    expect(String((erro as Error).message)).not.toContain(CHAVE);
    const g = (async () => new Response("<html>oops</html>", { status: 200 })) as typeof fetch;
    await expect(provedorOpenRouter(CFG, { fetch: g }).responder(pedido)).rejects.toMatchObject({ classe: "servidor" });
  });

  it("429 com retry-after longo: sem nova tentativa, volta logo como limite", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let n = 0;
    const f = (async () => {
      n++;
      return Response.json({ error: { code: 429, message: "x" } }, { status: 429, headers: { "retry-after": "120" } });
    }) as typeof fetch;
    const inicio = Date.now();
    await expect(provedorOpenRouter(CFG, { fetch: f }).responder(pedido)).rejects.toMatchObject({ classe: "limite", status: 429 });
    expect(n).toBe(1);
    expect(Date.now() - inicio).toBeLessThan(2000);
  });

  it("prazo total estourado: o pedido é abortado e vira rede", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Fetch que só termina quando o sinal aborta (como um servidor que não responde).
    const f = ((_: unknown, init?: RequestInit) =>
      new Promise<Response>((_ok, falha) => {
        init?.signal?.addEventListener("abort", () => falha(init.signal?.reason ?? new DOMException("abortado", "AbortError")));
      })) as typeof fetch;
    const inicio = Date.now();
    await expect(provedorOpenRouter(CFG, { fetch: f, prazoMs: 50 }).responder(pedido)).rejects.toMatchObject({ classe: "rede", status: null });
    expect(Date.now() - inicio).toBeLessThan(2000);
  });

  it("falha de rede vira rede, sem status", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { f } = apiFalsa("rede");
    await expect(provedorOpenRouter(CFG, { fetch: f }).responder(pedido)).rejects.toMatchObject({ classe: "rede", status: null });
  });

  it.each(["AbortError", "TimeoutError"])("%s durante a leitura do corpo vira rede", async (nome) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // Cabeçalhos chegam (200), o corpo é abortado no meio.
    const f = (async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('{"id":"gen'));
            c.error(new DOMException("abortado", nome));
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    await expect(provedorOpenRouter(CFG, { fetch: f }).responder(pedido)).rejects.toMatchObject({ classe: "rede", status: null });
  });

  it("prazo do pedido (prazoMs) encurta o prazo total", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const f = ((_: unknown, init?: RequestInit) =>
      new Promise<Response>((_ok, falha) => {
        init?.signal?.addEventListener("abort", () => falha(init.signal?.reason ?? new DOMException("abortado", "AbortError")));
      })) as typeof fetch;
    const inicio = Date.now();
    await expect(provedorOpenRouter(CFG, { fetch: f }).responder({ ...pedido, prazoMs: 50 })).rejects.toMatchObject({ classe: "rede" });
    expect(Date.now() - inicio).toBeLessThan(2000);
  });
});

describe("testarIA", () => {
  it("200 dá ok, com um pedido mínimo (256 tokens, esforço low, sem ferramentas)", async () => {
    const { f, chamadas } = apiFalsa();
    expect(await testarIA(CFG, f)).toEqual({ ok: true });
    expect(chamadas[0].body).toMatchObject({ model: MODELO, max_tokens: 256, reasoning: { effort: "low" } });
    expect(chamadas[0].body).not.toHaveProperty("tools");
  });

  it.each([
    [401, "autenticacao"],
    [402, "limite"],
    [429, "limite"],
    [500, "servidor"],
    ["rede", "rede"],
  ] as const)("%s dá a classe %s", async (falha, classe) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { f } = apiFalsa(falha);
    expect(await testarIA(CFG, f)).toEqual({ ok: false, classe });
  });
});

describe("provedorIA", () => {
  it("desligada (sem OPENROUTER_API_KEY): null; ligada: o OpenRouter com o modelo configurado", () => {
    expect(provedorIA()).toBeNull();
    vi.stubEnv("OPENROUTER_API_KEY", CHAVE);
    expect(provedorIA()?.modelo).toBe(MODELO);
  });
});

describe("chat pelo OpenRouter (fetch falso, ponta a ponta)", () => {
  let f: Fixture;
  beforeEach(async () => {
    await limparBanco();
    f = await vendida();
  });

  it("Review Focus 1 e 2: arguments inválido vira erro de ferramenta, a segunda rodada leva o mesmo id e o raciocínio intacto", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("OPENROUTER_API_KEY", CHAVE);
    const detalhes = [{ type: "reasoning.encrypted", data: "segredo-do-modelo", id: "r1", format: "openai-responses-v1", index: 0 }];
    const { f: buscar, chamadas } = apiFalsa(
      conclusao({
        finish_reason: "tool_calls",
        message: {
          content: null,
          reasoning_details: detalhes,
          tool_calls: [{ id: "call_x", type: "function", function: { name: "buscar_viagens", arguments: '{"busca": "Itál' } }],
        },
      }),
      conclusao({ message: { content: "Não consegui buscar." }, usage: { prompt_tokens: 50, completion_tokens: 5 } }),
    );
    vi.stubGlobal("fetch", buscar);
    const r = await comSessao(f.u.id, () => conversar([{ de: "eu", texto: "Viagens para a Itália?" }]));
    expect(r).toEqual({ ok: true, texto: "Não consegui buscar.", propostas: [] });
    expect(chamadas).toHaveLength(2);
    const mensagens = chamadas[1].body.messages as Record<string, unknown>[];
    expect(mensagens.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(mensagens[2]).toEqual({
      role: "assistant",
      content: null,
      // O id volta igual; o arguments vem da entrada usada ({}), não do texto quebrado.
      tool_calls: [{ id: "call_x", type: "function", function: { name: "buscar_viagens", arguments: "{}" } }],
      reasoning_details: detalhes,
    });
    expect(mensagens[3]).toEqual({ role: "tool", tool_call_id: "call_x", content: "Entrada inválida para buscar_viagens." });
    const [uso] = await db.select().from(iaUsos);
    expect(uso).toMatchObject({ modelo: MODELO, tokensEntrada: 180, tokensSaida: 50 });
  });
});

describe("Testar conexão da IA (Admin › Integrações)", () => {
  let diretor: { id: string };
  beforeEach(async () => {
    await limparBanco();
    diretor = await criarUsuarioTeste("diretor");
  });

  it("desligada: sem chamada; ligada: testável, um pedido mínimo e auditoria só com { ok, classe }", async () => {
    const { f, chamadas } = apiFalsa();
    vi.stubGlobal("fetch", f);
    expect(await comSessao(diretor.id, () => testarConexao("ia"))).toEqual({ ok: false, erro: "Integração desligada" });
    expect(chamadas).toHaveLength(0);

    vi.stubEnv("OPENROUTER_API_KEY", CHAVE);
    const cartao = (await comSessao(diretor.id, () => obterIntegracoes())).cartoes.find((c) => c.integracao === "ia")!;
    expect(cartao.testavel).toBe(true);
    expect(await comSessao(diretor.id, () => testarConexao("ia"))).toEqual({ ok: true, conexao: { ok: true, classe: null } });
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0].url).toBe(URL_OFICIAL);
    expect(chamadas[0].body).toMatchObject({ model: MODELO, reasoning: { effort: "low" }, max_tokens: 256 });
    const [a] = await db.select().from(auditoria).where(eq(auditoria.tabela, "integracoes"));
    expect(a).toMatchObject({ registroId: "ia", acao: "criar", depois: { ok: true, classe: null } });
    expect(await db.select().from(iaUsos)).toEqual([]);
  });

  it("chave recusada (401): o teste falha com autenticacao e nada da chave na auditoria", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("OPENROUTER_API_KEY", CHAVE);
    const { f } = apiFalsa(401);
    vi.stubGlobal("fetch", f);
    expect(await comSessao(diretor.id, () => testarConexao("ia"))).toEqual({ ok: true, conexao: { ok: false, classe: "autenticacao" } });
    const linhas = await db.select().from(auditoria).where(eq(auditoria.tabela, "integracoes"));
    expect(JSON.stringify(linhas)).not.toContain(CHAVE);
  });
});

/** Provedor falso: guarda os pedidos e devolve a resposta dada (ou lança). */
function provedorFalso(resposta: Partial<RespostaIA> | Error = {}) {
  const pedidos: PedidoIA[] = [];
  const p: ProvedorIA = {
    modelo: MODELO,
    async responder(x) {
      pedidos.push(x);
      if (resposta instanceof Error) throw resposta;
      return { parada: "end_turn", texto: "Sugestão da IA.", conteudo: [], modelo: MODELO, tokensEntrada: 200, tokensSaida: 80, ...resposta };
    },
  };
  definirProvedorIAParaTestes(p);
  return pedidos;
}

describe("reescreverTexto", () => {
  let f: Fixture;
  let op: { id: string };
  let roteiroId: string;

  beforeEach(async () => {
    await limparBanco();
    f = await vendida();
    op = await criarUsuarioTeste("operacional");
    const c = await comSessao(op.id, () => criarRoteiro(f.viagemId, { idioma: "italiano", fuso: "Europe/Rome" }));
    if (!c.ok || !("id" in c)) throw new Error(c.ok ? "sem id" : c.erro);
    roteiroId = c.id;
    // Documentos e nascimentos dos passageiros (um com passaporte estrangeiro, fora do padrão).
    const ids = (await db.select({ id: viagemPassageiros.pessoaId }).from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, f.viagemId))).map(
      (l) => l.id,
    );
    const [a, b] = await db.select().from(pessoas).where(inArray(pessoas.id, ids));
    await db.update(pessoas).set({ nascimento: "1980-03-07", cpf: "12345678909", passaporte: "FZ123456" }).where(eq(pessoas.id, a.id));
    await db.update(pessoas).set({ nascimento: "1985-11-02", passaporte: "563829104" }).where(eq(pessoas.id, b.id));
  });

  const TEXTO =
    "Marcos (CPF 123.456.789-09, também 12345678909, passaporte FZ123456) faz aniversário em 07/03/1980 (1980-03-07); " +
    "Júlia nasceu em 1985-11-02, documento 563829104. Embarque em 14/08/2027, total R$ 1.234,56. Buongiorno!";

  it("o texto chega ao provedor com marcadores; a sugestão volta e o uso é gravado sem texto", async () => {
    const pedidos = provedorFalso();
    const r = await comSessao(op.id, () => reescreverTexto({ texto: TEXTO, finalidade: "abertura", idioma: "italiano", roteiroId }));
    expect(r).toEqual({ ok: true, texto: "Sugestão da IA." });
    expect(pedidos).toHaveLength(1);
    const enviado = JSON.stringify(pedidos[0].mensagens);
    for (const sensivel of ["123.456.789-09", "12345678909", "FZ123456", "07/03/1980", "1980-03-07", "1985-11-02", "563829104"])
      expect(enviado).not.toContain(sensivel);
    expect(enviado).toContain("[CPF]");
    expect(enviado).toContain("[PASSAPORTE]");
    expect(enviado).toContain("[NASCIMENTO]");
    expect(enviado).toContain("[DOCUMENTO]");
    // Datas de viagem, valores e a saudação ficam.
    expect(enviado).toContain("14/08/2027");
    expect(enviado).toContain("R$ 1.234,56");
    expect(enviado).toContain("Buongiorno!");
    expect(pedidos[0].esforco).toBe("low");
    expect(pedidos[0].sistema).toContain("Sem emoji");
    expect(pedidos[0].sistema).toContain("italiano");
    expect(pedidos[0].sistema).toContain("Sua viagem");
    expect(pedidos[0].sistema).not.toContain(TEXTO);

    const usos = await db.select().from(iaUsos);
    expect(usos).toHaveLength(1);
    expect(usos[0]).toMatchObject({ usuarioId: op.id, recurso: "reescrever:abertura", modelo: MODELO, tokensEntrada: 200, tokensSaida: 80 });
    expect(Object.keys(usos[0]).sort()).toEqual(["em", "id", "modelo", "recurso", "tokensEntrada", "tokensSaida", "usuarioId"]);
  });

  it("sem roteiro: padrões ainda protegidos; cada finalidade tem a sua instrução e o idioma português não fala de saudação estrangeira", async () => {
    const pedidos = provedorFalso();
    const r = await comSessao(op.id, () => reescreverTexto({ texto: "CPF 123.456.789-09. Dia livre.", finalidade: "daily", idioma: "portugues" }));
    expect(r).toEqual({ ok: true, texto: "Sugestão da IA." });
    expect(JSON.stringify(pedidos[0].mensagens)).toContain("[CPF]");
    expect(pedidos[0].sistema).toContain("*06h20*");
    expect(pedidos[0].sistema).not.toContain("idioma do destino");
    const [u] = await db.select().from(iaUsos);
    expect(u.recurso).toBe("reescrever:daily");
  });

  it("recusa: a mensagem, sem sugestão; o uso (pago) é gravado", async () => {
    provedorFalso({ parada: "refusal", texto: "" });
    expect(await comSessao(op.id, () => reescreverTexto({ texto: "Dica do dia.", finalidade: "dica", idioma: "italiano", roteiroId }))).toEqual({
      ok: false,
      erro: "A IA não respondeu a este pedido",
    });
    expect(await db.select().from(iaUsos)).toHaveLength(1);
  });

  it("resposta cortada (max_tokens) ou vazia: a mensagem", async () => {
    provedorFalso({ parada: "max_tokens", texto: "Pela met" });
    expect(await comSessao(op.id, () => reescreverTexto({ texto: "Dica.", finalidade: "dica", idioma: "italiano" }))).toEqual({
      ok: false,
      erro: "A IA não respondeu a este pedido",
    });
    provedorFalso({ texto: "   " });
    expect(await comSessao(op.id, () => reescreverTexto({ texto: "Dica.", finalidade: "dica", idioma: "italiano" }))).toEqual({
      ok: false,
      erro: "A IA não respondeu a este pedido",
    });
  });

  it("sugestão maior que o campo (dica: 1000) é recusada", async () => {
    provedorFalso({ texto: "a".repeat(1001) });
    expect(await comSessao(op.id, () => reescreverTexto({ texto: "Dica.", finalidade: "dica", idioma: "italiano" }))).toEqual({
      ok: false,
      erro: "A sugestão passou do tamanho do campo. Tente de novo.",
    });
  });

  it("desligada: a mensagem, nenhuma chamada e nada gravado", async () => {
    expect(await comSessao(op.id, () => reescreverTexto({ texto: "Texto.", finalidade: "abertura", idioma: "italiano", roteiroId }))).toEqual({
      ok: false,
      erro: "A IA não está configurada",
    });
    expect(await db.select().from(iaUsos)).toEqual([]);
  });

  it("serviço fora (limite) ou chave recusada: mensagem da classe e nada gravado", async () => {
    provedorFalso(new ErroIntegracao("limite", 429));
    expect(await comSessao(op.id, () => reescreverTexto({ texto: "Texto.", finalidade: "porque", idioma: "italiano" }))).toEqual({
      ok: false,
      erro: "Limite de uso da IA atingido. Tente de novo em alguns minutos.",
    });
    provedorFalso(new ErroIntegracao("limite", 402));
    expect(await comSessao(op.id, () => reescreverTexto({ texto: "Texto.", finalidade: "porque", idioma: "italiano" }))).toEqual({
      ok: false,
      erro: "Crédito da IA esgotado. Avise o Diretor.",
    });
    provedorFalso(new ErroIntegracao("autenticacao", 401));
    expect(await comSessao(op.id, () => reescreverTexto({ texto: "Texto.", finalidade: "porque", idioma: "italiano" }))).toEqual({
      ok: false,
      erro: "A chave da IA foi recusada. Avise o Diretor.",
    });
    expect(await db.select().from(iaUsos)).toEqual([]);
  });

  it("validação: vazio, longo demais, finalidade e roteiro desconhecidos; nada chega ao provedor", async () => {
    const pedidos = provedorFalso();
    const chamar = (d: Parameters<typeof reescreverTexto>[0]) => comSessao(op.id, () => reescreverTexto(d));
    expect(await chamar({ texto: "   ", finalidade: "dica", idioma: "italiano" })).toEqual({ ok: false, erro: "Escreva o texto antes de reescrever" });
    expect(await chamar({ texto: "a".repeat(4001), finalidade: "abertura", idioma: "italiano" })).toEqual({
      ok: false,
      erro: "Texto longo demais para reescrever (até 4.000 caracteres)",
    });
    expect(await chamar({ texto: "Texto.", finalidade: "outra" as "dica", idioma: "italiano" })).toMatchObject({ ok: false });
    expect(await chamar({ texto: "Texto.", finalidade: "dica", idioma: "italiano", roteiroId: "00000000-0000-4000-8000-000000000000" })).toEqual({
      ok: false,
      erro: "Roteiro não encontrado",
    });
    expect(pedidos).toEqual([]);
    expect(await db.select().from(iaUsos)).toEqual([]);
  });

  it.each(["diretor", "consultor", "operacional", "fin_operacional", "fin_estrategico"] as Perfil[])("%s pode reescrever", async (perfil) => {
    provedorFalso();
    const u = await criarUsuarioTeste(perfil);
    expect(await comSessao(u.id, () => reescreverTexto({ texto: "Texto.", finalidade: "dica", idioma: "italiano", roteiroId }))).toEqual({
      ok: true,
      texto: "Sugestão da IA.",
    });
  });
});

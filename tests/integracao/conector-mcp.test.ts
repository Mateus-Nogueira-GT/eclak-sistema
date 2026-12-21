import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { DELETE, GET, OPTIONS, PATCH, POST, PUT } from "@/app/api/mcp/route";
import { usuarioAtivoPorId, type UsuarioAtual } from "@/server/auth";
import { emitirCodigo, registrarCliente, trocarToken, validarPedido } from "@/server/conector/oauth";
import { db } from "@/server/db/client";
import {
  auditoria,
  clientes,
  conectorConcessoes,
  cotacoes,
  fornecedores,
  itensViagem,
  pesquisasHoteis,
  pessoas,
  usuarios,
  viagemPassageiros,
  viagens,
} from "@/server/db/schema";
import { configConector } from "@/server/integracoes/config";
import { criarUsuarioTeste, limparBanco } from "../helpers/db";

const SITE = "http://127.0.0.1:3999";
const RECURSO = `${SITE}/api/mcp`;
const RETORNO = "https://claude.ai/api/mcp/auth_callback";
const DESAFIO = `Bearer resource_metadata="${SITE}/.well-known/oauth-protected-resource/api/mcp", scope="pesquisa-hoteis"`;

/** O que nunca pode sair pelo conector (nomes, documentos, contato, nascimentos, observações, valores internos). */
const SIGILOSOS = [
  "Sigilos",
  "52998224725",
  "529.982.247-25",
  "FX987654",
  "65999887766",
  "sigilo@exemplo.test",
  "1980-03-15",
  "2019-08-20",
  "2012-01-05",
  "1950-05-05",
  "15/03/1980",
  "Y99887766",
  "contato@",
  "SECRETA",
  "Janela",
  "valor_brl",
  "valorBrl",
  "comissao",
  "cambio",
  "7500.00",
  "750000",
];

function ligar() {
  vi.stubEnv("CONECTOR_CLAUDE_LIGADO", "1");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
}

function cfg() {
  const c = configConector();
  if (!c) throw new Error("conector desligado no teste");
  return c;
}

async function usuario(perfil: Parameters<typeof criarUsuarioTeste>[0]): Promise<UsuarioAtual> {
  const { id } = await criarUsuarioTeste(perfil);
  const u = await usuarioAtivoPorId(id);
  if (!u) throw new Error("usuário de teste inativo");
  return u;
}

/** Token de acesso emitido pelo fluxo da Task 3: registro, pedido, código e troca. */
async function tokenDe(u: UsuarioAtual): Promise<string> {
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
      state: "estado",
    }),
    cfg(),
  );
  if (!pedido.ok) throw new Error("pedido recusado");
  const code = new URL(await emitirCodigo(u, pedido.pedido)).searchParams.get("code")!;
  const r = await trocarToken(
    new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: RETORNO,
      client_id: reg.corpo.client_id,
      code_verifier: verifier,
      resource: RECURSO,
    }),
    cfg(),
  );
  if (!r.ok) throw new Error(`troca falhou: ${r.erro.corpo.error}`);
  return r.corpo.access_token;
}

let proximoId = 0;

/** Pedido JSON-RPC na revisão 2025 (sem envelope) ou na 2026-07-28 (com o envelope `_meta` em cada pedido). */
function pedidoMcp(token: string | null, method: string, params: Record<string, unknown> = {}, versao = "2025-11-25"): Request {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": versao,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  if (versao === "2026-07-28") {
    headers["mcp-method"] = method;
    if (typeof params.name === "string") headers["mcp-name"] = params.name;
  }
  const envelope =
    versao === "2026-07-28"
      ? {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": versao,
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "teste", version: "1" },
          },
        }
      : {};
  return new Request(RECURSO, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: ++proximoId, method, params: { ...params, ...envelope } }),
  });
}

type Mensagem = { result?: Record<string, unknown>; error?: { message: string } };

/** Corpo JSON-RPC da resposta, em JSON ou em SSE (linhas `data:`). */
async function mensagem(r: Response): Promise<Mensagem> {
  expect(r.status).toBe(200);
  const texto = await r.text();
  if ((r.headers.get("content-type") ?? "").includes("text/event-stream")) {
    const dados = texto
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim());
    expect(dados).toHaveLength(1);
    return JSON.parse(dados[0]);
  }
  return JSON.parse(texto);
}

async function rpc(token: string, method: string, params: Record<string, unknown> = {}, versao?: string): Promise<Mensagem> {
  return mensagem(await POST(pedidoMcp(token, method, params, versao)));
}

type Chamada = { erro: boolean; texto: string; dados: Record<string, unknown> | undefined; bruto: string };

async function chamar(token: string, nome: string, args: unknown): Promise<Chamada> {
  const m = await rpc(token, "tools/call", { name: nome, arguments: args });
  expect(m.error).toBeUndefined();
  const r = m.result as { content: { type: string; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
  expect(r.content[0].type).toBe("text");
  return { erro: r.isError === true, texto: r.content[0].text, dados: r.structuredContent, bruto: JSON.stringify(m) };
}

function semSigilo(bruto: string) {
  for (const s of SIGILOSOS) expect(bruto, `vazou "${s}"`).not.toContain(s);
}

type Cenario = Awaited<ReturnType<typeof cenario>>;

/**
 * Cliente 1 (do consultor): viagens 1 (em edição, com passageiros, itens e cotações), 2 (vendida), 3 (aprovada) e 4
 * (excluída). Cliente 2 (do outro consultor): viagem 1 em edição.
 */
async function cenario() {
  const [diretor, operacional, consultor, outroConsultor] = await Promise.all([
    usuario("diretor"),
    usuario("operacional"),
    usuario("consultor"),
    usuario("consultor"),
  ]);
  const [c1] = await db
    .insert(clientes)
    .values({
      grupo: "Família Sigilosa Souza",
      tipo: "familia",
      filial: "Rondonópolis",
      telefone: "65999887766",
      email: "sigilo@exemplo.test",
      prefQuarto: "Cama de casal",
      prefAlimentacao: "Vegetariana",
      prefAssento: "Janela",
      observacoes: "OBSERVACAO SECRETA do cliente",
    })
    .returning();
  const [c2] = await db
    .insert(clientes)
    .values({ grupo: "Cliente Outro Sigiloso", tipo: "casal", filial: "Rondonópolis", telefone: "66988887777" })
    .returning();
  const base = { destino: "Paris", inicio: "2027-06-10", fim: "2027-06-17", filial: "Rondonópolis" as const };
  const [v1, v2, v3, v4] = await db
    .insert(viagens)
    .values([
      { ...base, clienteId: c1.id, seq: 1, consultorId: consultor.id, observacoes: "OBS SECRETA da viagem" },
      { ...base, clienteId: c1.id, seq: 2, destino: "Lisboa", inicio: "2027-03-01", fim: "2027-03-08", consultorId: consultor.id, status: "vendida" },
      { ...base, clienteId: c1.id, seq: 3, destino: "Roma - FAMILIA SIGILOSA SOUZA", inicio: "2027-09-01", fim: "2027-09-08", consultorId: consultor.id, status: "aprovado" },
      { ...base, clienteId: c1.id, seq: 4, destino: "Excluída", consultorId: consultor.id, excluidoEm: new Date() },
    ])
    .returning();
  const [o1] = await db
    .insert(viagens)
    .values({ ...base, clienteId: c2.id, seq: 1, destino: "Madri", inicio: "2027-01-05", fim: "2027-01-12", consultorId: outroConsultor.id })
    .returning();

  const ps = await db
    .insert(pessoas)
    .values([
      { clienteId: c1.id, titular: true, ordem: 1, nome: "Joana Sigilosa", nascimento: "1980-03-15", cpf: "52998224725", passaporte: "FX987654" },
      { clienteId: c1.id, ordem: 2, nome: "Pedro Sigiloso", nascimento: "2019-08-20", passaporte: "Y99887766" },
      { clienteId: c1.id, ordem: 3, nome: "Ana Beatriz Sigilosa", nascimento: "2012-01-05" },
      { clienteId: c1.id, ordem: 4, nome: "Tio Sigiloso", nascimento: null },
      { clienteId: c1.id, ordem: 5, nome: "Avó Sigilosa", nascimento: "1950-05-05", removidoEm: new Date() },
      { clienteId: c1.id, ordem: 6, nome: "Jean-Luc Sigiloso Pereira", nascimento: null, removidoEm: new Date() },
    ])
    .returning();
  await db.insert(viagemPassageiros).values(ps.map((p) => ({ viagemId: v1.id, pessoaId: p.id })));

  const [hotel, transfer] = await db
    .insert(itensViagem)
    .values([
      { viagemId: v1.id, ordem: 1, tipo: "Hotelaria", servico: "Hotel Lumière", cidade: "Paris", checkin: "2027-06-10", checkout: "2027-06-17", diarias: 7 },
      { viagemId: v1.id, ordem: 2, tipo: "Transfer", servico: "Transfer CPF 529.982.247-25", cidade: "Paris" },
      { viagemId: v1.id, ordem: 3, tipo: "Passeio", servico: "Item excluído", excluidoEm: new Date() },
      { viagemId: v1.id, ordem: 4, tipo: "Hotelaria", servico: "Taxa automática", automatico: true },
      // Texto livre com nomes, grupo, e-mail, nascimento e passaporte estrangeiro conhecidos (só a máscara os tira).
      {
        viagemId: v1.id,
        ordem: 5,
        tipo: "Passeio",
        servico:
          "Passeio de Joana Sigilosa, ana sigilosa, avo sigilosa e Jean-Luc Pereira (Família Sigilosa Souza), joana.contato@exemplo.test",
        cidade: "Sintra, nasc 15/03/1980, passaporte Y99887766",
      },
    ])
    .returning();
  const [alfa] = await db
    .insert(fornecedores)
    .values({ nome: "Operadora Alfa", tipos: ["Operadora"], modalidade: "net", comissaoPct: "12.5" })
    .returning();
  await db.insert(cotacoes).values([
    {
      itemId: hotel.id,
      fornecedorId: alfa.id,
      moeda: "EUR",
      valorOriginal: 123450n,
      cambioComercial: "6.0753",
      cambioAplicado: "6.0753",
      valorBrl: 750000n,
      comissaoPct: "12.5",
      escolhida: true,
      criadoEm: new Date("2026-12-01T12:00:00Z"),
    },
    {
      itemId: hotel.id,
      fornecedorId: null,
      moeda: "USD",
      valorOriginal: 99900n,
      valorBrl: 550000n,
      criadoEm: new Date("2026-12-02T12:00:00Z"),
    },
    { itemId: hotel.id, fornecedorId: alfa.id, moeda: "EUR", valorOriginal: 1n, valorBrl: 6n, excluidoEm: new Date() },
    { itemId: transfer.id, fornecedorId: alfa.id, moeda: "BRL", valorOriginal: 35000n, valorBrl: 35000n },
  ]);

  return { diretor, operacional, consultor, outroConsultor, v1, v2, v3, v4, o1 };
}

function pesquisa(extra: Record<string, unknown> = {}) {
  return {
    codigo: "ECL-0001-01",
    operadora: "Operadora Alfa",
    data_cotacao: "2026-12-15",
    resumo: "Três hotéis conferidos.",
    fichas: [
      {
        nome: "Hotel Lumière",
        categoria: "4 estrelas",
        endereco: "Rue X, 10",
        avaliacao: "8,7/10",
        avaliacao_fonte: "booking.com",
        preco_web: {
          moeda: "EUR",
          valor: "180.00",
          base: "por_noite",
          site: "booking.com",
          consultado_em: "2026-12-18",
          datas: "10 a 17/06/2027",
        },
        preco_cotacao: { moeda: "EUR", valor: "1234.50", base: "total" },
        pontos_atencao: "Taxa de turismo não inclusa.",
        links: ["https://exemplo.com/hotel"],
      },
    ],
    ...extra,
  };
}

beforeEach(async () => {
  await limparBanco();
  ligar();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("acesso", () => {
  it("sem Authorization → 401 com o desafio exato; token inválido também", async () => {
    for (const token of [null, "x".repeat(43)]) {
      const r = await POST(pedidoMcp(token, "tools/list"));
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toBe(DESAFIO);
    }
  });

  it("token de outro resource → 401", async () => {
    const u = await usuario("diretor");
    const token = await tokenDe(u);
    await db.update(conectorConcessoes).set({ resource: "http://127.0.0.1:4000/api/mcp" });
    const r = await POST(pedidoMcp(token, "tools/list"));
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toBe(DESAFIO);
  });

  it("desligado → 404 em todos os métodos, mesmo com token; religado, o token volta a valer", async () => {
    const u = await usuario("operacional");
    const token = await tokenDe(u);
    vi.stubEnv("CONECTOR_CLAUDE_LIGADO", "");
    expect((await POST(pedidoMcp(token, "tools/list"))).status).toBe(404);
    expect((await POST(pedidoMcp(null, "tools/list"))).status).toBe(404);
    for (const metodo of [GET, DELETE, PUT, PATCH, OPTIONS]) expect((await metodo()).status).toBe(404);
    ligar();
    const m = await rpc(token, "tools/list");
    expect((m.result?.tools as unknown[]).length).toBe(3);
  });

  it("GET, DELETE e os demais métodos → 405 com o conector ligado", async () => {
    for (const metodo of [GET, DELETE, PUT, PATCH, OPTIONS]) {
      const r = await metodo();
      expect(r.status).toBe(405);
      expect(r.headers.get("allow")).toBe("POST");
    }
  });

  it("usuário desativado entre duas chamadas → a segunda recebe 401", async () => {
    const u = await usuario("consultor");
    const token = await tokenDe(u);
    expect((await POST(pedidoMcp(token, "tools/list"))).status).toBe(200);
    await db.update(usuarios).set({ ativo: false }).where(eq(usuarios.id, u.id));
    const r = await POST(pedidoMcp(token, "tools/list"));
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toBe(DESAFIO);
  });

  it("perfil trocado para financeiro (fin_operacional) → 401", async () => {
    const u = await usuario("consultor");
    const token = await tokenDe(u);
    await db.update(usuarios).set({ perfil: "fin_operacional" }).where(eq(usuarios.id, u.id));
    expect((await POST(pedidoMcp(token, "tools/list"))).status).toBe(401);
  });
});

describe("protocolo", () => {
  it("initialize traz as instruções do servidor", async () => {
    const token = await tokenDe(await usuario("diretor"));
    const m = await rpc(token, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "teste", version: "1" },
    });
    const r = m.result as { instructions: string; capabilities: { tools?: unknown } };
    expect(r.capabilities.tools).toEqual({ listChanged: false });
    expect(r.instructions).toContain("pesquisa");
    expect(r.instructions).toContain("ECL-");
  });

  it("revisão 2026-07-28 (envelope por pedido): lista e chama as ferramentas com o usuário do token", async () => {
    const c = await cenario();
    const token = await tokenDe(c.consultor);
    const lista = await rpc(token, "tools/list", {}, "2026-07-28");
    expect((lista.result?.tools as unknown[]).length).toBe(3);
    const m = await rpc(token, "tools/call", { name: "ler_viagem", arguments: { codigo: "ECL-0001-01" } }, "2026-07-28");
    const r = m.result as { content: { text: string }[]; isError?: boolean };
    expect(r.isError).not.toBe(true);
    expect(JSON.parse(r.content[0].text).viagem.codigo).toBe("ECL-0001-01");
    semSigilo(JSON.stringify(m));
    const outro = await rpc(await tokenDe(c.outroConsultor), "tools/call", { name: "ler_viagem", arguments: { codigo: "ECL-0001-01" } }, "2026-07-28");
    expect(outro.result).toMatchObject({ isError: true, content: [{ type: "text", text: "Viagem não encontrada" }] });
  });

  it("tools/list → as 3 ferramentas com títulos e dicas", async () => {
    const token = await tokenDe(await usuario("consultor"));
    const m = await rpc(token, "tools/list");
    const tools = m.result?.tools as { name: string; title: string; annotations: Record<string, unknown>; inputSchema: { type: string } }[];
    const porNome = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(Object.keys(porNome).sort()).toEqual(["buscar_viagens", "ler_viagem", "salvar_pesquisa_hoteis"]);
    expect(porNome.buscar_viagens.title).toBe("Buscar viagens");
    expect(porNome.buscar_viagens.annotations).toMatchObject({ readOnlyHint: true });
    expect(porNome.ler_viagem.title).toBe("Ler viagem");
    expect(porNome.ler_viagem.annotations).toMatchObject({ readOnlyHint: true });
    expect(porNome.salvar_pesquisa_hoteis.title).toBe("Salvar pesquisa de hotéis");
    expect(porNome.salvar_pesquisa_hoteis.annotations).toMatchObject({ destructiveHint: false, idempotentHint: false });
    expect(porNome.salvar_pesquisa_hoteis.annotations.readOnlyHint).not.toBe(true);
    for (const t of tools) expect(t.inputSchema.type).toBe("object");
    // A ficha completa é anunciada ao Claude no esquema de entrada.
    expect(JSON.stringify(porNome.salvar_pesquisa_hoteis.inputSchema)).toContain("preco_cotacao");
  });
});

describe("buscar_viagens", () => {
  let c: Cenario;
  beforeEach(async () => {
    c = await cenario();
  });

  const codigos = (r: Chamada) => (r.dados?.viagens as { codigo: string }[]).map((v) => v.codigo);

  it("consultor vê só as dele; padrão em edição e devolvida; todas sem as excluídas", async () => {
    const token = await tokenDe(c.consultor);
    const padrao = await chamar(token, "buscar_viagens", {});
    expect(padrao.erro).toBe(false);
    expect(padrao.dados).toEqual({
      viagens: [{ codigo: "ECL-0001-01", destino: "Paris", inicio: "2027-06-10", fim: "2027-06-17", situacao: "em_edicao" }],
    });
    expect(JSON.parse(padrao.texto)).toEqual(padrao.dados);
    expect(codigos(await chamar(token, "buscar_viagens", { situacao: "todas" }))).toEqual([
      "ECL-0001-02",
      "ECL-0001-01",
      "ECL-0001-03",
    ]);
    await db.update(viagens).set({ status: "devolvido" }).where(eq(viagens.id, c.v3.id));
    expect(codigos(await chamar(token, "buscar_viagens", {}))).toEqual(["ECL-0001-01", "ECL-0001-03"]);
    expect(codigos(await chamar(token, "buscar_viagens", { situacao: "devolvido" }))).toEqual(["ECL-0001-03"]);
    expect(codigos(await chamar(token, "buscar_viagens", { codigo: "ECL-0001" }))).toEqual([
      "ECL-0001-02",
      "ECL-0001-01",
      "ECL-0001-03",
    ]);
    expect(codigos(await chamar(token, "buscar_viagens", { codigo: "ECL-0002-01" }))).toEqual([]);
  });

  it("Diretor e Operacional veem todas; nenhum nome de cliente na saída", async () => {
    for (const u of [c.diretor, c.operacional]) {
      const token = await tokenDe(u);
      const r = await chamar(token, "buscar_viagens", { situacao: "todas" });
      expect(codigos(r)).toEqual(["ECL-0002-01", "ECL-0001-02", "ECL-0001-01", "ECL-0001-03"]);
      semSigilo(r.bruto);
      const roma = (r.dados?.viagens as { codigo: string; destino: string }[]).find((v) => v.codigo === "ECL-0001-03");
      expect(roma?.destino).toBe("Roma - FAMILIA [NOME]");
      expect(codigos(await chamar(token, "buscar_viagens", { codigo: "ecl 2-1" }))).toEqual(["ECL-0002-01"]);
    }
  });

  it("entrada fora do formato → recusa em português", async () => {
    const token = await tokenDe(c.consultor);
    const r = await chamar(token, "buscar_viagens", { codigo: "xyz" });
    expect(r).toMatchObject({ erro: true, texto: "Use o código da viagem, como ECL-0147-01." });
    const s = await chamar(token, "buscar_viagens", { situacao: "vendida" });
    expect(s.erro).toBe(true);
    expect(s.texto).toContain("situacao");
    expect(s.texto).not.toMatch(/Input validation error|Invalid/);
  });
});

describe("ler_viagem", () => {
  let c: Cenario;
  beforeEach(async () => {
    c = await cenario();
  });

  it("revisão 2: nome solto no texto e passageiro de outro cadastro não chegam ao Claude", async () => {
    const [c2] = await db.select().from(clientes).where(eq(clientes.grupo, "Cliente Outro Sigiloso"));
    const [alheio] = await db
      .insert(pessoas)
      .values({ clienteId: c2.id, titular: true, ordem: 1, nome: "Visitante Alheio", nascimento: "1990-01-01" })
      .returning();
    await db.insert(viagemPassageiros).values({ viagemId: c.v1.id, pessoaId: alheio.id });
    await db.insert(itensViagem).values([
      { viagemId: c.v1.id, ordem: 6, tipo: "Passeio", servico: "As hóspedes são Joana e Ana; quarto do Pedro e da família Souza", cidade: "Paris" },
      { viagemId: c.v1.id, ordem: 7, tipo: "Transfer", servico: "Transfer do Alheio (Jean e Luc juntos)", cidade: "Paris" },
    ]);
    const r = await chamar(await tokenDe(c.consultor), "ler_viagem", { codigo: "ECL-0001-01" });
    expect(r.erro).toBe(false);
    expect(r.bruto).not.toMatch(/Joana|Pedro|Sigilos|Souza|Alheio|Visitante|\bAna\b|\bJean\b|\bLuc\b/i);
    expect(r.bruto).toContain("As hóspedes são [NOME] e [NOME]; quarto do [NOME] e da família [NOME]");
  });

  it("revisão 2: documento e nascimento disfarçados (largura total, caractere invisível) também são mascarados", async () => {
    await db.insert(itensViagem).values({
      viagemId: c.v1.id,
      ordem: 8,
      tipo: "Passeio",
      servico: "CPF \uff15\uff12\uff19.982.247-25, passaporte Y99\u200b887766, nasc 15/03/19\u00ad80",
      cidade: "Paris",
    });
    const r = await chamar(await tokenDe(c.consultor), "ler_viagem", { codigo: "ECL-0001-01" });
    expect(r.erro).toBe(false);
    expect(r.bruto).not.toMatch(/982\.247|Y99|887766|15\/03\/19|\uff15|\u200b|\u00ad/);
  });

  it('"ecl 1-1" resolve a viagem com passageiros, preferências, itens e cotações, sem dado pessoal', async () => {
    const token = await tokenDe(c.consultor);
    const r = await chamar(token, "ler_viagem", { codigo: "ecl 1-1" });
    expect(r.erro).toBe(false);
    const v = r.dados?.viagem as Record<string, unknown>;
    expect(v).toMatchObject({
      codigo: "ECL-0001-01",
      destino: "Paris",
      inicio: "2027-06-10",
      fim: "2027-06-17",
      situacao: "em_edicao",
      adultos: 1,
      idadesCriancas: [7, 15],
      passageirosSemNascimento: 1,
      preferencias: { quarto: "Cama de casal", alimentacao: "Vegetariana" },
      pesquisas: [],
    });
    const itens = v.itens as { servico: string; cotacoes: unknown[] }[];
    expect(itens).toHaveLength(3);
    expect(itens[0]).toEqual({
      tipo: "Hotelaria",
      servico: "Hotel Lumière",
      cidade: "Paris",
      checkin: "2027-06-10",
      checkout: "2027-06-17",
      diarias: 7,
      cotacoes: [
        { fornecedor: "Operadora Alfa", moeda: "EUR", valor: "1234.50", escolhida: true },
        { fornecedor: null, moeda: "USD", valor: "999.00", escolhida: false },
      ],
    });
    expect(itens[1]).toMatchObject({
      tipo: "Transfer",
      servico: "Transfer CPF [CPF]",
      cotacoes: [{ fornecedor: "Operadora Alfa", moeda: "BRL", valor: "350.00", escolhida: false }],
    });
    // A máscara recebe os valores conhecidos: nascimento em dd/mm/aaaa e passaporte fora do padrão só saem por eles.
    expect(itens[2]).toMatchObject({
      tipo: "Passeio",
      servico: "Passeio de [NOME], [NOME], [NOME] e [NOME] (Família [NOME]), [EMAIL]",
      cidade: "Sintra, nasc [NASCIMENTO], passaporte [DOCUMENTO]",
    });
    semSigilo(r.bruto);
    expect(r.bruto).not.toContain("Taxa automática");
    expect(r.bruto).not.toContain("Item excluído");
  });

  it("Diretor e Operacional leem a viagem de qualquer consultor", async () => {
    for (const u of [c.diretor, c.operacional]) {
      const r = await chamar(await tokenDe(u), "ler_viagem", { codigo: "ECL-0002-01" });
      expect(r.erro).toBe(false);
      expect((r.dados?.viagem as { destino: string }).destino).toBe("Madri");
    }
  });

  it("formato errado, outro consultor, excluída e código curto ambíguo", async () => {
    const token = await tokenDe(c.consultor);
    expect(await chamar(token, "ler_viagem", { codigo: "xyz" })).toMatchObject({
      erro: true,
      texto: "Use o código da viagem, como ECL-0147-01.",
    });
    for (const codigo of ["ECL-0002-01", "ECL-0002", "ECL-0001-04", "ECL-0009-01"]) {
      expect(await chamar(token, "ler_viagem", { codigo })).toMatchObject({ erro: true, texto: "Viagem não encontrada" });
    }
    const curto = await chamar(token, "ler_viagem", { codigo: "ECL-0001" });
    expect(curto.erro).toBe(true);
    expect(curto.texto).toContain("ECL-0001-01");
    // O outro consultor tem uma viagem só do cliente 2: o código curto resolve.
    const outro = await chamar(await tokenDe(c.outroConsultor), "ler_viagem", { codigo: "ECL-0002" });
    expect(outro.erro).toBe(false);
    expect((outro.dados?.viagem as { codigo: string }).codigo).toBe("ECL-0002-01");
  });

  it("lista as pesquisas salvas (mais nova primeiro) com operadora e nomes dos hotéis", async () => {
    const token = await tokenDe(c.consultor);
    expect((await chamar(token, "salvar_pesquisa_hoteis", pesquisa())).erro).toBe(false);
    expect((await chamar(token, "salvar_pesquisa_hoteis", pesquisa({ operadora: "Operadora Beta" }))).erro).toBe(false);
    const r = await chamar(token, "ler_viagem", { codigo: "ECL-0001-01" });
    const ps = (r.dados?.viagem as { pesquisas: { criadaEm: string; operadora: string; hoteis: string[] }[] }).pesquisas;
    expect(ps.map((p) => p.operadora)).toEqual(["Operadora Beta", "Operadora Alfa"]);
    expect(ps[0].hoteis).toEqual(["Hotel Lumière"]);
    expect(Number.isNaN(Date.parse(ps[0].criadaEm))).toBe(false);
  });
});

describe("salvar_pesquisa_hoteis", () => {
  let c: Cenario;
  beforeEach(async () => {
    c = await cenario();
  });

  it("revisão 2, P3: Unicode incompleto no link é recusado dizendo o campo, sem erro genérico", async () => {
    const token = await tokenDe(c.consultor);
    const base = pesquisa();
    const r = await chamar(token, "salvar_pesquisa_hoteis", pesquisa({ fichas: [{ ...base.fichas[0], links: ["https://a.com/\ud83d"] }] }));
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("fichas[0].links[0]");
  });

  it("revisão 2, P3: Unicode incompleto na ficha não derruba a gravação", async () => {
    const token = await tokenDe(c.consultor);
    const base = pesquisa();
    const r = await chamar(token, "salvar_pesquisa_hoteis", pesquisa({ fichas: [{ ...base.fichas[0], nome: "Hotel\ud83d Lumière" }] }));
    expect(r.texto).not.toMatch(/tente de novo/i);
    expect(r.erro).toBe(false);
    const [p] = await db.select().from(pesquisasHoteis);
    expect((p.fichas as { nome: string }[])[0].nome).toBe("Hotel Lumière");
  });

  it("revisão 2, P2: preço da web sem link da fonte é recusado dizendo o campo", async () => {
    const token = await tokenDe(c.consultor);
    const base = pesquisa();
    const r = await chamar(token, "salvar_pesquisa_hoteis", pesquisa({ fichas: [{ ...base.fichas[0], links: [] }] }));
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("fichas[0].links");
    expect(await db.select().from(pesquisasHoteis)).toHaveLength(0);
  });

  it("P4: caractere nulo no resumo e na ficha não derruba a gravação", async () => {
    const token = await tokenDe(c.consultor);
    const base = pesquisa();
    const enviada = pesquisa({
      resumo: "Três\u0000 hotéis",
      fichas: [{ ...base.fichas[0], nome: "Hotel\u0000 Lumière" }],
    });
    const r = await chamar(token, "salvar_pesquisa_hoteis", enviada);
    expect(r.texto).not.toMatch(/tente de novo/i);
    expect(r.erro).toBe(false);
    const [p] = await db.select().from(pesquisasHoteis);
    expect(p.resumo).toBe("Três hotéis");
    expect((p.fichas as { nome: string }[])[0].nome).toBe("Hotel Lumière");
  });

  it("P3: link https que a tela não interpreta é recusado dizendo o campo", async () => {
    const token = await tokenDe(c.consultor);
    const base = pesquisa();
    const r = await chamar(token, "salvar_pesquisa_hoteis", pesquisa({ fichas: [{ ...base.fichas[0], links: ["https://?x"] }] }));
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("fichas[0].links[0]");
    expect(await db.select().from(pesquisasHoteis)).toHaveLength(0);
  });

  it("grava com a viagem em edição e audita com o usuário do token", async () => {
    const token = await tokenDe(c.consultor);
    const gravada = pesquisa();
    // Chaves fora do esquema (na pesquisa e dentro da ficha) não são gravadas.
    const enviada = pesquisa({ extra: "ignorado", fichas: [{ ...gravada.fichas[0], html: "<script>x</script>" }] });
    const r = await chamar(token, "salvar_pesquisa_hoteis", enviada);
    expect(r.erro).toBe(false);
    expect(r.dados).toEqual({ codigo: "ECL-0001-01", caminho: `/viagens/${c.v1.id}#pesquisas-hoteis` });
    const [p] = await db.select().from(pesquisasHoteis);
    expect(p).toMatchObject({
      viagemId: c.v1.id,
      operadora: "Operadora Alfa",
      dataCotacao: "2026-12-15",
      resumo: gravada.resumo,
      criadaPor: c.consultor.id,
      excluidaEm: null,
    });
    expect(p.fichas).toEqual(gravada.fichas);
    const auds = await db
      .select()
      .from(auditoria)
      .where(and(eq(auditoria.tabela, "pesquisas_hoteis"), eq(auditoria.registroId, p.id)));
    expect(auds).toHaveLength(1);
    expect(auds[0]).toMatchObject({ acao: "criar", usuarioId: c.consultor.id });
    expect(auds[0].depois).toEqual({ viagemId: c.v1.id, operadora: "Operadora Alfa", fichas: 1 });
  });

  it("viagem devolvida também grava", async () => {
    await db.update(viagens).set({ status: "devolvido" }).where(eq(viagens.id, c.v1.id));
    const r = await chamar(await tokenDe(c.diretor), "salvar_pesquisa_hoteis", pesquisa());
    expect(r.erro).toBe(false);
  });

  it("viagem vendida ou aprovada → recusa com a situação", async () => {
    const token = await tokenDe(c.consultor);
    const vendida = await chamar(token, "salvar_pesquisa_hoteis", pesquisa({ codigo: "ECL-0001-02" }));
    expect(vendida.erro).toBe(true);
    expect(vendida.texto).toContain("em edição ou devolvida");
    expect(vendida.texto).toContain("Vendida");
    const aprovada = await chamar(token, "salvar_pesquisa_hoteis", pesquisa({ codigo: "ECL-0001-03" }));
    expect(aprovada.erro).toBe(true);
    expect(aprovada.texto).toContain("Aprovado");
    expect(await db.select().from(pesquisasHoteis)).toHaveLength(0);
  });

  it('valor "1.234,50" → recusa citando o campo, em português', async () => {
    const token = await tokenDe(c.consultor);
    const p = pesquisa();
    p.fichas[0].preco_cotacao.valor = "1.234,50";
    const r = await chamar(token, "salvar_pesquisa_hoteis", p);
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("fichas[0].preco_cotacao.valor: use número com ponto, como 1234.50");
    expect(r.texto).not.toMatch(/Input validation error|Invalid/);
    expect(await db.select().from(pesquisasHoteis)).toHaveLength(0);
  });

  it("a 31ª do dia → recusa com o limite; as de outro dia não contam, as apagadas hoje contam", async () => {
    const token = await tokenDe(c.consultor);
    const p = pesquisa();
    const linha = { viagemId: c.v1.id, operadora: p.operadora, resumo: p.resumo, fichas: p.fichas, criadaPor: c.consultor.id };
    await db.insert(pesquisasHoteis).values([
      ...Array.from({ length: 28 }, () => linha),
      { ...linha, criadaEm: new Date(Date.now() - 2 * 86_400_000) },
      { ...linha, excluidaEm: new Date(), excluidaPor: c.consultor.id },
    ]);
    expect((await chamar(token, "salvar_pesquisa_hoteis", pesquisa())).erro).toBe(false);
    const r = await chamar(token, "salvar_pesquisa_hoteis", pesquisa());
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("30 pesquisas");
    expect(await db.select().from(pesquisasHoteis)).toHaveLength(31);
  });

  it("salvar 30, apagar uma: a 31ª continua recusada (apagar não libera o limite)", async () => {
    const token = await tokenDe(c.consultor);
    for (let i = 0; i < 30; i++) expect((await chamar(token, "salvar_pesquisa_hoteis", pesquisa())).erro).toBe(false);
    const [uma] = await db.select({ id: pesquisasHoteis.id }).from(pesquisasHoteis).limit(1);
    await db
      .update(pesquisasHoteis)
      .set({ excluidaEm: new Date(), excluidaPor: c.consultor.id })
      .where(eq(pesquisasHoteis.id, uma.id));
    const r = await chamar(token, "salvar_pesquisa_hoteis", pesquisa());
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("30 pesquisas");
    expect(await db.select().from(pesquisasHoteis)).toHaveLength(30);
  });

  it("outro consultor → Viagem não encontrada; formato errado → mensagem do formato", async () => {
    const outro = await chamar(await tokenDe(c.outroConsultor), "salvar_pesquisa_hoteis", pesquisa());
    expect(outro).toMatchObject({ erro: true, texto: "Viagem não encontrada" });
    const formato = await chamar(await tokenDe(c.consultor), "salvar_pesquisa_hoteis", pesquisa({ codigo: "xyz" }));
    expect(formato).toMatchObject({ erro: true, texto: "Use o código da viagem, como ECL-0147-01." });
    expect(await db.select().from(pesquisasHoteis)).toHaveLength(0);
  });
});

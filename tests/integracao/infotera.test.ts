import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
// `after()` só existe numa requisição: aqui os callbacks são guardados e rodados à mão (depois do commit).
const { depois, revalidados } = vi.hoisted(() => ({ depois: [] as (() => unknown)[], revalidados: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => void revalidados.push(p) }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (fn: () => unknown) => void depois.push(fn),
}));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { createClient } from "@supabase/supabase-js";
import fixture from "../domain/fixtures/infotera-reserva.json";
import { hojeEmCuiaba } from "@/domain/clientes";
import { divergencia, normalizarReserva, type ReservaNormalizada } from "@/domain/infotera";
import { somarDias } from "@/domain/venda";
import { usuarioAtivoPorId, type UsuarioAtual } from "@/server/auth";
import { db } from "@/server/db/client";
import {
  auditoria,
  clientes,
  cotacoes,
  fornecedores,
  itensViagem,
  pessoas,
  reservasOperadora,
  reservasOperadoraArquivos,
  reservasOperadoraServicos,
  viagemPassageiros,
  viagens,
} from "@/server/db/schema";
import {
  associarServico,
  buscarReservaPorNumero,
  desvincularReserva,
  linkDoArquivoDaReserva,
  previaDoVinculo,
  reservasRecentes,
  vincularReserva,
} from "@/server/actions/reservas-operadora";
import { reservasDaViagem } from "@/server/queries/reservas-operadora";
import { vinculoAtivo } from "@/server/infotera/aviso";
import { copiarArquivosPendentes } from "@/server/infotera/arquivos";
import { sincronizarReservas, sincronizarVinculo } from "@/server/infotera/sincronizar";
import { associarNa, desvincularNa, gravarReserva, vincularNa } from "@/server/infotera/vinculos";
import { configInfotera } from "@/server/integracoes/config";
import { clienteInfotera, esquecerTokensInfotera } from "@/server/integracoes/infotera";
import { BUCKET_ANEXOS } from "@/server/storage";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";

const admin = () =>
  createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

const BASE = "http://127.0.0.1:9";
const PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
const HTML = new TextEncoder().encode("<!doctype html><html><body>Faça login</body></html>");
const VOUCHER = "https://voucher.exemplo.test/778213/voucher.pdf";
const CONFIRMACAO = "https://voucher.exemplo.test/778213/confirmacao.pdf";
const DADOS_PESSOAIS = ["FX123456", "FY654321", "1992-03-05", "1990-08-21"];

const FORNECEDOR_NEWAGE = "4b9f0a3c-1d2e-4f5a-8b6c-7d8e9f0a1b2c";

function ligarIntegracao() {
  vi.stubEnv("INFOTERA_NEWAGE_URL", BASE);
  vi.stubEnv("INFOTERA_NEWAGE_USUARIO", "usuario-teste");
  vi.stubEnv("INFOTERA_NEWAGE_SENHA", "senha-teste");
  vi.stubEnv("INFOTERA_NEWAGE_CLIENT", "NAG");
  vi.stubEnv("INFOTERA_NEWAGE_AGENCIA", "1234");
  vi.stubEnv("INFOTERA_NEWAGE_FORNECEDOR_ID", FORNECEDOR_NEWAGE);
}

type Fixture = typeof fixture;

/**
 * Servidor falso: login, busca (`busca`), detalhe por id (de `reservas`) e arquivos (de `arquivos`). Guarda os ids
 * consultados, as buscas e o máximo de chamadas simultâneas.
 */
function servidorFalso(
  o: {
    reservas?: Record<string, unknown>;
    arquivos?: Record<string, Uint8Array>;
    detalheStatus?: number;
    busca?: { id: number; status: string }[];
    esperaMs?: number;
  } = {},
) {
  const consultadas: string[] = [];
  const buscas: string[] = [];
  const voo = { agora: 0, maximo: 0 };
  const reservas = o.reservas ?? { "778213": fixture };
  const arquivos = o.arquivos ?? { [VOUCHER]: PDF, [CONFIRMACAO]: PDF };
  const buscar = (async (entrada: string | URL | Request) => {
    const url = typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.toString() : entrada.url;
    if (url === `${BASE}/infotravel/api/v1/authenticate`) {
      return Response.json({ accessToken: "token-falso", type: "Bearer", expire_seconds: 86400 });
    }
    if (url.startsWith(`${BASE}/infotravel/api/v1/backoffice/booking/search?`)) {
      buscas.push(url.slice(url.indexOf("?") + 1));
      return Response.json({ bookings: o.busca ?? [] });
    }
    const m = url.match(/\/infotravel\/api\/v1\/booking\/(\d+)$/);
    if (m) {
      consultadas.push(m[1]);
      voo.agora++;
      voo.maximo = Math.max(voo.maximo, voo.agora);
      try {
        if (o.esperaMs) await new Promise((r) => setTimeout(r, o.esperaMs));
        if (o.detalheStatus) return new Response("erro", { status: o.detalheStatus });
        const r = reservas[m[1]];
        return r ? Response.json(r) : new Response("não", { status: 404 });
      } finally {
        voo.agora--;
      }
    }
    const a = arquivos[url];
    if (a) return new Response(a as Uint8Array<ArrayBuffer>, { status: 200, headers: { "content-type": "application/pdf" } });
    return new Response("não", { status: 404 });
  }) as typeof fetch;
  return { buscar, consultadas, buscas, voo };
}

const fetchReal = globalThis.fetch;

/** As actions usam o `fetch` global: a operadora e os arquivos vão ao servidor falso; o resto (Auth, Storage), ao real. */
function usarServidor(s: ReturnType<typeof servidorFalso>) {
  vi.stubGlobal("fetch", (async (entrada: string | URL | Request, init?: RequestInit) => {
    const url = typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.toString() : entrada.url;
    if (url.startsWith(BASE) || url.startsWith("https://voucher.exemplo.test/")) return s.buscar(entrada, init);
    return fetchReal(entrada, init);
  }) as typeof fetch);
  return s;
}

/** A fixture com outro id (para vincular reservas diferentes). */
const comId = (id: number, extra: Partial<Fixture> = {}) => ({ ...fixture, ...extra, id });

async function criarViagem(consultorId: string, o: { inicio?: string; fim?: string } = {}) {
  const [c] = await db
    .insert(clientes)
    .values({ grupo: "Família Souza", tipo: "familia", filial: "Rondonópolis", telefone: "66999999999" })
    .returning();
  const [v] = await db
    .insert(viagens)
    .values({
      clienteId: c.id,
      seq: 1,
      destino: "Portugal",
      inicio: o.inicio ?? "2027-06-09",
      fim: o.fim ?? "2027-06-15",
      filial: "Rondonópolis",
      consultorId,
    })
    .returning();
  const [hotel] = await db
    .insert(itensViagem)
    .values({ viagemId: v.id, ordem: 1, tipo: "Hotelaria", servico: "Hotel Ápice Lisboa", checkin: "2027-06-10", checkout: "2027-06-14" })
    .returning();
  return { id: v.id, codigo: c.codigo, hotelId: hotel.id };
}

const ecl = (codigo: number) => `ECL-${String(codigo).padStart(4, "0")}-01`;

type Ctx = {
  diretor: UsuarioAtual;
  operacional: UsuarioAtual;
  consultor: UsuarioAtual;
  outroConsultor: UsuarioAtual;
  financeiro: UsuarioAtual;
  finOperacional: UsuarioAtual;
  viagem: Awaited<ReturnType<typeof criarViagem>>;
  reserva: ReservaNormalizada;
  chaveHotel: string;
};
let c: Ctx;

async function usuario(perfil: Parameters<typeof criarUsuarioTeste>[0]): Promise<UsuarioAtual> {
  const u = await criarUsuarioTeste(perfil);
  return (await usuarioAtivoPorId(u.id))!;
}

async function preparar(): Promise<Ctx> {
  await limparBanco();
  const [diretor, operacional, consultor, outroConsultor, financeiro, finOperacional] = [
    await usuario("diretor"),
    await usuario("operacional"),
    await usuario("consultor"),
    await usuario("consultor"),
    await usuario("fin_estrategico"),
    await usuario("fin_operacional"),
  ];
  const viagem = await criarViagem(consultor.id);
  const reserva = normalizarReserva(fixture)!;
  const chaveHotel = reserva.servicos.find((s) => s.categoria === "hotel")!.chave;
  return { diretor, operacional, consultor, outroConsultor, financeiro, finOperacional, viagem, reserva, chaveHotel };
}

function vincular(u: UsuarioAtual, viagemId: string, reserva: ReservaNormalizada, associacoes: Record<string, string | null> = {}) {
  return db.transaction((tx) => vincularNa(tx, u, { viagemId, operadora: "newage", reserva, associacoes }));
}

async function vinculoOk(u: UsuarioAtual = c.consultor, reserva = c.reserva, viagemId = c.viagem.id) {
  // O hotel vai para o item da viagem principal; nas outras viagens, sem associação.
  const r = await vincular(u, viagemId, reserva, viagemId === c.viagem.id ? { [c.chaveHotel]: c.viagem.hotelId } : {});
  if (!r.ok) throw new Error(r.erro);
  return r.vinculoId;
}

// Objetos que os testes subiram no bucket local: removidos no fim (limparBanco só trunca o `public`).
const subidos: string[] = [];
async function anotarSubidos() {
  const linhas = await db.select({ c: reservasOperadoraArquivos.caminho }).from(reservasOperadoraArquivos);
  for (const l of linhas) if (l.c) subidos.push(l.c);
}
afterAll(async () => {
  if (subidos.length > 0) await admin().storage.from(BUCKET_ANEXOS).remove([...new Set(subidos)]);
});

beforeEach(async () => {
  esquecerTokensInfotera();
  ligarIntegracao();
  depois.length = 0;
  revalidados.length = 0;
  c = await preparar();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await anotarSubidos();
  vi.unstubAllEnvs();
});

describe("vincularNa", () => {
  it("grava 1 vínculo e 4 serviços, com o hotel associado ao item escolhido, e 1 auditoria", async () => {
    const id = await vinculoOk();
    const [v] = await db.select().from(reservasOperadora);
    expect(v).toMatchObject({
      id,
      operadora: "newage",
      reservaId: "778213",
      viagemId: c.viagem.id,
      status: "CONFIRMED",
      vinculadaPor: c.consultor.id,
      desvinculadaEm: null,
      erroConsulta: null,
      moeda: "EUR",
      valorTotal: 153450n,
    });
    expect(v.consultadaEm).not.toBeNull();
    expect([...v.nomes].sort()).toEqual(["João Souza", "Maria Souza"]);
    const servicos = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
    expect(servicos).toHaveLength(4);
    expect(servicos.map((s) => s.categoria).sort()).toEqual(["hotel", "passeio", "seguro", "transfer"]);
    expect(servicos.find((s) => s.categoria === "hotel")!.itemId).toBe(c.viagem.hotelId);
    expect(servicos.filter((s) => s.itemId === null)).toHaveLength(3);
    const arquivos = await db.select().from(reservasOperadoraArquivos);
    expect(arquivos).toHaveLength(2);
    expect(arquivos.every((a) => a.caminho === null && a.baixadoEm === null)).toBe(true);
    const auds = await db.select().from(auditoria).where(eq(auditoria.tabela, "reservas_operadora"));
    expect(auds).toHaveLength(1);
    expect(auds[0]).toMatchObject({ acao: "criar", usuarioId: c.consultor.id, registroId: id });
  });

  it("diretor e operacional vinculam em viagem de outro consultor", async () => {
    expect((await vincular(c.diretor, c.viagem.id, c.reserva)).ok).toBe(true);
    const outra = normalizarReserva(comId(778214))!;
    expect((await vincular(c.operacional, c.viagem.id, outra)).ok).toBe(true);
  });

  it("consultor de outra viagem e Financeiro → Sem permissão", async () => {
    expect(await vincular(c.outroConsultor, c.viagem.id, c.reserva)).toEqual({ ok: false, erro: "Sem permissão" });
    expect(await vincular(c.financeiro, c.viagem.id, c.reserva)).toEqual({ ok: false, erro: "Sem permissão" });
    expect(await db.select().from(reservasOperadora)).toHaveLength(0);
  });

  it("viagem excluída → Viagem não encontrada", async () => {
    await db.update(viagens).set({ excluidoEm: new Date() }).where(eq(viagens.id, c.viagem.id));
    expect(await vincular(c.diretor, c.viagem.id, c.reserva)).toEqual({ ok: false, erro: "Viagem não encontrada" });
  });

  it("item de outra viagem ou excluído é recusado", async () => {
    const outra = await criarViagem(c.consultor.id);
    const r = await vincular(c.consultor, c.viagem.id, c.reserva, { [c.chaveHotel]: outra.hotelId });
    expect(r).toEqual({ ok: false, erro: "Item não encontrado na viagem" });
    await db.update(itensViagem).set({ excluidoEm: new Date() }).where(eq(itensViagem.id, c.viagem.hotelId));
    const r2 = await vincular(c.consultor, c.viagem.id, c.reserva, { [c.chaveHotel]: c.viagem.hotelId });
    expect(r2).toEqual({ ok: false, erro: "Item não encontrado na viagem" });
    expect(await db.select().from(reservasOperadora)).toHaveLength(0);
  });

  it("a mesma reserva em outra viagem → Esta reserva já está vinculada à ECL-…", async () => {
    await vinculoOk();
    const codigoPrimeira = c.viagem.codigo;
    const outra = await criarViagem(c.consultor.id);
    const r = await vincular(c.diretor, outra.id, c.reserva);
    expect(r).toEqual({ ok: false, erro: `Esta reserva já está vinculada à ${ecl(codigoPrimeira)}` });
    expect(await db.select().from(reservasOperadora)).toHaveLength(1);
  });

  it("reserva presa a viagem excluída é liberada: vincula na nova e desvincula a antiga, com auditoria", async () => {
    const antigo = await vinculoOk();
    await db.update(viagens).set({ excluidoEm: new Date() }).where(eq(viagens.id, c.viagem.id));
    const b = await criarViagem(c.consultor.id);
    const r = await vincular(c.diretor, b.id, c.reserva);
    expect(r.ok).toBe(true);
    const [a] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, antigo));
    expect(a.desvinculadaEm).not.toBeNull();
    expect(a.desvinculadaPor).toBe(c.diretor.id);
    const ativos = await db.select().from(reservasOperadora).where(isNull(reservasOperadora.desvinculadaEm));
    expect(ativos.map((x) => x.viagemId)).toEqual([b.id]);
    const [aud] = await db
      .select()
      .from(auditoria)
      .where(and(eq(auditoria.tabela, "reservas_operadora"), eq(auditoria.acao, "excluir"), eq(auditoria.registroId, antigo)));
    expect(aud).toMatchObject({ usuarioId: c.diretor.id });
  });

  it("duas pessoas ao mesmo tempo em viagens diferentes: uma vincula, a outra recebe a mensagem", async () => {
    const outra = await criarViagem(c.consultor.id);
    const rs = await Promise.all([vincular(c.diretor, c.viagem.id, c.reserva), vincular(c.operacional, outra.id, c.reserva)]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    const falha = rs.find((r) => !r.ok) as { ok: false; erro: string };
    expect(falha.erro).toMatch(/^Esta reserva já está vinculada à ECL-\d{4}-01$/);
    expect(await db.select().from(reservasOperadora)).toHaveLength(1);
  });

  it("depois de desvincular, a mesma reserva pode ser vinculada de novo; serviços e arquivos ficam como histórico", async () => {
    const id = await vinculoOk();
    const d = await db.transaction((tx) => desvincularNa(tx, c.consultor, id));
    expect(d).toEqual({ ok: true });
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    expect(v.desvinculadaPor).toBe(c.consultor.id);
    expect(v.desvinculadaEm).not.toBeNull();
    expect(await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id))).toHaveLength(4);
    const [aud] = await db.select().from(auditoria).where(and(eq(auditoria.tabela, "reservas_operadora"), eq(auditoria.acao, "excluir")));
    expect(aud).toMatchObject({ registroId: id, usuarioId: c.consultor.id });

    expect(await db.transaction((tx) => desvincularNa(tx, c.consultor, id))).toMatchObject({ ok: false });

    const outra = await criarViagem(c.consultor.id);
    const r = await vincular(c.diretor, outra.id, c.reserva);
    expect(r.ok).toBe(true);
    expect(await db.select().from(reservasOperadora).where(isNull(reservasOperadora.desvinculadaEm))).toHaveLength(1);
  });

  it("desvincular: outro consultor não pode", async () => {
    const id = await vinculoOk();
    expect(await db.transaction((tx) => desvincularNa(tx, c.outroConsultor, id))).toEqual({ ok: false, erro: "Sem permissão" });
  });
});

describe("associarNa", () => {
  it("troca o item do serviço e volta para Sem item, com auditoria", async () => {
    const id = await vinculoOk();
    const [passeio] = await db
      .select()
      .from(reservasOperadoraServicos)
      .where(and(eq(reservasOperadoraServicos.reservaOperadoraId, id), eq(reservasOperadoraServicos.categoria, "passeio")));
    const [item] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 2, tipo: "Passeio", servico: "Sintra" }).returning();
    expect(await db.transaction((tx) => associarNa(tx, c.operacional, passeio.id, item.id))).toEqual({ ok: true });
    let [s] = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.id, passeio.id));
    expect(s.itemId).toBe(item.id);
    expect(await db.transaction((tx) => associarNa(tx, c.operacional, passeio.id, null))).toEqual({ ok: true });
    [s] = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.id, passeio.id));
    expect(s.itemId).toBeNull();
    const auds = await db.select().from(auditoria).where(eq(auditoria.tabela, "reservas_operadora_servicos"));
    expect(auds).toHaveLength(2);
    expect(auds.every((a) => a.acao === "alterar" && a.usuarioId === c.operacional.id)).toBe(true);
  });

  it("outro consultor → Sem permissão; item de outra viagem → recusado", async () => {
    const id = await vinculoOk();
    const [hotel] = await db
      .select()
      .from(reservasOperadoraServicos)
      .where(and(eq(reservasOperadoraServicos.reservaOperadoraId, id), eq(reservasOperadoraServicos.categoria, "hotel")));
    expect(await db.transaction((tx) => associarNa(tx, c.outroConsultor, hotel.id, null))).toEqual({ ok: false, erro: "Sem permissão" });
    const outra = await criarViagem(c.consultor.id);
    expect(await db.transaction((tx) => associarNa(tx, c.consultor, hotel.id, outra.hotelId))).toEqual({
      ok: false,
      erro: "Item não encontrado na viagem",
    });
  });
});

describe("sincronizarVinculo", () => {
  it("cancelada, ordem invertida e transfer removido: mantém o item do hotel e marca o transfer como REMOVIDO", async () => {
    const id = await vinculoOk();
    const ordemAntes = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
    const ordemDe = (linhas: typeof ordemAntes, cat: string) => linhas.find((s) => s.categoria === cat)!.ordem;
    // O transfer associado a um item: ao sumir da reserva, a linha fica REMOVIDO e mantém o item.
    const [itemTransfer] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 3, tipo: "Transfer", servico: "Transfer" }).returning();
    await db
      .update(reservasOperadoraServicos)
      .set({ itemId: itemTransfer.id })
      .where(and(eq(reservasOperadoraServicos.reservaOperadoraId, id), eq(reservasOperadoraServicos.categoria, "transfer")));
    expect(ordemDe(ordemAntes, "hotel")).toBeLessThan(ordemDe(ordemAntes, "passeio"));
    // Sem o transfer, e o hotel passa para dentro do pacote: agora vem DEPOIS do passeio (a chave não muda).
    const { bookingTransfers: _transfer, bookingHotels, bookingPackages, ...resto } = fixture;
    const alterada = {
      ...resto,
      status: "CANCELED",
      bookingTours: fixture.bookingTours,
      bookingPackages: [{ ...bookingPackages[0], bookingHotels }],
    };
    expect(_transfer).toHaveLength(1);
    const { buscar } = servidorFalso({ reservas: { "778213": alterada } });
    expect(await sincronizarVinculo(id, buscar)).toBe("ok");
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    expect(v.status).toBe("CANCELED");
    expect(v.erroConsulta).toBeNull();
    const servicos = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
    expect(servicos).toHaveLength(4);
    expect(servicos.find((s) => s.categoria === "hotel")!.itemId).toBe(c.viagem.hotelId);
    expect(servicos.find((s) => s.categoria === "transfer")!.status).toBe("REMOVIDO");
    expect(servicos.find((s) => s.categoria === "transfer")!.itemId).toBe(itemTransfer.id);
    // Uma segunda leitura igual não regrava o que já está REMOVIDO.
    const tocadoEm = servicos.find((s) => s.categoria === "transfer")!.atualizadoEm.getTime();
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": alterada } }).buscar)).toBe("ok");
    const [transferDeNovo] = await db
      .select()
      .from(reservasOperadoraServicos)
      .where(and(eq(reservasOperadoraServicos.reservaOperadoraId, id), eq(reservasOperadoraServicos.categoria, "transfer")));
    expect(transferDeNovo.atualizadoEm.getTime()).toBe(tocadoEm);
    expect(servicos.find((s) => s.categoria === "hotel")!.status).toBe("CONFIRMED");
    expect(ordemDe(servicos, "hotel")).toBeGreaterThan(ordemDe(servicos, "passeio"));

    // O transfer volta: recupera o status real, sem perder linha nem associação.
    const { buscar: b2 } = servidorFalso();
    expect(await sincronizarVinculo(id, b2)).toBe("ok");
    const depois = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
    expect(depois).toHaveLength(4);
    expect(depois.find((s) => s.categoria === "transfer")!.status).toBe("CONFIRMED");
    expect(depois.find((s) => s.categoria === "hotel")!.itemId).toBe(c.viagem.hotelId);
    expect(depois.find((s) => s.categoria === "transfer")!.itemId).toBe(itemTransfer.id);
    // A consulta automática não audita.
    expect(await db.select().from(auditoria).where(eq(auditoria.tabela, "reservas_operadora"))).toHaveLength(1);
  });

  it("reservado sem localizador → confirmado com localizador: o transfer mantém linha e item, sem REMOVIDO", async () => {
    const [transfer] = fixture.bookingTransfers;
    const reservada = { ...fixture, status: "RESERVED", bookingTransfers: [{ ...transfer, status: "RESERVED", locators: [] }] };
    const r = normalizarReserva(reservada)!;
    const chaveSem = r.servicos.find((s) => s.categoria === "transfer")!.chave;
    const [itemTransfer] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 3, tipo: "Transfer", servico: "Transfer" }).returning();
    const v = await vincular(c.consultor, c.viagem.id, r, { [c.chaveHotel]: c.viagem.hotelId, [chaveSem]: itemTransfer.id });
    if (!v.ok) throw new Error(v.erro);
    const [antes] = await db
      .select()
      .from(reservasOperadoraServicos)
      .where(and(eq(reservasOperadoraServicos.reservaOperadoraId, v.vinculoId), eq(reservasOperadoraServicos.categoria, "transfer")));
    expect(antes).toMatchObject({ chave: chaveSem, itemId: itemTransfer.id, localizador: null });

    // Confirmada: o localizador do fornecedor aparece (a fixture original).
    expect(await sincronizarVinculo(v.vinculoId, servidorFalso().buscar)).toBe("ok");
    const servicos = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, v.vinculoId));
    expect(servicos).toHaveLength(4);
    expect(servicos.filter((s) => s.status === "REMOVIDO")).toHaveLength(0);
    const depois = servicos.find((s) => s.categoria === "transfer")!;
    expect(depois).toMatchObject({ id: antes.id, itemId: itemTransfer.id, localizador: "TRF-9001", status: "CONFIRMED" });
    expect(depois.chave).toBe(c.reserva.servicos.find((s) => s.categoria === "transfer")!.chave);
  });

  it("dois transfers sob o mesmo localizador, em datas diferentes: cada um fica com o seu item depois de trocar a ordem", async () => {
    const [base] = fixture.bookingTransfers;
    const ida = { ...base, locators: [{ code: "TRF-COMUM", type: "SUPPLIER" }], dateSelected: "2027-06-10T09:30:00", transfer: { name: "Transfer aeroporto - hotel" } };
    const volta = { ...base, locators: [{ code: "TRF-COMUM", type: "SUPPLIER" }], dateSelected: "2027-06-15T06:00:00", transfer: { name: "Transfer hotel - aeroporto" } };
    const r = normalizarReserva({ ...fixture, bookingTransfers: [ida, volta] })!;
    const [chaveIda, chaveVolta] = r.servicos.filter((s) => s.categoria === "transfer").map((s) => s.chave);
    expect(chaveIda).not.toBe(chaveVolta);
    expect(`${chaveIda}${chaveVolta}`).not.toContain("#");
    const [itemIda, itemVolta] = await db
      .insert(itensViagem)
      .values([
        { viagemId: c.viagem.id, ordem: 3, tipo: "Transfer", servico: "Transfer de chegada" },
        { viagemId: c.viagem.id, ordem: 4, tipo: "Transfer", servico: "Transfer de saída" },
      ])
      .returning();
    const v = await vincular(c.consultor, c.viagem.id, r, { [chaveIda]: itemIda.id, [chaveVolta]: itemVolta.id });
    if (!v.ok) throw new Error(v.erro);
    const itemDe = async () =>
      Object.fromEntries(
        (await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, v.vinculoId)))
          .filter((s) => s.categoria === "transfer")
          .map((s) => [s.inicio, s.itemId]),
      );

    // A operadora devolve na ordem inversa.
    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": { ...fixture, bookingTransfers: [volta, ida] } } }).buscar)).toBe("ok");
    expect(await itemDe()).toEqual({ "2027-06-10": itemIda.id, "2027-06-15": itemVolta.id });

    // A volta muda de dia: continua com o item dela (pareada pelo localizador), sem REMOVIDO.
    const voltaMudou = { ...volta, dateSelected: "2027-06-16T06:00:00" };
    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": { ...fixture, bookingTransfers: [voltaMudou, ida] } } }).buscar)).toBe("ok");
    expect(await itemDe()).toEqual({ "2027-06-10": itemIda.id, "2027-06-16": itemVolta.id });
    const removidos = await db
      .select()
      .from(reservasOperadoraServicos)
      .where(and(eq(reservasOperadoraServicos.reservaOperadoraId, v.vinculoId), eq(reservasOperadoraServicos.status, "REMOVIDO")));
    expect(removidos).toHaveLength(0);
  });

  it("falha na consulta grava erro_consulta e consultada_em e não mexe no resto", async () => {
    const id = await vinculoOk();
    const [antes] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    const { buscar } = servidorFalso({ detalheStatus: 500 });
    expect(await sincronizarVinculo(id, buscar)).toBe("servidor");
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    expect(v.erroConsulta).toBe("servidor");
    expect(v.consultadaEm!.getTime()).toBeGreaterThan(antes.consultadaEm!.getTime());
    expect(v.status).toBe("CONFIRMED");
    expect(v.valorTotal).toBe(153450n);
  });

  it("leitura sem nenhum serviço de reserva viva é falha: não apaga serviços, nomes nem valores", async () => {
    const id = await vinculoOk();
    const [antes] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    const servicosAntes = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
    const vazia = {
      ...fixture,
      status: "CONFIRMED",
      bookingHotels: null,
      bookingTransfers: null,
      bookingTours: null,
      bookingPackages: null,
      bookingAmount: null,
    };
    const { buscar } = servidorFalso({ reservas: { "778213": vazia } });
    expect(await sincronizarVinculo(id, buscar)).toBe("servidor");
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    expect(v.erroConsulta).toBe("servidor");
    expect(v.consultadaEm!.getTime()).toBeGreaterThan(antes.consultadaEm!.getTime());
    expect(v.nomes).toEqual(antes.nomes);
    expect(v.valorTotal).toBe(153450n);
    expect(v.moeda).toBe("EUR");
    const servicos = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
    expect(servicos.map((s) => [s.id, s.status, s.itemId]).sort()).toEqual(servicosAntes.map((s) => [s.id, s.status, s.itemId]).sort());
  });

  it("valor absurdo vira null e não trava a atualização (o cancelamento entra)", async () => {
    const id = await vinculoOk();
    const absurdo = { ...fixture, status: "CANCELED", bookingAmount: { currency: "EUR", amount: "99999999999999999999" } };
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": absurdo } }).buscar)).toBe("ok");
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    expect(v).toMatchObject({ status: "CANCELED", valorTotal: null, erroConsulta: null });
  });

  it("erro de banco ao gravar a consulta grava só erro_consulta e consultada_em e devolve servidor", async () => {
    const id = await vinculoOk();
    const [antes] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    // Data que passa no formato AAAA-MM-DD mas que o Postgres recusa: o insert do serviço falha dentro de gravarReserva.
    const estoura = { ...fixture, status: "CANCELED", bookingTours: [{ ...fixture.bookingTours[0], dateSelected: "2027-13-45" }] };
    const { buscar } = servidorFalso({ reservas: { "778213": estoura } });
    expect(await sincronizarVinculo(id, buscar)).toBe("servidor");
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    expect(v.erroConsulta).toBe("servidor");
    expect(v.consultadaEm!.getTime()).toBeGreaterThan(antes.consultadaEm!.getTime());
    expect(v.status).toBe("CONFIRMED");
    expect(v.valorTotal).toBe(153450n);
  });

  it("integração desligada → desligada, sem consultar nem gravar", async () => {
    const id = await vinculoOk();
    vi.unstubAllEnvs();
    vi.stubEnv("INFOTERA_NEWAGE_URL", "");
    const { buscar, consultadas } = servidorFalso();
    expect(await sincronizarVinculo(id, buscar)).toBe("desligada");
    expect(consultadas).toHaveLength(0);
  });

  it("vínculo desvinculado não é consultado", async () => {
    const id = await vinculoOk();
    await db.transaction((tx) => desvincularNa(tx, c.consultor, id));
    const { buscar, consultadas } = servidorFalso();
    expect(await sincronizarVinculo(id, buscar)).toBe("ok");
    expect(consultadas).toHaveLength(0);
  });
});

describe("sincronizarReservas", () => {
  it("não consulta status final, desvinculado nem viagem que acabou há 8 dias; respeita limite e a ordem (nunca consultado primeiro)", async () => {
    const hoje = hojeEmCuiaba();
    await vinculoOk(); // 778213, consultado agora
    await vinculoOk(c.consultor, normalizarReserva(comId(778300, { status: "CANCELED" }))!);
    const desv = await vinculoOk(c.consultor, normalizarReserva(comId(778301))!);
    await db.transaction((tx) => desvincularNa(tx, c.consultor, desv));
    const antiga = await criarViagem(c.consultor.id, { inicio: somarDias(hoje, -20), fim: somarDias(hoje, -8) });
    await vinculoOk(c.consultor, normalizarReserva(comId(778302))!, antiga.id);
    const limite = await criarViagem(c.consultor.id, { inicio: somarDias(hoje, -20), fim: somarDias(hoje, -7) });
    const noLimite = await vinculoOk(c.consultor, normalizarReserva(comId(778303))!, limite.id);
    const excluida = await criarViagem(c.consultor.id);
    await vinculoOk(c.consultor, normalizarReserva(comId(778304))!, excluida.id);
    await db.update(viagens).set({ excluidoEm: new Date() }).where(eq(viagens.id, excluida.id));
    // Um nunca consultado: passa na frente com limite 1.
    await db.update(reservasOperadora).set({ consultadaEm: null }).where(eq(reservasOperadora.id, noLimite));

    const reservas = Object.fromEntries(["778213", "778300", "778301", "778302", "778303", "778304"].map((x) => [x, comId(Number(x))]));
    const s1 = servidorFalso({ reservas });
    expect(await sincronizarReservas({ limite: 1, buscar: s1.buscar, esperaMs: 0 })).toEqual({ consultadas: 1, falhas: 0 });
    expect(s1.consultadas).toEqual(["778303"]);

    const s2 = servidorFalso({ reservas });
    expect(await sincronizarReservas({ buscar: s2.buscar, esperaMs: 0 })).toEqual({ consultadas: 2, falhas: 0 });
    expect([...s2.consultadas].sort()).toEqual(["778213", "778303"]);
  });

  it("pelo menos esperaMs entre quaisquer duas chamadas à operadora (login, detalhe e arquivos)", async () => {
    await vinculoOk();
    await vinculoOk(c.consultor, normalizarReserva(comId(778320))!);
    const s = servidorFalso({ reservas: { "778213": fixture, "778320": comId(778320) } });
    const janelas: { inicio: number; fim: number }[] = [];
    const medindo = (async (...a: Parameters<typeof fetch>) => {
      const inicio = performance.now();
      try {
        return await s.buscar(...a);
      } finally {
        janelas.push({ inicio, fim: performance.now() });
      }
    }) as typeof fetch;
    expect(await sincronizarReservas({ buscar: medindo, esperaMs: 40 })).toEqual({ consultadas: 2, falhas: 0 });
    // login + 2 detalhes + 2 arquivos do primeiro (os do segundo têm as mesmas URLs, mas é outro vínculo: + 2).
    expect(janelas.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < janelas.length; i++) expect(janelas[i].inicio - janelas[i - 1].fim).toBeGreaterThanOrEqual(38);
  });

  it("conta a falha e segue para o próximo", async () => {
    await vinculoOk();
    await vinculoOk(c.consultor, normalizarReserva(comId(778310))!);
    const s = servidorFalso({ reservas: { "778213": fixture } }); // 778310 → 404
    expect(await sincronizarReservas({ buscar: s.buscar, esperaMs: 0 })).toEqual({ consultadas: 2, falhas: 1 });
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.reservaId, "778310"));
    expect(v.erroConsulta).not.toBeNull();
  });

  /** Três vínculos na ordem do lote (778213, 778330, 778331) e o servidor falso com as três reservas. */
  async function tresVinculos() {
    const ids = [await vinculoOk(), await vinculoOk(c.consultor, normalizarReserva(comId(778330))!), await vinculoOk(c.consultor, normalizarReserva(comId(778331))!)];
    const reservas = { "778213": fixture, "778330": comId(778330), "778331": comId(778331) };
    const estado = async () =>
      Promise.all(
        ids.map(async (id) => {
          const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
          return { consultadaEm: v.consultadaEm!.getTime(), erroConsulta: v.erroConsulta };
        }),
      );
    return { ids, reservas, antes: await estado(), estado };
  }
  const urlDe = (entrada: string | URL | Request) => (typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.toString() : entrada.url);

  it("credencial recusada para o lote no primeiro vínculo; os outros ficam como estavam", async () => {
    const t = await tresVinculos();
    const s = servidorFalso({ reservas: t.reservas });
    const recusaLogin = (async (entrada: string | URL | Request, init?: RequestInit) =>
      urlDe(entrada).endsWith("/authenticate") ? new Response("", { status: 400 }) : s.buscar(entrada, init)) as typeof fetch;
    expect(await sincronizarReservas({ buscar: recusaLogin, esperaMs: 0 })).toEqual({ consultadas: 1, falhas: 1, interrompida: "autenticacao" });
    const depois = await t.estado();
    expect(depois[0].erroConsulta).toBe("autenticacao");
    expect(depois.slice(1)).toEqual(t.antes.slice(1));
  });

  it("limite de uso (429) para o lote no primeiro vínculo", async () => {
    const t = await tresVinculos();
    const s = servidorFalso({ reservas: t.reservas, detalheStatus: 429 });
    expect(await sincronizarReservas({ buscar: s.buscar, esperaMs: 0 })).toEqual({ consultadas: 1, falhas: 1, interrompida: "limite" });
    expect(s.consultadas).toHaveLength(1);
    expect((await t.estado()).slice(1)).toEqual(t.antes.slice(1));
  });

  it("rede: para na segunda falha seguida; uma consulta boa no meio zera a conta", async () => {
    const t = await tresVinculos();
    const s = servidorFalso({ reservas: t.reservas });
    const caindo = (falham: string[]) =>
      (async (entrada: string | URL | Request, init?: RequestInit) => {
        const m = urlDe(entrada).match(/\/booking\/(\d+)$/);
        if (m && falham.includes(m[1])) throw new TypeError("fetch failed");
        return s.buscar(entrada, init);
      }) as typeof fetch;
    expect(await sincronizarReservas({ buscar: caindo(["778213", "778330", "778331"]), esperaMs: 0 })).toEqual({
      consultadas: 2,
      falhas: 2,
      interrompida: "rede",
    });
    const depois = await t.estado();
    expect(depois.slice(0, 2).map((x) => x.erroConsulta)).toEqual(["rede", "rede"]);
    expect(depois[2]).toEqual(t.antes[2]);

    // rede, ok, rede: não são seguidas, o lote vai até o fim. (O que não foi consultado vai primeiro: 778331.)
    expect(await sincronizarReservas({ buscar: caindo(["778331", "778330"]), esperaMs: 0 })).toEqual({ consultadas: 3, falhas: 2 });
  });

  it("prazo vencido: não consulta nem grava nada", async () => {
    const t = await tresVinculos();
    const s = servidorFalso({ reservas: t.reservas });
    expect(await sincronizarReservas({ buscar: s.buscar, esperaMs: 0, prazoMs: 0 })).toEqual({ consultadas: 0, falhas: 0, interrompida: "prazo" });
    expect(s.consultadas).toHaveLength(0);
    expect(await t.estado()).toEqual(t.antes);
  });

  it("o prazo chega às chamadas: uma operadora que não responde é cortada no prazo e o lote para", async () => {
    const t = await tresVinculos();
    const s = servidorFalso({ reservas: t.reservas });
    const pendurada = (async (entrada: string | URL | Request, init?: RequestInit) => {
      if (!/\/booking\/\d+$/.test(urlDe(entrada))) return s.buscar(entrada, init);
      // Só termina quando o sinal da chamada aborta (o timeout de 15 s ou o prazo do lote).
      return new Promise<Response>((_, rejeitar) => init?.signal?.addEventListener("abort", () => rejeitar(init.signal!.reason)));
    }) as typeof fetch;
    const inicio = Date.now();
    expect(await sincronizarReservas({ buscar: pendurada, esperaMs: 0, prazoMs: 400 })).toEqual({ consultadas: 1, falhas: 1, interrompida: "prazo" });
    expect(Date.now() - inicio).toBeLessThan(3000);
    expect((await t.estado()).slice(1)).toEqual(t.antes.slice(1));
  });

  it("integração desligada: não consulta nada", async () => {
    await vinculoOk();
    vi.unstubAllEnvs();
    vi.stubEnv("INFOTERA_NEWAGE_URL", "");
    const s = servidorFalso();
    expect(await sincronizarReservas({ buscar: s.buscar, esperaMs: 0 })).toEqual({ consultadas: 0, falhas: 0 });
    expect(s.consultadas).toHaveLength(0);
  });
});

describe("copiarArquivosPendentes", () => {
  it("PDF válido vira cópia; HTML fica sem caminho, marcado como tentado, e o vínculo segue", async () => {
    const id = await vinculoOk();
    const { buscar } = servidorFalso({ arquivos: { [VOUCHER]: PDF, [CONFIRMACAO]: HTML } });
    await copiarArquivosPendentes(id, clienteInfotera(configInfotera("newage")!, buscar));
    const arquivos = await db.select().from(reservasOperadoraArquivos).where(eq(reservasOperadoraArquivos.reservaOperadoraId, id));
    const voucher = arquivos.find((a) => a.urlOrigem === VOUCHER)!;
    const conf = arquivos.find((a) => a.urlOrigem === CONFIRMACAO)!;
    expect(voucher.caminho).toMatch(new RegExp(`^reserva_operadora/${id}/[0-9a-f-]{36}$`));
    expect(voucher).toMatchObject({ mime: "application/pdf", tamanho: PDF.length });
    expect(voucher.baixadoEm).not.toBeNull();
    const { data, error } = await admin().storage.from(BUCKET_ANEXOS).download(voucher.caminho!);
    expect(error).toBeNull();
    expect(new Uint8Array(await data!.arrayBuffer())).toEqual(PDF);
    expect(conf.caminho).toBeNull();
    expect(conf.baixadoEm).not.toBeNull();
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    expect(v.desvinculadaEm).toBeNull();
    expect(v.status).toBe("CONFIRMED");

    // Já tentados: não baixa de novo.
    const s2 = servidorFalso();
    let chamadas = 0;
    const contando = (async (...a: Parameters<typeof fetch>) => {
      chamadas++;
      return s2.buscar(...a);
    }) as typeof fetch;
    await copiarArquivosPendentes(id, clienteInfotera(configInfotera("newage")!, contando));
    expect(chamadas).toBe(0);
  });

  it("falha passageira (rede, 5xx) deixa pendente e a próxima consulta copia; recusa (404) marca como tentado", async () => {
    const id = await vinculoOk();
    const s = servidorFalso();
    const instavel = (async (entrada: string | URL | Request, init?: RequestInit) => {
      const url = typeof entrada === "string" ? entrada : entrada.toString();
      if (url === VOUCHER) throw new TypeError("fetch failed");
      if (url === CONFIRMACAO) return new Response("fora", { status: 503 });
      return s.buscar(entrada, init);
    }) as typeof fetch;
    await copiarArquivosPendentes(id, clienteInfotera(configInfotera("newage")!, instavel));
    const pendentes = await db.select().from(reservasOperadoraArquivos).where(eq(reservasOperadoraArquivos.reservaOperadoraId, id));
    expect(pendentes).toHaveLength(2);
    expect(pendentes.every((a) => a.caminho === null && a.baixadoEm === null)).toBe(true);

    // A próxima consulta do vínculo tenta de novo e copia os dois.
    expect(await sincronizarVinculo(id, servidorFalso().buscar)).toBe("ok");
    const copiados = await db.select().from(reservasOperadoraArquivos).where(eq(reservasOperadoraArquivos.reservaOperadoraId, id));
    expect(copiados.every((a) => a.caminho !== null && a.baixadoEm !== null)).toBe(true);

    // Recusa da operadora (404): definitiva, marcada como tentada e não pedida de novo.
    const outro = await vinculoOk(c.consultor, normalizarReserva(comId(778340))!);
    await copiarArquivosPendentes(outro, clienteInfotera(configInfotera("newage")!, servidorFalso({ arquivos: {} }).buscar));
    const recusados = await db.select().from(reservasOperadoraArquivos).where(eq(reservasOperadoraArquivos.reservaOperadoraId, outro));
    expect(recusados).toHaveLength(2);
    expect(recusados.every((a) => a.caminho === null && a.baixadoEm !== null)).toBe(true);
    let chamadas = 0;
    const contando = (async (...a: Parameters<typeof fetch>) => {
      chamadas++;
      return servidorFalso().buscar(...a);
    }) as typeof fetch;
    await copiarArquivosPendentes(outro, clienteInfotera(configInfotera("newage")!, contando));
    expect(chamadas).toBe(0);
  });

  it("sincronizarVinculo copia os arquivos novos depois da transação", async () => {
    const id = await vinculoOk();
    const { buscar } = servidorFalso();
    expect(await sincronizarVinculo(id, buscar)).toBe("ok");
    const arquivos = await db.select().from(reservasOperadoraArquivos).where(eq(reservasOperadoraArquivos.reservaOperadoraId, id));
    expect(arquivos.every((a) => a.caminho !== null)).toBe(true);
  });
});

describe("dados pessoais", () => {
  it("erro de banco ao gravar a reserva não leva URL de arquivo nem nomes na mensagem", async () => {
    const inexistente = "00000000-0000-4000-8000-000000000000";
    // Sem serviços: quem falha (FK) é o insert dos arquivos, cujos parâmetros têm a URL.
    const semServicos = { ...c.reserva, servicos: [] };
    const erro = await db.transaction((tx) => gravarReserva(tx, inexistente, semServicos, new Date())).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(Error);
    const texto = `${(erro as Error).message} ${JSON.stringify(erro)}`;
    expect(texto).toMatch(/23503/);
    expect(texto).not.toContain("voucher.exemplo.test");
    expect(texto).not.toContain("Souza");
  });

  it("nenhuma linha guarda documento nem nascimento da fixture", async () => {
    const id = await vinculoOk();
    await sincronizarVinculo(id, servidorFalso().buscar);
    const tudo = JSON.stringify(
      [
        await db.select().from(reservasOperadora),
        await db.select().from(reservasOperadoraServicos),
        await db.select().from(reservasOperadoraArquivos),
        await db.select().from(auditoria),
      ],
      (_k, v) => (typeof v === "bigint" ? v.toString() : v),
    );
    expect(tudo).toContain("Maria");
    for (const dado of DADOS_PESSOAIS) expect(tudo).not.toContain(dado);
  });
});

// ---------- Task 5: actions e consulta da viagem ----------

const comoJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
const como = <T>(u: UsuarioAtual, fn: () => Promise<T>) => comSessao(u.id, fn);
const DESLIGADA = { ok: false, erro: "Integração com a New Age desligada" };
const SEM_PERMISSAO = { ok: false, erro: "Sem permissão" };

/** Fornecedor "New Age" (id da variável) com a cotação EUR 1.100,00 do hotel; a escolhida é de outro fornecedor. */
async function cotacoesDoHotel() {
  await db.insert(fornecedores).values({ id: FORNECEDOR_NEWAGE, nome: "New Age", tipos: ["Operadora"], modalidade: "net" });
  const [outro] = await db.insert(fornecedores).values({ nome: "Outra operadora", tipos: ["Operadora"], modalidade: "net" }).returning();
  await db.insert(cotacoes).values([
    { itemId: c.viagem.hotelId, fornecedorId: FORNECEDOR_NEWAGE, moeda: "EUR", valorOriginal: 110000n, valorBrl: 660000n },
    { itemId: c.viagem.hotelId, fornecedorId: outro.id, moeda: "EUR", valorOriginal: 90000n, valorBrl: 540000n, escolhida: true },
  ]);
}

async function passageiro(nome: string) {
  const [v] = await db.select({ clienteId: viagens.clienteId }).from(viagens).where(eq(viagens.id, c.viagem.id));
  const [p] = await db.insert(pessoas).values({ clienteId: v.clienteId, ordem: 1, nome, titular: true }).returning();
  await db.insert(viagemPassageiros).values({ viagemId: c.viagem.id, pessoaId: p.id });
}

describe("reservasDaViagem", () => {
  it("consultor e operacional: sem `valores` nem `reservado` em lugar nenhum; serviços, arquivos e nomes fora", async () => {
    await vinculoOk();
    await cotacoesDoHotel();
    await passageiro("MARIA souza");
    for (const u of [c.consultor, c.operacional]) {
      const r = await como(u, () => reservasDaViagem(c.viagem.id));
      expect(r.ligada).toBe(true);
      expect(r.podeVincular).toBe(true);
      expect(r.reservas).toHaveLength(1);
      const texto = comoJson(r);
      expect(texto).not.toContain('"valores"');
      expect(texto).not.toContain("reservado");
      expect(texto).not.toContain("totalDaReserva");
      expect(texto).not.toContain("153450");
      expect(texto).not.toContain("120010");
      expect(texto).not.toContain("voucher.exemplo.test");
      const [res] = r.reservas;
      expect(res).toMatchObject({ reservaId: "778213", operadora: "newage", status: "CONFIRMED", rotuloStatus: "Confirmada", erroConsulta: null });
      expect(res.consultadaEm).toBeInstanceOf(Date);
      expect(res.nomesFora).toEqual(["João Souza"]);
      // Ruling J: fora da camada estratégica, só o voucher.
      expect(res.arquivos.map((a) => a.tipo)).toEqual(["voucher"]);
      expect(res.arquivos.every((a) => a.temCopia === false && "id" in a && !("urlOrigem" in a))).toBe(true);
      expect(res.servicos).toHaveLength(4);
      const hotel = res.servicos.find((s) => s.categoria === "hotel")!;
      expect(hotel).toMatchObject({ itemId: c.viagem.hotelId, itemRotulo: "Hotel Ápice Lisboa", semItem: false });
      expect(res.servicos.filter((s) => s.semItem)).toHaveLength(3);
    }
  });

  it("com COMPARAR_VALORES=1, consultor e operacional continuam sem moeda, cotado, diferença nem valores", async () => {
    vi.stubEnv("INFOTERA_NEWAGE_COMPARAR_VALORES", "1");
    await vinculoOk();
    await cotacoesDoHotel();
    for (const u of [c.consultor, c.operacional]) {
      const texto = comoJson(await como(u, () => reservasDaViagem(c.viagem.id)));
      expect(texto).toContain("Hotel Ápice Lisboa");
      for (const proibido of ['"valores"', '"moeda"', '"cotado"', '"diferenca"', '"EUR"', "110000", "10010", "153450", "120010"]) {
        expect(texto).not.toContain(proibido);
      }
    }
  });

  it("Diretor vê totalDaReserva e o reservado de cada serviço; sem comparar, `cotado` e `diferenca` não existem", async () => {
    await vinculoOk();
    await cotacoesDoHotel();
    const r = await como(c.diretor, () => reservasDaViagem(c.viagem.id));
    const [res] = r.reservas;
    expect(res.valores).toEqual({ moeda: "EUR", totalDaReserva: 153450n });
    const hotel = res.servicos.find((s) => s.categoria === "hotel")!;
    expect(hotel.valores?.reservado).toBe(120010n);
    expect(hotel.valores?.moeda).toBe("EUR");
    expect(hotel.valores?.cotado).toBeUndefined();
    expect("cotado" in hotel.valores!).toBe(false);
    expect("diferenca" in hotel.valores!).toBe(false);
  });

  it("com INFOTERA_NEWAGE_COMPARAR_VALORES=1: cotado é a cotação da New Age e a diferença é a do domínio", async () => {
    vi.stubEnv("INFOTERA_NEWAGE_COMPARAR_VALORES", "1");
    await vinculoOk();
    await cotacoesDoHotel();
    const r = await como(c.diretor, () => reservasDaViagem(c.viagem.id));
    const hotel = r.reservas[0].servicos.find((s) => s.categoria === "hotel")!;
    const hotelNormalizado = c.reserva.servicos.find((s) => s.categoria === "hotel")!;
    const esperado = divergencia(hotelNormalizado, { moeda: "EUR", valorOriginal: 110000n })!;
    expect(hotel.valores).toEqual({ moeda: "EUR", reservado: 120010n, cotado: 110000n, diferenca: esperado.diferenca });
    expect(esperado.diferenca).toBe(10010n);
    // Serviço sem item: as chaves existem, com null.
    const passeio = r.reservas[0].servicos.find((s) => s.categoria === "passeio")!;
    expect(passeio.valores).toMatchObject({ cotado: null, diferenca: null });
  });

  it("fin_operacional vê, mas não vincula: podeVincular false e vincularReserva → Sem permissão", async () => {
    await vinculoOk();
    const r = await como(c.finOperacional, () => reservasDaViagem(c.viagem.id));
    expect(r.podeVincular).toBe(false);
    expect(r.reservas).toHaveLength(1);
    // Camada estratégica (D16 = veCamadaEstrategica): vê os valores.
    expect(r.reservas[0].valores).toEqual({ moeda: "EUR", totalDaReserva: 153450n });
    expect(r.reservas[0].servicos.find((x) => x.categoria === "hotel")!.valores?.reservado).toBe(120010n);
    const s = usarServidor(servidorFalso({ reservas: { "778214": comId(778214) } }));
    const v = await como(c.finOperacional, () =>
      vincularReserva({ viagemId: c.viagem.id, operadora: "newage", reservaId: "778214", associacoes: {} }),
    );
    expect(v).toEqual(SEM_PERMISSAO);
    expect(await como(c.finOperacional, () => buscarReservaPorNumero(c.viagem.id, "newage", "778214"))).toEqual(SEM_PERMISSAO);
    expect(await como(c.finOperacional, () => previaDoVinculo(c.viagem.id, "newage", "778214"))).toEqual(SEM_PERMISSAO);
    expect(await como(c.finOperacional, () => reservasRecentes(c.viagem.id, "newage"))).toEqual(SEM_PERMISSAO);
    const [servico] = await db.select().from(reservasOperadoraServicos);
    expect(await como(c.finOperacional, () => associarServico(servico.id, null))).toEqual(SEM_PERMISSAO);
    expect(await como(c.finOperacional, () => desvincularReserva(r.reservas[0].id))).toEqual(SEM_PERMISSAO);
    expect(s.consultadas).toHaveLength(0);
    // Outro consultor também não; nem chega à operadora.
    expect((await como(c.outroConsultor, () => reservasDaViagem(c.viagem.id))).podeVincular).toBe(false);
    expect(await como(c.outroConsultor, () => previaDoVinculo(c.viagem.id, "newage", "778214"))).toEqual(SEM_PERMISSAO);
    expect(await como(c.outroConsultor, () => reservasRecentes(c.viagem.id, "newage"))).toEqual(SEM_PERMISSAO);
    expect(s.consultadas).toHaveLength(0);
    expect(s.buscas).toHaveLength(0);
  });

  it("integração desligada: ligada false, ainda lista os vínculos, e as ações recusam", async () => {
    const id = await vinculoOk();
    vi.unstubAllEnvs();
    vi.stubEnv("INFOTERA_NEWAGE_URL", "");
    const r = await como(c.diretor, () => reservasDaViagem(c.viagem.id));
    expect(r.ligada).toBe(false);
    expect(r.podeVincular).toBe(false);
    expect(r.reservas.map((x) => x.id)).toEqual([id]);
    expect(await como(c.consultor, () => reservasRecentes(c.viagem.id, "newage"))).toEqual(DESLIGADA);
    expect(await como(c.consultor, () => buscarReservaPorNumero(c.viagem.id, "newage", "778213"))).toEqual(DESLIGADA);
    expect(
      await como(c.consultor, () => vincularReserva({ viagemId: c.viagem.id, operadora: "newage", reservaId: "778213", associacoes: {} })),
    ).toEqual(DESLIGADA);
    expect(await como(c.consultor, () => desvincularReserva(id))).toEqual(DESLIGADA);
    const [s] = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
    expect(await como(c.consultor, () => associarServico(s.id, null))).toEqual(DESLIGADA);
  });

  it("viagem excluída: nada listado", async () => {
    await vinculoOk();
    await db.update(viagens).set({ excluidoEm: new Date() }).where(eq(viagens.id, c.viagem.id));
    const r = await como(c.diretor, () => reservasDaViagem(c.viagem.id));
    expect(r).toEqual({ ligada: true, podeVincular: false, reservas: [] });
  });
});

describe("vincularReserva", () => {
  it("ignora o resumo enviado pela tela, usa o detalhe da operadora e copia os arquivos só depois do commit", async () => {
    const s = usarServidor(servidorFalso());
    const r = await como(c.consultor, () =>
      vincularReserva({
        viagemId: c.viagem.id,
        operadora: "newage",
        reservaId: "778213",
        associacoes: { [c.chaveHotel]: c.viagem.hotelId },
        // O que a tela poderia mandar a mais é descartado.
        status: "CANCELED",
        nomes: ["Pessoa Inventada"],
        servicos: [],
      } as never),
    );
    expect(r).toMatchObject({ ok: true });
    expect(s.consultadas).toEqual(["778213"]);
    const [v] = await db.select().from(reservasOperadora);
    expect(v.status).toBe("CONFIRMED");
    expect([...v.nomes].sort()).toEqual(["João Souza", "Maria Souza"]);
    const servicos = await db.select().from(reservasOperadoraServicos);
    expect(servicos).toHaveLength(4);
    expect(servicos.find((x) => x.categoria === "hotel")!.itemId).toBe(c.viagem.hotelId);
    expect(revalidados).toContain(`/viagens/${c.viagem.id}`);

    // A cópia foi agendada com after(): ainda nada copiado.
    expect(depois).toHaveLength(1);
    expect((await db.select().from(reservasOperadoraArquivos)).every((a) => a.caminho === null)).toBe(true);
    for (const fn of depois) await fn();
    expect((await db.select().from(reservasOperadoraArquivos)).every((a) => a.caminho !== null)).toBe(true);
  });

  it("detalhe com outro id, reserva inexistente e número inválido", async () => {
    usarServidor(servidorFalso({ reservas: { "778213": comId(999) } }));
    const base = { viagemId: c.viagem.id, operadora: "newage", associacoes: {} };
    const r1 = await como(c.diretor, () => vincularReserva({ ...base, reservaId: "778213" }));
    expect(r1).toEqual({ ok: false, erro: "Não foi possível consultar a New Age (Erro no serviço)" });
    const r2 = await como(c.diretor, () => vincularReserva({ ...base, reservaId: "12A" }));
    expect(r2).toEqual({ ok: false, erro: "Digite só os números da reserva" });
    const r3 = await como(c.diretor, () => vincularReserva({ ...base, operadora: "outra", reservaId: "778213" }));
    expect(r3).toEqual(DESLIGADA);
    expect(await db.select().from(reservasOperadora)).toHaveLength(0);
    expect(depois).toHaveLength(0);
  });

  it("falha da operadora: mensagem em pt-BR sem URL nem token", async () => {
    usarServidor(servidorFalso({ detalheStatus: 500 }));
    const r = await como(c.diretor, () =>
      vincularReserva({ viagemId: c.viagem.id, operadora: "newage", reservaId: "778213", associacoes: {} }),
    );
    expect(r.ok).toBe(false);
    const erro = (r as { erro: string }).erro;
    expect(erro).toContain("Erro no serviço");
    expect(erro).not.toMatch(/http|token|127\.0\.0\.1/i);
  });

  it("a mesma reserva em outra viagem → Esta reserva já está vinculada à ECL-…", async () => {
    await vinculoOk();
    const outra = await criarViagem(c.consultor.id);
    usarServidor(servidorFalso());
    const r = await como(c.diretor, () => vincularReserva({ viagemId: outra.id, operadora: "newage", reservaId: "778213", associacoes: {} }));
    expect(r).toEqual({ ok: false, erro: `Esta reserva já está vinculada à ${ecl(c.viagem.codigo)}` });
    expect(depois).toHaveLength(0);
  });
});

describe("buscarReservaPorNumero, previaDoVinculo e reservasRecentes", () => {
  it("número com letra → Digite só os números da reserva, sem chamar a operadora", async () => {
    const s = usarServidor(servidorFalso());
    expect(await como(c.consultor, () => buscarReservaPorNumero(c.viagem.id, "newage", "77A"))).toEqual({
      ok: false,
      erro: "Digite só os números da reserva",
    });
    for (const zeros of ["0", "000"]) {
      expect(await como(c.consultor, () => buscarReservaPorNumero(c.viagem.id, "newage", zeros))).toEqual({
        ok: false,
        erro: "Digite só os números da reserva",
      });
    }
    expect(s.consultadas).toHaveLength(0);
  });

  it("zeros à esquerda saem antes de chamar a operadora", async () => {
    const s = usarServidor(servidorFalso());
    const r = await como(c.consultor, () => buscarReservaPorNumero(c.viagem.id, "newage", "00778213"));
    expect(r).toMatchObject({ ok: true, reserva: { reservaId: "778213" } });
    expect(s.consultadas).toEqual(["778213"]);
  });

  it("busca pelo número: resumo sem valor nem URL; inexistente → mensagem", async () => {
    usarServidor(servidorFalso());
    const r = await como(c.consultor, () => buscarReservaPorNumero(c.viagem.id, "newage", " 778213 "));
    expect(r).toMatchObject({ ok: true, reserva: { reservaId: "778213", status: "CONFIRMED", rotuloStatus: "Confirmada" } });
    const texto = comoJson(r);
    expect(texto).not.toMatch(/valor|reservado|moeda|153450|120010|voucher|"EUR"/i);
    if (r.ok) {
      expect([...r.reserva.nomes].sort()).toEqual(["João Souza", "Maria Souza"]);
      expect(r.reserva.servicos).toHaveLength(4);
      expect(r.reserva.inicio).not.toBeNull();
    }
    const n = await como(c.consultor, () => buscarReservaPorNumero(c.viagem.id, "newage", "123"));
    expect(n).toEqual({ ok: false, erro: "Reserva não encontrada na New Age" });
  });

  it("prévia: cada serviço com o item sugerido e os itens da viagem, sem valores", async () => {
    usarServidor(servidorFalso());
    const r = await como(c.operacional, () => previaDoVinculo(c.viagem.id, "newage", "778213"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.servicos.find((s) => s.chave === c.chaveHotel)!.sugestao).toBe(c.viagem.hotelId);
    expect(r.servicos.filter((s) => s.sugestao === null)).toHaveLength(3);
    expect(r.itens.map((i) => i.id)).toEqual([c.viagem.hotelId]);
    expect(comoJson(r)).not.toMatch(/valor|reservado|moeda|153450|120010|voucher|"EUR"/i);
  });

  it("recentes: 60 dias, sem as já vinculadas, as 20 de maior número, no máximo 2 ao mesmo tempo, falha individual pulada", async () => {
    await vinculoOk(); // 778213 já vinculada
    const ids = [778213, 99999, ...Array.from({ length: 24 }, (_, i) => 778400 + i)];
    const reservas: Record<string, unknown> = Object.fromEntries(ids.map((id) => [String(id), comId(id)]));
    delete reservas["778422"]; // detalhe que falha (404): pulado
    // 1e21 é inteiro para o JSON, mas vira "1e+21": fica fora, sem lançar.
    const busca = [...ids, 1e21].map((id) => ({ id, status: "CONFIRMED" }));
    const s = usarServidor(servidorFalso({ busca, reservas, esperaMs: 5 }));
    const r = await como(c.consultor, () => reservasRecentes(c.viagem.id, "newage"));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const hoje = hojeEmCuiaba();
    expect(s.buscas).toHaveLength(1);
    expect(s.buscas[0]).toContain(`start=${somarDias(hoje, -60)}`);
    expect(s.buscas[0]).toContain(`end=${somarDias(hoje, 1)}`);
    // 24 candidatas novas + 99999; as 20 maiores: 778423 … 778404, menos a que falhou.
    expect(s.consultadas).toHaveLength(20);
    expect(s.consultadas).not.toContain("778213");
    expect(s.consultadas).not.toContain("99999");
    expect(s.voo.maximo).toBe(2);
    expect(r.reservas.map((x) => x.reservaId)).toEqual(
      Array.from({ length: 20 }, (_, i) => String(778423 - i)).filter((x) => x !== "778422"),
    );
    expect(comoJson(r)).not.toMatch(/valor|reservado|moeda|153450|120010|voucher|"EUR"/i);
  });

  it("recentes: havia reservas e todos os detalhes falharam → erro da operadora, não lista vazia", async () => {
    usarServidor(servidorFalso({ busca: [{ id: 778500, status: "CONFIRMED" }, { id: 778501, status: "CONFIRMED" }], detalheStatus: 500 }));
    expect(await como(c.consultor, () => reservasRecentes(c.viagem.id, "newage"))).toEqual({
      ok: false,
      erro: "Não foi possível consultar a New Age (Erro no serviço)",
    });
    // Sem nenhuma candidata: lista vazia, não erro.
    usarServidor(servidorFalso({ busca: [] }));
    expect(await como(c.consultor, () => reservasRecentes(c.viagem.id, "newage"))).toEqual({ ok: true, reservas: [] });
  });
});

describe("associarServico, desvincularReserva e linkDoArquivoDaReserva", () => {
  it("associa e desvincula pela action, revalidando a viagem", async () => {
    const id = await vinculoOk();
    const [passeio] = await db
      .select()
      .from(reservasOperadoraServicos)
      .where(and(eq(reservasOperadoraServicos.reservaOperadoraId, id), eq(reservasOperadoraServicos.categoria, "passeio")));
    const [item] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 2, tipo: "Passeio", servico: "Sintra" }).returning();
    expect(await como(c.consultor, () => associarServico(passeio.id, item.id))).toEqual({ ok: true });
    expect(revalidados).toEqual([`/viagens/${c.viagem.id}`]);
    expect(await como(c.outroConsultor, () => associarServico(passeio.id, null))).toEqual(SEM_PERMISSAO);
    expect(await como(c.consultor, () => associarServico("x", null))).toEqual({ ok: false, erro: "Serviço não encontrado" });
    expect(await como(c.outroConsultor, () => desvincularReserva(id))).toEqual(SEM_PERMISSAO);
    expect(await como(c.consultor, () => desvincularReserva(id))).toEqual({ ok: true });
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    expect(v.desvinculadaEm).not.toBeNull();
    // Desvinculada: sai da seção.
    expect((await como(c.consultor, () => reservasDaViagem(c.viagem.id))).reservas).toHaveLength(0);
  });

  it("link: cópia → assinado; sem cópia → url de origem; vínculo desfeito ou viagem excluída → não encontrado", async () => {
    const id = await vinculoOk();
    const { buscar } = servidorFalso({ arquivos: { [VOUCHER]: PDF, [CONFIRMACAO]: HTML } });
    await copiarArquivosPendentes(id, clienteInfotera(configInfotera("newage")!, buscar));
    const arquivos = await db.select().from(reservasOperadoraArquivos);
    const voucher = arquivos.find((a) => a.urlOrigem === VOUCHER)!;
    const conf = arquivos.find((a) => a.urlOrigem === CONFIRMACAO)!;
    const l1 = await como(c.financeiro, () => linkDoArquivoDaReserva(voucher.id));
    expect(l1).toMatchObject({ ok: true });
    expect((l1 as { url: string }).url).toContain("token=");
    expect(await como(c.diretor, () => linkDoArquivoDaReserva(conf.id))).toEqual({ ok: true, url: CONFIRMACAO });
    expect(await como(c.outroConsultor, () => linkDoArquivoDaReserva(voucher.id))).toMatchObject({ ok: true });
    // Vínculo desfeito: a seção não mostra mais, e o link também não sai.
    await db.transaction((tx) => desvincularNa(tx, c.consultor, id));
    expect(await como(c.diretor, () => linkDoArquivoDaReserva(voucher.id))).toEqual({ ok: false, erro: "Arquivo não encontrado" });
    expect(await como(c.diretor, () => linkDoArquivoDaReserva(conf.id))).toEqual({ ok: false, erro: "Arquivo não encontrado" });
    await db.update(reservasOperadora).set({ desvinculadaEm: null, desvinculadaPor: null }).where(eq(reservasOperadora.id, id));
    expect(await como(c.diretor, () => linkDoArquivoDaReserva(conf.id))).toEqual({ ok: true, url: CONFIRMACAO });
    await db.update(viagens).set({ excluidoEm: new Date() }).where(eq(viagens.id, c.viagem.id));
    expect(await como(c.diretor, () => linkDoArquivoDaReserva(conf.id))).toEqual({ ok: false, erro: "Arquivo não encontrado" });
  });
});

describe("arquivos por perfil (Ruling J)", () => {
  it("consultor e operacional: só o voucher, e a confirmação dá Arquivo não encontrado; diretor e fin_operacional: os dois", async () => {
    await vinculoOk();
    const arquivos = await db.select().from(reservasOperadoraArquivos);
    const voucher = arquivos.find((a) => a.tipo === "voucher")!;
    const conf = arquivos.find((a) => a.tipo === "confirmacao")!;
    for (const u of [c.consultor, c.operacional]) {
      const [r] = (await como(u, () => reservasDaViagem(c.viagem.id))).reservas;
      expect(r.arquivos).toEqual([{ id: voucher.id, tipo: "voucher", temCopia: false }]);
      expect(await como(u, () => linkDoArquivoDaReserva(voucher.id))).toEqual({ ok: true, url: VOUCHER });
      expect(await como(u, () => linkDoArquivoDaReserva(conf.id))).toEqual({ ok: false, erro: "Arquivo não encontrado" });
    }
    for (const u of [c.diretor, c.finOperacional]) {
      const [r] = (await como(u, () => reservasDaViagem(c.viagem.id))).reservas;
      expect(r.arquivos.map((a) => a.tipo).sort()).toEqual(["confirmacao", "voucher"]);
      expect(await como(u, () => linkDoArquivoDaReserva(voucher.id))).toEqual({ ok: true, url: VOUCHER });
      expect(await como(u, () => linkDoArquivoDaReserva(conf.id))).toEqual({ ok: true, url: CONFIRMACAO });
    }
  });
});

describe("vinculoAtivo (aviso da operadora)", () => {
  it("devolve o vínculo ativo; reserva não vinculada, desvinculada ou de viagem excluída → null", async () => {
    expect(await vinculoAtivo("newage", "999")).toBeNull();
    const id = await vinculoOk();
    expect(await vinculoAtivo("newage", "778213")).toBe(id);
    expect(await vinculoAtivo("newage", "999")).toBeNull();
    await db.transaction((tx) => desvincularNa(tx, c.consultor, id));
    expect(await vinculoAtivo("newage", "778213")).toBeNull();
    await db.update(reservasOperadora).set({ desvinculadaEm: null, desvinculadaPor: null }).where(eq(reservasOperadora.id, id));
    expect(await vinculoAtivo("newage", "778213")).toBe(id);
    await db.update(viagens).set({ excluidoEm: new Date() }).where(eq(viagens.id, c.viagem.id));
    expect(await vinculoAtivo("newage", "778213")).toBeNull();
  });
});

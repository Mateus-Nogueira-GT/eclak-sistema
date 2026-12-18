import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
// `after()` só existe numa requisição: aqui os callbacks são guardados e rodados à mão (depois do commit).
const { depois, revalidados } = vi.hoisted(() => ({ depois: [] as (() => unknown)[], revalidados: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => void revalidados.push(p) }));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (fn: () => unknown) => void depois.push(fn),
}));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { randomUUID } from "node:crypto";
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
import { marcasDaReserva } from "@/server/infotera/previa";
import { consultarVinculo, sincronizarReservas, sincronizarVinculo } from "@/server/infotera/sincronizar";
import { associarNa, desvincularNa, gravarReserva, vincularNa } from "@/server/infotera/vinculos";
import { configInfotera } from "@/server/integracoes/config";
import { clienteInfotera, esquecerTokensInfotera } from "@/server/integracoes/infotera";
import { BUCKET_ANEXOS, subirObjeto } from "@/server/storage";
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
  // Os arquivos da fixture moram em outro host: entra na lista de destinos aceitos. Sem espera na fila da credencial.
  vi.stubEnv("INFOTERA_NEWAGE_HOSTS_ARQUIVOS", "voucher.exemplo.test");
  vi.stubEnv("INFOTERA_INTERVALO_MS", "0");
}

/**
 * O que a tela manda ao vincular: todos os serviços da prévia (`reserva`, como foi conferida), com o item escolhido ou
 * `null`, e a marca de cada um.
 */
const conferida = (escolhas: Record<string, string | null> = {}, reserva: unknown = fixture) => {
  const r = normalizarReserva(reserva)!;
  return {
    associacoes: { ...Object.fromEntries(r.servicos.map((s) => [s.chave, null])), ...escolhas } as Record<string, string | null>,
    marcas: marcasDaReserva("newage", r),
  };
};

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

  it("T3: data civil impossível num serviço não trava a gravação: o cancelamento entra e a data fica nula", async () => {
    const id = await vinculoOk();
    const ruim = { ...fixture, status: "CANCELED", bookingTours: [{ ...fixture.bookingTours[0], dateSelected: "2027-13-45", tour: { name: "Pas\u0000seio Sintra" } }] };
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": ruim } }).buscar)).toBe("ok");
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    expect(v).toMatchObject({ status: "CANCELED", erroConsulta: null });
    const servicos = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
    expect(servicos.find((s) => s.descricao === "Passeio Sintra")).toMatchObject({ inicio: null, categoria: "passeio" });
  });

  it("erro de banco ao gravar os serviços: o status da reserva entra assim mesmo, com erro_consulta servidor; o resto fica como estava", async () => {
    const id = await vinculoOk();
    const [antes] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    // Uma restrição de teste faz o banco recusar a linha de um serviço (o normalizador já não deixa passar nada que ele recuse).
    await db.execute(sql`alter table reservas_operadora_servicos add constraint teste_estoura check (descricao <> 'ESTOURA') not valid`);
    try {
      const estoura = { ...fixture, status: "CANCELED", bookingTours: [{ ...fixture.bookingTours[0], tour: { name: "ESTOURA" } }] };
      const { buscar } = servidorFalso({ reservas: { "778213": estoura } });
      expect(await sincronizarVinculo(id, buscar)).toBe("servidor");
    } finally {
      await db.execute(sql`alter table reservas_operadora_servicos drop constraint teste_estoura`);
    }
    const [v] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    expect(v.erroConsulta).toBe("servidor");
    expect(v.consultadaEm!.getTime()).toBeGreaterThan(antes.consultadaEm!.getTime());
    expect(v.status).toBe("CANCELED");
    expect(v.valorTotal).toBe(153450n);
    const servicos = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
    expect(servicos).toHaveLength(4);
    expect(servicos.some((s) => s.descricao === "ESTOURA")).toBe(false);
    // O arquivo não é copiado numa consulta que não gravou a leitura.
    expect((await db.select().from(reservasOperadoraArquivos)).every((a) => a.caminho === null)).toBe(true);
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

  it("pelo menos esperaMs entre o início de quaisquer duas chamadas à operadora (login, detalhe e arquivos)", async () => {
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
    for (let i = 1; i < janelas.length; i++) expect(janelas[i].inicio - janelas[i - 1].inicio).toBeGreaterThanOrEqual(36);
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
    // O vínculo cortado pelo prazo não foi lido: não conta como falha nem muda (3ª passada).
    expect(await sincronizarReservas({ buscar: pendurada, esperaMs: 0, prazoMs: 400 })).toEqual({ consultadas: 1, falhas: 0, interrompida: "prazo" });
    expect(Date.now() - inicio).toBeLessThan(3000);
    expect(await t.estado()).toEqual(t.antes);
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
    const erro = await db.transaction((tx) => gravarReserva(tx, inexistente, semServicos, new Date(), "newage")).catch((e: unknown) => e);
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
      vincularReserva({ viagemId: c.viagem.id, operadora: "newage", reservaId: "778214", associacoes: {}, marcas: {} }),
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
      await como(c.consultor, () => vincularReserva({ viagemId: c.viagem.id, operadora: "newage", reservaId: "778213", associacoes: {}, marcas: {} })),
    ).toEqual(DESLIGADA);
    expect(await como(c.consultor, () => desvincularReserva(id))).toEqual(DESLIGADA);
    const [s] = await db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
    expect(await como(c.consultor, () => associarServico(s.id, null, "marca-da-tela"))).toEqual(DESLIGADA);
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
        ...conferida({ [c.chaveHotel]: c.viagem.hotelId }),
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
    const base = { viagemId: c.viagem.id, operadora: "newage", associacoes: {}, marcas: {} };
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
      vincularReserva({ viagemId: c.viagem.id, operadora: "newage", reservaId: "778213", associacoes: {}, marcas: {} }),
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
    const r = await como(c.diretor, () => vincularReserva({ viagemId: outra.id, operadora: "newage", reservaId: "778213", ...conferida() }));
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
    // A tela avisa que há mais reservas do que as mostradas e que uma não pôde ser lida.
    expect(r).toMatchObject({ cortada: true, incompleta: true });
  });

  it("recentes: havia reservas e todos os detalhes falharam → erro da operadora, não lista vazia", async () => {
    usarServidor(servidorFalso({ busca: [{ id: 778500, status: "CONFIRMED" }, { id: 778501, status: "CONFIRMED" }], detalheStatus: 500 }));
    expect(await como(c.consultor, () => reservasRecentes(c.viagem.id, "newage"))).toEqual({
      ok: false,
      erro: "Não foi possível consultar a New Age (Erro no serviço)",
    });
    // Sem nenhuma candidata: lista vazia, não erro.
    usarServidor(servidorFalso({ busca: [] }));
    expect(await como(c.consultor, () => reservasRecentes(c.viagem.id, "newage"))).toEqual({ ok: true, reservas: [], cortada: false, incompleta: false });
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
    // A tela manda a marca da linha que estava mostrando.
    const naTela = (await como(c.consultor, () => reservasDaViagem(c.viagem.id))).reservas[0].servicos.find((x) => x.id === passeio.id)!;
    expect(await como(c.consultor, () => associarServico(passeio.id, item.id, naTela.marca))).toEqual({ ok: true });
    expect(revalidados).toEqual([`/viagens/${c.viagem.id}`]);
    expect(await como(c.outroConsultor, () => associarServico(passeio.id, null, naTela.marca))).toEqual(SEM_PERMISSAO);
    expect(await como(c.consultor, () => associarServico("x", null, naTela.marca))).toEqual({ ok: false, erro: "Serviço não encontrado" });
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
      expect(r.arquivos).toEqual([{ id: voucher.id, tipo: "voucher", temCopia: false, abre: "operadora" }]);
      // A confirmação existe, mas este perfil não a abre: a tela avisa em vez de o documento sumir.
      expect(r.arquivosRestritos).toBe(1);
      expect(await como(u, () => linkDoArquivoDaReserva(voucher.id))).toEqual({ ok: true, url: VOUCHER });
      expect(await como(u, () => linkDoArquivoDaReserva(conf.id))).toEqual({ ok: false, erro: "Arquivo não encontrado" });
    }
    for (const u of [c.diretor, c.finOperacional]) {
      const [r] = (await como(u, () => reservasDaViagem(c.viagem.id))).reservas;
      expect(r.arquivos.map((a) => a.tipo).sort()).toEqual(["confirmacao", "voucher"]);
      expect(r.arquivosRestritos).toBe(0);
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

// ---------------------------------------------------------------------------
// Revisão de 18/12/2026 (relatórios técnico e de aderência): um teste por achado.
// ---------------------------------------------------------------------------
describe("revisão de 18/12/2026", () => {
  const urlDe = (entrada: string | URL | Request) => (typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.toString() : entrada.url);
  const MUDOU = "A reserva mudou na operadora depois da conferência. Confira os serviços de novo.";
  const vinculoDe = async (id: string) => (await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id)))[0];
  const servicosDe = (id: string) => db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
  const arquivosDe = (id: string) => db.select().from(reservasOperadoraArquivos).where(eq(reservasOperadoraArquivos.reservaOperadoraId, id));

  /**
   * Servidor cujo detalhe fica preso na operadora até `soltar()`; só então responde `corpo` (ou o `status` de erro).
   * As leituras seguintes (a releitura de uma consulta superada) recebem `depois`, o estado atual da reserva.
   */
  function presa(corpo: unknown, status = 200, depois: unknown = corpo) {
    let soltar!: () => void;
    const porta = new Promise<void>((r) => (soltar = r));
    let chegou!: () => void;
    const naOperadora = new Promise<void>((r) => (chegou = r));
    const s = servidorFalso();
    let leituras = 0;
    const buscar = (async (entrada: string | URL | Request, init?: RequestInit) => {
      if (!/\/booking\/\d+$/.test(urlDe(entrada))) return s.buscar(entrada, init);
      if (++leituras > 1) return Response.json(depois);
      chegou();
      await porta;
      return status === 200 ? Response.json(corpo) : new Response("", { status });
    }) as typeof fetch;
    return { buscar, soltar, naOperadora };
  }
  const cancelada = { ...fixture, status: "CANCELED" };

  it("T1: a resposta de uma consulta antiga (cron) não desfaz o cancelamento gravado por uma mais nova (aviso)", async () => {
    const id = await vinculoOk();
    const antiga = presa(fixture, 200, cancelada); // CONFIRMED: lida antes do cancelamento, chega depois
    const pendente = consultarVinculo(id, antiga.buscar);
    await antiga.naOperadora;
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": cancelada } }).buscar)).toBe("ok");
    expect((await vinculoDe(id)).status).toBe("CANCELED");
    antiga.soltar();
    // A leitura superada não grava. Como discorda do status gravado, a consulta relê a reserva (3ª passada), e a
    // releitura, que é a tentativa mais nova, confirma o cancelamento.
    expect((await pendente).consulta).toBe("ok");
    const v = await vinculoDe(id);
    expect(v).toMatchObject({ status: "CANCELED", erroConsulta: null, consultaPedida: 3, consultaGravada: 3, consultaResultado: 3 });
    // Na ordem natural (a antiga termina antes de a nova começar), vale a última.
    expect(await sincronizarVinculo(id, servidorFalso().buscar)).toBe("ok");
    expect((await vinculoDe(id)).status).toBe("CONFIRMED");
  });

  it("T1: o erro de uma consulta antiga não apaga o resultado da mais nova; a leitura válida antiga entra sem apagar o erro da mais nova", async () => {
    const id = await vinculoOk();
    const antiga = presa(null, 500);
    const pendente = sincronizarVinculo(id, antiga.buscar);
    await antiga.naOperadora;
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": cancelada } }).buscar)).toBe("ok");
    antiga.soltar();
    expect(await pendente).toBe("servidor");
    expect(await vinculoDe(id)).toMatchObject({ status: "CANCELED", erroConsulta: null });

    const outro = await vinculoOk(c.consultor, normalizarReserva(comId(778350))!);
    const lenta = presa({ ...comId(778350), status: "RESERVED" });
    const pendente2 = sincronizarVinculo(outro, lenta.buscar);
    await lenta.naOperadora;
    expect(await sincronizarVinculo(outro, servidorFalso({ reservas: {} }).buscar)).toBe("recusado"); // 404 na mais nova
    lenta.soltar();
    expect(await pendente2).toBe("ok");
    // A leitura antiga é a última informação válida: entra. O erro da tentativa mais nova continua à vista (2ª revisão).
    expect(await vinculoDe(outro)).toMatchObject({ status: "RESERVED", erroConsulta: "recusado" });
  });

  it("T2: dois transfers diferentes sob o mesmo localizador e dia: a ordem não troca os itens e, saindo o primeiro, o segundo fica na própria linha", async () => {
    const [base] = fixture.bookingTransfers;
    const loc = [{ code: "TRF-COMUM", type: "SUPPLIER" }];
    const chegada = { ...base, locators: loc, dateSelected: "2027-06-10T09:30:00", transfer: { name: "Aeroporto - hotel" } };
    const saida = { ...base, locators: loc, dateSelected: "2027-06-10T21:00:00", transfer: { name: "Hotel - aeroporto" } };
    const com = (lista: unknown[]) => ({ ...fixture, bookingTransfers: lista });
    const r = normalizarReserva(com([chegada, saida]))!;
    const chave = (d: string) => r.servicos.find((s) => s.descricao === d)!.chave;
    const [itemChegada, itemSaida] = await db
      .insert(itensViagem)
      .values([
        { viagemId: c.viagem.id, ordem: 3, tipo: "Transfer", servico: "Transfer de chegada" },
        { viagemId: c.viagem.id, ordem: 4, tipo: "Transfer", servico: "Transfer de saída" },
      ])
      .returning();
    const v = await vincular(c.consultor, c.viagem.id, r, { [chave("Aeroporto - hotel")]: itemChegada.id, [chave("Hotel - aeroporto")]: itemSaida.id });
    if (!v.ok) throw new Error(v.erro);
    const linhas = async () =>
      Object.fromEntries((await servicosDe(v.vinculoId)).filter((s) => s.categoria === "transfer").map((s) => [s.descricao, { id: s.id, itemId: s.itemId, status: s.status }]));
    const antes = await linhas();
    expect(antes["Aeroporto - hotel"].itemId).toBe(itemChegada.id);
    expect(antes["Hotel - aeroporto"].itemId).toBe(itemSaida.id);

    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": com([saida, chegada]) } }).buscar)).toBe("ok");
    expect(await linhas()).toEqual(antes);

    // O primeiro sai da reserva: a linha dele fica REMOVIDA (com o item dele); a do segundo continua a mesma.
    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": com([saida]) } }).buscar)).toBe("ok");
    expect(await linhas()).toEqual({
      "Aeroporto - hotel": { ...antes["Aeroporto - hotel"], status: "REMOVIDO" },
      "Hotel - aeroporto": antes["Hotel - aeroporto"],
    });
  });

  it("T2: gêmeos idênticos com itens diferentes: a ordem não muda nada; quando um some, nenhum item é passado adiante", async () => {
    const trem = () => ({ status: "CONFIRMED", locators: [{ code: "TR-9", type: "SUPPLIER" }], fares: [{ priceSale: { currency: "EUR", amount: 50 } }] });
    const com = (lista: unknown[]) => ({ ...fixture, bookingTrains: lista });
    const r = normalizarReserva(com([trem(), trem()]))!;
    const chaves = r.servicos.filter((s) => s.categoria === "trem").map((s) => s.chave);
    expect(new Set(chaves).size).toBe(2);
    const itens = await db
      .insert(itensViagem)
      .values([
        { viagemId: c.viagem.id, ordem: 3, tipo: "Trem", servico: "Lisboa - Porto" },
        { viagemId: c.viagem.id, ordem: 4, tipo: "Trem", servico: "Porto - Lisboa" },
      ])
      .returning();
    const v = await vincular(c.consultor, c.viagem.id, r, { [c.chaveHotel]: c.viagem.hotelId, [chaves[0]]: itens[0].id, [chaves[1]]: itens[1].id });
    if (!v.ok) throw new Error(v.erro);
    const trens = async () => (await servicosDe(v.vinculoId)).filter((s) => s.categoria === "trem");

    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": com([trem(), trem()]) } }).buscar)).toBe("ok");
    expect((await trens()).map((s) => s.itemId).sort()).toEqual(itens.map((i) => i.id).sort());

    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": com([trem()]) } }).buscar)).toBe("ok");
    const depois = await trens();
    expect(depois.map((s) => s.status).sort()).toEqual(["CONFIRMED", "REMOVIDO"]);
    expect(depois.map((s) => s.itemId)).toEqual([null, null]);
    // O hotel (serviço único) não perde o item por causa dos gêmeos.
    expect((await servicosDe(v.vinculoId)).find((s) => s.categoria === "hotel")!.itemId).toBe(c.viagem.hotelId);
  });

  it("T2: gêmeos de valores diferentes: sai o primeiro e a linha removida continua mostrando o dele, não o do que ficou", async () => {
    const trem = (amount: number) => ({ status: "CONFIRMED", locators: [{ code: "TR-9", type: "SUPPLIER" }], fares: [{ priceSale: { currency: "EUR", amount } }] });
    const com = (lista: unknown[]) => ({ ...fixture, bookingTrains: lista });
    const r = normalizarReserva(com([trem(50), trem(70)]))!;
    const chaveDe = (valor: bigint) => r.servicos.find((x) => x.categoria === "trem" && x.valorVenda === valor)!.chave;
    const itens = await db
      .insert(itensViagem)
      .values([
        { viagemId: c.viagem.id, ordem: 3, tipo: "Trem", servico: "Lisboa - Porto" },
        { viagemId: c.viagem.id, ordem: 4, tipo: "Trem", servico: "Porto - Lisboa" },
      ])
      .returning();
    const v = await vincular(c.consultor, c.viagem.id, r, { [chaveDe(5000n)]: itens[0].id, [chaveDe(7000n)]: itens[1].id });
    if (!v.ok) throw new Error(v.erro);
    const trens = async () =>
      Object.fromEntries((await servicosDe(v.vinculoId)).filter((x) => x.categoria === "trem").map((x) => [String(x.valorVenda), { id: x.id, status: x.status, itemId: x.itemId }]));
    const antes = await trens();

    // Só a ordem muda: cada linha continua com o seu valor e o seu item.
    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": com([trem(70), trem(50)]) } }).buscar, { semCopia: true })).toBe("ok");
    expect(await trens()).toEqual(antes);

    // O de 50 sai: a linha dele fica REMOVIDA com o valor dele; a do de 70 continua sendo a do de 70. Sem item nos dois.
    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": com([trem(70)]) } }).buscar, { semCopia: true })).toBe("ok");
    expect(await trens()).toEqual({
      "5000": { id: antes["5000"].id, status: "REMOVIDO", itemId: null },
      "7000": { id: antes["7000"].id, status: "CONFIRMED", itemId: null },
    });
    // Volta o de 50: a mesma linha reaparece (sem item, para associar de novo).
    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": com([trem(50), trem(70)]) } }).buscar, { semCopia: true })).toBe("ok");
    const depois = await trens();
    expect(Object.keys(depois).sort()).toEqual(["5000", "7000"]);
    expect(depois["7000"]).toEqual({ id: antes["7000"].id, status: "CONFIRMED", itemId: null });
    expect(depois["5000"].status).toBe("CONFIRMED");
    expect((await servicosDe(v.vinculoId)).filter((x) => x.categoria === "trem")).toHaveLength(2);
  });

  it("S1: 429 no download de um arquivo para o lote; a reserva lida fica gravada, sem erro_consulta", async () => {
    const primeiro = await vinculoOk();
    const segundo = await vinculoOk(c.consultor, normalizarReserva(comId(778360))!);
    const antes = await vinculoDe(segundo);
    const s = servidorFalso({ reservas: { "778213": cancelada, "778360": comId(778360) } });
    const limitando = (async (entrada: string | URL | Request, init?: RequestInit) =>
      urlDe(entrada).startsWith("https://voucher.exemplo.test/") ? new Response("", { status: 429 }) : s.buscar(entrada, init)) as typeof fetch;
    expect(await sincronizarReservas({ buscar: limitando, esperaMs: 0 })).toEqual({ consultadas: 1, falhas: 0, interrompida: "limite" });
    expect(s.consultadas).toEqual(["778213"]);
    expect(await vinculoDe(primeiro)).toMatchObject({ status: "CANCELED", erroConsulta: null });
    expect((await arquivosDe(primeiro)).every((a) => a.caminho === null && a.baixadoEm === null)).toBe(true);
    expect((await vinculoDe(segundo)).consultadaEm).toEqual(antes.consultadaEm);
  });

  it("rede num arquivo suspende só as cópias do resto do lote; 403 numa única reserva não para o lote", async () => {
    await vinculoOk();
    const meio = await vinculoOk(c.consultor, normalizarReserva(comId(778361))!);
    const fim = await vinculoOk(c.consultor, normalizarReserva(comId(778362))!);
    const s = servidorFalso({ reservas: { "778213": fixture, "778362": { ...comId(778362), status: "RESERVED" } } });
    let downloads = 0;
    const buscar = (async (entrada: string | URL | Request, init?: RequestInit) => {
      const url = urlDe(entrada);
      if (url.startsWith("https://voucher.exemplo.test/")) {
        downloads++;
        throw new TypeError("fetch failed");
      }
      if (url.endsWith("/booking/778361")) return new Response("", { status: 403 });
      return s.buscar(entrada, init);
    }) as typeof fetch;
    expect(await sincronizarReservas({ buscar, esperaMs: 0 })).toEqual({ consultadas: 3, falhas: 1, copiasSuspensas: true });
    expect(downloads).toBe(1);
    expect((await vinculoDe(meio)).erroConsulta).toBe("recusado");
    expect(await vinculoDe(fim)).toMatchObject({ status: "RESERVED", erroConsulta: null });
  });

  it("T6: arquivo em host fora da lista não é baixado pelo servidor e fica pendente; com o host na lista, a próxima consulta copia", async () => {
    vi.stubEnv("INFOTERA_NEWAGE_HOSTS_ARQUIVOS", "");
    const id = await vinculoOk();
    const s = servidorFalso();
    let chamadas = 0;
    const contando = (async (...a: Parameters<typeof fetch>) => {
      chamadas++;
      return s.buscar(...a);
    }) as typeof fetch;
    expect(await copiarArquivosPendentes(id, clienteInfotera(configInfotera("newage")!, contando))).toEqual({ parada: null });
    expect(chamadas).toBe(0);
    expect((await arquivosDe(id)).every((a) => a.caminho === null && a.baixadoEm === null)).toBe(true);
    vi.stubEnv("INFOTERA_NEWAGE_HOSTS_ARQUIVOS", "voucher.exemplo.test");
    expect(await sincronizarVinculo(id, s.buscar)).toBe("ok");
    expect((await arquivosDe(id)).every((a) => a.caminho !== null)).toBe(true);
  });

  it("401 ou 403 de um arquivo em host de terceiros é definitivo (o link venceu) e não para nada", async () => {
    const id = await vinculoOk();
    const s = servidorFalso();
    const negando = (async (entrada: string | URL | Request, init?: RequestInit) =>
      urlDe(entrada).startsWith("https://voucher.exemplo.test/") ? new Response("", { status: urlDe(entrada) === VOUCHER ? 401 : 403 }) : s.buscar(entrada, init)) as typeof fetch;
    expect(await copiarArquivosPendentes(id, clienteInfotera(configInfotera("newage")!, negando))).toEqual({ parada: null });
    expect((await arquivosDe(id)).every((a) => a.caminho === null && a.baixadoEm !== null)).toBe(true);
  });

  it("T5: com o prazo vencido não começa cópia nem consulta; o envio ao Storage acaba no prazo e não deixa objeto órfão", async () => {
    const id = await vinculoOk();
    const s = servidorFalso();
    let chamadas = 0;
    const contando = (async (...a: Parameters<typeof fetch>) => {
      chamadas++;
      return s.buscar(...a);
    }) as typeof fetch;
    expect(await copiarArquivosPendentes(id, clienteInfotera(configInfotera("newage")!, contando), { prazoAte: Date.now() - 1 })).toEqual({ parada: "prazo" });
    // O prazo da rota do cron é um instante (conta a fila e a limpeza que rodaram antes).
    expect(await sincronizarReservas({ buscar: contando, esperaMs: 0, prazoAte: Date.now() - 1 })).toEqual({ consultadas: 0, falhas: 0, interrompida: "prazo" });
    expect(chamadas).toBe(0);

    const pasta = `reserva_operadora/teste-prazo-${randomUUID()}`;
    expect(await subirObjeto(`${pasta}/arquivo`, PDF, "application/pdf", { prazoAte: Date.now() })).toEqual({ ok: false });
    let sobrou = 1;
    for (let i = 0; i < 40 && sobrou > 0; i++) {
      await new Promise((r) => setTimeout(r, 150));
      sobrou = (await admin().storage.from(BUCKET_ANEXOS).list(pasta)).data?.length ?? 0;
    }
    expect(sobrou).toBe(0);
  });

  it("S2: a lista das recentes respeita a fila da credencial (os inícios das chamadas ficam espaçados)", async () => {
    vi.stubEnv("INFOTERA_INTERVALO_MS", "30");
    const ids = [778401, 778402, 778403, 778404, 778405, 778406];
    const s = servidorFalso({ reservas: Object.fromEntries(ids.map((id) => [String(id), comId(id)])), busca: ids.map((id) => ({ id, status: "CONFIRMED" })) });
    const inicios: number[] = [];
    usarServidor({
      ...s,
      buscar: (async (...a: Parameters<typeof fetch>) => {
        inicios.push(performance.now());
        return s.buscar(...a);
      }) as typeof fetch,
    });
    const r = await como(c.consultor, () => reservasRecentes(c.viagem.id, "newage"));
    expect(r.ok && r.reservas).toHaveLength(6);
    expect(inicios).toHaveLength(8); // login, busca e 6 detalhes
    // O relógio do `setTimeout` pode adiantar 1 ou 2 ms: a folga é do teste, não do limite.
    for (let i = 1; i < inicios.length; i++) expect(inicios[i] - inicios[i - 1]).toBeGreaterThanOrEqual(25);
  });

  it("S4: a reserva mudou entre a conferência e o Vincular: nada é gravado e a tela recebe `mudou`", async () => {
    const [transfer] = fixture.bookingTransfers;
    const lidaNaPrevia = { ...fixture, bookingTransfers: [{ ...transfer, locators: [] }] };
    const chaveAntiga = normalizarReserva(lidaNaPrevia)!.servicos.find((x) => x.categoria === "transfer")!.chave;
    const [itemTransfer] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 3, tipo: "Transfer", servico: "Transfer" }).returning();
    usarServidor(servidorFalso()); // a releitura já traz o localizador: a chave do transfer é outra
    const base = { viagemId: c.viagem.id, operadora: "newage", reservaId: "778213" };
    const r = await como(c.consultor, () => vincularReserva({ ...base, ...conferida({ [chaveAntiga]: itemTransfer.id }, lidaNaPrevia) }));
    expect(r).toEqual({ ok: false, erro: MUDOU, mudou: true });
    // Um serviço que entrou na reserva depois da conferência (a pessoa não o viu) também pede nova conferência.
    const r2 = await como(c.consultor, () => vincularReserva({ ...base, ...conferida({}, { ...fixture, bookingTours: [] }) }));
    expect(r2).toEqual({ ok: false, erro: MUDOU, mudou: true });
    expect(await db.select().from(reservasOperadora)).toHaveLength(0);
    expect(depois).toHaveLength(0);
    // No núcleo, um item escolhido para um serviço que não existe na leitura nunca é descartado em silêncio.
    expect(await vincular(c.consultor, c.viagem.id, c.reserva, { "transfer|sumiu": itemTransfer.id })).toEqual({ ok: false, erro: MUDOU });
    expect(await db.select().from(reservasOperadora)).toHaveLength(0);
    // Com a conferência em dia, vincula.
    expect(await como(c.consultor, () => vincularReserva({ ...base, ...conferida({ [c.chaveHotel]: c.viagem.hotelId }) }))).toMatchObject({ ok: true });
  });

  it("S5: a mesma URL como voucher e como confirmação fica restrita; o voucher que passa a vir como confirmação também, e não volta", async () => {
    const dupla = { ...fixture, urlVoucher: CONFIRMACAO, attachments: [{ type: "CONFIRMATION", url: CONFIRMACAO }] };
    const id = await vinculoOk(c.consultor, normalizarReserva(dupla)!);
    for (const u of [c.consultor, c.operacional]) {
      const [r] = (await como(u, () => reservasDaViagem(c.viagem.id))).reservas;
      expect(r.arquivos).toEqual([]);
      expect(r.arquivosRestritos).toBe(1);
    }
    const [doDiretor] = (await como(c.diretor, () => reservasDaViagem(c.viagem.id))).reservas;
    expect(doDiretor.arquivos.map((a) => a.tipo)).toEqual(["confirmacao"]);
    expect(doDiretor.arquivosRestritos).toBe(0);

    // A leitura seguinte traz o voucher de antes (outra URL) classificado como confirmação.
    const semCopiar = { semCopia: true };
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": { ...dupla, urlVoucher: VOUCHER } } }).buscar, semCopiar)).toBe("ok");
    expect((await arquivosDe(id)).find((a) => a.urlOrigem === VOUCHER)!.tipo).toBe("voucher");
    const reclassificada = { ...dupla, urlVoucher: VOUCHER, attachments: [{ type: "CONFIRMATION", url: CONFIRMACAO }, { type: "CONFIRMATION", url: VOUCHER }] };
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": reclassificada } }).buscar, semCopiar)).toBe("ok");
    expect((await arquivosDe(id)).map((a) => a.tipo)).toEqual(["confirmacao", "confirmacao"]);
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": { ...dupla, urlVoucher: VOUCHER } } }).buscar, semCopiar)).toBe("ok");
    expect((await arquivosDe(id)).map((a) => a.tipo)).toEqual(["confirmacao", "confirmacao"]);
    const [doConsultor] = (await como(c.consultor, () => reservasDaViagem(c.viagem.id))).reservas;
    expect(doConsultor.arquivos).toEqual([]);
    expect(doConsultor.arquivosRestritos).toBe(2);
  });

  it("arquivo que mora no host da API e ainda não foi copiado não é oferecido como 'Abrir na operadora' (o navegador não tem o token)", async () => {
    const id = await vinculoOk();
    vi.stubEnv("INFOTERA_NEWAGE_URL", "https://api.exemplo.test");
    const [daApi] = await db
      .insert(reservasOperadoraArquivos)
      .values({ reservaOperadoraId: id, tipo: "voucher", urlHash: "hash-da-api", urlOrigem: "https://api.exemplo.test/infotravel/files/voucher.pdf" })
      .returning();
    const abre = async () =>
      Object.fromEntries((await como(c.consultor, () => reservasDaViagem(c.viagem.id))).reservas[0].arquivos.map((a) => [a.id, a.abre]));
    expect((await abre())[daApi.id]).toBe("copiando");
    expect(Object.values(await abre()).filter((x) => x === "operadora")).toHaveLength(1);
    expect(await como(c.consultor, () => linkDoArquivoDaReserva(daApi.id))).toEqual({
      ok: false,
      erro: "Este arquivo ainda não foi copiado da operadora. Tente de novo mais tarde.",
    });
    await db.update(reservasOperadoraArquivos).set({ baixadoEm: new Date() }).where(eq(reservasOperadoraArquivos.id, daApi.id));
    expect((await abre())[daApi.id]).toBe("indisponivel");
  });

  it("vários serviços no mesmo item: a cotação é comparada com a soma dos vivos; serviço removido não é comparado", async () => {
    vi.stubEnv("INFOTERA_NEWAGE_COMPARAR_VALORES", "1");
    const [base] = fixture.bookingTransfers;
    const de = (dia: string, nome: string) => ({ ...base, locators: [{ code: `TRF-${dia}`, type: "SUPPLIER" }], dateSelected: `2027-06-${dia}T09:00:00`, transfer: { name: nome }, fares: [{ priceSale: { currency: "EUR", amount: 80 } }] });
    const com = (lista: unknown[]) => ({ ...fixture, bookingTransfers: lista });
    const r = normalizarReserva(com([de("10", "Chegada"), de("15", "Saída")]))!;
    const chave = (d: string) => r.servicos.find((x) => x.descricao === d)!.chave;
    const [item] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 3, tipo: "Transfer", servico: "Transfers (chegada e saída)" }).returning();
    await db.insert(fornecedores).values({ id: FORNECEDOR_NEWAGE, nome: "New Age", tipos: ["Operadora"], modalidade: "net" });
    await db.insert(cotacoes).values({ itemId: item.id, fornecedorId: FORNECEDOR_NEWAGE, moeda: "EUR", valorOriginal: 15000n, valorBrl: 90000n, escolhida: true });
    const v = await vincular(c.consultor, c.viagem.id, r, { [chave("Chegada")]: item.id, [chave("Saída")]: item.id });
    if (!v.ok) throw new Error(v.erro);
    const valores = async () =>
      Object.fromEntries((await como(c.diretor, () => reservasDaViagem(c.viagem.id))).reservas[0].servicos.filter((x) => x.categoria === "transfer").map((x) => [x.descricao, x.valores]));

    // Vincular de novo a mesma reserva na mesma viagem: a mensagem fala desta viagem, não de um código.
    expect(await vincular(c.consultor, c.viagem.id, r)).toEqual({ ok: false, erro: "Esta reserva já está vinculada a esta viagem" });

    // 80 + 80 = 160 contra a cotação de 150: +10,00 (cada um sozinho daria −70,00, falso).
    const juntos = { moeda: "EUR", reservado: 8000n, cotado: 15000n, diferenca: 1000n, somaDe: 2 };
    expect(await valores()).toEqual({ Chegada: juntos, Saída: juntos });

    // A saída some da reserva: só a chegada é comparada, e a linha removida fica sem cotado nem diferença.
    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": com([de("10", "Chegada")]) } }).buscar, { semCopia: true })).toBe("ok");
    expect(await valores()).toEqual({
      Chegada: { moeda: "EUR", reservado: 8000n, cotado: 15000n, diferenca: -7000n },
      Saída: { moeda: "EUR", reservado: 8000n, cotado: null, diferenca: null },
    });
  });

  it("a lista de arquivos do vínculo tem teto: uma URL nova a cada leitura não cresce sem fim", async () => {
    const id = await vinculoOk();
    const com = (n: number, de: number) => ({
      ...fixture,
      attachments: Array.from({ length: n }, (_, i) => ({ type: "VOUCHER", url: `https://voucher.exemplo.test/assinada/${de + i}.pdf` })),
    });
    const semCopiar = { semCopia: true };
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": com(30, 0) } }).buscar, semCopiar)).toBe("ok");
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": com(30, 100) } }).buscar, semCopiar)).toBe("ok");
    expect(await arquivosDe(id)).toHaveLength(40);
    expect((await vinculoDe(id)).erroConsulta).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Segunda revisão de 18/12/2026 (sobre os commits de ajuste): um teste por achado, vistos falhando antes da correção.
// ---------------------------------------------------------------------------
describe("segunda revisão de 18/12/2026", () => {
  const urlDe = (entrada: string | URL | Request) => (typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.toString() : entrada.url);
  const MUDOU = "A reserva mudou na operadora depois da conferência. Confira os serviços de novo.";
  const vinculoDe = async (id: string) => (await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id)))[0];
  const servicosDe = (id: string) => db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
  const arquivosDe = (id: string) => db.select().from(reservasOperadoraArquivos).where(eq(reservasOperadoraArquivos.reservaOperadoraId, id));
  const semCopiar = { semCopia: true };

  it("P1: uma falha mais nova não esconde o cancelamento lido por uma consulta mais antiga que chega depois", async () => {
    const id = await vinculoOk();
    let soltar!: () => void;
    const porta = new Promise<void>((r) => (soltar = r));
    let chegou!: () => void;
    const naOperadora = new Promise<void>((r) => (chegou = r));
    const s = servidorFalso();
    const antiga = (async (entrada: string | URL | Request, init?: RequestInit) => {
      if (!/\/booking\/\d+$/.test(urlDe(entrada))) return s.buscar(entrada, init);
      chegou();
      await porta;
      return Response.json({ ...fixture, status: "CANCELED" });
    }) as typeof fetch;
    const pendente = sincronizarVinculo(id, antiga, semCopiar);
    await naOperadora;
    // A consulta mais nova falha (HTTP 500): não trouxe estado nenhum da operadora.
    expect(await sincronizarVinculo(id, servidorFalso({ detalheStatus: 500 }).buscar, semCopiar)).toBe("servidor");
    soltar();
    expect(await pendente).toBe("ok");
    // O cancelamento entra (é a última informação válida); a falha mais nova continua à vista.
    expect(await vinculoDe(id)).toMatchObject({ status: "CANCELED", erroConsulta: "servidor" });
    // E uma leitura válida mais nova ainda não é desfeita por uma antiga (o caso da 1ª revisão continua valendo).
    expect(await sincronizarVinculo(id, servidorFalso().buscar, semCopiar)).toBe("ok");
    expect(await vinculoDe(id)).toMatchObject({ status: "CONFIRMED", erroConsulta: null });
  });

  it("P1: a prévia não vale quando as mesmas chaves passaram a ser de outros serviços (gêmeos cujo conteúdo mudou)", async () => {
    const trem = (amount: number) => ({ status: "CONFIRMED", locators: [{ code: "TR-9", type: "SUPPLIER" }], fares: [{ priceSale: { currency: "EUR", amount } }] });
    const com = (lista: unknown[]) => ({ ...fixture, bookingTrains: lista });
    const [item] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 3, tipo: "Trem", servico: "Lisboa - Porto" }).returning();
    usarServidor(servidorFalso({ reservas: { "778213": com([trem(100), trem(200)]) } }));
    const previa = await como(c.consultor, () => previaDoVinculo(c.viagem.id, "newage", "778213"));
    if (!previa.ok) throw new Error(previa.erro);
    const chaveDoPrimeiro = normalizarReserva(com([trem(100), trem(200)]))!.servicos.find((x) => x.categoria === "trem" && x.valorVenda === 10000n)!.chave;
    const daPrevia = {
      associacoes: { ...Object.fromEntries(previa.servicos.map((x) => [x.chave, null])), [chaveDoPrimeiro]: item.id },
      marcas: Object.fromEntries(previa.servicos.map((x) => [x.chave, x.marca])),
    };
    // Antes do clique, o trem de 100 passa a 300: as duas chaves continuam existindo, mas a primeira agora é a do de 200.
    usarServidor(servidorFalso({ reservas: { "778213": com([trem(300), trem(200)]) } }));
    const r = await como(c.consultor, () => vincularReserva({ viagemId: c.viagem.id, operadora: "newage", reservaId: "778213", ...daPrevia }));
    expect(r).toEqual({ ok: false, erro: MUDOU, mudou: true });
    expect(await db.select().from(reservasOperadora)).toHaveLength(0);
    // Sem mudança entre a prévia e o clique, a mesma conferência vincula.
    usarServidor(servidorFalso({ reservas: { "778213": com([trem(100), trem(200)]) } }));
    expect(await como(c.consultor, () => vincularReserva({ viagemId: c.viagem.id, operadora: "newage", reservaId: "778213", ...daPrevia }))).toMatchObject({ ok: true });
    const trens = (await db.select().from(reservasOperadoraServicos)).filter((x) => x.categoria === "trem");
    expect(trens.find((x) => x.valorVenda === 10000n)!.itemId).toBe(item.id);
    expect(trens.find((x) => x.valorVenda === 20000n)!.itemId).toBeNull();
  });

  it("P1: transfer trocado por outro sob o mesmo localizador e dia não herda o item do anterior", async () => {
    const [base] = fixture.bookingTransfers;
    const de = (nome: string) => ({ ...fixture, bookingTransfers: [{ ...base, transfer: { name: nome } }] });
    const r = normalizarReserva(de("Aeroporto para hotel"))!;
    const chave = r.servicos.find((x) => x.categoria === "transfer")!.chave;
    const [item] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 3, tipo: "Transfer", servico: "Transfer de chegada" }).returning();
    const v = await vincular(c.consultor, c.viagem.id, r, { [c.chaveHotel]: c.viagem.hotelId, [chave]: item.id });
    if (!v.ok) throw new Error(v.erro);
    const transfer = async () => (await servicosDe(v.vinculoId)).find((x) => x.categoria === "transfer")!;
    // A mesma leitura (ou só caixa e espaços diferentes na descrição) mantém o item.
    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": de("AEROPORTO  para hotel") } }).buscar, semCopiar)).toBe("ok");
    expect((await transfer()).itemId).toBe(item.id);
    // Outro serviço na mesma chave: a linha passa a mostrar o novo, sem o item do antigo.
    expect(await sincronizarVinculo(v.vinculoId, servidorFalso({ reservas: { "778213": de("Hotel para aeroporto") } }).buscar, semCopiar)).toBe("ok");
    expect(await transfer()).toMatchObject({ descricao: "Hotel para aeroporto", itemId: null, status: "CONFIRMED" });
    // O hotel, que não mudou, continua com o item.
    expect((await servicosDe(v.vinculoId)).find((x) => x.categoria === "hotel")!.itemId).toBe(c.viagem.hotelId);
  });

  it("P1: no teto de arquivos, a URL que era voucher e volta como confirmação fica restrita, e o voucher atual entra no lugar de um antigo sem cópia", async () => {
    const id = await vinculoOk();
    const url = (i: number) => `https://voucher.exemplo.test/antigo/${i}.pdf`;
    const antigos = Array.from({ length: 38 }, (_, i) => ({ type: "VOUCHER", url: url(i) }));
    // 2 da fixture + 38 = 40 linhas no vínculo.
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": { ...fixture, attachments: [...fixture.attachments, ...antigos] } } }).buscar, semCopiar)).toBe("ok");
    expect(await arquivosDe(id)).toHaveLength(40);
    // Leitura com 41 anexos em que a última ocorrência reclassifica o voucher da fixture como confirmação.
    const reclassifica = { ...fixture, attachments: [...fixture.attachments, ...antigos, { type: "CONFIRMATION", url: VOUCHER }] };
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": reclassifica } }).buscar, semCopiar)).toBe("ok");
    expect((await arquivosDe(id)).find((a) => a.urlOrigem === VOUCHER)!.tipo).toBe("confirmacao");
    const [doConsultor] = (await como(c.consultor, () => reservasDaViagem(c.viagem.id))).reservas;
    expect(doConsultor.arquivos.some((a) => a.tipo !== "voucher")).toBe(false);
    const idVoucherAntigo = (await arquivosDe(id)).find((a) => a.urlOrigem === VOUCHER)!.id;
    expect(await como(c.consultor, () => linkDoArquivoDaReserva(idVoucherAntigo))).toEqual({ ok: false, erro: "Arquivo não encontrado" });

    // O voucher muda de URL com o vínculo cheio: entra, no lugar de um arquivo antigo que não está mais na reserva.
    const NOVO = "https://voucher.exemplo.test/778213/voucher-renovado.pdf";
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": { ...fixture, urlVoucher: NOVO, attachments: [] } } }).buscar, semCopiar)).toBe("ok");
    const depois = await arquivosDe(id);
    expect(depois.length).toBeLessThanOrEqual(40);
    expect(depois.find((a) => a.urlOrigem === NOVO)).toMatchObject({ tipo: "voucher" });
  });

  it("o teto não desfaz o 'uma vez restrito, continua': documento restrito antigo não sai para dar lugar e não volta como voucher", async () => {
    const id = await vinculoOk();
    const url = (i: number) => `https://voucher.exemplo.test/antigo/${i}.pdf`;
    const antigos = Array.from({ length: 38 }, (_, i) => ({ type: "VOUCHER", url: url(i) }));
    // Vínculo cheio: a confirmação da fixture (restrita) + o voucher + 38 vouchers antigos.
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": { ...fixture, attachments: [...fixture.attachments, ...antigos] } } }).buscar, semCopiar)).toBe("ok");
    // Uma leitura só com 5 arquivos novos: saem vouchers antigos, a confirmação (restrita) fica.
    const novos = Array.from({ length: 5 }, (_, i) => ({ type: "VOUCHER", url: `https://voucher.exemplo.test/novo/${i}.pdf` }));
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": { ...fixture, urlVoucher: novos[0].url, attachments: novos } } }).buscar, semCopiar)).toBe("ok");
    const depois = await arquivosDe(id);
    expect(depois).toHaveLength(40);
    expect(depois.find((a) => a.urlOrigem === CONFIRMACAO)).toMatchObject({ tipo: "confirmacao" });
    for (const n of novos) expect(depois.some((a) => a.urlOrigem === n.url)).toBe(true);
    // A mesma URL da confirmação volta classificada como voucher: continua restrita.
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": { ...fixture, attachments: [{ type: "VOUCHER", url: CONFIRMACAO }] } } }).buscar, semCopiar)).toBe("ok");
    expect((await arquivosDe(id)).find((a) => a.urlOrigem === CONFIRMACAO)).toMatchObject({ tipo: "confirmacao" });
  });

  it("3ª passada: URL gravada como voucher que volta como confirmação DEPOIS do teto da leitura fica restrita", async () => {
    const id = await vinculoOk();
    const outros = Array.from({ length: 40 }, (_, i) => ({ type: "CONTRACT", url: `https://voucher.exemplo.test/c/${i}.pdf` }));
    const leitura = { ...fixture, urlVoucher: undefined, attachments: [...outros, { type: "CONFIRMATION", url: VOUCHER }] };
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": leitura } }).buscar, semCopiar)).toBe("ok");
    // A linha do voucher saiu da lista (regra da 4ª revisão); a restrição ficou na memória da reserva. Quando a URL volta
    // como voucher, a linha nova já nasce restrita e o consultor não a abre.
    const voltaComoVoucher = { ...fixture, urlVoucher: VOUCHER, attachments: [{ type: "VOUCHER", url: VOUCHER }] };
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": voltaComoVoucher } }).buscar, semCopiar)).toBe("ok");
    const linha = (await arquivosDe(id)).find((a) => a.urlOrigem === VOUCHER)!;
    expect(linha.tipo).toBe("confirmacao");
    expect(await como(c.consultor, () => linkDoArquivoDaReserva(linha.id))).toEqual({ ok: false, erro: "Arquivo não encontrado" });
  });

  it("3ª passada: com 40 vouchers já copiados, o voucher atual ainda entra (sai o copiado mais antigo que não está mais na reserva)", async () => {
    const id = await vinculoOk();
    const url = (i: number) => `https://voucher.exemplo.test/rodizio/${i}.pdf`;
    const antigos = Array.from({ length: 39 }, (_, i) => ({ type: "VOUCHER", url: url(i) }));
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": { ...fixture, attachments: [{ type: "VOUCHER", url: VOUCHER }, ...antigos] } } }).buscar, semCopiar)).toBe("ok");
    // Todos "copiados" (o caminho gravado; o objeto não precisa existir para este teste).
    const linhas = await arquivosDe(id);
    for (const [i, a] of linhas.entries()) {
      if (a.tipo === "voucher") await db.update(reservasOperadoraArquivos).set({ caminho: `reserva_operadora/${id}/falso-${i}`, baixadoEm: new Date() }).where(eq(reservasOperadoraArquivos.id, a.id));
    }
    const NOVO = "https://voucher.exemplo.test/rodizio/novo.pdf";
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": { ...fixture, urlVoucher: NOVO, attachments: [] } } }).buscar, semCopiar)).toBe("ok");
    const depois = await arquivosDe(id);
    expect(depois.length).toBeLessThanOrEqual(40);
    expect(depois.some((a) => a.urlOrigem === NOVO)).toBe(true);
  });

  it("3ª passada: sem tempo para a próxima chamada, o vínculo não é marcado como falha de rede nem vai para o fim da fila", async () => {
    const primeiro = await vinculoOk();
    const segundo = await vinculoOk(c.consultor, normalizarReserva(comId(778380))!);
    const antes = [await vinculoDe(primeiro), await vinculoDe(segundo)];
    const s = servidorFalso({ reservas: { "778213": fixture, "778380": comId(778380) } });
    // Intervalo de 300 ms na fila e 200 ms de prazo: o login sai, o detalhe do primeiro não cabe no prazo.
    const r = await sincronizarReservas({ buscar: s.buscar, esperaMs: 300, prazoMs: 200 });
    expect(r.interrompida).toBe("prazo");
    expect(r.falhas).toBe(0);
    expect(s.consultadas).toHaveLength(0);
    for (const [i, id] of [primeiro, segundo].entries()) {
      const v = await vinculoDe(id);
      expect(v.erroConsulta).toBeNull();
      expect(v.consultadaEm).toEqual(antes[i].consultadaEm);
    }
  });

  it("3ª passada: leitura superada que discorda do status gravado (cancelada × confirmada) dispara uma releitura em vez de sumir", async () => {
    const id = await vinculoOk();
    let soltar!: () => void;
    const porta = new Promise<void>((r) => (soltar = r));
    let chegou!: () => void;
    const naOperadora = new Promise<void>((r) => (chegou = r));
    // Depois que a porta abre, a operadora responde CANCELED para todo mundo (o cancelamento é o estado real).
    let cancelada = false;
    const s = servidorFalso();
    let leituras = 0;
    const buscar = (async (entrada: string | URL | Request, init?: RequestInit) => {
      if (!/\/booking\/\d+$/.test(urlDe(entrada))) return s.buscar(entrada, init);
      leituras++;
      if (leituras === 1) {
        chegou();
        await porta;
      }
      return Response.json({ ...fixture, status: cancelada || leituras === 1 ? "CANCELED" : "CONFIRMED" });
    }) as typeof fetch;
    const lenta = sincronizarVinculo(id, buscar, semCopiar); // começou antes, responde depois, com CANCELED
    await naOperadora;
    expect(await sincronizarVinculo(id, buscar, semCopiar)).toBe("ok"); // começou depois, respondeu antes: CONFIRMED
    expect((await vinculoDe(id)).status).toBe("CONFIRMED");
    cancelada = true;
    soltar();
    expect(await lenta).toBe("ok");
    expect(leituras).toBe(3); // a superada não some: relê
    expect(await vinculoDe(id)).toMatchObject({ status: "CANCELED", erroConsulta: null });
  });

  it("3ª passada: associar pela tela desatualizada, depois que a linha passou a mostrar outro serviço, é recusado", async () => {
    const id = await vinculoOk();
    const [itemTransfer] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 3, tipo: "Transfer", servico: "Transfer" }).returning();
    const naTela = async () => (await como(c.consultor, () => reservasDaViagem(c.viagem.id))).reservas[0].servicos.find((x) => x.categoria === "transfer")!;
    const transfer = await naTela();
    const [base] = fixture.bookingTransfers;
    const trocado = { ...fixture, bookingTransfers: [{ ...base, transfer: { name: "Hotel para aeroporto" } }] };
    expect(await sincronizarVinculo(id, servidorFalso({ reservas: { "778213": trocado } }).buscar, semCopiar)).toBe("ok");
    // A tela ainda tem a marca da linha como era antes da consulta.
    expect(await como(c.consultor, () => associarServico(transfer.id, itemTransfer.id, transfer.marca))).toEqual({
      ok: false,
      erro: "Este serviço mudou na operadora. Atualize a página e confira de novo.",
    });
    expect((await servicosDe(id)).find((x) => x.id === transfer.id)!.itemId).toBeNull();
    const atualizada = await naTela();
    expect(await como(c.consultor, () => associarServico(transfer.id, itemTransfer.id, atualizada.marca))).toEqual({ ok: true });
  });

  it("P2: o envio ao Storage que estoura o prazo no último arquivo aparece como parada por prazo", async () => {
    const id = await vinculoOk();
    await db.delete(reservasOperadoraArquivos).where(and(eq(reservasOperadoraArquivos.reservaOperadoraId, id), eq(reservasOperadoraArquivos.urlOrigem, CONFIRMACAO)));
    const prazoAte = Date.now() + 150;
    const s = servidorFalso();
    // O download termina (este falso não obedece ao sinal de cancelamento), mas só depois do prazo: sobra o envio.
    const lento = (async (entrada: string | URL | Request, init?: RequestInit) => {
      if (urlDe(entrada) === VOUCHER) await new Promise((r) => setTimeout(r, Math.max(0, prazoAte - Date.now()) + 30));
      return s.buscar(entrada, init);
    }) as typeof fetch;
    const r = await copiarArquivosPendentes(id, clienteInfotera(configInfotera("newage")!, lento), { prazoAte });
    expect(r).toEqual({ parada: "prazo" });
    expect((await arquivosDe(id)).every((a) => a.caminho === null)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Terceira revisão de 18/12/2026 (commit 3d45179): um teste por achado, vistos falhando antes da correção.
// ---------------------------------------------------------------------------
describe("terceira revisão de 18/12/2026", () => {
  const arquivosDe = (id: string) => db.select().from(reservasOperadoraArquivos).where(eq(reservasOperadoraArquivos.reservaOperadoraId, id));
  const servicosDe = (id: string) => db.select().from(reservasOperadoraServicos).where(eq(reservasOperadoraServicos.reservaOperadoraId, id));
  const semCopiar = { semCopia: true };
  const sincronizar = (id: string, reserva: unknown) => sincronizarVinculo(id, servidorFalso({ reservas: { "778213": reserva } }).buscar, semCopiar);
  const doConsultor = async () => (await como(c.consultor, () => reservasDaViagem(c.viagem.id))).reservas[0];

  it("P1: URL vista como restrita fora das 40 linhas (e ainda sem linha no banco) não entra depois como voucher", async () => {
    const id = await vinculoOk();
    const U = "https://voucher.exemplo.test/778213/extrato.pdf";
    const quarenta = Array.from({ length: 40 }, (_, i) => ({ type: "VOUCHER", url: `https://voucher.exemplo.test/v/${i}.pdf` }));
    // U aparece só depois do teto, como recibo: não vira linha visível, mas a restrição precisa ficar guardada.
    expect(await sincronizar(id, { ...fixture, urlVoucher: undefined, attachments: [...quarenta, { type: "RECEIPT", url: U }] })).toBe("ok");
    // Na leitura seguinte a mesma URL vem como voucher, dentro da lista.
    expect(await sincronizar(id, { ...fixture, urlVoucher: U, attachments: [{ type: "VOUCHER", url: U }] })).toBe("ok");
    const linha = (await arquivosDe(id)).find((a) => a.urlOrigem === U)!;
    expect(linha.tipo).toBe("recibo");
    expect((await doConsultor()).arquivos.some((a) => a.id === linha.id)).toBe(false);
    expect(await como(c.consultor, () => linkDoArquivoDaReserva(linha.id))).toEqual({ ok: false, erro: "Arquivo não encontrado" });
  });

  it("P1: leitura com classificação incompleta esconde os vouchers de quem não vê documentos restritos, até uma leitura conclusiva", async () => {
    const id = await vinculoOk();
    const restritas = Array.from({ length: 2100 }, (_, i) => ({ type: "CONTRACT", url: `https://voucher.exemplo.test/c/${i}.pdf` }));
    expect(await sincronizar(id, { ...fixture, attachments: [{ type: "VOUCHER", url: VOUCHER }, ...restritas] })).toBe("ok");
    const voucher = (await arquivosDe(id)).find((a) => a.urlOrigem === VOUCHER)!;
    expect((await doConsultor()).arquivos).toEqual([]);
    expect(await como(c.consultor, () => linkDoArquivoDaReserva(voucher.id))).toEqual({ ok: false, erro: "Arquivo não encontrado" });
    expect((await como(c.diretor, () => reservasDaViagem(c.viagem.id))).reservas[0].arquivos.some((a) => a.id === voucher.id)).toBe(true);
    // Uma leitura pequena depois NÃO reabre os vouchers: ela é conclusiva sobre os próprios arquivos, não sobre os
    // restritos que a leitura incompleta deixou de guardar (um deles pode voltar agora como voucher). 4ª passada.
    const esquecida = "https://voucher.exemplo.test/c/2099.pdf";
    expect(await sincronizar(id, { ...fixture, urlVoucher: esquecida, attachments: [{ type: "VOUCHER", url: VOUCHER }] })).toBe("ok");
    expect((await doConsultor()).arquivos).toEqual([]);
    const linhaEsquecida = (await arquivosDe(id)).find((a) => a.urlOrigem === esquecida)!;
    expect(await como(c.consultor, () => linkDoArquivoDaReserva(linhaEsquecida.id))).toEqual({ ok: false, erro: "Arquivo não encontrado" });
    expect(await como(c.consultor, () => linkDoArquivoDaReserva(voucher.id))).toEqual({ ok: false, erro: "Arquivo não encontrado" });
  });

  it("4ª passada: a marca da linha cobre valores e o item: tela antiga não associa depois de o valor mudar nem depois de outra pessoa trocar o item", async () => {
    const id = await vinculoOk();
    const [item] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 3, tipo: "Transfer", servico: "Transfer" }).returning();
    const MUDOU = { ok: false, erro: "Este serviço mudou na operadora. Atualize a página e confira de novo." };
    const linha = async (u: UsuarioAtual) => (await como(u, () => reservasDaViagem(c.viagem.id))).reservas[0].servicos.find((x) => x.categoria === "transfer")!;
    const antiga = await linha(c.diretor);
    // Só o valor do transfer muda na operadora (descrição, data, localizador e status iguais).
    const [base] = fixture.bookingTransfers;
    expect(await sincronizar(id, { ...fixture, bookingTransfers: [{ ...base, fares: [{ priceSale: { currency: "EUR", amount: 999 } }] }] })).toBe("ok");
    expect(await como(c.diretor, () => associarServico(antiga.id, item.id, antiga.marca))).toEqual(MUDOU);
    // Duas pessoas com a mesma tela: a primeira associa; a segunda, com a marca de antes, é recusada.
    const deAgora = await linha(c.consultor);
    expect(await como(c.operacional, () => associarServico(deAgora.id, item.id, deAgora.marca))).toEqual({ ok: true });
    expect(await como(c.consultor, () => associarServico(deAgora.id, null, deAgora.marca))).toEqual(MUDOU);
    // Sem a marca, a ação recusa (a conferência não é opcional).
    expect(await como(c.consultor, () => associarServico(deAgora.id, null))).toEqual(MUDOU);
    // A marca não carrega valor nenhum em claro para quem não vê valores.
    expect(comoJson(await linha(c.consultor))).not.toMatch(/999|99900|EUR/);
  });

  it("4ª passada (regra da 4ª revisão): documento restrito que sai da lista é apagado com a cópia; a memória da reserva tem teto e, estourado, os vouchers ficam restritos", async () => {
    const id = await vinculoOk();
    const url = (p: string, i: number) => `https://voucher.exemplo.test/${p}/${i}.pdf`;
    const quarenta = Array.from({ length: 40 }, (_, i) => ({ type: "CONFIRMATION", url: url("conf", i) }));
    expect(await sincronizar(id, { ...fixture, urlVoucher: undefined, attachments: quarenta })).toBe("ok");
    // Todas "copiadas" (o caminho gravado; o objeto não precisa existir para este teste).
    await db
      .update(reservasOperadoraArquivos)
      .set({ caminho: sql`'reserva_operadora/falso/' || id::text`, baixadoEm: new Date() })
      .where(eq(reservasOperadoraArquivos.reservaOperadoraId, id));
    const NOVO = "https://voucher.exemplo.test/778213/voucher-de-hoje.pdf";
    expect(await sincronizar(id, { ...fixture, urlVoucher: NOVO, attachments: [] })).toBe("ok");
    const linhas = await arquivosDe(id);
    expect(linhas.length).toBeLessThanOrEqual(40);
    expect(linhas.some((a) => a.urlOrigem === NOVO)).toBe(true);
    expect((await doConsultor()).arquivos.map((a) => a.tipo)).toEqual(["voucher"]);

    // A memória da reserva guarda no máximo 5.000 URLs restritas: 3 leituras com 2.000 cada passam disso, e o que não
    // cabe deixa os vouchers restritos (para sempre).
    const muitas = (p: string, n: number) => Array.from({ length: n }, (_, i) => ({ type: "CONTRACT", url: url(p, i) }));
    for (const p of ["a", "b"]) {
      expect(await sincronizar(id, { ...fixture, urlVoucher: NOVO, attachments: muitas(p, 2039) })).toBe("ok");
      expect((await doConsultor()).arquivos.map((a) => a.tipo)).toEqual(["voucher"]);
    }
    expect(await sincronizar(id, { ...fixture, urlVoucher: NOVO, attachments: muitas("c", 2039) })).toBe("ok");
    expect((await doConsultor()).arquivos).toEqual([]);
    expect(await sincronizar(id, { ...fixture, urlVoucher: NOVO, attachments: [] })).toBe("ok");
    expect((await doConsultor()).arquivos).toEqual([]);
  });

  it("4ª passada: desvincular e vincular de novo não apaga a memória de que uma URL é restrita", async () => {
    const id = await vinculoOk();
    expect(await sincronizar(id, { ...fixture, attachments: [{ type: "CONFIRMATION", url: VOUCHER }] })).toBe("ok");
    expect((await doConsultor()).arquivos).toEqual([]);
    expect(await como(c.consultor, () => desvincularReserva(id))).toEqual({ ok: true });
    // A operadora agora manda a mesma URL só como voucher (a fixture original); o consultor vincula de novo.
    const novo = await vinculoOk();
    expect(novo).not.toBe(id);
    expect((await arquivosDe(novo)).find((a) => a.urlOrigem === VOUCHER)!.tipo).toBe("confirmacao");
    expect((await doConsultor()).arquivos).toEqual([]);
  });

  it("4ª passada: quando o banco recusa os serviços, a reclassificação dos arquivos da leitura entra assim mesmo", async () => {
    const id = await vinculoOk();
    await db.execute(sql`alter table reservas_operadora_servicos add constraint teste_estoura check (descricao <> 'ESTOURA') not valid`);
    try {
      const estoura = { ...fixture, attachments: [{ type: "CONFIRMATION", url: VOUCHER }], bookingTours: [{ ...fixture.bookingTours[0], tour: { name: "ESTOURA" } }] };
      expect(await sincronizar(id, estoura)).toBe("servidor");
    } finally {
      await db.execute(sql`alter table reservas_operadora_servicos drop constraint teste_estoura`);
    }
    expect((await arquivosDe(id)).find((a) => a.urlOrigem === VOUCHER)!.tipo).toBe("confirmacao");
    expect((await doConsultor()).arquivos).toEqual([]);
  });

  it("P2: vínculo com 40 documentos restritos ainda recebe o voucher atual, e a restrição dos que saíram da lista continua valendo", async () => {
    const id = await vinculoOk();
    const url = (i: number) => `https://voucher.exemplo.test/conf/${i}.pdf`;
    const quarenta = Array.from({ length: 40 }, (_, i) => ({ type: "CONFIRMATION", url: url(i) }));
    expect(await sincronizar(id, { ...fixture, urlVoucher: undefined, attachments: quarenta })).toBe("ok");
    expect((await doConsultor()).arquivos).toEqual([]);
    const NOVO = "https://voucher.exemplo.test/778213/voucher-de-hoje.pdf";
    expect(await sincronizar(id, { ...fixture, urlVoucher: NOVO, attachments: [] })).toBe("ok");
    expect((await doConsultor()).arquivos.map((a) => a.tipo)).toEqual(["voucher"]);
    // A confirmação que saiu da lista para dar lugar volta classificada como voucher: continua restrita.
    expect(await sincronizar(id, { ...fixture, urlVoucher: NOVO, attachments: [{ type: "VOUCHER", url: url(0) }] })).toBe("ok");
    const linha = (await arquivosDe(id)).find((a) => a.urlOrigem === url(0))!;
    expect(linha.tipo).toBe("confirmacao");
    expect((await doConsultor()).arquivos.map((a) => a.tipo)).toEqual(["voucher"]);
    // Quem vê a camada estratégica não vê mais de 40 arquivos por reserva.
    expect((await como(c.diretor, () => reservasDaViagem(c.viagem.id))).reservas[0].arquivos.length).toBeLessThanOrEqual(40);
  });

  it("P2: tela carregada antes da consulta não associa item a um serviço que virou REMOVIDO nem a um que mudou", async () => {
    const id = await vinculoOk();
    const [itemPasseio] = await db.insert(itensViagem).values({ viagemId: c.viagem.id, ordem: 3, tipo: "Passeio", servico: "Passeio" }).returning();
    const naTela = (await como(c.consultor, () => reservasDaViagem(c.viagem.id))).reservas[0].servicos;
    const passeio = naTela.find((x) => x.categoria === "passeio")!;
    const transfer = naTela.find((x) => x.categoria === "transfer")!;
    // A consulta tira o passeio da reserva e muda a data do transfer (mesma descrição).
    const [base] = fixture.bookingTransfers;
    expect(await sincronizar(id, { ...fixture, bookingTours: [], bookingTransfers: [{ ...base, dateSelected: "2027-06-11T09:30:00" }] })).toBe("ok");
    expect((await servicosDe(id)).find((x) => x.id === passeio.id)!.status).toBe("REMOVIDO");
    const MUDOU = { ok: false, erro: "Este serviço mudou na operadora. Atualize a página e confira de novo." };
    expect(await como(c.consultor, () => associarServico(passeio.id, itemPasseio.id, passeio.marca))).toEqual(MUDOU);
    expect(await como(c.consultor, () => associarServico(transfer.id, itemPasseio.id, transfer.marca))).toEqual(MUDOU);
    expect((await servicosDe(id)).find((x) => x.id === passeio.id)!.itemId).toBeNull();
    // Com a tela atualizada: associar a um removido continua recusado; tirar o item pode; o serviço vivo aceita.
    const atual = (await como(c.consultor, () => reservasDaViagem(c.viagem.id))).reservas[0].servicos;
    const marca = (sid: string) => atual.find((x) => x.id === sid)!.marca;
    expect(await como(c.consultor, () => associarServico(passeio.id, itemPasseio.id, marca(passeio.id)))).toEqual({
      ok: false,
      erro: "Este serviço saiu da reserva na operadora: não dá para associar um item a ele.",
    });
    expect(await como(c.consultor, () => associarServico(passeio.id, null, marca(passeio.id)))).toEqual({ ok: true });
    expect(await como(c.consultor, () => associarServico(transfer.id, itemPasseio.id, marca(transfer.id)))).toEqual({ ok: true });
  });

  it("P2: reserva com mais serviços do que a confirmação aceita é recusada já na prévia, com o limite dito", async () => {
    const passeios = (n: number) => Array.from({ length: n }, (_, i) => ({ dateSelected: "2027-06-12", status: "CONFIRMED", tour: { name: `Passeio ${i}` } }));
    const com = (n: number) => ({ ...fixture, bookingHotels: [], bookingTransfers: [], bookingPackages: [], bookingTours: passeios(n) });
    usarServidor(servidorFalso({ reservas: { "778213": com(301) } }));
    expect(await como(c.consultor, () => previaDoVinculo(c.viagem.id, "newage", "778213"))).toEqual({
      ok: false,
      erro: "Esta reserva tem 301 serviços. O sistema vincula reservas de até 300 serviços.",
    });
    // No limite, a prévia abre e a confirmação aceita tudo o que a prévia mostrou.
    usarServidor(servidorFalso({ reservas: { "778213": com(300) } }));
    const previa = await como(c.consultor, () => previaDoVinculo(c.viagem.id, "newage", "778213"));
    if (!previa.ok) throw new Error(previa.erro);
    expect(previa.servicos).toHaveLength(300);
    const r = await como(c.consultor, () =>
      vincularReserva({
        viagemId: c.viagem.id,
        operadora: "newage",
        reservaId: "778213",
        associacoes: Object.fromEntries(previa.servicos.map((x) => [x.chave, null])),
        marcas: Object.fromEntries(previa.servicos.map((x) => [x.chave, x.marca])),
      }),
    );
    expect(r).toMatchObject({ ok: true });
  });
});

// ---------------------------------------------------------------------------
// Quarta revisão de 18/12/2026 (commit 14f9215): um teste por achado, vistos falhando antes da correção.
// ---------------------------------------------------------------------------
describe("quarta revisão de 18/12/2026", () => {
  const urlDe = (entrada: string | URL | Request) => (typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.toString() : entrada.url);
  const arquivosDe = (id: string) => db.select().from(reservasOperadoraArquivos).where(eq(reservasOperadoraArquivos.reservaOperadoraId, id));
  const semCopiar = { semCopia: true };
  const sincronizar = (id: string, reserva: unknown) => sincronizarVinculo(id, servidorFalso({ reservas: { "778213": reserva } }).buscar, semCopiar);
  const doConsultor = async () => (await como(c.consultor, () => reservasDaViagem(c.viagem.id))).reservas[0];
  const NAO_ENCONTRADO = { ok: false, erro: "Arquivo não encontrado" };
  /** A URL, que alguma leitura classificou como restrita, chega agora como voucher: o consultor não a vê nem abre. */
  async function continuaRestrita(id: string, url: string) {
    expect(await sincronizar(id, { ...fixture, urlVoucher: undefined, attachments: [{ type: "VOUCHER", url }] })).toBe("ok");
    const linha = (await arquivosDe(id)).find((a) => a.urlOrigem === url)!;
    expect(linha).toBeDefined();
    expect((await doConsultor()).arquivos.some((a) => a.id === linha.id)).toBe(false);
    expect(await como(c.consultor, () => linkDoArquivoDaReserva(linha.id))).toEqual(NAO_ENCONTRADO);
  }

  it("P1: revincular uma reserva com mais de 2.000 documentos restritos no histórico não libera nenhum deles", async () => {
    const id = await vinculoOk();
    const contrato = (p: string, i: number) => ({ type: "CONTRACT", url: `https://voucher.exemplo.test/${p}/${i}.pdf` });
    const A = Array.from({ length: 40 }, (_, i) => contrato("a", i));
    // Leitura 1: 40 contratos na lista. Leitura 2 (mais nova): os mesmos 40 e mais 1.999 além do teto.
    expect(await sincronizar(id, { ...fixture, urlVoucher: undefined, attachments: A })).toBe("ok");
    expect(await sincronizar(id, { ...fixture, urlVoucher: undefined, attachments: [...A, ...Array.from({ length: 1999 }, (_, i) => contrato("c", i))] })).toBe("ok");
    expect(await como(c.consultor, () => desvincularReserva(id))).toEqual({ ok: true });
    const novo = await vinculoOk();
    // Os 40 primeiros voltam como voucher no vínculo novo.
    expect(await sincronizar(novo, { ...fixture, urlVoucher: undefined, attachments: A.map((a) => ({ ...a, type: "VOUCHER" })) })).toBe("ok");
    expect((await doConsultor()).arquivos).toEqual([]);
  });

  it("P1: documento restrito visto pela primeira vez numa leitura cujos serviços o banco recusa não entra depois como voucher", async () => {
    const id = await vinculoOk();
    const N = "https://voucher.exemplo.test/778213/confirmacao-nova.pdf";
    await db.execute(sql`alter table reservas_operadora_servicos add constraint teste_estoura check (descricao <> 'ESTOURA') not valid`);
    try {
      const estoura = { ...fixture, attachments: [...fixture.attachments, { type: "CONFIRMATION", url: N }], bookingTours: [{ ...fixture.bookingTours[0], tour: { name: "ESTOURA" } }] };
      expect(await sincronizar(id, estoura)).toBe("servidor");
    } finally {
      await db.execute(sql`alter table reservas_operadora_servicos drop constraint teste_estoura`);
    }
    await continuaRestrita(id, N);
  });

  it("P1: documento restrito visto pela primeira vez numa leitura vazia (sem serviços) não entra depois como voucher", async () => {
    const id = await vinculoOk();
    const N = "https://voucher.exemplo.test/778213/recibo-novo.pdf";
    const vazia = { ...fixture, bookingHotels: [], bookingTransfers: [], bookingTours: [], bookingPackages: [], attachments: [{ type: "RECEIPT", url: N }] };
    expect(await sincronizar(id, vazia)).toBe("servidor");
    await continuaRestrita(id, N);
  });

  it("P1: a restrição trazida por uma leitura superada (fora de ordem) não se perde", async () => {
    const id = await vinculoOk();
    const N = "https://voucher.exemplo.test/778213/contrato-atrasado.pdf";
    let soltar!: () => void;
    const porta = new Promise<void>((r) => (soltar = r));
    let chegou!: () => void;
    const naOperadora = new Promise<void>((r) => (chegou = r));
    const s = servidorFalso();
    const antiga = (async (entrada: string | URL | Request, init?: RequestInit) => {
      if (!/\/booking\/\d+$/.test(urlDe(entrada))) return s.buscar(entrada, init);
      chegou();
      await porta;
      return Response.json({ ...fixture, attachments: [...fixture.attachments, { type: "CONTRACT", url: N }] });
    }) as typeof fetch;
    const pendente = sincronizarVinculo(id, antiga, semCopiar);
    await naOperadora;
    expect(await sincronizar(id, fixture)).toBe("ok"); // começou depois, respondeu antes: a antiga fica superada
    soltar();
    expect(await pendente).toBe("ok");
    await continuaRestrita(id, N);
  });

  it("revisão de 960ea6b: erro passageiro ao guardar a memória numa leitura de TELA não esconde os vouchers da reserva para sempre", async () => {
    await db.execute(sql`alter table reservas_operadora_restricoes add constraint teste_falha check (false) not valid`);
    try {
      usarServidor(servidorFalso());
      const previa = await como(c.consultor, () => previaDoVinculo(c.viagem.id, "newage", "778213"));
      expect(previa.ok).toBe(true);
    } finally {
      await db.execute(sql`alter table reservas_operadora_restricoes drop constraint teste_falha`);
    }
    await vinculoOk();
    expect((await doConsultor()).arquivos.map((a) => a.tipo)).toEqual(["voucher"]);
  });

  it("P2: cópia que termina depois de o documento sair da lista não fica guardada nem deixa objeto solto no Storage", async () => {
    const id = await vinculoOk();
    const conf = (i: number) => `https://voucher.exemplo.test/conf/${i}.pdf`;
    expect(await sincronizar(id, { ...fixture, urlVoucher: undefined, attachments: Array.from({ length: 40 }, (_, i) => ({ type: "CONFIRMATION", url: conf(i) })) })).toBe("ok");
    let soltar!: () => void;
    const porta = new Promise<void>((r) => (soltar = r));
    let chegou!: () => void;
    const noDownload = new Promise<void>((r) => (chegou = r));
    const s = servidorFalso({ arquivos: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [conf(i), PDF])) });
    const lento = (async (entrada: string | URL | Request, init?: RequestInit) => {
      if (urlDe(entrada) === conf(0)) {
        chegou();
        await porta;
      }
      return s.buscar(entrada, init);
    }) as typeof fetch;
    const copia = copiarArquivosPendentes(id, clienteInfotera(configInfotera("newage")!, lento));
    await noDownload;
    // Enquanto o download está preso, 40 vouchers novos tiram as 40 confirmações da lista.
    const vouchers = Array.from({ length: 40 }, (_, i) => ({ type: "VOUCHER", url: `https://voucher.exemplo.test/v/${i}.pdf` }));
    expect(await sincronizar(id, { ...fixture, urlVoucher: undefined, attachments: vouchers })).toBe("ok");
    soltar();
    await copia;
    await new Promise((r) => setTimeout(r, 500)); // remoções compensatórias depois do commit
    const pasta = `reserva_operadora/${id}`;
    const objetos = ((await admin().storage.from(BUCKET_ANEXOS).list(pasta)).data ?? []).map((o) => `${pasta}/${o.name}`);
    const linhas = await arquivosDe(id);
    const comCopia = linhas.filter((a) => a.caminho !== null);
    const naLista = new Set((await como(c.diretor, () => reservasDaViagem(c.viagem.id))).reservas[0].arquivos.map((a) => a.id));
    try {
      // Toda cópia guardada é de um arquivo que aparece na reserva, e todo objeto no Storage é de uma linha.
      expect(comCopia.filter((a) => !naLista.has(a.id)).map((a) => a.urlOrigem)).toEqual([]);
      expect(objetos.filter((o) => !comCopia.some((a) => a.caminho === o))).toEqual([]);
    } finally {
      if (objetos.length > 0) await admin().storage.from(BUCKET_ANEXOS).remove(objetos);
    }
  });
});

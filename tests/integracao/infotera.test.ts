import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { createClient } from "@supabase/supabase-js";
import fixture from "../domain/fixtures/infotera-reserva.json";
import { hojeEmCuiaba } from "@/domain/clientes";
import { normalizarReserva, type ReservaNormalizada } from "@/domain/infotera";
import { somarDias } from "@/domain/venda";
import { usuarioAtivoPorId, type UsuarioAtual } from "@/server/auth";
import { db } from "@/server/db/client";
import {
  auditoria,
  clientes,
  itensViagem,
  reservasOperadora,
  reservasOperadoraArquivos,
  reservasOperadoraServicos,
  viagens,
} from "@/server/db/schema";
import { copiarArquivosPendentes } from "@/server/infotera/arquivos";
import { sincronizarReservas, sincronizarVinculo } from "@/server/infotera/sincronizar";
import { associarNa, desvincularNa, gravarReserva, vincularNa } from "@/server/infotera/vinculos";
import { configInfotera } from "@/server/integracoes/config";
import { clienteInfotera, esquecerTokensInfotera } from "@/server/integracoes/infotera";
import { BUCKET_ANEXOS } from "@/server/storage";
import { criarUsuarioTeste, limparBanco } from "../helpers/db";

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

function ligarIntegracao() {
  vi.stubEnv("INFOTERA_NEWAGE_URL", BASE);
  vi.stubEnv("INFOTERA_NEWAGE_USUARIO", "usuario-teste");
  vi.stubEnv("INFOTERA_NEWAGE_SENHA", "senha-teste");
  vi.stubEnv("INFOTERA_NEWAGE_CLIENT", "NAG");
  vi.stubEnv("INFOTERA_NEWAGE_AGENCIA", "1234");
  vi.stubEnv("INFOTERA_NEWAGE_FORNECEDOR_ID", "4b9f0a3c-1d2e-4f5a-8b6c-7d8e9f0a1b2c");
}

type Fixture = typeof fixture;

/** Servidor falso: login, detalhe por id (de `reservas`) e arquivos (de `arquivos`). Guarda os ids consultados. */
function servidorFalso(o: { reservas?: Record<string, unknown>; arquivos?: Record<string, Uint8Array>; detalheStatus?: number } = {}) {
  const consultadas: string[] = [];
  const reservas = o.reservas ?? { "778213": fixture };
  const arquivos = o.arquivos ?? { [VOUCHER]: PDF, [CONFIRMACAO]: PDF };
  const buscar = (async (entrada: string | URL | Request) => {
    const url = typeof entrada === "string" ? entrada : entrada instanceof URL ? entrada.toString() : entrada.url;
    if (url === `${BASE}/infotravel/api/v1/authenticate`) {
      return Response.json({ accessToken: "token-falso", type: "Bearer", expire_seconds: 86400 });
    }
    const m = url.match(/\/infotravel\/api\/v1\/booking\/(\d+)$/);
    if (m) {
      consultadas.push(m[1]);
      if (o.detalheStatus) return new Response("erro", { status: o.detalheStatus });
      const r = reservas[m[1]];
      return r ? Response.json(r) : new Response("não", { status: 404 });
    }
    const a = arquivos[url];
    if (a) return new Response(a as Uint8Array<ArrayBuffer>, { status: 200, headers: { "content-type": "application/pdf" } });
    return new Response("não", { status: 404 });
  }) as typeof fetch;
  return { buscar, consultadas };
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
  const [diretor, operacional, consultor, outroConsultor, financeiro] = [
    await usuario("diretor"),
    await usuario("operacional"),
    await usuario("consultor"),
    await usuario("consultor"),
    await usuario("fin_estrategico"),
  ];
  const viagem = await criarViagem(consultor.id);
  const reserva = normalizarReserva(fixture)!;
  const chaveHotel = reserva.servicos.find((s) => s.categoria === "hotel")!.chave;
  return { diretor, operacional, consultor, outroConsultor, financeiro, viagem, reserva, chaveHotel };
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
  c = await preparar();
});

afterEach(async () => {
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

  it("erro de banco ao gravar a consulta grava só erro_consulta e consultada_em e devolve servidor", async () => {
    const id = await vinculoOk();
    const [antes] = await db.select().from(reservasOperadora).where(eq(reservasOperadora.id, id));
    // Valor fora do bigint do Postgres: o update do vínculo falha dentro de gravarReserva.
    const estoura = { ...fixture, status: "CANCELED", bookingAmount: { currency: "EUR", amount: "99999999999999999999" } };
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

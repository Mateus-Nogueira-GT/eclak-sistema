import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { db } from "@/server/db/client";
import { auditoria, clientes, pessoas, viagemPassageiros, viagens } from "@/server/db/schema";
import { criarOrcamento, criarViagemComClienteNovo, type ViagemClienteNovoEntrada } from "@/server/actions/viagens";
import { salvarCliente, excluirCliente } from "@/server/actions/clientes";
import { criarViagemComClienteNovoNa } from "@/server/viagens/criar";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";

const base: ViagemClienteNovoEntrada = {
  cliente: { nome: "Helena Prado", telefone: "(66) 9 8123-4567", acompanhantes: [{ nome: "Rui Prado" }, { nome: "Ana Prado" }] },
  destino: "Lisboa",
  inicio: "2027-05-01",
  fim: "2027-05-10",
};
const MSG = "Já existe cliente com este telefone";

beforeEach(limparBanco);

async function criar(uid: string, dados: ViagemClienteNovoEntrada = base) {
  return comSessao(uid, () => criarViagemComClienteNovo(dados));
}

describe("criarViagemComClienteNovo", () => {
  it("cria cliente em pré-cadastro, pessoas, viagem ECL-0001-01 e duas auditorias", async () => {
    const u = await criarUsuarioTeste("consultor", { filial: "RS" });
    const r = await criar(u.id);
    if (!r.ok) throw new Error(r.erro);
    expect(r.codigo).toBe("ECL-0001-01");
    expect(r.codigoCliente).toBe("ECL-0001");
    const [c] = await db.select().from(clientes).where(eq(clientes.id, r.clienteId));
    expect(c).toMatchObject({
      preCadastro: true,
      tipo: "individual",
      grupo: "Helena Prado",
      // Filial única (revisão 11/12/2026): o consultor de RS também grava Rondonópolis.
      filial: "Rondonópolis",
      telefone: "66981234567",
      proximaViagem: 2,
    });
    const ps = await db.select().from(pessoas).where(eq(pessoas.clienteId, r.clienteId)).orderBy(pessoas.ordem);
    expect(ps.map((p) => [p.nome, p.titular, p.ordem, p.parentesco])).toEqual([
      ["Helena Prado", true, 0, null],
      ["Rui Prado", false, 1, null],
      ["Ana Prado", false, 2, null],
    ]);
    const [v] = await db.select().from(viagens).where(eq(viagens.id, r.viagemId));
    expect(v.status).toBe("em_edicao");
    const vp = await db.select().from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, r.viagemId));
    expect(vp.map((x) => x.pessoaId).sort()).toEqual(ps.map((p) => p.id).sort());
    const aud = await db.select().from(auditoria);
    expect(aud.map((a) => `${a.tabela}/${a.acao}`).sort()).toEqual(["clientes/criar", "viagens/criar"]);
    // segunda viagem do mesmo cliente
    const o = await comSessao(u.id, () =>
      criarOrcamento({ clienteId: r.clienteId, destino: "Porto", inicio: "2027-08-01", fim: "2027-08-09", passageiros: [ps[0].id] }),
    );
    if (!o.ok) throw new Error(o.erro);
    expect(o.codigo).toBe("ECL-0001-02");
  });

  it("a filial informada vale", async () => {
    const u = await criarUsuarioTeste("consultor", { filial: "RS" });
    const r = await criar(u.id, { ...base, cliente: { ...base.cliente, filial: "Rondonópolis" } });
    if (!r.ok) throw new Error(r.erro);
    const [c] = await db.select().from(clientes).where(eq(clientes.id, r.clienteId));
    expect(c.filial).toBe("Rondonópolis");
  });

  it.each(["consultor", "operacional", "diretor", "fin_operacional", "fin_estrategico"] as const)("perfil %s cria", async (perfil) => {
    const u = await criarUsuarioTeste(perfil);
    const r = await criar(u.id);
    expect(r.ok).toBe(true);
  });

  it("validação devolve campos por caminho", async () => {
    const u = await criarUsuarioTeste("consultor");
    const r = await criar(u.id, {
      ...base,
      cliente: { nome: "", telefone: "1", acompanhantes: [{ nome: " " }] },
      fim: "2027-04-01",
    });
    if (r.ok || !("campos" in r)) throw new Error("devia falhar com campos");
    expect(r.campos).toMatchObject({ "cliente.nome": expect.any(String), "cliente.telefone": expect.any(String) });
    expect(r.campos).toHaveProperty("cliente.acompanhantes.0.nome");
    expect(await db.select().from(clientes)).toHaveLength(0);
  });

  describe("telefone repetido", () => {
    async function existente(uid: string) {
      const c = await comSessao(uid, () =>
        salvarCliente({
          tipo: "familia",
          filial: "RS",
          telefone: "(66) 9 9123-4567",
          titular: { nome: "Marcos Souza" },
          acompanhantes: [],
        }),
      );
      if (!c.ok) throw new Error(c.erro);
      return c;
    }
    const pedido = (telefone: string, extra: Partial<ViagemClienteNovoEntrada> = {}): ViagemClienteNovoEntrada => ({
      ...base,
      cliente: { nome: "Outro", telefone },
      ...extra,
    });

    it("recusa com o cliente em uso, sem gravar nada; mesmoAssim cria", async () => {
      const u = await criarUsuarioTeste("consultor");
      const c = await existente(u.id);
      const r = await criar(u.id, pedido("6691234567"));
      expect(r).toEqual({
        ok: false,
        erro: MSG,
        telefoneEmUso: [{ id: c.id, codigo: "ECL-0001", grupo: "Família Souza", titular: "Marcos Souza", preCadastro: false }],
      });
      expect(await db.select().from(clientes)).toHaveLength(1);
      expect(await db.select().from(pessoas)).toHaveLength(1);
      expect(await db.select().from(viagens)).toHaveLength(0);
      const ok = await criar(u.id, pedido("6691234567", { mesmoAssim: true }));
      expect(ok.ok).toBe(true);
      expect(await db.select().from(clientes)).toHaveLength(2);
    });

    it("cliente excluído e DDD diferente não contam", async () => {
      const d = await criarUsuarioTeste("diretor");
      const c = await existente(d.id);
      expect((await criar(d.id, pedido("(11) 9 9123-4567"))).ok).toBe(true);
      expect((await comSessao(d.id, () => excluirCliente(c.id))).ok).toBe(true);
      expect((await criar(d.id, pedido("66991234567"))).ok).toBe(true);
    });

    it("dois envios iguais seguidos sem mesmoAssim: o segundo é recusado", async () => {
      const u = await criarUsuarioTeste("consultor");
      const a = await criar(u.id);
      expect(a.ok).toBe(true);
      const b = await criar(u.id);
      expect(b.ok).toBe(false);
      expect(b).toMatchObject({ erro: MSG });
      expect(await db.select().from(clientes)).toHaveLength(1);
    });

    it("dois envios simultâneos: só um cria", async () => {
      const u = await criarUsuarioTeste("consultor");
      const [a, b] = await Promise.all([criar(u.id), criar(u.id)]);
      expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
      expect(await db.select().from(clientes)).toHaveLength(1);
    });
  });

  it("atomicidade: falha da viagem desfaz cliente e pessoas", async () => {
    const u = await criarUsuarioTeste("consultor", { filial: "RS" });
    const audAntes = (await db.select().from(auditoria)).length;
    await expect(
      db.transaction((tx) =>
        criarViagemComClienteNovoNa(tx, { id: u.id, filial: "RS" }, {
          cliente: { nome: "Helena Prado", telefone: "66981234567", acompanhantes: [{ nome: "Rui" }] },
          destino: "Lisboa",
          inicio: "2027-05-10",
          fim: "2027-05-01",
          observacoes: null,
        }),
      ),
    ).rejects.toThrow();
    expect(await db.select().from(clientes)).toHaveLength(0);
    expect(await db.select().from(pessoas)).toHaveLength(0);
    expect(await db.select().from(viagens)).toHaveLength(0);
    expect(await db.select().from(auditoria)).toHaveLength(audAntes);
  });
});

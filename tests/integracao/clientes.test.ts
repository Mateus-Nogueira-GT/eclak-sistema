import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { db } from "@/server/db/client";
import { auditoria, clientes, parcelasReceber, pessoas, viagemPassageiros, viagens } from "@/server/db/schema";
import { criarOrcamento, criarViagemComClienteNovo } from "@/server/actions/viagens";
import { hojeEmCuiaba } from "@/domain/clientes";
import { excluirCliente, salvarCliente, type ClienteEntrada } from "@/server/actions/clientes";
import { listarClientes, obterCliente } from "@/server/queries/clientes";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { cpfDeTeste, souza, vendida } from "../helpers/venda";

const ribeiro: ClienteEntrada = {
  tipo: "familia",
  filial: "Rondonópolis",
  telefone: "(66) 9 9123-4567",
  titular: { nome: "Carlos Ribeiro", cpf: "529.982.247-25" },
  acompanhantes: [{ nome: "Lúcia Ribeiro", parentesco: "Esposa" }, { nome: "Pedro Ribeiro", parentesco: "Filho" }],
};

async function criar(uid: string, dados: ClienteEntrada = ribeiro) {
  const r = await comSessao(uid, () => salvarCliente(dados));
  if (!r.ok) throw new Error(r.erro);
  return r;
}

describe("clientes", () => {
  beforeEach(limparBanco);

  it("consultor cria família: código, grupo, telefone em dígitos, 3 pessoas, auditoria 'criar'", async () => {
    const c = await criarUsuarioTeste("consultor");
    const r = await criar(c.id);
    expect(r.codigo).toBe("ECL-0001");
    const [cli] = await db.select().from(clientes).where(eq(clientes.id, r.id));
    expect(cli.grupo).toBe("Família Ribeiro");
    expect(cli.telefone).toBe("66991234567");
    const ps = await db.select().from(pessoas).where(eq(pessoas.clienteId, r.id)).orderBy(pessoas.ordem);
    expect(ps.map((p) => [p.nome, p.titular, p.ordem, p.cpf])).toEqual([
      ["Carlos Ribeiro", true, 0, "52998224725"],
      ["Lúcia Ribeiro", false, 1, null],
      ["Pedro Ribeiro", false, 2, null],
    ]);
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, r.id));
    expect(aud.map((a) => [a.acao, a.tabela, a.usuarioId])).toEqual([["criar", "clientes", c.id]]);
    const r2 = await criar(c.id, { ...ribeiro, titular: { nome: "Ana Souza" }, acompanhantes: [] });
    expect(r2.codigo).toBe("ECL-0002");
  });

  it("CPF: duplicado em outro cliente, dentro do mesmo, excluído liberado, inválido", async () => {
    const d = await criarUsuarioTeste("diretor");
    const a = await criar(d.id);
    const s = (x: Partial<ClienteEntrada>) =>
      comSessao(d.id, () => salvarCliente({ ...ribeiro, titular: { nome: "Outro Nome" }, acompanhantes: [], ...x }));
    expect(await s({ acompanhantes: [{ nome: "Fulano", cpf: "52998224725" }] })).toEqual({
      ok: false,
      erro: "CPF já cadastrado em Família Ribeiro (Fulano)",
      campos: { acompanhantes: "CPF já cadastrado em Família Ribeiro (Fulano)", "acompanhantes.0.cpf": "CPF já cadastrado em Família Ribeiro" },
    });
    expect(await s({ titular: { nome: "Outro", cpf: "52998224725" } })).toMatchObject({
      ok: false,
      erro: "CPF já cadastrado em Família Ribeiro",
      campos: { "titular.cpf": "CPF já cadastrado em Família Ribeiro" },
    });
    expect(
      await s({
        titular: { nome: "Outro", cpf: "111.444.777-35" },
        acompanhantes: [{ nome: "X", cpf: "11144477735" }],
      }),
    ).toMatchObject({ ok: false, campos: { acompanhantes: expect.any(String) } });
    expect(await s({ titular: { nome: "Outro", cpf: "52998224724" } })).toMatchObject({
      ok: false,
      erro: "CPF inválido",
      campos: { "titular.cpf": "CPF inválido" },
    });
    expect(await s({ acompanhantes: [{ nome: "F", cpf: "52998224724" }] })).toMatchObject({
      campos: { acompanhantes: "CPF inválido (F)" },
    });
    // o próprio cliente pode manter seu CPF ao editar
    const f = (await obterCliente2(d.id, a.id))!;
    expect(await comSessao(d.id, () => salvarCliente(ribeiro, a.id, f.atualizadoEm))).toMatchObject({ ok: true });
    // excluído libera o CPF
    expect(await comSessao(d.id, () => excluirCliente(a.id))).toEqual({ ok: true });
    expect(await s({ titular: { nome: "Outro", cpf: "52998224725" } })).toMatchObject({ ok: true });
  });

  const obterCliente2 = (uid: string, id: string) => comSessao(uid, () => obterCliente(id));

  it("concorrência: atualizadoEmEsperado antigo é recusado e nada muda; sem ele também", async () => {
    const c = await criarUsuarioTeste("consultor");
    const { id } = await criar(c.id);
    const a = (await obterCliente2(c.id, id))!;
    const r = await comSessao(c.id, () => salvarCliente({ ...ribeiro, telefone: "6633334444" }, id, a.atualizadoEm));
    expect(r).toMatchObject({ ok: true, id });
    const msg = "Este cliente foi alterado por outra pessoa. Recarregue a página.";
    expect(await comSessao(c.id, () => salvarCliente({ ...ribeiro, telefone: "6655556666" }, id, a.atualizadoEm))).toEqual({
      ok: false,
      erro: msg,
      conflito: true,
    });
    expect(await comSessao(c.id, () => salvarCliente(ribeiro, id))).toEqual({ ok: false, erro: msg, conflito: true });
    expect(await comSessao(c.id, () => salvarCliente(ribeiro, id, "não é data"))).toEqual({ ok: false, erro: msg, conflito: true });
    const b = (await obterCliente2(c.id, id))!;
    expect(b.telefone).toBe("(66) 3333-4444");
    expect(b.atualizadoEm).not.toBe(a.atualizadoEm);
    expect(await comSessao(c.id, () => salvarCliente(ribeiro, id, b.atualizadoEm))).toMatchObject({ ok: true });
  });

  it("editar removendo acompanhante: 2 pessoas e auditoria com antes/depois", async () => {
    const c = await criarUsuarioTeste("consultor");
    const { id } = await criar(c.id);
    const f = (await obterCliente2(c.id, id))!;
    const r = await comSessao(c.id, () =>
      salvarCliente({ ...ribeiro, acompanhantes: [ribeiro.acompanhantes[0]] }, id, f.atualizadoEm),
    );
    expect(r).toMatchObject({ ok: true, codigo: "ECL-0001" });
    const g = (await obterCliente2(c.id, id))!;
    expect(g.pessoas.map((p) => p.nome)).toEqual(["Carlos Ribeiro", "Lúcia Ribeiro"]);
    expect(g.pessoas[0].cpf).toBe("529.982.247-25");
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, id)).orderBy(auditoria.id);
    expect(aud.map((a) => a.acao)).toEqual(["criar", "alterar"]);
    expect((aud[1].antes as { pessoas: unknown[] }).pessoas).toHaveLength(3);
    expect((aud[1].depois as { pessoas: unknown[] }).pessoas).toHaveLength(2);
  });

  it("busca: CPF, telefone, nome com acento, curingas escapados, tipo e ordem por grupo", async () => {
    const c = await criarUsuarioTeste("consultor");
    await criar(c.id);
    await criar(c.id, { ...ribeiro, tipo: "individual", titular: { nome: "Ana Souza" }, acompanhantes: [], telefone: "6633334444", email: "ana@exemplo.com" });
    const l = (f: Parameters<typeof listarClientes>[0]) => comSessao(c.id, () => listarClientes(f));
    expect((await l({ busca: "529.982" })).map((x) => x.grupo)).toEqual(["Família Ribeiro"]);
    expect((await l({ busca: "(66) 9 9123" })).map((x) => x.grupo)).toEqual(["Família Ribeiro"]);
    expect((await l({ busca: "ribeiro" })).map((x) => x.grupo)).toEqual(["Família Ribeiro"]);
    expect((await l({ busca: "LUCIA" })).map((x) => x.grupo)).toEqual(["Família Ribeiro"]);
    expect((await l({ busca: "ANA@" })).map((x) => x.grupo)).toEqual(["Ana Souza"]);
    expect(await l({ busca: "100%_" })).toEqual([]);
    expect(await l({ busca: "%" })).toEqual([]);
    expect((await l({ tipo: "individual" })).map((x) => x.grupo)).toEqual(["Ana Souza"]);
    const todos = await l({});
    expect(todos.map((x) => x.grupo)).toEqual(["Ana Souza", "Família Ribeiro"]);
    expect(todos[1]).toMatchObject({ codigo: "ECL-0001", titular: "Carlos Ribeiro", acompanhantes: 2, telefone: "(66) 9 9123-4567" });
  });

  it("aviso: aniversário (nascimento = hoje) e documentos", async () => {
    const c = await criarUsuarioTeste("consultor");
    const hoje = hojeEmCuiaba();
    const nasc = `1980-${hoje.slice(5)}`;
    await criar(c.id, {
      ...ribeiro,
      titular: { nome: "Bia Lima", nascimento: nasc, passaporte: "AB123", validadePassaporte: "2099-01-01" },
      acompanhantes: [],
    });
    await criar(c.id, { ...ribeiro, titular: { nome: "Zé Sem", cpf: "11144477735", passaporte: "X", validadePassaporte: "2099-01-01" }, acompanhantes: [] });
    const l = (aviso: "documentos" | "aniversario") => comSessao(c.id, () => listarClientes({ aviso }));
    expect((await l("aniversario")).map((x) => x.grupo)).toEqual(["Família Lima"]);
    expect(await l("documentos")).toEqual([]);
    await criar(c.id, { ...ribeiro, titular: { nome: "Sem Passaporte", cpf: "39053344705" }, acompanhantes: [] });
    expect((await l("documentos")).map((x) => x.grupo)).toEqual(["Família Passaporte"]);
  });

  it("permissões: sem sessão, consultor não exclui, diretor exclui; excluído some e não edita", async () => {
    const d = await criarUsuarioTeste("diretor");
    const c = await criarUsuarioTeste("consultor");
    expect(await salvarCliente(ribeiro)).toEqual({ ok: false, erro: "Sem permissão" });
    expect(await excluirCliente("00000000-0000-4000-8000-000000000000")).toEqual({ ok: false, erro: "Sem permissão" });
    const { id } = await criar(c.id);
    const f = (await obterCliente2(c.id, id))!;
    expect(await comSessao(c.id, () => excluirCliente(id))).toEqual({ ok: false, erro: "Sem permissão" });
    expect(await comSessao(d.id, () => excluirCliente(id))).toEqual({ ok: true });
    expect(await comSessao(d.id, () => listarClientes())).toEqual([]);
    expect((await obterCliente2(d.id, id))?.excluidoEm).toEqual(expect.any(String));
    expect(await comSessao(d.id, () => salvarCliente(ribeiro, id, f.atualizadoEm))).toEqual({ ok: false, erro: "Cliente não encontrado" });
    expect(await comSessao(d.id, () => excluirCliente(id))).toEqual({ ok: false, erro: "Cliente não encontrado" });
    expect(await obterCliente2(d.id, "nao-e-uuid")).toBeNull();
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, id)).orderBy(auditoria.id);
    expect(aud.map((a) => a.acao)).toEqual(["criar", "excluir"]);
  });

  it("validações com mensagens por campo", async () => {
    const c = await criarUsuarioTeste("consultor");
    const s = (x: Record<string, unknown>) => comSessao(c.id, () => salvarCliente({ ...ribeiro, ...x } as never));
    expect(await s({ titular: { nome: " " } })).toMatchObject({ ok: false, erro: "Informe o nome do titular", campos: { "titular.nome": "Informe o nome do titular" } });
    expect(await s({ telefone: "" })).toMatchObject({ erro: "Informe o telefone", campos: { telefone: "Informe o telefone" } });
    expect(await s({ telefone: "123" })).toMatchObject({ campos: { telefone: "Telefone inválido" } });
    expect(await s({ email: "abc" })).toMatchObject({ campos: { email: "E-mail inválido" } });
    expect(await s({ titular: { nome: "A", nascimento: "2026-02-30" } })).toMatchObject({ campos: { "titular.nascimento": "Data inválida" } });
    expect(await s({ titular: { nome: "A", nascimento: "2999-01-01" } })).toMatchObject({ campos: { "titular.nascimento": "Data inválida" } });
    expect(await s({ titular: { nome: "A", validadePassaporte: "31/12/2030" } })).toMatchObject({ campos: { "titular.validadePassaporte": "Data inválida" } });
    expect(await s({ id: "x" })).toMatchObject({ ok: false });
    expect(await s({ codigo: 9 })).toMatchObject({ ok: false });
    expect(await s({ acompanhantes: Array.from({ length: 61 }, (_, i) => ({ nome: `P${i}` })) })).toMatchObject({ ok: false });
    expect(await db.select().from(clientes)).toEqual([]);
  });

  it("criações simultâneas com o mesmo CPF: só uma passa", async () => {
    const c = await criarUsuarioTeste("consultor");
    const um = (n: string) => comSessao(c.id, () => salvarCliente({ ...ribeiro, titular: { nome: n, cpf: "52998224725" }, acompanhantes: [] }));
    const rs = await Promise.all([um("Ana A"), um("Bia B"), um("Cris C")]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.select().from(pessoas)).toHaveLength(1);
  });

  describe("pessoas com id estável", () => {
    const ficha = (uid: string, id: string) => comSessao(uid, () => obterCliente(id)).then((f) => f!);
    const entradaDe = (f: Awaited<ReturnType<typeof obterCliente>> & object): ClienteEntrada => {
      const pe = (p: (typeof f.pessoas)[number]) => ({
        id: p.id,
        nome: p.nome,
        parentesco: p.parentesco ?? undefined,
        nascimento: p.nascimento ?? undefined,
        cpf: p.cpf ?? undefined,
        passaporte: p.passaporte ?? undefined,
        validadePassaporte: p.validadePassaporte ?? undefined,
      });
      const tit = f.pessoas.find((p) => p.titular)!;
      return {
        tipo: f.tipo,
        filial: f.filial,
        telefone: f.telefone,
        titular: pe(tit),
        acompanhantes: f.pessoas.filter((p) => !p.titular).map(pe),
      };
    };

    it("editar só o telefone mantém os ids das pessoas", async () => {
      const c = await criarUsuarioTeste("consultor");
      const { id } = await criar(c.id);
      const f = await ficha(c.id, id);
      const r = await comSessao(c.id, () => salvarCliente({ ...entradaDe(f), telefone: "6633334444" }, id, f.atualizadoEm));
      expect(r).toMatchObject({ ok: true });
      const g = await ficha(c.id, id);
      expect(g.pessoas.map((p) => p.id)).toEqual(f.pessoas.map((p) => p.id));
      expect(g.telefone).toBe("(66) 3333-4444");
      expect(await db.select().from(pessoas)).toHaveLength(3);
      const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, id)).orderBy(auditoria.id);
      const idsDepois = (aud[1].depois as { pessoas: { id: string }[] }).pessoas.map((p) => p.id);
      expect(idsDepois).toEqual(f.pessoas.map((p) => p.id));
    });

    it("remover acompanhante é lógico: a linha fica com removido_em", async () => {
      const c = await criarUsuarioTeste("consultor");
      const { id } = await criar(c.id);
      const f = await ficha(c.id, id);
      const e = entradaDe(f);
      const pedro = e.acompanhantes[1].id!;
      const r = await comSessao(c.id, () => salvarCliente({ ...e, acompanhantes: [e.acompanhantes[0]] }, id, f.atualizadoEm));
      expect(r).toMatchObject({ ok: true });
      const [linha] = await db.select().from(pessoas).where(eq(pessoas.id, pedro));
      expect(linha.removidoEm).toBeInstanceOf(Date);
      const g = await ficha(c.id, id);
      expect(g.pessoas.map((p) => p.nome)).toEqual(["Carlos Ribeiro", "Lúcia Ribeiro"]);
      const [item] = await comSessao(c.id, () => listarClientes({ busca: "Pedro" }));
      expect(item).toBeUndefined();
      expect((await comSessao(c.id, () => listarClientes()))[0].acompanhantes).toBe(1);
      const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, id)).orderBy(auditoria.id);
      const ids = (x: unknown) => (x as { pessoas: { id: string }[] }).pessoas.map((p) => p.id);
      expect(ids(aud[1].antes)).toContain(pedro);
      expect(ids(aud[1].depois)).not.toContain(pedro);
    });

    it("acompanhante vira titular mantendo o id", async () => {
      const c = await criarUsuarioTeste("consultor");
      const { id } = await criar(c.id);
      const f = await ficha(c.id, id);
      const e = entradaDe(f);
      const [lucia, pedro] = e.acompanhantes;
      const r = await comSessao(c.id, () =>
        salvarCliente({ ...e, titular: { ...lucia, parentesco: undefined }, acompanhantes: [e.titular, pedro] }, id, f.atualizadoEm),
      );
      expect(r).toMatchObject({ ok: true });
      const g = await ficha(c.id, id);
      expect(g.pessoas.map((p) => [p.id, p.nome, p.titular])).toEqual([
        [lucia.id, "Lúcia Ribeiro", true],
        [e.titular.id, "Carlos Ribeiro", false],
        [pedro.id, "Pedro Ribeiro", false],
      ]);
    });

    it("id de pessoa de outro cliente (ou inexistente) é recusado", async () => {
      const c = await criarUsuarioTeste("consultor");
      const a = await criar(c.id);
      const b = await criar(c.id, { ...ribeiro, titular: { nome: "Ana Souza" }, acompanhantes: [] });
      const fa = await ficha(c.id, a.id);
      const fb = await ficha(c.id, b.id);
      const msg = { ok: false, erro: "Pessoa não encontrada neste cliente" };
      const alheio = { ...entradaDe(fb), acompanhantes: [{ id: fa.pessoas[1].id, nome: "Lúcia Ribeiro" }] };
      expect(await comSessao(c.id, () => salvarCliente(alheio, b.id, fb.atualizadoEm))).toEqual(msg);
      expect(await comSessao(c.id, () => salvarCliente(alheio))).toEqual(msg);
      const repetido = { ...entradaDe(fa), acompanhantes: [entradaDe(fa).acompanhantes[0], entradaDe(fa).acompanhantes[0]] };
      expect(await comSessao(c.id, () => salvarCliente(repetido, a.id, fa.atualizadoEm))).toEqual(msg);
      expect((await ficha(c.id, a.id)).pessoas).toHaveLength(3);
      expect((await ficha(c.id, b.id)).pessoas).toHaveLength(1);
    });

    it("CPF de pessoa removida pode ser usado de novo", async () => {
      const c = await criarUsuarioTeste("consultor");
      const { id } = await criar(c.id, { ...ribeiro, acompanhantes: [{ nome: "Lúcia Ribeiro", cpf: "111.444.777-35" }] });
      const f = await ficha(c.id, id);
      const e = entradaDe(f);
      expect(await comSessao(c.id, () => salvarCliente({ ...e, acompanhantes: [] }, id, f.atualizadoEm))).toMatchObject({ ok: true });
      expect(
        await comSessao(c.id, () => salvarCliente({ ...ribeiro, titular: { nome: "Lúcia Souza", cpf: "11144477735" }, acompanhantes: [] })),
      ).toMatchObject({ ok: true });
      expect((await comSessao(c.id, () => listarClientes({ busca: "111.444" }))).map((x) => x.grupo)).toEqual(["Família Souza"]);
    });
  });

  it("busca por código do cliente", async () => {
    const c = await criarUsuarioTeste("consultor");
    await criar(c.id);
    await criar(c.id, { ...ribeiro, titular: { nome: "Ana Souza" }, acompanhantes: [], telefone: "6633330002" });
    const l = (busca: string) => comSessao(c.id, () => listarClientes({ busca })).then((x) => x.map((y) => y.grupo));
    expect(await l("ECL-0002")).toEqual(["Família Souza"]);
    expect(await l("ecl2")).toEqual(["Família Souza"]);
    expect(await l(" ECL 1 ")).toEqual(["Família Ribeiro"]);
    expect(await l("0002")).toEqual(["Família Souza"]); // dígitos soltos seguem buscando telefone
  });

  it("cliente desde é a data de Cuiabá", async () => {
    const c = await criarUsuarioTeste("consultor");
    const { id } = await criar(c.id);
    expect((await obterCliente2(c.id, id))?.clienteDesde).toBe(hojeEmCuiaba());
  });

  it("alertas trazem o id da pessoa", async () => {
    const c = await criarUsuarioTeste("consultor");
    const { id } = await criar(c.id);
    const f = (await obterCliente2(c.id, id))!;
    expect(f.alertas.filter((a) => a.tipo === "sem_passaporte").map((a) => a.pessoaId)).toEqual(f.pessoas.map((p) => p.id));
  });

  it("erros de acompanhante dizem de quem é", async () => {
    const c = await criarUsuarioTeste("consultor");
    await criar(c.id);
    const s = (acompanhantes: ClienteEntrada["acompanhantes"]) =>
      comSessao(c.id, () => salvarCliente({ ...ribeiro, titular: { nome: "Ana Souza" }, acompanhantes }));
    expect(await s([{ nome: "Lúcia Ribeiro", cpf: "52998224724" }])).toEqual({
      ok: false,
      erro: "CPF inválido (Lúcia Ribeiro)",
      campos: { acompanhantes: "CPF inválido (Lúcia Ribeiro)", "acompanhantes.0.cpf": "CPF inválido" },
    });
    expect(await s([{ nome: "Bia" }, { nome: " " }])).toMatchObject({
      erro: "Informe o nome do acompanhante (linha 2)",
      campos: { acompanhantes: "Informe o nome do acompanhante (linha 2)", "acompanhantes.1.nome": "Informe o nome do acompanhante" },
    });
    expect(await s([{ nome: "Lúcia Ribeiro", cpf: "52998224725" }])).toEqual({
      ok: false,
      erro: "CPF já cadastrado em Família Ribeiro (Lúcia Ribeiro)",
      campos: {
        acompanhantes: "CPF já cadastrado em Família Ribeiro (Lúcia Ribeiro)",
        "acompanhantes.0.cpf": "CPF já cadastrado em Família Ribeiro",
      },
    });
  });

  it("grupo informado prevalece", async () => {
    const c = await criarUsuarioTeste("consultor");
    const { id } = await criar(c.id, { ...ribeiro, grupo: "Excursão Roma" });
    expect((await obterCliente2(c.id, id))?.grupo).toBe("Excursão Roma");
  });
});

describe("aviso de passaporte pela data de volta", () => {
  beforeEach(limparBanco);

  async function comViagem(status: "aprovado" | "vendida" | "em_edicao", opcoes: { internacional?: boolean; fim?: string } = {}) {
    const c = await criarUsuarioTeste("consultor");
    const cli = await criar(c.id, {
      ...ribeiro,
      titular: { nome: "Carlos Ribeiro", cpf: "529.982.247-25", passaporte: "AB123", validadePassaporte: "2027-09-01" },
      acompanhantes: [],
    });
    const [p] = await db.select().from(pessoas).where(eq(pessoas.clienteId, cli.id));
    const o = await comSessao(c.id, () =>
      criarOrcamento({ clienteId: cli.id, destino: "Portugal", inicio: opcoes.fim ? "2026-01-01" : "2027-05-10", fim: opcoes.fim ?? "2027-05-17", passageiros: [p.id], internacional: opcoes.internacional }),
    );
    if (!o.ok) throw new Error(o.erro);
    await db.update(viagens).set({ status }).where(eq(viagens.id, o.id));
    return { uid: c.id, clienteId: cli.id };
  }

  it("viagem vendida com passaporte vencendo antes da volta + 182 dias: aviso na ficha e no chip", async () => {
    const x = await comViagem("vendida");
    const f = (await comSessao(x.uid, () => obterCliente(x.clienteId)))!;
    expect(f.alertas.filter((a) => a.tipo === "passaporte_volta")).toHaveLength(1);
    const l = await comSessao(x.uid, () => listarClientes({ aviso: "documentos" }));
    expect(l.map((c) => c.grupo)).toEqual(["Família Ribeiro"]);
  });

  it("aprovada também avisa; em edição, internacional=false ou volta passada não", async () => {
    const a = await comViagem("aprovado");
    expect((await comSessao(a.uid, () => obterCliente(a.clienteId)))!.alertas.some((x) => x.tipo === "passaporte_volta")).toBe(true);
    await limparBanco();
    const b = await comViagem("em_edicao");
    expect((await comSessao(b.uid, () => obterCliente(b.clienteId)))!.alertas.some((x) => x.tipo === "passaporte_volta")).toBe(false);
    await limparBanco();
    const c = await comViagem("vendida", { internacional: false });
    expect((await comSessao(c.uid, () => obterCliente(c.clienteId)))!.alertas.some((x) => x.tipo === "passaporte_volta")).toBe(false);
    expect(await comSessao(c.uid, () => listarClientes({ aviso: "documentos" }))).toHaveLength(0);
    await limparBanco();
    const d = await comViagem("vendida", { fim: "2026-01-10" });
    expect((await comSessao(d.uid, () => obterCliente(d.clienteId)))!.alertas.some((x) => x.tipo === "passaporte_volta")).toBe(false);
  });
});

describe("pre_cadastro", () => {
  beforeEach(limparBanco);

  it("cliente criado pelo formulário completo nasce com pre_cadastro = false", async () => {
    const c = await criarUsuarioTeste("consultor");
    const r = await criar(c.id, souza);
    const [a] = await db.execute<{ pre_cadastro: boolean }>(sql`select pre_cadastro from clientes where id = ${r.id}`);
    expect(a.pre_cadastro).toBe(false);
    const [b] = await db.execute<{ pre_cadastro: boolean }>(
      sql`insert into clientes (grupo, tipo, filial, telefone) values ('Cru', 'familia', 'Rondonópolis', '66991234567') returning pre_cadastro`,
    );
    expect(b.pre_cadastro).toBe(false);
  });
});

const faltasMod = () => import("@/server/clientes/faltas");

describe("faltas para faturar: leitor", () => {
  beforeEach(limparBanco);

  it("vendida completa, sem passaporte, sem CPF, pessoa removida, e com travar numa transação", async () => {
    const { faltasDasViagens } = await faltasMod();
    const x = await vendida();
    const ler = async () => (await faltasDasViagens(db, [x.viagemId])).get(x.viagemId);
    expect(await ler()).toEqual({ cpfTitular: false, semPassaporte: [] });
    await db.update(pessoas).set({ passaporte: null }).where(eq(pessoas.nome, "Júlia Souza"));
    expect(await ler()).toEqual({ cpfTitular: false, semPassaporte: ["Júlia Souza"] });
    await db.update(pessoas).set({ cpf: null }).where(eq(pessoas.nome, "Marcos Souza"));
    expect(await ler()).toEqual({ cpfTitular: true, semPassaporte: ["Júlia Souza"] });
    // Júlia removida do cliente (ainda sem passaporte): não conta mais.
    await db.update(pessoas).set({ removidoEm: new Date() }).where(eq(pessoas.nome, "Júlia Souza"));
    expect(await ler()).toEqual({ cpfTitular: true, semPassaporte: [] });
    const travado = await db.transaction(async (tx) => (await faltasDasViagens(tx, [x.viagemId], { travar: true })).get(x.viagemId));
    expect(travado).toEqual({ cpfTitular: true, semPassaporte: [] });
    expect((await faltasDasViagens(db, [])).size).toBe(0);
  });
});

describe("pré-cadastro: completar e faltas por viagem", () => {
  beforeEach(limparBanco);

  async function preCadastro() {
    const u = await criarUsuarioTeste("consultor", { filial: "RS" });
    const r = await comSessao(u.id, () =>
      criarViagemComClienteNovo({
        cliente: { nome: "Helena Prado", telefone: "(66) 9 8123-4567", acompanhantes: [{ nome: "Rui Prado" }, { nome: "Ana Prado" }] },
        destino: "Lisboa",
        inicio: "2027-05-01",
        fim: "2027-05-10",
      }),
    );
    if (!r.ok) throw new Error(r.erro);
    return { u, clienteId: r.clienteId, viagemId: r.viagemId };
  }

  const ficha = (uid: string, id: string) => comSessao(uid, async () => (await obterCliente(id))!);

  /** Entrada do formulário a partir da ficha (mesmas pessoas, pelos ids). */
  async function entrada(uid: string, id: string, extra: (f: Awaited<ReturnType<typeof ficha>>) => Partial<ClienteEntrada> = () => ({})) {
    const f = await ficha(uid, id);
    const [t, ...resto] = f.pessoas;
    const dados: ClienteEntrada = {
      tipo: "familia",
      filial: f.filial,
      telefone: f.telefone,
      titular: { id: t.id, nome: t.nome },
      acompanhantes: resto.map((p) => ({ id: p.id, nome: p.nome })),
      ...extra(f),
    };
    return { dados, atualizadoEm: f.atualizadoEm, f };
  }

  const preCadastroNoBanco = async (id: string) => (await db.select().from(clientes).where(eq(clientes.id, id)))[0].preCadastro;

  it("sem tipo recusa; com tipo sai do pré-cadastro (auditoria) e não volta; CPF de outro cliente recusa", async () => {
    const { u, clienteId } = await preCadastro();
    const { dados, atualizadoEm } = await entrada(u.id, clienteId);
    const semTipo = { ...dados, tipo: undefined } as unknown as ClienteEntrada;
    expect(await comSessao(u.id, () => salvarCliente(semTipo, clienteId, atualizadoEm))).toMatchObject({ ok: false, erro: "Tipo inválido" });
    expect(await preCadastroNoBanco(clienteId)).toBe(true);

    await criar(u.id); // Família Ribeiro, CPF 529.982.247-25
    const outro = await comSessao(u.id, () =>
      salvarCliente({ ...dados, titular: { ...dados.titular, cpf: "529.982.247-25" } }, clienteId, atualizadoEm),
    );
    expect(outro).toMatchObject({ ok: false, erro: "CPF já cadastrado em Família Ribeiro" });
    expect(await preCadastroNoBanco(clienteId)).toBe(true);

    const r = await comSessao(u.id, () => salvarCliente(dados, clienteId, atualizadoEm));
    expect(r).toMatchObject({ ok: true, id: clienteId, codigo: "ECL-0001", faltasPorViagem: [] });
    const [c] = await db.select().from(clientes).where(eq(clientes.id, clienteId));
    expect(c).toMatchObject({ preCadastro: false, grupo: "Família Prado", tipo: "familia" });
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, clienteId)).orderBy(auditoria.id);
    const alterar = aud.filter((a) => a.acao === "alterar");
    expect(alterar).toHaveLength(1);
    expect((alterar[0].antes as { preCadastro: boolean }).preCadastro).toBe(true);
    expect((alterar[0].depois as { preCadastro: boolean }).preCadastro).toBe(false);

    const de2 = await entrada(u.id, clienteId);
    expect(await comSessao(u.id, () => salvarCliente(de2.dados, clienteId, de2.atualizadoEm))).toMatchObject({ ok: true });
    expect(await preCadastroNoBanco(clienteId)).toBe(false);
    expect((await ficha(u.id, clienteId)).preCadastro).toBe(false);
  });

  it("faltasPorViagem na viagem vendida; completar pelas mesmas pessoas zera e mantém os passageiros", async () => {
    const { u, clienteId, viagemId } = await preCadastro();
    await db.update(viagens).set({ status: "vendida", vendidaEm: sql`now()` }).where(eq(viagens.id, viagemId));
    const paxAntes = (await db.select().from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, viagemId))).map((p) => p.pessoaId).sort();

    const a = await entrada(u.id, clienteId);
    const r = await comSessao(u.id, () => salvarCliente(a.dados, clienteId, a.atualizadoEm));
    expect(r).toMatchObject({
      ok: true,
      faltasPorViagem: [{ viagem: "ECL-0001-01", texto: "Falta o CPF do titular e o passaporte de 3 passageiros" }],
    });
    const f = await ficha(u.id, clienteId);
    expect(f.faltasPorViagem).toEqual([
      {
        viagemId,
        viagem: "ECL-0001-01",
        texto: "Falta o CPF do titular e o passaporte de 3 passageiros",
        comNomes: "falta o CPF do titular e o passaporte de Helena Prado, Rui Prado e Ana Prado",
      },
    ]);
    expect(f.foraDaViagem).toEqual([]);

    const b = await entrada(u.id, clienteId, (fx) => ({
      titular: { id: fx.pessoas[0].id, nome: fx.pessoas[0].nome, cpf: cpfDeTeste(), passaporte: "PP0001", validadePassaporte: "2035-12-31" },
      acompanhantes: fx.pessoas.slice(1).map((p, i) => ({ id: p.id, nome: p.nome, passaporte: `PP000${i + 2}`, validadePassaporte: "2035-12-31" })),
    }));
    const r2 = await comSessao(u.id, () => salvarCliente(b.dados, clienteId, b.atualizadoEm));
    expect(r2).toMatchObject({ ok: true, faltasPorViagem: [] });
    const paxDepois = (await db.select().from(viagemPassageiros).where(eq(viagemPassageiros.viagemId, viagemId))).map((p) => p.pessoaId).sort();
    expect(paxDepois).toEqual(paxAntes);
    expect((await ficha(u.id, clienteId)).faltasPorViagem).toEqual([]);

    // Pessoa nova depois da venda: fora da viagem.
    const c = await entrada(u.id, clienteId, () => ({
      titular: b.dados.titular,
      acompanhantes: [...b.dados.acompanhantes, { nome: "Lia Prado" }],
    }));
    expect(await comSessao(u.id, () => salvarCliente(c.dados, clienteId, c.atualizadoEm))).toMatchObject({ ok: true, faltasPorViagem: [] });
    expect((await ficha(u.id, clienteId)).foraDaViagem).toEqual([{ pessoa: "Lia Prado", viagem: "ECL-0001-01" }]);

    // Conciliada: sai das faltas.
    await db.update(pessoas).set({ passaporte: null }).where(eq(pessoas.nome, "Rui Prado"));
    expect((await ficha(u.id, clienteId)).faltasPorViagem.map((x) => x.texto)).toEqual(["Falta o passaporte de 1 passageiro"]);
    await db.update(viagens).set({ conciliadaEm: new Date() }).where(eq(viagens.id, viagemId));
    expect((await ficha(u.id, clienteId)).faltasPorViagem).toEqual([]);
  });

  describe("foraDaViagem: só pessoa nova depois da venda", () => {
    const comLia = (uid: string, id: string) =>
      entrada(uid, id, (f) => ({
        titular: { id: f.pessoas[0].id, nome: f.pessoas[0].nome },
        acompanhantes: [...f.pessoas.slice(1).map((p) => ({ id: p.id, nome: p.nome })), { nome: "Lia Prado" }],
      }));

    it("quem já estava no cadastro na venda e não viaja não entra; quem entrou depois entra", async () => {
      const { u, clienteId, viagemId } = await preCadastro();
      const ana = (await db.select().from(pessoas).where(eq(pessoas.nome, "Ana Prado")))[0];
      await db.delete(viagemPassageiros).where(eq(viagemPassageiros.pessoaId, ana.id));
      await db.update(viagens).set({ status: "vendida", vendidaEm: sql`now()` }).where(eq(viagens.id, viagemId));
      expect((await ficha(u.id, clienteId)).foraDaViagem).toEqual([]);

      const e = await comLia(u.id, clienteId);
      expect(await comSessao(u.id, () => salvarCliente(e.dados, clienteId, e.atualizadoEm))).toMatchObject({ ok: true });
      expect((await ficha(u.id, clienteId)).foraDaViagem).toEqual([{ pessoa: "Lia Prado", viagem: "ECL-0001-01" }]);
    });

    it("viagem conciliada ou venda em cartão direto não entra: a negociação seria recusada", async () => {
      const x = await vendida();
      const [v] = await db.select().from(viagens).where(eq(viagens.id, x.viagemId));
      const clienteId = v.clienteId;
      const e = await comLia(x.u.id, clienteId);
      expect(await comSessao(x.u.id, () => salvarCliente(e.dados, clienteId, e.atualizadoEm))).toMatchObject({ ok: true });
      expect((await ficha(x.u.id, clienteId)).foraDaViagem).toEqual([{ pessoa: "Lia Prado", viagem: "ECL-0001-01" }]);

      // Conciliada (R1).
      await db.update(viagens).set({ conciliadaEm: new Date() }).where(eq(viagens.id, x.viagemId));
      expect((await ficha(x.u.id, clienteId)).foraDaViagem).toEqual([]);
      await db.update(viagens).set({ conciliadaEm: null }).where(eq(viagens.id, x.viagemId));
      expect((await ficha(x.u.id, clienteId)).foraDaViagem).toHaveLength(1);

      // Cartão direto (R2): parcela cartao_fornecedor não cancelada.
      await db.update(parcelasReceber).set({ meio: "cartao_fornecedor" }).where(eq(parcelasReceber.vendaId, x.vendaId));
      expect((await ficha(x.u.id, clienteId)).foraDaViagem).toEqual([]);

      // Parcelas canceladas não contam como cartão direto (mesma regra de vendaCartaoDireto).
      await db.update(parcelasReceber).set({ status: "cancelada" }).where(eq(parcelasReceber.vendaId, x.vendaId));
      expect((await ficha(x.u.id, clienteId)).foraDaViagem).toHaveLength(1);
    });

    it("sem retrato do cadastro até a venda (ou sem vendida_em), não lista ninguém", async () => {
      const { u, clienteId, viagemId } = await preCadastro();
      await db.update(viagens).set({ status: "vendida", vendidaEm: new Date(Date.now() - 86_400_000) }).where(eq(viagens.id, viagemId));
      const e = await comLia(u.id, clienteId);
      expect(await comSessao(u.id, () => salvarCliente(e.dados, clienteId, e.atualizadoEm))).toMatchObject({ ok: true });
      expect((await ficha(u.id, clienteId)).foraDaViagem).toEqual([]);

      await db.update(viagens).set({ vendidaEm: null }).where(eq(viagens.id, viagemId));
      expect((await ficha(u.id, clienteId)).foraDaViagem).toEqual([]);
    });
  });

  it("listarClientes: aviso pre_cadastro e preCadastro na lista e na ficha", async () => {
    const { u, clienteId } = await preCadastro();
    await criar(u.id);
    const l = (f: Parameters<typeof listarClientes>[0]) => comSessao(u.id, () => listarClientes(f));
    const so = await l({ aviso: "pre_cadastro" });
    expect(so.map((x) => [x.grupo, x.preCadastro])).toEqual([["Helena Prado", true]]);
    expect((await l({})).map((x) => [x.grupo, x.preCadastro])).toEqual([
      ["Família Ribeiro", false],
      ["Helena Prado", true],
    ]);
    expect((await ficha(u.id, clienteId)).preCadastro).toBe(true);
  });
});

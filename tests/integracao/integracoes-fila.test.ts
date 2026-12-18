import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/server/db/client";
import { auditoria, integracaoEnvios } from "@/server/db/schema";
import { ErroIntegracao } from "@/server/integracoes/http";
import {
  definirProcessadorParaTestes,
  enfileirar,
  processarDepois,
  processarFila,
  reenviar,
  type Processador,
} from "@/server/integracoes/fila";
import { GET, POST } from "@/app/api/cron/integracoes/route";
import { criarUsuarioTeste, limparBanco } from "../helpers/db";

const MIN = 60_000;
const agora = new Date("2027-01-10T12:00:00.000Z");
const antes = (min: number) => new Date(agora.getTime() - min * MIN);
const depois = (min: number) => new Date(agora.getTime() + min * MIN);

function ligarDrive() {
  vi.stubEnv("GOOGLE_SA_EMAIL", "sa@x.test");
  vi.stubEnv("GOOGLE_SA_CHAVE", "chave-falsa");
  vi.stubEnv("GOOGLE_DRIVE_PASTA_RAIZ_ID", "raiz");
}
function desligarDrive() {
  vi.stubEnv("GOOGLE_SA_EMAIL", "");
  vi.stubEnv("GOOGLE_SA_CHAVE", "");
  vi.stubEnv("GOOGLE_DRIVE_PASTA_RAIZ_ID", "");
}

let chamadas: { chave: string; resultado: unknown; payload: unknown }[];
const sucesso: Processador = async (envio) => {
  chamadas.push({ chave: envio.chave, resultado: envio.resultado, payload: envio.payload });
  return { pastaId: `p-${envio.chave}`, link: "https://drive.test/p" };
};
const falhaCom = (classe: ErroIntegracao["classe"], status: number | null): Processador => async (envio) => {
  chamadas.push({ chave: envio.chave, resultado: envio.resultado, payload: envio.payload });
  throw new ErroIntegracao(classe, status);
};

type Linha = Partial<typeof integracaoEnvios.$inferInsert>;
async function inserir(l: Linha = {}) {
  const [r] = await db
    .insert(integracaoEnvios)
    .values({
      integracao: "drive",
      tipo: "pasta_viagem",
      chave: `pasta:${Math.random()}`,
      payload: { nome: "ECL-0001-01" },
      proximaEm: antes(1),
      ...l,
    })
    .returning();
  return r;
}
const ler = async (id: string) => (await db.select().from(integracaoEnvios).where(eq(integracaoEnvios.id, id)))[0];

beforeEach(async () => {
  await limparBanco();
  chamadas = [];
  ligarDrive();
  definirProcessadorParaTestes("drive", sucesso);
});
afterEach(() => {
  vi.unstubAllEnvs();
  definirProcessadorParaTestes("drive", undefined);
});

describe("enfileirar", () => {
  const evento = { integracao: "drive" as const, tipo: "pasta_viagem", viagemId: null, chave: "pasta:v1", payload: { a: 1 } };

  it("desligada: não grava nada", async () => {
    desligarDrive();
    await db.transaction((tx) => enfileirar(tx, evento));
    expect(await db.select().from(integracaoEnvios)).toEqual([]);
  });

  it("ligada: grava uma vez só com a mesma chave", async () => {
    await db.transaction((tx) => enfileirar(tx, evento));
    await db.transaction((tx) => enfileirar(tx, { ...evento, payload: { a: 2 } }));
    const linhas = await db.select().from(integracaoEnvios);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      integracao: "drive",
      tipo: "pasta_viagem",
      chave: "pasta:v1",
      payload: { a: 1 },
      situacao: "pendente",
      tentativas: 0,
      resultado: null,
      ultimoErro: null,
    });
  });

  it("mesma chave de um envio antigo do Trello (removido em 04/12/2026) é outro envio", async () => {
    await inserir({ integracao: "trello", tipo: "cartao_viagem", chave: evento.chave });
    await db.transaction((tx) => enfileirar(tx, evento));
    expect(await db.select().from(integracaoEnvios)).toHaveLength(2);
  });

  it("roda na transação de quem chama: desfeita junto", async () => {
    await expect(
      db.transaction(async (tx) => {
        await enfileirar(tx, evento);
        throw new Error("evento falhou");
      }),
    ).rejects.toThrow("evento falhou");
    expect(await db.select().from(integracaoEnvios)).toEqual([]);
  });
});

describe("processarFila", () => {
  it("sucesso: enviado com resultado, auditado pelo sistema", async () => {
    const e = await inserir({ chave: "pasta:v1" });
    expect(await processarFila({ agora })).toEqual({ enviados: 1, falhas: 0 });
    const r = await ler(e.id);
    expect(r).toMatchObject({
      situacao: "enviado",
      tentativas: 1,
      resultado: { pastaId: "p-pasta:v1", link: "https://drive.test/p" },
      ultimoErro: null,
    });
    expect(r.enviadoEm).toEqual(agora);
    expect(chamadas).toEqual([{ chave: "pasta:v1", resultado: null, payload: { nome: "ECL-0001-01" } }]);
    const aud = await db.select().from(auditoria).where(eq(auditoria.registroId, e.id));
    expect(aud).toHaveLength(1);
    expect(aud[0]).toMatchObject({ usuarioId: null, tabela: "integracao_envios", acao: "alterar" });
    expect(aud[0].depois).toMatchObject({ situacao: "enviado", tentativas: 1 });
  });

  it("erro servidor: volta a pendente, tentativas 1, próxima em +1 min, resultado mantido", async () => {
    definirProcessadorParaTestes("drive", falhaCom("servidor", 503));
    const e = await inserir({ resultado: { pastaId: "p1" } });
    expect(await processarFila({ agora })).toEqual({ enviados: 0, falhas: 1 });
    const r = await ler(e.id);
    expect(r).toMatchObject({
      situacao: "pendente",
      tentativas: 1,
      ultimoErro: { classe: "servidor", status: 503 },
      resultado: { pastaId: "p1" },
      enviadoEm: null,
    });
    expect(r.proximaEm).toEqual(depois(1));
  });

  it("espera cresce: a terceira falha espera 15 min", async () => {
    definirProcessadorParaTestes("drive", falhaCom("limite", 429));
    const e = await inserir({ tentativas: 2 });
    await processarFila({ agora });
    const r = await ler(e.id);
    expect(r).toMatchObject({ situacao: "pendente", tentativas: 3, ultimoErro: { classe: "limite", status: 429 } });
    expect(r.proximaEm).toEqual(depois(15));
  });

  it("erro autenticação: falhou direto (repetir não resolve)", async () => {
    definirProcessadorParaTestes("drive", falhaCom("autenticacao", 401));
    const e = await inserir();
    await processarFila({ agora });
    expect(await ler(e.id)).toMatchObject({ situacao: "falhou", tentativas: 1, ultimoErro: { classe: "autenticacao", status: 401 } });
  });

  it("erro recusado: falhou direto", async () => {
    definirProcessadorParaTestes("drive", falhaCom("recusado", 404));
    const e = await inserir();
    await processarFila({ agora });
    expect((await ler(e.id)).situacao).toBe("falhou");
  });

  it("sexta falha: falhou", async () => {
    definirProcessadorParaTestes("drive", falhaCom("rede", null));
    const e = await inserir({ tentativas: 5 });
    expect(await processarFila({ agora })).toEqual({ enviados: 0, falhas: 1 });
    expect(await ler(e.id)).toMatchObject({ situacao: "falhou", tentativas: 6, ultimoErro: { classe: "rede", status: null } });
  });

  it("erro desconhecido do processador: repete como servidor, sem a mensagem", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    definirProcessadorParaTestes("drive", async () => {
      throw new Error("token segredo-xyz recusado");
    });
    const e = await inserir();
    await processarFila({ agora });
    const r = await ler(e.id);
    expect(r).toMatchObject({ situacao: "pendente", ultimoErro: { classe: "servidor", status: null } });
    expect(JSON.stringify(r)).not.toContain("segredo-xyz");
    expect(JSON.stringify(log.mock.calls)).not.toContain("segredo-xyz");
    log.mockRestore();
  });

  it("resultado parcial gravado no meio é mantido na falha e chega na próxima tentativa", async () => {
    let vez = 0;
    definirProcessadorParaTestes("drive", async (envio, deps) => {
      chamadas.push({ chave: envio.chave, resultado: envio.resultado, payload: envio.payload });
      vez++;
      if (vez === 1) {
        await deps.gravarResultado({ pastaId: "p1" });
        throw new ErroIntegracao("servidor", 500);
      }
      return { ...(envio.resultado as object), publicaId: "k1" };
    });
    const e = await inserir();
    await processarFila({ agora });
    expect(await ler(e.id)).toMatchObject({ situacao: "pendente", resultado: { pastaId: "p1" } });
    await processarFila({ agora: depois(2) });
    expect(chamadas.map((c) => c.resultado)).toEqual([null, { pastaId: "p1" }]);
    expect(await ler(e.id)).toMatchObject({ situacao: "enviado", tentativas: 2, resultado: { pastaId: "p1", publicaId: "k1" } });
  });

  it("processador que não devolve nada mantém o resultado", async () => {
    definirProcessadorParaTestes("drive", async () => undefined);
    const e = await inserir({ resultado: { pastaId: "p1" } });
    await processarFila({ agora });
    expect(await ler(e.id)).toMatchObject({ situacao: "enviado", resultado: { pastaId: "p1" } });
  });

  it("enviando há mais de 10 min volta e é enviado; recente fica; preso na sexta vira falhou", async () => {
    const velho = await inserir({ situacao: "enviando", tentativas: 1, tomadoEm: antes(11) });
    const recente = await inserir({ situacao: "enviando", tentativas: 1, tomadoEm: antes(5) });
    const esgotado = await inserir({ situacao: "enviando", tentativas: 6, tomadoEm: antes(30) });
    expect(await processarFila({ agora })).toEqual({ enviados: 1, falhas: 0 });
    expect(await ler(velho.id)).toMatchObject({ situacao: "enviado", tentativas: 2 });
    expect(await ler(recente.id)).toMatchObject({ situacao: "enviando", tentativas: 1 });
    expect(await ler(esgotado.id)).toMatchObject({ situacao: "falhou", tentativas: 6, ultimoErro: { classe: "rede", status: null } });
    // O que volta a pendente mantém o último erro que tinha (nenhum aqui).
    expect(await ler(recente.id)).toMatchObject({ ultimoErro: null });
  });

  it("não toma: próxima no futuro, enviado, falhou, envio antigo do Trello, integração sem processador ou desligada", async () => {
    const futuro = await inserir({ proximaEm: depois(1) });
    await inserir({ situacao: "enviado", enviadoEm: antes(1) });
    await inserir({ situacao: "falhou", tentativas: 6 });
    const trello = await inserir({ integracao: "trello", tipo: "cartao_viagem" });
    expect(await processarFila({ agora })).toEqual({ enviados: 0, falhas: 0 });
    expect(chamadas).toEqual([]);
    expect(await ler(futuro.id)).toMatchObject({ situacao: "pendente", tentativas: 0 });
    expect(await ler(trello.id)).toMatchObject({ situacao: "pendente", tentativas: 0 });

    definirProcessadorParaTestes("drive", null);
    const semProcessador = await inserir();
    expect(await processarFila({ agora })).toEqual({ enviados: 0, falhas: 0 });
    expect(await ler(semProcessador.id)).toMatchObject({ situacao: "pendente", tentativas: 0 });

    definirProcessadorParaTestes("drive", sucesso);
    desligarDrive();
    const desligada = await inserir();
    expect(await processarFila({ agora })).toEqual({ enviados: 0, falhas: 0 });
    expect(await ler(desligada.id)).toMatchObject({ situacao: "pendente", tentativas: 0 });
  });

  it("lote: no máximo 20 por vez (ou o limite pedido), mais antigos primeiro", async () => {
    for (let i = 0; i < 25; i++) await inserir({ chave: `k${String(i).padStart(2, "0")}`, proximaEm: antes(30 - i) });
    expect(await processarFila({ agora })).toEqual({ enviados: 20, falhas: 0 });
    expect(chamadas.map((c) => c.chave)).toEqual(Array.from({ length: 20 }, (_, i) => `k${String(i).padStart(2, "0")}`));
    expect(await processarFila({ agora, limite: 2 })).toEqual({ enviados: 2, falhas: 0 });
  });

  it("duas execuções ao mesmo tempo não mandam o mesmo envio duas vezes", async () => {
    definirProcessadorParaTestes("drive", async (envio) => {
      chamadas.push({ chave: envio.chave, resultado: null, payload: null });
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true };
    });
    for (let i = 0; i < 6; i++) await inserir({ chave: `k${i}` });
    const [a, b] = await Promise.all([processarFila({ agora }), processarFila({ agora })]);
    expect(a.enviados + b.enviados).toBe(6);
    expect(chamadas.map((c) => c.chave).sort()).toEqual(["k0", "k1", "k2", "k3", "k4", "k5"]);
  });

  it("execução longa: o que ainda não foi tomado não é solto por outra execução nem mandado duas vezes", async () => {
    let primeira = true;
    definirProcessadorParaTestes("drive", async (envio) => {
      chamadas.push({ chave: envio.chave, resultado: null, payload: null });
      if (primeira) {
        primeira = false;
        // Outra execução (o cron) começa 11 min depois, enquanto esta ainda está no primeiro envio.
        await processarFila({ agora: depois(11) });
      }
      return { ok: true };
    });
    await inserir({ chave: "a", proximaEm: antes(2) });
    await inserir({ chave: "b", proximaEm: antes(1) });
    await processarFila({ agora });
    expect(chamadas.filter((c) => c.chave === "b")).toHaveLength(1);
  });

  describe("execução velha (o envio foi solto e tomado por outra) não grava por cima", () => {
    /**
     * A execução de `agora` está no meio do envio quando outra (o cron, 11 min depois) solta o envio como preso e o
     * toma de novo. A outra fica parada no processador até `soltar()`; enquanto isso a velha termina do jeito de `fim`.
     */
    async function corrida(fim: (deps: Parameters<Processador>[1]) => Promise<unknown>) {
      let tomou!: () => void;
      const tomado = new Promise<void>((ok) => (tomou = ok));
      let soltar!: () => void;
      const solta = new Promise<void>((ok) => (soltar = ok));
      let vez = 0;
      let outra!: Promise<{ enviados: number; falhas: number }>;
      definirProcessadorParaTestes("drive", async (envio, deps) => {
        vez++;
        chamadas.push({ chave: envio.chave, resultado: envio.resultado, payload: null });
        if (vez === 1) {
          outra = processarFila({ agora: depois(11) });
          await tomado;
          return fim(deps);
        }
        tomou();
        await solta;
        return { de: "nova" };
      });
      const e = await inserir({ chave: "a" });
      const velha = await processarFila({ agora });
      const noMeio = await ler(e.id);
      soltar();
      return { e, velha, noMeio, nova: await outra };
    }

    it("sucesso da velha: não conta nem grava; a nova grava o dela", async () => {
      const { e, velha, noMeio, nova } = await corrida(async () => ({ de: "velha" }));
      expect(velha).toEqual({ enviados: 0, falhas: 0 });
      expect(noMeio).toMatchObject({ situacao: "enviando", tentativas: 2, resultado: null });
      expect(noMeio.tomadoEm).toEqual(depois(11));
      expect(nova).toEqual({ enviados: 1, falhas: 0 });
      expect(await ler(e.id)).toMatchObject({ situacao: "enviado", resultado: { de: "nova" } });
    });

    it("falha da velha: não conta nem grava", async () => {
      const { velha, noMeio } = await corrida(async () => {
        throw new ErroIntegracao("servidor", 500);
      });
      expect(velha).toEqual({ enviados: 0, falhas: 0 });
      expect(noMeio).toMatchObject({ situacao: "enviando", ultimoErro: null });
    });

    it("resultado parcial da velha: recusado (a velha para) e não grava", async () => {
      let recusou = false;
      const { velha, noMeio } = await corrida(async (deps) => {
        try {
          await deps.gravarResultado({ pastaId: "velho" });
        } catch {
          recusou = true;
          throw new ErroIntegracao("servidor", null);
        }
        return { de: "velha" };
      });
      expect(recusou).toBe(true);
      expect(velha).toEqual({ enviados: 0, falhas: 0 });
      expect(noMeio.resultado).toBeNull();
    });
  });

  it("erro de banco ao gravar um envio: loga só o código e segue com os outros", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    definirProcessadorParaTestes("drive", async (envio) => {
      chamadas.push({ chave: envio.chave, resultado: null, payload: null });
      // jsonb não aceita \u0000: o UPDATE do resultado falha no banco.
      return envio.chave === "a" ? { texto: "segredo-xyz\u0000" } : { ok: true };
    });
    const a = await inserir({ chave: "a", proximaEm: antes(2) });
    const b = await inserir({ chave: "b", proximaEm: antes(1) });
    expect(await processarFila({ agora })).toEqual({ enviados: 1, falhas: 0 });
    expect(chamadas.map((c) => c.chave)).toEqual(["a", "b"]);
    // "a" fica `enviando` (o cron solta depois de 10 min e o resultado parcial evita duplicar); não vira falha.
    expect(await ler(a.id)).toMatchObject({ situacao: "enviando", ultimoErro: null });
    expect(await ler(b.id)).toMatchObject({ situacao: "enviado" });
    const logs = JSON.stringify(log.mock.calls);
    expect(logs).toContain("22P05");
    expect(logs).not.toContain("segredo-xyz");
    log.mockRestore();
  });

  it("passa o fetch injetado ao processador", async () => {
    const buscar = (async () => new Response("{}")) as typeof fetch;
    let recebido: unknown;
    definirProcessadorParaTestes("drive", async (_e, deps) => {
      recebido = deps.buscar;
      return {};
    });
    await inserir();
    await processarFila({ agora, buscar });
    expect(recebido).toBe(buscar);
  });
});

describe("envios antigos do Trello (removido em 04/12/2026)", () => {
  it("a fila ignora: não toma, não solta preso, não reenvia nem audita; o envio do Drive segue normal", async () => {
    const pendente = await inserir({ integracao: "trello", tipo: "cartao_viagem", chave: "venda:v1" });
    const roteiro = await inserir({
      integracao: "trello",
      tipo: "checklist_roteiro",
      chave: "roteiro:v1",
      tentativas: 2,
      ultimoErro: { classe: "aguardando", status: null, motivo: "aguardando_cartao" } as unknown as Linha["ultimoErro"],
    });
    const preso = await inserir({ integracao: "trello", tipo: "cartao_viagem", chave: "venda:v2", situacao: "enviando", tentativas: 1, tomadoEm: antes(30) });
    const falhou = await inserir({ integracao: "trello", tipo: "cartao_viagem", chave: "venda:v3", situacao: "falhou", tentativas: 6 });
    const drive = await inserir({ chave: "pasta:v1" });

    expect(await processarFila({ agora })).toEqual({ enviados: 1, falhas: 0 });
    expect(chamadas.map((c) => c.chave)).toEqual(["pasta:v1"]);
    expect(await ler(drive.id)).toMatchObject({ situacao: "enviado" });
    expect(await ler(pendente.id)).toMatchObject({ situacao: "pendente", tentativas: 0 });
    expect(await ler(roteiro.id)).toMatchObject({ situacao: "pendente", tentativas: 2 });
    expect(await ler(preso.id)).toMatchObject({ situacao: "enviando", tentativas: 1 });
    expect(await reenviar(falhou.id)).toBe(false);
    expect(await ler(falhou.id)).toMatchObject({ situacao: "falhou", tentativas: 6 });
    expect(await reenviar(pendente.id)).toBe(false);

    const ids = [pendente.id, roteiro.id, preso.id, falhou.id];
    const aud = await db.select().from(auditoria).where(eq(auditoria.tabela, "integracao_envios"));
    expect(aud.filter((a) => ids.includes(a.registroId))).toEqual([]);
  });
});

describe("reenviar", () => {
  it("falhou volta a pendente, zera tentativas, próxima agora, resultado mantido, auditado", async () => {
    const u = await criarUsuarioTeste("diretor");
    const e = await inserir({
      situacao: "falhou",
      tentativas: 6,
      proximaEm: antes(500),
      resultado: { pastaId: "p1" },
      ultimoErro: { classe: "servidor", status: 500 },
    });
    const t0 = Date.now();
    expect(await reenviar(e.id, u.id)).toBe(true);
    const r = await ler(e.id);
    expect(r).toMatchObject({ situacao: "pendente", tentativas: 0, resultado: { pastaId: "p1" } });
    expect(Math.abs(r.proximaEm.getTime() - t0)).toBeLessThan(10_000);
    const aud = await db
      .select()
      .from(auditoria)
      .where(and(eq(auditoria.registroId, e.id), eq(auditoria.tabela, "integracao_envios")));
    expect(aud).toHaveLength(1);
    expect(aud[0]).toMatchObject({ usuarioId: u.id, acao: "alterar" });
    expect(aud[0].antes).toMatchObject({ situacao: "falhou", tentativas: 6 });
    expect(aud[0].depois).toMatchObject({ situacao: "pendente", tentativas: 0 });
  });

  it("pendente com espera longa também volta para agora", async () => {
    const e = await inserir({ tentativas: 4, proximaEm: depois(60) });
    expect(await reenviar(e.id)).toBe(true);
    expect(await ler(e.id)).toMatchObject({ situacao: "pendente", tentativas: 0 });
  });

  it("enviado e enviando não são reenviados; id inexistente também não", async () => {
    const enviado = await inserir({ situacao: "enviado", enviadoEm: antes(1), tentativas: 1 });
    const enviando = await inserir({ situacao: "enviando", tomadoEm: antes(1), tentativas: 1 });
    expect(await reenviar(enviado.id)).toBe(false);
    expect(await reenviar(enviando.id)).toBe(false);
    expect(await reenviar("00000000-0000-0000-0000-000000000000")).toBe(false);
    expect(await ler(enviado.id)).toMatchObject({ situacao: "enviado", tentativas: 1 });
    expect(await ler(enviando.id)).toMatchObject({ situacao: "enviando", tentativas: 1 });
  });
});

describe("processarDepois", () => {
  it("fora de uma requisição não lança", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => processarDepois()).not.toThrow();
    log.mockRestore();
  });
});

describe("rota POST /api/cron/integracoes", () => {
  const pedir = (auth?: string) =>
    new Request("http://localhost/api/cron/integracoes", {
      method: "POST",
      headers: auth === undefined ? {} : { authorization: auth },
    });

  it.each([
    ["vazio", ""],
    ["só espaços", "   "],
  ])("CRON_SECRET %s: 503 e nada roda", async (_n, valor) => {
    vi.stubEnv("CRON_SECRET", valor);
    const e = await inserir();
    for (const auth of [undefined, "Bearer ", `Bearer ${valor}`]) {
      const r = await POST(pedir(auth));
      expect(r.status).toBe(503);
    }
    expect(chamadas).toEqual([]);
    expect((await ler(e.id)).situacao).toBe("pendente");
  });

  it.each([
    ["sem cabeçalho", undefined],
    ["errado", "Bearer outro-segredo"],
    ["sem Bearer", "segredo-do-cron"],
    ["prefixo", "Bearer segredo-do-cro"],
    ["outro esquema", "Basic segredo-do-cron"],
  ])("segredo %s: 401 e nada roda", async (_n, auth) => {
    vi.stubEnv("CRON_SECRET", "segredo-do-cron");
    const e = await inserir({ proximaEm: new Date(Date.now() - MIN) });
    const r = await POST(pedir(auth));
    expect(r.status).toBe(401);
    expect(await r.text()).not.toContain("segredo-do-cron");
    expect(chamadas).toEqual([]);
    expect((await ler(e.id)).situacao).toBe("pendente");
  });

  it("segredo certo: 200 com enviados e falhas", async () => {
    vi.stubEnv("CRON_SECRET", "segredo-do-cron");
    const e = await inserir({ proximaEm: new Date(Date.now() - MIN) });
    const r = await POST(pedir("Bearer segredo-do-cron"));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ enviados: 1, falhas: 0, expiradas: 0, anexosRemovidos: 0, conector: { clientesApagados: 0, codigosApagados: 0, tokensApagados: 0 } });
    expect((await ler(e.id)).situacao).toBe("enviado");
  });

  it("GET: 405", async () => {
    const r = GET();
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("POST");
  });
});

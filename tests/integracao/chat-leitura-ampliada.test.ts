import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { formatarCodigoCliente, hojeEmCuiaba } from "@/domain/clientes";
import { formatarCodigoViagem } from "@/domain/viagens";
import { criarComunicado } from "@/server/actions/avisos";
import { conversar } from "@/server/actions/chat";
import { gerarDaily, marcarEnviado } from "@/server/actions/dailies";
import { cancelarFatura, emitirFatura } from "@/server/actions/faturas";
import { salvarFornecedor } from "@/server/actions/fornecedores";
import { criarRoteiro, salvarRoteiro } from "@/server/actions/roteiros";
import { criarTarefa } from "@/server/actions/tarefas";
import { usuarioAtivoPorId } from "@/server/auth";
import { db } from "@/server/db/client";
import { clientes, dailies, faturas, parcelasReceber, pessoas, roteiros, viagens } from "@/server/db/schema";
import { conhecidosDoSistema } from "@/server/ia/alcance";
import { executarFerramenta, ferramentasDoChat } from "@/server/ia/ferramentas";
import { FERRAMENTAS_DIRETOR, FERRAMENTAS_FINANCEIRO, FERRAMENTAS_GESTAO } from "@/server/ia/ferramentas-financeiro";
import { definirProvedorIAParaTestes, type PedidoIA, type ProvedorIA, type RespostaIA } from "@/server/integracoes/ia";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { contaBancaria, cpfDeTeste, vendida, type Fixture } from "../helpers/venda";
import { eq } from "drizzle-orm";

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

beforeEach(() => {
  vi.stubEnv("OPENROUTER_API_KEY", "");
  vi.stubEnv("GOOGLE_SA_EMAIL", "");
  vi.stubEnv("GOOGLE_SA_CHAVE", "");
  vi.stubEnv("GOOGLE_DRIVE_PASTA_RAIZ_ID", "");
});
afterEach(() => {
  definirProvedorIAParaTestes(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Bloco = RespostaIA["conteudo"][number];
const usoDe = (id: string, name: string, input: Record<string, unknown>): Bloco => ({ type: "tool_use", id, name, input });
const textoDe = (text: string): Bloco => ({ type: "text", text });

function provedorFalso(voltas: Partial<RespostaIA>[]) {
  const pedidos: PedidoIA[] = [];
  const p: ProvedorIA = {
    modelo: "openai/gpt-6.2-sol",
    async responder(x) {
      pedidos.push(structuredClone(x));
      const v = voltas[Math.min(pedidos.length - 1, voltas.length - 1)];
      return { parada: "end_turn", texto: "", conteudo: [], modelo: "openai/gpt-6.2-sol", tokensEntrada: 100, tokensSaida: 10, ...v };
    },
  };
  definirProvedorIAParaTestes(p);
  return pedidos;
}

type ToolRes = { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
const resultadoDe = (p: PedidoIA, idx = 0) => (p.mensagens[p.mensagens.length - 1].content as unknown as ToolRes[])[idx];

describe("R-A5: matriz de ferramentas por perfil", () => {
  const nomesFin = FERRAMENTAS_FINANCEIRO.map((t) => t.name);
  const nomesGestao = FERRAMENTAS_GESTAO.map((t) => t.name);
  const nomesDir = FERRAMENTAS_DIRETOR.map((t) => t.name);

  it("consultor e operacional nunca recebem ferramentas financeiras, de gestão ou de aprovação", () => {
    for (const perfil of ["consultor", "operacional"] as const) {
      const nomes = ferramentasDoChat(perfil).map((t) => t.name);
      expect(nomes).toContain("guia_do_sistema");
      expect(nomes).toContain("buscar_clientes");
      expect(nomes).toContain("buscar_fornecedores");
      expect(nomes).toContain("listar_avisos");
      for (const proibido of [...nomesFin, ...nomesGestao, ...nomesDir]) {
        expect(nomes).not.toContain(proibido);
      }
    }
  });

  it("fin_operacional recebe financeiro, mas não gestão nem aprovações", () => {
    const nomes = ferramentasDoChat("fin_operacional").map((t) => t.name);
    for (const ok of nomesFin) expect(nomes).toContain(ok);
    for (const proibido of [...nomesGestao, ...nomesDir]) expect(nomes).not.toContain(proibido);
  });

  it("fin_estrategico recebe financeiro e gestão, mas não aprovações", () => {
    const nomes = ferramentasDoChat("fin_estrategico").map((t) => t.name);
    for (const ok of [...nomesFin, ...nomesGestao]) expect(nomes).toContain(ok);
    for (const proibido of nomesDir) expect(nomes).not.toContain(proibido);
  });

  it("diretor recebe todas as ferramentas de leitura do sistema e obedece regra de strict", () => {
    const lista = ferramentasDoChat("diretor");
    const nomes = lista.map((t) => t.name);
    for (const ok of [...nomesFin, ...nomesGestao, ...nomesDir]) expect(nomes).toContain(ok);
    for (const t of lista) {
      const semParam = Object.keys(t.input_schema.properties ?? {}).length === 0;
      if (semParam) expect(t).not.toHaveProperty("strict");
      else expect(t.strict).toBe(true);
    }
  });
});

describe("leituras ampliadas, guia, zero UUID e zero PII (R-A5, R-A6, R-A8)", () => {
  let f: Fixture;
  let codigoViagem: string;
  let codigoCliente: string;
  let cpfTitular: string;
  const passaporteTitular = "BR987654";
  const telefoneCliente = "66998765432";
  const telefoneFornecedor = "11988887777";
  const nascimentoTitular = "1984-05-19";

  beforeEach(async () => {
    await limparBanco();
    f = await vendida();
    const [v] = await db
      .select({ seq: viagens.seq, clienteId: viagens.clienteId, clienteCodigo: clientes.codigo })
      .from(viagens)
      .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
      .where(eq(viagens.id, f.viagemId));
    codigoViagem = formatarCodigoViagem(v.clienteCodigo, v.seq);
    codigoCliente = formatarCodigoCliente(v.clienteCodigo);

    cpfTitular = cpfDeTeste();
    await db
      .update(pessoas)
      .set({ cpf: cpfTitular, passaporte: passaporteTitular, validadePassaporte: "2030-01-01", nascimento: nascimentoTitular })
      .where(eq(pessoas.clienteId, v.clienteId));
    await db.update(clientes).set({ telefone: telefoneCliente, prefQuarto: "Cama king", observacoes: `Ligar no (66) 99876-5432` }).where(eq(clientes.id, v.clienteId));

    await comSessao(f.d.id, async () => {
      await contaBancaria(f.d.id, "Itaú Principal");
      await salvarFornecedor({
        nome: "Receptivo Milano",
        tipos: ["Transfer", "Hotelaria"],
        cidade: "Milão",
        modalidade: "comissionado",
        comissaoPct: "10",
        contatoNome: "Luca",
        contatoTelefone: telefoneFornecedor,
        contatoEmail: "luca@milano.example",
        observacoes: "Plantão em italiano",
      });
      await criarTarefa(f.viagemId, {
        categoria: "transfers_passeios",
        item: "Confirmar transfer aeroporto",
        fazer: "Checar placa com motorista",
        prazo: { tipo: "dias_antes", dias: 5 },
        responsavel: { tipo: "usuario", id: f.u.id },
      });
      await criarRoteiro(f.viagemId, { idioma: "italiano", fuso: "Europe/Rome" });
      await criarComunicado({ setor: "Comercial", texto: "Cliente prefere assento na janela", passo: "Anotar no check-in" });
      await criarComunicado({ setor: "Financeiro", texto: "Conferir boleto da semana", passo: "" });
    });
  });

  it("guia_do_sistema, clientes, fornecedores, tarefas, roteiro/dailies, avisos e propostas funcionam sem UUID nem PII", async () => {
    const pedidos = provedorFalso([
      {
        parada: "tool_use",
        conteudo: [
          usoDe("g1", "guia_do_sistema", { topico: "financeiro", busca: "" }),
          usoDe("g2", "guia_do_sistema", { topico: "clientes_fornecedores", busca: "passaporte" }),
          usoDe("c1", "buscar_clientes", { busca: "Souza", aviso: "" }),
          usoDe("c2", "ficha_do_cliente", { codigo: codigoCliente }),
          usoDe("f1", "buscar_fornecedores", { busca: "Milano", tipo: "" }),
          usoDe("t1", "buscar_tarefas", { visao: "todas", situacao: "abertas", viagem: codigoViagem, responsavel: "" }),
          usoDe("r1", "consultar_roteiro_e_dailies", { viagem: codigoViagem }),
          usoDe("a1", "listar_avisos", { setor: "" }),
          usoDe("p1", "listar_propostas", {}),
        ],
      },
      { parada: "end_turn", texto: "Tudo consultado.", conteudo: [textoDe("Tudo consultado.")] },
    ]);

    const res = await comSessao(f.u.id, () => conversar([{ de: "eu", texto: "Mostra tudo do cliente e viagem" }]));
    expect(res).toMatchObject({ ok: true, texto: "Tudo consultado." });

    const allResults = pedidos[1].mensagens[pedidos[1].mensagens.length - 1].content as unknown as ToolRes[];
    expect(allResults).toHaveLength(9);

    for (const r of allResults) {
      expect(r.is_error).toBeUndefined();
      // R-A6: zero UUID
      expect(r.content).not.toMatch(UUID_RE);
      // R-A8: zero PII
      expect(r.content).not.toContain(cpfTitular);
      expect(r.content).not.toContain(passaporteTitular);
      expect(r.content).not.toContain(telefoneCliente);
      expect(r.content).not.toContain(telefoneFornecedor);
      expect(r.content).not.toContain(nascimentoTitular);
      expect(r.content).not.toContain("19/05/1984");
    }

    // Consultor não vê guia do financeiro
    expect(JSON.parse(resultadoDe(pedidos[1], 0).content).entradas).toEqual([]);
    // Consultor vê guia de passaporte
    expect(JSON.parse(resultadoDe(pedidos[1], 1).content).entradas.length).toBeGreaterThan(0);
    // Ficha do cliente traz booleanos de documento e observação mascarada
    const ficha = JSON.parse(resultadoDe(pedidos[1], 3).content);
    expect(ficha.codigo).toBe(codigoCliente);
    expect(ficha.preferencias.quarto).toBe("Cama king");
    expect(ficha.observacoes).toContain("[TELEFONE]");
    expect(ficha.pessoas[0]).toMatchObject({ temCpf: true, temPassaporte: true, validadePassaporte: "2030-01-01" });
    expect(ficha.pessoas[0].cpf).toBeUndefined();
    expect(ficha.pessoas[0].passaporte).toBeUndefined();

    // Fornecedor sem telefone
    const forn = JSON.parse(resultadoDe(pedidos[1], 4).content);
    expect(forn.fornecedores[0].nome).toBe("Receptivo Milano");
    expect(forn.fornecedores[0].contatoEmail).toBe("luca@milano.example");
    expect(forn.fornecedores[0].contatoTelefone).toBeUndefined();

    // Tarefas incluem ordem
    const tafs = JSON.parse(resultadoDe(pedidos[1], 5).content);
    expect(tafs.total).toBeGreaterThan(0);
    expect(typeof tafs.tarefas[0].ordem).toBe("number");

    // Roteiro e dailies
    const rd = JSON.parse(resultadoDe(pedidos[1], 6).content);
    expect(rd.roteiro.idioma).toBe("Italiano");
    expect(rd.totalDailies).toBeGreaterThan(0);

    // Avisos do consultor: vê comunicado Comercial, NÃO vê comunicado Financeiro
    const av = JSON.parse(resultadoDe(pedidos[1], 7).content);
    expect(av.comunicados.some((c: { texto: string }) => c.texto.includes("janela"))).toBe(true);
    expect(av.comunicados.some((c: { texto: string }) => c.texto.includes("boleto"))).toBe(false);

    // Propostas (Consultor não recebe dados financeiros: sem valorAoCliente, forma nem conferidaPeloFinanceiro)
    const propRes = resultadoDe(pedidos[1], 8);
    const props = JSON.parse(propRes.content);
    expect(props.total).toBe(1);
    expect(props.propostas[0].codigo).toBe(codigoViagem);
    expect(props.propostas[0].valorAoCliente).toBeUndefined();
    expect(props.propostas[0].forma).toBeUndefined();
    expect(props.propostas[0].conferidaPeloFinanceiro).toBeUndefined();
    expect(propRes.content).not.toMatch(/valorAoCliente|conferidaPeloFinanceiro|R\$|Boleto/i);
  });

  it("listar_propostas: Consultor e Operacional não recebem dados financeiros; Diretor e Financeiro recebem", async () => {
    const op = await criarUsuarioTeste("operacional");
    for (const u of [f.u, op]) {
      const pedidos = provedorFalso([
        { parada: "tool_use", conteudo: [usoDe("p1", "listar_propostas", {})] },
        { parada: "end_turn", texto: "Ok.", conteudo: [textoDe("Ok.")] },
      ]);
      await comSessao(u.id, () => conversar([{ de: "eu", texto: "Liste as propostas" }]));
      const r = resultadoDe(pedidos[1], 0);
      expect(r.is_error).toBeUndefined();
      const dados = JSON.parse(r.content);
      expect(dados.total).toBe(1);
      expect(Object.keys(dados.propostas[0]).sort()).toEqual([
        "cliente",
        "codigo",
        "consultor",
        "destino",
        "estado",
        "fim",
        "inicio",
        "notaCliente",
        "passageiros",
        "versao",
      ]);
      expect(r.content).not.toMatch(/valorAoCliente|"forma"|conferidaPeloFinanceiro|R\$|Boleto/i);
    }

    for (const u of [f.fin, f.d]) {
      const pedidos = provedorFalso([
        { parada: "tool_use", conteudo: [usoDe("p1", "listar_propostas", {})] },
        { parada: "end_turn", texto: "Ok.", conteudo: [textoDe("Ok.")] },
      ]);
      await comSessao(u.id, () => conversar([{ de: "eu", texto: "Liste as propostas" }]));
      const r = resultadoDe(pedidos[1], 0);
      const dados = JSON.parse(r.content);
      expect(dados.propostas[0]).toMatchObject({
        codigo: codigoViagem,
        forma: expect.stringMatching(/Boleto/i),
        valorAoCliente: expect.stringMatching(/^R\$ /),
        conferidaPeloFinanceiro: true,
      });
    }
  });

  it("consultar_lancamentos: datas parciais respeitam o intervalo do mês (não colapsam para 1 dia)", async () => {
    const hoje = hojeEmCuiaba();
    const [ano, mes] = hoje.split("-").map(Number);
    const prefixoMes = hoje.slice(0, 8);
    const fimMesAtual = new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);

    // Ajusta as 2 parcelas da fixture para os dias 02 e 15 do mês atual.
    await db.update(parcelasReceber).set({ vencimento: `${prefixoMes}02` }).where(eq(parcelasReceber.id, f.parcelas[0].id));
    await db.update(parcelasReceber).set({ vencimento: `${prefixoMes}15` }).where(eq(parcelasReceber.id, f.parcelas[1].id));

    const pedidos = provedorFalso([
      {
        parada: "tool_use",
        conteudo: [
          usoDe("l1", "consultar_lancamentos", { lado: "receber", situacao: "", de: `${prefixoMes}01`, ate: "", busca: "" }),
          usoDe("l2", "consultar_lancamentos", { lado: "receber", situacao: "", de: "", ate: `${prefixoMes}10`, busca: "" }),
          usoDe("l3", "consultar_lancamentos", { lado: "receber", situacao: "", de: "2027-03-05", ate: "", busca: "" }),
          usoDe("l4", "consultar_lancamentos", { lado: "receber", situacao: "", de: "2027-03-20", ate: "2027-03-10", busca: "" }),
        ],
      },
      { parada: "end_turn", texto: "Ok.", conteudo: [textoDe("Ok.")] },
    ]);

    await comSessao(f.d.id, () => conversar([{ de: "eu", texto: "Confira os lançamentos" }]));

    const r1 = JSON.parse(resultadoDe(pedidos[1], 0).content);
    expect(r1.periodo).toEqual({ de: `${prefixoMes}01`, ate: fimMesAtual });
    expect(r1.totalLinhas).toBe(2);
    expect(r1.linhas.map((l: { vencimento: string }) => l.vencimento).sort()).toEqual([`${prefixoMes}02`, `${prefixoMes}15`]);

    const r2 = JSON.parse(resultadoDe(pedidos[1], 1).content);
    expect(r2.periodo).toEqual({ de: `${prefixoMes}01`, ate: `${prefixoMes}10` });
    expect(r2.totalLinhas).toBe(1);
    expect(r2.linhas[0].vencimento).toBe(`${prefixoMes}02`);

    const r3 = JSON.parse(resultadoDe(pedidos[1], 2).content);
    expect(r3.periodo).toEqual({ de: "2027-03-05", ate: "2027-03-31" });

    const r4 = resultadoDe(pedidos[1], 3);
    expect(r4.is_error).toBe(true);
    expect(r4.content).toMatch(/anterior/i);
  });

  it("consultar_faturas_e_notas: localiza faturas canceladas por filtro situacao e por busca de número", async () => {
    const emitida = await comSessao(f.fin.id, () => emitirFatura(f.vendaId));
    if (!emitida.ok) throw new Error(emitida.erro);
    const [fatDb] = await db.select().from(faturas).where(eq(faturas.numero, emitida.numero));
    const canc = await comSessao(f.fin.id, () => cancelarFatura(fatDb.id, "Correção de razão social solicitada"));
    if (!canc.ok) throw new Error(canc.erro);

    const pedidos = provedorFalso([
      {
        parada: "tool_use",
        conteudo: [
          usoDe("f1", "consultar_faturas_e_notas", { visao: "faturas", busca: "", situacao: "canceladas" }),
          usoDe("f2", "consultar_faturas_e_notas", { visao: "faturas", busca: String(emitida.numero), situacao: "" }),
          usoDe("f3", "consultar_faturas_e_notas", { visao: "faturas", busca: "", situacao: "emitidas" }),
        ],
      },
      { parada: "end_turn", texto: "Ok.", conteudo: [textoDe("Ok.")] },
    ]);

    await comSessao(f.fin.id, () => conversar([{ de: "eu", texto: "Cadê a fatura cancelada?" }]));

    const r1Raw = resultadoDe(pedidos[1], 0);
    expect(r1Raw.is_error).toBeUndefined();
    expect(r1Raw.content).not.toMatch(UUID_RE);
    expect(r1Raw.content).not.toContain("529.982.247-25");
    const r1 = JSON.parse(r1Raw.content);
    expect(r1.total).toBe(1);
    expect(r1.faturas[0]).toMatchObject({
      numero: emitida.numero,
      cancelada: true,
      canceladaEm: expect.stringMatching(/^\d{2}\/\d{2}\/\d{4}$/),
      motivoCancelamento: "Correção de razão social solicitada",
    });

    // Busca por número com situacao "" encontra a fatura cancelada (histórico).
    const r2 = JSON.parse(resultadoDe(pedidos[1], 1).content);
    expect(r2.situacao).toBe("todas");
    expect(r2.total).toBe(1);
    expect(r2.faturas[0]).toMatchObject({ numero: emitida.numero, cancelada: true });

    // Filtro explícito "emitidas" exclui a cancelada.
    const r3 = JSON.parse(resultadoDe(pedidos[1], 2).content);
    expect(r3.total).toBe(0);
  });

  it("consultar_roteiro_e_dailies: inclui cidade por dia do roteiro e distingue programadoParaEnviarEm de enviadoEm", async () => {
    const [rotDb] = await db.select().from(roteiros).where(eq(roteiros.viagemId, f.viagemId));
    const conteudoComHotel = {
      ...rotDb.conteudo,
      hoteis: [
        {
          cidade: "Florença",
          nome: "Hotel Savoy",
          entrada: "2027-08-14",
          saida: "2027-08-17",
          horaCheckin: "15:00",
          horaCheckout: "11:00",
          mapa: null,
        },
      ],
    };
    const salvou = await comSessao(f.u.id, () =>
      salvarRoteiro(
        rotDb.id,
        { idioma: rotDb.idioma, fuso: rotDb.fuso, abertura: rotDb.abertura, conteudo: conteudoComHotel },
        rotDb.atualizadoEm.toISOString(),
      ),
    );
    if (!salvou.ok) throw new Error(salvou.erro);

    // Gera e envia o daily do primeiro dia (2027-08-14); o segundo dia (2027-08-15) segue pendente.
    const g = await comSessao(f.u.id, () => gerarDaily(rotDb.id, "2027-08-14"));
    if (!g.ok) throw new Error(g.erro);
    const [d1] = await db.select().from(dailies).where(eq(dailies.data, "2027-08-14"));
    const env = await comSessao(f.u.id, () => marcarEnviado(d1.id));
    if (!env.ok) throw new Error(env.erro);

    const pedidos = provedorFalso([
      { parada: "tool_use", conteudo: [usoDe("rd1", "consultar_roteiro_e_dailies", { viagem: codigoViagem })] },
      { parada: "end_turn", texto: "Ok.", conteudo: [textoDe("Ok.")] },
    ]);
    await comSessao(f.u.id, () => conversar([{ de: "eu", texto: "Quando o primeiro daily foi enviado?" }]));

    const rd = JSON.parse(resultadoDe(pedidos[1], 0).content);
    expect(rd.roteiro.dias[0]).toMatchObject({ data: "2027-08-14", cidade: "Florença" });
    expect(rd.dailies[0]).toMatchObject({
      data: "2027-08-14",
      cidade: "Florença",
      programadoParaEnviarEm: "2027-08-13",
      enviadoEm: expect.stringMatching(/^\d{2}\/\d{2}\/\d{4}$/),
      enviadoPor: "Teste consultor",
    });
    expect(rd.dailies[0].enviarEm).toBeUndefined();
    expect(rd.dailies[1]).toMatchObject({
      data: "2027-08-15",
      cidade: "Florença",
      programadoParaEnviarEm: "2027-08-14",
      enviadoEm: null,
      enviadoPor: null,
    });
  });

  it("defesa em profundidade: consultor e fin_operacional não conseguem executar ferramentas restritas diretamente", async () => {
    const finOp = await criarUsuarioTeste("fin_operacional");
    const finEst = await criarUsuarioTeste("fin_estrategico");

    const uCons = (await usuarioAtivoPorId(f.u.id))!;
    const uFinOp = (await usuarioAtivoPorId(finOp.id))!;
    const uFinEst = (await usuarioAtivoPorId(finEst.id))!;

    await comSessao(f.u.id, async () => {
      const conhecidos = await conhecidosDoSistema();
      const ctx = { usuario: uCons, conhecidos, buscar: fetch, prazoAte: Date.now() + 60_000 };
      const r1 = await executarFerramenta("consultar_caixa", {}, ctx);
      expect(r1).toEqual({ conteudo: "Sem permissão para esta consulta.", erro: true });
      const r2 = await executarFerramenta("visao_geral_gestao", { periodo: "mes", incluirDre: false }, ctx);
      expect(r2).toEqual({ conteudo: "Sem permissão para esta consulta.", erro: true });
      const r3 = await executarFerramenta("pedidos_de_aprovacao", {}, ctx);
      expect(r3).toEqual({ conteudo: "Sem permissão para esta consulta.", erro: true });
    });

    await comSessao(finOp.id, async () => {
      const conhecidos = await conhecidosDoSistema();
      const ctx = { usuario: uFinOp, conhecidos, buscar: fetch, prazoAte: Date.now() + 60_000 };
      expect((await executarFerramenta("consultar_caixa", {}, ctx)).erro).toBe(false);
      expect(await executarFerramenta("visao_geral_gestao", { periodo: "mes", incluirDre: false }, ctx)).toEqual({
        conteudo: "Sem permissão para esta consulta.",
        erro: true,
      });
      expect(await executarFerramenta("pedidos_de_aprovacao", {}, ctx)).toEqual({
        conteudo: "Sem permissão para esta consulta.",
        erro: true,
      });
    });

    await comSessao(finEst.id, async () => {
      const conhecidos = await conhecidosDoSistema();
      const ctx = { usuario: uFinEst, conhecidos, buscar: fetch, prazoAte: Date.now() + 60_000 };
      expect((await executarFerramenta("visao_geral_gestao", { periodo: "mes", incluirDre: true }, ctx)).erro).toBe(false);
      expect(await executarFerramenta("pedidos_de_aprovacao", {}, ctx)).toEqual({
        conteudo: "Sem permissão para esta consulta.",
        erro: true,
      });
    });
  });

  it("diretor consulta todas as ferramentas financeiras, visão geral com DRE e aprovações sem UUID", async () => {
    const pedidos = provedorFalso([
      {
        parada: "tool_use",
        conteudo: [
          usoDe("l1", "consultar_lancamentos", { lado: "todos", situacao: "", de: "", ate: "", busca: "" }),
          usoDe("cx", "consultar_caixa", {}),
          usoDe("ft", "consultar_faturas_e_notas", { visao: "a_faturar", busca: "", situacao: "" }),
          usoDe("rm", "consultar_reembolsos_e_negociacoes", { visao: "reembolsos_abertos" }),
          usoDe("es", "consultar_estoque_e_cartoes", { visao: "estoque" }),
          usoDe("vg", "visao_geral_gestao", { periodo: "ano", incluirDre: true }),
          usoDe("ap", "pedidos_de_aprovacao", {}),
        ],
      },
      { parada: "end_turn", texto: "Resumo pronto.", conteudo: [textoDe("Resumo pronto.")] },
    ]);

    const res = await comSessao(f.d.id, () => conversar([{ de: "eu", texto: "Me dê o panorama financeiro" }]));
    expect(res).toMatchObject({ ok: true, texto: "Resumo pronto." });

    const allResults = pedidos[1].mensagens[pedidos[1].mensagens.length - 1].content as unknown as ToolRes[];
    expect(allResults).toHaveLength(7);
    for (const r of allResults) {
      expect(r.is_error).toBeUndefined();
      expect(r.content).not.toMatch(UUID_RE);
    }

    const caixa = JSON.parse(resultadoDe(pedidos[1], 1).content);
    expect(caixa.contas.some((c: { nome: string }) => c.nome === "Itaú Principal")).toBe(true);

    const vg = JSON.parse(resultadoDe(pedidos[1], 5).content);
    expect(vg.dre).toBeDefined();
    expect(vg.viagensVendidas).toBeGreaterThanOrEqual(1);

    const ap = JSON.parse(resultadoDe(pedidos[1], 6).content);
    expect(ap.totalDecididos30d).toBeGreaterThanOrEqual(1);
  });

  it("guia_do_sistema adapta drive_chat ao estado do Google Drive (sem clipe quando desativado)", async () => {
    const pSem = provedorFalso([
      { parada: "tool_use", conteudo: [usoDe("g1", "guia_do_sistema", { topico: "drive_chat", busca: "" })] },
      { parada: "end_turn", texto: "Ok.", conteudo: [textoDe("Ok.")] },
    ]);
    await comSessao(f.u.id, () => conversar([{ de: "eu", texto: "Como uso o chat?" }]));
    const semDrive = resultadoDe(pSem[1], 0).content;
    expect(semDrive).not.toContain("clique no ícone de clipe");
    expect(semDrive).toMatch(/quando a integração do Google Drive está ativada/i);

    vi.stubEnv("GOOGLE_SA_EMAIL", "bot@teste.iam.gserviceaccount.com");
    vi.stubEnv("GOOGLE_SA_CHAVE", "chave-falsa");
    vi.stubEnv("GOOGLE_DRIVE_PASTA_RAIZ_ID", "pasta-raiz-teste");
    const pCom = provedorFalso([
      { parada: "tool_use", conteudo: [usoDe("g1", "guia_do_sistema", { topico: "drive_chat", busca: "" })] },
      { parada: "end_turn", texto: "Ok.", conteudo: [textoDe("Ok.")] },
    ]);
    await comSessao(f.u.id, () => conversar([{ de: "eu", texto: "Como envio arquivo?" }]));
    expect(resultadoDe(pCom[1], 0).content).toContain("clique no ícone de clipe");
  });

  it("guia_do_sistema com \"todos\" e sem busca: o modelo recebe o índice e o aviso; o prompt cita os módulos que só se explicam", async () => {
    const p = provedorFalso([
      { parada: "tool_use", conteudo: [usoDe("g1", "guia_do_sistema", { topico: "todos", busca: "" })] },
      { parada: "end_turn", texto: "Ok.", conteudo: [textoDe("Ok.")] },
    ]);
    await comSessao(f.u.id, () => conversar([{ de: "eu", texto: "O que o sistema faz?" }]));
    const r = JSON.parse(resultadoDe(p[1], 0).content);
    expect(r.entradas).toEqual([]);
    expect(r.indice.length).toBeGreaterThan(8);
    expect(r.aviso).toMatch(/tópico/);
    expect(p[0].sistema).toMatch(/reservas da operadora/i);
    expect(p[0].sistema).toMatch(/pesquisas? de hotéis/i);
    expect(p[0].sistema).toMatch(/uma palavra só/i);
    expect(p[0].sistema).not.toMatch(/não chegam até você/i);
  });

  it("perfil somente roteiros continua bloqueado no chat", async () => {
    const rot = await criarUsuarioTeste("roteiros");
    provedorFalso([{ parada: "end_turn", texto: "Oi", conteudo: [textoDe("Oi")] }]);
    const r = await comSessao(rot.id, () => conversar([{ de: "eu", texto: "Oi" }]));
    expect(r).toEqual({ ok: false, erro: "Sem permissão" });
  });
});

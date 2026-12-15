import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/server/supabase", async () => (await import("../helpers/db")).mockSupabase());
import { formatarCodigoCliente } from "@/domain/clientes";
import { formatarCodigoViagem } from "@/domain/viagens";
import { enviarParaAprovacao, aprovar } from "@/server/actions/aprovacoes";
import { criarComunicado, resolverComunicado } from "@/server/actions/avisos";
import { conversar } from "@/server/actions/chat";
import { cancelarAcaoChat, confirmarAcaoChat } from "@/server/actions/chat-acoes";
import { marcarEnviado } from "@/server/actions/dailies";
import { criarRoteiro } from "@/server/actions/roteiros";
import { concluirTarefa, criarTarefa } from "@/server/actions/tarefas";
import { criarOrcamento, salvarCotacao, salvarItem } from "@/server/actions/viagens";
import { db } from "@/server/db/client";
import {
  auditoria,
  avisosComunicados,
  chatAcoes,
  clientes,
  dailies,
  fornecedores,
  itensViagem,
  negociacoes,
  pessoas,
  tarefas,
  viagens,
} from "@/server/db/schema";
import { MSG_PROPOSTA_REGISTRADA } from "@/server/ia/acoes";
import { definirProvedorIAParaTestes, type PedidoIA, type ProvedorIA, type RespostaIA } from "@/server/integracoes/ia";
import { comSessao, criarUsuarioTeste, limparBanco } from "../helpers/db";
import { fornecedorPadrao, vendida, type Fixture } from "../helpers/venda";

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

async function proporViaChat(uid: string, name: string, input: Record<string, unknown>) {
  const pedidos = provedorFalso([
    { parada: "tool_use", conteudo: [usoDe("a1", name, input)] },
    { parada: "end_turn", texto: "Confirme na tela.", conteudo: [textoDe("Confirme na tela.")] },
  ]);
  const res = await comSessao(uid, () => conversar([{ de: "eu", texto: "Execute a ação pedida" }]));
  return { res, pedidos };
}

/** Exige resposta ok com 1 proposta e devolve o id dela (para TS narrowing limpo nos testes). */
function idDaProposta(r: Awaited<ReturnType<typeof conversar>>): string {
  expect(r.ok).toBe(true);
  if (!r.ok) throw new Error(r.erro);
  expect(r.propostas).toHaveLength(1);
  return r.propostas[0].id;
}

describe("ações do sistema pelo chat (11 ações, atomicidade, concorrência e segurança)", () => {
  let f: Fixture;
  let codigoVendida: string;
  let codigoCliente: string;
  let clienteId: string;
  let inicioVendida: string;

  beforeEach(async () => {
    await limparBanco();
    f = await vendida();
    const [v] = await db
      .select({
        seq: viagens.seq,
        inicio: viagens.inicio,
        clienteId: viagens.clienteId,
        clienteCodigo: clientes.codigo,
      })
      .from(viagens)
      .innerJoin(clientes, eq(clientes.id, viagens.clienteId))
      .where(eq(viagens.id, f.viagemId));
    codigoVendida = formatarCodigoViagem(v.clienteCodigo, v.seq);
    codigoCliente = formatarCodigoCliente(v.clienteCodigo);
    clienteId = v.clienteId;
    inicioVendida = v.inicio;
  });

  it("Operação: criar tarefa, atribuir tarefa e concluir tarefa (com auditoria e link interno, mesmo sem Drive)", async () => {
    // 1) Criar tarefa
    const p1 = await proporViaChat(f.u.id, "sistema_criar_tarefa", {
      viagem: codigoVendida,
      categoria: "transfers_passeios",
      item: "Confirmar motorista em Roma",
      fazer: "Pedir placa e telefone no voucher",
      prazoData: "2027-08-10",
      prazoDiasAntes: null,
      dia: "",
      responsavel: "Teste consultor",
      observacao: "",
    });
    const id1 = idDaProposta(p1.res);
    expect(resultadoDe(p1.pedidos[1]).content).toBe(MSG_PROPOSTA_REGISTRADA);

    // Nada criado no banco antes de confirmar!
    const antesConfirmar = await db
      .select()
      .from(tarefas)
      .where(and(eq(tarefas.viagemId, f.viagemId), eq(tarefas.item, "Confirmar motorista em Roma")));
    expect(antesConfirmar).toHaveLength(0);

    const exec1 = await comSessao(f.u.id, () => confirmarAcaoChat(id1));
    expect(exec1).toMatchObject({ ok: true, link: `/viagens/${f.viagemId}/tarefas` });

    const [criada] = await db
      .select()
      .from(tarefas)
      .where(and(eq(tarefas.viagemId, f.viagemId), eq(tarefas.item, "Confirmar motorista em Roma")));
    expect(criada).toBeDefined();
    expect(criada.responsavelId).toBe(f.u.id);
    expect(criada.prazoData).toBe("2027-08-10");

    // Auditoria gravada tanto em tarefas quanto em chat_acoes
    const auds = await db.select().from(auditoria).where(eq(auditoria.registroId, id1));
    expect(auds).toHaveLength(1);
    expect(auds[0].tabela).toBe("chat_acoes");

    // 2) Atribuir tarefa (trocar para Customer Care e prazo 3 dias antes)
    const p2 = await proporViaChat(f.u.id, "sistema_atribuir_tarefa", {
      viagem: codigoVendida,
      ordem: criada.ordem,
      alterarResponsavel: true,
      responsavel: "customer_care",
      alterarPrazo: true,
      prazoData: "",
      prazoDiasAntes: 3,
    });
    const id2 = idDaProposta(p2.res);
    const exec2 = await comSessao(f.u.id, () => confirmarAcaoChat(id2));
    expect(exec2).toMatchObject({ ok: true, link: `/viagens/${f.viagemId}/tarefas` });

    const [atribuida] = await db.select().from(tarefas).where(eq(tarefas.id, criada.id));
    expect(atribuida.customerCare).toBe(true);
    expect(atribuida.responsavelId).toBeNull();
    expect(atribuida.prazoTipo).toBe("dias_antes");
    expect(atribuida.prazoDias).toBe(3);

    // 3) Concluir tarefa
    const p3 = await proporViaChat(f.u.id, "sistema_concluir_tarefa", {
      viagem: codigoVendida,
      ordem: criada.ordem,
    });
    const id3 = idDaProposta(p3.res);
    const exec3 = await comSessao(f.u.id, () => confirmarAcaoChat(id3));
    expect(exec3).toMatchObject({ ok: true, link: `/viagens/${f.viagemId}/tarefas` });

    const [concluida] = await db.select().from(tarefas).where(eq(tarefas.id, criada.id));
    expect(concluida.concluidaEm).not.toBeNull();
    expect(concluida.concluidaPor).toBe(f.u.id);
  });

  it("Operação: gerar daily e marcar daily como revisado e enviado", async () => {
    await comSessao(f.u.id, () => criarRoteiro(f.viagemId, { idioma: "italiano", fuso: "Europe/Rome" }));

    const pGerar = await proporViaChat(f.u.id, "sistema_gerar_daily", {
      viagem: codigoVendida,
      data: inicioVendida,
    });
    const idGerar = idDaProposta(pGerar.res);
    const eGerar = await comSessao(f.u.id, () => confirmarAcaoChat(idGerar));
    expect(eGerar).toMatchObject({ ok: true, link: `/viagens/${f.viagemId}/dailies` });

    const [d1] = await db.select().from(dailies).where(eq(dailies.data, inicioVendida));
    expect(d1.estado).toBe("gerado");
    expect(d1.texto).toBeTruthy();

    // Marcar revisado
    const pRev = await proporViaChat(f.u.id, "sistema_marcar_daily", {
      viagem: codigoVendida,
      data: inicioVendida,
      estado: "revisado",
    });
    const idRev = idDaProposta(pRev.res);
    expect(await comSessao(f.u.id, () => confirmarAcaoChat(idRev))).toMatchObject({ ok: true });
    expect((await db.select().from(dailies).where(eq(dailies.id, d1.id)))[0].estado).toBe("revisado");

    // Marcar enviado
    const pEnv = await proporViaChat(f.u.id, "sistema_marcar_daily", {
      viagem: codigoVendida,
      data: inicioVendida,
      estado: "enviado",
    });
    const idEnv = idDaProposta(pEnv.res);
    expect(await comSessao(f.u.id, () => confirmarAcaoChat(idEnv))).toMatchObject({ ok: true });
    expect((await db.select().from(dailies).where(eq(dailies.id, d1.id)))[0].estado).toBe("enviado");
  });

  it("Operação: criar comunicado e resolver comunicado", async () => {
    const pCriar = await proporViaChat(f.u.id, "sistema_criar_comunicado", {
      setor: "Operacional",
      texto: "Voo da família Souza antecipado em 2 horas",
      passo: "Avisar o receptivo de Roma",
    });
    const idCriar = idDaProposta(pCriar.res);
    expect(await db.select().from(avisosComunicados)).toHaveLength(0);

    const eCriar = await comSessao(f.u.id, () => confirmarAcaoChat(idCriar));
    expect(eCriar).toMatchObject({ ok: true, link: "/avisos" });

    const [com] = await db.select().from(avisosComunicados);
    expect(com.setor).toBe("Operacional");
    expect(com.resolvidoEm).toBeNull();

    const pRes = await proporViaChat(f.u.id, "sistema_resolver_comunicado", {
      setor: "Operacional",
      trecho: "antecipado em 2 horas",
    });
    const idRes = idDaProposta(pRes.res);

    const eRes = await comSessao(f.u.id, () => confirmarAcaoChat(idRes));
    expect(eRes).toMatchObject({ ok: true, link: "/avisos" });

    const [resolvido] = await db.select().from(avisosComunicados).where(eq(avisosComunicados.id, com.id));
    expect(resolvido.resolvidoEm).not.toBeNull();
    expect(resolvido.resolvidoPor).toBe(f.u.id);
  });

  it("Comercial: criar viagem, adicionar serviço, criar fornecedor e registrar negociação (pré-venda e pós-venda)", async () => {
    // 1) Criar viagem para cliente existente
    const pViagem = await proporViaChat(f.u.id, "sistema_criar_viagem", {
      cliente: codigoCliente,
      destino: "Japão",
      inicio: "2027-10-01",
      fim: "2027-10-14",
      passageiros: ["todos"],
      internacional: true,
      observacoes: "Roteiro gastronômico",
    });
    const idViagem = idDaProposta(pViagem.res);
    const eViagem = await comSessao(f.u.id, () => confirmarAcaoChat(idViagem));
    expect(eViagem.ok).toBe(true);
    if (!eViagem.ok) return;
    expect(eViagem.link).toMatch(/^\/viagens\/[0-9a-f-]+$/);
    const novaViagemId = eViagem.link!.replace("/viagens/", "");
    const [novaV] = await db.select().from(viagens).where(eq(viagens.id, novaViagemId));
    expect(novaV.destino).toBe("Japão");
    const codigoNova = formatarCodigoViagem(
      (await db.select({ codigo: clientes.codigo }).from(clientes).where(eq(clientes.id, clienteId)))[0].codigo,
      novaV.seq,
    );

    // 2) Adicionar serviço na nova viagem (em_edicao)
    const pServ = await proporViaChat(f.u.id, "sistema_adicionar_servico", {
      viagem: codigoNova,
      tipo: "Hotelaria",
      servico: "Aman Tokyo",
      cidade: "Tóquio",
      checkin: "2027-10-01",
      checkout: "2027-10-06",
      diarias: 5,
    });
    const idServ = idDaProposta(pServ.res);
    const eServ = await comSessao(f.u.id, () => confirmarAcaoChat(idServ));
    expect(eServ).toMatchObject({ ok: true, link: `/viagens/${novaViagemId}` });

    const itens = await db.select().from(itensViagem).where(and(eq(itensViagem.viagemId, novaViagemId), isNull(itensViagem.excluidoEm)));
    const aman = itens.find((i) => i.servico === "Aman Tokyo" && !i.automatico);
    expect(aman).toBeDefined();
    expect(aman?.cidade).toBe("Tóquio");
    expect(aman?.diarias).toBe(5);

    // 3) Criar fornecedor
    const pForn = await proporViaChat(f.u.id, "sistema_criar_fornecedor", {
      nome: "Concierge Kyoto",
      tipos: ["Transfer", "Passeio guiado"],
      cidade: "Kyoto",
      modalidade: "net",
      comissaoPct: "",
      tarifaFixa: "250,00",
      contatoNome: "Kenji",
      contatoEmail: "kenji@kyoto.example",
      observacoes: "Atendimento em inglês",
    });
    const idForn = idDaProposta(pForn.res);
    const eForn = await comSessao(f.u.id, () => confirmarAcaoChat(idForn));
    expect(eForn.ok).toBe(true);
    if (!eForn.ok) return;
    expect(eForn.link).toMatch(/^\/fornecedores\/[0-9a-f-]+$/);
    const [fornCriado] = await db.select().from(fornecedores).where(eq(fornecedores.nome, "Concierge Kyoto"));
    expect(fornCriado.tarifaFixa).toBe(25000n);
    expect(fornCriado.contatoTelefone).toBeNull();

    // 4a) Registrar negociação em viagem APROVADA (pré-venda → volta para em_edicao)
    const fornId = await fornecedorPadrao(f.u.id);
    const itemAman = itens.find((i) => i.servico === "Aman Tokyo")!;
    const envio = await comSessao(f.u.id, async () => {
      await salvarCotacao(itemAman.id, { valor: "20000,00", moeda: "BRL", fornecedorId: fornId });
      return enviarParaAprovacao(novaViagemId, { forma: { tipo: "pix", parcelas: 1 }, alteracao: "Primeira versão" });
    });
    if (!envio.ok) throw new Error(envio.erro);
    const ap = await comSessao(f.d.id, () => aprovar(envio.id));
    if (!ap.ok) throw new Error(ap.erro);

    const pNegPre = await proporViaChat(f.u.id, "sistema_registrar_negociacao", {
      viagem: codigoNova,
      motivo: "Cliente pediu incluir 2 noites em Osaka",
    });
    const idNegPre = idDaProposta(pNegPre.res);
    expect(await comSessao(f.u.id, () => confirmarAcaoChat(idNegPre))).toMatchObject({ ok: true });
    const [vAposNegPre] = await db.select().from(viagens).where(eq(viagens.id, novaViagemId));
    expect(vAposNegPre.status).toBe("em_edicao");
    expect(vAposNegPre.notaCliente).toBe("Cliente pediu incluir 2 noites em Osaka");

    // 4b) Registrar negociação em viagem VENDIDA (pós-venda → abre negociação V2)
    const pNegPos = await proporViaChat(f.u.id, "sistema_registrar_negociacao", {
      viagem: codigoVendida,
      motivo: "Cliente quer upgrade para suíte em Roma",
    });
    const idNegPos = idDaProposta(pNegPos.res);
    expect(await comSessao(f.u.id, () => confirmarAcaoChat(idNegPos))).toMatchObject({ ok: true });
    const negs = await db.select().from(negociacoes).where(eq(negociacoes.viagemId, f.viagemId));
    expect(negs).toHaveLength(1);
    expect(negs[0].situacao).toBe("aberta");
  });

  it("concorrência: duas confirmações simultâneas da mesma proposta executam apenas uma vez", async () => {
    const p = await proporViaChat(f.u.id, "sistema_criar_comunicado", {
      setor: "Geral",
      texto: "Reunião semanal sexta às 9h",
      passo: "",
    });
    const id = idDaProposta(p.res);

    const [r1, r2] = await Promise.all([
      comSessao(f.u.id, () => confirmarAcaoChat(id)),
      comSessao(f.u.id, () => confirmarAcaoChat(id)),
    ]);

    const okCount = [r1, r2].filter((r) => r.ok).length;
    const failCount = [r1, r2].filter((r) => !r.ok).length;
    expect(okCount).toBe(1);
    expect(failCount).toBe(1);
    expect(await db.select().from(avisosComunicados)).toHaveLength(1);
  });

  it("mudança de estado entre proposta e confirmação fecha como falhou sem mutar o domínio", async () => {
    const tRes = await comSessao(f.u.id, () =>
      criarTarefa(f.viagemId, { categoria: "conferir", item: "Checar voucher", fazer: "", prazo: null, responsavel: null }),
    );
    if (!tRes.ok) throw new Error(tRes.erro);
    const [tDb] = await db.select().from(tarefas).where(eq(tarefas.id, tRes.id));

    // Propõe concluir
    const p = await proporViaChat(f.u.id, "sistema_concluir_tarefa", { viagem: codigoVendida, ordem: tDb.ordem });
    const idTaf = idDaProposta(p.res);

    // Outra pessoa conclui pela tela antes de confirmar no chat
    await comSessao(f.d.id, () => concluirTarefa(tDb.id));

    const exec = await comSessao(f.u.id, () => confirmarAcaoChat(idTaf));
    expect(exec.ok).toBe(false);
    if (!exec.ok) expect(exec.erro).toMatch(/já concluída/i);
    const [acaoDb] = await db.select().from(chatAcoes).where(eq(chatAcoes.id, idTaf));
    expect(acaoDb.situacao).toBe("falhou");

    // Comunicado resolvido antes de confirmar
    await comSessao(f.u.id, () => criarComunicado({ setor: "Geral", texto: "Aviso passageiro 12345", passo: "" }));
    const [com] = await db.select().from(avisosComunicados);
    const pCom = await proporViaChat(f.u.id, "sistema_resolver_comunicado", { setor: "Geral", trecho: "passageiro 12345" });
    const idCom = idDaProposta(pCom.res);
    await comSessao(f.d.id, () => resolverComunicado(com.id));
    const execCom = await comSessao(f.u.id, () => confirmarAcaoChat(idCom));
    expect(execCom.ok).toBe(false);

    // Daily marcado como enviado antes de confirmar gerar
    await comSessao(f.u.id, () => criarRoteiro(f.viagemId, { idioma: "italiano", fuso: "Europe/Rome" }));
    const pDai = await proporViaChat(f.u.id, "sistema_gerar_daily", { viagem: codigoVendida, data: inicioVendida });
    const idDai = idDaProposta(pDai.res);
    const pDai2 = await proporViaChat(f.u.id, "sistema_gerar_daily", { viagem: codigoVendida, data: inicioVendida });
    const idDai2 = idDaProposta(pDai2.res);
    await comSessao(f.u.id, () => confirmarAcaoChat(idDai2));
    const [dCriado] = await db.select().from(dailies).where(eq(dailies.data, inicioVendida));
    await comSessao(f.u.id, () => marcarEnviado(dCriado.id));
    const execDai = await comSessao(f.u.id, () => confirmarAcaoChat(idDai));
    expect(execDai.ok).toBe(false);
  });

  it("cancelar, expirar e confirmar proposta de outro usuário não executam nada", async () => {
    const outro = await criarUsuarioTeste("operacional");
    const p = await proporViaChat(f.u.id, "sistema_criar_comunicado", {
      setor: "Geral",
      texto: "Teste de cancelamento e acesso",
      passo: "",
    });
    const id = idDaProposta(p.res);

    // Outro usuário não confirma nem cancela
    expect(await comSessao(outro.id, () => confirmarAcaoChat(id))).toEqual({ ok: false, erro: "Ação não encontrada" });
    expect(await comSessao(outro.id, () => cancelarAcaoChat(id))).toEqual({ ok: false, erro: "Ação não encontrada" });

    // Dono cancela
    expect(await comSessao(f.u.id, () => cancelarAcaoChat(id))).toEqual({ ok: true });
    expect(await comSessao(f.u.id, () => confirmarAcaoChat(id))).toEqual({ ok: false, erro: "Esta ação foi cancelada." });

    // Proposta expirada
    const pExp = await proporViaChat(f.u.id, "sistema_criar_comunicado", {
      setor: "Geral",
      texto: "Teste de expiração 15 minutos",
      passo: "",
    });
    const idExp = idDaProposta(pExp.res);
    await db
      .update(chatAcoes)
      .set({ expiraEm: new Date(Date.now() - 1000) })
      .where(eq(chatAcoes.id, idExp));
    expect(await comSessao(f.u.id, () => confirmarAcaoChat(idExp))).toEqual({
      ok: false,
      erro: "Esta ação expirou. Peça de novo.",
    });
    expect(await db.select().from(avisosComunicados)).toHaveLength(0);
  });

  it("recusa pré-condições inválidas na proposta (fornecedor duplicado, viagem em edição para tarefa, viagem vendida para serviço)", async () => {
    // Tarefa em viagem não vendida
    const ps = await db.select({ id: pessoas.id }).from(pessoas).where(eq(pessoas.clienteId, clienteId));
    const orc = await comSessao(f.u.id, () =>
      criarOrcamento({ clienteId, destino: "Chile", inicio: "2027-09-01", fim: "2027-09-07", passageiros: [ps[0].id] }),
    );
    if (!orc.ok) throw new Error(orc.erro);

    const pTaf = await proporViaChat(f.u.id, "sistema_criar_tarefa", {
      viagem: orc.codigo,
      categoria: "conferir",
      item: "Teste",
      fazer: "",
      prazoData: "",
      prazoDiasAntes: null,
      dia: "",
      responsavel: "",
      observacao: "",
    });
    expect(pTaf.res.ok && pTaf.res.propostas.length === 0).toBe(true);
    expect(resultadoDe(pTaf.pedidos[1]).is_error).toBe(true);

    // Serviço em viagem vendida sem negociação aberta
    const pServ = await proporViaChat(f.u.id, "sistema_adicionar_servico", {
      viagem: codigoVendida,
      tipo: "Transfer",
      servico: "Transfer extra",
      cidade: "Roma",
      checkin: "",
      checkout: "",
      diarias: null,
    });
    expect(pServ.res.ok && pServ.res.propostas.length === 0).toBe(true);
    expect(resultadoDe(pServ.pedidos[1]).is_error).toBe(true);

    // Fornecedor duplicado
    const [fornExistente] = await db.select({ nome: fornecedores.nome }).from(fornecedores).limit(1);
    const pDup = await proporViaChat(f.u.id, "sistema_criar_fornecedor", {
      nome: fornExistente.nome.toUpperCase(),
      tipos: ["Hotelaria"],
      cidade: "",
      modalidade: "net",
      comissaoPct: "",
      tarifaFixa: "",
      contatoNome: "",
      contatoEmail: "",
      observacoes: "",
    });
    expect(pDup.res.ok && pDup.res.propostas.length === 0).toBe(true);
    expect(resultadoDe(pDup.pedidos[1]).is_error).toBe(true);
  });
});

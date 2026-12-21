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
import { gerarDaily, marcarEnviado, marcarRevisado, salvarTextoDaily } from "@/server/actions/dailies";
import { criarRoteiro } from "@/server/actions/roteiros";
import { concluirTarefa, criarTarefa } from "@/server/actions/tarefas";
import { fecharVenda, registrarNegociacao } from "@/server/actions/vendas";
import { criarOrcamento, salvarCotacao, salvarItem } from "@/server/actions/viagens";
import { db, sql } from "@/server/db/client";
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
  roteiros,
  tarefas,
  usuarios,
  viagens,
} from "@/server/db/schema";
import { MSG_PROPOSTA_REGISTRADA } from "@/server/ia/acoes";
import { definirProvedorIAParaTestes, type PedidoIA, type ProvedorIA, type RespostaIA } from "@/server/integracoes/ia";
import { ErroIntegracao } from "@/server/integracoes/http";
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

  it("R-A8: erros de propostas de ação mascaram dados pessoais vindos do banco (tarefa concluída, usuário e passageiro)", async () => {
    // 1) Tarefa já concluída contendo telefone e CPF fictícios no título
    const tRes = await comSessao(f.u.id, () =>
      criarTarefa(f.viagemId, {
        categoria: "conferir",
        item: "Ligar (66) 99876-5432 CPF 123.456.789-09",
        fazer: "",
        prazo: null,
        responsavel: null,
      }),
    );
    if (!tRes.ok) throw new Error(tRes.erro);
    await comSessao(f.u.id, () => concluirTarefa(tRes.id));
    const [tDb] = await db.select().from(tarefas).where(eq(tarefas.id, tRes.id));

    const pConcluir = await proporViaChat(f.u.id, "sistema_concluir_tarefa", { viagem: codigoVendida, ordem: tDb.ordem });
    const errConcluir = resultadoDe(pConcluir.pedidos[1]);
    expect(errConcluir.is_error).toBe(true);
    expect(errConcluir.content).toContain("[TELEFONE]");
    expect(errConcluir.content).toContain("[CPF]");
    expect(errConcluir.content).not.toContain("99876");
    expect(errConcluir.content).not.toContain("123.456.789-09");

    // 2) Passageiro com telefone/CPF no nome em erro de resolução de sistema_criar_viagem
    await db
      .update(pessoas)
      .set({ nome: "Marcos (66) 99111-2222 123.456.789-09" })
      .where(and(eq(pessoas.clienteId, clienteId), eq(pessoas.titular, true)));
    const pViagem = await proporViaChat(f.u.id, "sistema_criar_viagem", {
      cliente: codigoCliente,
      destino: "Peru",
      inicio: "2027-11-01",
      fim: "2027-11-05",
      passageiros: ["Pessoa Inexistente"],
      internacional: true,
      observacoes: "",
    });
    const errViagem = resultadoDe(pViagem.pedidos[1]);
    expect(errViagem.is_error).toBe(true);
    expect(errViagem.content).toContain("[TELEFONE]");
    expect(errViagem.content).toContain("[CPF]");
    expect(errViagem.content).not.toContain("99111");
    expect(errViagem.content).not.toContain("123.456.789-09");

    // 3) Usuário ativo com telefone no nome em erro de resolução de responsável
    const uComTel = await criarUsuarioTeste("operacional");
    await db.update(usuarios).set({ nome: "Carlos (11) 98888-7777" }).where(eq(usuarios.id, uComTel.id));
    const pResp = await proporViaChat(f.u.id, "sistema_criar_tarefa", {
      viagem: codigoVendida,
      categoria: "conferir",
      item: "Checar transfer",
      fazer: "",
      prazoData: "",
      prazoDiasAntes: null,
      dia: "",
      responsavel: "NinguemComEsseNome",
      observacao: "",
    });
    const errResp = resultadoDe(pResp.pedidos[1]);
    expect(errResp.is_error).toBe(true);
    expect(errResp.content).toContain("[TELEFONE]");
    expect(errResp.content).not.toContain("98888");
  });

  it("fornecedor: duas propostas abertas para o mesmo nome não criam duplicata (sequencial e concorrente)", async () => {
    const baseForn = {
      tipos: ["Hotelaria"],
      cidade: "Como",
      modalidade: "net",
      comissaoPct: "",
      tarifaFixa: "",
      contatoNome: "",
      contatoEmail: "",
      observacoes: "",
    };

    // Sequencial: duas propostas abertas antes de confirmar a primeira (acento e caixa diferentes)
    const p1 = await proporViaChat(f.u.id, "sistema_criar_fornecedor", { ...baseForn, nome: "Hotel Bellagio" });
    const p2 = await proporViaChat(f.u.id, "sistema_criar_fornecedor", { ...baseForn, nome: "hotel bellágio" });
    const id1 = idDaProposta(p1.res);
    const id2 = idDaProposta(p2.res);

    expect(await comSessao(f.u.id, () => confirmarAcaoChat(id1))).toMatchObject({ ok: true });
    const r2 = await comSessao(f.u.id, () => confirmarAcaoChat(id2));
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.erro).toMatch(/Já existe um fornecedor ativo/i);
    expect((await db.select().from(chatAcoes).where(eq(chatAcoes.id, id2)))[0].situacao).toBe("falhou");
    const bellagio = (await db.select().from(fornecedores)).filter((x) => x.nome.toLowerCase().includes("bell"));
    expect(bellagio).toHaveLength(1);

    // Concorrente: duas propostas confirmadas em paralelo
    const p3 = await proporViaChat(f.u.id, "sistema_criar_fornecedor", { ...baseForn, nome: "Receptivo Veneza" });
    const p4 = await proporViaChat(f.u.id, "sistema_criar_fornecedor", { ...baseForn, nome: "RECEPTIVO VENEZA" });
    const id3 = idDaProposta(p3.res);
    const id4 = idDaProposta(p4.res);

    const [c3, c4] = await Promise.all([
      comSessao(f.u.id, () => confirmarAcaoChat(id3)),
      comSessao(f.u.id, () => confirmarAcaoChat(id4)),
    ]);
    expect([c3, c4].filter((r) => r.ok)).toHaveLength(1);
    expect([c3, c4].filter((r) => !r.ok)).toHaveLength(1);
    const veneza = (await db.select().from(fornecedores)).filter((x) => x.nome.toLowerCase().includes("veneza"));
    expect(veneza).toHaveLength(1);
  });

  it("tarefas: confirmações concorrentes serializam a geração de ordem e ambas podem ser concluídas pelo chat", async () => {
    const p1 = await proporViaChat(f.u.id, "sistema_criar_tarefa", {
      viagem: codigoVendida,
      categoria: "conferir",
      item: "Tarefa paralela A",
      fazer: "",
      prazoData: "",
      prazoDiasAntes: null,
      dia: "",
      responsavel: "",
      observacao: "",
    });
    const p2 = await proporViaChat(f.u.id, "sistema_criar_tarefa", {
      viagem: codigoVendida,
      categoria: "conferir",
      item: "Tarefa paralela B",
      fazer: "",
      prazoData: "",
      prazoDiasAntes: null,
      dia: "",
      responsavel: "",
      observacao: "",
    });
    const id1 = idDaProposta(p1.res);
    const id2 = idDaProposta(p2.res);

    const [r1, r2] = await Promise.all([
      comSessao(f.u.id, () => confirmarAcaoChat(id1)),
      comSessao(f.u.id, () => confirmarAcaoChat(id2)),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);

    const criadas = await db
      .select()
      .from(tarefas)
      .where(and(eq(tarefas.viagemId, f.viagemId), isNull(tarefas.excluidoEm)));
    const tA = criadas.find((t) => t.item === "Tarefa paralela A")!;
    const tB = criadas.find((t) => t.item === "Tarefa paralela B")!;
    expect(tA).toBeDefined();
    expect(tB).toBeDefined();
    expect(tA.ordem).not.toBe(tB.ordem);

    // Ambas conseguem ser concluídas pelo chat sem ambiguidade de ordem
    const pcA = await proporViaChat(f.u.id, "sistema_concluir_tarefa", { viagem: codigoVendida, ordem: tA.ordem });
    const pcB = await proporViaChat(f.u.id, "sistema_concluir_tarefa", { viagem: codigoVendida, ordem: tB.ordem });
    expect(await comSessao(f.u.id, () => confirmarAcaoChat(idDaProposta(pcA.res)))).toMatchObject({ ok: true });
    expect(await comSessao(f.u.id, () => confirmarAcaoChat(idDaProposta(pcB.res)))).toMatchObject({ ok: true });
  });

  it("expiração: proposta que vence enquanto aguarda FOR UPDATE é recusada sem executar", async () => {
    const p = await proporViaChat(f.u.id, "sistema_criar_comunicado", {
      setor: "Geral",
      texto: "Comunicado que expira na fila da trava",
      passo: "",
    });
    const id = idDaProposta(p.res);
    await db
      .update(chatAcoes)
      .set({ expiraEm: new Date(Date.now() + 250) })
      .where(eq(chatAcoes.id, id));

    let travado!: () => void;
    const aguardandoTrava = new Promise<void>((resolve) => {
      travado = resolve;
    });
    let soltarTrava!: () => void;
    const manterTrava = new Promise<void>((resolve) => {
      soltarTrava = resolve;
    });

    const segurador = sql.begin(async (tx) => {
      await tx`select id from chat_acoes where id = ${id} for update`;
      travado();
      await manterTrava;
    });

    await aguardandoTrava;
    // Inicia confirmação ANTES do prazo, mas bloqueia no FOR UPDATE até depois do vencimento.
    const promessaConfirmar = comSessao(f.u.id, () => confirmarAcaoChat(id));
    await new Promise((r) => setTimeout(r, 400));
    soltarTrava();
    await segurador;

    const resultado = await promessaConfirmar;
    expect(resultado).toEqual({ ok: false, erro: "Esta ação expirou. Peça de novo." });
    expect((await db.select().from(chatAcoes).where(eq(chatAcoes.id, id)))[0].situacao).toBe("expirada");
    expect(await db.select().from(avisosComunicados)).toHaveLength(0);
  });

  it("negociação: proposta pré-venda não abre negociação pós-venda V2 se a viagem for vendida antes do clique", async () => {
    const ps = await db.select({ id: pessoas.id }).from(pessoas).where(eq(pessoas.clienteId, clienteId));
    const orc = await comSessao(f.u.id, () =>
      criarOrcamento({ clienteId, destino: "França", inicio: "2027-10-10", fim: "2027-10-18", passageiros: [ps[0].id] }),
    );
    if (!orc.ok) throw new Error(orc.erro);
    const fornId = await fornecedorPadrao(f.u.id);
    const itemRes = await comSessao(f.u.id, () =>
      salvarItem(orc.id, { tipo: "Hotelaria", servico: "Le Bristol", cidade: "Paris", diarias: 5 }),
    );
    if (!itemRes.ok) throw new Error(itemRes.erro);
    await comSessao(f.u.id, () => salvarCotacao(itemRes.id, { valor: "15000,00", moeda: "BRL", fornecedorId: fornId }));
    const env = await comSessao(f.u.id, () =>
      enviarParaAprovacao(orc.id, { forma: { tipo: "pix", parcelas: 1 }, alteracao: "Versão inicial" }),
    );
    if (!env.ok) throw new Error(env.erro);
    const ap = await comSessao(f.d.id, () => aprovar(env.id));
    if (!ap.ok) throw new Error(ap.erro);

    // Propõe enquanto APROVADO (cartão exibe "Voltar orçamento para edição")
    const pNeg = await proporViaChat(f.u.id, "sistema_registrar_negociacao", {
      viagem: orc.codigo,
      motivo: "Cliente quer incluir transfer privado",
    });
    expect(pNeg.res.ok).toBe(true);
    if (pNeg.res.ok) {
      expect(pNeg.res.propostas[0].linhas).toContainEqual(["Ação", "Voltar orçamento para edição"]);
    }
    const idNeg = idDaProposta(pNeg.res);

    // Venda é fechada antes de confirmar a proposta no chat
    const venda = await comSessao(f.u.id, () =>
      fecharVenda(orc.id, { aceiteEm: "2026-12-01", forma: { tipo: "pix", parcelas: 1 } }),
    );
    if (!venda.ok) throw new Error(venda.erro);

    const exec = await comSessao(f.u.id, () => confirmarAcaoChat(idNeg));
    expect(exec.ok).toBe(false);
    if (!exec.ok) expect(exec.erro).toMatch(/foi vendida desde a proposta/i);
    expect((await db.select().from(chatAcoes).where(eq(chatAcoes.id, idNeg)))[0].situacao).toBe("falhou");
    expect(await db.select().from(negociacoes).where(eq(negociacoes.viagemId, orc.id))).toHaveLength(0);
    expect((await db.select().from(viagens).where(eq(viagens.id, orc.id)))[0].notaCliente).toBeNull();
  });

  it("adicionar serviço: recusa orçamento aprovado e viagem vendida (mesmo com negociação aberta), na proposta e na confirmação", async () => {
    // 1) Viagem vendida COM negociação aberta: recusada na proposta
    const neg = await comSessao(f.u.id, () => registrarNegociacao(f.viagemId, "Cliente pediu troca de quarto"));
    if (!neg.ok) throw new Error(neg.erro);
    const pVendNeg = await proporViaChat(f.u.id, "sistema_adicionar_servico", {
      viagem: codigoVendida,
      tipo: "Transfer",
      servico: "Transfer extra pós-venda",
      cidade: "Roma",
      checkin: "",
      checkout: "",
      diarias: null,
    });
    expect(pVendNeg.res.ok && pVendNeg.res.propostas.length === 0).toBe(true);
    expect(resultadoDe(pVendNeg.pedidos[1]).is_error).toBe(true);

    // 2) Orçamento em edição → propõe adicionar serviço; antes de confirmar, orçamento é aprovado
    const ps = await db.select({ id: pessoas.id }).from(pessoas).where(eq(pessoas.clienteId, clienteId));
    const orc = await comSessao(f.u.id, () =>
      criarOrcamento({ clienteId, destino: "Espanha", inicio: "2027-11-10", fim: "2027-11-16", passageiros: [ps[0].id] }),
    );
    if (!orc.ok) throw new Error(orc.erro);
    const fornId = await fornecedorPadrao(f.u.id);
    const itemRes = await comSessao(f.u.id, () =>
      salvarItem(orc.id, { tipo: "Hotelaria", servico: "Rosewood Villa Magna", cidade: "Madri", diarias: 4 }),
    );
    if (!itemRes.ok) throw new Error(itemRes.erro);
    await comSessao(f.u.id, () => salvarCotacao(itemRes.id, { valor: "18000,00", moeda: "BRL", fornecedorId: fornId }));

    // Propõe enquanto em_edicao
    const pEmEdicao = await proporViaChat(f.u.id, "sistema_adicionar_servico", {
      viagem: orc.codigo,
      tipo: "Passeio",
      servico: "Museu do Prado privado",
      cidade: "Madri",
      checkin: "2027-11-12",
      checkout: "",
      diarias: null,
    });
    const idServ = idDaProposta(pEmEdicao.res);

    // Envia e aprova o orçamento antes de confirmar
    const env = await comSessao(f.u.id, () =>
      enviarParaAprovacao(orc.id, { forma: { tipo: "pix", parcelas: 1 }, alteracao: "Versão 1" }),
    );
    if (!env.ok) throw new Error(env.erro);
    const ap = await comSessao(f.d.id, () => aprovar(env.id));
    if (!ap.ok) throw new Error(ap.erro);

    // 2a) Nova proposta enquanto aprovado é recusada
    const pAprov = await proporViaChat(f.u.id, "sistema_adicionar_servico", {
      viagem: orc.codigo,
      tipo: "Transfer",
      servico: "Transfer Madri",
      cidade: "Madri",
      checkin: "",
      checkout: "",
      diarias: null,
    });
    expect(pAprov.res.ok && pAprov.res.propostas.length === 0).toBe(true);
    expect(resultadoDe(pAprov.pedidos[1]).is_error).toBe(true);

    // 2b) Confirmar a proposta aberta antes da aprovação falha e NÃO devolve a viagem para edição
    const exec = await comSessao(f.u.id, () => confirmarAcaoChat(idServ));
    expect(exec.ok).toBe(false);
    expect((await db.select().from(chatAcoes).where(eq(chatAcoes.id, idServ)))[0].situacao).toBe("falhou");
    expect((await db.select().from(viagens).where(eq(viagens.id, orc.id)))[0].status).toBe("aprovado");
    const itensDepois = await db
      .select()
      .from(itensViagem)
      .where(and(eq(itensViagem.viagemId, orc.id), eq(itensViagem.servico, "Museu do Prado privado")));
    expect(itensDepois).toHaveLength(0);
  });

  it("daily: cartão antigo recusa marcar como enviado se o daily perdeu a revisão, mudou de texto ou mudou de estado", async () => {
    const rot = await comSessao(f.u.id, () => criarRoteiro(f.viagemId, { idioma: "italiano", fuso: "Europe/Rome" }));
    if (!rot.ok) throw new Error(rot.erro);

    // 1) Gera e revisa o daily, abre proposta de envio e gera novamente (perde a revisão)
    const g1 = await comSessao(f.u.id, () => gerarDaily(rot.id, inicioVendida));
    if (!g1.ok) throw new Error(g1.erro);
    const rev1 = await comSessao(f.u.id, () => marcarRevisado(g1.id));
    if (!rev1.ok) throw new Error(rev1.erro);

    const pEnv1 = await proporViaChat(f.u.id, "sistema_marcar_daily", {
      viagem: codigoVendida,
      data: inicioVendida,
      estado: "enviado",
    });
    const idEnv1 = idDaProposta(pEnv1.res);

    // Regenera o daily (atualizadoEm muda e estado volta para 'gerado')
    const g2 = await comSessao(f.u.id, () => gerarDaily(rot.id, inicioVendida, g1.atualizadoEm));
    if (!g2.ok) throw new Error(g2.erro);

    const exec1 = await comSessao(f.u.id, () => confirmarAcaoChat(idEnv1));
    expect(exec1.ok).toBe(false);
    expect((await db.select().from(chatAcoes).where(eq(chatAcoes.id, idEnv1)))[0].situacao).toBe("falhou");
    expect((await db.select().from(dailies).where(eq(dailies.id, g1.id)))[0].estado).toBe("gerado");

    // 2) Abre proposta de envio com estado 'gerado', mas alguém edita o texto antes da confirmação
    const pEnv2 = await proporViaChat(f.u.id, "sistema_marcar_daily", {
      viagem: codigoVendida,
      data: inicioVendida,
      estado: "enviado",
    });
    const idEnv2 = idDaProposta(pEnv2.res);
    const ed = await comSessao(f.u.id, () => salvarTextoDaily(g1.id, "Texto ajustado antes de enviar", g2.atualizadoEm));
    if (!ed.ok) throw new Error(ed.erro);

    const exec2 = await comSessao(f.u.id, () => confirmarAcaoChat(idEnv2));
    expect(exec2.ok).toBe(false);
    expect((await db.select().from(dailies).where(eq(dailies.id, g1.id)))[0].estado).toBe("gerado");

    // 3) Abre proposta de envio com estado 'gerado', mas alguém marca como 'revisado' antes da confirmação
    const pEnv3 = await proporViaChat(f.u.id, "sistema_marcar_daily", {
      viagem: codigoVendida,
      data: inicioVendida,
      estado: "enviado",
    });
    const idEnv3 = idDaProposta(pEnv3.res);
    const rev2 = await comSessao(f.u.id, () => marcarRevisado(g1.id));
    if (!rev2.ok) throw new Error(rev2.erro);

    const exec3 = await comSessao(f.u.id, () => confirmarAcaoChat(idEnv3));
    expect(exec3.ok).toBe(false);
    expect((await db.select().from(dailies).where(eq(dailies.id, g1.id)))[0].estado).toBe("revisado");
  });

  it("tarefas: recusa na confirmação se o responsável mudou para perfil 'roteiros' enquanto o cartão estava aberto", async () => {
    const op = await criarUsuarioTeste("operacional");
    await db.update(usuarios).set({ nome: "Mariana Operacao" }).where(eq(usuarios.id, op.id));

    const tBase = await comSessao(f.u.id, () =>
      criarTarefa(f.viagemId, { categoria: "conferir", item: "Tarefa para reatribuir", fazer: "", prazo: null, responsavel: null }),
    );
    if (!tBase.ok) throw new Error(tBase.erro);
    const [tDb] = await db.select().from(tarefas).where(eq(tarefas.id, tBase.id));

    const pCriar = await proporViaChat(f.u.id, "sistema_criar_tarefa", {
      viagem: codigoVendida,
      categoria: "conferir",
      item: "Tarefa com responsável que vira roteiros",
      fazer: "",
      prazoData: "",
      prazoDiasAntes: null,
      dia: "",
      responsavel: "Mariana Operacao",
      observacao: "",
    });
    const idCriar = idDaProposta(pCriar.res);

    const pAtrib = await proporViaChat(f.u.id, "sistema_atribuir_tarefa", {
      viagem: codigoVendida,
      ordem: tDb.ordem,
      alterarResponsavel: true,
      responsavel: "Mariana Operacao",
      alterarPrazo: false,
      prazoData: "",
      prazoDiasAntes: null,
    });
    const idAtrib = idDaProposta(pAtrib.res);

    // Antes de confirmar, o perfil da usuária muda para 'roteiros' (sem acesso à tela de tarefas)
    await db.update(usuarios).set({ perfil: "roteiros" }).where(eq(usuarios.id, op.id));

    const rCriar = await comSessao(f.u.id, () => confirmarAcaoChat(idCriar));
    expect(rCriar.ok).toBe(false);
    expect((await db.select().from(chatAcoes).where(eq(chatAcoes.id, idCriar)))[0].situacao).toBe("falhou");
    expect(
      await db.select().from(tarefas).where(eq(tarefas.item, "Tarefa com responsável que vira roteiros")),
    ).toHaveLength(0);

    const rAtrib = await comSessao(f.u.id, () => confirmarAcaoChat(idAtrib));
    expect(rAtrib.ok).toBe(false);
    expect((await db.select().from(chatAcoes).where(eq(chatAcoes.id, idAtrib)))[0].situacao).toBe("falhou");
    expect((await db.select().from(tarefas).where(eq(tarefas.id, tDb.id)))[0].responsavelId).toBeNull();
  });

  it("comunicado e negociação: revalida limites de tamanho após protegerTexto (não estoura nem viola CHECK do banco)", async () => {
    // Passaporte "AB123456" (8 chars) vira "[PASSAPORTE]" (12 chars: +4 chars) → 497 + 4 = 501 > 500
    const textoEstoura = `${"a".repeat(488)} AB123456`;
    expect(textoEstoura.length).toBe(497);
    const pComTexto = await proporViaChat(f.u.id, "sistema_criar_comunicado", {
      setor: "Geral",
      texto: textoEstoura,
      passo: "",
    });
    expect(pComTexto.res.ok && pComTexto.res.propostas.length === 0).toBe(true);
    expect(resultadoDe(pComTexto.pedidos[1]).is_error).toBe(true);

    // Passo de 197 chars com passaporte → 201 > 200
    const passoEstoura = `${"p".repeat(188)} AB123456`;
    expect(passoEstoura.length).toBe(197);
    const pComPasso = await proporViaChat(f.u.id, "sistema_criar_comunicado", {
      setor: "Geral",
      texto: "Comunicado com passo no limite",
      passo: passoEstoura,
    });
    expect(pComPasso.res.ok && pComPasso.res.propostas.length === 0).toBe(true);
    expect(resultadoDe(pComPasso.pedidos[1]).is_error).toBe(true);

    // Negociação: CPF de 11 dígitos vira "[CPF]" (5 chars < 10 exigidos pelo CHECK do banco)
    const pNegCurto = await proporViaChat(f.u.id, "sistema_registrar_negociacao", {
      viagem: codigoVendida,
      motivo: "12345678909",
    });
    expect(pNegCurto.res.ok && pNegCurto.res.propostas.length === 0).toBe(true);
    expect(resultadoDe(pNegCurto.pedidos[1]).is_error).toBe(true);

    // Negociação: motivo de 997 chars com passaporte → 1001 > 1000
    const pNegLongo = await proporViaChat(f.u.id, "sistema_registrar_negociacao", {
      viagem: codigoVendida,
      motivo: `${"m".repeat(988)} AB123456`,
    });
    expect(pNegLongo.res.ok && pNegLongo.res.propostas.length === 0).toBe(true);
    expect(resultadoDe(pNegLongo.pedidos[1]).is_error).toBe(true);
  });

  it("falha do serviço depois de propor: devolve o erro junto com os cartões já registrados", async () => {
    const criar = { parada: "tool_use" as const, conteudo: [usoDe("a1", "sistema_criar_comunicado", { setor: "Geral", texto: "Reunião às 15h", passo: "" })] };
    const finais: [string, Partial<RespostaIA>][] = [
      ["recusa", { parada: "refusal" }],
      ["cortada", { parada: "max_tokens", texto: "Pela met" }],
      ["vazia", { parada: "end_turn", texto: "" }],
    ];
    for (const [nome, final] of finais) {
      provedorFalso([criar, final]);
      const r = await comSessao(f.u.id, () => conversar([{ de: "eu", texto: "Avise a equipe" }]));
      expect(r.ok, nome).toBe(false);
      expect(r.propostas, nome).toHaveLength(1);
      expect(r.propostas?.[0].tipo).toBe("sistema_criar_comunicado");
    }

    // Erro lançado pelo provedor na segunda volta.
    let n = 0;
    definirProvedorIAParaTestes({
      modelo: "m",
      async responder() {
        if (n++ > 0) throw new ErroIntegracao("rede", null);
        return { texto: "", modelo: "m", tokensEntrada: 1, tokensSaida: 1, ...criar };
      },
    });
    const r = await comSessao(f.u.id, () => conversar([{ de: "eu", texto: "Avise a equipe" }]));
    expect(r).toMatchObject({ ok: false, erro: "Sem conexão com a IA agora. Tente de novo em instantes." });
    expect(r.propostas).toHaveLength(1);
    // O cartão devolvido vale: a pessoa ainda pode confirmar.
    expect(await comSessao(f.u.id, () => confirmarAcaoChat(r.propostas![0].id))).toMatchObject({ ok: true });
  });

  it("entrada inválida: o modelo recebe o campo e o motivo, sem o valor enviado", async () => {
    const p = await proporViaChat(f.u.id, "sistema_criar_comunicado", { setor: "Geral", texto: "abc", passo: "" });
    const r = resultadoDe(p.pedidos[1]);
    expect(r.is_error).toBe(true);
    expect(r.content).toBe("Entrada inválida para sistema_criar_comunicado: texto: mínimo de 5 caracteres.");
    expect(await db.select().from(chatAcoes)).toHaveLength(0);
  });

  it("resolver comunicado aceita o trecho mascarado, que é o que o modelo viu", async () => {
    await comSessao(f.u.id, () => criarComunicado({ setor: "Geral", texto: "Ligar para (66) 99999-1234 sobre o voucher", passo: "" }));
    const p = await proporViaChat(f.u.id, "sistema_resolver_comunicado", { setor: "Geral", trecho: "Ligar para [TELEFONE] sobre" });
    expect(await comSessao(f.u.id, () => confirmarAcaoChat(idDaProposta(p.res)))).toMatchObject({ ok: true });
    const [com] = await db.select().from(avisosComunicados);
    expect(com.resolvidoEm).not.toBeNull();
  });

  it("cartões de daily avisam da troca do texto e do roteiro que mudou depois", async () => {
    await comSessao(f.u.id, () => criarRoteiro(f.viagemId, { idioma: "italiano", fuso: "Europe/Rome" }));
    const atencao = (r: Awaited<ReturnType<typeof conversar>>) => r.propostas?.[0].linhas.find(([rotulo]) => rotulo === "Atenção")?.[1];
    const gerar = { viagem: codigoVendida, data: inicioVendida };
    const marcar = { ...gerar, estado: "revisado" };

    const p1 = await proporViaChat(f.u.id, "sistema_gerar_daily", gerar);
    expect(atencao(p1.res)).toBeUndefined();
    await comSessao(f.u.id, () => confirmarAcaoChat(idDaProposta(p1.res)));

    expect(atencao((await proporViaChat(f.u.id, "sistema_marcar_daily", marcar)).res)).toBeUndefined();
    const aviso = atencao((await proporViaChat(f.u.id, "sistema_gerar_daily", gerar)).res);
    expect(aviso).toMatch(/texto atual/i);
    expect(aviso).toMatch(/editado à mão/i);
    expect(aviso).toMatch(/Gerado, a revisar/);

    await db.update(roteiros).set({ atualizadoEm: new Date(Date.now() + 60_000) }).where(eq(roteiros.viagemId, f.viagemId));
    expect(atencao((await proporViaChat(f.u.id, "sistema_marcar_daily", marcar)).res)).toBe("O roteiro mudou depois que este daily foi gerado.");
  });

  it("recusa na confirmação: a ação e a auditoria guardam a classe e o motivo", async () => {
    const tRes = await comSessao(f.u.id, () =>
      criarTarefa(f.viagemId, { categoria: "conferir", item: "Checar voucher", fazer: "", prazo: null, responsavel: null }),
    );
    if (!tRes.ok) throw new Error(tRes.erro);
    const [t] = await db.select().from(tarefas).where(eq(tarefas.id, tRes.id));
    const p = await proporViaChat(f.u.id, "sistema_concluir_tarefa", { viagem: codigoVendida, ordem: t.ordem });
    const id = idDaProposta(p.res);
    await comSessao(f.d.id, () => concluirTarefa(t.id));
    const r = await comSessao(f.u.id, () => confirmarAcaoChat(id));
    if (r.ok) throw new Error("devia recusar");
    const esperado = { classe: "regra", status: null, motivo: r.erro };
    const [linha] = await db.select().from(chatAcoes).where(eq(chatAcoes.id, id));
    expect(linha.resultado).toEqual(esperado);
    const [aud] = await db.select().from(auditoria).where(eq(auditoria.registroId, id));
    expect((aud.depois as { resultado?: unknown }).resultado).toEqual(esperado);
  });
});

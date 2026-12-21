import { describe, expect, it } from "vitest";
import {
  ehAcaoDrive,
  ehAcaoSistema,
  ehTipoAcaoChat,
  erroSemConexaoDaAcao,
  ENTRADAS_ACAO,
  EXECUTANDO_PRESO_MIN,
  linhasDaAcao,
  linkInternoSeguro,
  MAX_ANEXOS_ESPERANDO,
  MAX_PROPOSTAS_POR_PERGUNTA,
  MSG_ACAO_INDISPONIVEL,
  MSG_TAMANHO_ANEXO_CHAT,
  nomeNoDrive,
  problemaDaEntrada,
  resumoDaAcao,
  SITUACOES_ACAO_CHAT,
  TAMANHO_MAXIMO_ANEXO_CHAT,
  TIPOS_ACAO_CHAT,
  TIPOS_ACAO_DRIVE,
  TIPOS_ACAO_SEM_VIAGEM,
  TIPOS_ACAO_SISTEMA,
  tituloDaAcao,
  VALIDADE_ANEXO_MIN,
  VALIDADE_PROPOSTA_MIN,
} from "@/domain/chat-acoes";

describe("constantes de chat-acoes", () => {
  it("limites e enums seguem o spec", () => {
    expect(TIPOS_ACAO_DRIVE).toEqual([
      "drive_enviar_arquivo",
      "drive_criar_pasta",
      "drive_renomear",
      "drive_mover",
    ]);
    expect(TIPOS_ACAO_SISTEMA).toEqual([
      "sistema_criar_tarefa",
      "sistema_concluir_tarefa",
      "sistema_atribuir_tarefa",
      "sistema_gerar_daily",
      "sistema_marcar_daily",
      "sistema_criar_comunicado",
      "sistema_resolver_comunicado",
      "sistema_criar_viagem",
      "sistema_adicionar_servico",
      "sistema_registrar_negociacao",
      "sistema_criar_fornecedor",
    ]);
    expect(TIPOS_ACAO_CHAT).toEqual([...TIPOS_ACAO_DRIVE, ...TIPOS_ACAO_SISTEMA]);
    expect(TIPOS_ACAO_SEM_VIAGEM).toEqual([
      "sistema_criar_comunicado",
      "sistema_resolver_comunicado",
      "sistema_criar_viagem",
      "sistema_criar_fornecedor",
    ]);
    expect(SITUACOES_ACAO_CHAT).toEqual(["pendente", "executando", "feita", "falhou", "cancelada", "expirada"]);
    expect(VALIDADE_PROPOSTA_MIN).toBe(15);
    expect(VALIDADE_ANEXO_MIN).toBe(60);
    expect(EXECUTANDO_PRESO_MIN).toBe(2);
    expect(MAX_PROPOSTAS_POR_PERGUNTA).toBe(3);
    expect(MAX_ANEXOS_ESPERANDO).toBe(3);
    expect(TAMANHO_MAXIMO_ANEXO_CHAT).toBe(5 * 1024 * 1024);
    expect(MSG_TAMANHO_ANEXO_CHAT).toBe("O arquivo passa de 5 MB");
  });
});

describe("nomeNoDrive", () => {
  it("apara espaços e aceita nome válido", () => {
    expect(nomeNoDrive("  Voucher.pdf ")).toBe("Voucher.pdf");
    expect(nomeNoDrive("Hotel Roma — 2026.pdf")).toBe("Hotel Roma — 2026.pdf");
  });

  it.each(["a/b", "a\\b", "", "   ", "a\u0000", "a\nb", "a\tb", "a\u007fb", ".", ".."])(
    "recusa %j",
    (valor) => {
      expect(nomeNoDrive(valor)).toBeNull();
    },
  );
});

describe("ações antigas do Trello e predicados de tipo", () => {
  it("tipo trello_* gravado no banco não é tipo conhecido nem tem entrada (a execução recusa)", () => {
    for (const tipo of [
      "trello_comentar",
      "trello_marcar_item",
      "trello_adicionar_item",
      "trello_mover_cartao",
      "trello_definir_prazo",
      "trello_criar_cartao",
    ]) {
      expect(ehTipoAcaoChat(tipo)).toBe(false);
      expect(ehAcaoDrive(tipo)).toBe(false);
      expect(ehAcaoSistema(tipo)).toBe(false);
      expect(Object.hasOwn(ENTRADAS_ACAO, tipo)).toBe(false);
    }
    expect(ehTipoAcaoChat("")).toBe(false);
    expect(ehTipoAcaoChat(null)).toBe(false);
    for (const tipo of TIPOS_ACAO_DRIVE) {
      expect(ehTipoAcaoChat(tipo)).toBe(true);
      expect(ehAcaoDrive(tipo)).toBe(true);
      expect(ehAcaoSistema(tipo)).toBe(false);
    }
    for (const tipo of TIPOS_ACAO_SISTEMA) {
      expect(ehTipoAcaoChat(tipo)).toBe(true);
      expect(ehAcaoDrive(tipo)).toBe(false);
      expect(ehAcaoSistema(tipo)).toBe(true);
    }
    expect(MSG_ACAO_INDISPONIVEL).toBe("Esta ação não está mais disponível. Peça de novo.");
  });
});

describe("linkInternoSeguro", () => {
  it("aceita apenas rotas internas whitelisted", () => {
    expect(linkInternoSeguro("/viagens/123")).toBe("/viagens/123");
    expect(linkInternoSeguro("/viagens/123/tarefas")).toBe("/viagens/123/tarefas");
    expect(linkInternoSeguro("/viagens/123/dailies")).toBe("/viagens/123/dailies");
    expect(linkInternoSeguro("/fornecedores/abc")).toBe("/fornecedores/abc");
    expect(linkInternoSeguro("/avisos")).toBe("/avisos");
    expect(linkInternoSeguro("/tarefas")).toBe("/tarefas");
    expect(linkInternoSeguro("/dailies")).toBe("/dailies");
    expect(linkInternoSeguro("/clientes/abc")).toBe("/clientes/abc");
  });

  it.each([
    "",
    null,
    undefined,
    "//evil.com/viagens",
    "https://drive.google.com/file/d/1",
    "http://localhost:3000/viagens",
    "javascript:alert(1)",
    "/admin/usuarios",
    "/financeiro/lancamentos",
    "/viagens/123\nfoo",
    "/viagens/../../admin",
  ])("recusa %j", (valor) => {
    expect(linkInternoSeguro(valor)).toBeNull();
  });
});

describe("ENTRADAS_ACAO", () => {
  it("valida as ações do Drive e recusa chaves extras", () => {
    expect(ENTRADAS_ACAO.drive_enviar_arquivo.safeParse({ viagem: "ECL-0001-01", anexo: "a1", destino: "publico", nome: "" }).success).toBe(true);
    expect(ENTRADAS_ACAO.drive_enviar_arquivo.safeParse({ viagem: "ECL-0001-01", anexo: "a1", destino: "interno" }).success).toBe(true);
    expect(ENTRADAS_ACAO.drive_criar_pasta.safeParse({ viagem: "ECL-0001-01", dentroDe: "publico", nome: "Vouchers" }).success).toBe(true);
    expect(ENTRADAS_ACAO.drive_criar_pasta.safeParse({ viagem: "ECL-0001-01", dentroDe: "publico", nome: "a".repeat(121) }).success).toBe(false);
    expect(ENTRADAS_ACAO.drive_criar_pasta.safeParse({ viagem: "ECL-0001-01", dentroDe: "publico", nome: "a/b" }).success).toBe(false);
    expect(ENTRADAS_ACAO.drive_renomear.safeParse({ arquivo: "f1", nome: "Novo.pdf" }).success).toBe(true);
    expect(ENTRADAS_ACAO.drive_renomear.safeParse({ arquivo: "f1", nome: "a\\b" }).success).toBe(false);
    expect(ENTRADAS_ACAO.drive_mover.safeParse({ arquivo: "f1", destino: "interno" }).success).toBe(true);
    expect(ENTRADAS_ACAO.drive_mover.safeParse({ arquivo: "f1", destino: "interno", extra: true }).success).toBe(false);
  });

  it("valida as 11 ações do sistema e recusa entradas inválidas ou chaves extras", () => {
    // sistema_criar_tarefa
    expect(
      ENTRADAS_ACAO.sistema_criar_tarefa.safeParse({
        viagem: "ECL-0001-01",
        categoria: "transfers_passeios",
        item: "Confirmar transfer",
        fazer: "Confirmar horário com motorista",
        prazoData: "2027-08-10",
        prazoDiasAntes: null,
        dia: "",
        responsavel: "João",
        observacao: "",
      }).success,
    ).toBe(true);
    // prazoData e prazoDiasAntes juntos: recusa
    expect(
      ENTRADAS_ACAO.sistema_criar_tarefa.safeParse({
        viagem: "ECL-0001-01",
        categoria: "transfers_passeios",
        item: "Confirmar transfer",
        fazer: "",
        prazoData: "2027-08-10",
        prazoDiasAntes: 5,
        dia: "",
        responsavel: "",
        observacao: "",
      }).success,
    ).toBe(false);
    // data inexistente
    expect(
      ENTRADAS_ACAO.sistema_criar_tarefa.safeParse({
        viagem: "ECL-0001-01",
        categoria: "conferir",
        item: "Checar",
        fazer: "",
        prazoData: "2027-02-30",
        prazoDiasAntes: null,
        dia: "",
        responsavel: "",
        observacao: "",
      }).success,
    ).toBe(false);

    // sistema_concluir_tarefa
    expect(ENTRADAS_ACAO.sistema_concluir_tarefa.safeParse({ viagem: "ECL-0001-01", ordem: 2 }).success).toBe(true);
    expect(ENTRADAS_ACAO.sistema_concluir_tarefa.safeParse({ viagem: "ECL-0001-01", ordem: 0 }).success).toBe(false);
    expect(ENTRADAS_ACAO.sistema_concluir_tarefa.safeParse({ viagem: "ECL-0001-01", ordem: 1, extra: 1 }).success).toBe(false);

    // sistema_atribuir_tarefa
    expect(
      ENTRADAS_ACAO.sistema_atribuir_tarefa.safeParse({
        viagem: "ECL-0001-01",
        ordem: 3,
        alterarResponsavel: true,
        responsavel: "customer_care",
        alterarPrazo: false,
        prazoData: "",
        prazoDiasAntes: null,
      }).success,
    ).toBe(true);
    // sem nenhuma alteração: recusa
    expect(
      ENTRADAS_ACAO.sistema_atribuir_tarefa.safeParse({
        viagem: "ECL-0001-01",
        ordem: 3,
        alterarResponsavel: false,
        responsavel: "",
        alterarPrazo: false,
        prazoData: "",
        prazoDiasAntes: null,
      }).success,
    ).toBe(false);

    // sistema_gerar_daily e sistema_marcar_daily
    expect(ENTRADAS_ACAO.sistema_gerar_daily.safeParse({ viagem: "ECL-0001-01", data: "2027-08-14" }).success).toBe(true);
    expect(ENTRADAS_ACAO.sistema_gerar_daily.safeParse({ viagem: "ECL-0001-01", data: "14/08/2027" }).success).toBe(false);
    expect(ENTRADAS_ACAO.sistema_marcar_daily.safeParse({ viagem: "ECL-0001-01", data: "2027-08-14", estado: "revisado" }).success).toBe(true);
    expect(ENTRADAS_ACAO.sistema_marcar_daily.safeParse({ viagem: "ECL-0001-01", data: "2027-08-14", estado: "pendente" }).success).toBe(false);

    // sistema_criar_comunicado e sistema_resolver_comunicado
    expect(ENTRADAS_ACAO.sistema_criar_comunicado.safeParse({ setor: "Operacional", texto: "Voo alterado para 14h", passo: "Avisar transfer" }).success).toBe(true);
    expect(ENTRADAS_ACAO.sistema_criar_comunicado.safeParse({ setor: "Operacional", texto: "Oi", passo: "" }).success).toBe(false);
    expect(ENTRADAS_ACAO.sistema_resolver_comunicado.safeParse({ setor: "Geral", trecho: "Voo alterado" }).success).toBe(true);
    expect(ENTRADAS_ACAO.sistema_resolver_comunicado.safeParse({ setor: "Geral", trecho: "ab" }).success).toBe(false);

    // sistema_criar_viagem
    expect(
      ENTRADAS_ACAO.sistema_criar_viagem.safeParse({
        cliente: "ECL-0001",
        destino: "Japão",
        inicio: "2027-10-01",
        fim: "2027-10-15",
        passageiros: ["todos"],
        internacional: true,
        observacoes: "",
      }).success,
    ).toBe(true);
    // volta antes da ida
    expect(
      ENTRADAS_ACAO.sistema_criar_viagem.safeParse({
        cliente: "ECL-0001",
        destino: "Japão",
        inicio: "2027-10-15",
        fim: "2027-10-01",
        passageiros: ["todos"],
        internacional: true,
        observacoes: "",
      }).success,
    ).toBe(false);

    // sistema_adicionar_servico
    expect(
      ENTRADAS_ACAO.sistema_adicionar_servico.safeParse({
        viagem: "ECL-0001-01",
        tipo: "Hotelaria",
        servico: "Hotel Hassler Roma",
        cidade: "Roma",
        checkin: "2027-08-14",
        checkout: "2027-08-18",
        diarias: 4,
      }).success,
    ).toBe(true);
    // checkout antes de checkin
    expect(
      ENTRADAS_ACAO.sistema_adicionar_servico.safeParse({
        viagem: "ECL-0001-01",
        tipo: "Hotelaria",
        servico: "Hotel Hassler Roma",
        cidade: "Roma",
        checkin: "2027-08-18",
        checkout: "2027-08-14",
        diarias: 4,
      }).success,
    ).toBe(false);

    // sistema_registrar_negociacao
    expect(
      ENTRADAS_ACAO.sistema_registrar_negociacao.safeParse({
        viagem: "ECL-0001-01",
        motivo: "Cliente pediu trocar hotel em Roma",
      }).success,
    ).toBe(true);
    expect(ENTRADAS_ACAO.sistema_registrar_negociacao.safeParse({ viagem: "ECL-0001-01", motivo: "Oi" }).success).toBe(false);
    expect(ENTRADAS_ACAO.sistema_registrar_negociacao.safeParse({ viagem: "ECL-0001-01", motivo: "Curto!" }).success).toBe(false);

    // sistema_criar_fornecedor
    expect(
      ENTRADAS_ACAO.sistema_criar_fornecedor.safeParse({
        nome: "Receptivo Toscana",
        tipos: ["Transfer", "Passeio guiado"],
        cidade: "Florença",
        modalidade: "net",
        comissaoPct: "",
        tarifaFixa: "",
        contatoNome: "Marco",
        contatoEmail: "marco@toscana.example",
        observacoes: "",
      }).success,
    ).toBe(true);
    expect(
      ENTRADAS_ACAO.sistema_criar_fornecedor.safeParse({
        nome: "Receptivo Toscana",
        tipos: [],
        cidade: "",
        modalidade: "net",
        comissaoPct: "",
        tarifaFixa: "",
        contatoNome: "",
        contatoEmail: "",
        observacoes: "",
      }).success,
    ).toBe(false);
  });
});

describe("tituloDaAcao, linhasDaAcao e resumoDaAcao", () => {
  it("monta título, linhas e resumo para todas as 15 ações", () => {
    expect(tituloDaAcao("drive_enviar_arquivo")).toBe("Enviar arquivo ao Drive");
    expect(tituloDaAcao("drive_mover")).toBe("Mover no Drive");
    expect(tituloDaAcao("sistema_criar_tarefa")).toBe("Criar tarefa");
    expect(tituloDaAcao("sistema_criar_viagem")).toBe("Criar viagem");
    expect(resumoDaAcao("drive_criar_pasta", { viagem: "ECL-0021-01", dentroDe: "Público" })).toBe(
      "Pasta criada em Público (ECL-0021-01)",
    );

    expect(
      linhasDaAcao("drive_enviar_arquivo", { viagem: "ECL-0021-01", pasta: "Público", tamanho: "120 KB" }, { nome: "voucher.pdf" }),
    ).toEqual([
      ["Viagem", "ECL-0021-01"],
      ["Pasta", "Público"],
      ["Arquivo", "voucher.pdf"],
      ["Tamanho", "120 KB"],
    ]);

    expect(linhasDaAcao("drive_criar_pasta", { viagem: "ECL-0021-01", dentroDe: "Público" }, { nome: "Vouchers" })).toEqual([
      ["Viagem", "ECL-0021-01"],
      ["Dentro de", "Público"],
      ["Nova pasta", "Vouchers"],
    ]);

    expect(linhasDaAcao("drive_renomear", { viagem: "ECL-0021-01", arquivo: "doc.pdf" }, { nome: "voucher-roma.pdf" })).toEqual([
      ["Viagem", "ECL-0021-01"],
      ["Arquivo", "doc.pdf"],
      ["Novo nome", "voucher-roma.pdf"],
    ]);

    expect(
      linhasDaAcao("drive_mover", { viagem: "ECL-0021-01", arquivo: "voucher.pdf", de: "Uso interno", para: "Público" }, {}),
    ).toEqual([
      ["Viagem", "ECL-0021-01"],
      ["Arquivo", "voucher.pdf"],
      ["De", "Uso interno"],
      ["Para", "Público"],
    ]);

    expect(
      linhasDaAcao(
        "sistema_concluir_tarefa",
        { viagem: "ECL-0021-01", tarefa: "#2 · Emitir ingressos", responsavel: "João", prazo: "Até 10/08/2027" },
        {},
      ),
    ).toEqual([
      ["Viagem", "ECL-0021-01"],
      ["Tarefa", "#2 · Emitir ingressos"],
      ["Responsável", "João"],
      ["Prazo", "Até 10/08/2027"],
    ]);

    for (const tipo of TIPOS_ACAO_CHAT) {
      expect(tituloDaAcao(tipo).length).toBeGreaterThan(0);
      expect(
        resumoDaAcao(tipo, {
          viagem: "ECL-0021-01",
          pasta: "Público",
          dentroDe: "Público",
          para: "Público",
          tarefa: "#1 · Checar",
          data: "14/08/2027",
          setor: "Operacional",
          fornecedor: "Hotel Roma",
          servico: "Transfer",
        }).length,
      ).toBeGreaterThan(0);
    }
  });
});

describe("erroSemConexaoDaAcao", () => {
  it("ação do sistema: não manda tentar de novo (ela pode ter sido gravada)", () => {
    const m = erroSemConexaoDaAcao("sistema_criar_tarefa");
    expect(m).toBe("Não deu para saber se a ação foi concluída. Confira na tela antes de pedir de novo.");
  });
  it("ação do Drive: manda conferir no Drive", () => {
    expect(erroSemConexaoDaAcao("drive_enviar_arquivo")).toBe("Não sei se esta ação foi concluída. Confira no Drive antes de pedir de novo.");
  });
});

describe("problemaDaEntrada", () => {
  const problema = (tipo: keyof typeof ENTRADAS_ACAO, entrada: unknown) => {
    const r = ENTRADAS_ACAO[tipo].safeParse(entrada);
    if (r.success) throw new Error("devia recusar");
    return problemaDaEntrada(r.error.issues[0]);
  };
  it("diz o campo e o que corrigir, em português", () => {
    expect(problema("sistema_marcar_daily", { viagem: "a", data: "2027-13-01", estado: "enviado" })).toBe("data: Data inválida (use AAAA-MM-DD)");
    expect(problema("sistema_marcar_daily", { viagem: "a", data: "2027-01-01", estado: "x" })).toBe("estado: use um destes valores: revisado, enviado");
    expect(problema("sistema_criar_comunicado", { setor: "Geral", texto: "a", passo: "" })).toBe("texto: mínimo de 5 caracteres");
    expect(problema("sistema_criar_comunicado", { setor: "Geral", texto: "a".repeat(501), passo: "" })).toBe("texto: máximo de 500 caracteres");
    expect(problema("sistema_concluir_tarefa", { viagem: "a", ordem: 0 })).toBe("ordem: o mínimo é 1");
    expect(problema("sistema_concluir_tarefa", { viagem: "a" })).toBe("ordem: campo ausente ou de tipo errado");
  });
  it("não repete o que veio na entrada (nem o nome de um campo a mais)", () => {
    const m = problema("sistema_concluir_tarefa", { viagem: "a", ordem: 1, "529.982.247-25": "x" });
    expect(m).toBe("há um campo que esta ação não aceita");
  });
});

describe("cartões de daily", () => {
  it("mostram o aviso quando existe e nada quando não existe", () => {
    for (const tipo of ["sistema_gerar_daily", "sistema_marcar_daily"] as const) {
      expect(linhasDaAcao(tipo, { viagem: "V", aviso: "Cuidado" }, {})).toContainEqual(["Atenção", "Cuidado"]);
      expect(linhasDaAcao(tipo, { viagem: "V" }, {}).some(([r]) => r === "Atenção")).toBe(false);
    }
  });
});

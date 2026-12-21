import { describe, expect, it } from "vitest";
import { consultarGuia, ENTRADAS_GUIA, TOPICOS_GUIA } from "@/domain/ia-guia";
import { ROTULO_PERIODO } from "@/domain/paineis";
import { PERFIS_GERAIS, podeAcessar } from "@/domain/perfis";

describe("guia de uso do sistema (ia-guia)", () => {
  it("toda entrada cujo caminho começa com / é acessível por todos os perfis listados nela", () => {
    for (const e of ENTRADAS_GUIA) {
      expect(e.perfis.length).toBeGreaterThan(0);
      if (e.caminho.startsWith("/")) {
        for (const p of e.perfis) {
          expect(podeAcessar(p, e.caminho), `${e.titulo} (${e.caminho}) não acessível por ${p}`).toBe(true);
        }
      }
    }
  });

  it("recusa tópico restrito para consultor e operacional", () => {
    for (const perfil of ["consultor", "operacional"] as const) {
      const fin = consultarGuia(perfil, { topico: "financeiro" });
      expect(fin.entradas).toEqual([]);
      expect(fin.aviso).toMatch(/não tem acesso/i);

      const aprov = consultarGuia(perfil, { topico: "aprovacoes" });
      expect(aprov.entradas).toEqual([]);
      expect(aprov.aviso).toMatch(/não tem acesso/i);

      const vg = consultarGuia(perfil, { topico: "visao_geral" });
      expect(vg.entradas).toEqual([]);
      expect(vg.aviso).toMatch(/não tem acesso/i);
    }
  });

  it("fin_operacional acessa financeiro mas não acessa visão geral nem aprovações", () => {
    const fin = consultarGuia("fin_operacional", { topico: "financeiro" });
    expect(fin.entradas.length).toBeGreaterThan(0);

    expect(consultarGuia("fin_operacional", { topico: "visao_geral" }).entradas).toEqual([]);
    expect(consultarGuia("fin_operacional", { topico: "aprovacoes" }).entradas).toEqual([]);
  });

  it("fin_estrategico acessa visão geral e financeiro mas não aprovações", () => {
    expect(consultarGuia("fin_estrategico", { topico: "visao_geral" }).entradas.length).toBeGreaterThan(0);
    expect(consultarGuia("fin_estrategico", { topico: "financeiro" }).entradas.length).toBeGreaterThan(0);
    expect(consultarGuia("fin_estrategico", { topico: "aprovacoes" }).entradas).toEqual([]);
  });

  it("diretor acessa todos os tópicos (\"todos\" sem busca vem como índice)", () => {
    for (const topico of TOPICOS_GUIA) {
      const r = consultarGuia("diretor", { topico });
      if (topico === "todos") expect(r.indice?.length ?? 0).toBeGreaterThan(0);
      else expect(r.entradas.length).toBeGreaterThan(0);
    }
  });

  it("busca sem acento e sem caixa encontra entradas relevantes e respeita o perfil", () => {
    const faturaDir = consultarGuia("diretor", { topico: "todos", busca: "fatura imutavel" });
    expect(faturaDir.entradas.some((e) => e.caminho === "/financeiro/faturas")).toBe(true);

    const faturaCons = consultarGuia("consultor", { topico: "todos", busca: "fatura imutavel" });
    expect(faturaCons.entradas).toEqual([]);

    const passaporte = consultarGuia("consultor", { topico: "todos", busca: "passaporte" });
    expect(passaporte.entradas.length).toBeGreaterThan(0);

    const negociacao = consultarGuia("operacional", { topico: "todos", busca: "negociacao" });
    expect(negociacao.entradas.some((e) => e.topico === "negociacao_v2")).toBe(true);
  });

  it("todos os perfis gerais recebem orientações sobre o chat e ações", () => {
    for (const p of PERFIS_GERAIS) {
      const r = consultarGuia(p, { topico: "drive_chat" });
      expect(r.entradas.length).toBeGreaterThan(0);
    }
  });

  it("guia de faturas orienta 'Corrigir nome ou documento' em vez de cancelar manualmente", () => {
    const r = consultarGuia("diretor", { topico: "financeiro", busca: "fatura" });
    const texto = r.entradas.map((e) => [...e.passos, ...e.regras].join(" ")).join(" ");
    expect(texto).toContain("Corrigir nome ou documento");
    expect(texto).toMatch(/NÃO use 'Cancelar fatura'/i);
  });

  it("drive_chat só orienta uso do clipe/Drive quando driveAtivo está ligado", () => {
    const semDrive = consultarGuia("consultor", { topico: "drive_chat" });
    const textoSem = semDrive.entradas.map((e) => [e.titulo, e.resumo, ...e.passos, ...e.regras].join(" ")).join(" ");
    expect(textoSem).not.toContain("clique no ícone de clipe");
    expect(textoSem).toMatch(/quando a integração do Google Drive está ativada/i);

    const comDrive = consultarGuia("consultor", { topico: "drive_chat" }, { driveAtivo: true });
    const textoCom = comDrive.entradas.map((e) => [e.titulo, e.resumo, ...e.passos, ...e.regras].join(" ")).join(" ");
    expect(textoCom).toContain("clique no ícone de clipe");
  });

  it("perfil somente roteiros não recebe entradas", () => {
    const r = consultarGuia("roteiros", { topico: "todos" });
    expect(r.entradas).toEqual([]);
    expect(r.indice ?? []).toEqual([]);
  });
});

const PERFIS_COM_CHAT = [...PERFIS_GERAIS];

function permitidas(perfil: (typeof PERFIS_COM_CHAT)[number], topico?: string) {
  return ENTRADAS_GUIA.filter(
    (e) =>
      e.perfis.includes(perfil) &&
      (!e.caminho.startsWith("/") || podeAcessar(perfil, e.caminho)) &&
      (topico === undefined || e.topico === topico),
  );
}

describe("guia de uso: mecânica da consulta", () => {
  it('"todos" sem busca devolve o índice de TODAS as entradas permitidas, sem passos nem regras, e um aviso', () => {
    for (const p of PERFIS_COM_CHAT) {
      const r = consultarGuia(p, { topico: "todos", busca: "" });
      expect(r.entradas).toEqual([]);
      expect(r.indice?.length).toBe(permitidas(p).length);
      for (const i of r.indice ?? []) {
        expect(Object.keys(i).sort()).toEqual(["caminho", "resumo", "titulo", "topico"]);
      }
      expect(r.aviso).toMatch(/tópico|busca/i);
    }
  });

  it("um tópico sem busca devolve todas as entradas dele, completas (sem corte)", () => {
    for (const p of PERFIS_COM_CHAT) {
      for (const topico of TOPICOS_GUIA) {
        if (topico === "todos") continue;
        const esperadas = permitidas(p, topico);
        if (esperadas.length === 0) continue;
        const r = consultarGuia(p, { topico });
        expect(r.entradas.map((e) => e.titulo)).toEqual(esperadas.map((e) => e.titulo));
        for (const e of r.entradas) {
          expect(e.passos.length).toBeGreaterThan(0);
          expect("perfis" in e).toBe(false);
          expect("palavrasChave" in e).toBe(false);
        }
      }
    }
  });

  it("busca ignora palavras de ligação, acento, caixa e pontuação", () => {
    const a = consultarGuia("diretor", { topico: "todos", busca: "Como faço uma FATURA?" });
    const b = consultarGuia("diretor", { topico: "todos", busca: "fatura" });
    expect(a.entradas.map((e) => e.titulo)).toEqual(b.entradas.map((e) => e.titulo));
    expect(a.entradas.some((e) => e.caminho === "/financeiro/faturas")).toBe(true);
  });

  it("busca trata plural simples igual ao singular", () => {
    const pares: [string, string][] = [
      ["hotéis", "hotel"],
      ["faturas", "fatura"],
      ["cotações", "cotação"],
      ["viagens", "viagem"],
      ["dailies", "daily"],
    ];
    for (const [plural, singular] of pares) {
      const a = consultarGuia("diretor", { topico: "todos", busca: plural });
      const b = consultarGuia("diretor", { topico: "todos", busca: singular });
      expect(a.entradas.length, plural).toBeGreaterThan(0);
      expect(a.entradas.map((e) => e.titulo), plural).toEqual(b.entradas.map((e) => e.titulo));
    }
  });

  it("basta uma palavra casar; a entrada que casa mais palavras vem primeiro", () => {
    const r = consultarGuia("consultor", { topico: "todos", busca: "como criar tarefa" });
    expect(r.entradas.length).toBeGreaterThan(0);
    expect(r.entradas[0].topico).toBe("tarefas");
  });

  it("verbo e substantivo da mesma família casam (faturar/fatura, conciliar/conciliação)", () => {
    expect(consultarGuia("diretor", { topico: "todos", busca: "faturar" }).entradas.some((e) => e.caminho === "/financeiro/faturas")).toBe(true);
    expect(
      consultarGuia("diretor", { topico: "todos", busca: "conciliar" }).entradas.some((e) => e.caminho === "/financeiro/lancamentos"),
    ).toBe(true);
  });

  it("com busca devolve no máximo 6 entradas completas e diz quantas ficaram de fora", () => {
    const r = consultarGuia("diretor", { topico: "todos", busca: "viagem" });
    expect(r.entradas.length).toBe(6);
    expect(r.aviso).toMatch(/\d+ outras? entradas?/);
  });

  it("só palavras de ligação conta como sem busca", () => {
    const r = consultarGuia("consultor", { topico: "todos", busca: "como faço?" });
    expect(r.entradas).toEqual([]);
    expect(r.indice?.length).toBe(permitidas("consultor").length);
  });

  it("nada encontrado: mensagem de guia, não de acesso", () => {
    const r = consultarGuia("diretor", { topico: "todos", busca: "xpto zzzinexistente" });
    expect(r.entradas).toEqual([]);
    expect(r.aviso).toBe("Nada no guia sobre isso. Tente uma palavra só (por exemplo 'fatura') ou um tópico.");
  });

  it("sem acesso só quando o assunto existe no guia para outro perfil", () => {
    const r = consultarGuia("consultor", { topico: "todos", busca: "fatura imutável" });
    expect(r.entradas.some((e) => e.caminho.startsWith("/financeiro"))).toBe(false);
    expect(r.aviso).toMatch(/não tem acesso|não acessa/i);
  });

  it("palavras-chave da entrada contam na busca mas não saem na resposta", () => {
    const comChave = ENTRADAS_GUIA.find((e) => (e.palavrasChave ?? []).length > 0);
    expect(comChave).toBeDefined();
    const chave = comChave!.palavrasChave![0];
    const perfil = comChave!.perfis[0];
    const r = consultarGuia(perfil, { topico: "todos", busca: chave });
    expect(r.entradas.some((e) => e.titulo === comChave!.titulo)).toBe(true);
    for (const e of r.entradas) expect("palavrasChave" in e).toBe(false);
  });

  it("todo tópico do guia (menos \"todos\") tem ao menos uma entrada", () => {
    for (const t of TOPICOS_GUIA) {
      if (t === "todos") continue;
      expect(ENTRADAS_GUIA.some((e) => e.topico === t), t).toBe(true);
    }
  });
});

describe("guia de uso: cobertura dos módulos", () => {
  const texto = (e: { titulo: string; resumo: string; passos: readonly string[]; regras: readonly string[]; noChat: string }) =>
    [e.titulo, e.resumo, ...e.passos, ...e.regras, e.noChat].join(" ");
  const primeira = (perfil: (typeof PERFIS_GERAIS)[number], busca: string) => consultarGuia(perfil, { topico: "todos", busca }).entradas[0];

  it("a pergunta natural sobre pesquisa de hotéis traz a entrada dela primeiro, para os cinco perfis", () => {
    for (const p of PERFIS_GERAIS) {
      expect(primeira(p, "como pesquisar hotéis com o Claude")?.topico, p).toBe("pesquisas_hoteis");
    }
  });

  it("perguntas da equipe chegam ao módulo certo", () => {
    for (const p of PERFIS_GERAIS) {
      expect(primeira(p, "como vincular uma reserva da New Age?")?.topico, p).toBe("reservas_operadora");
      expect(primeira(p, "como montar a caixa de experiência")?.topico, p).toBe("caixa_experiencia");
      expect(primeira(p, "esqueci minha senha")?.topico, p).toBe("administracao");
    }
    expect(primeira("diretor", "convidar usuário")?.caminho).toBe("/admin/usuarios");
    expect(primeira("diretor", "testar conexão da integração")?.caminho).toBe("/admin/integracoes");
    expect(primeira("fin_operacional", "DRE")?.caminho).toBe("/financeiro/relatorios");
    expect(primeira("fin_operacional", "contas bancárias e categorias")?.caminho).toBe("/financeiro/contas-bancarias");
  });

  it("não diz \"sem acesso\" quando uma entrada do perfil trata do assunto, mesmo casando menos palavras", () => {
    expect(primeira("consultor", "como mudar a senha")?.topico).toBe("administracao");
    expect(primeira("fin_estrategico", "como conectar o claude")?.topico).toBe("pesquisas_hoteis");
  });

  it("assunto que só existe em módulo de outro perfil: avisa que não tem acesso, mesmo numa pergunta natural", () => {
    for (const q of ["como vejo a DRE", "onde vejo as faturas", "como cadastrar usuário", "qual o saldo do banco", "como mudar o câmbio"]) {
      expect(consultarGuia("consultor", { topico: "todos", busca: q }).aviso, q).toMatch(/não tem acesso/);
    }
    for (const q of ["como mudar a senha", "como cadastrar cliente", "como fechar a venda", "como criar tarefa", "onde vejo o voucher"]) {
      expect(consultarGuia("consultor", { topico: "todos", busca: q }).aviso ?? "", q).not.toMatch(/não tem acesso/);
    }
  });

  it("taxa de roteiro: o Consultor recebe a entrada de viagens, sem aviso de falta de acesso", () => {
    for (const q of ["taxa", "qual a taxa de roteiro"]) {
      const r = consultarGuia("consultor", { topico: "todos", busca: q });
      expect(r.entradas.map((e) => e.titulo), q).toContain("Criar viagem, montar serviços e cotar");
      expect(r.aviso ?? "", q).not.toMatch(/não tem acesso/);
    }
  });

  it("quando só parte da pergunta é de outro módulo, responde o que pode e avisa do resto, sem dizer qual entrada", () => {
    const r = consultarGuia("consultor", { topico: "todos", busca: "fatura da viagem" });
    expect(r.entradas.length).toBeGreaterThan(0);
    expect(r.aviso).toMatch(/não tem acesso/);
    expect(JSON.stringify(r)).not.toMatch(/Faturas imutáveis/);
  });

  it("senha e conexão do Claude não mandam a pessoa para uma tela que não tem relação", () => {
    expect(primeira("consultor", "esqueci minha senha")?.caminho).not.toMatch(/^\//);
    expect(primeira("consultor", "como conectar o claude")?.caminho).not.toMatch(/^\//);
  });

  it("dar baixa em conta a pagar leva aos lançamentos, não ao cadastro de contas", () => {
    expect(primeira("diretor", "como dar baixa em conta a pagar")?.caminho).toBe("/financeiro/lancamentos");
  });

  it("administração do sistema só aparece para o Diretor", () => {
    for (const p of PERFIS_GERAIS) {
      const r = consultarGuia(p, { topico: "administracao" });
      expect(r.entradas.some((e) => e.caminho.startsWith("/admin")), p).toBe(p === "diretor");
    }
  });

  it("quem não conecta o Claude não recebe o passo a passo de conectar", () => {
    const conecta = (p: (typeof PERFIS_GERAIS)[number]) =>
      consultarGuia(p, { topico: "pesquisas_hoteis" }).entradas.some((e) => /^Conectar/.test(e.titulo));
    expect(PERFIS_GERAIS.filter(conecta).sort()).toEqual(["consultor", "diretor", "operacional"]);
  });

  it("a DRE pelo chat não é prometida ao Financeiro operacional", () => {
    const e = consultarGuia("fin_operacional", { topico: "financeiro" }).entradas.find((x) => x.caminho === "/financeiro/relatorios");
    expect(e?.noChat).toMatch(/Diretor e (o )?Financeiro estratégico/);
  });

  it("nenhuma entrada (com ou sem Drive) promete que dado pessoal nunca chega à IA", () => {
    for (const driveAtivo of [false, true]) {
      for (const t of TOPICOS_GUIA) {
        for (const e of consultarGuia("diretor", { topico: t }, { driveAtivo }).entradas) {
          expect(texto(e), e.titulo).not.toMatch(/nunca (são enviados|chegam) à IA/);
        }
      }
      const chat = consultarGuia("consultor", { topico: "drive_chat" }, { driveAtivo }).entradas[0];
      expect(texto(chat)).toMatch(/evite escrever dado pessoal no chat/i);
      expect(texto(chat)).toMatch(/ícone/);
    }
  });

  it("usa os rótulos reais do período, do daily e do menu Mais", () => {
    const doTopico = (t: (typeof TOPICOS_GUIA)[number]) => consultarGuia("diretor", { topico: t }).entradas.map(texto).join(" ");
    for (const rotulo of Object.values(ROTULO_PERIODO)) expect(doTopico("visao_geral")).toContain(rotulo);
    for (const r of ["A gerar", "Gera em", "Gerado, a revisar", "Pronto para enviar", "Enviado", "Não gerado"]) {
      expect(doTopico("roteiros_dailies")).toContain(r);
    }
    expect(doTopico("financeiro")).toContain("Financeiro > Mais > Reembolsos");
    expect(doTopico("financeiro")).toMatch(/8 semanas e (os próximos )?12 meses/);
    expect(doTopico("avisos")).toMatch(/Financeiro estratégico recebe Gestão/);
  });

  it("explica quando cotações podem ser editadas e o que as bloqueia", () => {
    const e = consultarGuia("consultor", { topico: "viagens_orcamentos" }).entradas.map(texto).join(" ");
    expect(e).toContain("Nova cotação");
    expect(e).toMatch(/aguardando (a )?aprovação/);
    expect(e).toMatch(/desfazer a conciliação/);
    expect(e).not.toMatch(/Só é possível editar itens e cotações quando a viagem está em edição ou devolvida/);
  });
});

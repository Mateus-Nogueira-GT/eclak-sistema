import { describe, expect, it } from "vitest";
import {
  ESCOPO_CONECTOR,
  LIMITES_PESQUISA,
  RETORNOS_CLAUDE,
  decimalDeCentavos,
  lerCodigoViagem,
  mascararNomesEmails,
  prepararTexto,
  passageirosParaPesquisa,
  pesquisaSchema,
  retornoPermitido,
  textoPrecoWeb,
  voltaSegura,
} from "@/domain/conector";

function ficha(p: Record<string, unknown> = {}) {
  return {
    nome: "Hotel Tal",
    categoria: "4 estrelas",
    endereco: "Rua A, 10, Paris",
    avaliacao: "8,7/10",
    avaliacao_fonte: "booking.com",
    preco_web: null,
    preco_cotacao: { moeda: "EUR", valor: "170.00", base: "por_noite" },
    pontos_atencao: "Taxa de turismo não inclusa.",
    links: ["https://exemplo.com/hotel"],
    ...p,
  };
}

function pesquisa(fichas: unknown[] = [ficha()], resumo = "Resumo") {
  return { operadora: "Operadora X", data_cotacao: "2026-12-10", resumo, fichas };
}

function mensagens(entrada: unknown): string {
  const r = pesquisaSchema.safeParse(entrada);
  if (r.success) return "";
  return r.error.issues.map((i) => i.message).join(" | ");
}

describe("constantes", () => {
  it("escopo e limites", () => {
    expect(ESCOPO_CONECTOR).toBe("pesquisa-hoteis");
    expect(LIMITES_PESQUISA.fichas).toBe(20);
  });
});

describe("retornoPermitido", () => {
  it("aceita as duas URLs do Claude", () => {
    expect(RETORNOS_CLAUDE).toHaveLength(2);
    expect(retornoPermitido("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(retornoPermitido("https://claude.com/api/mcp/auth_callback")).toBe(true);
  });
  it("recusa variações", () => {
    expect(retornoPermitido("https://claude.ai/api/mcp/auth_callback/")).toBe(false);
    expect(retornoPermitido("http://claude.ai/api/mcp/auth_callback")).toBe(false);
    expect(retornoPermitido("https://evil.test/api/mcp/auth_callback")).toBe(false);
    expect(retornoPermitido("https://claude.ai.evil.test/api/mcp/auth_callback")).toBe(false);
  });
});

describe("voltaSegura", () => {
  it("aceita caminho interno", () => {
    expect(voltaSegura("/conector/autorizar?client_id=x&state=y")).toBe(
      "/conector/autorizar?client_id=x&state=y",
    );
  });
  it.each(["//evil.test", "https://evil.test", "/\\evil", "javascript:alert(1)", "", 123, null])(
    "recusa %j",
    (v) => {
      expect(voltaSegura(v)).toBeNull();
    },
  );
  it("aceita `://` na consulta (o redirect_uri do pedido de autorização vem cru)", () => {
    const v = "/conector/autorizar?redirect_uri=https://claude.ai/api/mcp/auth_callback&x=1";
    expect(voltaSegura(v)).toBe(v);
    expect(voltaSegura("/a?u=https://evil.test")).toBe("/a?u=https://evil.test");
  });
  it("recusa acima de 2.000 caracteres", () => {
    expect(voltaSegura("/" + "a".repeat(2000))).toBeNull();
    expect(voltaSegura("/" + "a".repeat(1999))).not.toBeNull();
  });
});

describe("voltaSegura: controle e codificação", () => {
  it.each(["/\t/evil.test", "/\n/evil.test", "\t//evil.test", "/\n\\evil.test", "/\r/evil.test", "/a\u0000b", "/a\u007fb"])("recusa %j", (v) => {
    expect(voltaSegura(v)).toBeNull();
  });
  it("mantém %2F%2F como caminho interno (o navegador não decodifica o caminho)", () => {
    expect(voltaSegura("/%2F%2Fevil.test")).toBe("/%2F%2Fevil.test");
  });
});

describe("mensagens de formato", () => {
  const semPrecoWeb = () => {
    const f: Record<string, unknown> = ficha();
    delete f.preco_web;
    return f;
  };
  it("preco_web omitido", () => {
    expect(mensagens(pesquisa([semPrecoWeb()]))).toContain("fichas[0].preco_web: ");
  });
  it("preco_web como texto", () => {
    expect(mensagens(pesquisa([ficha({ preco_web: "180" })]))).toContain("fichas[0].preco_web: use um objeto");
  });
  it("preco_cotacao como texto", () => {
    expect(mensagens(pesquisa([ficha({ preco_cotacao: "x" })]))).toContain("fichas[0].preco_cotacao: use um objeto");
  });
  it("ficha número", () => {
    expect(mensagens(pesquisa([ficha(), 5]))).toContain("fichas[1]: use um objeto");
  });
  it.each([null, "x", 5])("raiz %j", (v) => {
    expect(mensagens(v)).toContain("pesquisa: envie um objeto");
  });
  it("nenhuma mensagem em inglês", () => {
    expect(mensagens(pesquisa([semPrecoWeb()]))).not.toMatch(/Invalid|expected/);
  });
});

describe("pesquisaSchema", () => {
  it("aceita pesquisa válida com preco_web nulo", () => {
    expect(pesquisaSchema.safeParse(pesquisa()).success).toBe(true);
  });
  it("aceita preço da web completo", () => {
    const preco_web = {
      moeda: "EUR",
      valor: "180.00",
      base: "total",
      site: "booking.com",
      consultado_em: "2026-12-18",
      datas: "10 a 14/06/2027",
    };
    expect(pesquisaSchema.safeParse(pesquisa([ficha({ preco_web })])).success).toBe(true);
  });
  it("recusa 21 fichas", () => {
    const f = Array.from({ length: 21 }, () => ficha());
    expect(pesquisaSchema.safeParse(pesquisa(f)).success).toBe(false);
  });
  it("recusa link http: e javascript:", () => {
    expect(pesquisaSchema.safeParse(pesquisa([ficha({ links: ["http://a.com"] })])).success).toBe(false);
    expect(pesquisaSchema.safeParse(pesquisa([ficha({ links: ["javascript:alert(1)"] })])).success).toBe(false);
  });
  it("recusa moeda minúscula, com mensagem com o caminho", () => {
    const m = mensagens(pesquisa([ficha(), ficha({ preco_cotacao: { moeda: "eur", valor: "1.00", base: "total" } })]));
    expect(m).toContain("fichas[1].preco_cotacao.moeda");
  });
  it.each(["1.234,50", "€ 180"])("recusa valor %s com o caminho do campo", (valor) => {
    const f = [ficha(), ficha(), ficha({ preco_cotacao: { moeda: "EUR", valor, base: "total" } })];
    const m = mensagens(pesquisa(f));
    expect(m).toContain("fichas[2].preco_cotacao.valor");
    expect(m).toContain("1234.50");
  });
  it("recusa resumo com 4.001 caracteres", () => {
    expect(pesquisaSchema.safeParse(pesquisa([ficha()], "a".repeat(4001))).success).toBe(false);
    expect(pesquisaSchema.safeParse(pesquisa([ficha()], "a".repeat(4000))).success).toBe(true);
  });
  it("recusa data de consulta inválida", () => {
    const preco_web = {
      moeda: "EUR", valor: "1.00", base: "total", site: "x.com", consultado_em: "18/12/2026", datas: "d",
    };
    expect(mensagens(pesquisa([ficha({ preco_web })]))).toContain("fichas[0].preco_web.consultado_em");
  });
});

describe("P3 e P4: link interpretável e texto sem caractere de controle", () => {
  it("P3: recusa link https que a tela não consegue interpretar, dizendo o campo", () => {
    for (const l of ["https://", "https://?x", "https://:443/a", "https://a.com/\u0000"]) {
      expect(mensagens(pesquisa([ficha({ links: [l] })]))).toMatch(/fichas\[0\]\.links\[0\]/);
    }
    expect(mensagens(pesquisa([ficha({ links: ["https://exemplo.com/hotel?x=1#a"] })]))).toBe("");
  });

  it("P4: tira caractere nulo e de controle do texto, mantendo quebra de linha e tabulação", () => {
    const r = pesquisaSchema.parse({
      ...pesquisa([ficha({ nome: "Hotel\u0000 Tal", pontos_atencao: "a\u0007b" })], "Linha 1\u0000\nLinha\t2"),
      operadora: "Op\u0000era",
    });
    expect(r.resumo).toBe("Linha 1\nLinha\t2");
    expect(r.operadora).toBe("Opera");
    expect(r.fichas[0].nome).toBe("Hotel Tal");
    expect(r.fichas[0].pontos_atencao).toBe("ab");
    expect(JSON.stringify(r)).not.toMatch(/\\u0000/);
  });
});

describe("revisão 2: ficha com fonte e texto gravável", () => {
  const precoWeb = { moeda: "EUR", valor: "180.00", base: "por_noite", site: "booking.com", consultado_em: "2026-12-10", datas: "10 a 17/06" };

  it("P2: preço da web sem link da fonte é recusado, dizendo o campo; sem preço, a lista pode ser vazia", () => {
    expect(mensagens(pesquisa([ficha({ preco_web: precoWeb, links: [] })]))).toMatch(/fichas\[0\]\.links: .*link/);
    expect(mensagens(pesquisa([ficha({ preco_web: null, links: [] })]))).toBe("");
    expect(mensagens(pesquisa([ficha({ preco_web: precoWeb })]))).toBe("");
  });

  it("P2: site e datas do preço da web não podem ser vazios; preço zero não é preço", () => {
    expect(mensagens(pesquisa([ficha({ preco_web: { ...precoWeb, site: "  " } })]))).toContain("fichas[0].preco_web.site");
    expect(mensagens(pesquisa([ficha({ preco_web: { ...precoWeb, datas: "" } })]))).toContain("fichas[0].preco_web.datas");
    expect(mensagens(pesquisa([ficha({ preco_web: { ...precoWeb, valor: "0.00" } })]))).toContain("fichas[0].preco_web.valor");
    expect(mensagens(pesquisa([ficha({ preco_cotacao: { moeda: "EUR", valor: "0", base: "total" } })]))).toContain(
      "fichas[0].preco_cotacao.valor",
    );
  });

  it("avaliação sem a fonte é recusada; sem avaliação, a fonte é opcional", () => {
    expect(mensagens(pesquisa([ficha({ avaliacao: "8,7/10", avaliacao_fonte: null })]))).toContain("fichas[0].avaliacao_fonte");
    expect(mensagens(pesquisa([ficha({ avaliacao: "8,7/10", avaliacao_fonte: " " })]))).toContain("fichas[0].avaliacao_fonte");
    expect(mensagens(pesquisa([ficha({ avaliacao: null, avaliacao_fonte: null })]))).toBe("");
  });

  it("P3: metade solta de um caractere Unicode sai do texto (o Postgres recusa no JSON)", () => {
    const r = pesquisaSchema.parse(
      pesquisa([ficha({ nome: "Hotel \ud83d Tal", pontos_atencao: "a\udc00b \ud83d\ude00" })], "Resumo \ud800"),
    );
    expect(r.fichas[0].nome).toBe("Hotel  Tal");
    expect(r.fichas[0].pontos_atencao).toBe("ab \ud83d\ude00");
    expect(r.resumo).toBe("Resumo");
    expect(JSON.stringify(r)).not.toMatch(/\\ud[89a-f]/i);
  });

  it("texto só de espaços não conta como preenchido; espaços das pontas saem", () => {
    expect(mensagens(pesquisa([ficha({ nome: "   " })]))).toContain("fichas[0].nome");
    expect(mensagens({ ...pesquisa(), operadora: " \n " })).toContain("operadora");
    expect(pesquisaSchema.parse(pesquisa([ficha({ nome: "  Hotel Tal  " })])).fichas[0].nome).toBe("Hotel Tal");
  });

  it("P3: Unicode incompleto dentro do link é recusado, dizendo o campo", () => {
    expect(mensagens(pesquisa([ficha({ links: ["https://a.com/\ud83d"] })]))).toContain("fichas[0].links[0]");
  });

  it("link com usuário e senha embutidos ou sem domínio é recusado", () => {
    for (const l of ["https://booking.com@evil.test/x", "https://user:senha@site.com/", "https://localhost/x", "https://hotel"]) {
      expect(mensagens(pesquisa([ficha({ links: [l] })]))).toContain("fichas[0].links[0]");
    }
  });
});

describe("datas reais", () => {
  const comData = (data_cotacao: string) => ({ ...pesquisa(), data_cotacao });
  it.each(["2027-02-30", "2027-13-01", "2027-02-29", "1899-12-31", "3000-01-01"])("recusa data_cotacao %s", (d) => {
    expect(mensagens(comData(d))).toContain("data_cotacao");
  });
  it("aceita 2028-02-29", () => {
    expect(pesquisaSchema.safeParse(comData("2028-02-29")).success).toBe(true);
  });
  it("recusa consultado_em impossível com o caminho", () => {
    const preco_web = { moeda: "EUR", valor: "1.00", base: "total", site: "x.com", consultado_em: "2027-02-30", datas: "d" };
    expect(mensagens(pesquisa([ficha({ preco_web })]))).toContain("fichas[0].preco_web.consultado_em");
  });
});

describe("passageirosParaPesquisa", () => {
  it("separa adultos, crianças e sem nascimento", () => {
    expect(passageirosParaPesquisa(["1990-01-01", "2015-06-10", "2015-06-11", null], "2027-06-10")).toEqual({
      adultos: 1,
      idadesCriancas: [12, 11],
      semNascimento: 1,
    });
  });
  it("lista vazia", () => {
    expect(passageirosParaPesquisa([], "2027-06-10")).toEqual({ adultos: 0, idadesCriancas: [], semNascimento: 0 });
  });
  it("quem faz 18 no dia do início é adulto", () => {
    expect(passageirosParaPesquisa(["2009-06-10", "2009-06-11"], "2027-06-10")).toEqual({
      adultos: 1,
      idadesCriancas: [17],
      semNascimento: 0,
    });
  });
  it("nascimento ilegível ou depois do início conta como sem nascimento", () => {
    expect(
      passageirosParaPesquisa(["1990-02-30", "abc", "2027-06-11", "2030-01-01", "2027-06-10"], "2027-06-10"),
    ).toEqual({ adultos: 0, idadesCriancas: [0], semNascimento: 4 });
  });
});

describe("lerCodigoViagem", () => {
  it("aceita os formatos da busca do sistema", () => {
    expect(lerCodigoViagem("ECL-0147-01")).toEqual({ cliente: 147, seq: 1 });
    expect(lerCodigoViagem(" ecl 1-1 ")).toEqual({ cliente: 1, seq: 1 });
    expect(lerCodigoViagem("ECL0147 - 2")).toEqual({ cliente: 147, seq: 2 });
    expect(lerCodigoViagem("ECL-0147")).toEqual({ cliente: 147, seq: null });
  });
  it("recusa outro formato", () => {
    for (const c of ["xyz", "", "0147-01", "ECL-", "ECL-1234567-01", "ECL-1-12345", "ECL-1-1 x"]) {
      expect(lerCodigoViagem(c)).toBeNull();
    }
  });
});

describe("decimalDeCentavos", () => {
  it("texto decimal com ponto e dois dígitos", () => {
    expect(decimalDeCentavos(123450n)).toBe("1234.50");
    expect(decimalDeCentavos(5n)).toBe("0.05");
    expect(decimalDeCentavos(0n)).toBe("0.00");
    expect(decimalDeCentavos(-1999n)).toBe("-19.99");
    expect(decimalDeCentavos(900719925474099312n)).toBe("9007199254740993.12");
  });
});

describe("textoPrecoWeb", () => {
  it("encontrado e não encontrado", () => {
    expect(
      textoPrecoWeb({
        moeda: "EUR",
        valor: "180.00",
        base: "por_noite",
        site: "booking.com",
        consultado_em: "2026-12-18",
        datas: "10 a 14/06/2027",
      }),
    ).toBe("encontrado em booking.com em 18/12/2026, para 10 a 14/06/2027");
    expect(textoPrecoWeb(null)).toBe("não encontrado");
  });
});

describe("mascararNomesEmails", () => {
  const nomes = ["Maria Clara de Souza", "Família Souza", "João", "José Antônio"];

  it("troca o nome completo sem olhar acento nem caixa, como palavra inteira", () => {
    expect(mascararNomesEmails("Quarto para MARIA CLARA DE SOUZA.", nomes)).toBe("Quarto para [NOME].");
    expect(mascararNomesEmails("Hotel da maria clara de souza", nomes)).toBe("Hotel da [NOME]");
    expect(mascararNomesEmails("Reserva Jose Antonio e jóse antônio", nomes)).toBe("Reserva [NOME] e [NOME]");
    expect(mascararNomesEmails("Maria  Clara\nde Souza", nomes)).toBe("[NOME]");
  });

  it("troca o grupo do cliente e a forma primeiro + último nome", () => {
    expect(mascararNomesEmails("Viagem da Família Souza a Paris", nomes)).toBe("Viagem da Família [NOME] a Paris") // "Família" abre o nome do grupo: não é dado pessoal;
    expect(mascararNomesEmails("familia souza", nomes)).toBe("familia [NOME]");
    expect(mascararNomesEmails("Check-in em nome de Maria Souza", nomes)).toBe("Check-in em nome de [NOME]");
  });

  it("não troca pedaço de palavra", () => {
    expect(mascararNomesEmails("Souzandra e XJosé", nomes)).toBe("Souzandra e XJosé");
  });

  it("P1: troca também nome de uma palavra e cada parte solta de um nome conhecido", () => {
    expect(mascararNomesEmails("Quarto da Maria, transfer do Souza e do João", nomes)).toBe(
      "Quarto da [NOME], transfer do [NOME] e do [NOME]",
    );
    expect(mascararNomesEmails("Reserva para Clara e Antônio", nomes)).toBe("Reserva para [NOME] e [NOME]");
    expect(mascararNomesEmails("Grupo Alvarenga chega dia 3", ["Alvarenga"])).toBe("Grupo [NOME] chega dia 3");
    expect(mascararNomesEmails("Maria Souzandra", nomes)).toBe("[NOME] Souzandra");
  });

  it("P1: não troca partícula do nome nem palavra genérica no começo do nome do grupo", () => {
    expect(mascararNomesEmails("Café da manhã de cortesia", nomes)).toBe("Café da manhã de cortesia");
    expect(mascararNomesEmails("Quarto família para casal", ["Família Souza", "Casal Prado"])).toBe(
      "Quarto família para casal",
    );
  });

  it("revisão 2, P1: 'são' é verbo, não prefixo de lugar; não há exceção para São/Santa/Santo", () => {
    const hospedes = ["Maria Silva", "Helena Prado", "João"];
    expect(mascararNomesEmails("As hóspedes são Maria Silva e Helena Prado", hospedes)).toBe(
      "As hóspedes são [NOME] e [NOME]",
    );
    expect(mascararNomesEmails("São Maria e Helena as hóspedes", hospedes)).toBe("São [NOME] e [NOME] as hóspedes");
    expect(mascararNomesEmails("Santa Maria e São João del Rei", hospedes)).toBe("Santa [NOME] e São [NOME] del Rei");
  });

  it("revisão 2, P1: cada parte de um nome com hífen, apóstrofo ou ponto também é trocada", () => {
    const cadastro = ["Ana-Maria Souza", "José D'Ávila", "João.Silva Costa"];
    expect(mascararNomesEmails("Reserva da Ana e do Souza", cadastro)).toBe("Reserva da [NOME] e do [NOME]");
    expect(mascararNomesEmails("Maria chega antes", cadastro)).toBe("[NOME] chega antes");
    expect(mascararNomesEmails("Ana Maria Souza", cadastro)).toBe("[NOME]");
    expect(mascararNomesEmails("Sr. Ávila e Sra. Silva", cadastro)).toBe("Sr. [NOME] e Sra. [NOME]");
  });

  it("revisão 2: junta partes vizinhas num [NOME] só, mas não duas pessoas ligadas por 'e'", () => {
    expect(mascararNomesEmails("Maria de Souza", nomes)).toBe("[NOME]");
    expect(mascararNomesEmails("Maria e Clara", nomes)).toBe("[NOME] e [NOME]");
    expect(mascararNomesEmails("Souza, Maria", nomes)).toBe("[NOME], [NOME]");
  });

  it("revisão 2: palavra genérica só é poupada no começo do nome; como sobrenome é trocada", () => {
    expect(mascararNomesEmails("Quarto casal", ["João Casal"])).toBe("Quarto [NOME]");
    expect(mascararNomesEmails("Quarto casal", ["Casal Prado"])).toBe("Quarto casal");
  });

  it("revisão 2: escrita disfarçada (caractere invisível, largura total, acento decomposto) e plural", () => {
    expect(mascararNomesEmails("Ma\u200bria e So\u00aduza", nomes)).toBe("[NOME] e [NOME]");
    expect(mascararNomesEmails("\uff2d\uff41\uff52\uff49\uff41 chega", nomes)).toBe("[NOME] chega");
    expect(mascararNomesEmails("Jose\u0301 chega", nomes)).toBe("[NOME] chega");
    expect(mascararNomesEmails("A família dos Souzas", nomes)).toBe("A família dos [NOME]");
  });

  it("revisão 2: nome entre colchetes não se passa por marcador", () => {
    const r = mascararNomesEmails("Transfer [SOUZA] e [MARIA], depois [Clara]", nomes);
    expect(r).not.toMatch(/souza|maria|clara/i);
  });

  it("revisão 2: controles de direção e letras estilizadas não disfarçam o nome; º, ª e ² ficam como estão", () => {
    expect(mascararNomesEmails("Ma\u202eria e \ud835\udc12\ud835\udc28\ud835\udc2e\ud835\udc33\ud835\udc1a", nomes)).toBe("[NOME] e [NOME]");
    expect(mascararNomesEmails("1º andar, 5ª noite, 30 m², nº 10", nomes)).toBe("1º andar, 5ª noite, 30 m², nº 10");
  });

  it("revisão 2: prepararTexto tira o invisível e traz letra e dígito de largura total para o comum", () => {
    expect(prepararTexto("\uff15\uff12\uff19.982\u200b.247-25")).toBe("529.982.247-25");
    expect(prepararTexto("Y99\u00ad887766 \u2066x\u2069")).toBe("Y99887766 x");
    expect(prepararTexto("1º, 5ª, m² e nº")).toBe("1º, 5ª, m² e nº");
  });

  it("revisão 2: não estraga os marcadores do protegerTexto quando o sobrenome é igual ao marcador", () => {
    const n = ["Carlos Nascimento", "Ana Nome"];
    expect(mascararNomesEmails("nasc. [NASCIMENTO] do Nascimento, [EMAIL] e [NOME]", n)).toBe(
      "nasc. [NASCIMENTO] do [NOME], [EMAIL] e [NOME]",
    );
  });

  it("troca e-mail pelo padrão e e-mail conhecido mesmo fora do padrão", () => {
    expect(mascararNomesEmails("Contato: joana.s+1@exemplo.com.br, ok", [])).toBe("Contato: [EMAIL], ok");
    expect(mascararNomesEmails("Mandar para JOANA@EXEMPLO", [], ["joana@exemplo"])).toBe("Mandar para [EMAIL]");
  });

  it("nomes com hífen e metacaracteres de regex não quebram e são trocados", () => {
    const especiais = ["D'Ávila (Neto)", "Ana-Maria Souza", "João.Silva Costa", "Maria+ Souza", "Jean-Luc Prado Pereira"];
    expect(() => mascararNomesEmails("texto qualquer", especiais)).not.toThrow();
    expect(mascararNomesEmails("Sr. d'avila (neto) chega", especiais)).toBe("Sr. d'[NOME] ([NOME]) chega");
    expect(mascararNomesEmails("Quarto de ANA-MARIA SOUZA", especiais)).toBe("Quarto de [NOME]");
    expect(mascararNomesEmails("joão.silva costa e maria+ souza", especiais)).toBe("[NOME] e [NOME]+ [NOME]");
    expect(mascararNomesEmails("Jean-Luc Pereira e Jean-Luc Prado Pereira", especiais)).toBe("[NOME] e [NOME]");
    // O ponto do nome é literal, não "qualquer caractere".
    expect(mascararNomesEmails("JoãoXSilva Costa", especiais)).toBe("JoãoXSilva [NOME]");
    expect(mascararNomesEmails("Mandar a ana-maria@exemplo", [], ["ana-maria@exemplo"])).toBe("Mandar a [EMAIL]");
  });

  it("texto sem nada a trocar volta igual", () => {
    expect(mascararNomesEmails("Hotel Lumière, Paris", nomes)).toBe("Hotel Lumière, Paris");
    expect(mascararNomesEmails("", nomes)).toBe("");
  });
});

import "server-only";
import { McpServer, type CallToolResult, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { z } from "zod";
import { LIMITES_PESQUISA, lerCodigoViagem, pesquisaSchema } from "@/domain/conector";
import { comUsuarioValidado, type UsuarioAtual } from "@/server/auth";
import {
  MSG_FORMATO,
  buscarViagensConector,
  lerViagemConector,
  salvarPesquisaHoteis,
} from "@/server/conector/ferramentas";

// Servidor MCP do Conector do Claude (spec §6.4), um por requisição, com o usuário do token. Três ferramentas; as
// descrições dizem o que cada uma faz e devolve, sem ordens ao Claude. As recusas voltam como resultado de ferramenta
// (`isError`) com a mensagem em português, nunca como erro HTTP.

const INSTRUCOES = `Conector do sistema da ECLAK (agência de viagens). Serve para ler uma viagem no sistema e salvar nela a pesquisa dos hotéis de uma cotação que a operadora mandou.

A viagem é identificada pelo código ECL, como ECL-0147-01. A leitura traz destino, datas, número de adultos, idades das crianças na data de início, preferências de quarto e alimentação, os itens e as cotações lançadas (fornecedor, moeda e valor); não traz dados pessoais nem valores de venda. Quem é consultor alcança só as próprias viagens.

Cada pesquisa salva é nova (as anteriores ficam no histórico) e tem: operadora, data_cotacao (AAAA-MM-DD, opcional), resumo e uma ficha por hotel com nome, categoria, endereco, avaliacao e avaliacao_fonte, preco_web ({moeda, valor, base, site, consultado_em, datas}, ou null quando não encontrado), preco_cotacao ({moeda, valor, base}, ou null), pontos_atencao e links. Valores com ponto decimal (1234.50) e maiores que zero, moeda com 3 letras (EUR), base "por_noite" ou "total" e links só https://, completos. Com preco_web, a ficha precisa de ao menos um link (a página onde o preço foi encontrado); com avaliacao, precisa de avaliacao_fonte. O preço da web é referência da data da consulta, não tarifa garantida. A pesquisa só é salva com a viagem em edição ou devolvida; até ${LIMITES_PESQUISA.fichas} fichas por pesquisa e ${LIMITES_PESQUISA.porViagemPorDia} pesquisas por viagem por dia.`;

const MSG_INTERNO = "Não foi possível concluir agora, por um erro interno do sistema. Tente de novo em instantes.";
const MSG_DADO =
  "O sistema não conseguiu gravar o que foi enviado. Reescreva os campos de texto só com letras, números e pontuação comuns e envie de novo.";

/**
 * Anuncia o JSON Schema do zod em `tools/list`, mas deixa a validação para a ferramenta: a do SDK devolveria a
 * recusa com prefixo em inglês e o caminho do campo repetido.
 */
function entrada(schema: z.ZodType): StandardSchemaWithJSON {
  const json = z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" }) as Record<string, unknown>;
  return {
    "~standard": {
      version: 1,
      vendor: "eclak",
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: () => json, output: () => json },
    },
  };
}

function caminho(path: readonly PropertyKey[]): string {
  return path.map((p, i) => (typeof p === "number" ? `[${p}]` : i ? `.${String(p)}` : String(p))).join("");
}

/** Mensagens das recusas de entrada, com o campo na frente ("situacao: use …"). */
function erros(e: z.ZodError): string {
  return e.issues.map((i) => (i.path.length ? `${caminho(i.path)}: ${i.message}` : i.message)).join("; ");
}

const codigoSchema = z
  .string({ error: "use o código da viagem em texto, como ECL-0147-01" })
  .max(40, { error: "use o código da viagem, como ECL-0147-01" });

const buscarSchema = z.object({
  codigo: codigoSchema
    .optional()
    .describe("Código ECL da viagem (ECL-0147-01) ou só do cliente (ECL-0147, lista as viagens dele)."),
  situacao: z
    .enum(["em_edicao", "devolvido", "todas"], { error: 'use "em_edicao", "devolvido" ou "todas"' })
    .optional()
    .describe('Sem código: "em_edicao", "devolvido" ou "todas". Sem valor, em edição e devolvidas.'),
});

const lerSchema = z.object({ codigo: codigoSchema.describe("Código ECL da viagem, como ECL-0147-01.") });

const salvarSchema = pesquisaSchema.extend({ codigo: codigoSchema.describe("Código ECL da viagem, como ECL-0147-01.") });

function sucesso(dados: Record<string, unknown>): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(dados) }], structuredContent: dados };
}

function recusa(erro: string): CallToolResult {
  return { content: [{ type: "text", text: erro }], isError: true };
}

/** Roda a ferramenta com o usuário do token; erro inesperado vira recusa genérica (sem texto do banco). */
async function executar(u: UsuarioAtual, ferramenta: string, fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await comUsuarioValidado(u, fn);
  } catch (e) {
    const erro = e as { code?: string; cause?: { code?: string } } | null;
    const code = erro?.code ?? erro?.cause?.code;
    console.error("Erro na ferramenta do conector", { ferramenta, code });
    // Classe 22 do Postgres: o dado enviado não pôde ser gravado. Tentar de novo igual não resolve.
    return recusa(typeof code === "string" && code.startsWith("22") ? MSG_DADO : MSG_INTERNO);
  }
}

export function criarServidorMcp(u: UsuarioAtual): McpServer {
  // A lista de ferramentas não muda durante a conexão: sem `listChanged`, o cliente não abre assinatura de avisos.
  const servidor = new McpServer(
    { name: "eclak-sistema", version: "1.0.0" },
    { instructions: INSTRUCOES, capabilities: { tools: { listChanged: false } } },
  );

  servidor.registerTool(
    "buscar_viagens",
    {
      title: "Buscar viagens",
      description:
        "Lista até 20 viagens que a pessoa conectada alcança, pela data de início: código ECL, destino, início, fim e situação. Sem nome de cliente.",
      inputSchema: entrada(buscarSchema),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      executar(u, "buscar_viagens", async () => {
        const e = buscarSchema.safeParse(args ?? {});
        if (!e.success) return recusa(erros(e.error));
        if (e.data.codigo !== undefined && !lerCodigoViagem(e.data.codigo)) return recusa(MSG_FORMATO);
        return sucesso(await buscarViagensConector(u, e.data));
      }),
  );

  servidor.registerTool(
    "ler_viagem",
    {
      title: "Ler viagem",
      description:
        "Dados de uma viagem para pesquisar hotéis: destino, datas, adultos, idades das crianças, passageiros sem data de nascimento, preferências de quarto e alimentação, itens com as cotações (fornecedor, moeda, valor, se é a escolhida) e as pesquisas já salvas.",
      inputSchema: entrada(lerSchema),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      executar(u, "ler_viagem", async () => {
        const e = lerSchema.safeParse(args ?? {});
        if (!e.success) return recusa(erros(e.error));
        const r = await lerViagemConector(u, e.data.codigo);
        return r.ok ? sucesso({ viagem: r.viagem }) : recusa(r.erro);
      }),
  );

  servidor.registerTool(
    "salvar_pesquisa_hoteis",
    {
      title: "Salvar pesquisa de hotéis",
      description:
        "Grava na viagem uma pesquisa nova de hotéis (cabeçalho com a operadora e a data da cotação, resumo e uma ficha por hotel), sem apagar as anteriores. Devolve o código da viagem e o caminho da seção no sistema.",
      inputSchema: entrada(salvarSchema),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    (args) =>
      executar(u, "salvar_pesquisa_hoteis", async () => {
        const r = await salvarPesquisaHoteis(u, args);
        return r.ok ? sucesso({ codigo: r.codigo, caminho: r.caminho }) : recusa(r.erro);
      }),
  );

  return servidor;
}

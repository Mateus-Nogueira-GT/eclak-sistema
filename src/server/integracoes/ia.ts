import "server-only";
import { configIA, type ConfigIA } from "./config";
import { chamar, ErroIntegracao, type Buscar } from "./http";

// IA atrás de uma interface (R-C4): as telas e actions falam com `ProvedorIA`; trocar de provedor é trocar o adaptador.
// O adaptador é o do OpenRouter (chat completions, formato da OpenAI), com `fetch` e a configuração lida na hora (nada
// em cache, nada lido no import). Os tipos são do sistema, no formato de blocos que o laço do chat usa (`text`,
// `tool_use`, `tool_result`); a tradução para o formato da OpenAI fica toda aqui. Erros saem como `ErroIntegracao`
// (classe e status, nunca o corpo da resposta).

export type BlocoTexto = { type: "text"; text: string };
export type BlocoUsoFerramenta = { type: "tool_use"; id: string; name: string; input: unknown };
export type BlocoResultadoFerramenta = { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
/**
 * Raciocínio do modelo (`reasoning_details` do OpenRouter), guardado como veio para voltar na mensagem `assistant` da
 * rodada seguinte de ferramentas. Só o adaptador lê: o chat só olha `text` e `tool_use`.
 */
export type BlocoRaciocinio = { type: "raciocinio"; detalhes: unknown[] };
/** Blocos de uma resposta do modelo (e do lado `assistant` da conversa). */
export type BlocoIA = BlocoTexto | BlocoUsoFerramenta | BlocoRaciocinio;

export type MensagemIA =
  | { role: "user"; content: string | (BlocoTexto | BlocoResultadoFerramenta)[] }
  | { role: "assistant"; content: string | BlocoIA[] };

export type FerramentaIA = {
  name: string;
  description: string;
  input_schema: { type: "object"; properties?: Record<string, unknown>; required?: string[]; [k: string]: unknown };
  strict?: boolean;
};

export type EsforcoIA = "low" | "medium";

export type PedidoIA = {
  sistema: string;
  mensagens: MensagemIA[];
  ferramentas?: FerramentaIA[];
  esforco: EsforcoIA;
  /** Padrão `MAX_TOKENS_IA` (16000): o raciocínio conta no limite. */
  maxTokens?: number;
  /** Prazo deste pedido em ms; nunca passa de `PRAZO_IA_MS` (o chat usa para caber no prazo da conversa). */
  prazoMs?: number;
};

export type ParadaIA = "end_turn" | "tool_use" | "max_tokens" | "refusal";

export type RespostaIA = {
  /** `refusal`: o modelo (ou o filtro do provedor) recusou; `texto` vem vazio. `null`: parada desconhecida ou erro. */
  parada: ParadaIA | null;
  /** Só o texto da resposta (o raciocínio fica de fora). */
  texto: string;
  /** Conteúdo da resposta, para devolver ao modelo sem edição numa conversa com ferramentas. */
  conteudo: BlocoIA[];
  /** Modelo que respondeu. */
  modelo: string;
  tokensEntrada: number;
  tokensSaida: number;
};

export interface ProvedorIA {
  /** Modelo configurado (o pedido); a resposta traz o que de fato respondeu. */
  readonly modelo: string;
  responder(p: PedidoIA): Promise<RespostaIA>;
}

/** Teto de saída do reescrever e do chat. O raciocínio conta no limite. O "Testar conexão" pede 256. */
export const MAX_TOKENS_IA = 16_000;
/**
 * Chamada interativa (alguém espera na tela). O modelo raciocina, então os 15 s das outras integrações não bastam:
 * 60 s por pedido, nenhuma nova tentativa (um 429 com `retry-after` longo não segura a tela) e prazo total de 90 s.
 * O sinal (`AbortSignal.timeout`) cobre também a leitura da resposta; estourado o prazo, o erro é `rede`.
 */
export const TIMEOUT_IA_MS = 60_000;
export const PRAZO_IA_MS = 90_000;
/** Título do app no OpenRouter (único cabeçalho além da chave: nenhum dado da pessoa vai em cabeçalho). */
export const TITULO_APP = "ECLAK Sistema";

// --- Formato da OpenAI (só o que o adaptador usa) ---

type ChamadaFerramenta = { id: string; type: "function"; function: { name: string; arguments: string } };
type MensagemOpenAI =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ChamadaFerramenta[]; reasoning_details?: unknown[] }
  | { role: "tool"; tool_call_id: string; content: string };

function traduzirMensagens(sistema: string, mensagens: MensagemIA[]): MensagemOpenAI[] {
  const saida: MensagemOpenAI[] = [{ role: "system", content: sistema }];
  for (const m of mensagens) {
    if (typeof m.content === "string") {
      saida.push({ role: m.role, content: m.content });
      continue;
    }
    if (m.role === "user") {
      // Os resultados de ferramenta viram mensagens `tool`, na ordem, logo depois do `assistant` que as pediu; algum
      // texto do usuário no mesmo turno vem depois. O formato da OpenAI não tem marca de erro: o conteúdo vai como
      // veio (o texto do erro já diz o que houve).
      const textos: string[] = [];
      for (const b of m.content) {
        if (b.type === "tool_result") saida.push({ role: "tool", tool_call_id: b.tool_use_id, content: b.content });
        else textos.push(b.text);
      }
      if (textos.length > 0) saida.push({ role: "user", content: textos.join("\n\n") });
      continue;
    }
    // Assistente: o texto e os pedidos de ferramenta vão juntos numa mensagem só, com o raciocínio intacto.
    const textos: string[] = [];
    const chamadas: ChamadaFerramenta[] = [];
    const detalhes: unknown[] = [];
    for (const b of m.content) {
      if (b.type === "text") textos.push(b.text);
      else if (b.type === "tool_use") chamadas.push({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } });
      else detalhes.push(...b.detalhes);
    }
    saida.push({
      role: "assistant",
      content: textos.length > 0 ? textos.join("") : null,
      ...(chamadas.length > 0 ? { tool_calls: chamadas } : {}),
      ...(detalhes.length > 0 ? { reasoning_details: detalhes } : {}),
    });
  }
  return saida;
}

function traduzirFerramenta(f: FerramentaIA) {
  return {
    type: "function" as const,
    function: { name: f.name, description: f.description, parameters: f.input_schema, ...(f.strict !== undefined ? { strict: f.strict } : {}) },
  };
}

/** `arguments` que não é JSON de objeto vira `{}`: a validação (Zod) da ferramenta devolve o erro ao modelo. */
function entradaDe(args: unknown): unknown {
  if (typeof args !== "string") return {};
  try {
    const v: unknown = JSON.parse(args);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function paradaDe(finish: unknown, recusa: boolean, chamadas: number): ParadaIA | null {
  if (recusa || finish === "content_filter") return "refusal";
  if (finish === "tool_calls") return "tool_use";
  // Alguns provedores fecham com `stop` mesmo pedindo ferramenta.
  if (finish === "stop") return chamadas > 0 ? "tool_use" : "end_turn";
  if (finish === "length") return "max_tokens";
  return null;
}

/** Corpo de uma resposta 200 → `RespostaIA`. Sem `choices[0].message` (o OpenRouter pode mandar um erro num 200): `servidor`. */
function lerResposta(json: unknown, modeloPedido: string): RespostaIA {
  const corpo = obj(json);
  const escolha = Array.isArray(corpo?.choices) ? obj(corpo.choices[0]) : null;
  const msg = obj(escolha?.message);
  if (!corpo || !escolha || !msg) throw new ErroIntegracao("servidor", 200);

  const recusa = typeof msg.refusal === "string" && msg.refusal.trim() !== "";
  const conteudo: BlocoIA[] = [];
  if (Array.isArray(msg.reasoning_details) && msg.reasoning_details.length > 0) {
    conteudo.push({ type: "raciocinio", detalhes: msg.reasoning_details });
  }
  const texto = typeof msg.content === "string" ? msg.content : "";
  if (texto !== "") conteudo.push({ type: "text", text: texto });
  const chamadas = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  for (const c of chamadas) {
    const o = obj(c);
    const fn = obj(o?.function);
    if (!o || !fn || typeof o.id !== "string" || typeof fn.name !== "string") continue;
    conteudo.push({ type: "tool_use", id: o.id, name: fn.name, input: entradaDe(fn.arguments) });
  }
  const usos = conteudo.filter((b) => b.type === "tool_use").length;
  const parada = paradaDe(escolha.finish_reason, recusa, usos);
  const uso = obj(corpo.usage);
  return {
    parada,
    texto: parada === "refusal" ? "" : texto,
    conteudo,
    modelo: typeof corpo.model === "string" && corpo.model !== "" ? corpo.model : modeloPedido,
    tokensEntrada: num(uso?.prompt_tokens),
    tokensSaida: num(uso?.completion_tokens),
  };
}

/** Adaptador do OpenRouter. `fetch` injetável (testes e "Testar conexão"); sem ele, o `fetch` global na hora. */
export function provedorOpenRouter(cfg: ConfigIA, opcoes: { fetch?: Buscar; timeoutMs?: number; prazoMs?: number } = {}): ProvedorIA {
  return {
    modelo: cfg.modelo,
    async responder(p) {
      const buscar = opcoes.fetch ?? fetch;
      const prazo = Math.min(opcoes.timeoutMs ?? TIMEOUT_IA_MS, p.prazoMs ?? PRAZO_IA_MS, opcoes.prazoMs ?? PRAZO_IA_MS);
      const corpo = {
        model: cfg.modelo,
        max_tokens: p.maxTokens ?? MAX_TOKENS_IA,
        reasoning: { effort: p.esforco },
        // Nunca usar um provedor que guarda os dados para treino.
        provider: { data_collection: "deny" },
        messages: traduzirMensagens(p.sistema, p.mensagens),
        ...(p.ferramentas?.length ? { tools: p.ferramentas.map(traduzirFerramenta), tool_choice: "auto" } : {}),
      };
      try {
        // `chamar` descarta o corpo de erro sem ler, aborta pelo prazo (também na leitura) e não repete.
        const r = await chamar(buscar, cfg.url, {
          method: "POST",
          headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json", "X-Title": TITULO_APP },
          body: JSON.stringify(corpo),
          timeoutMs: prazo,
        });
        // 402: sem crédito na carteira do OpenRouter (vira `limite`, como o 429).
        if (!r.ok) throw new ErroIntegracao(r.status === 402 ? "limite" : r.classe, r.status);
        return lerResposta(r.json, cfg.modelo);
      } catch (e) {
        const erro = e instanceof ErroIntegracao ? e : new ErroIntegracao("servidor", null);
        // Só a classe e o status (nunca o corpo da resposta).
        console.error("Falha na IA", { classe: erro.classe, status: erro.status });
        throw erro;
      }
    },
  };
}

let substituto: ProvedorIA | null = null;

/** Só em testes: um provedor falso no lugar do OpenRouter (null volta ao normal). */
export function definirProvedorIAParaTestes(p: ProvedorIA | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("Só em testes");
  substituto = p;
}

/** Provedor da IA, ou null quando desligada (sem `OPENROUTER_API_KEY`). Configuração lida na chamada. */
export function provedorIA(): ProvedorIA | null {
  if (substituto) return substituto;
  const cfg = configIA();
  return cfg ? provedorOpenRouter(cfg) : null;
}

/** "Testar conexão": um pedido mínimo; qualquer resposta 200 conta como funcionando (o texto não importa). */
export async function testarIA(cfg: ConfigIA, buscar: Buscar): Promise<{ ok: true } | { ok: false; classe: ErroIntegracao["classe"] }> {
  try {
    await provedorOpenRouter(cfg, { fetch: buscar }).responder({
      sistema: "Responda apenas: ok",
      mensagens: [{ role: "user", content: "Teste de conexão." }],
      esforco: "low",
      maxTokens: 256,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, classe: e instanceof ErroIntegracao ? e.classe : "servidor" };
  }
}

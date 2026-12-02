#!/usr/bin/env node
// Servidor falso local para verificação visual do agente do chat (Trello, Google Drive, Token do Google e OpenRouter).
// Fora do build. Escuta só em 127.0.0.1 (porta padrão 4010). Nunca chama serviços reais.

import { createServer } from "node:http";

const PORTA = Number(process.env.PORT ?? 4010);
const CODIGO_PADRAO = process.env.VIAGEM_TESTE ?? "ECL-0001-01";
const CARTAO_ID = "card-falso-1";
const PASTA_VIAGEM_ID = "pasta-viagem-1";
const PUBLICO_ID = "pub-falso-1";
const INTERNO_ID = "int-falso-1";

const listas = [
  { id: "lista-op", name: "Operações" },
  { id: "lista-em", name: "Emissão" },
  { id: "lista-ok", name: "Concluído" },
];

const arvoreDrive = {
  "raiz-falsa": { id: "raiz-falsa", name: "Viagens ECLAK", mimeType: "application/vnd.google-apps.folder", parents: [] },
  [PASTA_VIAGEM_ID]: {
    id: PASTA_VIAGEM_ID,
    name: "ECL-0001_RIBEIRO_ITALIA_20270814-20270901",
    mimeType: "application/vnd.google-apps.folder",
    parents: ["raiz-falsa"],
    webViewLink: `https://drive.google.com/drive/folders/${PASTA_VIAGEM_ID}`,
  },
  [PUBLICO_ID]: {
    id: PUBLICO_ID,
    name: "Público",
    mimeType: "application/vnd.google-apps.folder",
    parents: [PASTA_VIAGEM_ID],
    webViewLink: `https://drive.google.com/drive/folders/${PUBLICO_ID}`,
  },
  [INTERNO_ID]: {
    id: INTERNO_ID,
    name: "Uso interno",
    mimeType: "application/vnd.google-apps.folder",
    parents: [PASTA_VIAGEM_ID],
    webViewLink: `https://drive.google.com/drive/folders/${INTERNO_ID}`,
  },
};

function lerCorpo(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

/** Resposta no formato da OpenAI (chat completions). */
function respostaOpenRouter(body, finish, message) {
  return {
    id: "gen-falso",
    object: "chat.completion",
    model: body.model ?? "openai/gpt-6.2-sol",
    choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", ...message } }],
    usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 },
  };
}

/**
 * OpenRouter (chat completions, formato da OpenAI). Uma volta de ferramenta, para a passada no navegador:
 * - a última mensagem é do usuário e contém "minhas tarefas": pede a ferramenta `minhas_tarefas` ({});
 * - a última mensagem é `role: "tool"` (o resultado da ferramenta): responde com um texto curto com o tamanho do resultado;
 * - o resto: um texto fixo, sem pedir ferramenta.
 * Decide só pela última mensagem, então a mesma pergunta funciona de novo na mesma conversa.
 */
function responderOpenRouter(body) {
  const mensagens = Array.isArray(body.messages) ? body.messages : [];
  const ultima = mensagens[mensagens.length - 1];
  if (ultima?.role === "tool") {
    const tamanho = typeof ultima.content === "string" ? ultima.content.length : 0;
    return respostaOpenRouter(body, "stop", {
      content: `Consultei as suas tarefas pela ferramenta minhas_tarefas (resultado com ${tamanho} caracteres).`,
    });
  }
  const texto = ultima?.role === "user" && typeof ultima.content === "string" ? ultima.content.toLowerCase() : "";
  if (texto.includes("minhas tarefas")) {
    return respostaOpenRouter(body, "tool_calls", {
      content: null,
      tool_calls: [{ id: `call-falso-${Date.now()}`, type: "function", function: { name: "minhas_tarefas", arguments: "{}" } }],
      reasoning_details: [{ type: "reasoning.text", text: "O usuário pediu as tarefas dele.", index: 0 }],
    });
  }
  return respostaOpenRouter(body, "stop", {
    content: `Resposta do OpenRouter falso. Cartão da viagem ${CODIGO_PADRAO}: https://trello.com/c/${CARTAO_ID} e pasta no Drive: https://drive.google.com/drive/folders/${PASTA_VIAGEM_ID}`,
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORTA}`);
  const metodo = req.method ?? "GET";
  const raw = await lerCorpo(req);
  const path = url.pathname;

  // 1) OpenRouter (OPENROUTER_API_URL=http://127.0.0.1:4010/api/v1/chat/completions)
  if (metodo === "POST" && path === "/api/v1/chat/completions") {
    const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    return json(res, 200, responderOpenRouter(body));
  }

  // 2) Google OAuth Token
  if (metodo === "POST" && (path === "/token" || path === "/")) {
    return json(res, 200, { access_token: "ya29.token-falso-visual", expires_in: 3600, token_type: "Bearer" });
  }

  // 3) Google Drive API
  if (path.startsWith("/upload/drive/v3/files") && metodo === "POST") {
    return json(res, 200, {
      id: "arq-enviado-1",
      webViewLink: "https://drive.google.com/file/d/arq-enviado-1/view",
    });
  }
  if (path.startsWith("/drive/v3/files")) {
    const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (m && metodo === "GET") {
      const id = decodeURIComponent(m[1]);
      return arvoreDrive[id] ? json(res, 200, arvoreDrive[id]) : json(res, 404, { error: "not found" });
    }
    if (m && metodo === "PATCH") {
      return json(res, 200, { id: decodeURIComponent(m[1]) });
    }
    if (path === "/drive/v3/files" && metodo === "GET") {
      return json(res, 200, { files: Object.values(arvoreDrive).filter((x) => x.id !== "raiz-falsa") });
    }
    if (path === "/drive/v3/files" && metodo === "POST") {
      return json(res, 200, { id: "pasta-nova-1", webViewLink: "https://drive.google.com/drive/folders/pasta-nova-1" });
    }
  }

  // 4) Trello API (aceita /1/... ou sem /1)
  const trelloPath = path.startsWith("/1/") ? path.slice(2) : path;
  if (metodo === "GET" && trelloPath === "/lists/lista-op") {
    return json(res, 200, { id: "lista-op", idBoard: "board-1", name: "Operações" });
  }
  if (metodo === "GET" && trelloPath === "/boards/board-1/lists") {
    return json(res, 200, listas);
  }
  if (metodo === "GET" && trelloPath === "/boards/board-1/cards/open") {
    return json(res, 200, [
      {
        id: CARTAO_ID,
        name: `${CODIGO_PADRAO} · RIBEIRO · Itália`,
        idList: "lista-op",
        due: null,
        dueComplete: false,
        shortUrl: `https://trello.com/c/${CARTAO_ID}`,
      },
    ]);
  }
  if (metodo === "GET" && trelloPath === `/cards/${CARTAO_ID}`) {
    return json(res, 200, {
      id: CARTAO_ID,
      idBoard: "board-1",
      name: `${CODIGO_PADRAO} · RIBEIRO · Itália`,
      desc: "Viagem de exemplo para verificação visual.",
      idList: "lista-op",
      due: null,
      dueComplete: false,
      shortUrl: `https://trello.com/c/${CARTAO_ID}`,
      checklists: [{ id: "chk-1", name: "Tarefas da venda", checkItems: [{ id: "it-1", name: "Reservar hotel", state: "incomplete" }] }],
      actions: [],
    });
  }
  if (metodo === "POST" && trelloPath === `/cards/${CARTAO_ID}/actions/comments`) {
    const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
    if (String(body.text ?? "").includes("FORCAR_ERRO")) {
      return json(res, 500, { error: "falha simulada" });
    }
    return json(res, 200, { id: "act-1" });
  }
  if (metodo === "POST" && trelloPath === "/cards") {
    return json(res, 200, { id: "card-novo", shortUrl: "https://trello.com/c/card-novo" });
  }
  if (metodo === "PUT" && trelloPath.startsWith("/cards/")) {
    return json(res, 200, { id: CARTAO_ID });
  }

  json(res, 404, { error: "rota não simulada", metodo, path });
});

server.listen(PORTA, "127.0.0.1", () => {
  console.log(`Servidor falso de integrações ouvindo em http://127.0.0.1:${PORTA}`);
});

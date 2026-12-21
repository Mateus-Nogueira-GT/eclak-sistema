// Chat com IA: limites da conversa (os mesmos na tela e na action) e o histórico que a tela manda ao servidor.

import type { Proposta } from "./chat-acoes";

export const MAX_MENSAGENS_CHAT = 30;
export const MAX_CARACTERES_CHAT = 4000;

export type MensagemChat = { de: "eu" | "ia"; texto: string };

/**
 * O que vai ao servidor: as últimas mensagens (até 30) começando numa pergunta, sem os balões de erro, cada uma cortada
 * em 4.000 caracteres (a resposta da IA não tem esse limite e, inteira, travaria as perguntas seguintes). A nota de
 * cartões pendentes (`valeAte`) sai quando eles expiram: a partir daí a ação pode ser proposta de novo.
 */
export function historicoParaEnviar(
  msgs: (MensagemChat & { erro?: boolean; valeAte?: string })[],
  agora: number = Date.now(),
): MensagemChat[] {
  let corte = msgs
    .filter((m) => !m.erro && !(m.valeAte && Date.parse(m.valeAte) <= agora))
    .map(({ de, texto }) => ({ de, texto: texto.slice(0, MAX_CARACTERES_CHAT) }))
    .slice(-MAX_MENSAGENS_CHAT);
  while (corte.length && corte[0].de !== "eu") corte = corte.slice(1);
  return corte;
}

export const DOMINIOS_LINK_CHAT = ["drive.google.com", "docs.google.com"] as const;

export type ParteTextoChat = { tipo: "texto"; valor: string } | { tipo: "link"; url: string };

function dominioPermitido(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return DOMINIOS_LINK_CHAT.some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

const URL_RE = /https?:\/\/[^\s<>()]+/g;

function apararPontuacao(bruta: string): [string, string] {
  let fim = bruta.length;
  while (fim > 0 && /[.,;:!?\]}'"]/.test(bruta[fim - 1])) fim--;
  return [bruta.slice(0, fim), bruta.slice(fim)];
}

/**
 * Divide o texto em trechos comuns e links clicáveis só para `https:` dos domínios permitidos (`drive.google.com`,
 * `docs.google.com`). Qualquer outro endereço fica como texto.
 */
export function partesComLink(texto: string): ParteTextoChat[] {
  const partes: ParteTextoChat[] = [];
  const empurrarTexto = (valor: string) => {
    if (!valor) return;
    const ultima = partes[partes.length - 1];
    if (ultima?.tipo === "texto") ultima.valor += valor;
    else partes.push({ tipo: "texto", valor });
  };
  let pos = 0;
  for (const m of texto.matchAll(URL_RE)) {
    const idx = m.index ?? 0;
    if (idx > pos) empurrarTexto(texto.slice(pos, idx));
    const [url, resto] = apararPontuacao(m[0]);
    if (url && dominioPermitido(url)) {
      partes.push({ tipo: "link", url });
      if (resto) empurrarTexto(resto);
    } else {
      empurrarTexto(m[0]);
    }
    pos = idx + m[0].length;
  }
  if (pos < texto.length) empurrarTexto(texto.slice(pos));
  return partes;
}

const SAUDACAO_SISTEMA =
  "Posso tirar dúvidas sobre como usar o sistema, consultar informações do seu nível de acesso e propor ações de operação e comercial. Nada é alterado sem a sua confirmação.";

/** Saudação inicial do chat conforme as integrações ligadas (spec 2026-12-15 §9). */
export function saudacaoDoChat({ drive }: { drive: boolean }): string {
  if (drive) {
    return "Posso tirar dúvidas sobre como usar o sistema, consultar dados e arquivos do Drive no seu nível de acesso e propor ações. Nada é alterado sem a sua confirmação.";
  }
  return SAUDACAO_SISTEMA;
}

/** Rodapé do painel do chat (spec 2026-12-15 §9). */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- mantém a assinatura compatível com chamadores antigos
export function rodapeDoChat(opcoes: { drive: boolean }): string {
  return "Segue o seu nível de acesso. Nenhuma ação é executada sem a sua confirmação. A conversa some ao recarregar a página.";
}

/** Linha fixa acrescentada ao histórico enviado ao modelo depois de confirmar ou cancelar uma proposta (spec §6.4). */
export function notaDeDecisao(
  decisao: "confirmou" | "cancelou",
  titulo: string,
  detalhe?: string,
): string {
  const acao = titulo.toLowerCase();
  if (decisao === "cancelou") return `[A pessoa cancelou: ${acao}.]`;
  return `[A pessoa confirmou: ${acao}. Resultado: ${detalhe ?? "feito"}.]`;
}

/** Por ação na nota de pendentes: com até 3 ações por pergunta, a nota inteira cabe em `MAX_CARACTERES_CHAT`. */
const MAX_DETALHE_PENDENTE = 1000;

/** Nota ao modelo com as ações que ficaram em cartões quando a resposta falhou (ele não vê o balão de erro). */
function notaDePendentes(propostas: readonly Proposta[]): string {
  const acoes = propostas.map((p, i) => {
    const detalhe = p.linhas.map(([rotulo, valor]) => `${rotulo}: ${valor.replace(/\s+/g, " ").trim()}`).join("; ");
    const cortado = detalhe.length > MAX_DETALHE_PENDENTE ? `${detalhe.slice(0, MAX_DETALHE_PENDENTE)}…` : detalhe;
    return `${i + 1}. ${p.titulo} (${cortado})`;
  });
  return `[A resposta falhou, mas estas ações já foram propostas em cartões na tela e cada uma aguarda a pessoa confirmar ou cancelar, salvo decisão informada depois desta nota. Não proponha de novo as que aguardam decisão. ${acoes.join(" ")}]`;
}

/**
 * O que entra na conversa quando a resposta falha. Sem cartões: só o balão de erro. Com cartões registrados antes da
 * falha: o balão diz que eles continuam valendo (sem o "Tente de novo" do erro, que levaria a uma ação em dobro) e uma
 * nota oculta conta ao modelo, na pergunta seguinte, o que já foi proposto.
 */
export function mensagensDaFalha(
  erro: string,
  propostas: Proposta[],
): (MensagemChat & { erro?: boolean; oculto?: boolean; propostas?: Proposta[]; valeAte?: string })[] {
  if (propostas.length === 0) return [{ de: "ia", texto: erro, erro: true }];
  const motivo = erro.replace(/\s*\bTente [^.]*\.?/g, "").trim().replace(/([^.])$/, "$1.");
  const texto = ["A resposta falhou.", motivo, "As ações abaixo continuam valendo: confirme ou cancele cada uma, sem repetir o pedido."]
    .filter(Boolean)
    .join(" ");
  const valeAte = propostas.map((p) => p.expiraEm).reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
  return [
    { de: "ia", texto, erro: true, propostas },
    { de: "eu", texto: notaDePendentes(propostas), oculto: true, valeAte },
  ];
}

import "server-only";
import { TAMANHO_MAXIMO_ANEXO } from "@/domain/anexos";
import { normalizarReserva, type OperadoraInfotera, type ReservaNormalizada } from "@/domain/infotera";
import type { ClasseErro } from "@/domain/integracoes";
import type { ConfigInfotera } from "./config";
import { baixar, chamar, type Buscar, type RespostaBytes } from "./http";

// Cliente SÓ DE LEITURA da Infotravel (Infotera). Caminhos permitidos: POST /authenticate, GET
// /backoffice/booking/search e GET /booking/{id} (sem syncWithProviders nem isDocument), mais o GET do arquivo.
// Nenhuma credencial, token ou URL de arquivo sai daqui em log, erro ou retorno.
//
// Cota: a Infotravel limita as chamadas por credencial (10 por segundo). Toda chamada deste cliente (login, busca,
// detalhe e arquivo), venha do agendador, do aviso da operadora ou das telas, passa pela mesma fila por operadora
// (`aguardarVez`): os inícios ficam a pelo menos `intervaloMs` um do outro. A fila vive na memória deste processo: com
// mais de uma instância do servidor, cada uma teria a sua (hoje o Railway roda uma).

/** `semTempo`: a chamada nem saiu, porque a vez na fila (ou o login em andamento) não cabia no prazo de quem pediu. */
type Falha = { ok: false; classe: ClasseErro; semTempo?: true };
const SEM_TEMPO: Falha = { ok: false, classe: "rede", semTempo: true };

// Token, login em andamento e fila ficam num único lugar por processo. O Next pode carregar este módulo mais de uma
// vez (rotas e Server Actions em pacotes separados); em `globalThis` a fila da credencial é uma só para todos.
/** Login em andamento: quantos chamadores ainda esperam por ele e como cancelá-lo quando não sobra nenhum. */
type LoginEmCurso = { promessa: Promise<{ ok: true; token: string } | Falha>; esperando: number; cancelar: AbortController };

type EstadoInfotera = {
  tokens: Map<OperadoraInfotera, { token: string; expiraEm: number }>;
  logins: Map<OperadoraInfotera, LoginEmCurso>;
  vagas: Map<OperadoraInfotera, { cauda: Promise<void>; ultimo: number }>;
};
const global = globalThis as typeof globalThis & { __eclakInfotera?: EstadoInfotera };
const estado: EstadoInfotera = (global.__eclakInfotera ??= { tokens: new Map(), logins: new Map(), vagas: new Map() });
const { tokens, logins, vagas } = estado;

// `tokens`: só em memória, por operadora; vale `expire_seconds − 60 s`.

/** Para os testes. */
export function esquecerTokensInfotera(): void {
  tokens.clear();
  logins.clear();
  vagas.clear();
}

/**
 * Fila da credencial, uma por operadora: `cauda` encadeia quem espera e `ultimo` é o instante em que a última chamada
 * SAIU de verdade. O intervalo é medido a partir dele na hora de sair, não agendado de antemão: se o processo ficar
 * travado e várias esperas vencerem juntas, elas continuam saindo uma a uma, cada qual `intervaloMs` depois da anterior.
 */
// (`vagas` está em `estado`, acima.)

const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `valor` de `p`, ou `noPrazo` se o prazo chegar antes (quem espera não passa do próprio prazo). */
function atePrazo<T>(p: Promise<T>, prazoAte: number | undefined, noPrazo: T): Promise<T> {
  if (prazoAte === undefined) return p;
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<T>((r) => (relogio = setTimeout(() => r(noPrazo), Math.max(0, prazoAte - Date.now()))));
  return Promise.race([p, prazo]).finally(() => clearTimeout(relogio));
}

/**
 * Espera a vez desta chamada na fila da credencial. `false` quando a vez não chega antes do prazo: a chamada nem
 * começa (e não conta como saída).
 */
async function aguardarVez(op: OperadoraInfotera, intervaloMs: number, prazoAte: number | undefined, sinal?: AbortSignal): Promise<boolean> {
  const semTempo = () => (prazoAte !== undefined && Date.now() >= prazoAte) || sinal?.aborted === true;
  // Quem foi cancelado (o login que ninguém mais espera) sai da fila na hora, sem gastar a vez.
  const cancelado = new Promise<false>((r) => sinal?.addEventListener("abort", () => r(false), { once: true }));
  if (intervaloMs <= 0) return !semTempo();
  const fila = vagas.get(op) ?? { cauda: Promise.resolve(), ultimo: 0 };
  vagas.set(op, fila);
  let liberar!: () => void;
  const minha = new Promise<void>((r) => (liberar = r));
  const anterior = fila.cauda;
  fila.cauda = anterior.then(() => minha);
  try {
    // Quem está na frente sai primeiro (ou desiste); quem desiste pelo prazo não segura a fila.
    if (!(await Promise.race([atePrazo(anterior.then(() => true), prazoAte, false), cancelado]))) return false;
    for (;;) {
      if (semTempo()) return false;
      const falta = fila.ultimo + intervaloMs - Date.now();
      if (falta <= 0) break;
      if (prazoAte !== undefined && Date.now() + falta >= prazoAte) return false;
      await Promise.race([dormir(falta), cancelado]);
    }
    if (semTempo()) return false;
    fila.ultimo = Date.now();
    return true;
  } finally {
    liberar();
  }
}

// `logins`: login em andamento por operadora; chamadas simultâneas esperam o mesmo login.

const FOLGA_MS = 60_000;

/**
 * `prazoAte`: instante (ms) em que toda chamada desta leva acaba (o lote do cron); sem ele, só o timeout de cada uma.
 * `intervaloMs`: troca o intervalo da fila da credencial (os testes passam 0). `sinal`: cancela a espera e a chamada.
 */
type Prazo = { prazoAte?: number; intervaloMs?: number; sinal?: AbortSignal };

const vez = (cfg: ConfigInfotera, prazo: Prazo): Promise<boolean> =>
  aguardarVez(cfg.operadora, prazo.intervaloMs ?? cfg.intervaloMs, prazo.prazoAte, prazo.sinal);

async function autenticarUmaVez(cfg: ConfigInfotera, buscar: Buscar, prazo: Prazo): Promise<{ ok: true; token: string } | Falha> {
  const { prazoAte } = prazo;
  if (!(await vez(cfg, prazo))) return SEM_TEMPO;
  // `redirect: "manual"`: um 307/308 reenviaria o corpo com a senha para outro endereço; 3xx vira `recusado`.
  const r = await chamar(buscar, `${cfg.base}/authenticate`, {
    prazoAte,
    signal: prazo.sinal,
    redirect: "manual",
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ username: cfg.usuario, password: cfg.senha, client: cfg.client, agency: cfg.agencia }),
  });
  if (!r.ok) {
    // Credencial errada volta 400 (e 401/403): tudo isso é "credencial recusada".
    return { ok: false, classe: r.status === 400 ? "autenticacao" : r.classe };
  }
  const j = r.json as { accessToken?: unknown; expire_seconds?: unknown } | null;
  const token = typeof j?.accessToken === "string" && j.accessToken ? j.accessToken : null;
  if (!token) return { ok: false, classe: "servidor" };
  const bruto = j?.expire_seconds;
  const seg =
    typeof bruto === "number" && Number.isFinite(bruto)
      ? bruto
      : typeof bruto === "string" && /^\d+$/.test(bruto)
        ? Number(bruto)
        : 0;
  tokens.set(cfg.operadora, { token, expiraEm: Date.now() + seg * 1000 - FOLGA_MS });
  return { ok: true, token };
}

/**
 * Um login por vez por operadora, compartilhado entre quem precisa dele ao mesmo tempo:
 * - com o prazo de quem pede já vencido, nada começa;
 * - o login roda SEM o prazo de quem o começou (só com o timeout da chamada), para não derrubar quem entrou depois sem
 *   prazo (o aviso da operadora); cada um espera só até o PRÓPRIO prazo;
 * - quando o último que esperava desiste, o login é cancelado (inclusive a espera dele na fila): não fica chamada à
 *   operadora rodando depois de o lote do cron ter terminado. Se outro ainda espera, o login segue para ele.
 */
async function autenticar(cfg: ConfigInfotera, buscar: Buscar, prazo: Prazo): Promise<{ ok: true; token: string } | Falha> {
  if (prazo.prazoAte !== undefined && Date.now() >= prazo.prazoAte) return SEM_TEMPO;
  let em = logins.get(cfg.operadora);
  if (!em) {
    const cancelar = new AbortController();
    const novo: LoginEmCurso = { esperando: 0, cancelar, promessa: Promise.resolve(SEM_TEMPO) };
    novo.promessa = autenticarUmaVez(cfg, buscar, { intervaloMs: prazo.intervaloMs, sinal: cancelar.signal }).finally(() => {
      if (logins.get(cfg.operadora) === novo) logins.delete(cfg.operadora);
    });
    logins.set(cfg.operadora, novo);
    em = novo;
  }
  em.esperando++;
  try {
    return await atePrazo<{ ok: true; token: string } | Falha>(em.promessa, prazo.prazoAte, SEM_TEMPO);
  } finally {
    em.esperando--;
    // Ninguém mais espera e o login ainda não terminou (se tivesse terminado, já teria saído do mapa): cancela.
    if (em.esperando === 0 && logins.get(cfg.operadora) === em) {
      logins.delete(cfg.operadora);
      em.cancelar.abort();
    }
  }
}

async function tokenValido(cfg: ConfigInfotera, buscar: Buscar, prazo: Prazo): Promise<{ ok: true; token: string } | Falha> {
  const t = tokens.get(cfg.operadora);
  if (t && t.expiraEm > Date.now()) return { ok: true, token: t.token };
  return autenticar(cfg, buscar, prazo);
}

/** GET autenticado; um 401 reautentica e repete uma vez. */
async function ler(
  cfg: ConfigInfotera,
  buscar: Buscar,
  caminho: string,
  prazo: Prazo,
): Promise<{ ok: true; json: unknown } | (Falha & { status?: number | null })> {
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    const t = await tokenValido(cfg, buscar, prazo);
    if (!t.ok) return t;
    if (!(await vez(cfg, prazo))) return SEM_TEMPO;
    const r = await chamar(buscar, `${cfg.base}${caminho}`, {
      prazoAte: prazo.prazoAte,
      redirect: "manual",
      method: "GET",
      headers: { Authorization: `Bearer ${t.token}`, "Content-Type": "application/json", Accept: "application/json" },
    });
    if (r.ok) return { ok: true, json: r.json };
    if (r.status === 401 && tentativa === 0) {
      // Só descarta se ainda é o token que levou o 401 (outra chamada pode já ter renovado).
      if (tokens.get(cfg.operadora)?.token === t.token) tokens.delete(cfg.operadora);
      continue;
    }
    return { ok: false, classe: r.classe, status: r.status };
  }
  return { ok: false, classe: "autenticacao" };
}

const SEM_TEMPO_ARQUIVO = { ok: false, classe: "rede", status: null, semTempo: true } as const;

function origem(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * De onde o SERVIDOR aceita baixar um arquivo da reserva (a URL vem da resposta da operadora): o host da própria API
 * (`daApi`, o único que recebe o token) ou um host https da lista `hostsArquivos`, na porta padrão e sem usuário na
 * URL. Qualquer outro destino (rede interna, metadados da nuvem, outro site) não é chamado.
 */
export function destinoDoArquivo(cfg: ConfigInfotera, url: string): { permitido: boolean; daApi: boolean } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { permitido: false, daApi: false };
  }
  if (u.origin === origem(cfg.base)) return { permitido: true, daApi: true };
  if (u.protocol !== "https:" || u.username || u.password || (u.port !== "" && u.port !== "443")) return { permitido: false, daApi: false };
  const host = u.hostname.toLowerCase();
  return { permitido: cfg.hostsArquivos.some((h) => (h.startsWith(".") ? host.endsWith(h) : host === h)), daApi: false };
}

/** `prazo.prazoAte`: o lote do cron passa o fim do seu tempo; nenhuma chamada deste cliente passa dele. */
export function clienteInfotera(cfg: ConfigInfotera, buscar: Buscar = fetch, prazo: Prazo = {}) {
  return {
    /** Só o login. */
    async testar(): Promise<{ ok: true } | Falha> {
      const r = await autenticar(cfg, buscar, prazo);
      return r.ok ? { ok: true } : r;
    },

    /** Reservas criadas na janela (`yyyy-MM-dd`). */
    async listarIds(inicio: string, fim: string): Promise<{ ok: true; ids: { id: string; status: string }[] } | Falha> {
      const q = new URLSearchParams({ start: inicio, end: fim, searchType: "CREATION" });
      const r = await ler(cfg, buscar, `/backoffice/booking/search?${q.toString()}`, prazo);
      if (!r.ok) return { ok: false, classe: r.classe };
      const j = r.json as { bookings?: unknown } | unknown[] | null;
      const lista = Array.isArray(j) ? j : j && Array.isArray(j.bookings) ? j.bookings : null;
      if (!lista) return { ok: false, classe: "servidor" };
      const ids: { id: string; status: string }[] = [];
      for (const e of lista) {
        const o = e as { id?: unknown; status?: unknown } | null;
        if (typeof o?.id !== "number" || !Number.isInteger(o.id)) continue;
        ids.push({ id: String(o.id), status: typeof o.status === "string" ? o.status : "" });
      }
      return { ok: true, ids };
    },

    /**
     * 403 numa reserva (com o login aceito) é "esta reserva não é da agência", não credencial recusada: vira
     * `recusado`, para o agendador não parar o lote inteiro por causa de uma reserva.
     */
    async detalhe(id: string): Promise<{ ok: true; reserva: ReservaNormalizada } | Falha> {
      if (!/^\d+$/.test(id)) return { ok: false, classe: "recusado" };
      const r = await ler(cfg, buscar, `/booking/${id}`, prazo);
      if (!r.ok) return r.status === 403 ? { ok: false, classe: "recusado" } : r.semTempo ? SEM_TEMPO : { ok: false, classe: r.classe };
      const reserva = normalizarReserva(r.json);
      return reserva ? { ok: true, reserva } : { ok: false, classe: "servidor" };
    },

    /** Destino aceito para download pelo servidor (ver `destinoDoArquivo`). */
    destino: (url: string) => destinoDoArquivo(cfg, url),

    /**
     * Só destinos de `destinoDoArquivo`; o resto é `recusado` sem chamada. O token só vai para o host da API. Falha
     * do LOGIN volta com `status: null` (a de um 401/403 do arquivo traz o status).
     */
    async baixarArquivo(url: string): Promise<RespostaBytes | (RespostaBytes & { ok: false; semTempo: true })> {
      const destino = destinoDoArquivo(cfg, url);
      if (!destino.permitido) return { ok: false, classe: "recusado", status: null };
      const headers: Record<string, string> = {};
      if (destino.daApi) {
        const t = await tokenValido(cfg, buscar, prazo);
        if (!t.ok) return t.semTempo ? SEM_TEMPO_ARQUIVO : { ok: false, classe: t.classe, status: null };
        headers.Authorization = `Bearer ${t.token}`;
      }
      if (!(await vez(cfg, prazo))) return SEM_TEMPO_ARQUIVO;
      return baixar(buscar, url, { method: "GET", headers, redirect: "manual", maxBytes: TAMANHO_MAXIMO_ANEXO, prazoAte: prazo.prazoAte });
    },
  };
}

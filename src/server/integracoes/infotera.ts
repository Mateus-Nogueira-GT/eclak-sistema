import "server-only";
import { TAMANHO_MAXIMO_ANEXO } from "@/domain/anexos";
import { normalizarReserva, type OperadoraInfotera, type ReservaNormalizada } from "@/domain/infotera";
import type { ClasseErro } from "@/domain/integracoes";
import type { ConfigInfotera } from "./config";
import { baixar, chamar, urlDeTeste, type Buscar, type RespostaBytes } from "./http";

// Cliente SÓ DE LEITURA da Infotravel (Infotera). Caminhos permitidos: POST /authenticate, GET
// /backoffice/booking/search e GET /booking/{id} (sem syncWithProviders nem isDocument), mais o GET do arquivo.
// Nenhuma credencial, token ou URL de arquivo sai daqui em log, erro ou retorno.

type Falha = { ok: false; classe: ClasseErro };

/** Token só em memória, por operadora. Vale `expire_seconds − 60 s`. */
const tokens = new Map<OperadoraInfotera, { token: string; expiraEm: number }>();

/** Para os testes. */
export function esquecerTokensInfotera(): void {
  tokens.clear();
  logins.clear();
}

/** Login em andamento por operadora: chamadas simultâneas esperam o mesmo login. */
const logins = new Map<OperadoraInfotera, Promise<{ ok: true; token: string } | Falha>>();

const FOLGA_MS = 60_000;

/** `prazoAte`: instante (ms) em que toda chamada desta leva acaba (o lote do cron); sem ele, só o timeout de cada uma. */
type Prazo = { prazoAte?: number };

async function autenticarUmaVez(cfg: ConfigInfotera, buscar: Buscar, { prazoAte }: Prazo): Promise<{ ok: true; token: string } | Falha> {
  // `redirect: "manual"`: um 307/308 reenviaria o corpo com a senha para outro endereço; 3xx vira `recusado`.
  const r = await chamar(buscar, `${cfg.base}/authenticate`, {
    prazoAte,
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

function autenticar(cfg: ConfigInfotera, buscar: Buscar, prazo: Prazo): Promise<{ ok: true; token: string } | Falha> {
  const em = logins.get(cfg.operadora);
  if (em) return em;
  const p = autenticarUmaVez(cfg, buscar, prazo).finally(() => {
    if (logins.get(cfg.operadora) === p) logins.delete(cfg.operadora);
  });
  logins.set(cfg.operadora, p);
  return p;
}

async function tokenValido(cfg: ConfigInfotera, buscar: Buscar, prazo: Prazo): Promise<{ ok: true; token: string } | Falha> {
  const t = tokens.get(cfg.operadora);
  if (t && t.expiraEm > Date.now()) return { ok: true, token: t.token };
  return autenticar(cfg, buscar, prazo);
}

/** GET autenticado; um 401 reautentica e repete uma vez. */
async function ler(cfg: ConfigInfotera, buscar: Buscar, caminho: string, prazo: Prazo): Promise<{ ok: true; json: unknown } | Falha> {
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    const t = await tokenValido(cfg, buscar, prazo);
    if (!t.ok) return t;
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
    return { ok: false, classe: r.classe };
  }
  return { ok: false, classe: "autenticacao" };
}

function origem(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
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
      if (!r.ok) return r;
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

    async detalhe(id: string): Promise<{ ok: true; reserva: ReservaNormalizada } | Falha> {
      if (!/^\d+$/.test(id)) return { ok: false, classe: "recusado" };
      const r = await ler(cfg, buscar, `/booking/${id}`, prazo);
      if (!r.ok) return r;
      const reserva = normalizarReserva(r.json);
      return reserva ? { ok: true, reserva } : { ok: false, classe: "servidor" };
    },

    /** Só https (ou loopback de teste). O token só vai se o arquivo é do mesmo host da API. */
    async baixarArquivo(url: string): Promise<RespostaBytes> {
      const recusado: RespostaBytes = { ok: false, classe: "recusado", status: null };
      const o = origem(url);
      if (!o) return recusado;
      if (!url.startsWith("https:") && urlDeTeste(url, "") === "") return recusado;
      const headers: Record<string, string> = {};
      if (o === origem(cfg.base)) {
        const t = await tokenValido(cfg, buscar, prazo);
        if (!t.ok) return { ok: false, classe: t.classe, status: null };
        headers.Authorization = `Bearer ${t.token}`;
      }
      return baixar(buscar, url, { method: "GET", headers, redirect: "manual", maxBytes: TAMANHO_MAXIMO_ANEXO, prazoAte: prazo.prazoAte });
    },
  };
}

"use client";

import { useState, useTransition, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { Badge, Botao, Card, Eyebrow, Select, cx, inputCls } from "@/components/ui";
import { MOEDAS, type Moeda } from "@/domain/cambio";
import {
  NOME_OPERADORA,
  OPERADORAS_INFOTERA,
  ehStatusFinal,
  type CategoriaServico,
  type ItemParaAssociar,
  type PreviaDoVinculo,
  type ResumoReserva,
} from "@/domain/infotera";
import {
  associarServico,
  buscarReservaPorNumero,
  desvincularReserva,
  linkDoArquivoDaReserva,
  previaDoVinculo,
  reservasRecentes,
  vincularReserva,
} from "@/server/actions/reservas-operadora";
import type { ArquivoNaViagem, ReservaNaViagem, ReservasDaViagem, ServicoNaViagem } from "@/server/queries/reservas-operadora";
import { Dialogo, ErroAcao } from "../../financeiro/lancamentos/baixa";
import { dataBr, dataHora, formatarMoeda } from "../formatos";
import { MSG_FALHA, useAcao } from "./acao";

// Seção "Reservas na operadora" da viagem (spec §6.4). Só mostra o que a query devolveu: os valores (`valores`) só
// chegam para a camada estratégica, e "Cotado"/"Diferença" só com a comparação ligada (a chave existe ou não).
// Vincular, associar e desvincular só com `podeVincular` (R-I3); o servidor confere de novo em toda action.

// Hoje só a New Age; outra operadora entra com uma linha em OPERADORAS_INFOTERA (R-I9).
const OPERADORA = OPERADORAS_INFOTERA[0];
const NOME = NOME_OPERADORA[OPERADORA];

const ROTULO_CATEGORIA: Record<CategoriaServico, string> = {
  hotel: "Hotel",
  transfer: "Transfer",
  passeio: "Passeio",
  seguro: "Seguro",
  aereo: "Aéreo",
  ingresso: "Ingresso",
  veiculo: "Veículo",
  trem: "Trem",
  experiencia: "Experiência",
  chip: "Chip",
  outro: "Outro",
};

const ROTULO_ARQUIVO: Record<ArquivoNaViagem["tipo"], string> = {
  voucher: "Voucher",
  confirmacao: "Confirmação",
  contrato: "Contrato",
  recibo: "Recibo",
};

/** Valor na moeda da reserva (a lista da Infotravel é maior que as 5 do ECLAK); sem valor, um traço. */
function dinheiro(centavos: bigint | null | undefined, moeda: string | null): string {
  if (centavos === null || centavos === undefined) return "—";
  if (moeda && (MOEDAS as readonly string[]).includes(moeda)) return formatarMoeda(centavos, moeda as Moeda);
  const negativo = centavos < 0n;
  const texto = formatarMoeda(negativo ? -centavos : centavos, "EUR").replace(/^EUR /, "");
  return `${negativo ? "-" : ""}${moeda ? `${moeda} ` : ""}${texto}`;
}

/** "Passeio: Sintra"; quando a operadora não manda o nome (trem, ônibus), só a categoria, sem "Trem: Trem". */
function tituloDoServico(s: { categoria: CategoriaServico; descricao: string }): { categoria: string; nome: string | null } {
  const categoria = ROTULO_CATEGORIA[s.categoria];
  return { categoria, nome: s.descricao.trim().toLowerCase() === categoria.toLowerCase() ? null : s.descricao };
}
const textoDoServico = (s: { categoria: CategoriaServico; descricao: string }): string => {
  const t = tituloDoServico(s);
  return t.nome ? `${t.categoria}: ${t.nome}` : t.categoria;
};

function periodo(inicio: string | null, fim: string | null): string {
  if (!inicio && !fim) return "Sem data";
  if (!fim || fim === inicio) return dataBr(inicio ?? fim);
  if (!inicio) return dataBr(fim);
  return `${dataBr(inicio)} a ${dataBr(fim)}`;
}

/** "consultada há N min" a partir do instante do servidor (sem relógio do navegador na renderização). */
function consultada(em: Date | null, agora: number): string {
  if (!em) return "ainda não consultada";
  const min = Math.max(0, Math.floor((agora - new Date(em).getTime()) / 60_000));
  if (min < 1) return "consultada há menos de 1 min";
  if (min < 60) return `consultada há ${min} min`;
  if (min < 24 * 60) return `consultada há ${Math.floor(min / 60)} h`;
  return `consultada em ${dataHora(em)}`;
}

function rotuloItem(i: Pick<ItemParaAssociar, "tipo" | "servico" | "cidade">): string {
  return `${i.tipo}: ${i.servico}${i.cidade ? ` (${i.cidade})` : ""}`;
}

function tomDoStatus(status: string, final: boolean) {
  if (final) return "ouro" as const;
  return status === "CONFIRMED" ? ("verde" as const) : ("cinza" as const);
}

const COLUNAS_SEM_VALOR = "md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_minmax(0,2fr)]";
const COLUNAS_COM_VALOR = "md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_minmax(0,2fr)_minmax(0,1fr)]";
const COLUNAS_COMPARANDO = "md:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]";

function AvisoSemItem() {
  return <Badge tom="ouro" className="!whitespace-normal">Sem item na viagem</Badge>;
}

export function ReservasOperadora({
  viagemId,
  dados,
  itens,
  agora,
}: {
  viagemId: string;
  dados: ReservasDaViagem;
  /** Itens da viagem para o seletor (sem a taxa de roteiro automática). */
  itens: ItemParaAssociar[];
  /** Instante da renderização no servidor (ms), para "consultada há N min". */
  agora: number;
}) {
  const [vinculando, setVinculando] = useState(false);
  const recentes = useRecentes(viagemId);
  // Desligada e sem vínculo: a seção não aparece.
  if (!dados.ligada && dados.reservas.length === 0) return null;
  const { podeVincular, reservas } = dados;

  return (
    <Card id="reservas-operadora" className="mb-6 scroll-mt-28">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-6 pt-5">
        <div className="min-w-0">
          <h2 className="text-[16px] font-bold text-texto">Reservas na operadora</h2>
          <p className="mt-0.5 text-[13px] text-cinza">
            {dados.ligada
              ? `Reservas feitas no portal da ${NOME}, vinculadas a esta viagem. Só leitura: nada muda na operadora.`
              : `Integração com a ${NOME} desligada. As reservas vinculadas ficam só para consulta.`}
          </p>
        </div>
        {podeVincular && (
          <Botao
            variante="secundario"
            className="!py-1.5 !text-[13.5px]"
            onClick={() => {
              setVinculando(true);
              recentes.carregar();
            }}
          >
            Vincular reserva da {NOME}
          </Botao>
        )}
      </div>

      <div className="px-6 pb-5 pt-4">
        {reservas.length === 0 ? (
          <p className="rounded-[5px] border border-dashed border-linha px-4 py-4 text-center text-[13.5px] text-cinza">
            Nenhuma reserva vinculada a esta viagem.
          </p>
        ) : (
          <ul className="space-y-4">
            {reservas.map((r) => (
              <li key={r.id}>
                <Reserva r={r} itens={itens} podeVincular={podeVincular} agora={agora} />
              </li>
            ))}
          </ul>
        )}
      </div>

      {vinculando && <JanelaVincular viagemId={viagemId} recentes={recentes} onFechar={() => setVinculando(false)} />}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Uma reserva vinculada
// ---------------------------------------------------------------------------

function Reserva({ r, itens, podeVincular, agora }: { r: ReservaNaViagem; itens: ItemParaAssociar[]; podeVincular: boolean; agora: number }) {
  const comValores = r.valores !== undefined;
  const comparar = r.servicos.some((s) => s.valores && "cotado" in s.valores);
  // Colunas da grade (a partir de md): serviço, período, item e, com valores, reservado/cotado/diferença. Classes
  // inteiras (o Tailwind só gera o que aparece escrito no código).
  const colunas = comparar ? COLUNAS_COMPARANDO : comValores ? COLUNAS_COM_VALOR : COLUNAS_SEM_VALOR;

  return (
    <article className="rounded-[5px] border border-linha" aria-label={`Reserva ${r.reservaId} da ${r.nomeOperadora}`}>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-linha px-4 py-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-[15px] font-bold text-texto">
              Reserva <span className="num">{r.reservaId}</span>
            </span>
            <span className="text-[13px] text-cinza">{r.nomeOperadora}</span>
            <Badge tom={tomDoStatus(r.status, r.statusFinal)} className="!whitespace-normal">{r.rotuloStatus}</Badge>
          </p>
          <p className="mt-0.5 text-[12.5px] text-cinza">
            {consultada(r.consultadaEm, agora)}
            {r.erroConsulta && <> · a última consulta falhou ({r.erroConsulta})</>}
          </p>
          {comValores && (
            <p className="mt-1 text-[13px] text-texto">
              Total da reserva: <span className="num font-semibold">{dinheiro(r.valores?.totalDaReserva, r.valores?.moeda ?? null)}</span>
            </p>
          )}
        </div>
        {podeVincular && <Desvincular r={r} />}
      </header>

      <div className="space-y-3 px-4 py-3">
        {r.statusFinal && (
          <p role="status" className="rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13.5px] text-texto">
            Reserva {r.rotuloStatus.toLowerCase()} na {r.nomeOperadora}.{podeVincular ? " Refazer a reserva ou desvincular." : ""}
          </p>
        )}
        <Arquivos arquivos={r.arquivos} restritos={r.arquivosRestritos} />
        <div className="text-[13.5px]">
          <span className="text-cinza">Passageiros na reserva: </span>
          {r.nomes.length > 0 ? r.nomes.join(", ") : "nenhum nome informado"}
        </div>
        {r.nomesFora.length > 0 && (
          <p className="rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13.5px] text-texto">
            Nomes na reserva que não estão na viagem: {r.nomesFora.join(", ")}
          </p>
        )}
      </div>

      {r.servicos.length === 0 ? (
        <p className="border-t border-linha px-4 py-3 text-[13.5px] text-cinza">A reserva não tem serviços.</p>
      ) : (
        <div className="border-t border-linha">
          <div className={cx("hidden gap-x-4 bg-fundo px-4 py-2 text-[11px] font-bold uppercase tracking-[0.06em] text-verde md:grid", colunas)}>
            <span>Serviço</span>
            <span>Período</span>
            <span>Item na viagem</span>
            {comValores && <span className="text-right">Reservado</span>}
            {comparar && <span className="text-right">Cotado</span>}
            {comparar && <span className="text-right">Diferença</span>}
          </div>
          <ul className="divide-y divide-linha">
            {r.servicos.map((s) => (
              <ServicoLinha
                key={`${s.id}:${s.itemId ?? ""}`}
                s={s}
                statusDaReserva={r.status}
                itens={itens}
                podeAssociar={podeVincular}
                colunas={colunas}
                comValores={comValores}
                comparar={comparar}
              />
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}

/** Rótulo do campo no celular (no computador, o cabeçalho da grade). */
function RotuloCelular({ children }: { children: ReactNode }) {
  return <span className="mb-0.5 block text-[11px] font-bold uppercase tracking-[0.06em] text-cinza md:hidden">{children}</span>;
}

function ServicoLinha({
  s,
  statusDaReserva,
  itens,
  podeAssociar,
  colunas,
  comValores,
  comparar,
}: {
  s: ServicoNaViagem;
  statusDaReserva: string;
  itens: ItemParaAssociar[];
  podeAssociar: boolean;
  colunas: string;
  comValores: boolean;
  comparar: boolean;
}) {
  const acao = useAcao();
  const [escolhido, setEscolhido] = useState(s.itemId ?? "");
  // Item associado que não está no seletor (ex.: a taxa de roteiro): continua como opção, com o rótulo do servidor.
  // (No serviço removido a lista de itens não aparece, então o item que ele tem também entra por aqui.)
  const opcoes = s.itemId && (s.removido || !itens.some((i) => i.id === s.itemId)) ? [{ id: s.itemId, rotulo: s.itemRotulo ?? "Item da viagem" }] : [];
  const valor = acao.erro ? (s.itemId ?? "") : escolhido;
  const moeda = s.valores?.moeda ?? null;

  return (
    <li className={cx("grid gap-x-4 gap-y-2 px-4 py-3 text-[13.5px]", colunas)}>
      <div className="min-w-0">
        <RotuloCelular>Serviço</RotuloCelular>
        <p className="break-words">
          <span className="font-semibold text-texto">{tituloDoServico(s).categoria}</span>
          {tituloDoServico(s).nome && <span className="text-texto">: {tituloDoServico(s).nome}</span>}
        </p>
        {(s.localizador || (s.rotuloStatus && s.status !== statusDaReserva)) && (
          <p className="mt-0.5 break-words text-[12.5px] text-cinza">
            {s.localizador && <>Localizador <span className="num">{s.localizador}</span></>}
            {s.localizador && s.rotuloStatus && s.status !== statusDaReserva && " · "}
            {s.rotuloStatus && s.status !== statusDaReserva && <span className="font-semibold text-texto">{s.rotuloStatus}</span>}
          </p>
        )}
      </div>
      <div className="min-w-0">
        <RotuloCelular>Período</RotuloCelular>
        <span className="tabular-nums">{periodo(s.inicio, s.fim)}</span>
      </div>
      <div className="min-w-0">
        <RotuloCelular>Item na viagem</RotuloCelular>
        {podeAssociar ? (
          <Select
            value={valor}
            disabled={acao.pendente}
            aria-label={`Item na viagem para ${s.descricao}`}
            className="w-full max-w-full !py-1.5 !text-[13.5px]"
            onChange={(v) => {
              setEscolhido(v);
              acao.executar(() => associarServico(s.id, v === "" ? null : v, s.marca));
            }}
          >
            <option value="">Sem item</option>
            {opcoes.map((o) => (
              <option key={o.id} value={o.id}>{o.rotulo}</option>
            ))}
            {/* Serviço que saiu da reserva não recebe item novo: só dá para tirar o que ele tinha. */}
            {!s.removido &&
              itens.map((i) => (
                <option key={i.id} value={i.id}>{rotuloItem(i)}</option>
              ))}
          </Select>
        ) : (
          !s.semItem && <span className="break-words">{s.itemRotulo}</span>
        )}
        {s.semItem && <div className={podeAssociar ? "mt-1" : ""}><AvisoSemItem /></div>}
        {acao.erro && <p role="alert" className="mt-1 text-[12.5px] text-texto">{acao.erro}</p>}
      </div>
      {comValores && (
        // No celular, os valores lado a lado numa linha; a partir de md, cada um na sua coluna da grade.
        <div className="grid grid-cols-3 gap-x-3 md:contents">
          <div className="min-w-0 md:text-right">
            <RotuloCelular>Reservado</RotuloCelular>
            <span className="num">{dinheiro(s.valores?.reservado, moeda)}</span>
          </div>
          {comparar && (
            <div className="min-w-0 md:text-right">
              <RotuloCelular>Cotado</RotuloCelular>
              <span className="num">{s.valores && "cotado" in s.valores ? dinheiro(s.valores.cotado, moeda) : "—"}</span>
            </div>
          )}
          {comparar && (
            <div className="min-w-0 md:text-right">
              <RotuloCelular>Diferença</RotuloCelular>
              {s.valores?.diferenca !== undefined && s.valores.diferenca !== null ? (
                <span className="num rounded-[3px] bg-ouro/30 px-1.5 py-0.5 font-semibold text-texto">
                  {s.valores.diferenca > 0n ? "+" : ""}
                  {dinheiro(s.valores.diferenca, moeda)}
                </span>
              ) : (
                <span className="num text-cinza">—</span>
              )}
              {s.valores?.somaDe && (
                <span className="mt-0.5 block text-[11.5px] text-cinza">
                  soma de {s.valores.somaDe} serviços neste item
                  {s.valores.somaEmReservas ? `, em ${s.valores.somaEmReservas} reservas` : ""}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** Abre a cópia (link assinado de 60 s) ou, sem cópia, o arquivo na operadora. A aba abre já no clique. */
function Arquivos({ arquivos, restritos }: { arquivos: ArquivoNaViagem[]; restritos: number }) {
  const [pendente, iniciar] = useTransition();
  const [erro, setErro] = useState<string | null>(null);
  // Ruling J: confirmação, contrato e recibo podem trazer valores; quem não os vê fica sabendo que existem.
  const avisoRestritos = restritos > 0 && (
    <p className="text-[13px] text-cinza">
      {restritos === 1
        ? "Há 1 documento desta reserva (confirmação, contrato ou recibo) que só o Diretor e o Financeiro abrem, porque pode trazer valores."
        : `Há ${restritos} documentos desta reserva (confirmação, contrato ou recibo) que só o Diretor e o Financeiro abrem, porque podem trazer valores.`}
    </p>
  );
  if (arquivos.length === 0) return avisoRestritos || <p className="text-[13.5px] text-cinza">Nenhum arquivo na reserva.</p>;

  function abrir(a: ArquivoNaViagem) {
    setErro(null);
    const aba = window.open("about:blank", "_blank");
    iniciar(async () => {
      try {
        const r = await linkDoArquivoDaReserva(a.id);
        if (r.ok) {
          if (aba) {
            aba.opener = null;
            aba.location.href = r.url;
          } else window.location.assign(r.url);
        } else {
          aba?.close();
          setErro(r.erro);
        }
      } catch {
        aba?.close();
        setErro(MSG_FALHA);
      }
    });
  }

  return (
    <div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5">
        {arquivos.map((a) => (
          <li key={a.id} className="min-w-0">
            {a.abre === "copiando" || a.abre === "indisponivel" ? (
              <span className="inline-flex max-w-full items-center gap-1.5 text-[13.5px] text-cinza">
                <FileText size={15} className="shrink-0" aria-hidden />
                {ROTULO_ARQUIVO[a.tipo]}: {a.abre === "copiando" ? "copiando da operadora" : "não foi possível copiar da operadora"}
              </span>
            ) : (
            <button
              type="button"
              onClick={() => abrir(a)}
              disabled={pendente}
              className="inline-flex max-w-full cursor-pointer items-center gap-1.5 text-left text-[13.5px] font-semibold text-verde hover:underline disabled:cursor-wait"
            >
              <FileText size={15} className="shrink-0" aria-hidden />
              {a.abre === "copia" ? ROTULO_ARQUIVO[a.tipo] : `${ROTULO_ARQUIVO[a.tipo]}: Abrir na operadora`}
            </button>
            )}
          </li>
        ))}
      </ul>
      {avisoRestritos && <div className="mt-1.5">{avisoRestritos}</div>}
      {erro && <p role="alert" className="mt-1 text-[12.5px] text-texto">{erro}</p>}
    </div>
  );
}

/** Desvincular com confirmação na própria tela (sem `confirm()` do navegador). */
function Desvincular({ r }: { r: ReservaNaViagem }) {
  const acao = useAcao();
  const [confirmando, setConfirmando] = useState(false);
  if (!confirmando) {
    return (
      <Botao variante="fantasma" className="!px-2 !py-1 !text-[13px]" onClick={() => setConfirmando(true)}>
        Desvincular
      </Botao>
    );
  }
  return (
    <div role="group" aria-label="Confirmar desvínculo" className="w-full rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 sm:w-auto sm:max-w-[420px]">
      <p className="text-[13px] text-texto">
        Desvincular a reserva {r.reservaId} desta viagem? Nada muda na {r.nomeOperadora}. Ela sai desta tela junto com os arquivos e as associações aos itens; para voltar, é só vincular de novo e associar outra vez.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Botao className="!py-1 !text-[13px]" disabled={acao.pendente} onClick={() => acao.executar(() => desvincularReserva(r.id))}>
          {acao.pendente ? "Desvinculando..." : "Desvincular"}
        </Botao>
        <Botao variante="secundario" className="!py-1 !text-[13px]" disabled={acao.pendente} onClick={() => setConfirmando(false)}>
          Cancelar
        </Botao>
      </div>
      {acao.erro && <p role="alert" className="mt-1.5 text-[12.5px] text-texto">{acao.erro}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Janela "Vincular reserva da New Age"
// ---------------------------------------------------------------------------

function ResumoLinha({ r, acao }: { r: ResumoReserva; acao: ReactNode }) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-[260px]">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="num text-[14.5px] font-bold text-texto">{r.reservaId}</span>
          <Badge tom={tomDoStatus(r.status, ehStatusFinal(r.status))} className="!whitespace-normal">{r.rotuloStatus}</Badge>
          <span className="num text-[13px] text-cinza">{periodo(r.inicio, r.fim)}</span>
        </p>
        <p className="mt-0.5 break-words text-[13px] text-texto">{r.nomes.length > 0 ? r.nomes.join(", ") : "Sem nomes"}</p>
        {r.servicos.length > 0 && (
          <p className="mt-0.5 break-words text-[12.5px] text-cinza">
            {r.servicos.map(textoDoServico).join(" · ")}
          </p>
        )}
      </div>
      {acao}
    </li>
  );
}

/** Lista das recentes (R-I6), pedida no clique que abre a janela: pode levar alguns segundos. */
function useRecentes(viagemId: string) {
  const [carregando, iniciar] = useTransition();
  const [reservas, setReservas] = useState<ResumoReserva[] | null>(null);
  const [nota, setNota] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  function carregar() {
    setErro(null);
    setReservas(null);
    setNota(null);
    iniciar(async () => {
      try {
        const r = await reservasRecentes(viagemId, OPERADORA);
        if (r.ok) {
          setReservas(r.reservas);
          setNota(
            r.incompleta
              ? `Algumas reservas não puderam ser lidas na ${NOME} agora. Se a sua não está aqui, busque pelo número.`
              : r.cortada
                ? "Só as mais recentes aparecem aqui. Para as outras, busque pelo número."
                : null,
          );
        } else setErro(r.erro);
      } catch {
        setErro(MSG_FALHA);
      }
    });
  }
  return { carregando, reservas, nota, erro, carregar };
}

function JanelaVincular({ viagemId, recentes, onFechar }: { viagemId: string; recentes: ReturnType<typeof useRecentes>; onFechar: () => void }) {
  const [buscando, iniciarBusca] = useTransition();
  const [abrindo, iniciarPrevia] = useTransition();
  const [numero, setNumero] = useState("");
  const [encontrada, setEncontrada] = useState<ResumoReserva | null>(null);
  const [erroLeitura, setErroLeitura] = useState<string | null>(null);
  const [previa, setPrevia] = useState<PreviaDoVinculo | null>(null);

  function buscar() {
    setErroLeitura(null);
    setEncontrada(null);
    const n = numero.trim();
    if (!/^\d{1,20}$/.test(n)) {
      setErroLeitura("Digite só os números da reserva");
      return;
    }
    iniciarBusca(async () => {
      try {
        const r = await buscarReservaPorNumero(viagemId, OPERADORA, n);
        if (r.ok) setEncontrada(r.reserva);
        else setErroLeitura(r.erro);
      } catch {
        setErroLeitura(MSG_FALHA);
      }
    });
  }

  function escolher(reservaId: string) {
    setErroLeitura(null);
    iniciarPrevia(async () => {
      try {
        const r = await previaDoVinculo(viagemId, OPERADORA, reservaId);
        if (r.ok) setPrevia(r);
        else setErroLeitura(r.erro);
      } catch {
        setErroLeitura(MSG_FALHA);
      }
    });
  }

  const botaoEscolher = (r: ResumoReserva) => (
    <Botao variante="secundario" className="!py-1.5 !text-[13px]" disabled={abrindo} onClick={() => escolher(r.reservaId)}>
      Escolher
    </Botao>
  );

  if (previa) {
    return (
      <PreviaDoVinculoJanela
        key={previa.reserva.reservaId}
        viagemId={viagemId}
        previa={previa}
        onPreviaNova={setPrevia}
        onVoltar={() => setPrevia(null)}
        onFechar={onFechar}
      />
    );
  }

  const carregandoLista = recentes.carregando || (recentes.reservas === null && !recentes.erro);
  return (
    <Dialogo
      eyebrow={`Reservas na ${NOME}`}
      titulo={`Vincular reserva da ${NOME}`}
      largura="max-w-[760px]"
      onFechar={onFechar}
      rodape={<Botao variante="secundario" onClick={onFechar}>Fechar</Botao>}
    >
      <div className="px-6 py-5">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            buscar();
          }}
        >
          <label className="block min-w-0 flex-1 basis-[200px]">
            <span className="mb-1.5 block text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">Número da reserva</span>
            <input value={numero} onChange={(e) => setNumero(e.target.value)} inputMode="numeric" autoComplete="off" className={inputCls} />
          </label>
          <Botao type="submit" variante="secundario" disabled={buscando}>
            {buscando ? "Buscando..." : "Buscar"}
          </Botao>
        </form>
        {abrindo && (
          <p role="status" className="mt-3 text-[13px] text-cinza">Lendo a reserva na {NOME}...</p>
        )}
        {erroLeitura && (
          <p role="alert" className="mt-3 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13px] text-texto">{erroLeitura}</p>
        )}
        {encontrada && (
          <div className="mt-4">
            <Eyebrow>Resultado da busca</Eyebrow>
            <ul className="mt-1.5 rounded-[5px] border border-linha">
              <ResumoLinha r={encontrada} acao={botaoEscolher(encontrada)} />
            </ul>
          </div>
        )}

        <div className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Eyebrow>Recentes sem vínculo</Eyebrow>
            {!recentes.carregando && recentes.erro && (
              <Botao variante="fantasma" className="!px-2 !py-1 !text-[13px]" onClick={recentes.carregar}>
                Tentar de novo
              </Botao>
            )}
          </div>
          {carregandoLista ? (
            <p role="status" aria-live="polite" className="mt-1.5 rounded-[5px] border border-dashed border-linha px-4 py-4 text-center text-[13.5px] text-cinza">
              Buscando as reservas recentes na {NOME}. Pode levar alguns segundos.
            </p>
          ) : recentes.erro ? (
            <p role="alert" className="mt-1.5 rounded-[5px] border border-ouro bg-ouro/15 px-3 py-2 text-[13px] text-texto">{recentes.erro}</p>
          ) : recentes.reservas && recentes.reservas.length === 0 ? (
            <p className="mt-1.5 rounded-[5px] border border-dashed border-linha px-4 py-4 text-center text-[13.5px] text-cinza">
              Nenhuma reserva recente sem vínculo. Busque pelo número.
            </p>
          ) : (
            <ul className="mt-1.5 divide-y divide-linha rounded-[5px] border border-linha">
              {recentes.reservas?.map((r) => <ResumoLinha key={r.reservaId} r={r} acao={botaoEscolher(r)} />)}
            </ul>
          )}
          {!carregandoLista && !recentes.erro && recentes.nota && <p className="mt-1.5 text-[12.5px] text-cinza">{recentes.nota}</p>}
        </div>
      </div>
    </Dialogo>
  );
}

/** Prévia do vínculo: cada serviço com o item sugerido (ou "Sem item"); o servidor relê a reserva ao vincular. */
function PreviaDoVinculoJanela({
  viagemId,
  previa,
  onPreviaNova,
  onVoltar,
  onFechar,
}: {
  viagemId: string;
  previa: PreviaDoVinculo;
  /** A reserva mudou na operadora entre a conferência e o "Vincular": a janela passa a mostrar a leitura nova. */
  onPreviaNova: (p: PreviaDoVinculo) => void;
  onVoltar: () => void;
  onFechar: () => void;
}) {
  const acao = useAcao();
  // Só o que a pessoa mudou à mão, pela MARCA do serviço (não pela chave): depois de uma prévia nova, a escolha só
  // continua valendo para o serviço que não mudou; o resto volta para a sugestão.
  const [escolhas, setEscolhas] = useState<Record<string, string>>({});
  const itensValidos = new Set(previa.itens.map((i) => i.id));
  const associacoes: Record<string, string> = Object.fromEntries(
    previa.servicos.map((s) => {
      const v = s.marca in escolhas ? escolhas[s.marca] : (s.sugestao ?? "");
      return [s.chave, v === "" || itensValidos.has(v) ? v : ""];
    }),
  );

  function vincular() {
    const enviar = Object.fromEntries(previa.servicos.map((s) => [s.chave, associacoes[s.chave] ? associacoes[s.chave] : null]));
    acao.executar(async () => {
      const marcas = Object.fromEntries(previa.servicos.map((s) => [s.chave, s.marca]));
      const r = await vincularReserva({ viagemId, operadora: OPERADORA, reservaId: previa.reserva.reservaId, associacoes: enviar, marcas });
      if (!r.ok && "mudou" in r && r.mudou) {
        const nova = await previaDoVinculo(viagemId, OPERADORA, previa.reserva.reservaId);
        if (nova.ok) onPreviaNova(nova);
      }
      return r;
    }, onFechar);
  }

  const semItem = previa.servicos.filter((s) => !associacoes[s.chave]).length;
  return (
    <Dialogo
      eyebrow={`Reserva ${previa.reserva.reservaId}`}
      titulo={`Vincular reserva da ${NOME}`}
      largura="max-w-[760px]"
      onFechar={onFechar}
      fecharAoClicarFora={false}
      rodape={
        <>
          <Botao variante="secundario" disabled={acao.pendente} onClick={onVoltar}>
            Voltar
          </Botao>
          <Botao disabled={acao.pendente} onClick={vincular}>
            {acao.pendente ? "Vinculando..." : "Vincular"}
          </Botao>
        </>
      }
    >
      <div className="px-6 py-5">
        <ul className="rounded-[5px] border border-linha">
          <ResumoLinha r={previa.reserva} acao={null} />
        </ul>
        <p className="mt-4 text-[13.5px] text-cinza">
          Confira o item da viagem de cada serviço. Serviço sem item fica com o aviso, sem bloquear o vínculo. Nada muda na cotação nem na {NOME}.
        </p>
        {previa.servicos.length === 0 ? (
          <p className="mt-3 text-[13.5px] text-cinza">A reserva não tem serviços.</p>
        ) : (
          <ul className="mt-3 divide-y divide-linha rounded-[5px] border border-linha">
            {previa.servicos.map((s) => (
              <li key={s.chave} className="grid gap-x-4 gap-y-2 px-4 py-3 text-[13.5px] md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div className="min-w-0">
                  <p className="break-words">
                    <span className="font-semibold">{tituloDoServico(s).categoria}</span>
                    {tituloDoServico(s).nome && <>: {tituloDoServico(s).nome}</>}
                  </p>
                  <p className="mt-0.5 break-words text-[12.5px] tabular-nums text-cinza">
                    {periodo(s.inicio, s.fim)}
                    {s.localizador && <> · Localizador {s.localizador}</>}
                  </p>
                </div>
                <label className="block min-w-0">
                  <span className="mb-1 block text-[11px] font-bold uppercase tracking-[0.06em] text-cinza">Item na viagem</span>
                  <Select
                    value={associacoes[s.chave] ?? ""}
                    aria-label={`Item na viagem para ${s.descricao}`}
                    onChange={(v) => setEscolhas((a) => ({ ...a, [s.marca]: v }))}
                    className="w-full max-w-full !py-1.5 !text-[13.5px]"
                  >
                    <option value="">Sem item</option>
                    {previa.itens.map((i) => (
                      <option key={i.id} value={i.id}>{rotuloItem(i)}</option>
                    ))}
                  </Select>
                  {!associacoes[s.chave] && <span className="mt-1 block"><AvisoSemItem /></span>}
                </label>
              </li>
            ))}
          </ul>
        )}
        {previa.itens.length === 0 && <p className="mt-3 text-[13.5px] text-cinza">A viagem ainda não tem itens para associar.</p>}
        {semItem > 0 && previa.itens.length > 0 && (
          <p className="mt-3 text-[13px] text-cinza">{semItem === 1 ? "1 serviço ficará sem item." : `${semItem} serviços ficarão sem item.`}</p>
        )}
        <ErroAcao acao={acao} />
      </div>
    </Dialogo>
  );
}

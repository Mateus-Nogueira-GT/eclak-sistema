"use server";

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { hojeEmCuiaba } from "@/domain/clientes";
import {
  CONCORRENCIA_RECENTES,
  DIAS_RECENTES,
  MAXIMO_CHAVE,
  MAXIMO_SERVICOS,
  LIMITE_RECENTES,
  NOME_OPERADORA,
  OPERADORAS_INFOTERA,
  arquivoAberto,
  resumoDaReserva,
  tipoEfetivo,
  sugerirItem,
  type OperadoraInfotera,
  type PreviaDoVinculo,
  type ReservaNormalizada,
  type ResumoReserva,
} from "@/domain/infotera";
import { ROTULO_CLASSE_ERRO, linkHttps, type ClasseErro } from "@/domain/integracoes";
import { PERFIS_GERAIS, veCamadaEstrategica } from "@/domain/perfis";
import { somarDias } from "@/domain/venda";
import { comPerfil } from "@/server/acesso";
import type { UsuarioAtual } from "@/server/auth";
import { db } from "@/server/db/client";
import {
  itensViagem,
  reservasOperadora,
  reservasOperadoraArquivos,
  reservasOperadoraMemoria,
  reservasOperadoraRestricoes,
  reservasOperadoraServicos,
  viagens,
} from "@/server/db/schema";
import { copiarArquivosDepois } from "@/server/infotera/depois";
import { lembrarRestricoes } from "@/server/infotera/memoria";
import { marcaDoServico, marcasDaReserva } from "@/server/infotera/previa";
import { PERFIS_VINCULO, RESERVA_MUDOU, SERVICO_MUDOU, associarNa, desvincularNa, vincularNa, viagemPermitidaNa } from "@/server/infotera/vinculos";
import { configInfotera, type ConfigInfotera } from "@/server/integracoes/config";
import { clienteInfotera, destinoDoArquivo } from "@/server/integracoes/infotera";
import { linkAssinado } from "@/server/storage";

// Só as Server Actions são exportadas (todo export de um arquivo "use server" vira endpoint).
//
// Reservas das operadoras (Infotera/New Age) na viagem (spec §6.3). Ordem em toda action que chama a operadora:
// perfil → zod → integração ligada → viagem permitida (R-I3) → chamada externa. Nada do cliente é confiado além de
// `viagemId`, `operadora`, `reservaId` e `associacoes`: o detalhe é sempre relido da operadora, FORA da transação; a
// cópia dos arquivos vai para depois do commit (`after()`). Resumo e prévia nunca levam valor nem URL de arquivo.

type Falha = { ok: false; erro: string };
const falha = (erro: string): Falha => ({ ok: false, erro });

const VINCULO = [...PERFIS_VINCULO];
const DESLIGADA = "Integração com a New Age desligada";
const SO_DIGITOS = "Digite só os números da reserva";
const VIAGEM_NAO_ENCONTRADA = "Viagem não encontrada";
const ITEM_NAO_ENCONTRADO = "Item não encontrado na viagem";
const SERVICO_NAO_ENCONTRADO = "Serviço não encontrado";
const VINCULO_NAO_ENCONTRADO = "Vínculo não encontrado";
const ARQUIVO_NAO_ENCONTRADO = "Arquivo não encontrado";

// Operadora desconhecida = integração desligada (não diz quais existem).
const operadora = z.enum(OPERADORAS_INFOTERA, { error: DESLIGADA });
const viagemId = z.string({ error: VIAGEM_NAO_ENCONTRADA }).uuid(VIAGEM_NAO_ENCONTRADA);
// Zeros à esquerda saem (a operadora numera sem eles); "0" ou "000" não é reserva.
const numero = z
  .string({ error: SO_DIGITOS })
  .trim()
  .regex(/^\d{1,20}$/, SO_DIGITOS)
  .transform((n) => n.replace(/^0+/, ""))
  .refine((n) => n !== "", SO_DIGITOS);
const itemId = z.string({ error: ITEM_NAO_ENCONTRADO }).uuid(ITEM_NAO_ENCONTRADO);

const leituraSchema = z.object({ viagemId, operadora });
const numeroSchema = z.object({ viagemId, operadora, numero });
const vincularSchema = z.object({
  viagemId,
  operadora,
  reservaId: numero,
  // A chave tem o mesmo teto com que o normalizador a gera (`MAXIMO_CHAVE`): o que a prévia mostra, a ação aceita.
  associacoes: z
    .record(z.string().max(MAXIMO_CHAVE), itemId.nullable(), { error: ITEM_NAO_ENCONTRADO })
    .refine((a) => Object.keys(a).length <= MAXIMO_SERVICOS, ITEM_NAO_ENCONTRADO),
  marcas: z
    .record(z.string().max(MAXIMO_CHAVE), z.string().max(64), { error: RESERVA_MUDOU })
    .refine((a) => Object.keys(a).length <= MAXIMO_SERVICOS, RESERVA_MUDOU),
});
const associarSchema = z.object({
  servicoId: z.string({ error: SERVICO_NAO_ENCONTRADO }).uuid(SERVICO_NAO_ENCONTRADO),
  itemId: itemId.nullable(),
  // A marca da linha como a tela a mostrava (para recusar se a linha mudou depois). Obrigatória: a conferência não é
  // opcional para quem chama a ação.
  marcaVista: z.string({ error: SERVICO_MUDOU }).max(64, SERVICO_MUDOU),
});
const idVinculo = z.string({ error: VINCULO_NAO_ENCONTRADO }).uuid(VINCULO_NAO_ENCONTRADO);
const idArquivo = z.string({ error: ARQUIVO_NAO_ENCONTRADO }).uuid(ARQUIVO_NAO_ENCONTRADO);

const primeiraMensagem = (e: z.ZodError, padrao: string) => e.issues[0]?.message ?? padrao;

/**
 * Mensagem da falha da operadora: só o rótulo da classe (nunca URL, token ou corpo da resposta). No detalhe, a recusa
 * (404 e afins) é a reserva que não existe para a agência.
 */
function erroDaOperadora(op: OperadoraInfotera, classe: ClasseErro, noDetalhe: boolean): Falha {
  if (noDetalhe && classe === "recusado") return falha(`Reserva não encontrada na ${NOME_OPERADORA[op]}`);
  return falha(`Não foi possível consultar a ${NOME_OPERADORA[op]} (${ROTULO_CLASSE_ERRO[classe]})`);
}

type Cliente = ReturnType<typeof clienteInfotera>;

/** Integração ligada e viagem permitida para este usuário; só então a operadora pode ser chamada. */
async function prontoParaLer(u: UsuarioAtual, op: OperadoraInfotera, viagem: string): Promise<{ ok: true; cfg: ConfigInfotera; cliente: Cliente } | Falha> {
  const cfg = configInfotera(op);
  if (!cfg) return falha(DESLIGADA);
  const permitida = await viagemPermitidaNa(db, u, viagem);
  if (!permitida.ok) return permitida;
  return { ok: true, cfg, cliente: clienteInfotera(cfg) };
}

/** Detalhe relido da operadora, conferindo que é a reserva pedida. */
async function lerDetalhe(cliente: Cliente, op: OperadoraInfotera, reservaId: string): Promise<{ ok: true; reserva: ReservaNormalizada } | Falha> {
  const d = await cliente.detalhe(reservaId);
  if (!d.ok) return erroDaOperadora(op, d.classe, true);
  if (d.reserva.reservaId !== reservaId) return erroDaOperadora(op, "servidor", true);
  // Toda leitura da reserva alimenta a memória da classificação dos documentos (só restringe; nunca lança).
  await lembrarRestricoes(db, op, d.reserva);
  return d;
}

/**
 * O teto de serviços por reserva é dito ANTES de abrir a conferência (a tela manda uma linha por serviço na
 * confirmação, e a ação aceita no máximo `MAXIMO_SERVICOS`): a prévia nunca mostra o que a confirmação recusaria.
 */
const servicosDemais = (r: ReservaNormalizada): Falha | null =>
  r.servicos.length > MAXIMO_SERVICOS
    ? falha(`Esta reserva tem ${r.servicos.length} serviços. O sistema vincula reservas de até ${MAXIMO_SERVICOS} serviços.`)
    : null;

/** `fn` sobre cada item com no máximo `limite` ao mesmo tempo, mantendo a ordem. Falha de um item vira `null`. */
async function comLimite<T, R>(itens: T[], limite: number, fn: (t: T) => Promise<R>): Promise<(R | null)[]> {
  const saida: (R | null)[] = new Array(itens.length).fill(null);
  let proximo = 0;
  const trabalhador = async () => {
    while (proximo < itens.length) {
      const i = proximo++;
      try {
        saida[i] = await fn(itens[i]);
      } catch {
        saida[i] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, trabalhador));
  return saida;
}

const revalidarViagem = (id: string) => revalidatePath(`/viagens/${id}`);

/**
 * Lista das recentes (R-I6): reservas criadas nos últimos 60 dias (Cuiabá, até amanhã), sem as já vinculadas a viagem não
 * excluída, das 20 de maior número, com o detalhe lido 2 por vez. Detalhe que falha é pulado.
 */
export async function reservasRecentes(viagemIdEntrada: string, operadoraEntrada: string) {
  return comPerfil(VINCULO, async (u): Promise<{ ok: true; reservas: ResumoReserva[]; cortada: boolean; incompleta: boolean } | Falha> => {
    const e = leituraSchema.safeParse({ viagemId: viagemIdEntrada, operadora: operadoraEntrada });
    if (!e.success) return falha(primeiraMensagem(e.error, DESLIGADA));
    const { operadora: op } = e.data;
    const pronto = await prontoParaLer(u, op, e.data.viagemId);
    if (!pronto.ok) return pronto;

    // `end` vai até amanhã: não se sabe se a operadora o trata como inclusivo nem em que fuso (portão de homologação);
    // um dia a mais não perde a reserva feita hoje à noite.
    const hoje = hojeEmCuiaba();
    const lista = await pronto.cliente.listarIds(somarDias(hoje, -DIAS_RECENTES), somarDias(hoje, 1));
    if (!lista.ok) return erroDaOperadora(op, lista.classe, false);

    // Vínculo em viagem excluída não prende a reserva (`vincularNa` a libera): continua na lista.
    const vinculadas = new Set(
      (
        await db
          .select({ reservaId: reservasOperadora.reservaId })
          .from(reservasOperadora)
          .innerJoin(viagens, eq(viagens.id, reservasOperadora.viagemId))
          .where(and(eq(reservasOperadora.operadora, op), isNull(reservasOperadora.desvinculadaEm), isNull(viagens.excluidoEm)))
      ).map((v) => v.reservaId),
    );
    // Só números decimais sem zero à esquerda ("1e+21" e "-5" ficam fora), em ordem decrescente de valor: mais
    // dígitos primeiro e, com o mesmo tamanho, a ordem do texto ("99999" < "100000"), sem converter para número.
    const semVinculo = [...new Set(lista.ids.map((x) => x.id))]
      .filter((id) => /^[1-9]\d*$/.test(id) && !vinculadas.has(id))
      .sort((a, b) => b.length - a.length || (b > a ? 1 : b < a ? -1 : 0));
    const candidatas = semVinculo.slice(0, LIMITE_RECENTES);

    const detalhes = await comLimite(candidatas, CONCORRENCIA_RECENTES, async (id) => {
      const d = await pronto.cliente.detalhe(id);
      if (d.ok && d.reserva.reservaId === id) await lembrarRestricoes(db, op, d.reserva);
      return d;
    });
    const reservas: ResumoReserva[] = [];
    let primeiraFalha: ClasseErro | null = null;
    detalhes.forEach((d, i) => {
      if (d?.ok && d.reserva.reservaId === candidatas[i]) reservas.push(resumoDaReserva(d.reserva));
      else primeiraFalha ??= d && !d.ok ? d.classe : "servidor";
    });
    // Havia reservas e nenhum detalhe veio: é falha da operadora, não "nenhuma reserva".
    if (candidatas.length > 0 && reservas.length === 0) return erroDaOperadora(op, primeiraFalha ?? "servidor", false);
    // `cortada`: há mais reservas sem vínculo do que as mostradas. `incompleta`: alguma das mostráveis não pôde ser lida.
    return { ok: true, reservas, cortada: semVinculo.length > candidatas.length, incompleta: reservas.length < candidatas.length };
  });
}

/** Busca pelo número (cobre as mais antigas que a lista). Só dígitos. */
export async function buscarReservaPorNumero(viagemIdEntrada: string, operadoraEntrada: string, numeroEntrada: string) {
  return comPerfil(VINCULO, async (u): Promise<{ ok: true; reserva: ResumoReserva } | Falha> => {
    const e = numeroSchema.safeParse({ viagemId: viagemIdEntrada, operadora: operadoraEntrada, numero: numeroEntrada });
    if (!e.success) return falha(primeiraMensagem(e.error, SO_DIGITOS));
    const pronto = await prontoParaLer(u, e.data.operadora, e.data.viagemId);
    if (!pronto.ok) return pronto;
    const d = await lerDetalhe(pronto.cliente, e.data.operadora, e.data.numero);
    return d.ok ? { ok: true, reserva: resumoDaReserva(d.reserva) } : d;
  });
}

/** Prévia da associação: cada serviço com o item sugerido e os itens da viagem para o seletor. Sem valores. */
export async function previaDoVinculo(viagemIdEntrada: string, operadoraEntrada: string, reservaIdEntrada: string) {
  return comPerfil(VINCULO, async (u): Promise<PreviaDoVinculo | Falha> => {
    const e = numeroSchema.safeParse({ viagemId: viagemIdEntrada, operadora: operadoraEntrada, numero: reservaIdEntrada });
    if (!e.success) return falha(primeiraMensagem(e.error, SO_DIGITOS));
    const pronto = await prontoParaLer(u, e.data.operadora, e.data.viagemId);
    if (!pronto.ok) return pronto;
    const d = await lerDetalhe(pronto.cliente, e.data.operadora, e.data.numero);
    if (!d.ok) return d;
    const demais = servicosDemais(d.reserva);
    if (demais) return demais;

    // A taxa de roteiro (automática) não é serviço de operadora: fica fora do seletor e da sugestão.
    const itens = await db
      .select({
        id: itensViagem.id,
        tipo: itensViagem.tipo,
        servico: itensViagem.servico,
        cidade: itensViagem.cidade,
        checkin: itensViagem.checkin,
        checkout: itensViagem.checkout,
      })
      .from(itensViagem)
      .where(and(eq(itensViagem.viagemId, e.data.viagemId), isNull(itensViagem.excluidoEm), eq(itensViagem.automatico, false)))
      .orderBy(asc(itensViagem.ordem), asc(itensViagem.id));
    const paraSugerir = itens.map((i) => ({ id: i.id, tipo: i.tipo, checkin: i.checkin, automatico: false }));
    const servicos = d.reserva.servicos.map((s) => ({
      chave: s.chave,
      categoria: s.categoria,
      descricao: s.descricao,
      inicio: s.inicio,
      fim: s.fim,
      localizador: s.localizador,
      status: s.status,
      sugestao: sugerirItem(s, paraSugerir),
      marca: marcaDoServico(e.data.operadora, d.reserva.reservaId, s),
    }));
    return { ok: true, reserva: resumoDaReserva(d.reserva), servicos, itens };
  });
}

/**
 * Vincula a reserva à viagem. O detalhe é relido da operadora (o que mais vier da tela é descartado), o vínculo é
 * gravado numa transação sem chamada externa e a cópia dos arquivos é agendada para depois do commit.
 *
 * `associacoes` traz TODOS os serviços que a pessoa conferiu na prévia (com o item ou `null`) e `marcas`, a marca de
 * cada um (`marcaDoServico`). Se a releitura não tem exatamente os mesmos serviços, com o mesmo conteúdo (um ganhou
 * localizador, mudou de data ou de valor, entrou ou saiu, ou a mesma chave passou a ser de outro serviço), nada é
 * gravado: volta `mudou: true` e a janela mostra a prévia nova para conferir de novo. A escolha nunca é descartada
 * nem vai para outro serviço em silêncio.
 */
export async function vincularReserva(entrada: {
  viagemId: string;
  operadora: string;
  reservaId: string;
  associacoes: Record<string, string | null>;
  marcas: Record<string, string>;
}) {
  return comPerfil(VINCULO, async (u): Promise<{ ok: true; vinculoId: string } | (Falha & { mudou?: true })> => {
    const e = vincularSchema.safeParse(entrada);
    if (!e.success) return falha(primeiraMensagem(e.error, SO_DIGITOS));
    const { viagemId: viagem, operadora: op, reservaId, associacoes, marcas } = e.data;
    const pronto = await prontoParaLer(u, op, viagem);
    if (!pronto.ok) return pronto;
    const d = await lerDetalhe(pronto.cliente, op, reservaId);
    if (!d.ok) return d;
    const demais = servicosDemais(d.reserva);
    if (demais) return demais;
    const lidas = marcasDaReserva(op, d.reserva);
    const conferidas = Object.keys(associacoes);
    const mesmaReserva =
      conferidas.length === d.reserva.servicos.length && conferidas.every((chave) => Object.hasOwn(lidas, chave) && lidas[chave] === marcas[chave]);
    if (!mesmaReserva) return { ok: false, erro: RESERVA_MUDOU, mudou: true };

    const r = await db.transaction((tx) => vincularNa(tx, u, { viagemId: viagem, operadora: op, reserva: d.reserva, associacoes }));
    if (!r.ok) return r.erro === RESERVA_MUDOU ? { ...r, mudou: true } : r;
    copiarArquivosDepois(r.vinculoId, pronto.cfg);
    revalidarViagem(viagem);
    return { ok: true, vinculoId: r.vinculoId };
  });
}

/** Troca o item de um serviço vinculado (ou "Sem item" com `null`). `marcaVista`: a marca da linha na tela. */
export async function associarServico(servicoId: string, itemIdEntrada: string | null, marcaVista?: string) {
  return comPerfil(VINCULO, async (u): Promise<{ ok: true } | Falha> => {
    const e = associarSchema.safeParse({ servicoId, itemId: itemIdEntrada, marcaVista });
    if (!e.success) return falha(primeiraMensagem(e.error, SERVICO_NAO_ENCONTRADO));
    const [s] = await db
      .select({ operadora: reservasOperadora.operadora, viagemId: reservasOperadora.viagemId })
      .from(reservasOperadoraServicos)
      .innerJoin(reservasOperadora, eq(reservasOperadora.id, reservasOperadoraServicos.reservaOperadoraId))
      .where(eq(reservasOperadoraServicos.id, e.data.servicoId));
    if (!s) return falha(SERVICO_NAO_ENCONTRADO);
    // Desligada: a seção fica só leitura.
    if (!configInfotera(s.operadora)) return falha(DESLIGADA);
    const r = await db.transaction((tx) => associarNa(tx, u, e.data.servicoId, e.data.itemId, e.data.marcaVista));
    if (r.ok) revalidarViagem(s.viagemId);
    return r;
  });
}

/** Desvincula a reserva da viagem. Serviços e arquivos ficam como histórico. */
export async function desvincularReserva(vinculoId: string) {
  return comPerfil(VINCULO, async (u): Promise<{ ok: true } | Falha> => {
    const e = idVinculo.safeParse(vinculoId);
    if (!e.success) return falha(VINCULO_NAO_ENCONTRADO);
    const [v] = await db
      .select({ operadora: reservasOperadora.operadora, viagemId: reservasOperadora.viagemId })
      .from(reservasOperadora)
      .where(eq(reservasOperadora.id, e.data));
    if (!v) return falha(VINCULO_NAO_ENCONTRADO);
    if (!configInfotera(v.operadora)) return falha(DESLIGADA);
    const r = await db.transaction((tx) => desvincularNa(tx, u, e.data));
    if (r.ok) revalidarViagem(v.viagemId);
    return r;
  });
}

/**
 * Link para abrir um arquivo da reserva: a cópia, por URL assinada de 60 s; sem cópia, a URL de origem (só https,
 * "Abrir na operadora"). Arquivo sem cópia que mora no host da API não abre no navegador (pede o token do servidor):
 * a resposta diz para esperar a cópia. Vínculo desfeito ou viagem excluída: não encontrado. Fora da camada
 * estratégica, só o voucher (Ruling J); os outros tipos respondem "não encontrado", como se não existissem. Funciona
 * com a integração desligada (é só leitura).
 */
export async function linkDoArquivoDaReserva(arquivoId: string) {
  return comPerfil([...PERFIS_GERAIS], async (u): Promise<{ ok: true; url: string } | Falha> => {
    const e = idArquivo.safeParse(arquivoId);
    if (!e.success) return falha(ARQUIVO_NAO_ENCONTRADO);
    const [a] = await db
      .select({
        tipo: reservasOperadoraArquivos.tipo,
        caminho: reservasOperadoraArquivos.caminho,
        urlOrigem: reservasOperadoraArquivos.urlOrigem,
        operadora: reservasOperadora.operadora,
        // A memória da reserva vale sobre o tipo da linha (`tipoEfetivo`) e, incompleta, restringe também o voucher.
        tipoNaMemoria: reservasOperadoraRestricoes.tipo,
        memoriaIncompleta: sql<boolean>`coalesce(${reservasOperadoraMemoria.incompleta}, false)`,
      })
      .from(reservasOperadoraArquivos)
      .innerJoin(reservasOperadora, eq(reservasOperadora.id, reservasOperadoraArquivos.reservaOperadoraId))
      .innerJoin(viagens, eq(viagens.id, reservasOperadora.viagemId))
      .leftJoin(
        reservasOperadoraRestricoes,
        and(
          eq(reservasOperadoraRestricoes.operadora, reservasOperadora.operadora),
          eq(reservasOperadoraRestricoes.reservaId, reservasOperadora.reservaId),
          eq(reservasOperadoraRestricoes.urlHash, reservasOperadoraArquivos.urlHash),
        ),
      )
      .leftJoin(
        reservasOperadoraMemoria,
        and(eq(reservasOperadoraMemoria.operadora, reservasOperadora.operadora), eq(reservasOperadoraMemoria.reservaId, reservasOperadora.reservaId)),
      )
      .where(and(eq(reservasOperadoraArquivos.id, e.data), isNull(reservasOperadora.desvinculadaEm), isNull(viagens.excluidoEm)));
    if (!a || !arquivoAberto(tipoEfetivo(a.tipo, a.tipoNaMemoria), veCamadaEstrategica(u.perfil), a.memoriaIncompleta)) return falha(ARQUIVO_NAO_ENCONTRADO);
    const cfg = configInfotera(a.operadora);
    if (!a.caminho && cfg && destinoDoArquivo(cfg, a.urlOrigem).daApi) return falha("Este arquivo ainda não foi copiado da operadora. Tente de novo mais tarde.");
    const url = a.caminho ? await linkAssinado(a.caminho) : linkHttps(a.urlOrigem);
    return url ? { ok: true, url } : falha("Não foi possível abrir o arquivo. Tente de novo.");
  });
}

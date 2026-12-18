import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  NOME_OPERADORA,
  OPERADORAS_INFOTERA,
  arquivoAberto,
  divergencia,
  tipoEfetivo,
  custoDaAgencia,
  ehStatusFinal,
  nomesForaDaViagem,
  rotuloStatus,
  type CategoriaServico,
  type OperadoraInfotera,
  type ServicoNormalizado,
} from "@/domain/infotera";
import { rotuloDoErro } from "@/domain/integracoes";
import { PERFIS_GERAIS, veCamadaEstrategica } from "@/domain/perfis";
import { ehUuid } from "@/server/acesso";
import { exigirPerfil } from "@/server/auth";
import { db } from "@/server/db/client";
import {
  cotacoes,
  itensViagem,
  pessoas,
  reservasOperadora,
  reservasOperadoraArquivos,
  reservasOperadoraMemoria,
  reservasOperadoraRestricoes,
  reservasOperadoraServicos,
  viagemPassageiros,
  viagens,
} from "@/server/db/schema";
import { viagemPermitidaNa } from "@/server/infotera/vinculos";
import { configInfotera } from "@/server/integracoes/config";
import { marcaDaLinha } from "@/server/infotera/previa";
import { destinoDoArquivo } from "@/server/integracoes/infotera";

// Seção "Reservas na operadora" da viagem (spec §6.4). Vê: PERFIS_GERAIS. Segurança: valores (`valor_*`, `moeda`,
// cotado, diferença) só são LIDOS e montados dentro do ramo `veCamadaEstrategica`; para os demais perfis a chave
// `valores` não existe. URL de origem e caminho do arquivo nunca saem daqui (só `temCopia`; o link é pela action).
// Arquivos (Ruling J): fora da camada estratégica, só o voucher (confirmação, contrato e recibo podem trazer valores).

/** Valores na moeda da reserva, em centavos. `cotado` e `diferenca` só existem com `INFOTERA_<OP>_COMPARAR_VALORES=1`. */
export type ValoresServicoNaViagem = {
  moeda: string | null;
  /** `custoDaAgencia` (R-I5, provisório). */
  reservado: bigint | null;
  /** Cotação do fornecedor da operadora no item associado, na mesma moeda; senão null. */
  cotado?: bigint | null;
  /** Diferença acima de 1,00 (a do domínio, `divergencia`); dentro da tolerância ou sem cotação, null. */
  diferenca?: bigint | null;
  /**
   * Quando mais de um serviço vivo está no mesmo item da viagem, a cotação é comparada com a SOMA deles (cada um
   * sozinho contra a cotação inteira daria uma diferença falsa): quantos serviços entraram na soma. Ausente = só este.
   */
  somaDe?: number;
  /** Em quantas reservas desta viagem estão os serviços somados, quando é mais de uma (pode ser reserva em dobro). */
  somaEmReservas?: number;
};

export type ServicoNaViagem = {
  id: string;
  categoria: CategoriaServico;
  descricao: string;
  inicio: string | null;
  fim: string | null;
  localizador: string | null;
  status: string | null;
  /** Rótulo pt-BR do status do serviço ("Removido da reserva" quando sumiu); null sem status. */
  rotuloStatus: string | null;
  /** Item associado (não excluído); null = "Sem item". */
  itemId: string | null;
  itemRotulo: string | null;
  /** Aviso "Sem item na viagem". */
  semItem: boolean;
  /** O serviço saiu da reserva: não recebe item novo (o que tinha pode ser tirado). */
  removido: boolean;
  /** Marca do que esta linha mostra (`marcaDaLinha`); volta ao associar, para recusar se a linha mudou. */
  marca: string;
  /** Só para a camada estratégica. */
  valores?: ValoresServicoNaViagem;
};

export type ArquivoNaViagem = {
  id: string;
  tipo: "voucher" | "confirmacao" | "contrato" | "recibo";
  /** Com cópia: abrir pelo link assinado; sem: "Abrir na operadora" (ambos por `linkDoArquivoDaReserva`). */
  temCopia: boolean;
  /**
   * Como o arquivo abre: `copia` (link assinado), `operadora` (a URL de origem, no navegador), ou, para o arquivo que
   * mora no host da API e por isso não abre no navegador sem a cópia, `copiando` (ainda pendente) ou `indisponivel`
   * (a cópia falhou de vez).
   */
  abre: "copia" | "operadora" | "copiando" | "indisponivel";
};

export type ReservaNaViagem = {
  /** Id do vínculo (para desvincular). */
  id: string;
  operadora: OperadoraInfotera;
  nomeOperadora: string;
  /** Número da reserva na operadora. */
  reservaId: string;
  status: string;
  rotuloStatus: string;
  /** Cancelada, expirada ou negada. */
  statusFinal: boolean;
  vinculadaEm: Date;
  consultadaEm: Date | null;
  /** Rótulo pt-BR da última falha de consulta ("Sem conexão", "Credencial recusada"...); null se a última deu certo. */
  erroConsulta: string | null;
  nomes: string[];
  /** Nomes da reserva que não batem com os passageiros da viagem (sem acento e sem caixa). */
  nomesFora: string[];
  arquivos: ArquivoNaViagem[];
  /**
   * Quantos arquivos da reserva este perfil NÃO vê (confirmação, contrato e recibo fora da camada estratégica, Ruling
   * J). Só a contagem: a tela avisa que existem, em vez de o documento sumir sem explicação.
   */
  arquivosRestritos: number;
  servicos: ServicoNaViagem[];
  /** Só para a camada estratégica: total da reserva (`bookingAmount`), não o custo da agência. */
  valores?: { moeda: string | null; totalDaReserva: bigint | null };
};

export type ReservasDaViagem = { ligada: boolean; podeVincular: boolean; reservas: ReservaNaViagem[] };

const ORDEM_DOS_ARQUIVOS: ArquivoNaViagem["tipo"][] = ["voucher", "confirmacao", "contrato", "recibo"];

type Cotacao = { itemId: string; fornecedorId: string | null; moeda: string; valorOriginal: bigint; escolhida: boolean };

/** A escolhida, se for do fornecedor da operadora; senão a única desse fornecedor; senão null. */
function cotacaoDoFornecedor(todas: Cotacao[], itemId: string, fornecedorId: string): Cotacao | null {
  const doFornecedor = todas.filter((c) => c.itemId === itemId && c.fornecedorId === fornecedorId);
  return doFornecedor.find((c) => c.escolhida) ?? (doFornecedor.length === 1 ? doFornecedor[0] : null);
}

export async function reservasDaViagem(viagemId: string): Promise<ReservasDaViagem> {
  const u = await exigirPerfil(...PERFIS_GERAIS);
  const estrategico = veCamadaEstrategica(u.perfil);
  const ligada = OPERADORAS_INFOTERA.some((op) => configInfotera(op) !== null);
  const vazio: ReservasDaViagem = { ligada, podeVincular: false, reservas: [] };
  if (typeof viagemId !== "string" || !ehUuid(viagemId)) return vazio;
  const [viagem] = await db
    .select({ id: viagens.id })
    .from(viagens)
    .where(and(eq(viagens.id, viagemId), isNull(viagens.excluidoEm)));
  if (!viagem) return vazio;
  const podeVincular = ligada && (await viagemPermitidaNa(db, u, viagemId)).ok;

  const vinculos = await db
    .select({
      id: reservasOperadora.id,
      operadora: reservasOperadora.operadora,
      reservaId: reservasOperadora.reservaId,
      status: reservasOperadora.status,
      nomes: reservasOperadora.nomes,
      vinculadaEm: reservasOperadora.vinculadaEm,
      consultadaEm: reservasOperadora.consultadaEm,
      erroConsulta: reservasOperadora.erroConsulta,
      // Memória da reserva incompleta: voucher também restrito (`arquivoAberto`).
      memoriaIncompleta: sql<boolean>`coalesce(${reservasOperadoraMemoria.incompleta}, false)`,
    })
    .from(reservasOperadora)
    .leftJoin(
      reservasOperadoraMemoria,
      and(eq(reservasOperadoraMemoria.operadora, reservasOperadora.operadora), eq(reservasOperadoraMemoria.reservaId, reservasOperadora.reservaId)),
    )
    .where(and(eq(reservasOperadora.viagemId, viagemId), isNull(reservasOperadora.desvinculadaEm)))
    .orderBy(asc(reservasOperadora.vinculadaEm), asc(reservasOperadora.id));
  if (vinculos.length === 0) return { ligada, podeVincular, reservas: [] };
  const ids = vinculos.map((v) => v.id);

  const servicos = await db
    .select({
      id: reservasOperadoraServicos.id,
      vinculoId: reservasOperadoraServicos.reservaOperadoraId,
      categoria: reservasOperadoraServicos.categoria,
      descricao: reservasOperadoraServicos.descricao,
      inicio: reservasOperadoraServicos.inicio,
      fim: reservasOperadoraServicos.fim,
      localizador: reservasOperadoraServicos.localizador,
      status: reservasOperadoraServicos.status,
      // Item excluído conta como "Sem item".
      itemId: itensViagem.id,
      itemServico: itensViagem.servico,
      // Só para a marca da linha (`marcaDaLinha`, um HMAC): estes campos NUNCA entram no que a função devolve. Os
      // valores que a camada estratégica vê são lidos à parte, em `acrescentarValores`.
      paraMarca: {
        moeda: reservasOperadoraServicos.moeda,
        valorNet: reservasOperadoraServicos.valorNet,
        valorVenda: reservasOperadoraServicos.valorVenda,
        comissao: reservasOperadoraServicos.comissao,
        itemId: reservasOperadoraServicos.itemId,
      },
    })
    .from(reservasOperadoraServicos)
    .leftJoin(
      itensViagem,
      and(eq(itensViagem.id, reservasOperadoraServicos.itemId), eq(itensViagem.viagemId, viagemId), isNull(itensViagem.excluidoEm)),
    )
    .where(inArray(reservasOperadoraServicos.reservaOperadoraId, ids))
    .orderBy(asc(reservasOperadoraServicos.ordem), asc(reservasOperadoraServicos.id));

  const arquivos = await db
    .select({
      id: reservasOperadoraArquivos.id,
      vinculoId: reservasOperadoraArquivos.reservaOperadoraId,
      tipo: reservasOperadoraArquivos.tipo,
      caminho: reservasOperadoraArquivos.caminho,
      urlOrigem: reservasOperadoraArquivos.urlOrigem,
      baixadoEm: reservasOperadoraArquivos.baixadoEm,
      // O tipo que a memória da reserva tem para esta URL (vale sobre o "voucher" gravado na linha).
      tipoNaMemoria: reservasOperadoraRestricoes.tipo,
    })
    .from(reservasOperadoraArquivos)
    .innerJoin(reservasOperadora, eq(reservasOperadora.id, reservasOperadoraArquivos.reservaOperadoraId))
    .leftJoin(
      reservasOperadoraRestricoes,
      and(
        eq(reservasOperadoraRestricoes.operadora, reservasOperadora.operadora),
        eq(reservasOperadoraRestricoes.reservaId, reservasOperadora.reservaId),
        eq(reservasOperadoraRestricoes.urlHash, reservasOperadoraArquivos.urlHash),
      ),
    )
    .where(inArray(reservasOperadoraArquivos.reservaOperadoraId, ids))
    .orderBy(asc(reservasOperadoraArquivos.criadoEm), asc(reservasOperadoraArquivos.id));

  const passageiros = (
    await db
      .select({ nome: pessoas.nome })
      .from(viagemPassageiros)
      .innerJoin(pessoas, eq(pessoas.id, viagemPassageiros.pessoaId))
      .where(eq(viagemPassageiros.viagemId, viagemId))
  ).map((p) => p.nome);

  // A URL de origem só serve aqui para saber se o navegador consegue abri-la; ela não sai desta função.
  const comoAbre = (op: OperadoraInfotera, a: (typeof arquivos)[number]): ArquivoNaViagem["abre"] => {
    if (a.caminho !== null) return "copia";
    const cfg = configInfotera(op);
    if (!cfg || !destinoDoArquivo(cfg, a.urlOrigem).daApi) return "operadora";
    return a.baixadoEm ? "indisponivel" : "copiando";
  };

  // Tipo efetivo: o da memória da reserva, se ela já teve a URL como restrita. Com a memória incompleta, voucher também
  // é documento restrito (`arquivoAberto`).
  const tipoDe = (a: (typeof arquivos)[number]) => tipoEfetivo(a.tipo, a.tipoNaMemoria);
  const aberto = (v: (typeof vinculos)[number], a: (typeof arquivos)[number]) => arquivoAberto(tipoDe(a), estrategico, v.memoriaIncompleta);

  const reservas: ReservaNaViagem[] = vinculos.map((v) => ({
    id: v.id,
    operadora: v.operadora,
    nomeOperadora: NOME_OPERADORA[v.operadora] ?? v.operadora,
    reservaId: v.reservaId,
    status: v.status,
    rotuloStatus: rotuloStatus(v.status),
    statusFinal: ehStatusFinal(v.status),
    vinculadaEm: v.vinculadaEm,
    consultadaEm: v.consultadaEm,
    erroConsulta: v.erroConsulta ? rotuloDoErro({ classe: v.erroConsulta }) : null,
    nomes: [...v.nomes],
    nomesFora: nomesForaDaViagem(v.nomes, passageiros),
    arquivos: arquivos
      .filter((a) => a.vinculoId === v.id && aberto(v, a))
      // Sempre na mesma ordem (voucher primeiro); dentro do tipo, a da gravação.
      .sort((a, b) => ORDEM_DOS_ARQUIVOS.indexOf(tipoDe(a)) - ORDEM_DOS_ARQUIVOS.indexOf(tipoDe(b)))
      .map((a) => ({ id: a.id, tipo: tipoDe(a), temCopia: a.caminho !== null, abre: comoAbre(v.operadora, a) })),
    arquivosRestritos: arquivos.filter((a) => a.vinculoId === v.id && !aberto(v, a)).length,
    servicos: servicos
      .filter((s) => s.vinculoId === v.id)
      .map((s) => ({
        id: s.id,
        categoria: s.categoria,
        descricao: s.descricao,
        inicio: s.inicio,
        fim: s.fim,
        localizador: s.localizador,
        status: s.status,
        rotuloStatus: s.status ? rotuloStatus(s.status) : null,
        itemId: s.itemId,
        itemRotulo: s.itemServico,
        semItem: s.itemId === null,
        removido: s.status === "REMOVIDO",
        marca: marcaDaLinha({ ...s, ...s.paraMarca }),
      })),
  }));

  if (estrategico) await acrescentarValores(reservas);
  return { ligada, podeVincular, reservas };
}

/** Camada estratégica: lê os valores e acrescenta `valores` à reserva e a cada serviço (muta a lista). */
async function acrescentarValores(reservas: ReservaNaViagem[]): Promise<void> {
  const ids = reservas.map((r) => r.id);
  const totais = await db
    .select({ id: reservasOperadora.id, moeda: reservasOperadora.moeda, valorTotal: reservasOperadora.valorTotal })
    .from(reservasOperadora)
    .where(inArray(reservasOperadora.id, ids));
  const linhas = await db
    .select()
    .from(reservasOperadoraServicos)
    .where(inArray(reservasOperadoraServicos.reservaOperadoraId, ids));
  const porId = new Map(linhas.map((l) => [l.id, l]));

  const itemIds = [...new Set(reservas.flatMap((r) => r.servicos.map((s) => s.itemId)).filter((i): i is string => i !== null))];
  const comparar = reservas.some((r) => configInfotera(r.operadora)?.compararValores);
  const cots: Cotacao[] =
    comparar && itemIds.length > 0
      ? await db
          .select({
            itemId: cotacoes.itemId,
            fornecedorId: cotacoes.fornecedorId,
            moeda: cotacoes.moeda,
            valorOriginal: cotacoes.valorOriginal,
            escolhida: cotacoes.escolhida,
          })
          .from(cotacoes)
          .where(and(inArray(cotacoes.itemId, itemIds), isNull(cotacoes.excluidoEm)))
      : [];

  // Serviços vivos (reserva e serviço fora de cancelado/expirado/negado/removido) por item: a cotação do item é
  // comparada com a soma deles. Um serviço sem valor ou em outra moeda no grupo deixa o grupo sem comparação.
  const vivosPorItem = new Map<string, { moeda: string | null; custo: bigint | null; reserva: string }[]>();
  const vivo = (r: ReservaNaViagem, s: ServicoNaViagem) => !r.statusFinal && s.status !== "REMOVIDO" && !(s.status && ehStatusFinal(s.status));
  for (const r of reservas) {
    for (const s of r.servicos) {
      const l = porId.get(s.id);
      if (!l || !s.itemId || !vivo(r, s)) continue;
      vivosPorItem.set(s.itemId, [...(vivosPorItem.get(s.itemId) ?? []), { moeda: l.moeda, custo: l.valorVenda ?? l.valorNet, reserva: r.id }]);
    }
  }

  for (const r of reservas) {
    const t = totais.find((x) => x.id === r.id);
    r.valores = { moeda: t?.moeda ?? null, totalDaReserva: t?.valorTotal ?? null };
    const cfg = configInfotera(r.operadora);
    for (const s of r.servicos) {
      const l = porId.get(s.id);
      if (!l) continue;
      const normalizado: ServicoNormalizado = {
        chave: l.chave,
        ordem: l.ordem,
        categoria: l.categoria,
        descricao: l.descricao,
        inicio: l.inicio,
        fim: l.fim,
        status: l.status,
        localizador: l.localizador,
        moeda: l.moeda,
        valorNet: l.valorNet,
        valorVenda: l.valorVenda,
        comissao: l.comissao,
      };
      const valores: ValoresServicoNaViagem = { moeda: l.moeda, reservado: custoDaAgencia(normalizado) };
      if (cfg?.compararValores) {
        // Serviço que saiu da reserva (ou reserva caída) não é comparado: o valor dele já não é custo.
        const grupo = s.itemId && vivo(r, s) ? (vivosPorItem.get(s.itemId) ?? []) : [];
        const cot = grupo.length > 0 && s.itemId ? cotacaoDoFornecedor(cots, s.itemId, cfg.fornecedorId) : null;
        // D19: só na mesma moeda, sem converter. Com vários serviços no item, todos precisam ter valor nessa moeda.
        const comparavel = cot !== null && grupo.every((g) => g.custo !== null && g.moeda !== null && g.moeda === cot.moeda) ? cot : null;
        valores.cotado = comparavel?.valorOriginal ?? null;
        const soma = grupo.reduce((total, g) => total + (g.custo ?? 0n), 0n);
        valores.diferenca = comparavel ? (divergencia({ ...normalizado, valorVenda: soma, valorNet: null }, comparavel)?.diferenca ?? null) : null;
        if (comparavel && grupo.length > 1) {
          valores.somaDe = grupo.length;
          const emReservas = new Set(grupo.map((g) => g.reserva)).size;
          if (emReservas > 1) valores.somaEmReservas = emReservas;
        }
      }
      s.valores = valores;
    }
  }
}

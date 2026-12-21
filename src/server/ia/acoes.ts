import "server-only";
import { and, eq, gt, isNull } from "drizzle-orm";
import { tamanhoLegivel } from "@/domain/anexos";
import {
  ehAcaoSistema,
  ehTipoAcaoChat,
  ENTRADAS_ACAO,
  linhasDaAcao,
  MAX_PROPOSTAS_POR_PERGUNTA,
  MSG_ACAO_INDISPONIVEL,
  nomeNoDrive,
  problemaDaEntrada,
  tituloDaAcao,
  VALIDADE_PROPOSTA_MIN,
  type Proposta,
  type TipoAcaoChat,
} from "@/domain/chat-acoes";
import { protegerTexto } from "@/domain/ia-privacidade";
import { linkHttps } from "@/domain/integracoes";
import { PERFIS_GERAIS, type Perfil } from "@/domain/perfis";
import { ehUuid } from "@/server/acesso";
import { db } from "@/server/db/client";
import { chatAcoes, chatAnexos, type ChatAcao } from "@/server/db/schema";
import { configDrive } from "@/server/integracoes/config";
import { clienteDrive, MIME_PASTA, type ClienteDrive, type ItemDrive } from "@/server/integracoes/drive";
import { ErroIntegracao, type Buscar } from "@/server/integracoes/http";
import { baixarObjeto, removerObjeto } from "@/server/storage";
import { descendeDe, refsDaViagem, refsDaViagemPorId, viagemDoItem, type RefsDaViagem } from "./alcance";
import { prepararPropostaSistema } from "./acoes-sistema";
import { ERRO_DO_SERVICO } from "./erros-servico";
import type { ContextoFerramenta } from "./ferramentas";

// Propostas de ação do agente do chat (spec §6.1 e §6.2). NENHUMA chamada externa de escrita acontece aqui:
// `proporAcao` valida a entrada, confere o alcance (R-A2), lê os nomes reais, protege texto livre (R-A3) e grava
// uma linha `pendente` em `chat_acoes`. A execução só acontece em `confirmarAcaoChat` (Task 8).

export const PERFIS_ACAO_CHAT: readonly Perfil[] = [...PERFIS_GERAIS];

export const MSG_PROPOSTA_REGISTRADA = "Proposta registrada. Nada foi executado: a pessoa precisa confirmar na tela.";

const MSG_TEMPO_FIM = "O tempo da resposta está no fim. Tente uma pergunta mais específica.";


function ehPastaDoSistema(refs: RefsDaViagem, itemId: string): boolean {
  return itemId === refs.pastaId || itemId === refs.publicaId || itemId === refs.internaId;
}

const EXT_POR_MIME: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/png": [".png"],
  "image/jpeg": [".jpg", ".jpeg"],
};
const EXT_CONHECIDA_RE = /\.(pdf|png|jpe?g|gif|webp|txt|csv|docx?|xlsx?)$/i;

/** Garante que o nome do arquivo enviado termine na extensão do tipo conferido pelos bytes (spec §6.2). */
function garantirExtensao(nome: string, mime: string): string {
  const permitidas = EXT_POR_MIME[mime];
  if (!permitidas) return nome;
  const baixo = nome.toLowerCase();
  if (permitidas.some((e) => baixo.endsWith(e))) return nome;
  const padrao = permitidas[0];
  const base = EXT_CONHECIDA_RE.test(nome) ? nome.replace(EXT_CONHECIDA_RE, "") : nome;
  return `${base || "arquivo"}${padrao}`;
}

async function resolverPastaDaViagem(
  drive: ClienteDrive,
  raizId: string,
  refs: RefsDaViagem,
  destino: string,
  permiteRaizDaViagem: boolean,
  cache: Map<string, ItemDrive | null>,
): Promise<{ id: string; nome: string } | { erro: string }> {
  if (!refs.pastaId) return { erro: "Esta viagem não tem pasta no Google Drive." };
  if (!(await descendeDe(drive, refs.pastaId, raizId, cache))) {
    return { erro: "A pasta desta viagem não está mais na pasta raiz do Drive." };
  }
  let alvoId: string | null = null;
  let nomePadrao: string | null = null;
  if (destino === "publico") {
    alvoId = refs.publicaId;
    nomePadrao = "Público";
  } else if (destino === "interno") {
    alvoId = refs.internaId;
    nomePadrao = "Uso interno";
  } else if (permiteRaizDaViagem && destino === "raiz_da_viagem") {
    alvoId = refs.pastaId;
    nomePadrao = "Pasta da viagem";
  } else {
    alvoId = destino;
  }
  if (!alvoId) return { erro: "Pasta de destino não encontrada nesta viagem." };
  if (!(await descendeDe(drive, alvoId, refs.pastaId, cache))) {
    return { erro: "Pasta de destino não pertence a esta viagem." };
  }
  const item = cache.get(alvoId) ?? (await drive.obter(alvoId));
  cache.set(alvoId, item);
  if (!item || item.mime !== MIME_PASTA) return { erro: "Pasta de destino não encontrada nesta viagem." };
  return { id: item.id, nome: item.nome || nomePadrao || "" };
}

export async function proporAcao(
  ctx: ContextoFerramenta,
  tipo: TipoAcaoChat,
  entrada: unknown,
): Promise<{ proposta: Proposta } | { erro: string }> {
  if ((ctx.propostasNaPergunta ?? 0) >= MAX_PROPOSTAS_POR_PERGUNTA) {
    return { erro: "Limite de 3 ações propostas por pergunta atingido." };
  }
  const v = ENTRADAS_ACAO[tipo].safeParse(entrada);
  if (!v.success) return { erro: `Entrada inválida para ${tipo}: ${problemaDaEntrada(v.error.issues[0])}.` };

  if (ctx.prazoAte - Date.now() < 1000) return { erro: MSG_TEMPO_FIM };

  const prot = (s: string) => protegerTexto(s, ctx.conhecidos);

  try {
    let viagemId: string | null = null;
    let alvo: Record<string, unknown> = {};
    let dados: Record<string, unknown> = {};

    if (ehAcaoSistema(tipo)) {
      const prep = await prepararPropostaSistema(ctx, tipo, v.data);
      if ("erro" in prep) return { erro: prot(prep.erro) };
      viagemId = prep.viagemId;
      alvo = prep.alvo;
      dados = prep.dados;
    } else {
      const cfg = configDrive();
      if (!cfg) return { erro: "O Google Drive não está configurado." };
      const drive = clienteDrive(cfg, ctx.buscar, { prazoAte: ctx.prazoAte });
      const cache = new Map<string, ItemDrive | null>();

      if (tipo === "drive_enviar_arquivo") {
        const d = v.data as { viagem: string; anexo: string; destino: string; nome?: string };
        const refs = await refsDaViagem(d.viagem);
        if (!refs) return { erro: "Viagem não encontrada." };
        if (!ehUuid(d.anexo)) return { erro: "Anexo não encontrado ou expirado." };
        const [anexo] = await db
          .select()
          .from(chatAnexos)
          .where(
            and(
              eq(chatAnexos.id, d.anexo),
              eq(chatAnexos.usuarioId, ctx.usuario.id),
              isNull(chatAnexos.usadoEm),
              gt(chatAnexos.expiraEm, new Date()),
            ),
          )
          .limit(1);
        if (!anexo) return { erro: "Anexo não encontrado ou expirado." };
        const pasta = await resolverPastaDaViagem(drive, cfg.pastaRaizId, refs, d.destino, false, cache);
        if ("erro" in pasta) return pasta;
        const baseBruta = d.nome && d.nome.trim() !== "" ? nomeNoDrive(d.nome) : nomeNoDrive(anexo.nome);
        const nomeProtegido = nomeNoDrive(prot(baseBruta ?? "arquivo"));
        if (!nomeProtegido) return { erro: "Nome de arquivo inválido." };
        const nomeFinal = garantirExtensao(nomeProtegido, anexo.mime);
        viagemId = refs.viagemId;
        alvo = {
          viagem: refs.codigo,
          pastaId: pasta.id,
          pasta: prot(pasta.nome),
          anexoId: anexo.id,
          arquivo: nomeFinal,
          tamanho: tamanhoLegivel(anexo.tamanho),
        };
        dados = { anexoId: anexo.id, pastaId: pasta.id, nome: nomeFinal, mime: anexo.mime, tamanho: anexo.tamanho };
      } else if (tipo === "drive_criar_pasta") {
        const d = v.data as { viagem: string; dentroDe: string; nome: string };
        const refs = await refsDaViagem(d.viagem);
        if (!refs) return { erro: "Viagem não encontrada." };
        const dentro = await resolverPastaDaViagem(drive, cfg.pastaRaizId, refs, d.dentroDe, true, cache);
        if ("erro" in dentro) return dentro;
        const nomePasta = nomeNoDrive(prot(d.nome));
        if (!nomePasta) return { erro: "Nome de pasta inválido." };
        viagemId = refs.viagemId;
        alvo = { viagem: refs.codigo, dentroDeId: dentro.id, dentroDe: prot(dentro.nome) };
        dados = { paiId: dentro.id, nome: nomePasta };
      } else if (tipo === "drive_renomear") {
        const d = v.data as { arquivo: string; nome: string };
        const item = await drive.obter(d.arquivo);
        cache.set(d.arquivo, item);
        if (!item || !(await descendeDe(drive, item.id, cfg.pastaRaizId, cache))) {
          return { erro: "Arquivo ou pasta não encontrado." };
        }
        const refs = await viagemDoItem(drive, item.id, cache);
        if (!refs) return { erro: "Só altero arquivos dentro da pasta de uma viagem do sistema." };
        if (ehPastaDoSistema(refs, item.id)) return { erro: "As pastas padrão da viagem não podem ser renomeadas." };
        const novoNome = nomeNoDrive(prot(d.nome));
        if (!novoNome) return { erro: "Nome inválido." };
        viagemId = refs.viagemId;
        alvo = { viagem: refs.codigo, arquivoId: item.id, arquivo: prot(item.nome), link: item.link };
        dados = { arquivoId: item.id, nome: novoNome };
      } else if (tipo === "drive_mover") {
        const d = v.data as { arquivo: string; destino: string };
        const item = await drive.obter(d.arquivo);
        cache.set(d.arquivo, item);
        if (!item || !(await descendeDe(drive, item.id, cfg.pastaRaizId, cache))) {
          return { erro: "Arquivo ou pasta não encontrado." };
        }
        const refs = await viagemDoItem(drive, item.id, cache);
        if (!refs) return { erro: "Só movo arquivos dentro da pasta de uma viagem do sistema." };
        if (ehPastaDoSistema(refs, item.id)) return { erro: "As pastas padrão da viagem não podem ser movidas." };
        const destino = await resolverPastaDaViagem(drive, cfg.pastaRaizId, refs, d.destino, false, cache);
        if ("erro" in destino) return destino;
        if (item.mime === MIME_PASTA && (await descendeDe(drive, destino.id, item.id, cache))) {
          return { erro: "Não é possível mover uma pasta para dentro dela mesma." };
        }
        const deId = item.pais[0];
        if (!deId) return { erro: "Não foi possível identificar a pasta atual do item." };
        const paiAtual = cache.get(deId) ?? (await drive.obter(deId));
        cache.set(deId, paiAtual);
        viagemId = refs.viagemId;
        alvo = {
          viagem: refs.codigo,
          arquivoId: item.id,
          arquivo: prot(item.nome),
          deId,
          de: prot(paiAtual?.nome ?? ""),
          paraId: destino.id,
          para: prot(destino.nome),
          link: item.link,
        };
        dados = { arquivoId: item.id, deId, paraId: destino.id };
      }
    }

    const expiraEm = new Date(Date.now() + VALIDADE_PROPOSTA_MIN * 60_000);
    const [linha] = await db
      .insert(chatAcoes)
      .values({
        usuarioId: ctx.usuario.id,
        tipo,
        viagemId,
        alvo,
        dados,
        expiraEm,
      })
      .returning({ id: chatAcoes.id, expiraEm: chatAcoes.expiraEm });

    const alvoStr: Record<string, string> = {};
    for (const [k, val] of Object.entries(alvo)) {
      if (typeof val === "string") alvoStr[k] = val;
    }
    return {
      proposta: {
        id: linha.id,
        tipo,
        titulo: tituloDaAcao(tipo),
        linhas: linhasDaAcao(tipo, alvoStr, dados),
        expiraEm: linha.expiraEm.toISOString(),
      },
    };
  } catch (e) {
    if (e instanceof ErroIntegracao) {
      if (e.classe === "rede" && Date.now() >= ctx.prazoAte - 50) return { erro: MSG_TEMPO_FIM };
      return { erro: ERRO_DO_SERVICO.drive[e.classe] };
    }
    console.error("Erro ao propor ação no chat", { tipo, code: (e as { code?: string } | null)?.code });
    return { erro: ehAcaoSistema(tipo) ? "Não foi possível preparar esta ação agora." : ERRO_DO_SERVICO.drive.servidor };
  }
}

/** Falha de alcance, alvo ausente ou integração desligada ao reconferir na execução (R-A2). */
export class ErroAlcance extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroAlcance";
  }
}

const strCampo = (obj: Record<string, unknown>, k: string): string | null => {
  const v = obj[k];
  return typeof v === "string" && v !== "" ? v : null;
};

const CHAVES_ALVO_AUDITORIA = [
  "de",
  "para",
  "viagem",
  "pasta",
  "dentroDe",
  "arquivo",
  "tamanho",
  "tarefa",
  "categoria",
  "prazo",
  "responsavel",
  "novoResponsavel",
  "novoPrazo",
  "data",
  "cidade",
  "setor",
  "cliente",
  "periodo",
  "servico",
  "fornecedor",
] as const;

/** Extrai só os nomes seguros do alvo para auditoria e montagem do resumo (nunca texto livre de dados). */
export function nomesDoAlvo(alvo: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of CHAVES_ALVO_AUDITORIA) {
    const v = alvo[k];
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

/**
 * Executa uma proposta já tomada (`executando`) fora de transação. Reconfere integração ligada e alcance (R-A2)
 * antes de qualquer escrita externa. Lança `ErroAlcance` ou `ErroIntegracao`. Tipo que não existe mais (ação do
 * Trello gravada antes da remoção, 04/12/2026) é recusado antes de qualquer chamada externa.
 */
export async function executarAcao(
  acao: ChatAcao,
  buscar: Buscar,
): Promise<{ link: string | null; anexoConsumidoId?: string }> {
  const alvo = (acao.alvo ?? {}) as Record<string, unknown>;
  const dados = (acao.dados ?? {}) as Record<string, unknown>;

  if (!ehTipoAcaoChat(acao.tipo)) throw new ErroAlcance(MSG_ACAO_INDISPONIVEL);

  const cfg = configDrive();
  if (!cfg) throw new ErroAlcance("O Google Drive não está configurado.");
  const drive = clienteDrive(cfg, buscar);
  const cache = new Map<string, ItemDrive | null>();

  const refs = acao.viagemId ? await refsDaViagemPorId(acao.viagemId) : null;
  if (!refs?.pastaId || !(await descendeDe(drive, refs.pastaId, cfg.pastaRaizId, cache))) {
    throw new ErroAlcance("A viagem ou a pasta não está mais disponível no Drive.");
  }

  if (acao.tipo === "drive_criar_pasta") {
    const paiId = strCampo(dados, "paiId") ?? strCampo(alvo, "dentroDeId");
    if (!paiId || !(await descendeDe(drive, paiId, refs.pastaId, cache))) {
      throw new ErroAlcance("A pasta de destino não pertence mais a esta viagem.");
    }
    const pai = cache.get(paiId) ?? (await drive.obter(paiId));
    if (!pai || pai.mime !== MIME_PASTA) throw new ErroAlcance("A pasta de destino não foi encontrada.");
    const criada = await drive.criarPasta(typeof dados.nome === "string" ? dados.nome : "", paiId);
    return { link: linkHttps(criada.link) };
  }

  if (acao.tipo === "drive_renomear") {
    const arquivoId = strCampo(dados, "arquivoId") ?? strCampo(alvo, "arquivoId");
    if (!arquivoId || ehPastaDoSistema(refs, arquivoId)) {
      throw new ErroAlcance("Este item não pode ser renomeado.");
    }
    const item = await drive.obter(arquivoId);
    cache.set(arquivoId, item);
    if (!item || !(await descendeDe(drive, item.id, refs.pastaId, cache))) {
      throw new ErroAlcance("O arquivo não foi encontrado na pasta da viagem.");
    }
    await drive.renomear(item.id, typeof dados.nome === "string" ? dados.nome : "");
    return { link: linkHttps(item.link) };
  }

  if (acao.tipo === "drive_mover") {
    const arquivoId = strCampo(dados, "arquivoId") ?? strCampo(alvo, "arquivoId");
    const deIdEsperado = strCampo(dados, "deId") ?? strCampo(alvo, "deId");
    const paraId = strCampo(dados, "paraId") ?? strCampo(alvo, "paraId");
    if (!arquivoId || !deIdEsperado || !paraId || ehPastaDoSistema(refs, arquivoId)) {
      throw new ErroAlcance("Este item não pode ser movido.");
    }
    const item = await drive.obter(arquivoId);
    cache.set(arquivoId, item);
    if (!item || !(await descendeDe(drive, item.id, refs.pastaId, cache))) {
      throw new ErroAlcance("O arquivo não foi encontrado na pasta da viagem.");
    }
    const deIdAtual = item.pais[0];
    if (!deIdAtual || deIdAtual !== deIdEsperado) {
      throw new ErroAlcance("O item mudou de pasta desde a proposta. Peça de novo para confirmar a nova movimentação.");
    }
    if (!(await descendeDe(drive, paraId, refs.pastaId, cache))) {
      throw new ErroAlcance("A pasta de destino não pertence mais a esta viagem.");
    }
    const destino = cache.get(paraId) ?? (await drive.obter(paraId));
    if (!destino || destino.mime !== MIME_PASTA) throw new ErroAlcance("A pasta de destino não foi encontrada.");
    if (item.mime === MIME_PASTA && (await descendeDe(drive, destino.id, item.id, cache))) {
      throw new ErroAlcance("Não é possível mover uma pasta para dentro dela mesma.");
    }
    await drive.mover(item.id, deIdEsperado, destino.id);
    return { link: linkHttps(item.link) };
  }

  if (acao.tipo === "drive_enviar_arquivo") {
    const pastaId = strCampo(dados, "pastaId") ?? strCampo(alvo, "pastaId");
    const anexoId = strCampo(dados, "anexoId") ?? strCampo(alvo, "anexoId");
    if (!pastaId || !anexoId || !ehUuid(anexoId)) {
      throw new ErroAlcance("Os dados do envio não são mais válidos.");
    }
    if (!(await descendeDe(drive, pastaId, refs.pastaId, cache))) {
      throw new ErroAlcance("A pasta de destino não pertence mais a esta viagem.");
    }
    const pasta = cache.get(pastaId) ?? (await drive.obter(pastaId));
    if (!pasta || pasta.mime !== MIME_PASTA) throw new ErroAlcance("A pasta de destino não foi encontrada.");

    // Reserva atômica do anexo antes do upload: impede que duas propostas em paralelo enviem o mesmo arquivo.
    const reserva = new Date();
    const [anexo] = await db
      .update(chatAnexos)
      .set({ usadoEm: reserva })
      .where(
        and(
          eq(chatAnexos.id, anexoId),
          eq(chatAnexos.usuarioId, acao.usuarioId),
          isNull(chatAnexos.usadoEm),
          gt(chatAnexos.expiraEm, reserva),
        ),
      )
      .returning();
    if (!anexo) throw new ErroAlcance("O arquivo anexado expirou ou já foi usado.");

    let enviado: { id: string; link: string | null };
    try {
      const bytes = await baixarObjeto(anexo.caminho);
      if (!bytes) throw new ErroAlcance("Não foi possível ler o arquivo anexado.");

      const nome = strCampo(dados, "nome") ?? anexo.nome;
      enviado = await drive.enviarArquivo(pastaId, nome, anexo.mime, bytes);
    } catch (e) {
      // Se falhar antes de concluir o upload, libera a reserva (fencing por `reserva`) para a pessoa pedir de novo (spec §7).
      try {
        await db
          .update(chatAnexos)
          .set({ usadoEm: null })
          .where(and(eq(chatAnexos.id, anexo.id), eq(chatAnexos.usadoEm, reserva)));
      } catch (errRollback) {
        const c = errRollback as { code?: string; cause?: { code?: string } } | null;
        console.error("Falha ao liberar reserva de anexo do chat", { code: c?.cause?.code ?? c?.code });
      }
      throw e;
    }

    const removido = await removerObjeto(anexo.caminho);
    if (!removido.ok) {
      // Mantém a linha com o caminho preservado e já elegível para nova tentativa no próximo cron de limpeza.
      try {
        await db.update(chatAnexos).set({ expiraEm: new Date() }).where(eq(chatAnexos.id, anexo.id));
      } catch (errExp) {
        const c = errExp as { code?: string; cause?: { code?: string } } | null;
        console.error("Falha ao agendar nova tentativa de remoção do anexo", { code: c?.cause?.code ?? c?.code });
      }
    }
    return { link: linkHttps(enviado.link), anexoConsumidoId: anexo.id };
  }

  throw new ErroAlcance("Ação desconhecida.");
}

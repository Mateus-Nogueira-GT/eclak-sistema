"use server";

import { and, eq, gt } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { ehAcaoSistema, ehTipoAcaoChat, EXECUTANDO_PRESO_MIN, MSG_DESCONHECIDO_DRIVE, resumoDaAcao } from "@/domain/chat-acoes";
import { protegerTexto } from "@/domain/ia-privacidade";
import { comPerfil, ehUuid } from "@/server/acesso";
import { registrarAuditoria } from "@/server/auditoria";
import { invalidarCacheAvisos } from "@/server/avisos/comunicados";
import { db } from "@/server/db/client";
import { chatAcoes, type ChatAcao, type ResultadoChatAcao } from "@/server/db/schema";
import { conhecidosDoSistema } from "@/server/ia/alcance";
import { ErroAlcance, executarAcao, nomesDoAlvo, PERFIS_ACAO_CHAT } from "@/server/ia/acoes";
import { carregarExtrasSistema, executarAcaoSistemaNa } from "@/server/ia/acoes-sistema";
import { ERRO_DO_SERVICO } from "@/server/ia/erros-servico";
import { buscarDoChat } from "@/server/ia/ferramentas";
import { ErroIntegracao } from "@/server/integracoes/http";

// Só as Server Actions são exportadas. Confirmação e cancelamento de propostas gravadas em `chat_acoes`:
// nunca passam pelo modelo.
// - Ações do Drive (`drive_*`): chamada externa SEMPRE fora de `db.transaction`, com fencing por `tomado_em`.
// - Ações do sistema (`sistema_*`): execução atômica em uma única `db.transaction` (trava `for update` em `chat_acoes`,
//   núcleo transacional do domínio, fechamento de `chat_acoes` e auditoria juntos; `revalidatePath` depois do commit).

type Falha = { ok: false; erro: string };
const NAO_ENCONTRADA: Falha = { ok: false, erro: "Ação não encontrada" };
const EXPIRADA: Falha = { ok: false, erro: "Esta ação expirou. Peça de novo." };

/** Tamanho máximo do motivo de uma recusa guardado na ação e na auditoria. */
const MAX_MOTIVO = 300;

/** Confirma e executa uma ação proposta pelo agente (só quem pediu pode confirmar). */
export async function confirmarAcaoChat(
  id: string,
): Promise<{ ok: true; texto: string; link: string | null; anexoConsumidoId?: string } | Falha> {
  return comPerfil([...PERFIS_ACAO_CHAT], async (usuario) => {
    if (typeof id !== "string" || !ehUuid(id)) return NAO_ENCONTRADA;

    // Pré-leitura leve do tipo: ações do sistema podem precisar de `regrasVigentes()` antes da transação única.
    const [previa] = await db
      .select({ tipo: chatAcoes.tipo })
      .from(chatAcoes)
      .where(and(eq(chatAcoes.id, id), eq(chatAcoes.usuarioId, usuario.id)))
      .limit(1);
    if (!previa) return NAO_ENCONTRADA;

    if (ehAcaoSistema(previa.tipo)) {
      const [extras, conhecidos] = await Promise.all([carregarExtrasSistema(previa.tipo), conhecidosDoSistema()]);
      type SaidaSistema =
        | { ok: true; texto: string; link: string | null; caminhosRevalidar: string[]; invalidarAvisos?: boolean }
        | Falha;

      const saida: SaidaSistema = await db.transaction(async (tx): Promise<SaidaSistema> => {
        const [atual] = await tx
          .select()
          .from(chatAcoes)
          .where(and(eq(chatAcoes.id, id), eq(chatAcoes.usuarioId, usuario.id)))
          .for("update");
        if (!atual) return NAO_ENCONTRADA;

        // Lê a hora DEPOIS de obter o FOR UPDATE: se a proposta expirou aguardando a trava, recusa.
        const agora = new Date();
        if (atual.situacao === "pendente" && atual.expiraEm <= agora) {
          await tx.update(chatAcoes).set({ situacao: "expirada" }).where(eq(chatAcoes.id, atual.id));
          return EXPIRADA;
        }
        if (atual.situacao === "expirada") return EXPIRADA;
        if (atual.situacao === "feita") return { ok: false, erro: "Esta ação já foi executada." };
        if (atual.situacao === "cancelada") return { ok: false, erro: "Esta ação foi cancelada." };
        if (atual.situacao === "falhou") return { ok: false, erro: "Esta ação falhou. Peça de novo." };
        if (atual.situacao === "executando") return { ok: false, erro: "Esta ação está em execução." };

        const r = await executarAcaoSistemaNa(tx, usuario, atual, extras);
        const alvoBase = nomesDoAlvo((atual.alvo ?? {}) as Record<string, unknown>);
        const alvoNomes = r.ok && r.alvoAtualizado ? { ...alvoBase, ...r.alvoAtualizado } : alvoBase;
        const situacaoFinal = r.ok ? "feita" : "falhou";
        const resultado: ResultadoChatAcao = r.ok
          ? { link: r.link }
          : { classe: "regra", status: null, motivo: protegerTexto(r.erro, conhecidos).slice(0, MAX_MOTIVO) };

        await tx
          .update(chatAcoes)
          .set({ situacao: situacaoFinal, decididoEm: agora, resultado })
          .where(eq(chatAcoes.id, atual.id));
        await registrarAuditoria(tx, {
          usuarioId: usuario.id,
          tabela: "chat_acoes",
          registroId: atual.id,
          acao: "criar",
          depois: {
            tipo: atual.tipo,
            viagem: alvoNomes.viagem ?? null,
            alvo: alvoNomes,
            resultado,
          },
        });

        if (!r.ok) return { ok: false, erro: r.erro };
        return {
          ok: true,
          texto: resumoDaAcao(atual.tipo as typeof previa.tipo, alvoNomes),
          link: r.link,
          caminhosRevalidar: r.caminhosRevalidar,
          invalidarAvisos: r.invalidarAvisos,
        };
      });

      if (!saida.ok) return saida;
      if (saida.invalidarAvisos) invalidarCacheAvisos();
      for (const caminho of saida.caminhosRevalidar) revalidatePath(caminho);
      return { ok: true, texto: saida.texto, link: saida.link };
    }

    const agora = new Date();
    const tomada = await db.transaction(async (tx): Promise<{ ok: true; acao: ChatAcao } | Falha> => {
      const [cap] = await tx
        .update(chatAcoes)
        .set({ situacao: "executando", tomadoEm: agora, decididoEm: agora })
        .where(
          and(
            eq(chatAcoes.id, id),
            eq(chatAcoes.usuarioId, usuario.id),
            eq(chatAcoes.situacao, "pendente"),
            gt(chatAcoes.expiraEm, agora),
          ),
        )
        .returning();
      if (cap) return { ok: true, acao: cap };

      const [atual] = await tx
        .select()
        .from(chatAcoes)
        .where(and(eq(chatAcoes.id, id), eq(chatAcoes.usuarioId, usuario.id)))
        .for("update");
      if (!atual) return NAO_ENCONTRADA;

      if (atual.situacao === "pendente") {
        await tx.update(chatAcoes).set({ situacao: "expirada" }).where(eq(chatAcoes.id, atual.id));
        return EXPIRADA;
      }
      if (atual.situacao === "expirada") return EXPIRADA;
      if (atual.situacao === "feita") return { ok: false, erro: "Esta ação já foi executada." };
      if (atual.situacao === "cancelada") return { ok: false, erro: "Esta ação foi cancelada." };
      if (atual.situacao === "falhou") return { ok: false, erro: "Esta ação falhou. Peça de novo." };

      // situacao === "executando"
      const preso = atual.tomadoEm && agora.getTime() - atual.tomadoEm.getTime() > EXECUTANDO_PRESO_MIN * 60_000;
      if (preso) {
        const resPreso: ResultadoChatAcao = { classe: "desconhecido" };
        const [marcado] = await tx
          .update(chatAcoes)
          .set({ situacao: "falhou", resultado: resPreso })
          .where(and(eq(chatAcoes.id, atual.id), eq(chatAcoes.situacao, "executando"), eq(chatAcoes.tomadoEm, atual.tomadoEm!)))
          .returning({ id: chatAcoes.id });
        if (marcado) {
          const alvoPreso = nomesDoAlvo((atual.alvo ?? {}) as Record<string, unknown>);
          await registrarAuditoria(tx, {
            usuarioId: usuario.id,
            tabela: "chat_acoes",
            registroId: atual.id,
            acao: "criar",
            depois: {
              tipo: atual.tipo,
              viagem: alvoPreso.viagem ?? null,
              alvo: alvoPreso,
              resultado: resPreso,
            },
          });
        }
        return { ok: false, erro: MSG_DESCONHECIDO_DRIVE };
      }
      return { ok: false, erro: "Esta ação está em execução." };
    });

    if (!tomada.ok) return tomada;

    const acao = tomada.acao;
    const alvoNomes = nomesDoAlvo((acao.alvo ?? {}) as Record<string, unknown>);
    let situacaoFinal: "feita" | "falhou" = "feita";
    let resultado: ResultadoChatAcao = { link: null };
    let anexoConsumidoId: string | undefined;
    let erroTexto: string | null = null;

    // Chamada externa SEMPRE fora de `db.transaction`.
    try {
      // Tipo antigo do Trello (removido em 04/12/2026): `executarAcao` recusa com `ErroAlcance` e a ação fecha `falhou`.
      const r = await executarAcao(acao, buscarDoChat());
      resultado = { link: r.link };
      anexoConsumidoId = r.anexoConsumidoId;
    } catch (e) {
      situacaoFinal = "falhou";
      if (e instanceof ErroIntegracao) {
        resultado = { classe: e.classe, status: e.status };
        erroTexto = ERRO_DO_SERVICO.drive[e.classe];
      } else if (e instanceof ErroAlcance) {
        resultado = { classe: "alcance", status: null };
        erroTexto = e.message;
      } else {
        resultado = { classe: "servidor", status: null };
        erroTexto = ERRO_DO_SERVICO.drive.servidor;
        console.error("Falha ao executar ação do chat", { tipo: acao.tipo, code: (e as { code?: string } | null)?.code });
      }
    }

    const fechou = await db.transaction(async (tx) => {
      const [fechada] = await tx
        .update(chatAcoes)
        .set({ situacao: situacaoFinal, resultado })
        .where(
          and(
            eq(chatAcoes.id, acao.id),
            eq(chatAcoes.situacao, "executando"),
            eq(chatAcoes.tomadoEm, acao.tomadoEm!),
          ),
        )
        .returning({ id: chatAcoes.id });
      if (!fechada) return false;
      await registrarAuditoria(tx, {
        usuarioId: usuario.id,
        tabela: "chat_acoes",
        registroId: acao.id,
        acao: "criar",
        depois: {
          tipo: acao.tipo,
          viagem: alvoNomes.viagem ?? null,
          alvo: alvoNomes,
          resultado,
        },
      });
      return true;
    });

    // Se o fencing perdeu (ex.: outra confirmação já encerrou como `desconhecido` após 2 min), nunca devolve `ok: true`
    // sem resultado gravado e auditoria.
    if (!fechou) {
      return { ok: false, erro: MSG_DESCONHECIDO_DRIVE };
    }

    if (situacaoFinal === "feita") {
      return {
        ok: true,
        texto: ehTipoAcaoChat(acao.tipo) ? resumoDaAcao(acao.tipo, alvoNomes) : "Ação concluída.",
        link: "link" in resultado ? resultado.link : null,
        ...(anexoConsumidoId ? { anexoConsumidoId } : {}),
      };
    }
    return { ok: false, erro: erroTexto ?? ERRO_DO_SERVICO.drive.servidor };
  });
}

/** Cancela uma ação proposta (só quem pediu; nenhuma chamada externa). */
export async function cancelarAcaoChat(id: string): Promise<{ ok: true } | Falha> {
  return comPerfil([...PERFIS_ACAO_CHAT], async (usuario) => {
    if (typeof id !== "string" || !ehUuid(id)) return NAO_ENCONTRADA;
    const agora = new Date();
    return db.transaction(async (tx): Promise<{ ok: true } | Falha> => {
      const [cancelada] = await tx
        .update(chatAcoes)
        .set({ situacao: "cancelada", decididoEm: agora })
        .where(
          and(
            eq(chatAcoes.id, id),
            eq(chatAcoes.usuarioId, usuario.id),
            eq(chatAcoes.situacao, "pendente"),
            gt(chatAcoes.expiraEm, agora),
          ),
        )
        .returning({ id: chatAcoes.id });
      if (cancelada) return { ok: true };

      const [atual] = await tx
        .select()
        .from(chatAcoes)
        .where(and(eq(chatAcoes.id, id), eq(chatAcoes.usuarioId, usuario.id)))
        .for("update");
      if (!atual) return NAO_ENCONTRADA;
      if (atual.situacao === "pendente") {
        await tx.update(chatAcoes).set({ situacao: "expirada" }).where(eq(chatAcoes.id, atual.id));
        return EXPIRADA;
      }
      if (atual.situacao === "expirada") return EXPIRADA;
      if (atual.situacao === "cancelada") return { ok: false, erro: "Esta ação foi cancelada." };
      if (atual.situacao === "feita") return { ok: false, erro: "Esta ação já foi executada." };
      if (atual.situacao === "executando") return { ok: false, erro: "Esta ação está em execução." };
      return { ok: false, erro: "Esta ação falhou. Peça de novo." };
    });
  });
}

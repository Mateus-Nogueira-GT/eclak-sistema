import { z } from "zod";
import { tamanhoLegivel } from "./anexos";

// Domínio puro das ações do agente do chat (Drive): tipos, limites, validação das entradas e montagem dos rótulos de
// confirmação e resumo. Sem I/O. As ações do Trello foram removidas em 04/12/2026 (decisão do cliente); linhas antigas
// de `chat_acoes` com tipo `trello_*` não são tipos conhecidos (`ehTipoAcaoChat`) e não são executadas.

export const TIPOS_ACAO_CHAT = ["drive_enviar_arquivo", "drive_criar_pasta", "drive_renomear", "drive_mover"] as const;
export type TipoAcaoChat = (typeof TIPOS_ACAO_CHAT)[number];

/** Tipo de ação que o sistema ainda executa; um tipo antigo do Trello (ou qualquer outro texto) não é. */
export function ehTipoAcaoChat(nome: unknown): nome is TipoAcaoChat {
  return typeof nome === "string" && (TIPOS_ACAO_CHAT as readonly string[]).includes(nome);
}

/** Recusa de uma proposta cujo tipo não existe mais (ex.: ação do Trello gravada antes da remoção). */
export const MSG_ACAO_INDISPONIVEL = "Esta ação não está mais disponível. Peça de novo.";

export const SITUACOES_ACAO_CHAT = [
  "pendente",
  "executando",
  "feita",
  "falhou",
  "cancelada",
  "expirada",
] as const;
export type SituacaoAcaoChat = (typeof SITUACOES_ACAO_CHAT)[number];

export const VALIDADE_PROPOSTA_MIN = 15;
export const VALIDADE_ANEXO_MIN = 60;
export const EXECUTANDO_PRESO_MIN = 2;
export const MAX_PROPOSTAS_POR_PERGUNTA = 3;
export const MAX_ANEXOS_ESPERANDO = 3;
export const TAMANHO_MAXIMO_ANEXO_CHAT = 5 * 1024 * 1024;
export const MSG_TAMANHO_ANEXO_CHAT = "O arquivo passa de 5 MB";

export type Proposta = {
  id: string;
  titulo: string;
  linhas: [string, string][];
  expiraEm: string;
};

/** Nome válido de arquivo ou pasta no Drive: aparado, sem `/` nem `\`, sem caractere de controle, não vazio. */
export function nomeNoDrive(s: string): string | null {
  const t = s.trim();
  if (!t || t === "." || t === "..") return null;
  if (/[/\\\u0000-\u001f\u007f]/.test(t)) return null;
  return t;
}

const idCurto = z.string().trim().min(1).max(200);
const nomeDriveObrigatorio = (max: number) =>
  z
    .string()
    .transform((s) => nomeNoDrive(s))
    .refine((s): s is string => s !== null && s.length <= max, `nome inválido (1 a ${max} caracteres)`);

export const ENTRADAS_ACAO: Record<TipoAcaoChat, z.ZodType> = {
  drive_enviar_arquivo: z
    .object({
      viagem: idCurto,
      anexo: idCurto,
      destino: idCurto,
      nome: z
        .string()
        .max(200)
        .optional()
        .default("")
        .refine((s) => s.trim() === "" || nomeNoDrive(s) !== null, "nome inválido"),
    })
    .strict(),
  drive_criar_pasta: z.object({ viagem: idCurto, dentroDe: idCurto, nome: nomeDriveObrigatorio(120) }).strict(),
  drive_renomear: z.object({ arquivo: idCurto, nome: nomeDriveObrigatorio(200) }).strict(),
  drive_mover: z.object({ arquivo: idCurto, destino: idCurto }).strict(),
};

const TITULOS: Record<TipoAcaoChat, string> = {
  drive_enviar_arquivo: "Enviar arquivo ao Drive",
  drive_criar_pasta: "Criar pasta no Drive",
  drive_renomear: "Renomear no Drive",
  drive_mover: "Mover no Drive",
};

export function tituloDaAcao(tipo: TipoAcaoChat): string {
  return TITULOS[tipo];
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function linhasDaAcao(
  tipo: TipoAcaoChat,
  alvo: Record<string, string>,
  dados: Record<string, unknown>,
): [string, string][] {
  switch (tipo) {
    case "drive_enviar_arquivo":
      return [
        ["Viagem", alvo.viagem ?? ""],
        ["Pasta", alvo.pasta ?? ""],
        ["Arquivo", str(dados.nome) || alvo.arquivo || ""],
        ["Tamanho", alvo.tamanho || (typeof dados.tamanho === "number" ? tamanhoLegivel(dados.tamanho) : "")],
      ];
    case "drive_criar_pasta":
      return [
        ["Viagem", alvo.viagem ?? ""],
        ["Dentro de", alvo.dentroDe ?? ""],
        ["Nova pasta", str(dados.nome)],
      ];
    case "drive_renomear":
      return [
        ["Viagem", alvo.viagem ?? ""],
        ["Arquivo", alvo.arquivo ?? ""],
        ["Novo nome", str(dados.nome)],
      ];
    case "drive_mover":
      return [
        ["Viagem", alvo.viagem ?? ""],
        ["Arquivo", alvo.arquivo ?? ""],
        ["De", alvo.de ?? ""],
        ["Para", alvo.para ?? ""],
      ];
  }
}

export function resumoDaAcao(tipo: TipoAcaoChat, alvo: Record<string, string>): string {
  switch (tipo) {
    case "drive_enviar_arquivo":
      return `Arquivo enviado para ${alvo.pasta ?? ""} (${alvo.viagem ?? ""})`.trim();
    case "drive_criar_pasta":
      return `Pasta criada em ${alvo.dentroDe ?? ""} (${alvo.viagem ?? ""})`.trim();
    case "drive_renomear":
      return `Item renomeado no Drive (${alvo.viagem ?? ""})`.trim();
    case "drive_mover":
      return `Item movido para ${alvo.para ?? ""} (${alvo.viagem ?? ""})`.trim();
  }
}

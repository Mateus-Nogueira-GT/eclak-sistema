import { z } from "zod";
import { tamanhoLegivel } from "./anexos";
import { SETORES } from "./avisos";
import { dataReal } from "./clientes-entrada";
import { MODALIDADES, TIPOS_SERVICO } from "./fornecedores";
import { CATEGORIAS_TAREFA } from "./tarefas";
import { TIPOS_ITEM_ENTRADA } from "./viagens-entrada";

// Domínio puro das ações do agente do chat (Drive + Sistema): tipos, limites, validação das entradas e montagem
// dos rótulos de confirmação e resumo. Sem I/O. As ações do Trello foram removidas em 04/12/2026; linhas antigas
// de `chat_acoes` com tipo `trello_*` não são tipos conhecidos (`ehTipoAcaoChat`) e não são executadas.

export const TIPOS_ACAO_DRIVE = [
  "drive_enviar_arquivo",
  "drive_criar_pasta",
  "drive_renomear",
  "drive_mover",
] as const;
export type TipoAcaoDrive = (typeof TIPOS_ACAO_DRIVE)[number];

export const TIPOS_ACAO_SISTEMA = [
  "sistema_criar_tarefa",
  "sistema_concluir_tarefa",
  "sistema_atribuir_tarefa",
  "sistema_gerar_daily",
  "sistema_marcar_daily",
  "sistema_criar_comunicado",
  "sistema_resolver_comunicado",
  "sistema_criar_viagem",
  "sistema_adicionar_servico",
  "sistema_registrar_negociacao",
  "sistema_criar_fornecedor",
] as const;
export type TipoAcaoSistema = (typeof TIPOS_ACAO_SISTEMA)[number];

export const TIPOS_ACAO_CHAT = [...TIPOS_ACAO_DRIVE, ...TIPOS_ACAO_SISTEMA] as const;
export type TipoAcaoChat = (typeof TIPOS_ACAO_CHAT)[number];

/** Ações ativas que não exigem `viagem_id` na proposta (espelham o CHECK `chat_acoes_viagem_coerente`). */
export const TIPOS_ACAO_SEM_VIAGEM = [
  "sistema_criar_comunicado",
  "sistema_resolver_comunicado",
  "sistema_criar_viagem",
  "sistema_criar_fornecedor",
] as const satisfies readonly TipoAcaoSistema[];

/** Tipo de ação que o sistema executa; um tipo antigo do Trello (ou qualquer outro texto) não é. */
export function ehTipoAcaoChat(nome: unknown): nome is TipoAcaoChat {
  return typeof nome === "string" && (TIPOS_ACAO_CHAT as readonly string[]).includes(nome);
}

export function ehAcaoDrive(nome: unknown): nome is TipoAcaoDrive {
  return typeof nome === "string" && (TIPOS_ACAO_DRIVE as readonly string[]).includes(nome);
}

export function ehAcaoSistema(nome: unknown): nome is TipoAcaoSistema {
  return typeof nome === "string" && (TIPOS_ACAO_SISTEMA as readonly string[]).includes(nome);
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
  tipo: TipoAcaoChat;
  titulo: string;
  linhas: [string, string][];
  expiraEm: string;
};

/** Não se sabe se a ação do Drive terminou (também quando a execução fica presa no servidor). */
export const MSG_DESCONHECIDO_DRIVE = "Não sei se esta ação foi concluída. Confira no Drive antes de pedir de novo.";

/** A conexão caiu durante a confirmação: a ação pode ter sido gravada, então nunca manda só "tentar de novo". */
export function erroSemConexaoDaAcao(tipo: TipoAcaoChat): string {
  return ehAcaoDrive(tipo)
    ? MSG_DESCONHECIDO_DRIVE
    : "Não deu para saber se a ação foi concluída. Confira na tela antes de pedir de novo.";
}

/**
 * Primeiro problema de uma entrada recusada, em português, para o modelo corrigir a própria chamada. Só usa o campo e
 * a regra: nunca repete o valor recebido nem o nome de um campo desconhecido.
 */
export function problemaDaEntrada(p: z.core.$ZodIssue): string {
  if (p.code === "unrecognized_keys") return "há um campo que esta ação não aceita";
  const campo = p.path.length > 0 ? `${p.path.join(".")}: ` : "";
  if (p.code === "custom") return `${campo}${p.message}`;
  if (p.code === "invalid_value") return `${campo}use um destes valores: ${p.values.join(", ")}`;
  if (p.code === "invalid_type") return `${campo}campo ausente ou de tipo errado`;
  if (p.code === "too_small" || p.code === "too_big") {
    const palavra = p.code === "too_small" ? "mínimo" : "máximo";
    const limite = p.code === "too_small" ? p.minimum : p.maximum;
    if (p.origin === "string") return `${campo}${palavra} de ${limite} caracteres`;
    if (p.origin === "array") return `${campo}${palavra} de ${limite} itens`;
    return `${campo}o ${palavra} é ${limite}`;
  }
  return `${campo}valor inválido`;
}

/** Nome válido de arquivo ou pasta no Drive: aparado, sem `/` nem `\`, sem caractere de controle, não vazio. */
export function nomeNoDrive(s: string): string | null {
  const t = s.trim();
  if (!t || t === "." || t === "..") return null;
  if (/[/\\\u0000-\u001f\u007f]/.test(t)) return null;
  return t;
}

const PREFIXOS_INTERNOS_SEGUROS = ["/viagens", "/fornecedores", "/avisos", "/tarefas", "/dailies", "/clientes"] as const;

/** Valida um link interno devolvido por ação do sistema (somente caminhos relativos whitelisted, sem `//`, `..` ou controle). */
export function linkInternoSeguro(link: unknown): string | null {
  if (typeof link !== "string") return null;
  if (!link.startsWith("/") || link.startsWith("//")) return null;
  if (/[\u0000-\u001f\u007f\\\s]/.test(link)) return null;
  if (link.includes("..")) return null;
  const caminho = link.split("?")[0].split("#")[0];
  const permitido = PREFIXOS_INTERNOS_SEGUROS.some((p) => caminho === p || caminho.startsWith(`${p}/`));
  return permitido ? link : null;
}

const idCurto = z.string().trim().min(1).max(200);
const textoCurto = (min: number, max: number) => z.string().trim().min(min).max(max);
const textoOpcional = (max: number) => z.string().trim().max(max);
const nomeDriveObrigatorio = (max: number) =>
  z
    .string()
    .transform((s) => nomeNoDrive(s))
    .refine((s): s is string => s !== null && s.length <= max, `nome inválido (1 a ${max} caracteres)`);

const dataIsoObrigatoria = z
  .string()
  .trim()
  .refine(dataReal, "Data inválida (use AAAA-MM-DD)");

const dataIsoOpcional = z
  .string()
  .trim()
  .refine((s) => s === "" || dataReal(s), "Data inválida (use AAAA-MM-DD)");

const diasAntesOpcional = z.number().int().min(0).max(365).nullable();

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

  sistema_criar_tarefa: z
    .object({
      viagem: idCurto,
      categoria: z.enum(CATEGORIAS_TAREFA),
      item: textoCurto(1, 200),
      fazer: textoOpcional(1000),
      prazoData: dataIsoOpcional,
      prazoDiasAntes: diasAntesOpcional,
      dia: dataIsoOpcional,
      responsavel: textoOpcional(200),
      observacao: textoOpcional(1000),
    })
    .strict()
    .refine((d) => !(d.prazoData !== "" && d.prazoDiasAntes !== null), "Informe prazoData ou prazoDiasAntes, não ambos"),

  sistema_concluir_tarefa: z
    .object({
      viagem: idCurto,
      ordem: z.number().int().min(1).max(10000),
    })
    .strict(),

  sistema_atribuir_tarefa: z
    .object({
      viagem: idCurto,
      ordem: z.number().int().min(1).max(10000),
      alterarResponsavel: z.boolean(),
      responsavel: textoOpcional(200),
      alterarPrazo: z.boolean(),
      prazoData: dataIsoOpcional,
      prazoDiasAntes: diasAntesOpcional,
    })
    .strict()
    .refine((d) => d.alterarResponsavel || d.alterarPrazo, "Informe ao menos uma alteração (responsável ou prazo)")
    .refine(
      (d) => !d.alterarPrazo || !(d.prazoData !== "" && d.prazoDiasAntes !== null),
      "Informe prazoData ou prazoDiasAntes, não ambos",
    ),

  sistema_gerar_daily: z
    .object({
      viagem: idCurto,
      data: dataIsoObrigatoria,
    })
    .strict(),

  sistema_marcar_daily: z
    .object({
      viagem: idCurto,
      data: dataIsoObrigatoria,
      estado: z.enum(["revisado", "enviado"]),
    })
    .strict(),

  sistema_criar_comunicado: z
    .object({
      setor: z.enum(SETORES),
      texto: textoCurto(5, 500),
      passo: textoOpcional(200),
    })
    .strict(),

  sistema_resolver_comunicado: z
    .object({
      setor: z.enum(SETORES),
      trecho: textoCurto(3, 120),
    })
    .strict(),

  sistema_criar_viagem: z
    .object({
      cliente: idCurto,
      destino: textoCurto(1, 200),
      inicio: dataIsoObrigatoria,
      fim: dataIsoObrigatoria,
      passageiros: z.array(textoCurto(1, 200)).min(1).max(61),
      internacional: z.boolean(),
      observacoes: textoOpcional(4000),
    })
    .strict()
    .refine((d) => d.fim >= d.inicio, "A volta não pode ser antes da ida"),

  sistema_adicionar_servico: z
    .object({
      viagem: idCurto,
      tipo: z.enum(TIPOS_ITEM_ENTRADA),
      servico: textoCurto(1, 200),
      cidade: textoOpcional(120),
      checkin: dataIsoOpcional,
      checkout: dataIsoOpcional,
      diarias: z.number().int().min(1).max(365).nullable(),
    })
    .strict()
    .refine((d) => !d.checkin || !d.checkout || d.checkout >= d.checkin, "Check-out não pode ser antes do check-in"),

  sistema_registrar_negociacao: z
    .object({
      viagem: idCurto,
      motivo: textoCurto(10, 1000),
    })
    .strict(),

  sistema_criar_fornecedor: z
    .object({
      nome: textoCurto(1, 200),
      tipos: z.array(z.enum(TIPOS_SERVICO)).min(1).max(TIPOS_SERVICO.length),
      cidade: textoOpcional(120),
      modalidade: z.enum(MODALIDADES),
      comissaoPct: textoOpcional(30),
      tarifaFixa: textoOpcional(40),
      contatoNome: textoOpcional(200),
      contatoEmail: textoOpcional(254),
      observacoes: textoOpcional(2000),
    })
    .strict(),
};

const TITULOS: Record<TipoAcaoChat, string> = {
  drive_enviar_arquivo: "Enviar arquivo ao Drive",
  drive_criar_pasta: "Criar pasta no Drive",
  drive_renomear: "Renomear no Drive",
  drive_mover: "Mover no Drive",
  sistema_criar_tarefa: "Criar tarefa",
  sistema_concluir_tarefa: "Concluir tarefa",
  sistema_atribuir_tarefa: "Atualizar tarefa",
  sistema_gerar_daily: "Gerar daily",
  sistema_marcar_daily: "Atualizar daily",
  sistema_criar_comunicado: "Criar comunicado",
  sistema_resolver_comunicado: "Resolver comunicado",
  sistema_criar_viagem: "Criar viagem",
  sistema_adicionar_servico: "Adicionar serviço",
  sistema_registrar_negociacao: "Registrar negociação",
  sistema_criar_fornecedor: "Cadastrar fornecedor",
};

export function tituloDaAcao(tipo: TipoAcaoChat): string {
  return TITULOS[tipo];
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

function compactar(linhas: [string, string][]): [string, string][] {
  return linhas.filter(([, v]) => v.trim() !== "");
}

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
    case "sistema_criar_tarefa":
      return compactar([
        ["Viagem", alvo.viagem ?? ""],
        ["Categoria", alvo.categoria ?? ""],
        ["Item", str(dados.item)],
        ["O que fazer", str(dados.fazer)],
        ["Prazo", alvo.prazo ?? ""],
        ["Dia", alvo.dia ?? ""],
        ["Responsável", alvo.responsavel ?? ""],
        ["Observação", str(dados.observacao)],
      ]);
    case "sistema_concluir_tarefa":
      return compactar([
        ["Viagem", alvo.viagem ?? ""],
        ["Tarefa", alvo.tarefa ?? ""],
        ["Responsável", alvo.responsavel ?? ""],
        ["Prazo", alvo.prazo ?? ""],
      ]);
    case "sistema_atribuir_tarefa":
      return compactar([
        ["Viagem", alvo.viagem ?? ""],
        ["Tarefa", alvo.tarefa ?? ""],
        ["Novo responsável", alvo.novoResponsavel ?? ""],
        ["Novo prazo", alvo.novoPrazo ?? ""],
      ]);
    case "sistema_gerar_daily":
      return compactar([
        ["Viagem", alvo.viagem ?? ""],
        ["Data", alvo.data ?? ""],
        ["Cidade", alvo.cidade ?? ""],
        ["Situação atual", alvo.situacaoAtual ?? ""],
        ["Atenção", alvo.aviso ?? ""],
      ]);
    case "sistema_marcar_daily":
      return compactar([
        ["Viagem", alvo.viagem ?? ""],
        ["Data", alvo.data ?? ""],
        ["De", alvo.de ?? ""],
        ["Para", alvo.para ?? ""],
        ["Atenção", alvo.aviso ?? ""],
      ]);
    case "sistema_criar_comunicado":
      return compactar([
        ["Setor", alvo.setor ?? str(dados.setor)],
        ["Comunicado", str(dados.texto)],
        ["Próximo passo", str(dados.passo)],
      ]);
    case "sistema_resolver_comunicado":
      return compactar([
        ["Setor", alvo.setor ?? ""],
        ["Comunicado", str(dados.texto) || alvo.comunicado || ""],
        ["Criado por", alvo.criadoPor ?? ""],
      ]);
    case "sistema_criar_viagem":
      return compactar([
        ["Cliente", alvo.cliente ?? ""],
        ["Destino", str(dados.destino)],
        ["Período", alvo.periodo ?? ""],
        ["Passageiros", alvo.passageiros ?? ""],
        ["Internacional", alvo.internacional ?? ""],
        ["Observações", str(dados.observacoes)],
      ]);
    case "sistema_adicionar_servico":
      return compactar([
        ["Viagem", alvo.viagem ?? ""],
        ["Tipo", str(dados.tipo)],
        ["Serviço", str(dados.servico)],
        ["Cidade", str(dados.cidade)],
        ["Datas", alvo.datas ?? ""],
      ]);
    case "sistema_registrar_negociacao":
      return compactar([
        ["Viagem", alvo.viagem ?? ""],
        ["Situação atual", alvo.situacaoAtual ?? ""],
        ["Ação", alvo.acao ?? ""],
        ["Motivo do cliente", str(dados.motivo)],
      ]);
    case "sistema_criar_fornecedor":
      return compactar([
        ["Fornecedor", str(dados.nome)],
        ["Tipos", alvo.tipos ?? ""],
        ["Cidade", str(dados.cidade)],
        ["Modalidade", alvo.modalidade ?? ""],
        ["Comissão / tarifa", alvo.condicoes ?? ""],
        ["Contato", alvo.contato ?? ""],
        ["Observações", str(dados.observacoes)],
      ]);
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
    case "sistema_criar_tarefa":
      return `Tarefa criada na viagem ${alvo.viagem ?? ""}`.trim();
    case "sistema_concluir_tarefa":
      return `Tarefa concluída (${alvo.viagem ?? ""})`.trim();
    case "sistema_atribuir_tarefa":
      return `Tarefa atualizada (${alvo.viagem ?? ""})`.trim();
    case "sistema_gerar_daily":
      return `Daily gerado para ${alvo.data ?? ""} (${alvo.viagem ?? ""})`.trim();
    case "sistema_marcar_daily":
      return `Daily de ${alvo.data ?? ""} marcado como ${alvo.para ?? ""} (${alvo.viagem ?? ""})`.trim();
    case "sistema_criar_comunicado":
      return `Comunicado publicado para ${alvo.setor ?? ""}`.trim();
    case "sistema_resolver_comunicado":
      return `Comunicado resolvido (${alvo.setor ?? ""})`.trim();
    case "sistema_criar_viagem":
      return alvo.viagem ? `Viagem ${alvo.viagem} criada` : "Viagem criada";
    case "sistema_adicionar_servico":
      return `Serviço adicionado na viagem ${alvo.viagem ?? ""}`.trim();
    case "sistema_registrar_negociacao":
      return `Negociação registrada na viagem ${alvo.viagem ?? ""}`.trim();
    case "sistema_criar_fornecedor":
      return `Fornecedor ${alvo.fornecedor ?? ""} cadastrado`.trim();
  }
}

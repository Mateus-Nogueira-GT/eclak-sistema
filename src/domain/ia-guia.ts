import { normalizarBusca } from "./busca";
import { PERFIS_FINANCEIRO, PERFIS_GERAIS, podeAcessar, type Perfil } from "./perfis";

// Catálogo puro do guia de uso do sistema para o chat de IA (spec 2026-12-15 §4).
// Sem I/O. Cada entrada declara explicitamente os perfis que podem vê-la, alinhados a `ROTAS_POR_PERFIL`.

export const TOPICOS_GUIA = [
  "visao_geral",
  "viagens_orcamentos",
  "propostas_vendas",
  "negociacao_v2",
  "clientes_fornecedores",
  "tarefas",
  "roteiros_dailies",
  "avisos",
  "financeiro",
  "aprovacoes",
  "drive_chat",
  "todos",
] as const;
export type TopicoGuia = (typeof TOPICOS_GUIA)[number];

export type EntradaGuia = {
  topico: Exclude<TopicoGuia, "todos">;
  titulo: string;
  caminho: string;
  perfis: readonly Perfil[];
  resumo: string;
  passos: readonly string[];
  regras: readonly string[];
  noChat: string;
};

const TODOS_GERAIS = [...PERFIS_GERAIS] as const;
const FINANCEIRO = [...PERFIS_FINANCEIRO] as const;
const GESTAO = ["diretor", "fin_estrategico"] as const satisfies readonly Perfil[];
const SO_DIRETOR = ["diretor"] as const satisfies readonly Perfil[];

const MAX_ENTRADAS_GUIA = 8;

export const ENTRADAS_GUIA: readonly EntradaGuia[] = [
  {
    topico: "visao_geral",
    titulo: "Visão geral e relatórios gerenciais",
    caminho: "/visao-geral",
    perfis: GESTAO,
    resumo:
      "Painel executivo de vendido, margem planejada vs margem real, recebido/pago, projeção de caixa em 8 semanas, reserva de caixa, viagens com perda de margem e avisos 'Para decidir hoje'.",
    passos: [
      "Acesse Gestão > Visão geral (/visao-geral) e selecione o período (mês, trimestre, ano ou tudo).",
      "Para DRE, contas a pagar/receber, bancos, margens por viagem, consultores e conciliação, abra Financeiro > Relatórios (/financeiro/relatorios).",
    ],
    regras: [
      "Acesso exclusivo para Diretor e Financeiro estratégico.",
      "Vendido e margens consideram a data do aceite da venda; recebido e pago consideram as baixas no período.",
    ],
    noChat: "Você pode pedir o resumo executivo e a DRE pelo chat (somente leitura).",
  },
  {
    topico: "viagens_orcamentos",
    titulo: "Criar viagem, montar serviços e cotar",
    caminho: "/viagens",
    perfis: TODOS_GERAIS,
    resumo:
      "Fluxo inicial do comercial: abrir uma viagem (para cliente já cadastrado ou criando cliente novo em pré-cadastro), lançar os serviços, incluir cotações dos fornecedores e enviar para aprovação.",
    passos: [
      "Em Comercial > Viagens (/viagens), clique em Nova viagem (/viagens/novo).",
      "Escolha um cliente já cadastrado (ou use o atalho Cliente novo informando nome e telefone em pré-cadastro), informe destino, datas de ida e volta, se é internacional e os passageiros.",
      "Dentro da viagem (/viagens/<id>), adicione os serviços (Hotelaria, Transfer, Trem, Carro, Passeio, Ingresso, Seguro, Aéreo ou Outro) e lance as cotações em moeda/valor.",
      "Escolha a cotação preferida de cada serviço e envie o orçamento para aprovação do Diretor.",
    ],
    regras: [
      "A taxa de roteiro é calculada automaticamente pelo sistema conforme as regras vigentes e não é editada manualmente.",
      "Só é possível editar itens e cotações quando a viagem está em edição ou devolvida.",
      "Custo, preço do pacote e margem (camada estratégica) aparecem apenas para Diretor e Financeiro.",
    ],
    noChat:
      "Pelo chat você pode consultar viagens, criar nova viagem para cliente já cadastrado e adicionar serviços em viagens em edição/devolvidas (com confirmação). Cotações e cliente novo (por conter telefone/documentos) são feitos nas telas.",
  },
  {
    topico: "propostas_vendas",
    titulo: "Propostas ao cliente e registro de venda",
    caminho: "/propostas",
    perfis: TODOS_GERAIS,
    resumo:
      "Acompanhamento das viagens aprovadas aguardando retorno do cliente, envio da proposta impressa/PDF, pedido de nova forma de pagamento e fechamento da venda.",
    passos: [
      "Acesse Comercial > Propostas (/propostas) para ver os orçamentos aprovados e vendidos.",
      "Abra a proposta da viagem (/viagens/<id>/proposta) para visualizar ou imprimir a apresentação ao cliente.",
      "Quando o cliente aceitar, registre o aceite escolhendo a forma de pagamento e o parcelamento; todos os cinco perfis gerais podem registrar o aceite.",
      "Depois do aceite, o Financeiro confere os vencimentos e os dados de fatura para concluir a conferência da venda.",
    ],
    regras: [
      "Consultor e Operacional registram o aceite e retornos do cliente, mas não veem parcelas, contas, comissões nem margem da viagem vendida.",
      "Ao fechar a venda, nascem automaticamente as 5 tarefas iniciais da venda (grupo WhatsApp, dados de fatura, comparativo, reservas e pasta no Drive).",
    ],
    noChat:
      "Pelo chat você pode listar propostas e registrar o retorno/negociação do cliente (com confirmação). Fechar venda e conferir vencimentos ficam nas telas.",
  },
  {
    topico: "negociacao_v2",
    titulo: "Negociação com o cliente e alteração pós-venda (V2)",
    caminho: "/viagens",
    perfis: TODOS_GERAIS,
    resumo:
      "Quando o cliente pede ajustes depois da aprovação ou depois de a viagem já estar vendida, o sistema registra o motivo e controla versões (V1, V2...) sem perder o histórico.",
    passos: [
      "Em uma viagem aprovada, registrar negociação devolve o orçamento para edição com a nota do cliente (mantendo a versão aprovada anterior intacta).",
      "Em uma viagem já vendida, registrar negociação abre uma nova rodada de edição (negociação pós-venda) sem cancelar a venda.",
      "Após editar os serviços e obter nova aprovação (quando aplicável), a V2 é aplicada na venda; parcelas em aberto são ajustadas e o Financeiro confere em Financeiro > Negociações (/financeiro/negociacoes).",
    ],
    regras: [
      "Parcelas já recebidas e contas já pagas não são alteradas automaticamente; itens retirados ficam registrados como retirados na versão.",
      "Consultor e Operacional podem abrir a negociação com o motivo do cliente; a conferência financeira da negociação é feita pelo Financeiro.",
    ],
    noChat:
      "Pelo chat você pode propor 'registrar negociação' informando o código da viagem e o motivo do cliente (com confirmação).",
  },
  {
    topico: "clientes_fornecedores",
    titulo: "Cadastro de clientes, passageiros e passaportes",
    caminho: "/clientes",
    perfis: TODOS_GERAIS,
    resumo:
      "Cadastro dos grupos/famílias de clientes, titular e acompanhantes, preferências de viagem, documentos (CPF, passaporte e validade) e alertas automáticos de embarque e aniversário.",
    passos: [
      "Para cadastrar um novo cliente, abra Comercial > Clientes (/clientes) e clique em Novo cliente (/clientes/novo), ou crie diretamente em Nova viagem (/viagens/novo).",
      "Para completar um pré-cadastro ou cadastrar CPF, data de nascimento e passaporte/validade dos passageiros, abra a ficha do cliente (/clientes/<id>) e clique em Editar (/clientes/<id>/editar).",
      "Use os filtros de aviso em /clientes para localizar clientes em pré-cadastro, com passaporte ausente/vencendo antes da volta ou aniversariantes.",
    ],
    regras: [
      "Telefone é obrigatório no cadastro de cliente e CPF não pode repetir em outro cliente ativo.",
      "Viagens internacionais exibem alerta quando falta passaporte ou quando a validade vence antes da data de volta.",
      "Por privacidade, dados pessoais (telefone, CPF, passaporte e nascimento) nunca são enviados à IA.",
    ],
    noChat:
      "Pelo chat você pode buscar clientes e consultar ficha/preferências/alertas (sem CPF, passaporte ou telefone). Criar ou editar cliente com dados pessoais deve ser feito em /clientes/novo ou /clientes/<id>/editar.",
  },
  {
    topico: "clientes_fornecedores",
    titulo: "Cadastro e consulta de fornecedores",
    caminho: "/fornecedores",
    perfis: TODOS_GERAIS,
    resumo:
      "Base de hotéis, operadoras, receptivos, transfers, seguradoras e demais fornecedores com tipos de serviço, modalidade (Net ou Comissionado), comissão/tarifa e contato.",
    passos: [
      "Acesse Operação > Fornecedores (/fornecedores) para buscar por nome, cidade ou tipo de serviço.",
      "Para cadastrar pela tela (incluindo telefone de contato), clique em Novo fornecedor (/fornecedores/novo).",
    ],
    regras: [
      "Todos os cinco perfis gerais podem consultar e cadastrar fornecedores; apenas o Diretor pode excluir fornecedores.",
    ],
    noChat:
      "Pelo chat você pode buscar fornecedores e propor o cadastro de um novo fornecedor (sem telefone, com confirmação na tela).",
  },
  {
    topico: "tarefas",
    titulo: "Tarefas operacionais da viagem e da equipe",
    caminho: "/tarefas",
    perfis: TODOS_GERAIS,
    resumo:
      "Lista de tarefas abertas, vencidas e concluídas por viagem vendida (geradas automaticamente pela venda e pela aprovação do roteiro, ou criadas manualmente).",
    passos: [
      "Acesse Operação > Tarefas (/tarefas) para filtrar por Minhas, Sem responsável ou Todas, ou abra /viagens/<id>/tarefas dentro de uma viagem vendida.",
      "Tarefas podem ser atribuídas a um usuário ativo da equipe ou ao Customer Care, com prazo por data fixa ou dias antes do embarque.",
      "Conclua a tarefa ao finalizar o item; se precisar reabrir ou editar detalhes completos, use a tela de tarefas.",
    ],
    regras: [
      "Tarefas existem apenas para viagens já vendidas.",
      "As tarefas automáticas da venda nascem no fechamento; as do roteiro nascem na aprovação do roteiro.",
    ],
    noChat:
      "Pelo chat você pode consultar suas tarefas ou as da equipe e propor criar tarefa, concluir tarefa ou atribuir responsável/prazo (sempre com confirmação).",
  },
  {
    topico: "roteiros_dailies",
    titulo: "Roteiros e Dailies (mensagens diárias ao cliente)",
    caminho: "/dailies",
    perfis: TODOS_GERAIS,
    resumo:
      "Montagem do roteiro dia a dia da viagem (/roteiros e /viagens/<id>/roteiro) e geração/envio das mensagens de WhatsApp diárias (dailies) na véspera de cada dia da viagem.",
    passos: [
      "Acesse Operação > Roteiros (/roteiros) ou /viagens/<id>/roteiro para montar o roteiro, definir idioma/fuso e aprovar.",
      "Acesse Operação > Dailies (/dailies) ou /viagens/<id>/dailies para acompanhar os dailies dos próximos dias.",
      "O fluxo do daily segue: Pendente -> Gerado (texto montado pelo sistema) -> Pronto para enviar (Revisado) -> Enviado.",
      "Na tela do roteiro ou do daily, o botão Reescrever com IA ajuda a ajustar o texto no tom ECLAK antes de salvar.",
    ],
    regras: [
      "Os dailies exigem viagem vendida com roteiro criado para aquela data.",
      "Um daily já marcado como Enviado não pode ser regerado nem editado (para corrigir, desfaça o envio na tela).",
    ],
    noChat:
      "Pelo chat você pode consultar roteiros e dailies e propor gerar daily ou marcar como revisado/enviado (com confirmação). Editar texto completo do roteiro ou do daily é feito na tela.",
  },
  {
    topico: "avisos",
    titulo: "Central de avisos e comunicados por setor",
    caminho: "/avisos",
    perfis: TODOS_GERAIS,
    resumo:
      "Central que reúne alertas automáticos do sistema (por setor) e comunicados manuais entre a equipe, com sino de contagem no topo.",
    passos: [
      "Clique no sino no canto superior direito ou acesse /avisos.",
      "Cada perfil vê os setores correspondentes (Comercial e Operacional recebem Comercial, Operacional e Geral; Financeiro recebe Financeiro e Geral; Diretor vê todos os setores).",
      "Comunicados abertos ficam visíveis até alguém do setor de destino (ou quem criou) marcá-los como resolvidos.",
    ],
    regras: [
      "Avisos automáticos dispensáveis podem ser dispensados na tela mediante justificativa (10 a 500 caracteres) e valem por até 30 dias enquanto o detalhe não mudar.",
    ],
    noChat:
      "Pelo chat você pode listar seus avisos/comunicados e propor criar comunicado ou resolver um comunicado aberto (com confirmação).",
  },
  {
    topico: "financeiro",
    titulo: "Lançamentos, fluxo de caixa e conciliação OFX",
    caminho: "/financeiro/lancamentos",
    perfis: FINANCEIRO,
    resumo:
      "Controle de contas a pagar e a receber (parcelas de viagem, pagamentos a fornecedores, comissões e lançamentos manuais), saldos bancários, projeção de fluxo de caixa e conciliação de extrato OFX.",
    passos: [
      "Em Financeiro > Lançamentos (/financeiro/lancamentos), filtre por lado (receber/pagar), situação, período ou viagem e faça baixas ou novos lançamentos manuais.",
      "Em Financeiro > Fluxo de caixa (/financeiro/caixa), acompanhe o saldo atual por conta, as próximas 8 semanas/meses e a meta de reserva de caixa.",
      "Em Financeiro > Conciliação (/financeiro/conciliacao), importe o arquivo OFX do banco e confirme os pareamentos sugeridos.",
    ],
    regras: [
      "Lançamentos financeiros nunca são apagados: podem ser cancelados ou ter a baixa desfeita na tela.",
      "Lançamentos vinculados a estoque ou reembolso podem ser baixados na lista, mas são alterados apenas no módulo de origem (Estoque ou Reembolsos).",
    ],
    noChat:
      "Pelo chat o Financeiro é somente leitura: você pode consultar lançamentos, totais, fluxo de caixa, saldos e pendências de conciliação. Baixas, edições e importação OFX ficam nas telas.",
  },
  {
    topico: "financeiro",
    titulo: "Faturas imutáveis, faturas complementares e notas fiscais",
    caminho: "/financeiro/faturas",
    perfis: FINANCEIRO,
    resumo:
      "Emissão e controle de faturas de venda (incluindo faturas complementares após negociação V2) e registro de notas fiscais.",
    passos: [
      "Acesse Financeiro > Faturas (/financeiro/faturas) para ver vendas pendentes de faturar e faturas emitidas.",
      "Para corrigir nome ou CPF/CNPJ de uma fatura já emitida: NÃO use 'Cancelar fatura' (isso devolve os itens para Vendas para faturar). Abra o detalhe da fatura e clique em 'Corrigir nome ou documento', que substitui a fatura gerando novo número e preservando exatamente os mesmos itens, parcelas e valores.",
      "Use 'Cancelar fatura' (com motivo de 5 a 500 caracteres) somente quando quiser cancelar a emissão e devolver o que ela cobria para Vendas para faturar (o número cancelado nunca volta).",
      "Quando uma negociação V2 adiciona itens/parcelas novos a uma venda já faturada, emita uma fatura complementar cobrindo apenas os itens/parcelas novos.",
      "Acompanhe notas fiscais em Financeiro > Notas fiscais (/financeiro/notas-fiscais).",
    ],
    regras: [
      "Toda fatura emitida é imutável: nunca é editada no mesmo número; correções de nome ou documento usam o botão 'Corrigir nome ou documento', que já emite a fatura substituta.",
      "Acesso restrito a Diretor e perfis Financeiros.",
    ],
    noChat:
      "Pelo chat você pode consultar vendas a faturar, faturas emitidas e notas fiscais (sem CPF/CNPJ). Emitir ou cancelar faturas e notas é feito nas telas.",
  },
  {
    topico: "financeiro",
    titulo: "Reembolsos, estoque, caixa de experiência e cartões corporativos",
    caminho: "/financeiro/reembolsos",
    perfis: FINANCEIRO,
    resumo:
      "Gestão de casos de reembolso (fornecedor e cliente), controle de estoque de brindes/papelaria com custo médio ponderado, caixas de experiência por viagem e faturas de cartões corporativos.",
    passos: [
      "Reembolsos: acesse Financeiro > Reembolsos (/financeiro/reembolsos) para acompanhar casos abertos e concluídos.",
      "Estoque: acesse Financeiro > Estoque (/financeiro/estoque) para entradas, saídas, ajustes e alertas de estoque mínimo.",
      "Cartões corporativos: acesse Financeiro > Cartões corporativos (/financeiro/cartoes) para faturas e compras estrangeiras.",
      "Negociações pós-venda aguardando conferência ficam em Financeiro > Negociações (/financeiro/negociacoes).",
    ],
    regras: [
      "Movimentos de estoque nunca são apagados; toda movimentação grava o custo médio anterior.",
      "Todas as escritas financeiras ficam exclusivamente nas telas do sistema.",
    ],
    noChat:
      "Pelo chat você pode consultar reembolsos, estoque, caixas próximas, cartões corporativos e negociações a conferir (somente leitura).",
  },
  {
    topico: "aprovacoes",
    titulo: "Fila de aprovações de precificação",
    caminho: "/aprovacoes",
    perfis: SO_DIRETOR,
    resumo:
      "Análise de orçamentos e revisões (V2) enviados pela equipe para aprovação de preço e margem líquida antes da proposta ao cliente.",
    passos: [
      "Acesse Gestão > Aprovações (/aprovacoes) para ver os pedidos aguardando decisão e o histórico recente.",
      "Abra cada pedido para revisar custos, cotações escolhidas, margem líquida vs margem mínima e decidir entre Aprovar ou Devolver com observação.",
    ],
    regras: [
      "Apenas o perfil Diretor pode visualizar a fila de aprovações e aprovar ou devolver precificações.",
    ],
    noChat:
      "Pelo chat o Diretor pode consultar a fila de pedidos aguardando aprovação e decisões recentes (somente leitura). A decisão de aprovar ou devolver é feita em /aprovacoes.",
  },
  {
    topico: "drive_chat",
    titulo: "Como usar o Chat com IA",
    caminho: "/viagens",
    perfis: TODOS_GERAIS,
    resumo:
      "O chat responde com dados reais do seu nível de acesso, tira dúvidas sobre como usar o sistema e propõe ações de Operação e Comercial que só executam quando você confirma.",
    passos: [
      "Abra o botão flutuante 'Chat com IA' no canto inferior direito de qualquer tela.",
      "Pergunte sobre viagens, clientes, fornecedores, tarefas, roteiros, dailies, avisos (e financeiro/gestão se o seu perfil tiver acesso), ou pergunte 'como faço...' para receber o passo a passo.",
      "Ao pedir uma ação (ex.: criar tarefa, concluir tarefa, gerar daily, criar comunicado, criar viagem para cliente existente, adicionar serviço, registrar negociação ou criar fornecedor), confira o cartão de proposta e clique em 'Confirmar e executar' ou 'Cancelar'.",
    ],
    regras: [
      "Nada é gravado no sistema sem você clicar em 'Confirmar e executar'.",
      "Cada proposta vale por 15 minutos (máximo de 3 ações por pergunta). A conversa não é salva no banco e some ao recarregar a página.",
      "Dados pessoais (CPF, passaporte, RG, telefone e nascimento) são mascarados automaticamente e nunca chegam à IA; por isso, cadastro de cliente novo é feito nas telas /clientes/novo ou /viagens/novo.",
      "Ações financeiras, aprovações de precificação e exclusões sempre são feitas diretamente nas telas.",
      "O envio de anexos e ações no Google Drive só ficam disponíveis quando a integração do Google Drive está ativada.",
    ],
    noChat: "Você já está no chat: basta perguntar ou pedir a ação desejada.",
  },
];

const ENTRADA_CHAT_COM_DRIVE: EntradaGuia = {
  topico: "drive_chat",
  titulo: "Como usar o Chat com IA e o Google Drive",
  caminho: "/viagens",
  perfis: TODOS_GERAIS,
  resumo:
    "O chat responde com dados reais do seu nível de acesso, tira dúvidas sobre como usar o sistema e propõe ações de Operação, Comercial e Google Drive que só executam quando você confirma.",
  passos: [
    "Abra o botão flutuante 'Chat com IA' no canto inferior direito de qualquer tela.",
    "Pergunte sobre viagens, clientes, fornecedores, tarefas, roteiros, dailies, avisos (e financeiro/gestão se o seu perfil tiver acesso), ou pergunte 'como faço...' para receber o passo a passo.",
    "Ao pedir uma ação (ex.: criar tarefa, concluir tarefa, gerar daily, criar comunicado, criar viagem para cliente existente, adicionar serviço, registrar negociação, criar fornecedor ou organizar arquivos no Drive), confira o cartão de proposta e clique em 'Confirmar e executar' ou 'Cancelar'.",
    "Para enviar um PDF, PNG ou JPEG (até 5 MB) ao Drive de uma viagem, clique no ícone de clipe no chat e informe a viagem e a pasta (Público, Uso interno ou subpasta).",
  ],
  regras: [
    "Nada é gravado no sistema ou no Drive sem você clicar em 'Confirmar e executar'.",
    "Cada proposta vale por 15 minutos (máximo de 3 ações por pergunta). A conversa não é salva no banco e some ao recarregar a página.",
    "Dados pessoais (CPF, passaporte, RG, telefone e nascimento) são mascarados automaticamente e nunca chegam à IA; por isso, cadastro de cliente novo é feito nas telas /clientes/novo ou /viagens/novo.",
    "Ações financeiras, aprovações de precificação e exclusões sempre são feitas diretamente nas telas.",
  ],
  noChat: "Você já está no chat: basta perguntar ou pedir a ação desejada.",
};

const MSG_SEM_ACESSO = "O seu perfil não tem acesso a esse módulo no sistema.";

function textoEntrada(e: EntradaGuia): string {
  return [e.titulo, e.caminho, e.resumo, ...e.passos, ...e.regras, e.noChat].join(" ");
}

/**
 * Consulta o guia de uso filtrado estritamente pelo perfil logado (R-A5) e pelo estado do Drive.
 * Nunca retorna entradas de módulos inacessíveis ao perfil.
 */
export function consultarGuia(
  perfil: Perfil,
  filtro: { topico: TopicoGuia; busca?: string },
  opcoes?: { driveAtivo?: boolean },
): { entradas: Omit<EntradaGuia, "perfis">[]; aviso?: string } {
  const catalogo = opcoes?.driveAtivo
    ? ENTRADAS_GUIA.map((e) => (e.topico === "drive_chat" ? ENTRADA_CHAT_COM_DRIVE : e))
    : ENTRADAS_GUIA;

  const permitidas = catalogo.filter(
    (e) => e.perfis.includes(perfil) && (!e.caminho.startsWith("/") || podeAcessar(perfil, e.caminho)),
  );

  const porTopico =
    filtro.topico === "todos" ? permitidas : permitidas.filter((e) => e.topico === filtro.topico);

  if (filtro.topico !== "todos" && porTopico.length === 0) {
    const existeNoCatalogo = ENTRADAS_GUIA.some((e) => e.topico === filtro.topico);
    return {
      entradas: [],
      aviso: existeNoCatalogo ? MSG_SEM_ACESSO : "Tópico não encontrado no guia.",
    };
  }

  const termo = normalizarBusca(filtro.busca ?? "");
  const palavras = termo ? termo.split(/\s+/).filter((p) => p.length > 0) : [];
  const filtradas =
    palavras.length === 0
      ? porTopico
      : porTopico.filter((e) => {
          const alvo = normalizarBusca(textoEntrada(e));
          return palavras.every((p) => alvo.includes(p));
        });

  const entradas = filtradas.slice(0, MAX_ENTRADAS_GUIA).map((e) => ({
    topico: e.topico,
    titulo: e.titulo,
    caminho: e.caminho,
    resumo: e.resumo,
    passos: e.passos,
    regras: e.regras,
    noChat: e.noChat,
  }));

  if (entradas.length === 0) {
    return {
      entradas: [],
      aviso:
        palavras.length > 0
          ? "Nenhuma orientação encontrada para esse termo dentro dos módulos do seu perfil."
          : MSG_SEM_ACESSO,
    };
  }

  return { entradas };
}

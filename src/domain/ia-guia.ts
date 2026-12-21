import { normalizarBusca } from "./busca";
import { LIMITES_PESQUISA, PERFIS_CONECTOR } from "./conector";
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
  "reservas_operadora",
  "pesquisas_hoteis",
  "caixa_experiencia",
  "administracao",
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
  /** Sinônimos que a equipe usa: contam na busca, não saem na resposta. */
  palavrasChave?: readonly string[];
};

const TODOS_GERAIS = [...PERFIS_GERAIS] as const;
const FINANCEIRO = [...PERFIS_FINANCEIRO] as const;
const GESTAO = ["diretor", "fin_estrategico"] as const satisfies readonly Perfil[];
const SO_DIRETOR = ["diretor"] as const satisfies readonly Perfil[];

/** Com busca, quantas entradas completas voltam (sem busca, um tópico volta inteiro). */
const MAX_ENTRADAS_BUSCA = 6;

const CONECTAM_CLAUDE = [...PERFIS_CONECTOR] as const;

export const ENTRADAS_GUIA: readonly EntradaGuia[] = [
  {
    topico: "visao_geral",
    titulo: "Visão geral e relatórios gerenciais",
    caminho: "/visao-geral",
    perfis: GESTAO,
    resumo:
      "Painel executivo de vendido, margem planejada vs margem real, recebido/pago, projeção de caixa em 8 semanas, reserva de caixa, viagens com perda de margem e avisos 'Para decidir hoje'.",
    passos: [
      "Acesse Gestão > Visão geral (/visao-geral) e selecione o período: Últimos 30 dias, Últimos 90 dias, Este mês, Mês anterior ou Este ano.",
      "Para DRE, contas a pagar/receber, bancos, margens por viagem, consultores e conciliação, abra Financeiro > Relatórios (/financeiro/relatorios).",
    ],
    regras: [
      "Acesso exclusivo para Diretor e Financeiro estratégico.",
      "Vendido e margens consideram a data do aceite da venda; recebido e pago consideram as baixas no período.",
    ],
    noChat: "Você pode pedir o resumo executivo e a DRE pelo chat (somente leitura).",
    palavrasChave: ["indicadores", "painel", "dashboard"],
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
      "Dentro da viagem (/viagens/<id>), adicione os serviços (Hotelaria, Transfer, Trem, Carro, Passeio, Ingresso, Seguro, Aéreo ou Outro) na aba Itens. Para lançar um valor, clique em Nova cotação na linha do item (o botão Lançar cotação, no topo, leva até a aba) e informe valor, moeda e fornecedor.",
      "Na aba Comparação de fornecedores, compare as cotações lado a lado. No botão Versões, veja as versões enviadas e use Comparar com a anterior.",
      "Escolha a cotação preferida de cada serviço e envie o orçamento para aprovação do Diretor.",
    ],
    regras: [
      "A taxa de roteiro é calculada automaticamente pelo sistema conforme as regras vigentes e não é editada manualmente.",
      "Itens e cotações podem ser editados com a viagem em edição, devolvida ou aprovada (alterar uma aprovada a leva de volta para edição) e, na vendida, só com uma negociação aberta.",
      "Com a viagem aguardando aprovação dá para comparar as cotações, mas não adicionar nem editar até o Diretor aprovar ou devolver.",
      "Na viagem conciliada, o Financeiro precisa desfazer a conciliação antes de alguém abrir uma negociação para alterar cotações.",
      "Custo, preço do pacote e margem (camada estratégica) aparecem apenas para Diretor e Financeiro.",
    ],
    noChat:
      "Pelo chat você pode consultar viagens, criar nova viagem para cliente já cadastrado e adicionar serviços em viagens em edição/devolvidas (com confirmação). Cotações e cliente novo (por conter telefone/documentos) são feitos nas telas.",
    palavrasChave: ["orçamento", "cotação", "preço", "taxa de roteiro"],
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
      "Depois do aceite, o Financeiro abre a viagem e, no bloco Venda a conferir, confere os vencimentos das parcelas e os dados da fatura e clica em Conferir e liberar para a fatura.",
      "Na viagem vendida, com o Google Drive ligado e as pastas ainda não criadas, o Diretor vê o botão Criar pastas no Drive.",
    ],
    regras: [
      "Consultor e Operacional registram o aceite e retornos do cliente, mas não veem parcelas, contas, comissões nem margem da viagem vendida.",
      "Ao fechar a venda, nascem automaticamente as 5 tarefas iniciais da venda (grupo WhatsApp, dados de fatura, comparativo, reservas e pasta no Drive).",
    ],
    noChat:
      "Pelo chat você pode listar propostas e registrar o retorno/negociação do cliente (com confirmação). Fechar venda e conferir vencimentos ficam nas telas.",
    palavrasChave: ["aceite", "vencimento"],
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
      "Após editar os serviços e obter nova aprovação (quando aplicável), a V2 é aplicada na venda; parcelas em aberto são ajustadas e o Financeiro confere em Financeiro > Mais > Negociações (/financeiro/negociacoes).",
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
      "As consultas do chat não devolvem CPF, passaporte, nascimento nem telefone. No texto que você escreve, esses dados são mascarados só quando o sistema os reconhece: evite escrever dado pessoal no chat.",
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
      "Para levar a lista em papel ou PDF, abra as tarefas da viagem e clique em Imprimir.",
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
      "Acesse Operação > Roteiros (/roteiros) ou /viagens/<id>/roteiro para montar o roteiro, definir idioma/fuso e aprovar. O roteiro tem versão para imprimir ou salvar em PDF.",
      "Acesse Operação > Dailies (/dailies) ou /viagens/<id>/dailies para acompanhar os dailies dos próximos dias.",
      "O daily passa por: Gera em dd/mm (ainda não é hora: o texto é esperado 2 dias antes), A gerar, Gerado, a revisar, Pronto para enviar e Enviado. Um dia que já passou sem texto aparece como Não gerado.",
      "Com o agendador ligado, o sistema gera sozinho às 07:00 de Cuiabá os textos de hoje e dos próximos 2 dias, só de roteiros aprovados e de dias ainda sem texto. O envio ao cliente é sempre feito por uma pessoa.",
      "Na tela do roteiro ou do daily, o botão Reescrever com IA ajuda a ajustar o texto no tom ECLAK antes de salvar.",
    ],
    regras: [
      "Os dailies exigem viagem vendida com roteiro criado para aquela data.",
      "Um daily já marcado como Enviado não pode ser regerado nem editado (para corrigir, desfaça o envio na tela).",
      "Gerar de novo substitui o texto atual, mesmo editado à mão, e o daily volta a Gerado, a revisar.",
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
      "Cada perfil vê os setores correspondentes (Comercial e Operacional recebem Comercial, Operacional e Geral; Financeiro operacional recebe Financeiro e Geral; Financeiro estratégico recebe Gestão, Financeiro e Geral; Diretor vê todos os setores).",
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
      "Em Financeiro > Fluxo de caixa (/financeiro/caixa), acompanhe o saldo atual por conta, a projeção das próximas 8 semanas e 12 meses (o padrão; o Diretor muda o número de meses em Parâmetros) e a meta de reserva de caixa.",
      "Em Financeiro > Conciliação (/financeiro/conciliacao), importe o arquivo OFX do banco e confirme os pareamentos sugeridos.",
    ],
    regras: [
      "Lançamentos financeiros nunca são apagados: podem ser cancelados ou ter a baixa desfeita na tela.",
      "Lançamentos vinculados a estoque ou reembolso podem ser baixados na lista, mas são alterados apenas no módulo de origem (Estoque ou Reembolsos).",
    ],
    noChat:
      "Pelo chat o Financeiro é somente leitura: você pode consultar lançamentos, totais, fluxo de caixa, saldos e pendências de conciliação. Baixas, edições e importação OFX ficam nas telas.",
    palavrasChave: ["dar baixa", "contas a pagar", "contas a receber", "extrato"],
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
      "Reembolsos: acesse Financeiro > Mais > Reembolsos (/financeiro/reembolsos) para acompanhar casos abertos e concluídos.",
      "Estoque: acesse Financeiro > Mais > Estoque (/financeiro/estoque) para entradas, saídas, ajustes e alertas de estoque mínimo.",
      "Cartões corporativos: acesse Financeiro > Mais > Cartões corporativos (/financeiro/cartoes) para faturas e compras estrangeiras.",
      "Negociações pós-venda aguardando conferência ficam em Financeiro > Mais > Negociações (/financeiro/negociacoes).",
    ],
    regras: [
      "Movimentos de estoque nunca são apagados; toda movimentação grava o custo médio anterior.",
      "Todas as escritas financeiras ficam exclusivamente nas telas do sistema.",
    ],
    noChat:
      "Pelo chat você pode consultar reembolsos, estoque, caixas próximas, cartões corporativos e negociações a conferir (somente leitura).",
  },
  {
    topico: "financeiro",
    titulo: "Relatórios e DRE",
    caminho: "/financeiro/relatorios",
    perfis: FINANCEIRO,
    resumo:
      "Relatórios por período: DRE, Contas a pagar, Contas a receber, Volume por banco, Margem por viagem, Vendas por consultor e Conciliação extrato x sistema.",
    passos: [
      "Acesse Financeiro > Relatórios (/financeiro/relatorios) e escolha o relatório na lista ao lado.",
      "Escolha os meses em De e Até e clique em Aplicar. Na conciliação, dá para filtrar por conta.",
      "Clique em Planilha para baixar em CSV ou em PDF para abrir a versão de impressão.",
    ],
    regras: ["O período é por mês e vai até 24 meses.", "As linhas com link abrem os lançamentos ou a viagem que formam o valor."],
    noChat: "Pelo chat, só Diretor e Financeiro estratégico consultam a DRE (somente leitura). Os outros relatórios ficam na tela.",
    palavrasChave: ["dre", "relatório", "resultado", "csv"],
  },
  {
    topico: "financeiro",
    titulo: "Contas bancárias e categorias financeiras",
    caminho: "/financeiro/contas-bancarias",
    perfis: FINANCEIRO,
    resumo: "Cadastro das contas bancárias (com saldo inicial e saldo atual) e das categorias usadas nos lançamentos.",
    passos: [
      "Contas: em Financeiro > Mais > Contas bancárias (/financeiro/contas-bancarias), informe nome, banco, saldo inicial e a data do saldo e clique em Adicionar conta. Na lista, use Editar ou Desativar.",
      "Categorias: em Financeiro > Mais > Categorias (/financeiro/categorias), escolha contas a pagar ou a receber, informe o nome e o grupo e clique em Adicionar. Para renomear, edite o nome na própria lista.",
    ],
    regras: [
      "Conta desativada deixa de aparecer nas novas baixas; o histórico fica.",
      "Categoria com lançamentos não é apagada: fica desativada e some dos novos lançamentos. As usadas pelas viagens e pelo cartão corporativo não podem ser desativadas.",
    ],
    noChat: "Pelo chat você pode consultar o saldo das contas (somente leitura). Cadastrar ou alterar contas e categorias é feito nas telas.",
    palavrasChave: ["banco", "conta bancária", "categoria"],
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
    topico: "reservas_operadora",
    titulo: "Reservas na operadora (New Age / Infotera)",
    caminho: "/viagens",
    perfis: TODOS_GERAIS,
    resumo:
      "Liga à viagem uma reserva já feita no portal da New Age e mostra o status, os passageiros, os serviços e os arquivos dela. O sistema só lê: nada muda na operadora.",
    passos: [
      "Faça a reserva no portal da New Age, como sempre.",
      "Abra a viagem e vá até a seção Reservas na operadora.",
      "Clique em Vincular reserva da New Age e escolha uma das recentes sem vínculo (últimos 60 dias, até 20) ou digite o Número da reserva.",
      "Na conferência, escolha o item da viagem de cada serviço ou deixe Sem item, e clique em Vincular.",
      "Para desfazer, use Desvincular na própria reserva. Nada muda na New Age.",
    ],
    regras: [
      "Todos os cinco perfis gerais veem a seção. Só Diretor, Operacional e o consultor dono da viagem vinculam, associam a itens e desvinculam; o Financeiro só vê.",
      "O voucher aparece para todos os perfis gerais, salvo quando o sistema não consegue confirmar que o arquivo é só um voucher: aí fica restrito como os outros. Confirmação, contrato e recibo, e o valor Reservado, só para Diretor e Financeiro.",
      "Cotado e Diferença só aparecem para Diretor e Financeiro, e só quando a comparação de valores está ligada.",
      "Vincular nunca altera cotação, preço, venda nem financeiro.",
      "Com o agendador ligado, as reservas vinculadas são consultadas de novo a cada 10 minutos, até 7 dias depois do fim da viagem. Reserva cancelada, expirada ou negada gera um aviso no setor Operacional.",
      "Com a integração desligada, a seção não aparece nas viagens sem reserva vinculada; nas que têm, fica só para consulta.",
    ],
    noChat: "O chat não vê nem vincula reservas da operadora. Isso é feito na tela da viagem, na seção Reservas na operadora.",
    palavrasChave: ["infotera", "new age", "voucher", "reserva", "operadora", "localizador"],
  },
  {
    topico: "pesquisas_hoteis",
    titulo: "Pesquisas de hotéis com o Claude",
    caminho: "/viagens",
    perfis: TODOS_GERAIS,
    resumo:
      "A pesquisa roda no Claude de cada pessoa, com o conector da ECLAK, e fica salva na viagem, com uma ficha por hotel. O sistema não tem botão de pesquisar.",
    passos: [
      "No Claude, com o conector da ECLAK ligado, anexe a cotação da operadora e peça a pesquisa dos hotéis da viagem pelo código (por exemplo, ECL-0147-01).",
      "O Claude lê a viagem, pesquisa os hotéis e salva o resultado nela.",
      "Abra a viagem no sistema e leia a seção Pesquisas de hotéis, da mais nova para a mais antiga.",
      "Se quiser aproveitar algo, lance os itens e as cotações à mão: a pesquisa não preenche nada.",
    ],
    regras: [
      "Os cinco perfis gerais leem as pesquisas na viagem. Diretor, Operacional e Consultor conectam o Claude (o consultor, só para as próprias viagens); os perfis financeiros não conectam.",
      "A pesquisa só é salva com a viagem em edição ou devolvida.",
      `Limites: até ${LIMITES_PESQUISA.fichas} hotéis por pesquisa, até ${LIMITES_PESQUISA.links} links por hotel e até ${LIMITES_PESQUISA.porViagemPorDia} pesquisas por viagem por dia (as apagadas contam).`,
      "Hotel com preço da web precisa de pelo menos um link, e avaliação precisa dizer de onde veio.",
      "O preço da web é referência, nunca tarifa garantida.",
      "Só quem salvou a pesquisa e o Diretor podem apagá-la.",
      "O Claude recebe a viagem sem os campos de nome, documento, contato e nascimento, e sem preço de venda e margem; recebe as idades das crianças e os valores das cotações. Nos textos livres, nomes do cadastro viram [NOME]; nome de quem não está no cadastro pode passar.",
      "Com o conector desligado, a seção some das viagens sem pesquisa; as já salvas continuam visíveis.",
    ],
    noChat: "Este chat não pesquisa hotéis nem lê as pesquisas salvas. Peça a pesquisa no seu Claude e leia o resultado na tela da viagem.",
    palavrasChave: ["claude", "conector", "mcp", "hotel", "pesquisa"],
  },
  {
    topico: "pesquisas_hoteis",
    titulo: "Conectar o Claude ao sistema (conector da ECLAK)",
    caminho: "No Claude de cada pessoa, em Conectores",
    perfis: CONECTAM_CLAUDE,
    resumo: "Como cada pessoa liga o próprio Claude ao sistema para as pesquisas de hotéis.",
    passos: [
      "Peça ao Diretor o endereço do conector. Ele aparece em Administração > Integrações, no cartão Conector do Claude, e termina em /api/mcp.",
      "No Claude, em Conectores, adicione um conector personalizado com esse endereço (os nomes dos menus podem variar).",
      "Clique em conectar e entre com o e-mail e a senha do sistema.",
      "Autorize o acesso. Depois é só pedir a pesquisa na conversa.",
    ],
    regras: [
      "Diretor, Operacional e Consultor podem conectar. O consultor só alcança as próprias viagens.",
      "O Diretor vê as conexões ativas no cartão e pode revogar qualquer uma.",
    ],
    noChat: "O chat não faz a conexão: ela é feita no Claude de cada pessoa.",
    palavrasChave: ["conector", "mcp", "conectar"],
  },
  {
    topico: "caixa_experiencia",
    titulo: "Caixa de experiência da viagem",
    caminho: "/viagens",
    perfis: TODOS_GERAIS,
    resumo: "Bloco da viagem vendida para montar a caixa de brindes do cliente com itens do estoque.",
    passos: [
      "Abra a viagem vendida, vá até o bloco Caixa de experiência e clique em Montar caixa.",
      "Escolha as quantidades de cada produto. A tela mostra quanto há no estoque.",
      "Clique em Salvar rascunho para continuar depois ou em Confirmar caixa para dar baixa no estoque.",
      "Para mudar uma caixa confirmada, clique em Cancelar caixa, informe o motivo e monte outra: os itens voltam ao estoque.",
    ],
    regras: [
      "Os cinco perfis gerais montam, confirmam e cancelam a caixa. Consultor e Operacional veem itens e quantidades, sem valores.",
      "Na viagem conciliada, a caixa fica só para leitura. A viagem não pode ser conciliada com a caixa em rascunho.",
    ],
    noChat: "O chat não monta, confirma nem cancela a caixa: isso é feito na tela da viagem.",
    palavrasChave: ["caixa de experiência", "brinde", "presente"],
  },
  {
    topico: "administracao",
    titulo: "Senha e acesso ao sistema",
    caminho: "Tela de entrada do sistema",
    perfis: TODOS_GERAIS,
    resumo: "O que fazer quando alguém esquece a senha ou precisa de um acesso. Quem cuida dos acessos é o Diretor.",
    passos: [
      "Peça ao Diretor um link de nova senha. O sistema não envia e-mail: o Diretor copia o link e manda para você.",
      "Abra o link, crie a senha (mínimo de 8 caracteres) e entre.",
    ],
    regras: ["O link vale uma vez só e por tempo limitado. Se vencer, peça outro.", "Esqueci minha senha, na tela de entrada, só orienta a pedir o link ao Diretor."],
    noChat: "O chat não troca senha nem altera acesso.",
    palavrasChave: ["senha", "login", "esqueci"],
  },
  {
    topico: "administracao",
    titulo: "Usuários e acessos",
    caminho: "/admin/usuarios",
    perfis: SO_DIRETOR,
    resumo: "Criar usuários, mudar o nível de acesso, desativar e gerar links de convite ou de nova senha.",
    passos: [
      "Em Administração > Usuários e acessos (/admin/usuarios), clique em Novo usuário, preencha nome, e-mail e nível de acesso e clique em Criar e gerar convite.",
      "Copie o link e envie à pessoa (por exemplo, pelo WhatsApp). O sistema não envia e-mail.",
      "Se o convite vencer, use Gerar novo link de convite. Para quem já entrou e esqueceu a senha, use Gerar link de nova senha.",
      "Para mudar o nível de acesso ou desativar alguém, clique em Editar na linha da pessoa.",
    ],
    regras: ["O link é uma credencial: vale uma vez só e por tempo limitado. Envie só para a própria pessoa."],
    noChat: "O chat não cria usuário nem gera link: use a tela.",
    palavrasChave: ["convite", "convidar", "usuário"],
  },
  {
    topico: "administracao",
    titulo: "Parâmetros do sistema",
    caminho: "/admin/parametros",
    perfis: SO_DIRETOR,
    resumo: "Regras de precificação, taxas de pagamento, câmbio, textos da operação (como o encerramento do daily) e a numeração das faturas.",
    passos: ["Em Administração > Parâmetros (/admin/parametros), altere os campos e clique em Salvar alterações."],
    regras: ["Cada alteração cria uma versão nova das regras, e a tela mostra o histórico.", "O número da próxima fatura só pode ser ajustado enquanto não houver nenhuma fatura."],
    noChat: "O chat não altera parâmetros: use a tela.",
    palavrasChave: ["parâmetro", "câmbio", "taxa", "margem mínima"],
  },
  {
    topico: "administracao",
    titulo: "Integrações do sistema",
    caminho: "/admin/integracoes",
    perfis: SO_DIRETOR,
    resumo: "Mostra quais integrações estão ligadas (Google Drive, IA, agendador, New Age, Conector do Claude) e a fila de envios.",
    passos: [
      "Em Administração > Integrações (/admin/integracoes), veja em cada cartão se está ligada ou o que falta preencher no ambiente.",
      "Use Testar conexão nos cartões que têm o botão.",
      "Na fila de envios, use Reenviar no que falhou.",
      "No cartão Conector do Claude, copie o endereço para passar à equipe e use Revogar para cortar uma conexão.",
    ],
    regras: ["Ligar ou desligar uma integração é feito nas variáveis do servidor, não nesta tela.", "O teste do Drive só lê: passar não prova que o envio funciona."],
    noChat: "O chat não testa, liga nem revoga integrações: use a tela.",
    palavrasChave: ["integração", "conexão", "testar", "revogar", "reenviar"],
  },
  {
    topico: "drive_chat",
    titulo: "Como usar o Chat com IA",
    caminho: "/viagens",
    perfis: TODOS_GERAIS,
    resumo:
      "O chat responde com dados reais do seu nível de acesso, tira dúvidas sobre como usar o sistema e propõe ações de Operação e Comercial que só executam quando você confirma.",
    passos: [
      "Clique no botão redondo com o ícone de balões de conversa, no canto inferior direito da tela. No computador, o nome 'Chat com IA' aparece ao passar o mouse; no celular fica só o ícone.",
      "Pergunte sobre viagens, clientes, fornecedores, tarefas, roteiros, dailies, avisos (e financeiro/gestão se o seu perfil tiver acesso), ou pergunte 'como faço...' para receber o passo a passo.",
      "Ao pedir uma ação (ex.: criar tarefa, concluir tarefa, gerar daily, criar comunicado, criar viagem para cliente existente, adicionar serviço, registrar negociação ou criar fornecedor), confira o cartão de proposta e clique em 'Confirmar e executar' ou 'Cancelar'.",
    ],
    regras: [
      "Nada é gravado no sistema sem você clicar em 'Confirmar e executar'.",
      "Cada proposta vale por 15 minutos (máximo de 3 ações por pergunta). A conversa não é salva no banco e some ao recarregar a página.",
      "Dados pessoais são mascarados quando o sistema os reconhece (CPF, CNPJ, passaporte, RG, telefone, e as datas de nascimento e documentos do cadastro), mas a máscara pode falhar: evite escrever dado pessoal no chat. Cadastro de cliente novo é feito nas telas /clientes/novo ou /viagens/novo.",
      "Ações financeiras, aprovações de precificação e exclusões sempre são feitas diretamente nas telas.",
      "O chat não vê nem vincula reservas da operadora e não faz pesquisas de hotéis; ele explica como cada uma funciona e onde é feita.",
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
    "Clique no botão redondo com o ícone de balões de conversa, no canto inferior direito da tela. No computador, o nome 'Chat com IA' aparece ao passar o mouse; no celular fica só o ícone.",
    "Pergunte sobre viagens, clientes, fornecedores, tarefas, roteiros, dailies, avisos (e financeiro/gestão se o seu perfil tiver acesso), ou pergunte 'como faço...' para receber o passo a passo.",
    "Ao pedir uma ação (ex.: criar tarefa, concluir tarefa, gerar daily, criar comunicado, criar viagem para cliente existente, adicionar serviço, registrar negociação, criar fornecedor ou organizar arquivos no Drive), confira o cartão de proposta e clique em 'Confirmar e executar' ou 'Cancelar'.",
    "Para enviar um PDF, PNG ou JPEG (até 5 MB) ao Drive de uma viagem, clique no ícone de clipe no chat e informe a viagem e a pasta (Público, Uso interno ou subpasta).",
  ],
  regras: [
    "Nada é gravado no sistema ou no Drive sem você clicar em 'Confirmar e executar'.",
    "Cada proposta vale por 15 minutos (máximo de 3 ações por pergunta). A conversa não é salva no banco e some ao recarregar a página.",
    "Dados pessoais são mascarados quando o sistema os reconhece (CPF, CNPJ, passaporte, RG, telefone, e as datas de nascimento e documentos do cadastro), mas a máscara pode falhar: evite escrever dado pessoal no chat. Cadastro de cliente novo é feito nas telas /clientes/novo ou /viagens/novo.",
    "Ações financeiras, aprovações de precificação e exclusões sempre são feitas diretamente nas telas.",
      "O chat não vê nem vincula reservas da operadora e não faz pesquisas de hotéis; ele explica como cada uma funciona e onde é feita.",
  ],
  noChat: "Você já está no chat: basta perguntar ou pedir a ação desejada.",
};

const MSG_SEM_ACESSO = "O seu perfil não tem acesso a esse módulo no sistema.";
const MSG_PARTE_SEM_ACESSO = "Parte da pergunta é de um módulo a que o seu perfil não tem acesso.";
const MSG_NADA = "Nada no guia sobre isso. Tente uma palavra só (por exemplo 'fatura') ou um tópico.";
const MSG_INDICE = "Este é só o índice do que o seu perfil acessa. Para o passo a passo, consulte de novo com um tópico ou com uma palavra na busca.";

/** Palavras de ligação e de pergunta, sem acento: não contam na busca. */
const LIGACAO = new Set(
  ("como o a os as de da do das dos com para por em no na nos nas um uma que eu faco fazer posso onde qual quais e ou se " +
    "meu minha ao fica funciona quero preciso ver vejo veja").split(" "),
);

function singular(p: string): string {
  if (p.length < 4) return p;
  if (/(oes|aes)$/.test(p)) return `${p.slice(0, -3)}ao`;
  if (p.length > 4 && /[aeou]is$/.test(p)) return `${p.slice(0, -2)}l`;
  if (p.endsWith("ns")) return `${p.slice(0, -2)}m`;
  if (p.endsWith("ies")) return `${p.slice(0, -3)}y`;
  return p.endsWith("s") ? p.slice(0, -1) : p;
}

/**
 * Raiz simples, para verbo e substantivo da mesma família casarem (faturar/fatura, conciliar/conciliação,
 * pagar/pagamento). Aplicada igual à busca e às entradas; nunca deixa menos de 3 letras.
 */
function raiz(palavra: string): string {
  const p = singular(palavra);
  for (const fim of ["amento", "imento", "acao", "icao", "ado", "ada", "ido", "ida", "ar", "er", "ir", "a", "e", "o"]) {
    if (p.endsWith(fim) && p.length - fim.length >= 3) return p.slice(0, -fim.length);
  }
  return p;
}

function raizes(texto: string): Set<string> {
  const palavras = normalizarBusca(texto).split(/[^a-z0-9]+/).filter((p) => p !== "" && !LIGACAO.has(p));
  return new Set(palavras.map(raiz));
}

/** Palavras que dizem do que a entrada trata: título e palavras-chave. */
const assunto = (e: EntradaGuia) => raizes([e.titulo, ...(e.palavrasChave ?? [])].join(" "));

type Casamento = { entrada: EntradaGuia; total: number; noTitulo: number };

/** Entradas com ao menos uma palavra da busca: mais palavras primeiro, depois as do título e das palavras-chave. */
function casar(entradas: readonly EntradaGuia[], busca: Set<string>): Casamento[] {
  const contar = (alvo: Set<string>) => [...busca].filter((r) => alvo.has(r)).length;
  return entradas
    .map((e) => {
      const doAssunto = assunto(e);
      const doTexto = raizes([e.caminho, e.resumo, ...e.passos, ...e.regras, e.noChat].join(" "));
      return { entrada: e, total: contar(new Set([...doAssunto, ...doTexto])), noTitulo: contar(doAssunto) };
    })
    .filter((c) => c.total > 0)
    .sort((a, b) => b.total - a.total || b.noTitulo - a.noTitulo);
}

export type EntradaGuiaVisivel = Omit<EntradaGuia, "perfis" | "palavrasChave">;
export type IndiceGuia = Pick<EntradaGuia, "topico" | "titulo" | "caminho" | "resumo">;

const visivel = ({ topico, titulo, caminho, resumo, passos, regras, noChat }: EntradaGuia): EntradaGuiaVisivel => ({
  topico,
  titulo,
  caminho,
  resumo,
  passos,
  regras,
  noChat,
});

/**
 * Consulta o guia de uso filtrado estritamente pelo perfil logado (R-A5) e pelo estado do Drive. Nunca retorna
 * entradas de módulos inacessíveis ao perfil. Sem busca: "todos" devolve só o índice e um tópico devolve todas as
 * entradas dele. Com busca: as melhores entradas completas e, no aviso, quantas ficaram de fora.
 */
export function consultarGuia(
  perfil: Perfil,
  filtro: { topico: TopicoGuia; busca?: string },
  opcoes?: { driveAtivo?: boolean },
): { entradas: EntradaGuiaVisivel[]; indice?: IndiceGuia[]; aviso?: string } {
  const catalogo = opcoes?.driveAtivo
    ? ENTRADAS_GUIA.map((e) => (e.topico === "drive_chat" ? ENTRADA_CHAT_COM_DRIVE : e))
    : ENTRADAS_GUIA;
  const permitida = (e: EntradaGuia) =>
    e.perfis.includes(perfil) && (!e.caminho.startsWith("/") || podeAcessar(perfil, e.caminho));

  const doTopico = filtro.topico === "todos" ? catalogo : catalogo.filter((e) => e.topico === filtro.topico);
  const permitidas = doTopico.filter(permitida);
  if (permitidas.length === 0) return { entradas: [], aviso: doTopico.length > 0 ? MSG_SEM_ACESSO : MSG_NADA };

  const busca = raizes(filtro.busca ?? "");
  if (busca.size === 0) {
    if (filtro.topico !== "todos") return { entradas: permitidas.map(visivel) };
    const indice = permitidas.map(({ topico, titulo, caminho, resumo }) => ({ topico, titulo, caminho, resumo }));
    return { entradas: [], indice, aviso: MSG_INDICE };
  }

  const achadas = casar(permitidas, busca);
  const ocultas = doTopico.filter((e) => !permitida(e));
  // Alguma palavra da busca é assunto só de módulo de outro perfil? Se nada do que o perfil acessa trata da pergunta,
  // a resposta é "sem acesso"; senão, responde o que pode e avisa do resto (sem dizer qual módulo).
  const assuntosPermitidos = permitidas.map(assunto);
  const assuntosOcultos = ocultas.map(assunto);
  const parteSemAcesso = [...busca].some((p) => assuntosOcultos.some((a) => a.has(p)) && !assuntosPermitidos.some((a) => a.has(p)));
  if (parteSemAcesso && !achadas.some((c) => c.noTitulo > 0)) return { entradas: [], aviso: MSG_SEM_ACESSO };
  if (achadas.length === 0) return { entradas: [], aviso: casar(ocultas, busca).length > 0 ? MSG_SEM_ACESSO : MSG_NADA };

  const entradas = achadas.slice(0, MAX_ENTRADAS_BUSCA).map((c) => visivel(c.entrada));
  const fora = achadas.length - entradas.length;
  const avisos = parteSemAcesso ? [MSG_PARTE_SEM_ACESSO] : [];
  if (fora > 0) {
    const quantas = fora === 1 ? "1 outra entrada ficou" : `${fora} outras entradas ficaram`;
    avisos.push(`${quantas} de fora. Use uma busca mais específica ou um tópico para ver o resto.`);
  }
  return avisos.length > 0 ? { entradas, aviso: avisos.join(" ") } : { entradas };
}

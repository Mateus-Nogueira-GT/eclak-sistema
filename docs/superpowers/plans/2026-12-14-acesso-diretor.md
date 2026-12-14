# Plano: acesso Diretor

Spec: `docs/superpowers/specs/2026-12-14-acesso-diretor.md`.

1. D1: `textoAprovadaSemDiretor(margemMinimaPct, margemFinalPct)` em `aprovacoes/situacao.ts`; teste de domínio dos dois motivos; atualizar as duas chamadas (lista e painel).
2. D2: `obterPedido` devolve `anterior` (forma e margem final da versão aprovada vigente) para negociações; o painel mostra a linha "Antes → Agora".
3. D3: legenda no painel de aprovação; textos de ajuda dos três campos em Parâmetros.
4. D4: ordem dos avisos de Gestão com a aprovação primeiro.
5. D5: rolar até a mensagem de decisão.
6. D6: usuários sem senha definida aparecem "Convite pendente".
7. D7: link "Relatórios" na Visão geral (não no menu).
8. D8: linhas de ajuda na Visão geral e no DRE.
9. Verificar: `npm test`, integração dos arquivos tocados, navegador como Diretor.

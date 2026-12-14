# Plano: acesso Financeiro

Spec: `docs/superpowers/specs/2026-12-14-acesso-financeiro.md`.

1. F3: no aviso de negociação, comparar preço e itens; se só a forma mudou, detalhe "só a forma de pagamento mudou: A → B" (teste de integração de avisos).
2. F1: a fila de faturas traz `negociacaoEmAndamento` por venda (negociação aberta ou enviada); a linha mostra o aviso.
3. F2: emissão em dois passos na linha (confirmar) e mensagem com o número emitido.
4. F4: baixas guardam e sugerem a última conta (localStorage, por tipo).
5. F5: link "Emitir a fatura" na venda conferida (só perfis do financeiro).
6. F6: textos.
7. Verificar: `npm test`, integração de avisos e faturas, navegador como fin.operacional.

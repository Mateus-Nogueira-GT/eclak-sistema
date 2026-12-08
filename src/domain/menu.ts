// Divisão do submenu de uma área entre a linha e o botão "Mais" (spec 2026-12-07-ajustes-layout-auditoria §4.1).

export type ItemMenu = { href: string; label: string; secundario?: boolean };

/**
 * Itens com `secundario` vão para o "Mais" quando sobram 2 ou mais depois do filtro por perfil; com 1 só, ele fica
 * na linha. Preserva a ordem de entrada. `maisAtivo`: a página atual é um dos itens do "Mais".
 */
export function dividirMenu(
  itens: ItemMenu[],
  ativo: (href: string) => boolean,
): { linha: ItemMenu[]; mais: ItemMenu[]; maisAtivo: boolean } {
  const secundarios = itens.filter((i) => i.secundario);
  if (secundarios.length < 2) return { linha: itens, mais: [], maisAtivo: false };
  return {
    linha: itens.filter((i) => !i.secundario),
    mais: secundarios,
    maisAtivo: secundarios.some((i) => ativo(i.href)),
  };
}

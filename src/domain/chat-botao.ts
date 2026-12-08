// Botão flutuante do chat (spec 2026-12-07-ajustes-layout-auditoria §4.3): no desktop, recolhe para o ícone ao rolar.

/** Rolagem (px) a partir da qual o botão recolhe; no limite exato ainda mostra o texto. */
export const LIMITE_RECOLHER_CHAT = 120;

/** `emFoco`: mouse em cima ou foco do teclado; aí o botão sempre mostra o texto. */
export function chatRecolhido(scrollY: number, emFoco: boolean): boolean {
  return !emFoco && scrollY > LIMITE_RECOLHER_CHAT;
}

// Exclusões do proxy. A mesma regra vale no `config.matcher` (literal, exigido pelo Next)
// e em `deveProteger`, usada pelo próprio proxy como segunda camada. `/api/cron/` passa sem sessão: a rota confere
// o `CRON_SECRET` (src/server/cron.ts). `/api/wooba/notificacao/` também: a rota confere o segredo do caminho
// (src/server/integracoes/wooba-notificacao.ts). `/api/infotera/aviso/` também: a rota confere o segredo
// do caminho (src/server/integracoes/infotera-aviso.ts).
export const MATCHER_PROXY =
  "/((?!_next/static|_next/image|favicon\\.ico$|logo-eclak\\.png$|login(?:/|$)|auth/confirmar(?:/|$)|api/cron/|api/wooba/notificacao/|api/infotera/aviso/).*)";

const EXCLUIDOS = /^\/(?:_next\/static|_next\/image|favicon\.ico$|logo-eclak\.png$|login(?:\/|$)|auth\/confirmar(?:\/|$)|api\/cron\/|api\/wooba\/notificacao\/|api\/infotera\/aviso\/)/;

export function deveProteger(pathname: string): boolean {
  return !EXCLUIDOS.test(pathname);
}

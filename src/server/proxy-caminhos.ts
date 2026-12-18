// Exclusões do proxy. A mesma regra vale no `config.matcher` (literal, exigido pelo Next)
// e em `deveProteger`, usada pelo próprio proxy como segunda camada. `/api/cron/` passa sem sessão: a rota confere
// o `CRON_SECRET` (src/server/cron.ts). `/api/wooba/notificacao/` também: a rota confere o segredo do caminho
// (src/server/integracoes/wooba-notificacao.ts). `/api/infotera/aviso/` também: a rota confere o segredo
// do caminho (src/server/integracoes/infotera-aviso.ts). `/.well-known/`, `/api/mcp` e `/api/oauth/` (conector do
// Claude) também: quem chama é o Claude, sem cookie; cada rota confere o próprio acesso.
export const MATCHER_PROXY =
  "/((?!_next/static|_next/image|favicon\\.ico$|logo-eclak\\.png$|login(?:/|$)|auth/confirmar(?:/|$)|api/cron/|api/wooba/notificacao/|api/infotera/aviso/|\\.well-known/|api/mcp(?:/|$)|api/oauth/).*)";

const EXCLUIDOS = /^\/(?:_next\/static|_next\/image|favicon\.ico$|logo-eclak\.png$|login(?:\/|$)|auth\/confirmar(?:\/|$)|api\/cron\/|api\/wooba\/notificacao\/|api\/infotera\/aviso\/|\.well-known\/|api\/mcp(?:\/|$)|api\/oauth\/)/;

export function deveProteger(pathname: string): boolean {
  return !EXCLUIDOS.test(pathname);
}

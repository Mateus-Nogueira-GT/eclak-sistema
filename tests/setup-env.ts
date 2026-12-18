import { config } from "dotenv";

// Carrega as variáveis do banco local para os testes (não sobrescreve as já definidas).
config({ path: ".env.local" });

/**
 * Integrações começam DESLIGADAS em todo arquivo de teste: a shell (ou o .env.local) pode ter chaves de verdade, e
 * nenhum teste chama serviço real. Roda antes de cada arquivo; quem precisa de uma integração ligada usa
 * `vi.stubEnv` no próprio arquivo (e `vi.unstubAllEnvs` volta para o vazio daqui). `tests/domain/integracoes.test.ts`
 * confere que a lista cobre todas as variáveis de `VARIAVEIS` (config.ts).
 */
export const VARIAVEIS_DE_INTEGRACAO = [
  "CRON_SECRET",
  "GOOGLE_SA_EMAIL",
  "GOOGLE_SA_CHAVE",
  "GOOGLE_DRIVE_PASTA_RAIZ_ID",
  "OPENROUTER_API_KEY",
  "IA_MODELO",
  // Vazio é o endereço oficial (e os testes usam `fetch` falso).
  "OPENROUTER_API_URL",
  "WOOBA_DEVELOPER_TOKEN",
  "WOOBA_DEVELOPER_ACCESS_CODE",
  "WOOBA_CHAVE_PUBLICA",
  "WOOBA_AEREO_URL",
  "WOOBA_AEREO_LOGIN",
  "WOOBA_AEREO_SENHA",
  "WOOBA_VENDAS_URL",
  "WOOBA_VENDAS_IDENTIFICADOR",
  "WOOBA_VENDAS_SENHA",
  "WOOBA_WEBHOOK_SEGREDO",
  "INFOTERA_NEWAGE_URL",
  "INFOTERA_NEWAGE_USUARIO",
  "INFOTERA_NEWAGE_SENHA",
  "INFOTERA_NEWAGE_CLIENT",
  "INFOTERA_NEWAGE_AGENCIA",
  "INFOTERA_NEWAGE_FORNECEDOR_ID",
  "INFOTERA_NEWAGE_COMPARAR_VALORES",
  "INFOTERA_NEWAGE_HOSTS_ARQUIVOS",
  "INFOTERA_INTERVALO_MS",
  "INFOTERA_WEBHOOK_SEGREDO",
  "CONECTOR_CLAUDE_LIGADO",
] as const;

for (const nome of VARIAVEIS_DE_INTEGRACAO) process.env[nome] = "";

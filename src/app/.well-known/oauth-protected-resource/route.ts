import { ESCOPO_CONECTOR } from "@/domain/conector";
import { comConector, json } from "@/server/conector/http";

// Metadados do recurso protegido (RFC 9728).
export async function GET(): Promise<Response> {
  return comConector((cfg) =>
    json({
      resource: cfg.recurso,
      authorization_servers: [cfg.site],
      scopes_supported: [ESCOPO_CONECTOR],
      bearer_methods_supported: ["header"],
    }),
  );
}

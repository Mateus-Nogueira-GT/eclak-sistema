import "server-only";
import type { clientes, pessoas } from "@/server/db/schema";

type ClienteLinha = typeof clientes.$inferSelect;
type PessoaLinha = typeof pessoas.$inferSelect;

/** Agregado auditado: cliente (sem id/datas de controle) + pessoas ativas (com id). */
export function agregado(c: ClienteLinha, ps: PessoaLinha[]) {
  const omitidos = new Set(["id", "criadoEm", "atualizadoEm"]);
  return {
    ...Object.fromEntries(Object.entries(c).filter(([k]) => !omitidos.has(k))),
    pessoas: ps.map((p) => ({
      id: p.id,
      ordem: p.ordem,
      titular: p.titular,
      nome: p.nome,
      parentesco: p.parentesco,
      nascimento: p.nascimento,
      cpf: p.cpf,
      passaporte: p.passaporte,
      validadePassaporte: p.validadePassaporte,
    })),
  };
}

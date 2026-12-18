import { describe, expect, it, vi } from "vitest";

// O envio ao Storage com prazo: aqui só importa SE o envio começa. O cliente do Supabase é trocado por um contador.
const { envios } = vi.hoisted(() => ({ envios: [] as string[] }));
vi.mock("@/server/supabase", () => ({
  supabaseAdmin: () => ({
    storage: {
      from: () => ({
        upload: async (caminho: string) => {
          envios.push(caminho);
          return { data: {}, error: null };
        },
        remove: async () => ({ data: [], error: null }),
      }),
    },
  }),
}));
import { subirObjeto } from "@/server/storage";

const PDF = new TextEncoder().encode("%PDF-1.4");

describe("subirObjeto com prazo (3ª revisão)", () => {
  it("com o prazo já vencido, o envio nem começa", async () => {
    expect(await subirObjeto("reserva_operadora/x/1", PDF, "application/pdf", { prazoAte: Date.now() - 1 })).toEqual({ ok: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(envios).toEqual([]);
  });
  it("com tempo, envia", async () => {
    expect(await subirObjeto("reserva_operadora/x/2", PDF, "application/pdf", { prazoAte: Date.now() + 5000 })).toEqual({ ok: true });
    expect(envios).toEqual(["reserva_operadora/x/2"]);
  });
});

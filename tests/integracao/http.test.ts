import { describe, expect, it } from "vitest";
import { baixar, urlDeTeste } from "@/server/integracoes/http";

// Vieram de `trello-agente.test.ts` (removido com o Trello em 04/12/2026): `urlDeTeste` e `baixar` seguem em uso pelo
// Drive e pela IA.

describe("http: urlDeTeste e baixar", () => {
  it("urlDeTeste só aceita loopback http", () => {
    const oficial = "https://www.googleapis.com";
    expect(urlDeTeste(undefined, oficial)).toBe(oficial);
    expect(urlDeTeste("", oficial)).toBe(oficial);
    expect(urlDeTeste("https://evil.io", oficial)).toBe(oficial);
    expect(urlDeTeste("https://127.0.0.1:4010", oficial)).toBe(oficial);
    expect(urlDeTeste("http://127.0.0.1.evil.io:4010", oficial)).toBe(oficial);
    expect(urlDeTeste("http://user:pass@127.0.0.1:4010", oficial)).toBe(oficial);
    expect(urlDeTeste("http://127.0.0.1:4010", oficial)).toBe("http://127.0.0.1:4010");
    expect(urlDeTeste("http://127.0.0.1:4010/1/", oficial)).toBe("http://127.0.0.1:4010/1");
    expect(urlDeTeste("http://localhost:4010", oficial)).toBe("http://localhost:4010");
    expect(urlDeTeste("http://[::1]:4010", oficial)).toBe("http://[::1]:4010");
  });

  it("baixar devolve bytes dentro do limite e recusa acima de maxBytes em streaming", async () => {
    const okBuscar = (async () =>
      new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "Content-Type": "application/pdf; charset=utf-8" } })) as typeof fetch;
    const rOk = await baixar(okBuscar, "https://exemplo.test/a.pdf", { maxBytes: 4 });
    expect(rOk).toEqual({ ok: true, bytes: new Uint8Array([1, 2, 3, 4]), mime: "application/pdf", status: 200 });

    const streamGrande = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new Uint8Array(6));
        ctrl.enqueue(new Uint8Array(6));
        ctrl.close();
      },
    });
    const grandeBuscar = (async () => new Response(streamGrande, { status: 200 })) as typeof fetch;
    const rGrande = await baixar(grandeBuscar, "https://exemplo.test/grande.pdf", { maxBytes: 10 });
    expect(rGrande).toEqual({ ok: false, classe: "recusado", status: 200 });
  });
});

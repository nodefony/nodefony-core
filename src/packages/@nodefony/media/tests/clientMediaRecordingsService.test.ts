/**
 * Le service des enregistrements (`media/nodefony`, ADR média, D29) :
 * bibliothèques nommées, plages, oubli, journal, arrêt.
 */
import { createTestModule } from "nodefony/testing";
import { describe, expect, it, vi } from "vitest";
import { MediaRecordingsService } from "../nodefony";
import type { ITsVodSource } from "../src/server";
import { TsSource, PROGRAM, pat } from "./fixtures/tsSource";

/** Douze secondes de vidéo, une image clé par seconde. */
function recording(): ITsVodSource {
  const source = new TsSource();
  const packets: Uint8Array[] = [pat, PROGRAM];
  const keyframes: { ms: number; offsetBytes: number }[] = [];
  for (let ms = 0; ms < 12_000; ms += 500) {
    const key = ms % 1000 === 0;
    if (key) keyframes.push({ ms, offsetBytes: packets.length * 188 });
    packets.push(...source.picture(ms, key));
  }
  const file = new Uint8Array(packets.length * 188);
  packets.forEach((p, i) => file.set(p, i * 188));
  return {
    packet: 188,
    keyframes,
    bytes: {
      size: file.length,
      read: (offset, length) =>
        Promise.resolve(file.slice(offset, offset + length)),
    },
  };
}

function setup(options: Record<string, unknown> = {}) {
  const module = createTestModule();
  module.options = { ...module.options, ...options };
  const service = new MediaRecordingsService(module);
  const log = vi.spyOn(service, "log");
  return { module, service, log };
}

const length = (body: unknown): number =>
  body instanceof Uint8Array ? body.length : -1;

describe("MediaRecordingsService", () => {
  it("sert le manifeste et les segments de chaque bibliothèque", async () => {
    const { service } = setup();
    const open = vi.fn(() => Promise.resolve(recording()));
    service.register("films", { open });
    service.register("emissions", { open: () => Promise.resolve(null) });
    const list = await service.respond("films", "7", "index.m3u8");
    expect(list.status).toBe(200);
    expect(list.body).toContain("#EXT-X-ENDLIST");
    const segment = await service.respond("films", "7", "0.ts");
    expect(segment.status).toBe(200);
    expect(length(segment.body)).toBeGreaterThan(188);
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("7");
    // Le même identifiant, dans une autre bibliothèque : une autre source.
    expect((await service.respond("emissions", "7", "index.m3u8")).status).toBe(
      404,
    );
  });

  it("sert une plage (`Range`), et refuse celle qui sort du segment", async () => {
    const { service } = setup();
    service.register("films", { open: () => Promise.resolve(recording()) });
    const part = await service.respond("films", "7", "0.ts", {}, "bytes=0-187");
    expect(part.status).toBe(206);
    expect(length(part.body)).toBe(188);
    expect(part.headers["content-range"]).toMatch(/^bytes 0-187\/\d+$/);
    const out = await service.respond(
      "films",
      "7",
      "0.ts",
      {},
      "bytes=99999999-",
    );
    expect(out.status).toBe(416);
  });

  it("répond 404 pour une bibliothèque inconnue", async () => {
    const { service } = setup();
    const r = await service.respond("absente", "7", "index.m3u8");
    expect(r.status).toBe(404);
    expect(r.body).toBe('{"error":"bibliothèque inconnue"}');
    expect(() => service.forget("absente")).not.toThrow();
  });

  it("`forget` oublie un enregistrement, ou toute la bibliothèque", async () => {
    const { service } = setup();
    const open = vi.fn(() => Promise.resolve(recording()));
    service.register("films", { open });
    const ask = async (id: string) =>
      service.respond("films", id, "index.m3u8");
    await ask("1");
    await ask("2");
    service.forget("films", "1");
    await ask("1");
    await ask("2");
    expect(open.mock.calls.flat()).toEqual(["1", "2", "1"]);
    service.forget("films");
    await ask("2");
    expect(open).toHaveBeenCalledTimes(4);
  });

  it("une source illisible va au journal, jamais au client", async () => {
    const { service, log } = setup();
    const onError = vi.fn();
    service.register("films", {
      open: () => Promise.reject(new Error("/secret/chemin")),
      onError,
    });
    const r = await service.respond("films", "7", "index.m3u8");
    expect(r.status).toBe(502);
    expect(r.body).not.toContain("secret");
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("/secret/chemin"),
      "ERROR",
    );
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("lit ses défauts dans la configuration, et refuse une clé inconnue", async () => {
    const segments = async (config: Record<string, unknown>) => {
      const { service } = setup({ recordings: config });
      service.register("films", { open: () => Promise.resolve(recording()) });
      const r = await service.respond("films", "7", "index.m3u8");
      return String(r.body).match(/#EXTINF/g)?.length ?? 0;
    };
    const usual = await segments({});
    expect(await segments({ segmentMs: 1000, firstSegmentMs: 1000 })).toBe(12);
    expect(usual).toBeLessThan(12);
    const { service } = setup({ recordings: { segmentSize: 1 } });
    expect(() =>
      service.register("films", { open: () => Promise.resolve(null) }),
    ).toThrow(/segmentSize/);
  });

  it("refuse deux fois le même nom, et un nom invalide", () => {
    const { service } = setup();
    const options = { open: () => Promise.resolve(null) };
    service.register("films", options);
    expect(() => service.register("films", options)).toThrow(/déjà/);
    expect(() => service.register("a/b", options)).toThrow(/invalide/);
  });

  it("à l'arrêt de l'application, oublie tout", async () => {
    const { module, service } = setup();
    const hook = vi.spyOn(module, "hookKernel");
    await service.init();
    const open = vi.fn(() => Promise.resolve(recording()));
    service.register("films", { open });
    await service.respond("films", "7", "index.m3u8");
    expect(hook).toHaveBeenCalledWith("onTerminate", expect.any(Function));
    await (hook.mock.calls[0]?.[1] as (() => unknown) | undefined)?.();
    await service.respond("films", "7", "index.m3u8");
    expect(open).toHaveBeenCalledTimes(2);
  });
});

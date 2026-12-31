/**
 * L'hôte du cœur du mélangeur (`web/mixer/host.ts`) : l'image de sortie tirée
 * du canvas est datée 0. Tirée du canvas de la PAGE avec une autre date, puis
 * enveloppée par l'enregistreur, elle fait tomber Safari 27.2 (WebKit #335907,
 * banc `composition`, `worker=0`). Un vrai Safari reste seul à le prouver.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IRenderer } from "../src/web/mixer/gl";
import { browserCore } from "../src/web/mixer/host";

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- le type visé est le seul sens de l'appel
const as = <T>(v: unknown): T => v as T;

describe("media/web/mixer : l'hôte du cœur", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("une image dessinée sort datée 0 ; sa vraie date est donnée à part", () => {
    vi.useFakeTimers();
    const made: (number | undefined)[] = [];
    vi.stubGlobal(
      "VideoFrame",
      class {
        constructor(_: unknown, init?: { readonly timestamp?: number }) {
          made.push(init?.timestamp);
        }
        close(): void {
          /* rien à rendre */
        }
      },
    );
    const renderer: IRenderer = {
      api: "webgl2",
      lost: false,
      upload: () => undefined,
      has: () => false,
      forget: () => undefined,
      define: () => null,
      draw: () => undefined,
      destroy: () => undefined,
    };
    const dates: number[] = [];
    const host = browserCore(
      as<OffscreenCanvas>({ width: 1920, height: 1080 }),
      renderer,
      { rate: 25 },
      true,
      () => performance.now(),
      {
        output: (frame, at) => {
          dates.push(at);
          frame.close();
        },
        state: () => undefined,
        take: () => undefined,
        armed: () => undefined,
        fault: () => undefined,
      },
    );
    host.want(true, false, true);
    vi.advanceTimersByTime(500);
    host.stop();
    expect(made.length).toBeGreaterThan(0);
    expect(made.every((t) => t === 0)).toBe(true);
    expect(dates.length).toBe(made.length);
    expect(dates.at(-1)).toBeGreaterThan(0);
  });
});

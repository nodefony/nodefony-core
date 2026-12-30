// Voir envoi.page.ts : le socle (envoi.core.ts) dans un Worker.
import { createEnvoi } from "./envoi.core";
import type { EnvoiSource, IEnvoi, IEnvoiOptions, Voie } from "./envoi.core";

type Ask =
  | { canvas: OffscreenCanvas; options: IEnvoiOptions }
  | { i: number; f: EnvoiSource }
  | { n: number; run: Voie; ms: number; fin: boolean; tot: boolean }
  | { n: number; pixels: Voie; i: number };

let envoi: IEnvoi | null = null;
self.addEventListener("message", (e: MessageEvent<Ask>) => {
  const m = e.data;
  if ("canvas" in m) {
    envoi = createEnvoi(
      m.canvas,
      (frame) => self.postMessage({ frame }, { transfer: [frame] }),
      m.options,
    );
    return;
  }
  if (envoi === null) return;
  if ("f" in m) envoi.set(m.i, m.f);
  else if ("run" in m)
    void envoi
      .run(m.run, m.ms, m.fin, m.tot)
      .then((result) => self.postMessage({ n: m.n, result }, { transfer: [] }));
  else
    void envoi
      .pixels(m.pixels, m.i)
      .then((result) => self.postMessage({ n: m.n, result }, { transfer: [] }));
});

/**
 * Le Worker du mélangeur d'images (`createMixer`) : le cœur (`core.ts`) et le
 * rendu WebGL (`gl.ts`) sur un `OffscreenCanvas` hors du fil de la page —
 * mesuré le 2026-12-13 (deux sources 1080p, fondu à 25 i/s) : Safari 27.2 y
 * tient 25 i/s à 3 ms près (p95), contre 23 ms dans la page.
 */
import { createRenderer } from "./gl";
import type { IRenderer } from "./gl";
import { browserCore } from "./host";
import type { IBrowserCore } from "./host";
import { createOutlets, pageSender } from "./outlets";
import { tagged } from "./protocol";
import type { FromMixer, ToMixer } from "./protocol";

const post = (message: FromMixer, transfer: Transferable[] = []): void => {
  // Le fil d'un Worker : `postMessage(message, { transfer })` (les types DOM le voient en fenêtre).
  self.postMessage(message, { transfer });
};
/** L'horloge commune à la page et au Worker : ms depuis l'époque Unix. */
const now = (): number => performance.timeOrigin + performance.now();

let mixer: IBrowserCore | null = null;
/** Un rendu ; son contexte perdu puis revenu, la page redonne les images. */
const makeRenderer = (
  canvas: OffscreenCanvas | HTMLCanvasElement,
  webgl1: boolean,
): IRenderer | null => {
  const renderer = createRenderer(canvas, { webgl1 });
  canvas.addEventListener("webglcontextrestored", () =>
    post({ t: "restored" }),
  );
  return renderer;
};
/** Les sorties vers la page, bornées par ses accusés. */
const toPage = pageSender((frame, at, repeat) =>
  post({ t: "output", frame, at, repeat }, [frame]),
);
/** Les sorties : la page, et les canaux directs (le Worker d'encodage d'une prise). */
const outlets = createOutlets(
  toPage.send,
  // L'horloge du Worker EST celle des canaux (l'époque).
  (at) => at,
  (on, repeats, joined) => mixer?.want(on, repeats, joined),
);

self.addEventListener("message", (e: MessageEvent<unknown>) => {
  const m = e.data;
  if (!tagged<ToMixer>(m)) return;
  switch (m.t) {
    case "start": {
      try {
        const renderer = makeRenderer(m.canvas, m.webgl1);
        if (renderer === null) {
          post({ t: "refused", reason: "webgl" });
          return;
        }
        const webgl1 = m.webgl1;
        mixer = browserCore(
          m.canvas,
          renderer,
          m.options,
          m.shown,
          now,
          {
            output: (frame, at, repeat) => outlets.send(frame, at, repeat),
            state: (state) => post({ t: "state", state }),
            take: (take) => post({ t: "take", take }),
            armed: (end) => post({ t: "armed", e: end }),
            fault: (id, fault) => post({ t: "fault", id, fault }),
          },
          (canvas) => makeRenderer(canvas, webgl1),
        );
        post({ t: "ready", api: renderer.api });
      } catch (err) {
        post({ t: "refused", reason: String(err) });
      }
      return;
    }
    case "add":
      mixer?.core.add(m.id, m.watched);
      return;
    case "preview": {
      // Une réponse toujours : la page attend la sienne, dans l'ordre.
      let ok = false;
      try {
        ok = mixer?.preview(m.canvas) ?? false;
      } finally {
        post({ t: "previewed", ok });
      }
      return;
    }
    case "remove":
      mixer?.core.remove(m.id);
      return;
    case "generate":
      mixer?.generate(m.id, m.image);
      return;
    case "frame":
      // L'accusé part même si l'image est refusée : deux perdus, et la page
      // n'envoyait plus rien de cette source.
      try {
        if (mixer === null) m.frame.close();
        else mixer.frame(m.id, m.frame, m.at, m.sent, m.when);
      } finally {
        post({ t: "took", id: m.id });
      }
      return;
    case "want":
      outlets.setPage(m.on, m.repeats, m.joined === true);
      return;
    case "clock":
      mixer?.core.clock(m.at, m.regieS, m.rate);
      return;
    case "pipe":
      outlets.pipe(m.n, m.port, m.repeats);
      return;
    case "unpipe":
      outlets.unpipe(m.n);
      return;
    case "gesture": {
      let ok: boolean;
      try {
        ok = mixer?.core.gesture(m.gesture) ?? false;
      } catch {
        ok = false;
      }
      post({ t: "done", n: m.n, ok });
      return;
    }
    case "define":
      post({
        t: "defined",
        refusal: mixer?.core.define(m.kind, m.spec) ?? null,
      });
      return;
    case "stats":
      if (mixer !== null)
        post({
          t: "stats",
          n: m.n,
          stats: { ...mixer.stats(), pipeDropped: outlets.dropped },
        });
      return;
    case "got":
      toPage.got();
      return;
    case "stop":
      outlets.close();
      toPage.close();
      mixer?.stop();
      mixer = null;
      self.close();
      return;
  }
});

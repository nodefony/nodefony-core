/**
 * L'antenne du mélangeur d'images reste vivante quand l'écran PRÊT va et
 * vient (ADR `0034-media-contrat.md`, D16), dans un vrai Chrome et le vrai
 * Worker. Chrome 159 garde QUATRE contextes WebGL par Worker et perd le plus
 * ancien : celui de l'antenne, qui restait figée.
 *
 * Ne juge que des COULEURS affichées, jamais une durée. Sans Chrome : sauté,
 * en le disant.
 */
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CHROME_REQUIRED_ENV,
  findChrome,
  launchChrome,
} from "./headlessChrome";
import { LIFE } from "./patience";
import { bundleEsm, openBenchPage, serve } from "./playerBench";

const WORKER = fileURLToPath(
  new URL("../src/web/mixer/mixer.worker.ts", import.meta.url),
);
const TITLE = "mélangeur d'images, l'antenne et l'écran PRÊT au banc Chrome";
/** Plus que les quatre contextes que garde Chrome. */
const ROUNDS = 6;

const lookup = findChrome();
const runnable = lookup.path !== null;

if (!runnable && !lookup.required)
  console.warn(
    `\n⚠  ${TITLE} : SAUTÉ, rien n'est vérifié — ${lookup.reason}.\n`,
  );

if (!runnable && lookup.required)
  describe(TITLE, () => {
    it(`Chrome est exigé (${CHROME_REQUIRED_ENV}=1)`, () => {
      expect.fail(lookup.reason);
    });
  });

/** Dans la page : le Worker, son antenne, puis l'écran PRÊT branché et débranché. */
const scenario = (code: string): string => `(async () => {
  const url = URL.createObjectURL(new Blob([${JSON.stringify(code)}], { type: "text/javascript" }));
  const worker = new Worker(url, { type: "module" });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const screen = () => {
    const c = document.createElement("canvas");
    c.width = 640; c.height = 360;
    document.body.append(c);
    return c;
  };
  const seen = (c) => {
    const t = document.createElement("canvas");
    t.width = t.height = 1;
    const x = t.getContext("2d");
    x.drawImage(c, 0, 0, 1, 1);
    const [r, g, b] = x.getImageData(0, 0, 1, 1).data;
    return r > 200 ? "red" : g > 200 ? "green" : b > 200 ? "blue" : "other";
  };
  /** La couleur attendue, ou celle qui reste au bout de l'attente. */
  const shows = async (c, color) => {
    for (let i = 0; i < 300 && seen(c) !== color; i++) await sleep(10);
    return seen(c);
  };
  const paint = new OffscreenCanvas(320, 180), pen = paint.getContext("2d");
  const send = (id, color) => {
    pen.fillStyle = color; pen.fillRect(0, 0, 320, 180);
    const frame = new VideoFrame(paint, { timestamp: 0 });
    const at = performance.timeOrigin + performance.now();
    worker.postMessage({ t: "frame", id, frame, at, sent: at }, [frame]);
  };
  const started = new Promise((r) => {
    worker.onmessage = ({ data: m }) => {
      if (m.t === "output") m.frame.close();
      else if (m.t === "ready" || m.t === "refused") r(m.t);
    };
  });
  const air = screen();
  const off = air.transferControlToOffscreen();
  worker.postMessage({ t: "start", canvas: off, options: { rate: 25, durationS: 1 }, webgl1: false, shown: true }, [off]);
  const state = await started;
  worker.postMessage({ t: "add", id: "a", watched: false });
  worker.postMessage({ t: "add", id: "b", watched: false });
  send("a", "#f00");
  const before = await shows(air, "red");
  const previews = [];
  for (let i = 0; i < ${ROUNDS}; i++) {
    const ready = screen();
    const o = ready.transferControlToOffscreen();
    worker.postMessage({ t: "preview", canvas: o }, [o]);
    send("b", "#0f0");
    previews.push(await shows(ready, "green"));
    worker.postMessage({ t: "preview", canvas: null });
    await sleep(50);
    ready.remove();
  }
  send("a", "#00f");
  const after = await shows(air, "blue");
  worker.terminate();
  URL.revokeObjectURL(url);
  return { state, before, previews, after };
})()`;

describe.skipIf(!runnable)(TITLE, () => {
  it(
    `${ROUNDS} écrans PRÊT branchés puis débranchés : l'antenne montre encore l'image suivante`,
    LIFE,
    async () => {
      const chrome = await launchChrome(lookup.path ?? "");
      const home = await serve(tmpdir());
      try {
        await openBenchPage(chrome, home.origin);
        // Les images générées sont un morceau à part, inutile ici.
        const code = (await bundleEsm(WORKER)).replaceAll(
          'import("./generated")',
          "Promise.reject()",
        );
        expect(await chrome.evaluate(scenario(code))).toEqual({
          state: "ready",
          before: "red",
          previews: Array.from({ length: ROUNDS }, () => "green"),
          after: "blue",
        });
      } finally {
        await chrome.close();
        await home.close();
      }
    },
  );
});

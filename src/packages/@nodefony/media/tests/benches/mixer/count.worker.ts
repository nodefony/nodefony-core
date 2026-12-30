// Le Worker du mélangeur, ses `VideoFrame` comptées (banc seulement) : le
// vrai Worker de la lib, chargé tel quel, et un compte à côté — les images
// reçues de la page, celles qu'il construit ou copie. Voir `count.ts`.
// oxlint-disable-next-line import/no-unassigned-import -- le Worker de la lib se branche à l'import
import "../../../src/web/mixer/mixer.worker";
import { countFrames } from "./count";

const counted = countFrames();
self.addEventListener("message", (e: MessageEvent<unknown>) => {
  const m = e.data;
  if (typeof m !== "object" || m === null || !("t" in m)) return;
  if (m.t === "frame" && "frame" in m && m.frame instanceof VideoFrame)
    counted.keep(m.frame);
  else if (m.t === "bench-open")
    self.postMessage({ t: "bench-open", n: counted.open() }, { transfer: [] });
});

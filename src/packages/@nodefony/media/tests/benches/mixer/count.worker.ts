// Le Worker du mélangeur, ses `VideoFrame` comptées (banc seulement) : le
// vrai Worker de la lib, chargé tel quel, et un compte à côté — les images
// reçues de la page, celles qu'il construit ou copie. Voir `count.ts`.
//
// Le Worker de la lib se branche à l'import et n'exporte rien : `void` dit
// que son nom ne sert à rien d'autre.
import * as mixerWorker from "../../../src/web/mixer/mixer.worker";
import { countFrames } from "./count";

void mixerWorker;

const counted = countFrames();
self.addEventListener("message", (e: MessageEvent<unknown>) => {
  const m = e.data;
  if (typeof m !== "object" || m === null || !("t" in m)) return;
  if (m.t === "frame" && "frame" in m && m.frame instanceof VideoFrame)
    counted.keep(m.frame);
  else if (m.t === "bench-open")
    self.postMessage({ t: "bench-open", n: counted.open() }, { transfer: [] });
});

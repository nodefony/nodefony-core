// Aiguillage : `?case=<page>/<essai>`.
import type { Case } from "./page";
import { R, start } from "./page";

type Cases = Readonly<Record<string, Case>>;
const PAGES: Readonly<Record<string, () => Promise<{ cases: Cases }>>> = {
  mixer: () => import("./mixer.page"),
  deinterlace: () => import("./deinterlace.page"),
  take: () => import("./take.page"),
  file: () => import("./file.page"),
  player: () => import("./player.page"),
  live: () => import("./live.page"),
  sound: () => import("./sound.page"),
};

const wanted = new URLSearchParams(location.search).get("case") ?? "";
const [page = "", name = ""] = wanted.split("/");
try {
  const run = (await PAGES[page]?.())?.cases[name];
  if (run === undefined) throw new Error(`essai inconnu : ${wanted}`);
  start(run);
} catch (e) {
  R.error = String(e);
  R.ready = true;
  R.done = true;
}

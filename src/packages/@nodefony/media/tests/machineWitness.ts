/**
 * Le TÉMOIN DE CHARGE des bancs en temps réel : il dit si la machine a servi
 * le banc à temps pendant une mesure.
 *
 * POURQUOI — un critère chiffré en temps réel (« première image ≤ 3 s »)
 * mesure le code ET la machine. Sur une machine saturée (la suite entière en
 * parallèle, une autre charge), le même code met dix fois plus : le banc
 * rougissait sans que rien n'ait changé. Un rouge de charge est un défaut du
 * banc, pas du code : le banc doit distinguer les deux causes.
 *
 * COMMENT — trois témoins, tous HORS du code jugé :
 * - une horloge dans la page, sur un fil à part (un `Worker`) : le code de la
 *   lib n'y tourne pas, une tâche longue de la lib sur le fil principal ne la
 *   retarde donc pas — seul un processeur refusé la retarde ;
 * - la même horloge dans le processus du test, qui porte le serveur du banc ;
 * - une SONDE DE DÉCODAGE, au début de chaque mesure : une `<video>` nue lit
 *   un fichier témoin (320×180, H.264, une demi-seconde, tenu en mémoire),
 *   sans la lib. Le temps de sa première image est celui du navigateur seul,
 *   à cet instant — les horloges ne voient pas un décodeur ou un processus
 *   graphique occupé, la sonde si.
 * Les horloges battent toutes les {@link PERIOD_MS} ms ; un battement en
 * retard de plus de {@link SLACK_MS} ms ajoute son retard à un cumul. Sur une
 * fenêtre, la part du temps REFUSÉE est `retard cumulé / durée` : ≈ 0 sur une
 * machine libre, quelle que soit la lenteur du code jugé.
 *
 * {@link judgeTime} tient le critère quand la machine était libre, et ne le
 * JUGE PAS — en le disant, à chaque critère et dans le résumé du banc
 * (`close`) — quand elle ne l'était pas. Ce que le lecteur
 * DÉCIDE (ses délais programmés, ses demandes, ses événements) ne dépend pas
 * de la machine et reste jugé dans tous les cas, par le test lui-même.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import type { IHeadlessChrome } from "./headlessChrome";
import {
  PERIOD_MS,
  SLACK_MS,
  STARVED_SHARE,
  nodeClock,
  refusedShare,
} from "./machineClock";

export { STARVED_SHARE };
/**
 * Au-delà de ce temps pour la première image du fichier témoin, le
 * navigateur est dit occupé : sur une machine libre, il la montre en moins de
 * 200 ms.
 */
export const PROBE_BUSY_MS = 1000;
/** La patience de la sonde : au-delà, elle rend ce temps (le navigateur est occupé). */
const PROBE_PATIENCE_MS = 30_000;

/** Un instant des deux horloges témoins. */
export interface IMachineMark {
  readonly pageLate: number;
  readonly pageNow: number;
  readonly nodeLate: number;
  readonly nodeNow: number;
  /** La première image du fichier témoin, par le navigateur seul (ms). */
  readonly probeMs: number;
}

/** Ce que la machine a refusé sur une fenêtre. */
export interface IMachineLoad {
  /** La part du temps refusée au fil témoin de la page (0 à 1). */
  readonly page: number;
  /** La même, pour le processus du test (le serveur du banc). */
  readonly node: number;
  /** La première image du fichier témoin au début de la fenêtre (ms). */
  readonly probeMs: number;
  /** Une part refusée au-delà de {@link STARVED_SHARE}, ou une sonde au-delà de {@link PROBE_BUSY_MS}. */
  readonly starved: boolean;
  /** Le compte des critères du banc, tenu par {@link judgeTime}. */
  readonly tally: { judged: number; skipped: number };
  /** Pour une ligne de mesure : « machine libre (temps refusé : page 0 %, serveur 1 % ; image témoin 90 ms) ». */
  readonly text: string;
}

export interface IMachineWitness {
  /** L'instant présent, à garder pour {@link IMachineWitness.since} ; lance la sonde de décodage. */
  mark(): Promise<IMachineMark>;
  /** Ce que la machine a refusé depuis `from`. */
  since(from: IMachineMark): Promise<IMachineLoad>;
  close(): Promise<void>;
}

const PAGE = `
(() => {
  const source = "let late = 0, last = performance.now();" +
    "setInterval(() => { const now = performance.now(); const d = now - last - ${PERIOD_MS}; if (d > ${SLACK_MS}) late += d; last = now; }, ${PERIOD_MS});" +
    "onmessage = () => postMessage({ late, now: performance.now() });";
  const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
  globalThis.machineWitness = {
    read: () => new Promise((resolve) => {
      worker.onmessage = (e) => resolve(e.data);
      worker.postMessage(0);
    }),
    close: () => { worker.terminate(); return true; },
    // La sonde : le fichier témoin par une <video> nue, jusqu'à sa première image.
    probe: (b64, patience) => new Promise((resolve, reject) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const src = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
      const video = document.createElement("video");
      const t0 = performance.now();
      const done = (ms, error) => {
        clearTimeout(timer); video.remove(); URL.revokeObjectURL(src);
        if (error) reject(new Error(error)); else resolve(ms);
      };
      const timer = setTimeout(() => done(patience), patience);
      video.muted = true; video.playsInline = true; video.width = 32; video.height = 18;
      video.requestVideoFrameCallback(() => done(performance.now() - t0));
      video.addEventListener("error", () => done(0, "sonde de décodage : " + (video.error?.message ?? "erreur")));
      video.src = src;
      document.body.append(video);
      video.play().catch(() => {});
    }),
  };
  return true;
})()
`;

/**
 * Le fichier témoin de la sonde, écrit par ffmpeg (≈ 10 Ko), en base64 ;
 * `null` sans ffmpeg sur la machine (un banc qui n'en a pas besoin ne
 * l'exige pas pour son témoin : il garde les deux horloges).
 */
function probeFile(): string | null {
  const dir = mkdtempSync(join(tmpdir(), "nodefony-witness-"));
  try {
    const out = join(dir, "probe.mp4");
    execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=320x180:rate=25",
        "-t",
        "0.5",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        out,
      ],
      { stdio: "ignore" },
    );
    return readFileSync(out).toString("base64");
  } catch (e) {
    if ((e as { readonly code?: unknown }).code === "ENOENT") return null;
    throw e;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Pose les témoins ; `chrome` : la page du banc, déjà ouverte. ffmpeg écrit
 * le fichier témoin (les bancs qui s'en servent l'exigent déjà).
 */
export async function watchMachine(
  chrome: IHeadlessChrome,
  bench: string,
): Promise<IMachineWitness> {
  const tally = { judged: 0, skipped: 0 };
  await chrome.evaluate<boolean>(PAGE);
  const file = probeFile();
  const probe = JSON.stringify(file);
  const clock = nodeClock();
  const probed = (): Promise<number> =>
    file === null
      ? Promise.resolve(0)
      : chrome.evaluate<number>(
          `machineWitness.probe(${probe}, ${PROBE_PATIENCE_MS})`,
          PROBE_PATIENCE_MS + 10_000,
        );
  const clocks = async (): Promise<Omit<IMachineMark, "probeMs">> => {
    const page = await chrome.evaluate<{ late: number; now: number }>(
      "machineWitness.read()",
    );
    const node = clock.read();
    return {
      pageLate: page.late,
      pageNow: page.now,
      nodeLate: node.late,
      nodeNow: node.now,
    };
  };
  return {
    // La sonde d'abord : la fenêtre des horloges commence après elle.
    async mark() {
      const probeMs = await probed();
      return { ...(await clocks()), probeMs };
    },
    async since(from) {
      // Les horloges d'abord : la fenêtre finit avant la seconde sonde.
      const to = await clocks();
      // Le navigateur seul, au début ET à la fin de la fenêtre : le pire des deux.
      const probeMs = Math.max(from.probeMs, await probed());
      const share = refusedShare;
      const page = share(
        to.pageLate - from.pageLate,
        to.pageNow - from.pageNow,
      );
      const node = share(
        to.nodeLate - from.nodeLate,
        to.nodeNow - from.nodeNow,
      );
      const starved =
        Math.max(page, node) > STARVED_SHARE || probeMs > PROBE_BUSY_MS;
      const pct = (x: number): string => `${(x * 100).toFixed(0)} %`;
      return {
        page,
        node,
        probeMs,
        starved,
        tally,
        text: `machine ${starved ? "SATURÉE" : "libre"} (temps refusé : page ${pct(page)}, serveur ${pct(node)} ; ${file === null ? "sans image témoin, ffmpeg absent" : `image témoin ${probeMs.toFixed(0)} ms`})`,
      };
    },
    async close() {
      clock.stop();
      // Le résumé du banc : un critère non jugé n'est jamais un vert muet,
      // et une relance de Chrome au lancement y est TOUJOURS écrite.
      const summary = benchSummary(bench, tally, chrome.launch.text);
      if (summary !== null)
        (summary.warn ? console.warn : console.log)(summary.text);
      await chrome
        .evaluate<boolean>("machineWitness.close()")
        .catch(() => false);
    },
  };
}

/**
 * La ligne de résumé d'un banc ; `null` : rien à dire (aucun critère de
 * temps réel, aucune relance). `launch` : `IChromeLaunch.text` — une
 * relance de Chrome au lancement y est toujours écrite, même sans critère.
 */
export function benchSummary(
  bench: string,
  tally: { readonly judged: number; readonly skipped: number },
  launch: string,
): { readonly warn: boolean; readonly text: string } | null {
  const total = tally.judged + tally.skipped;
  const tail = launch === "" ? "" : ` ${launch}.`;
  if (tally.skipped > 0)
    return {
      warn: true,
      text:
        tally.judged === 0
          ? `\n⚠  ${bench} : AUCUN des ${total} critères de temps réel n'a pu être jugé — machine saturée pendant tout le banc. Le vert ne dit rien de ces critères : relancer sur une machine libre.${tail}\n`
          : `\n⚠  ${bench} : ${tally.skipped} critère(s) de temps réel sur ${total} NON JUGÉS (machine saturée), ${tally.judged} tenus.${tail}\n`,
    };
  if (launch !== "")
    return {
      warn: true,
      text: `\n⚠  ${bench} : ${total === 0 ? "aucun critère de temps réel" : `${total} critères de temps réel jugés, machine libre pendant les mesures`}.${tail}\n`,
    };
  return total > 0
    ? {
        warn: false,
        text: `${bench} : ${total} critères de temps réel jugés, machine libre.`,
      }
    : null;
}

/**
 * Tient un critère de temps réel : `ms ≤ limit` si la machine était libre
 * pendant la mesure ; sinon le critère n'est PAS jugé, et c'est dit (une
 * mesure faite sur une machine saturée ne dit rien du code).
 *
 * @returns ce qu'une ligne de mesure doit porter
 */
export function judgeTime(
  what: string,
  ms: number,
  limit: number,
  load: IMachineLoad,
): string {
  if (load.starved) {
    load.tally.skipped++;
    console.warn(
      `\n⚠  ${what} : ${ms.toFixed(0)} ms, critère ≤ ${limit} ms NON JUGÉ — ${load.text}.\n`,
    );
    return `NON JUGÉ, ${load.text}`;
  }
  load.tally.judged++;
  expect(ms, `${what} (${load.text})`).toBeLessThanOrEqual(limit);
  return load.text;
}

/**
 * Tient un critère de temps réel qui n'est pas une durée (un compte de sauts
 * dans un rendu qui tourne, une cadence, un nombre d'images perdues) :
 * `check` porte les `expect`, joués si la machine était libre pendant la
 * mesure ; sinon le critère n'est PAS jugé, et c'est dit, avec la mesure.
 *
 * @param measured - la mesure, pour la ligne d'avertissement (« 3 sauts »)
 * @returns ce qu'une ligne de mesure doit porter
 */
export function judgeLive(
  what: string,
  measured: string,
  load: IMachineLoad,
  check: () => void,
): string {
  if (load.starved) {
    load.tally.skipped++;
    console.warn(
      `\n⚠  ${what} : ${measured}, critère de temps réel NON JUGÉ — ${load.text}.\n`,
    );
    return `NON JUGÉ, ${load.text}`;
  }
  load.tally.judged++;
  check();
  return load.text;
}

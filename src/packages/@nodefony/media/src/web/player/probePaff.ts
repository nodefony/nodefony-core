/**
 * `probePaff` — la capacité PAFF de ce navigateur, par un essai réel (ADR
 * `0035-media-lecteur-generique.md`, a) : une courte séquence en trames séparées (fMP4,
 * servie par l'application, demain par l'assistant serveur) est poussée dans
 * MSE d'une `<video>` hors du document. Une image décodée : `native` ; une
 * erreur, ou rien dans le délai : `none` — le serveur ré-encode.
 *
 * Jamais déduite du nom du navigateur : le jour où Chrome corrige, il passe à
 * la copie sans toucher au serveur. `merged` et `software` se déclarent par
 * l'application tant que leurs essais ne sont pas écrits (réassemblage :
 * bénéfice à mesurer ; décodeur de secours : prototype, f).
 *
 * Le résultat est retenu pour la page : un essai par séquence.
 */
import type { PaffCapability } from "./types";

/** La séquence d'essai : segment d'initialisation, un segment média, et leur type MSE. */
export interface IPaffSample {
  /** Adresse du segment d'initialisation. */
  readonly init: string;
  /** Adresse du segment média. */
  readonly segment: string;
  /** Type MSE, codec compris : `video/mp4; codecs="avc1.640028"`. */
  readonly mime: string;
}

const PROBE_TIMEOUT_MS = 4000;
const POLL_MS = 100;

const verdicts = new Map<string, Promise<PaffCapability>>();

/** La capacité PAFF de ce navigateur, essayée une fois par séquence et par page. */
export function probePaff(
  sample: IPaffSample,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<PaffCapability> {
  const key = `${sample.mime}\n${sample.init}\n${sample.segment}`;
  let verdict = verdicts.get(key);
  if (verdict === undefined) {
    verdict = attempt(sample, timeoutMs).catch(() => "none" as const);
    verdicts.set(key, verdict);
  }
  return verdict;
}

/** Oublie les essais retenus. @internal */
export function forgetPaffProbes(): void {
  verdicts.clear();
}

async function bytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} : ${response.status}`);
  return response.arrayBuffer();
}

function appended(buffer: SourceBuffer, data: ArrayBuffer): Promise<void> {
  return new Promise((resolve, reject) => {
    buffer.addEventListener("updateend", () => resolve(), { once: true });
    buffer.addEventListener("error", () => reject(new Error("append")), {
      once: true,
    });
    buffer.appendBuffer(data);
  });
}

async function attempt(
  sample: IPaffSample,
  timeoutMs: number,
): Promise<PaffCapability> {
  if (
    typeof MediaSource === "undefined" ||
    typeof document === "undefined" ||
    !MediaSource.isTypeSupported(sample.mime)
  )
    return "none";
  const [init, segment] = await Promise.all([
    bytes(sample.init),
    bytes(sample.segment),
  ]);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  const source = new MediaSource();
  const url = URL.createObjectURL(source);
  try {
    video.src = url;
    await new Promise<void>((resolve) =>
      source.addEventListener("sourceopen", () => resolve(), { once: true }),
    );
    const buffer = source.addSourceBuffer(sample.mime);
    await appended(buffer, init);
    await appended(buffer, segment);
    source.endOfStream();
    video.play().catch(() => undefined);
    return await new Promise<PaffCapability>((resolve) => {
      const started = performance.now();
      const poll = (): void => {
        if (video.error !== null) resolve("none");
        else if (video.getVideoPlaybackQuality().totalVideoFrames > 0)
          resolve("native");
        else if (performance.now() - started >= timeoutMs) resolve("none");
        else setTimeout(poll, POLL_MS);
      };
      poll();
    });
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

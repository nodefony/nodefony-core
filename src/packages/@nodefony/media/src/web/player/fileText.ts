/**
 * Les sous-titres d'un FICHIER lu par la `<video>` (ADR `0035-media-lecteur-generique.md`,
 * D7) : le navigateur ne montre pas ceux d'un MP4 (Chrome ignore `tx3g`).
 * Ce module, chargé À LA DEMANDE par le moteur `file` (`import()`), lit les
 * pistes texte par le lecteur MP4 de la lib (`format/mp4/demux`) sur une
 * source HTTP à plages, et pose chaque phrase par l'API standard :
 * `video.addTextTrack(kind, label, langue)` puis `track.addCue(new VTTCue(…))`
 * (HTML, « Timed text tracks » ; W3C WebVTT §9.1).
 *
 * - **En avançant avec la lecture** : les phrases se lisent jusqu'à
 *   `TEXT_AHEAD_S` secondes devant la position, pas tout le fichier à
 *   l'ouverture (un fichier fragmenté de 2 h a des milliers de fragments).
 * - **Un déplacement hors de ce qui est lu** repart de là (`seek` du lecteur
 *   MP4) ; ce qui a déjà été posé reste, sans doublon.
 * - **Les `TextTrack` ne se retirent pas** (HTML n'a pas de
 *   `removeTextTrack`) : à l'arrêt, elles sont vidées et coupées, et un
 *   chargement suivant sur la même `<video>` les reprend (même genre, même
 *   libellé, même langue).
 */
import type { ITextCue, ITextTrack } from "../../format/core/types";
import { Mp4Demuxer, readTextSample } from "../../format/mp4/demux";
import { httpByteSource } from "./httpSource";
import type { IPlayerTextTrack } from "./types";

/** Avance de lecture des phrases sur la position, en secondes (D7 : 30 s proposées, à mesurer). */
export const TEXT_AHEAD_S = 30;

/**
 * Fenêtre du lecteur MP4 pour les sous-titres : 4 Kio. Une phrase pèse
 * quelques dizaines d'octets, au milieu de l'image et du son : la fenêtre
 * par défaut (256 Kio) tirerait 256 Kio de vidéo par phrase. 4 Kio tient le
 * `moof` d'un fragment courant en une requête. Mesuré au banc Chrome
 * (`clientMediaPlayerFileChrome.test.ts`, 12 s, fragments de 1 s) : 16 Kio
 * lisaient 378 Ko du fichier de 522 Ko, 4 Kio 145 Ko, 1 Kio 85 Ko, en autant
 * de requêtes (22-23). Le `moov`, lui, se lit d'une requête à sa taille.
 */
export const TEXT_WINDOW_BYTES = 4096;

/** Le schéma de rôles DASH (DASH-IF IOP Part 9 V5.0.0, §5.1.1). */
const DASH_ROLE = "urn:mpeg:dash:role:2011";

/** Réglages des sous-titres d'un MP4 ouvert tel quel ; remplis par `createFileEngine`. */
export interface IFileTextOptions {
  /**
   * Montrer d'office ces sous-titres (id ou langue) ; `null` : aucun ;
   * `undefined` : la première piste activée du fichier (`tkhd`, ISO/IEC
   * 14496-12 §8.3.2 — le drapeau `default` de `web/capture`), aucune sinon.
   */
  readonly select: string | null | undefined;
  /** Remplace le `fetch` global (jeton, tests). */
  readonly fetch?: typeof fetch | undefined;
  /** Octets de la requête d'ouverture (`httpByteSource`) ; 64 Kio par défaut. */
  readonly headBytes?: number | undefined;
  /** Fabrique d'une phrase ; `new VTTCue(…)` par défaut (absent sous Node). */
  readonly cue?:
    ((start: number, end: number, text: string) => TextTrackCue) | undefined;
  /** Les pistes trouvées, puis à chaque choix : celles de l'état du lecteur. */
  readonly report: (
    list: readonly IPlayerTextTrack[],
    selected: string | null,
  ) => void;
}

/** Les sous-titres d'un MP4 en cours de lecture. Rendu par le module `IFileTextModule`. */
export interface IFileText {
  /** Montre ces sous-titres (`null` : aucun) ; les autres sont coupés. */
  select(id: string | null): void;
  /** Arrête la lecture, vide et coupe les pistes posées. */
  stop(): void;
  /** Se résout quand la lecture des phrases s'arrête (fin, arrêt, échec). */
  readonly done: Promise<void>;
}

/** Les `TextTrack` posées par la lib sur chaque `<video>`, et celles qui servent. */
const POOL = new WeakMap<HTMLVideoElement, TextTrack[]>();
const BUSY = new WeakSet<TextTrack>();

function claim(
  video: HTMLVideoElement,
  kind: TextTrackKind,
  label: string,
  lang: string,
): TextTrack {
  const pool = POOL.get(video) ?? [];
  POOL.set(video, pool);
  let track = pool.find(
    (t) =>
      !BUSY.has(t) &&
      t.kind === kind &&
      t.label === label &&
      t.language === lang,
  );
  if (track === undefined) {
    track = video.addTextTrack(kind, label, lang);
    pool.push(track);
  }
  BUSY.add(track);
  return track;
}

function release(track: TextTrack): void {
  track.mode = "disabled";
  // `cues` est une liste vivante : la copier avant d'en retirer.
  for (const cue of Array.from(track.cues ?? [])) track.removeCue(cue);
  BUSY.delete(track);
}

/**
 * Le texte d'une phrase `tx3g` en texte de phrase WebVTT : `&` et `<` y
 * ouvriraient une entité ou une balise (W3C WebVTT §4.2.2, « WebVTT cue
 * text span »). Une phrase `wvtt` est déjà du texte WebVTT : telle quelle.
 */
const cueText = (track: ITextTrack, cue: ITextCue): string =>
  track.codec === "wvtt"
    ? cue.text
    : cue.text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;");

/** Lit les sous-titres du fichier `url` et les pose sur `video`. */
export function readFileTexts(
  video: HTMLVideoElement,
  url: string,
  options: IFileTextOptions,
): IFileText {
  const abort = new AbortController();
  const signal = abort.signal;
  const made: { readonly id: string; readonly track: TextTrack }[] = [];
  let list: IPlayerTextTrack[] = [];
  let selected: string | null = null;
  let stopped = false;
  /** Réveille la lecture qui attend la position. */
  let wake: (() => void) | null = null;
  /** Un déplacement hors de ce qui est lu : l'instant où repartir. */
  let jump: number | null = null;
  /** Ce qui est lu, en secondes : [début, fin] par passe. */
  const covered: [number, number][] = [];
  const seen = new Set<string>();
  // Lus par fonction : `stopped` et `jump` changent pendant les `await`
  // (événements de la `<video>`, `stop`), ce que l'analyse de flux ignore.
  const halted = (): boolean => stopped;
  const jumped = (): boolean => jump !== null;

  /**
   * Safari pose AUSSI les pistes du fichier (`tx3g`, `wvtt`), et les montre
   * selon les réglages du système : le même sous-titre deux fois, impossible à
   * couper. Les siennes sont éteintes ; celles d'un `<track>` sont à la page.
   */
  const quiet = (): void => {
    if (made.length === 0) return;
    const own = new Set([
      ...(POOL.get(video) ?? []),
      ...Array.from(video.querySelectorAll("track"), (t) => t.track),
    ]);
    for (const t of Array.from(video.textTracks))
      if (
        !own.has(t) &&
        t.kind !== "metadata" &&
        t.kind !== "chapters" &&
        t.mode !== "disabled"
      )
        t.mode = "disabled";
  };
  const show = (idOrLang: string | null): void => {
    const target =
      list.find((t) => t.id === idOrLang) ??
      list.find((t) => t.lang === idOrLang);
    selected = target?.id ?? null;
    for (const m of made)
      m.track.mode = m.id === selected ? "showing" : "disabled";
    quiet();
    options.report(list, selected);
  };
  const onTime = (): void => {
    const t = video.currentTime;
    if (!covered.some(([a, b]) => t >= a && t <= b)) jump = t;
    wake?.();
  };

  const run = async (): Promise<void> => {
    const source = await httpByteSource(url, {
      signal,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.headBytes === undefined
        ? {}
        : { headBytes: options.headBytes }),
    });
    const demuxer = new Mp4Demuxer(source, { windowBytes: TEXT_WINDOW_BYTES });
    const info = await demuxer.open(signal);
    const texts = info.tracks.filter((t): t is ITextTrack => t.kind === "text");
    if (stopped || texts.length === 0) return;
    for (const t of texts) {
      const lang = t.language ?? "";
      const label = t.label ?? (lang === "" ? `#${t.id}` : lang);
      // Le rôle DASH `caption` est une piste `captions` (W3C, « Sourcing
      // In-band Media Resource Tracks », §2.3) ; tout autre, `subtitles`.
      const caption =
        t.role?.scheme === DASH_ROLE && t.role.value === "caption";
      made.push({
        id: String(t.id),
        track: claim(video, caption ? "captions" : "subtitles", label, lang),
      });
      list.push({
        id: String(t.id),
        lang,
        label,
        role: t.role?.value ?? null,
      });
    }
    show(
      options.select === undefined
        ? (texts.find((t) => t.isDefault)?.id.toString() ?? null)
        : options.select,
    );
    const tracks = texts.map((t) => t.id);
    const cue =
      options.cue ??
      ((start: number, end: number, text: string) =>
        new VTTCue(start, end, text));
    let from = 0;
    let head = 0;
    for (;;) {
      if (jump !== null) {
        const t = jump;
        jump = null;
        from = head = await demuxer.seek(t, signal);
      }
      covered.push([from, from]);
      const pass = covered.length - 1;
      let interrupted = false;
      for await (const s of demuxer.samples({ tracks, signal })) {
        const track = texts.find((t) => t.id === s.trackId);
        if (track === undefined) continue;
        for (const c of readTextSample(track, s)) {
          const start = c.startTicks / track.timescale;
          const end = c.endTicks / track.timescale;
          const key = `${track.id} ${c.startTicks} ${c.endTicks} ${c.text}`;
          const target = made.find((m) => m.id === String(track.id));
          if (target === undefined || seen.has(key)) continue;
          seen.add(key);
          target.track.addCue(cue(start, end, cueText(track, c)));
        }
        head = Math.max(
          head,
          ((s.pts ?? 0) + s.durationTicks) / track.timescale,
        );
        covered[pass] = [from, head];
        // Assez d'avance : attendre que la lecture rattrape, ou un déplacement.
        while (
          !halted() &&
          !jumped() &&
          head > video.currentTime + TEXT_AHEAD_S
        )
          await new Promise<void>((resolve) => (wake = resolve));
        if (halted()) return;
        if (jumped()) {
          interrupted = true;
          break;
        }
      }
      if (!interrupted) {
        // Fin du fichier depuis `from` : tout ce qui suit est lu.
        covered[pass] = [from, Infinity];
        while (!halted() && !jumped())
          await new Promise<void>((resolve) => (wake = resolve));
        if (halted()) return;
      }
    }
  };

  const EVENTS = ["timeupdate", "seeking"] as const;
  for (const type of EVENTS) video.addEventListener(type, onTime);
  const LISTS = ["addtrack", "change"] as const;
  for (const type of LISTS) video.textTracks.addEventListener(type, quiet);
  /** Cesse de lire ; ce qui est posé reste. */
  const halt = (): void => {
    stopped = true;
    abort.abort();
    wake?.();
    for (const type of EVENTS) video.removeEventListener(type, onTime);
  };
  const done = run().then(halt, () => {
    // Pas de plage HTTP, pas de CORS, fichier illisible, réseau coupé : la
    // lecture des phrases s'arrête, celles déjà posées restent ; l'image et
    // le son n'en dépendent pas.
    if (!stopped && made.length === 0) options.report([], null);
    halt();
  });
  return {
    select: show,
    stop() {
      halt();
      for (const type of LISTS)
        video.textTracks.removeEventListener(type, quiet);
      for (const m of made.splice(0)) release(m.track);
    },
    done,
  };
}

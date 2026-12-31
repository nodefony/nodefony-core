/** Le code d'un fichier (`file.ts`), chargé à la demande avec le lecteur de conteneurs. */
import type { ChannelLayout } from "../../model/types";
import { openContainerSource } from "../container/source";
import type { IContainerSource } from "../container/source";
import { FADED_MS, pause } from "./fades";
import type { IFileAsk, IFileSource } from "./file";
import { sourceLife } from "./lifecycle";
import { refusalOf } from "./refusal";
import { settleOnAbort } from "./settleOnAbort";
import { SourceError } from "./types";
import type {
  ISourceHost,
  ISourceImage,
  ISourceTrack,
  SourceRefusal,
  SourceTransport,
} from "./types";

/** Ce que le conteneur dit d'une panne ; `null` : elle ne vient pas de lui (lecture des octets). */
const faultOf = (e: Error): string | null =>
  e.name === "FormatError"
    ? "format"
    : e.name === "ContainerSourceError" && "reason" in e
      ? String(e.reason)
      : null;
const REFUSED: ReadonlyMap<string, readonly [SourceRefusal, string]> = new Map([
  ["format", ["format", "fichier illisible"]],
  ["decoder", ["format", "piste refusée par le décodeur"]],
  ["unsupported", ["unsupported", "aucun son lisible ici"]],
  ["limit", ["unsupported", "fichier hors des limites de la lecture"]],
]);
const refused = (e: unknown): SourceError => {
  const known = e instanceof Error ? REFUSED.get(faultOf(e) ?? "") : undefined;
  return known === undefined
    ? refusalOf(e)
    : new SourceError(known[0], known[1], { cause: e });
};

/**
 * L'étiquette RFC 5646 de la langue d'un conteneur : `fra` et `fre` donnent
 * `fr` (ECMA-402, `Intl.getCanonicalLocales`) ; `und` (ISO 639-2) : inconnue.
 */
const tagOf = (language: string | undefined): string | null => {
  if (language === undefined || language === "und") return null;
  try {
    return Intl.getCanonicalLocales(language)[0] ?? null;
  } catch {
    return null;
  }
};

const nameOf = (media: IFileAsk["media"]): string =>
  "name" in media && typeof media.name === "string"
    ? media.name.replace(/\.[^.]+$/u, "")
    : "Fichier";

const imageOf = (src: IContainerSource): ISourceImage | null => {
  const v = src.video;
  return v === null
    ? null
    : {
        width: v.width,
        height: v.height,
        // Le conteneur date chaque image : sa cadence peut varier, il n'en dit pas une.
        frameRate: null,
        mixer: v.image,
        screen: { kind: "feed", feed: v.feed },
        thumbnail: (canvas) => {
          v.thumbnail(canvas);
        },
      };
};

const trackOf = (
  t: IContainerSource["tracks"][number],
  i: number,
): ISourceTrack => {
  const layout: ChannelLayout = t.layout;
  return {
    id: String(t.id),
    label: t.label ?? `Piste ${String(i + 1)}`,
    lang: tagOf(t.language),
    layout,
    node: t.node,
  };
};

export async function openFile(
  ask: IFileAsk,
  host: ISourceHost,
): Promise<IFileSource> {
  let src: IContainerSource;
  try {
    src = await settleOnAbort(
      openContainerSource(ask.media, {
        context: host.context,
        video: true,
        signal: host.signal,
      }),
      host.signal,
      (late) => void late.close(),
    );
  } catch (e) {
    throw refused(e);
  }
  const all = src.tracks.map(trackOf);
  const first = all.at(0);
  if (first === undefined) {
    await src.close();
    throw new SourceError("unsupported", "aucun son lisible ici");
  }

  const life = sourceLife(async () => {
    for (const off of offs) off();
    if (src.state === "playing" || src.state === "waiting") src.pause();
    // Même déjà en pause : son fondu court peut-être encore.
    await pause(FADED_MS);
    await src.close();
  });
  const closed = (): boolean => life.state.phase === "closed";
  const offs = [
    src.on("state", (state) => {
      // `error` : l'événement suivant en dit la cause.
      const phase = state === "waiting" ? "waiting" : "ready";
      if (state !== "error" && phase !== life.state.phase)
        life.become({ phase });
      life.tell("transport");
    }),
    src.on("error", (e) => {
      life.become({
        phase: "lost",
        loss: faultOf(e) === null ? "network" : "format",
      });
    }),
  ];
  // Tombée avant que quiconque écoute.
  if (src.state === "error") life.become({ phase: "lost", loss: "format" });
  const transport: SourceTransport = {
    get state() {
      return src.state;
    },
    get positionS() {
      return src.positionS;
    },
    durationS: src.durationS,
    endS: src.endS,
    get buffered() {
      return src.buffered;
    },
    timeAt: (at) => src.timeAt(at),
    contextTimeAt: (at) => src.contextTimeAt(at),
    // Fermée, elle finit son fondu : rien ne doit le défaire.
    play(at) {
      if (!closed()) src.play(at);
    },
    pause() {
      if (!closed()) src.pause();
    },
    async seek(to) {
      if (closed()) throw new SourceError("aborted", "source fermée");
      const at = await src.seek(to);
      // Le conteneur n'annonce pas un saut : son état peut ne pas changer.
      life.tell("transport");
      return at;
    },
  };
  return {
    id: host.id,
    type: host.type,
    kind: ask.kind ?? "music",
    label: ask.label ?? nameOf(ask.media),
    sound: [first, ...all.slice(1)],
    image: imageOf(src),
    transport,
    content: src,
    get state() {
      return life.state;
    },
    onChange: life.onChange,
    close: life.close,
  };
}

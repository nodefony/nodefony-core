/** Une source à soi : un son calculé. L'exemple du skill (`references/api/web-sources.md`), éprouvé ici. */
import {
  createSources,
  lazyDriver,
  sourceLife,
} from "../src/web/sources/index";
import type {
  IConsoleSource,
  ISourceHost,
  SourcesHost,
  SourceTracks,
} from "../src/web/sources/index";

/** Ce qu'on demande pour l'ouvrir. */
interface IToneAsk {
  readonly hz: number;
}
/** Ce qu'elle a de plus que toute source. */
interface IToneSource extends IConsoleSource {
  readonly hz: number;
}

const openTone = async (
  { hz }: IToneAsk,
  { id, type, context }: ISourceHost,
): Promise<IToneSource> => {
  const node = new OscillatorNode(context, { frequency: hz });
  node.start();
  // Ce que la source tient, rendu une seule fois, à sa fermeture.
  const life = sourceLife(() => {
    node.stop();
    node.disconnect();
  });
  const sound: SourceTracks = [
    { id: "tone", label: "Son", lang: null, layout: "mono", node },
  ];
  return {
    id,
    type,
    label: `${String(hz)} Hz`,
    kind: "music", // réglable ; "broadcast" interdit l'égaliseur
    hz,
    sound,
    image: null,
    transport: null,
    // Un getter : `...life` figerait la phase.
    get state() {
      return life.state;
    },
    onChange: life.onChange,
    close: life.close,
  };
};

/** Les sources de l'application : un type de plus, une ligne de plus. */
export const openSources = (host: SourcesHost) =>
  createSources(host, {
    tone: lazyDriver({
      label: "Sons",
      keyOf: ({ hz }: IToneAsk) => String(hz), // la même demande ne s'ouvre pas deux fois
      offers: async () => [
        { label: "La 440", detail: "mono", ask: { hz: 440 } },
      ],
      // Un gros code va dans son fichier : `(await import("./tone")).openTone`.
      load: async () => openTone,
    }),
  });

/**
 * Le pilote `embed` et ce que l'entrée publique en montre. Ici presque rien :
 * le code de la console (`live.ts`), celui de la scène (`stage.ts`) et chaque
 * fournisseur se chargent à la demande.
 */
import { lazyDriver } from "../lazyDriver";
import { YOUTUBE_RESTRICTIONS } from "./youtubeTerms";
import type { IConsoleSource, ISourceDriver } from "../types";
import type {
  IEmbedAsk,
  IEmbedDriverOptions,
  IEmbedProvider,
  IEmbedProviderEntry,
  IEmbedSource,
  ISourceRestrictions,
} from "./types";
import type { IEmbedStage, IEmbedStageOptions } from "./stage";

/**
 * Le lecteur officiel d'un site comme source : une scène par source, une
 * demande du navigateur par source. `prepare()` charge le pilote ET ses
 * fournisseurs : `open`, dans le geste, reconnaît l'adresse et ouvre la
 * fenêtre sans rien attendre (sinon le navigateur la bloque).
 */
export function embedDriver(
  options: IEmbedDriverOptions,
): ISourceDriver<IEmbedAsk, IEmbedSource> {
  const { providers: entries } = options;
  let providers: readonly IEmbedProvider[] = [];
  return lazyDriver({
    label: options.label ?? "Lecteur embarqué",
    // Le même média sous deux adresses est le même, dès que les fournisseurs sont chargés.
    keyOf: (ask) => {
      for (const [i, p] of providers.entries()) {
        const media = p.parse(ask.url);
        if (media !== null) return `${entries[i]?.name ?? ""}:${media.id}`;
      }
      return ask.url.trim();
    },
    load: async () => {
      const [{ openEmbed }, ...loaded] = await Promise.all([
        import("./live"),
        ...entries.map((p) => p.load()),
      ]);
      providers = loaded;
      return openEmbed(options, loaded);
    },
  });
}

/** Monte la scène dans SA page (celle que `stageUrl` désigne) ; son code se charge ici. */
export const mountEmbedStage = async (
  options: IEmbedStageOptions,
): Promise<IEmbedStage> => (await import("./stage")).mountStage(options);

/** Le fournisseur YouTube (IFrame Player API), chargé à la demande. */
export const youtubeEmbed: IEmbedProviderEntry = {
  name: "youtube",
  label: "YouTube",
  restrictions: YOUTUBE_RESTRICTIONS,
  load: async () => (await import("./youtube")).youtube,
};

/**
 * Ce navigateur capture-t-il un onglet AVEC son son ? Seuls ceux qui savent
 * couper le son local de l'onglet capturé (W3C Screen Capture,
 * `suppressLocalAudioPlayback`) rendent ce son : Chrome et Edge sur
 * ordinateur. Faux : le pilote refuse (`unsupported`), autant ne pas l'offrir.
 */
export const embedSupported = (): boolean => {
  // Sans `mediaDevices` : page non sûre (HTTP hors localhost).
  if (typeof navigator === "undefined" || !("mediaDevices" in navigator))
    return false;
  const media = navigator.mediaDevices;
  return (
    "getDisplayMedia" in media &&
    "suppressLocalAudioPlayback" in media.getSupportedConstraints()
  );
};

/** Ce qu'une source déclare interdit par les conditions de son site ; `null` : rien. */
export const restrictionsOf = (
  source: IConsoleSource,
): ISourceRestrictions | null =>
  "restrictions" in source && isRestrictions(source.restrictions)
    ? source.restrictions
    : null;
const isRestrictions = (v: unknown): v is ISourceRestrictions =>
  typeof v === "object" && v !== null && "noRecording" in v && "terms" in v;

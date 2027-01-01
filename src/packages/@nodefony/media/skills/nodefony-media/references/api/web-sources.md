# API — `@nodefony/media/web/sources`

> navigateur seul (Web Audio). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## `@nodefony/media/web/sources` — les sources de la console (navigateur)

Navigateur seul (ADR média, D26). Une source est un OBJET (son, image, lecture, état),
un type de source est un PILOTE, et un registre les ouvre toutes de la même façon. Le code de chaque
pilote se charge à la demande. Budget : 5 Ko gzip (4,64 Ko mesurés, 2026-12-22).

```ts
import type { IAudioGraph, IConsole } from "@nodefony/media/web";
import {
  createSources,
  httpStreamDriver,
  isSourceError,
  micDriver,
  openStrip,
  type IHttpStreamAsk,
} from "@nodefony/media/web/sources";

async function wireSources(
  graph: IAudioGraph, // `media.audio.engine.graph`, après `unlock()`
  desk: IConsole,
  button: HTMLButtonElement,
  stations: readonly IHttpStreamAsk[], // { url, label }
): Promise<void> {
  const sources = createSources(
    {
      context: graph.context,
      element: (element, transport) =>
        graph.elementNode({ element, transport }),
      input: (input) => graph.inputNode(input),
    },
    {
      radio: httpStreamDriver({
        label: "Radios",
        offers: async () =>
          stations.map((ask) => ({ label: ask.label, detail: "", ask })),
      }),
      mic: micDriver("Micros"),
    },
  );

  await sources.types.radio.prepare(); // à l'ouverture du choix, AVANT le geste
  button.onclick = async () => {
    const [first, second] = stations;
    if (first === undefined || second === undefined) return;
    try {
      const radio = await sources.types.radio.open(first); // DANS le geste
      const strip = openStrip(desk, "radio", { source: radio }, { sources });
      await radio.load(second); // même source, autre adresse, en fondu
      const mic = await sources.types.mic.open({});
      await strip.setInput({ source: mic }, { closed: true }); // une autre source, même tranche
    } catch (e) {
      if (isSourceError(e))
        console.warn(e.reason); // le code seul est du contrat
      else throw e;
    }
  };
}
```

### Le registre et la source

| Export                                                               | Ce que c'est                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createSources(host, drivers)` → `ISources`                          | `types` (une étagère par type : `label`, `room()`, `offers`, `onOffers(fn)` (la liste a changé : la redemander), `prepare()`, `holder(ask)`, `open(ask, signal?)`), `list`, `opening` (`id`, `type`, `cancel()`), `hold(source, who)`, `holders(source)`, `onChange(fn)`, `close()`. Il COMPTE qui tient une source, il n'en ferme aucune |
| `IConsoleSource`                                                     | `id`, `type`, `label`, `kind` (fixe), `sound` (pistes, ou `null`), `image` (`mixer`, `screen`, `thumbnail`, ou `null`), `transport` (un fichier, ou `null`), `state`, `onChange(fn)`, `close()`                                                                                                                                           |
| `state.phase`                                                        | `ready`, `waiting`, `lost` (`loss` : `gone`, `network`, `format`, `origin`), `closed`. Perdue, une source en direct ou un appareil se reprend seul                                                                                                                                                                                        |
| `onChange(fact)`                                                     | `state`, `label`, `sound`, `image`, `transport`, `settings`, `stream` : ce qu'il faut relire                                                                                                                                                                                                                                              |
| `ITunable` : `settings`, `tune(patch)` ; `IReloadable` : `load(ask)` | régler à chaud ; changer de matière dans la MÊME source. Rendent `applied` ou `superseded` (la dernière demande gagne)                                                                                                                                                                                                                    |
| `SourceError` (`reason`), `isSourceError(e)`                         | `denied`, `missing`, `limit`, `busy` (déjà ouverte : `holder(ask)` la rend), `unsupported`, `format`, `network`, `aborted`, `failed`                                                                                                                                                                                                      |

Les listes de mots peuvent s'allonger : garder un cas par défaut.

### Les pilotes

| Pilote                                                    | La demande                                           | Ce que sa source ajoute                                                                                                                   |
| --------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `httpStreamDriver({ label?, offers?, sound? })`           | `{ url, label, kind? }` ; `broadcast` par défaut     | un son sans fin (radio) : `load`. `sound` : `auto`, `element`, `decode` (AAC en ADTS et MP3 décodés par la lib ; choisi seul sous WebKit) |
| `hlsDriver({ label?, offers?, sound?, entry?, player? })` | `{ url, label, kind? }` ; `music` par défaut         | un flux HLS (RFC 8216), image et son : `variants`, `audioRenditions`, `playlistType`, `endList` ; `tune({ variant, audio })`              |
| `micDriver(label?)`                                       | `{ label?, kind?, layout?, settings? }`              | `track` ; `tune({ device, echoCancellation, noiseSuppression, autoGainControl })`                                                         |
| `cameraDriver(label?)`                                    | `{ label?, kind?, settings? }`                       | l'image et son micro : `soundRefusal`, `micTrack` ; `tune({ device, sound, width, height, frameRate })`                                   |
| `shareDriver(label?)`                                     | `{ label?, kind?, sound? }`                          | `surface`. Arrêté par la personne, il est FERMÉ                                                                                           |
| `fileDriver(label?)`                                      | `{ media, label?, kind? }` (`Blob` ou `IByteSource`) | `transport` (lecture, pause, saut), `content` ; une piste de source par piste son                                                         |
| `barsDriver`, `plugeDriver`, `noiseDriver`                | tout est facultatif                                  | mire et son d'alignement, PLUGE (sans son), bruit rose ou blanc                                                                           |

- **Un pilote à soi** : `lazyDriver({ label, load, keyOf?, room?, offers?, onOffers? })` ; dedans,
  `sourceLife(undo)` tient l'état et la fermeture, `settleOnAbort` rend ce que le navigateur donne
  trop tard.
- **Un fournisseur au-dessus du HLS** (les chaînes d'un boîtier) COMPOSE : `hlsParts(options)` rend
  `openHls(ask, host)` → `{ source, load }` et `extendSource`. La norme reste dans la lib, le
  fournisseur dans l'application.

### Le lecteur embarqué d'un site : le pilote `embed`

Le lecteur OFFICIEL d'un site (YouTube) comme source : image et son dans une tranche (ADR
média, D28). Il vit seul dans une page de l'application, la SCÈNE, ouverte dans une
fenêtre à part ; cette page capture son propre onglet. Rien n'est extrait du site. Chrome et Edge
sur ordinateur.

```ts
import {
  createSources,
  embedDriver,
  embedSupported,
  mountEmbedStage,
  restrictionsOf,
  youtubeEmbed,
  type SourcesHost,
} from "@nodefony/media/web/sources";

// La console : un type de source de plus.
async function wireEmbed(
  host: SourcesHost,
  button: HTMLButtonElement,
  url: string,
): Promise<void> {
  const sources = createSources(host, {
    video: embedDriver({ stageUrl: "/stage", providers: [youtubeEmbed] }),
  });
  if (embedSupported()) await sources.types.video.prepare(); // AVANT le geste
  button.onclick = async () => {
    const source = await sources.types.video.open({ url }); // DANS le geste : ouvre la scène
    source.controls.pause?.(); // `null` : ce lecteur ne sait pas
    if (restrictionsOf(source)?.noRecording === true) button.disabled = true; // pas de prise
  };
}

// La page de scène (`/stage`, même origine), rien d'autre dedans :
export const mountStage = () => mountEmbedStage({ providers: [youtubeEmbed] });
```

| Export                                                          | Ce que c'est                                                                                                                                                                                                                                             |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `embedDriver({ stageUrl, providers, label?, stageTimeoutMs? })` | le pilote. Demande : `{ url, label?, kind? }`. `prepare()` charge aussi les fournisseurs : sans lui, `open` ne part pas dans le geste et la fenêtre est bloquée                                                                                          |
| `IEmbedSource`                                                  | une tranche image + son : `provider`, `media`, `status` (`state`, `positionS`, `durationS`, `live`, `title`, `ad` ; `null` : le lecteur ne le dit pas), `controls` (`play`, `pause`, `seek`, chacun ou `null`), `fault`, `restrictions`, `load({ url })` |
| `mountEmbedStage({ providers, root?, texts? })`                 | monte la scène dans SA page ; rend `close()`. Les mêmes fournisseurs que le pilote                                                                                                                                                                       |
| `youtubeEmbed`                                                  | le fournisseur YouTube (IFrame Player API). Adresses : `watch?v=`, `youtu.be/`, `/live/`, `/shorts/`, `/embed/`, début `t=`                                                                                                                              |
| `restrictionsOf(source)` → `ISourceRestrictions` ou `null`      | ce que les conditions du site interdisent : `noRecording`, `noRebroadcast`, `noProcessing`, `holder`, `terms`. La source DÉCLARE, l'application décide                                                                                                   |
| `embedSupported()`                                              | ce navigateur capture un onglet avec son son                                                                                                                                                                                                             |

- **Les refus** : `reason`, et `detail` plus fin — `address` (`missing`), `browser`
  (`unsupported`), `blocked`, `declined`, `surface` (`denied`), `closed` (`aborted`), `silent`
  (`failed`). Ouverte : une erreur du lecteur la met en `lost` (`fault.code` est le code du site) ;
  le partage arrêté ou la scène fermée la FERMENT.
- **`noProcessing`** fait naître la source en `broadcast`, quoi qu'on demande.
- **Un autre site** : une fiche `IEmbedProviderEntry` (`name`, `label`, `restrictions`, `load`) et
  son code `IEmbedProvider` (`parse(url)`, `mount(media, box, tell)` → `IEmbedPlayer`,
  `frameOrigins`, `minSize`). Ce que son lecteur ne sait pas vaut `null`. Ni le pilote ni la scène
  ne changent.
- **La page de scène** autorise en cadre les `frameOrigins` de ses fournisseurs, et rien d'autre
  (`frame-src`).

### Une source à soi, dans l'application

L'application écrit un pilote et le range dans SA table ; rien à toucher dans la lib. Une source qui
parle déjà une norme (HTTP, HLS) n'en a pas besoin : donner ses adresses à `httpStreamDriver` ou
`hlsDriver` par `offers`. Cet exemple est compilé et éprouvé (`tests/clientMediaExampleSource.test.ts`).

```ts
/** Une source à soi : un son calculé. L'exemple du skill (`references/api/web-sources.md`), éprouvé ici. */
import {
  createSources,
  lazyDriver,
  sourceLife,
} from "@nodefony/media/web/sources";
import type {
  IConsoleSource,
  ISourceHost,
  SourcesHost,
  SourceTracks,
} from "@nodefony/media/web/sources";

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
```

Ensuite `sources.types.tone.open({ hz: 440 })` est typé, et la tranche se branche comme toute autre :
`openStrip(desk, "tone", { source })`. L'écran de choix est à l'application : `label`, `offers`, `room`
lui donnent de quoi l'écrire.

### La tranche : `openStrip`

`openStrip(desk, id, input, { sources?, closed?, after? })` → `ISourceStrip` : `channel` (la tranche
de la console EN SERVICE), `input`, `track`, `label`, `setInput(input | null, { closed? })`,
`onChange(fn)`, `close()`. `input` est `{ source, track? }`, ou `{ expects: { kind, layout } }` pour une
tranche vide.

- Même `kind`, même disposition : fondu de 30 ms, la tranche n'est pas touchée. Sinon elle est
  refaite, avec un silence d'environ 0,2 s ; les réglages interdits sont retenus et reviennent.
- Après un fait `channel`, reprendre `strip.channel` : l'ancienne poignée n'est plus en service.
- Une tranche ouverte par `desk.addChannel`, sans `openStrip`, à refaire sous un autre `kind` :
  `const memory = channelMemory(desk, id)` (`IChannelMemory`), gardée d'une fois à l'autre ;
  `memory.keep(channel)`, `removeChannel`, `addChannel`, puis `memory.restore(channel)`. Tout revient
  (gain, égaliseur, envois, LFE, ducking, place, diffusion, bus, solo) ; ce que le type interdit
  attend le suivant. `memory.forget()` quand la tranche part. Les inserts n'y sont pas.

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/web/sources`

| Export                     | Nature    | Ce que c'est                                                                                       |
| -------------------------- | --------- | -------------------------------------------------------------------------------------------------- |
| `DriverAsk`                | type      | La demande qu'un pilote `D` attend                                                                 |
| `BarsSound`                | type      | Le son d'alignement de la mire                                                                     |
| `CameraSound`              | type      | Le son d'une caméra                                                                                |
| `EmbedControls`            | type      | Les ordres au lecteur, depuis la console                                                           |
| `EmbedPlayerEvent`         | type      | Ce que le lecteur annonce à la scène.                                                              |
| `EmbedPlayerState`         | type      | L'état d'un lecteur embarqué, ramené à cinq mots communs à tous les sites.                         |
| `EmbedRefusal`             | type      | Pourquoi l'ouverture est refusée, plus finement que `reason`                                       |
| `FileContent`              | type      | Ce que le conteneur dit du fichier                                                                 |
| `IAnySourceDriver`         | interface | Un pilote quelconque                                                                               |
| `IBarsAsk`                 | interface | Ce qu'on demande pour ouvrir une mire.                                                             |
| `IBarsSettings`            | interface | Les réglages d'une mire et de son son.                                                             |
| `IBarsSource`              | interface | Une mire de barres et son son d'alignement, réglables à chaud (`tune`).                            |
| `ICameraAsk`               | interface | Ce qu'on demande pour ouvrir une caméra.                                                           |
| `ICameraSettings`          | interface | Les réglages d'une caméra.                                                                         |
| `ICameraSource`            | interface | Une caméra ouverte, avec ou sans son micro                                                         |
| `IChannelInput`            | interface | L'entrée d'une tranche                                                                             |
| `IEmbedAsk`                | interface | Ce qu'on demande pour embarquer un média.                                                          |
| `IEmbedDriverOptions`      | interface | Réglages de `embedDriver`.                                                                         |
| `IEmbedFault`              | interface | Une erreur du lecteur, avec le code du site tel quel.                                              |
| `IEmbedMedia`              | interface | Ce qu'une adresse désigne chez un fournisseur.                                                     |
| `IEmbedStage`              | interface | La scène montée.                                                                                   |
| `IEmbedStageOptions`       | interface | Réglages de `mountEmbedStage`, dans la page de la scène.                                           |
| `IEmbedStageTexts`         | interface | Les textes de la scène, montrés à la personne.                                                     |
| `IEmbedStatus`             | interface | Ce que le lecteur dit de lui.                                                                      |
| `IEmptyChannelSpec`        | interface | Une tranche VIDE dit ce qu'elle attend                                                             |
| `IFileAsk`                 | interface | Ce qu'on demande pour lire un fichier.                                                             |
| `IFileSource`              | interface | Un fichier ouvert : une piste de la source par piste son, l'image s'il en a une, et son transport. |
| `IHlsAddress`              | interface | Une liste HLS et son nom.                                                                          |
| `IHlsAsk`                  | interface | Ce qu'on demande pour ouvrir un flux HLS.                                                          |
| `IHlsAudioRendition`       | interface | Un rendu son (RFC 8216 §4.3.4.1, `EXT-X-MEDIA`, `TYPE=AUDIO`).                                     |
| `IHlsDriverOptions`        | interface | Réglages de {@link hlsDriver}.                                                                     |
| `IHlsHandle`               | interface | La source, et de quoi lui donner une autre liste                                                   |
| `IHlsOptions`              | interface | Ce que l'application règle du lecteur, pour toutes les sources de ce type.                         |
| `IHlsParts`                | interface | Ce que rend {@link hlsParts}.                                                                      |
| `IHlsSettings`             | interface | La qualité et le rendu son choisis.                                                                |
| `IHlsSource`               | interface | Une source HLS : ce que dit la norme, et rien d'un fournisseur.                                    |
| `IHlsVariant`              | interface | Une variante (RFC 8216 §4.3.4.2, `EXT-X-STREAM-INF`).                                              |
| `IHttpStreamAddress`       | interface | Un flux et son nom.                                                                                |
| `IHttpStreamDriverOptions` | interface | Réglages de {@link httpStreamDriver}.                                                              |
| `IHttpStreamOptions`       | interface | Comment lire ces flux.                                                                             |
| `IHttpStreamSource`        | interface | Un flux en direct. Perdu, il se reprend tout seul (`lost`, puis `ready`).                          |
| `ILazyDriver`              | interface | Ce qu'il faut à {@link lazyDriver} pour faire un pilote dont le code se charge à la demande.       |
| `IMicAsk`                  | interface | Ce qu'on demande pour ouvrir un micro (`sources.types.mic.open`).                                  |
| `IMicSettings`             | interface | Les réglages d'un micro, nommés comme la norme (Media Capture, `MediaTrackConstraints`).           |
| `IMicSource`               | interface | Un micro ouvert, dont l'appareil et les traitements se changent à chaud (`tune`).                  |
| `INoiseAsk`                | interface | Ce qu'on demande pour ouvrir un bruit.                                                             |
| `INoiseSettings`           | interface | Les réglages d'un bruit.                                                                           |
| `INoiseSource`             | interface | Un bruit de réglage, sans image, réglable à chaud (`tune`).                                        |
| `IPlugeAsk`                | interface | Ce qu'on demande pour ouvrir un PLUGE.                                                             |
| `IPlugeSource`             | interface | Le PLUGE (UIT-R BT.814-4)                                                                          |
| `IShareAsk`                | interface | Ce qu'on demande pour partager un écran, une fenêtre ou un onglet                                  |
| `IShareSource`             | interface | Un partage arrêté par la personne ou le navigateur est FERMÉ                                       |
| `ISourceDriver`            | interface | Un type de source. Le `type` d'une source reste `string` dans son interface                        |
| `ISourceImage`             | interface | L'image, sous les trois formes que la console emploie                                              |
| `ISourceLife`              | interface | Le cycle de vie d'une source, à étaler dans l'objet qu'un pilote rend                              |
| `ISourceOffer`             | interface | Une source proposée au choix                                                                       |
| `ISourceShelf`             | interface | Ce qu'on fait d'UN type de source.                                                                 |
| `ISourceTrack`             | interface | Une piste son. Son nœud est STABLE tant que sa disposition ne change pas.                          |
| `IStripOptions`            | interface | Comment ouvrir une tranche à source.                                                               |
| `DriverSource`             | type      | La source que rend un pilote `D`                                                                   |
| `SourceDrivers`            | type      | Les pilotes d'une application, chacun sous le nom de son type                                      |
| `SourceFact`               | type      | Ce qui a changé dans une source, à relire                                                          |
| `SourceLoss`               | type      | Pourquoi une source OUVERTE s'est perdue.                                                          |
| `SourceRefusal`            | type      | Pourquoi une source ne s'ouvre pas (D11)                                                           |
| `SourceState`              | type      | La phase d'une source                                                                              |
| `SourceTransport`          | type      | La lecture d'un fichier                                                                            |
| `StripFact`                | type      | Ce qui a changé : `input`, la source ou sa piste (à relire                                         |

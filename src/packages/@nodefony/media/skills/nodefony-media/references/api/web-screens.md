# API — `@nodefony/media/web/screens`

> navigateur seul (DOM, WebCodecs). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## `@nodefony/media/web/screens` — l'image et le son vers un écran (DOM, WebCodecs)

Navigateur seul (ADR média, D25, étape 4) : l'antenne, le PRÊT ou l'image d'une
tranche en plein écran sur un écran choisi (USB-C, HDMI), avec son son ; un multiview ; une grille
posable dans une page. Entrée à part, à charger À LA DEMANDE : `@nodefony/media/web` n'en porte
rien. Budget : 5 Ko gzip (4,22 Ko mesurés, 2026-12-22).

```ts
import type { IConsole } from "@nodefony/media/web";
import type { IMixer } from "@nodefony/media/web/mixer";
import type { IScreens } from "@nodefony/media/web/screens";

// DANS un geste : demande la permission « window-management ».
async function openProgramScreen(
  mixer: IMixer,
  desk: IConsole,
  sinkId: string, // l'appareil audio de l'écran (`listAudioDevices("audiooutput")`)
): Promise<IScreens> {
  const { openScreens } = await import("@nodefony/media/web/screens");
  const screens = await openScreens();
  const hdmi = screens.list.find((s) => !s.current);
  const sound = desk.addOutput("hdmi", {
    source: "master",
    destination: { kind: "stream" },
    format: "stereo",
  });
  const out = screens.output({
    id: "program",
    label: "ANTENNE",
    // Sans `screen`, la fenêtre s'ouvre où le navigateur veut, avec la consigne.
    ...(hdmi === undefined ? {} : { screen: hdmi }),
    image: { kind: "feed", feed: mixer.output },
    sound: { output: sound, sinkId }, // une sortie de la console
  });
  out.on(() => console.log(out.state, out.hint, out.lost, out.sound?.error));
  out.calibrate(+35); // l'écart son − image MESURÉ à l'écran (ms) ; pose le retard du son
  console.log(out.sync); // { delayMs, residualMs, verdict: "in" | "audio-early" | "audio-late", imageDelayMs }
  return screens; // à la fin : screens.close() ferme toutes les fenêtres, rend tout
}
```

| Export                                                                                | Ce que c'est                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openScreens({ host?, texts? })` → `IScreens`                                         | `placement` (la lib ouvre-t-elle chaque fenêtre SUR son écran), `placementFault` (`unsupported` : pas de Window Management ; `denied` : permission refusée ; `null`), `list` (`IScreenInfo` : `id`, `label`, `left`, `top`, `width`, `height`, `isPrimary`, `isInternal`, `current`), `outputs`, `output(spec)`, `multiview(spec)`, `on(fn)` (écran branché ou débranché), `close()`         |
| `screens.output({ id, label?, screen?, image, sound? })` → `IScreenOutput`            | UNE image en plein écran et son son ; `image`, `via` (`stream` : aucun dessin de la lib ; `canvas` ; `element`), `setImage(image \| null)` (refusée, l'ancienne reste), `sound`, `showMosaic({ tiles, columns? })` → `IMosaic` (la MÊME fenêtre passe en mosaïque : plein écran, son et calage restent ; `setImage` en revient), `mosaic`, `setSound(spec \| null)`, `calibrate(ms)`, `sync` |
| `screens.multiview({ id, label?, screen?, tiles, columns? })` → `IMultiview`          | une mosaïque dans UNE fenêtre : `tiles`, `setTile({ id, label, image })`, `removeTile(id)`, `tally(id, "program" \| "preview" \| null)`, `via(id)`                                                                                                                                                                                                                                           |
| toute sortie (`IScreenWindow`)                                                        | `id`, `label`, `screen`, `placed`, `state` (`open`, `fullscreen`, `closed`), `hint` (`click`, `drag`, `null` : la consigne affichée dans la fenêtre), `lost` (l'écran visé a disparu), `stats` (`frames`, `draws`, `skipped`), `fullscreen()` (dans un geste), `on(fn)`, `close()`                                                                                                           |
| `ScreenImage`                                                                         | `{ kind: "feed", feed }` (un `IFrameFeed`), `{ kind: "track", track }` (une piste vidéo), `{ kind: "video", element }` (une `<video>`)                                                                                                                                                                                                                                                       |
| `followPreview(output, mixer, imageOf)`                                               | le PRÊT sur un écran : la sortie montre l'image de la source PRÊTE et la suit ; `imageOf(id)` rend sa `ScreenImage` ; rend de quoi arrêter. L'image de la SOURCE, sans titres                                                                                                                                                                                                                |
| `mountGrid(conteneur, { tiles?, columns?, stats? })` → `IGrid`                        | la grille seule, dans N'IMPORTE QUEL élément (une page, une fenêtre) : `el`, `tiles`, `stats`, `setTile({ id, label?, image })`, `removeTile(id)`, `columns(n \| null)`, `tally(id, nom \| null)`, `via(id)`, `unmount()`                                                                                                                                                                    |
| `alignDelay(retardPrésent, écartMesuré, max?)`, `residualOf(…)`, `judgeAvSync(écart)` | le calage, en calcul pur (`IAvSync`) ; `R37_EARLY_MS` (40), `R37_LATE_MS` (60), `SYNC_DELAY_MAX_MS` (1 000)                                                                                                                                                                                                                                                                                  |
| `ScreenError` (`reason`)                                                              | `blocked` (fenêtre non ouverte), `duplicate`, `unsupported` (pas de `setSinkId`, pas de flux, pas de canvas 2D, conteneur hors de toute fenêtre), `closed`. Une sortie refusée ne laisse rien                                                                                                                                                                                                |
| `SCREEN_TEXTS`, `IScreenTexts`                                                        | les deux consignes (`click`, `drag`), remplaçables par `openScreens({ texts })`                                                                                                                                                                                                                                                                                                              |

### Toute tranche à image va sur un écran

Chaque sorte de source a sa forme de `ScreenImage`, sans passer par l'antenne (D25, étape 4,
décision 3). Toutes vont dans `screens.output`, une case de `multiview` ou de `mountGrid`.

| La source                                                            | Son image pour un écran                                                                 | Ce que la lib fait par image                                                               |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| l'antenne                                                            | `{ kind: "feed", feed: mixer.output }`                                                  | un dessin (canvas 2D de la fenêtre) par image neuve                                        |
| une webcam, un partage d'écran, un participant                       | `{ kind: "track", track }`                                                              | RIEN : une `<video>` de la fenêtre, composée par le navigateur                             |
| une `<video>` (un direct, un fichier joué par elle)                  | `{ kind: "video", element }`                                                            | rien là où `captureStream()` existe ; sinon un dessin par image montrée                    |
| un fichier lu par la lib (`openContainerSource(…, { video: true })`) | `{ kind: "feed", feed: source.video.feed }`                                             | un dessin par image MONTRÉE, à son instant sur l'horloge du son                            |
| une mire, un PLUGE, une amorce                                       | `{ kind: "feed", feed: await generatedFeed(colorBarsSource(look), { width, height }) }` | mire et PLUGE : UN dessin, puis rien ; amorce : un dessin par seconde, le flash et le noir |

```ts
import {
  colorBarsSource,
  countdownSource,
  generatedFeed,
  type IFrameFeed,
  type IMixer,
} from "@nodefony/media/web/mixer";
import type { IScreens } from "@nodefony/media/web/screens";

async function showAlone(
  screens: IScreens,
  mixer: IMixer,
  fileFeed: IFrameFeed, // `source.video.feed` d'un fichier (`openContainerSource`, `video: true`)
  zero: number, // le temps de régie (s) du 0 de l'amorce
): Promise<void> {
  // L'image d'un fichier, seule sur un écran : le fichier n'a pas besoin d'être dans le mélangeur.
  screens.output({ id: "clip", image: { kind: "feed", feed: fileFeed } });

  // La mire seule : faite dans la page, à FERMER.
  const bars = await generatedFeed(colorBarsSource(), {
    width: 1920,
    height: 1080,
  });
  const lineup = screens.output({
    id: "bars",
    image: { kind: "feed", feed: bars },
  });
  lineup.close();
  bars.close();

  // L'amorce lancée : `now` est le temps de régie (s) qui situe son 0.
  const leader = await generatedFeed(
    countdownSource({ zeroS: zero, ident: "Item 3" }),
    {
      fps: 25,
      now: mixer.now,
    },
  );
  screens.output({ id: "leader", image: { kind: "feed", feed: leader } });
}
```

- **`source.video.feed`** (`IContainerVideo`, `@nodefony/media/web/container`) : un `IFrameFeed`.
  Chaque abonné reçoit une copie de la POIGNÉE (`clone()`, mêmes points) de chaque image
  montrée, et la FERME ; il reçoit d'abord l'image tenue (un fichier en pause montre la sienne ;
  un saut à l'arrêt en donne UNE, l'exacte). Sans abonné, rien. Le mélangeur n'en sait rien :
  `video.image` et `video.feed` vivent côte à côte.
- **`generatedFeed(source, { width?, height?, fps?, now? })`** → `IGeneratedFeed` (un
  `IFrameFeed`, plus `failed` et `close()`). Taille paire (4:2:0), 1920 × 1080 par défaut.
  Le code est celui de la mire du mélangeur, chargé à la demande dans la page. `MixerError`
  `state` pour une source qui n'est pas générée ; `RangeError` pour une amorce lancée sans `now`.
- **L'image seule est l'image de la SOURCE** : sans transition, sans titres, hors de la grille
  des cases de la régie. Une amorce seule tombe à son instant au minuteur et au rafraîchissement
  de l'écran près ; à l'antenne, elle tombe sur sa case.

### La grille : `mountGrid`

Le multiview de la régie et une galerie de visio sont le même objet : des cases, une image, un
libellé et un témoin par case (ADR D25, « Le multiview et la visio »).

```ts
import type { IGrid } from "@nodefony/media/web/screens";

interface IPeer {
  readonly id: string;
  readonly name: string;
  readonly track: MediaStreamTrack;
}

// `gallery` : un élément qui a une hauteur.
async function showPeer(gallery: HTMLElement, peer: IPeer): Promise<IGrid> {
  const { mountGrid } = await import("@nodefony/media/web/screens");
  const grid = mountGrid(gallery);
  grid.setTile({
    id: peer.id,
    label: peer.name,
    image: { kind: "track", track: peer.track },
  }); // il arrive
  grid.setTile({ id: peer.id, image: null }); // caméra coupée : case noire, le libellé reste
  grid.tally(peer.id, "speaking"); // la classe `nf-tally-speaking` sur la case
  grid.removeTile(peer.id); // il repart
  return grid; // à la fin : grid.unmount() rend vues, flux, feuille de style
}
```

- **Coût** : une piste = une `<video>`, AUCUN dessin de la lib, aucun code par image. Le témoin est
  UNE classe posée sur la case (`nf-tally-<nom>`), écrite seulement quand elle change. Les
  colonnes (`columns(n)`, ou la plus petite grille carrée) ne sont écrites que quand leur nombre
  change.
- **Les témoins** : `program` (rouge) et `preview` (vert) ont leur règle, dans une feuille de
  style construite (`adoptedStyleSheets`), une par document quel que soit le nombre de grilles,
  rendue au dernier `unmount()`. Tout autre nom est à l'application :
  `.nf-tally-speaking { outline: 3px solid … }`.
- **Chaque case porte `data-tile`** (son identifiant) : un seul écouteur sur `grid.el` suffit
  pour épingler ou choisir (`event.target.closest("[data-tile]")`).
- **Ce que la grille ne fait pas** : enregistrer ou diffuser la mosaïque comme UNE image (c'est
  une composition du mélangeur, D16), détecter qui parle, paginer. Ces choix sont à l'application.

### Le son et le calage

- **`sound: { output, sinkId? }`** : `output` est une sortie de la console (`addOutput`). Trois
  routes, dites par `out.sound.route` : `card` (des canaux de la carte : calé à l'échantillon),
  `screen` (l'écran lui-même, par un `<audio>` dirigé vers son appareil, `setSinkId` : un autre
  quartz, NON calé), `app` (un flux sans appareil, que l'application joue). `sound.error` dit un
  appareil qui refuse.
- **`calibrate(écart)`** : l'écart son − image mesuré À L'ÉCRAN, au flash et au blip de l'amorce
  (positif : le blip avant le flash). La lib pose le retard du son (arrondi à la ms, 0 à 1 000)
  et rend le reste. `sync` le juge de bout en bout : `in`, `audio-early` (plus de 40 ms
  d'avance), `audio-late` (plus de 60 ms de retard) — les seuils d'EBU R 37, repris de la veille
  du 2026-12-21 (texte non relu ici).
- **Pas de retard d'IMAGE** : un son en retard qui n'a plus de retard à retirer reste en retard ;
  `sync.imageDelayMs` dit de combien l'image devrait attendre.
- Preuves : `tests/clientMediaScreens.test.ts` (faux stricts, 200 cycles),
  `tests/clientMediaScreensChrome.test.ts` et `tests/clientMediaContainerChrome.test.ts` (Chrome :
  dessins comptés, images fermées). Pièges : `pieges.md`, « Sorties vers un écran ».

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/web/screens`

| Export              | Nature    | Ce que c'est                                                                     |
| ------------------- | --------- | -------------------------------------------------------------------------------- |
| `AvVerdict`         | type      | `in` : dans la cible d'EBU R 37                                                  |
| `IGridOptions`      | interface | Ce que montre la grille au départ.                                               |
| `IGridTile`         | interface | Une case : son identifiant, son libellé, son image.                              |
| `IMosaicSpec`       | interface | Une mosaïque à montrer.                                                          |
| `IMultiviewSpec`    | interface | Une fenêtre de mosaïque à ouvrir ({@link IScreens.multiview}).                   |
| `IMultiviewTile`    | interface | Une case d'une mosaïque.                                                         |
| `IPreviewSource`    | interface | Ce que {@link followPreview} lit du mélangeur d'images (`IMixer`, par sa forme). |
| `IScreenDetailed`   | interface | Un écran (W3C Window Management §3.4, `ScreenDetailed`).                         |
| `IScreenDetails`    | interface | La liste des écrans (W3C Window Management §3.3, `ScreenDetails`).               |
| `IScreenOutputSpec` | interface | Une sortie image + son à ouvrir ({@link IScreens.output}).                       |
| `IScreensHost`      | interface | Ce que la lib demande à la page                                                  |
| `IScreensOptions`   | interface | Réglages de {@link openScreens}.                                                 |
| `IScreenSound`      | interface | Le son d'une sortie vers un écran                                                |
| `IScreenSoundSpec`  | interface | Le son à envoyer avec l'image d'un écran.                                        |
| `IScreenSoundState` | interface | Le son d'une sortie, tel qu'il est branché.                                      |
| `IScreenStats`      | interface | Les compteurs d'une fenêtre                                                      |
| `PlacementFault`    | type      | Pourquoi la lib ne place pas les fenêtres                                        |
| `ScreenHint`        | type      | La consigne à donner tant que la fenêtre n'est pas en plein écran                |
| `ScreenReason`      | type      | Pourquoi une sortie vers un écran est refusée                                    |
| `ScreenSoundRoute`  | type      | Où va le son d'une sortie vers un écran                                          |
| `ScreenState`       | type      | `open` : ouverte, pas en plein écran                                             |
| `ScreenTally`       | type      | Le témoin d'une case du multiview.                                               |

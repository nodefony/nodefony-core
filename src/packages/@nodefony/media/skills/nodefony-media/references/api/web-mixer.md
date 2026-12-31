# API — `@nodefony/media/web/mixer`, `@nodefony/media/web/clock`

> navigateur seul (WebGL, WebCodecs, Web Audio). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## `@nodefony/media/web/mixer` — le compositeur d'images (WebGL, Worker)

Des sources d'images mélangées en UNE sortie d'antenne (ADR média, D16), l'état
étant celui du `Switcher`. Le rendu tourne en WebGL dans un Worker (`OffscreenCanvas`), dans la
page s'il ne démarre pas. La sortie est un `IFrameFeed` que l'enregistreur prend tel quel.

```ts
import type { IByteSink } from "@nodefony/media/format/core";
import { createMp4Capture } from "@nodefony/media/web/capture";
import { createMixer, fromCanvas, fromVideo } from "@nodefony/media/web/mixer";

async function recordProgram(
  program: HTMLCanvasElement, // montre l'antenne (facultatif)
  video: HTMLVideoElement,
  scene: HTMLCanvasElement,
  audio: { node: AudioNode; context: AudioContext }, // le son : `output.output` d'une sortie de la console
  sink: IByteSink, // `fileSystemSink(handle)` ou `memorySink()`
): Promise<() => Promise<void>> {
  const mixer = await createMixer({ canvas: program });
  mixer.add("tv", fromVideo(video)); // la première à l'antenne
  mixer.add("scene", fromCanvas(scene)); // la suivante en PRÊT
  mixer.auto(); // fondu à la durée réglée
  const take = createMp4Capture({ sink, audio, video: mixer.output }); // images par le canal direct
  await take.start();
  return async () => {
    await take.stop();
    mixer.close(); // rend Worker, contexte WebGL, images tenues
  };
}
```

| Export                                                                       | Ce que c'est                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createMixer(options?)`                                                      | `width`, `height` (1920 × 1080), `fps` (25), `transition`, `durationS`, `canvas`, `worker` (`true`), `webgl1`, `stallS` (2 : le secours) ; `MixerError` `unsupported` sans WebCodecs, `webgl`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `IMixer`                                                                     | `add(id, source)` (un `id` présent : la source est REMPLACÉE, la dernière image tient), `remove`, gestes du `Switcher` (dont `setLayers` : des images posées sur l'antenne, refusées dès la page ; plus de passage direct tant qu'il y en a ; `compose(id, calques)` : une composition), `arm(nom, geste, at, options?)` / `disarm(nom?)` (gestes datés en secondes de RÉGIE, exécutés dans le Worker ; rien d'armé sans `clock` ; un armement refusé est dit par `armed`, issue `void`), `state` (ses instants en secondes de régie une fois `clock` reçu ; deux états par AUTO ou fondu au noir, jamais un par image), `clock(perfMs, regieS, rate, offset?)` (la droite de régie : la brancher sur `regie.onLine`, ses quatre nombres tels quels — `offset`, régie − contexte, cale l'image d'un fichier à l'échantillon), `now()` (l'horloge des gestes vue de la page), `tally`, `share`, `afvGain` (à `now()`), `fault(id)`, `resting(id)` (hors de l'image : une image par seconde VOULUE, pas un défaut), `showPreview(canvas)`, `on` (`state`, `take`, `armed`, `fault`), `stats()`, `close()` |
| `mixer.output` (`IFrameFeed`)                                                | `width`, `height`, `subscribe(listener(frame, at))` (l'abonné FERME l'image ; `at` en ms de la page), `pipe(port)` (le canal direct vers un autre fil)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `fromVideo(video)`, `fromTrack(track)`, `fromCanvas(canvas)`                 | les sources ; une source non « origin-clean » est refusée à `add` ; une source à soi (`IImageSource`) : `start(push(frame, at, contextS?), wants?)` — `at` peut être À VENIR (image donnée d'avance, gardée jusque-là, 4 au plus), `contextS` l'instant du contexte audio où elle doit paraître (NaN : image tenue, retire ce qui était donné)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `generatedFeed(source, { width?, height?, fps?, now? })` → `IGeneratedFeed`  | une source générée (mire, PLUGE, amorce) SEULE, en `IFrameFeed`, pour un écran sans passer par l'antenne (`@nodefony/media/web/screens`, « Toute tranche à image ») ; faite dans la page par le même code, chargé à la demande ; à FERMER (`close()`) ; `failed` : l'image n'a pu être faite                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `pipeSender(port)`, `pipeReceiver(port, onFrame)` (`engine/frames`, interne) | le protocole du canal direct : images TRANSFÉRÉES, 3 sans accusé au plus, dates en ms de l'époque Unix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `IMixerStats`                                                                | `drawMs`, `outputMs`, `inMs`, `received` (par source), `sources[id]` (`IMixerSourceStats` — le frame sync de chaque source : `received`, `unseen` remplacées avant d'être vues, `repeated` cases comblées par sa dernière image, elle à l'antenne), `unseen`, `warmed`, `direct` (sorties en passage direct), `led`, `ticked`, `lateTicks` (tics en retard d'une demi-case), `skipped` / `held` (cases sautées / tenues, battues par la régie), `repeated`, `pageDropped`, `pipeDropped`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

### L'image d'un fichier tombe sur les cases de la régie

`openContainerSource(…, { video: true }).video.image` donne ses images **d'avance** (100 ms au
plus), chacune avec l'instant du contexte audio où son son joue. Avec la régie branchée
(`regie.onLine((at, s, rate, offset) => mixer.clock(at, s, rate, offset))`), le mélangeur la
montre à SA case : celle des gestes datés. Une sortie calée sur la fin du fichier
(`arm(…, contextTimeAt(source.endS) + regie.offsetS, { end: true })`) montre donc la dernière image, puis la
cible, sans image tenue ni sautée ; un fichier programmé (`play(at − regie.offsetS)`) sur une coupe
armée à `at` montre son image 0 à la case de la coupe. Sans `offsetS` (ou en roue libre) : à
sa date, au bruit d'un relevé d'horloge près. Rien à faire côté application que passer les
quatre nombres (ADR D18, amendement du 2026-12-20 ; banc `calee`).

### La mire et le PLUGE : `colorBarsSource`, `plugeSource` (ADR D19)

```ts
import {
  colorBarsSource,
  plugeSource,
  type IMixer,
} from "@nodefony/media/web/mixer";

function addTestCards(mixer: IMixer): void {
  mixer.add("bars", colorBarsSource()); // RP 219-1, à la taille de la sortie
  mixer.add("bars", colorBarsSource({ pattern: "ebu" })); // barres UER 100/0/75/0
  mixer.add("pluge", plugeSource()); // BT.814-4 : régler le noir, puis le blanc
}
```

| Fonction                 | Rend                                                                                                                                                                                                                                                              |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `colorBarsSource(look?)` | une `IImageSource` générée : la mire faite par le mélangeur DANS SON WORKER, à la taille de sa sortie, en I420 8 bits. `look` est vérifié dans la page (`checkColorBarsLook` : `GenerateError` `option`) et COPIÉ : changer l'objet ensuite ne change pas l'image |
| `plugeSource()`          | la même chose pour le PLUGE                                                                                                                                                                                                                                       |

- **Exactes seules à l'antenne** : le mélangeur sort alors l'image en passage direct, ses
  codes intacts jusqu'à l'encodeur (le PLUGE −2 % compris). Dans un fondu, une incrustation
  ou une mosaïque, elles sont composées comme toute image.
- **Images fixes** : jamais en défaut, le secours ne les surveille pas.
- **Le son de la mire est à part** : `lineup` (`media/generate`), joué par la page — la
  console le choisit d'après le master (stéréo R 49, 5.1 BLITS, 7.1 la séquence UER).

### L'amorce : `countdownSource`, `blip`, et un timecode saisi (ADR D19, étape 5)

Une horloge de décompte FAITE PAR LE MÉLANGEUR, là où il tourne — comme la mire
(`colorBarsSource`, `plugeSource`), mais qui bouge. Elle ne coupe rien : entrer à l'antenne et
en sortir sont deux gestes armés de l'application.

```ts
import { blip, LEADER_FLASH_S, LEADER_S } from "@nodefony/media/generate";
import { timecodeToSeconds, type IRegie } from "@nodefony/media/web/clock";
import { countdownSource, type IMixer } from "@nodefony/media/web/mixer";

function armLeader(mixer: IMixer, regie: IRegie, ctx: AudioContext): void {
  mixer.add("leader", countdownSource({ ident: "Item 3" })); // à l'arrêt : « 10 » et l'identification
  const zero = timecodeToSeconds("00:15:00:00", 25); // un instant de régie (NaN : illisible)
  mixer.add("leader", countdownSource({ zeroS: zero, ident: "Item 3" })); // lancée : la même entrée, recalée
  mixer.arm("leader", "cut", zero - LEADER_S, { to: "leader" }); // l'entrée
  mixer.arm("zero", "cut", zero, { to: "item" }); // le 0
  // Le blip : un tampon d'UNE image, à poser à l'échantillon sur le début de la case du flash.
  const data = blip({ sampleRate: ctx.sampleRate, fps: 25 });
  const buffer = new AudioBuffer({
    length: data.length,
    sampleRate: ctx.sampleRate,
  });
  buffer.getChannelData(0).set(data);
  const source = new AudioBufferSourceNode(ctx, { buffer }); // à usage unique : un par décompte
  source.connect(ctx.destination);
  const at =
    Math.round((zero - LEADER_FLASH_S - regie.offsetS) * ctx.sampleRate) /
    ctx.sampleRate;
  source.start(at);
  // Arrêter : mixer.add("leader", countdownSource()) la remet à l'arrêt.
}
```

| Export                                                  | Ce que c'est                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `countdownSource({ zeroS?, ident? })` (`web/mixer`)     | une `IImageSource` générée. Sans `zeroS` : « 10 » et `ident`. Avec `zeroS` (s de régie, `mixer.now()`) : un chiffre par seconde de 9 à 3, chacun sur SA case ; à `zeroS − 2`, UNE image de blanc 100 % (Y 235, le flash) ; puis le noir (Y 16), jusqu'au 0 et après. Lancer, recaler, arrêter : `mixer.add` de nouveau sous le même `id`. Image seule ; jamais en défaut (le secours ne la surveille pas) |
| `blip({ sampleRate, fps?, crest? })` (`media/generate`) | `Float32Array` : 1 kHz pendant une image (`fps` : 25), phase 0 au premier échantillon, crête 1/8 (`EBU_R68_CREST`). À 25 et 50 i/s, un nombre entier de périodes : il finit sur un zéro. `GenerateError` `option` hors bornes                                                                                                                                                                             |
| `LEADER_S`, `LEADER_FLASH_S`, `LEADER_LAST_DIGIT`       | 10, 2, 3 : la durée de l'amorce, le flash compté avant le 0, le dernier chiffre montré                                                                                                                                                                                                                                                                                                                    |
| `timecodeToSeconds(text, fps = 25)` (`web/clock`)       | `hh:mm:ss:ii` → secondes de régie ; NaN si illisible ou hors bornes. L'inverse de `timecodeOf`                                                                                                                                                                                                                                                                                                            |

- **Chaque image porte son instant** : le mélangeur la fait 1,5 s d'avance et la garde jusqu'à sa
  case, comme l'image d'un fichier (voir plus haut). Le flash tombe sur la case de `zeroS − 2`
  sans dépendre d'un minuteur ni d'un message entre fils. Une image et un réveil par seconde ;
  rien par image.
- **La règle de l'instant du blip** : `round((zeroS − 2 − offsetS) × fréquence) / fréquence`, en
  secondes du contexte — `offsetS` est `regie.offsetS` (régie − contexte). Arrondir soi-même à
  l'échantillon : ne pas dépendre de ce que fait le navigateur d'un départ entre deux
  échantillons. À reprogrammer si `offsetS` change (`onLine`) ; sans `offsetS` (roue libre) :
  aucun blip plutôt qu'un blip à côté.
- **L'entrée et la sortie sont à l'application** : `countdownSource` n'arme rien. Entrer à
  `zeroS − LEADER_S` par une coupe armée — l'image d'attente EST le « 10 », rien à synchroniser
  pour la première case.
- **Exactitude** : le flash et le noir sont des aplats I420 (plage réduite), exacts seuls à
  l'antenne ; les chiffres sont dessinés (un canvas), police sans empattement du système.
- Preuves : `tests/clientMediaMixerGenerated.test.ts` « l'amorce faite par le cœur »,
  `tests/clientMediaGenerate.test.ts` « le blip de l'amorce » ; banc `synchro`
  (`references/mesures.md`).

### Le secours et l'écran PRÊT : le mélangeur les tient

- **Le secours** : chaque source d'image (vidéo, piste) est surveillée par un `Watchdog`
  (`@nodefony/media/switcher`) DANS le mélangeur — là où les images arrivent, sans un message
  de plus. Pas d'image depuis `stallS` (2 s ; une source qui n'en a JAMAIS donné aussi, une
  webcam qui ne démarre pas) : `on("fault", { id, fault: "stalled", cause })`, une fois ; à la
  première image revenue, `fault: null`. `mixer.fault(id)` rend l'état. `cause` (et
  `mixer.cause(id)`, lue à l'instant) : `"hidden"` quand la `<video>` de la source est en pause
  page CACHÉE — le navigateur l'a suspendue (Safari : toute vidéo muette, la webcam comprise),
  elle reprendra seule ; `null` sinon. Une source à soi le dit par `suspended()`. Un `fromCanvas`
  n'est pas surveillé (une scène peut ne rien redessiner sans être en panne), ni l'image d'un
  fichier (`video.image` : en pause, elle TIENT son image ; sa panne est `video.failed`). Retirée : oubliée.
- **L'écran PRÊT** : `await mixer.showPreview(canvas)` confie un 2ᵉ canvas au mélangeur, qui y
  dessine la source en PRÊT à chaque image d'elle (le canvas est transféré au Worker : il ne
  revient pas ; un canvas neuf pour un mélangeur neuf). `false` : pas de WebGL de plus —
  l'application montre la source elle-même. `showPreview(null)` le rend. Coût : la PRÊTE est
  décodée de toute façon (elle peut passer à l'antenne à tout instant) ; le rendu principal n'en
  reçoit alors qu'une image par seconde (de quoi couper net), au lieu de chaque image.
- Preuves : `tests/clientMediaMixer.test.ts` « le secours (sources surveillées) et l'écran PRÊT ».

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/web/mixer`

| Export                  | Nature    | Ce que c'est                                                                                                |
| ----------------------- | --------- | ----------------------------------------------------------------------------------------------------------- |
| `AFV_HORIZON_S`         | constante | Un geste armé est posé sur le son tant (s) avant son départ, pas avant.                                     |
| `AFV_MESSAGE_MS`        | constante | Par messages, pendant un mouvement                                                                          |
| `FaultCause`            | type      | Pourquoi une source est en défaut, quand la lib le sait.                                                    |
| `fitRect`               | fonction  | Le rectangle d'une image de `w` × `h` (taille AFFICHÉE) posée entière dans une sortie de `W` × `H`, centrée |
| `followImage`           | fonction  | Fait suivre le son des tranches à l'image du mélangeur.                                                     |
| `ICountdownOptions`     | interface | Réglages d'une amorce de compte à rebours.                                                                  |
| `IDraw`                 | interface | Ce qu'un dessin met à l'écran.                                                                              |
| `IFeedOptions`          | interface | Ce qu'un lecteur d'un flux d'images en veut.                                                                |
| `IFollowClock`          | interface | L'horloge du son : `IRegie` (`media/web/clock`) l'est.                                                      |
| `IFollowImage`          | interface | Le suivi du son par l'image, en service.                                                                    |
| `IFollowSource`         | interface | Ce qu'il faut du mélangeur                                                                                  |
| `IFollowTarget`         | interface | Ce qu'il faut d'une tranche                                                                                 |
| `IGeneratedFeedOptions` | interface | Réglages d'une image générée montrée hors du mélangeur.                                                     |
| `IGeneratedImage`       | type      | Une image générée, telle que la page la décrit au cœur (elle passe d'un fil à l'autre).                     |
| `IMixerCoreStats`       | interface | Ce que le cœur a fait depuis son départ.                                                                    |
| `IMixerEvents`          | interface | Les événements du mélangeur                                                                                 |
| `IMixerOptions`         | interface | Réglages de {@link createMixer}                                                                             |
| `ITransitionSpec`       | interface | Une transition à soi.                                                                                       |
| `MixerGesture`          | type      | Un geste de la régie, tel qu'il passe d'un fil à l'autre.                                                   |
| `MixerReason`           | type      | Pourquoi une source ne donnera pas d'image.                                                                 |

### `@nodefony/media/web/clock`

| Export          | Nature    | Ce que c'est                                                                    |
| --------------- | --------- | ------------------------------------------------------------------------------- |
| `createRegie`   | fonction  | Ouvre le temps d'une régie sur un contexte audio.                               |
| `FLOOR_MS`      | constante | Un aller-retour relève le seuil tant (ms).                                      |
| `FRESH_MS`      | constante | Un relevé neuf au moins par période (ms).                                       |
| `GLIDE`         | constante | La part de l'écart que la droite prend à chaque relevé (le passe-bas).          |
| `HOLD_MS`       | constante | RECALAGE tenu au moins tant (ms)                                                |
| `IRegieEvent`   | interface | Une ligne du journal, datée en temps de régie                                   |
| `IRegieInfo`    | interface | L'état à montrer (lu au plus une fois par seconde).                             |
| `IRegieOptions` | interface | Réglages de {@link createRegie}                                                 |
| `JOURNAL_SIZE`  | constante | Lignes gardées au journal                                                       |
| `MIN_SLIP_S`    | constante | Le plus petit saut (s)                                                          |
| `POLL_MS`       | constante | La lecture de l'horloge (ms)                                                    |
| `RegieOrigin`   | type      | L'origine du temps de régie                                                     |
| `RegieState`    | type      | CALÉE, RECALAGE, ROUE LIBRE (le vocabulaire des horloges asservies).            |
| `REVERT_MS`     | constante | Un saut qui tient tant (ms) sans revenir est un calage.                         |
| `STALE_MS`      | constante | Un dernier relevé plus vieux que tant (ms)                                      |
| `WARMUP_MS`     | constante | Après une prise de l'horloge, les sauts sont suivis sans être comptés tant (ms) |

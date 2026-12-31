# Recettes — compilées, à copier

> **Maintenance** : vérité courante, jamais un journal. Chaque bloc `ts` de ce skill est COMPILÉ par
> la suite du module, sous ses options strictes : une recette qui ne compile plus fait tomber un
> test. Les variables libres sont des paramètres typés : la recette se colle telle quelle.

| Tu veux…                                                         | La recette                                                                   |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| le son d'un élément : déverrouiller, brancher, mesurer           | [1. Le geste et le vumètre](#1-le-geste-et-le-vumètre)                       |
| un lecteur HLS qui part avec le son, ou muet avec un bouton      | [2. Un lecteur HLS](#2-un-lecteur-hls)                                       |
| une console : tranches, retour sans sa voix, sortie vers un flux | [3. Une console](#3-une-console)                                             |
| un direct servi par le service Nodefony, spectateurs comptés     | [`api/nodefony.md`](api/nodefony.md) « Servir un direct »                    |
| relire un enregistrement TS, servi par le service                | [`api/nodefony.md`](api/nodefony.md) « Relire des enregistrements »          |
| une prise MP4 (son, image, sous-titres) depuis la page           | [`api/web-capture.md`](api/web-capture.md)                                   |
| brancher radio, direct, micro, fichier ; une source à soi        | [`api/web-sources.md`](api/web-sources.md)                                   |
| l'antenne en plein écran sur un écran, avec son son              | [`api/web-screens.md`](api/web-screens.md)                                   |
| un fichier MP4 comme source de la console                        | [`api/web-container.md`](api/web-container.md)                               |
| lire les pistes d'un MP4, écrire un MP4 fragmenté                | [`api/format-mp4.md`](api/format-mp4.md)                                     |
| un mélangeur d'images : mire, amorce, prise du programme         | [`api/web-mixer.md`](api/web-mixer.md), [`api/switcher.md`](api/switcher.md) |
| diffuser ailleurs (WHIP), un insert, un compresseur à soi        | [`api/web-console.md`](api/web-console.md)                                   |

## 1. Le geste et le vumètre

```ts
import { MediaRouteError, composeMedia } from "@nodefony/media/web";

// UN service pour toute la page, dans un module partagé. Avec le kernel client de
// l'application : `composeMedia(kernel)`, qui rend toujours le même et le ferme avec lui.
export const media = composeMedia(null);

export function wireSound(
  button: HTMLButtonElement,
  video: HTMLVideoElement,
  hint: HTMLElement,
  draw: (peak: Float32Array, rms: Float32Array, clipping: boolean) => void,
  showLoudness: (text: string) => void,
): () => void {
  const sound = media.audio;
  button.addEventListener("click", () => {
    // DANS le geste : hors geste, le navigateur laisse le contexte suspendu.
    void sound.engine.session.unlock().then((state) => {
      if (state !== "running") return; // pas de son : laisser l'invite, redemander un geste
      try {
        // APRÈS que le lecteur a posé sa source : sans `currentSrc`, refus "not-ready".
        sound.attach(video, "mse");
        sound.watchLoudness(true); // l'intensité (LUFS), calculée seulement si on la demande
      } catch (e) {
        if (!(e instanceof MediaRouteError)) throw e;
        hint.textContent = e.reason; // le son reste direct : on joue, sans mesure ni réglage
      }
    });
  });
  const offState = media.subscribe("onSessionState", (state) => {
    hint.hidden = state === "running"; // « touchez pour activer le son »
  });
  // Une seule boucle de mesure pour tous les afficheurs ; elle ne tourne qu'avec un abonné.
  // `frame.peak` et `frame.rms` : [G, D] en dBFS, RÉUTILISÉS d'une image à l'autre.
  const offMeters = media.meters.subscribe((frame, clipping) => {
    draw(frame.peak, frame.rms, clipping);
  });
  const offLoudness = media.subscribe("onLoudness", (reading) => {
    // dix fois par seconde ; -Infinity tant qu'il n'y a que du silence
    showLoudness(
      Number.isFinite(reading.shortTerm)
        ? `${reading.shortTerm.toFixed(1)} LUFS`
        : "—",
    );
  });
  const offStatus = media.subscribe("onLoudnessStatus", (status) => {
    if (status === "failed") showLoudness("indisponible"); // HTTPS ou CSP : `pieges.md`
  });
  return () => {
    offState();
    offMeters();
    offLoudness();
    offStatus();
    sound.detach();
  };
}
```

- `unlock()` **ne lève jamais** : sans geste, Chrome ne rejette pas `resume()`, la promesse reste
  en attente. La session la borne (`resumeTimeoutMs`, 1,5 s) et rend un état qui n'est pas
  `"running"` — `"suspended"` : demande un geste. **Teste `=== "running"`**. `"interrupted"` ne
  vient que du navigateur (Safari : appel, autre application) : la lib ne le déduit jamais.
- `attach(element, transport)` **dit comment l'élément est nourri**, et lève `MediaRouteError` si
  Web Audio n'en tirerait que du silence :

  | `transport` | Ce que la lib exige                                                                 | Sinon (`e.reason`)     |
  | ----------- | ----------------------------------------------------------------------------------- | ---------------------- |
  | `"mse"`     | `currentSrc` en `blob:` (hls.js, tout lecteur MSE) — donc source déjà posée         | `not-ready`, `not-mse` |
  | `"cors"`    | `element.crossOrigin` posé AVANT `src` (et un serveur qui envoie les en-têtes CORS) | `not-cors`             |
  | `"native"`  | rien : le HLS natif est toujours refusé, l'élément joue sans mesure                 | `native-hls`           |

  Dans tous les cas : session en `running` (`not-running`), Web Audio présent (`no-web-audio`),
  élément sans source dans un AUTRE contexte (`element-bound`, l'erreur du navigateur en `cause` ;
  seul `attach` le voit, pas `refusal`). Un fichier de la MÊME origine (`<audio src="/sound.mp3">`)
  n'est pas du MSE : poser `crossOrigin = "anonymous"` et déclarer `"cors"`.

- `media.audio` branche toujours l'élément en `kind: "music"`. Pour un autre `kind`, ou plusieurs
  sources : le moteur (`attachSource`) ou la console (`addChannel`).
- `kind` est **obligatoire** à chaque source (`"voice" | "music" | "broadcast"`) et décide des
  traitements permis (`POLICY`, `allows(kind, treatment)`). `broadcast` (un apport protégé)
  n'accepte que la mesure, le fader et le mute ; le reste lève `MediaPolicyError`.
- Tout changement de gain passe par une rampe (`rampTo`) : un saut s'entend comme un clic. Une
  courbe à toi (`setValueCurveAtTime`) qui en chevauche une autre lève `NotSupportedError` :
  `cancelScheduledValues` d'abord (`rampTo` le fait).
- Réglages d'écoute : `sound.apply({ dialogue, night, lowCut, mono, normalize, gainDb })` —
  relire une valeur stockée par `sanitizeSettings(raw)`, jamais telle quelle.

## 2. Un lecteur HLS

```ts
import { defineNodefonyPlayer } from "@nodefony/media/web/player/element";
import type { INodefonyPlayerElement } from "@nodefony/media/web/player/element";

defineNodefonyPlayer(); // déclare <nodefony-player> ; idempotent, rien ne se passe à l'import

// Dans la page : <nodefony-player controls></nodefony-player> — `live` pour un direct, `entry`
// pour une VOD servie par l'assistant (segment d'arrivée réparé).
export async function startPlayer(
  el: INodefonyPlayerElement,
  url: string,
  unmute: HTMLButtonElement,
  onFailure: (reason: string) => void,
): Promise<void> {
  // Une panne est DÉFINITIVE quand elle arrive ici (après les relances), et ne remonte pas.
  el.addEventListener("error", (e) => onFailure(e.detail.reason));
  el.src = url;
  el.load(); // le lecteur part tout de suite (sinon au microtâche suivant) : `play()` le trouve
  try {
    await el.play(); // le son compte : pas l'attribut `autoplay`, qui avale le refus
  } catch (e) {
    // Les pannes de lecture n'arrivent pas ici, mais en événement `error`.
    if (!(e instanceof DOMException && e.name === "NotAllowedError")) return;
    el.muted = true; // pas de geste réel : lire muet…
    unmute.hidden = false; // …et proposer « Activer le son »
    unmute.onclick = () => {
      el.muted = false;
      unmute.hidden = true;
      void el.play().catch(() => (el.muted = true));
    };
    await el.play().catch(() => undefined); // muet, sans geste : permis ; sinon `error` le dira
  }
}
```

Attributs, pannes, différé, langue, sous-titres, zap : [`lecteur.md`](lecteur.md) « Lire ».
`hls.js` n'est pas embarqué : l'application qui lit du HLS hors Safari l'installe
(`hls.js@^1.7.4`, version complète).

## 3. Une console

```ts
import { createConsole } from "@nodefony/media/web";
import type { IAudioGraph, IConsole } from "@nodefony/media/web";

/**
 * À construire DANS le geste, après `unlock()` : `media.audio.engine.graph` vaut `null` avant.
 * Une entrée est un `stream`, un `element` (avec son `transport`) ou un `node` du MÊME contexte.
 */
export async function openDesk(
  graph: IAudioGraph,
  host: MediaStream, // le micro, ouvert par la page
  guest: MediaStream, // le flux reçu de l'invité
  music: AudioNode,
): Promise<{
  desk: IConsole;
  returnFeed: MediaStream | null;
  program: MediaStream | null;
}> {
  const desk = createConsole(graph);
  desk.addChannel("host", { stream: host, kind: "voice" });
  desk.addChannel("guest", { stream: guest, kind: "voice" });
  desk.addChannel("music", { node: music, kind: "music" });
  // La musique baisse quand l'un des deux parle (tranche `music` seulement). À ATTENDRE : la
  // promesse rejette si le worklet de détection est refusé, et la musique ne baisserait jamais.
  await desk.channel("music")?.duck({ by: ["host", "guest"], depthDb: 12 });
  // Le retour de l'invité : tout, sauf sa propre voix (N-1). MONO par défaut.
  const back = desk.createMixMinus("guest-return", {
    from: "master",
    exclude: ["guest"],
  });
  // Le programme vers WebRTC ou un enregistreur : demander la stéréo.
  const out = desk.addOutput("program", {
    source: "master",
    destination: { kind: "stream" },
    format: "stereo",
  });
  return { desk, returnFeed: back.stream, program: out.stream };
}
```

Solo, sous-groupes, auxiliaires, retard et mesure d'une sortie, casque binaural de la régie,
canaux de la carte, spatialisation : [`api/web-console.md`](api/web-console.md) et
[`api/web-spatial.md`](api/web-spatial.md). Avant de dire « fait » : écouter, et mesurer
([`outils.md`](outils.md), `levels.mjs`).

# Lire et servir la vidéo — le détail

> **Maintenance** : vérité courante, jamais un journal. Le `SKILL.md` mène ici ; cette page porte
> le détail du lecteur et de ce qu'on lui sert.

## Lire : `<nodefony-player>`

Ne réécris pas un lecteur hls.js : `<nodefony-player>` choisit le moteur (HLS natif sur Safari,
hls.js ailleurs), relance, surveille l'image, change de langue, tient le différé du direct, la
télécommande, et rend chaque panne **codée**.

**hls.js n'est pas embarqué** : le moteur l'importe à la demande (`import("hls.js")`, version
**complète** 1.7.x — la variante `light` ignore les langues). Le paquet le déclare en dépendance
_peer_ **optionnelle** : l'application qui lit du HLS l'installe elle-même (`hls.js@^1.7.4`).
Sans lui, un empaqueteur refuse l'import au build ; sinon la lecture hors Safari tombe en
`network` (détail `engine-load`) dès le premier chargement.
`options.loadHls` charge une autre version ou un autre découpage.

La recette compilée (départ avec le son, repli muet, bouton « Activer le son ») :
[`recettes.md`](recettes.md) « Un lecteur HLS ».

- **Attributs** : `src`, `type`, `live`, `entry`, `paff`, `audio-lang`, `autoplay`, `muted`,
  `controls`, `keep-frame`.
  Les réglages riches passent par la propriété `options` (`timeshift`, `retries`, `hlsConfig`…).
  Un attribut (sauf `muted` et `controls`) ou `options` changé reconstruit le lecteur au
  microtâche suivant ; `load()` le fait tout de suite. Le détail : [`api/web-player.md`](api/web-player.md).
- **Sans `controls` ni commandes posées dans le slot `controls`**, l'élément n'est qu'une
  surface : ni focus, ni touches, ni clic — les gestes sont à l'application.
- **Pannes** : `error` après `retries` relances (5 par défaut), `e.detail.reason` ∈ `unsupported`,
  `network`, `decode`, `no-picture`, `stalled`. Un `decode` avant toute image n'a droit qu'à UNE
  relance : un flux que le navigateur ne sait pas décoder (PAFF dans Chrome) ne se décode pas
  mieux au cinquième essai.
- **Direct en pause** : sans réglage, la reprise repart AU DIRECT passé la latence tolérée par
  hls.js. Pour reprendre où l'image s'est arrêtée : `options = { timeshift: 60 }` (secondes) —
  la suite continue de se charger pendant la pause ; mémoire = débit × durée (HD ≈ 1 Mo/s) ;
  hls.js seulement. Pause longue : `suspend()` (la dernière image reste, plus rien ne se charge),
  puis `reload()` à la reprise.
- **Langue** : `audio-lang` dès le départ ; `setAudioTrack(id | langue)` bascule à chaud.
  Chrome n'a pas `video.audioTracks` : lire `state.audioTracks`.
- **Un fichier MP4 et ses sous-titres** : `src` hors `.m3u8` (ou `type="video/mp4"`) → moteur
  `file`. Chrome ne montre PAS seul une piste `tx3g` (mesuré) : la lib la lit et la pose ;
  `state.textTracks`, `setTextTrack(id | langue | null)`. Il faut un serveur à plages (`206`) et,
  hors origine, `Access-Control-Expose-Headers: Content-Range` — sinon pas de sous-titres, sans
  erreur (mesuré). HLS : pas de sous-titres.
- **Désentrelacer** : `el.canvasRenderer = (video, canvas) => deinterlace(video, canvas, …)` ; le
  canvas prend le format d'affichage (`videoWidth / videoHeight`, pixels non carrés compris),
  `--nodefony-player-aspect` le force.
- **Le son vers la console** : `media.audio.attach(el.video, "mse")` une fois la source posée
  (après `firstframe`), moteur `hlsjs` seulement (`state.engine`) ; HLS natif : pas de mesure.
- **Pas d'écran noir au zap** : `keep-frame` — la dernière image reste jusqu'à la suivante
  (aussi aux reprises et aux déplacements) ; `data-frame-kept` sur l'hôte pendant ce temps. Une
  `<video>` seule devient noire dès que sa source change (mesuré).
- **Zap lent** : mesurer avant de toucher — `state.timeline` (manifeste, premier segment, remis au
  décodeur, première image, en ms) et le temps d'ouverture côté serveur ([`video.md`](video.md) « Le direct »).
- **Borne dédiée** (télévision, kiosque) sans personne pour un geste : le navigateur se lance avec
  `--autoplay-policy=no-user-gesture-required` — un réglage de déploiement, pas de la lib.

## Par-dessus le lecteur : guide, menus — télécommande, pointeur, plein écran

Ce que la page pose AU-DESSUS de `<nodefony-player>` est à l'application ; ces pièges ne lèvent
aucune erreur, ils se voient (constatés sur une borne TV pilotée à la télécommande et au pavé
tactile, et dans un navigateur d'ordinateur).

- **Plein écran = un seul élément affiché.** Le navigateur ne montre plus que l'élément passé à
  `requestFullscreen()` : un guide posé à côté du lecteur disparaît. Le rendre DANS ce cadre
  (un emplacement prévu par le composant du lecteur), et le fermer sur `fullscreenchange` :
  Échap fait sortir du plein écran, le navigateur l'impose.
- **Le repère du `position: fixed` n'est pas toujours l'écran.** `container-type`, `transform`,
  `filter` — et une animation de `transform` en `animation-fill-mode: both` ou `forwards`, même
  finie — font d'un ancêtre le repère : la couche se cale sur lui et son `overflow: hidden` la
  coupe. Couper l'animation tant que la couche est ouverte, ou garder le cadre à la taille de
  l'écran.
- **Les raccourcis du lecteur jouent sous la couche.** Un lecteur écoute `keydown` sur `window`
  (↑ ↓ changent de flux) : la couche écoute en CAPTURE et `stopImmediatePropagation()` ce
  qu'elle traite. Télécommande : une pile d'intercepteurs, le dernier ouvert passe d'abord.
- **Une fenêtre à la fois.** Menus, réglages du son et guide qui s'empilent se recouvrent : en
  ouvrir une ferme l'autre, et toutes se ferment au chargement et en panne. La couche ouverte, le
  chargement et le bandeau du lecteur se masquent (ils transparaissent sinon).
- **Le survol déplace le focus sur un VRAI mouvement seulement.** Quand la liste défile sous un
  pointeur immobile, Chrome renvoie un mouvement aux mêmes coordonnées : l'ignorer, comme tout
  survol dans les 400 ms qui suivent une touche. Une ligne qui se déplie au survol pousse les
  autres sous le pointeur, qui en déplie une autre : en cascade.
- **Deux doigts : additionner les crans.** L'inertie du pavé envoie des dizaines de `wheel` :
  un pas par 50 à 60 px de `deltaY` cumulé ; un geste horizontal compté une fois par 600 ms.
  Un geste reste un raccourci : chaque action a sa cible visible (◀ ▶ ▲ ▼ ✕), sinon le pointeur
  est coincé.
- **Le pointeur caché à l'inactivité l'est aussi dans la couche** (`cursor: none` du cadre,
  hérité) : `cursor: auto` à la racine de la couche.
- **Le focus de la borne** : `:focus`, pas `:focus-visible` — après un clic du pavé,
  `:focus-visible` est faux et la télécommande perd sa marque.
- **Tailles lues à 4-5 m** (référence tvOS, écran de 1080 lignes) : texte 29 px, légendes 23 px
  au moins, titres 38 px. Une unité `min(100vh / 1080, 100vw / 1920)` tient un écran plus haut
  que 16:9 ; sur un ordinateur (60 cm), 70 % de ces tailles. Les règles globales de l'app (hauteur
  mini d'un bouton pour le doigt, cadre de bouton) s'appliquent AUSSI dans la couche : des
  pastilles rondes deviennent des ovales — les remettre à zéro à sa racine.
- **Appareil faible** (carte ARM) : pas de `backdrop-filter` sur la vidéo ; une page opaque, le
  son continue.

## Ce que les lecteurs refusent

Un fichier média se sert par `this.renderMediaStream(fichier)` (requêtes `Range` → `206`), jamais
par un flux écrit à la main ; la sortie d'un processus (ffmpeg en direct) relève du flux d'octets
du framework. Les deux pages installées :

```bash
node node_modules/@nodefony/devkit/skills/nodefony-dev/scripts/docs.mjs renderMediaStream
```

Le lecteur prend hls.js sur **MSE** dès que le navigateur l'a (Safari compris), le HLS natif
seulement sans lui (iPhone ancien) ; le natif d'Apple lit le TS sans aide, hls.js refuse en
bloc ce qu'un décodeur signale. **Sonde la source AVANT d'écrire la commande** (`probe.mjs`, § 7) :
chaque ligne ci-dessous se détecte en une commande, et coûte une demi-journée sinon.

| Le flux…                                    | Le lecteur…                                                                                                                                        | Le geste                                                                                                   |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| porte son son en **HE-AAC**                 | remuxé en fMP4 : refusé (`bufferAppendError`) ; en TS, hls.js le lit — mais le premier segment d'un direct neuf peut le bloquer sans erreur fatale | AAC-LC stéréo 48 kHz si l'on remuxe ; en TS, surveiller le démarrage (`ffmpeg.md` § 1)                     |
| a un codec hors AAC / H.264 (MPEG-2, AC-3…) | ne le décode pas, selon le navigateur                                                                                                              | `MediaSource.isTypeSupported()`, sinon ré-encoder                                                          |
| est **entrelacé**                           | l'affiche tissé : tout ce qui bouge se dédouble                                                                                                    | au serveur si l'on ré-encode, sinon au client : `deinterlace`                                              |
| est codé par **trame** (PAFF)               | Chrome : rien (MSE et WebCodecs), en TS comme en fMP4, trames fusionnées ou non ; le HLS natif d'Apple lit le TS copié                             | `probePaff` → `paff=none` → variante ré-encodée au serveur ; `mergePaffSegment` ne sert qu'à WebKit en MSE |
| n'a **aucune IDR**                          | lecteur natif en TS : son seul                                                                                                                     | fMP4 (init + segments) ; ne pas annoncer `INDEPENDENT-SEGMENTS`                                            |
| s'ouvre **sans SPS/PPS** devant             | rien jusqu'aux prochains paramètres                                                                                                                | fMP4 (l'init les porte) ou `dump_extra=freq=keyframe`                                                      |
| son et image ne partent pas ensemble        | remuxé en fMP4 par ffmpeg : son décalé d'autant                                                                                                    | son en TS                                                                                                  |
| entre sur une image I suivie de MMCO        | MSE, après un saut : `PIPELINE_ERROR_DECODE`                                                                                                       | `prepareEntry` + `entrySegment`, lecteur neuf à chaque saut                                                |
| est **rejoint en direct** sans IDR          | Chrome, selon l'instant : écran noir ~2 s puis arrêt, ou `PIPELINE_ERROR_DECODE`                                                                   | un nouvel essai ; ne jamais classer le flux PAFF ou cassé sur cette seule erreur                           |
| vient d'une autre origine                   | hls.js : erreur réseau ; Web Audio : silence                                                                                                       | CORS sur manifestes ET segments (`hls-check.mjs --origin`)                                                 |

## Servir un enregistrement

**Dans une application Nodefony : `MediaRecordingsService`**, livré par le module. La recette
complète (service, contrôleur, plages) : [`api/nodefony.md`](api/nodefony.md) « Relire des
enregistrements ». Côté page : `<nodefony-player src="…/42/index.m3u8" entry controls>`.

Le service s'appuie sur `createHlsAssistant` (`@nodefony/media/server`,
[`api/server.md`](api/server.md)), qu'un serveur sans Nodefony appelle directement
(`handle(request)` pour une `Request` Fetch, `respond(id, file, query, range)` sinon). Il sert une
VOD HLS tirée d'un fichier MPEG-TS (ou M2TS) et de ses images clés, au contrat du lecteur :
capacité PAFF (`paff=`), segment d'arrivée réparé (`entry=1&at=`), premier segment court (2 s) et
segment suivant lu d'avance.

- **PAFF** : détecté sur le début du fichier (`fieldCoded`). Un navigateur qui déclare `none`
  (ou rien) reçoit la variante ré-encodée si l'application la fournit (`reencode`, son processus
  à elle : `references/ffmpeg.md`), sinon la copie — qu'il ne décodera pas dans Chrome.
- **Cache** : posé par l'assistant (manifeste `no-cache`, segment `private, max-age=3600`,
  segment d'arrivée `no-store`) — ne pas le réécrire.
- **Journal** : chaque requête HLS écrit son entrée (~2 lignes ; un direct à deux spectateurs :
  ~7,7 Mo par heure). En production (format `json`), l'alléger par
  `log.requestLogger.sampleRate` ou `log.requestLogger.nominal` dans la configuration du kernel.

## Servir un direct

**Dans une application Nodefony : `MediaLiveService`**, livré par le module : un direct par clé,
partagé entre spectateurs, présence, places, relance de l'encodeur, arrêt. La recette complète
(service, producteur, contrôleur) : [`api/nodefony.md`](api/nodefony.md) « Servir un direct ».
Côté page : `<nodefony-player src="…/stage/index.m3u8?viewer=…" live entry>`.

Le service s'appuie sur `createHlsLiveRelay` (`@nodefony/media/server`,
[`api/server.md`](api/server.md)), qu'un serveur sans Nodefony appelle directement. Un encodeur
(ffmpeg, la régie, la diffusion reçue) écrit un direct HLS dans un dossier ; le relais le sert au
contrat du lecteur. Il réduit les URI des listes à leur nom et y recopie `paff=`. Il attend
`readySegments` segments avant de donner le premier manifeste. Il sert la variante d'une source
PAFF (TS ou fMP4) à `none` et la copie fMP4 réassemblée à `merged`, et répare le segment d'arrivée
(`entry=1&at=<ms>`) seulement si l'on n'y entre pas par une IDR de tête. **Un flux conforme passe
octet pour octet** : rien n'est lu au-delà des en-têtes.

**Encodeur relancé : 503, jamais 404.** Pendant qu'il réécrit ses manifestes, le direct existe
encore : un manifeste absent se répond `503` (`retry-after`), réessayé par hls.js selon
`playlistLoadPolicy` ; un `404` dit « parti », hls.js 1.7.4 ne réessaie JAMAIS un 4xx
(`retryForHttpStatus`) et tombe (`levelLoadError`, `audioTrackLoadError` — une seule langue,
rien vers quoi basculer). Côté page, une `playlistLoadPolicy` qui couvre la relance (~15 s :
6 essais de 0,5 à 4 s). `MediaLiveService` répond déjà ainsi.

Restent à l'application : recevoir le signal (SRT, RTMP, diffusion) et le mettre en HLS — le
producteur du service. Le réglage d'une régie et ses commandes : `references/ffmpeg.md` § 7. Les
pièges (quota de flux, spectateur qui attend, segments réutilisés) : `references/video.md`
« Le direct ». Le HLS natif charge lui-même ses segments, si bien que les paramètres du manifeste
(`paff=`…) ne les atteignent pas. Le relais les recopie donc dans chaque adresse qu'il écrit.

**À la main (`@nodefony/media/format`)** : quand le serveur ne passe pas par le relais ni par
l'assistant, la lib juge et répare les octets sans décoder une image :

```ts
import {
  entryKeys,
  entrySegment,
  planSegments,
  prepareEntry,
  psiOf,
  videoPidOf,
  vodPlaylist,
  type IKeyframe,
  type ISegment,
} from "@nodefony/media/format";

// Une fois par enregistrement : `index` = ses images clés ({ ms, offsetBytes }), `size` = sa taille.
function planVod(index: readonly IKeyframe[], size: number): string {
  const segments = planSegments(index, size, 4000); // ≈ 4 s, chacun ouvert sur une image clé
  return vodPlaylist(segments, (n) => `seg/${String(n)}.ts`);
}

// Le segment où le lecteur ENTRE après un déplacement à `atMs` dans le segment `segment` :
// `head` = le début du fichier (PAT + PMT) ; `bytes` = une COPIE des octets
// [segment.startByte, segment.endByte) du fichier (elle est réécrite).
function entryOf(
  index: readonly IKeyframe[],
  segment: ISegment,
  atMs: number,
  head: Uint8Array,
  bytes: Uint8Array,
): Uint8Array[] {
  const psi = psiOf(head);
  const videoPid = psi === null ? null : videoPidOf(psi);
  const keys = entryKeys(index, segment, atMs).map(
    (offset) => offset - segment.startByte,
  );
  if (psi === null || videoPid === null) return [bytes];
  const key = prepareEntry(bytes, videoPid, keys); // null : aucune entrée lisible ici
  entrySegment(bytes, videoPid, key ?? 0); // 0 : la vidéo reste entière, le son est aligné
  return [psi, bytes]; // répondre `psi` puis `bytes` ; les segments suivants partent tels quels
}
```

- `prepareEntry` rend `null` si aucune image clé du segment n'est une entrée lisible : la vidéo
  part entière (rang `0`), le décodeur se calera sur ce qu'il peut.
- **Un relais écrit à la main avec `planEntry` applique AUSSI `drops`**, pas seulement
  `patches` : dans un GOP ouvert, une image B de tête peut viser plus d'images
  que l'entrée n'en a. `planEntry` la rend dans `drops` ; ses tranches, et le
  délimiteur et les SEI qui les annoncent, passent au type 12 (octet d'en-tête NAL `0x0c`, du
  remplissage qu'un décodeur saute, H.264 §7.4.1 table 7-1), à longueur égale. PAS un type
  « non spécifié » (0, 24 à 31) : hls.js 1.7.5 le jette et colle la fin d'une image coupée entre
  deux PES au NAL d'avant ; Chrome refuse alors l'entrée (9 clés sur 226, 0 avec le type 12). L'ignorer : Chrome refuse le segment (décodeur matériel ET logiciel), mesuré sur ~1,6 %
  des entrées d'un direct HD 1440×1080 entrelacé. `prepareEntry` le fait déjà. Et il écrit
  jusqu'au rang −1 de `patchedBytes` (l'octet `01` du code de début, parfois dans le paquet TS
  d'avant).
- Ces fonctions lisent du TS à paquets de **188 octets** : un M2TS (192) passe d'abord par
  `stripM2ts`, et un rang dans le segment se convertit (× 188 / 192).
- La lib n'ouvre aucun fichier et ne construit pas l'index des images clés : il vient de ton
  enregistreur, ou de `ffprobe` (`references/ffmpeg.md`).

**Au client (`@nodefony/media/web/video`)** — quand le serveur copie une vidéo entrelacée :

```ts
import { deinterlace } from "@nodefony/media/web/video";

// Le canvas recouvre la <video>, qui reste dessous et joue le son.
function showDeinterlaced(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
): () => void {
  const handle = deinterlace(video, canvas, {
    onFailure: () => {
      // "black" : le GPU ne reçoit pas l'image ; "frozen" : la lecture avance sans image neuve.
      canvas.hidden = true; // rendre l'écran à la <video>
      handle?.stop();
    },
  });
  if (handle === null) canvas.hidden = true; // pas de WebGL : la vidéo reste affichée telle quelle
  return () => handle?.stop(); // au démontage, toujours
}
```

- La vidéo doit être de la **même origine** que la page, ou servie avec CORS et
  `crossOrigin` posé : sinon WebGL refuse la texture (`status().error`).
- Le canvas prend la taille de l'image **décodée** : sa mise à l'échelle (et les pixels non
  carrés) se règle en CSS, pas par `width`/`height`.
- `stop()` au démontage, toujours : la boucle tient un contexte WebGL.
- Défaut `lookahead: true` : rendu exact, image en retard d'une image (40 ms) sur le son ;
  `lookahead: false` supprime le retard. Sur une machine lente la qualité descend seule
  (`adaptive`) ; `status()` dit ce qui tourne réellement (`algorithm`, `outputsPerFrame`, `clock`, `cpuMs`).

Le détail, les causes et ce qui est mesuré ou seulement constaté :
[`references/video.md`](video.md). Les commandes ffmpeg, option par option :
[`references/ffmpeg.md`](ffmpeg.md). Le même travail côté GStreamer :
[`references/gstreamer.md`](gstreamer.md).

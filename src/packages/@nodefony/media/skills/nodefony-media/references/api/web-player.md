# API — `@nodefony/media/web/player`, `…/player/element`

> navigateur seul (MSE ou HLS natif, Custom Elements). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## Lecteur vidéo — `@nodefony/media/web/player` (navigateur)

| Exports                                                                                                                                                                                   | Sert à                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `createPlayer`, `IPlayer`, `IPlayerOptions`, `PlayerAttach`                                                                                                                               | lire un HLS ou un fichier dans une `<video>` à soi                                                                                                                                                                 |
| `IPlayerSource`, `IPlayerState`, `PlayerPhase`, `IPlayerTimeline`, `PlayerStage`, `IPlayerAudioTrack`, `IPlayerTextTrack`, `IPlayerLevel`, `PlayerEngineKind`, `IPlayerEvents`            | l'état et les événements                                                                                                                                                                                           |
| `PlayerError`, `PlayerErrorCode`                                                                                                                                                          | l'erreur codée                                                                                                                                                                                                     |
| `probePaff`, `IPaffSample`, `PaffCapability`                                                                                                                                              | essayer le décodage PAFF de ce navigateur                                                                                                                                                                          |
| `manifestUrl`, `entryUrl`, `withQuery`, `isHlsSource`                                                                                                                                     | le contrat d'URL avec le serveur ; HLS ou fichier                                                                                                                                                                  |
| `IStreamEngine`, `IEngineLoad`, `IEngineHost`, `createHlsEngine`, `createNativeEngine`, `createFileEngine`, `IFileEngineOptions`, `IFileTextModule`, `loadHls`, `HlsClass`, `HlsSettings` | les moteurs (hls.js, HLS natif, fichier) : écrire un autre moteur, ou tester                                                                                                                                       |
| `hlsAudioRelay()` → `IHlsAudioRelay` (`attach`, `connect(make)` → arrêt)                                                                                                                  | le même son pour une cible branchée EN COURS de lecture (un panneau qu'on ouvre) : initialisation et 40 derniers ajouts rejoués, une cible neuve par chargement ; tant qu'il sert, la lecture reste à la vitesse 1 |
| `hlsAudioFeed(cible)` → `HlsAttach`, `IAudioAppendTarget`                                                                                                                                 | recopier le son qu'hls.js ajoute à son tampon (avec son `timestampOffset`) vers `openLiveAudio`                                                                                                                    |

`createPlayer(video, options)` → `IPlayer`. Le moteur est choisi aussitôt, de façon asynchrone.
D'abord, HLS ou fichier (`isHlsSource`, ADR lecteur D7) : par `source.type` s'il est donné
(`application/vnd.apple.mpegurl` ou `audio/mpegurl` : HLS ; tout autre, `video/mp4`… : fichier),
sinon par le chemin de l'URL (`.m3u8`, `.m3u` : HLS, RFC 8216 §4 ; tout autre : fichier). Un
fichier prend le moteur `file` : la `<video>` le lit elle-même (`src`), la lib n'en lit que les
sous-titres. Un HLS : par la capacité, jamais par le nom du navigateur — hls.js (chargé à la
demande) si `Hls.isSupported()` (MSE, ou MMS sur l'iPhone récent), sinon le HLS natif si
l'élément le lit ; rien → erreur `unsupported`. `engine: "native"` impose le natif sans charger
hls.js ; `engine: "file"` impose le moteur fichier.

| Option (`IPlayerOptions`) | Sens                                                                                                                                                                                                                                  | Défaut                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `source`                  | `{ url, live, entry?, type? }` — obligatoire. `type` : type MIME, comme `<source type>`. `entry` : le serveur répare le segment d'arrivée ; un déplacement repart d'un lecteur neuf (hls.js)                                          | —                                    |
| `paff`                    | capacité PAFF déclarée au serveur (`paff=` sur l'URL du manifeste)                                                                                                                                                                    | absente : le serveur choisit         |
| `engine`                  | `"auto"` · `"hlsjs"` · `"native"` · `"file"`                                                                                                                                                                                          | `"auto"`                             |
| `textLang`                | sous-titres montrés dès le départ (`id` ou langue, `fra`) ; fichier seulement                                                                                                                                                         | aucun                                |
| `texts`                   | lire les sous-titres d'un fichier ; `false` : rien n'est chargé ni lu                                                                                                                                                                 | `true`                               |
| `audioLang`               | langue son prise dès le départ (`fr`, `qaa`…)                                                                                                                                                                                         | celle du manifeste                   |
| `autoplay`                | lancer au chargement — un refus du navigateur est avalé (vidéo en pause, aucune erreur)                                                                                                                                               | `true`                               |
| `timeshift`               | différé du direct, en secondes : pendant la pause, la suite se charge, la reprise repart où l'image s'est arrêtée ; hls.js seulement                                                                                                  | `0`                                  |
| `retries`                 | relances avant l'erreur définitive ; `Infinity` pour une borne sans personne                                                                                                                                                          | `5`                                  |
| `firstFrameMs`            | délai de la première image                                                                                                                                                                                                            | `10000`                              |
| `stallMs`                 | lecture demandée qui n'avance plus (ni temps ni image), ou temps qui avance sans image                                                                                                                                                | `15000`                              |
| `loadHls`                 | charger hls.js autrement                                                                                                                                                                                                              | `import("hls.js")`, version complète |
| `hlsConfig`               | réglages hls.js (`Partial<HlsConfig>`) : latence du direct, tampons, politiques de chargement                                                                                                                                         | `{}`                                 |
| `hlsAttach`               | `(hls, Hls) => (() => void) \| void`, appelé sur CHAQUE instance hls.js créée (une par chargement) : écouter ses événements (`Hls.Events.INIT_PTS_FOUND`…, la classe en second argument : rien à importer) ; sa fin, à la destruction | —                                    |
| `frames`                  | `() => number \| null` : images montrées par l'application quand l'image ne vient pas de la `<video>` (décodeur logiciel) ; remplace son compteur pour la première image et le chien de garde                                         | compteur de la `<video>`             |
| `attach`                  | `PlayerAttach[]` = `(video, engine) => { stop() } \| null`, appelés quand le moteur est choisi — AVANT que la source soit posée —, arrêtés par `destroy`                                                                              | —                                    |

- **Relances** : attente de 1 s × n, plafonnée à 30 s ; compteur remis à zéro à chaque première
  image. Un `decode` avant toute image de la source n'a droit qu'à UNE relance. `unsupported`
  n'est jamais relancé. Un direct reprend au bord ; une VOD à sa position, ou au segment suivant
  après un `decode` sur une source `entry`.
- **Retour du réseau ou de la page** : une relance en attente part tout de suite à `online` (compteur
  à zéro), à `pageshow` d'une page gardée en mémoire (`persisted`), ou quand l'onglet redevient
  visible. Une erreur définitive survenue hors ligne est effacée par `online`, sauf avec
  `retries: 0` (l'application relance elle-même). Une vidéo en pause le reste. Un navigateur qui met
  la vidéo en pause en cachant la page n'est pas distingué de la personne : pas de reprise d'office.
- **Tampon derrière la lecture** (hls.js) : 30 s, ou le différé s'il est plus long (hls.js garde
  tout par défaut) ; `hlsConfig.backBufferLength` le change, `Infinity` compris.
- **Chien de garde** (une fois par seconde) : il ne compte ni la pause, ni l'onglet caché. Une
  `<video>` en erreur depuis 2 s devient un `decode`.

`IPlayer` :

| Membre                    | À savoir                                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `video`, `state`          | la `<video>` ; un instantané de l'état, recalculé à chaque lecture                                                         |
| `play()`, `pause()`       | `play()` rend la promesse de la `<video>` : son rejet (`NotAllowedError`) est à toi                                        |
| `seek(t)`                 | en secondes ; source `entry` sous hls.js : un lecteur neuf à l'instant visé ; sinon `currentTime`                          |
| `seekToLive()`            | revenir au bord du direct (HLS natif : 3 s en deçà)                                                                        |
| `suspend()`               | pause longue du direct : plus rien ne se charge, la dernière image reste ; `reload()` reprend. Sans effet en HLS natif     |
| `setAudioTrack(idOrLang)` | par `id` ou par langue : bascule à chaud (image continue, son coupé ~0,4 s) ; retenue pour les relances ; hls.js seulement |
| `setTextTrack(idOrLang)`  | sous-titres montrés, par `id` ou par langue ; `null` : aucun ; retenu pour les relances ; fichier seulement                |
| `reload()`                | relancer, erreur et compteur effacés (« Réessayer »)                                                                       |
| `subscribe(listener)`     | appelé tout de suite avec l'état courant, puis à chaque changement ; rend de quoi se désabonner                            |
| `on(type, listener)`      | `error`, `retry`, `emptying`, `firstframe` ; rend de quoi se désabonner                                                    |
| `destroy()`               | arrête tout, branchements `attach` compris                                                                                 |

`IPlayerState` :

| Champ                              | Sens                                                                                                                                                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `phase`                            | `loading` · `playing` · `waiting` (seulement après 300 ms d'attente) · `paused` · `ended` · `retrying` · `error`                                                                                                                                  |
| `engine`                           | `"hlsjs"` · `"native"` · `"file"`, `null` tant qu'il n'est pas choisi                                                                                                                                                                             |
| `live`, `paused`, `duration`       | `duration` vaut `0` tant qu'elle n'est pas connue                                                                                                                                                                                                 |
| `currentTime`                      | pendant un déplacement, l'instant visé                                                                                                                                                                                                            |
| `audioTracks`, `audioTrack`        | `{ id, lang, label, attributes? }[]` (`attributes` : les attributs `X-…` du rendu `EXT-X-MEDIA`) ; l'`id` choisi. Vide en HLS natif                                                                                                               |
| `textTracks`, `textTrack`          | `{ id, lang, label, role }[]` (`role` : la valeur de la boîte `kind`, `subtitle`…, ou `null`) ; l'`id` montré ou `null`. Vide hors fichier                                                                                                        |
| `levels`                           | `{ height, bitrate }[]` du manifeste                                                                                                                                                                                                              |
| `latency`                          | retard sur le bord du direct, en secondes ; `null` hors direct                                                                                                                                                                                    |
| `bitrate`                          | débit vidéo mesuré, en bits par seconde de média ; `null` avant le premier segment et en HLS natif                                                                                                                                                |
| `attempt`, `firstFrameMs`, `error` | relances depuis la dernière image ; ms jusqu'à la première image du dernier chargement ; l'erreur définitive ou `null`                                                                                                                            |
| `timeline`                         | `{ manifestMs, segmentMs, bufferedMs, firstFrameMs }`, en ms depuis l'appel au moteur, pour le dernier chargement ; `null` tant que l'étape n'est pas passée. Le HLS natif ne rapporte que `manifestMs` (liste lue) et `bufferedMs` (image prête) |

Événements (`on`) : `error` (`PlayerError`, définitive), `retry` (`{ attempt, delayMs, cause }`),
`emptying` (`{ reason: "load" | "retry" | "error" | "destroy" }` : la vidéo, qui montre une image,
va être vidée — émis AVANT, de façon synchrone, l'image se lit encore par `drawImage` ; jamais sur
une vidéo vide, ni pour un changement de langue), `firstframe` (`{ ms, timeline }`, à chaque
chargement : démarrage, relance, déplacement réparé).

| `PlayerError.reason` | Quand                                                                                                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unsupported`        | ni MSE ni HLS natif ; jamais relancé                                                                                                                             |
| `network`            | manifeste ou segments injoignables après les réessais du moteur ; `hls.js` qui ne se charge pas (`detail: "engine-load"` : pas installé, ou morceau introuvable) |
| `decode`             | le décodeur refuse le flux, après une reprise sur place                                                                                                          |
| `no-picture`         | aucune image en `firstFrameMs`, ou le temps avance sans image (le PAFF dans Chrome)                                                                              |
| `stalled`            | rien n'avance plus pendant `stallMs`, ou la lecture saute sans jouer (moins d'un tiers)                                                                          |

`PlayerError.detail` porte le détail du moteur pour le diagnostic (`details` de hls.js,
`media:<code>` suivi du code `PIPELINE_ERROR_…` de Chrome, `first-frame`, `stall`, `jumping`, `blind`) ; le
message est en français et ne fait pas contrat. C'est `.reason`, pas `.code`.

**Les sous-titres d'un fichier** (moteur `file`, ADR lecteur D7). Chrome ne montre pas seul une
piste `tx3g` d'un MP4 (mesuré au banc : aucune `TextTrack` sur une `<video>` nue). Le moteur charge
alors **à la demande** (`import()`) un module de 11,8 Ko gzip — le lecteur MP4 de la lib et une
source HTTP à plages — qu'une page HLS ne charge jamais. Il lit les pistes texte par des requêtes
`Range` bornées (RFC 9110 §14 ; ouverture de 64 Kio, puis fenêtres de 4 Kio), les phrases
jusqu'à 30 s devant la position (`TEXT_AHEAD_S`), et repart d'un déplacement. Chaque piste devient
une `TextTrack` de la `<video>` (`addTextTrack`) : `subtitles`, ou `captions` pour le rôle DASH
`caption` (W3C, « Sourcing In-band Media Resource Tracks », §2.3) ; chaque phrase un `VTTCue`
(W3C WebVTT §9.1), le texte `tx3g` échappé (`&`, `<` : §4.2.2). Le serveur doit répondre `206`
avec `Content-Range` ; hors origine, l'exposer (`Access-Control-Expose-Headers: Content-Range`)
— sinon pas de sous-titres (`state.textTracks` vide), sans erreur : l'image et le son n'en
dépendent pas. HLS (`EXT-X-MEDIA TYPE=SUBTITLES`) : pas encore.

`probePaff(sample, timeoutMs = 4000)` → `Promise<PaffCapability>` (`native` · `merged` · `software`
· `none`). `sample` = `{ init, segment, mime }` : les URL d'un segment d'initialisation et d'un
segment fMP4 **réellement** PAFF, servis par l'application (aucun encodeur libre n'en produit :
un extrait de la source), et leur type MSE codec compris (`video/mp4; codecs="avc1.640028"`).
L'essai pousse la séquence dans MSE d'une `<video>` hors du document : une image décodée →
`native` ; une erreur, un type refusé ou rien dans le délai → `none`. Retenu par séquence et par
page. `merged` et `software` ne sortent jamais de l'essai : l'application les déclare elle-même.

Le contrat d'URL — deux paramètres, rien d'autre :

| Paramètre         | Posé sur                                                                  | Par             | Sens                                                                                       |
| ----------------- | ------------------------------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------ |
| `paff=<capacité>` | l'URL du manifeste (`manifestUrl(url, paff?)`)                            | hls.js et natif | le serveur sert la copie, la copie réassemblée ou le ré-encodage ; absent, il choisit seul |
| `entry=1&at=<ms>` | le segment où tombe l'instant visé, VOD et direct (`entryUrl(url, atMs)`) | hls.js seul     | réparer à partir de l'image clé juste avant `at`, compté depuis le début du segment        |
| `entry=1`         | toute autre arrivée (`entryUrl(url, null)`)                               | hls.js seul     | réparer à partir de la première image clé                                                  |

## L'élément — `@nodefony/media/web/player/element` (navigateur)

`defineNodefonyPlayer(tag = "nodefony-player")` → `CustomElementConstructor` : déclare l'élément
et rend sa classe. Idempotent (un second appel rend la classe déjà déclarée sous ce nom) ; rien
n'est déclaré à l'import. Autres exports : `NODEFONY_PLAYER_TAG`, `NODEFONY_PLAYER_ATTRIBUTES`,
`NODEFONY_PLAYER_EVENTS`, `NODEFONY_PLAYER_MEDIA_EVENTS`, `NODEFONY_PLAYER_PARTS`,
`NODEFONY_PLAYER_LABELS`, `INodefonyPlayerElement`, `INodefonyPlayerEventMap`,
`INodefonyPlayerOptions`, `INodefonyPlayerLabels`, `NodefonyCanvasRenderer`, `playerKeyAction`,
`PlayerKeyAction`, `PlayerKeyZone`, `IPlayerKeyContext`, `clock`.

| Attribut     | Propriété   | Sens                                                                                  |
| ------------ | ----------- | ------------------------------------------------------------------------------------- |
| `src`        | `src`       | URL du manifeste ou du fichier ; vide : aucun lecteur                                 |
| `type`       | `type`      | type MIME de la source (`video/mp4`…) ; absent : déduit du chemin (`isHlsSource`)     |
| `live`       | `live`      | un direct                                                                             |
| `entry`      | `entry`     | VOD au segment d'arrivée réparé par le serveur (hls.js)                               |
| `paff`       | `paff`      | `native` · `merged` · `software` · `none` ; `""` ou toute autre valeur : non déclarée |
| `audio-lang` | `audioLang` | langue son de départ                                                                  |
| `autoplay`   | `autoplay`  | **absent : rien ne se lance** ; présent : lancé, un refus avalé                       |
| `muted`      | —           | posé sur la `<video>` ; la propriété `muted` est celle de la `<video>`, non reflétée  |
| `controls`   | `controls`  | la barre de commandes de secours                                                      |
| `keep-frame` | `keepFrame` | la dernière image reste quand la vidéo se vide (zap, reprise, déplacement réparé)     |
| `no-rotate`  | —           | tourner le téléphone ne met plus la vidéo en plein écran                              |
| `no-idle`    | —           | les commandes ne s'effacent plus d'elles-mêmes : l'application s'en charge            |

Tout attribut changé — sauf `muted`, `controls`, `keep-frame`, `no-rotate` et `no-idle` — reconstruit le lecteur au microtâche suivant ;
la propriété `options` aussi. `load()` reconstruit tout de suite et annule la reconstruction
programmée : après `src = …`, `load()` puis `play()` trouve le lecteur.

- **Contrat `HTMLVideoElement`** : `currentTime` (écrit : `seek`), `duration`, `paused`, `ended`,
  `muted`, `volume` (borné à 0…1), `playbackRate`, `readyState`, `buffered`, `seekable`,
  `videoWidth`, `videoHeight`, `error` (la `MediaError` de la `<video>`), `play()`, `pause()`,
  `load()`, `canPlayType()`, `requestPictureInPicture()`.
- **Le lecteur** : `video`, `canvas`, `player` (`IPlayer | null`), `state` (`IPlayerState |
null`), `options` (`INodefonyPlayerOptions` = `IPlayerOptions` sans `source`, `paff`,
  `autoplay`, `audioLang`), `labels` (`Partial<INodefonyPlayerLabels>`, posé par-dessus ceux de
  la langue de la page), `canvasRenderer` (`(video, canvas) => { stop() } | null` : le canvas est
  montré s'il rend une poignée), `setAudioTrack(idOrLang)`, `setTextTrack(idOrLang | null)`,
  `textTracks` (ceux de la `<video>` : les sous-titres d'un fichier y sont posés), `seekToLive()`, `suspend()`,
  `reload()`, `toggleFullscreen()` (l'élément entier ; sans l'API ou refusé — iPhone — il remplit
  lui-même la fenêtre, `data-fill`, avec ses commandes), `fullscreen` (vrai dans les deux cas ;
  `fullscreenchange` bulle dans les deux cas).
- **Événements** : ceux de la `<video>` (`NODEFONY_PLAYER_MEDIA_EVENTS` : `play`, `pause`,
  `playing`, `waiting`, `timeupdate`, `volumechange`, `ended`…) relayés tels quels, SANS bulle ;
  `statechange` (`CustomEvent<IPlayerState>`), `retry`, `firstframe` en `bubbles` + `composed` ;
  `error` (`CustomEvent<PlayerError>`, l'erreur définitive du lecteur) SANS bulle, comme celle
  d'une `<video>` — l'`error` de la `<video>` n'est pas relayé : lire `el.error`.
- **`keep-frame`** (ADR lecteur, D6) : à `emptying`, l'image affichée est copiée dans
  `part="still"` à la taille où elle s'affiche (boîte × `devicePixelRatio`) — ou tenue par le
  canvas du désentrelaceur, sans copie — jusqu'à la première image suivante ; l'hôte porte
  `data-frame-kept` pendant ce temps (pour un voile translucide, par ex.). Noir en erreur
  définitive, au départ de l'élément, ou `keep-frame` retiré. Sans lui : noir, comme une
  `<video>`, canvas du désentrelaceur compris. Mesuré au banc Chrome : changement de source
  ≈ 2 ms dans la page, copie comprise.
- **Habillage** : `::part(screen | video | canvas | still | spinner | message | retry | controls | play |
seek | time | live | mute | volume | rate | text | audio | pip | fullscreen)` ; `--nodefony-player-aspect` force le format
  du canvas — un NOMBRE (`1.7778`), pas `16/9` ; l'hôte est en `aspect-ratio: 16/9` par défaut ;
  `data-idle` posé après 3 s sans geste pendant la lecture (commandes effacées). Feuille adoptée,
  aucun `style` dans le gabarit : une CSP stricte ne la refuse pas. Pictogrammes en SVG, sans
  police (un système sans émojis, comme le Chromium d'un Raspberry Pi, les montre) : `play`,
  `mute` et `fullscreen` portent leurs deux icônes et `data-on` quand l'état est actif (en
  lecture, muet, en plein écran). Un navigateur qui ignore les pixels non carrés (Chromium du
  Pi) : `--nodefony-player-aspect: 1.7778` et `::part(video) { object-fit: fill }`.
- **Langue** : le `lang` le plus proche dans la page choisit les textes à l'insertion
  (`playerLabels(lang)` : `fr-CA` → français ; inconnue → anglais ; pas de `lang` → français).
  Une langue de plus : `NODEFONY_PLAYER_LANGUAGES.set("de", { … })` avant de poser le lecteur.
- **Au doigt** : un toucher montre ou cache les commandes, et n'actionne jamais un bouton effacé ;
  deux touchers sur un côté : ±10 s (VOD), au milieu : plein écran. À la souris : clic, lecture ou
  pause ; double clic, plein écran. **Tourner un téléphone** pendant la lecture : plein écran, et
  retour en le redressant (`fullscreenOnRotate({ playing, fullscreen, toggle })` → l'arrêt, exporté
  pour un lecteur à toi).
- **Largeur** (`@container`, sur la barre) : sous 44 em, volume et vitesse s'effacent ; 27 em, la
  durée et l'image dans l'image ; 19 em, langue et sous-titres ; 13 em, le muet. Les touches
  restent. Rien ne déborde de 160 px à 1280 px, texte à 200 % compris.
- **Plein écran de repli** : le reste de la page est `inert`, Échap sort où que soit le focus, la
  page revient où elle était. Sans `popover` (iOS 16), un ancêtre `transform` ou
  `backdrop-filter` l'enferme encore.
- **Déplacé dans la page** (`append` ailleurs), il garde son lecteur et sa position.
- **Slots `start` et `end`** : TES boutons dans la barre de la lib — après la lecture, et avant l'image
  dans l'image. Les flèches les parcourent avec les autres (sauf un `role` ou un bouton désactivé) ; une
  touche que ton bouton traite (`preventDefault`) n'agit pas deux fois. À préférer à une barre refaite :
  taille au doigt, plein écran d'iPhone, langues et focus y sont déjà réglés. **Slot `overlay`** : ce qui
  se pose entre l'image et la barre (titre, attente, panneau).
- **`fullscreenHost`** (`{ active, toggle() } | null`) : quand c'est un cadre à toi qui passe en plein
  écran (la vidéo et son guide), le bouton, `f` et le double toucher y mènent. Repose l'objet quand
  `active` change.
- **Retard sur le direct** : le bouton dit « Direct −12 s » quand on a pris plus de 6 s sur le plus
  court retard atteint depuis le chargement ; le toucher y ramène. Le retard NORMAL d'un flux (trois
  segments d'ordinaire, RFC 8216 § 6.3.3) n'est pas affiché : ce n'est pas un retard de la personne.
- **Slot `controls`** : tes commandes y remplacent la barre de secours. Leur nom accessible
  contient le texte visible (WCAG 2.5.3 ; axe `label-content-name-mismatch`).
- **Sans `controls` ni slot rempli, l'élément est une surface** : ni `tabindex`, ni touches, ni
  clic. Avec : `tabindex="0"` (sauf s'il vient de l'application), `role="region"`, `aria-label`
  (`labels.player`), `aria-keyshortcuts` ; un clic sur l'image lit ou met en pause — un panneau
  posé dessus arrête la propagation de ses clics.

Touches (`playerKeyAction(key, context)`, pure ; ignorées avec Ctrl, Méta ou Alt) :

| Où                         | Touches                                                                                                                                                                                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| partout                    | `MediaPlayPause`, `MediaPlay`, `MediaPause`/`MediaStop` ; `m` muet ; `f` plein écran ; `a` langue suivante ; `c` sous-titres suivants, puis aucun ; `+`/`-` volume ; Échap, `GoBack`, `BrowserBack` : quitter le plein écran (hors plein écran, laissées à l'application) |
| l'écran (focus sur l'hôte) | Entrée, Espace, `k` : lire ou mettre en pause ; ← `j` / → `l` : −10 s / +10 s (VOD seulement) ; ↓ : vers les commandes                                                                                                                                                    |
| un bouton                  | ← / → : commande précédente ou suivante ; ↑ : vers l'écran ; Entrée, Espace : le clic du bouton                                                                                                                                                                           |
| la barre de position       | ← / → : −10 s / +10 s ; ↑ : vers l'écran ; ↓ : vers les boutons (volume : ← / → au curseur)                                                                                                                                                                               |

Typage : la balise est déclarée dans `HTMLElementTagNameMap` (`querySelector("nodefony-player")`
rend un `INodefonyPlayerElement`). `INodefonyPlayerEventMap` étend
`Omit<HTMLMediaElementEventMap, "error">` : l'`error` y est un `CustomEvent<PlayerError>`. Pour
un gabarit Svelte, l'application déclare la balise elle-même :

```ts
import type { HTMLAttributes } from "svelte/elements";
import type {
  INodefonyPlayerElement,
  INodefonyPlayerEventMap,
} from "@nodefony/media/web/player/element";

declare module "svelte/elements" {
  interface SvelteHTMLElements {
    "nodefony-player": Omit<
      HTMLAttributes<INodefonyPlayerElement>,
      "onerror"
    > & {
      src?: string;
      live?: boolean;
      entry?: boolean;
      controls?: boolean;
      onerror?: (e: INodefonyPlayerEventMap["error"]) => void;
      onstatechange?: (e: INodefonyPlayerEventMap["statechange"]) => void;
    };
  }
}
```

**Dans chaque front** — la balise est du HTML standard (Custom Elements, HTML « Custom
elements ») : tout front qui affiche du HTML l'affiche. La lib ne livre **aucun** adaptateur de
framework, et c'est voulu (ADR du lecteur, D1-D2) : toute l'intelligence est dans le moteur, une
correction vaut pour tous les fronts.

| Front    | Ce qu'il faut                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| HTML, JS | `defineNodefonyPlayer()` une fois, puis la balise                                                                               |
| Svelte 5 | rien de plus ; pour le typage du gabarit, la déclaration ci-dessus                                                              |
| React 19 | rien de plus (React 19 gère les éléments personnalisés) ; typage : déclarer la balise dans `JSX.IntrinsicElements`              |
| Vue 3    | dire au compilateur que la balise vient du navigateur : `compilerOptions.isCustomElement: (tag) => tag.startsWith("nodefony-")` |
| Angular  | `schemas: [CUSTOM_ELEMENTS_SCHEMA]` sur le composant qui l'emploie                                                              |

Seule l'application Svelte est essayée ; React, Vue et Angular suivent leur documentation, sans
essai dans ce dépôt. Sans la balise, `createPlayer(video, { source })` pilote une `<video>`
ordinaire pour des commandes à soi. Un petit adaptateur (hook React, composable Vue, une vingtaine
de lignes qui relaient `subscribe` dans l'état du framework) ne s'écrit **qu'à la demande d'une
application** (ADR du lecteur, D3), sur le modèle de `nodefony/react` ou `nodefony/vue`.

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/web/player`

| Export                 | Nature              | Ce que c'est                                      |
| ---------------------- | ------------------- | ------------------------------------------------- |
| `forgetPaffProbes`     | fonction (interne)  | Oublie les essais retenus.                        |
| `hlsVideoFeed`         | fonction            | Le même pour l'image (`openLiveVideo`)            |
| `IAudioRelayTarget`    | interface           | Une cible, et sa fin.                             |
| `IFileText`            | interface           | Les sous-titres d'un MP4 en cours de lecture.     |
| `IFileTextOptions`     | interface           | Réglages des sous-titres d'un MP4 ouvert tel quel |
| `IPlayerClock`         | interface (interne) | Une horloge, remplaçable par les tests.           |
| `PlayerEmptyingReason` | type                | Pourquoi la vidéo va être vidée (`emptying`).     |

### `@nodefony/media/web/player/element`

| Export                    | Nature    | Ce que c'est                          |
| ------------------------- | --------- | ------------------------------------- |
| `INodefonyFullscreenHost` | interface | Le plein écran tenu par l'application |
| `IRotatable`              | interface | Ce que la rotation pilote.            |

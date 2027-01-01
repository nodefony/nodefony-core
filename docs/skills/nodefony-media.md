---
title: "nodefony-media — fiche de skill"
navTitle: nodefony-media
lang: fr
audience: [developer]
topic: skills
status: stable
updated: 2026-12-31
generated: .claude/skills/nodefony-skill/scripts/skills-doc.mjs
source: "src/packages/@nodefony/media/skills/nodefony-media/SKILL.md"
---

# `nodefony-media`

> Son, image et conteneurs d'une application Nodefony, au navigateur et au serveur, par `@nodefony/media` plutôt qu'hls.js, un AudioContext, un relais HLS ou un MP4 écrits à la main.

📍 [Documentation](../index.md) › [Outillage agents](../outillage-agents.md) › **nodefony-media**

> [!TIP]
> 🟢 **Conforme** au standard [Agent Skills](https://agentskills.io/specification.md) — _Anthropic (standard ouvert)_.
> ℹ️ **6/6** contrôles normatifs (MUST) · 🛡️ **3/3** projet · 💡 **1/1** recommandé (SHOULD) · 🏷️ `v1.0.0`.

> [!NOTE]
> Fiche **générée** par `.claude/skills/nodefony-skill/scripts/skills-doc.mjs` à partir du `SKILL.md`. Ne pas l'éditer :
> corriger le skill, puis régénérer.

| | |
| --- | --- |
| Version | `1.0.0` |
| Famille | Autres |
| Corps | 348 lignes |
| Coût d'activation | ~10 513 tokens (le corps est chargé à l'invocation) |
| Description | 1020 / 1024 caractères |
| Déclencheurs | 25 |
| Ressources `references/` | 13 page(s), 84 fichiers au total |
| Scripts | 9 |
| Conformité | ✅ conforme au standard |

## Ce qu'il fait

Son, image et conteneurs d'une application Nodefony, au navigateur et au serveur, par `@nodefony/media` plutôt qu'hls.js, un AudioContext, un relais HLS ou un MP4 écrits à la main. À charger AVANT de brancher un son, un lecteur, une console ou une piste, avant de servir un direct ou un enregistrement (services `MediaLiveService`, `MediaRecordingsService`), avant d'enregistrer une prise, d'envoyer l'image vers un écran ou de recevoir la télévision. Mène par BESOIN à la bonne façade, donne des recettes compilées, ce qui rate sans un message (geste, autoplay, CORS, CSP, PAFF) et l'outil qui le prouve.

## Prérequis

Ce que le décor doit fournir pour que ses scripts disent quelque chose : **ffmpeg et ffprobe (PATH** · **ou variables ci-dessus)** · **Node 18 ou plus ; ni ffmpeg ni ffprobe** · **un navigateur qui a `requestVideoFrameCallback` et WebCodecs (`VideoFrame`)** · **Node 18 ou plus (fetch) ; ni ffmpeg ni ffprobe** · **ffmpeg (PATH** · **ou variable ci-dessus)** · **un navigateur qui a `requestVideoFrameCallback` ; `long-animation-frame` : Chrome 123 ou plus** · **Node 18 ou plus ; la source joignable en TCP (RTSP) et en UDP (RTP) ; ni ffmpeg ni ffprobe** · **un navigateur qui a `requestVideoFrameCallback` et `longtask` (Chrome)**.

## Skills voisins

Ce skill en nomme d'autres — pour déléguer, ou pour dire ce qu'il ne fait pas :

[`browser`](nodefony-browser.md)

## Quand il se déclenche

Formulations qui doivent conduire à l'**invoquer** (et non à lire ses fichiers) :

`pas de son` · `vumètre` · `langue audio` · `console de mixage` · `mix-minus` · `lecteur vidéo` · `nodefony-player` · `hls.js` · `servir un direct` · `compter les spectateurs` · `relire un enregistrement` · `la vidéo ne se lit pas` · `zap lent` · `PAFF` · `AudioContext` · `binaural` · `conteneur MP4` · `sous-titres` · `codec audio` · `prise MP4` · `second écran` · `multiview` · `mélangeur d'images` · `RTSP` · `clé TNT`

## Ce que contient le corps

- 1. Où tu es — deux lecteurs
- 2. Quand m'utiliser — et quand passer la main
- 3. Les entrées — chacune ne pèse que ce qu'elle contient
- 4. Quel besoin → quelle façade
- 5. Le geste — tout commence là
- 6. Ce qui rate SANS UN MESSAGE
- 7. Diagnostic — du symptôme à la cause
- 8. Prouver que c'est fait
- 9. Les normes
- 10. Hors de la lib
- 11. Les références — n'ouvre que celle qu'il te faut

## Références (chargées à la demande)

Détail déporté hors du corps — chargé seulement quand la tâche l'exige (divulgation progressive).

| Fichier | Ce qu'il couvre | Lignes |
| --- | --- | --: |
| `references/api.md` | API — l'index des entrées | 36 |
| `references/bs2127.md` | Le rendu des objets ITU-R BS.2127 dans la lib (D23) | 72 |
| `references/ffmpeg.md` | ffmpeg — servir et vérifier du média pour un navigateur | 286 |
| `references/gstreamer.md` | GStreamer — le même vocabulaire côté serveur ou boîtier | 65 |
| `references/lecteur.md` | Lire et servir la vidéo — le détail | 273 |
| `references/mesures.md` | Mesures — ce que coûte le son du navigateur, et comment le mesurer | 409 |
| `references/normes.md` | Normes — ce qui fait foi pour le son et la vidéo du navigateur | 188 |
| `references/outils.md` | Outils — la question, la commande, ce qu'on lit | 264 |
| `references/pieges.md` | Pièges par domaine | 838 |
| `references/reception.md` | Recevoir la télévision — box, clé TNT, IPTV — et la servir sans encodeur | 150 |
| `references/recettes.md` | Recettes — compilées, à copier | 197 |
| `references/video.md` | Vidéo dans le navigateur — ce qui casse, et le geste | 207 |
| `references/webassembly.md` | WebAssembly — quand oui, quand non | 71 |

_(+ 71 fichiers dans des sous-dossiers : specs et normes bundlées hors ligne.)_

## Scripts embarqués

Rôle, invocation, options et variables d'environnement — **extraits du source** de chaque
script, donc toujours à jour après régénération.

| Script | Rôle | Options | Variables d'environnement |
| --- | --- | --- | --- |
| `scripts/decode-check.mjs` | Décode un fichier ou des segments ENTIERS et dit si le décodeur s'en plaint — la question que pose un navigateur, qui refuse en bloc ce qu'ffmpeg signale (Chrome : `PIPELINE_ERROR_DECODE`, hls.js : `fragParsingError`). | `--strict` `--video` `--audio` `--init` `--duration` `--timeout` | `NF_FFMPEG_PATH` `NF_FFPROBE_PATH` |
| `scripts/fragment-dates.mjs` | Dates des images d'un direct HLS en fMP4, segment par segment : deux images à la même date, et leur rang dans le segment. Un lecteur natif saccade dessus ; hls.js, servi en TS, n'a rien (le muxeur HLS fMP4 de ffmpeg 9.0.1 donne à la première image d'un segment le décalage d'affichage de la première du flux ; remède : `repairFirstDate`, `@nodefony/media/format`). | `--track` `--timescale` | — |
| `scripts/frame-clocks.js` | À COLLER dans la console du navigateur (outils de développement), page ouverte, vidéo en lecture — ce n'est pas un script Node. | — | — |
| `scripts/hls-check.mjs` | Vérifie un manifeste HLS contre les règles de la RFC 8216 qu'un lecteur fait payer — en silence ou par un arrêt : durée cible, fin de liste, rendus audio, disponibilité des segments, et, en direct, stabilité entre deux relectures. Suit un manifeste principal jusqu'à ses listes de médias. | `--live` `--segments` `--origin` `--timeout` | — |
| `scripts/levels.mjs` | Mesure de référence d'un fichier son, par ffmpeg : crête et efficace (RMS) par canal (`astats`), intensité intégrée, plage et crête vraie selon ITU-R BS.1770 / EBU R128 (`ebur128`). Sert d'ÉTALON pour vérifier un vumètre ou un relevé LUFS du navigateur sur le même fichier. | `--start` `--duration` `--stream` `--timeout` | `NF_FFMPEG_PATH` |
| `scripts/page-frames.js` | À COLLER dans la console du navigateur (outils de développement), page ouverte, vidéo en lecture — ce n'est pas un script Node. | — | — |
| `scripts/probe.mjs` | Dit ce qu'un fichier ou un flux média va poser comme problème à un NAVIGATEUR, avant de le servir : pistes son (codec, profil, langue, rôle), codecs qu'aucun navigateur ne garantit, vidéo entrelacée, images codées par trame (PAFF), images clés IDR ou non, paramètres SPS/PPS absents du début, écart de départ entre le son et l'image. | `--frames` `--timeout` | `NF_FFMPEG_PATH` `NF_FFPROBE_PATH` |
| `scripts/rtsp-probe.mjs` | Écoute un direct RTSP SANS ffmpeg (RFC 2326, transport RTP sur UDP) : ce que la source annonce (pistes, délai de session), ce qu'elle répond aux signes de vie, quand les paquets s'arrêtent et reprennent, combien se perdent, et si elle dit au revoir (RTCP BYE, RFC 3550 §6.6). Répond à « la source coupe-t-elle la session, au bout de combien, et le dit-elle ? » — ce qu'ffmpeg ne montre pas : il s'arrête, ou se tait. | `--duration` `--keepalive` `--dump` `--timeout` | — |
| `scripts/take-steps.js` | À COLLER dans la console du navigateur (outils de développement), page de la console ouverte, source vidéo branchée, AVANT d'appuyer sur REC — ce n'est pas un script Node. | — | — |

**Invocation telle que documentée dans chaque script :**

```bash
node scripts/decode-check.mjs segment_00042.ts
node scripts/fragment-dates.mjs seg_00001.m4s seg_00002.m4s …
coller dans la console du navigateur, vidéo en lecture
node scripts/hls-check.mjs https://exemple.test/live/index.m3u8
node scripts/levels.mjs voix.wav
coller dans la console du navigateur, vidéo en lecture, puis agir sur la page pendant 90 s
node scripts/probe.mjs enregistrement.ts
node scripts/rtsp-probe.mjs rtsp://source.exemple.test/flux
coller dans la console du navigateur AVANT de lancer la prise (`createMp4Capture`, Worker d'encodage) ; `window.stopTakeSteps()` l'arrête
```

**Toutes les variables lues par ce skill** : `NF_FFMPEG_PATH` · `NF_FFPROBE_PATH`

### Détail des scripts auto-documentés

#### `scripts/decode-check.mjs`

Produit : JSON par fichier : `ok`, `exit`, `errors` (message → nombre), `ignored`, `hints` ; code 1 si un fichier échoue, 2 si l'usage ou l'outil est en cause

```bash
node scripts/decode-check.mjs segment_00042.ts
node scripts/decode-check.mjs entree.ts suite.ts --strict
node scripts/decode-check.mjs seg_00042.m4s --init init.mp4
node scripts/decode-check.mjs https://exemple.test/live/index.m3u8 --duration 10
```

| Option | Rôle |
| --- | --- |
| `--strict` | s'arrête à la première erreur (seuil d'un segment d'entrée) |
| `--video` | décode la vidéo seule (`-map 0:v:0`) |
| `--audio` | décode le son seul (`-map 0:a`) |
| `--init` | segment d'initialisation d'un MP4 fragmenté (`init.mp4`), lu devant chaque fichier |
| `--duration` | ne décode que les N premières secondes (indispensable sur un direct) |
| `--timeout` | délai accordé à ffmpeg par fichier, en secondes (défaut 120) |

| Variable | Rôle |
| --- | --- |
| `NF_FFMPEG_PATH` | chemin d'ffmpeg s'il n'est pas dans le PATH (à défaut : FFMPEG_PATH) |
| `NF_FFPROBE_PATH` | chemin d'ffprobe s'il n'est pas dans le PATH (à défaut : FFPROBE_PATH) |

#### `scripts/fragment-dates.mjs`

Produit : texte : le nombre d'images et de dates en double, puis une ligne par date en double (instant, fichier et rang de chaque image) ; code 1 s'il y en a, 2 pour un mauvais usage

```bash
node scripts/fragment-dates.mjs seg_00001.m4s seg_00002.m4s …
```

| Option | Rôle |
| --- | --- |
| `--track` | numéro de piste de l'image (défaut 1) |
| `--timescale` | unités par seconde de la piste (défaut 90000) |

#### `scripts/frame-clocks.js`

Produit : JSON dans la console, après 20 s : `frames`, `first`, `last` (`t`, `mediaTime`, `frameTime`, `currentTime`, en s), `gapMin`, `gapMax` (`frameTime − mediaTime`), `jumps` (les 15 premiers sauts de cet écart de plus de 20 ms), `jumpCount`

```bash
coller dans la console du navigateur, vidéo en lecture
```

#### `scripts/hls-check.mjs`

Produit : JSON : `playlists` (une par manifeste lu), `findings` (`level`, `rule`, `where`, `message`) ; code 1 si une `error`, 2 si le manifeste de départ est illisible

```bash
node scripts/hls-check.mjs https://exemple.test/live/index.m3u8
node scripts/hls-check.mjs https://exemple.test/live/index.m3u8 --live 2
node scripts/hls-check.mjs https://media.exemple.test/index.m3u8 --origin https://app.exemple.test
node scripts/hls-check.mjs ./sortie/index.m3u8
```

| Option | Rôle |
| --- | --- |
| `--live` | relit chaque liste de médias N fois, une durée cible d'écart (direct) |
| `--segments` | `off` : n'essaie pas de charger le premier et le dernier segment |
| `--origin` | origine de la page qui lira le flux : vérifie que manifestes et segments l'autorisent (CORS) |
| `--timeout` | délai d'une requête, en secondes (défaut 10) |

#### `scripts/levels.mjs`

Produit : JSON : `channels` (crête et RMS en dBFS), `overall`, `loudness` (I en LUFS, LRA en LU, crête vraie en dBTP) ; `"-inf"` pour le silence ; code 2 si l'entrée, la piste ou l'outil manque

```bash
node scripts/levels.mjs voix.wav
node scripts/levels.mjs emission.ts --start 30 --duration 20
node scripts/levels.mjs emission.ts --stream 0:a:m:language:fra
```

| Option | Rôle |
| --- | --- |
| `--start` | début de la fenêtre, en secondes |
| `--duration` | durée de la fenêtre, en secondes (indispensable sur un direct) |
| `--stream` | piste son à mesurer, en spécificateur ffmpeg (défaut `0:a:0`) |
| `--timeout` | délai accordé à ffmpeg, en secondes (défaut 120) |

| Variable | Rôle |
| --- | --- |
| `NF_FFMPEG_PATH` | chemin d'ffmpeg s'il n'est pas dans le PATH (à défaut : FFMPEG_PATH) |

#### `scripts/page-frames.js`

Produit : dans la console, après 91 s : deux tables (images manquées, blocages de plus de 80 ms) puis un JSON : `callbacks`, `missed`, `tabs`, `longFrames`, `totalBlockedMs`, `worst` (les 8 blocages les plus longs : `at`, `ms`, `blocking`, `scripts`)

```bash
coller dans la console du navigateur, vidéo en lecture, puis agir sur la page pendant 90 s
```

#### `scripts/probe.mjs`

Produit : JSON : `streams` (une entrée par piste), `video` (comptes H.264 de l'échantillon), `warnings` (ce qui cassera, et le geste) ; code 2 si l'entrée ou l'outil manque

```bash
node scripts/probe.mjs enregistrement.ts
node scripts/probe.mjs https://exemple.test/live/index.m3u8 --frames 500
```

| Option | Rôle |
| --- | --- |
| `--frames` | images vidéo analysées (défaut 250, ≈ 10 s à 25 images/s) |
| `--timeout` | délai accordé à ffprobe puis à ffmpeg, en secondes (défaut 120) |

| Variable | Rôle |
| --- | --- |
| `NF_FFMPEG_PATH` | chemin d'ffmpeg s'il n'est pas dans le PATH (à défaut : FFMPEG_PATH) |
| `NF_FFPROBE_PATH` | chemin d'ffprobe s'il n'est pas dans le PATH (à défaut : FFPROBE_PATH) |

#### `scripts/rtsp-probe.mjs`

Produit : JSON : `describe`, `media`, `setup` (`status`, `transport`, `sessionTimeoutS`), `play`, `packets`, `lost`, `rtcpReports`, `bye`, `silences` (`atS`, `ms`), `keepalives` (`sent`, `refused`), `alive`, `findings` ; code 1 si la source refuse, se tait ou dit au revoir, 2 si l'usage est en cause ou si elle ne répond pas

```bash
node scripts/rtsp-probe.mjs rtsp://source.exemple.test/flux
node scripts/rtsp-probe.mjs rtsp://source.exemple.test/flux --duration 180 --keepalive 0
node scripts/rtsp-probe.mjs rtsp://source.exemple.test/flux --duration 20 --dump extrait.ts
```

| Option | Rôle |
| --- | --- |
| `--duration` | durée de l'écoute, en secondes (défaut 60, au plus 3600) |
| `--keepalive` | un signe de vie (`GET_PARAMETER`) toutes les N secondes (défaut 20) ; 0 : jamais, pour mesurer le délai de la source |
| `--dump` | fichier où garder la charge RTP reçue |
| `--timeout` | délai d'une réponse RTSP, en secondes (défaut 10) |

#### `scripts/take-steps.js`

Produit : une ligne dans la console toutes les 5 s : images montrées par la vidéo, tâches longues, images envoyées au Worker et accusées (médiane et pire, ms), durée des écritures (ms), compteurs du cœur (`frames`, `dropped`, `repeated`, `restarts`)

```bash
coller dans la console du navigateur AVANT de lancer la prise (`createMp4Capture`, Worker d'encodage) ; `window.stopTakeSteps()` l'arrête
```

## Conformité au standard Agent Skills

> [!NOTE]
> **Standard [Agent Skills](https://agentskills.io/specification.md)** — Anthropic (standard ouvert).
> **Nature** — ℹ️ _normatif_ : règle **MUST** du standard, un client conforme la refuse ;
> _recommandé_ : **SHOULD** des best-practices ; _projet_ : contrôle propre à Nodefony. La colonne
> _Règle_ cite la source exacte de chaque contrôle.

| Contrôle | Nature | État | Mesure | Règle (source) |
| --- | :---: | :---: | --- | --- |
| name conforme et égal au dossier | ℹ️ normatif | ✅ |  | spec § name : 1-64 car., minuscules alphanumériques + `-`, ni au bord ni consécutifs, = nom du dossier |
| en-tête analysable par un vrai parseur YAML | ℹ️ normatif | ✅ |  | spec § frontmatter : « YAML frontmatter » — un en-tête que YAML refuse n'est pas rendu par GitHub, alors que le parseur de l'agent, tolérant, l'accepte sans un mot |
| description de 1 à 1024 caractères | ℹ️ normatif | ✅ | 1020 | spec § description : 1-1024 car., non vide (quoi + quand) |
| aucun champ hors standard | ℹ️ normatif | ✅ |  | spec § frontmatter : seuls `name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools` (version → `metadata.version`) |
| compatibility ≤ 500 caractères (si présent) | ℹ️ normatif | ✅ | absent | spec § compatibility : 1-500 car. si fourni |
| dossier de ressources nommé `references/` | ℹ️ normatif | ✅ |  | spec § resources : le dossier de détail se nomme `references/` (pluriel) |
| aucun renvoi vers un skill inexistant | projet | ✅ |  | Nodefony : un renvoi vers un skill fusionné/retiré envoie dans le vide |
| aucun renvoi vers une ressource inexistante | projet | ✅ |  | Nodefony : un renvoi `references/x.md` vers un fichier absent envoie l'agent dans le vide |
| aucun numéro de ticket dans la prose | projet | ✅ |  | Nodefony : un numéro d'issue est un pointeur MORT dans un skill — la règle s'y écrit intemporelle (anti-journal) |
| corps < 500 lignes | recommandé | ✅ | 348 | best-practices : corps court (index) + détail en `references/` (divulgation progressive) |

_Le validateur officiel `skills-ref validate` couvre les règles normatives ; ce gate y ajoute les contrôles projet et un rappel des recommandations._

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Fiches des skills](index.md) · [Outillage agents](../outillage-agents.md)
- **Le skill lui-même** : `src/packages/@nodefony/media/skills/nodefony-media/SKILL.md` — c'est lui qu'on édite, pas cette fiche.

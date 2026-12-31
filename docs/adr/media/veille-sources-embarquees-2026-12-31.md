---
title: "Veille — le lecteur embarqué d'un autre site comme source de la console (image + son)"
lang: fr
publish: false
tags: [media, veille]
---

# Veille — le lecteur embarqué d'un autre site comme source de la console (image + son)

_Veille du 2026-12-31. Question : poser dans une tranche, image et son mixables, une vidéo ou un direct de YouTube, X, Facebook, Vimeo, Twitch, Dailymotion. Tout ce qui est écrit « mesuré » se rejoue par le banc `tests/benches/embed/` (Chrome 159.0.8154.113, macOS, sans écran sauf mention « fenêtre »). Les textes des sites et des normes ont été lus par trois recherches web bornées ; ce qui n'a pas été lu dans le texte ou pas essayé est marqué **non vérifié**. Limite ferme tenue : aucune extraction de flux, aucun téléchargement, aucun contournement (DRM, publicité, blocage d'embarquement ou d'âge)._

## Réponse courte

**Oui, dans Chrome et Edge sur ordinateur.** Le lecteur officiel est posé dans une **scène** : une page à nous, dans une fenêtre à part, qui ne porte que lui. L'onglet de la scène est capturé (W3C Screen Capture) : son image et **son son seul**, stéréo, au niveau exact, sans le son de la console. Mesuré : −60,0 dBFS reçus pour −60,0 émis de 100 Hz à 15 kHz, séparation gauche/droite > 59 dB, son de la console absent (< −130 dBFS), son 43 ms et image 11 à 60 ms après l'émission, tenue 10 minutes.

**Non dans Firefox et Safari** pour le son (leur `getDisplayMedia` n'en rend pas) : il reste l'image par le partage d'écran déjà dans la lib.

**Le droit est le vrai frein, pas la technique.** Afficher le lecteur est permis partout. Enregistrer ou rediffuser la vidéo d'un autre ne l'est nulle part sans accord, et YouTube interdit en toutes lettres de « séparer, isoler ou modifier » le son ou l'image de son lecteur (§ 6). À trancher par l'auteur avant d'écrire le pilote.

## 1. Le son — mesures

Le faux lecteur (`player.html`, servi sur un AUTRE site que la console, donc iframe hors processus comme un vrai) émet six fréquences à −60 dBFS sur les deux canaux, 440 Hz à gauche seule, 660 Hz à droite seule, un bip dans la même image qu'un flash blanc. La console émet 3000 Hz à −50,5 dBFS. Les échantillons sont lus tels que le navigateur les livre (`MediaStreamTrackProcessor`).

| Cas du banc                 | Voie                                                             | Lecteur dans le son | Console dans le son                | Canaux | Son après image |
| --------------------------- | ---------------------------------------------------------------- | ------------------- | ---------------------------------- | ------ | --------------- |
| `self-raw`                  | le lecteur dans la page de la console, son propre onglet capturé | exact               | **−50,5 dBFS : tout son niveau**   | 2      | +235 ms         |
| `self-own-raw`              | idem + `restrictOwnAudio`                                        | exact               | **−50,5 dBFS : rien n'est retiré** | 2      | +250 ms         |
| `tab-raw`, `tab-fill`       | scène à part, choisie dans la liste du navigateur                | exact               | absent (< −130)                    | 2      | +4 à +34 ms     |
| `stage`                     | scène à part qui se capture elle-même                            | exact               | absent (< −150)                    | 2      | −8 à +33 ms     |
| `tab` (réglages par défaut) | scène à part                                                     | **mono, traité**    | absent                             | 1      | +25 ms          |
| `tab-loud`                  | scène, sans `suppressLocalAudioPlayback`                         | traité              | absent                             | 1      | **+245 ms**     |
| `tab-raw --mute`            | Chrome lancé avec `--mute-audio`                                 | **silence**         | —                                  | 2      | —               |

Ce qu'il faut en retenir :

- **Le son d'un onglet est celui de tout l'onglet.** Un lecteur posé dans la page de la console ne se sépare pas : la console se retrouve dans sa propre entrée (boucle, doublon). `restrictOwnAudio` n'y change rien (mesuré) : Chrome 141 dit qu'il ne touche que le son du système d'une surface capturée (<https://developer.chrome.com/release-notes/141>), et la norme ne dit rien des iframes (<https://w3c.github.io/mediacapture-screen-share/>). **Voie écartée.**
- **Trois traitements à couper, sans quoi le son est abîmé.** Par défaut la piste annonce `echoCancellation`, `noiseSuppression` et `autoGainControl` à `true` et arrive en **mono** (gauche + droite sommées, +6 dB), 15 kHz à −11 dB, 19 kHz disparu, 10 kHz gonflé de 2 à 4 dB. Avec les trois à `false` : stéréo, niveaux exacts. Le −4 dB lu à 19 kHz est dans le son d'essai lui-même (cas `reference`, sans capture).
- **`suppressLocalAudioPlayback: true` est obligatoire**, pour deux raisons : la scène ne joue plus dans les enceintes (norme : « SHOULD stop relaying audio to the local speakers, but that audio MUST still be captured »), et la capture ne suit plus le tampon de la carte son — 43 ms au lieu de 277 ms ce jour-là (sortie annoncée à 240 ms de latence). Le silence dans les enceintes n'a pas été mesuré au micro : **non vérifié à l'oreille**.
- **La fréquence et la taille des blocs suivent la sortie son du système** : 48 000 Hz par blocs de 480 au début de la séance, 44 100 Hz par blocs de 128 après le passage de la machine sur un casque Bluetooth. Un changement de sortie PENDANT une capture : **non essayé**.
- **Les dates des deux pistes ne sont pas comparables** : image ≈ 80 000 000 ms (horloge de la machine), son ≈ 4 000 ms (départ de la capture). La synchro se juge à l'arrivée, comme pour un partage d'écran.
- **`--mute-audio` rend la capture muette** : c'est ce qui avait fait croire au silence.
- **Tenue 10 minutes** (`tab-raw --seconds 10 --slices 60`, 60 tranches de 10 s) : 29,7 à 30,2 images/s, un seul trou d'image de 238 ms ; son toujours à −60,0 dBFS, latence 41,6 à 44,4 ms du début à la fin ; **un** accroc de son (11,6 ms perdus, une rupture de phase) ; écart son − image médian entre −18 et +18 ms selon la tranche, sans dérive (il se promène dans une période d'image). Flux vivants à la fin.
- **Scène recouverte ou cachée** (fenêtre) : glissée sous la fenêtre de la console, 30 images/s, aucun changement de visibilité ; ouverte en onglet derrière la console, elle passe `hidden` puis redevient `visible` 1,6 s plus tard d'elle-même, 30 images/s tout du long. Chrome garde vivant un onglet capturé.
- **Borner la taille** : sans contrainte, Chrome a rendu 2800 × 1452 pour une fenêtre de 720 × 373, à 20 images/s ; avec `width ≤ 1280, height ≤ 720, frameRate ≤ 30`, 1280 × 664 à 30.

Les autres idées de son, regardées et closes :

- **Capture Handle** : identité de l'onglet capturé, aucune piste son (<https://w3c.github.io/mediacapture-handle/identity/>).
- **Document Picture-in-Picture** : la fenêtre est une « fenêtre » pour la capture, et une fenêtre n'a pas de son sous macOS ni Linux (« On Linux and macOS, only the audio of a tab can be captured », données de compatibilité MDN). **Non essayé.**
- **Extension `chrome.tabCapture`** : son et image d'un onglet sans liste à choisir, mais c'est une extension à installer (<https://developer.chrome.com/docs/extensions/reference/api/tabCapture>). À garder pour une box en kiosque si les drapeaux ne suffisent pas.
- **Web Audio sur l'iframe** : impossible, la page hôte n'atteint ni l'élément ni le son d'un document d'une autre origine.

## 2. L'image — recadrage

- `cropTo` (W3C Region Capture, <https://w3c.github.io/mediacapture-region/>) : juste, y compris avec la cible passée d'une fenêtre à l'autre par `postMessage` (« CropTarget objects are serializable »), et sur un clone de la piste (`tab-clone`).
- `restrictTo` (Element Capture, <https://screen-share.github.io/element-capture/>) : l'essai d'hier se comprend. Sur l'iframe nue : **0 image, aucune erreur** (`self-restrict-frame`). Sur la même iframe avec `isolation: isolate` : juste (`self-restrict-frame-isolated`). Ce n'est pas l'autre origine, c'est la condition de la norme : la cible doit former un contexte d'empilement, sinon « abort without producing a new frame ». Depuis un autre onglet : `NotAllowedError: Invalid target` (`tab-restrict`) — Chrome ne l'ouvre qu'à l'auto-capture.
- **Ni l'un ni l'autre n'est nécessaire** : quand le lecteur remplit la scène, l'onglet capturé EST le lecteur (`tab-fill`, `stage`). Moins de dépendances, même résultat.
- **Deux lecteurs dans une scène** (une demande, deux images, un son mêlé) : justes au premier essai en fenêtre, puis **instables** — sur huit passages, cinq avec un lecteur rendu au fond de la scène ou sans image. Cause non trouvée. **Écarté : une scène par source.**

## 3. La demande à la personne

La norme interdit de mémoriser l'accord (« The user agent MUST NOT store a granted permission entry ») et exige un geste (« does not have transient activation » → `InvalidStateError`). Mesuré en plus :

- **La page qui demande doit être devant** : la console derrière sa scène fraîchement ouverte reçoit `InvalidStateError: Invalid state` (`tab-raw --window --no-front`).
- **La scène peut se capturer elle-même** (`preferCurrentTab`) et la console, de même origine, lit son flux par la fenêtre (`stage.captured`) : image et son mesurés justes d'une fenêtre à l'autre (`stage`, `stage --window`). La demande devient une question simple, sans liste où chercher ni mauvais onglet possible, et le geste fait dans la scène est aussi celui que la lecture avec son réclame.

|                      | Scène qui se capture (recommandé)     | Scène choisie dans la liste                                      |
| -------------------- | ------------------------------------- | ---------------------------------------------------------------- |
| Console              | 1 clic : « Ajouter » (ouvre la scène) | 2 clics : « Ajouter », puis « Capturer » une fois revenue devant |
| Scène                | 1 clic : « Démarrer »                 | 1 clic : lecture, dans le lecteur                                |
| Navigateur           | 1 clic : autoriser                    | 2 clics : l'onglet, puis partager                                |
| **Total par source** | **3**                                 | **5**                                                            |

Le texte exact des boîtes de Chrome n'a pas été relevé (les essais répondent par drapeaux) : `run.mjs stage --window --manual` les montre telles quelles. **À constater à la main une fois.**

- **Une demande pour plusieurs sources : non**, dès qu'il faut un son par source (un onglet = un son). Une demande par source.
- **Kiosque (Chromium lancé par nous)** : `--auto-accept-this-tab-capture` répond à la place de la personne (c'est ce que fait le banc) : 0 clic du navigateur. `--auto-select-tab-capture-source-by-title=<titre>` choisit l'onglet dans la liste. Les politiques d'entreprise (`TabCaptureAllowedByOrigins`…) : **non vérifié**.
- **Conditional Focus** (`CaptureController.setFocusBehavior("focus-capturing-application")`) : accepté, la console reste devant. `surfaceSwitching: "exclude"`, `monitorTypeSurfaces: "exclude"`, `selfBrowserSurface: "exclude"` : acceptés, ils réduisent la liste aux onglets. **Captured Surface Control** (molette, zoom vers l'onglet capturé) : présent dans Chrome 159, sans emploi ici — le lecteur se pilote par son API.

## 4. Le lecteur

| Site        | Adresse collée → embarquement                                                                                                      | Pilotage officiel                                                                                                   | Ce qui bloque                                                                                                       | Essai                                                                                                                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| YouTube     | `youtube.com/watch?v=ID`, `youtu.be/ID`, `/shorts/ID`, `/live/ID` → `https://www.youtube.com/embed/ID` (ou `youtube-nocookie.com`) | IFrame Player API : lecture, pause, position, durée, volume, états, erreurs ; direct : `getDuration` = temps écoulé | 101/150 : le propriétaire refuse l'embarquement ; 153 : pas de `Referer` ; âge ; 200 × 200 au moins                 | **mesuré** : prêt, lecture, 29,4 images/s, stéréo −30 dBFS depuis `http://localhost` ; **153 mesuré** avec `referrerpolicy="no-referrer"` |
| Vimeo       | `vimeo.com/ID` → `https://player.vimeo.com/video/ID`                                                                               | `player.js` : le plus complet (position, qualité, événements)                                                       | liste de domaines du propriétaire, mot de passe                                                                     | **mesuré** : image et son stéréo −37 dBFS                                                                                                 |
| Twitch      | `twitch.tv/CHAÎNE`, `/videos/ID` → `https://player.twitch.tv/?channel=…&parent=HÔTE`                                               | `Twitch.Player`                                                                                                     | `parent` obligatoire, HTTPS (sauf `localhost`), 400 × 300 au moins ; adresse IP privée comme `parent` : non vérifié | non essayé                                                                                                                                |
| Dailymotion | `dailymotion.com/video/ID` → `https://geo.dailymotion.com/player/PLAYER.html?video=ID`                                             | script du lecteur ; **seul à annoncer la publicité** (`AD_START`…)                                                  | un identifiant de lecteur (compte) ; `Referer` exigé                                                                | non essayé                                                                                                                                |
| Facebook    | `facebook.com/PAGE/videos/ID` → `https://www.facebook.com/plugins/video.php?href=…`                                                | SDK : lecture, pause, position, volume                                                                              | vidéo publique seulement ; lecture automatique muette                                                               | **non concluant** : ni image animée ni son sans clic, sans écran                                                                          |
| X           | `x.com/NOM/status/ID` → `widgets.js`, `createTweet`                                                                                | **aucun** : un post entier, lecture au clic                                                                         | —                                                                                                                   | non essayé                                                                                                                                |

- **Reconnaître une adresse collée** : une table de motifs par site suffit (colonne 2), puis oEmbed pour le titre et pour savoir si la vidéo existe. YouTube répond sans clé et avec CORS (mesuré : `access-control-allow-origin` renvoie l'origine) ; Vimeo sans clé ; Facebook sans jeton depuis juin 2026 ; les autres par le serveur.
- **`Referer`** : la scène pose `referrerpolicy="strict-origin-when-cross-origin"` sur l'iframe (recommandé par YouTube et Dailymotion). Depuis une origine `https://` d'adresse locale : **non vérifié**.
- **Lecture avec son** : Chrome la refuse à une fenêtre sans geste ; le clic « Démarrer » de la scène le donne (le banc, lui, lance Chrome avec `--autoplay-policy=no-user-gesture-required`, sauf `--manual`).
- **Publicité** : le lecteur embarqué en joue ; elle passe à l'image et au son comme le reste. Rien à contourner, rien à cacher.
- **CSP de Nodefony**, pour la SEULE page de la scène : `frame-src` des lecteurs (`https://www.youtube.com`, `https://www.youtube-nocookie.com`, `https://player.vimeo.com`, `https://player.twitch.tv`, `https://clips.twitch.tv`, `https://geo.dailymotion.com`, `https://www.facebook.com`, `https://platform.twitter.com`) ; `script-src` pour les scripts officiels de pilotage, que `'strict-dynamic'` laisse charger par un script à nonce ; `connect-src` pour oEmbed si le navigateur l'appelle. Listes déduites des adresses, **non vérifiées** site par site hors YouTube et Vimeo.

## 5. Les autres navigateurs, le kiosque, le serveur

- **Firefox et Safari** : pas de son dans `getDisplayMedia` (données de compatibilité MDN : `audio_capture_support` faux), ni Region ni Element Capture (Mozilla : Element Capture « negative » ; WebKit : pas de position). Reste **l'image** d'une fenêtre ou d'un écran par le pilote de partage de la lib, recadrée dans le mélangeur ; le son ne passe pas. Le pilote répond `unsupported` et l'écran le dit.
- **Pi en kiosque** : Chromium sous Linux capture le son d'un onglet, et le drapeau supprime la demande. Mais décoder le lecteur, capturer et mélanger sur un Pi 3 : **non mesuré**, et la console complète ne vise plus le Pi 3.
- **Navigateur sans écran côté serveur** (ce que font les services de régie en ligne : un Chromium par flux, encodé puis envoyé) : marche dans tous les navigateurs clients, mais un Chromium et un encodeur par source sur le serveur, une latence de diffusion en plus, et les mêmes règles des sites — avec en plus une retransmission. **Écarté** : coût, et contraire à « le client fait le travail ».

## 6. Les voies officielles sans capture

Pour **son propre** contenu, ces voies valent mieux que toute capture : qualité d'origine, tous les navigateurs, aucun accord à demander.

- **Son fichier, son signal** : pilotes `file`, `hls`, `httpStream` de la lib.
- **Vimeo** : liens HLS/DASH de ses vidéos, comptes payants (<https://help.vimeo.com/hc/en-us/articles/12426150952593-Direct-links-to-video-files>).
- **Dailymotion** : adresses de flux par API, offre payante (<https://developers.dailymotion.com/docs/generate-stream-urls.md>).
- **YouTube, Facebook** : leurs API de direct sont des **entrées** (RTMP, HLS, DASH), pas des sorties ; aucune relecture officielle de son direct hors du lecteur (<https://developers.google.com/youtube/v3/live/docs/liveStreams>, <https://developers.facebook.com/docs/live-video-api/>). Le bon schéma : envoyer son signal à la plateforme ET le garder chez soi.
- **WHEP** : encore un brouillon IETF (`draft-ietf-wish-whep-05`), aucun des six sites ne le propose.

## 7. Les règles

Sans avis juridique. Citations courtes, dans la langue du texte.

- **Afficher le lecteur officiel : permis partout.** YouTube : « You may also show YouTube videos through the embeddable YouTube player » (<https://www.youtube.com/t/terms>).
- **Ne rien poser devant, ne pas le cacher.** YouTube : « You must not display overlays, frames, or other visual elements in front of any part of a YouTube embedded player », 200 × 200 au moins (<https://developers.google.com/youtube/terms/required-minimum-functionality>). Twitch : « should not be obscured in any way » (<https://dev.twitch.tv/docs/embed/>). La scène, qui ne porte que le lecteur en entier, s'y tient ; une scène cachée derrière la console est à la limite du « player that is not displayed » (Developer Policies III.I.9).
- **Séparer le son de l'image : interdit par YouTube.** « separate, isolate, or modify the audio or video components of any YouTube audiovisual content » (Developer Policies III.I.7, <https://developers.google.com/youtube/terms/developer-policies>). Une tranche qui égalise, coupe l'image ou envoie le son seul tombe sous cette phrase — lecture de cette veille, pas un cas cité par le texte.
- **Enregistrer : non sans accord écrit.** YouTube : « download, import, backup, cache, or store copies of YouTube audiovisual content without YouTube's prior written approval » (III.E.1.a). Vimeo § 5.4, Dailymotion § 4.3 de même.
- **Rediffuser : non pour la vidéo d'un autre.** YouTube III.G.1.a ; Dailymotion § 6.9 (lieux publics). X prévoit la diffusion de posts, logo à côté, sans rien masquer (<https://docs.x.com/developer-terms/display-requirements>) ; rien de propre à la vidéo. Meta : contenu dont on a les droits (<https://www.facebook.com/legal/terms>).
- **Capturer en local pour mixer** : le mot n'est dans aucun texte lu. Ni permis, ni nommé.
- **Sa propre vidéo** : les règles du lecteur ne font pas d'exception pour le propriétaire. La voie propre reste le § 6.
- Twitch (accord développeur), conditions de X, loi française (CPI L122-4, L122-5) : **non lus à la source**.

## 8. Ce que font les autres

- Logiciels de régie installés : un navigateur embarqué hors écran dont ils tiennent le son (« control the volume of each individual browser source », <https://obsproject.com/blog/progress-report-september-2019>). Pas de demande, mais du code natif.
- Régies en ligne : le **partage d'un onglet Chrome avec son son**, annoncé comme limité à Chrome (<https://support.restream.io/en/articles/8540694-screen-share-on-your-stream-in-studio>).
- Aucun de ceux lus ne capture une iframe de sa propre page. La scène à part est la même idée que l'onglet partagé, sans laisser la personne chercher son onglet.

## Classement des voies

| Rang | Voie                                                  | Image        | Son                    | Où                       | Clics              | Verdict                                                                                                       |
| ---- | ----------------------------------------------------- | ------------ | ---------------------- | ------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------- |
| 1    | Son propre flux ou fichier (§ 6)                      | origine      | origine                | partout                  | 0                  | **toujours préférer quand c'est son contenu**                                                                 |
| 2    | Scène à part qui se capture elle-même                 | 720p, 30 i/s | stéréo exact           | Chrome, Edge, ordinateur | 3                  | **voie principale**                                                                                           |
| 3    | Partage d'onglet par la liste (pilote `share` actuel) | idem         | onglet, à régler (§ 1) | Chrome, Edge             | 2 + ouvrir le site | **repli**, et seul moyen pour un site qui refuse l'embarquement ou n'a pas de lecteur pilotable (X, Facebook) |
| 4    | Partage de fenêtre ou d'écran                         | oui          | non                    | Firefox, Safari          | 2                  | repli image seule                                                                                             |
| 5    | Extension `tabCapture`                                | oui          | oui                    | Chrome                   | 1                  | plus tard, box en kiosque                                                                                     |
| —    | Lecteur dans la page de la console                    | oui          | **avec la console**    | —                        | —                  | écartée (mesure § 1)                                                                                          |
| —    | Deux lecteurs par scène                               | instable     | mêlé                   | —                        | —                  | écartée (§ 2)                                                                                                 |
| —    | Navigateur côté serveur                               | oui          | oui                    | —                        | —                  | écartée (coût)                                                                                                |
| —    | Extraction du flux                                    | —            | —                      | —                        | —                  | **interdite**, non étudiée                                                                                    |

## Recommandation

1. **Voie principale** : un pilote `embed`, une scène par source, capturée par elle-même. Chrome et Edge sur ordinateur.
2. **Repli** : le pilote `share` existant, tel quel. Il demande déjà ce que ces mesures exigent (`SHARE_AUDIO` dans `captureLive.ts` : les trois traitements à `false`, `suppressLocalAudioPlayback: true`, taille bornée) : la personne ouvre le site dans un onglet et le partage avec son son.
3. **Avant d'écrire le pilote**, l'auteur tranche le § 7 : la source naît en type `broadcast` (ni égaliseur ni coupe : c'est déjà sa règle), elle n'est pas enregistrée ni envoyée vers une sortie publique sans un accord qu'il donne en connaissance de cause.

### Ébauche du pilote (rien n'est codé dans la lib)

```ts
/** Le site reconnu dans l'adresse collée ; `page` : une adresse d'embarquement donnée telle quelle. */
export type EmbedSite =
  "youtube" | "vimeo" | "twitch" | "dailymotion" | "facebook" | "page";

export interface IEmbedAddress {
  readonly site: EmbedSite;
  /** L'adresse de l'iframe du lecteur officiel. */
  readonly embedUrl: string;
  /** L'identité de la demande : même vidéo, même clé. */
  readonly key: string;
}
export interface IEmbedAsk {
  /** L'adresse publique collée, ou une adresse d'embarquement. */
  readonly url: string;
  readonly label?: string;
  /** `broadcast` par défaut : ni égaliseur ni coupe sur le contenu d'un autre. */
  readonly kind?: SourceKind;
}
/** Le lecteur officiel, par son API : sans date exacte, donc pas un `SourceTransport`. */
export interface IEmbedPlayer {
  readonly play: () => void;
  readonly pause: () => void;
  readonly seek: (seconds: number) => void;
  readonly state:
    "idle" | "playing" | "paused" | "buffering" | "ended" | "error";
  readonly position: number | null;
  /** `null` : un direct. */
  readonly duration: number | null;
  /** Le code du site (YouTube : 101, 150, 153…), tel quel. */
  readonly error: number | string | null;
}
export interface IEmbedSource extends IConsoleSource, IReloadable<IEmbedAsk> {
  readonly image: ISourceImage;
  /** `null` : le navigateur n'a pas rendu le son de l'onglet. */
  readonly sound: SourceTracks | null;
  readonly transport: null;
  readonly site: EmbedSite;
  /** `null` : ce site ne se pilote pas ; les commandes restent dans la scène. */
  readonly player: IEmbedPlayer | null;
}
export interface IEmbedDriverOptions {
  /** La page de la scène, servie par l'application à la MÊME origine que la console. */
  readonly stageUrl: string;
  /** Reconnaît une adresse ; `null` : inconnue (`missing`). Défaut : la table des sites. */
  readonly resolve?: (url: string) => IEmbedAddress | null;
}
export const embedDriver: (
  options: IEmbedDriverOptions,
  label?: string,
) => ISourceDriver<IEmbedAsk, IEmbedSource>;
```

Comment il tient le contrat de `ISourceDriver` :

- `keyOf` : la clé de l'adresse reconnue (la même vidéo deux fois : `busy`). `room` : `null`. `offers` : `null` (rien à proposer d'avance). `prepare` : charge le code et la table des sites.
- `open`, **dans le geste** : `window.open(stageUrl…)`, synchrone. La promesse se tient quand la scène a rendu son flux (après « Démarrer » et l'accord), se règle dès `host.signal` (`settleOnAbort`, la scène est refermée), et refuse : `unsupported` (pas de son d'onglet : Firefox, Safari, mobile), `denied` (refus, ou fenêtre bloquée), `missing` (adresse inconnue), `aborted` (scène fermée avant l'accord).
- Le son : `host.input(piste)`, stéréo ; l'image : celle d'une piste de capture, comme le partage (`ISourceImage`).
- L'état : `waiting` tant que le lecteur charge ou tamponne ; `lost` (`origin`) sur une erreur du lecteur (embarquement refusé, 153) ; **fermée** quand la personne arrête le partage ou ferme la scène, comme un partage — elle seule peut rouvrir.
- `load` (zapper) : la scène change l'adresse de son iframe, la capture reste : aucune nouvelle demande.

Ses limites, à écrire dans sa doc :

- Chrome et Edge sur ordinateur ; une fenêtre de scène par source, à laisser ouverte ; une demande par source.
- 720p à 30 images/s (la cadence de la capture d'onglet, pas celle de la vidéo) ; son et image 40 à 60 ms après le lecteur ; pas de date commune son-image.
- La fréquence du son suit la sortie du système ; la publicité du lecteur passe à l'antenne ; pas de piste de langue, pas de 5.1.
- Pas de position à l'image près : `player` donne des secondes, pas un `SourceTransport`.

### Ce que la personne verra

1. Elle colle l'adresse dans « Ajouter une source » ; le site est reconnu, le titre affiché (oEmbed). **Clic 1 : Ajouter.**
2. Une petite fenêtre s'ouvre avec le lecteur officiel et un bouton. **Clic 2 : Démarrer.**
3. Chrome demande s'il peut partager cet onglet. **Clic 3 : Autoriser.**
4. La tranche apparaît dans la console, image et son ; la fenêtre du lecteur peut passer derrière. Un bandeau de Chrome y rappelle le partage ; « Arrêter » ferme la source.

### Risques

- **Droits** (§ 7) : le premier risque, et il ne se règle pas par du code.
- **Dépendance à Chrome** : `preferCurrentTab` et le son d'onglet n'existent que là ; Mozilla est contre Element Capture, sans que cette voie en dépende.
- **Drapeaux de kiosque** : faits pour les essais, ils peuvent changer sans préavis.
- **Lecteurs** : chaque site peut changer son embarquement, exiger une connexion, refuser une origine locale.
- **Non vérifié ici** : les boîtes de Chrome sans drapeau, le silence réel de la scène dans les enceintes, un changement de sortie son en cours de capture, l'origine `https` locale, Twitch, Dailymotion, X, Facebook affiché, un direct, le Pi.

## Rejouer

```sh
cd app
node frontend/src/tests/benches/embed/run.mjs list                 # les cas
node frontend/src/tests/benches/embed/run.mjs tab-raw              # scène à part, son brut
node frontend/src/tests/benches/embed/run.mjs self-own-raw         # restrictOwnAudio ne retire rien
node frontend/src/tests/benches/embed/run.mjs stage --window       # la scène se capture, la console lit
node frontend/src/tests/benches/embed/run.mjs tab-raw --seconds 10 --slices 60   # tenue 10 min
node frontend/src/tests/benches/embed/run.mjs tab-raw --window --seconds 5 --slices 5 --cover-after 14
node frontend/src/tests/benches/embed/run.mjs real --api youtube --url "https://www.youtube.com/embed/<ID>?enablejsapi=1&autoplay=1&origin={origin}"
node frontend/src/tests/benches/embed/run.mjs stage --window --manual   # les vraies boîtes de Chrome, à la main
```

Sans `--window` rien ne s'affiche et rien ne s'entend. Le cas `real` joue le lecteur officiel d'une vidéo publique, sans rien en garder.

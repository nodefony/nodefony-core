# API — `@nodefony/media/web/video`

> navigateur seul (WebGL). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## `@nodefony/media/web/video` — le désentrelacement (WebGL)

| Exports                                                                                                                                                                        | Sert à                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `deinterlace`, `IDeinterlaceOptions`, `IDeinterlaceHandle`, `IDeinterlaceStatus`, `TDeinterlaceFailure`, `TDeinterlaceAlgorithm`, `TFieldOrder`, `TFrameClock`, `TActiveClock` | brancher le désentrelacement d'une `<video>` sur un canvas               |
| `createRenderer`, `IDeinterlaceRenderer`, `TFrameSource`                                                                                                                       | le rendu seul, sans horloge : pousser des images, dessiner des sorties   |
| `bwdifReference`, `BWDIF`, `keptParity`, `lumaCoefficients`                                                                                                                    | l'étalon `bwdif` en entiers (identique à ffmpeg), pour vérifier un rendu |

- `deinterlace(video, canvas, options?)` → `IDeinterlaceHandle | null` (`null` : pas de WebGL).
  `options.onFailure(why)` est appelé **une fois** : `"black"` (5 s sans image allumée) ou
  `"frozen"` (2 s de lecture sans image neuve) — masquer le canvas, appeler `stop()`.
- `IDeinterlaceOptions` (tout facultatif) : `fieldOrder` (`"tff"` · `"bff"`, défaut `tff`),
  `algorithm` (`"bwdif"` · `"bob"` · `"blend"`), `lookahead` (défaut `true` : exact, une image de
  retard), `chroma` (défaut `true`), `adaptive` (défaut `true` : descend d'un cran si l'écran ne
  suit pas, ne remonte jamais), `clock` et `webgl1` (essais), `onFailure` (ci-dessus).
- `IDeinterlaceHandle` = `{ stop(), status(), setFieldOrder(order) }`. Un mouvement qui tremble
  d'avant en arrière = mauvais ordre des trames : `setFieldOrder`.
- `status()` : `algorithm` et `outputsPerFrame` réellement appliqués, `clock` (`rvfc` · `pixels` · `ticks`),
  `api` (`webgl2` · `webgl1`), `fps` mesuré, `cpuMs` par passe, `skipped`, `lost` (contextes
  perdus), `half` (flux PAFF reçu trame par trame), `error`.
- Le canvas est redimensionné à la taille de l'image livrée au GPU ; la `<video>` doit être
  lisible par WebGL (même origine, ou CORS).

Les fonctions marquées `@internal` dans les sources (décisions de cadence du désentrelaceur,
appariement des trames PAFF, `ueBits`) servent aux tests de la lib et ne sont pas publiées.

## Autres exports

Ce que les sections ci-dessus ne nomment pas : une ligne par export, la première phrase de sa
documentation. La signature est dans le `.d.ts` installé.

### `@nodefony/media/web/video`

| Export              | Nature              | Ce que c'est                                                                |
| ------------------- | ------------------- | --------------------------------------------------------------------------- |
| `chooseClock`       | fonction (interne)  | Horloge d'images : `rvfc` s'il existe                                       |
| `degrade`           | fonction (interne)  | Le cran à tenir, d'après l'intervalle moyen entre deux rafraîchissements    |
| `fieldDue`          | fonction (interne)  | Quelle sortie montrer `elapsedMs` après l'arrivée d'une image               |
| `freshParity`       | fonction (interne)  | Quelle trame d'une demi-image est FRAÎCHE ?                                 |
| `IDeinterlaceLevel` | interface (interne) | Un cran de qualité : l'algorithme, et le nombre de sorties par image.       |
| `isDiscontinuity`   | fonction (interne)  | Saut de l'horloge média (changement de source, déplacement, retour arrière) |
| `isHalfFrame`       | fonction (interne)  | Mode « demi-image ». Un flux PAFF (H.264                                    |
| `levelFor`          | fonction (interne)  | `blend` mélange les deux trames                                             |
| `TGl`               | type                | Un contexte WebGL, 1 ou 2                                                   |

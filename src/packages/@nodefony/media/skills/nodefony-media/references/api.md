# API — l'index des entrées

> **Maintenance** : vérité courante, jamais un journal. Une page par entrée (ou par famille
> d'entrées), sous `api/` ; n'ouvre que la tienne. Chaque export public d'une entrée figure dans SA
> page — décrit dans une section, ou d'une ligne dans « Autres exports » (la première phrase de sa
> documentation) : la suite du module tombe si l'un manque ou si un nom cité n'existe plus. En cas
> d'écart, le `.d.ts` installé gagne (`node_modules/@nodefony/media/dist/`).

| Tu importes de…                                                       | Page                                           | Ouvre-la quand tu veux…                                                                          |
| --------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `@nodefony/media` (le module, ses services)                           | [`api/nodefony.md`](api/nodefony.md)           | servir un direct ou des enregistrements depuis Nodefony : configuration, services, contrôleur    |
| `@nodefony/media/model`                                               | [`api/model.md`](api/model.md)                 | les types communs, les unités, la loi des faders, la politique par `kind`, les pistes et langues |
| `@nodefony/media/format`                                              | [`api/format.md`](api/format.md)               | écrire un manifeste HLS, préparer un segment TS, lire un en-tête H.264, traiter le PAFF          |
| `…/format/core`, `…/format/mp4/demux`, `…/format/mp4/mux`, `…/record` | [`api/format-mp4.md`](api/format-mp4.md)       | lire ou écrire un MP4, des sous-titres, déposer des segments ailleurs (`segmentRecorder`)        |
| `@nodefony/media/server`                                              | [`api/server.md`](api/server.md)               | l'assistant d'enregistrements, le relais du direct, le direct TS, les plages — hors des services |
| `@nodefony/media/web` (service, moteur, mesure, appareils)            | [`api/web.md`](api/web.md)                     | `composeMedia`, la session, les points de mesure, les périphériques, les vumètres, les erreurs   |
| `@nodefony/media/web` (console)                                       | [`api/web-console.md`](api/web-console.md)     | tranches, sorties, mix-minus, `loadDelivery`, inserts, compresseur, tranche multicanale          |
| `@nodefony/media/runtime`                                             | [`api/web.md`](api/web.md)                     | charger du WebAssembly ou un processeur audio sous une CSP stricte (expérimental)                |
| `…/web/player`, `…/web/player/element`                                | [`api/web-player.md`](api/web-player.md)       | `createPlayer`, `<nodefony-player>` : attributs, états, événements, chaque front                 |
| `…/web/video`                                                         | [`api/web-video.md`](api/web-video.md)         | désentrelacer à l'écran                                                                          |
| `…/web/spatial`, `…/web/spatial/ui`, `…/web/spatial/ku100`            | [`api/web-spatial.md`](api/web-spatial.md)     | placer des sources, binaural, 5.1/7.1, la fenêtre de placement                                   |
| `…/web/capture`                                                       | [`api/web-capture.md`](api/web-capture.md)     | une prise MP4 depuis la page                                                                     |
| `…/web/container`, `…/container/live`, `…/container/waveform`         | [`api/web-container.md`](api/web-container.md) | un fichier comme source, le son ou l'image d'un direct MSE décodés, l'onde d'un fichier          |
| `…/web/mixer`, `…/web/clock`                                          | [`api/web-mixer.md`](api/web-mixer.md)         | le compositeur d'images, la mire, l'amorce, le secours, le temps de la régie                     |
| `…/web/screens`                                                       | [`api/web-screens.md`](api/web-screens.md)     | sortir l'image et le son vers un écran, un multiview, une grille                                 |
| `…/web/sources`                                                       | [`api/web-sources.md`](api/web-sources.md)     | les sources de la console, leurs pilotes, une source à soi, le lecteur embarqué d'un site        |
| `@nodefony/media/switcher`                                            | [`api/switcher.md`](api/switcher.md)           | l'état d'une régie d'images, le son qui suit l'image                                             |
| `@nodefony/media/generate`                                            | [`api/generate.md`](api/generate.md)           | mire, PLUGE, son d'alignement, bruits, amorce                                                    |
| `@nodefony/media/testing`                                             | [`api/testing.md`](api/testing.md)             | des signaux de référence et des mesures, dans tes tests                                          |

Tu ne sais pas de quelle entrée vient un nom : cherche-le dans `api/` (une recherche de texte sur
le dossier), ou dans les `.d.ts` installés. Tu pars d'un BESOIN, pas d'un nom : le `SKILL.md`, § 4.

Deux noms de la lib n'ont **pas d'entrée du paquet** : `openLiveVideo` et `createWake`
([`api/web-container.md`](api/web-container.md) dit comment les atteindre).

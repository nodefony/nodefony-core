# API — `@nodefony/media/testing`

> isomorphe (pour les tests). Chargée à la demande depuis [`api.md`](../api.md), l'index des entrées. Les
> signatures sont relevées sur le source de la lib : en cas d'écart, le `.d.ts` installé gagne
> (`node_modules/@nodefony/media/dist/`) et cette page se corrige.

## `@nodefony/media/testing` — signaux de référence (isomorphe)

Pour tester une chaîne de son SANS fichier audio : des signaux reproductibles et deux mesures. Purs,
sous Node comme dans un `OfflineAudioContext`.

| Export                                            | Rend                                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `sine(hz, dbfs, seconds, sampleRate)`             | un sinus de crête `dbfs` (`Float32Array`)                                               |
| `noise(amplitude, seconds, sampleRate, seed = 1)` | un bruit blanc DÉTERMINISTE d'amplitude linéaire : même graine, mêmes échantillons      |
| `concat(...parts)`                                | les signaux bout à bout                                                                 |
| `maxStep(samples)`                                | le plus grand écart entre deux échantillons voisins — un clic, un saut de gain s'y voit |
| `maxDifference(a, b)`                             | le plus grand écart entre deux signaux, échantillon par échantillon                     |

Un fondu sans clic se prouve par `maxStep` du rendu : pas plus grand que la pente du signal seul
(un sinus de fréquence `f` à `a` de crête : `2π·f·a / sampleRate`).

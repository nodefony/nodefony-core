# La lib dans de vrais navigateurs

Chrome, Firefox et Safari installés sur la machine, pilotés sans rien
installer : chaque essai joue la lib dans une page et rend un verdict.

```sh
node tests/benches/browsers/run.mjs --chrome              # le témoin, tous les essais
node tests/benches/browsers/run.mjs --firefox mixer       # une page
node tests/benches/browsers/run.mjs --safari live/decode  # un essai
node tests/benches/browsers/run.mjs --list
```

Sortie 1 si un essai échoue. **Chrome est le témoin** : un essai qui y échoue
est un essai faux. Le passer d'abord : `sound/dynamics` compare les
échantillons des autres navigateurs aux siens.

| Page          | Ce qu'elle éprouve                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `mixer`       | écran PRÊT branché douze fois, page bloquée, contexte WebGL perdu                                  |
| `deinterlace` | l'image contre `bwdifReference`, pause, zap, page cachée                                           |
| `take`        | prise MP4 (Worker, page) relue par la lib et par ffmpeg, prise qui échoue                          |
| `live`        | direct HLS pris 20 s dont 10 page cachée, par `image: "decode"` puis par l'élément (ADR 0034, D27) |
| `file`        | MP4 décodé par la lib : chaque image, aucune laissée vivante ; direct par morceaux                 |
| `player`      | `<nodefony-player>` sur HLS : langue, zap, destruction                                             |
| `sound`       | dynamique, détection de parole, casque, vumètres page cachée                                       |

- Il faut ffmpeg, les navigateurs dans `/Applications`, et, pour Safari,
  l'automatisation à distance autorisée (`safaridriver`, une session à la fois).
  Safari ouvre une fenêtre par essai et la réduit pour cacher la page ;
  `--window` en ouvre une pour Chrome et Firefox.
- Les médias sont fabriqués une fois dans `$TMPDIR/nodefony-browsers-bench`, et
  servis en local ; les fichiers pris par les pages restent dans `uploads/`.
- Un essai : une entrée de `cases` dans sa page, une ligne dans `CASES`
  (`run.mjs`), et au besoin une relecture dans `check.mjs`.

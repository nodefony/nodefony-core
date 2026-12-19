# Mesurer la mémoire d'un process — par absence, et après un pic

> Maintenance : édition en place ; l'histoire est dans `git log`.

Deux bancs Docker, qui partagent la génération d'application hors du dépôt
(`scripts/lib/generated-app.mjs` : tarballs du jour, quarantaine, secrets de production jetables,
lecture de `/proc/1/status` et `smaps_rollup` dans le conteneur).

## Ce qu'un module COÛTE en mémoire : par son ABSENCE — `scripts/module-absence.mjs`

`inspect memory modules` compte le CODE d'un paquet, pas ce que le module crée et fait tourner. Le
coût se lit en le retirant : `node …/scripts/module-absence.mjs --modules @nodefony/studio,@nodefony/ai`
(docker, `npm run build` puis `npm run release:pack`) génère l'application hors du dépôt, bâtit une
image Linux par variante (`base`, `without-<module>`, `without-all`), lance 5 démarrages
**entrelacés** par variante et rend les médianes du RSS au repos (9 min).
🔴 **Jamais une mesure par côté** : sous glibc, la mémoire native qu'un pic laisse reste dans le RSS,
et deux mesures isolées d'une même liste de modules ont différé de plus de 10 Mo — Studio et `ai`
ont été chiffrés 37 Mo ainsi, ≈ 1,4 Mo sur cinq démarrages. Sous ≈ 1 Mo (l'écart entre deux
démarrages à vide), un gain n'est pas lisible. Au repos ne dit rien de l'usage.

## Ce qu'un pic natif LAISSE — `scripts/native-peak.mjs`

`node …/scripts/native-peak.mjs` (docker, `npm run build` puis `npm run release:pack`, ≈ 50 min)
compare les allocateurs sur l'image générée : glibc, `MALLOC_ARENA_MAX=2`,
`MALLOC_TRIM_THRESHOLD_`, jemalloc (sans puis avec `background_thread`) et mimalloc par
`LD_PRELOAD`. 5 démarrages entrelacés par variante ; pour chacun : repos, rafale `wrk`, puis un
instantané du tas provoqué par `SIGUSR2` (le pic natif) ; RSS relevé 60 s après chaque pic.
Sortie : `tmp/bench/native-peak-<label>.json`.

Ce qui en fait une mesure :

- **l'allocateur est PROUVÉ** dans `/proc/1/maps` — un `LD_PRELOAD` mal écrit ne lève rien et
  laisse glibc en place ;
- **le pic se remet à zéro** (`echo 5 > /proc/1/clear_refs`) et se lit dans le conteneur, sur UNE
  horloge ;
- **la rafale attend la machine calme** (`machine-regime.sh`) et note thermique et charge de
  l'hôte ; `--calm-max 0` mesure sans attendre, rafales marquées « sous réserve ». La mémoire
  reste lisible sous réserve, le débit NON — vécu : ×30 sur une même variante ;
- `docker logs --tail` : après une rafale, le journal de production porte des centaines de
  milliers de lignes d'accès, qui débordent un tampon de lecture.

Le verdict publié vit dans le skill d'application `nodefony-devops`
(page « dimensionnement » de ses références, section « Rendre au système la mémoire native après un pic »).

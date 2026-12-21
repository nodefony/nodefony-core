---
name: nodefony-upgrade
description: >
  Monte une application Nodefony vers une nouvelle version du framework sans rien laisser derrière :
  tous les paquets ensemble et sous le bon canal, puis `nodefony upgrade` pour la documentation des
  agents, les skills et les fichiers livrés qu'un `npm install` ne refait pas, puis les ruptures
  annoncées corrigées dans le code, le schéma migré et la preuve que tout tient. À charger AVANT de
  lancer la montée de version, pas après un premier rouge. Une panne sans rapport avec une montée →
  `nodefony-troubleshoot`.
  Déclencheurs : "monter nodefony de version", "mettre à jour nodefony", "passer à la nouvelle
  version", "upgrade nodefony", "npm update nodefony", "une nouvelle version est sortie", "mes paquets
  nodefony sont en retard", "après la mise à jour plus rien ne compile", "AGENTS.md est périmé".
metadata:
  version: 1.4.0
---

# nodefony-upgrade — les paquets, puis l'application, puis la preuve

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; l'historique vit dans
> `git log`. Pas de `references/` : ce qui doit atteindre un agent s'exécute ou vit dans ce corps.

## Passer la main

| Ce que tu fais en réalité                                        | Le skill                  |
| ---------------------------------------------------------------- | ------------------------- |
| Rien n'a été mis à jour, et quelque chose a cessé de marcher     | `nodefony-troubleshoot`   |
| Une rupture touche une table ou une colonne : migration à écrire | `nodefony-migrate-schema` |
| Une rupture touche la connexion, `/me`, l'identité de la requête | `nodefony-authentication` |
| Monter l'image et la déployer une fois l'application au niveau   | `nodefony-devops`         |
| Coder autre chose dans la foulée                                 | `nodefony-dev`            |

## 1. La règle — trois couches, trois gestes

Une montée de version touche trois couches, et `npm install` n'en fait qu'une :

1. **Les paquets** (`node_modules`) — `npm install`.
2. **Ce que les paquets ont déposé dans l'application** à sa création : le bloc framework
   d'`AGENTS.md`, les pointeurs de `.agents/skills/`, les copies livrées (`Dockerfile`, décor
   Keycloak…). Ils
   restent sur l'ancienne version sans que rien ne casse — `nodefony upgrade`.
3. **Ton code**, quand la version annonce une rupture — toi, guidé par le changelog et le
   compilateur.

Sauter la couche 2 ne fait échouer aucun test : un agent lit simplement une porte qui décrit
l'ancienne version. Sauter la couche 3 se voit au premier `typecheck`.

## 2. La procédure

**Avant** : arbre propre, tests verts. Une montée sur un arbre déjà rouge mélange deux pannes.

```bash
git status
npm test
npx nodefony outdated
```

`outdated` liste les paquets en retard, regroupés. Note la version cible.

**Monter TOUS les paquets Nodefony, ensemble, puis remettre l'application au niveau — un seul
geste** :

```bash
npx nodefony upgrade --to <version>     # ou un canal : --to beta
```

Les paquets sortent verrouillés : même version pour `nodefony` et chaque `@nodefony/*`.
`--to` réécrit chaque plage du `package.json` — `devDependencies` (`@nodefony/devkit` porte les
skills) et surcharges (`overrides`, `resolutions`) comprises —, relève l'outillage du gabarit
resté sous son plancher, installe avec le gestionnaire de l'application, puis la version
installée rejoue la remise au niveau. Plan sans rien écrire : ajouter `--dry-run`.

À la main, c'est `npm install nodefony@<version> @nodefony/<paquet>@<version>…` pour chaque
paquet déclaré (⚠️ sans version, `npm install nodefony` suit le canal `latest`), puis
`npx nodefony upgrade`, qui remet l'application au niveau sans rien installer.

**Framework tenu d'archives ou d'un checkout** (`file:vendor/*.tgz`, `link:`) : ne pas lancer
`--to`, qui viserait le registre npm. Remplacer les archives et installer, puis
`npx nodefony upgrade --tooling` : l'outillage du gabarit sous son plancher est relevé et
installé, aucune dépendance du framework ne bouge. `upgrade` le propose de lui-même.

Elle réécrit le bloc framework d'`AGENTS.md` (le texte hors des marqueurs `<!-- nodefony:start -->`
/ `<!-- nodefony:end -->` ne bouge pas), pose les pointeurs des skills apparus, rafraîchit les
copies livrées restées intactes et, sous npm, ajoute au bloc `allowScripts` du `package.json` les
entrées que le gabarit déclare et qui manquent — une entrée présente garde sa valeur. Ce qu'elle ne tranche pas est listé sous « À trancher à la main » :
une copie que l'application a retouchée, un `SKILL.md` écrit à la main, un skill que plus aucun
paquet ne livre. **Lis cette liste** : chaque ligne est une décision qui t'appartient.

**Avant de laisser réécrire le bloc, lis l'écart.** Sous la ligne `AGENTS.md`, `--dry-run`
(comme `nodefony doctor`) nomme ce qui a changé, avant → après : `moteur front : svelte → react`,
`modules : + shop`, `briques : − @nodefony/security` — ou « même inventaire » quand seul le
texte livré par la version installée a changé. Un moteur front qui bascule sans que tu l'aies
changé est un défaut de détection : n'accepte pas la réécriture, signale-le.

**Lire les ruptures annoncées.** Le changelog est livré dans le paquet `nodefony` :
`node_modules/nodefony/CHANGELOG.md`, celui de la version INSTALLÉE — lu après la montée, il
couvre donc toutes les versions franchies, sans réseau. Absent (une version qui ne le livrait pas
encore) : `https://github.com/nodefony/nodefony-core/blob/main/CHANGELOG.md`. Dans la
section de chaque version franchie, les entrées marquées **`(breaking)`** sont celles qui
demandent une retouche de ton code — un nom renvoyé qui change, une option retirée, un défaut
inversé. Une rupture de comportement ne se voit pas au compilateur : seul le changelog la dit.

**Reconstruire, puis laisser le compilateur et les tests désigner le reste** :

```bash
npm run build
npm run typecheck
npm test
npx nodefony doctor
```

Un symbole renommé ou retiré sort au `typecheck` avec son fichier et sa ligne. Un symbole
**déprécié** apparaît barré dans l'éditeur : il marche encore toute la série, son TSDoc nomme le
remplaçant. `doctor` signale ce qui reste en retard, chaque constat avec son geste.

**Si une rupture touche le schéma**, ou si le changelog l'annonce : `npx nodefony orm:migrate:status`,
puis la procédure de `nodefony-migrate-schema`.

## 3. Pièges

- **Monter un paquet seul n'est pas monter Nodefony.** Deux versions différentes de `nodefony`
  dans `node_modules` se voient comme deux copies du cœur : l'application démarre amputée, ou pas
  du tout. `npm ls nodefony` doit rendre une seule version.
- **Une application de la série 7 ne se monte pas** : la 10 est une réécriture en TypeScript,
  leurs API n'ont rien de commun.
- **Un vert ne prouve pas que la documentation des agents a suivi.** Seuls `doctor` ou
  `npx nodefony upgrade --check` le voient.
- **`upgrade` ne recrée pas un `AGENTS.md` supprimé** : l'absence peut être un choix. Elle le dit.
- **Ne corrige pas une copie livrée « en retard » à la main** : si elle est intacte, `upgrade` la
  remplace ; si tu l'as retouchée et que la livraison a changé, il pose la nouvelle version À
  CÔTÉ (`<fichier>.nodefony-new`) : compare-la à la copie, reporte ce que l'application garde,
  puis supprime le `.nodefony-new`. Il ne s'inscrit nulle part et le `.gitignore` l'ignore.
- **Le `Dockerfile` est une copie livrée** : les correctifs de l'image (étage de construction,
  sécurité) ne t'atteignent que s'il est resté intact. Une base, des paquets système ou une cible
  se règlent SANS le retoucher — `--build-arg` ou `NF_IMAGE_TARGET`, `NF_IMAGE_PACKAGES`,
  `NF_IMAGE_NODE`, `NF_IMAGE_RUNTIME`, que compose et la CI relaient. Retouché, il est rapporté
  `modified` et ne suit plus. Un `compose.yaml` ou une CI nés avant ce relais construisent la fin
  par défaut quoi qu'on pose, sans erreur : `upgrade` les nomme sous « À trancher à la main »
  avec le bloc à reporter, sans jamais les réécrire — ils appartiennent à l'application. Le gestionnaire se relit dans l'application (champ
  `packageManager`, sinon le verrou) : sans l'un ni l'autre, `upgrade` n'y touche pas.
- **La grille de lint est en DEUX fichiers** (si `oxlint` est déclaré) : `nodefony.oxlintrc.json`
  = grille du framework, copie livrée, JAMAIS retouchée ; `.oxlintrc.json` = à l'application,
  l'étend (`extends`) et porte `env`, `ignorePatterns` (oxlint ne les hérite pas), ses exclusions
  et ses règles. Une exclusion de code généré va TOUJOURS dans `.oxlintrc.json`. Une grille d'un
  seul tenant (application plus ancienne) : intacte au registre → migrée par `upgrade` ;
  retouchée ou hors registre → gardée, le `.oxlintrc.json` réduit posé à côté
  (`.oxlintrc.json.nodefony-new`), exclusions déjà reprises avec leurs commentaires — reporte
  les règles retouchées, remplace, supprime le `.nodefony-new`. **oxlint installé sous le
  plancher** : la grille livrée n'est pas posée (une règle inconnue arrête tout le lint), elle
  attend à côté ; le geste est `npx nodefony upgrade --tooling` (ou réinstaller si la plage
  l'admet déjà), puis `upgrade` la pose. Le `tsconfig.json` n'est
  JAMAIS rafraîchi : une option ajoutée au gabarit (`noUncheckedIndexedAccess`) s'adopte à la
  main, puis `npm run typecheck` nomme ce qu'elle révèle.
- **Les champs ajoutés par Nodefony au type global `Error` sont dépréciés** (`code`, `errno`,
  `syscall`…) : le lint livré refuse `"code" in error && error.code`. Affecter l'erreur à
  `ICodedError` (`import type { ICodedError } from "nodefony"`), puis lire `code` à travers
  lui ; `NodeJS.ErrnoException` seulement quand Node la fournit (rappel `node:fs`) — une
  `Error` attrapée ne s'y affecte pas (`TS2322`, `errno` diverge). Une redéclaration de ces
  champs dans une classe ou une interface de l'application porte une balise TSDoc
  (`@remarks`), sinon elle hérite de la dépréciation ; un paramètre de constructeur homonyme se
  renomme. Exemple complet : guide « Monter de version », § Pièges.

## 4. Gate — la montée est faite quand

```bash
npx nodefony upgrade --check
npm run typecheck
npm test
npx nodefony doctor
```

`upgrade --check` sort en 0 (sinon il dit ce qui reste en retard), le typecheck et les tests sont
verts, `doctor` ne signale rien de neuf. En intégration continue, `upgrade --check` refuse une
branche qui a monté ses paquets sans remettre l'application au niveau.

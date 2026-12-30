---
title: Monter de version — les paquets, puis l'application
lang: fr
module: global
topic: release
audience: [developer, devops]
tags: [montée de version, upgrade, npm, AGENTS.md, skills, lockstep, beta]
version: "doc"
status: stable
updated: 2026-12-30
source: "docs/guides/montee-de-version.md"
navTitle: Monter de version
related: docs/guides/compatibilite.md, src/nodefony/src/cli/upgrade.ts, src/nodefony/src/kernel/checks/freshness.ts
---

# Monter de version

📍 [Documentation](../index.md) › [Guides](README.md) › **Monter de version**

## Le modèle — ce qu'un `npm install` ne refait pas

Monter Nodefony de version, c'est comme changer la version d'un manuel scolaire : on remplace les
livres (les paquets), mais les fiches que la classe a recopiées à la rentrée restent celles de
l'ancienne édition tant que personne ne les refait. Une application générée porte trois de ces
« fiches » : la page d'accueil des agents de code (`AGENTS.md`), les renvois vers les skills
d'agent, et les fichiers que les paquets ont déposés à sa création (le décor Keycloak, par
exemple). `npm install` ne touche à aucun des trois.

Rien ne casse pour autant — c'est bien le problème. L'application démarre, les tests passent, et un
agent lâché dedans lit une porte qui décrit l'ancienne version. Cette page donne les gestes, dans
l'ordre, et ce que chacun prouve.

## Démarrage rapide

Depuis la racine d'une application créée par `npm create nodefony` :

```bash
npx nodefony upgrade --check              # 1. voir le retard, et la version publiée
npx nodefony upgrade --to <version>       # 2 et 3. monter TOUS les paquets, installer, remettre l'application au niveau
npm run build                             # 4. reconstruire…
npx nodefony doctor                        #    …puis vérifier
```

Ce qu'on observe à la remise au niveau, sur une application née en `10.0.0-beta.2` et montée sur la `10.0.0-beta.3` :

```text
Nodefony 10.0.0-beta.3 installé.

  AGENTS.md        bloc framework réécrit
  skills           3 posé(s), 1 remplacé(s)
    + nodefony-authentication
    + nodefony-security-review
    + nodefony-troubleshoot
    ~ nodefony-protect-route
  fichiers livrés  41 rafraîchi(s)
    + docker/keycloak/import/realm.json
    …
```

> [!IMPORTANT]
> La série 10 est une réécriture en TypeScript : une application de la série 7, en JavaScript, ne
> se monte pas par ce guide — leurs API n'ont rien de commun.

## Étape par étape

### 1. Voir le retard

`nodefony upgrade --check` annonce une version publiée plus récente que l'installée, avec la ligne
à taper (`nodefony upgrade --to <version>`). Il nomme aussi, champ par champ, chaque plage
`@nodefony/*` qui vise une autre version que `nodefony` installé — surcharges comprises — et
l'outillage du gabarit resté sous son plancher, avec le geste qui le relève : `--to`, ou
`--tooling` quand seul l'outillage est en retard ou que le framework vient d'archives locales
(étape 2). La demande au registre est bornée dans le temps,
se coupe comme celle de `create app` (`NF_NO_UPDATE_CHECK=1`, et toujours en intégration
continue), et hors ligne elle ne dit rien.

`nodefony outdated` interroge npm une seule fois, à la racine, et regroupe le résultat par paquet.
Il distingue une plage **épinglée** (où `npm update` ne fera rien : c'est la plage qu'il faut
changer) d'un simple retard.

### 2. Monter les paquets ensemble — `nodefony upgrade --to`

Les paquets Nodefony sortent **verrouillés** : `nodefony` et chaque `@nodefony/*` portent la même
version, conçue, testée et publiée ensemble. Un mélange de versions n'est pas garanti ; la
politique complète est dans [Compatibilité](./compatibilite.md).

`nodefony upgrade --to <version|canal>` les monte d'un geste (`upgrade.ts#runUpgradeCommand`) :

- chaque plage `nodefony` et `@nodefony/*` du `package.json` passe à la même version —
  `dependencies`, `devDependencies` (`@nodefony/devkit` y reste), et toute entrée d'`overrides`,
  de `resolutions` ou de `pnpm.overrides`, qu'aucune commande `npm install` ne monterait
  (`upgradeRanges.ts#frameworkRangeChanges`). Une version épinglée le reste ; `workspace:`,
  `file:`, `$paquet` et `*` ne sont pas touchés ;
- l'outillage que le gabarit livré déclare (`vitest`, `oxlint`, `vite`, `better-sqlite3`…) est
  relevé à son plancher s'il est en dessous (`upgradeRanges.ts#toolingRangeChanges`). Rien ne
  descend, rien ne s'ajoute, et `typescript` reste à l'application. Pas `npm update` : il
  monterait aussi vos dépendances métier, et ne corrige pas une version épinglée ;
- une seule installation, par le gestionnaire de l'application (champ `packageManager`, sinon
  son verrou) ;
- puis la version **installée** rejoue la remise au niveau (étape 3). Le binaire lancé est
  l'ancien : il relance `nodefony upgrade` par le nouveau, pour que le bloc d'`AGENTS.md` et les
  planchers d'outillage soient ceux de la version visée. Une seconde installation n'a lieu que
  si ces planchers ont bougé entre les deux versions.

Un canal (`--to beta`) se résout auprès du registre ; une cible sous la majeure installée est
refusée. `--to <version> --dry-run` montre le plan sans rien écrire.

**Framework installé depuis une source locale** — archives `file:vendor/*.tgz` avant
publication, checkout lié par `create app --link` : ces dépendances suivent leur source, pas le
registre, et `upgrade` ne propose pas `--to` (`upgradeRanges.ts#localFrameworkSources`). Le
geste qu'il nomme est `nodefony upgrade --tooling` : l'outillage sous son plancher est relevé et
installé, sans toucher à une seule dépendance du framework, et sans relance.

Monter à la main reste possible : nommer chaque paquet que le `package.json` déclare, à la même
version, `devDependencies` comprises, puis lancer `nodefony upgrade`.

### 3. Remettre l'application au niveau — `nodefony upgrade`

La commande rejoue quatre gestes, chacun par l'implémentation qui le fait déjà ailleurs :

| Geste                                              | Implémentation                                                                                                                                             | Ce qu'il ne fait jamais                                                                             |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Réécrit le **bloc framework** d'`AGENTS.md`        | `refreshAgentsGuide()` (`agentsGuide.ts#refreshAgentsGuide`), le remplacement borné par `replaceFrameworkBlock()` (`agentsGuide.ts#replaceFrameworkBlock`) | toucher au texte hors des marqueurs `<!-- nodefony:start/end -->` ; recréer un `AGENTS.md` supprimé |
| Pose les **pointeurs de skills**, nouveaux compris | `syncSkillPointers()` (`aiSync.ts#syncSkillPointers`), le geste d'`ai:sync`                                                                                | remplacer un `SKILL.md` écrit à la main ; supprimer un orphelin                                     |
| Rafraîchit les **copies livrées** restées intactes | `runAppContributions()` (`contributions.ts#runAppContributions`), celui de `scaffold:sync --update`                                                        | écraser une copie que l'application a retouchée                                                     |
| Régénère **`.env.example`**                        | `syncEnvExample()` (`env.ts#syncEnvExample`), celui de `env --example` — le modèle dérive aussi des modules installés                                      | conclure « à jour » sur un catalogue illisible : il est rapporté « non vérifié »                    |

Le tout est orchestré par `runUpgrade()` (`upgrade.ts#runUpgrade`). Ce que la commande ne tranche pas —
une copie retouchée, un skill écrit à la main, un pointeur orphelin — est **nommé** sous
« À trancher à la main », jamais tu.

Une copie retouchée dont la livraison a changé reçoit la nouvelle version **à côté**, sous
`<fichier>.nodefony-new`, sans que l'original soit touché — le geste de `.rpmnew` (rpm) et de
`.dpkg-dist` (dpkg). On compare, on reporte ce que l'application garde, puis on supprime le
`.nodefony-new`. Il n'entre pas dans `scaffold.lock.json`, le `.gitignore` du gabarit l'ignore,
et une passe suivante le réécrit à l'identique tant que la retouche demeure
(`contributions.ts#PROPOSED_SUFFIX`). Si la livraison n'a pas changé depuis la retouche, rien
n'est posé.

Elle complète aussi, pour une application installée par npm, le bloc `allowScripts` du
`package.json` : les entrées que le gabarit déclare et qui manquent y sont ajoutées avec la valeur
du gabarit — `missingAllowScripts()` (`allowScripts.ts#missingAllowScripts`), la règle même que
`create app` rend. Une application née avant qu'une entrée existe gardait sinon, à chaque
installation, l'avertissement d'npm sur des scripts bloqués. Une entrée **présente** n'est jamais
modifiée : sa valeur est la décision de l'application.

Elle ne démarre pas l'application ; sans `--to`, elle n'installe rien, et `allowScripts` est sa
seule écriture au `package.json` : elle sert précisément au moment où le `dist/` n'a pas encore
été reconstruit sur les nouveaux paquets.

### 4. Reconstruire et vérifier

`npm run build` recompile l'application contre les nouveaux paquets. `nodefony doctor` le confirme :
sa famille « Fraîcheur du build » signale désormais un bloc d'`AGENTS.md` ou des pointeurs de
skills en retard — `checkAgentsGuide()` (`freshness.ts#checkAgentsGuide`), qui appelle le même jugement que
`upgrade` en simulation — en nommant `nodefony upgrade` comme geste. Si le changelog annonce un
changement de schéma, appliquez ensuite les migrations (`nodefony orm:migrate`).

## En intégration continue

`nodefony upgrade --check` n'écrit rien et sort en **1** si un des quatre gestes reste à faire,
si une plage du framework vise une autre version que l'installée, si l'outillage est sous son
plancher, ou si une entrée `allowScripts` du gabarit manque —
`isUpgradePending()` (`upgrade.ts#isUpgradePending`) en décide. Placé dans la CI, il refuse une branche qui a
monté ses paquets sans remettre l'application au niveau :

```bash
npx nodefony upgrade --check   # 0 : au niveau · 1 : en retard (le rapport dit quoi)
```

Une copie retouchée ou un `AGENTS.md` absent ne le font **pas** échouer : aucun des deux ne se
corrige sans décision humaine, et une vérification qui rougirait pour eux ne passerait plus jamais.

## 📖 Lexique

| Terme                         | Ce que c'est                                                                                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Bloc framework**            | La partie d'`AGENTS.md` entre `<!-- nodefony:start -->` et `<!-- nodefony:end -->`, rendue par le framework. Le reste vous appartient.                     |
| **Pointeur de skill**         | Un court fichier sous `.agents/skills/` qui renvoie au skill livré dans `node_modules` : le contenu suit `npm install`, le pointeur non.                   |
| **Copie livrée**              | Un fichier qu'un paquet dépose dans l'application (`Dockerfile`, `nodefony.oxlintrc.json`, thème Keycloak), suivi par empreinte dans `scaffold.lock.json`. |
| **Intacte / retouchée**       | Une copie dont l'empreinte est celle de la livraison précédente est intacte, donc remplaçable ; sinon elle est à vous, et gardée.                          |
| **Verrouillage** (_lockstep_) | Tous les paquets Nodefony sortent sur la même version : on les monte ensemble.                                                                             |

## ⚠️ Pièges

- **À la main, `npm install nodefony` suit le canal `latest`.** Pour viser une version précise,
  l'écrire (`nodefony@<version>`) — la même sur TOUS les paquets de l'application. `upgrade --to`
  le fait pour vous.
- **Monter un seul paquet n'est pas monter Nodefony.** `@nodefony/devkit`, en `devDependencies`,
  s'oublie facilement — c'est lui qui livre les skills d'agent. Une surcharge écrite en dur
  (`overrides`) aussi : aucune commande `npm install` ne la monte, `upgrade --to` si.
- **L'aide lue est celle de la version INSTALLÉE.** Une consigne corrigée depuis ne vous parvient
  qu'après la montée ; c'est pourquoi `upgrade --help` et `--check` annoncent la version publiée.
- **Un vert ne prouve pas qu'un agent lit la bonne porte.** Le bloc périmé ne fait échouer aucun
  test : c'est `nodefony doctor`, ou `upgrade --check` en CI, qui le voit.
- **`upgrade` ne recrée pas un `AGENTS.md` supprimé.** L'absence peut être un choix ; il le dit
  et passe.
- **Dans un monorepo de paquets** (workspaces `packages/@scope/*`), l'`AGENTS.md` racine décrit le
  dépôt et s'écrit à la main : `upgrade` n'y touche pas.
- **Le `Dockerfile` est une copie livrée par le paquet `nodefony`** (`contribute()`,
  `contribute.ts#contribute`) : il est rafraîchi tant qu'il est intact. Une base, des paquets
  système ou une cible se règlent sans le retoucher (`--build-arg`, `NF_IMAGE_TARGET`,
  `NF_IMAGE_PACKAGES`, `NF_IMAGE_NODE`, `NF_IMAGE_RUNTIME`). Le gestionnaire se relit dans
  l'application — champ `packageManager`, sinon le verrou ; sans l'un ni l'autre, rien n'est posé.
- **Une application créée pendant la bêta, avant ce suivi** : son `Dockerfile` n'est pas encore au
  registre. S'il est identique à la livraison, la première montée l'y inscrit d'elle-même ; s'il
  diffère (retouché, ou rendu par une bêta plus ancienne), il est rapporté `modified` et reste à
  vous. Pour le remettre sous suivi : supprimez-le, puis `npx nodefony scaffold:sync` le repose.
- **La grille de lint est découpée en deux fichiers** (depuis la 10.1), posés seulement si
  l'application déclare `oxlint` (`contribute.ts#appUsesOxlint`). `nodefony.oxlintrc.json` est la
  grille du framework, une copie livrée que la montée rafraîchit : ne la retouchez pas.
  `.oxlintrc.json` est à l'application : il étend la première (`"extends"`), et c'est là que vont
  vos exclusions (code généré) et vos règles. Aucune montée ne le réécrit. Il porte aussi `env` et
  `ignorePatterns`, qu'oxlint n'hérite pas d'une grille étendue.
- **La grille livrée attend un oxlint assez récent** : elle cite des règles qu'un oxlint plus
  ancien ne connaît pas, et une seule règle inconnue arrête TOUT le lint. Si l'oxlint installé
  est sous le plancher du gabarit, `nodefony.oxlintrc.json` n'est donc pas remplacé : la
  livraison est posée à côté (`.nodefony-new`) et `upgrade` nomme le geste —
  `nodefony upgrade --tooling` si la plage déclarée est sous le plancher, sinon réinstaller les
  dépendances. Relancée ensuite, la montée pose la grille.
- **Une application plus ancienne a une grille d'un seul tenant**, que la montée migre :
  - restée intacte et inscrite au registre, elle est remplacée par le `.oxlintrc.json` réduit ;
  - retouchée, ou antérieure au registre (toute application 10.0), elle est gardée telle quelle,
    et le `.oxlintrc.json` réduit est posé à côté sous `.oxlintrc.json.nodefony-new`. Vos
    exclusions y sont déjà reprises, avec le commentaire qui les accompagne ; reportez-y vos
    règles retouchées, remplacez votre
    `.oxlintrc.json` par ce fichier, puis supprimez le `.nodefony-new`. Tant que vous ne l'avez pas
    fait, l'ancienne grille s'applique seule et ne suit plus le framework.
- **Le `tsconfig.json` n'est jamais rafraîchi**, volontairement : une option de compilation
  ajoutée change les types, et la poser pendant une montée casserait le typecheck de code qui
  compilait. Une option ajoutée au gabarit ne vaut donc que pour les applications neuves. Depuis
  la 10.1, le gabarit pose `"noUncheckedIndexedAccess": true` : `tableau[i]` et `objet[clé]`
  sont typés `T | undefined`, et la garde `if (tableau[i])` n'est plus refusée par le lint
  (`no-unnecessary-condition`). Pour l'adopter dans une application existante, ajoutez la ligne
  à `compilerOptions` de `tsconfig.json` — et, avec un front Angular, de
  `frontend/tsconfig.app.json` —, puis corrigez ce que `npm run typecheck` signale : chaque
  accès indexé dont le résultat est utilisé sans garde.
- **Les champs que Nodefony ajoutait au type global `Error` sont dépréciés** (depuis la 10.1,
  retirés en 11.0.0) : `code`, `errno`, `syscall`, `address`, `port` et les autres. La grille de
  lint livrée refuse toute lecture qui passe encore par eux (`typescript/no-deprecated`), y
  compris la tournure Node la plus courante : une garde `"code" in error` ne suffit pas, la
  lecture se résout encore sur le champ déprécié. Le geste : affecter l'erreur, sans conversion, à
  `ICodedError` (exporté par `nodefony`), et lire `code` à travers lui.

  ```ts
  import type { ICodedError } from "nodefony";

  export function isMissingFile(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    const coded: ICodedError = error;
    return coded.code === "ENOENT";
  }
  ```

  Une redéclaration à vous — un autre champ, ou une classe d'erreur qui porte son propre `code`,
  `value` ou `fields` — doit porter une **balise TSDoc**, `@remarks` suffit. Sans balise,
  TypeScript lui fait hériter la documentation du champ de `Error`, dépréciation comprise : le
  champ de votre classe serait barré lui aussi. Il en va de même d'un paramètre de constructeur
  qui porte l'un de ces noms dans une classe qui étend `Error` : renommez-le.

  ```ts
  export class QuotaError extends Error {
    /**
     * Code machine du refus.
     *
     * @remarks Champ propre à cette classe, et non celui, déprécié, de `Error`.
     */
    override readonly code: string;

    constructor(message: string, errorCode: string) {
      super(message);
      this.code = errorCode;
    }
  }
  ```

  `override` est exigé tant que `Error` porte le champ, et sera à retirer en 11.0.

  `NodeJS.ErrnoException` convient là où Node la fournit déjà, comme le premier argument d'un
  rappel `node:fs` (`(error) => error?.code`) : Nodefony la redocumente, ses champs ne sont
  pas barrés. Pas pour une erreur attrapée par `catch` : jusqu'à la 11.0, `errno` y est typé
  `string | number` d'un côté et `number` de l'autre, et l'affectation échoue au `typecheck`
  (`TS2322`). Une seule classe de Node reste barrée : `assert.AssertionError`, sur `actual`,
  `expected` et `operator` — lisez-les à travers un type à vous.

- **L'outillage de la ligne de commande quitte l'entrée principale** (déprécié depuis la 10.1,
  retiré de `nodefony` en 11.0.0) : le générateur (`runScaffold`, `resolveAnswers`,
  `scaffoldCaps`, `getScaffoldContext`, `hydrateQuestion`, `renderDemoModule` et leurs types
  `IScaffold…`, `TScaffoldAnswers`), la page de manuel (`renderManPage`, `escapeRoff`,
  `MAN_PAGE_NAME`), le câblage des agents (`argvMcpWiring`, `mcpWiringPlan`) et
  `runAiMcpCommand`. Importés depuis `nodefony`, ils chargeaient le générateur dans tout
  processus — un serveur en production compris. Ils vivent désormais sous `nodefony/cli` ;
  l'éditeur barre l'ancien import, et la grille de lint livrée le refuse
  (`typescript/no-deprecated`). Le geste : changer le chemin, rien d'autre.

  ```ts
  import { runScaffold } from "nodefony/cli"; // et non plus "nodefony"
  ```

- **Deux API ont été retirées en 10.1.0 sans dépréciation** : l'art ASCII des commandes
  (`Cli.asciify()` et ce qui l'entoure) et l'export `redis` de `@nodefony/redis`. La raison et le
  geste à faire sont dans [les exceptions à la politique de
  compatibilité](compatibilite.md#exceptions).

## 🧪 Tests & couverture

<!-- prettier-ignore -->
| Type | Où | Ce qui est prouvé |
| --- | --- | --- |
| Unitaires | `nodefony` `upgradeCommand.test.ts` | le bloc périmé est réécrit et lui seul, la simulation n'écrit rien, une absence n'est pas comblée, un monorepo n'est pas touché, `doctor` nomme `nodefony upgrade`, `--check` ne compte ni copie retouchée ni absence |
| Unitaires | `nodefony` `upgradeTo.test.ts` | `--to` réécrit dépendances, `devDependencies` et surcharges à la même version (épinglée gardée, `workspace:`/`$`/`*` intacts), relève l'outillage sous le plancher sans rien descendre ni ajouter, `typescript` intact ; installe une fois par le gestionnaire de l'app ; passe la main au binaire installé quand la cible n'est pas la version qui tourne ; refuse de descendre de majeure ; hors ligne, un canal ne s'écrit pas ; `--check` nomme chaque plage avec son champ et la version publiée, se tait en CI ; sans `--to`, rien ne change ; `--tooling` relève l'outillage seul, installe une fois, ne touche aucune plage du framework ni une source `file:` ; framework en source locale → `--tooling` nommé, jamais `--to` — registre et installation injectés, sans réseau |
| Unitaires | `nodefony` `appDockerfile.test.ts` | `create app` et la contribution rendent le même `Dockerfile` pour npm, pnpm, yarn et bun ; une copie intacte est remplacée par `--update`, une retouchée gardée `modified` ; gestionnaire introuvable = rien posé ; le paquet `nodefony` est découvert, sauf dans le dépôt qui le produit |
| Unitaires | `nodefony` `appOxlintrc.test.ts` | `create app` et la contribution rendent la même grille de lint (préréglages et fronts) ; une copie intacte est remplacée par `--update` ; une grille posée avant le registre est gardée et la livraison posée à côté ; une application qui ne déclare pas `oxlint` ne la reçoit pas |
| Unitaires (CLI) | `nodefony` `standaloneHelp.test.ts`, `manPage.test.ts` | `upgrade` répond à `--help` sans démarrer l'application ; la page de manuel décrit le CLI réel |
| Bout en bout | application créée par `nodefony@10.0.0-beta.2` publiée, montée sur les tarballs de la version suivante | avant : `--check` sort en 1 et `doctor` signale ; après : `--check` sort en 0, le texte hors marqueurs est identique octet pour octet |

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Guides](README.md) · [Toute la documentation](../index.md)
- 🤝 **Ce qui peut casser en montant**, et la politique de dépréciation : [Compatibilité](./compatibilite.md)
- 🐳 **Monter de version en conteneur** : [`docker-cloud-native.md`](./docker-cloud-native.md)
- 📖 [Lexique général](../lexique.md) du framework.

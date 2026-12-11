---
adr: 32
title: Modules chargés selon le profil d'exécution — un module qui ne sert que le trafic se déclare
lang: fr
navTitle: Modules et profil d'exécution
date: 2026-12-11
status: proposed
deciders: [Christophe CAMENSULI]
tags: [kernel, module, performance, worker, design]
---

# ADR-0032 — Modules chargés selon le profil d'exécution

## Statut

**Proposé** (`status: proposed`). Il se fige à la fermeture de #1012, qui l'implémente : d'ici là,
ce que le code découvre l'amende à l'endroit qu'il modifie. Choix de l'auteur (2026-12-11) : c'est
le **module** qui porte l'information, pas le manifeste de l'application.

## Contexte

Un worker — une commande qui tourne en démon sans servir de trafic (`lifetime: "longrunning"`,
`servers: false`) — charge **tous** les modules du manifeste, exactement comme un serveur : les
serveurs HTTP, le routeur, la console d'administration, la documentation, le constructeur de
front. Mesuré sur une application `complete` en production (macOS, médiane de 5, #1012) : worker
233 Mo de mémoire résidente, 2,56 s, 1 328 modules chargés ; serveur 240 Mo, 3,03 s, 1 349 modules.
Le worker pèse 97 % du serveur ; dix workers paient dix fois ce qu'ils n'emploient pas.

Faits du terrain :

- Le profil d'exécution ne gouverne que les **connexions**, jamais le chargement
  (`src/nodefony/src/kernel/runProfile.ts#IRunProfile`,
  `src/nodefony/src/kernel/runProfile.ts#mayOpenConnections`).
- La décision de charger un module est une fonction pure, partagée par le démarrage et par
  `nodefony doctor --env production`
  (`src/nodefony/src/kernel/moduleGating.ts#gateModuleManifest`). Elle ne connaît que `policy`
  et `when(config)` — ni l'un ni l'autre ne voit le profil.
- Le fait « ce run servira du trafic » existe déjà et se calcule **avant** le chargement des
  modules : `src/nodefony/src/kernel/runProfile.ts#runWillServeTraffic`, lu par
  `src/nodefony/src/kernel/Kernel.ts#Kernel.loadApp` ; les commandes de lancement le déclarent
  (`servesTraffic: true` dans `ProdCommand`, `ClusterCommand`, `DevCommand`).
- Une commande de module n'est connue qu'**après** le chargement des modules (dispatch différé,
  `src/nodefony/src/kernel/CliKernel.ts`) : un worker défini par l'application en est une.
- Un module ESM importé n'est jamais déchargé : le seul levier est de **ne pas l'importer**. Une
  déclaration lue sur la classe du module arrive donc trop tard — l'import est déjà payé.
- Le `package.json` d'un module porte déjà un champ `nodefony`, lu sans importer son code
  (`src/nodefony/src/cli/packageManifest.ts#declaredPackageEntry`, `configSchema`).

## Normes et antériorités

| Source                                                                                     | Ce qu'elle fait                                                                                                      | Décision |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- | -------- |
| Spring Boot — `@ConditionalOnWebApplication`, `spring.main.web-application-type=none`      | l'auto-configuration web **se déclare** web ; sans application web elle n'est pas chargée                            | D1, D3   |
| Spring Boot — lecture des conditions sur les métadonnées de classe, sans charger la classe | la condition se lit **avant** de payer le chargement                                                                 | D1       |
| Symfony — `config/bundles.php` par environnement, `kernel.runtime_mode` (web, cli, worker) | le chargement suit l'environnement ; le mode d'exécution est exposé à la configuration, pas au choix des bundles     | D2       |
| Symfony — commandes paresseuses (`#[AsCommand]`)                                           | le nom d'une commande est connu sans instancier son code                                                             | D4       |
| oclif — `oclif.manifest.json`                                                              | la liste des commandes se lit dans un manifeste, sans importer chaque commande                                       | D4       |
| Laravel — fournisseurs différés (`DeferrableProvider`) et manifeste compilé                | un fournisseur n'est chargé que si l'un de ses services est demandé ; Horizon démarre pourtant l'application entière | D3, D6   |
| NestJS — `NestFactory.createApplicationContext()`                                          | contexte sans écoute HTTP, mais **tous** les modules instanciés : l'état actuel de Nodefony                          | Contexte |

## Décision

### D1. Le module se déclare dans son `package.json`, jamais dans son code

Un module qui n'a de sens que si le process sert du trafic (routes, vues, console
d'administration, documentation servie) le déclare dans le champ `nodefony` de son
`package.json` :

```json
{ "nodefony": { "servesTraffic": true } }
```

Le `package.json` se lit sans importer le module ; une déclaration posée sur la classe arriverait
après l'import qu'elle doit éviter. Le nom reprend celui que la commande déclare déjà
(`servesTraffic`) : il n'y a pas de quatrième axe.

### D2. Le fait « ce run sert du trafic » est celui qui existe

La règle lit `runWillServeTraffic(profile, command)`, déjà calculé avant le chargement des
modules. Aucun nouveau champ sur la commande ni sur le profil.

C'est le **seul** fait du run qui soit sûr à ce moment-là. Une commande de module — un worker en
est une — n'est connue qu'après le chargement des modules ; avant, le noyau ne voit que le profil
par défaut (`src/nodefony/src/kernel/runProfile.ts#CONSOLE_RUN_PROFILE`) ou celui d'une commande
intégrée. `servesTraffic` y échappe parce que seules les commandes intégrées servent du trafic :
une commande de module ne peut pas être serveur, donc « pas de trafic » est juste pour elle.

| Question posée au run                              | Sûre avant le chargement ? | Usage ici                                                     |
| -------------------------------------------------- | -------------------------- | ------------------------------------------------------------- |
| `runWillServeTraffic` (`servers`, `servesTraffic`) | oui                        | **retenue**                                                   |
| `runNeedsExternalServices` (`externalServices`)    | non                        | écartée pour l'instant — voir « Alternatives écartées »       |
| `runIsLongLived` (`lifetime`)                      | non                        | écartée : aucun module ne sert seulement aux démons           |
| `interactive`                                      | oui                        | écartée : le terminal interactif ne dépend d'aucun module     |
| `runWorksOnSchema` (`schemaWork`)                  | oui                        | écartée : les commandes `orm:*` ont justement besoin de l'ORM |

### D3. La règle : rien de déclaré, chargé partout

| Le module…                    | Le run sert du trafic | Le run ne sert pas de trafic                                                            |
| ----------------------------- | --------------------- | --------------------------------------------------------------------------------------- |
| ne déclare rien               | chargé                | **chargé** — comportement actuel, aucune rupture                                        |
| déclare `servesTraffic: true` | chargé                | **écarté**, sauf s'il porte la commande demandée (D4) ou si l'aide globale est demandée |

Un module tiers ou un module de l'application qui ne déclare rien garde le comportement d'avant.
L'application n'écrit rien : le gain vient des modules du framework qui se déclarent.

### D4. Un module qui sert le trafic déclare aussi ses commandes

`@nodefony/frontend` porte `frontend:build`, `@nodefony/http` porte `network` ou
`assets:publish` : écarter le module hors trafic ferait disparaître sa commande. Le module liste
donc ses commandes dans le même champ :

```json
{
  "nodefony": {
    "servesTraffic": true,
    "commands": ["frontend:build", "frontend:dev"]
  }
}
```

Le nom de la commande demandée se lit sur la ligne de commande avant le chargement ; le module qui
la déclare est chargé. `nodefony`, `nodefony --help` chargent tout, pour tout lister. La liste du
`package.json` double les `addCommand` du module : un test compare, pour chaque paquet du dépôt,
les commandes déclarées et les commandes enregistrées.

### D5. La règle vit dans `gateModuleManifest`, et nulle part ailleurs

Elle s'ajoute à `src/nodefony/src/kernel/moduleGating.ts#gateModuleManifest`, qui reçoit le fait
du run et les déclarations lues. Le démarrage et `nodefony doctor` la rejouent à l'identique ; un
module écarté figure au bilan avec sa raison (« ne sert que le trafic — run sans serveur »),
comme un module `policy: "dev"` aujourd'hui.

### D6. Un module écarté est une absence constatée, pas une panne

Les services d'un module écarté ne sont pas posés. Un accès à l'un d'eux lève une erreur qui
**nomme** le module écarté et le profil du run, jamais un « service introuvable » nu. Un module
utile des deux côtés ne se déclare pas : `@nodefony/realtime` (le bus sert un worker qui publie,
ses serveurs WebSocket non) et `@nodefony/security` (chiffrement des secrets hors requête)
restent chargés et chargent leur part serveur à la demande, au montage des serveurs.

### D7. La liste des modules déclarés sort de la mesure

Les candidats constatés dans un worker (#1012, banc `footprint-bench.mjs`, champ `byPackage`) sont
`@nodefony/studio`, `@nodefony/documentation`, `@nodefony/frontend`, `@nodefony/framework`,
`@nodefony/http`. Chacun n'est déclaré qu'après deux preuves : le worker démarre sans lui, et le
test « démarrage sans serveur, sans la configuration de développement » garde tout service requis
en production.

Écarter un module retire son enregistrement, pas forcément son code : un module chargé qui
l'importe — l'application qui importe les décorateurs de `@nodefony/framework` — en paie l'import
quand même. Le gain se lit donc au banc, paquet par paquet, jamais à la seule liste déclarée.

## Alternatives écartées

- **La condition dans le manifeste de l'application** (`when(config, run)`) : chaque application
  devrait savoir quels modules du framework sont inutiles à un worker, et l'écrire. Le cas courant
  coûterait des lignes à tout le monde.
- **Une déclaration sur la classe du module** (`static servesTraffic`) : lue après l'import, donc
  après la dépense qu'elle doit éviter (D1).
- **Écarter seulement les runs `longrunning`** : une commande de module — un worker en est une —
  n'est connue qu'après le chargement ; sa durée de vie ne peut pas décider de ce qui se charge.
- **Charger tous les modules mais différer leurs services** (fournisseurs différés de Laravel) :
  l'import ESM du module est déjà payé, c'est lui qui pèse.
- **Écarter aussi selon `externalServices`** — l'ORM, le cache, le courtier pour un run qui ne se
  connecte à rien (`frontend:build`, `nodefony create`). Le gain serait réel : #1011 a chiffré le
  poids de l'ORM. Mais avant le chargement, le profil d'une commande de module n'est pas lu, et le
  défaut dit `externalServices: false` : un worker qui déclare `CONSOLE_DATA_RUN_PROFILE`
  perdrait son ORM. La question redevient possible le jour où le profil de chaque commande se lit
  avant le chargement — par exemple dans le champ de D4,
  `"commands": { "mon:worker": { "externalServices": true } }` —, avec un test qui le compare au
  profil déclaré dans le code de la commande. À mesurer après #1012, sur son propre ticket.

## Conséquences

- **#1012** implémente D1 à D7 : la règle dans `gateModuleManifest`, la lecture du champ
  `nodefony`, la déclaration des modules retenus, le test des commandes déclarées, la mesure Linux
  avant/après dans le commit.
- `nodefony doctor` gagne la question « que chargera un worker ? » sans code à lui.
- Un module tiers qui veut le même gain ajoute deux clés à son `package.json` ; la documentation
  de création de module le dit.

## Références

- [ADR-0013](0013-terminal-de-developpement.md) — commandes et superviseur
- [ADR-0019](0019-studio-sur-un-deploiement-dedie.md) — Studio sur un déploiement dédié
- Tickets : #1012 (implémentation), #1011 (dialecte SQL chargé seul, mesure de référence)

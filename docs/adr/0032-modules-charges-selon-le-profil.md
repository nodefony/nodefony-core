---
adr: 32
title: Modules chargés selon le profil d'exécution — un module qui ne sert que le trafic se déclare
lang: fr
navTitle: Modules et profil d'exécution
date: 2026-12-11
status: accepted
deciders: [Christophe CAMENSULI]
tags: [kernel, module, performance, worker, design]
---

# ADR-0032 — Modules chargés selon le profil d'exécution

## Statut

**Accepté** (2026-12-11), à la fermeture de #1012, qui l'implémente. Choix de l'auteur : c'est le
**module** qui porte l'information, pas le manifeste de l'application. Écart accepté par l'auteur
au critère de #1012 : un worker garde le CODE de `@nodefony/http` (voir « Conséquences »).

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
  `src/nodefony/src/kernel/CliKernel.ts#CliKernel.dispatchModuleCommand`) : un worker défini
  par l'application en est une. Seul son **nom** se lit avant, sur la ligne de commande.
- Une commande de module **peut** servir du trafic : son profil déclaré est appliqué à sa
  résolution (`src/nodefony/src/command/Command.ts#OptionsCommandInterface.runProfile`,
  `src/nodefony/src/kernel/CliKernel.ts#CliKernel.resolveCommand`). Aucune du dépôt ne le fait,
  mais la capacité est publique.
- Un module ESM importé n'est jamais déchargé : le seul levier est de **ne pas l'importer**. Une
  déclaration lue sur la classe du module arrive donc trop tard — l'import est déjà payé.
- Le `package.json` de chaque module du manifeste est **déjà lu** à chaque démarrage, avant le
  premier import, pour contrôler l'ordre des fournisseurs de magasins
  (`src/nodefony/src/kernel/storeManifest.ts#readModulePackage`, champ `nodefony`).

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

### D2. Le run allégé est celui d'une commande de module non déclarée

Avant le chargement, le noyau ne connaît du run qu'une chose sûre : le **nom** de la commande
demandée, lu sur la ligne de commande. Le profil d'une commande de module, lui, n'est lu qu'après
le chargement — et il peut dire « serveur ». La règle s'appuie donc sur le nom, jamais sur le
profil :

| La commande demandée…                                                     | Modules chargés                         |
| ------------------------------------------------------------------------- | --------------------------------------- |
| intégrée (`production`, `development`, `cluster`, `inspect`, `build`…)    | **tous** — comportement actuel          |
| aucune (`nodefony`, `nodefony --help`, `nodefony help <cmd>`)             | **tous** — l'aide liste tout            |
| de module, déclarée dans le `nodefony.loadAllModulesFor` d'un module (D4) | **tous**                                |
| de module, non déclarée — un worker, `orm:migrate`, `security:user:add`   | tous **sauf** les `servesTraffic: true` |

Les commandes intégrées chargent tout parce qu'elles lancent les serveurs, ou parce qu'elles
lisent l'application entière (`inspect`, `doctor --live`). Les alléger sort du sujet : le gain
visé est celui d'un process qui dure, et ce process est une commande de module.

**Une garde ferme le cas qui reste.** Si la commande résolue dans un run allégé se révèle servir
du trafic (`src/nodefony/src/kernel/runProfile.ts#runWillServeTraffic`, lu après sa
résolution), le démarrage est refusé (`BootConfigurationError`, code 78). Le message nomme la
commande, les modules écartés et la ligne à ajouter dans le `package.json` de son module. Une
commande introuvable dans un run allégé nomme de même les modules écartés : elle vient peut-être
de l'un d'eux, qui a oublié de la déclarer.

Les autres questions que `src/nodefony/src/kernel/runProfile.ts` sait poser ont été pesées :

| Question posée au run                              | Sûre avant le chargement ?      | Usage ici                                                     |
| -------------------------------------------------- | ------------------------------- | ------------------------------------------------------------- |
| `runWillServeTraffic` (`servers`, `servesTraffic`) | non pour une commande de module | garde **après** la résolution                                 |
| `runNeedsExternalServices` (`externalServices`)    | non                             | écartée pour l'instant — voir « Alternatives écartées »       |
| `runIsLongLived` (`lifetime`)                      | non                             | écartée : aucun module ne sert seulement aux démons           |
| `interactive`                                      | oui                             | écartée : le terminal interactif ne dépend d'aucun module     |
| `runWorksOnSchema` (`schemaWork`)                  | oui                             | écartée : les commandes `orm:*` ont justement besoin de l'ORM |

### D3. La règle : rien de déclaré, chargé partout

| Le module…                    | Run d'une commande intégrée ou déclarée | Run d'une commande de module non déclarée |
| ----------------------------- | --------------------------------------- | ----------------------------------------- |
| ne déclare rien               | chargé                                  | **chargé** — comportement actuel          |
| déclare `servesTraffic: true` | chargé                                  | **écarté**                                |

Un module tiers ou un module de l'application qui ne déclare rien garde le comportement d'avant.
L'application n'écrit rien : le gain vient des modules du framework qui se déclarent. La politique
du manifeste ne s'y oppose pas : `policy: "mandatory"` dit qu'un échec de **chargement** est fatal,
pas qu'un module doit être chargé dans tous les runs.

### D4. Une commande dont le run charge tout se déclare

`@nodefony/frontend` porte `frontend:build` : écarter le module ferait disparaître sa commande.
Le module liste donc, dans le même champ, les commandes dont le run charge **tous** les modules :

```json
{
  "nodefony": {
    "servesTraffic": true,
    "loadAllModulesFor": ["frontend:build", "frontend:dev", "frontend:status"]
  }
}
```

Trois cas, une seule liste :

- un module `servesTraffic` liste **toutes** ses commandes, alias compris ;
- n'importe quel module liste celles de ses commandes qui servent du trafic — la garde de D2 le
  rappelle à qui l'oublie ;
- n'importe quel module liste celles de ses commandes qui lisent ce que d'**autres** modules
  apportent : statiques (`proxy:generate`, `assets:publish`), entités (`orm:*`), gabarits
  (`notification:*`), configuration d'un autre module (`security:mcp:token` lit celle de
  devkit), outils et routes (`ai:stdio`). Sans déclaration, leur run allégé ne lève rien : il rend
  un résultat AMPUTÉ des modules écartés — une configuration nginx sans les statiques de la
  console, un jeton d'audience `localhost`, une migration qui saute les tables d'un module de
  pages. C'est le pire des échecs, et aucune garde de démarrage ne peut le voir.

La liste double les `addCommand` du module : un test
(`src/nodefony/src/tests/lightRunDeclarations.test.ts`) compare, pour chaque paquet du dépôt,
les commandes déclarées et celles que ses sources enregistrent, et signale une commande dont le
source parcourt la table des modules ou en lit la clé d'un AUTRE module sans être déclarée.
Une commande qui lit d'autres modules par un registre (entités, gabarits) échappe à cette lecture
du source : celles du framework sont déclarées à la main. Une commande qui parcourt la table À
DESSEIN et doit rester allégée (la sonde `test:batch --report`) est une exception nommée, avec sa
raison, dans ce test.

### D5. La règle vit dans `moduleGating.ts`, sur la lecture qui existe déjà

La règle est une fonction pure de `src/nodefony/src/kernel/moduleGating.ts`, appliquée après
`gateModuleManifest`, qui ne change pas : `policy` et `when` restent ce qu'ils sont, et
`nodefony doctor --env production`, qui prédit un serveur, n'a rien à apprendre. Les déclarations
viennent du `package.json` que le démarrage lit DÉJÀ pour l'ordre des magasins
(`src/nodefony/src/kernel/storeManifest.ts#readModulePackage`) : une seule lecture par module,
et un run de serveur ne lit rien de plus qu'aujourd'hui.

Un module écarté figure au bilan de démarrage avec sa raison, comme un module `policy: "dev"`.

Mise en œuvre : la lecture brute du fichier est partagée
(`src/nodefony/src/kernel/storeManifest.ts#readModulePackage`), puis deux analyses pures du même
objet — `parseStoreManifest` pour l'ordre des magasins,
`src/nodefony/src/kernel/moduleGating.ts#parseRunManifest` pour le run. Le Kernel enchaîne
`resolveModuleEntries` (`policy`/`when`), `applyLightRun`, puis `assertStoreProvidersFirst`
sur les seules entrées gardées (`src/nodefony/src/kernel/Kernel.ts#Kernel.loadModulesFromManifest`).
Rien n'est lu pour un manifeste à moins de deux entrées hors commande de module.

### D6. Un module écarté est une absence constatée, pas une panne

Les services d'un module écarté ne sont pas posés. Le noyau répond à la question
« ce module a-t-il été écarté ? » (`src/nodefony/src/kernel/Kernel.ts#Kernel.isModuleGated`, aussi
sur `IKernel`, que voit `module.kernel`) pour le code qui en dépend et doit alors se taire — le
recenseur d'une page front, appelé au démarrage de l'application, n'a rien à enregistrer dans un
worker, et ne doit pas l'écrire en `ERROR`. Le gabarit du recenseur le fait ; un module qui ne sert
que des pages peut aussi se déclarer lui-même `servesTraffic`.

Un module utile des deux côtés ne se déclare pas : `@nodefony/realtime` (le bus sert un worker
qui publie), `@nodefony/security` (chiffrement des secrets hors requête) et `@nodefony/media` (une
application injecte ses services dans les siens) restent chargés.

### D7. La liste des modules déclarés sort de la mesure

Les candidats constatés dans un worker (#1012, banc `footprint-bench.mjs`, champ `byPackage`) sont
`@nodefony/studio`, `@nodefony/documentation`, `@nodefony/frontend`, `@nodefony/framework`,
`@nodefony/http`. Chacun n'est déclaré qu'après deux preuves : le worker démarre sans lui, et le
worker de l'application du dépôt, en développement comme en production, garde tout service des
modules chargés et n'écrit aucune `ERROR` (`src/nodefony/src/tests/lightRunApp.test.ts`).

Retenus :

| Module                                                                     | Déclaration                                                                        | Pourquoi                                                                                                                                       |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `@nodefony/studio`, `@nodefony/documentation`                              | `servesTraffic`                                                                    | console et documentation servies : rien qu'un worker lise                                                                                      |
| `@nodefony/devkit`                                                         | `servesTraffic`                                                                    | porte HTTP de la carte de visite ; la commande `card` est intégrée                                                                             |
| `@nodefony/frontend`                                                       | `servesTraffic`, `loadAllModulesFor` : `frontend:build`, `:dev`, `:status`         | constructeur et serveur Vite ; ses commandes chargent tout                                                                                     |
| `@nodefony/ai`                                                             | `loadAllModulesFor` : `ai:stdio`                                                   | utile à un worker (appels de modèle), mais `ai:stdio` sert les outils MCP qui lisent l'application ENTIÈRE (routes, services), comme `inspect` |
| `@nodefony/http`                                                           | `loadAllModulesFor` : `proxy:generate`, `assets:publish`                           | rassemblent les statiques de TOUS les modules                                                                                                  |
| `@nodefony/drizzle`                                                        | `loadAllModulesFor` : les six `orm:*`                                              | entités de tous les modules : une migration ne doit jamais sauter une table                                                                    |
| `@nodefony/notification`                                                   | `loadAllModulesFor` : `notification:check`, `notification:send`                    | gabarits de tous les modules                                                                                                                   |
| `@nodefony/security`                                                       | `loadAllModulesFor` : `security:mcp:token`, `security:mcp:key`, `security:api:key` | lit l'audience MCP dans la configuration de devkit, et les droits des routes de tous les modules                                               |
| modules de page de l'application du dépôt (`test-frontend-*`, `mediasoup`) | `servesTraffic`                                                                    | pages seules ; l'exemple d'un module tiers qui se déclare                                                                                      |

Écartés de la liste, après essai : `@nodefony/http` et `@nodefony/framework`. Déclarer `http` n'a
fait perdre aucun service aux modules chargés — mais il ferait perdre aux workers les siens
(`sessions`, `certificates`), et `framework` porte `router`, `template`, `adminBroker` et
`idempotencyStore` : des services qu'un worker d'application lit légitimement. Les écarter
changerait un comportement que des applications publiées ont pu bâtir. Leur code serait d'ailleurs
importé quand même : `http` par `@nodefony/security` (`firewall.ts`, `webhooks.ts`), `framework` par les
contrôleurs de l'application (voir ci-dessous).

Écarter un module retire son enregistrement, pas forcément son code : un module chargé qui
l'importe — l'application qui importe les décorateurs de `@nodefony/framework` — en paie l'import
quand même. Le gain se lit donc au banc, paquet par paquet, jamais à la seule liste déclarée.

## Alternatives écartées

- **La condition dans le manifeste de l'application** (`when(config, run)`) : chaque application
  devrait savoir quels modules du framework sont inutiles à un worker, et l'écrire. Le cas courant
  coûterait des lignes à tout le monde.
- **Une déclaration sur la classe du module** (`static servesTraffic`) : lue après l'import, donc
  après la dépense qu'elle doit éviter (D1).
- **Écarter seulement les runs `longrunning`**, ou décider sur `runWillServeTraffic` : le profil
  d'une commande de module — un worker en est une — n'est lu qu'après le chargement ; ni sa durée
  de vie ni son trafic ne peuvent décider de ce qui se charge (D2).
- **Charger en deux temps** (les modules sans déclaration, puis les autres si la commande résolue
  les demande) : il n'y aurait rien à déclarer, mais l'ordre du manifeste — qui est l'ordre des
  crochets de démarrage — changerait selon la commande lancée.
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

- **#1012** implémente D1 à D7 : la règle dans `moduleGating.ts`, la lecture du champ
  `nodefony`, la garde de D2, `kernel.isModuleGated`, la déclaration des modules retenus, le test
  des commandes déclarées (`src/nodefony/src/tests/lightRunDeclarations.test.ts`), la mesure Linux
  avant/après dans le commit.
- `nodefony doctor --env production` n'applique pas le run allégé : il prédit un serveur, qui charge
  tout.
- Une application générée avant ce changement garde son recenseur de page front tel quel : dans un
  worker, il écrit une ligne `ERROR` (« service not registered ») au lieu de se taire. La ligne à
  ajouter est dans la documentation du noyau (`src/nodefony/docs/kernel.md`, piège « ERROR …
  service not registered dans un worker ») : le journal des modifications ne reprend que les sujets
  des commits.
- Un module tiers qui veut le même gain ajoute deux clés à son `package.json` ; la documentation
  de création de module le dit.

### Ce que la mesure a donné

Linux, Node 24.21, application `complete`, worker `app:probe` (`CONSOLE_DATA_RUN_PROFILE`), banc
`footprint-bench.mjs`, 11 runs par série, quatre paires avant/après alternées dans le même
conteneur, tarballs du code d'avant contre tarballs du code d'après :

| Grandeur        | Développement                                                 | Production     |
| --------------- | ------------------------------------------------------------- | -------------- |
| modules chargés | 1 284 → 1 205                                                 | 1 253 → 1 205  |
| tas après GC    | 46,6 → 44,5 Mo                                                | 45,4 → 44,1 Mo |
| RSS             | dans le bruit (deux régimes, ~280 et ~291 Mo, des deux côtés) | dans le bruit  |
| démarrage       | −5 % (2,84 → 2,68 s ; 2,35 → 2,23 s)                          | non tranché    |

`byPackage` : `@nodefony/frontend` (31 modules), `@nodefony/studio` (17), `@nodefony/devkit` (17)
et `@nodefony/documentation` (14) ne sont plus chargés. Le gain est faible : le coût d'import
relevé par #1012 (`studio` +21 Mo, `documentation` +14 Mo) mesurait chaque paquet SEUL, avec ses
dépendances ; dans un worker, ces dépendances sont déjà chargées par les modules gardés.

**Écart accepté au critère « ne charge ni les serveurs HTTP »** : aucun port ne s'ouvre (le
profil console l'assurait déjà, `src/nodefony/src/kernel/Kernel.ts#Kernel.initServers`), mais le code
de `@nodefony/http` (95 modules) reste chargé — ses services servent les workers (D7), et
`@nodefony/security` l'importe de toute façon. Le tenir à la lettre exigerait de séparer de
`@nodefony/http` ce que `security` y prend ; au gain mesuré, l'auteur a jugé que cela ne paie pas.

## Références

- [ADR-0013](0013-terminal-de-developpement.md) — commandes et superviseur
- [ADR-0019](0019-studio-sur-un-deploiement-dedie.md) — Studio sur un déploiement dédié
- Tickets : #1012 (implémentation), #1011 (dialecte SQL chargé seul, mesure de référence)

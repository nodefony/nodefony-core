---
title: Compatibilité et dépréciation — ce que vous risquez en montant de version
lang: fr
module: global
topic: release
audience: [developer, devops]
tags:
  [
    semver,
    compatibilité,
    dépréciation,
    versions,
    support,
    lockstep,
    navigateurs,
    ES2022,
  ]
version: "doc"
status: stable
updated: 2026-12-30
source: "docs/guides/compatibilite.md"
navTitle: Compatibilité
related: docs/guides/publier-une-release.md, docs/release/nodefony-10.md, scripts/release/release-core.mjs
---

# Compatibilité et dépréciation

📍 [Documentation](../index.md) › [Guides](README.md) › **Compatibilité**

Avant d'adopter une dépendance, on se pose trois questions : **qu'est-ce qui peut casser**, **quand
on me préviendra**, et **combien de temps l'ancienne version vivra**. Cette page y répond pour
Nodefony, sans détour et sans promesse que le projet ne pourrait pas tenir.

Deux principes la gouvernent :

- **Ce qui n'est pas déclaré public n'est pas public.** La surface couverte par le versionnage est
  celle que les paquets exposent explicitement — rien de plus.
- **Une politique qu'on enfreint fait plus de dégâts que pas de politique.** Les engagements
  ci-dessous sont volontairement étroits ; ils sont tenus.

## Ce qui est couvert, et ce qui ne l'est pas

Nodefony suit [semver 2.0.0](https://semver.org/lang/fr/). La garantie porte **uniquement** sur ce
qu'un paquet déclare dans le champ `exports` de son `package.json`.

| Vous importez…                                             | Couvert ?                                     |
| ---------------------------------------------------------- | --------------------------------------------- |
| `import { Nodefony } from "nodefony"`                      | ✅ oui — chemin déclaré dans `exports`        |
| `import { … } from "@nodefony/http"`                       | ✅ oui                                        |
| Un sous-chemin déclaré, p. ex. `nodefony/bundler`          | ✅ oui                                        |
| `…/dist/quelque-chose.js`, un fichier atteint « en biais » | ❌ non — peut changer ou disparaître en patch |
| Une propriété non documentée d'un objet public             | ❌ non                                        |

Pour savoir ce qu'un paquet expose, la source fait foi et se lit en une commande :

```bash
npm view @nodefony/http exports        # ce que le paquet PUBLIÉ déclare
```

**Le comportement compte autant que la signature.** Un changement qui ne modifie aucun type mais
casse un usage raisonnable — un code d'erreur qui change, un défaut de configuration inversé, un
en-tête qui disparaît — est traité comme une rupture, pas comme un correctif.

**Un objet que Nodefony vous remet peut gagner un membre en version mineure.** Le noyau (`IKernel`,
`INodefonyKernel`) ou le contexte d'une requête sont fabriqués par le framework : vous les lisez, et
un membre de plus ne change rien à votre code. Seul un code qui en fabrique un lui-même, comme une
doublure de test, devra l'ajouter ; la compilation le lui dit, et le changelog nomme le membre. Un
contrat que vous **implémentez**, comme un store, ne gagne en mineure que des membres facultatifs.

## Surfaces expérimentales

Un paquet peut être déclaré **expérimental**. Il est livré, publié et installable comme les
autres, et il fonctionne de la même façon : rien n'est retiré, rien n'est désactivé, aucun
avertissement ne s'affiche à l'exécution. Seule la promesse change : **son API peut changer dans
une version mineure** de la série. Chaque changement est annoncé au changelog — rien ne bouge
sans un mot.

<!-- Liste tenue par la clé `nodefony.stability` du package.json de chaque paquet : un test
     (src/nodefony/src/tests/stability.test.ts) refuse tout écart entre les deux. -->

| Paquet               | Pourquoi il est expérimental                                         |
| -------------------- | -------------------------------------------------------------------- |
| `@nodefony/ai`       | il suit la spécification MCP, qui change de forme à chaque révision  |
| `@nodefony/media`    | nouveau en 10.1 : sa surface n'a encore servi qu'à une application   |
| `@nodefony/mongoose` | c'est le second ORM du framework, derrière Drizzle, l'ORM par défaut |

Vous le reconnaissez à trois endroits :

- **dans votre éditeur** : le point d'entrée du paquet porte l'étiquette `@experimental`, livrée
  dans ses fichiers de types (`.d.ts`) ;
- **sur sa page de documentation** : le badge `experimental` ;
- **dans le paquet lui-même** :

  ```bash
  npm view @nodefony/ai nodefony.stability    # experimental
  ```

Deux règles encadrent le statut :

- **Un paquet sort de l'expérimental en version mineure** : il devient stable, et la garantie
  ordinaire s'applique dès cette version.
- **Un paquet stable ne redevient jamais expérimental au cours d'une série** : ce serait retirer
  une garantie déjà donnée. Une partie NOUVELLE peut en revanche naître expérimentale, dans
  n'importe quelle version mineure.

### Symboles expérimentaux d'un paquet stable

Un paquet stable peut porter une partie expérimentale : un symbole, ou un seul membre d'un type
stable. La règle est celle d'un paquet expérimental — l'étiquette `@experimental` dans votre
éditeur, un changement possible en version mineure, toujours annoncé au changelog —, mais elle ne
vaut que pour ce qui est nommé ici. Tout le reste du paquet garde la garantie ordinaire.

<!-- Liste tenue par l'étiquette @experimental des fichiers de types publiés : un contrôle
     (scripts/gates/check-symbol-stability.mjs, après le build) refuse tout écart entre les deux. -->

| Symbole                         | Paquet                | Pourquoi il est expérimental                                       |
| ------------------------------- | --------------------- | ------------------------------------------------------------------ |
| `GrpcController`                | `@nodefony/framework` | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `GrpcService`                   | `@nodefony/framework` | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `GrpcServiceClass`              | `@nodefony/framework` | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `Route.grpc`                    | `@nodefony/framework` | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `AuditLogEntry.rpc`             | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `DefaultErrorRenderer.describe` | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `GrpcCall`                      | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `GrpcEndpoint`                  | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `HttpContext.rpc`               | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IAbortableHandlerContext`      | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IErrorDescription`             | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IGrpcEndpointOptions`          | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IGrpcProtocols`                | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IGrpcSettings`                 | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IHttpContext.rpc`              | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IRequestTrace.rpc`             | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IResolvedRoute.grpc`           | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IRpcCall`                      | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IRpcCorsLists`                 | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `IRpcOutcome`                   | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `RpcSystem`                     | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `hasAbort`                      | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `markGrpcRoute`                 | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `rpcCorsLists`                  | `@nodefony/http`      | service gRPC, nouveau en 10.0 : sa forme peut encore changer       |
| `buildReportDevtools`           | `nodefony`            | suit une option expérimentale de rolldown, l'outil de construction |

## Les paquets partagent une seule version

Tous les paquets publiés partagent **la même version**, publiée d'un seul lot. Il n'existe pas de
`@nodefony/http@10.1` compatible avec `@nodefony/framework@10.0` : les combinaisons croisées ne sont
ni testées ni supportées.

Ce que ça change pour vous, concrètement : **montez les paquets Nodefony ensemble**. Si votre
gestionnaire de dépendances vous propose de n'en mettre qu'un à jour, ne le faites pas.

```bash
npm update nodefony @nodefony/http @nodefony/framework   # ensemble, jamais l'un sans l'autre
```

## Ce qu'une version veut dire

| Numéro   | Ce qui a changé                                                                                             | Ce que vous risquez                                                                                           |
| -------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `10.0.1` | Un correctif                                                                                                | Rien. Aucune API ne change, aucun comportement documenté ne bouge                                             |
| `10.1.0` | Un ajout, ou une dépréciation annoncée                                                                      | Rien ne casse, sauf [exception écrite](#exceptions). Du code peut devenir « déprécié » — il fonctionne encore |
| `11.0.0` | Une rupture : retrait d'API, changement de comportement, nouveau plancher Node ou nouvelle cible navigateur | Relecture nécessaire. Le changelog liste chaque rupture en tête de section                                    |

**Relever le plancher Node est une version majeure.** Passer de Node 24 à Node 26 casse
l'installation de qui n'a pas migré : c'est une rupture, même si pas une ligne de code n'a changé.
Le plancher courant se lit dans le paquet lui-même :

```bash
npm view nodefony engines.node
```

## Navigateurs : la cible du client

Le code que Nodefony livre au navigateur (`nodefony/client`, le temps réel, le journal, la barre de
debug) est écrit et compilé pour **ES2022**, sans transpilation ni polyfill. Il demande donc un
navigateur qui implémente ES2022 en entier : **Chrome et Edge 94+, Firefox 93+, Safari 16.4+**.

**Relever cette cible est une version majeure**, comme relever le plancher Node : un navigateur qui
affichait votre application cesserait de le faire. L'abaisser, en revanche, ne casse rien.

La cible est **tenue par le compilateur**, pas par une relecture : le code client se vérifie avec
la seule bibliothèque standard ES2022 (`tsconfigClient.json`, `lib`). Une API plus récente
— `Array.prototype.findLast`, `Promise.withResolvers`… — y est refusée à la compilation. Monter de
cible est donc une décision explicite, prise au changelog, jamais l'effet d'une ligne de code.

**Viser un appareil plus ancien** — téléviseur connecté, borne, Chromium figé d'un équipement — se
règle dans votre application, pas dans le framework. Le build de production passe alors par
[`@vitejs/plugin-legacy`](https://github.com/vitejs/vite/tree/main/packages/plugin-legacy), qui
réécrit la syntaxe et embarque les polyfills nécessaires (dont `Object.hasOwn`). Le serveur de
développement de Vite exige, lui, un navigateur récent : le rechargement à chaud ne se teste pas
sur ces appareils.

**Une page ouverte en `http://` par une adresse du réseau local** (un téléphone, une tablette sur
le réseau du poste) n'est pas un contexte sécurisé. Nodefony y fonctionne — ses identifiants client
se replient sur `crypto.getRandomValues` — mais les API que le navigateur réserve au contexte
sécurisé (caméra et micro, presse-papiers, `crypto.randomUUID`) y restent absentes. Servez la page
en HTTPS pour les obtenir.

## Le cycle de dépréciation

Rien de public ne disparaît sans avoir été annoncé **déprécié dans une version mineure au moins une
fois**.

1. **Dépréciation** — la fonction, l'option ou le comportement est marqué `@deprecated` dans le code
   publié, avec ce qu'il faut utiliser à la place. Votre éditeur le **barre** à l'écran : le
   marqueur voyage dans les fichiers de types (`.d.ts`) livrés avec le paquet, il n'est pas
   seulement un commentaire du dépôt. L'entrée figure au changelog sous `Changed`.
2. **Vie normale** — la chose dépréciée **continue de fonctionner à l'identique** pendant toute la
   série majeure. Une dépréciation n'est jamais un retrait déguisé.
3. **Retrait** — à la **majeure suivante**, et jamais avant. Le changelog l'annonce sous `Removed`,
   en tête de section.

Jamais de retrait en version mineure ni en correctif, hors des [exceptions](#exceptions) écrites
ci-dessous. Si vous voyez une autre API publique disparaître sans être passée par l'étape 1, c'est un
défaut : [ouvrez une issue](https://github.com/nodefony/nodefony-core/issues).

> **Ce que Nodefony ne fait pas (encore)** : émettre un avertissement à l'exécution quand du code
> déprécié est appelé. Aujourd'hui la dépréciation se voit à l'écriture — dans l'éditeur et au
> changelog — pas au démarrage. Le dire plutôt que le laisser supposer : une politique n'est utile
> que si elle décrit l'outillage réel.

## Exceptions

La règle a été enfreinte **deux fois, toutes deux en 10.1.0**. Une API dépréciée doit continuer de
fonctionner à l'identique : garder ces deux-là jusqu'à la 11.0.0 aurait obligé chaque application à
installer jusque-là des dépendances que le framework n'utilise pas. Le retrait a été jugé moins
coûteux, quelques semaines après la 10.0.0.

| Retiré en 10.1.0                                                                                                                                        | Pourquoi sans dépréciation                                                         | Ce que vous faites                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `nodefony` : `Cli.asciify()`, `Cli.getFonts()`, `Cli.showAsciify()`, les options `asciify` et `font`, l'événement `onAsciify`, `ICliKernel.showAsciify` | `figlet` pesait 21 Mo dans chaque application, pour dessiner le nom d'une commande | Installez `figlet` dans votre application et appelez-le vous-même                                 |
| `@nodefony/redis` : l'export `redis`, et les commandes Redis Stack sur le client fourni                                                                 | quatre modules Redis Stack étaient installés, sans qu'aucun ne serve au framework  | Importez les types de `@redis/client` ; pour Redis Stack, installez `redis` et créez votre client |

Une exception n'est pas une porte ouverte. Elle s'écrit ici, avec sa raison et sa migration, **avant**
la publication de la version qui la porte. Un retrait absent de ce tableau est un défaut.

## Combien de temps une version est maintenue

**Seule la dernière version majeure reçoit des correctifs.**

Dès que `11.0.0` sort, la série `10.x` cesse de recevoir des correctifs — y compris de sécurité.
Elle reste téléchargeable indéfiniment sur npm, mais elle n'est plus suivie.

Dans la majeure courante, c'est la **dernière mineure** qui reçoit les correctifs : dès que
`10.1.0` sort, un correctif sort en `10.1.1`, plus en `10.0.z`. Monter de mineure ne casse rien, hors
des [exceptions](#exceptions) écrites ; c'est donc le geste à faire pour recevoir un correctif.

C'est une politique étroite, et c'est délibéré. Nodefony est développé par une seule personne, sans
financement : promettre douze mois de rétroportages produirait un engagement qui serait rompu au
premier trimestre chargé. Mieux vaut une règle courte et vraie qu'une garantie confortable et
fausse — vous pouvez planifier sur celle-ci.

Ce que ça implique pour vous :

- **Prévoyez la montée de majeure** comme une tâche récurrente, pas comme un imprévu.
- Les majeures ne sortent pas au hasard : une rupture est toujours motivée et documentée.
- Si vous devez rester sur une version ancienne, la licence [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0) vous
  autorise pleinement à la maintenir vous-même — le code est là, et les correctifs sont publics.

## Signaler une rupture non annoncée

Une rupture qui n'est pas passée par le cycle ci-dessus est un défaut de notre côté, pas une
fatalité de votre côté. [Ouvrez une issue](https://github.com/nodefony/nodefony-core/issues) avec la
version d'où vous venez, celle où vous allez, et le code qui fonctionnait avant. C'est le retour le
plus utile que puisse recevoir ce projet.

## 📖 Lexique

| Terme                         | Ce que c'est                                                                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Surface publique**          | Ce que le champ `exports` d'un paquet déclare. La garantie porte là-dessus, et sur rien d'autre : un chemin atteint en biais n'est pas public. |
| **Rupture**                   | Un changement qui casse du code qui marchait. Elle n'est pas que de signature : un code d'erreur qui change ou un défaut inversé en est une.   |
| **Dépréciation**              | L'annonce qu'une chose disparaîtra. Elle continue de fonctionner à l'identique pendant toute la série majeure.                                 |
| **Verrouillage** (_lockstep_) | Tous les paquets sortent ensemble, sur la même version. Vous n'avez donc jamais à croiser deux versions entre elles.                           |
| **Plancher Node**             | La version minimale de Node exigée (`engines`). La relever casse l'installation de qui n'a pas migré : c'est une majeure.                      |
| **Cible navigateur**          | La version du langage que le code client exige (ES2022). La relever laisse des navigateurs de côté : c'est une majeure.                        |

## ⚠️ Pièges

- **La garantie porte sur `exports`, pas sur ce qui est atteignable.** Un chemin interne accessible
  parce que rien ne l'interdit techniquement n'est pas public : il peut disparaître dans une
  version corrective, et ce ne sera pas une rupture.
- **Une signature inchangée ne veut pas dire un comportement inchangé.** Un code d'erreur, un
  en-tête retiré, un défaut inversé cassent votre code sans que le typage bouge d'une ligne.
- **Seule la dernière majeure reçoit des correctifs, sécurité comprise.** Il n'y a pas de
  rétroportage : ce projet n'a pas les moyens d'une politique qu'il ne tiendrait pas.
- **Une dépréciation se lit dans votre éditeur, pas dans le changelog.** Elle est portée par le
  TSDoc, qui traverse le build jusqu'aux types publiés — d'où le nom barré dans l'autocomplétion.
- **Un vieux navigateur n'est pas un défaut de Nodefony.** En deçà d'ES2022, l'application s'adapte
  par `@vitejs/plugin-legacy` au build ; le framework ne transpile pas son code client pour vous.
- **Rien ne vous oblige à monter tous les paquets en même temps**, mais rien ne garantit qu'un
  mélange fonctionne : les versions sont conçues, testées et publiées ensemble.

## 🧪 Tests & couverture

Ce qui protège la surface publique est vérifié à chaque exécution — les chiffres exacts vivent dans
la carte de l'aperçu, jamais figés ici.

<!-- prettier-ignore -->
| Type | Où | Ce qui est prouvé |
| --- | --- | --- |
| Unitaires (surface) | `nodefony` `packageDeps.test.ts#analyse`, `clientSubpathSurface.types.test.ts#_typeOnly` · `@nodefony/studio` `packageSurface.test.ts` | ce que chaque paquet déclare correspond à ce que son code importe et publie — la règle elle-même vit dans `checkPackageDeps()` (`packageDeps.ts#checkPackageDeps`) |
| Unitaires (client) | `nodefony` `clientSurfaceExercised.test.ts` | les sous-chemins navigateur sont réellement exercés, pas seulement déclarés |
| Typage (cible navigateur) | `nodefony` `tsconfigClient.json` (`lib` ES2022), via `npm run typecheck` | aucune API postérieure à ES2022 n'entre dans le code client |
| Unitaires (client) | `nodefony` `randomUuid.test.ts` | les identifiants client tiennent hors contexte sécurisé |
| Unitaires (chaîne) | `scripts/release/release-core.test.mjs`, `scripts/gates/check-externals.test.mjs` | l'ordre de publication, les métadonnées exigées, les dépendances externalisées |

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Guides](README.md) · [Toute la documentation](../index.md)
- 📦 **La chaîne côté mainteneur**, et ce que chaque garde refuse :
  [publier une release](./publier-une-release.md)
- ⚙️ **Ce qui se configure sans toucher au code** : [`configuration.md`](./configuration.md)
- 🐳 **Monter de version en conteneur** : [`docker-cloud-native.md`](./docker-cloud-native.md)
- 📖 [Lexique général](../lexique.md) du framework.

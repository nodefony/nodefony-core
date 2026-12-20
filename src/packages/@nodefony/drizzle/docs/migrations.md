---
title: "Migrations de schéma — de la base de dev au déploiement sans interruption"
navTitle: Migrations de schéma
lang: fr
module: "@nodefony/drizzle"
topic: drizzle
section: "Persistance"
audience: [developer, devops]
tags:
  [
    migrations,
    schema,
    ddl,
    deploiement,
    kubernetes,
    production,
    sqlite,
    postgresql,
    mysql,
  ]
version: "doc"
status: stable
updated: 2026-08-30
source: "src/packages/@nodefony/drizzle/nodefony/src/migrator/"
---

📍 [Documentation](../../../../../docs/index.md) › [Drizzle — ORM SQL](index.md) › **Migrations de schéma**

> Une base de données ne se met pas à jour toute seule, et elle ne se remplace pas non plus. Une
> **migration** est un fichier de SQL versionné qui la fait passer d'une version du schéma à la
> suivante, en gardant la trace de son passage. Cette page dit comment Nodefony les produit, les
> applique et les surveille — et surtout comment déployer sans interrompre le service, ce qui est la
> seule question difficile du sujet.
>
> Deux lecteurs, deux moitiés. **En développement**, presque rien à faire : le schéma se répare tout
> seul, et la seule commande à retenir est `orm:reset`. **En exploitation**, tout se joue avant le
> déploiement : un travail d'orchestrateur applique les migrations pendant que l'ancienne version
> sert encore, avec un compte qui n'est pas celui du trafic.

## 📖 Lexique

| Terme                       | Ce que ça veut dire                                                                                                                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **migration**               | un fichier de SQL versionné qui fait passer la base d'une version du schéma à la suivante, et qui garde trace de son passage                                   |
| **schéma**                  | la forme de la base : ses tables, ses colonnes, leurs types et leurs contraintes — pas les données qu'elle contient                                            |
| **DDL**                     | _Data Definition Language_ — la part du SQL qui crée et modifie le schéma (`CREATE TABLE`, `ALTER TABLE`), par opposition à celle qui lit et écrit les données |
| **source de migrations**    | un dossier de migrations livré par quelqu'un : le framework en a une, l'application une autre, un module tiers peut en apporter une                            |
| **historique**              | la table `nodefony_migrations` où l'applicateur écrit ce qu'il a posé, quand, et avec quelle empreinte                                                         |
| **empreinte**               | la somme de contrôle du contenu d'un fichier de migration — c'est elle qui détecte qu'un fichier déjà appliqué a été modifié après coup                        |
| **adoption (_baseline_)**   | déclarer qu'une base existante correspond déjà à certaines migrations, sans les exécuter                                                                       |
| **dérive**                  | un fichier de migration modifié APRÈS avoir été appliqué : l'historique et le disque ne disent plus la même chose                                              |
| **divergence**              | la base ne correspond plus au code, alors que l'historique est complet et que rien n'est en attente                                                            |
| **expansion / contraction** | la façon de changer un schéma en deux déploiements, pour qu'à aucun moment le code en service et la base ne soient incompatibles                               |

## Qu'est-ce qu'une migration, et pourquoi le développement n'en a pas besoin

En développement, Nodefony **dérive** le schéma du code : les entités que vous déclarez deviennent
des `CREATE TABLE IF NOT EXISTS` au démarrage. C'est immédiat et sans cérémonie — mais `IF NOT
EXISTS` ne fait évoluer aucune table qui existe déjà. Ajoutez un champ à une entité, et la table
gardera la forme qu'elle avait.

En production, cette dérivation serait pire qu'inutile : elle poserait des tables dont l'historique
ne garderait aucune trace, et personne ne saurait plus d'où elles viennent — exactement la
divergence que les migrations existent pour empêcher.

D'où **trois modes**, un par connecteur, réglés par la clé `ddl` :

| Mode      | Qui fabrique le schéma                                       | Où c'est le défaut                 |
| --------- | ------------------------------------------------------------ | ---------------------------------- |
| `auto`    | dérivé du code au démarrage, et **rattrapé** (voir plus bas) | développement, test                |
| `migrate` | les migrations, appliquées au démarrage sous verrou          | nulle part — jamais un défaut      |
| `none`    | personne ici : un travail extérieur s'en charge              | tout le reste, production comprise |

> [!NOTE]
> **Une application créée par `nodefony create app` avec un ORM SQL est en `migrate` dès son
> installation**, développement compris : le générateur écrit ET applique sa migration initiale, et
> une application qui versionne au moins une migration quitte `auto` (voir plus bas). Votre geste
> quotidien est donc : modifier l'entité, puis `nodefony orm:generate --name … --apply`. `auto` ne
> concerne qu'une application qui n'a encore aucune migration.

> [!IMPORTANT]
> `migrate` n'est le défaut d'aucun environnement, et c'est délibéré. Faire migrer le schéma par le
> processus qui sert le trafic, c'est accepter que N exemplaires démarrant ensemble se disputent la
> base. Le verrou les sérialise, mais le patron sain reste le travail d'orchestrateur décrit plus
> bas. `migrate` existe pour les déploiements sans orchestrateur — un serveur unique, une machine
> virtuelle.

## 🚀 Démarrage rapide

Six verbes, et un seul à retenir pour le quotidien du développement.

```bash
# Ce que la base a reçu, ce qui reste, et ce qu'il faut taper. N'écrit rien.
nodefony orm:migrate:status

# Applique ce qui est en attente (framework d'abord, application ensuite).
nodefony orm:migrate

# Écrire la migration qui aligne la base sur VOS entités.
nodefony orm:generate --name ajout_du_titre

# Voir le SQL sans l'appliquer — la même validation que la vraie.
nodefony orm:migrate --dry-run

# Adopter une base existante : marquer des migrations comme appliquées, sans les exécuter.
nodefony orm:migrate:baseline

# Reprendre une base qui existait AVANT toute migration : la référence est LUE sur la base.
nodefony orm:migrate:baseline --from-database

# Effacer les marqueurs d'échec, APRÈS avoir regardé ce qui s'est passé.
nodefony orm:migrate:repair

# Développement seulement : supprime et recrée la base du connecteur.
nodefony orm:reset

# … et si la base porte des comptes, des passkeys ou des seconds facteurs :
nodefony orm:reset --yes --drop-accounts
```

Toutes acceptent `--connector <nom>` (défaut : `default`) et `--json`. Le flux `--json` est **pur** :
`nodefony orm:migrate:status --json | jq` ne casse sur aucune ligne de journal.

Les migrations du **framework** sont livrées dans le paquet : vous n'avez pas à les produire. Celles
de votre **application**, vous les écrivez avec `orm:generate` — voir la section suivante.

Ces deux familles de migrations appartiennent au **seul connecteur `default`**, celui qui porte les
briques du framework : le dossier `migrations/<dialecte>` décrit sa base, et aucune autre.

Un **connecteur secondaire** (une base d'analyse, la base d'un module, un second PostgreSQL) a ses
**propres** migrations, dans son sous-dossier :

```text
migrations/
├── sqlite/                 ← connecteur « default » (framework + application)
└── analytics/
    └── postgres/           ← connecteur « analytics », et lui seul
```

```bash
nodefony orm:generate --connector analytics --name init   # écrit sous migrations/analytics/<dialecte>
nodefony orm:migrate  --connector analytics                # l'applique à la base d'« analytics »
```

Chaque base ne reçoit que son dossier : `default` ne voit pas les migrations d'`analytics`, et
inversement. `orm:generate --connector analytics` ne décrit que les tables des entités déclarées sur
ce connecteur (`@entity({ connector: "analytics" })`) ; une table qu'aucune entité ne réclame reste
à `default`. Tant qu'un secondaire n'a rien versionné, rien ne change : en développement son schéma
est dérivé du code. Dès son premier fichier, il bascule en `migrate` comme `default`.

Un connecteur secondaire ne peut pas s'appeler `sqlite`, `postgres`, `mysql` ni `meta` : son dossier
serait celui d'un dialecte de `default`. Les commandes qui écriraient une migration le refusent
(`NF_MIGRATE_SECONDARY_CONNECTOR`) — renommez le connecteur, son nom ne sert qu'à le désigner.

Côté configuration, il n'y a rien à écrire pour le cas courant : le mode se résout par
environnement. Ne le déclarer que pour s'en écarter — un serveur unique qui migre au démarrage :

```typescript
// nodefony/config/drizzle.ts — le fragment que `nodefony.config.ts` passe à
// `use("@nodefony/drizzle", drizzleConfig())`
import type { IDrizzleConfigInput } from "@nodefony/drizzle";

export const drizzleConfig = () =>
  ({
    connectors: {
      // Le démarrage applique les migrations, sous verrou. À réserver aux
      // déploiements SANS orchestrateur — un serveur unique, une machine
      // virtuelle : ailleurs, c'est un travail dédié qui migre, et les
      // exemplaires restent en "none".
      default: { ddl: "migrate" },
    },
    migrations: {
      // Retenir la mise en service tant que le schéma est en retard (défaut),
      // et faire de la divergence une barrière plutôt qu'une observation.
      check: "fail",
      divergence: "fail",
    },
  }) satisfies IDrizzleConfigInput;
```

## Écrire les migrations de votre application — `orm:generate`

Vous modifiez une entité, vous tapez un verbe, vous relisez le fichier produit :

```bash
nodefony orm:generate --name ajout_du_titre
```

Il n'y a **rien à installer ni à configurer**. La commande trouve vos entités là où le générateur
les écrit — `nodefony/entity/*.ts`, dans l'application et dans chacun de ses modules —, produit la
migration dans `migrations/<dialecte>/`, et vous dit ce qu'elle a écrit. L'outil qui calcule la
différence est piloté à l'intérieur ; vous n'avez ni sa configuration à tenir, ni son dossier de
sortie à connaître, ni son journal à comprendre.

La migration est écrite pour le moteur de votre connecteur, sous `migrations/<dialecte>/` : une
entité générée est **portable** et sert les quatre moteurs, mais un fichier SQL ne vaut que pour
le sien. Changer de base, c'est écrire la migration initiale du nouveau dialecte.

### En développement : écrire et appliquer d'un seul geste — `--apply`

```bash
nodefony orm:generate --name ajout_du_titre --apply
```

Vous éditez votre entité, vous tapez **une** commande, la colonne est en base. C'est le geste
quotidien du développement, et il ne vous demande pas de retenir un second verbe.

`--apply` n'invente rien : il **enchaîne `orm:migrate`**. Toutes ses gardes valent donc à
l'identique — une migration qui supprime des données reste refusée sans `--allow-destructive`, le
verrou est pris, l'historique est écrit. En sortie machine (`--json`), un seul document est produit,
celui de l'application : c'est lui qui porte le verdict.

> **Le drapeau n'existe qu'en développement**, et aucun autre drapeau ne le déverrouille. Écrire une
> migration et l'appliquer dans le même souffle suppose qu'on relit le SQL produit entre les deux —
> ce que personne ne fait sur un serveur. Ailleurs, la migration a été écrite, relue et versionnée
> ailleurs : c'est `orm:migrate` qui l'applique, et lui seul.

> **Et le mode de schéma bascule tout seul.** Dès que votre application versionne sa première
> migration, le démarrage cesse de dériver les tables depuis le code (`ddl: "auto"`) et applique vos
> migrations (`ddl: "migrate"`) — même en développement. Deux fabricants du même schéma ne
> s'accordent pas : le DDL dérivé pose une unicité **collée à la colonne** (`content text NOT NULL
UNIQUE`), le générateur de migrations raisonne sur un **index nommé** (`messages_content_unique`),
> et la première migration qui tente de retirer la seconde échoue sur un objet qui n'a jamais existé.
> Un `ddl` écrit dans votre configuration gagne toujours ; et sous `NODE_ENV=test`, rien ne change
> (une suite lance un exemplaire par worker, et ses bases partent vides).

### Renommer une colonne ou une table — `--rename`

Un générateur de diff compare deux schémas ; il ne voit pas une intention. Quand `titre` disparaît
et que `title` apparaît, il ne peut pas savoir si c'est **la même colonne qui change de nom** — les
données suivent — ou **une colonne supprimée et une autre créée** — les données sont perdues. La
réponse se donne dans la commande :

```bash
# une colonne : la table sous le nom que porte son entité
nodefony orm:generate --name titre_en_anglais --rename article.titre=title

# une table, puis une colonne DANS la table renommée — désignée par son NOUVEAU nom
nodefony orm:generate --name lignes_de_facture \
  --rename invoice_line=invoice_det \
  --rename invoice_det.fk_parent_line=fk_parent
```

La migration porte alors un `RENAME`, en tête, et les données suivent. Un renommage **accompagné
d'un changement de type** (`varchar(8)` devenu `colour varchar(16)`) s'écrit en entier : le
renommage, puis l'élargissement. La sortie `--json` le confirme (`renamed`), et le fichier se relit
comme les autres.

Sans `--rename`, la commande s'arrête (`NF_GENERATE_NEEDS_ANSWER`) et **n'écrit rien**. Il n'y a
pas de question à laquelle répondre au clavier : la réponse est une déclaration, la même dans un
terminal, dans l'intégration continue ou dans la consigne d'un agent — et sur les trois systèmes.

Ce qui est refusé (`NF_GENERATE_RENAME`, rien n'est écrit) :

- une déclaration mal formée, ou qui renomme deux fois la même colonne ;
- un ancien nom que la **dernière migration** ne décrit pas — on ne renomme que ce que les bases ont
  reçu ; la toute première migration crée les tables sous leur nom ;
- un nouveau nom qu'aucune entité ne déclare : la migration renommerait la colonne, puis la
  supprimerait faute de la trouver.

> [!IMPORTANT]
> **Supprimer une colonne ET en ajouter une autre sans rapport, dans la même table**, pose la même
> question. Ne déclarez pas un faux renommage pour la faire taire : générez en **deux fois** —
> d'abord l'entité sans la colonne retirée (le garde destructif nomme la perte), puis avec l'ajout.

**Allonger une colonne n'est pas une perte.** `varchar(16)` → `varchar(32)`, `varchar(255)` →
`text`, `integer` → `bigint` : le générateur le constate sur l'état de départ et n'exige rien. Raccourcir, changer de
genre, ou rendre une colonne obligatoire reste refusé sans `--allow-destructive`.

### Ce que la commande refuse, et pourquoi c'est une bonne nouvelle

**Une migration est immuable dès qu'une base l'a reçue.** Une migration à laquelle il manque une
table ne se corrige donc pas : elle se remplace par une suivante, sur toutes les bases qui ont déjà
appliqué la première. C'est pour cela que quatre situations arrêtent la commande avant qu'elle
n'écrive quoi que ce soit — chacune nomme ce qui cloche :

| Ce qui est refusé                                                 | Ce que ça veut dire                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| une entité enregistrée qu'aucun fichier ne fournit                | son fichier a été déplacé, renommé, ou ne s'importe pas seul — la migration serait écrite **sans sa table**                                                                                                                                                            |
| un fichier de l'application qui exporte une table du framework    | la migration porterait un second `CREATE TABLE` pour cette table : elle passerait sur une base vierge, et échouerait sur toute base **déjà migrée**                                                                                                                    |
| un module `policy: "dev"` qui lie ses tables au connecteur généré | ce module n'est pas chargé en production, mais une migration s'applique partout : ses tables y seraient créées (`NF_GENERATE_DEV_MODULE_TABLE`). Donnez-lui un connecteur à lui, sans migration : son schéma est alors dérivé au démarrage, en développement seulement |
| une migration qui **supprime** des données                        | les fichiers **sont écrits** et conservés : ce sont eux qu'il faut lire. C'est leur mise en service qui est retenue, et elle a sa propre garde                                                                                                                         |

Les fichiers d'entités d'un module de développement n'entrent dans **aucune** migration, quel que
soit l'environnement où vous la générez : une génération rend la même migration en développement
et en production. Ils ne font refuser que dans le cas du tableau — quand ce module, chargé, attend
de ces migrations qu'elles bâtissent sa base.

Le dernier cas mérite deux précisions.

D'abord, quand une colonne disparaît et qu'une autre apparaît, aucun outil ne peut deviner s'il
s'agit d'un **renommage** — les données suivent — ou d'une suppression suivie d'un ajout — les
données sont perdues. C'est une intention, pas une différence de schéma : elle se **déclare**, voir
[Renommer une colonne ou une table](#renommer-une-colonne-ou-une-table----rename) ci-dessus.

Ensuite, **il n'y a rien à regénérer pour « assumer »** : au moment où ce refus paraît, les
fichiers sont déjà écrits et inscrits au journal. Relancer la génération ne produirait plus rien —
elle répondrait « le schéma n'a pas bougé ». Les deux issues réelles sont donc celles que le refus
propose : annuler les fichiers avec votre outil de gestion de versions, ou les appliquer. C'est
`orm:migrate` qui met en service, et c'est lui qui porte la garde `--allow-destructive` hors du
développement.

Un cinquième refus n'a rien à voir avec votre schéma : **l'outil qui écrit les migrations n'est pas
installé** (`NF_GENERATE_TOOL_MISSING`). C'est une dépendance de DÉVELOPPEMENT — votre application
la déclare, et un `npm install` la pose. Elle manque quand l'installation s'est faite sans les
dépendances de développement (`--omit=dev`, une image de production). Le refus le dit et donne le
geste ; il ne parle pas de votre base, qui n'y est pour rien — appliquer des migrations, lui, ne
réclame aucun outil tiers.

Un sixième tient à la forme d'un fichier d'entité : **un `await` de premier niveau**
(`NF_GENERATE_TOP_LEVEL_AWAIT`). Votre application est ESM et démarre très bien avec lui, mais
l'outil qui écrit les migrations relit les fichiers de schéma de son côté, en CommonJS, où cette
construction n'existe pas. Le refus nomme le fichier et la ligne. Un fichier d'entité **déclare**
une table : ce qui se décide à l'exécution — choisir une entité selon l'infrastructure, importer
un module à la demande — se place dans l'`index.ts` du module, dont `@entities([...])` accepte une
liste calculée.

### Une entité qui pointe vers une table du framework

Déclarer une référence vers une table du framework (`session`, `audit_event`…) est légitime : ce
qui est refusé, c'est de **ré-exporter** cette table depuis vos fichiers. Les tables du framework
sont exclues du plan de votre application — elles ont leurs propres migrations, appliquées avant les
vôtres. La contrainte, elle, est bien écrite dans votre migration : elle désigne une table que le
framework a déjà créée.

> [!IMPORTANT]
> **`User` n'en fait PAS partie.** L'identité est du domaine : la table `User` appartient à votre
> application, qui la décrit et en porte les migrations. Le framework ne la livre plus. C'est ce
> qui vous permet d'y ajouter vos propres champs — ce qu'aucune table du framework n'autorise.

### Ce qu'aucun schéma ne peut déduire — la migration libre

Une vue, un déclencheur, un index particulier, un remplissage de données ne se déduisent d'aucune
entité :

```bash
nodefony orm:generate --custom --name vue_des_ventes
```

Vous obtenez un fichier **vide**, déjà inscrit au journal, que vous écrivez à la main. Il est
appliqué comme les autres : une seule fois, dans l'ordre, et son empreinte est gravée.

### Reprendre une base qui existait AVANT toute migration

C'est l'état d'une application qui passe du développement à la production : la base porte ses
tables **et** ses données, et le dossier `migrations/` est vide — le mode de développement les a
créées au démarrage, sans jamais écrire de fichier.

Dans cet état, `orm:generate` **refuse** (`NF_GENERATE_DATABASE_NOT_ADOPTED`). Ce n'est pas une
précaution : la première migration décrirait la _création_ de tables qui existent, elle ne
s'appliquerait jamais, et l'adopter graverait dans l'historique un schéma que la base n'a pas —
l'état dont plus aucune commande ne sort.

Le refus nomme le geste, et **seulement celui qui produira quelque chose**. Si la base porte
_toutes_ les tables que le code déclare — le cas quand rien n'a changé depuis qu'elle a été
faite — il n'y a **qu'une** commande, et elle EST votre première migration :

```bash
nodefony orm:migrate:baseline --from-database
```

Regénérer derrière ne donnerait rien : le code n'a pas bougé, il n'y a aucun écart à écrire.
La suite redevient ordinaire — le jour où vous ajoutez un champ :

```bash
nodefony orm:generate --name ajout_du_slug   # produit un ALTER, plus un CREATE
nodefony orm:migrate
```

Si la base n'en porte qu'une _partie_ — des entités ont été ajoutées depuis —, le refus propose
les deux gestes : l'adoption d'abord, la génération ensuite, qui écrira l'écart restant.

La commande **lit** le schéma de la base, en écrit la migration de référence sous
`migrations/<dialecte>/0000_<nom>.sql`, et l'inscrit comme appliquée. **Aucune instruction n'est
exécutée sur la base** : elle décrit un état déjà atteint. Son corps est laissé _exécutable_, pour
qu'un environnement neuf puisse être monté depuis ces mêmes fichiers.

Deux faits qu'elle publie, et qu'il faut lire :

| Ce qu'elle dit                          | Ce que ça veut dire                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| des tables **lues sans être déclarées** | la base est partagée. L'outil de lecture ne sait pas restreindre son champ ; la génération suivante proposera de les **supprimer**. Relisez le fichier. |
| un corps **resté en commentaire**       | la référence ne recréerait rien sur une base neuve — l'outil a changé sa mise en forme.                                                                 |

Trois nettoyages ont lieu sans que vous ayez à y penser, et il vaut mieux savoir qu'ils existent :

- **Les tables d'un module de développement ne sont pas reprises.** Une base de développement porte
  les tables des modules `policy: "dev"` ; la référence les livrerait à la production, où ces
  modules ne sont pas chargés. Même règle qu'à la génération : un tel module qui lie ses tables à
  ce connecteur fait refuser (`NF_GENERATE_DEV_MODULE_TABLE`), sinon ses tables sont exclues de la
  lecture.
- **Les objets d'une table exclue ne sont pas repris.** L'exclusion porte sur les tables, jamais sur
  ce qui gravite autour : la séquence de la table d'historique entrait dans la référence, qui
  échouait alors sur un environnement neuf — la séquence y est déjà posée par les migrations du
  framework — et dont la génération suivante proposait la suppression, que la base refuse.
- **PostgreSQL : le schéma visé est celui de votre connexion, et il est retiré de la référence.**
  Si votre application vit ailleurs que dans `public` (le montage habituel d'une base mutualisée),
  la lecture se fait bien dans VOTRE schéma — sans quoi elle décrirait les tables de quelqu'un
  d'autre. Mais la référence, elle, est écrite sans le nommer : vos entités ne le nomment pas non
  plus, et une référence qualifiée ferait poser une question de renommage au premier champ ajouté.

> ⚠️ **Sur MariaDB, cette commande refuse — et elle dit pourquoi.** MariaDB n'a pas de type JSON
> natif : il l'écrit en `longtext` assorti d'un `CHECK (json_valid(…))`. L'outil qui relit les
> schémas ne sait pas lire ces contraintes, et il lit la base **entière** avant de filtrer : les
> tables du framework suffisent donc à le bloquer. Le repli tient en quatre gestes, que le message
> d'erreur rappelle — relever le schéma (`SHOW CREATE TABLE`), un `orm:generate --custom`, y coller
> le schéma, puis `orm:migrate:baseline`.
>
> **Cela ne concerne que cette commande de reprise.** Créer les tables, appliquer les migrations et
> faire tourner l'application sont inchangés sur MariaDB.

## En développement — le schéma se répare tout seul

C'est le scénario de tous les jours d'une équipe : le back ajoute un champ à une entité, le front
tire la branche, et sa base locale date d'avant.

Au démarrage, en mode `auto`, la connexion se fait en **trois temps** — et l'ordre est ce qui compte :

1. les tables manquantes sont créées (`CREATE TABLE IF NOT EXISTS`) ;
2. le schéma déclaré est **comparé** à celui de la base, table par table
   (`compareSchema()`, `schemaDiff.ts#compareSchema`) ;
3. les index sont posés.

Entre les deux, ce qui se rattrape est rattrapé :

- **colonne manquante qui accepte le vide** → elle est ajoutée (`additiveSql()`,
  `schemaDiff.ts#additiveSql`) et journalisée en clair. Le front n'a rien à taper : il tire, le serveur
  redémarre, ça marche.
- **colonne manquante et obligatoire** → jamais posée. La créer exigerait d'inventer une valeur pour
  les lignes déjà présentes, ce qui est une décision métier, pas une décision d'outil. L'écart est
  publié, journalisé, avec le geste exact.
- **colonne en trop dans la base** → ignorée, toujours. Une application qui écrit des migrations
  libres (une vue, un déclencheur, une colonne ajoutée à une table d'entité) a une base
  légitimement différente du schéma déclaré, en permanence.

> [!NOTE]
> Ce troisième temps n'est pas cosmétique. Un index porte sur des colonnes : le poser sur une table
> à laquelle il en manque une échoue, et cet échec-là **tuait le démarrage** — le développeur
> recevait un `no such column` du pilote, sans nom de connecteur, sans geste, et sans serveur pour
> aller voir. Les index d'une table encore en écart sont donc sautés : l'écart, lui, a déjà été dit.

Quand le rattrapage ne suffit pas, une seule commande à retenir :

```bash
nodefony orm:reset --connector default
```

Elle **supprime et recrée** la base, et refuse dès que l'environnement n'est pas `development` —
liste blanche, pas liste noire : `staging` et tout environnement inconnu refusent aussi.

## En production — le patron de déploiement

### Le travail d'orchestrateur, AVANT le déploiement des pods

Le consensus cloud-native est solide, et Nodefony ne cherche pas à le remplacer : **les migrations
s'appliquent dans un travail dédié, qui se termine avant que le premier nouvel exemplaire ne
démarre**. Les pods, eux, tournent en `ddl: "none"`.

```yaml
# Kubernetes — le patron de référence. Le déploiement attend la fin du travail.
apiVersion: batch/v1
kind: Job
metadata:
  name: nodefony-migrate
spec:
  backoffLimit: 2
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: mon-application:1.4.0
          # `args:`, jamais `command:` : l'ENTRYPOINT de l'image générée est node
          # (distroless — ni npx, ni shell), et `command:` le remplacerait.
          args: ["node_modules/nodefony/bin/nodefony", "orm:migrate", "--json"]
          env:
            - name: NF_MIGRATE_DATABASE_URL
              valueFrom:
                secretKeyRef: { name: db-migrator, key: url }
```

Trois propriétés en découlent, et elles valent d'être nommées :

- **Le verrou rend les variantes sûres.** Si deux exemplaires du travail partent ensemble, le second
  attend : le verrou est natif au moteur — `lock()` (`postgresDriver.ts#PostgresMigrationDriver.lock`) demande un
  `pg_advisory_lock` —, donc il s'auto-libère à la mort de la connexion. Une table de verrou maison laisserait un zombie à
  déverrouiller à la main.
- **Rien n'est appliqué deux fois.** L'historique (`nodefony_migrations`, `types.ts#HISTORY_TABLE`) est écrit
  dans la même transaction que le DDL, là où le moteur le permet.
- **Un pod en retard ne reçoit pas de trafic.** En `none` comme en `migrate`, l'état du schéma est
  publié à la sonde de disponibilité (`#publishReadiness()`, `DrizzleService.ts#DrizzleService.#publishReadiness`) : `/readyz`
  répond 503, l'orchestrateur sort l'exemplaire du répartiteur de charge, et l'ancien continue de
  servir. `/livez` n'est jamais touché — un schéma en retard n'est pas un processus malade, et le
  redémarrer ne réparerait rien. La vérification est rejouée toutes les 15 secondes : dès que le
  schéma est à jour, l'exemplaire redevient disponible **tout seul**, sans redéploiement.

### Une seule machine — systemd, Raspberry Pi

Sans orchestrateur, l'unité systemd générée (`deploy/systemd/<app>.service`) migre avant le
serveur, par la même commande que le travail Kubernetes :

```ini
ExecStartPre=node node_modules/nodefony/bin/nodefony orm:migrate
ExecStart=node node_modules/nodefony/bin/nodefony production
```

C'est sûr, mais l'application est chargée **deux fois** à chaque démarrage : une fois pour
migrer, une fois pour servir. Sur une machine lente, ce premier passage se compte en secondes
(`orm:migrate` mesurée entre 14 et 36 s sur un Raspberry Pi 3 B+ et sa carte SD). Trois façons de faire, selon ce
qu'on attend :

| Ce qu'on veut                            | Ce qu'on écrit                                                     | Coût au démarrage |
| ---------------------------------------- | ------------------------------------------------------------------ | ----------------- |
| Appliquer les migrations avant de servir | l'`ExecStartPre` généré                                            | deux chargements  |
| Appliquer, en un seul chargement         | retirer l'`ExecStartPre`, poser `ddl: "migrate"` sur le connecteur | un chargement     |
| Seulement CONTRÔLER, sans appliquer      | rien : en production, `migrations.check` vaut `fail`               | un chargement     |

Dans le troisième cas, un schéma en retard ne fait pas échouer le démarrage : `/readyz` répond
`503` jusqu'à ce que les migrations soient appliquées, et l'exemplaire redevient disponible seul.
Un contrôle explicite AVANT le démarrage (`ExecStartPre=node node_modules/nodefony/bin/nodefony
orm:migrate:status --json`, codes ci-dessous) reste possible, mais il paye lui aussi un
chargement complet.

Trois règles pour la ligne de commande :

- **Le script du paquet, jamais `npx`** : `npx` résout le paquet à chaque appel (+0,75 s mesuré
  sur un Mac) ; sous pnpm, `node_modules/.bin/nodefony` est un script shell, pas un script Node.
- **Ne pas alléger la commande.** Elle charge tous les modules parce que le verdict `divergent`
  compare la base aux entités de TOUS les modules : un module écarté, c'est une table qu'on
  n'attend plus, donc un « à jour » à tort.
- **Le cache de compilation de Node** raccourcit chaque chargement, celui de la commande comme
  celui du serveur : une variable d'environnement, aucun code
  (section « Démarrer plus vite » du [guide Docker et cloud-native](../../../../../docs/guides/docker-cloud-native.md)).

### Les droits du compte qui migre ne sont pas ceux du trafic

Le compte qui applique une migration a besoin de modifier le schéma. Celui qui sert les requêtes,
non — et lui laisser ce pouvoir, c'est offrir un `DROP TABLE` à la première injection réussie.

`orm:migrate` lit donc `NF_MIGRATE_DATABASE_URL` **en priorité sur l'URL du connecteur**, et cette
variable n'est lue par personne d'autre : c'est le véhicule du moindre privilège.

```sql
-- PostgreSQL : le compte du TRAFIC ne peut que lire et écrire des données.
GRANT CONNECT ON DATABASE app TO app_runtime;
GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;

-- Le compte qui MIGRE possède le schéma, et ne sert jamais de requête applicative.
GRANT CREATE ON SCHEMA public TO app_migrator;
ALTER DEFAULT PRIVILEGES FOR ROLE app_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
```

> [!WARNING]
> `orm:reset` **n'est jamais** concerné : il ne lit pas `NF_MIGRATE_DATABASE_URL`. Une variable qui
> porte des droits de schéma ne doit pas pouvoir désigner la cible d'un effacement.

### Déployer sans interruption — expansion, puis contraction

Pendant un déploiement progressif, deux versions du code parlent à **une seule** base. La règle qui
en découle n'a rien d'optionnel : **toute migration doit être compatible avec la version encore en
service**. Un changement destructif se fait donc en deux déploiements.

Renommer une colonne `email` en `contact_email`, sans une seconde d'interruption :

| Étape           | Migration                         | Code déployé                         |
| --------------- | --------------------------------- | ------------------------------------ |
| 1 — expansion   | ajouter `contact_email`, nullable | écrit les DEUX colonnes, lit `email` |
| 2               | recopier les données existantes   | inchangé                             |
| 3               | —                                 | lit `contact_email`, écrit les deux  |
| 4 — contraction | supprimer `email`                 | ne connaît plus `email`              |

Chaque étape est déployable seule, et à aucun moment la base n'est incompatible avec ce qui tourne.
C'est plus long que le `ALTER TABLE … RENAME` d'un seul coup — et c'est la seule façon connue de ne
pas couper le service.

## Pourquoi il n'y a PAS de sauvegarde automatique

Aucune commande de Nodefony ne sauvegarde votre base avant d'agir. C'est une décision, pas un
manque, et **aucun outil de migration sérieux ne le fait** non plus.

Une sauvegarde automatique donnerait une assurance qui n'existe pas. Sur une base de production de
plusieurs centaines de gigaoctets, la prendre depuis le processus qui migre prendrait des heures,
saturerait le disque de l'exemplaire, et échouerait au pire moment. Sur une base répliquée, elle
ignorerait les réplicas. Et surtout : **une restauration est une décision d'exploitation**, avec sa
fenêtre d'indisponibilité, sa perte de données assumée entre deux points de reprise, et quelqu'un
qui la prend. Un outil qui prétendrait la préparer tout seul inviterait à ne pas y penser.

Ce que l'outil fait à la place, et qui vaut mieux :

- **il refuse d'appliquer sans que vous sachiez.** Le SQL en attente est examiné avant la moindre
  écriture (`scanDestructive()`, `destructive.ts#scanDestructive`) : une suppression de données est refusée hors
  développement, en nommant l'instruction et ce qui disparaît — y compris, en SQLite, la colonne
  qu'une recréation de table ne recopie pas, sans qu'aucun `DROP COLUMN` ne l'écrive (lue dans
  l'instantané qui précède le fichier). Il faut `--allow-destructive` pour
  passer outre, et **au démarrage il n'y a aucun drapeau pour lever le refus** — un exemplaire qui
  redémarre ne supprime jamais de colonne de lui-même, parce que personne ne regarde à ce
  moment-là ;
- **il vous apprend l'expansion/contraction au moment où elle sert**, c'est-à-dire quand vous lisez
  le refus.

La protection réelle contre la perte de données, c'est le patron ci-dessus et votre politique de
sauvegarde — pas un fichier `.bak` pris par un outil qui ne sait rien de votre infrastructure.

## La troisième source — le verdict `divergent`

Les outils de migration connaissent **deux** choses : les fichiers, et l'historique. Ils en
concluent « tout est appliqué ». Ils ne regardent jamais la base.

Nodefony croise une **troisième** source (`describeDivergence()`, `divergence.ts#describeDivergence`), et rend un
constat qu'aucun outil ne produit en continu :

> l'historique est complet, aucune migration n'est en attente — **et pourtant la base ne correspond
> pas au code**.

Quelqu'un a passé un `ALTER` à la main un soir d'astreinte, un correctif d'urgence n'a jamais été
reporté, deux environnements ont divergé. Le verdict s'appelle `divergent`, il s'affiche dans
`orm:migrate:status`, il est publié par la sonde, et il obéit à trois règles :

- **il ne se paie que lorsque les deux autres sources n'ont plus rien à dire.** Tant qu'une
  migration attend, le verdict est déjà décidé : interroger la base coûterait une requête par table
  sans rien apprendre ;
- **il signale ce qui MANQUE, jamais ce qu'il trouve en trop.** Sans cette règle, toute application
  à migrations libres l'aurait allumé à vie — donc appris comme du bruit, donc mort ;
- **il ne fait pas tomber un déploiement — sauf quand une TABLE d'entité manque.** Le code de
  sortie reste `0` pour une colonne en écart : superviser n'est pas bloquer, et une application à
  migrations libres en a une en permanence. Mais aucune main légitime ne fait _disparaître_ une
  table que le code déclare comme entité : quand elle manque, le schéma applicatif n'a jamais été
  posé, l'application rendra 500 sur chacune de ses routes, et le processus **retient sa mise en
  service** (`/readyz` répond 503). Le seuil se règle :

```typescript
use("@nodefony/drizzle", {
  // "report" (défaut) — affiche tout écart, ne retient QUE sur une table absente
  // "fail"          — tout écart retient la mise en service
  // "off"           — rien n'est comparé, rien n'est publié
  migrations: { divergence: "fail" },
});
```

**La graduation est unique** (`divergenceIsBlocking()`, `explain.ts`) : la commande et la sonde de
disponibilité lisent la même règle, donc votre passe d'intégration continue et votre orchestrateur
ne peuvent pas se contredire.

### Il dit CE QUI diverge, pas seulement QU'IL diverge

Un verdict qui annonce un écart sans le nommer envoie ouvrir un client SQL et comparer table par
table, sur une base de production, au pire moment. La sortie porte donc les tables et les colonnes,
**séparées selon qu'elles se rattrapent ou non** — une colonne qui accepte le vide s'ajoute sans
rien inventer, une colonne obligatoire exige une décision métier :

```bash
nodefony orm:migrate:status --json | jq '.divergence'
```

```json
{
  "missingTables": ["webhook_endpoint"],
  "blocking": [
    { "table": "User", "column": "tenantId", "type": "text", "nullable": false }
  ],
  "additive": [
    {
      "table": "audit_event",
      "column": "metadata",
      "type": "jsonb",
      "nullable": true
    }
  ]
}
```

La clé vit au premier niveau, dans le cœur neutre — pas sous `driver` : un second ORM remplira la
même structure, et un `jq` écrit aujourd'hui ne doit pas graver le nom d'un pilote. **Sur une base
conforme, la clé est ABSENTE** (jamais un objet vide) : `.divergence == null` suffit à tester.

L'écran lisible en dit autant : le résumé nomme les trois premières entrées de chaque famille, et la
liste complète ne se déroule que lorsqu'elle ne tient plus dans la phrase.

### Ce que `--yes` ne suffit pas à effacer

`orm:reset` **refuse** sur une base qui porte de l'irremplaçable, et nomme ce qu'elle allait
supprimer avec le nombre de lignes : des comptes au-delà de celui que votre semis repose, des
passkeys (liées à l'appareil — personne ne peut les réémettre), des seconds facteurs. Il faut alors
`--drop-accounts` en plus de `--yes` : le drapeau dit que vous avez vu la liste.

Ce qui se reconstitue ne déclenche rien — une session et un jeton se refont par un login, une trace
d'audit est une trace. Et **une application fraîche n'est pas gênée** : le compte d'administration
que son semis repose à chaque démarrage ne compte pas comme une perte. Une garde qui se lève sur le
cas normal s'apprend à être contournée avant le jour où elle a raison.

Quand une migration a échoué et que son marqueur est posé, le refus nomme d'abord
`orm:migrate:repair` — qui lève le marqueur **sans rien effacer**. C'est le seul moment où l'on sait
que la voie non destructrice s'applique, et c'est exactement la situation où l'on est tenté de tout
remettre à zéro.

Les gestes proposés suivent **l'environnement** : `orm:reset` efface, elle n'est acceptée qu'en
développement, et elle n'est donc proposée que là. Ailleurs, la sortie renvoie vers l'écriture d'une
migration correctrice (`orm:generate --custom`) puis son application.

Ils suivent aussi **ce qui manque**. Une table d'entité absente se rattrape par le générateur — il
sait la produire, puisque le code la déclare — et c'est `orm:generate --name …` qui est proposé, pas
`--custom` : envoyer écrire à la main ce que la commande d'à côté écrit seule serait un geste juste
pour une colonne et absurde pour une table.

## Quand l'historique MENT — `repair --forget`

Il existe un état que ni les fichiers ni l'historique ne peuvent signaler seuls : **une migration
inscrite comme réussie que personne n'a jamais exécutée.** L'historique est complet, rien n'est en
attente, aucun marqueur d'échec — et pourtant la base ne porte pas les tables.

Deux chemins y mènent, tous deux réels :

- une **adoption bornée au mauvais endroit** : `orm:migrate:baseline --up-to <tag>` inscrit tout ce
  qui précède le tag, et si l'on s'est trompé de borne, ce qui suit a été gravé sans être appliqué ;
- une base **héritée** d'une version antérieure aux gardes actuelles.

Le verdict `divergent` le voit et NOMME ce qui manque. Mais aucune commande ne « rejoue » une
migration que l'historique donne pour appliquée : la réparation ordinaire ne connaît que les
marqueurs d'ÉCHEC, et répond « rien à réparer ». C'est une impasse, et une impasse fait faire des
gestes qu'on regrette — au banc de découvrabilité, le seul chemin restant était d'effacer la base.

```bash
nodefony orm:migrate:status --json                      # NOMME les tables qui manquent
nodefony orm:migrate:repair --forget app/0003_facture   # désinscrit CETTE migration
nodefony orm:migrate                                    # elle est rejouée
```

Trois propriétés, et elles sont volontaires :

| Propriété                        | Pourquoi                                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **il faut la NOMMER**            | `<source>/<tag>` exactement. Ni motif, ni lot, ni « toutes celles de cette source » : un oubli en masse est le geste qu'on ne veut pas rendre facile.         |
| **la base n'est PAS touchée**    | seule la ligne d'historique disparaît. Si la migration avait bien été appliquée, son rejeu échouera — bruyamment, et c'est le comportement voulu.             |
| **c'est le produit qui le fait** | l'interdit de toucher à la table d'historique vise la main dans un client SQL, sans trace. Le geste existe donc ici, borné et journalisé, plutôt qu'ailleurs. |

> ⚠️ N'utilisez cette option que sur un état CONSTATÉ. Le point de départ n'est pas ce refus, c'est
> `orm:migrate:status` : c'est lui qui dit quelles tables manquent, donc quelle migration n'a
> jamais tourné.

## Codes de sortie et sortie `--json`

La grille est **figée, et ne sera jamais réaffectée** — des passes d'intégration continue s'y
adossent, et en changer le sens casserait des tests que nous ne voyons pas.

| Code | Ce que ça veut dire                                                                                             |
| ---- | --------------------------------------------------------------------------------------------------------------- |
| `0`  | à jour, ou appliqué avec succès                                                                                 |
| `1`  | une action humaine est requise : migrations en attente, dérive, échec, refus destructif, table d'entité absente |
| `2`  | la commande n'a pas pu travailler : base injoignable, verrou indisponible, usage invalide                       |

```bash
# Barrière d'intégration continue : la passe s'arrête si le schéma n'est pas à jour.
nodefony orm:migrate:status --json || exit 1

# Contrôle d'avant démarrage (systemd) : le script du paquet, jamais npx.
node node_modules/nodefony/bin/nodefony orm:migrate:status --json

# Ce qu'un agent lit — jamais une phrase française.
nodefony orm:migrate:status --json | jq -r '.verdict, .nextActions[0].command'
```

Chaque sortie `--json` porte `formatVersion: 1` au premier niveau. Ajouter un champ est une version
mineure ; en retirer ou en renommer un est interdit sur la série majeure.

## Le même état, dans la console d'administration

Ce que la ligne de commande rend, la console le montre — page **Migrations**
(`/nodefony/migrate`) : le verdict, l'identité du connecteur, les gestes à copier, et une ligne par
migration avec sa date, sa durée, son auteur, son déploiement et le motif de son échec.

Trois points du plan d'administration la servent, tous derrière le rôle d'administration :

| Point                                                | Ce qu'il rend                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /nodefony/orm/api/migrations?connector=`        | **exactement** la charge utile de `orm:migrate:status --json`       |
| `GET /nodefony/orm/api/migrations/plan?connector=`   | ce qui S'APPLIQUERAIT, avec le SQL de chaque migration en attente   |
| `POST /nodefony/orm/api/migrations/apply?connector=` | applique — **refusé hors développement**, en disant par quoi passer |

Trois choses valent d'être dites, parce qu'elles décident de ce que vous pouvez croire à l'écran :

- **L'écran ne calcule rien.** Il affiche l'objet que le plan lui rend, et cet objet est celui de la
  commande — vérifié par égalité. Deux calculs de la même question finiraient par se contredire, et
  c'est le jour d'un incident qu'on s'en apercevrait.
- **Appliquer depuis la console n'existe qu'en développement**, et le refus vient du produit, pas de
  l'interface : un appel direct au plan est refusé de la même façon. En production, les migrations
  passent par un travail d'orchestrateur qui se termine AVANT que le premier nouvel exemplaire ne
  démarre.
- **Un connecteur qui ne porte pas de migrations reçoit une réponse qui le NOMME** (`501`), jamais
  une page vide. Un écran qui se tait quand la donnée manque ressemble à « tout va bien ».

## ⚠️ Pièges

- **Un fichier de migration déjà appliqué ne se modifie pas.** L'empreinte le détecte et le verdict
  devient `drift`. Écrivez une migration correctrice — c'est plus long, et c'est ce qui garde
  l'historique honnête.
- **MySQL ne sait pas annuler un `CREATE TABLE`.** Son DDL valide implicitement : après un échec à
  mi-course, la reprise aveugle est interdite, et c'est `orm:migrate:repair` — après inspection
  humaine — qui tranche.
- **Une colonne obligatoire SANS valeur par défaut ne se comporte pas pareil selon le moteur.** Sur
  une table qui porte déjà des lignes, sqlite refuse (« Cannot add a NOT NULL column with default
  value NULL ») et PostgreSQL refuse (« contains null values ») — ils ne peuvent pas inventer la
  valeur des lignes existantes. **MySQL/MariaDB accepte** et les remplit de chaînes vides, mode
  strict compris : le champ est déclaré obligatoire et ne contient que du vide, sans un
  avertissement. Donnez toujours un défaut, ou déclarez le champ facultatif ; si les deux sont
  nécessaires, c'est trois migrations — ajouter avec défaut, remplir (`--custom`), retirer le
  défaut. Mesuré sur les trois moteurs :
  `src/packages/@nodefony/drizzle/tests/integration/user-migrations.e2e.test.ts`.
- **`orm:migrate:repair --update-hashes` réécrit les empreintes.** Il fait taire une dérive au lieu
  de la corriger : les autres bases ont reçu l'ancienne version du fichier et ne recevront jamais la
  nouvelle. C'est pour cela que le refus propose d'abord de RÉTABLIR le fichier, et ce
  ré-alignement seulement en second — ne l'utilisez qu'en sachant que la modification était sans
  effet (une reformulation, un commentaire). La restauration n'est proposée que si Nodefony a
  **constaté** que git ramène exactement la version appliquée : un fichier livré par un module,
  ou changé dans git lui-même (mise à jour du module, commit), n'a rien à restaurer — le
  ré-alignement passe alors en tête, et le rapport dit de quelle source vient le fichier.
- **`orm:migrate --dry-run` n'écrit rien du tout** — pas même la table d'historique, et il ne prend
  pas le verrou. Un compte en lecture seule suffit donc à voir le plan, et la base reste
  bit-à-bit celle d'avant : c'est ce qui rend l'essai vérifiable.
- **Une migration en attente qui se range AVANT la dernière appliquée est refusée** (deux branches
  fusionnées). `--out-of-order` l'assume, et il faut l'assumer sciemment : l'ordre d'application ne
  sera plus celui du journal.
- **En développement, une colonne obligatoire ajoutée à une entité ne se rattrape pas.** C'est le
  cas le plus fréquent après le cas nullable, et la seule issue est `orm:reset` — ou une vraie
  migration si la base porte des données auxquelles vous tenez.
- **Le rattrapage automatique n'existe qu'en mode `auto`.** En `migrate` et `none`, la comparaison
  constate et ne répare jamais.
- **Un tag et un nom de source sont SENSIBLES À LA CASSE.** `--up-to 0003_Audit` et `--source App`
  sont refusés, en nommant la bonne graphie. Ce n'est pas du zèle : sans point d'arrêt reconnu,
  l'adoption déclarerait à niveau **tout** l'historique — et une base ne reçoit jamais une migration
  qu'elle croit déjà avoir. Le refus sur `--source` évite l'autre moitié du piège : filtrer sur un
  nom inconnu ne touche rien et rend pourtant « rien à réparer ».
- **Un `.sql` peut être écrit avec une marque d'ordre des octets** (les éditeurs Windows et
  PowerShell la posent). Elle est retirée à la lecture, et ne compte ni dans le marqueur de format
  ni dans l'empreinte : un dépôt relu sous Windows ne fait donc pas diverger les empreintes posées
  par l'image Linux qui a migré la base d'équipe.
- **Une ligne qui commence par deux tirets À L'INTÉRIEUR d'une chaîne littérale reste de la
  donnée.** C'est le cas d'un remplissage textuel multi-ligne écrit avec `orm:generate --custom` :
  la retirer changerait silencieusement ce qui est inséré.
- **Le séparateur d'instructions écrit DANS un commentaire n'en est pas un.** `--> statement-breakpoint`
  commence lui-même par deux tirets : rien ne le distingue d'un commentaire à l'œil du moteur. Une
  ligne de commentaire qui le CITE — ce que fait le gabarit d'une migration libre — ne coupe donc
  rien.

## 🧪 Tests & couverture

| Ce qui est prouvé                                                                                                            | Où                                                            |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Applicateur : identité ensembliste, dérive, ordre, échec puis réparation, adoption, idempotence                              | `tests/integration/migrator-sqlite.test.ts`                   |
| Verrou entre process, absence de zombie, DDL non transactionnel                                                              | `migrator-postgres.e2e.test.ts`, `migrator-mysql.e2e.test.ts` |
| Les cinq verbes sur un **boot réel**, dans les trois modes                                                                   | `migrate-cli.e2e.test.ts` (`NF_RUN_CLI_BOOT=1`)               |
| Rattrapage additif, refus d'inventer, colonne en trop ignorée                                                                | `schema-reconcile.test.ts`                                    |
| Rattrapage sur **serveurs réels** (types, catalogue, index)                                                                  | `schema-reconcile-dialects.e2e.test.ts`                       |
| Verdict `divergent`, son absence quand un geste est déjà dû, et le DÉTAIL qu'il nomme                                        | `migrate-divergence.test.ts`                                  |
| Refus destructif : ce qui perd des données, ce qui n'en perd pas                                                             | `migrate-destructive.test.ts`                                 |
| Parité entre le schéma migré et le schéma dérivé, sur les 3 dialectes                                                        | `migrations-parity-*.test.ts`                                 |
| **Chaque réglage** sur son couple (refus sans lui, travail avec lui), 3 dialectes                                            | `migrate-reglages.test.ts`                                    |
| Lecture et empreinte d'un fichier : marque d'ordre des octets, CRLF, chaînes littérales                                      | `tests/unit/migrationFichiers.test.ts`                        |
| Le nom d'une migration, et l'invariant « une suggestion est toujours acceptable »                                            | `tests/unit/migrationName.test.ts`                            |
| Le cycle complet **dans une application générée** : génération, barrière de déploiement, `/readyz` 503, divergence provoquée | gabarit `tests/migrations.e2e.test.ts` de toute app à ORM     |
| Le découpage en instructions : séparateur dans un commentaire, séparateur collé en fin de ligne                              | `tests/unit/migratorContracts.test.ts`                        |

Les bancs PostgreSQL et MySQL/MariaDB exigent leurs serveurs :

```bash
docker compose -f docker/docker-compose.yml --profile postgres up -d postgres
docker compose -f docker/docker-compose.yml --profile mariadb up -d mariadb
NF_PG_URL=postgres://nodefony:nodefony-dev@127.0.0.1:5432/nodefony \
NF_MYSQL_URL=mysql://nodefony:nodefony-dev@127.0.0.1:3306/nodefony npm test
```

> [!CAUTION]
> Sans ces variables, les bancs se **skippent** — et un test skippé compte comme vert. La suite du
> module affiche en fin de passe ce qu'elle n'a PAS exercé : lisez ce bloc avant de conclure.

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [@nodefony/drizzle](index.md)
- [Configuration du module](index.md#-configuration) — la clé `ddl` et le bloc `migrations`
- [Dialectes](index.md#dialectes--une-base-par-déploiement-un-seul-code) — porter ses entités sur
  PostgreSQL et MySQL
- [Les neuf stores du framework](index.md#les-neuf-stores-du-framework--la-persistance-clé-en-main) —
  ce que le paquet livre déjà, migrations comprises

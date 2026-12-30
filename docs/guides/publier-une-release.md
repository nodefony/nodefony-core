---
title: Publier une release — la chaîne, ce qu'elle refuse, et pourquoi
lang: fr
module: global
topic: release
audience: [devops]
tags: [release, npm, publication, changelog, oidc, smoke]
version: "doc"
status: stable
updated: 2026-10-17
source: "docs/guides/publier-une-release.md"
navTitle: Publier une release
related: scripts/release/, .github/workflows/release.yml, docs/release/nodefony-10.md
publish: core
---

# Publier une release

📍 [Documentation](../index.md) › [Guides](README.md) › **Publier une release**

> Ce que le dépôt exécute pour publier ses paquets, dans quel ordre, ce que chaque garde
> refuse — et le geste qui reste humain. Le **plan de version** (quoi publier, décisions, état
> d'avancement) vit à part, dans [`docs/release/nodefony-10.md`](../release/nodefony-10.md).

## Le geste, en une page

Depuis la branche d'où l'on publie — `dev` pour une mineure, `release/x.y.x` pour un
correctif — sans jamais changer de branche :

```bash
# (une mineure se prépare de même depuis dev : --branch dev)
# 1. RÉPÉTITION — ne touche aucun fichier, dit ce qui changerait
npm run release -- --version 10.0.1 --branch release/10.0.x

# 2. APPLIQUER — estampille les manifestes publiables, écrit un BROUILLON de changelog
npm run release -- --version 10.0.1 --branch release/10.0.x --write

# 3. RELIRE ET RÉÉCRIRE CHANGELOG.md  ← le seul geste que rien n'automatise

# 4. PROMOUVOIR — commite l'estampille, pousse <branche>:main ET la branche
#    (un seul push atomique), puis attend le verdict de la forge sur ce commit
npm run release -- --version 10.0.1 --promouvoir

# 5. POSER LE TAG — sur le commit que la promotion affiche ; c'est lui qui publie
git tag v10.0.1 <sha affiché> && git push origin v10.0.1
```

Jamais de commit à la main sur la branche longue, jamais `git push origin main --tags` :
l'estampille, c'est `--promouvoir` qui la commite (la garde de commit n'admet là que
`chore(release): …` et la fusion de rattrapage), et le second pousserait toutes les
étiquettes locales sur un commit qu'aucune promotion n'a jugé. Une forge rouge à l'étape 4 se traite par un
`gh run rerun --failed` (job instable) ou une PR de correctif, puis la même commande
`--promouvoir`, qui rattrape seule la fusion.

Le reste — épreuve, publication, image, vitrine, annonce — est fait par la forge.

---

## Pourquoi cette chaîne est différente de tout le reste du dépôt

Elle est **irréversible**. `npm unpublish` n'est ouvert que **72 heures**, et seulement si personne
ne dépend de la version — politique adoptée après l'affaire `left-pad` en 2016. Une version publiée
par erreur est **brûlée** : ce numéro ne sera plus jamais réutilisable.

En **lockstep** (tous les paquets portent la même version), c'est pire : ils partent en séquence,
et **npm ne connaît pas la transaction**. Un échec au huitième laisse sept paquets en ligne qui
référencent sept absents — sept versions brûlées, et la reprise se fait en `10.0.1` **pour tout le
lot**.

D'où la règle qui explique la forme de tout le reste : **tout ce qui peut être vérifié l'est avant
le premier `publish`, jamais entre deux.**

---

## Où vivent les choses

Publier est un geste **du dépôt**. Les outils lui appartiennent donc, et les commandes npm font
autorité :

| Commande                                        | Fichier                                                    | Rôle                                                     |
| ----------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------- |
| `npm run release -- --version <v> --from <ref>` | `scripts/release/release.mjs`                              | prépare et **refuse**                                    |
| `npm run release:pack`                          | `scripts/release/pack-all.mjs`                             | fabrique les tarballs                                    |
| `npm run release:smoke`                         | `scripts/release/smoke-docker.sh`                          | prouve l'installation **vierge**                         |
| `npm run test:release`                          | `scripts/release/release-core.test.mjs`                    | les tests du raisonnement pur (sans réseau ni registre)  |
| `npm run release:image-gate -- <image>`         | `scripts/release/image-gate.mjs` (+ `image-gate.test.mjs`) | refuse une image porteuse d'un secret, couche par couche |

Trois autres endroits, qu'il ne faut pas confondre :

- **`.github/workflows/release.yml`** — la forge. Déclenchée par un tag `v<version>` (filtre `v[1-9][0-9]+.*` : toute majeure à partir de la 10).
- **`docs/release/nodefony-10.md`** — le **plan** : quoi publier, les décisions et leur pourquoi,
  ce qui reste à faire. Pas un mode d'emploi.
- **`.claude/skills/nodefony-release/`** — la **méthode, pour un agent**. Chargée à la demande
  quand on demande à Claude de publier, pour qu'il ne réinvente pas la procédure. Elle n'exécute
  rien : la chaîne de publication ne peut pas dépendre de l'outillage d'agent, qui se réorganise
  pour d'autres raisons qu'elle.

---

## Ce que `release.mjs` refuse, et ce que chaque refus évite

Le mode par défaut est une **répétition** : il ne touche aucun fichier et dit ce qui changerait.

| Garde                                         | Ce qu'elle évite                                                                                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Version semver 2.0.0 valide                   | `01.2.3` passe une regex naïve, et se fait refuser par le registre au milieu du lot                                           |
| **Préversion sans `--npm-tag`**               | npm la publierait sous `latest` : tout `npm i` recevrait une bêta, et redéplacer le tag ne rattrape pas ce qui est déjà parti |
| Arbre propre                                  | du code en ligne qui n'existe dans **aucun** commit — plus personne ne peut auditer ce qui a été publié                       |
| Branche attendue (préparation seulement)      | estampiller depuis une branche de travail                                                                                     |
| npm ≥ 11.5.1, Node ≥ 22.14.0                  | `ENEEDAUTH` au trusted publishing — un message qui n'évoque nulle part une version trop ancienne                              |
| `src/nodefony/.ai/symbols.json` présent       | il est **généré et gitignoré** : absent de tout checkout frais, alors que `files` le déclare (`npm run generate-symbols`)     |
| Métadonnées `repository` / `access` / `files` | des défauts **invisibles dans le dépôt** : npm ne valide rien à l'enregistrement du publieur, l'erreur ne sort qu'au publish  |
| Version libre sur le registre                 | découvrir la collision au huitième paquet, donc brûler les sept précédents                                                    |
| Lot déjà estampillé (publication)             | publier des tarballs dont la version ne correspond pas au tag qui les a déclenchés                                            |
| Contenu des tarballs                          | un secret publié est public à la seconde où il est en ligne — bien avant la fenêtre de 72 h                                   |
| **Contenu de l'image**, couche par couche     | la `10.0.0-alpha.4` est partie avec une clé privée TLS ; une couche reste lisible même effacée par la suivante                |
| Répétition `--dry-run` sur le lot entier      | la seule parade au lot partiel, puisque npm n'a pas de transaction                                                            |

L'inventaire des publiables vient de `npm query .workspace` filtré sur `private` — jamais d'une
liste écrite à la main, dont l'oubli serait **silencieux**.

> **Préparer et publier sont deux gestes séparés.** `--publish` **n'écrit rien** : il exige au
> contraire que tous les manifestes portent déjà la version du tag. C'est le commit de release,
> relu avant le tag, qui estampille.

---

## Le smoke test — la seule preuve qui vaille

### Le problème qu'il résout

**Le dépôt ne voit pas sa propre surface publiée.** Les paquets du cœur se lisent en **source**
dans le dépôt, par une condition d'export que seuls ses tsconfigs déclarent :

```json
"exports": { ".": { "nodefony-source": "./index.ts", "types": "./dist/types/index.d.ts" } }
```

C'est délibéré — cela évite une course au build entre modules qui se consomment en source. Chez
celui qui installe, la condition est inconnue et TypeScript retient `types`. Le manifeste publié
est donc celui du dépôt, sans réécriture — mais le dépôt, lui, ne passe jamais par `types`. Six
paquets ont publié des semaines avec un `types` vers une source absente du tarball sans qu'aucun
test du dépôt ne bronche : c'est pourquoi `auditerMetadonnees` refuse désormais tout `types` que
`files` n'emporte pas.

Aucune suite locale ne peut voir ça, par construction : elle travaille sur les fichiers du dépôt,
et le problème est précisément dans ce qui **n'y est plus** une fois empaqueté.

### Ce qu'il fait

```bash
npm run release:smoke                       # tous les scénarios
npm run release:smoke -- --scenario base    # un seul (docker build se paie en minutes)
```

1. **Empaquette** tous les paquets, en refusant un type déclaré absent du disque et en
   extensionnant les specifiers des déclarations (`node16`/`nodenext` l'exige).
2. **Installe le scaffolder depuis son tarball**, dans un dossier jetable.
3. **Génère** une application avec ce binaire-là (`create app`, puis `create controller`).
4. **Construit une image**, l'installation étant **vierge** : le conteneur n'a jamais vu le dépôt.
5. **Démarre**, interroge les sondes, puis **coupe** — et vérifie l'arrêt gracieux.

Le décor est donc **généré, jamais copié**. Deux conséquences qu'aucun autre gate ne donne : les
**gabarits** sont éprouvés tels qu'ils seront publiés — un fichier oublié dans `files` ne se voit
d'aucune autre façon — et le banc suit le générateur au lieu de dériver d'un dossier figé.

### Les scénarios, et ce que chacun seul peut voir

| Scénario  | Décor                        | Ce qu'il prouve                                                                                                                                                          |
| --------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `base`    | `minimal`, sans front        | `/readyz` et `/livez`, **node en PID 1** constaté à l'exécution, requête en vol drainée pendant `docker stop`, sortie 0, `SHUTDOWN` journalisé                           |
| `front`   | `minimal` + React            | les tags `/_assets/…` du build dans la page · `public/dist` effacé **avec** vite → reconstruit au boot et annoncé · la même absence **dans l'image** → le backend survit |
| `studio`  | `complete`, Studio           | l'UI **pré-buildée** du paquet est servie : `/nodefony` en 200, puis un asset **pris dans la page** en 200 — un 404 ici signifie `dist/frontend` absent du tarball       |
| `edge`    | derrière nginx               | la topologie de production : `trustProxy`, statiques servis sans passer par Node                                                                                         |
| `sql`     | PostgreSQL, MariaDB, MySQL   | migrations et suite e2e de l'application générée, dans un conteneur Alpine (`sql:postgres`, `sql:mariadb`, `sql:mysql`)                                                  |
| `cluster` | `NF_WORKERS=4`, SQLite neuve | les quatre workers démarrent et reçoivent du trafic, et un worker tué revient                                                                                            |
| `pm`      | pnpm, yarn, bun              | install depuis les tarballs, build, `create module`, migration, image du Dockerfile généré, `/readyz` (`pm:pnpm`, `pm:yarn`, `pm:bun` ; l'outil doit être sur l'hôte)    |

L'URL de l'asset n'est jamais écrite à la main : elle est extraite de la page servie. Une URL
littérale deviendrait fausse au premier changement de nommage, et le banc accuserait le tarball
pour un motif sans rapport.

---

## La forge — `release.yml`

```
tag v<version>  ─►  épreuve (base, front, studio, cluster) + accès + garde main  ─►  publication npm
                                       ├─►  vitrine nodefony/nodefony
                                       │       └─►  verdict de SA chaîne
                                       ├─►  image docker
                                       ├─►  release GitHub + site archivé
                                       └─►  bilan
```

La vitrine est la seule application **installée depuis le registre** : sa propre chaîne construit
son image, la démarre, la draine et lève la topologie de production derrière un frontal — rien de
cela n'existe ici, où l'on n'éprouve que des sources non publiées. Le job **verdict** attend ce
qu'elle rend et fait échouer la publication si elle est rouge. Il n'empêche rien : il tourne après
`npm publish`, donc après le point irrattrapable. Son rôle est qu'un verdict cesse d'être ignoré.
Il exige du jeton `NF_VITRINE_TOKEN` une permission de plus — **Actions = Read** ; sans elle il
avertit au lieu d'échouer, plutôt que de fabriquer un rouge permanent sur un défaut de jeton.

### Le site de la version — rendu une fois, gardé pour toujours

Le site public sert plusieurs versions à la fois : la **racine** décrit la version publiée (bâtie
depuis `main`), `/next/` la branche `dev` avec un bandeau « pas encore publié », et
`/<version>/` chaque release passée. Le job `annonce` rend le site **depuis le tag**
(`scripts/site/build-site.mjs --channel published`) et le joint à la Release GitHub sous
`site-<version>.tar.gz`, **avant** de demander la republication. Chaque déploiement remet ensuite
ces archives telles quelles (`scripts/site/assemble-site.mjs`) — il ne rebâtit jamais un vieux tag,
qui passerait par le générateur d'aujourd'hui et ne montrerait plus la page publiée.

Une release publiée **sans** cette pièce jointe (toutes celles antérieures au versionnement du site)
n'a simplement pas de dossier : le sélecteur de l'en-tête ne la propose pas. Pour la rattraper,
rendre le site depuis son tag et joindre l'archive à la main — le prochain déploiement la sert.

### 🔒 Le cran d'armement

**Le workflow ne publie rien par défaut.** Tant que la variable de dépôt `NF_RELEASE_ARMED` ne vaut
pas `true`, tout s'exécute **sauf** les trois gestes irréversibles : `npm publish`, la release
GitHub et les pousses externes.

On peut donc pousser un tag d'essai et voir la chaîne **entière** se dérouler — build, tests, pack,
installation vierge en conteneur, toutes les gardes, la répétition sur le lot complet — sans qu'un
octet ne parte sur le registre.

> Un workflow de publication qu'on n'a jamais vu tourner est un workflow dont on découvre les
> défauts **le jour où ils coûtent le plus cher**.

| Variable de dépôt    | Effet                                                           |
| -------------------- | --------------------------------------------------------------- |
| `NF_RELEASE_ARMED`   | `true` → les gestes irréversibles s'exécutent. Absente → aucun. |
| `NF_RELEASE_VITRINE` | `true` → génère et pousse `nodefony/nodefony`                   |
| `NF_RELEASE_IMAGE`   | `true` → construit et pousse l'image docker                     |

Un job sauté ne signale rien de lui-même : le job **bilan** énonce ce qui a tourné et ce qui ne l'a
pas fait, pour qu'une release incomplète ne se lise pas comme une release réussie.

### L'authentification — aucun jeton n'existe

La publication passe par **trusted publishing (OIDC)** : GitHub prouve à npm que la publication
vient de ce dépôt et de ce workflow, npm délivre un jeton valable quelques minutes. Rien à stocker,
rien à faire tourner, rien à révoquer — et la provenance est signée **automatiquement** (ne pas
ajouter `--provenance`, elle est activée par l'OIDC).

Ce n'est pas du confort. Le vol de jeton de publication est le vecteur d'`eslint-scope` (2018),
d'`ua-parser-js` (2021) et du ver `Shai-Hulud` (2025), qui moissonnait les jetons npm sur les
exécuteurs d'intégration.

Trois contraintes, chacune payée d'un `ENEEDAUTH` qui n'en dit pas la cause :

- `permissions: id-token: write` dans le job — sans elle, aucune assertion n'est délivrée ;
- npm ≥ 11.5.1, Node ≥ 22.14.0, sur un runner **hébergé** (pas d'auto-hébergé) ;
- **le nom du fichier `release.yml` est un identifiant**, saisi tel quel sur npmjs.com, extension
  comprise et **sensible à la casse**. Le renommer casse la publication de tous les paquets d'un
  coup. Et **ne jamais appeler ce workflow depuis un autre** : npm valide le nom du workflow
  **appelant**.

> ⚠️ **La première publication ne peut pas passer par l'OIDC.** Le publieur de confiance se déclare
> dans les réglages d'un paquet **qui existe déjà**, et npm n'a pas de « publieur en attente ». Les
> paquets existent depuis la `10.0.0-alpha.1` : ce cas ne revient que pour un paquet **ajouté** au
> lot, qui naît à la main, depuis le poste du mainteneur, avec le code à deux facteurs —
> `npm run release -- --version <v> --publish`. Son publieur de confiance se déclare **ensuite**,
> et **moins de 2 jours avant le tag** qui le publiera par la forge : npm fait expirer une
> déclaration qu'aucune publication de la forge n'a validée sous 2 jours (« Pending validation »
> sur la page du paquet), et une déclaration expirée ne se modifie plus — il faut la supprimer
> puis la recréer. Réserver un nom longtemps avant la version qui le remplira est donc possible ;
> y déclarer le publieur de confiance à ce moment-là ne sert à rien.

> ⚠️ **Un vert ne prouve pas que l'authentification fonctionne.** En `--dry-run`, npm n'émet qu'un
> **avertissement** quand les identifiants manquent ; `ENEEDAUTH` n'est levé que hors dry-run
> (`lib/commands/publish.js`). Seule une publication réelle le prouve.

---

## Le changelog

Le format est **[Common Changelog](https://common-changelog.org/)**, pas Keep a Changelog : le
premier pose des règles **normatives**, et ce sont elles qui rendent le fichier exploitable par une
machine autant que par un humain.

| Règle                       | Forme                                                                            |
| --------------------------- | -------------------------------------------------------------------------------- |
| Titre de version            | `## 10.0.0 - 2026-08-25` — ni crochets, ni tiret cadratin                        |
| Catégories                  | ensemble **fermé** `Changed · Added · Removed · Fixed`, dans cet ordre           |
| Entrée                      | **une** ligne, à l'impératif, compréhensible **hors** de sa catégorie            |
| Rupture                     | `- **Breaking:** …` ou `- **portée (breaking):** …`, en **tête** de sa catégorie |
| Référence                   | `(sha)` en fin de ligne                                                          |
| Pas de section `Unreleased` | ses références ne peuvent pas encore exister                                     |

Les titres de catégorie restent en **anglais** dans ce projet francophone : ils sont l'ensemble
fermé de la spécification. Les traduire romprait la conformité — aucun outil ne reconnaît
« Ajouté » — sans rien apporter à l'humain, qui lit les **entrées**, écrites en français.

**N'entrent pas dans le changelog** : `docs`, `ci`, `chore`, `test`, `build`, `style`. La spec
demande d'écarter ce qui ne change rien pour celui qui met à jour. Le script les **compte et les
annonce**, séparément des messages hors convention — confondre les deux enverrait chercher des
commits mal écrits qui n'existent pas.

**Il voyage dans le paquet `nodefony`**, pour qu'un agent lise les ruptures de la version installée
sans réseau (`node_modules/nodefony/CHANGELOG.md`). `files` le déclare, mais le fichier vit à la
racine du dépôt, hors de portée de `files` : `release:pack` le copie dans le paquet le temps du
`npm pack`, puis refuse un tarball dépaqueté qui ne le porte pas — npm, lui, publierait sans un mot.

### Ce que l'automate ne fait pas

Il rassemble la **matière** ; il n'écrit pas le texte. Le fichier généré porte le mot `BROUILLON`
et la raison :

> _« Don't take the easy way out with full automation. This results in poor changelogs, defeating
> their purpose. »_

Les sujets de commit de ce dépôt sont narratifs et longs — ils font une bonne matière première et
un mauvais changelog. La réécriture est le geste humain de la release, et le seul.

---

## Après la première publication

1. **Déclarer un publieur de confiance** sur chacun des paquets publiés (npmjs.com → Settings du
   paquet) : même dépôt, même **nom de fichier** de workflow. Tous les champs sont sensibles à la
   casse, et npm **ne valide rien** à l'enregistrement — une erreur ne se voit qu'à la publication
   suivante. Un seul publieur par paquet. La déclaration **expire si la forge ne publie pas ce
   paquet sous 2 jours** : la poser juste avant le tag, et la constater par
   `npm trust list <paquet>` (code à deux facteurs).
2. **Settings → Publishing access → Require two-factor authentication and disallow bypass 2fa
   tokens**, ou depuis le poste `npm access set mfa=publish <paquet>` (une validation à deux facteurs
   PAR paquet). npm ne le fait pas à la création du paquet : le poser dès la première publication, et
   le constater sur la page. La publication par OIDC n'en dépend pas.
3. **Déprécier les paquets historiques** — `npm deprecate <paquet> "<message>"`, réversible et sans
   effet sur les installations existantes. **Dans cet ordre** : déprécier avant d'avoir publié
   renverrait les gens vers des paquets qui n'existent pas encore. La table de correspondance vit
   au §7.3ter du [plan](../release/nodefony-10.md).
4. **Recaler le dist-tag `latest`** — `npm run release -- --dist-tags`, puis `--dist-tags --publish`.
   npm pose `latest` à la **première** publication d'un paquet, quel que soit `--tag`, et ne le
   déplace plus : un paquet né en préversion sert donc éternellement sa toute première alpha à qui
   écrit `npm i <paquet>` sans nommer de canal. Le mode ne recale **jamais** un `latest` stable —
   c'est ce qui protège `nodefony@7.0.2`, dont un recalage servirait une préversion à la terre
   entière.

Les points 3 et 4 réclament tous deux le **code à deux facteurs**, depuis le poste : le trusted
publishing ne couvre que `publish`. `npm login` d'abord (`npm whoami` répond `E401` sans session),
puis la commande : le code est **demandé une fois** sur l'entrée standard (il ne traîne ni dans
l'historique du shell ni dans `ps`), et redemandé s'il expire en cours de lot. Répondre vide laisse
npm le réclamer une fois par paquet. `--otp <code>` reste accepté sans terminal, sans reprise possible.

> ⚠️ **`--otp` attend un code d'application d'authentification, et une clé de sécurité n'en produit
> aucun.** Sur npmjs.com, _Manage Two-Factor Authentication_ distingue les **security keys**
> (WebAuthn — une clé porte un NOM, souvent numérique, qu'on prend pour un code) de l'**authenticator
> app**, seule à rendre les six chiffres. Avec une clé seule, npm valide par le navigateur ; pour
> traiter un lot de trente paquets sans autant d'allers-retours, ajouter une application
> d'authentification à côté de la clé — les deux coexistent sur le même compte.

---

## Dépannage

| Symptôme                                                                       | Cause                                                                                                   |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `ENEEDAUTH` en CI                                                              | `id-token: write` manquant · npm < 11.5.1 · nom de workflow qui ne correspond pas · runner auto-hébergé |
| Le pack refuse : `.ai/symbols.json` absent                                     | fichier **généré et gitignoré** → `npm run generate-symbols`                                            |
| `CHANGELOG.md porte déjà une section « X »`                                    | normal : la préparation ne réécrit pas ce qui a été relu. Éditer à la main.                             |
| `N paquet(s) ne portent pas <version>`                                         | le tag a été posé avant le commit de release — refaire dans l'ordre                                     |
| Le smoke échoue sur `docker build`                                             | lire l'étape **nommée** qui a lâché : un scaffold muet envoie chercher la panne dans les tarballs       |
| `npm whoami` ne montre rien en CI                                              | attendu : il ne reflète **jamais** une authentification OIDC                                            |
| `npm outdated` annonce les paquets « en retard » après une publication réussie | le dist-tag `latest` est resté sur la préversion précédente → `npm run release -- --dist-tags`          |
| Podman : `HEALTHCHECK` disparu de l'image                                      | Podman construit en OCI, qui ne porte pas cette directive → `podman build --format docker`              |

## 📖 Lexique

| Terme                         | Ce que c'est                                                                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Tarball**                   | L'archive que npm publie et qu'un utilisateur reçoit à l'installation. Elle ne contient pas forcément ce que le dépôt montre.            |
| **Smoke test**                | Une installation réelle depuis les archives, dans un environnement neuf. C'est la seule preuve qui porte sur l'artefact **reçu**.        |
| **OIDC**                      | L'authentification de la forge auprès de npm sans jeton stocké : la forge prouve son identité, npm lui répond. Rien à faire fuiter.      |
| **Verrouillage** (_lockstep_) | Tous les paquets partent sur la même version, dans un ordre topologique — un paquet ne peut pas sortir avant ce dont il dépend.          |
| **Cran d'armement**           | Le geste explicite qui autorise la publication. Il existe parce qu'une version publiée est **brûlée** : npm ne connaît pas l'annulation. |

## ⚠️ Pièges

- **Une version publiée est définitive.** npm ne défait pas une publication ; on ne corrige qu'en
  publiant au-dessus. C'est ce qui justifie que chaque garde soit bloquante plutôt qu'avertissante.
- **Ce que le dépôt montre n'est pas ce que l'utilisateur reçoit.** Le champ `files`, le `exports`
  et le build décident du contenu réel de l'archive — d'où le smoke test sur les archives, jamais
  sur l'arbre de travail.
- **Il n'y a pas de transaction.** Si la publication s'arrête au huitième paquet, les
  sept premiers sont en ligne. L'ordre topologique limite les dégâts, il ne les annule pas.
- **`npm whoami` ne montre rien en publication OIDC**, et c'est normal : aucun jeton n'existe. Le
  lire comme un échec envoie chercher une panne inexistante.
- **Ce qui est vérifié avant de publier vit dans le code, pas dans le script** :
  `checkPackageDeps()` (`packageDeps.ts#checkPackageDeps`) refuse un import non déclaré, et
  `defineNodefonyRolldownConfig()` (`bundler/index.ts#defineNodefonyRolldownConfig`) décide ce que chaque paquet embarque,
  en s'appuyant sur `nodefonyExternalMatcher()` (`bundler/index.ts#nodefonyExternalMatcher`) pour trancher ce qui reste
  hors du bundle — une dépendance qui devait rester externe et se retrouve avalée casse à
  l'installation, pas ici.

## 🧪 Tests & couverture

Les chiffres exacts vivent dans la carte de l'aperçu, régénérée en comptant — jamais figés ici.

<!-- prettier-ignore -->
| Type | Où | Ce qui est prouvé |
| --- | --- | --- |
| Unitaires (chaîne) | `scripts/release/release-core.test.mjs` | l'ordre topologique, les métadonnées exigées, le figeage des références de version |
| Unitaires (image) | `scripts/release/image-gate.test.mjs` | la lecture des couches d'un `docker save` — dont un fichier qu'une couche suivante EFFACE, et les trois façons d'écrire un nom long |
| Unitaires (bundle) | `scripts/gates/check-externals.test.mjs` | la liste des dépendances laissées externes ne dérive pas des `peerDependencies` |
| Unitaires (surface) | `nodefony` `packageDeps.test.ts`, `clientSubpathSurface.types.test.ts` · `@nodefony/studio` `packageSurface.test.ts` | ce que chaque paquet déclare correspond à ce que son code importe |

> Ces contrôles s'exécutent **avant** la publication. La preuve d'après, celle qui porte sur
> l'artefact reçu, est le smoke test décrit plus haut — aucun test unitaire ne peut la remplacer.

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Guides](README.md) · [Toute la documentation](../index.md)
- 🤝 **Ce que la publication promet à vos utilisateurs** :
  [compatibilité et dépréciation](./compatibilite.md)
- 🏭 **Ce que la forge lance par ailleurs** : [`integration-continue.md`](./integration-continue.md)
- 📦 **Comment le TypeScript devient un paquet** :
  [architecture — build & bundling](../architecture/build-bundling.md)
- 📖 [Lexique général](../lexique.md) du framework.

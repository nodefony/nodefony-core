---
name: nodefony-release
metadata:
  version: 2.4.0
description: >
  Conduire une publication npm de Nodefony (N paquets verrouillés sur la même version) : quelle
  commande lancer, dans quel ordre, ce que chaque garde refuse, comment lire un échec. La chaîne
  appartient au PRODUIT (`npm run release`, `release:pack`, `release:smoke`) ; ce skill porte le
  raisonnement — une version publiée est BRÛLÉE, npm ne connaît pas la transaction, et ce qu'un
  dépôt voit de lui-même n'est pas ce qu'un installeur reçoit. À charger AVANT de publier ou de
  toucher à la surface publiée (`exports`, `files`, `peerDependencies`, gabarits d'application).
  Plan : `docs/release/nodefony-10.md`. Déclencheurs : "publier sur npm", "faire une release",
  "préparer la publication", "puis-je publier ?", "estampiller la version", "changelog de la
  release", "ordre de publication", "packager les paquets", "smoke test release", "tester
  l'installation depuis les tarballs", "est-ce que le paquet publié marche ?", "surface npm",
  "types publiés", "tarball", "trusted publishing", "ENEEDAUTH", "avant de publier".
---

# nodefony-release — conduire une publication qui ne se rattrape pas

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; l'historique vit dans
> `git log`, l'avancement dans **les tickets** (jalon `10.0.0`, empreinte hors ligne `.ai/BOARD.md`)
> et le périmètre dans `docs/release/nodefony-10.md`.
>
> 🔴 **Chaque release VERSE ici ce qu'elle a coûté à découvrir.** Une publication se joue quelques
> fois par an : ce qu'on a dû aller lire dans `release.mjs`, dans le guide ou dans `git log` pour
> savoir quoi taper sera intégralement reperdu d'ici la prochaine. Le test, en fin de publication :
> **qu'ai-je cherché qui n'était pas écrit ?** — la réponse s'ajoute à la section concernée, en une
> ou deux lignes, jamais en journal daté. Le skill doit converger vers « on l'ouvre, on exécute ».

Le dépôt ne voit pas sa propre surface publiée. Les paquets du cœur se lisent en **source** par la
condition d'export `"nodefony-source"` (déclarée dans les seuls tsconfigs du dépôt) pour éviter une
course au build ; l'installeur, lui, retient `types` → `.d.ts`. Le dépôt ne passe donc JAMAIS par
le chemin de l'installeur : tant qu'on ne dépaquette pas, rien ne dit que ce chemin tient. C'est pourquoi la chaîne existe : elle fabrique le tarball, l'installe **à neuf**, et
compile une application témoin contre lui.

## 1. La chaîne appartient au PRODUIT — ce skill n'exécute rien

Publier est un geste du dépôt, pas de l'agent. Les scripts vivent donc sous `scripts/release/`,
derrière les commandes npm qui font autorité :

<!-- prettier-ignore -->
| Commande | Ce qu'elle lance | Rôle |
| --- | --- | --- |
| `npm run release -- --version <v> --npm-tag <tag>` | `scripts/release/release.mjs` | PRÉPARE et REFUSE. Sans drapeau, ne touche aucun fichier |
| `npm run test:release` | `vitest run scripts/release/` | Le raisonnement pur, éprouvé sans publier |
| `npm run release:pack` | `scripts/release/pack-all.mjs` | Un tarball par publiable, manifeste tel quel |
| `npm run release:smoke [-- --scenario X]` | `scripts/release/smoke-docker.sh` | Installation VIERGE en conteneur |
| `npm run release:image-gate -- <image>` | `scripts/release/image-gate.mjs` | REFUSE une image porteuse d'un secret, couche par couche |
| `npm run release:compat` | `scripts/release/compat.mjs` | Client publié ↔ serveur courant, et l'inverse (socket). Job `compat`, dont `publier` dépend. Rupture face à une PRÉ-VERSION : acceptée et annoncée (à écrire au changelog) ; face à une STABLE : bloque. Sortie 2 = n'a pas pu installer la référence |
| `npm run release -- --version <v> --promouvoir` | `scripts/release/release.mjs` | Les gestes mécaniques entre l'estampille et le tag (un seul push). Ne tague jamais |
| `npm run release -- --deprecate [--publish]` | `scripts/release/release.mjs` | Les paquets historiques, APRÈS la publication |
| `npm run release -- --dist-tags [--publish]` | `scripts/release/release.mjs` | Le `latest` resté sur la préversion précédente, un canal (`alpha`) resté derrière un plus mûr (`beta`) |

Ce skill donne la méthode À UN AGENT : quoi lancer, ce que chaque refus signifie, où chercher
quand ça casse. Ce n'est pas la documentation du projet — celle-ci vit dans
[`docs/guides/publier-une-release.md`](../../../docs/guides/publier-une-release.md), écrite pour un
humain qui la lit avant de publier. Les deux disent la même chose à deux lecteurs différents ; ce
qui n'a qu'un seul lecteur possible — l'exécutable — n'est ni dans l'un ni dans l'autre.
**Ne jamais y remettre de script exécutable** — la chaîne de publication ne peut pas dépendre de
l'outillage d'agent, qui se réorganise pour d'autres raisons qu'elle. Le cycle a existé
(`release.mjs` appelait un script du skill, qui réimportait le cœur du produit) ; il est coupé.

| Besoin                                                   | Où                                                                                  |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Conduire la publication, lire un échec                   | **ce skill**                                                                        |
| **Une page à faire LIRE à un humain**                    | [`docs/guides/publier-une-release.md`](../../../docs/guides/publier-une-release.md) |
| Savoir QUOI publier et dans quel ordre (plan de version) | `docs/release/nodefony-10.md`                                                       |
| Dérive `external` du bundler ↔ `peerDependencies`        | `nodefony-check-externals`                                                          |
| Créer ou restructurer un paquet                          | `nodefony-create-module`                                                            |
| Mesurer la performance de ce qui est publié              | `nodefony-load-test`                                                                |

## 2. Ce qui rend une release différente de tout autre geste

Elle est **irréversible**. `npm unpublish` n'est ouvert que **72 heures**, et seulement si personne
n'en dépend — politique adoptée après `left-pad` (2016). Une version publiée par erreur est brûlée.

En lockstep, c'est pire : tous les paquets partent en séquence et **npm ne connaît pas la
transaction**. Un échec au huitième laisse sept paquets en ligne qui référencent sept absents.
**Le lot se reprend à la MÊME version** : relancer la même commande (ou le job de la forge) compare,
avant le premier `publish`, l'empreinte `dist.integrity` de chaque paquet en ligne à celle du tarball
local (`planDeReprise`) — identique, il est sauté ; différente, TOUT le lot est refusé. Une version
n'est brûlée que si un paquet déjà en ligne doit CHANGER : la reprise se fait alors en version
suivante **pour tout le lot**. Sur la forge, relancer = `gh run rerun <id> --failed` (même tag,
même commit) : la répétition du job tient un lot PARTIELLEMENT en ligne pour une reprise
(`verdictVersionsOccupees`), et la garde d'accueil tolère un canal qui sert déjà la version en
cours (`--en-cours`). Si la cause exige un correctif de la chaîne, le tag se DÉPLACE sur le commit
corrigé (`git tag -f` + `git push -f`, CI verte d'abord) : le build est déterministe, les paquets
en ligne restent identiques à l'octet et sont sautés — le constater avant de déplacer
(`release:pack`, empreinte `sha512` locale contre `npm view <p>@<v> dist.integrity`). D'où la règle qui structure toute la chaîne : _tout ce qui peut être
vérifié l'est AVANT le premier `publish`, jamais entre deux._

**La mise en attente npm (_staged publishing_) est ÉCARTÉE** (#312) — ne pas la reproposer sans fait
nouveau. Elle coûte une approbation à deux facteurs PAR PAQUET par publication (aucune approbation groupée),
déplace le geste irréversible de la forge vers le poste, fige le dist-tag au moment de la mise en
attente, et couvre un risque — le lot coupé en route — que la reprise à version égale couvre déjà.
Le fait qui rouvrirait la question : une approbation GROUPÉE côté npm.

### Le tag est la CAUSE, pas la conséquence

`release.mjs` estampille, écrit un brouillon de changelog et empaquette. Il **ne pose pas le tag** :
c'est le tag `v<version>` poussé à la main qui déclenche la publication (filtre `v[1-9][0-9]+.*` :
toute majeure, aucune écrite en dur — gardé par `release-workflow.test.mjs`). Inverser les deux enlève à
l'auteur le seul point où il relit ce qui sortira sous son nom.

**Ce que le tag déclenche, dans l'ordre** (`release.yml`) : `epreuve` (les scénarios de smoke
en matrice), `compat` (socket publiée ↔ courante) **et** `garde-main` en parallèle → `publier` (tous les paquets, par OIDC) → `vitrine` · `image` → `annonce`, qui crée la
Release GitHub — `--prerelease` déduit de semver —, y **joint le site de la version**
(`site-<v>.tar.gz`, rendu UNE fois depuis le tag : c'est lui que `/<v>/` servira pour toujours) **et
republie le site public** en appelant `pages.yml` sur `main`. Puis `bilan`, qui dit ce qui a été SAUTÉ. Compter une bonne dizaine de
minutes avant le premier `publish` : le smoke bâtit des conteneurs.

Le changelog est un **brouillon**, marqué comme tel dans le fichier. L'automate rassemble la
matière — sans lui on oublie des changements ; l'humain écrit — sans lui on publie un mur que
personne ne lit. _« Don't take the easy way out with full automation. This results in poor
changelogs, defeating their purpose. »_ (Common Changelog)

### Le vert qui compte est celui du commit TAGUÉ — pas celui de la branche

`garde-main` juge la CI **du commit que le tag désigne**, c'est-à-dire le commit d'estampille.
Il n'existe pas encore quand on pousse le travail : **attendre le vert de la branche avant
d'estampiller est donc une attente sur un commit qui ne sera jamais publié.** La faute a été
commise, et elle coûte un cycle de forge entier.

L'ordre juste est : estampiller → relire le changelog → `--promouvoir`, qui commite, fait
avancer la branche de publication (`push <branche>:main`, et **rien d'autre**) et attend le verdict
**sur ce commit-là**. La branche d'où l'on publie (`dev`, `release/x.y.x`) part dans la MÊME
poussée (`--atomic`) : en travail par PR, aucune autre poussée ne l'atteint, et une estampille restée
locale fait partir le cran suivant de manifestes périmés (`planDePromotion`). Une seule
attente, au seul endroit où elle prouve quelque chose. Ne pas retaper ces gestes à la main :
leur ORDRE est ce qui compte, et c'est précisément ce qu'une consigne écrite ne garantit pas.

**Forge rouge à la promotion — deux voies, la même commande ensuite.** Job instable →
`gh run rerun <id> --failed`, même commit. Vrai défaut → branche de travail et PR vers la branche
d'où l'on publie, JAMAIS un commit sur elle (la garde `commit-msg` le refuse). Puis relancer
`--promouvoir` : il rattrape SEUL la fusion de la PR (avance rapide, `appliquerSynchro`) et nomme les
commits arrivés APRÈS la relecture du changelog — leur ligne s'ajoute par la même voie, avant le
tag. Une tête détachée est refusée d'emblée.

### Le format est [Common Changelog](https://common-changelog.org/), pas Keep a Changelog

Keep a Changelog donne des CONSEILS ; Common Changelog pose des règles **normatives**, et ce sont
elles qui rendent le fichier exploitable par une machine autant que par un humain :

<!-- prettier-ignore -->
| Règle (MUST) | Forme | Ce que ça évite |
| --- | --- | --- |
| Titre de version | `## 10.0.0 - 2026-08-25` | Ni crochets ni tiret cadratin : un lecteur automatique attend cette forme exacte |
| Catégories | ensemble **fermé** `Changed · Added · Removed · Fixed`, dans **cet ordre** | Des sections inventées que rien ne sait lire |
| Entrée | **une** ligne, à l'impératif, **auto-descriptive** hors de sa catégorie | Une entrée extraite seule et devenue incompréhensible |
| Rupture | `- **Breaking:** …` ou `- **portée (breaking):** …`, **en tête** de sa catégorie | La seule information qui casse une production, noyée au milieu |
| Référence | `(sha)` en fin de ligne, une seule paire de parenthèses | Une affirmation invérifiable : plus moyen de remonter au code |
| Pas de section `Unreleased` | — | Une section dont les références ne peuvent pas encore exister |

**Les titres restent en anglais dans ce projet francophone** : ils sont l'ensemble fermé de la
spécification. Les traduire romprait la conformité — aucun outil ne reconnaîtrait « Ajouté » — sans
rien apporter à l'humain, qui lit les ENTRÉES, écrites en français.

**Ce qui n'entre PAS dans le changelog** : `docs`, `ci`, `chore`, `test`, `build`, `style`. La spec
demande d'écarter ce qui ne change rien pour celui qui met à jour. Le script les **compte et les
annonce** séparément des messages hors convention — confondre les deux enverrait chercher des
commits mal écrits qui n'existent pas.

**Le filtre porte aussi sur le PÉRIMÈTRE publié** (`perimetrePublie`, `release-core.mjs`) : un
commit dont aucun fichier n'atteint un installeur — ni `files` d'un paquet publiable, ni source
compilée dans `dist` (tests et réglages de build exclus) — est écarté et compté avec les autres.
L'outillage du dépôt, commité en `feat`/`fix` comme il se doit (`pilotage`, `devkit-bench`,
`release`…), ne remonte donc plus. Mesuré : alpha.3 rejouée 19 → 10 entrées ; alpha.9, 108 écartés
sur 175. **Ce qui reste à l'auteur** : les commits qui touchent un fichier publié sans rien changer
pour l'utilisateur. Le test, entrée par entrée : _décrit-elle quelque chose que l'utilisateur peut
ATTEINDRE depuis `exports` ?_ Un export ajouté puis retiré dans la même fenêtre n'a jamais été
publié — ni entrée, ni rupture (vérifier au `git log -S <symbole> -- <index.ts>`).

**Un ticket = un squash : le changelog lit son CORPS.** Le squash se DÉCLARE par le trailer
`Squash-Of: #N` que `pr-finish` écrit — jamais deviné à sa forme, qui prenait la prose de commits
ordinaires pour des entrées. Son sujet est le titre de la PR (souvent `chore(…)`), qui n'est une
entrée que s'il porte une rupture ; les entrées sont les lignes `- type(portée)!: …` en colonne 0 que
`pr-finish.mjs#squashMessage` écrit — une par commit de travail PUBLIÉ (même `perimetrePublie`,
jugé par commit), l'outillage partant dans un paragraphe indenté que le brouillon ne lit pas.
Antériorité : release-please (« multiple changes in a single commit »). La puce `* ` du squash par
défaut de GitHub n'est PAS lue : elle recopie tout, sans tri — mais la répétition NOMME ces squash
(`squashNonTries`), à relire à la main. Une rupture décrit son VOISIN, jamais une position : un pied
`  BREAKING CHANGE: …` indenté sous une ligne `- type: …` décrit ce changement-là (`pr-finish`
l'écrit ainsi, `!` posé sur la ligne) ; en colonne 0, le commit lui-même. Un `!` est une rupture
quel que soit le type, écrite sous « Changed » quand le type n'a pas de section
(`build(engines)!: Node 24`). D'où la règle : **toute PR se ferme par
`pr-finish`**, jamais par le bouton de fusion de GitHub.

Deux cas limites qui se tranchent en ouvrant le commit, jamais sur son sujet : un **renommage
d'identifiant** n'est une rupture que si le symbole est ré-exporté par l'`index.ts` (sinon il
n'appartient pas à la surface couverte, et n'a même pas d'entrée) ; un **retrait de dépendance** est
un `Removed` qui intéresse l'utilisateur, quel que soit le type du commit qui l'a fait.

### Pourquoi un mode `--publish` manuel, alors que la cible est l'OIDC

Le publieur de confiance se déclare dans les réglages d'un paquet **qui existe déjà**, et npm n'a
pas de « publieur en attente ». Un paquet jamais publié — un `@nodefony/*` NEUF ajouté au lot — ne
peut donc pas naître par ce chemin. Ce mode sert cette première fois, depuis le poste du mainteneur, avec le
code à deux facteurs et **sans qu'aucun jeton n'existe** — le vol de jeton de publication est le
vecteur d'`eslint-scope` (2018), d'`ua-parser-js` (2021) et du ver `Shai-Hulud` (2025), qui
moissonnait les jetons npm sur les exécuteurs d'intégration. Ordre complet et réglages npmjs.com :
`docs/release/nodefony-10.md` §7.3bis.

## 3. PRÉPARER — ce que `release.mjs` refuse, et ce que chaque refus évite

```bash
npm run release -- --version 10.0.0-alpha.6 --npm-tag alpha                 # RÉPÉTITION (défaut)
npm run release -- --version 10.0.0-alpha.6 --npm-tag alpha --write         # estampille + changelog
npm run release -- --version 10.0.0-alpha.6 --npm-tag alpha --write --pack  # + tarballs
npm run release -- --version 10.0.0 --publish                               # publication MANUELLE
```

**Ne pas chercher quelle `--from` passer** — c'est du temps dépensé pour rien, et ça s'est
reperdu deux fois. Sans elle, la borne du changelog est le **dernier tag `v[0-9]*`**, donc la
publication précédente : la seule borne juste. Elle ne se passe que pour remonter AILLEURS (une
borne manquée, le premier commit d'une majeure). Le drapeau qui compte est **`--npm-tag`** : son
absence sur une préversion fait échouer la garde — et sans la garde, npm publierait sous `latest`.

### Deux branches, et le produit dit laquelle — ne pas recopier sa séquence ici

Deux constantes de `release.mjs`, toutes deux à `main` par défaut : **`BRANCHE_ATTENDUE`**
(`--branch`) dit d'où l'on PRÉPARE, **`BRANCHE_PUBLICATION`** (`--publish-branch`) quelle branche
PORTE les publications. Sur ce dépôt, `main` n'avance QU'AUX publications : préparer depuis `dev`
est donc le cas normal, publier depuis `dev` ne l'est pas.

**La répétition le DIT maintenant, et c'est le produit qui le dit.** Lancée hors de la branche de
publication, elle rend l'avis avant tout geste — « HEAD « dev » n'appartient PAS à « main »
(N commits d'avance) » — avec le geste exact, depuis cette branche : `--write`, puis `--promouvoir`,
qui pousse `<branche>:main` en avance rapide (jamais `git checkout main`, qui sautait la poussée de
la branche publiée).
C'est un avis, pas un refus : préparer d'ici est légitime, le découvrir après avoir estampillé
tous les manifestes ne l'est pas. Auparavant les deux gardes ne parlaient qu'au moment d'AGIR, si
bien qu'une répétition sur `dev` rendait un rapport tout vert et laissait croire la publication
prête (`avisDeBranche`, éprouvée dans `release-core.test.mjs`).

**Donc : lire sa sortie, ne pas réciter une séquence apprise.** Une recette recopiée ici vieillirait
sans bruit au prochain changement de branches. Et n'ancrer sur aucun numéro de ligne : les deux qui
vivaient ici pointaient, l'une le code à deux facteurs, l'autre la pose d'un dist-tag. Un nom de
constante, lui, se retrouve au `grep`.

<!-- prettier-ignore -->
| Garde | Ce qu'elle évite |
| --- | --- |
| **L'accueil annonce ce que npm SERT** (`accueil-gate.mjs`, 1ʳᵉ ligne de la sortie) | publier un cran de plus sur une page restée au cran précédent. Vécu : README et AGENTS.md ont annoncé l'`alpha.4` pendant que le registre servait l'`alpha.5` — l'accueil était la SEULE surface en retard, les quinze manifestes étant déjà à jour. L'étape 6 du « RESTE À FAIRE » le demandait pourtant : un rappel imprimé ne mord pas. **Et une capacité que rien n'appelle n'existe pas** : `--basculer` savait réécrire ces versions, mais aucun workflow ne le lançait — il n'était CITÉ que dans un message d'erreur, et la même dette est revenue à l'`alpha.8`. La bascule se fait désormais à l'**estampille**, AVANT l'empaquetage (`--en-cours <v> --basculer`) : le README d'un paquet part dans SON tarball, et basculer après publier a figé sur npm le README de la beta.7 annonçant la beta.6. La garde juge l'accueil contre l'état d'APRÈS publication (`--en-cours`) ; le commit tagué doit donc déjà annoncer la version. Ce qui reste refusé est ce qui demande une main — une commande sans `@canal`, une surface devenue muette, la PROSE d'un passage au cran beta ou stable |
| Version semver 2.0.0 valide | `01.2.3` accepté par une regex naïve, refusé par le registre au milieu du lot |
| **Préversion sans `--npm-tag`** | npm la publierait sous `latest` : tout `npm i` recevrait une bêta, et redéplacer le tag ne rattrape pas les installations parties |
| Arbre propre + branche attendue | du code en ligne qui n'existe dans AUCUN commit — plus personne ne peut auditer ce qui a été publié |
| npm ≥ 11.5.1, Node ≥ 22.14.0 | `ENEEDAUTH` au trusted publishing, dont le message n'évoque nulle part une version trop ancienne |
| `src/nodefony/.ai/symbols.json` présent | il est GÉNÉRÉ et **ignoré par git** : absent de tout checkout frais, alors que `files` le déclare. Trois passes hebdomadaires du banc de release sont restées rouges sur ce seul motif — `npm run generate-symbols` |
| Métadonnées (`repository`, `access`, `files`) | des défauts INVISIBLES dans le dépôt : npm ne valide rien à l'enregistrement du publieur de confiance, l'erreur ne sort qu'au `publish` |
| Version libre sur le registre — ou, en publication, déjà en ligne À L'IDENTIQUE (reprise) | découvrir la collision au huitième paquet ; ou reprendre à côté d'un paquet en ligne qui n'est pas celui qu'on a vérifié |
| Contenu des tarballs | un secret publié est public à la seconde où il est en ligne, bien avant la fenêtre de 72 h |
| **Contenu de l'image, par COUCHES** | la `10.0.0-alpha.4` a été publiée avec une clé privée TLS. Le contrôle lit `docker save`, jamais `docker export` : l'export rend l'arborescence APLATIE, où un `COPY secret` suivi d'un `RUN rm` ne laisse rien voir — alors que la couche reste lisible par qui télécharge. Il tourne **entre** le build et le push (`release.yml`) et après chaque `build_image` du smoke (les trois presets, donc trois `.dockerignore` rendus). Sortie **2** = il n'a pas pu regarder, ce qui refuse aussi |
| **Budgets du bundle client** (`size:check`, ADR-0007 D10), jugés AVANT la répétition | une répétition « tout vert » puis une estampille interrompue que la garde « arbre propre » ne laisse pas relancer (beta.7). Le gate tourne aussi en CI (job `checks`) : un dépassement se voit sur SON commit. Un dépassement se tranche par un amendement d'ADR, coût par lot mesuré sur les sources à chaque commit (`git archive` + même bundler), jamais par le seul chiffre |
| Répétition `--dry-run` sur **le lot entier** | la seule parade au lot partiel, puisque npm n'a pas de transaction |
| **La CI du commit tagué, exigée VERTE** (`garde-main`) | publier sur un rouge. Le tag et le push de la branche déclenchent des workflows SÉPARÉS qui s'ignorent : `release.yml` n'exerce que le build, le cœur du script et l'installation vierge — les suites unitaires et d'intégration, le typecheck, les gates et l'analyse de sécurité vivent dans les workflows de la BRANCHE. Liste d'EXCLUSIONS, jamais d'inclusions : un workflow neuf bloque par défaut. Zéro exécution vaut ROUGE — une garde qui passe quand elle ne sait rien ne garde rien |

L'inventaire des publiables vient de `npm query .workspace` filtré sur `private` — jamais d'une
liste écrite à la main, dont l'oubli serait silencieux. Les gestes de release le lisent par
`releasableWorkspaces` (`scripts/lib/workspaces.mjs`), qui REFUSE quand l'arbre installé ne décrit
plus les fichiers : `npm query` rend l'arbre INSTALLÉ, et un module ajouté sans `npm install`
partirait oublié du lot. En face, `release-core.test.mjs` porte la liste DÉCIDÉE, par noms : un
paquet qui entre ou sort de la surface publiée y est une ligne, jamais un compte.

**Un paquet NEUF ne naît pas de la forge** : le publieur de confiance ne se déclare que sur un
paquet qui existe. `verdictPaquetsNeufs` le refuse sur la forge avant le premier `publish` (en
répétition aussi) et donne les deux gestes du poste : le faire naître à la dernière version
publiée du lot (`release:pack` puis `npm publish <tarball> --tag <canal> --access public`), ou
publier toute la version d'ici (`--publish`). Puis npmjs.com → Trusted Publisher : workflow
`release.yml`, environnement VIDE (le workflow n'en déclare aucun), publication directe autorisée,
dist-tags NON (ils se recalent du poste) ; Publishing access → 2FA, jetons refusés.

**Un paquet NÉ DU POSTE a le même défaut, et lui EXISTE** : publié une fois à la main, il passe
`verdictPaquetsNeufs`, et la forge rend `E404` sur son `PUT` au milieu du lot si son publieur de
confiance n'a jamais été déclaré. Un `--dry-run` ne vérifie PAS le droit de publier.
`verdictPublieurDeConfiance` l'annonce en répétition : auteur (`_npmUser`) de la dernière version
du canal ≠ `GitHub Actions <npm-oidc-no-reply@github.com>`. C'est un indice, pas une preuve (npm
ne laisse pas lire la déclaration sans connexion) : à l'alerte, déclarer AVANT le tag — et **moins
de 2 jours avant** : une déclaration que la forge n'a pas validée sous 2 jours EXPIRE (« Pending
validation » sur npmjs.com) et ne se modifie plus. Réserver un nom des semaines à l'avance est
possible, y déclarer le publieur de confiance ne l'est pas. Constat : `npm trust list <paquet>`,
dans le terminal de l'auteur (2FA) ; elle a mis du temps à montrer une déclaration fraîche.

**Le raisonnement est PUR, et c'est ce qui le rend éprouvable.** Une release ne se répète pas : ce
qui DÉCIDE vit donc hors des entrées-sorties, dans `scripts/release/release-core.mjs` — validation
de version, analyse des messages de commit, ordre topologique, audit des métadonnées, rendu et
fusion du changelog, détection de contenu suspect. `release.mjs` n'est que l'accès au monde (git,
npm, le disque). Le verdict d'existence d'un chemin est **injecté**, si bien qu'on éprouve
« répertoire déclaré mais absent » sans le fabriquer.

`pack-all.mjs` **appelle** `auditerMetadonnees` du même cœur : une seule implémentation de la
règle, deux points d'entrée — le pack doit refuser tout seul, car il s'utilise sans `release.mjs`.

### Ce que la chaîne ne fait PAS — à faire à la main, dans cet ordre

Payé à la `10.0.0-beta.1`, chaque ligne une fois :

- **Le commit du job `accueil` sur `main` s'intègre SEUL** (`verdictDeBranchePublication`) à
  l'estampille et à la promotion : avance rapide, sinon commit de fusion — la garde `commit-msg`
  l'admet, puisqu'il n'intègre que de l'historique publié (`mergeHeadsArePublished`). À la main
  seulement si la fusion entre en CONFLIT : le script s'arrête, arbre intact, et rend la commande.
- **Changement de CANAL (alpha → beta → stable) : prose à la main, AVANT d'estampiller** — la
  répétition (`--anticiper`) la refuse, et une page restée sur `@beta` partirait dans le tarball
  de la stable. `accueil-gate --basculer`
  porte les versions d'un cran à l'autre, jamais la phrase. README, `AGENTS.md`, `SECURITY.md`,
  `docker/hub-overview.md`, README de `nodefony` et `create-nodefony` — dans `dev`, commités
  avant `--write` (#47). Simuler le jour J sans réseau :
  `node scripts/release/accueil-gate.mjs --dist-tags '<tags du jour>' --en-cours 10.0.0 --anticiper`.
- **Après le tag : `npm run release -- --dist-tags --publish`** depuis le poste (2FA) — le
  `latest` d'un paquet né en préversion reste sur son premier cran, et un canal moins mûr
  (`alpha`) reste derrière celui qu'on vient de publier.
- **`docs/performance/data/<version>.json` n'est jamais remesuré par la forge** : vérifier que sa
  `provenance.headCommit` décrit encore le code publié, sinon campagne de nuit
  (`nodefony-load-test`, `perf-campaign.sh`).
- **Un titre `##` ajouté ou renommé dans le README racine casse le workflow Site** : la page
  d'accueil exige que chaque section soit classée `README_DOUBLONS` ou `README_GARDES`
  (`scripts/site/readme-html.mjs`), et la répétition ne le voit pas. Toucher au README dans la
  fenêtre d'une release → `node scripts/site/build-site.mjs --out tmp/sites/<nom> --channel
published` AVANT `--promouvoir`. Sinon le commit d'estampille rougit, et le tag vise un commit
  de correctif : un cycle de forge de plus.
- **Le README du paquet `nodefony` se DÉRIVE du README racine** (seule référence) : en-tête
  remplacé par l'encart « ce paquet est le cœur » + `npm install nodefony@beta`, pas de
  `git clone`, liens relatifs passés en absolu (npmjs.com n'en résout aucun), partie « API du
  cœur » gardée. Aucun concurrent nommé dans la copie du paquet — le racine seul les nomme.

**Réécrire le brouillon de changelog** — la matière tient en deux commandes, pas en une lecture
de `git log` : `git log -1 --format=%b <sha>` sur chaque commit `!` (le geste de migration y est
écrit, souvent sous `RUPTURE :` ou `BREAKING CHANGE:`), et `npm run release:api-diff -- --from
<précédente> --details` pour rattacher chaque « membre requis ajouté » à son commit. Écarter les
correctifs d'une capacité NÉE dans la même fenêtre : jamais publiée, rien à corriger pour
l'utilisateur. Contrôle final : tout sha cité appartient à `v<précédente>..HEAD`.

Quatre lectures que le brouillon ne fait pas à ta place :

- **Un « membre requis ajouté » n'est une rupture que si l'UTILISATEUR implémente le type.**
  `api-diff` le classe `(breaking)` par défaut ; sur un objet que le framework PRODUIT et que
  l'utilisateur ne fait que lire (`SocketSnapshot`, rendu par `socketSnapshot()`), c'est un
  `Added`. Trancher en cherchant QUI construit la valeur (`rg 'SocketSnapshot' src/` : un
  constructeur du framework, aucun `implements` attendu côté application).
- **La date du titre est celle d'`--write`, en UTC** : estampillé avant minuit UTC et tagué
  après, le titre porte la veille. La corriger au jour de la publication en réécrivant le brouillon.

- **Une rupture de COMPORTEMENT peut voyager dans un `feat` sans `!`.** Le cas type : une
  section de config qui passe de `$loose` à `$strict` (une clé inconnue arrête désormais le
  boot). `api-diff` la montre comme « déclaration à relire » sur le schéma, et le CORPS du
  commit l'écrit (« Changement de comportement : … ») — lire le corps de chaque commit qui
  touche un `config.ts`, et l'écrire en `**Breaking:**` sous `Changed`.
- **`api-diff` lit le `dist` BRUT, pas le tarball** : des `import("…")` sans `.js` dans un
  `.d.ts` y apparaissent « modifiés » alors que le pack les rétablit (`fix-dts-extensions`).
  Trancher sur l'artefact reçu : `npm run release:pack`, puis lire le `.d.ts` dépaqueté —
  avec `rg --no-ignore`, car `tmp/` est ignoré par git et un `rg` nu n'y lit RIEN, sans erreur.

## 4. ÉPROUVER — l'installation vierge

```bash
npm run release:smoke                          # les trois scénarios
npm run release:smoke -- --scenario base       # un seul (docker build se paie en minutes)
npm run release:pack                           # les tarballs seuls
```

> **La forge le rejoue AVANT de publier** — `release.yml`, job `epreuve` (« Smoke — pack, install
> VIERGE, conteneur, arrêt gracieux »), dont dépend le job `publier`. Le lancer en local avant de
> taguer ne prouve donc rien de plus et coûte des minutes de `docker build` : le réserver au
> DIAGNOSTIC, quand la forge a déjà rougi et qu'on veut le rejouer vite.

`pack-all.mjs` empaquette chaque workspace non privé **sans réécrire les types** : il refuse un
`types` déclaré absent du disque, et `auditerMetadonnees` refuse en amont un `types` que `files`
n'emporte pas. Ne JAMAIS réintroduire de bascule au pack : le dépôt ne verrait plus l'état publié. `fix-dts-extensions.mjs` extensionne les specifiers relatifs des déclarations
(`node16`/`nodenext` l'exige) — appelé **depuis** le pack, pas à la main.
Les pages de `docs/` qu'une application ne sert pas (`publish: core|none`) sont retirées par
**négation de `files`** (manifeste restauré à l'octet près), puis cherchées dans le tarball
dépaqueté : une page restée = pack refusé (`doc-pages.mjs`, règle du cœur `readDocScope`).

**La PORTE D'ENTRÉE est éprouvée en premier.** `create-nodefony` est installé depuis SON tarball et
doit produire une application conforme : c'est le premier paquet qu'un inconnu exécute
(`npm create nodefony <app>`), et le seul qui ait remplacé le `npm i -g`. Sa dépendance `nodefony`
est épinglée sur une version encore absente du registre → `overrides` vers le tarball local. Ce que
cette étape NE prouve pas, et que rien ne peut prouver avant publication : la résolution depuis le
REGISTRE.

**Le décor du smoke est GÉNÉRÉ, pas copié.** Le paquet `nodefony` est installé depuis son tarball
dans un dossier jetable, et c'est CE binaire qui produit l'application témoin (`create app`, puis
`create controller` pour la route lente du drain). Deux conséquences qu'aucun autre gate ne donne :
les **gabarits** sont éprouvés tels qu'ils sont publiés — un fichier oublié dans `files` ne se voit
d'aucune autre façon —, et le smoke suit le générateur au lieu de dériver d'un dossier figé.

**Les étapes sont nommées**, et l'échec dit laquelle a lâché. Ce n'est pas du confort : un
`docker build` en échec parce que le scaffold a produit une app muette envoie chercher la panne
dans les tarballs. Les gardes posées après `create app` (Dockerfile présent, `CMD` en forme exec,
manifeste réécrit) sont là pour attribuer la faute au bon maillon.

### Les trois scénarios, et ce que chacun seul peut voir

<!-- prettier-ignore -->
| Scénario | Décor | Ce qu'il prouve |
| --- | --- | --- |
| `base` | `minimal`, sans front | Sondes `/readyz` `/livez`, **node en PID 1** constaté à l'exécution, requête en vol drainée pendant `docker stop`, sortie 0, `SHUTDOWN` journalisé |
| `front` | `minimal` + React | (a) `GET /` porte les tags `/_assets/…` du build · (b1) `public/dist` effacé **avec** vite → reconstruit au boot et ANNONCÉ · (b2) même absence dans l'image → le backend survit (l'API répond) |
| `studio` | `complete`, Studio `mandatory` | L'UI **pré-buildée** du paquet est servie : `/nodefony` 200 puis un asset **pris dans la page** en 200 — un 404 ici = `dist/frontend` absent du tarball |

`front` est le seul à booter **hors conteneur** (poste de dev, devDependencies présentes) : la
différence entre (b1) et (b2) EST le scénario. Le dépôt self-hosted ne peut voir ni l'un ni
l'autre — il a toujours vite sous la main. Le trou d'origine était une **page blanche muette** en
production, sans une ligne de journal.

Sur `studio`, l'URL de l'asset n'est jamais écrite à la main : elle est extraite de la page servie.
Une URL littérale deviendrait fausse au premier changement de nommage, et le test accuserait le
tarball pour un motif sans rapport.

Le scénario couvre les DEUX issues d'un front non construit : reconstruction annoncée quand la
chaîne d'outils est là (b1), et erreur NOMMÉE quand elle ne l'est pas, l'API restant vivante (b2).
La seconde a longtemps été inatteignable — Vite voyageait dans l'image de production via une
dépendance de pair optionnelle que `npm prune --omit=dev` conservait. Lire le verdict du script
plutôt que cette page : c'est lui qui dit ce qui a été exercé.

### Podman — compatible, sauf une perte SILENCIEUSE

Constaté (Podman 5.6, image générée telle quelle) : `podman build` sort en 0, `--mount=type=cache`
est accepté par Buildah, `/readyz` répond 200, `/api/hello` rend `pid: 1` (forme exec respectée), et
`podman stop -t 12` sort en 0 avec le drain journalisé.

⚠️ **`HEALTHCHECK` est retiré de l'image, sans erreur** — Podman construit en format **OCI**, or la
directive est une extension du format _Docker_ que la spec OCI ne porte pas :

```
warning: HEALTHCHECK is not supported for OCI image format and will be ignored
podman inspect <image> --format '{{.HealthCheck}}'   →  <nil>
```

Remède vérifié : `podman build --format docker`. Le gabarit généré porte l'avertissement — c'est là
qu'on le lit au moment utile.

⚠️ **`create controller` est IN-PROJECT** : il remonte au `nodefony.config.ts` le plus proche.
Lancé depuis la racine du dépôt, il écrirait DANS le dépôt — le script l'ancre dans l'app témoin
par un sous-shell.

## 5. Pièges

- **Ce que le dépôt exerce n'est jamais ce qui casse.** Six paquets ont publié pendant des semaines
  un `exports.types` vers un fichier absent du tarball : invisible ici, cassé pour tout installeur.
  La vérification, c'est `npm pack` puis lire le manifeste **dépaqueté** — jamais le `package.json`
  du dépôt.
- **`publishConfig.exports` n'est pas appliqué par npm** (c'est pnpm/yarn). Testé avant d'être
  proposé : le manifeste dépaqueté gardait le chemin source. Le remède est la condition
  `"nodefony-source"` + `customConditions` dans les tsconfigs du dépôt — un paquet neuf lu en source
  par un autre en a besoin des DEUX côtés.
- **Un import non déclaré ne casse rien ici et deux choses ailleurs** : le graphe de build perd son
  ordre, et l'installeur n'a pas la dépendance. Auditer les imports de **valeur**, pas seulement de
  types.
- **Un contournement documenté peut cacher une contrainte réelle** — vérifier avant de le retirer.
  Le `exports.types` vers la source ressemble à une paresse ; c'est l'anti-course de build.
- **`npm whoami` ne reflète JAMAIS une authentification OIDC** — ne pas s'en servir comme preuve
  que la chaîne de publication fonctionne.
- **Ce que la forge publie n'hérite d'aucune session npm.** Le trusted publishing ne couvre que
  `publish` ; tout le reste — `deprecate`, `dist-tag`, `access` — réclame sa propre authentification
  depuis le poste, avec le code à deux facteurs. Un plan qui les range « dans la même session que le
  publish » fait croire qu'ils partent avec le lot. Les deux modes qui les portent acceptent
  `--otp <code>` : sans lui, npm réclame le code une fois PAR PAQUET. **Et `--otp` attend un code
  d'application d'authentification** — une **security key** n'en produit aucun, npm valide alors par
  le navigateur. Le nom qu'on donne à une clé est souvent numérique : il se prend pour un code, et
  l'erreur qui suit ne parle ni de clé ni d'application.
- **npm pose `latest` à la PREMIÈRE publication, quel que soit `--tag`, et ne le déplace plus.** Un
  paquet né en préversion sert sa toute première alpha à qui écrit `npm i <paquet>`. Le symptôme
  n'est pas une erreur : c'est `npm outdated` qui annonce les paquets « en retard » APRÈS une
  publication réussie. `--dist-tags` le constate et le corrige ; il ne touche JAMAIS un `latest`
  stable. Même mode, même cause : `--tag beta` laisse `alpha` en place, et `@alpha` sert alors
  une version plus VIEILLE que `@beta` (vécu : alpha.9 sous beta.8) — le mode recale aussi un
  canal de préversion dépassé par un plus mûr (`canauxEnArriere`, précédence semver). La passe de publication fait le même constat, mais **à chaud seulement** — un constat qui
  ne se rejoue pas est un constat perdu, et c'est pourquoi le mode existe séparément.
- **`npm view <nom> --json` ENVELOPPE sa réponse dans un tableau** dès que le spécificateur peut
  correspondre à plusieurs versions. Lire `doc["dist-tags"]` dessus rend `undefined` en silence :
  le mode a annoncé « rien à recaler » sur quatorze paquets qui l'étaient tous. La lecture vit dans
  le cœur (`lireVueNpm`), éprouvée sur la forme réelle.
- **Chaque `git push` de ce dépôt rend ~300 à 500 Ko de sortie** : le hook `pre-push` bâtit les 26
  workspaces. Rien à corriger côté hook — c'est ce qui garde le cache honnête —, mais toute poussée
  se lance avec sa sortie REDIRIGÉE dans un fichier, dont on ne relit que le code de retour. Trois
  poussées sont la routine d'une release : la sortie non redirigée, elle, se paie à chaque tour
  suivant.
- **Le tag ne se pousse pas avec le commit.** Une poussée de branche réveille toute l'intégration
  continue ; la publication attend alors derrière les bancs. Le script le dit à la fin de
  `--write` — le suivre plutôt que d'enchaîner les deux poussées.
- **Un geste du poste qui réclame le second facteur se lance dans le terminal de l'auteur**, jamais
  par l'agent (`! npm dist-tag …`) : npm y affiche l'URL de validation puis sort en `EOTP`, sans
  attendre le navigateur. `--deprecate` et `--dist-tags --publish` constatent d'abord la session
  (`npm whoami`) ; une session expirée se rouvre par `npm login`.
- **Un 404 sur une ARCHIVE juste après `publier` est un cache NÉGATIF du CDN**, pas un
  paquet absent : `npm view` voit la version, l'URL nue du `.tgz` répond 404
  (`cache-control: max-age=300`), la même URL avec un paramètre de requête répond 200. Le
  404 est posé par n'importe quel lecteur venu pendant la fenêtre de publication (scanner du
  registre, premier install) — on ne l'empêche pas, on l'attend. Conduite : attendre que l'URL
  nue réponde 200 (≤ 5 min), puis `gh run rerun <id> --failed` — `publier`, vert, ne repart
  pas. L'attente du workflow sonde l'archive À L'ORIGINE (paramètre unique), PUIS l'URL nue :
  sonder l'origine seule laissait passer le 404 en cache.
- **`TLOG_CREATE_ENTRY_ERROR (409) an equivalent entry already exists` est un incident Sigstore,
  pas un défaut du lot.** Le journal de transparence a enregistré l'attestation trop lentement, le
  client npm a réessayé et s'est vu refuser son propre doublon. Le paquet qui tombe est quelconque
  (`framework`, puis `drizzle` à la passe suivante). Conduite : attendre que les paquets DÉJÀ
  publiés soient **visibles** (`npm view <p>@<v> version --prefer-online`, plusieurs minutes un
  soir chargé), puis `gh run rerun <id> --failed` — relancer pendant la propagation ferait
  republier ce qui est en ligne (refus npm). Chaque passe avance ; la 10.0.0 en a pris trois.
- **Un rendu de contrôle de l'accueil se fait sur les manifestes ESTAMPILLÉS**, jamais avant :
  `canalDeVersion` rend `"latest"` pour une stable (jamais `null`), et un rendu fait en
  préversion montre `@beta` sans pouvoir voir le cas stable. La règle unique est `PRERELEASE`
  (`readme-html.mjs`), qui exclut `latest`.
- **Ne JAMAIS relancer le job `image` après un push partiel** : il REBÂTIT, et un nouveau
  digest viendrait remplacer `<v>`, déjà tiré. Une étiquette manquante (`:beta` d'un dépôt) se
  pose par COPIE de l'index vérifié, depuis le poste :
  `docker buildx imagetools create -t ghcr.io/nodefony/nodefony:<canal> ghcr.io/nodefony/nodefony:<v>`,
  puis comparer les deux digests (`imagetools inspect`). GHCR exige un jeton à portée
  `write:packages` : `gh auth refresh -s write:packages` (code d'appareil affiché dans le
  TERMINAL, jamais envoyé ailleurs), PUIS `gh auth token | docker login ghcr.io -u <login>
--password-stdin` — Docker garde l'ancien jeton tant qu'on ne se reconnecte pas (403
  « does not match expected scopes »).
- **Sous `pipefail`, un lecteur qui sort tôt TUE son producteur en silence.** `docker …` dont le
  lecteur (`awk '{…; exit}'`, `head`, `grep -m`) a fermé le tuyau sort en **255 sans message** ;
  le script meurt. Course : vert sur le poste, rouge sur le runner. Lire TOUTE l'entrée
  (`awk '… END { print d }'`) ou protéger d'un `|| true` là où l'échec n'importe pas.
- **Une estampille rouge en forge : le job s'est ARRÊTÉ au premier échec.** Les étapes
  suivantes du même job n'ont jamais tourné sur ce commit : les rejouer en local, commandes
  lues dans le workflow, AVANT de relancer `--promouvoir` — sinon chaque gate muet coûte
  un cycle de forge de plus.
- **`attendre-ci.mjs --sha` exige le sha COMPLET** : l'API ne filtre `head_sha` que sur 40
  caractères, et un sha court ne trouvait « aucune exécution » sur un commit qui tournait. Le
  script le refuse désormais ; lui passer `$(git rev-parse <sha>)`.

## 6. Gate

Le smoke test **est** le gate : il échoue si l'installation vierge ne compile pas. Avant de le
lancer, `nodefony-check-externals` pour la dérive des dépendances déclarées. La forge le rejoue
chaque lundi (`release-smoke.yml`) — une passe hebdomadaire non lue est restée rouge trois
semaines : la lire fait partie du gate.

**Surface exportée — comparer deux builds** : `node .claude/skills/nodefony-release/scripts/compare-exports.mjs` compare ce que deux
builds exportent réellement, par **import réel dans des process isolés** — la seule méthode qui vaille
(compter les fichiers émis ment : chunks vides, granularité de tree-shaking). Sentinelle héritée de la
migration de bundler, à relancer dès qu'on touche à la chaîne de build ou à un `index.ts` public.
Son pendant pour les **types** : `compare-dts-exports.mjs <avant/> <après/> [fichier.d.ts…]` compare
deux arbres `dist/types` (copier celui d'avant AVANT d'éditer) par la lecture de `release:api-diff` —
exit 1 sur un export perdu ; membres retirés ou modifiés listés « à relire » (`--strict` les rend bloquants).

**Ruptures depuis la dernière publication** — outils du PRODUIT, dans `scripts/release/` :
`npm run release:api-diff -- [--from <version>] [--details]` compare les tarballs npm publiés
au `dist` local (sous-chemins, exports d'exécution, exports de types, membre par membre) et classe
chaque déclaration : ajout, ou à relire (membre retiré/modifié, membre requis ajouté à une
interface). `npm run release:types-rigor -- [--from <version>]` mesure la densité de `any`
des `.d.ts` publiés contre NestJS et Fastify. À lancer AVANT d'écrire le changelog d'une release :
chaque retrait qu'il nomme va sous `Removed`. **La stabilité décide de la rupture** : un retrait
dans un paquet `nodefony.stability: experimental`, ou sur un symbole ou un membre étiqueté
`@experimental` DANS LA VERSION DE RÉFÉRENCE, sort préfixé `(expérimental)`, annoncé mais jamais
`**Breaking:**` ni compté en rupture (ADR-0026 D11 ; étiquette lue sur le `.d.ts` publié par
`api-diff-core.mjs#readTypeSurface`, champ `types.experimental` du rapport). Ce qu'ils ne voient
pas : le COMPORTEMENT (code d'erreur, défaut inversé) — il se lit dans les commits `!`.

> Deux builds du même paquet chargés dans un seul process explosent sur les registres globaux
> (« entity déjà enregistrée ») : d'où l'isolation.

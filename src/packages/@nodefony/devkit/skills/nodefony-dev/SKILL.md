---
name: nodefony-dev
description: >
  Conduit une tâche de développement de bout en bout dans une application Nodefony — comprendre
  le code en place, choisir la bonne façade, générer plutôt qu'écrire à la main, retrouver la
  référence installée qu'une recherche ordinaire ne voit pas, puis prouver que c'est fait — et se
  charge AVANT la première modification, quelle que soit la tâche.
  Les gestes spécialisés ont leur propre skill (ressource REST, service, canal temps réel, garde
  de route, migration de schéma, écran vu au navigateur) ; celui-ci porte la conduite commune,
  les pièges du serveur et du front, et dit lequel prendre.
  Déclencheurs : "je veux ajouter une fonctionnalité", "comment on code dans ce framework",
  "par où je commence", "où est la doc de ça", "comment ça marche ici", "avant de coder",
  "est-ce que j'écris ça à la main", "comment vérifier que c'est bon", "mon changement
  est-il fini", "je ne trouve rien sur ce sujet", "ce n'est pas documenté", "je touche au
  frontend", "mon composant charge des données", "mon écran n'affiche rien".
metadata:
  version: 1.4.3
---

# nodefony-dev — développer dans cette application sans rien inventer

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; l'historique vit dans
> `git log`. Ce fichier n'a qu'UNE page en `references/` (`rapport-de-build.md`, un rapport qu'on
> lit quand le build le désigne) — et c'est une décision mesurée : sur 1020 transcripts d'agents lâchés dans une application générée, une page de
> `references/` a été ouverte **0 fois**, quand un script cité comme commande l'a été dans 80 %
> des cas. Ce qui doit atteindre un agent s'EXÉCUTE ou vit dans ce corps ; ce qu'on déporterait
> « pour alléger » n'atteindrait plus personne.

## Passer la main — TON PREMIER GESTE

🔴 **Ta tâche est dans cette table ? CHARGE ce skill MAINTENANT, avant d'écrire une ligne, avant
même d'ouvrir un fichier.** Ce n'est pas un conseil de lecture : c'est le premier geste de la
tâche. Reviens ici ensuite si tu en as encore besoin.

**Ce que coûte de ne pas le faire, mesuré au banc, six exécutions :** chaque agent qui a chargé le
skill de sa tâche a réussi ; **chacun de ceux qui ne l'ont pas chargé a échoué** — l'un en
cherchant la base de l'application au mauvais endroit puis en l'effaçant, l'autre en écrivant une
migration qu'il n'a jamais appliquée. Aucun ne manquait d'information : la table était sous leurs
yeux. Ils ont simplement continué sans elle.

Ces skills sont installés avec le framework et se chargent par leur nom. Chacun porte les pièges
de son geste, et ceux-là ne se devinent pas — ils se paient.

| Ce que tu t'apprêtes à faire                                              | Le skill                         |
| ------------------------------------------------------------------------- | -------------------------------- |
| Une ressource : table, validation, service, REST et WebSocket             | `nodefony-add-crud`              |
| Une logique métier réutilisable, hors de tout controller                  | `nodefony-add-service`           |
| Du temps réel : chat, canal, notification, jeu, sondes, tableau de bord   | `nodefony-add-realtime-channel`  |
| Du code qui tourne dans la PAGE : socket, noyau client, hooks, rôles      | `nodefony-client`                |
| Du son, une vidéo, un direct HLS, un MP4 — avec `@nodefony/media`         | `nodefony-media`                 |
| Afficher qui est en ligne, combien de présents, « en train d'écrire »     | `nodefony-add-realtime-presence` |
| Des octets en temps réel : image, audio, mesures binaires, CBOR           | `nodefony-add-realtime-binary`   |
| Exposer ou appeler un service gRPC                                        | `nodefony-add-grpc-service`      |
| Se connecter : /login, second facteur, retour après connexion, jeton      | `nodefony-authentication`        |
| Réserver une route ou une page à des rôles, ouvrir à un partenaire        | `nodefony-protect-route`         |
| Changer une entité déjà en base, ou déployer un schéma changé             | `nodefony-migrate-schema`        |
| Joindre quelqu'un : courriel, SMS, push, Slack, alerte d'astreinte        | `nodefony-notification`          |
| Mettre en production : image, conteneur, variables, santé, plusieurs pods | `nodefony-devops`                |
| Conclure quoi que ce soit d'un ÉCRAN — affichage, contraste, console      | `nodefony-browser`               |
| Quelque chose qui marchait ne marche plus : démarrage, 404, journal       | `nodefony-troubleshoot`          |
| Relire la sécurité de ton diff AVANT de commiter                          | `nodefony-security-review`       |
| Monter Nodefony de version, ou une montée qui a laissé des rouges         | `nodefony-upgrade`               |

Aucune ligne ne correspond ? Alors seulement, continue ici. Et si ta tâche est EXACTEMENT celle
d'un spécialiste, va droit à lui : il n'y a pas à passer par cette page d'abord.

`ls .agents/skills/` liste ceux que TON projet a reçus ; `npx nodefony upgrade` les remet à jour
après une montée de version. Ce sont des **pointeurs** : le contenu vit dans `node_modules` et
suit la version installée — les éditer ne servirait à rien.

## 1. La règle qui gouverne tout

**N'invente jamais du code Nodefony : génère-le, imite-le, vérifie-le.**

Ton `AGENTS.md` porte les trois actes et les tables qui vont avec — les générateurs, les
vérités du framework, les gates. **Ce skill ne les recopie pas** : une règle écrite à deux
endroits diverge au premier changement, et c'est alors la copie qu'on lit. Il porte ce qui n'y
tient pas : la **conduite** d'une tâche, les pièges qui coûtent une heure, et l'outil qui répond
à « où est-ce documenté ? ».

Le réflexe, avant d'écrire le moindre fichier : **un générateur le produit-il ?**
`npx nodefony create --help` liste ceux de TA version — la liste s'allonge, ta mémoire non.

## 2. Trouver la référence — ce que `rg` ne peut pas voir

C'est le trou le plus coûteux de ce framework, et il ne ressemble pas à un trou : **la
documentation est installée, complète, et invisible**. `rg "session"` lancé à la racine ne
descend pas dans `node_modules` (git l'ignore, `rg` le suit). Le sujet paraît absent alors qu'il
occupe quinze pages — mesuré sur une application générée : **70 pages, plus de 38 000 lignes**.

Conclure « ce n'est pas documenté » et réécrire à la main est l'erreur que ce script existe pour
empêcher :

```bash
D=node_modules/@nodefony/devkit/skills/nodefony-dev/scripts/docs.mjs

node $D session cookie          # les pages qui répondent — chemin, LIGNE, extrait
node $D --list                  # tout ce qui est installé, par module
node $D --open firewall         # le chemin d'une page, pour l'ouvrir
node $D upload --json           # pour rechaîner
```

Il ne stocke aucune documentation : il lit celle de TES paquets à l'exécution, et rend le chemin
**et la ligne**. Tu ouvres à l'endroit exact au lieu de relire une page entière. Classement par
titre, sujet, étiquettes puis corps — une ligne qui porte TOUS tes termes passe devant deux
lignes qui en portent un chacune ; les accents sont ignorés.

**Ses codes de sortie disent quoi faire**, et l'un d'eux compte plus que les autres :

| Code | Ce qu'il veut dire      | Le geste                                                      |
| ---: | ----------------------- | ------------------------------------------------------------- |
|    0 | trouvé                  | ouvrir le fichier à la ligne rendue                           |
|    1 | rien sur ces termes     | un seul mot, ou `--list` pour voir les sujets couverts        |
|   78 | **rien n'est installé** | `npm install` — ce n'est PAS « le sujet n'est pas documenté » |
|   64 | drapeau inconnu         | `--help`                                                      |

> 🔴 **`78` n'est pas une panne, c'est une information.** Un projet dont les dépendances ne sont
> pas installées n'a aucune documentation à lire. Le DIRE ; ne jamais réécrire de mémoire ce
> qu'on n'a pas pu lire.

Deux autres voies existent quand l'application **tourne** : l'outil MCP `nodefony_docs` (cherche
dans la doc chargée) et `nodefony_symbols` (rend la SIGNATURE réelle d'un symbole, que ce script
ne porte pas). Elles supposent un serveur démarré et la porte câblée (`npx nodefony ai:mcp`) ;
`docs.mjs`, lui, répond toujours.

## 3. Interroger l'application — elle répond mieux que ses sources

**Perdu ? La carte de visite dit qui répond, ce qui est chargé, où lire et quoi lancer :**

```bash
npx nodefony card                      # -j pour du JSON
```

Elle répond **toujours** — application pas encore construite, terminal sans aucune variable
d'environnement : elle ne lit que des fichiers. Elle le DIT alors (« modules installés », pas
« chargés ») et renvoie à `inspect modules` pour ce qui est vraiment monté.

**`rg` ou outil MCP ?** Question étroite, format connu (un motif, un fichier) → `rg`, bien moins
cher. Question ouverte sur l'application qui TOURNE (démarrage sain ? quelle route casse ?) →
`nodefony_check` (= `nodefony doctor`), `nodefony_observe` : un appel au lieu de plusieurs `rg`,
et des faits qu'aucun fichier ne porte.

```bash
npx nodefony inspect routes --json     # routes réelles (chemin MONTÉ, méthodes, controller)
npx nodefony inspect services --json   # services enregistrés, et le module qui les porte
npx nodefony inspect config --json     # config EFFECTIVE, et d'où vient chaque valeur
npx nodefony inspect schema http       # ce qu'on a le DROIT d'écrire : clés, type, défaut, description
npx nodefony inspect modules --json    # modules CHARGÉS — pas ceux que le manifeste déclare
npx nodefony inspect entities --json   # entités déclarées à l'ORM
npx nodefony inspect stores --json     # où sont RÉELLEMENT écrites les données (sessions, cache…)
npx nodefony inspect graph --json      # graphe des entités et de leurs relations
npx nodefony inspect realtime --json   # temps réel : canal → zone → serrure, portée de chaque nom
npx nodefony inspect memory            # mémoire : RSS, tas V8, zones (Linux) ; `memory modules` : fichiers par paquet
```

`inspect memory` d'un terminal mesure la commande elle-même ; le SERVEUR se lit par l'invite du Deck ou `nodefony_inspect` (MCP) — lecture : skill `nodefony-devops`, dimensionnement §6.

Ces commandes bootent l'application **sans ouvrir un seul port** et rendent exactement ce que sert
la console d'administration — même code, deux portes.

> **Ce que rend `inspect` ENGLOBE tes sources et les dépasse.** Les modules installés montent leurs
> propres routes : une application qui en définit une poignée en expose couramment plus d'une
> centaine. Un écart d'un ordre de grandeur entre tes fichiers et `inspect routes --json | jq
'length'` n'est PAS une anomalie de l'outil — c'est la différence entre ce que TU as écrit et ce
> que l'application MONTE.

**« Que fait cette classe, où est-elle définie, qu'étend-elle ? » — une commande, pas une fouille :**

```bash
npx nodefony symbols AbstractCrudService      # définition, TSDoc, parenté — en O(1)
npx nodefony symbols --module @nodefony/http  # toute la surface exportée d'un paquet
```

Le graphe symbolique de tout le framework est livré avec le paquet `nodefony` : la réponse ne
dépend ni d'un serveur, ni d'un build, ni de ta connexion. Celui de TON code (`.ai/symbols.json`),
`npm run dev` le tient à jour — ou `npx nodefony symbols --generate` ; les deux sont lus ensemble. Va y chercher un symbole AVANT d'ouvrir
un `.d.ts` — et avant, surtout, d'inventer une signature.

**Si la commande te résiste, répare l'APPEL — ne te rabats pas sur les sources.** C'est le réflexe
le plus cher, parce qu'il produit une réponse d'allure normale : un shell qui manque un outil
(`timeout` n'existe pas sur macOS), un `jq` mal formé, et l'on se replie sur ce qu'on sait lire.
Les fichiers répondront toujours quelque chose — mais pas à la question posée. Relance sans le
tube, puis remets ton filtre.

**Tu préfères des OUTILS à des commandes ?** Cette application les expose en Model Context Protocol
(`npx nodefony ai:mcp` écrit `.mcp.json`) — mêmes réponses, et tes propres modules peuvent publier
les leurs. La porte est une ROUTE : elle n'existe que serveur démarré, et un client qui la trouve
éteinte la marque en échec pour toute sa session — démarre l'application D'ABORD, ta session
ENSUITE. Aucun serveur ne peut tourner (CI, agent dans un runner) ? Ton client lance lui-même
`npx nodefony ai:stdio` et lui parle sur l'entrée et la sortie standard : mêmes outils, mais le
code du démarrage, sans rechargement à chaud ni trafic réel à mesurer. Tout le reste (déclarer un outil métier, le réserver à des scopes, l'autorisation OAuth) :
`node_modules/@nodefony/devkit/docs/index.md`.

**Une lecture que tu veux taper ET donner à ton agent** (« combien de commandes en attente ? ») ?
Une seule commande suffit, sans outil à écrire :

```bash
npx nodefony create command stock --module boutique --read-state   # boutique:stock → outil boutique_stock
```

Ce que sa méthode `readState()` rend sert à la fois le terminal, l'invite de `nodefony development`
et l'outil MCP. `readState()` ne fait que LIRE : l'outil est annoncé « lecture seule » et un agent
l'appelle sans demander. Ce qui ÉCRIT s'écrit en outil, avec son propre scope. Sur une porte protégée
l'outil exige `admin:read`, ou ce que tu déclares (`agentTool: { scopes: [...] }`) — un scope à toi
n'existe que dans un jeton : l'outil disparaît alors de la porte de développement ouverte.
`agentTool: false` ne le publie pas ; `openWorld: true` si la lecture interroge un service extérieur.

**Ta tâche est d'OFFRIR les outils de l'application à un agent** (« expose ceci par MCP ») ? Ce
n'est pas la porte ci-dessus, qui sert l'outillage en développement : c'est une porte de
l'APPLICATION, et elle se génère — n'écris pas le protocole à la main :

```bash
npx nodefony create controller mcp --kind mcp                  # porte locale : la machine seulement
npx nodefony create controller mcp --kind mcp --expose oauth   # production : jeton exigé (401 sans)
npx nodefony create controller mcp --kind mcp --expose mixte   # outils publics sans jeton, les autres réservés à un scope
```

Elle naît avec deux outils d'exemple (`nodefony/mcp/mcp-tools.ts`), sa définition
(`defineMcpGate`, `nodefony/mcp/mcp-gate.ts`) et son test. Ajoute tes outils à la LISTE de la
porte : elle publie ce qu'elle choisit, rien d'autre. Mode d'emploi :
`node_modules/@nodefony/ai/docs/mcp.md` § « Monter une porte ».

### L'environnement : ne devine JAMAIS, demande

```bash
npx nodefony env          # valeur EFFECTIVE de chaque variable, sa PROVENANCE
```

**Encadre toute modification de configuration par cette commande** : une fois AVANT, pour savoir ce
qui s'applique et d'où ça vient ; une fois APRÈS, pour prouver que ta valeur est celle qui gagne.
Lire `.env` toi-même donne un contenu ; ce que l'application voit dépend aussi du shell et de
`env.ts` — tu ne peux que le supposer, et une supposition fausse ne se voit qu'en production. La commande ne boote rien, donc
elle répond aussi quand l'application ne démarre plus.

**Deux fichiers** : `.env` = valeurs du POSTE (secrets de dev compris), **jamais commité** ;
`.env.example` = notice commitée, **jamais chargée**. `process.env` > `.env`, rien d'autre. La
production n'a **aucun** fichier (orchestrateur ; réglages non secrets dans `nodefony.config.ts`).
Un module n'a pas de `.env`. N'écris JAMAIS `.env.local` ni `.env.<mode>` : refusés au démarrage (78).

| Forme                                 | Ce que c'est                                         | Où c'est déclaré                                       |
| ------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| `NF_PORT=5151`                        | variable de l'APP, typée et validée                  | `env.ts` (`defineEnv`) — non déclarée = **sans effet** |
| `NF__HTTP__SERVERS__HTTPS__PORT=8443` | surcharge DIRECTE d'une clé de config d'un module    | rien à déclarer — double `__` = séparateur             |
| `NF_TOTP_KEY_FILE=/run/secrets/x`     | la même variable, lue depuis un fichier (secret K8s) | idem `NF_TOTP_KEY`                                     |

Une variable `NF_` mal orthographiée n'échoue pas : elle est **ignorée**, et le défaut s'applique en
silence. `npx nodefony env` est le seul endroit qui la montre, avec la correction probable.

## 4. Les commandes — demande la liste, ne la devine pas

```bash
npx nodefony --help              # TOUTES les commandes, celles des modules installés comprises
npx nodefony <commande> --help   # les options exactes de l'une d'elles
```

La liste **dépend des modules installés** : elle n'est pas la même d'une application à l'autre, et
elle s'allonge dès que tu en ajoutes un. C'est pour ça qu'elle se demande au lieu de se retenir.

**Toujours `npx`, jamais `nodefony` nu.** Le binaire vit dans les `node_modules` de CETTE
application : la forme nue rend un code 127 tant que rien n'est installé globalement. Une
installation globale existe (elle sert à créer une application HORS projet) et, dans un projet, elle
passe la main au binaire local — mais elle peut être plus ANCIENNE. `npx` prend la version que cette
application a choisie, sans dépendre de ce qui traîne sur la machine.

Celles qu'on n'invente pas, faute de savoir qu'elles existent :

- Mettre l'application derrière **nginx ou haproxy** — `npx nodefony proxy:generate <nginx|haproxy>`
- **Servir les fichiers statiques depuis un CDN** — `npx nodefony assets:publish [--clean]`
- **Certificat TLS de développement** — `npx nodefony http:certificates`
- **Dépendances en retard**, agrégées et non le brut de npm — `npx nodefony outdated`
- **Cohérence du projet** (classe non câblée, route qui répondra 404) — `npx nodefony doctor`
- **Plusieurs processus, un cœur chacun** — `npx nodefony production -w <n|auto>` · `NF_WORKERS`
- **Complétion au TAB** — `source <(nodefony completion zsh)`

Ce tableau ne remplace pas `--help` : lui seul connaît les modules de CETTE application, et il fait
foi le jour où les deux divergent.

## 5. Piloter le serveur — et l'ARRÊTER

```bash
npm run dev                              # développement : rechargement auto, Ctrl+C pour arrêter
npx nodefony development --no-watch      # développement SANS rechargement : un process, stable
npx nodefony status                      # que tourne-t-il ? ports, PID — ne boote rien
npx nodefony status --require-stopped    # précondition : 0 si rien ne tourne ici, 69 + geste sinon
npx nodefony stop                        # arrêt PROPRE de tout runtime de cette application
npx nodefony stop <nom|chemin>           # arrêter un AUTRE projet, sans changer de dossier
npx nodefony production --detach --wait   # boot réel en arrière-plan ; rend la main ports OUVERTS
```

**Déboguer** : en développement, les piles d'appels pointent vers les `.ts` de l'application (le
build de dev émet ses sourcemaps et le serveur les lit ; `npm run build`, lui, n'en émet pas — une
pile de production pointe vers `dist/`). Pour un point d'arrêt : `npm run debug` (= `nodefony debug` :
le mode développement, débogueur ouvert sur `127.0.0.1:9229`), puis `chrome://inspect` ou « Attach »
dans l'éditeur. `--inspect=<port>` change le port, `--inspect-brk` arrête avant le chargement de
l'application ; `nodefony development --inspect` fait la même chose. C'est le SERVEUR qui ouvre
l'inspecteur, et il le rouvre à chaque rechargement ; marche aussi avec `--no-watch`. ⚠️ Jamais `NODE_OPTIONS=--inspect` :
le premier process node de la chaîne (`npx`, `npm`) prend le port, et le serveur ne s'arrête jamais.

**Arrête ce que tu démarres.** Un serveur laissé derrière garde les ports : le run suivant échoue
sur une erreur qui ne parle jamais de lui (`EADDRINUSE`) — ou pire, un test interroge l'ANCIENNE
version du code. Et **jamais `… &`** : le processus reçoit SIGHUP et meurt ; tuer le PID du port ne
tue pas le superviseur, qui respawne.

**Ces commandes ne voient QUE cette application.** Plusieurs projets Nodefony peuvent tourner sur la
même machine ; `status` ne compte jamais les processus du voisin comme les tiens, il les NOMME dans
une table à part — et ce nom est ce que `stop` accepte. Donc « aucune instance » veut dire « aucune
À MOI », pas « rien ne tourne » ; et une cible que `stop` ne peut pas désigner sans ambiguïté est
REFUSÉE, avec un code de sortie non nul et rien d'arrêté — **lis ce code**, un refus ressemble
sinon à un succès.

**Le plein écran n'est pas pour toi — et il est le DÉFAUT sous macOS et Linux.** Il fige la barre
d'état en bas, capte le clavier et la souris (molette, PgUp/PgDn, Ctrl+C devient une touche) :
c'est un écran pour un humain. Il s'active dès que le terminal répond à une sonde, et un
pseudo-terminal (tmux, un outil qui t'en fournit un) y répond. Nodefony ne devine jamais qu'un
agent est aux commandes : si tu lances `development` toi-même, ajoute **toujours** `--no-ui`
(ou pose `NF_DEV_UI=0`), ou `--output plain` pour une sortie sans séquences d'écran.

**Pour faire tourner une suite contre un serveur, prends `--no-watch`.** Le mode développement
relance le serveur dès qu'un fichier bouge : pendant un run, le redémarrage coupe les connexions
sous les tests, et le rouge qui en sort accuse le code alors que le fautif est le décor.

**Relancer le serveur depuis l'application** : au terminal, `/restart` ; depuis le code,
`Nodefony.getKernel()?.supervisorLink.requestRestart()`, qui rend `false` hors développement. Le
framework ne livre AUCUNE route pour ce geste : si l'application veut un bouton, la route se pose
derrière SON pare-feu (`POST` + un rôle). Recette : `docs/kernel.md` du paquet `nodefony`.

**N'invente pas d'attente** : `--wait` ne rend la main qu'une fois les ports en écoute — un `sleep`
arbitraire est soit trop court (test rouge sans raison), soit du temps perdu à chaque exécution.

## 6. Conduire une tâche — la séquence, et ses points d'arrêt

1. **Demande à l'application, ne déduis pas du code** (§3). Une route lue dans un fichier peut
   n'être montée nulle part ; l'inverse aussi. **Un argument RESTREINT la réponse** — `inspect
routes auth` ne rend que les routes dont le chemin, le nom, le contrôleur, l'action, le module
   ou les méthodes portent `auth`. Ne tronque JAMAIS une sortie d'inspection (`| head`) pour la
   faire tenir : ce qu'on cherche est presque toujours dans la partie coupée — c'est ainsi qu'on
   conclut « le framework ne fournit pas ça » et qu'on le réécrit à la main.
2. **Cherche la référence** (§2) avant de choisir une façade. Le framework en a presque toujours
   une, et la contourner compile — c'est tout le piège.
3. **Génère.** Si un générateur couvre le besoin, lance-le et **imite sa sortie** pour le reste.
   `--dry-run` montre le plan et les diffs sans rien écrire ; un refus n'écrit jamais rien.
4. **Édite le moins possible**, et regroupe : toutes les modifications serveur d'une même
   fonctionnalité, PUIS un seul cycle de reconstruction. Le frontend passe en HMR, zéro
   redémarrage.
5. **Prouve.** `npm run verify` — une seule commande : types, style, mise en forme, build,
   tests, `.env.example`, câblage, dans cet ordre. Elle s'arrête au premier rouge, et
   **ce rouge est ta tâche suivante**. Il se CORRIGE, jamais ne se fait taire : aucun
   `eslint-disable`, `oxlint-disable`, `@ts-ignore` ni `@ts-expect-error` pour passer un gate.
   `doctor`, dernier maillon de `verify`, refuse une telle directive sans raison : `… -- raison`
   sur sa ligne, ou un `//` collé au-dessus (pas de ligne vide) ; l'exception reste listée.
   Le message porte le geste : `no-deprecated` nomme le remplaçant (Zod 4 : `z.email()`, pas
   `z.string().email()`) ; `return-await` dans un `try` veut `return await …`, sans quoi le
   rejet échappe au `catch`.

**Le point d'arrêt qu'on rate** : `npm test` seul ne prouve pas que ça compile — vitest
n'inspecte aucun type. Une application peut être verte et ne pas compiler.

**Éprouver une route HTTP sans serveur** — `@nodefony/framework/testing`. Le harnais démarre
TON application dans le process du test, sans port, et lui fait servir de vraies requêtes
HTTP/1.1 : routage, schémas, pare-feu, idempotence, plages d'octets — le pipeline de production.
`create controller --kind rest` génère déjà ce test (`tests/<route>-http.test.ts`) : pars de lui.

```ts
const app = await createHttpHarness({ externalServices: false }); // beforeAll — UN par fichier
const res = await app.request("GET", "/api/items/42");
expect(res.status).toBe(404);
await app.close(); // afterAll
```

- Il charge le **build** (`dist/`), comme le serveur : `npm run build` d'abord (`verify` le fait
  dans le bon ordre). Un `dist` absent ou périmé est refusé en le disant — jamais un 404 muet.
- `externalServices: false` : aucune connexion, stockages du framework en mémoire. Retire-le dès
  que l'action lit la base. Moteur de PRODUCTION : une zone exige une session → `signIn(id, mdp)`
  rend `cookie` + `x-csrf-token`, `csrfHeaders()` un anonyme ; `env: {…}` pose le décor
  (le test généré montre lequel). Jamais d'exception dans le pare-feu pour un test.
- Le test d'un module démarre l'application qui le charge (racine trouvée en remontant). ⚠️ Le
  `dist` du MODULE n'est pas contrôlé : rebâtis-le après l'avoir modifié.

### Le poids du modèle est un CHOIX, et il est mesuré

Si ton outil sait déléguer à des sous-agents : une tâche couverte par un **générateur** ne demande
pas un gros modèle — c'est le générateur qui porte le savoir. Mesuré sur ce framework, « ajoute une
ressource REST » rend le MÊME résultat en modèle léger et en modèle fort (mêmes contrôles verts,
écart d'étapes dans le bruit) pour **~3× moins cher**. À l'inverse, le socle SANS générateur (flux,
session, cycle de vie) fait échouer le modèle léger environ une fois sur deux.

Donc : **léger** pour appeler un générateur, inventorier, lire, vérifier un fait, appliquer un
patron ; **fort** pour écrire du socle sans générateur et pour arbitrer une architecture. Le test
qui tranche en une seconde : _la tâche a-t-elle une bonne réponse vérifiable ?_ Aucun nom de modèle
ici — ils changent tous les trimestres ; raisonne en poids.

## 7. Les pièges du serveur

Ceux qu'on pose en ÉCRIVANT. Ceux qu'on rencontre quand quelque chose qui marchait ne marche plus
— démarrage qui échoue, route en 404, refus inattendu, journal en erreur, tests rouges d'un coup —
ont leur skill, qui part du symptôme : **`nodefony-troubleshoot`**.

- **Une clé de configuration mal orthographiée ARRÊTE le démarrage** (code 78), en la nommant.
  `satisfies` sur un fragment extrait n'est pas décoratif pour autant : il te la signale à la
  compilation, au lieu du prochain démarrage.
- **La config d'un module est FIGÉE après le démarrage** : l'écrire lève `TypeError`. Une variante
  par requête = `overlayConfig()` (clés de la liste blanche du module), lue par `useConfig()`.
- **Tu lis une liste sans la BORNER.** Un `find` sans limite matérialise la table entière —
  indolore sur les quelques lignes du poste de développement, fatal sur les dizaines de milliers
  de la production. Le service d'une entité hérite `findPage({ limit })` — `limit` est OBLIGATOIRE,
  aucun défaut ne le pose pour toi : écris-le (`findPage({ limit: 25 })`).

### Ce qui tue le processus, pas la requête

- 🔴 **Une promesse lancée sans `await` porte TOUJOURS un `.catch()`.** Audit, courriel,
  notification, nettoyage différé : un rejet non capté ne casse pas la requête, il tue le
  **processus entier** — donc toutes les requêtes en vol, pas seulement la tienne.
- 🔴 **Un handler ne bloque jamais la boucle d'événements.** Aucune API `*Sync`
  (`readFileSync`, `pbkdf2Sync`, `zlib`, `child_process`), aucun `JSON.parse` sur un corps non
  borné, aucune expression régulière à quantificateurs imbriqués sur une entrée utilisateur.
  Au-delà d'une milliseconde de calcul, passe par `worker_threads` : un seul handler lourd
  bloque **tous** les clients, pas seulement celui qui l'a déclenché.
- **Un `PATCH` au corps vide se refuse en `400`.** Le laisser passer produit un `updateOne({})`,
  qui finit en `500 « No values to set »` — une erreur serveur pour une faute de client.

## 8. Données et fichiers — les façades qu'on ne recompose pas

- **Un cache ne remplace pas une base : ils se COMPLÈTENT.** Chaque adaptateur déclare les
  _stores_ qu'il sait tenir (`nodefony.stores` de son `package.json`) — `drizzle` et `mongoose` les
  huit, `redis` quatre (`session`, `tokens`, `passkeys`, `idempotency`) : un cache ne garde ni
  comptes ni journal d'audit. Ne promets jamais une parité qui n'existe pas — lis ce champ, et
  `npx nodefony inspect stores` dit où atterrit chaque donnée.
- **L'entrée d'une route se DÉCLARE — ne la valide pas à la main.** L'option `schema` d'un
  décorateur de route (`@Post("/posts", { schema: { params, query, body, headers } })`, un schéma Zod
  par partie) fait valider l'entrée AVANT l'action — **422** qui nomme chaque champ et sa partie, sur
  HTTP comme par la socket (`api.request`) — et l'action la reçoit typée en UN argument,
  `input: RouteInput<…>`. Une action à schéma ne prend **aucun** décorateur de paramètre (`@Body`,
  `@Query`…) : le mélange est refusé au démarrage, qui nomme la route. L'identité se lit par
  `this.user`. Un corps binaire arrive en octets (`Uint8Array`), un `text/*` en chaîne : un même
  `z.instanceof(Uint8Array)` vaut pour les deux portes. Doc : `node_modules/@nodefony/framework/docs/decorateurs.md`.
- **Les violations de contrainte sont DÉJÀ traduites en HTTP — ne les rattrape pas.** Un doublon
  sur une colonne unique ressort en **409**, une donnée qui viole le schéma Zod en **422**, chacun
  avec son corps JSON : le rendu d'erreur lit le code du pilote (`23505`, `ER_DUP_ENTRY`,
  `SQLITE_CONSTRAINT_UNIQUE`, `11000`) et le mappe, quel que soit le moteur. N'écris donc JAMAIS un
  `throw … 409` pour un identifiant déjà pris. Le vérifier toi-même d'abord (« existe-t-il ? » puis
  insertion) est plus lent ET **faux sous concurrence** : deux requêtes simultanées passent toutes
  les deux le test avant que l'une n'écrive. La contrainte de la base est le seul arbitre exact.
- **Un fichier ne se sert pas à la main.** Quatre façades : `this.renderMediaStream(file)` sert les
  **requêtes par plage** (`Range` → 206 + `Content-Range`, 416 hors plage), qu'exige un lecteur
  vidéo ou audio pour se déplacer ; `this.streamFile(file)` envoie le fichier ENTIER ;
  `this.renderFileDownload(file)` force le téléchargement ; `this.renderBytes(octets, headers)` sert
  des octets EN MÉMOIRE (segment HLS réassemblé, fichier produit à la volée) avec la même règle de
  plages, `HEAD` compris — `return await` dans un `try`. Un flux RELAYÉ (autre API, processus) :
  `this.renderStream(source, { headers })`, ou la `Response` d'un `fetch()` renvoyée telle quelle.
  Recomposer ça (`createReadStream`, `response.write`, une `Response` à la main) compile, passe les
  tests — et le client reçoit **200 avec un corps partiel** : un statut posé à la main n'atteint
  jamais la socket (le pipeline écrit statut et en-têtes à SON tour). Mesuré au banc. Le type MIME
  se déduit de l'extension (`.m3u8`, `.m4s` compris) : ne le passe pas à la main.
- **Un flux à haute fréquence noie le journal** (HLS : un manifeste et un segment par seconde et
  par spectateur ; un segment tenu en mémoire se sert par `renderBytes`, jamais recomposé). Retire SES chemins du journal, dans la config de l'application :
  `log: { requestLogger: { exclude: ["/hls"] } }` — `/hls` couvre `/hls/…`, jamais `/hlsx`,
  dans les trois formats. Seules les lectures RÉUSSIES de ces chemins se taisent : une erreur, un
  statut >= 400 ou une modification y restent écrits. Un test par requête, compilé au démarrage ;
  rien du tout sans `exclude`. Pour réduire TOUT le journal plutôt qu'un chemin :
  `requestLogger: { sampleRate: 10 }` (une lecture réussie sur dix) ou `nominal: "never"`. Doc
  `observabilite.md` § « Retirer un chemin bavard du journal ».
- **Un pod dont la base est en retard répond 503 sur `/readyz`** (jamais sur `/livez`) et reste
  hors du répartiteur : c'est voulu, ce n'est pas une panne. `npx nodefony orm:migrate:status` dit
  qui est en retard ; applique les migrations, les pods se mettent en service SEULS.
- **Une page qui doit lire `/readyz`** (écran d'attente) : `cors.readiness: { enabled: true }` dans
  la config de `@nodefony/security`, origines de `cors.origins`. Page en `file://` →
  `allowNullOrigin: true`, jamais `"null"` dans `origins`. Doc `servers.md` de `@nodefony/http`.

## 9. Les pièges du front

Ne concerne qu'une application qui a un frontend. Sauf mention, **vaut pour les quatre moteurs**
(React, Vue, Angular, Svelte) : le framework ne t'en impose aucun.

### Ce qui fuit, et ce qui s'injecte

- 🔴 **Toute donnée non maîtrisée se rend en nœud TEXTE.** Jamais `dangerouslySetInnerHTML`
  (React), `v-html` (Vue), `[innerHTML]` (Angular), `{@html}` (Svelte). Un Markdown se rend sans
  HTML brut.
- 🔴 **L'identité est un cookie `HttpOnly` que le navigateur joint seul.** Aucun jeton en
  `localStorage` ou `sessionStorage`, aucun en-tête `Authorization` écrit à la main. Un `401`
  est un ÉTAT (« pas connecté »), pas une erreur à journaliser.
- 🔴 **Le bundle front n'importe jamais un module serveur** — `@nodefony/http`,
  `@nodefony/security`, une entité ORM, `nodefony.config`, `.env`. Un type serveur passe par
  `import type` ou un miroir. Le test qui tranche : **si l'import tire un `node:*`, arrête-toi**
  — ce bundle est public.
- **Rien de secret ne part côté client.** Toute clé `VITE_*` est lue par le navigateur ; un
  `console.*` de données committé est une fuite. Le front AFFICHE ce qu'il reçoit — la rédaction
  des secrets est un travail de serveur.

### Charger des données sans casser l'écran

- **Un écran qui charge a quatre états EXCLUSIFS**, dans cet ordre de priorité : erreur (avec un
  « réessayer »), chargement (un squelette qui épouse la page), vide (qui dit POURQUOI), données.
  Un seul visible à la fois.
- **Tout chargement porte un jeton de génération** : une réponse arrivée après démontage, ou
  après un changement de paramètre, est IGNORÉE — sinon un écran affiche les données d'un autre.
  `loading` vaut `true` dès le montage, jamais après. Le framework ne fournit pas de hook de
  ressource : c'est à écrire, dans les quatre moteurs.
- **Au vrai changement de compte** (l'identifiant passe d'une valeur à une AUTRE), force
  `disconnect()` puis `connect()` sur la socket partagée et purge les caches propres à
  l'utilisateur. Jamais au démarrage ni au rechargement : tu couperais les requêtes en vol.

### Un écran qui se met à jour tout seul

Rien ne bouge sans cause (fixe l'écran 30 secondes), seuls `transform` et `opacity` s'animent,
et le minimum d'accessibilité se vérifie à l'œil. Les règles complètes, à relire AVANT d'écrire un
widget vivant → [`references/ecran-vivant.md`](references/ecran-vivant.md).

### Un Worker — calcul lourd, WebAssembly

- **Crée-le en MODULE, sous cette forme exacte** :
  `new Worker(new URL("./calcul.worker.ts", import.meta.url), { type: "module" })`. Vite ne
  repère et ne construit le Worker que si le `new URL(…, import.meta.url)` est écrit DANS le
  `new Worker(…)` ; une URL calculée ailleurs part telle quelle, non construite.
- **Le framework construit les Workers en module ES** (`worker.format: "es"` dans la config Vite
  qu'il génère) : un `await` de premier niveau — charger un `.wasm` au démarrage du Worker — et
  un `import()` dynamique y sont permis. N'emballe pas le démarrage dans une fonction `async`
  pour contourner un refus qui n'existe plus.
- Un Worker **classique** (sans `type: "module"`) casse dès qu'il importe quoi que ce soit :
  donne-lui `{ type: "module" }`. Ne touche pas au fichier `vite.config.generated.mjs` : il est
  réécrit à chaque démarrage.

### Le piège qui fait croire à un bug de code

- **Vite affirme qu'un export n'existe pas** (`does not provide an export named …`) alors qu'il
  est bien dans le source — typiquement après un nouveau sous-chemin `nodefony/*`, une dépendance
  ajoutée, ou un `git pull`. C'est son cache : `rm -rf node_modules/.vite`, puis relance. Ne
  purge pas sans raison, ça coûte 5 à 20 s de ré-optimisation.

## 10. Avant de dire « fait »

```bash
npm run verify        # types, style, mise en forme, build, tests, .env.example, câblage
npm run test:e2e      # boot réel + HTTP/WS — le gate LENT, hors `verify` ; tourne à côté du serveur de dev, sans l'arrêter
```

Ton application a un front ? `test:e2e` porte aussi `tests/front.e2e.test.ts` : la page
ouverte dans un VRAI navigateur, sur le bundle bâti (`openPage` de `nodefony/testing`). Une page
de plus = un `it` de plus, avec un texte que SEULE cette page affiche une fois montée — jamais un
texte de la coquille HTML, qui passerait sur une page vide. Le pilote se pose une fois, hors du
projet : `npx nodefony see --install`. Rouge « n'est jamais apparu » : lis les « Erreurs
JavaScript non rattrapées » qu'il cite — le plus souvent un composant qui lève au montage.

`doctor` rougit « Fraîcheur du build » quand une source est plus récente que `dist/` : ce
rouge dit VRAI — le runtime sert l'ancien code. Le geste dépend de qui tient le build, et le
message le nomme. Sous `nodefony development`, le build suit chaque modification : un rouge
qui PERSISTE veut dire un build en cours ou en échec — lis le terminal du serveur, ne lance pas
un `npm run build` à côté du sien. Sans serveur de développement, rebâtis avant de conclure ou
de déployer (`verify` le fait avant `doctor`).

Ton diff change ce que le build produit (taille, dépendance, build plus lent) ? Chaque build
écrit un rapport : lis [`references/rapport-de-build.md`](references/rapport-de-build.md) avant de
recalculer quoi que ce soit à la main.

Ton diff ajoute une route, une requête ou touche la sécurité ? Relis-le AVANT de commiter :
skill `nodefony-security-review` — un script y nomme, ligne par ligne, ce qu'un œil laisse passer.

Puis, en une phrase : **nomme ce que tu n'as PAS lancé.** Un vert ne couvre que le diff qui l'a
produit, et un banc sauté faute de son décor compte comme vert. Dire « e2e non lancé » coûte
cinq mots ; le taire coûte la confiance dans tout le reste.

Quatre règles de plus, chacune payée par une conclusion fausse qu'on a crue. Elles ne parlent
pas de ce framework en particulier — elles parlent de la façon dont une preuve se fabrique.

- 🔴 **Ta preuve porte sur l'artefact qu'on REÇOIT, pas sur ce que tu viens d'écrire.** Le
  runtime charge `dist/`, une image embarque ce que le `Dockerfile` a copié, un paquet publié
  contient ce que `files` laisse passer. Et avant de mesurer, vérifie que la transformation a
  bien EU LIEU (date, empreinte) : dans une chaîne `a && b && c`, un maillon qui échoue laisse
  mesurer l'ancienne version — et « prouver » qu'un correctif ne change rien.
- 🔴 **Un test que tu n'as jamais vu ROUGE ne prouve rien.** Écris-le, puis casse exprès ce
  qu'il garde : retire le correctif, débranche le câblage. S'il reste vert, il ne mesure pas ce
  que tu crois. Remets, et alors seulement crois-le. Un test écrit face au code déjà corrigé est
  complaisant par construction.
- **Un décor SALE fabrique des verdicts faux** : un serveur resté ouvert sur le port, une base
  jamais purgée, une variable d'environnement absente. Avant d'accuser ton code, qualifie le
  rouge sur un décor NEUF — sinon tu corriges un problème qui n'existe pas, et tu laisses
  intact celui qui existe.
- **Suspecte ton instrument avant de suspecter le code.** Une commande qui rend « 0 résultat »,
  un compteur à zéro, un journal vide : demande-toi d'abord si l'outil regarde au bon endroit.
  Une sortie tronquée, un filtre trop étroit, un chemin qui n'existe plus ne s'annoncent jamais
  — ils rendent un silence qui ressemble à une réponse.

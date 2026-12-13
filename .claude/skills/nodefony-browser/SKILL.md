---
name: nodefony-browser
metadata:
  version: 1.2.0
description: >
  Ouvre une page réelle dans un navigateur piloté pour la VOIR et la MESURER : contrastes
  calculés, WCAG par axe-core, Web Vitals, réseau, console, débordements, proportions sur
  l'écran choisi (téléphone émulé, bureau, grand écran) ; pilote aussi un socket depuis la page.
  Impose le thème clair ou sombre. Porte les pièges qui font conclure FAUX : mesurer avant que
  l'écran soit peuplé, viser le mauvais hôte, observer un autre bundle que celui qu'on a bâti.
  À charger AVANT de constater quoi que ce soit à l'écran.
  Déclencheurs : "regarde l'écran", "vérifie l'affichage", "est-ce que ça s'affiche ?",
  "lis la console", "erreurs JS ?", "mesure le contraste", "cette couleur est-elle lisible ?",
  "capture d'écran", "audit WCAG", "en mode clair", "en mode sombre", "quelles requêtes fait la
  page ?", "teste le websocket", "latence du socket ?", "rendu mobile", "faut-il défiler sur
  téléphone ?", "le bouton est-il visible sans défiler ?", "la carte est-elle bien
  proportionnée ?", "sur un grand écran".
---

# nodefony-browser — voir et MESURER une page

> **Maintenance** : vérité courante, jamais un journal. Éditer en place ; l'historique vit dans
> `git log`. Une leçon durable devient une règle d'une section, pas une entrée datée.

## 1. Quand m'utiliser / quand passer la main

**M'utiliser** dès qu'une question porte sur ce qu'un écran fait ou montre réellement :
constater qu'une page se monte, lire ses erreurs de console, mesurer un contraste ou une taille de
cible, vérifier qu'une application générée démarre, prendre une capture pour un rapport.

> 🔴 **Ne JAMAIS demander au développeur de jouer la sonde** (« recharge et dis-moi ce que dit la
> console »). Ce réflexe vient de la règle « pas de Chromium sur le poste », dont l'exception —
> un environnement isolé — **est précisément ce conteneur**. Le navigateur du développeur ne reste
> utile que pour juger le HMR, une animation ou un rendu fin.

> 🔴 **La sonde ne sait pas mesurer ce dont tu as besoin ? L'ÉTENDRE, jamais la contourner.**
> Un script Playwright jetable dans `tmp/scratch/` rend un chiffre une fois, sans tests, et casse au
> premier texte ambigu — vécu : une tournée de pages Keycloak plantée sur « Mot de passe oublié »
> présent deux fois, pendant que la sonde officielle, elle, savait déjà enchaîner un parcours
> (`NF_BROWSER_ACTIONS`). L'écran (`NF_BROWSER_VIEWPORT`) et la famille `pli` sont nés de ce
> contournement. Une mesure qui manque devient une option ou une famille des sondes du paquet
> (`src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/`), avec son test pur dans
> `devkit/tests/browser-probes.test.ts` — et elle sert alors aussi l'utilisateur d'une application.
> Avant d'écrire le moindre script : relire les options (`NF_BROWSER_*`, en-tête de `inspect.mjs`).

| Besoin                                                 | Skill                   |
| ------------------------------------------------------ | ----------------------- |
| Coder le front (isomorphisme, socket, HMR, data plane) | `nodefony-frontend-dev` |
| Coder un écran de la console d'administration          | `nodefony-studio-dev`   |
| Démarrer le serveur Nodefony                           | `nodefony-start-server` |
| Diagnostiquer un symptôme runtime côté serveur         | `nodefony-debug`        |
| Restituer des mesures à un humain (rapport)            | `nodefony-html-report`  |

## 2. Le décor — deux voies, la locale d'abord

```bash
# Sur le poste, DANS CE DÉPÔT — la sonde par son chemin
node src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs /nodefony/login "Connexion"

# Dans une APPLICATION (ce que fait l'utilisateur) — la commande, qui résout la sonde
npx nodefony see /connexion "Connexion"     # + --watch · --audit · --install
```

⚠️ **Les deux voies lancent le MÊME script.** La commande existe parce qu'une application n'a
pas de chemin à connaître : elle résout la sonde dans le paquet installé et NOMME ce qui manque.
Ici, dans le dépôt, le chemin direct reste le plus court — mais une recette écrite pour un
utilisateur s'écrit avec la commande, sinon elle lui demande de deviner une arborescence de
`node_modules`.

Les sondes **constatent** où elles s'exécutent (`/.dockerenv`) et en déduisent l'origine à joindre
et le dossier de sortie : `https://127.0.0.1:5152` et `tmp/browser/` en local. Prérequis :
`npm i -D playwright` — pair **optionnel**, dont l'absence s'annonce avec la commande à taper,
jamais par un « module introuvable ».

**Le navigateur n'est pas forcément à télécharger.** L'ordre essayé est `chromium` (celui du
pilote), puis `chrome`, puis `msedge` — les deux derniers étant ceux DÉJÀ posés sur la machine
(Edge est préinstallé sur tout Windows). `npx playwright install chromium` n'est nécessaire que si
aucun ne répond, et il écrit dans un cache utilisateur partagé, pas dans `node_modules`. Le champ
**`browserName`** de la sortie dit lequel a servi : deux mesures faites par des moteurs différents ne
se comparent pas. `NF_BROWSER_ENGINE` en impose un, sans repli.

> ⚠️ **`NF_BROWSER_ENGINE`, pas `NF_BROWSER_CHANNEL`.** Ce dernier existe déjà et désigne le CANAL
> d'un socket applicatif (`socket.mjs`). Le mot « canal » sert aux deux dans des mondes différents ;
> avoir réutilisé le nom a fait interpréter `nodefony:supervision` comme un navigateur, et le banc
> fonctionnel est tombé. Une collision de variable ne lève aucune erreur — elle change le sens.

```bash
# En conteneur — DERNIER RECOURS : mesure comparable (image épinglée) ou isolation exigée
docker compose -f docker/docker-compose.yml --profile browser up -d
docker ps --filter name=nodefony-browser --format '{{.Status}}'
```

> 🔴 **Le conteneur n'est pas la voie normale.** Playwright pilote un navigateur DÉJÀ présent sur le
> poste (`chromium`, sinon `chrome`, sinon `msedge`) : il n'y a le plus souvent rien à installer, et
> rien à démarrer. N'aller au conteneur que pour les trois raisons du tableau ci-dessous — et jamais
> par réflexe : la copie des sondes à chaque modification, `host.docker.internal`, les ports publiés
> et un certificat auto-signé que d'autres navigateurs pilotés refusent en font le chemin le plus
> long. Un navigateur MCP tiers n'est pas non plus la voie : il ne sait pas ignorer le certificat de
> développement.

Le conteneur `nodefony-browser` embarque Chromium et Playwright, est plafonné (2 CPU / 2 Go),
disparaît au `down`, et monte `tmp/browser/` du dépôt sur son `/output`.

**Laquelle prendre** — le conteneur n'est pas « la bonne façon », c'est un compromis :

<!-- prettier-ignore -->
| Ce qu'on fait | Voie | Pourquoi |
| --- | --- | --- |
| Corriger un écran, vérifier la correction, lire la console | **locale** | la boucle est bien plus courte — aucune copie entre deux essais (cette session en a payé sept) |
| **Comparer** une mesure dans le temps ou entre machines | **conteneur** | image épinglée par empreinte : même navigateur aujourd'hui et dans six mois. Un contraste ne bouge pas d'une version à l'autre — un Web Vital, si |
| **Intégration continue** | **conteneur** | un exécuteur sans interface graphique a déjà tout, et c'est le même décor qu'en local |
| Session authentifiée avec des identifiants **sensibles** | **conteneur** | le navigateur n'y voit ni le disque du poste ni son réseau local |
| Ne rien vouloir installer sur le poste | **conteneur** | l'image porte navigateur, pilote et bibliothèques système |

Le coût du conteneur, lui, se paie à CHAQUE tour de boucle : le démarrer, recopier les sondes après
chaque modification, joindre l'application par `host.docker.internal` (§4), publier les ports.

## 3. Voir ET mesurer — `inspect.mjs`

> 🔴 **Les sondes vivent dans le PAQUET**, pas ici :
> `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/`. Elles partent sur npm avec le
> devkit, et **un seul exemplaire** sert les deux publics — l'auteur du framework ici, l'utilisateur
> d'une application là-bas. C'est ce qui garantit qu'une sonde cassée se voit le jour même, chez
> quelqu'un qui peut la corriger. Ne pas en réintroduire une copie dans ce dossier.
>
> Corollaire : leurs défauts visent une application QUELCONQUE (page `/`, sondes `h1`/`body`, aucun
> chemin de connexion deviné). Pour Studio, ce sont les réglages ci-dessous qui rétablissent le
> décor — ils ne sont pas facultatifs.

Les scripts sont copiés dans le conteneur puis exécutés. Ils rendent un objet JSON sur la sortie
standard, et `inspect.mjs` écrit une capture horodatée dans `tmp/browser/`.

```bash
S=src/packages/@nodefony/devkit/skills/nodefony-browser/scripts

# une page publique
node $S/inspect.mjs /nodefony/login "Connexion"

# une page derrière authentification, avec des sondes de style
NF_BROWSER_LOGIN=/nodefony/login NF_BROWSER_USER=admin NF_BROWSER_PASSWORD=secret-de-dev-42 \
  NF_BROWSER_PROBES="menu actif=[class*='NavLink-root'][data-active]" \
  node $S/inspect.mjs /nodefony/supervision "Santé du framework"
```

> **Les identifiants du dépôt** : `admin` / `secret-de-dev-42` (`DEV_FIXTURE_PASSWORD` dans
> `nodefony/security/provisionUsers.ts`, surchargeable par `NF_ADMIN_PASSWORD`). Une application **générée** a le sien, tiré à sa création : `admin` / `xxxx-xxxx-xxxx` (`DEV_ADMIN_PASSWORD` dans
> SON `nodefony/security/provisionUsers.ts`, affiché sur son accueil de développement) — confondre les deux rend un `401` qu'on impute au
> parcours de connexion de la sonde.

<details><summary>La même chose en conteneur (dernier recours — voir le tableau ci-dessus)</summary>

```bash
docker cp src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/. nodefony-browser:/app/see-screen
docker exec nodefony-browser node /app/see-screen/inspect.mjs /nodefony/login "Connexion"
```

Le **`/.`** de la copie n'est pas décoratif : sans lui, une seconde copie imbrique un dossier de plus
au lieu de remplacer, et l'on relance une version périmée des sondes sans aucun message. Toute
variable se repasse en `-e`, et l'application se joint par `host.docker.internal` (§4).

</details>

Ce qu'il rend, et qu'une capture d'écran ne dit pas :

```json
{
  "url": "https://host.docker.internal:5152/nodefony/supervision",
  "theme": "dark",
  "lang": "fr",
  "title": "Nodefony Studio",
  "scripts": ["https://host.docker.internal:5173/@vite/client", "…/main.tsx"],
  "probes": [
    {
      "label": "menu actif",
      "text": "Supervision",
      "color": "rgb(255, 255, 255)",
      "background": "rgb(0, 87, 156)",
      "contrast": 7.39,
      "font": "16px",
      "wcag": "AAA",
      "size": "243×41"
    }
  ],
  "consoleErrors": [],
  "capture": "tmp/browser/nodefony-supervision-….png"
}
```

**Le contraste est calculé, pas estimé.** C'est ce qui permet de valider une correction de palette
sans attendre un audit complet — et de distinguer « ça me paraît lisible » de « 7,39:1, donc AAA ».
Le verdict `wcag` tient compte de la POLICE, car c'est elle qui décide du seuil : 3:1 pour un texte
large (≥ 24 px, ou ≥ 18,66 px en gras), 4,5:1 sinon. Un contraste rendu sans sa police ne conclut
rien.

`scripts` liste les fichiers réellement servis à la page — à comparer au `dist/frontend/index.html`
bâti quand on soupçonne d'observer une génération précédente (cf §5).

Options par variables d'environnement : `NF_BROWSER_BASE`, `NF_BROWSER_PAGE`, `NF_BROWSER_EXPECT`,
`NF_BROWSER_LOGIN`, `NF_BROWSER_USER`, `NF_BROWSER_PASSWORD`, `NF_BROWSER_PROBES`
(`libellé=sélecteur`, séparés par des virgules), `NF_BROWSER_ACTIONS`, `NF_BROWSER_FULLPAGE`.
Le détail vit dans l'en-tête du script.

### Un écran qui n'existe qu'après un GESTE — `NF_BROWSER_ACTIONS`

Certaines pages ne sont pas un état mais un **parcours** : le formulaire de `/nodefony/create`
n'affiche ses questions qu'après le choix d'un type, un menu ne s'ouvre qu'au survol, un panneau
qu'au second clic. Photographier sans agir fait conclure « le champ n'y est pas » alors qu'on ne
l'a jamais ouvert.

```bash
NF_BROWSER_LOGIN=/nodefony/login NF_BROWSER_USER=admin NF_BROWSER_PASSWORD=secret-de-dev-42 \
  NF_BROWSER_ACTIONS="app|voir:agent(s) de développement" \
  node $S/inspect.mjs /nodefony/create "Que voulez-vous créer"
```

🔴 **Le texte attendu (2ᵉ argument) se vérifie sur la page D'ARRIVÉE, AVANT les actions** — l'état
FINAL se vérifie par un `attendre:<texte>` en dernière action. Passer le texte de l'écran final
comme argument fait échouer la sonde avant tout geste (vécu : un parcours de connexion « en
panne » qui n'avait jamais été joué).

Grammaire : `verbe:cible[=valeur]`, séquence séparée par `|`, verbe facultatif (`clic` par défaut),
cible cherchée d'abord comme **texte visible** puis comme sélecteur CSS. Verbes : `clic` · `double`
· `droit` (clic droit) · `survol` · `saisir:Nom=mon-app` · `deposer:input[type=file]=tmp/scratch/a.png`
(joint un fichier, champ caché compris) · `touche:Enter` · `voir` · `defiler:600` · `molette:600`
· `attendre` (15 s au plus par action ; `NF_BROWSER_WAIT_MS=60000` pour un écran qui attend un modèle de langage) · `connecter:` (se connecte dans un AUTRE onglet, sans recharger la page — qui s'ouvre
alors anonyme : c'est le passage « sans session » → « avec session » qu'on observe).

- 🔴 **`voir` plutôt qu'un clic pour amener dans la vue** : sur un formulaire, le texte d'une
  question est un `label` — cliquer dessus COCHE la case qu'il décrit, et l'on observe un écran que
  l'observation a modifié.
- **`molette` n'est pas `defiler`** : `defiler` appelle `scrollBy` sur un conteneur
  choisi ; `molette:N` envoie une VRAIE molette là où est le pointeur (`survol:` avant).
  C'est le navigateur qui décide alors quoi faire défiler — seule façon de constater
  qu'une zone qui défile rend la main à la page une fois en bout. Un geste reste
  « accroché » au conteneur où il a commencé : enchaîner plusieurs `survol|molette`.
- ⚠️ **`defiler` n'est pas `NF_BROWSER_FULLPAGE=1`** : une application dont le contenu défile dans
  un conteneur interne (toute console à barre latérale fixe) ne GRANDIT pas — la capture « page
  entière » y rend exactement la fenêtre. Mesuré sur Studio.
- Une action dont la cible est introuvable **arrête la sonde** (code 65) en nommant la cible : une
  mesure faite sur un écran qu'on n'a pas ouvert est pire qu'aucune mesure.
  **`NF_BROWSER_LOGIN` n'a pas de défaut** — la sonde ne devine aucun écran de connexion, elle
  s'arrête (code 64) si on lui donne un identifiant sans chemin. Pour Studio : `/nodefony/login`.

### Les familles de sondes — `NF_BROWSER_FAMILIES`

Le socle ci-dessus sort toujours. Le reste s'active par famille, chacune rendant un **verdict**
(`OK`/`ALERTE`) et des données bornées — comptes et trois exemples, jamais l'inventaire :

```bash
docker exec -e "NF_BROWSER_FAMILIES=a11y,perf,reseau" \
  -e NF_BROWSER_LOGIN=/nodefony/login -e NF_BROWSER_USER=admin -e NF_BROWSER_PASSWORD=secret-de-dev-42 \
  nodefony-browser node /app/see-screen/inspect.mjs /nodefony/supervision "Santé du framework"
```

**`axe`** (audit WCAG complet par `axe-core` — une centaine de règles, dont le contraste de TOUT le
texte visible) · `a11y` (étiquettes, noms accessibles, hiérarchie des titres, cibles < 24 px, arbre
d'accessibilité) · `rendu` (débordement, hors-viewport, polices réellement chargées) · `reseau`
(échecs, ressources lourdes et lentes, octets transférés) · `perf` (TTFB, FCP, LCP, CLS, tâches
longues) · `stockage` (attributs des cookies, inventaire du Web Storage — **jamais les valeurs**) ·
`responsive` (le débordement rejoué à plusieurs largeurs) · `repos` (repeintes par seconde au repos, animations hors compositeur, fils occupés — GPU compris) · `notifications` (`src/packages/@nodefony/devkit/skills/nodefony-browser/references/sondes.md`). `toutes` active tout ; un nom inconnu est
**refusé** (code 64), jamais ignoré.

> 🔴 **Accessibilité : `axe`, et jamais un calcul maison.** Écrire soi-même une mesure de contraste
> paraît trivial et ne l'est pas — canaux en 0–1 des couleurs CSS modernes, fonds semi-transparents
> à composer, emoji peints par une police en couleurs. Mesuré dans ce dépôt : une sonde maison a
> rendu **41 faux positifs** qui masquaient **7 défauts réels**, dont celui qu'on cherchait.
> `axe-core` est le moteur qu'embarque Lighthouse pour ce volet. Il vient des dépendances du projet,
> donc en conteneur il faut le copier À PART :
> `docker cp node_modules/axe-core/axe.min.js nodefony-browser:/app/see-screen/axe.min.js` — sans
> quoi la famille s'annonce `INDISPONIBLE` plutôt que de rendre un verdict non mesuré.

### Choisir l'ÉCRAN — `NF_BROWSER_VIEWPORT`, et la famille `pli`

```bash
NF_BROWSER_VIEWPORT=mobile-court NF_BROWSER_FAMILIES=pli \
  node src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs "/login?skin=horizon" "Se connecter"
```

`mobile` · `mobile-court` (375 × 667, l'écran qui révèle un formulaire trop haut) · `tablette` ·
`bureau` (défaut) · `large` · `tres-large`, ou `LARGEURxHAUTEUR` ; sous 600 px, téléphone émulé
(tactile, densité 2). `pli` répond à « faut-il défiler pour AGIR ? » : le bouton principal face au
bas de l'écran, et la part de l'écran que prend le bloc qui le porte. Un pied de page sous le pli
n'est pas une alerte ; un bouton, si. Juger des proportions = la même page sur `mobile-court`,
`bureau` et `tres-large`, jamais sur un seul écran.

### Choisir le THÈME — un défaut n'existe souvent que dans l'un des deux

```bash
NF_BROWSER_COLOR_SCHEME=light NF_BROWSER_STORAGE="mantine-color-scheme-value=light" \
  NF_BROWSER_FAMILIES=axe \
  node src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs \
  /nodefony/documentation "Documentation"
```

`NF_BROWSER_COLOR_SCHEME` émule `prefers-color-scheme` (standard) ; `NF_BROWSER_STORAGE` pose la
clé de stockage quand l'application MÉMORISE le choix — ce qui est le cas de la console
d'administration, dont le thème ne suit alors plus la média query. Toujours **relire le champ
`theme`** de la sortie : c'est lui qui dit quel écran a réellement été mesuré.

Vécu ici : le libellé actif du menu de documentation était à **1,62:1** en clair et parfait en
sombre — invisible tant qu'on ne demandait pas explicitement le thème clair.

Une page à fondus au défilement (`/demo`) rend des contrastes FAUX hors de la vue (2,67:1 partout) :
`NF_BROWSER_REDUCED_MOTION=reduce` la mesure au repos.

**Avant de conclure sur un `ALERTE`, lis quand la famille se trompe** :
`src/packages/@nodefony/devkit/skills/nodefony-browser/references/sondes.md`. En mode développement,
`perf` et `reseau` mesurent Vite autant que l'application — un `ALERTE` y est attendu.

## 3 ter. Piloter le socket de bout en bout — `socket.mjs`

Le scénario s'exécute **dans la page**, donc avec les cookies et l'`Origin` réels : un client Node
« à côté » n'aurait ni l'un ni l'autre, et l'on croirait à un refus d'authentification là où il n'y
a qu'un décor faux. L'endpoint est **requis** — rien n'est deviné.

```bash
docker exec -e NF_BROWSER_PAGE=/nodefony/supervision \
  -e NF_BROWSER_LOGIN=/nodefony/login -e NF_BROWSER_USER=admin -e NF_BROWSER_PASSWORD=secret-de-dev-42 \
  -e NF_BROWSER_API=/nodefony/kernel/api/livez \
  nodefony-browser node /app/see-screen/socket.mjs /nodefony/studio/api/realtime
```

Il rend, étape par étape : l'accueil (canaux et méthodes annoncés, identité et rôles reçus),
l'abonnement et les poussées horodatées, une action RPC, la **latence médiane** aller-retour, le
pont `api.request`, et une reconnexion avec comparaison d'identité. Sur Studio, l'accueil annonce
six canaux (`nodefony:syslog`, `nodefony:supervision`, `nodefony:debugbar`, `nodefony:orm:health`,
`nodefony:orm:flow`, `nodefony:socket`).

**Prouver qu'un canal est bien PROTÉGÉ** — rejouer le même canal sous un compte qui n'y a pas
droit : le compte de fixture `user` (`ROLE_USER` seul) contre `nodefony:syslog`, qui exige
`ROLE_ADMIN`. L'abonnement rend alors `REFUSÉ` avec son motif (`forbidden`) au lieu de `SILENCIEUX` —
et c'est toute la différence entre « la protection mord » et « le canal ne pousse rien ». Le refus
d'une notification n'a aucun canal de réponse : sans cette notification dédiée, il serait invisible.

Grammaire des frames, verdicts (dont `SILENCIEUX`, qui ne veut **pas** dire cassé) et pièges :
`src/packages/@nodefony/devkit/skills/nodefony-browser/references/socket.md`.

## 3 quinquies. L'audit complet — `audit.mjs` (Lighthouse par le port CDP)

Les cinq catégories de Lighthouse sur une page **authentifiée** — dont
**`agentic-browsing`**, qui note ce qu'un agent trouve en arrivant : arbre d'accessibilité,
stabilité visuelle, annotations **WebMCP** des formulaires, outils déclarés, `llms.txt`.

```bash
NF_BROWSER_LOGIN=/nodefony/login NF_BROWSER_USER=admin NF_BROWSER_PASSWORD=secret-de-dev-42 node src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/audit.mjs /nodefony/documentation
```

Mesuré sur ce dépôt (mode développement) : `accessibility` 93 · `best-practices` 100 · `seo` 91 ·
**`agentic-browsing` 96** · `performance` 30. Les trois audits WebMCP et `llms-txt` sortent **sans
score** — le dépôt ne les implémente pas ; c'est une indication, pas un échec.

- **Le `performance` d'un serveur de développement ne veut rien dire** (modules servis un par un,
  sources non minifiées, rechargement à chaud). Ne le mesurer que sur une version bâtie.
- **Le `decor` est rendu avec les scores** (`desktop`/`mobile`, méthode de bridage) : sans lui, un
  chiffre de performance n'est rattachable à rien.
- **Pourquoi la session survit** : profil PERSISTANT + port de débogage, et `disableStorageReset`
  posé — sans ce dernier, Lighthouse VIDE le stockage avant de mesurer et audite l'écran de
  connexion sans le dire. C'est le piège central d'un audit derrière authentification.
- Le rapport COMPLET est déposé dans `tmp/browser/` : ouvrable dans une visionneuse Lighthouse,
  comparable dans le temps. Le résumé sert à décider, l'original à vérifier.

## 3 quater. Observer ce qui se PASSE — `watch.mjs`

`inspect.mjs` photographie un instant ; celui-ci regarde le temps qui coule. Indispensable pour un
framework dont le temps réel est le cœur : une frame qui n'arrive pas, un canal qui pousse trop, une
reconnexion en boucle ne se voient sur **aucune** capture.

```bash
# la copie du §3 a déjà posé les deux sondes dans /app/see-screen

# observer 7 s de trafic sur une page authentifiée
docker exec -e NF_BROWSER_LOGIN=/nodefony/login \
  -e NF_BROWSER_USER=admin -e NF_BROWSER_PASSWORD=secret-de-dev-42 \
  nodefony-browser node /app/see-screen/watch.mjs /nodefony/supervision 7000

# s'arrêter sur une CONDITION applicative plutôt que sur une durée
docker exec -e NF_BROWSER_LOGIN=/nodefony/login \
  -e NF_BROWSER_USER=admin -e NF_BROWSER_PASSWORD=secret-de-dev-42 \
  -e 'NF_BROWSER_UNTIL=() => document.body.innerText.includes("Santé du framework")' \
  nodefony-browser node /app/see-screen/watch.mjs /nodefony/supervision 8000
```

Il rend les **sockets et leurs frames horodatées** (dans les deux sens), les réponses HTTP ≥ 400, les
erreurs de console, et le verdict de la condition. Sur la console d'administration, on y lit le
plan de données passer **par le WebSocket** en JSON-RPC (`api.request`) — ce que le réseau HTTP ne
montre pas.

**Le « point d'arrêt » est une CONDITION, pas une ligne de code.** `waitForFunction` réévalue
l'expression dans la page : on n'y suspend pas l'exécution, on attend un ÉTAT (« le compteur a
bougé », « le socket est connecté »). C'est ce qui remplace utilement un breakpoint dans un pilotage
automatisé.

> 🔴 **Une chaîne passée à `waitForFunction` est évaluée comme une EXPRESSION.** Donner `() => x`
> y **définit** une fonction sans jamais l'appeler : l'objet fonction est truthy, donc l'attente
> réussit **toujours**, même sur une condition impossible. Faux vert vécu, découvert uniquement en
> éprouvant le sens négatif — le script invoque désormais les formes fonction. Corollaire général :
> **toute condition d'arrêt se vérifie avec une condition IMPOSSIBLE**, sinon on ne sait pas si elle
> discrimine.

## 4. Les trois contraintes structurelles

Elles ne se contournent pas : chacune produit un symptôme qui ressemble à un bug applicatif.

| Contrainte                                    | Ce qui arrive sinon                                                                                                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Joindre l'hôte par **`host.docker.internal`** | `localhost` désigne le CONTENEUR. Le nom doit aussi figurer dans `trustedHosts`, sinon la barrière Host répond **`421`** alors que le réseau passe. Posé sans condition dans ce dépôt.                 |
| Passer par **HTTPS 5152**                     | Le cookie de session est `secure` : sur une origine `http://` non-`localhost` le navigateur le **jette**, et tout le plan de données revient en `401` — ce qui se lit à tort comme un login KO.        |
| Rien à poser pour **Vite**                    | Nodefony relaie Vite sur l'origine de la page (`/_vite/<famille>/`) : scripts, images et WebSocket du HMR suivent l'hôte par lequel on arrive, sans contenu mixte. Servir statique reste l'autre voie. |

Pour la troisième, **il n'y a rien à poser** : le navigateur ne joint jamais Vite directement —
Nodefony le relaie sur l'origine de la page (proxy inverse, `@nodefony/http`). Le poste et le
conteneur sont servis EN MÊME TEMPS par la même instance Vite, et une page HTTPS charge ses scripts
en HTTPS, sur la même origine, avec un seul certificat.

> Il a existé une variable d'observation (`NF_FRONTEND_PUBLIC_ORIGIN`), puis un réglage
> `frontend.publicOrigin`, pour figer l'origine des assets. La première a **cassé le poste du
> développeur** le jour où on a oublié de la retirer ; le second a été retiré (une configuration qui
> le porte encore est refusée au démarrage). Une page dont un script vise encore `127.0.0.1:5173` tourne sur un `@nodefony/frontend`
> antérieur au relais.

## 5. Pièges — chacun a déjà fait conclure faux

- **🔴 Mesurer trop tôt.** `networkidle` ne suffit pas : une application se monte, PUIS demande ses
  données. On mesure alors des sondes « absentes » et des `401` encore en vol, et l'on décrit un
  écran qui n'existe déjà plus. **Attendre un texte DISCRIMINANT** de la page visée — pas un état du
  réseau, et pas un texte présent aussi bien sur l'écran de connexion (« Nodefony Studio » ne prouve
  rien).
- **🔴 Le bundle SERVI n'est pas toujours celui qu'on a bâti.** À contrôler AVANT toute conclusion,
  sinon on accuse son propre code d'un défaut appartenant à une génération précédente. Le champ
  **`scripts`** rendu par `inspect.mjs` donne les fichiers réellement servis à la page — c'est la
  voie courte, puisqu'on vient de la mesurer. Sinon, à la main :
  ```bash
  curl -sk https://127.0.0.1:5152/nodefony | grep -o 'index-[A-Za-z0-9_-]*\.js'
  grep -o 'index-[A-Za-z0-9_-]*\.js' <module>/dist/frontend/index.html
  ```
  Deux valeurs différentes ⇒ rebâtir, **redémarrer le serveur** (le service d'assets lit son
  `index.html` au démarrage), puis redémarrer le conteneur.
- **Les erreurs de console d'un parcours de connexion ne sont pas des défauts.** Se connecter
  produit des `401` sur la vérification d'identité — ils disparaissent dès que l'état
  d'authentification est réutilisé. Les rapporter comme des bugs est un faux signal classique.
- **Une capture ne s'écrase pas.** Réutiliser un nom laisse l'ancienne image en place pendant que
  l'appel répond « OK » : on lit un écran périmé. Le script horodate ; ne pas le contourner.
- **Un état d'authentification sauvegardé peut être périmé** (session expirée, serveur redémarré) :
  le script le PROUVE avant de mesurer (`NF_BROWSER_WHOAMI`, défaut
  `/nodefony/security/api/auth/me`) et refait le parcours en le disant sur stderr. Un renvoi vers le
  formulaire ne suffisait pas : une page publique n'en fait jamais, et l'on mesurait en anonyme.
- **Chaque compte a SON état sauvegardé** (le fichier porte l'identifiant). C'est ce qui permet
  d'enchaîner deux sondes sous deux comptes sans que la seconde reprenne la session de la première —
  la façon de prouver qu'une protection MORD : `admin` voit, `user` se fait refuser. Un état commun
  faisait mesurer l'administrateur alors qu'on avait demandé l'autre compte, sans aucun message.

## 6. Ce que le conteneur ne remplace pas

Le HMR, l'animation et le rendu fin (polices, sous-pixel) se jugent dans le navigateur du
développeur. Ce conteneur sert à constater qu'un écran **se monte, s'alimente et ne crie pas**, et à
en tirer des nombres — pas à valider une esthétique.

## 7. Références

- **Les sondes**, dans le paquet qui les publie :
  - `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/inspect.mjs` — photographie, mesure, familles de sondes ;
  - `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/watch.mjs` — le temps réel observé ;
  - `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/socket.mjs` — le socket applicatif piloté de bout en bout ;
  - `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/browser.mjs` — lancement, connexion, ouverture garantie de la bonne page ;
  - `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/wcag.mjs` — luminances, rapport de contraste, seuils ;
  - `src/packages/@nodefony/devkit/skills/nodefony-browser/scripts/lib/probes.mjs` — analyse des sondes, allowlist des familles, médiane.

  Leurs deux références détaillées — champ par champ, et **quand chaque mesure se trompe** :
  - `src/packages/@nodefony/devkit/skills/nodefony-browser/references/sondes.md`
  - `src/packages/@nodefony/devkit/skills/nodefony-browser/references/socket.md`

  Le `SKILL.md` voisin est celui que reçoit l'utilisateur d'une application : les corriger corrige
  les deux publics d'un coup. Leur gate (`devkit/tests/skills.test.ts`) refuse tout retour du
  vocabulaire de ce dépôt dans ces fichiers, et `devkit/tests/browser-*.test.ts` éprouve la logique
  pure (seuils WCAG, allowlist) plus un banc fonctionnel paramétré par `NF_BROWSER_TEST_*`.

- `references/playwright/` — documentation Playwright hors ligne (guides `locators`, `auth`,
  `input`, `screenshots`, `docker` ; API `class-page`, `class-locator`). À consulter avant d'écrire
  un pilotage : elle a déjà corrigé quatre écarts dans `inspect.mjs`.
- `references/pilotage-mcp.md` — l'autre voie, par le serveur MCP du conteneur (exploration
  interactive), et **le piège du heartbeat** qui tue toute session en cinq secondes.

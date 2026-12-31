---
title: "Fiches des skills — index généré"
navTitle: Fiches des skills
lang: fr
audience: [developer]
topic: skills
tests: none
status: stable
updated: 2026-12-31
generated: .claude/skills/nodefony-skill/scripts/skills-doc.mjs
source: "docs/skills/index.md"
---

# Fiches des skills

> Une fiche par skill du dépôt de développement, **générée** depuis son `SKILL.md` par
> `.claude/skills/nodefony-skill/scripts/skills-doc.mjs` : version, contenu, déclencheurs, ressources, scripts et conformité
> au standard Agent Skills. L'analyse d'ensemble — usage réel, doublons, fusions — vit dans
> [Outillage agents](../outillage-agents.md).

📍 [Documentation](../index.md) › [Outillage agents](../outillage-agents.md) › **Fiches des skills**

**43 skills** · **43/43 conformes** au standard · régénérer : `node .claude/skills/nodefony-skill/scripts/skills-doc.mjs`

## 🧭 Par où commencer

- **Comprendre l'ensemble** (usage réel, doublons, fusions, conformité) →
  [Outillage agents](../outillage-agents.md).
- **Écrire ou réparer un skill** → la fiche [`nodefony-skill`](nodefony-skill.md), qui porte
  les conventions du dépôt et la barrière de conformité.
- **Chercher un outil pour une tâche précise** → les cards par famille ci-dessous ; chacune
  mène à la fiche du skill, avec ses déclencheurs et ses scripts.

## Par famille

### Cycle de session

```nodefony-cards
[
  { "icon": "🧭", "title": "session", "href": "nodefony-session.md",
    "desc": "Cycle de vie d'une session Nodefony en un seul skill (modes RESUME / START / END) : reprendre après un /clear — avec l'avancement RÉEL lu sur le jalon et les tickets GitHub, pas sur un document écrit à la main —, préparer le contexte d'un module, clôturer : fermeture des tickets soldés, mémoire…",
    "meta": "🟢 conforme v1.1.0 · ⚙️ 17 scripts · 📎 1 réf" },
  { "icon": "🧩", "title": "skill", "href": "nodefony-skill.md",
    "desc": "Créer, éditer, fusionner, retirer ou auditer un skill du dépôt Nodefony. Dérive de `skill-creator` (qui porte la mécanique générique) et ajoute ce que Nodefony exige en propre : nommage `nodefony-*`, description calibrée pour se DÉCLENCHER (formulations de besoin, pas de noms d'outils),…",
    "meta": "🟢 conforme v1.2.0 · ⚙️ 6 scripts" }
]
```

### Développer le framework

```nodefony-cards
[
  { "icon": "🖼️", "title": "create-frontend-module", "href": "nodefony-create-frontend-module.md",
    "desc": "Scaffold d'un module à frontend SPA (React 19, Vue 3, Angular 21, Svelte 5) servi par @nodefony/frontend via Vite, DANS LE REPO FRAMEWORK (src/modules/). Dans une APPLICATION, le scaffold est une commande — `nodefony create module <nom> --frontend <fw>` — et ce skill se contente d'y renvoyer :…",
    "meta": "🟢 conforme · 📎 1 réf" },
  { "icon": "📦", "title": "create-module", "href": "nodefony-create-module.md",
    "desc": "Scaffold d'un package @nodefony/* du REPO FRAMEWORK (src/packages/) — package.json, tsconfig, rolldown, structure nodefony/{interfaces,service,command,src,config}/, index.ts (Module + @services + exports), CLAUDE.md, MEMORY.md, README.md, peerDeps, manifeste `modules`.",
    "meta": "🟢 conforme · 📎 1 réf" },
  { "icon": "📘", "title": "documentation", "href": "nodefony-documentation.md",
    "desc": "Kit de dev de la DOCUMENTATION Nodefony, trois faces. (1) Le SITE PUBLIC : générateur `build-docs-site.mjs`, tri de ce qui devient public (dossier, statut, clé `publish`), liens relatifs, flux GitHub Pages unique, gate anti-lien-mort.",
    "meta": "🟢 conforme v3.2.0 · ⚙️ 24 scripts · 📎 2 réf" },
  { "icon": "⚙️", "title": "framework-dev", "href": "nodefony-framework-dev.md",
    "desc": "Kit de dev du CŒUR backend de Nodefony : core (`nodefony`), `@nodefony/http` (pipeline, serveurs, WS, sessions), `@nodefony/framework` (Router, Controller, décorateurs) et les modules (services, stores, ORM).",
    "meta": "🟢 conforme v2.6.0 · 📎 13 réf" },
  { "icon": "🎨", "title": "frontend-dev", "href": "nodefony-frontend-dev.md",
    "desc": "Kit de dev FRONT de Nodefony — full-stack côté client : isomorphisme (`nodefony` partagé front/back), socket client (`NodefonySocket`, hooks React), builder Vite + HMR (`@nodefony/frontend`, React/Vue/Angular), data-plane BFF (`ApiClient`/`useResource`), connexion sans interface…",
    "meta": "🟢 conforme v1.3.3 · ⚙️ 1 script · 📎 6 réf" },
  { "icon": "🖥️", "title": "studio-dev", "href": "nodefony-studio-dev.md",
    "desc": "Kit de dev du frontend Studio de Nodefony (@nodefony/studio, React 19) — l'app admin interne du framework. Construire un écran (page / dashboard / panneau / onglet) vite et bien en réutilisant le UI kit (PageHeader, PageLayout, DataGrid, DataState, StatCard, KpiCard, JsonViewer, MiniChart,…",
    "meta": "🟢 conforme v2.1.0 · 📎 6 réf" }
]
```

### Exécuter, diagnostiquer, mesurer

```nodefony-cards
[
  { "icon": "🧠", "title": "check-memory-health", "href": "nodefony-check-memory-health.md",
    "desc": "Gate mémoire de Nodefony : lance le banc de @nodefony/http (requêtes GET, crashs, uploads, connexions WebSocket) qui mesure les octets RETENUS par itération, les scopes restés ouverts et les contextes jamais réclamés — et surtout dit QUOI FAIRE quand il rougit (blocker, ne pas commiter,…",
    "meta": "🟢 conforme v2.0.1" },
  { "icon": "🩺", "title": "debug", "href": "nodefony-debug.md",
    "desc": "Kit debug runtime de Nodefony — à charger quand quelque chose vient de casser, pas pour concevoir. Codifie les recettes de diagnostic éprouvées : flake mémoire (l'isolation dit la vérité), vert en isolation et rouge en suite (ressource partagée, pas régression), qualifier une régression par une…",
    "meta": "🟢 conforme v1.2.0" },
  { "icon": "📈", "title": "load-test", "href": "nodefony-load-test.md",
    "desc": "Charge, stress et DIMENSIONNEMENT HTTP/WebSocket de Nodefony : suites Vitest versionnées (non-régression, sondes de rupture) et des scripts autonomes (plafond WS, débit, RPS, percentiles, capacité d'un pod, cluster).",
    "meta": "🟢 conforme · ⚙️ 87 scripts · 📎 6 réf" },
  { "icon": "🛰️", "title": "multipod-bench", "href": "nodefony-multipod-bench.md",
    "desc": "Monte un banc MULTI-PODS réel — plusieurs applications partageant un bus Redis — pour prouver un comportement cluster invisible aux tests unitaires : fan-out cross-pod, cloisonnement entre applications, injection depuis le bus, latence et débit de bout en bout.",
    "meta": "🟢 conforme · ⚙️ 17 scripts · 📎 2 réf" },
  { "icon": "🚀", "title": "start-server", "href": "nodefony-start-server.md",
    "desc": "Lance le serveur Nodefony en mode développement pour les tests d'intégration — script unique start.sh (1 commande, 1 approbation) : build conditionnel du module test, kill ports, spawn detached du DevSupervisor (auto-restart), wait boot fail-fast, health check.",
    "meta": "🟢 conforme · ⚙️ 2 scripts" },
  { "icon": "📄", "title": "tail-error-logs", "href": "nodefony-tail-error-logs.md",
    "desc": "Extrait uniquement les erreurs (ERROR / CRITIC / TypeError / SyntaxError / stack traces) des derniers logs du serveur Nodefony — supprime les codes ANSI et les requêtes 200 OK.",
    "meta": "🟢 conforme" }
]
```

### Inspecter et auditer

```nodefony-cards
[
  { "icon": "🔬", "title": "inspect", "href": "nodefony-inspect.md",
    "desc": "Interroge le dépôt Nodefony par TROIS voies : le graphe symbolique pour les relations de CODE (qui étend, implémente ou importe un symbole ; où il est défini ; signature d'une méthode), la commande `nodefony inspect` pour l'état RÉEL d'une application (routes montées, services, config effective…",
    "meta": "🟢 conforme v1.1.0 · ⚙️ 2 scripts" },
  { "icon": "🛡️", "title": "security-review", "href": "nodefony-security-review.md",
    "desc": "Hub SÉCURITÉ de Nodefony, deux modes. REVIEW : conformité d'un diff AVANT commit (injection bindée, secrets hors logs, RFC HTTP/WS/cookies/CORS, Zero Trust 403, JWT, crypto mot de passe, zéro any).",
    "meta": "🟢 conforme" }
]
```

### Publier et distribuer

```nodefony-cards
[
  { "icon": "🔗", "title": "check-externals", "href": "nodefony-check-externals.md",
    "desc": "Audite la dérive entre la liste `external` des rolldown.config.ts et les `peerDependencies` de chaque package.json Nodefony — détecte le bug « peerDep bundlée » (cause d'échecs de build type @node-rs/bcrypt) et les entrées external périmées.",
    "meta": "🟢 conforme" },
  { "icon": "🚢", "title": "release", "href": "nodefony-release.md",
    "desc": "Conduire une publication npm de Nodefony (N paquets verrouillés sur la même version) : quelle commande lancer, dans quel ordre, ce que chaque garde refuse, comment lire un échec.",
    "meta": "🟢 conforme v2.4.1 · ⚙️ 2 scripts · 📎 1 réf" }
]
```

### Références et livrables

```nodefony-cards
[
  { "icon": "📊", "title": "html-report", "href": "nodefony-html-report.md",
    "desc": "Fabrique des rapports HTML autonomes (zéro CDN) pour des humains qui doivent DÉCIDER — audits, bancs de performance, revues, dashboards figés. Deux moteurs de figures : `lib/report.mjs` (tableaux triables et filtrables, calculateurs interactifs, onglets, export CSV, impression PDF soignée) et…",
    "meta": "🟢 conforme · ⚙️ 9 scripts · 📎 3 réf" },
  { "icon": "📜", "title": "rfc", "href": "nodefony-rfc.md",
    "desc": "Cite et applique les normes qui font foi pour Nodefony — RFC, W3C/WHATWG — depuis leurs sources brutes, lues EN ENTIER : un extracteur rend leurs phrases normatives.",
    "meta": "🟢 conforme v1.13.0 · ⚙️ 7 scripts" },
  { "icon": "🗓️", "title": "roadmap", "href": "nodefony-roadmap.md",
    "desc": "Contexte de la couche IA agentic de Nodefony (Phase 12) — la seule phase réellement future du framework : capacités à venir du module socle `@nodefony/ai` (modèles, RAG, mémoire, agents, garde-fous), invariants de design (générique, injectable, streaming natif, validation humaine, mode…",
    "meta": "🟢 conforme v2.1.0" }
]
```

### Autres

```nodefony-cards
[
  { "icon": "🔧", "title": "browser", "href": "nodefony-browser.md",
    "desc": "Ouvre une page réelle dans un navigateur piloté pour la VOIR et la MESURER : contrastes calculés, WCAG par axe-core, Web Vitals, réseau, console, débordements, proportions sur l'écran choisi (téléphone émulé, bureau, grand écran) ; pilote aussi un socket depuis la page.",
    "meta": "🟢 conforme v1.2.0 · 📎 1 réf" },
  { "icon": "🔧", "title": "decision-making", "href": "nodefony-decision-making.md",
    "desc": "Référence de Nodefony pour TRANCHER un sujet sans revenir en arrière — architecture, API publique, sécurité, performance, version, documentation, tickets, nom public.",
    "meta": "🟢 conforme v3.5.0 · 📎 7 réf" },
  { "icon": "🔧", "title": "devkit-bench", "href": "nodefony-devkit-bench.md",
    "desc": "Éprouve ce que Nodefony PRODUIT et ce qu'il fait CROIRE, par quatre mesures — le code généré tient-il debout (compilation, tests, HTTP réel), un agent lâché dans une application fraîche découvre-t-il l'outillage, le modèle de données d'un vrai logiciel libre est-il exprimable, et que conclut un…",
    "meta": "🟢 conforme v1.5.0 · ⚙️ 22 scripts · 📎 10 réf" },
  { "icon": "🔧", "title": "devops", "href": "nodefony-devops.md",
    "desc": "Porte le déploiement d'une application Nodefony côté FRAMEWORK : les gabarits qui rendent son image, son compose, sa topologie, ses manifestes Kubernetes et sa chaîne d'intégration.",
    "meta": "🟢 conforme v1.1.0 · ⚙️ 1 script" },
  { "icon": "🔧", "title": "identifiers", "href": "nodefony-identifiers.md",
    "desc": "Les identifiants du code Nodefony, de bout en bout : le gate de langue qui dit LESQUELS sont français (dictionnaire, banc anti-faux-positif, exceptions déclarées), puis le renommage en masse par le LanguageService TypeScript — jamais par regex — avec la preuve qu'aucun symbole n'a dérivé ni…",
    "meta": "🟢 conforme v1.0.0 · ⚙️ 7 scripts" },
  { "icon": "🔧", "title": "test-campaign", "href": "nodefony-test-campaign.md",
    "desc": "Conduit une passe de test COMPLÈTE du dépôt Nodefony — toutes les suites, tous les interrupteurs, tous les bancs — dans l'ordre où chacune ne fausse pas la suivante, et rend un verdict qui distingue une régression du produit d'un artefact de décor.",
    "meta": "🟢 conforme v1.1.0 · ⚙️ 1 script · 📎 1 réf" },
  { "icon": "🔧", "title": "ticket", "href": "nodefony-ticket.md",
    "desc": "Écrit et organise les tickets GitHub du dépôt Nodefony — titre Conventional Commits compréhensible sans connaître le dépôt, lexique, corps en quatre blocs avec preuve `<fichier>.ts#<Symbole>` et critère de fin observable, gravité normée (CVSS 3.1 calculé, IEEE 1044), parents et sous-tickets,…",
    "meta": "🟢 conforme v1.13.0 · ⚙️ 32 scripts · 📎 10 réf" },
  { "icon": "🔧", "title": "add-crud", "href": "nodefony-add-crud.md",
    "desc": "Crée une ressource complète dans une application Nodefony — entité, schémas de validation, service CRUD, controller REST+WebSocket et tests — par le générateur `nodefony create entity`, sur SQL comme sur MongoDB.",
    "meta": "🟢 conforme" },
  { "icon": "🔧", "title": "add-grpc-service", "href": "nodefony-add-grpc-service.md",
    "desc": "Sert un service gRPC dans une application Nodefony — contrat `.proto`, code généré par `buf`, contrôleur `GrpcController` marqué `@GrpcService`, déclaré par `@controllers` — à charger AVANT d'écrire le contrat ou le contrôleur.",
    "meta": "🟢 conforme v1.0.0 · ⚙️ 1 script" },
  { "icon": "🔧", "title": "add-realtime-binary", "href": "nodefony-add-realtime-binary.md",
    "desc": "Fait passer des octets sur la socket Nodefony — mesures de capteurs, image, audio, état de jeu compact, document partagé — par le codec CBOR négocié et un `Uint8Array` dans la charge d'un canal, sous les mêmes gardes que le texte, au lieu de base64, d'un en-tête binaire maison ou d'un WebSocket…",
    "meta": "🟢 conforme v1.1.1 · 📎 2 réf" },
  { "icon": "🔧", "title": "add-realtime-channel", "href": "nodefony-add-realtime-channel.md",
    "desc": "Branche le temps réel d'une application Nodefony par ses briques — canal, route appelée par la socket, entrée client, action, canal personnel, flux SSE, contrat typé — au lieu d'un WebSocket ou d'un contrôle d'accès écrits à la main.",
    "meta": "🟢 conforme v3.4.0 · 📎 4 réf" },
  { "icon": "🔧", "title": "add-realtime-presence", "href": "nodefony-add-realtime-presence.md",
    "desc": "Affiche qui est là sur un canal temps réel Nodefony — qui est en ligne dans un salon, combien de spectateurs, dans combien d'onglets — par l'option de présence que le framework tient lui-même, au lieu d'une liste de connectés écrite à la main qui ment dès deux serveurs.",
    "meta": "🟢 conforme v1.2.2" },
  { "icon": "🔧", "title": "add-service", "href": "nodefony-add-service.md",
    "desc": "Crée un service injectable dans une application Nodefony par `nodefony create service`, et le fait entrer dans le conteneur — la moitié qu'on oublie. Porte la distinction entre le nom de la CLASSE et le nom de l'INSTANCE, les deux façons d'obtenir un service depuis un autre (`@Inject` au…",
    "meta": "🟢 conforme" },
  { "icon": "🔧", "title": "authentication", "href": "nodefony-authentication.md",
    "desc": "Établit QUI est l'utilisateur d'une application Nodefony par ce que le framework sert déjà — page /login et son habillage, client NodefonyLogin, route me, second facteur, connexion récente, retour sûr après connexion, fournisseurs (Keycloak, GitHub), jeton d'un programme — au lieu de le réécrire.",
    "meta": "🟢 conforme v1.0.1" },
  { "icon": "🔧", "title": "client", "href": "nodefony-client.md",
    "desc": "Carte de la lib cliente d'une application Nodefony — ce qui tourne dans la page : noyau client et ses services, socket temps réel, flux SSE, connexion, rôles, CBOR, journaux remontés, et les liaisons React, Vue, Svelte et Angular.",
    "meta": "🟢 conforme v1.4.0" },
  { "icon": "🔧", "title": "dev", "href": "nodefony-dev.md",
    "desc": "Conduit une tâche de développement de bout en bout dans une application Nodefony — comprendre le code en place, choisir la bonne façade, générer plutôt qu'écrire à la main, retrouver la référence installée qu'une recherche ordinaire ne voit pas, puis prouver que c'est fait — et se charge AVANT…",
    "meta": "🟢 conforme v1.4.3 · ⚙️ 1 script · 📎 2 réf" },
  { "icon": "🔧", "title": "notification", "href": "nodefony-notification.md",
    "desc": "Envoie un message depuis une application Nodefony par `@nodefony/notification` : courriel (gabarit généré, traduit, contrôlé), notification dans l'application (`inApp`), messagerie d'équipe (`chat` : Slack, Teams, Discord), notification du navigateur (`webPush`, VAPID), SMS et poussée vers une…",
    "meta": "🟢 conforme v1.4.2 · ⚙️ 1 script · 📎 3 réf" },
  { "icon": "🔧", "title": "protect-route", "href": "nodefony-protect-route.md",
    "desc": "Réserve une route ou une page d'une application Nodefony aux personnes habilitées, par les briques du framework plutôt que par un contrôle écrit dans l'action. Porte les deux étages (zone du pare-feu et garde par route), la hiérarchie de rôles, le renvoi de l'anonyme vers la page de connexion,…",
    "meta": "🟢 conforme" },
  { "icon": "🔧", "title": "troubleshoot", "href": "nodefony-troubleshoot.md",
    "desc": "Dépanne une application Nodefony en partant du SYMPTÔME constaté — démarrage qui échoue, route en 404, refus 401 ou 403 inattendu, erreur au journal, colonne absente, tests rouges d'un coup, page lente — et donne pour chacun le premier geste, la commande qui le constate et le skill qui porte le…",
    "meta": "🟢 conforme v1.3.0 · ⚙️ 1 script" },
  { "icon": "🔧", "title": "upgrade", "href": "nodefony-upgrade.md",
    "desc": "Monte une application Nodefony vers une nouvelle version du framework sans rien laisser derrière : tous les paquets ensemble et sous le bon canal, puis `nodefony upgrade` pour la documentation des agents, les skills et les fichiers livrés qu'un `npm install` ne refait pas, puis les ruptures…",
    "meta": "🟢 conforme v1.4.0" },
  { "icon": "🔧", "title": "media", "href": "nodefony-media.md",
    "desc": "Charge un Web Worker, un AudioWorklet ou un module WebAssembly dans une application Nodefony par `@nodefony/media` (expérimental) : `compileWasm`, `addProcessor`, `createAudioKernel`, options `blobMedia` et `wasm`, codes d'erreur.",
    "meta": "🟢 conforme v1.0.0" }
]
```

## Tableau récapitulatif

| Skill | Version | Corps | Réf. | Scripts | Conforme |
| --- | --- | ---: | ---: | ---: | :---: |
| [`nodefony-browser`](nodefony-browser.md) | 1.2.0 | 464 | 1 | 0 | ✅ |
| [`nodefony-check-externals`](nodefony-check-externals.md) | — | 116 | 0 | 0 | ✅ |
| [`nodefony-check-memory-health`](nodefony-check-memory-health.md) | 2.0.1 | 119 | 0 | 0 | ✅ |
| [`nodefony-create-frontend-module`](nodefony-create-frontend-module.md) | — | 262 | 1 | 0 | ✅ |
| [`nodefony-create-module`](nodefony-create-module.md) | — | 306 | 1 | 0 | ✅ |
| [`nodefony-debug`](nodefony-debug.md) | 1.2.0 | 255 | 0 | 0 | ✅ |
| [`nodefony-decision-making`](nodefony-decision-making.md) | 3.5.0 | 130 | 7 | 0 | ✅ |
| [`nodefony-devkit-bench`](nodefony-devkit-bench.md) | 1.5.0 | 472 | 10 | 22 | ✅ |
| [`nodefony-devops`](nodefony-devops.md) | 1.1.0 | 164 | 0 | 1 | ✅ |
| [`nodefony-documentation`](nodefony-documentation.md) | 3.2.0 | 493 | 2 | 24 | ✅ |
| [`nodefony-framework-dev`](nodefony-framework-dev.md) | 2.6.0 | 443 | 13 | 0 | ✅ |
| [`nodefony-frontend-dev`](nodefony-frontend-dev.md) | 1.3.3 | 123 | 6 | 1 | ✅ |
| [`nodefony-html-report`](nodefony-html-report.md) | — | 368 | 3 | 9 | ✅ |
| [`nodefony-identifiers`](nodefony-identifiers.md) | 1.0.0 | 219 | 0 | 7 | ✅ |
| [`nodefony-inspect`](nodefony-inspect.md) | 1.1.0 | 323 | 0 | 2 | ✅ |
| [`nodefony-load-test`](nodefony-load-test.md) | — | 492 | 6 | 87 | ✅ |
| [`nodefony-migrate-schema`](nodefony-migrate-schema.md) | — | 15 | 0 | 0 | ✅ |
| [`nodefony-multipod-bench`](nodefony-multipod-bench.md) | — | 153 | 2 | 17 | ✅ |
| [`nodefony-release`](nodefony-release.md) | 2.4.1 | 468 | 1 | 2 | ✅ |
| [`nodefony-rfc`](nodefony-rfc.md) | 1.13.0 | 399 | 0 | 7 | ✅ |
| [`nodefony-roadmap`](nodefony-roadmap.md) | 2.1.0 | 122 | 0 | 0 | ✅ |
| [`nodefony-security-review`](nodefony-security-review.md) | — | 402 | 0 | 0 | ✅ |
| [`nodefony-session`](nodefony-session.md) | 1.1.0 | 214 | 1 | 17 | ✅ |
| [`nodefony-skill`](nodefony-skill.md) | 1.2.0 | 298 | 0 | 6 | ✅ |
| [`nodefony-start-server`](nodefony-start-server.md) | — | 271 | 0 | 2 | ✅ |
| [`nodefony-studio-dev`](nodefony-studio-dev.md) | 2.1.0 | 145 | 6 | 0 | ✅ |
| [`nodefony-tail-error-logs`](nodefony-tail-error-logs.md) | — | 84 | 0 | 0 | ✅ |
| [`nodefony-test-campaign`](nodefony-test-campaign.md) | 1.1.0 | 235 | 1 | 1 | ✅ |
| [`nodefony-ticket`](nodefony-ticket.md) | 1.13.0 | 487 | 10 | 32 | ✅ |
| [`nodefony-add-crud`](nodefony-add-crud.md) | — | 287 | 0 | 0 | ✅ |
| [`nodefony-add-grpc-service`](nodefony-add-grpc-service.md) | 1.0.0 | 166 | 0 | 1 | ✅ |
| [`nodefony-add-realtime-binary`](nodefony-add-realtime-binary.md) | 1.1.1 | 287 | 2 | 0 | ✅ |
| [`nodefony-add-realtime-channel`](nodefony-add-realtime-channel.md) | 3.4.0 | 455 | 4 | 0 | ✅ |
| [`nodefony-add-realtime-presence`](nodefony-add-realtime-presence.md) | 1.2.2 | 328 | 0 | 0 | ✅ |
| [`nodefony-add-service`](nodefony-add-service.md) | — | 120 | 0 | 0 | ✅ |
| [`nodefony-authentication`](nodefony-authentication.md) | 1.0.1 | 223 | 0 | 0 | ✅ |
| [`nodefony-client`](nodefony-client.md) | 1.4.0 | 375 | 0 | 0 | ✅ |
| [`nodefony-dev`](nodefony-dev.md) | 1.4.3 | 549 | 2 | 1 | ✅ |
| [`nodefony-notification`](nodefony-notification.md) | 1.4.2 | 489 | 3 | 1 | ✅ |
| [`nodefony-protect-route`](nodefony-protect-route.md) | — | 369 | 0 | 0 | ✅ |
| [`nodefony-troubleshoot`](nodefony-troubleshoot.md) | 1.3.0 | 212 | 0 | 1 | ✅ |
| [`nodefony-upgrade`](nodefony-upgrade.md) | 1.4.0 | 159 | 0 | 0 | ✅ |
| [`nodefony-media`](nodefony-media.md) | 1.0.0 | 58 | 0 | 0 | ✅ |

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Outillage agents](../outillage-agents.md) · [Toute la documentation](../index.md)
- **Écrire un skill** : [`nodefony-skill`](nodefony-skill.md) — conventions, gabarit, barrière de conformité.
- **Le standard** : `name`, `description` ≤ 1024, champs autorisés, ressources en `references/`.
  Validateur officiel : `skills-ref validate ./<skill>`.

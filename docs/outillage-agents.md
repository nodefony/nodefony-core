---
title: "Outillage agents — les skills du dépôt, leur usage réel et leur conformité"
navTitle: Outillage agents
lang: fr
topic: outillage-agents
audience: [developer]
date: 2026-07-23
status: stable
updated: 2026-07-23
source: "docs/outillage-agents.md"
tests: none
related: project_devkit_ai_kit, feedback_skill_authoring, feedback_single_source_rule
tags: [skills, agents, aaif, agent-skills, outillage, claude-code]
---

# Outillage agents — les skills du dépôt

> **Ceci documente le dépôt de développement, pas le paquet `nodefony`.** L'outillage décrit ici
> n'est ni publié sur npm ni chargé au boot : il sert à celles et ceux qui développent le framework.
> Le dépôt embarque **22 skills**, **2 commandes** et **1 garde-fou** destinés aux agents qui
> travaillent sur Nodefony. Cette page dit ce que chacun fait, **combien il sert réellement**
> (mesuré, pas estimé), s'il respecte le standard ouvert **Agent Skills**, et comment l'inventaire
> a été resserré (fusions, retraits). Elle sert au moment où l'on se demande « ai-je un outil pour
> ça ? » ou « pourquoi celui-là ne se déclenche jamais ? ».

📍 [Documentation](index.md) › **Outillage agents**

> [!TIP]
> **Une fiche par skill** — version, contenu, déclencheurs, ressources, et chaque script avec ses
> options et ses variables d'environnement — est **générée** depuis les `SKILL.md` :
> [`docs/skills/`](skills/index.md). Régénérer et contrôler la conformité :
> `node .claude/skills/nodefony-skill/scripts/skills-doc.mjs`. Cette page-ci porte l'**analyse** (usage réel, doublons, fusions) ;
> les fiches portent l'**état**.

## Le modèle — trois portes, et pourquoi ça décide de tout

Un skill n'a pas une façon de s'activer mais **trois**, et la confusion entre elles explique presque
tous les écarts d'usage observés :

1. **L'agent l'invoque** (outil `Skill`) parce que la tâche correspond à sa `description`. C'est la
   porte nominale : le corps du skill est alors chargé et **remplace** le raisonnement improvisé.
2. **L'utilisateur le tape** (`/nom`). Les commandes de `.claude/commands/` sont une couche de
   frappe courte qui délègue au skill.
3. **Quelqu'un lit ses fichiers** (`Read` sur `SKILL.md`, `references/*.md`, `scripts/*`). C'est un
   usage réel, mais il ne prouve pas que le skill s'est _déclenché_ — seulement qu'on savait déjà
   qu'il existait.

**Ce que ça implique** : un skill dont la connaissance est **aussi** écrite dans le `CLAUDE.md`
racine ne s'activera jamais par la porte 1. L'agent lit la règle au démarrage, exécute la commande
en dur, et le skill reste muet — non par inutilité, mais parce que **la même règle vit à deux
endroits**. C'est le diagnostic dominant de l'inventaire ci-dessous.

## Lexique

| Terme                       | Sens ici                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Skill**                   | Dossier `.claude/skills/<nom>/` contenant un `SKILL.md` (frontmatter + corps) et, en option, des ressources |
| **Commande**                | Fichier `.claude/commands/<nom>.md` — une entrée `/nom` tapée par l'humain, qui délègue à un skill          |
| **Déclencheur**             | Formulation citée dans la `description` qui donne à l'agent le signal d'invoquer le skill                   |
| **Divulgation progressive** | Le principe du standard : métadonnées légères d'abord, corps à l'activation, ressources à la demande        |
| **`references/`**           | Détail chargé à la demande (le standard exige ce nom, **au pluriel**, et **un seul niveau**)                |
| **`scripts/`**              | Code exécutable embarqué que le skill lance au lieu de le réécrire                                          |
| **Garde-fou (hook)**        | Programme lancé par le harnais autour d'un outil — ici `.claude/hooks/`, qui refuse les gestes mesurés coûteux |

## Les skills, par famille

Chaque card mène à la **fiche** du skill : version, contenu, déclencheurs, ressources et scripts avec
leurs options. Ces cards sont **générées** par `node .claude/skills/nodefony-skill/scripts/skills-doc.mjs` — les modifier à la main
serait sans effet à la régénération suivante.

<!-- skills-cards:start -->

### Cycle de session

```nodefony-cards
[
  { "icon": "🧭", "title": "session", "href": "skills/nodefony-session.md",
    "desc": "Cycle de vie d'une session Nodefony en un seul skill (modes RESUME / START / END) : reprendre après un /clear — avec l'avancement RÉEL lu sur le jalon et les tickets GitHub, pas sur un document écrit à la main —, préparer le contexte d'un module, clôturer : fermeture des tickets soldés, mémoire…",
    "meta": "🟢 conforme v1.1.0 · ⚙️ 17 scripts · 📎 1 réf" },
  { "icon": "🧩", "title": "skill", "href": "skills/nodefony-skill.md",
    "desc": "Créer, éditer, fusionner, retirer ou auditer un skill du dépôt Nodefony. Dérive de `skill-creator` (qui porte la mécanique générique) et ajoute ce que Nodefony exige en propre : nommage `nodefony-*`, description calibrée pour se DÉCLENCHER (formulations de besoin, pas de noms d'outils),…",
    "meta": "🟢 conforme v1.2.0 · ⚙️ 6 scripts" }
]
```

### Développer le framework

```nodefony-cards
[
  { "icon": "🖼️", "title": "create-frontend-module", "href": "skills/nodefony-create-frontend-module.md",
    "desc": "Scaffold d'un module à frontend SPA (React 19, Vue 3, Angular 21, Svelte 5) servi par @nodefony/frontend via Vite, DANS LE REPO FRAMEWORK (src/modules/). Dans une APPLICATION, le scaffold est une commande — `nodefony create module <nom> --frontend <fw>` — et ce skill se contente d'y renvoyer :…",
    "meta": "🟢 conforme · 📎 1 réf" },
  { "icon": "📦", "title": "create-module", "href": "skills/nodefony-create-module.md",
    "desc": "Scaffold d'un package @nodefony/* du REPO FRAMEWORK (src/packages/) — package.json, tsconfig, rolldown, structure nodefony/{interfaces,service,command,src,config}/, index.ts (Module + @services + exports), CLAUDE.md, MEMORY.md, README.md, peerDeps, manifeste `modules`.",
    "meta": "🟢 conforme · 📎 1 réf" },
  { "icon": "📘", "title": "documentation", "href": "skills/nodefony-documentation.md",
    "desc": "Kit de dev de la DOCUMENTATION Nodefony, trois faces. (1) Le SITE PUBLIC : générateur `build-docs-site.mjs`, tri de ce qui devient public (dossier, statut, clé `publish`), liens relatifs, flux GitHub Pages unique, gate anti-lien-mort.",
    "meta": "🟢 conforme v3.2.0 · ⚙️ 24 scripts · 📎 2 réf" },
  { "icon": "⚙️", "title": "framework-dev", "href": "skills/nodefony-framework-dev.md",
    "desc": "Kit de dev du CŒUR backend de Nodefony : core (`nodefony`), `@nodefony/http` (pipeline, serveurs, WS, sessions), `@nodefony/framework` (Router, Controller, décorateurs) et les modules (services, stores, ORM).",
    "meta": "🟢 conforme v2.6.0 · 📎 13 réf" },
  { "icon": "🎨", "title": "frontend-dev", "href": "skills/nodefony-frontend-dev.md",
    "desc": "Kit de dev FRONT de Nodefony — full-stack côté client : isomorphisme (`nodefony` partagé front/back), socket client (`NodefonySocket`, hooks React), builder Vite + HMR (`@nodefony/frontend`, React/Vue/Angular), data-plane BFF (`ApiClient`/`useResource`), connexion sans interface…",
    "meta": "🟢 conforme v1.3.3 · ⚙️ 1 script · 📎 6 réf" },
  { "icon": "🖥️", "title": "studio-dev", "href": "skills/nodefony-studio-dev.md",
    "desc": "Kit de dev du frontend Studio de Nodefony (@nodefony/studio, React 19) — l'app admin interne du framework. Construire un écran (page / dashboard / panneau / onglet) vite et bien en réutilisant le UI kit (PageHeader, PageLayout, DataGrid, DataState, StatCard, KpiCard, JsonViewer, MiniChart,…",
    "meta": "🟢 conforme v2.1.0 · 📎 6 réf" }
]
```

### Exécuter, diagnostiquer, mesurer

```nodefony-cards
[
  { "icon": "🧠", "title": "check-memory-health", "href": "skills/nodefony-check-memory-health.md",
    "desc": "Gate mémoire de Nodefony : lance le banc de @nodefony/http (requêtes GET, crashs, uploads, connexions WebSocket) qui mesure les octets RETENUS par itération, les scopes restés ouverts et les contextes jamais réclamés — et surtout dit QUOI FAIRE quand il rougit (blocker, ne pas commiter,…",
    "meta": "🟢 conforme v2.0.1" },
  { "icon": "🩺", "title": "debug", "href": "skills/nodefony-debug.md",
    "desc": "Kit debug runtime de Nodefony — à charger quand quelque chose vient de casser, pas pour concevoir. Codifie les recettes de diagnostic éprouvées : flake mémoire (l'isolation dit la vérité), vert en isolation et rouge en suite (ressource partagée, pas régression), qualifier une régression par une…",
    "meta": "🟢 conforme v1.2.0" },
  { "icon": "📈", "title": "load-test", "href": "skills/nodefony-load-test.md",
    "desc": "Charge, stress et DIMENSIONNEMENT HTTP/WebSocket de Nodefony : suites Vitest versionnées (non-régression, sondes de rupture) et des scripts autonomes (plafond WS, débit, RPS, percentiles, capacité d'un pod, cluster).",
    "meta": "🟢 conforme · ⚙️ 87 scripts · 📎 6 réf" },
  { "icon": "🛰️", "title": "multipod-bench", "href": "skills/nodefony-multipod-bench.md",
    "desc": "Monte un banc MULTI-PODS réel — plusieurs applications partageant un bus Redis — pour prouver un comportement cluster invisible aux tests unitaires : fan-out cross-pod, cloisonnement entre applications, injection depuis le bus, latence et débit de bout en bout.",
    "meta": "🟢 conforme · ⚙️ 17 scripts · 📎 2 réf" },
  { "icon": "🚀", "title": "start-server", "href": "skills/nodefony-start-server.md",
    "desc": "Lance le serveur Nodefony en mode développement pour les tests d'intégration — script unique start.sh (1 commande, 1 approbation) : build conditionnel du module test, kill ports, spawn detached du DevSupervisor (auto-restart), wait boot fail-fast, health check.",
    "meta": "🟢 conforme · ⚙️ 2 scripts" },
  { "icon": "📄", "title": "tail-error-logs", "href": "skills/nodefony-tail-error-logs.md",
    "desc": "Extrait uniquement les erreurs (ERROR / CRITIC / TypeError / SyntaxError / stack traces) des derniers logs du serveur Nodefony — supprime les codes ANSI et les requêtes 200 OK.",
    "meta": "🟢 conforme" }
]
```

### Inspecter et auditer

```nodefony-cards
[
  { "icon": "🔬", "title": "inspect", "href": "skills/nodefony-inspect.md",
    "desc": "Interroge le dépôt Nodefony par TROIS voies : le graphe symbolique pour les relations de CODE (qui étend, implémente ou importe un symbole ; où il est défini ; signature d'une méthode), la commande `nodefony inspect` pour l'état RÉEL d'une application (routes montées, services, config effective…",
    "meta": "🟢 conforme v1.1.0 · ⚙️ 2 scripts" },
  { "icon": "🛡️", "title": "security-review", "href": "skills/nodefony-security-review.md",
    "desc": "Hub SÉCURITÉ de Nodefony, deux modes. REVIEW : conformité d'un diff AVANT commit (injection bindée, secrets hors logs, RFC HTTP/WS/cookies/CORS, Zero Trust 403, JWT, crypto mot de passe, zéro any).",
    "meta": "🟢 conforme" },
  { "icon": "🛡️", "title": "security-review", "href": "skills/nodefony-security-review.md",
    "desc": "Relit la sécurité du code d'une application Nodefony avant le commit : un script sur le diff, puis une grille de jugement. Le script nomme, fichier et ligne, ce qu'un motif suffit à voir — route ouverte à l'anonyme ou hors de toute zone du pare-feu, mutation sans jeton anti-falsification, SQL…",
    "meta": "🟢 conforme v1.1.0 · ⚙️ 1 script" }
]
```

### Publier et distribuer

```nodefony-cards
[
  { "icon": "🔗", "title": "check-externals", "href": "skills/nodefony-check-externals.md",
    "desc": "Audite la dérive entre la liste `external` des rolldown.config.ts et les `peerDependencies` de chaque package.json Nodefony — détecte le bug « peerDep bundlée » (cause d'échecs de build type @node-rs/bcrypt) et les entrées external périmées.",
    "meta": "🟢 conforme" },
  { "icon": "🚢", "title": "release", "href": "skills/nodefony-release.md",
    "desc": "Conduire une publication npm de Nodefony (N paquets verrouillés sur la même version) : quelle commande lancer, dans quel ordre, ce que chaque garde refuse, comment lire un échec.",
    "meta": "🟢 conforme v2.4.1 · ⚙️ 2 scripts · 📎 1 réf" }
]
```

### Références et livrables

```nodefony-cards
[
  { "icon": "📊", "title": "html-report", "href": "skills/nodefony-html-report.md",
    "desc": "Fabrique des rapports HTML autonomes (zéro CDN) pour des humains qui doivent DÉCIDER — audits, bancs de performance, revues, dashboards figés. Deux moteurs de figures : `lib/report.mjs` (tableaux triables et filtrables, calculateurs interactifs, onglets, export CSV, impression PDF soignée) et…",
    "meta": "🟢 conforme · ⚙️ 9 scripts · 📎 3 réf" },
  { "icon": "📜", "title": "rfc", "href": "skills/nodefony-rfc.md",
    "desc": "Cite et applique les normes qui font foi pour Nodefony — RFC, W3C/WHATWG — depuis leurs sources brutes, lues EN ENTIER : un extracteur rend leurs phrases normatives.",
    "meta": "🟢 conforme v1.13.0 · ⚙️ 7 scripts" },
  { "icon": "🗓️", "title": "roadmap", "href": "skills/nodefony-roadmap.md",
    "desc": "Contexte de la couche IA agentic de Nodefony (Phase 12) — la seule phase réellement future du framework : capacités à venir du module socle `@nodefony/ai` (modèles, RAG, mémoire, agents, garde-fous), invariants de design (générique, injectable, streaming natif, validation humaine, mode…",
    "meta": "🟢 conforme v2.1.0" }
]
```

### Autres

```nodefony-cards
[
  { "icon": "🔧", "title": "browser", "href": "skills/nodefony-browser.md",
    "desc": "Ouvre une page réelle dans un navigateur piloté pour la VOIR et la MESURER : contrastes calculés, WCAG par axe-core, Web Vitals, réseau, console, débordements, proportions sur l'écran choisi (téléphone émulé, bureau, grand écran) ; pilote aussi un socket depuis la page.",
    "meta": "🟢 conforme v1.2.0 · 📎 1 réf" },
  { "icon": "🔧", "title": "decision-making", "href": "skills/nodefony-decision-making.md",
    "desc": "Référence de Nodefony pour TRANCHER un sujet sans revenir en arrière — architecture, API publique, sécurité, performance, version, documentation, tickets, nom public.",
    "meta": "🟢 conforme v3.5.0 · 📎 7 réf" },
  { "icon": "🔧", "title": "devkit-bench", "href": "skills/nodefony-devkit-bench.md",
    "desc": "Éprouve ce que Nodefony PRODUIT et ce qu'il fait CROIRE, par quatre mesures — le code généré tient-il debout (compilation, tests, HTTP réel), un agent lâché dans une application fraîche découvre-t-il l'outillage, le modèle de données d'un vrai logiciel libre est-il exprimable, et que conclut un…",
    "meta": "🟢 conforme v1.5.0 · ⚙️ 22 scripts · 📎 10 réf" },
  { "icon": "🔧", "title": "devops", "href": "skills/nodefony-devops.md",
    "desc": "Porte le déploiement d'une application Nodefony côté FRAMEWORK : les gabarits qui rendent son image, son compose, sa topologie, ses manifestes Kubernetes et sa chaîne d'intégration.",
    "meta": "🟢 conforme v1.1.0 · ⚙️ 1 script" },
  { "icon": "🔧", "title": "identifiers", "href": "skills/nodefony-identifiers.md",
    "desc": "Les identifiants du code Nodefony, de bout en bout : le gate de langue qui dit LESQUELS sont français (dictionnaire, banc anti-faux-positif, exceptions déclarées), puis le renommage en masse par le LanguageService TypeScript — jamais par regex — avec la preuve qu'aucun symbole n'a dérivé ni…",
    "meta": "🟢 conforme v1.0.0 · ⚙️ 7 scripts" },
  { "icon": "🔧", "title": "test-campaign", "href": "skills/nodefony-test-campaign.md",
    "desc": "Conduit une passe de test COMPLÈTE du dépôt Nodefony — toutes les suites, tous les interrupteurs, tous les bancs — dans l'ordre où chacune ne fausse pas la suivante, et rend un verdict qui distingue une régression du produit d'un artefact de décor.",
    "meta": "🟢 conforme v1.1.0 · ⚙️ 1 script · 📎 1 réf" },
  { "icon": "🔧", "title": "ticket", "href": "skills/nodefony-ticket.md",
    "desc": "Écrit et organise les tickets GitHub du dépôt Nodefony — titre Conventional Commits compréhensible sans connaître le dépôt, lexique, corps en quatre blocs avec preuve `<fichier>.ts#<Symbole>` et critère de fin observable, gravité normée (CVSS 3.1 calculé, IEEE 1044), parents et sous-tickets,…",
    "meta": "🟢 conforme v1.13.0 · ⚙️ 32 scripts · 📎 10 réf" },
  { "icon": "🔧", "title": "add-crud", "href": "skills/nodefony-add-crud.md",
    "desc": "Crée une ressource complète dans une application Nodefony — entité, schémas de validation, service CRUD, controller REST+WebSocket et tests — par le générateur `nodefony create entity`, sur SQL comme sur MongoDB.",
    "meta": "🟢 conforme" },
  { "icon": "🔧", "title": "add-grpc-service", "href": "skills/nodefony-add-grpc-service.md",
    "desc": "Sert un service gRPC dans une application Nodefony — contrat `.proto`, code généré par `buf`, contrôleur `GrpcController` marqué `@GrpcService`, déclaré par `@controllers` — à charger AVANT d'écrire le contrat ou le contrôleur.",
    "meta": "🟢 conforme v1.0.0 · ⚙️ 1 script" },
  { "icon": "🔧", "title": "add-realtime-binary", "href": "skills/nodefony-add-realtime-binary.md",
    "desc": "Fait passer des octets sur la socket Nodefony — mesures de capteurs, image, audio, état de jeu compact, document partagé — par le codec CBOR négocié et un `Uint8Array` dans la charge d'un canal, sous les mêmes gardes que le texte, au lieu de base64, d'un en-tête binaire maison ou d'un WebSocket…",
    "meta": "🟢 conforme v1.1.1 · 📎 2 réf" },
  { "icon": "🔧", "title": "add-realtime-channel", "href": "skills/nodefony-add-realtime-channel.md",
    "desc": "Branche le temps réel d'une application Nodefony par ses briques — canal, route appelée par la socket, entrée client, action, canal personnel, flux SSE, contrat typé — au lieu d'un WebSocket ou d'un contrôle d'accès écrits à la main.",
    "meta": "🟢 conforme v3.4.0 · 📎 4 réf" },
  { "icon": "🔧", "title": "add-realtime-presence", "href": "skills/nodefony-add-realtime-presence.md",
    "desc": "Affiche qui est là sur un canal temps réel Nodefony — qui est en ligne dans un salon, combien de spectateurs, dans combien d'onglets — par l'option de présence que le framework tient lui-même, au lieu d'une liste de connectés écrite à la main qui ment dès deux serveurs.",
    "meta": "🟢 conforme v1.2.2" },
  { "icon": "🔧", "title": "add-service", "href": "skills/nodefony-add-service.md",
    "desc": "Crée un service injectable dans une application Nodefony par `nodefony create service`, et le fait entrer dans le conteneur — la moitié qu'on oublie. Porte la distinction entre le nom de la CLASSE et le nom de l'INSTANCE, les deux façons d'obtenir un service depuis un autre (`@Inject` au…",
    "meta": "🟢 conforme" },
  { "icon": "🔧", "title": "authentication", "href": "skills/nodefony-authentication.md",
    "desc": "Établit QUI est l'utilisateur d'une application Nodefony par ce que le framework sert déjà — page /login et son habillage, client NodefonyLogin, route me, second facteur, connexion récente, retour sûr après connexion, fournisseurs (Keycloak, GitHub), jeton d'un programme — au lieu de le réécrire.",
    "meta": "🟢 conforme v1.0.1" },
  { "icon": "🔧", "title": "browser", "href": "skills/nodefony-browser.md",
    "desc": "Ouvre un écran de ton application Nodefony dans un navigateur piloté pour le VOIR et surtout le MESURER — contrastes et tailles réellement calculés par le moteur de rendu, audit d'accessibilité par axe-core, erreurs de console, requêtes HTTP, frames WebSocket, sur ta machine ou dans un conteneur…",
    "meta": "🟢 conforme · ⚙️ 4 scripts · 📎 3 réf" },
  { "icon": "🔧", "title": "client", "href": "skills/nodefony-client.md",
    "desc": "Carte de la lib cliente d'une application Nodefony — ce qui tourne dans la page : noyau client et ses services, socket temps réel, flux SSE, connexion, rôles, CBOR, journaux remontés, et les liaisons React, Vue, Svelte et Angular.",
    "meta": "🟢 conforme v1.4.0" },
  { "icon": "🔧", "title": "dev", "href": "skills/nodefony-dev.md",
    "desc": "Conduit une tâche de développement de bout en bout dans une application Nodefony — comprendre le code en place, choisir la bonne façade, générer plutôt qu'écrire à la main, retrouver la référence installée qu'une recherche ordinaire ne voit pas, puis prouver que c'est fait — et se charge AVANT…",
    "meta": "🟢 conforme v1.4.3 · ⚙️ 1 script · 📎 2 réf" },
  { "icon": "🔧", "title": "devops", "href": "skills/nodefony-devops.md",
    "desc": "Exploite CETTE application Nodefony en conteneur : image, compose, frontal (nginx, HAProxy, h2c, Ingress), secrets, variables, Kubernetes, Podman, nombre de pods.",
    "meta": "🟢 conforme v1.2.0 · 📎 8 réf" },
  { "icon": "🔧", "title": "notification", "href": "skills/nodefony-notification.md",
    "desc": "Envoie un message depuis une application Nodefony par `@nodefony/notification` : courriel (gabarit généré, traduit, contrôlé), notification dans l'application (`inApp`), messagerie d'équipe (`chat` : Slack, Teams, Discord), notification du navigateur (`webPush`, VAPID), SMS et poussée vers une…",
    "meta": "🟢 conforme v1.4.2 · ⚙️ 1 script · 📎 3 réf" },
  { "icon": "🔧", "title": "protect-route", "href": "skills/nodefony-protect-route.md",
    "desc": "Réserve une route ou une page d'une application Nodefony aux personnes habilitées, par les briques du framework plutôt que par un contrôle écrit dans l'action. Porte les deux étages (zone du pare-feu et garde par route), la hiérarchie de rôles, le renvoi de l'anonyme vers la page de connexion,…",
    "meta": "🟢 conforme" },
  { "icon": "🔧", "title": "troubleshoot", "href": "skills/nodefony-troubleshoot.md",
    "desc": "Dépanne une application Nodefony en partant du SYMPTÔME constaté — démarrage qui échoue, route en 404, refus 401 ou 403 inattendu, erreur au journal, colonne absente, tests rouges d'un coup, page lente — et donne pour chacun le premier geste, la commande qui le constate et le skill qui porte le…",
    "meta": "🟢 conforme v1.3.0 · ⚙️ 1 script" },
  { "icon": "🔧", "title": "upgrade", "href": "skills/nodefony-upgrade.md",
    "desc": "Monte une application Nodefony vers une nouvelle version du framework sans rien laisser derrière : tous les paquets ensemble et sous le bon canal, puis `nodefony upgrade` pour la documentation des agents, les skills et les fichiers livrés qu'un `npm install` ne refait pas, puis les ruptures…",
    "meta": "🟢 conforme v1.4.0" },
  { "icon": "🔧", "title": "media", "href": "skills/nodefony-media.md",
    "desc": "Charge un Web Worker, un AudioWorklet ou un module WebAssembly dans une application Nodefony par `@nodefony/media` (expérimental) : `compileWasm`, `addProcessor`, `createAudioKernel`, options `blobMedia` et `wasm`, codes d'erreur.",
    "meta": "🟢 conforme v1.0.0" }
]
```
<!-- skills-cards:end -->

## L'inventaire chiffré — usage réel

Les deux colonnes de droite sont **mesurées** sur l'ensemble des transcrits du projet (~194
sessions) : _invocations_ = passages par l'outil `Skill` ; _lectures_ = accès directs à ses
fichiers. Un skill peut être très lu sans jamais être invoqué — c'est un signal, pas un défaut.

> 🔴 **Ces chiffres ne comptent que l'agent principal, et une part du silence s'explique là :
> un sous-agent n'ouvre jamais un skill de lui-même.** Il reçoit pourtant la liste entière —
> descriptions, déclencheurs — et l'outil pour les charger. Mesuré sur deux délégations : sans
> mention du skill dans le prompt, **0 appel `Skill` sur 28 appels d'outils** ; avec « charge
> d'abord le skill `X` », il le charge en premier et applique sa méthode — le run instruit de
> `nodefony-inspect` a interrogé `.ai/symbols.json` au `jq` au lieu d'ouvrir des fichiers un par
> un. C'est le mécanisme déjà connu de `@agent-<nom>` : la disponibilité ne déclenche rien,
> seule la mention garantit. Conséquence pratique — **toute délégation qui touche un domaine
> couvert nomme son skill en toutes lettres** ; sinon on croit avoir délégué sous les règles du
> projet à quelqu'un qui ne voit que le prompt.

### Cycle de session

| Skill              | Rôle                                                                              | Invoc. | Lect. |
| ------------------ | --------------------------------------------------------------------------------- | -----: | ----: |
| `nodefony-session` | Reprise après `/clear`, ouverture de module, clôture (tickets + `_state`)       |    133 |     — |
| `nodefony-skill`   | Créer, éditer, fusionner, retirer ou auditer un skill (dérive de `skill-creator`) |      — |     — |

### Développement du framework

| Skill                             | Rôle                                                                                     | Invoc. | Lect. |
| --------------------------------- | ---------------------------------------------------------------------------------------- | -----: | ----: |
| `nodefony-framework-dev`          | Kit du cœur backend : services, modules, pipeline HTTP/WS, realtime, ORM                 |      5 |  1250 |
| `nodefony-frontend-dev`           | Kit front : isomorphisme, socket client, Vite/HMR, data-plane, **vérif sans navigateur** |      1 |   185 |
| `nodefony-studio-dev`             | Écrans de l'app admin Studio (React 19, UI kit, Twin, debug bar)                         |     25 |   684 |
| `nodefony-documentation`          | Portail doc + **système d'écriture** de la doc de référence et ses gates                 |      5 |  3583 |
| `nodefony-create-module`          | Scaffold d'un package `@nodefony/*` du dépôt                                             |      0 |   424 |
| `nodefony-create-frontend-module` | Idem, avec un front SPA servi par Vite                                                   |      0 |    98 |

### Exécution, diagnostic, mesure

| Skill                          | Rôle                                                                  | Invoc. | Lect. |
| ------------------------------ | --------------------------------------------------------------------- | -----: | ----: |
| `nodefony-start-server`        | Démarre/arrête le serveur de développement (script unique, fail-fast) |     22 |  1021 |
| `nodefony-load-test`           | Charge, stress, dimensionnement — **38 scripts** de banc              |      3 |  2279 |
| `nodefony-multipod-bench`      | Banc multi-applications réel sur bus Redis (fan-out, cloisonnement)   |      1 |   259 |
| `nodefony-tail-error-logs`     | Extrait les seules erreurs des logs serveur                           |      1 |     8 |
| `nodefony-debug`               | Orchestrateur de diagnostic (6 recettes éprouvées)                    |      0 |    13 |
| `nodefony-check-memory-health` | Gate mémoire : 1000 GET, 100 crashs, 100 WS, seuils de heap           |      0 |     0 |

### Inspection et audit

| Skill                      | Rôle                                                                        | Invoc. | Lect. |
| -------------------------- | --------------------------------------------------------------------------- | -----: | ----: |
| `nodefony-security-review` | Revue de conformité d'un diff **et** campagnes red/blue-team                |     10 |     2 |
| `nodefony-inspect`         | Graphe symbolique, signature d'une méthode, config d'un module, diff propre |      — |     — |
| `nodefony-check-externals` | Dérive entre les `external` du bundler et les `peerDependencies`            |      0 |     7 |

### Références externes et livrables

| Skill                  | Rôle                                                      | Invoc. | Lect. |
| ---------------------- | --------------------------------------------------------- | -----: | ----: |
| `nodefony-rfc`         | RFC IETF/W3C en source brute (HTTP, WS, CORS, cookies)    |      4 |     0 |
| `nodefony-html-report` | Fabrique des rapports HTML autonomes destinés à un humain |      3 |   348 |
| `nodefony-roadmap`     | Couche IA (P12) + conventions des phases livrées          |      0 |    24 |

### Commandes et garde-fou

| Fichier                               | Rôle                                                                    |
| ------------------------------------- | ----------------------------------------------------------------------- |
| `.claude/commands/start-server.md`    | `/start-server [start\|stop\|restart\|debug\|build]` → délègue au skill |
| `.claude/commands/migration-audit.md` | `/migration-audit` → délègue au skill d'audit                           |
| `.claude/hooks/guard-bash.sh`         | Refuse avant exécution les gestes Bash mesurés coûteux (une règle commentée par geste), dont un build lancé à côté de tests (`build-locks.mjs`, verrou levé par `build-locks-release.sh`) |

### Code Mode — le dépôt y est compatible

En Code Mode (expérimental, `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1` dans l'environnement du
poste — jamais dans un fichier du dépôt), l'agent n'appelle plus les outils un par un : il écrit
un script JavaScript qui les enchaîne et ne rend que ce qu'il en extrait. **Les garde-fous restent
en place**, parce que le script ne touche au disque et au shell qu'à travers les mêmes outils :
chaque commande `$` passe par `guard-bash.sh`, `file().slice()` et `Read` par le hook de
lecture, `edit()` et `write()` par Edit et Write. Un refus lève une exception dans le script :
ce qui précède est appliqué, la suite ne tourne pas.

Ce que ce mode change, et que les hooks tiennent :

- **Le parallélisme ne coûte plus rien, donc on en abuse.** Un `Promise.all` d'un build (ou d'un
  typecheck, qui rebâtit les `dist`) et de suites de tests fabrique des rouges qui n'existent pas.
  Le verrou de `build-locks.mjs` refuse les deux appels.
- **Une sortie rendue entière entre quand même dans le contexte.** Capturer dans `tmp/runs/`,
  puis filtrer ; le pre-push ne rejoue plus que les erreurs de turbo (`NF_TURBO_OUTPUT_LOGS`).
- **Les variables du script sont jetables** : elles vivent en mémoire le temps de la session.
  Ce qui doit durer se commite.

## Les scripts embarqués

Plusieurs skills portent du code exécutable — c'est là que se trouve la valeur qu'un texte ne peut
pas remplacer :

| Skill                     | Scripts | Ce qu'ils font                                                                                                              |
| ------------------------- | ------: | --------------------------------------------------------------------------------------------------------------------------- |
| `nodefony-load-test`      |      38 | Bancs HTTP/WS, capacité, cluster, idempotence, TOTP, rate-limit, webhooks, AIMD, contention du puits de logs                |
| `nodefony-multipod-bench` |       9 | Décor multi-pods (`setup.sh`), latence, débit, coût de publication, forge d'enveloppe scellée, pic mémoire                  |
| `nodefony-documentation`  |       6 | Les **gates** de la doc : `doc-lint`, `anchor-check`, `anchor-inpage`, `code-check`, `gen-counters`        |
| `nodefony-skill`          |       3 | Les **gates** des skills : `skills-doc` (conformité + fiches), `trigger-bench` (déclenchement), `scripts-audit` (placement) |
| `nodefony-html-report`    |       3 | Bibliothèque de rendu (`report.mjs`, `brand.mjs`) + démonstration                                                           |
| `nodefony-start-server`   |       2 | `start.sh` / `stop.sh` — le lancement fiable du serveur de développement                                                    |

> `nodefony-load-test/bench-frameworks/` embarque un `node_modules` local (16 Mo) pour comparer
> Nodefony à Express et Fastify. Il **n'est pas versionné** (vérifié) — mais il pèse sur les
> recherches lancées depuis la racine.

## Conformité au standard Agent Skills (Anthropic — standard ouvert)

Le standard tient en peu de règles **normatives** : `name` ≤ 64 caractères en minuscules, identique au
dossier ; `description` de 1 à 1024 caractères ; **aucun champ hors** `name`, `description`, `license`,
`metadata`, `allowed-tools` — donc **`version` va sous `metadata`**. Le reste relève de la
**recommandation** : corps court, ressources rangées en `scripts/`, `references/`, `assets/`, et
« garder les références à un seul saut depuis `SKILL.md` » (une règle sur les **chaînes** de renvoi,
pas sur la profondeur de l'arborescence — un bundle `references/rfc/ietf/` cité directement reste
conforme). Validateur officiel : `skills-ref validate ./<skill>`.

État après la passe de conformité :

<!-- prettier-ignore -->
| Point | Avant | Après | Détail |
| --- | ---: | ---: | --- |
| `version:` à la racine (normatif) | 6 | **0** | `debug`, `documentation`, `framework-dev`, `frontend-dev`, `frontend-verify`, `studio-dev` → `metadata.version` |
| `description` > 1024 caractères (normatif) | 5 | **0** | `documentation` 1990→~980, `security-review` 1365→1017, `debug`, `framework-dev`, `frontend-dev` — la plus longue est désormais `html-report` (935) |
| `name` ≠ nom du dossier (normatif) | 0 | **0** | — |
| Dossier `reference/` au lieu de `references/` | 8 | **0** | renommé sur les 8 skills concernés, 112 liens réécrits |
| Renvois vers un fichier inexistant | 16 | **0** | dette **pré-existante** révélée par la vérification (voir ci-dessous) |
| Corps > 500 lignes (recommandation) | 2 | 2 | `documentation` (666), `session` (563) — non traité, demande un découpage éditorial |

**La dette révélée en chemin** : 16 renvois pointaient vers des fichiers absents — huit `references/recipes-*.md`
supprimés lors du refactor `f636fd74` sans que les renvois suivent, et huit renvois croisés entre skills
écrits en chemin relatif (donc irrésolvables depuis le skill émetteur). Vérifié sur `HEAD` avant
intervention : ils étaient déjà morts. Les premiers pointent maintenant le fichier qui a absorbé leur
contenu, les seconds sont préfixés par le skill propriétaire. Même famille : `nodefony-debug` renvoyait
deux fois vers une section « §4 Debug runtime » de `framework-dev` disparue au même refactor, alors que
la capacité (`NF_DEV_CHILD=1`) existe toujours dans `DevSupervisor.ts` — le renvoi pointe
désormais le code.

Ces écarts ne gênaient pas Claude Code, qui est tolérant. Ils gênaient **la portabilité** : un skill non
conforme n'est pas chargé par un autre client, et c'est précisément l'enjeu du module `devkit`, qui
prévoit d'en **publier** sur npm.

## L'étude — garder, réparer, fusionner, retirer

Le critère retenu n'est pas l'usage brut : **un skill à zéro invocation peut être excellent et
inutilisé pour une raison qu'on peut corriger**. Trois causes distinctes, trois remèdes :

### A. Doublé par le `CLAUDE.md` — le remède est de retirer la copie, pas le skill

C'est le cas dominant, et il valide la règle « une règle = une implémentation » :

- **`nodefony-check-memory-health`** (0 invocation). Sa commande `npm run test:memory` **existe et
  fonctionne** : le skill est juste. Mais le `CLAUDE.md` racine porte la même obligation avec la
  commande en dur, alors le skill n'est jamais atteint — or il porte **plus** que la commande : les
  seuils, le diagnostic d'un dépassement, la conduite à tenir. → Le `CLAUDE.md` doit **pointer** le
  skill au lieu de recopier sa commande.
- **`nodefony-debug`** (0 invocation, 13 lectures). Ses recettes sont bonnes et ses ancres valides ;
  ses déclencheurs sont **étroits par conception** (« ça crash », « ENOSPC »), donc rarement atteints
  — et devant un vrai incident, le réflexe est de lire les logs directement. → Élargir les
  déclencheurs aux formulations réelles (« test rouge inexpliqué », « vert isolé rouge en suite »).

### B. Recouvrement — fusions réalisées

- **`nodefony-inspect`** rassemble ce qui était `view-method-signature`, `get-module-config`,
  `quick-diff` et `generate-symbols` — quatre micro-skills de lecture (0 invocation chacun) qui
  faisaient la même chose sous quatre noms : interroger l'état du dépôt sans lire les sources.
  Un seul skill porte désormais le graphe symbolique, la signature d'une méthode, la config d'un
  module et le diff propre — et il devient la façade naturelle du `nodefony inspect --json` prévu par
  le devkit.
- **`frontend-verify`** (0 invocation) est **absorbé** par `nodefony-frontend-dev` : son contenu
  (transform Vite, purge du prébundle, rechargement) a rejoint `references/build-hmr.md` §8, et ses
  déclencheurs la description du kit front. Maintenir un skill séparé que personne n'atteignait ne se
  justifiait plus.

### C. Périmé ou hors sujet

- **`nodefony-nestjs`** (0 invocation) est **retiré** : son déclencheur était le mot « NestJS », qui
  n'apparaît plus, l'architecture étant figée depuis longtemps ; la décision d'inspiration reste
  gravée dans le `CLAUDE.md`.
- **`nodefony-ts-docs`** (0 invocation) est **retiré** : deux de ses quatre URLs avaient silencieusement
  pourri (repo TypeScript-Website restructuré) sans que personne ne le remarque en deux mois — la
  preuve qu'on ne l'ouvrait jamais. Ses trois sources canoniques (es5.d.ts, handbook, DefinitelyTyped),
  URLs corrigées, sont repliées dans `nodefony-framework-dev` §1, où les renvois « type tordu » menaient
  déjà. Pour un auteur expert TS, un skill de lookup d'utility types ne gagnait pas sa place.
- **`nodefony-roadmap`** (0 invocation, 24 lectures) est **requalifié** : recentré sur P12 (couche IA
  agentic — seule phase future), les phases livrées 10/13/14 réduites à des pointeurs vers le skill/doc
  qui porte leur convention. 171 → 122 lignes.

### D. À garder tels quels

`session`, `skill`, `studio-dev`, `start-server`, `framework-dev`, `documentation`, `load-test`,
`security-review`, `migration-audit`, `rfc`, `html-report`, `create-module`, `multipod-bench`,
`frontend-dev`, `create-frontend-module`, `tail-error-logs`, `check-externals`. Tous ont soit une
invocation régulière, soit un usage en lecture massif (leurs `references/` et `scripts/` sont la
vraie valeur), soit une fonction de filet rare mais irremplaçable. **`nodefony-rfc`** (4 invocations,
toutes URLs IETF/W3C revérifiées valides) : gardé — la vérif RFC est une discipline cœur du framework.

**Bilan** : 28 skills → **22** — quatre skills d'inspection fusionnés en `nodefony-inspect`,
`frontend-verify` absorbé par `frontend-dev`, `nestjs` et `ts-docs` retirés (contenus repliés).
Aucune capacité perdue, et le gate `skills-doc` refuse désormais tout renvoi vers un skill disparu.

## Le travail à faire

Le resserrement de l'inventaire est **soldé** : conformité mécanique, ajustement du `CLAUDE.md`,
fusions, retraits, découpe des deux corps > 500 lignes (`session`, `documentation`) et requalification
de `roadmap` sont faits. Les recouvrements de déclencheurs sont tous **arbitrés et documentés**
(`ACCEPTED_OVERLAPS` dans `trigger-bench.mjs`) — le banc ne signale plus que les recouvrements neufs.

Reste, hors périmètre de cette page : le **registre des écarts doc↔code** et les **lots 1→7 du
`@nodefony/devkit`** (le lot 0, conformité de l'existant, est fait).

## Pièges

- **Zéro invocation ne veut pas dire inutile.** Trois causes très différentes produisent le même
  chiffre : doublon avec le `CLAUDE.md`, déclencheurs trop étroits, besoin disparu. Seule la
  troisième justifie un retrait — et il faut la prouver.
- **Compter les mentions d'un nom dans les transcrits ne mesure rien** : la liste des skills est
  injectée dans le prompt à chaque session, ce qui produit un plancher d'environ 108 occurrences
  identique pour tous. Seuls les appels réels à l'outil `Skill` et les lectures de fichiers
  distinguent quoi que ce soit.
- **Un skill très lu et jamais invoqué n'est pas en échec** : ses `references/` et ses `scripts/`
  servent, c'est sa porte d'entrée qui ne s'ouvre pas. Le remède est la `description`, pas le corps.
- **Vérifier une ancre avec le mauvais chemin conclut faux** : `.ai/symbols.verbose.json` vit à la racine,
  pas sous `src/nodefony/` — testé au mauvais endroit, il déclare mort un skill parfaitement valide.
- **Un `references/` à deux niveaux est invisible pour un client conforme** : la spécification
  n'impose qu'un seul niveau de profondeur.

## Tests

`tests: none` — assumé. Cet outillage n'est pas du code du framework : il n'est pas chargé au boot,
n'entre dans aucun paquet publié et n'a pas de suite propre. Ce qui doit mordre ici, ce sont les
**gates** que les skills portent eux-mêmes (`doc-lint`, `anchor-check`, `code-check` pour la doc ;
`skills-ref validate` pour la conformité) et le garde-fou `guard-bash.sh`, éprouvé dans les deux sens par son banc `guard-bash.test.sh`.

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Toute la documentation](index.md)
- [`session-retros/CONSOLIDATION-2026-07-23.md`](session-retros/CONSOLIDATION-2026-07-23.md) — d'où viennent les décisions de cette page (coût du contexte, règle « une règle = une implémentation »)
- [`session-retros/archive/RETEX.md`](session-retros/archive/RETEX.md) — l'ancien sas des frictions, archivé : une friction se traite désormais par un automate sur le moment, ou pas du tout
- `CLAUDE.md` (racine) — les règles permanentes ; les conventions de structure sont déportées dans `references/conventions.md` du kit `nodefony-framework-dev`
- `tmp/specs-agents/agentskills-specification.md` — la spécification Agent Skills telle que récupérée (à revalider : elle bouge par trimestre)

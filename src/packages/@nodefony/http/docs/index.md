---
title: "@nodefony/http — la couche transport"
navTitle: "@nodefony/http"
lang: fr
module: "@nodefony/http"
topic: http
section: "Cœur runtime"
audience: [developer, devops]
tags:
  [http, https, http2, websocket, wss, context, serveurs, sessions, transport]
version: "doc"
status: stable
updated: 2026-07-19
source: "src/packages/@nodefony/http/docs/index.md"
coverageModule: http
---

# @nodefony/http — la couche transport

> Les portes d'entrée du processus. Ce module ouvre les sockets, accepte les connexions — web **et**
> temps réel — et construit le **contexte de requête** que tout le reste du framework consomme. Sa
> particularité tient en une phrase : HTTP et WebSocket ne sont pas deux mondes, ce sont **deux entrées
> du même pipeline**. C'est de là que vient le différenciateur de Nodefony.

📍 [Documentation](../../../../../docs/index.md) › **@nodefony/http**

## 🧭 Par où commencer

Trois parcours selon ce que tu viens faire. L'ordre compte : chaque étape suppose la précédente.

**Je découvre le module** — comprendre avant de configurer.

1. [Serveurs](servers.md) — ce qui écoute, sur quels ports, et comment ça démarre et s'arrête.
2. [Pipeline de requête](../../../../../docs/architecture/pipeline-requete.md) — le trajet complet
   d'une requête, du socket jusqu'à ton contrôleur. **La page qui relie tout.**
3. [Sessions](session.md) — le premier état serveur que rencontre une application réelle.
4. [Routage et contrôleurs](../../framework/docs/index.md) — la suite du voyage, dans `@nodefony/framework`.

**Je mets en production** — ce qu'un serveur exposé doit tenir.

1. [Serveurs](servers.md) — TLS, certificats, politique de port, arrêt gracieux, sondes de vie.
2. [Sessions](session.md) — choisir un store partagé : sans lui, deux pods ne partagent aucune session.
3. [Pipeline de requête](../../../../../docs/architecture/pipeline-requete.md) — où se branchent
   rate-limit, en-têtes et firewall.
4. [Rate-limit](rate-limit.md) — plafonner le débit par client avant que la charge n'atteigne le contrôleur.
5. [Observabilité](observabilite.md) — corréler les logs par `requestId` pour diagnostiquer à chaud ;
   [Canal de diagnostic](diagnostics-channel.md) pour brancher un outil de traçage.
6. [Sécurité](../../security/docs/index.md) — le pare-feu applicatif se pose par-dessus ce module.

**Je fais du temps réel** — WebSocket dans le même contexte que le web.

1. [Serveurs](servers.md) — le WS n'a pas de port à lui : il se greffe sur son porteur HTTP.
2. [Sessions](session.md) — la session côté WebSocket, et pourquoi elle passe par l'ALS.
3. [La socket Nodefony](../../realtime/docs/index.md) — la couche au-dessus,
   qui multiplexe N canaux sur une connexion.

## 🗂️ Les briques du module

Le tableau pour choisir vite ; les cards en dessous pour savoir ce qu'on y trouve.

<!-- prettier-ignore -->
| Brique | Ce qu'elle résout | Tu en as besoin quand… |
| --- | --- | --- |
| [Serveurs](servers.md) | ouvrir, régler, transmettre, fermer proprement | toujours — c'est la fondation |
| [Sessions](session.md) | de l'état serveur rattaché à un visiteur | login, panier, préférences, WS authentifié |
| [Cookies](cookies.md) | lire/écrire des cookies sûrs (SameSite, signés) | tu poses un état côté client hors session |
| [Upload & corps](upload.md) | parser le corps et recevoir des fichiers | formulaires, imports multipart, API JSON |
| [Rate-limit](rate-limit.md) | plafonner le débit par client (429) | protéger une API d'un flood ou d'un abus |
| [Observabilité](observabilite.md) | tracer et journaliser chaque requête | débugger en prod, corréler des logs |
| [Canal de diagnostic](diagnostics-channel.md) | publier le cycle de chaque requête à un outil de traçage, sans monkey-patch | brancher OpenTelemetry, Datadog ou Sentry |
| [Flux SSE](sse.md) | pousser des événements texte au navigateur sur une réponse qui ne finit pas | progression d'une tâche, réponse d'un modèle mot à mot, journal en direct |
| [Flux d'octets](byte-stream.md) | servir la sortie d'un processus, un relais `fetch` ou une archive à la volée | ffmpeg vers un `<video>`, caméra relayée, export `tar` |
| [Proxy inverse](reverse-proxy.md) | relayer un préfixe d'URL vers un autre serveur, sur la même origine | servir Vite en dev, adosser un service interne sans CORS |
| [Pipeline de requête](../../../../../docs/architecture/pipeline-requete.md) | l'ordre exact des étapes, HTTP comme WS | tu débugges « pourquoi ça passe / ça bloque ici » |

```nodefony-cards
[
  { "icon": "🔌", "title": "servers", "href": "servers.md",
    "desc": "Deux ports, quatre serveurs, un seul pipeline : politique de port, certificats et TLS de développement, réglage du transport, sondes de liveness/readiness, arrêt gracieux, défenses de bordure (slow-loris, floods, zombies WebSocket).",
    "meta": "commence ici — tout le reste suppose un serveur qui écoute" },
  { "icon": "🗝️", "title": "session", "href": "session.md",
    "desc": "Cycle de vie complet, cookie opaque, les quatre stores (memory, drizzle, redis, mongoose) et comment auto en choisit un, les délais NIST, la révocation, la session côté WebSocket.",
    "meta": "la brique où un choix de dev (memory) devient un bug de prod" },
  { "icon": "🍪", "title": "cookies", "href": "cookies.md",
    "desc": "Lire et écrire des cookies : attributs SameSite, Secure, HttpOnly, Path, Domain, Max-Age/Expires, parsing des cookies entrants, signature HMAC, cookies côté WebSocket. Le cookie de session a sa propre page.",
    "meta": "dès que tu poses un état côté client hors session" },
  { "icon": "📎", "title": "upload", "href": "upload.md",
    "desc": "Réception du corps de requête (JSON, urlencoded, multipart, brut) et upload de fichiers : accès aux champs et fichiers, API UploadedFile (taille, type, move), bornes de payload (413) et sûreté du nom de fichier.",
    "meta": "formulaires, imports de fichiers, API JSON" },
  { "icon": "⏳", "title": "rate-limit", "href": "rate-limit.md",
    "desc": "Limiter le débit par client : fenêtre et quota configurables, réponse 429 avec en-têtes X-RateLimit-* et Retry-After, store pluggable, limites côté WebSocket (handshake + connexions concurrentes), introspection admin.",
    "meta": "protéger une API d'un flood ou d'un abus" },
  { "icon": "📈", "title": "observabilite", "href": "observabilite.md",
    "desc": "Observer les requêtes : lignes de log (pretty ou JSON), requestId de corrélation, W3C Trace Context, trace des frames WebSocket, redaction et sampling d'audit. Où partent les logs est traité par la page Syslog du cœur.",
    "meta": "débugger en prod, corréler les logs par requête" },
  { "icon": "📡", "title": "diagnostics-channel", "href": "diagnostics-channel.md",
    "desc": "Le TracingChannel nodefony.http.request : chaque requête HTTP et chaque handshake WebSocket publiés avec route, gabarit, module, requestId, statut réel et durée. Zéro coût sans abonné ; correspondance avec les attributs OpenTelemetry.",
    "meta": "brancher un APM sans patcher le framework" },
  { "icon": "📻", "title": "sse", "href": "sse.md",
    "desc": "Le flux text/event-stream : this.renderSse(), send/comment/retry/close, négociation JSON ou flux sur la même route, client NodefonySse, et les gardes d'une connexion longue (plafond par IP, révocation, lecteur bloqué).",
    "meta": "le serveur parle, le navigateur écoute" },
  { "icon": "🚰", "title": "byte-stream", "href": "byte-stream.md",
    "desc": "Répondre par une source d'octets qui n'est pas un fichier : this.renderStream() sur un Readable ou un fetch().body, en-têtes au premier octet (une erreur précoce reste une vraie page 5xx), source détruite à la fin, chien de garde d'une source muette, mêmes gardes que le SSE.",
    "meta": "un robinet, pas une bouteille" },
  { "icon": "↪️", "title": "reverse-proxy", "href": "reverse-proxy.md",
    "desc": "Relayer un préfixe d'URL vers un autre serveur sans quitter l'origine de la page : HTTP et WebSocket, en-têtes de connexion jamais transmis, X-Forwarded-* et Via posés, barrière d'hôte appliquée avant le relais. C'est par lui que Vite est servi en développement.",
    "meta": "une origine, un certificat — pas de CORS ni de contenu mixte" },
  { "icon": "🔀", "title": "pipeline-requete", "href": "../../../../../docs/architecture/pipeline-requete.md",
    "desc": "Où ce module s'arrête et où le framework prend le relais, et dans quel ordre s'enchaînent contexte, rate-limit, routage, session, CSRF et firewall.",
    "meta": "page transverse — celle qui relie tout" }
]
```

> [!NOTE]
> **Deux briques n'ont pas encore leur page dédiée** : les fichiers statiques et les certificats. Ils
> sont implémentés et testés ; en attendant, leur configuration vit dans les blocs Zod de
> `nodefony/config/config.ts` et leur comportement est décrit dans la page [Serveurs](servers.md)
> (repli statique, stratégies de certificats TLS).

## 🏛️ Place dans le framework

```mermaid
flowchart LR
  N["node:http · https<br/>http2 · ws"] --> SRV["serveurs<br/>http · https/h2<br/>ws · wss"]
  SRV --> HK["HttpKernel<br/>orchestrateur<br/>du pipeline"]
  HK --> CTX["Context<br/>HttpContext<br/>WebsocketContext"]
```

Le contexte traverse ensuite les sessions et le firewall avant de rejoindre le framework :

```mermaid
flowchart LR
  CTX["Context"] --> SESS["sessions<br/>cookies · upload"]
  CTX --> FW["@nodefony/security<br/>firewall, CSRF, CORS"]
  FW --> FRW["@nodefony/framework<br/>routage → contrôleur"]
```

`@nodefony/http` ne connaît ni les routes ni les contrôleurs — il ne peut pas importer
`@nodefony/framework` (ce serait un cycle). Il expose un contexte ; le framework s'y branche.

## 🧰 Surface publique

Depuis une application : `Context`, `HttpContext`, `WebsocketContext`, `Session`, `SessionsService`,
les services de serveurs, `cookie`, `httpError`, le profiler. Les signatures exactes vivent dans
`.ai/symbols.json` et dans les types générés — jamais recopiées à la main dans cette page, où elles
se périmeraient en silence.

## ⚙️ Configuration

Tout se déclare dans `nodefony.config.ts` via `use("@nodefony/http", { … })`. Les blocs Zod
(`nodefony/config/config.ts`) couvrent : `http`, `https`, `http2` (transport, TLS), `websocket` / `websocketSecure`, `session`
(dont `session.cookie`), `trustProxy` et `trustedHosts`, `certificates`, `upload` et `maxBodySize`,
`rateLimit`, `health` et `statics`. La topologie (`servers` : ports, protocole, politique de port) est
un bloc de la configuration d'application, pas de ce module. Chaque page
de brique détaille son bloc et ses défauts réels.

## 📜 Normes appliquées

RFC 9110/9111/9112 (sémantique HTTP, cache, HTTP/1.1), RFC 9113 (HTTP/2), RFC 6455 (WebSocket et ses
codes de fermeture), RFC 6265bis (cookies), RFC 6585 (429), RFC 9525 (identité des certificats),
WHATWG Fetch (CORS), W3C Trace Context (`traceparent`).

## 📡 Observabilité — Studio

Le profiler mesure les phases d'une requête et alimente le data plane admin (`HttpAdminApi`). Les
sessions sont surfacées dans l'écran **Sessions** (`/nodefony/sessions`), les corrélations par
`traceparent` dans l'écran **Traces** (`/nodefony/logs/trace/{requestId}`), et l'état des serveurs dans la carte du module.

## 🧪 Tests & couverture

Le module porte la plus grosse couverture du dépôt — les chiffres exacts vivent dans la carte de
l'aperçu, régénérée depuis vitest, jamais figés dans la prose.

| Type             | Où                                    | Ce qui est prouvé                                     |
| ---------------- | ------------------------------------- | ----------------------------------------------------- |
| Unitaire         | `tests/unit/**`                       | cookies, session, erreurs, trust-proxy, requestId     |
| Intégration      | `tests/{http,integration,routing}/**` | pipeline réel sur serveur vivant, TLS, statiques      |
| WebSocket        | `tests/websockets/**`                 | handshake, protocoles, binaire, broadcast, sessions   |
| Contrat          | `tests/support/*Contract.ts`          | un store tiers respecte le contrat attendu            |
| Charge / mémoire | `tests/load/**` + `memory.test.ts`    | seuils de heap, connexions soutenues, débit de frames |

## 🔗 Pour aller plus loin

- Le trajet d'une requête → [pipeline-requete](../../../../../docs/architecture/pipeline-requete.md)
- Routage et contrôleurs → [@nodefony/framework](../../framework/docs/index.md)
- Le pare-feu par-dessus → [@nodefony/security](../../security/docs/index.md)
- Choisir un store de sessions → [session-storage](../../../../../docs/guides/session-storage.md)
- Vue d'ensemble du framework → [vue-ensemble](../../../../../docs/architecture/vue-ensemble.md)

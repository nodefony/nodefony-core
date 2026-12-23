---
adr: 33
title: "Héberger des agents de moteurs tiers — les normes comme frontières, une voie d'outils gouvernée"
lang: fr
navTitle: Hôte d'agents
date: 2026-12-21
status: accepted
publish: false
deciders: [Christophe CAMENSULI]
tags: [ia, agent, mcp, a2a, ag-ui, securite, design]
---

# ADR-0033 — Héberger des agents de moteurs tiers : les normes comme frontières, une voie d'outils gouvernée

> **Summary.** Nodefony hosts agents written with a third-party engine (LangChain/LangGraph, the
> Vercel AI SDK, Mastra…). This record decides that Nodefony publishes **no engine abstraction**:
> no host contract, no per-engine adapter package, no engine of its own. What it publishes instead
> are the edges that no engine provides — one governed, audited in-process tool path bound
> to the caller, cancellation delivered by the transport, and an **A2A** inbound gate declared like
> an MCP gate. Open standards (MCP for tools, A2A between agents, a standard event stream towards
> the UI) are the only frontiers; engines are examples and templates, never API.

📍 [Documentation](../index.md) › [Décisions d'architecture](README.md) › **ADR-0033**

## Statut

**Accepté par l'auteur le 2026-12-22**, à l'issue de la table d'experts du 2026-12-21 (#1031). Les
décisions D0 à D10 sont validées, chacune porte la ligne `**Décision (validée par l'auteur le <date>) :**`.

**Un point reste ouvert, à dessein** : l'origine de l'agent du Deck (D9) — l'auteur s'oriente vers la
réutilisation de l'agent de l'application, sans la figer. Elle se tranche dans #539, après un essai réel.

Scénarios : [catalogue « agents hébergés »](scenarios/agents.md).

## Contexte

Le module `@nodefony/langchain` (#1016, `private: true`) est un essai : il mélange ce qui est propre
à LangChain — boucle (`src/modules/langchain/nodefony/src/runAgent.ts#runAgent`), pont d'outils
(`src/modules/langchain/nodefony/src/toLangchainTool.ts#toLangchainTool`), mémoire — et ce qui ne
l'est pas — outils gouvernés, identité, transport, événements, page. Le plan de l'Epic #1024 visait
un contrat d'hôte neutre et un adaptateur par moteur, sur le patron d'`orm-core`
([ADR-0003](0003-orm-core-abstraction-repository-multi-orm.md)).

L'auteur a mis en doute la couche d'abstraction elle-même (21 déc.) : on ne sait pas quels
moteurs compteront, et le paysage change vite. D'où la **question 0** — faut-il un contrat ? — et
le critère : **le coût d'avoir tort dans un paysage qui bouge**. L'auteur a aussi posé une
exigence : **A2A est très important à implémenter dans Nodefony**.

Ce qui rend la décision réversible ou non : `@nodefony/ai` est publié mais **expérimental**
(`nodefony.stability: "experimental"`) — son API peut changer en mineure
([politique de compatibilité](../guides/compatibilite.md), § Surfaces expérimentales). Le point de
non-retour est la **sortie de l'expérimental**, à sens unique. Les 16 paquets publiés sont
verrouillés sur la même version : une rupture dans l'un est une majeure de tous.

Faits relevés au code, qui pèsent sur toutes les options :

- **La voie d'outils en processus n'audite rien.** `src/packages/@nodefony/ai/nodefony/mcp/tools.ts#callMcpTool`
  ne trace pas ; seule la porte HTTP (`src/packages/@nodefony/ai/nodefony/mcp/gate.ts`) audite. Et elle
  ne revérifie pas les droits, À DESSEIN (une seule décision, à la collecte) : sa seule garde est
  une phrase de TSDoc, « ne jamais passer ici une liste non filtrée ».
- **La socket temps réel ne livrait pas l'annulation à une action** : le client parti, la boucle allait
  à son terme (`src/modules/langchain/nodefony/controllers/LangchainController.ts#LangchainController.ask`)
  — corrigé depuis par #1377 (D2). Le transport SSE, lui, l'avait déjà (`sse.onClose`, [SSE](../../src/packages/@nodefony/http/docs/sse.md)).
- **Le format d'événements est maison** (`src/modules/langchain/nodefony/interfaces/IAgentEvent.ts`, trois
  variantes, aucune d'erreur) et **copié sans test de parité** par l'aperçu Studio
  (`src/packages/@nodefony/studio/frontend/src/routes/ai/aiPreviewModel.ts#AgentEventType`, sept types différents).
- **Le texte d'ADR-0013 §8 était en avance sur le code** : il citait `@nodefony/llm` et
  `@nodefony/agent`, qui n'existent pas — corrigé avec D8.

## Normes et antériorités

Relevé du 2026-12-21, sources majoritairement secondaires ; versions à reconfirmer à la livraison.

| Norme / moteur                                                                                                                      | Frontière           | État                                                                                                                  | Ce que l'ADR en fait                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **MCP** révision 2026-07-28 (AAIF, Linux Foundation)                                                                                | agent ↔ outils      | sans état, extensions ; copie hors ligne (skill `nodefony-rfc`)                                                       | déjà implémenté ([ADR-0017](0017-ai-mecanique-mcp-hors-du-coeur.md)) ; la voie en processus s'aligne sur sa porte |
| **A2A 1.0.1** (AAIF)                                                                                                                | agent ↔ agent       | figé début 2026 ; >150 organisations ; SDK JS officiel ; liaisons JSON-RPC, SSE, gRPC, HTTP+JSON ; copie hors ligne   | porte entrante déclarée (D5)                                                                                      |
| **AG-UI 1.0** (CopilotKit)                                                                                                          | agent ↔ interface   | stable depuis le 2026-09-17 ; adaptateurs LangGraph, Mastra, Vercel ; portée par une société, aucune copie hors ligne | format proposé en option, jamais imposé (D3)                                                                      |
| **Flux UI du Vercel AI SDK 6**                                                                                                      | agent ↔ `useChat`   | protocole propre à Vercel, en SSE                                                                                     | traduction côté application (D3)                                                                                  |
| LangChain.js / LangGraph.js v1, Vercel AI SDK 6, Mastra 1.x, OpenAI Agents SDK (pré-1.0), Claude Agent SDK, Google ADK, AWS Strands | moteurs             | majeures fréquentes, plusieurs pré-1.0                                                                                | aucun n'entre dans un paquet publié (D0)                                                                          |
| [ADR-0003](0003-orm-core-abstraction-repository-multi-orm.md) — contrat + adaptateurs                                               | antériorité interne | vaut pour un domaine STABLE (SQL)                                                                                     | écarté ici : le domaine des agents ne l'est pas                                                                   |

## Décision

### D0 — Aucune abstraction de moteur publiée

**Décision (validée par l'auteur le 2026-12-21) :** aucune abstraction de moteur n'est publiée — ni
contrat d'hôte, ni paquet adaptateur, ni moteur propre. Deux précisions font partie du oui :

- **Le changement de moteur par une ligne de configuration est abandonné** (il figurait dans la
  décision du 30 nov., #1024) : on change de moteur en changeant de fichier — réécrit, ou
  régénéré par le gabarit de l'autre moteur (D10).
- **`ILLMProvider` ([ADR-0004](0004-inference-llm-backend-supervise.md), point 1) n'est pas tranché
  ici** : il reste au jalon 12 (#246), où il sera jugé au même critère (en a-t-on besoin, ou les
  fournisseurs propres aux moteurs suffisent-ils ?). Le reste d'ADR-0004 est inchangé.

**Le test qui sépare un bord permis d'une abstraction interdite** : un type publié ne nomme que ce
que Nodefony possède (outils, appelant, trace, annulation, transport), jamais ce que le moteur
possède (modèle, messages, étapes de la boucle, fil, graphe). **Exception (validée par l'auteur le
2026-12-22, D3)** : un type publié peut employer ces mots quand ce vocabulaire est
celui d'une **norme ouverte** (AG-UI), jamais quand il vient d'un moteur. **Garde à coder** : un contrôle qui
refuse toute dépendance d'un paquet publié vers un moteur d'agent (langchain, ai, @ai-sdk/_,
@mastra/_, @openai/agents, @anthropic-ai/claude-agent-sdk, @google/adk, @strands-agents/sdk) — vu
rouge une fois.

Nodefony ne publie ni contrat d'hôte (`IAgentHost`), ni paquet adaptateur par moteur, ni moteur
propre. Les moteurs sont du code d'**application** ; Nodefony fournit des exemples et des
gabarits (D10).

- **Table** : 6 sièges sur 6 écartent le contrat de moteur publié (B) et le moteur maison (D).
- **Pourquoi** : sous B, une majeure de moteur change la plage `peerDependencies` d'un paquet
  publié, donc une majeure des 16 (S-ag-25), et le contrat se cale sur la boucle d'UN moteur
  (S-ag-6) ; sous D, la parité avec LangGraph est hors de portée d'un mainteneur seul, et c'est
  le jalon 12 avancé de force (D8).

### D1 — Une voie d'appel d'outils gouvernée, UNIQUE, en processus

**Décision (validée par l'auteur le 2026-12-21) :** `@nodefony/ai` publie UNE fonction, liée à
l'appelant, par laquelle tout agent hébergé DANS le serveur appelle les outils de l'application, quel
que soit son moteur (l'assistant du Deck, hors du serveur, passe par la porte MCP : D9). Elle **collecte** (`collectMcpTools`), **appelle** (`callMcpTool`), **trace** et
**demande confirmation**. Elle vit à côté de `audit.ts` et naît `@experimental`.
`collectMcpTools` / `callMcpTool` restent publics mais cessent d'être la voie recommandée aux
agents. Deux précisions font partie du oui :

- **Pourquoi Nodefony, et seulement en processus** : derrière la porte HTTP, la trace est écrite
  par la porte (`gate.ts`, `audit.ts#formatToolCallLine`) et la confirmation est demandée à
  l'humain par le CLIENT MCP — la porte elle-même n'en a aucune. En processus il n'y a pas de
  client : Nodefony EST le client, et personne d'autre ne peut tenir ces deux rôles. La trace
  réutilise `formatToolCallLine` (une règle, une implémentation) ; la confirmation est à
  CONCEVOIR — forme candidate : `IConfirmRequest` du Deck
  (`src/nodefony/src/service/dev/promptAction.ts`, risque `read`/`write`/`destructive`,
  réponses calquées sur l'élicitation MCP), déclenchée par `readOnlyHint`/`destructiveHint`.
- **Sans humain pour confirmer** (agent sans page, S-ag-4 — validé par l'auteur le 2026-12-21) :
  un outil qui n'est pas `readOnlyHint: true` est **refusé**, sauf s'il est autorisé **par son
  nom** pour ce lancement (même forme que `agentTools.ts#IAgentToolsOptions.named`, #1028).
  Appui : spec MCP 2026-07-28, `server/tools.mdx` (« SHOULD always be a human in the loop with
  the ability to deny tool invocations ») ; sans annotation, la spec tient l'outil pour
  destructeur. Le refus revient au modèle en `isError`, se trace `refused`, et **nomme sa
  cause et le geste qui la lève** (déclarer l'outil en lecture seule, ou le nommer). Coût
  assumé : un outil généré par `nodefony create` naît `readOnlyHint: false`, donc refusé sans
  humain tant que le développeur n'a pas fait l'un de ces deux gestes.
- **Aucun plafond dans cette voie.** Le nombre d'étapes de la boucle appartient au moteur
  (LangGraph : `DEFAULT_RECURSION_LIMIT = 25`), et le nommer dans un type publié contredirait
  le test de D0 (« étapes de la boucle »). Le débit par appelant relève du transport : le
  limiteur de `@nodefony/http` (`docs/rate-limit.md`) compte par IP et, côté WebSocket, à la
  seule poignée de main — un flux de messages sur une socket ouverte n'est pas borné (S-ag-15).
  Les jetons se comptent chez le modèle.

**Garde à coder** : un test qui appelle en processus un outil d'écriture par cette voie et exige
une ligne de trace ET le passage par la confirmation — vu rouge une fois (voie débranchée).

- **Table** : attaquant, exploitant, mainteneur, contradicteur.
- **Scénarios** : S-ag-23 (écriture sans trace), S-ag-36 (liste non filtrée), S-ag-4 (agent sans
  page), S-ag-19 et S-ag-28 (ce que voit l'exploitant), S-ag-26 (rien de sensible dans le généré).
  S-ag-15 (coût) n'est plus traité ici : moteur et transport.

### D2 — L'annulation est livrée par le transport

**Décision (validée par l'auteur le 2026-12-21) :** une action temps réel (`@RealtimeAction`)
reçoit l'appel en cours, `IRpcCall` (`signal`, `progress`), en second argument — un
gestionnaire à un paramètre reste valide. **Aucun symbole neuf** : le cœur porte déjà le mécanisme
(`JsonRpcPeer.ts#JsonRpcPeer.registerCall`, signal abattu sur `$/cancelRequest` et à
`JsonRpcPeer.dispose`, créé à la première lecture) ; le défaut est que `RealtimeController`
enregistrait les actions par `register`, la variante non annulable. **Livré** par #1377 (10.1.0).

- **Arrêt** (ADR-0027, S-ag-27) : la phase 1 congédie les WebSocket en 1001
  (`http-kernel.ts#HttpKernel.drainTraffic`), la fermeture passe par `onFinish` puis
  `peer.dispose` — le signal tombe donc au drain. Établi par lecture, à prouver par le test de #1377.
- **Coût** : `registerCall` range chaque appel en cours dans une table (un objet et une entrée
  par appel, rendus à la réponse), même pour une action qui ne lit pas le signal. Aucun coût
  admis pour une action qui ne le demande pas : l'A/B de #1377 tranche entre « toutes les
  actions » et « celles qui le demandent ».

### D3 — Aucun format imposé sur le fil ; AG-UI de base en option

**Décision (validée par l'auteur le 2026-12-22) :** Nodefony transporte les événements d'un agent et
n'impose aucun format : l'application choisit le sien. `@nodefony/ai` propose **en option** de quoi
émettre la base d'**AG-UI**. Quatre précisions font partie du oui :

- **Périmètre** : début, fin et erreur d'exécution, texte au fil de l'eau, appels d'outils, usage de
  jetons en métadonnées. Hors périmètre : état partagé, sous-agents, interruptions et reprise.
- **Aucune dépendance ajoutée à l'application** : le paquet officiel `@ag-ui/core` ne sert que dans
  nos tests, pour vérifier que les messages émis sont conformes à ses schémas.
- **Expérimental par son propre symbole**, exporté par l'entrée racine (règles de D4). Publié
  seulement avec sa copie hors ligne et son contrôle de dérive, comme MCP et A2A (S-ag-33).
- **Ordre** : d'abord dans la démo LangChain (D7), à la place de `IAgentEvent` ; publié une fois que
  l'exemple Vercel AI SDK (#1025) l'emploie aussi — la règle des deux moteurs de D4.

**Pourquoi pas la cible officielle** : la 1.0.0 date du 2026-09-17 et la 1.0.7 du 2026-12-22, sous
une seule société. Passer de l'option à la cible plus tard ne casse rien ; l'inverse, si.

**Gardes à coder** : un test passe chaque message émis dans les schémas officiels ; un autre refuse
`@ag-ui/*` dans les `dependencies` et `peerDependencies` d'un paquet publié — vus rouges une fois.

Accord de la table : le format maison `IAgentEvent` n'est pas publié ; il disparaît, avec la copie de Studio
(une seule source, ou un test de parité). Le format porte une variante d'erreur et l'usage de
jetons (S-ag-9, S-ag-19).

**Ce que la table contestait**, tranché ci-dessus :

- le mainteneur fait d'**AG-UI** la cible sur le fil, et laisse la traduction vers le flux Vercel
  à l'application ;
- le gardien ne publie AUCUN format : tout se traduit côté application ;
- le contradicteur rappelle qu'AG-UI est la norme d'une société, vieille de trois mois, sans copie
  hors ligne (S-ag-33).

### D4 — Emplacement : `@nodefony/ai`, expérimental par son propre symbole

**Décision (validée par l'auteur le 2026-12-21) :** la fonction de D1 vit dans `@nodefony/ai`,
exportée par l'entrée RACINE. Aucun paquet nouveau ([ADR-0017](0017-ai-mecanique-mcp-hors-du-coeur.md)
a écarté « un paquet par capacité »), aucun sous-chemin neuf dans `exports`. Elle porte **sa
propre** étiquette `@experimental`, avec sa propre raison, **détachée du statut du paquet**.

- **Pourquoi détachée** : `@nodefony/ai` est expérimental pour suivre la spécification MCP
  (`nodefony.stability`, notice de `index.ts#AiModule`). Ce statut prend fin au rythme de MCP,
  pas à celui des agents. Lier les deux, c'est soit retenir le paquet pour une raison qui n'est
  pas la sienne, soit stabiliser la voie d'agents sans l'avoir décidé — la sortie est à sens unique
  (`docs/guides/compatibilite.md`, § « Surfaces expérimentales »). Le jour où le paquet sort, la
  fonction reste un symbole expérimental d'un paquet stable, cas que la politique prévoit déjà.
- **Sortie de l'expérimental de la fonction** (S-ag-31) : pas avant que **deux exemples de moteurs
  différents** appellent les outils par elle — l'exemple LangChain (D7) et l'exemple Vercel AI SDK
  (#1025). Un seul moteur ferait épouser à la fonction ses habitudes ; le second révèle ce qui
  était propre au premier.

**Garde à coder** : un test du paquet lit le `.d.ts` BÂTI de l'entrée racine
(`api-diff-core.mjs#readTypeSurface`, le lecteur unique de la surface) et exige l'étiquette
`@experimental` sur la fonction, quel que soit le statut du paquet — vu rouge une fois (étiquette
retirée). Raison : `check-symbol-stability.mjs` **saute les paquets expérimentaux**
(`packageStability(pkg) !== "stable"`) ; il ne voit donc pas l'étiquette aujourd'hui, et à la
sortie du paquet il n'exige une ligne au tableau de la politique QUE si l'étiquette est encore
là — une étiquette oubliée stabiliserait la fonction en silence. Après la sortie du paquet, ce
contrôle prend le relais.

- **Scénarios** : S-ag-31 (sortie de l'expérimental), S-ag-32 (symbole expérimental d'un paquet
  stable).

### D5 — A2A : une porte entrante déclarée, pour l'extérieur seulement

**Décision (validée par l'auteur le 2026-12-22) :** A2A est la **frontière externe** : la porte par
laquelle l'agent d'un tiers confie une tâche à celui de l'application. La page de chat et le Deck
n'en sont **pas** des clients : le chat passe par la socket ou SSE, et ses outils par D1 ;
l'assistant du Deck a sa propre voie (D9).

- **Pourquoi** : à 300 conversations par pod (~9 000 événements/s), le coût d'A2A face à un simple
  flux de jetons n'est pas mesuré (S-ag-7) ; l'annulation est déjà donnée par le transport (D2) ; et
  le chat n'a pas à attendre la porte, livrée après #1021.
- **Le prix accepté** : la reprise d'une conversation après coupure, ou sur un autre pod, reste à
  construire côté chat, depuis la mémoire en base (#1021, #1026 ; S-ag-10).

La porte elle-même, sur laquelle la table était d'accord :

- La porte se **déclare** sur le patron de `defineMcpGate` : `@nodefony/ai` ne monte aucune route.
- Elle porte **une seule liaison** au départ, JSON-RPC + SSE, déjà dans la pile (S-ag-35).
- Les tâches sont **stockées par contrat** et cloisonnées par **sujet**, jamais par jeton
  (S-ag-24, S-ag-10).
- Les **notifications poussées** passent par une liste d'hôtes autorisés, avec les adresses
  internes refusées par défaut (S-ag-39).
- La **carte racine et les tenants** ont un propriétaire désigné (S-ag-22).
- Plafonds de taille et de profondeur de délégation (S-ag-14), et un test de conformité garde le
  fil (S-ag-30).

Le client sortant vient ensuite, et ne relaie jamais le jeton de l'appelant ; la liaison gRPC
plus tard ([ADR-0026](0026-service-grpc-declare-par-un-module.md)). La porte se livre après la
mémoire en base (#1021).

**Ce que la table contestait**, tranché ci-dessus : la page de chat et le Deck deviennent-ils des **clients** de cette porte (option E
stricte : l'annulation, la reprise et le cas deux pods sont donnés par le modèle de tâche) ? Ou
A2A reste-t-il la **frontière externe** seulement, le chat passant par la socket ou SSE et D1 ?
Le développeur y voit un aller-retour A2A « juste pour afficher des jetons » ; le coût n'est pas
mesuré (S-ag-7).

### D6 — Droits : ceux de qui parle, en processus ; rôles du compte ∧ scopes du jeton, au-dehors

**Décision (validée par l'auteur le 2026-12-21) :** ce qui sépare les deux cas, c'est le JETON.

- **En processus, dans la session d'un utilisateur** (le chat) : l'agent n'est
  pas un tiers — aucun jeton, l'humain est là et confirme toute écriture (D1). Il a **les droits de
  qui lui parle**, ses rôles. C'est déjà ce que fait le POC
  (`LangchainController.ts#LangchainController`). Un outil à scope lui est ouvert si ces rôles
  couvrent déjà ce que le scope ouvrirait — la règle que `tools.ts#withholdReason` applique
  aujourd'hui au SEUL opérateur d'une porte non protégée, étendue à l'appelant de session, au même
  endroit. Doctrine du cœur (`adminCaller.ts#rolesFromScopes`) : un scope borne un jeton
  délégué ; en session directe, le rôle suffit.
- **Avec un jeton** (agent extérieur, un agent qui en appelle un autre) : c'est un **tiers**. Un
  jeton n'a pas de rôle ; l'application le rattache à un compte — celui qu'il désigne
  (`subjectPolicy: "require"`), ou un compte jetable aux rôles ÉCRITS dans la configuration
  (`ephemeralRoles`) — et ses droits sont **rôles du compte ∧ scopes du jeton**. Aucun scope ne
  se déduit jamais des rôles.
- **L'assistant du Deck** est hors processus (D9) : il a les droits que la porte MCP de développement
  accorde — les rôles d'opérateur sans pare-feu, ceux de son jeton quand la porte est protégée. Aucun
  passe-droit : les mêmes qu'un agent externe.
- **Au nom d'un utilisateur** (un agent tiers qui agit pour Alice) : échange de jetons RFC 8693,
  chaîne `act` — `tokenExchange` n'est qu'un emplacement de configuration, non implémenté.
  Renvoyé à D5.
- **Même identité ⇒ même ensemble d'outils** (S-ag-40) : `users` (garde de rôle) et
  `nodefony_admin_call` (scope `admin:read`) lisent le même plan d'administration ; ils
  répondent pareil à un même appelant.

**Pourquoi** : la recommandation de la table (« jamais de scope déduit des rôles, élargir exige un
jeton délégué », pour tout agent) contredisait le code — un administrateur au chat lisait les
comptes par `users` et se voyait refuser `nodefony_admin_call`, pour les mêmes données. Le
risque réel d'un agent en processus n'est pas l'agent, c'est le texte qu'il lit (injection) :
D1 y répond par la confirmation de toute écriture, et par le refus sans humain.

**Risque nommé, non tranché ici** : un outil en lecture ouvert sur l'extérieur
(`openWorldHint`) pourrait faire sortir ce que l'agent a lu — à poser dans la conception de la
confirmation de D1.

**Garde à coder** : par la voie de D1, un administrateur de session voit `users` ET
`nodefony_admin_call` ouverts ; un utilisateur ordinaire les voit fermés tous deux — vu rouge
une fois (règle de l'opérateur non étendue).

- **Scénarios** : S-ag-13 (héritage des droits, les deux sens), S-ag-40 (deux portes, deux
  générosités).

### D7 — Le POC reste une démonstration privée

**Décision (validée par l'auteur le 2026-12-22) :** `src/modules/langchain` reste une
**démonstration**, jamais un adaptateur ni un paquet.

- **Jamais publié** : `"private": true` dans son `package.json` — npm refuse de le publier.
- **Jamais en production** : l'application le charge en `policy: "dev"` (`nodefony.config.ts`) ;
  en production il n'est même pas importé.
- **Jamais une dépendance** : une application qui veut LangChain RECOPIE la façon de faire, elle
  n'importe pas ce module (D0).

Il tient deux rôles : la **vitrine** (la page de chat), et le **premier banc de D1** — l'un des
deux moteurs qui doivent traverser la fonction de D1 avant que D4 la rende stable.

**À reprendre** — dans le module, sans en faire un paquet :

- la mémoire en RAM (`MemorySaver`), perdue au redémarrage → avec #1021 ;
- le modèle Claude Code, qui lance un binaire par tour hors du superviseur
  ([ADR-0004](0004-inference-llm-backend-supervise.md), [ADR-0030](0030-services-portes-par-le-superviseur.md) D9,
  S-ag-16) ;
- appeler les outils par la fonction de D1 dès qu'elle existe ;
- appliquer la règle de droits de D6.

Retirés de la liste : **les conversations effacées par un autre visiteur** (S-ag-38), corrigé par
#1390 — le plafond commun de cent fils a disparu, un fil vit aussi longtemps que sa connexion ;
**l'annulation**, faite (#1377 — `LangchainController.ts#LangchainController`
passe `call.signal` à l'agent) ; **les plafonds par appelant**, qui ne sont plus le travail de
l'exemple — les étapes appartiennent au moteur, le débit au transport (D1, S-ag-15).

**Pourquoi** : une démonstration se recopie, ses défauts avec elle. Corriger le module n'en fait
pas un paquet ; le laisser tel quel apprend le défaut à qui le recopie.

**Garde** : chaque point « à reprendre » a son ticket — la mémoire (#1021), le modèle Claude Code
(#1400), la voie d'appel (#1027), les droits (#1394).

### D8 — Le moteur propre reste au jalon 12

**Décision (validée par l'auteur le 2026-12-22) :** #245 à #252 et #1064 restent au jalon
**12.0.0**, sans être avancés. Ils se disent eux-mêmes des ADRESSES, pas des spécifications, à
réécrire par l'audit qui ouvrira ce jalon. Seuls les préalables communs se paient maintenant :
D1 (la fonction d'appel d'outils) et D2 (l'annulation, livrée par #1377).

L'[ADR-0013](0013-terminal-de-developpement.md) §8 citait `@nodefony/llm`, `@nodefony/agent` et
`OllamaProvider`, dont aucun n'existe dans le dépôt : il renvoie désormais à D9 pour
la boucle d'outils, et au jalon 12 (#1064) pour le moteur propre. D9 a depuis tranché le foyer de
l'assistant et précisé ses amendements D6 et D7.

**Pourquoi** : bâtir le moteur avant que deux moteurs tiers aient traversé D1 (D4), ce serait
figer un contrat sur un seul exemple.

**Garde** : à la relecture côte à côte (avant « Accepté »), `rg "@nodefony/(llm|agent)\b" docs/adr`
ne rend que des mentions d'option écartée (ADR-0017) ou d'écart corrigé (ici) ; un paquet qu'un
ADR cite comme existant doit exister sous `src/packages/@nodefony/`.

### D9 — L'assistant du Deck : un worker porté par le superviseur, client MCP de l'application

**Décision (validée par l'auteur le 2026-12-22) :** la boucle de l'assistant du Deck (#539) tourne
dans un **worker** (`node:worker_threads`) du superviseur, créé à la première question. Cinq
précisions font partie du oui :

- **Les outils de l'application, par MCP seulement** : le worker n'a ni kernel ni conteneur vivants
  (`Nodefony.getKernel()` y rend `null`). La trace est écrite par la porte, la confirmation est
  demandée par le Deck, qui est le client (ADR-0013 §8).
- **Les messages vers le Deck, en AG-UI** (D3).
- **Il répond et débogue ; écrire du code est laissé aux agents externes**, branchés sur la même
  porte MCP. Les outils de Nodefony observent l'application, ils ne modifient pas les sources.
- **Le fichier du worker vit hors du cœur**, dans `@nodefony/ai` ; le superviseur n'en connaît que
  le chemin, comme pour les hôtes de l'[ADR-0030](0030-services-portes-par-le-superviseur.md). Le
  cœur n'importe toujours pas `@nodefony/ai`.
- **Le modèle et la boucle restent ouverts jusqu'à #539**. Aucun moteur n'est installé d'office (D0).

**Orientation de l'auteur (2026-12-22), pas encore figée : réutiliser le même agent partout.** L'agent
s'écrit une fois, dans l'application (gabarit de D10), et sert au chat, à la porte A2A (D5) et au
Deck, qui le charge. Seuls changent le modèle, les outils et la consigne qu'on lui passe : l'assistant
du Deck a les droits du développeur, l'agent du site ceux de son visiteur (D6). Nodefony n'aurait alors
aucune boucle à fournir, ce qui respecte D0 ; sans agent dans l'application, le Deck proposerait d'en
créer un.

Constaté : `src/modules/langchain/nodefony/src/runAgent.ts#runAgent`, sans modification, tourne dans un
worker et appelle un outil servi par MCP (modèle factice, serveur MCP de test) ; prêt en 3 s, 114 Mo
de plus pour le processus, serveur de test compris.

**Pourquoi** : l'utilisateur est le développeur, et le critère qui pèse le plus est de continuer
quand le serveur recharge ou plante. Dans le serveur, chaque modification de code couperait la
réponse en cours, et l'assistant manquerait quand l'application ne démarre plus. Les droits ne
départagent pas : sans pare-feu, la porte de développement donne déjà les rôles d'opérateur
(`DevkitService.ts`, `DEV_OPERATOR_ROLES`).

**Pourquoi un worker plutôt qu'un processus** : un arbitrage pondéré (2026-12-22, notes sur 300)
donnait 250 au processus porté, 185 au serveur, 155 au superviseur lui-même. L'auteur refuse un
processus de plus. Le worker n'a pas été noté ; il a été essayé sur un script minimal : une
exception, une mémoire épuisée (`resourceLimits`) et une boucle infinie laissent le parent vivant et
réactif. À vide, 7 Mo au plus contre 39 Mo pour un processus ; en important tout `nodefony` et
`@nodefony/ai`, 64 Mo et 1 s — n'importer que le nécessaire.

**Le prix accepté** : un plantage de Node lui-même emporterait le Deck ; serveur arrêté, les outils
de l'application manquent et il ne reste que le journal du Deck ; un modèle local garde son propre
processus (ADR-0004).

**À confirmer dans #539** : un essai dans le vrai Deck, avec un vrai modèle. En cas
d'échec, un processus porté par le superviseur remplace le worker sans toucher au reste, puisque les
deux bords sont des normes.

**Prérequis** : le client MCP de `@nodefony/ai` (`nodefony/mcp/client/`, réservé, pas écrit).

- **Scénarios** : S-ag-3 (assistant du Deck), S-ag-41 (lectures empoisonnées : contenu lu tenu pour
  non fiable, confirmation de tout geste qui modifie), S-ag-16 (Windows).

### D10 — Les moteurs : exemples et gabarits, jamais API

**Décision (validée par l'auteur le 2026-12-22) :** un gabarit par moteur, **généré** dans
l'application, réduit à une **traduction pure** (S-ag-26). Le gabarit change la FORME d'un outil,
jamais ce qu'il a le droit de faire :

- il recopie `name`, `description` et le schéma d'arguments dans la forme d'outil du moteur — seule
  chose qui diffère d'un moteur à l'autre ;
- il exécute par la fonction de D1, jamais par le `handler` de l'outil ; c'est elle qui refuse les
  arguments inconnus, exige les scopes, ferme l'outil à qui n'a pas le droit, demande la
  confirmation, trace et annule ;
- il rend le résultat au modèle en texte.

Le modèle est `toLangchainTool.ts#toLangchainTool` (72 lignes, qui passe aujourd'hui par
`callMcpTool`). Le critère : **une correction de sécurité qui oblige à retoucher le fichier généré
prouve qu'il n'était pas pur** — le fichier appartient à l'application, le générateur ne le met
plus à jour, seul `npm update` atteint ce qui est resté au framework.

**Ordre** : le premier gabarit vient après D1 et après les deux exemples de D4 (la démo LangChain,
D7, puis #1025 pour le Vercel AI SDK) ; chaque gabarit est tiré de son exemple.

Ce qui l'accompagne, écrit avec le premier gabarit :

- la CI existante des gabarits (`.github/workflows/scaffold.yml`, qui génère et compile des
  applications) compile chaque gabarit contre la version courante de son moteur (S-ag-34) ;
- un **skill livré** (`devkit/skills`) et une page de doc publique (`@nodefony/ai`), qui disent
  comment construire l'appelant depuis la session et comment annuler (S-ag-18) — aucun des dix-sept
  skills livrés ni `ai/docs/mcp.md` n'en parle aujourd'hui.

**Garde à coder** : un test lit chaque gabarit généré et refuse toute garde de droits recopiée
(`roles`, `scopes`, `readOnlyHint`, confirmation) ; à voir rouge une fois en y glissant un `if` sur
les rôles.

### Validation a posteriori (Q9)

| Livré                                                   | Verdict de la table                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| #1016 — agent LangChain hébergé                         | **exemple, à reprendre** (D7)                                                                    |
| #1023 — porte MCP générée sous le préfixe de son module | **conforme**                                                                                     |
| #1028 — outils d'autres modules nommés un par un        | **conforme** ; l'audit de la voie en processus manque (D1)                                       |
| Héritage des droits (rôles de session, aucun scope)     | **conforme** ; règle écrite en D6 : un outil à scope s'ouvre si les rôles de session le couvrent |

### Risque nommé, non traité

**S-ag-37 — injection puis exfiltration par deux outils de LECTURE** : la confirmation (ADR-0013
§8) ne voit rien, les deux sont `readOnlyHint`. Aucune option ne le ferme ; il relève de la garde
d'agent (#252).

## Alternatives écartées

- **B — contrat d'hôte publié et adaptateurs par moteur** : S-ag-25 (majeure des 16 à chaque
  majeure de moteur), S-ag-6 (contrat calé sur une boucle), coût de suivi N amonts pour un
  mainteneur seul.
- **D — moteur propre** : parité hors de portée, jalon 12 avancé de force (D8).
- **A pure — aucune brique, les seules normes sur le fil** : un agent hébergé ne traverse aucune
  porte, donc chaque application recopierait le pont sans trace ni confirmation (S-ag-23, S-ag-36).
  Retenue en partie : ce qui est publié vers l'extérieur reste une norme.
- **C pure — bords publiés, ponts générés porteurs de règles** : un correctif de sécurité
  n'atteindrait pas les ponts modifiés (S-ag-26) ; retenue réduite à D1 et D10.

## Ce que la table a dit

| Siège                       | Modèle | Choix                     | La raison qui compte pour son métier                                                   |
| --------------------------- | ------ | ------------------------- | -------------------------------------------------------------------------------------- |
| Contradicteur               | fable  | E (proposée par lui)      | seule frontière publiée = une norme de fondation déjà figée                            |
| Attaquant                   | fable  | E amendée par D1          | un point de décision unique, rejoué sur tous les transports                            |
| Mainteneur solo             | fable  | E, bords réduits à deux   | une majeure de moteur coûte zéro ligne publiée                                         |
| Gardien de la compatibilité | sonnet | E + bords `@experimental` | le point de non-retour franchi d'abord par un fil figé par un tiers                    |
| Exploitant                  | sonnet | E, D1 en préalable        | rien ne casse en silence si chaque appel est tracé et chaque boucle orpheline s'arrête |
| Développeur d'application   | sonnet | A (E pour exposer en A2A) | seule option codable AUJOURD'HUI avec les briques livrées                              |

## Conséquences

Tickets ouverts à l'acceptation :

- la voie d'outils tracée et confirmée (D1, D4) : #1027, réécrit ;
- la règle d'héritage des droits (D6) : #1394 ;
- les événements en AG-UI dans la démonstration, et le contrôle des dépendances de moteurs (D3, D0) :
  #1395 — la publication en option prend son ticket quand #1025 l'emploie aussi ;
- la porte A2A entrante (D5) : #1396 ;
- le client MCP de `@nodefony/ai`, prérequis de l'assistant du Deck (D9) : #1397 ;
- le débit des messages sur une socket ouverte, que le limiteur par IP ne borne pas (S-ag-15) : #1398 ;
- le gabarit, le skill livré et la doc (D10) : #1399 ;
- la reprise du POC (D7) : #1400, et #1021 pour la mémoire.

Déjà faits : l'annulation d'une action temps réel (D2, #1377), les conversations effacées par un autre
visiteur (D7, #1390), la correction d'ADR-0013 §8 (D8, D9).

Les autres enfants de l'Epic #1024 (#1003, #1025, #1026, #1029, #1030) sont réécrits selon ces décisions.

## Références

- Ticket #1031, Epic #1024, Epic #1064.
- [Catalogue de scénarios « agents hébergés »](scenarios/agents.md).
- [ADR-0004](0004-inference-llm-backend-supervise.md), [ADR-0013](0013-terminal-de-developpement.md),
  [ADR-0017](0017-ai-mecanique-mcp-hors-du-coeur.md), [ADR-0021](0021-temps-reel-evenement-et-livraisons.md),
  [ADR-0022](0022-socket-temps-reel.md), [ADR-0026](0026-service-grpc-declare-par-un-module.md),
  [ADR-0030](0030-services-portes-par-le-superviseur.md).

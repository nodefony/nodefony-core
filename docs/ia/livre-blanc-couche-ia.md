---
title: "Nodefony — Vision : une couche IA agentique maîtrisée"
lang: fr
type: livre blanc
version: 0.2 (brouillon)
audience: ingénieurs et chercheurs en IA, décideurs techniques
auteur: Christophe Camensuli
date: 2027-01-02
licence: Apache 2.0 (open source)
---

# Livre blanc — Vision : une couche IA agentique maîtrisée

> **Où on en est.** Le socle (serveur, transport, injection, sécurité, observabilité) est
> opérationnel et testé. Côté IA, une application peut déjà ouvrir ses outils à un agent par une
> **porte MCP** (livrée, expérimentale). Le reste est décidé ou à l'état de vision : le §5 dit,
> ligne par ligne, ce qui existe. Ce document décrit une architecture, pas un produit fini.

---

## Résumé exécutif

Mettre une IA générative en production suppose aujourd'hui d'assembler à la main trois
mondes qui ne se parlent pas : un **serveur** web (NestJS, Express), une **bibliothèque
IA** (LangChain, LlamaIndex) et une couche de **gouvernance** bricolée par-dessus. Chaque
couture est une dette technique et un risque de conformité.

Nodefony réunit ce qui entoure l'agent : **serveur et gouvernance des outils sont le même
framework**, dans le même runtime. **Le moteur de l'agent reste au choix de l'application** :
Nodefony n'en publie aucun, il l'héberge et gouverne les outils qu'il appelle. Le
différenciateur tient en trois propriétés natives : HTTP et WebSocket co-citoyens (transport
idéal du streaming LLM), un conteneur d'injection de dépendances (les outils et l'hôte de
l'agent sont des services testables), et une **observabilité IA-first** où l'agent consomme les
mêmes sondes que le tableau de bord d'administration.

Ce document décrit une **architecture cible** et les **décisions structurantes** déjà
prises. La conformité (souveraineté, AI Act, RGPD) y est une **contrainte de conception**,
non une option ajoutée après coup.

---

## 1. Contexte et problème

Un pipeline RAG qui fonctionne dans un notebook ne fait pas un produit. Le porter en
production exige trois couches que les écosystèmes actuels fournissent séparément :

1. **Un serveur** capable de streamer la réponse du modèle en temps réel — sans quoi
   l'utilisateur attend plusieurs secondes devant un écran figé.
2. **Une orchestration** des sous-agents, des outils (_tools_) et des appels de fonction,
   qui soit testable, injectable et observable.
3. **Une gouvernance** : d'où vient cette réponse ? quelles sources ? quelles données
   personnelles ont transité ? qui valide l'action que l'agent veut exécuter ? le modèle
   tourne-t-il en interne ou chez un cloud étranger ?

Ces trois couches proviennent d'écosystèmes distincts assemblés manuellement. **Chaque
point de jonction est une dette et un angle mort de conformité.** Nodefony fournit la première
et la troisième dans un seul framework. La deuxième appartient au moteur d'agent que
l'application choisit ; Nodefony lui donne des outils gouvernés, un transport et l'annulation.

### 1.1 Mission

Nodefony vise à devenir une **plateforme Node.js générique pour construire des agents IA
métier**. Le framework fournit des briques réutilisables (transport, outils gouvernés,
identité de l'appelant, annulation, trace) ; le développeur apporte la logique métier et choisit
son moteur d'agent. Le framework vise à prendre en charge la gouvernance, la sécurité, le
monitoring et la conformité (état réel : §5).
**Aucun composant du cœur ne connaît le métier** : c'est un invariant.

### 1.2 Cas d'usage cibles

Tous reposent sur les mêmes briques — seuls le corpus et les règles métier changent :

| Domaine                     | Usage type                                          |
| --------------------------- | --------------------------------------------------- |
| Juridique (avocat, notaire) | Retrieval sur corpus juridique + agents spécialisés |
| Gestion de patrimoine       | Retrieval sur rapports financiers + simulateurs     |
| Support client              | Retrieval documentaire + agent conversationnel      |
| Médical                     | **Mode souverain obligatoire** (données de santé)   |
| Défense                     | **Air-gap + modèle local + audit signé**            |

### 1.3 Deux niveaux

Nodefony s'articule en deux niveaux superposés :

- **Niveau 1 — framework web temps réel** _(migré, opérationnel)_ : Kernel, conteneur DI,
  _module system_, serveurs HTTP/HTTPS/HTTP2/WS/WSS natifs Node.js, router unifié HTTP+WS
  via un contexte unique, sécurité, sessions, adaptateurs ORM.
- **Niveau 2 — plateforme agentique** _(commencé)_ : la couche IA décrite dans ce document,
  qui s'appuie intégralement sur le niveau 1. La porte MCP serveur est livrée ; le reste est au §5.

La migration TypeScript du niveau 1 n'est pas une fin en soi : c'est la **fondation typée**
(interfaces génériques `I*`, DI typé, streaming WS natif, modules publiables
indépendamment via rolldown `preserveModules`) sans laquelle le niveau 2 ne pourrait être
générique et réutilisable. Chaque interface du niveau 1 est pensée pour être étendue par
l'agentique (un contexte qui sait s'il est WebSocket, une session qui portera la mémoire
d'agent, un `@Module` qui vaut pour le HTTP comme pour un agent).

---

## 2. Architecture de la couche IA

### 2.1 Des capacités, pas une liste de modules figée

La couche IA se raisonne en **capacités** (le _quoi_), pas en découpage figé. La première
version du plan IA (un module par couche, dont un module « RAG » monolithique) date de
l'ère pré-agentique et est explicitement remise à plat. La pensée agentique moderne change
la donne : le **retrieval n'est pas nécessairement un module** — c'est souvent un **outil
(_tool_) que l'agent appelle dynamiquement** (il décide quand chercher, quoi chercher, s'il
relance une recherche), et non un pipeline « chunk → embed → top-K → prompt » figé
d'avance. Le découpage de ces capacités en modules est une **décision d'architecture
ouverte** (cf. §4.2).

Capacités de la couche IA (le _quoi_, stable) :

```
┌─────────────────────────────────────────────────────────────┐
│  CAPACITÉS IA (le QUOI — stable)        Découpage en modules  │
│                                          = QUESTION OUVERTE   │
│                                                               │
│  • Orchestration         moteur au choix de l'application ;   │
│                          Nodefony : outils, flux, annulation  │
│  • Gouvernance ★         zones, PII, audit signé, circuit     │
│                          breaker, validation humaine          │
│  • Mémoire               court / long / épisodique            │
│  • Grounding/retrieval   ← tool(s) appelé(s) par l'agent,     │
│                            PAS forcément un module « RAG »    │
│  • Index vectoriel       pgvector / Qdrant / Chroma           │
│  • Accès modèle          1 interface, N back-ends             │
│                          (API distante, ou Ollama en local)   │
├═════════════════════════════════════════════════════════════┤
│  CŒUR NODEFONY (le COMMENT — déjà migré, opérationnel)        │
│  • HTTP + WebSocket co-citoyens  → transport du streaming LLM │
│  • DI Container (@injectable/@Inject) → orchestration         │
│  • ALS requestId → corrélation log ↔ requête ↔ appel modèle   │
│  • syslog transports → audit IA tracé                         │
└─────────────────────────────────────────────────────────────┘
```

Le bloc « cœur » du bas est en place. Au-dessus, seule la porte MCP serveur est livrée ; les
autres étages sont décidés ou à l'état de vision (cf. §5).

### 2.2 Invariants de conception

- **Streaming natif** : `AsyncGenerator` côté serveur, WebSocket Nodefony côté client. Le
  WebSocket n'est pas un module additionnel : c'est un citoyen de première classe du même
  contexte _controller_ que le HTTP. Le streaming LLM est le cas d'usage **idéal** de
  cette dualité — c'est ce qui a motivé le design dès l'origine.
- **Tout injectable** : l'hôte d'un agent, un _retriever_, un fournisseur de modèle sont des
  services du conteneur DI. Donc mockables, testables, interchangeables. La boucle de l'agent et
  ses sous-agents restent l'affaire du moteur choisi par l'application.
- **Mode souverain de bout en bout** : la pile doit pouvoir tourner **en local, air-gap**
  (Ollama + pgvector, zéro appel sortant). La souveraineté est une contrainte de
  conception, pas un mode de déploiement particulier.
- **Gestion mémoire stricte** : tout service IA expose un `shutdown()` qui libère ses
  ressources (annulation des `AbortController`, `releaseLock()` des _readers_,
  `clearTimeout`, fermeture des connexions). Le streaming et les appels longue durée sont
  les premiers candidats aux fuites — le cycle de vie est donc explicite, pas implicite.
  C'est la déclinaison IA de la règle perf/mémoire du framework.
- **Validation par contrat** : toute entrée externe et tout _tool_ sont validés par schéma
  (Zod) — bornes strictes, listes blanches, pas de chaîne libre. La même discipline qui
  sécurise les contrôleurs HTTP s'applique aux _tools_ d'agent.

### 2.3 Le différenciateur

> Le moteur d'agent appartient à l'application. Nodefony fournit ce qu'aucun moteur ne donne :
> le serveur, les droits de l'appelant sur chaque outil, la trace et l'annulation — dans le même
> runtime, avec introspection de son propre modèle.

Une bibliothèque comme LangChain n'est donc pas une concurrente : c'est un moteur que Nodefony
**héberge**. La démonstration `src/modules/langchain` du dépôt le montre : un agent LangChain y
appelle les outils de l'application, selon les droits de la personne qui lui parle. C'est un
exemple à recopier, pas un paquet publié. Changer de moteur, c'est changer ce fichier-là, pas
l'application.

_Décision détaillée : [`docs/adr/0033-hote-d-agents-normes-comme-frontieres.md`](../adr/0033-hote-d-agents-normes-comme-frontieres.md)._

Ce que ce positionnement rend possible nativement :

- **Observabilité IA-first.** Les sondes du framework (débit, latence, requêtes lentes
  avec SQL **paramétré et expurgé**, graphe d'entités, _event-loop_) sortent en JSON
  structuré sur un _data plane_ unique. Un agent IA consomme **exactement les mêmes
  points d'accès** que le tableau de bord d'administration. Il peut donc lire l'état du
  système, corréler, expliquer en langage naturel et suggérer des actions (créer un
  index, réécrire une requête) — parce qu'il dispose à la fois du SQL et du schéma. Le
  framework devient capable de se documenter et de se diagnostiquer lui-même.
- **Introspection vivante.** Nodefony connaît son propre modèle (entités, relations,
  services DI, routes, métriques runtime). Croiser cette introspection avec un modèle de
  langage produit un assistant qui explique à l'utilisateur ce qu'il observe, toujours à
  jour, jamais codé en dur.

---

## 3. Gouvernance des données et conformité

Un agent IA d'entreprise est d'abord un **problème de gouvernance**. Nodefony l'aborde sur cinq
axes. **Cette section décrit la cible** : ce qui existe aujourd'hui y est signalé, le reste est
au futur (état détaillé : §5).

### 3.1 Souveraineté — la donnée ne sort pas sans décision explicite

- **Mode local / air-gap** comme contrainte de premier ordre : Ollama pour l'inférence,
  pgvector pour les embeddings, **zéro dépendance à un cloud étranger**. Décisif pour la
  défense, la santé et le secteur public.
- Le choix du fournisseur (`ILLMProvider`) est une **frontière explicite** : la
  configuration détermine quelles données partent vers quel modèle, chez quel hébergeur.
  Les fournisseurs européens et les modèles locaux (Ollama) seront des citoyens de première
  classe.

### 3.2 Conformité AI Act (en vigueur depuis 2025)

- **Traçabilité des sources** : le grounding citera ses sources par construction. Une
  réponse d'agent sera rattachable aux documents qui l'ont produite — exigence directe de
  l'AI Act en matière de transparence.
- **Contrôle humain obligatoire** en zones sensibles : une action en zone `restricted`
  exigera une validation humaine avant exécution (mécanisme d'_approval_).
- **Audit signé** : chaque décision, chaque appel de modèle, chaque action d'agent devra être
  journalisé, corrélé par `requestId` (ALS) et signé. Aujourd'hui, le journal d'audit de
  sécurité est en **ajout seul, sans signature**, et la porte MCP trace chaque appel d'outil ;
  un agent hébergé dans l'application, lui, n'est pas encore tracé (#1027).

### 3.3 Protection des données personnelles (RGPD)

- **Détection et filtrage des données personnelles (PII)** au niveau de la couche de
  gouvernance : les PII devront être identifiées et maîtrisées **avant** tout transit vers un
  modèle. Rien n'est livré sur ce point.
- **SQL paramétré et expurgé** dans toutes les sondes : les requêtes exposées à
  l'observabilité (et donc potentiellement à un modèle d'analyse) ne contiennent jamais de
  valeur ni de secret — uniquement des paramètres substitués. C'est une règle de
  conception du _data plane_.

### 3.4 Garde-fous d'exécution

La gouvernance transformera « un agent qui répond » en « un agent déployable en
entreprise ». Aucun de ces garde-fous n'est livré (#252), sauf la base du RBAC :

- **Zones de confiance** (`public` / `restricted` / …) qui conditionneront les droits d'un
  agent.
- **Disjoncteur (_circuit breaker_)** : coupera automatiquement un agent qui dérive (boucle,
  coût qui explose, comportement anormal).
- **Workflow d'approbation** : validation humaine en boucle pour les actions à fort
  impact.
- **Audit signé** des décisions, adossé au RBAC du module de sécurité.
- **Garde-fous chiffrés par défaut** (valeurs envisagées, surchargeables) : `maxTokens`
  4096, file d'attente max 500, _timeout_ par tâche 30 s, 2 tentatives max, 100 connexions
  concurrentes max. Ces bornes plafonneraient le coût et l'impact d'un agent qui dérive, en
  amont même du disjoncteur.

### 3.5 Zero Trust hérité du cœur

La couche IA ne réinvente pas la sécurité : elle hérite du firewall applicatif, du JWT
_stateless_, du RBAC et des décorateurs de sécurité (`@IsGranted`, `@CurrentUser()`, …)
du module `@nodefony/security`. Un _tool_ d'agent est soumis aux **mêmes** règles
d'autorisation qu'un point d'accès HTTP. Aucune porte dérobée par l'IA.

---

## 4. Décisions d'architecture

### 4.1 L'inférence : orchestrée, jamais exécutée par le cœur (ADR-0004)

Ollama fait tourner un modèle local et l'expose ; la question se pose donc de savoir si
Nodefony devrait exécuter le modèle **lui-même**, dans son process. C'est techniquement
possible (`node-llama-cpp`, `transformers.js`). **La décision est tranchée : non, jamais
dans le cœur.** Trois raisons non négociables :

- **Les deux plans ne scalent pas de la même manière.** Le serveur HTTP/WS est léger et
  scale horizontalement (1 _pod_ = 1 process). L'inférence est lourde, liée au GPU, et ne
  se duplique pas (la VRAM coûte cher). Embarquer le modèle reviendrait à dupliquer 4 à
  30 Go de poids à chaque réplique du serveur. Les deux plans doivent scaler
  **séparément**.
- **Cela saturerait l'_event-loop_.** Une inférence monopolise le CPU/GPU plusieurs
  secondes ; dans le pipeline _request_ mono-thread de Node, elle bloquerait toutes les
  autres requêtes (latence p99 dégradée).
- **Faire tourner un modèle est un métier à plein temps** (quantization, gestion VRAM,
  _KV-cache_, _batching_, runtimes ML en évolution constante) — hors du périmètre d'un
  framework applicatif. Node ne fait de toute façon que piloter du code natif.

Le design retenu, **déjà éprouvé pour le frontend** (`ViteSupervisor` ne réimplémente pas
Vite, il le supervise) : un **backend d'inférence supervisé** derrière l'interface
`ILLMProvider` / `IInferenceBackend`. Nodefony pourra lancer Ollama en sous-process,
télécharger le modèle si absent, attendre sa disponibilité et l'exposer — via **une ligne
de configuration**, sans commande manuelle. Le modèle vivra dans **son** process, supervisé,
et le backend sera interchangeable par configuration (Ollama local ↔ vLLM GPU ↔ API
distante). Rien de cela n'est codé, et l'utilité de `ILLMProvider` sera rejugée (#246) : les
fournisseurs propres aux moteurs d'agents suffisent peut-être.

> Nodefony **orchestre** l'inférence (cycle de vie, interchangeabilité, gouvernance), il
> ne l'**exécute** pas — comme un orchestrateur ne calcule pas : il place et supervise.

_Décision détaillée : [`docs/adr/0004-inference-llm-backend-supervise.md`](../adr/0004-inference-llm-backend-supervise.md)._

### 4.2 Découpage en capacités, le retrieval comme outil

Le découpage des capacités (§2.1) en modules n'est pas figé. En particulier, le
**grounding/retrieval** est conçu comme un ou plusieurs **outils appelés dynamiquement par
l'agent** (_agentic RAG_), et non comme un pipeline monolithique imposé. Cette ouverture
préserve la rigueur (qualité du _retrieval_, métriques d'évaluation) tout en gardant le
framework générique : la frontière exacte entre module, service et simple _tool_ reste un
choix d'architecture à arbitrer.

---

## 5. État d'avancement

L'état au 2 janvier 2027, en trois mots : **LIVRÉ** (dans le code, avec sa version), **DÉCIDÉ**
(un ticket le porte, avec le jalon visé), **VISION** (rien d'arrêté).

| Composant                                       | État                                 | Preuve                                            |
| ----------------------------------------------- | ------------------------------------ | ------------------------------------------------- |
| **Cœur Nodefony** (serveur, DI, sécurité, flux) | LIVRÉ (10.0.0)                       | `Kernel.ts#Kernel`, `SseStream.ts#SseStream`      |
| Porte MCP **serveur**                           | LIVRÉ (10.0.0, expérimental)         | `gate.ts#defineMcpGate`                           |
| Outils servis selon les droits de l'appelant    | LIVRÉ (10.0.0, expérimental)         | `tools.ts#collectMcpTools`                        |
| Trace des appels d'outils par la porte MCP      | LIVRÉ (10.1.0, à paraître)           | `audit.ts#formatToolCallLine`                     |
| Annulation d'un agent par la socket             | LIVRÉ (10.1.0, à paraître)           | `JsonRpcPeer.ts#IRpcCall`, #1377                  |
| Agent d'un moteur tiers, hébergé                | LIVRÉ en démonstration, non publiée  | `runAgent.ts#runAgent`                            |
| Trace et confirmation pour un agent hébergé     | DÉCIDÉ (10.2)                        | #1027                                             |
| Porte A2A entrante                              | DÉCIDÉ (10.2)                        | #1396                                             |
| Mémoire de l'agent en base                      | DÉCIDÉ (10.2, dans la démonstration) | #1021                                             |
| Recherche par le sens (_retrieval_)             | DÉCIDÉ (10.2, essai)                 | #1030 ; colonne livrée : `colKit.pg.ts#colVector` |
| **Client** MCP                                  | DÉCIDÉ (12.0)                        | #1397                                             |
| Accès modèle (`ILLMProvider`)                   | VISION, à rejuger (12.0)             | #246                                              |
| Moteur d'agent propre à Nodefony                | VISION, aucun n'est publié           | #250, ADR-0033 (D0, D8)                           |
| Zones de confiance, PII, disjoncteur            | VISION                               | #252                                              |
| Audit signé                                     | VISION ; journal en ajout seul livré | `IAuditStore.ts#IAuditStore`                      |

**En clair** : le serveur, le transport, l'injection, la sécurité et l'observabilité sont faits
et testés. Un agent extérieur peut déjà appeler les outils d'une application. Ce qui manque le
plus, c'est la gouvernance de l'agent hébergé : sa trace, la confirmation de ses actions, ses
limites.

---

## 6. Feuille de route et vision à long terme

> Cette section décrit la **destination**, pas l'état présent (cf. §5). Elle guide les
> choix de conception dès aujourd'hui : toute décision prise pendant la migration doit
> rester découvrable, testable et pilotable, pour servir cette cible.

### 6.1 Standards agentiques à supporter

| Standard      | Ce que cela apporte                                         | Priorité  | État                                                             |
| ------------- | ----------------------------------------------------------- | --------- | ---------------------------------------------------------------- |
| **MCP**       | Exposer les outils d'une application, en consommer d'autres | Critique  | serveur LIVRÉ (expérimental) ; client DÉCIDÉ (#1397)             |
| **Tool Use**  | Outils à schéma JSON, déclarés par un module                | Critique  | LIVRÉ (`Module.ts#Module.getMcpTools`) ; depuis une route : #503 |
| **Streaming** | SSE + WebSocket natif pour les tokens du modèle             | Critique  | LIVRÉ (`SseStream.ts#SseStream`)                                 |
| **RAG**       | Recherche vectorielle (comme capacité, cf. §4.2)            | Critique  | DÉCIDÉ, à l'essai (#1030)                                        |
| **Mémoire**   | Conversation gardée en base, puis mémoire longue            | Important | DÉCIDÉ (#1021) ; mémoire longue : VISION (#249)                  |
| **A2A**       | Recevoir une tâche de l'agent d'un tiers                    | Important | DÉCIDÉ (#1396)                                                   |

> **Leçon de terrain sur MCP** : un essai a montré qu'un agent de code **n'appelle pas
> spontanément** un outil MCP à description neutre lorsqu'un _skill_ auto-déclenché couvre le
> même besoin. Le déclenchement dépend de la visibilité de la description et de la concurrence
> avec d'autres surfaces : il se conçoit explicitement.

### 6.2 Un Studio qui se documente lui-même

L'aide contextuelle (bulles d'information ⓘ) aujourd'hui rédigée à la main sera **générée
par IA** à partir de l'introspection vivante du framework (modèle ORM canonique, graphe
symbolique `.ai/symbols.json`, configuration, routes, métriques runtime). Le Studio
expliquerait alors automatiquement chaque écran et chaque contrôle, avec une documentation
toujours à jour. Aucun framework concurrent ne combine nativement serveur, IA et
introspection de son propre modèle.

### 6.3 De l'observabilité aux _insights_

Parce que les sondes et le tableau de bord partagent le même _data plane_ (§2.3), un agent
peut consommer l'état du système, **détecter les dérives** (débit anormal, latence qui
monte, requêtes lentes récurrentes), **corréler** (par exemple distinguer une saturation
de l'_event-loop_ d'un problème de base), **expliquer** en langage naturel et **suggérer**
des optimisations (création d'index, réécriture de requête) — puisqu'il dispose à la fois
du SQL paramétré et du schéma. Restitution dans un panneau « Insights » du Studio ; les
actions correctives restent réservées au mode développement et soumises au RBAC.

### 6.4 Génération de modules assistée par IA

Depuis le tableau de bord, l'agent analyse le projet existant, produit une `ModuleSpec`
**validée par schéma (Zod)**, présente un _diff_, et n'écrit les fichiers qu'**après
validation humaine**. Jamais d'écriture automatique sans confirmation. Cette voie remplace
à terme le _scaffolding_ CLI déterministe par une génération contextuelle et contrôlée.

### 6.5 Agent vocal temps réel (Phase 15)

Sur le transport temps réel natif, une chaîne PSTN → Asterisk → mediasoup → STT → modèle
de langage → TTS → retour permet de bâtir un **agent IA vocal téléphonique**. Les flux
média binaires transitent par les transports dédiés (pod-à-pod), sans surcharger le plan
de messages.

### 6.6 Auto-développement — Nodefony se code lui-même

C'est l'aboutissement de la démarche. **Une première partie existe** : `@nodefony/devkit` ouvre,
en développement seulement, une porte MCP dont les outils `nodefony_*` décrivent l'application
(routes, services, configuration, diagnostic, documentation, profilage :
`tools.ts#BUILTIN_MCP_TOOL_KEYS`). Un agent de code s'en sert déjà pour observer. **La suite est
une VISION** : lui donner de quoi intervenir seul sur le framework lui-même, à partir de :

- un **graphe symbolique** interrogeable en O(1) (relations inverses : qui étend, qui
  implémente, qui utilise) plutôt qu'un _grep_ du dépôt ;
- une **suite mémoire/CPU déterministe** donnant un signal binaire (conforme / régression) ;
- un **démarrage fiable et des logs filtrables** pour une boucle exécutable sans humain ;
- une **documentation structurée** (TSDoc + `docs/`) que le retrieval exploite pour éviter
  les hallucinations.

La boucle visée est un **Red-Green-Refactor** : l'agent édite, lance le banc
mémoire/CPU, **rejette son propre code si un seuil régresse**, puis présente une _pull
request_ avec un rapport avant/après. Garde-fous non négociables : **aucun _merge_ sans
décision humaine** ; le framework reste conçu et architecturé par un humain (licence
Apache 2.0). À noter : ces outils existent déjà, en MCP pour l'observation, sous forme de
_skills_ et de commandes pour le reste ; c'est la boucle autonome qui reste à construire.

> Aboutissement : **Nodefony comme référence du développement classique et agentique** —
> un framework capable d'expliquer, de diagnostiquer et de maintenir le framework qui le
> porte, sur des bases ouvertes et souveraines.

---

## 7. Conclusion

Nodefony ne cherche pas à concurrencer les producteurs de modèles, ni les bibliothèques
d'agents : il fournit le **framework runtime** qui les met au travail dans une application
réelle — avec le streaming, des outils servis selon les droits de chacun, et un **mode
souverain** comme contrainte de conception. L'orchestration reste au moteur que l'application
choisit ; la **gouvernance** est le travail de Nodefony. Le socle est mûr, la première porte IA
est ouverte, et le §5 dit ce qui reste à construire.

_Projet open source sous licence Apache 2.0 — [github.com/nodefony/nodefony-core](https://github.com/nodefony/nodefony-core). Contributions et échanges bienvenus : ccamensuli@gmail.com._

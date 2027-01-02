---
title: "Nodefony — Vision : une couche IA agentique maîtrisée"
lang: fr
type: livre blanc
version: 0.3 (brouillon)
audience: ingénieurs et chercheurs en IA, décideurs techniques
auteur: Christophe Camensuli
date: 2027-01-02
licence: Apache 2.0 (open source)
---

# Livre blanc — La couche IA de Nodefony : héberger des agents, gouverner leurs outils

> **L'essentiel.**
>
> - **Aujourd'hui** : une application Nodefony ouvre ses outils métier à n'importe quel agent par
>   une **porte MCP** (_Model Context Protocol_, le protocole par lequel un agent appelle les
>   outils d'un logiciel). Chaque appelant ne voit que les outils auxquels il a droit. Livré depuis
>   la 10.0.0, dans un paquet déclaré expérimental.
> - **Le parti pris** : Nodefony ne publie **aucun moteur d'agent**. Le moteur (la boucle, le
>   modèle, la mémoire) est un choix de l'application. Nodefony l'héberge et **gouverne les
>   outils** qu'il appelle : droits, trace, annulation.
> - **Ce qui arrive (10.2)** : la même trace et une confirmation humaine pour l'agent hébergé dans
>   l'application, une porte **A2A** (_Agent2Agent_) pour recevoir les tâches de l'agent d'un
>   tiers, la mémoire de l'agent dans la base de l'application.
> - **Ce qui n'existe pas** : audit signé, filtrage des données personnelles, disjoncteur, zones de
>   confiance, et la trace d'un agent hébergé. Le §3 et le §5 le disent ligne par ligne.
>
> Ce document décrit une architecture et son état réel, pas un produit fini.

Trois mots d'état, et seulement trois : **LIVRÉ** (dans le code, avec sa version), **DÉCIDÉ** (un
ticket le porte, avec le jalon visé), **VISION** (rien d'arrêté). Chaque fait renvoie à sa preuve :
un symbole du code (un fichier et le nom qu'il déclare), une décision d'architecture (ADR) ou un ticket (`#N`).

---

## 1. Le problème et le parti pris

Mettre un agent en production demande trois choses, que l'on assemble aujourd'hui à la main :

1. **un serveur** qui pousse la réponse du modèle au fil de l'eau ;
2. **un moteur d'agent** : la boucle qui interroge le modèle, appelle des outils, recommence ;
3. **une gouvernance** : qui a le droit d'appeler quel outil, avec quelle trace, et qui peut
   arrêter l'agent.

Nodefony fournit la première et la troisième, dans le même processus. La deuxième appartient au
moteur que l'application choisit. Ce partage est une décision écrite (ADR-0033, D0) : les moteurs
changent de version majeure trop souvent pour qu'un framework en fige un dans son API.

### 1.1 Mission

Être la plateforme Node.js sur laquelle on **héberge** des agents métier. Le framework apporte le
transport, les outils gouvernés, l'identité de l'appelant et l'annulation. Le développeur apporte
le métier et choisit son moteur. Un invariant : **aucun composant du cœur ne connaît le métier**.

### 1.2 Cas d'usage visés

Les mêmes briques servent des métiers différents ; seuls le corpus et les règles changent :
recherche sur un corpus juridique ou financier, support client, et les secteurs qui imposent un
modèle local (santé, défense). Ce sont des cibles de conception, pas des références clientes.

### 1.3 Deux niveaux

- **Niveau 1, le framework web temps réel** — LIVRÉ (10.0.0) : noyau, injection de dépendances,
  serveurs HTTP et WebSocket dans le même contexte, sécurité, sessions, accès aux bases.
- **Niveau 2, la couche IA** — commencée : la porte MCP est livrée ; le reste est au §5.

---

## 2. Architecture

### 2.1 Qui fait quoi

```mermaid
flowchart TD
  U["Utilisateur ou agent extérieur"] -->|transport Nodefony : HTTP, WebSocket, SSE| M["APPLICATION : moteur d'agent au choix"]
  M -->|demande un outil| G["NODEFONY : droits, trace, annulation"]
  M -->|inférence| L["Modèle, servi ailleurs"]
  G -->|si l'appelant y a droit| O["APPLICATION : vos outils métier"]
```

_Figure 1 — Qui fait quoi. Le moteur décide quoi appeler ; Nodefony décide si l'appelant en a le droit._

| Capacité                | Qui la porte                                                                  |
| ----------------------- | ----------------------------------------------------------------------------- |
| Transport et flux       | Nodefony : HTTP, WebSocket, SSE (_Server-Sent Events_, flux poussé en HTTP)   |
| Outils et droits        | Nodefony : chaque module déclare ses outils, la porte les filtre par appelant |
| Boucle de l'agent       | le moteur choisi par l'application                                            |
| Mémoire de conversation | le moteur, rangée dans la base de l'application (DÉCIDÉ, #1021)               |
| Recherche documentaire  | un **outil** que l'agent appelle, pas un pipeline imposé (§4.2)               |
| Inférence               | un backend hors du processus (§4.1)                                           |
| Gouvernance de l'agent  | Nodefony : livrée à la porte MCP, décidée pour l'agent hébergé (§3)           |

### 2.2 Invariants de conception

- **Rien n'est payé sans être utilisé.** `@nodefony/ai` ne monte aucune route : une porte se
  déclare dans l'application (ADR-0017). Sans porte, le coût par requête est nul.
- **Défaut sûr.** Une porte non protégée n'accorde aucun rôle ; ses outils réservés restent cachés
  (`tools.ts#collectMcpTools`).
- **Une seule décision de droits**, prise quand la liste d'outils est composée. Un outil retenu
  n'est ni listé ni appelable : son existence n'est pas révélée.
- **Tout est injectable.** L'hôte d'un agent est un service du conteneur, donc remplaçable par un
  faux dans un test. La démonstration se teste avec un modèle factice (`runAgent.ts#runAgent`).
- **Le modèle ne tourne jamais dans le serveur** (ADR-0004, §4.1).
- **Annulation par le transport.** Le client part, le signal tombe : en SSE
  (`SseStream.ts#SseStream`), et sur la socket à partir de la 10.1.0.

### 2.3 Le différenciateur : des outils gouvernés

> Le moteur d'agent appartient à l'application. Nodefony fournit ce qu'aucun moteur ne donne :
> le serveur, les droits de l'appelant sur chaque outil, la trace et l'annulation.

Un agent extérieur appelle un outil par la porte MCP. Voici le trajet, tel qu'il est livré :

```mermaid
sequenceDiagram
  participant A as Agent extérieur
  participant P as Porte MCP
  participant O as Outil
  participant J as Journal
  A->>P: tools/list, avec ou sans jeton
  P->>P: garde : origine, adresse, jeton
  P->>P: ne garde que les outils de cet appelant
  P-->>A: liste : nom, schéma, lecture ou écriture
  A->>P: tools/call
  P->>O: exécute, sauf argument inconnu
  O-->>P: résultat
  P->>J: outil, issue, durée, appelant
  P-->>A: réponse, en flux si l'appel tarde
```

_Figure 2 — Trajet d'un appel d'outil par la porte MCP. La ligne de journal arrive avec la 10.1.0 ; le reste est en 10.0.0._

Un agent peut aussi tourner **dans** l'application. C'est ce que montre la démonstration
`src/modules/langchain` : un agent LangChain y appelle les outils de l'application selon les droits
de la personne connectée. LangChain n'est donc pas un concurrent : c'est un moteur **hébergé**. Ce
module est privé, chargé en développement seulement, et sert d'exemple à recopier (ADR-0033, D7).

Les deux voies ne sont pas au même niveau aujourd'hui :

```mermaid
flowchart TD
  E1["Agent extérieur, chez un tiers"] -->|MCP, avec son jeton| E2["Porte MCP : chaque appel est tracé"]
  E2 -->|droits du jeton| T["Outils de l'application"]
  H1["Page de chat, utilisateur connecté"] -->|socket| H2["Agent hébergé : ni trace ni confirmation"]
  H2 -->|droits de la session| T
```

_Figure 3 — Agent extérieur et agent hébergé. À gauche, la voie livrée. À droite, la démonstration : mêmes outils, sans trace ni confirmation tant que #1027 n'est pas livré._

**Les droits, en une règle** (ADR-0033, D6). Dans la session d'un utilisateur, l'agent a les droits
de qui lui parle. Avec un jeton, c'est un tiers : ses droits sont ceux du compte **et** ceux du
jeton, jamais plus. Même identité, mêmes outils, quelle que soit la porte : cette dernière règle
est DÉCIDÉE (#1394), pas encore appliquée à la session.

### 2.4 Les normes comme frontières

Nodefony ne publie pas de contrat propre entre l'application et son moteur. Les seules frontières
publiées sont des normes ouvertes (ADR-0033) :

```mermaid
flowchart TD
  CL["Client MCP : agent de code, assistant"] -->|MCP serveur : LIVRÉ| APP["Application Nodefony et son agent"]
  AG["Agent d'un tiers"] -->|A2A entrant : DÉCIDÉ| APP
  APP -->|AG-UI en option : DÉCIDÉ| UI["Interface : page de chat"]
  APP -->|MCP client : DÉCIDÉ| EXT["Serveur MCP extérieur"]
```

_Figure 4 — Les normes comme frontières. Une seule est livrée : le serveur MCP._

| Norme                                    | Frontière                       | État                                                              |
| ---------------------------------------- | ------------------------------- | ----------------------------------------------------------------- |
| **MCP**, côté **serveur**                | agent → outils                  | LIVRÉ (10.0.0, expérimental) : `gate.ts#defineMcpGate`            |
| **MCP**, côté **client**                 | application → outils d'un tiers | DÉCIDÉ (12.0.0) : #1397                                           |
| **A2A** 1.0.1                            | agent ↔ agent                   | DÉCIDÉ (10.2.0) : porte entrante, #1396                           |
| **AG-UI** (événements agent → interface) | agent → interface               | DÉCIDÉ (10.2.0), en option, d'abord dans la démonstration : #1395 |

Aucun format n'est imposé sur le fil : l'application choisit le sien (ADR-0033, D3).

---

## 3. Gouvernance et conformité

Un agent d'entreprise est d'abord un problème de gouvernance. Cette section sépare ce qui est
livré de ce qui ne l'est pas.

**Livré à la porte MCP** : droits par outil (rôles, _scopes_ du jeton), outils qui annoncent s'ils
lisent ou modifient (`IMcpTool.ts#IMcpTool`), refus d'un appel relayé sur une porte locale
(`guard.ts#checkMcpAccess`), trace de chaque appel (10.1.0, `audit.ts#formatToolCallLine`).

**Non livré, sans détour** :

- la **trace** et la **confirmation** des appels d'un agent hébergé (#1027, 10.2.0) ;
- l'**audit signé** : le journal d'audit de sécurité est en ajout seul, sans signature
  (`IAuditStore.ts#IAuditStore`) ;
- le **filtrage des données personnelles** avant l'envoi à un modèle ;
- le **disjoncteur** qui couperait un agent qui dérive, et les **zones de confiance** (#252).

### 3.1 Souveraineté

La donnée ne doit pas sortir sans décision explicite. Ce qui existe : l'inférence est hors du
processus (§4.1), et la démonstration tourne sur un modèle local par défaut. Ce qui est une
VISION : un réglage unique qui dise quelles données partent vers quel fournisseur, et un mode sans
aucun appel sortant (#246).

### 3.2 AI Act

Le règlement (UE) 2024/1689 est entré en vigueur le 1er août 2024. Son application est
échelonnée : pratiques interdites depuis le 2 février 2025, obligations des modèles d'usage général
depuis le 2 août 2025, application générale au 2 août 2026. Les règles des systèmes à haut risque
ont été reportées, par le règlement (UE) 2026/1744, au 2 décembre 2027 (cas d'usage de l'annexe III) et au 2 août 2028 (produits de
l'annexe I). Source : page « AI Act » de la Commission européenne, consultée le 2 janvier 2027
(<https://digital-strategy.ec.europa.eu/en/policies/regulatory-framework-ai>).

**Nodefony ne rend pas une application conforme.** Il fournit des briques utiles à qui doit l'être :
une trace des appels d'outils, des droits par appelant, une confirmation humaine (DÉCIDÉ). La
qualification d'un système et sa conformité restent l'affaire de qui le déploie.

### 3.3 Données personnelles

Rien n'est livré pour détecter ou masquer une donnée personnelle avant l'envoi à un modèle. Ce qui
existe relève de la sécurité générale : un résultat d'outil est borné en taille
(`tools.ts#MCP_TEXT_MAX_CHARS`), la sonde des requêtes lentes ne montre que du SQL paramétré, sans
les valeurs (`IOrmFlow.ts#ISlowQuery`), et le journal d'audit n'écrit plus un identifiant de
connexion que si le compte existe, car ce peut être un mot de passe tapé au mauvais champ (10.1.0,
à paraître, #235).

### 3.4 Garde-fous d'exécution

| Garde-fou                                              | État                                  |
| ------------------------------------------------------ | ------------------------------------- |
| Confirmation humaine avant une écriture                | DÉCIDÉ (10.2.0), à concevoir : #1027  |
| Sans humain : refus de tout outil d'écriture non nommé | DÉCIDÉ (10.2.0) : ADR-0033 D1, #1027  |
| Plafond d'étapes de la boucle                          | au moteur, par décision (ADR-0033 D1) |
| Plafond de débit sur une socket ouverte                | VISION, ticket sans jalon : #1398     |
| Disjoncteur, zones de confiance, budget                | VISION (12.0.0) : #252                |

Les plafonds chiffrés des versions précédentes de ce document (jetons, file, délai) étaient des
valeurs envisagées. Aucun n'est codé ; ils seront rejugés avec #252.

**Risque nommé, non traité** : un texte lu par l'agent peut lui faire enchaîner deux outils de
_lecture_ pour faire sortir une donnée. La confirmation ne le voit pas (ADR-0033, S-ag-37).

### 3.5 Sécurité héritée du cœur

La couche IA ne réinvente pas la sécurité : un outil réservé s'appuie sur les rôles et les _scopes_
du module de sécurité. L'exposition d'une porte est un choix écrit de l'application. Par défaut,
elle ne répond qu'à la machine locale, sans jeton et sans accorder aucun rôle
(`guard.ts#checkMcpAccess`). Ouverte en mode OAuth, elle exige un jeton à chaque appel ; en mode
mixte, seuls les outils publics répondent sans jeton. Le jeton est vérifié par le module de
sécurité, selon OAuth 2.1 (ADR-0009 : cookie pour le navigateur, jeton signé pour les API et les
agents).

---

## 4. Décisions d'architecture

### 4.1 L'inférence : orchestrée, jamais exécutée par le cœur (ADR-0004)

```mermaid
flowchart TD
  S["Processus Nodefony : serveur léger, dupliqué à la demande"] --> AGT["Agent hébergé, dans ce processus"]
  AGT -->|appel réseau| B["Backend d'inférence, hors du processus : modèle local ou API distante"]
```

_Figure 5 — Où tourne le modèle. Jamais dans le processus qui sert les requêtes._

Trois raisons : les deux plans ne se dimensionnent pas pareil (un serveur se duplique, un modèle
de plusieurs gigaoctets non) ; une inférence bloquerait la boucle d'événements de Node ; faire
tourner un modèle est un métier à part. L'interface commune d'accès au modèle prévue par l'ADR et
le lancement supervisé d'un modèle local (ADR-0030, D9) ne sont **pas codés**. L'utilité de cette
interface sera rejugée (#246) : les fournisseurs propres aux moteurs suffisent peut-être.

### 4.2 La recherche documentaire est un outil

La recherche par le sens (_retrieval_) n'est pas un module imposé : c'est un outil que l'agent
appelle quand il en a besoin. Une entité peut déjà déclarer une colonne de vecteurs sur PostgreSQL
(`colKit.pg.ts#colVector`). La recherche elle-même est à l'essai dans la démonstration (#1030) ;
un verdict favorable n'ouvrira pas de paquet sans nouvelle décision.

### 4.3 Les décisions, en une page

| Décision       | Ce qu'elle fixe                                                                                        | Statut                              |
| -------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| ADR-0004       | L'inférence tourne hors du processus du serveur                                                        | acceptée                            |
| ADR-0009       | Cookie de session pour le navigateur, jeton signé pour les API et les agents                           | acceptée                            |
| ADR-0013 §8    | L'assistant du terminal de développement (le Deck) est un client de l'application, sans passe-droit    | proposée                            |
| ADR-0017       | La mécanique MCP vit dans `@nodefony/ai`, hors du cœur ; une porte se déclare, aucune route montée     | acceptée                            |
| ADR-0021, 0022 | Le temps réel est générique : A2A et MCP en sont des consommateurs, jamais le moule                    | acceptées                           |
| ADR-0023       | Les webhooks sont confrontés aux exigences d'une notification poussée A2A, sans être taillés pour elle | acceptée                            |
| ADR-0027       | À l'arrêt, les connexions sont congédiées d'abord : une boucle en cours reçoit l'annulation            | acceptée                            |
| ADR-0030       | Le superviseur de développement peut porter un backend d'inférence (D9)                                | acceptée, non codé pour l'inférence |
| ADR-0033       | Aucun moteur publié ; une voie d'outils gouvernée ; A2A, MCP et AG-UI comme seules frontières          | acceptée                            |

---

## 5. État d'avancement

État au 2 janvier 2027. La dernière version publiée est la 10.0.3 ; « 10.1.0, à paraître » désigne
ce qui est dans le code et pas encore publié.

| Capacité                                                             | État                        | Version ou jalon   | Preuve                                                    |
| -------------------------------------------------------------------- | --------------------------- | ------------------ | --------------------------------------------------------- |
| Socle : serveur HTTP et WebSocket, injection, sécurité, flux SSE     | LIVRÉ                       | 10.0.0             | `Kernel.ts#Kernel`, `SseStream.ts#SseStream`              |
| Porte MCP **serveur**, déclarée par l'application                    | LIVRÉ, expérimental         | 10.0.0             | `gate.ts#defineMcpGate`                                   |
| Porte MCP par l'entrée standard (`ai:stdio`)                         | LIVRÉ, expérimental         | 10.0.0             | `stdio.ts#serveMcpStdio`                                  |
| Outils déclarés par module, servis selon les droits de l'appelant    | LIVRÉ, expérimental         | 10.0.0             | `tools.ts#collectMcpTools`                                |
| Jeton OAuth, _scopes_ par outil, outil agissant au nom d'un compte   | LIVRÉ, expérimental         | 10.0.0             | `tools.ts#mcpCallScopes`, `IMcpTool.ts#IMcpTool`          |
| Porte MCP générée par `create controller --kind mcp`                 | LIVRÉ                       | 10.0.0             | #602                                                      |
| Outils d'observation pour l'agent de code, en développement          | LIVRÉ                       | 10.0.0             | `tools.ts#BUILTIN_MCP_TOOL_KEYS`                          |
| Journal d'audit de sécurité, en ajout seul                           | LIVRÉ                       | 10.0.0             | `IAuditStore.ts#IAuditStore`                              |
| Colonne de vecteurs dans une entité (PostgreSQL)                     | LIVRÉ                       | 10.0.0             | `colKit.pg.ts#colVector`                                  |
| Trace de chaque appel d'outil par la porte MCP                       | LIVRÉ                       | 10.1.0, à paraître | `audit.ts#formatToolCallLine`                             |
| Annulation livrée aux actions de la socket                           | LIVRÉ                       | 10.1.0, à paraître | `RealtimeController.ts#RealtimeController`, #1377         |
| Agent d'un moteur tiers hébergé                                      | LIVRÉ, démonstration privée | non publiée        | `runAgent.ts#runAgent`                                    |
| Trace et confirmation pour un agent hébergé                          | DÉCIDÉ                      | 10.2.0             | #1027                                                     |
| Même identité, mêmes outils, en session                              | DÉCIDÉ                      | 10.2.0             | #1394                                                     |
| Porte A2A entrante                                                   | DÉCIDÉ                      | 10.2.0             | #1396                                                     |
| Événements de l'agent en AG-UI, dans la démonstration                | DÉCIDÉ                      | 10.2.0             | #1395                                                     |
| Mémoire et conversations de l'agent en base, dans la démonstration   | DÉCIDÉ                      | 10.2.0             | #1021, #1026                                              |
| Recherche par le sens, à l'essai                                     | DÉCIDÉ                      | 10.2.0             | #1030                                                     |
| Clé d'API acceptée par la porte MCP                                  | DÉCIDÉ                      | 10.2.0             | #1063                                                     |
| Commandes de lecture exposées en outils MCP                          | DÉCIDÉ                      | 10.2.0             | #1077                                                     |
| Second moteur en exemple, puis agent généré par `create`             | DÉCIDÉ                      | 10.5.0             | #1025, #1399                                              |
| **Client** MCP                                                       | DÉCIDÉ                      | 12.0.0             | #1397                                                     |
| Assistant du terminal de développement                               | DÉCIDÉ                      | 12.0.0             | #539                                                      |
| Route annotée exposée en outil ; fiche du registre MCP               | DÉCIDÉ                      | 12.0.0             | #503, #550                                                |
| Accès modèle commun et inférence supervisée                          | VISION, à rejuger           | 12.0.0             | #246, ADR-0004                                            |
| Moteur d'agent propre à Nodefony                                     | VISION, aucun n'est publié  | 12.0.0             | #250, ADR-0033 (D0, D8)                                   |
| Mémoire longue, index vectoriel et recherche en briques du framework | VISION                      | 12.0.0             | #247, #248, #249                                          |
| Zones de confiance, données personnelles, disjoncteur                | VISION                      | 12.0.0             | #252                                                      |
| Agent vocal                                                          | VISION                      | 12.0.0             | #619                                                      |
| Audit signé                                                          | VISION                      | aucun ticket       | `IAuditStore.ts#IAuditStore` (ajout seul, sans signature) |

**En clair** : un agent extérieur peut déjà appeler les outils d'une application, sous ses droits.
Ce qui manque le plus, c'est la gouvernance de l'agent hébergé : sa trace, la confirmation de ses
écritures, ses limites.

---

## 6. Feuille de route

Le tableau du §5, relu par version :

- **10.0** (publiée) : la porte MCP serveur, ses droits, ses outils de développement.
- **10.1** (à paraître) : la trace des appels à la porte, l'annulation sur la socket.
- **10.2** : l'agent hébergé gouverné (#1027, #1394), la porte A2A (#1396), la mémoire en base.
- **10.5** : un second moteur en exemple, puis un agent généré par la ligne de commande.
- **12.0** : le client MCP, l'assistant du terminal, et l'audit qui dira quelles briques d'IA le
  framework doit porter lui-même (#245).

Les jalons sont des intentions : ils peuvent glisser. La voie d'outils de #1027 ne sortira de
l'expérimental qu'après avoir été traversée par deux moteurs différents (ADR-0033, D4).

### 6.1 Normes agentiques

| Norme ou capacité         | Ce qu'elle apporte                                     | État                                   |
| ------------------------- | ------------------------------------------------------ | -------------------------------------- |
| **MCP**, serveur          | Exposer les outils d'une application                   | LIVRÉ (10.0.0, expérimental)           |
| **MCP**, client           | Appeler les outils d'un serveur extérieur              | DÉCIDÉ (12.0.0) : #1397                |
| **Outils à schéma**       | Un module déclare ses outils ; depuis une route : #503 | LIVRÉ : `Module.ts#Module.getMcpTools` |
| **Flux**                  | SSE et WebSocket pour le texte du modèle               | LIVRÉ : `SseStream.ts#SseStream`       |
| **A2A**                   | Recevoir une tâche de l'agent d'un tiers               | DÉCIDÉ (10.2.0) : #1396                |
| **AG-UI**                 | Événements de l'agent vers l'interface, en option      | DÉCIDÉ (10.2.0) : #1395                |
| **Recherche par le sens** | Un outil de l'agent (§4.2)                             | DÉCIDÉ, à l'essai (10.2.0) : #1030     |
| **Mémoire**               | Conversation en base, puis mémoire longue              | DÉCIDÉ : #1021 ; longue : VISION, #249 |

### 6.2 Une console qui montre la destination

La console d'administration porte des écrans d'aperçu de la couche IA. Leurs données sont
**simulées** (`aiPreviewModel.ts`) : ils montrent la forme visée, pas un état réel. VISION : une
aide générée depuis l'introspection du framework (routes, services, entités).

### 6.3 De l'observation aux explications

En développement, un agent de code lit déjà l'application par des outils MCP : routes, services,
configuration, diagnostic, mesure d'une route (`tools.ts#BUILTIN_MCP_TOOL_KEYS`). VISION : un agent
qui détecte seul une dérive, l'explique et propose une correction.

### 6.4 Génération assistée

VISION : un agent propose un module, montre la différence, et n'écrit qu'après validation humaine.
Ce qui existe est la génération déterministe de la ligne de commande (`nodefony create`).

### 6.5 Agent vocal

VISION (12.0.0, #619) : converser à la voix avec un agent, sur la socket temps réel.

### 6.6 Auto-développement

VISION : une boucle où un agent modifie le framework, lance les bancs de mémoire et de
performance, rejette son propre code si un seuil régresse, puis propose une demande de fusion.
Garde-fou non négociable : aucune fusion sans décision humaine. Ce qui existe aujourd'hui, ce sont
les outils d'observation du §6.3. L'assistant du terminal de développement (#539) est pensé pour
répondre et déboguer ; écrire du code reste aux agents extérieurs (ADR-0033, D9).

---

## 7. Conclusion : pourquoi lui confier vos outils

- **Parce que vos outils restent les vôtres.** Ils sont déclarés une fois, dans vos modules, et
  servis par une norme ouverte. Changer de moteur d'agent ne les touche pas.
- **Parce que les droits sont décidés à un seul endroit**, pour l'agent extérieur aujourd'hui, pour
  l'agent hébergé demain (#1027, #1394).
- **Parce que l'état est dit tel qu'il est.** Le paquet est expérimental, la gouvernance de
  l'agent hébergé n'est pas livrée, et ce document ne promet aucune conformité.

Nodefony ne concurrence ni les producteurs de modèles ni les bibliothèques d'agents : il les met
au travail dans une application réelle.

_Projet open source sous licence Apache 2.0 — [github.com/nodefony/nodefony-core](https://github.com/nodefony/nodefony-core)._

### Sources

- Décisions : [ADR-0004](../adr/0004-inference-llm-backend-supervise.md),
  [ADR-0017](../adr/0017-ai-mecanique-mcp-hors-du-coeur.md),
  [ADR-0033](../adr/0033-hote-d-agents-normes-comme-frontieres.md) et son
  [catalogue de scénarios](../adr/scenarios/agents.md), [ADR-0013](../adr/0013-terminal-de-developpement.md) §8.
- Guides : [MCP dans `@nodefony/ai`](../../src/packages/@nodefony/ai/docs/mcp.md),
  [outils de développement](../../src/packages/@nodefony/devkit/docs/index.md),
  [flux SSE](../../src/packages/@nodefony/http/docs/sse.md),
  [journal d'audit](../../src/packages/@nodefony/security/docs/audit.md).

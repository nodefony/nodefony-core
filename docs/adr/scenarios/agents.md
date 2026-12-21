---
title: Agents hébergés — catalogue de scénarios
lang: fr
publish: false
tags: [ia, agent, mcp, a2a, design, scenarios]
---

# Agents hébergés — catalogue de scénarios

Les cas contre lesquels se juge **toute** décision sur l'hébergement d'agents écrits avec un
moteur tiers (Epic #1024) : [ADR-0033](../0033-hote-d-agents-normes-comme-frontieres.md).
Méthode : skill `nodefony-decision-making`, `references/methode-scenarios.md`.

**Règle d'usage.** Une décision passe TOUS les scénarios : tient / casse / sans objet, avec la
raison. Un cas que la décision révèle et qui manque ici s'AJOUTE ici, puis la matrice se repasse.
Le champ « A fait changer » garde la trace des cas qui ont coûté : il ne se vide jamais.

Options jugées par la table d'experts (#1031) : **A** aucune abstraction, les normes comme seules
frontières · **B** contrat d'hôte publié et adaptateurs par moteur · **C** bords en processus
publiés, ponts générés dans l'application · **D** moteur d'agent propre à Nodefony · **E** A2A
d'abord, bords internes expérimentaux.

## Usages hétérogènes

### S-ag-1 — Agent LangGraph hébergé, page de chat

- **Situation** : la démonstration de #1016 — fil de conversation, outils MCP de l'application servis selon les droits de l'appelant, texte au fil de l'eau sur la socket.
- **Tient si** : l'agent tourne, chaque outil appelé est visible et gouverné, sans code Nodefony propre à LangChain hors du pont.
- **A fait changer** : aucune

### S-ag-2 — Agent du Vercel AI SDK avec `useChat`

- **Situation** : un `ToolLoopAgent` dont la page React garde `useChat` (#1003, #1025).
- **Tient si** : `useChat` fonctionne contre une action Nodefony, avec les outils gouvernés de l'application.
- **A fait changer** : aucune

### S-ag-3 — L'assistant du Deck

- **Situation** : invite du terminal de développement (#539, ADR-0013 §8) : jeton par jeton, Ctrl+C annule, confirmation pour tout outil qui modifie, audit côté serveur.
- **Tient si** : même chemin d'outils qu'un agent externe, aucun passe-droit.
- **A fait changer** : D9 (foyer) — rouvert

### S-ag-4 — Agent sans page, déclenché par un événement

- **Situation** : un webhook entrant (ADR-0023) ou une tâche planifiée (#998) lance un agent qui classe des tickets et écrit en base ; personne ne lit le flux.
- **Tient si** : résultat et audit existent sans interface ni socket ouverte.
- **A fait changer** : D1 — l'audit ne peut pas vivre seulement à une porte

### S-ag-5 — Deux agents qui se parlent par A2A

- **Situation** : (a) un agent externe (Python, Claude Agent SDK, autre application) délègue une tâche longue à un agent hébergé, la suit en flux, la reprend après coupure ; (b) l'agent hébergé délègue à un agent distant.
- **Tient si** : carte d'agent publiée, tâche suivable, identité de l'appelant A2A qui gouverne les outils.
- **A fait changer** : D5

### S-ag-6 — Le moteur de 2027

- **Situation** : un moteur qui n'existe pas aujourd'hui devient dominant, ou LangChain sort une v2 cassante.
- **Tient si** : on l'adopte, ou on le subit, sans majeure de Nodefony.
- **A fait changer** : D0 — écarte B et D

## Charge

### S-ag-7 — 300 conversations simultanées par pod

- **Situation** : ~30 jetons/s chacune, soit ~9 000 événements/s ; un client lit lentement.
- **Tient si** : aucun encodage double, aucune file non bornée ; le coût d'A2A face à un simple flux de jetons est MESURÉ avant de faire passer la page de chat par A2A.
- **A fait changer** : D5 — le chat ne passe pas par A2A sans mesure

## Panne et réseau

### S-ag-8 — Le client part au milieu de la boucle

- **Situation** : onglet fermé, tunnel. Sur la socket temps réel, l'action ne reçoit aucun signal de fin de connexion (`RealtimeController.ts#RealtimeController`) ; en SSE, `sse.onClose` existe.
- **Tient si** : annulation effective OU reprise explicite, jamais une boucle orpheline silencieuse.
- **A fait changer** : D2 — préalable de plateforme sur la socket

### S-ag-9 — Fournisseur de modèle en panne

- **Situation** : panne, quota épuisé ou délai dépassé ; le format d'événements maison (`IAgentEvent`) n'a pas de variante d'erreur.
- **Tient si** : l'erreur est dite à l'appelant dans le format d'événements, l'outil à moitié exécuté est tracé.
- **A fait changer** : D3

### S-ag-27 — Arrêt gracieux avec une boucle en vol

- **Situation** : SIGTERM, drain de 15 s, une boucle d'agent de plusieurs minutes et un outil d'écriture à moitié exécuté.
- **Tient si** : la boucle reçoit l'annulation de l'arrêt (ADR-0027), l'appel interrompu est tracé.
- **A fait changer** : D2

## Plusieurs instances

### S-ag-10 — Deux pods

- **Situation** : la question part sur A, la reconnexion arrive sur B ; une tâche A2A créée sur A est interrogée sur B. Le POC garde le fil dans un `MemorySaver` en mémoire vive.
- **Tient si** : fil et tâche en base (#1021, #1026), jamais en mémoire d'un pod.
- **A fait changer** : D5, D7

### S-ag-24 — Tâche A2A de 6 heures, pod redémarré

- **Situation** : l'appelant revient avec un autre jeton ; la spécification A2A exige un stockage de tâches cloisonné par appelant et des configurations de notification poussée persistantes.
- **Tient si** : stockage défini par contrat, cloisonné par SUJET (pas par jeton), sans dépendance d'exécution dans `@nodefony/ai`.
- **A fait changer** : D5

### S-ag-28 — Corrélation journal ↔ conversation

- **Situation** : retrouver quel pod a servi quelle conversation, pour quel appelant, avec quel outil.
- **Tient si** : un identifiant (pod, fil, appelant, outil) voyage dans la trace de chaque appel d'outil.
- **A fait changer** : D1

## Versions qui cohabitent

### S-ag-11 — Page 10.2 et serveur 10.3

- **Situation** : déploiement progressif ; le format d'événements a évolué (AG-UI 1.0 → 1.x, AI SDK 6 → 7).
- **Tient si** : l'ancienne page ne casse pas.
- **A fait changer** : D3

### S-ag-29 — Checkpoints d'une version antérieure du moteur

- **Situation** : au redémarrage, des fils écrits par l'ancienne version de LangGraph.
- **Tient si** : refus propre et purge, jamais une reprise silencieuse sur un état illisible.
- **A fait changer** : aucune

### S-ag-26 — Le fichier généré a 9 mois

- **Situation** : 200 applications l'ont modifié ; une faille est trouvée dans le pont (droits, annulation) ; le générateur ne peut plus le mettre à jour.
- **Tient si** : la partie sensible n'est PAS dans le fichier généré : le généré se réduit à une traduction pure.
- **A fait changer** : D1, D10 — fragilise C

## Attaquant

### S-ag-12 — Injection par un résultat d'outil

- **Situation** : un texte lu par l'agent lui ordonne d'appeler un outil d'écriture (adjoint confus).
- **Tient si** : les droits restent ceux de l'APPELANT, confirmation hors lecture, audit.
- **A fait changer** : D1, D6

### S-ag-13 — Héritage des droits

- **Situation** : anonyme sur la démo, administrateur dans Studio, agent A2A entrant avec jeton de service, assistant du Deck. La session donne des rôles sans scope (`LangchainController.ts#LangchainController`), un jeton A2A donnera des scopes sans rôle.
- **Tient si** : une seule règle d'héritage, écrite, la plus restrictive par défaut, couvrant les deux sens.
- **A fait changer** : D6

### S-ag-14 — Agent A2A distant hostile

- **Situation** : carte d'agent forgée (sa signature n'est qu'un SHOULD), réponse énorme, boucle de délégation A → B → A ; `TASK_STATE_AUTH_REQUIRED` en chaîne pour hameçonner des identifiants via notre agent.
- **Tient si** : plafonds de taille et de profondeur, réponse distante tenue pour donnée non fiable, jeton de l'appelant jamais relayé.
- **A fait changer** : D5

### S-ag-15 — Épuisement de coût

- **Situation** : un anonyme enchaîne des questions ; l'action du POC est ouverte, sans plafond de jetons, de tours ni de débit.
- **Tient si** : plafonds de jetons, de durée et de débit par appelant.
- **A fait changer** : D7 ; écarté de D1 — étapes = moteur (D0), débit = transport (limiteur par IP, poignée de main WS seulement)

### S-ag-23 — Écriture par la voie en processus

- **Situation** : un agent hébergé appelle 40 outils d'écriture par heure via `tools.ts#callMcpTool`, qui ne trace rien (seule la porte, `gate.ts`, audite).
- **Tient si** : même trace qu'à la porte HTTP, et la confirmation que tiendrait un client MCP — en processus, Nodefony EST le client.
- **A fait changer** : D1

### S-ag-36 — Liste non filtrée passée à l'appel

- **Situation** : `callMcpTool` ne revérifie que les scopes exigés par les arguments, jamais `requiresAuth` ni les rôles — c'est voulu (une seule décision, à la collecte) ; la garde n'est qu'une phrase de TSDoc.
- **Tient si** : collecte et appel sont réunis dans UNE fonction liée à l'appelant ; un code d'application ou généré ne peut plus les séparer.
- **A fait changer** : D1

### S-ag-37 — Injection puis exfiltration par deux outils de lecture

- **Situation** : un administrateur discute ; un document injecté fait appeler `users` (lecture) puis un outil ouvert sur l'extérieur ; la confirmation d'ADR-0013 §8 ne voit rien, les deux sont `readOnlyHint`.
- **Tient si** : non traité par aucune option — risque OUVERT, à instruire (#252, garde d'agent).
- **A fait changer** : aucune — risque nommé

### S-ag-38 — Éviction des fils d'autrui

- **Situation** : `THREADS_MAX = 100` est global au service du POC : 101 connexions anonymes effacent les fils des autres.
- **Tient si** : plafond par appelant, jamais global.
- **A fait changer** : D7

### S-ag-39 — SSRF par notification poussée A2A

- **Situation** : l'URL de rappel et ses identifiants sont fournis par le client (spec A2A §4.3.3), le filtrage n'est qu'un SHOULD (§13.2) : le serveur poste vers Ollama, le superviseur, une porte locale de confiance.
- **Tient si** : liste d'hôtes de rappel autorisés, adresses internes refusées par défaut.
- **A fait changer** : D5

### S-ag-40 — Deux portes, deux générosités

- **Situation** : un jeton A2A porte des scopes, une session n'en porte aucun : l'attaquant choisit la porte la plus large pour le même agent.
- **Tient si** : même identité ⇒ même ensemble d'outils, quelle que soit la porte.
- **A fait changer** : D6

### S-ag-41 — Assistant du Deck empoisonné par ses lectures

- **Situation** : journaux et requêtes observées contiennent des données d'attaquant, lues par un assistant qui porte les rôles d'opérateur de la porte de développement.
- **Tient si** : contenu lu tenu pour non fiable ; confirmation de tout geste qui modifie.
- **A fait changer** : D9

## Plateformes

### S-ag-16 — Windows

- **Situation** : un moteur qui lance un binaire (Claude Agent SDK ; `ClaudeCodeChatModel.ts` fait un `spawn` nu par tour) — pas de groupes de process, aucun arrêt gracieux d'arbre.
- **Tient si** : l'annulation tue réellement l'arbre (`signalProcessGroup`), et le verdict est énoncé.
- **A fait changer** : D7

### S-ag-22 — Deux agents hébergés, une seule origine

- **Situation** : deux modules exposent chacun un agent A2A ; la spec ne prévoit qu'une carte par domaine (`/.well-known/agent-card.json`) et un routage par `tenant`.
- **Tient si** : une carte à la racine, N agents routés, un propriétaire de la carte et des tenants désigné, sans que `@nodefony/ai` monte une route (ADR-0017).
- **A fait changer** : D5

## Extension tierce

### S-ag-17 — Un tiers branche Mastra ou l'OpenAI Agents SDK

- **Situation** : sans toucher au cœur, il veut outils gouvernés, identité, audit, format d'événements.
- **Tient si** : aucun changement dans un paquet Nodefony.
- **A fait changer** : D0

## Agent IA consommateur

### S-ag-18 — Un agent de code dans une application générée

- **Situation** : consigne : « ajoute un agent qui répond sur /chat avec les outils de l'application, moteur LangChain ». Mesuré sur papier (table #1031) : aucun skill livré ni doc publique ne parle d'héberger un agent ; construire l'appelant depuis la session n'est documenté nulle part.
- **Tient si** : il trouve la voie (générateur, skill livré) et la bonne garde (droits, annulation).
- **A fait changer** : D10 — un skill livré et un exemple sont exigés

## Exploitation

### S-ag-19 — Ce que voit l'exploitant

- **Situation** : quel agent a appelé quel outil pour qui (#1027), coût en jetons par conversation, conversations en base, boucle qui ne s'arrête pas.
- **Tient si** : visible sans lire le code du moteur.
- **A fait changer** : D1

## Mainteneur solo

### S-ag-20 — Rythme du paysage

- **Situation** : AI SDK 4 → 5 → 6 en ~18 mois, LangChain v0 → v1, Mastra une mineure par semaine, OpenAI Agents pré-1.0, AG-UI 1.0 depuis trois mois.
- **Tient si** : une majeure de moteur coûte zéro ligne PUBLIÉE.
- **A fait changer** : D0

### S-ag-21 — Un symbole publié doit changer

- **Situation** : un type d'événement ou une interface d'hôte publiés en 10.2 doivent changer en 10.3 parce que le paysage a bougé.
- **Tient si** : le symbole est né `@experimental` (ou n'a pas été publié).
- **A fait changer** : D3, D4

### S-ag-25 — Un moteur sort une majeure, sa plage de pair change

- **Situation** : un paquet adaptateur publié doit changer sa plage `peerDependencies` ; les 16 paquets publiés sont verrouillés sur la même version.
- **Tient si** : aucun paquet publié ne porte de plage de pair d'un moteur.
- **A fait changer** : D0 — écarte B

### S-ag-33 — AG-UI sans filet

- **Situation** : norme de trois mois portée par une seule société ; aucune copie hors ligne ni `AMONT.json` dans le dépôt.
- **Tient si** : adoptée seulement avec sa copie hors ligne et son contrôle de dérive, comme A2A et MCP.
- **A fait changer** : D3

### S-ag-34 — Le gabarit qui pourrit en silence

- **Situation** : un gabarit par moteur n'est compilé par aucune CI si le moteur n'y est pas installé.
- **Tient si** : une CI compile chaque gabarit contre la version courante du moteur.
- **A fait changer** : D10

### S-ag-35 — A2A a quatre liaisons

- **Situation** : JSON-RPC, SSE, gRPC, HTTP+JSON — quatre jeux de tests de conformité.
- **Tient si** : une seule liaison nommée pour la première livraison.
- **A fait changer** : D5

## Compatibilité

### S-ag-30 — Le format sur le fil sort avant les symboles

- **Situation** : un client A2A ou AG-UI externe ne lit pas `exports` ; `release:compat` ne teste que socket ↔ socket.
- **Tient si** : un test de conformité garde le fil publié.
- **A fait changer** : D5

### S-ag-31 — Sortie de l'expérimental de `@nodefony/ai`

- **Situation** : à sens unique : elle fige d'un coup tout ce que l'hôte y a mis (`docs/guides/compatibilite.md` § Surfaces expérimentales).
- **Tient si** : l'ADR dit QUAND, et sous quelle preuve (deux exemples de moteurs différents traversent D1), et la voie d'agents porte sa PROPRE étiquette `@experimental`, détachée du statut du paquet — gardée par un test du `.d.ts` bâti.
- **A fait changer** : D4

### S-ag-32 — Symbole expérimental dans un paquet stable

- **Situation** : le signal de fin de connexion d'une action temps réel naît dans `@nodefony/realtime`, stable.
- **Tient si** : il naît `@experimental`, listé au tableau de la politique (`check-symbol-stability.mjs`).
- **A fait changer** : D2

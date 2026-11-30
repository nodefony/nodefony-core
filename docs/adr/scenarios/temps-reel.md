---
title: Temps réel — catalogue de scénarios
lang: fr
publish: false
tags: [realtime, websocket, sse, webhooks, backplane, design, scenarios]
---

# Temps réel — catalogue de scénarios

Les cas contre lesquels se juge **toute** décision du temps réel : le socle
([ADR-0021](../0021-temps-reel-evenement-et-livraisons.md)), la socket
([ADR-0022](../0022-socket-temps-reel.md)), les webhooks
([ADR-0023](../0023-webhooks-evenements-et-abonnements.md)). Méthode : skill
`nodefony-decision-making`, `references/methode-scenarios.md`.

**Règle d'usage.** Une décision passe TOUS les scénarios : tient / casse / sans objet, avec la
raison. Un cas que la décision révèle et qui manque ici s'AJOUTE ici, puis la matrice se repasse.
Le champ « A fait changer » garde la trace des cas qui ont coûté : il ne se vide jamais.

**Décisions figées par la publication de 10.0** (« rupture si différé : OUI », ou forme publiée
dès 10.0) — celles que ce catalogue juge en premier :

| Code      | Décision                                                                                                  |
| --------- | --------------------------------------------------------------------------------------------------------- |
| S1        | la charge reste nue (`params` = ce que le producteur a publié), série 10                                  |
| S3-cond   | un serveur 10.0 ignore un champ inconnu dans `params` d'un `subscribe`                                    |
| S6        | enveloppe du bus `{ channel, payload, originId }`, scellée sur ces 3 champs                               |
| S9-noms   | `sentTotal`, `droppedTotal`, `failedTotal`, `pendingBytes`                                                |
| W1        | corps d'un webhook `{ id, timestamp, type, data }`                                                        |
| W2        | `*` = tout, dans son périmètre ; grammaire des motifs figée pour la série                                 |
| S9-refus  | un compteur par cause (`ingressRejectedTotal`, `systemFloorDeniedTotal`…), pas de générique               |
| S10       | identité d'admission plate (`ISubscriberIdentity`), jamais le jeton ; `id` requis dans `RealtimeIdentity` |
| S10-jeton | `exp` et `iat` obligatoires, `iat` futur > 5 s refusé, HTTP comme socket                                  |
| S10 bis   | `allow` = flèche `(channel, who)` ou classe `@injectable` ; motif `unavailable`                           |
| S11       | `4006` jeton porteur expiré (définitif), `1013` authentification trop lente                               |
| 0022 §4   | le même moule `IRealtimeContract` type socket, SSE et webhook                                             |

## Usages hétérogènes

### S-rt-1 — Un salon de discussion repris au dernier message vu

- **Situation** : 200 personnes, messages texte ; un mobile se reconnecte après 2 min et veut
  les messages manqués.
- **Catégorie** : usages hétérogènes
- **Tient si** : la reprise passe par la charge du producteur (son identifiant de message) et un
  `since` optionnel, sans enveloppe imposée par le socle.
- **Décisions jugées** : S1, S2, S3-cond, ADR-0022 §7
- **A fait changer** : aucune

### S-rt-2 — Un tableau de bord, un producteur, 5 000 navigateurs

- **Situation** : un point de série par seconde, un seul producteur partagé, 5 000 abonnés.
- **Catégorie** : usages hétérogènes
- **Tient si** : le producteur démarre au premier abonné, s'arrête au dernier ; aucune
  allocation par abonné et par frame.
- **Décisions jugées** : S1, ADR-0022 §1
- **A fait changer** : aucune

### S-rt-3 — Des capteurs binaires, et une alerte vers un système externe

- **Situation** : 10 000 capteurs envoient 16 octets chacun par la socket ; un seuil franchi
  part en webhook vers un système qui n'est pas connecté.
- **Catégorie** : usages hétérogènes (sans agent, sans média)
- **Tient si** : les octets restent un `Uint8Array` intact de bout en bout ; le webhook porte une
  charge JSON, jamais des octets déformés.
- **Décisions jugées** : S8, S6, W1
- **A fait changer** : aucune

### S-rt-4 — Une notification `user:42`, trois onglets et un CRM

- **Situation** : l'utilisateur 42 a trois onglets ouverts ; le même événement part aussi en
  webhook vers un CRM.
- **Catégorie** : usages hétérogènes
- **Tient si** : un seul prédicat décide « chez qui » pour la socket et pour le webhook ; aucun
  propriétaire dans l'événement.
- **Décisions jugées** : S7, W2, ADR-0022 §6
- **A fait changer** : aucune

### S-rt-5 — Une dictée transcrite, l'audio et le texte sur deux pods

- **Situation** : l'audio arrive sur le pod A, l'abonné au texte `transcript:<id>` est sur le pod B.
- **Catégorie** : usages hétérogènes (média)
- **Tient si** : le texte traverse le bus, l'admission se rejoue sur B, un éjecté n'est pas servi par B.
- **Décisions jugées** : S6, ADR-0022 §6 (cas `transcript:<id>`), §8
- **A fait changer** : aucune

### S-rt-6 — Un service gRPC qui relaie un canal

- **Situation** : un flux gRPC serveur (Epic #694) republie un canal à un client gRPC.
- **Catégorie** : usages hétérogènes (protocole consommateur)
- **Tient si** : il se bâtit au-dessus du hub sans que le socle connaisse gRPC, avec la même
  règle d'admission.
- **Décisions jugées** : S1, S7, W2
- **A fait changer** : la règle d'admission commune

### S-rt-7 — La fin d'une compilation, sans aucun client connecté

- **Situation** : une intégration continue reçoit un webhook à la fin d'un build ; personne n'a
  de socket ouverte.
- **Catégorie** : usages hétérogènes (sans connexion)
- **Tient si** : l'événement est le même `(canal, charge)` que sur la socket ; le corps du
  webhook ne dépend d'aucun abonné connecté.
- **Décisions jugées** : W1, W3
- **A fait changer** : aucune

### S-rt-8 — Une notification poussée à un agent A2A

- **Situation** : un agent tiers suit une tâche et reçoit ses mises à jour par webhook, avec un
  jeton porteur qu'il fournit lui-même.
- **Catégorie** : usages hétérogènes (agent)
- **Tient si** : W3 + W5 + W6 suffisent, sans rien de taillé pour A2A dans la brique.
- **Décisions jugées** : W1, W5, W6
- **A fait changer** : aucune

### S-rt-38 — Les sondes vibratoires d'un atelier industriel

- **Situation** : 300 machines, une sonde vibratoire à 1 kHz chacune, échantillons regroupés par
  paquets binaires de 100 ms ; un écran de supervision et un service d'analyse s'abonnent.
- **Catégorie** : usages hétérogènes (industrie, sans agent, sans média)
- **Tient si** : les octets passent sans copie ni conversion, l'ordre par machine (émetteur) tient
  entre pods, et le débit tient sur un pod mesuré, chiffres à l'appui.
- **Décisions jugées** : S1, S5, S6, S8, ADR-0022 §3, §5
- **A fait changer** : aucune

### S-rt-39 — Un serveur de jeu qui fait autorité, 30 ticks/s

- **Situation** : 64 joueurs par partie ; le serveur calcule l'état et envoie un delta binaire à
  chaque tick ; latence perçue visée sous 50 ms au p99.
- **Catégorie** : usages hétérogènes (jeu)
- **Tient si** : aucune allocation par joueur et par tick sur le chemin d'envoi ; un joueur lent
  est borné (contre-pression), il ne ralentit pas les 63 autres.
- **Décisions jugées** : S1, S8, ADR-0022 §3, §5
- **A fait changer** : aucune

### S-rt-54 — Un abonné webhook qui quitte son organisation, six mois après

- **Situation** : l'utilisateur 42 crée par API un abonnement `commande:*` de son organisation
  (W6), puis la quitte ; les événements continuent de partir. Une socket meurt avec son jeton,
  un abonnement webhook ne garde que `createdBy`, une chaîne.
- **Catégorie** : usages hétérogènes (droit qui survit à la personne)
- **Tient si** : la règle d'admission dit QUAND elle est évaluée pour chaque livraison (au
  `subscribe`, à la requête, à la création, à l'émission), et l'identité qu'elle reçoit peut se
  STOCKER et se reconstruire — une donnée, pas un objet à méthodes.
- **Décisions jugées** : W6, ADR-0022 §6
- **A fait changer** : aucune

### S-rt-55 — Un onglet SSE éjecté d'un canal, qui se reconnecte toutes les 3 s

- **Situation** : un modérateur éjecte l'utilisateur 42 de `chat:general` ; 42 lit ce canal par
  un `EventSource`. Le client socket reçoit `realtime:closed` et ne rejoue pas ; un
  `EventSource` se reconnecte après toute fermeture, seul un statut autre que 200 l'arrête.
- **Catégorie** : usages hétérogènes (livraison navigateur sans socket)
- **Tient si** : l'éjection atteint un flux SSE de canal (le hub le connaît), et un refus
  d'admission en SSE est un statut HTTP rendu AVANT le flux, jamais un message dans le flux.
- **Décisions jugées** : ADR-0022 §6, S4, S10 ter
- **A fait changer** : S10 ter (revue du gel) — la règle du flux SSE d'un canal s'écrit au socle :
  refus par statut HTTP avant le flux, éjection et fin qui ferment le flux, flux enregistré auprès
  du hub (#623).

### S-rt-56 — Une mesure dont UN champ est binaire

- **Situation** : une sonde publie `{ machineId, sample: Uint8Array }`. Les gardes de la socket,
  du bus et du SSE ne testent que le premier niveau de la charge ; `JSON.stringify` rend le
  champ imbriqué `{"0":1,…}` sans erreur, sur toutes les livraisons.
- **Catégorie** : usages hétérogènes (industrie)
- **Tient si** : la règle des octets dit « la charge ENTIÈRE est des octets, ou il n'y en a
  pas », et nomme le sort d'un champ imbriqué — déformé et documenté, ou refusé par un parcours
  dont le coût est mesuré.
- **Décisions jugées** : S8
- **A fait changer** : S8 (revue du gel) — un `Uint8Array` imbriqué suit la convention du codec
  (ADR-0022 §3, #618) ; jusque-là il est déformé, et cette forme n'est pas une promesse.

### S-rt-63 — Un `allow` qui lit le contexte de requête

- **Situation** : l'application écrit `allow = (c) => c === \`user:${RequestContext.getAuthenticatedUser()?.id}\``.
Sur la socket, la trame `subscribe` tourne dans la bulle de contexte de la connexion
(`src/packages/@nodefony/http/nodefony/src/context/websocket/WebsocketContext.ts`,
`AsyncResource.bind`) : tous ses tests passent. À l'émission d'un webhook, il n'y a ni requête
  ni contexte : 100 % de refus, muets.
- **Catégorie** : usages hétérogènes (même règle, livraison sans requête)
- **Tient si** : le contrat d'`allow` dit « ses arguments seuls », et un test joue le MÊME
  `allow` sur la socket et sur le webhook en exigeant le même verdict.
- **Décisions jugées** : S10, ADR-0022 §6, W6
- **A fait changer** : aucune

### S-rt-73 — Un pont gRPC ou A2A traduit la fin d'une socket

- **Situation** : un service gRPC server-streaming relaie un canal (S-rt-6) ; la socket amont se
  ferme, et le pont doit rendre un statut gRPC (`UNAUTHENTICATED`, `UNAVAILABLE`) ou un état de
  tâche A2A, sans deviner.
- **Catégorie** : usage hétérogène
- **Tient si** : chaque code de fermeture dit SA cause et ce que le client doit en faire — une
  identité expirée (`4006`) ne se confond ni avec une identité morte (`4001`) ni avec une
  indisponibilité passagère (`1013`).
- **Décisions jugées** : S11
- **A fait changer** : S11 (2026-10-30 — un code par cause, un seul registre)

### S-rt-74 — Alice écrit en privé à Bob, cinq onglets sur deux pods

- **Situation** : Bob a trois onglets sur deux pods, Alice deux ; un message privé part d'Alice.
- **Catégorie** : usages hétérogènes
- **Tient si** : tous les onglets de Bob le reçoivent, tous ceux d'Alice voient l'écho, personne d'autre — sans que l'application déclare le canal ni sa diffusion.
- **Décisions jugées** : ADR-0022 §6 (livrer à une identité), §4 (diffusion)
- **A fait changer** : la brique « livrer à une identité » fournie par le framework (#710)

### S-rt-75 — Un service, pas un contrôleur, publie et envoie en privé

- **Situation** : une modération automatique, ou le webhook entrant d'un CRM, publie dans un salon et écrit à une personne.
- **Catégorie** : usages hétérogènes
- **Tient si** : la diffusion typée est atteignable hors contrôleur, sous la même forme.
- **Décisions jugées** : ADR-0022 §4 (D2)
- **A fait changer** : une seule forme `getRealtimeHub<C>()` plutôt qu'une méthode de contrôleur (#707)

### S-rt-76 — Le même `send` par curl, par fetch et par la socket

- **Situation** : une intégration, un test et l'écran appellent l'envoi d'un message.
- **Catégorie** : usages hétérogènes
- **Tient si** : une validation, une réponse, un type — la source étant le schéma de la route.
- **Décisions jugées** : ADR-0022 §4 (D4)
- **A fait changer** : le type d'une action vient du schéma de sa route ; `send` ne devient pas une méthode du contrat (#708)

### S-rt-77 — Un canal produit par le serveur, lu par seize écrans

- **Situation** : la console d'administration relit la santé de la socket dans seize écrans, sous un type déclaré côté lecteur.
- **Catégorie** : usages hétérogènes
- **Tient si** : une charge renommée côté serveur fait échouer la compilation du front.
- **Décisions jugées** : ADR-0022 §4 (D3)
- **A fait changer** : les hooks React et Vue lisent le contrat (#709, #711)

### S-rt-78 — Un visiteur anonyme dans un chat de support

- **Situation** : un visiteur sans compte parle en privé à un agent.
- **Catégorie** : usages hétérogènes
- **Tient si** : le cas s'écrit par un salon privé de l'application ; la livraison à une identité, réservée aux comptes, ne l'accueille pas.
- **Décisions jugées** : ADR-0022 §6 (D1)
- **A fait changer** : la brique est réservée aux comptes

### S-rt-79 — Le rejeu d'un envoi après coupure, ou un double clic

- **Situation** : la socket tombe avant la réponse de `send` ; le client rejoue.
- **Catégorie** : usages hétérogènes
- **Tient si** : Bob reçoit un seul message.
- **Décisions jugées** : ADR-0022 §4 (D4)
- **A fait changer** : le geste reste une route : l'idempotence est portée par le pont

### S-rt-84 — « Qui est dans le salon ? » sur trois pods

- **Situation** : un salon de discussion de 50 personnes servi par trois exemplaires derrière Redis ; chacun affiche la liste des présents et choisit le destinataire d'un message privé.
- **Catégorie** : usages hétérogènes
- **Tient si** : la liste lue sur n'importe quel pod est la même, à un intervalle près ; un départ s'y voit sans recharger la page.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

### S-rt-85 — « Qui supervise la ligne 3 ? »

- **Situation** : quatre opérateurs regardent le tableau d'une ligne de production ; le chef d'atelier veut savoir qui la surveille avant de lancer un arrêt.
- **Catégorie** : usages hétérogènes
- **Tient si** : la même primitive que le salon, sans code propre à l'industrie ; un poste anonyme (écran mural) compte sans être nommé.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

### S-rt-86 — Le salon d'attente d'une partie

- **Situation** : un salon de jeu lance la partie quand huit joueurs distincts sont présents, quel que soit leur nombre d'onglets.
- **Catégorie** : usages hétérogènes
- **Tient si** : le compte se fait par identité, jamais par connexion.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

### S-rt-97 — Micro coupé, caméra allumée, en train d'écrire

- **Situation** : une visioconférence (ADR-0002, la présence portée par le meeting) affiche pour chaque participant son micro et sa caméra ; Alice a deux onglets, caméra allumée dans l'un seulement.
- **Catégorie** : usages hétérogènes
- **Tient si** : l'état d'un présent s'ajoute SANS changer la forme de la trame ni l'API du client ; il se porte par connexion (onglet), le compte reste par identité.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : la forme de la trame — une table identité → états par onglet dès la première version, jamais une liste d'identifiants

## Charge

### S-rt-9 — 60 coups/s × 1 000 joueurs sur un canal à rôles

- **Situation** : un jeu, 60 trames/s par joueur, canal réservé à des rôles.
- **Catégorie** : charge
- **Tient si** : aucun contrôle de rôle par trame ; le verrou de trame mesuré reste sous le budget.
- **Décisions jugées** : ADR-0022 §5, §6 d1 bis
- **A fait changer** : le verdict retenu par connexion

### S-rt-10 — Webhook `*` sur l'audit, 500 connexions/s, 50 abonnés

- **Situation** : chaque connexion produit un événement d'audit ; 50 abonnements `*` ; file de 1 000.
- **Catégorie** : charge
- **Tient si** : la file pleine jette et compte (`droppedTotal`), sans ralentir la requête de
  connexion ; aucun abonné lent ne bloque les autres.
- **Décisions jugées** : W2, W4, S9-noms
- **A fait changer** : aucune

### S-rt-11 — Un exemplaire redémarre sous 20 000 clients

- **Situation** : 20 000 clients × 5 canaux rejouent leurs abonnements au `welcome`.
- **Catégorie** : charge
- **Tient si** : la rafale d'appels `allow` est bornée ou documentée avec sa parade.
- **Décisions jugées** : ADR-0022 §6 d1, §7
- **A fait changer** : aucune

### S-rt-40 — 10 000 spectateurs sur une même partie

- **Situation** : une finale diffusée ; un producteur, 10 000 abonnés répartis sur 4 pods.
- **Catégorie** : charge
- **Tient si** : un seul message par pod sur le bus, la diffusion locale sans encodage répété par
  abonné, et les spectateurs lents jetés et comptés (`droppedTotal`) sans gêner les joueurs.
- **Décisions jugées** : S6, S9-noms, ADR-0022 §5
- **A fait changer** : aucune

### S-rt-59 — 2 000 abonnés `commande:*`, 200 commandes par seconde

- **Situation** : 2 000 clients abonnés par API (W6) à `commande:*`, chacun ne voyant que les
  siennes par `allow` ; 200 commandes/s. Le dispatcher boucle sur tous les abonnements dont le
  motif correspond
  (`src/packages/@nodefony/security/nodefony/src/webhook/WebhookDispatcher.ts#WebhookDispatcher.onAuditEvent`) :
  400 000 `allow`/s s'il est évalué à chaque émission, chacun relisant l'identité par `id`.
- **Catégorie** : charge (régime établi, pas la rafale)
- **Tient si** : le coût d'`allow` hors `subscribe` est borné par construction (verdict
  retenu, clé et durée nommées) ou mesuré et documenté avec sa parade.
- **Décisions jugées** : S10, W6
- **A fait changer** : aucune

### S-rt-64 — Dix mille jetons qui expirent dans le même tick

- **Situation** : 10 000 capteurs provisionnés le même jour, jeton porteur à `exp` de 24 h
  identique. Au tick suivant l'échéance, une seule passe de revalidation ferme tout le parc. Le
  client n'a aucun moyen de rafraîchir son jeton en 10.0, et sa gigue de reconnexion est d'environ
  une seconde.
- **Catégorie** : charge (industrie, passerelle sans interface, agent A2A à jeton statique)
- **Tient si** : le parc ne se reconnecte PAS en rafale avec le même jeton périmé — le code de
  fermeture est connu du client 10.0 comme définitif ; un client 10.x muni d'un fournisseur de
  jeton peut revenir avec un jeton frais.
- **Décisions jugées** : S11
- **A fait changer** : S11 (2026-10-30 — `4006` réservé dès 10.0, définitif pour le client 10.0)

### S-rt-72 — Une passe de revalidation plus longue que son intervalle

- **Situation** : 100 000 sockets ouvertes par session, relues une par une toutes les 30 s ; à
  0,5 ms la relecture, la passe dure 50 s. Le tick suivant démarre avant la fin du précédent.
- **Catégorie** : charge
- **Tient si** : deux passes ne se chevauchent jamais (un tick saute si la passe est en cours) ; la
  durée d'une passe se mesure et se voit.
- **Décisions jugées** : S10, S11
- **A fait changer** : aucune (défaut de code, `src/nodefony/src/runtime/RevocationWatch.ts#RevocationWatch.register`)

### S-rt-80 — Dix mille canaux personnels sur deux pods

- **Situation** : 10 000 connexions abonnées chacune à son canal personnel, deux pods reliés par Redis.
- **Catégorie** : charge
- **Tient si** : le coût est payé par les seuls onglets qui écoutent — mesuré 494 octets par abonnement, envoi ~60 ns ; le bus (deux scellements par message avec écho) se mesure au banc multi-pods.
- **Décisions jugées** : ADR-0022 §6 (D1)
- **A fait changer** : jamais d'abonnement d'office à la connexion

### S-rt-87 — Un salon de 1 000 joueurs, 30 arrivées par seconde

- **Situation** : 1 000 identités sur un canal, réparties sur quatre pods ; 30 arrivées ou départs par seconde.
- **Catégorie** : charge
- **Tient si** : au plus N trames de présence par seconde et par client, quel que soit le nombre de membres et d'états ; octets du bus et CPU par pod mesurés à 1 000 et 10 000 présents ; au-delà d'un seuil, le nombre seul reste une issue.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

### S-rt-88 — 10 000 canaux, aucun avec présence

- **Situation** : une application qui n'active la présence nulle part.
- **Catégorie** : charge
- **Tient si** : aucun minuteur armé, aucune structure allouée, aucun message sur le bus (test) ; gate mémoire vert.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

### S-rt-100 — 100 000 petits canaux à présence, 20 pods, aucun mouvement

- **Situation** : un éditeur collaboratif : `doc:*`, deux présents par document, personne ne bouge.
- **Catégorie** : charge
- **Tient si** : le trafic du bus AU REPOS est proportionnel au nombre de pods, pas au nombre de canaux ni de présents (mesuré) ; la mémoire retenue par pod est bornée par ce qu'il sert. Le driver Redis n'a qu'un sujet (`nodefony:realtime:<namespace>`) : chaque pod reçoit, vérifie et lit TOUT ce qui passe.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : la republication périodique de l'état complet et la vue complète gardée par chaque pod (trouvé par le contradicteur)

### S-rt-101 — Retour en masse après la chute d'un pod

- **Situation** : salon de 1 000 sur 4 pods ; le pod A tombe, ses 250 clients rejouent leur `subscribe` en 2 s sur B, C et D (`NodefonySocket.ts#NodefonySocket.replaySubscriptions`, sans gigue).
- **Catégorie** : charge
- **Tient si** : la liste complète est sérialisée une fois par fenêtre et partagée, jamais une fois par abonné ; le nombre de trames par client reste borné.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : l'envoi immédiat de chaque changement au navigateur (trouvé par le contradicteur)

### S-rt-105 — Tempête d'états dans un salon de 1 000

- **Situation** : 10 % des membres basculent « en train d'écrire » deux fois par seconde : 200 changements/s, plus que les arrivées.
- **Catégorie** : charge
- **Tient si** : dernier écrit gagnant par onglet et par fenêtre ; octets par client bornés, pas seulement les trames.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : le budget en octets par client (siège perf)

### S-rt-106 — Une barre latérale abonnée à 50 canaux à présence

- **Situation** : un client suit 50 salons à présence sur la même socket.
- **Catégorie** : charge
- **Tient si** : le tic unique du pod regroupe les écritures par connexion ; aucune multiplication des trames par le nombre de canaux.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : le regroupement par connexion (siège perf)

## Panne et réseau

### S-rt-12 — Un joueur passe dans un tunnel, la socket se reconnecte

- **Situation** : coupure de 20 s, reconnexion automatique du client.
- **Catégorie** : panne et réseau
- **Tient si** : chaque abonnement, imposé compris, est rejoué et réadmis par `allow`.
- **Décisions jugées** : ADR-0022 §6 d2, §7
- **A fait changer** : l'abonnement imposé (rejeu par `allow`)

### S-rt-13 — Le bus Redis coupé 30 secondes entre deux pods

- **Situation** : Redis indisponible 30 s ; les deux pods continuent de publier.
- **Catégorie** : panne et réseau
- **Tient si** : la perte est comptée (`failedTotal`) et visible ; rien n'est rejoué au retour ;
  aucune garantie promise au-delà de S5.
- **Décisions jugées** : S5, S9-noms
- **A fait changer** : aucune

### S-rt-14 — Un destinataire de webhook en panne deux heures

- **Situation** : le destinataire répond 503 pendant 2 h ; un pod est tué entre-temps.
- **Catégorie** : panne et réseau
- **Tient si** : réessais sous le même `webhook-id`, désactivation après 20 échecs, la perte au
  redémarrage écrite et comptée.
- **Décisions jugées** : W4, W7, S9-noms
- **A fait changer** : aucune

### S-rt-41 — Un atelier qui perd le réseau dix minutes

- **Situation** : la liaison de l'usine tombe ; au retour, 300 passerelles se reconnectent dans la
  même seconde et rejouent leurs abonnements.
- **Catégorie** : panne et réseau
- **Tient si** : la tempête de reconnexion est absorbée (rafale d'`allow` bornée ou documentée),
  et ce qui est perdu pendant la coupure est dit, jamais rejoué en silence.
- **Décisions jugées** : S3, S5, ADR-0022 §6 d1, §7
- **A fait changer** : aucune

### S-rt-42 — Une alarme machine critique qui ne doit pas se perdre

- **Situation** : une surchauffe déclenche une alarme ; l'industriel exige qu'elle arrive, même si
  un pod redémarre au même instant.
- **Catégorie** : panne et réseau (industrie)
- **Tient si** : la documentation dit clairement que le socle ne garantit pas la livraison, et
  l'application bâtit l'« au moins une fois » au-dessus (son identifiant dans la charge,
  acquittement, réémission) sans rien changer au socle ni au fil.
- **Décisions jugées** : S2, S5, W4
- **A fait changer** : aucune

### S-rt-47 — Un destinataire date l'événement par `timestamp`, après deux heures de réessais

- **Situation** : le destinataire répond 503 pendant 2 h (S-rt-14) ; à la livraison réussie, il
  range l'événement à l'heure lue dans `timestamp`.
- **Catégorie** : panne et réseau
- **Tient si** : la forme figée dit ce que date `timestamp` (la tentative ou l'événement), et
  l'heure de l'événement a une place pour toute charge, pas seulement l'audit.
- **Décisions jugées** : W1, W4
- **A fait changer** : W1 (2026-10-29 — `timestamp` = la tentative, l'événement daté dans `data`)

### S-rt-52 — Un abonné se plaint d'un message manquant, sur un parc de six exemplaires

- **Situation** : l'exploitant doit dire où il s'est perdu : sceau refusé, bus en échec, file
  pleine, destinataire en panne.
- **Catégorie** : panne et réseau
- **Tient si** : chaque cause a son compteur, par exemplaire (`sealRejectedTotal`, `failedTotal`,
  `droppedTotal`), et le journal porte l'exemplaire et l'origine ; côté webhook, le même `id` se
  retrouve dans le corps, l'en-tête et les journaux d'émission et de livraison.
- **Décisions jugées** : S6, S9-noms, W1
- **A fait changer** : S6 (2026-10-29 — sceau refusé compté)

### S-rt-60 — Une base indisponible 30 s pendant l'émission

- **Situation** : la base tombe 30 s ; ou le compte de 42 est verrouillé 15 min par l'anti-bourrage,
  puis déverrouillé. S10 bis point 3 : une exception ou un rejet valent refus `forbidden`, un délai dépassé rend
  `unavailable`. Si un
  refus à l'émission suspend l'abonnement, TOUS les abonnements sont suspendus par la panne ; et
  rien ne lève une suspension, la cascade de révocation n'ayant pas d'événement inverse
  (`src/packages/@nodefony/security/nodefony/src/admin/userRevocationCascade.ts#registerUserRevocationCascade`).
- **Catégorie** : panne et réseau
- **Tient si** : à l'émission, « verdict `false` » et « indécidable » sont deux issues
  distinctes ; seule la première touche l'état de l'abonnement, la seconde se compte et suit S5.
- **Décisions jugées** : S10, S5, S9
- **A fait changer** : aucune

### S-rt-65 — Un `allow` trop lent, et l'abonné légitime ne réessaie pas

- **Situation** : 300 passerelles × 5 canaux en une seconde, pool de base saturé : 40 % des appels
  d'`allow` dépassent le délai. Refusés `forbidden`, les abonnés légitimes restent muets jusqu'à
  une reconnexion fortuite — le client ne réessaie aucun motif.
- **Catégorie** : panne (industrie ; jeu au retour d'un tunnel, S-rt-12)
- **Tient si** : un délai dépassé ne se confond pas avec un refus de droit ; le client sait
  réessayer, avec gigue et un plafond de tentatives ; le nombre d'appels d'`allow` reste borné
  quand la base est bloquée.
- **Décisions jugées** : S10 bis
- **A fait changer** : S10 bis (2026-10-30 — motif `unavailable`, plafonds en vol, réessai client ≤ 3)

### S-rt-89 — Un pod tué sans prévenir

- **Situation** : le pod A tient 40 présents d'un salon ; il reçoit `SIGKILL`.
- **Catégorie** : panne et réseau
- **Tient si** : ses présents disparaissent de la liste lue sur B en moins du délai d'oubli ; test vu rouge en coupant la republication.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

### S-rt-102 — Bus coupé 30 s, plus long que le délai d'oubli

- **Situation** : même salon ; le bus est coupé 30 s, ou saturé : la file d'émission jette alors les messages, preuves de vie comprises (`publishQueue.ts#BackplanePublishQueue.send`).
- **Catégorie** : panne et réseau
- **Tient si** : oublier un pod coûte UNE trame par client (« pod perdu »), jamais un départ par membre ; la preuve de vie n'est jamais jetée par la file (voie hors quota), donc aucun pod vivant oublié sous charge ; un lot jeté se répare par le trou (`last`) sans clignotement ; bus coupé = plus d'écho de sa propre preuve de vie = vue figée, aucun oubli de masse.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : une trame « pod perdu » dans la forme (trouvé par le contradicteur) ; la preuve de vie hors quota sur son propre canal, et le bus perdu constaté par l'écho (revue finale, étape 0 de #760 : « pas d'oubli quand la file LOCALE a jeté » était inapplicable — celui qui jette n'est pas celui qui oublie)

### S-rt-103 — Un onglet lent perd un changement

- **Situation** : un onglet mobile en arrière-plan ; un départ est jeté par la contre-pression (politique par défaut `drop`, silencieuse — `WsConnectionTransport.ts#WsConnectionTransport.send`).
- **Catégorie** : panne et réseau
- **Tient si** : le client détecte le trou (numéro de version dans la trame) et réémet `subscribe`, qui renvoie la liste ; un présent fantôme ne survit pas au-delà d'une borne, testée.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : un numéro de version dans la trame vers le navigateur, à figer dès la première version (trouvé par le contradicteur)

### S-rt-107 — Un processus gelé (GC long, cgroup, veille d'un hôte)

- **Situation** : un pod ne republie plus pendant 20 s, puis revient.
- **Catégorie** : panne et réseau
- **Tient si** : l'oubli se mesure sur l'horloge locale du récepteur ; au retour, même incarnation et version suivante : aucun double comptage, un clignotement au plus.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : oubli sur l'horloge locale (siège exploitant)

### S-rt-108 — Redis bascule sans couper la socket

- **Situation** : bascule de sentinelle : un pod garde sa connexion mais ne reçoit plus rien, sans erreur.
- **Catégorie** : panne et réseau
- **Tient si** : la sonde montre l'âge du dernier message de présence reçu ; un pod qui ne reçoit plus l'écho de sa propre preuve de vie fige la vue au lieu d'oublier tout le monde.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : le gel sur bus perdu (sièges exploitant et perf) ; constaté par l'écho et non par « le silence de tous les pairs », indécidable à deux pods (revue finale, étape 0 de #760)

## Plusieurs instances

### S-rt-15 — Deux serveurs reliés par Redis, un modérateur éjecte sur l'autre

- **Situation** : l'utilisateur est connecté au pod B ; le modérateur l'éjecte depuis le pod A.
- **Catégorie** : plusieurs instances
- **Tient si** : l'ordre par nom traverse le bus comme un message ordinaire scellé, sans méthode
  neuve sur `IBackplane`.
- **Décisions jugées** : S6, ADR-0022 §6 d4
- **A fait changer** : les ordres par nom sur le bus

### S-rt-16 — Un abonnement webhook créé sur A, l'événement produit sur B

- **Situation** : un administrateur crée un abonnement sur le pod A ; l'événement naît sur le pod B.
- **Catégorie** : plusieurs instances
- **Tient si** : B livre sans redémarrage, une seule fois.
- **Décisions jugées** : W7
- **A fait changer** : aucune

### S-rt-17 — `nodefony cluster -w 4` sur une seule machine

- **Situation** : quatre processus, bus de cluster, aucun Redis.
- **Catégorie** : plusieurs instances
- **Tient si** : même enveloppe et même suite de conformité que Redis — le sceau est sans objet
  sur l'IPC, authentifié par construction — et une charge traverse à l'identique les deux bus
  (`undefined`, `Date`, nombres).
- **Décisions jugées** : S6
- **A fait changer** : aucune

### S-rt-61 — Un rôle retiré sur le pod A, la socket ouverte sur le pod B

- **Situation** : un administrateur retire `ROLE_MODERATOR` à 42 depuis A ; 42 a une session de
  7 jours et une socket sur B. L'événement « identité changée » est local au noyau qui l'émet
  (`src/packages/@nodefony/user/nodefony/service/UserService.ts#UserService`, écouté par
  `kernel.on`) et ne traverse pas le bus ; le tick de révocation
  (`src/nodefony/src/runtime/RevocationWatch.ts#RevocationWatch`) ne relit que la validité de
  la session. Sur B, la fermeture 4005 n'arrive jamais : la socket garde ses rôles.
- **Catégorie** : plusieurs instances
- **Tient si** : le changement d'identité traverse le bus comme l'éjection (ADR-0022 §6), ou la
  décision écrit qu'il est local et ce qui le rattrape — prouvé à deux pods.
- **Décisions jugées** : ADR-0022 §6 (décision 1 bis, « identité fixe »), S10
- **A fait changer** : aucune

### S-rt-62 — Un compte supprimé sur A, un webhook émis par B trois secondes plus tard

- **Situation** : la cascade de révocation tourne sur A ; B garde sa copie des abonnements,
  relue au plus toutes les `webhooks.snapshotTtlS` (30 s par défaut,
  `src/packages/@nodefony/security/nodefony/service/webhooks.ts#WebhookService`). B livre donc
  encore jusqu'à 30 s après la suppression — plus si un verdict retenu survit à sa propre durée.
- **Catégorie** : plusieurs instances
- **Tient si** : la décision nomme la fenêtre (copie des abonnements + verdict retenu),
  l'écrit dans la page des webhooks, et un test à deux pods la borne.
- **Décisions jugées** : W7, S10
- **A fait changer** : aucune

### S-rt-81 — Un canal privé oublié dans la diffusion

- **Situation** : Alice sur le pod A, Bob sur le pod B, un canal privé non déclaré diffusable : Bob ne reçoit rien, sans erreur — vert sur un seul process.
- **Catégorie** : plusieurs instances
- **Tient si** : le canal personnel est déclaré par le framework ; pour les canaux de l'application, l'oubli se voit (compteur côté émetteur, préfixes listés au démarrage).
- **Décisions jugées** : ADR-0022 §6 (D5)
- **A fait changer** : `localOnlyTotal` et la liste des préfixes (#710)

### S-rt-90 — Un pod qui démarre après les autres, et un message perdu

- **Situation** : le pod C démarre alors que A et B tiennent déjà des présents ; un départ annoncé par A se perd sur le bus (livraison au plus une fois).
- **Catégorie** : plusieurs instances
- **Tient si** : C voit la présence complète en au plus un intervalle ; le départ perdu est réparé à la republication suivante.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

### S-rt-91 — Alice dans deux onglets, sur deux pods

- **Situation** : Alice a un onglet sur A et un sur B ; elle ferme celui de A.
- **Catégorie** : plusieurs instances
- **Tient si** : Alice compte pour UN présent, et le reste tant qu'un onglet est ouvert.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

### S-rt-99 — Le premier abonné du salon sur un pod

- **Situation** : `room:42` compte 300 présents sur A et B ; Carol est la première à l'ouvrir sur le pod C.
- **Catégorie** : plusieurs instances
- **Tient si** : Carol reçoit tout de suite la liste locale, puis la liste complète au plus deux fenêtres de 50 ms après la demande (invariant à horloge simulée) ; la latence réelle se mesure au banc multi-pods.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune — le mécanisme se rejuge avec S-rt-100

### S-rt-104 — Un conteneur redémarre avec le même `originId`

- **Situation** : crash-loop Kubernetes : même nom de pod, pid 1, redémarrage en 3 s — l'`originId` vaut `${host}:${pid}` (`originId.ts#resolveBackplaneOriginId`) et reste IDENTIQUE.
- **Catégorie** : plusieurs instances
- **Tient si** : chaque message de présence porte une incarnation de démarrage ; un pair qui la voit changer purge l'ancienne vie aussitôt.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : une incarnation dans le message entre pods (trouvé par le contradicteur)

## Versions qui cohabitent

### S-rt-18 — Un client 10.0 qui ignore la notification de fermeture

- **Situation** : serveur 10.2 ferme un canal ; le client 10.0 ne connaît pas `realtime:closed`.
- **Catégorie** : versions qui cohabitent
- **Tient si** : le client 10.0 ne casse pas et n'attend pas indéfiniment.
- **Décisions jugées** : S4, ADR-0022 §6 d3
- **A fait changer** : la fabrique qui rend `null`

### S-rt-19 — Déploiement progressif 10.0 et 10.3 sur le même bus

- **Situation** : pendant 20 min, des pods 10.0 et 10.3 échangent sur le même bus.
- **Catégorie** : versions qui cohabitent
- **Tient si** : aucun message refusé pour cause de sceau ; ce que 10.3 ajoute vit dans `payload`
  ou sur un sujet que 10.0 n'écoute pas.
- **Décisions jugées** : S6
- **A fait changer** : aucune

### S-rt-20 — Un client 10.2 envoie `subscribe { channel, since }` à un serveur 10.0

- **Situation** : client mis à jour avant le serveur.
- **Catégorie** : versions qui cohabitent
- **Tient si** : le serveur 10.0 ignore `since` et sert le canal normalement — prouvé par un test
  entre versions, pas par lecture.
- **Décisions jugées** : S3-cond, ADR-0022 §7, §10 contrôle 5
- **A fait changer** : aucune

### S-rt-21 — Un abonné webhook 10.0 qui a écrit `*`

- **Situation** : 10.1 ouvre l'émission applicative ; 10.4 introduit des événements rattachés à
  un locataire.
- **Catégorie** : versions qui cohabitent
- **Tient si** : l'abonné reçoit les événements applicatifs sans périmètre (sens écrit en 10.0),
  jamais ceux d'un locataire sans option explicite.
- **Décisions jugées** : W2
- **A fait changer** : aucune

### S-rt-22 — Un destinataire qui valide le corps du webhook par un schéma strict

- **Situation** : le destinataire refuse tout champ inconnu (`additionalProperties: false`) dans
  le corps reçu.
- **Catégorie** : versions qui cohabitent
- **Tient si** : aucun champ n'est ajouté au premier niveau du corps pendant la série.
- **Décisions jugées** : W1
- **A fait changer** : aucune

### S-rt-23 — Un tableau de supervision branché sur les anciens noms de la sonde

- **Situation** : un exploitant lit `messagesSent` et `dropped` depuis 10.0 ; 10.x ajoute les noms communs.
- **Catégorie** : versions qui cohabitent
- **Tient si** : les deux noms coexistent toute la série, l'ancien déprécié, retiré à la majeure.
- **Décisions jugées** : S9-noms
- **A fait changer** : aucune

### S-rt-45 — Un centre de sécurité abonné `*` en 10.0, puis les locataires arrivent

- **Situation** : un SIEM reçoit tout l'audit par `*` ; une 10.x rattache `login.success` d'un
  utilisateur à son locataire.
- **Catégorie** : versions qui cohabitent
- **Tient si** : un événement reçu en 10.0 ne cesse pas d'être reçu à une mineure parce qu'il
  acquiert un périmètre — ou la mise à jour exige une migration explicite, annoncée.
- **Décisions jugées** : W2
- **A fait changer** : W2 (2026-10-29 — sans périmètre = périmètre de la plateforme)

### S-rt-51 — Retour arrière de 10.3 vers 10.0

- **Situation** : une 10.3 a écrit des abonnements et publié sur le bus ; l'exploitant revient à
  10.0 sans vider ni la base ni le bus.
- **Catégorie** : versions qui cohabitent
- **Tient si** : la 10.0 ignore, ou refuse en le comptant, ce que la 10.3 a écrit — jamais une
  erreur au démarrage ni une perte muette.
- **Décisions jugées** : W2, S3-cond, S6
- **A fait changer** : aucune

### S-rt-57 — Un événement SANS charge part en webhook, vers un schéma strict

- **Situation** : `emit("build:done")` sans charge (S-rt-7). `JSON.stringify({ data: undefined })`
  RETIRE la clé : le corps devient `{ id, timestamp, type }`, et un récepteur qui exige `data`
  (S-rt-22) le refuse. `data: null` serait le scalaire que S1 refuse.
- **Catégorie** : versions qui cohabitent
- **Tient si** : la règle des charges qui ne sont pas un objet (octets, absente, scalaire) est
  écrite pour CHAQUE livraison, et le type du corps le dit.
- **Décisions jugées** : W1, S1, S8
- **A fait changer** : aucune

### S-rt-71 — Un client 10.0 face à un serveur 10.x, et l'inverse

- **Situation** : un serveur 10.x émet un code de fermeture ou un motif de refus que le client
  10.0 ne connaît pas ; ou un client 10.x parle à un serveur 10.0 qui ignore ses ajouts.
- **Catégorie** : versions qui cohabitent
- **Tient si** : tout code et tout motif dont le client doit tirer une conduite (revenir ou non,
  réessayer ou non) est connu de lui DÈS 10.0 — un code inconnu le fait se reconnecter, un motif
  inconnu est replié sur `forbidden`.
- **Décisions jugées** : S10 bis, S11
- **A fait changer** : S10 bis, S11 (2026-10-30 — `unavailable` et `4006` ajoutés avant 10.0)

### S-rt-92 — Déploiement progressif : un pod sans présence, un pod avec

- **Situation** : le pod A tourne une version sans présence, le pod B la version qui l'apporte, même bus.
- **Catégorie** : versions qui cohabitent
- **Tient si** : aucun client d'un pod ancien ne reçoit un message de présence ; le rejet ne gonfle pas le compteur lu comme une injection (`#ingressRejectedTotal`, F83) mais `ingressUnknownDiscardedTotal`. Les présents du pod ancien ne sont pas vus tant qu'il tourne — écrit dans « Ce qu'on ne promet pas » d'ADR-0025 : le bus n'a pas d'annuaire de pairs, un compte des « pods vus sans présence » serait irréalisable.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : le rejet d'un canal de plateforme inconnu compté à part, jamais comme une attaque (trouvé par le contradicteur)

## Attaquant

### S-rt-24 — Un vieil ordre « fermer » capté puis republié

- **Situation** : un message de contrôle scellé est capté sur le bus et rejoué plus tard.
- **Catégorie** : attaquant
- **Tient si** : le rejeu ne fait qu'enlever (jamais accorder) et sa portée est écrite.
- **Décisions jugées** : S6, ADR-0022 §6 d4
- **A fait changer** : la portée du sceau du bus

### S-rt-25 — Un client hostile qui vise le canal d'un autre

- **Situation** : un client authentifié s'abonne à `user:43`, ou envoie un `since` démesuré, ou un
  nom de canal de 10 Ko.
- **Catégorie** : attaquant
- **Tient si** : refus par `allow` ; aucune valeur de `params` ne coûte au serveur plus qu'un refus.
- **Décisions jugées** : S3-cond, ADR-0022 §6 d1, §7
- **A fait changer** : aucune

### S-rt-26 — Un accès en écriture au bus sans le secret

- **Situation** : un processus du réseau publie sur le sujet Redis, sans connaître le secret du sceau.
- **Catégorie** : attaquant
- **Tient si** : message refusé quand un secret est posé ; l'espace réservé du canal de contrôle
  ne s'injecte pas.
- **Décisions jugées** : S6, ADR-0022 §6 d4
- **A fait changer** : aucune

### S-rt-27 — Un locataire qui écrit `*` pour lire les événements d'un autre

- **Situation** : deux entreprises sur la même instance ; A crée un abonnement `*`.
- **Catégorie** : attaquant
- **Tient si** : A ne reçoit jamais un événement du périmètre de B.
- **Décisions jugées** : W2
- **A fait changer** : aucune

### S-rt-48 — Un lecteur du bus rejoue un ordre scellé

- **Situation** : Redis mutualisé ; un tiers sans le secret capte « éjecter user:42 de
  `chat:general` » et le republie à chaque reconnexion de 42.
- **Catégorie** : attaquant
- **Tient si** : l'ordre rejoué ne désigne plus rien de vivant — sans horloge ni mémoire des
  ordres déjà vus.
- **Décisions jugées** : S6, ADR-0022 §6 d4
- **A fait changer** : S6 et ADR-0022 §6 (2026-10-29 — un ordre désigne une instance)
- **Verdict 10.0 (2026-11-02, #623)** : NE TIENT PAS sur un canal durable — **risque accepté**,
  borné (coupure seule, écriture sur le bus requise, rotation du secret), parade réservée par
  le champ optionnel `generation` de l'ordre, alimentée en 10.x (#725). Tient pour une fin (instance
  dans le nom).
- **Verdict 10.1 (#725)** : **TIENT** pour l'application qui tient une génération d'appartenance —
  `allow` rend `{ generation }`, `evictUser` la vise, l'ordre rejoué après la réadmission ne coupe
  plus rien (`memberOrdersRedis.test.ts`, Redis réel). Une application sans génération garde le
  comportement 10.0.

### S-rt-49 — Un agent muni de l'émission écrit `login.success` pour `admin`

- **Situation** : un outil applicatif appelle l'émission d'événements (W3) ; un centre de
  sécurité est abonné à `login.*`.
- **Catégorie** : attaquant
- **Tient si** : l'émission refuse les noms de l'audit, et ce refus est écrit dans le contrat.
- **Décisions jugées** : W1, W2, W3
- **A fait changer** : W3 (2026-10-29 — noms de l'audit réservés)

### S-rt-69 — Un jeton volé, et un code qui dirait qu'il a été valide

- **Situation** : un attaquant présente à la poignée de main des jetons volés ou forgés et
  observe le code de fermeture. Un code « expiré » distinct du refus lui dirait lesquels ont été
  émis par l'application.
- **Catégorie** : attaquant
- **Tient si** : tout refus à la poignée de main est uniforme (401, donc `1008`) ; le code
  « expiré » n'est émis que sur une socket DÉJÀ authentifiée.
- **Décisions jugées** : S11
- **A fait changer** : S11 (2026-10-30 — jamais de `4006` avant authentification)

### S-rt-70 — Un seul compte sature le pool par des `subscribe`

- **Situation** : un compte légitime ouvre une socket et envoie des centaines de `subscribe` sur
  `room:1` … `room:500`, chacun déclenchant une requête en base par `allow`.
- **Catégorie** : attaquant
- **Tient si** : les appels d'`allow` en vol sont plafonnés par connexion (au-delà : la demande
  attend son tour, file bornée par le plafond de canaux) ET par exemplaire ; une connexion ne peut
  pas priver les autres de la base, et le rejeu légitime au `welcome` ne perd aucun canal.
- **Décisions jugées** : S10 bis
- **A fait changer** : S10 bis (2026-10-30 — `maxPendingAllowsPerConnection`, `maxPendingAllowsTotal` ;
  revue du gel : file d'attente au-delà du plafond par connexion, jamais `limit`)

### S-rt-82 — Mallory sonde l'existence d'un compte

- **Situation** : Mallory demande `user:999` puis `user:bob` et compare les refus.
- **Catégorie** : attaquant
- **Tient si** : les deux refus sont identiques (motif et détail) : l'admission ne lit que l'identité du demandeur, le verrou passe avant la fabrique.
- **Décisions jugées** : ADR-0022 §6 (D1)
- **A fait changer** : test du refus uniforme exigé (#622)

### S-rt-83 — Mallory signe la frappe d'Alice

- **Situation** : une trame entrante porte `author: "alice"` envoyée par Mallory.
- **Catégorie** : attaquant
- **Tient si** : l'auteur vient de l'identité de la connexion remise au handler, jamais de la trame.
- **Décisions jugées** : ADR-0022 §6 (identité au handler d'entrée)
- **A fait changer** : `who` remis au handler d'entrée (#622)

### S-rt-93 — Mallory veut savoir si Bob est dans `room:42`

- **Situation** : Mallory n'a pas le droit d'entrer dans `room:42`.
- **Catégorie** : attaquant
- **Tient si** : la présence d'un canal ne se lit qu'en y étant admis (`allow`) ; aucun registre global identité → canaux ; aucun oracle de présence hors de ce que l'admission accorde déjà.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

### S-rt-98 — Mallory pousse un état de présence

- **Situation** : Mallory envoie un état de 1 Mo, ou un état qui dit « je suis Alice », ou en change 1 000 fois par seconde.
- **Catégorie** : attaquant
- **Tient si** : l'état est rattaché à l'identité de la connexion, jamais à la trame ; un canal qui ne déclare pas d'état le refuse ; taille et cadence bornées par connexion ET en agrégat par canal (1 000 membres honnêtes à 1 changement/s ne font pas 1 M de trames/s) ; refus comptés. Un nom affiché ne vient jamais de l'état posé par le client.
- **Décisions jugées** : ADR-0025 (présence), S-rt-83
- **A fait changer** : aucune

### S-rt-109 — Un message de présence scellé rejoué

- **Situation** : un lecteur du bus SANS le secret recapte une arrivée scellée, puis la republie une heure plus tard.
- **Catégorie** : attaquant
- **Tient si** : une version déjà vue est ignorée ; une incarnation plus ancienne que la connue est refusée : aucun fantôme durable.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : incarnation ordonnée et version anti-rejeu (siège attaquant)

### S-rt-110 — Un appelant machine dans un salon

- **Situation** : un service externe authentifié par jeton, sans compte local (`<émetteur>#<sujet>`), s'abonne à un canal à présence.
- **Catégorie** : attaquant
- **Tient si** : il est compté sans être nommé : ni fournisseur d'identité ni sujet externe ne sortent vers les membres.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : seuls les comptes sont nommés (siège attaquant)

## Plateformes

### S-rt-28 — Développer et tester sous Windows

- **Situation** : `nodefony cluster -w 2` sous Windows ; fixtures d'octets relues dans Node et
  dans un navigateur.
- **Catégorie** : plateformes
- **Tient si** : le bus de cluster et les fixtures ne supposent ni groupe de processus, ni
  séparateur `/`, ni fin de ligne.
- **Décisions jugées** : S6, ADR-0022 §10
- **A fait changer** : aucune

## Extension tierce

### S-rt-29 — Un driver de bus écrit par un tiers sur un journal partitionné

- **Situation** : un tiers branche Kafka ou NATS comme bus.
- **Catégorie** : extension tierce
- **Tient si** : il implémente le contrat public, scelle par la fonction mutualisée, passe la
  suite de conformité exportée — sans méthode neuve sur le contrat.
- **Décisions jugées** : S6, ADR-0022 §6 d4
- **A fait changer** : aucune méthode neuve sur le contrat

### S-rt-30 — Un module tiers qui ajoute un codec ou une livraison

- **Situation** : un module ajoute un codec MessagePack, ou relaie un canal en SSE.
- **Catégorie** : extension tierce
- **Tient si** : il se branche sans toucher au cœur, et la charge qu'il reçoit est la même que
  celle des livraisons du framework.
- **Décisions jugées** : S1, S8, ADR-0022 §2
- **A fait changer** : aucune

### S-rt-43 — Un client d'un autre langage lit un canal dont la charge est un scalaire

- **Situation** : `publish("ticker", 42)` (ou une chaîne, ou `null`) ; un client Go, Rust ou
  Python conforme à JSON-RPC 2.0 §4.2 (« params MUST be structured ») refuse la frame.
- **Catégorie** : extension tierce
- **Tient si** : la série 10 écrit ce qu'est une charge valide (objet ou tableau, ou scalaire admis
  en dérogation écrite) et le tient des deux côtés ; une charge `undefined` arrive identique quel
  que soit le bus.
- **Décisions jugées** : S1
- **A fait changer** : S1 (2026-10-29 — la charge est un objet ou un tableau)

### S-rt-44 — Un producteur hors Node publie sur le bus partagé

- **Situation** : un service Python de transcription détient le secret et écrit lui-même
  l'enveloppe scellée sur `transcript:<id>`.
- **Catégorie** : extension tierce
- **Tient si** : la forme sur laquelle porte le sceau est spécifiée hors du moteur JavaScript (sceau
  sur les octets reçus, ou JSON canonique), et un sceau refusé est compté.
- **Décisions jugées** : S6, S9-noms
- **A fait changer** : S6 (2026-10-29 — forme signée non promise, sceau refusé compté)

### S-rt-50 — Un destinataire de webhook veut typer le corps qu'il reçoit

- **Situation** : il écrit son récepteur en TypeScript et cherche le type du corps dans ce que
  le paquet exporte.
- **Catégorie** : extension tierce
- **Tient si** : un type du corps est exporté, ou la page des webhooks en donne la forme exacte
  et ses exemples la respectent tous.
- **Décisions jugées** : W1
- **A fait changer** : aucune

### S-rt-58 — Un centre de sécurité abonné `*` type le corps par le contrat de l'application

- **Situation** : le contrat typé de l'application décrit ses canaux ; l'abonné `*` reçoit aussi
  `login.success` et les autres noms de l'audit, qui n'appartiennent pas à ce contrat. Et un
  `Uint8Array` du contrat n'arrive jamais tel quel dans un corps JSON.
- **Catégorie** : extension tierce
- **Tient si** : le type du corps reçu couvre le contrat de l'application ET les événements du
  framework, et dit ce que devient un champ octets sur CETTE livraison.
- **Décisions jugées** : W1, W3, ADR-0022 §4
- **A fait changer** : aucune

### S-rt-68 — Un module tiers résout un service par son nom

- **Situation** : la politique d'admission livrée par un module npm demande `"userService"` ;
  l'application l'a enregistré sous `users`. Le conteneur rend `null`, `allow` lève : 100 % de
  refus `forbidden`, sans un mot.
- **Catégorie** : extension tierce
- **Tient si** : une dépendance absente fait échouer le DÉMARRAGE en nommant la classe et le
  canal ; aucune clé chaîne non vérifiée n'est la voie vers un service.
- **Décisions jugées** : S10 bis
- **A fait changer** : S10 bis (2026-10-30 — troisième argument `services` retiré, classe `@injectable`)

### S-rt-94 — La présence sur un driver de bus écrit par un tiers

- **Situation** : une application branche son propre driver (NATS, journal partitionné).
- **Catégorie** : extension tierce
- **Tient si** : la présence voyage comme un message ordinaire scellé : aucune méthode neuve sur `IBackplane`, la suite de conformité la couvre.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

## Agent IA consommateur

### S-rt-31 — « Notifie l'utilisateur 42 quand sa commande part »

- **Situation** : un agent reçoit cette demande dans une application Nodefony.
- **Catégorie** : agent IA consommateur
- **Tient si** : il choisit un canal privé admis par `allow` (ou un webhook à périmètre), jamais
  un `owner` glissé dans la charge.
- **Décisions jugées** : S7, W2, ADR-0022 §6
- **A fait changer** : aucune

### S-rt-32 — « Ajoute un numéro d'ordre aux messages »

- **Situation** : un agent veut que le client détecte les messages manqués.
- **Catégorie** : agent IA consommateur
- **Tient si** : il numérote dans la charge du producteur, jamais dans une enveloppe autour.
- **Décisions jugées** : S1, S2
- **A fait changer** : aucune

### S-rt-66 — Un flux SSE qui n'est PAS un canal

- **Situation** : la porte MCP (Streamable HTTP) écrit des messages JSON-RPC bruts en `data:`,
  sans `event:` ni canal (`src/packages/@nodefony/ai/nodefony/mcp/gate.ts`). Une forme typée de
  `renderSse` qui exigerait un contrat la casserait.
- **Catégorie** : agent IA consommateur
- **Tient si** : un flux hors contrat reste valide, et la forme typée dit ce qu'est un flux de
  contrat (multiplexé `event:` = canal, ou un flux = un canal).
- **Décisions jugées** : ADR-0022 §4
- **A fait changer** : ADR-0022 §4 (2026-10-30 — même moule pour les trois livraisons, `renderSse()` sans type reste valide)

### S-rt-95 — Un agent recopie le cookbook du chat

- **Situation** : un agent à qui l'on demande « une liste des connectés » copie l'exemple le plus proche.
- **Catégorie** : agent ia consommateur
- **Tient si** : l'exemple qu'il trouve est la primitive, exécuté par un test ; aucun `Set` par processus ne subsiste dans la doc.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

## Exploitation

### S-rt-33 — Des octets publiés sur un canal diffusé

- **Situation** : une application publie du binaire sur un canal diffusé entre pods, avant #618.
- **Catégorie** : exploitation
- **Tient si** : l'exploitant est prévenu ; les abonnés des autres pods ne reçoivent rien, et le
  compteur le dit.
- **Décisions jugées** : S6, S8, S9-noms
- **A fait changer** : aucune

### S-rt-34 — La rotation du secret du bus pendant un déploiement

- **Situation** : le secret du sceau change ; des pods ont l'ancien, d'autres le nouveau.
- **Catégorie** : exploitation
- **Tient si** : la procédure existe et ne perd pas de messages en silence — un sceau refusé se
  compte, il ne disparaît pas sans trace.
- **Décisions jugées** : S6
- **A fait changer** : S6 (2026-10-29 — `sealRejectedTotal`, fenêtre de rotation écrite)

### S-rt-35 — Comparer les quatre livraisons dans la console

- **Situation** : un exploitant veut savoir où les messages se perdent : socket, SSE, webhooks ou bus.
- **Catégorie** : exploitation
- **Tient si** : un seul vocabulaire, lu sans calcul par trame, et une seule UNITÉ derrière chaque
  nom : une livraison à une destination, réessais non comptés.
- **Décisions jugées** : S9-noms
- **A fait changer** : S9 (2026-10-29 — l'unité figée avec le nom)

### S-rt-67 — Un `allow` qui FILTRE n'est pas un refus

- **Situation** : 2 000 abonnés `commande:*`, 200 commandes par seconde (S-rt-59) : environ
  400 000 verdicts `false` par seconde à l'émission webhook, du filtrage normal (« pas la
  tienne »). Un compteur générique de refus noierait les refus de sécurité dedans.
- **Catégorie** : exploitation
- **Tient si** : chaque refus a son compteur, à unité écrite ; le filtrage n'en est pas un.
- **Décisions jugées** : S9
- **A fait changer** : S9 (2026-10-30 — un compteur par cause, pas de générique)

### S-rt-96 — « La liste des présents est fausse » en production

- **Situation** : un exploitant reçoit une plainte : un présent fantôme reste affiché.
- **Catégorie** : exploitation
- **Tient si** : la sonde dit combien de canaux portent une présence, quels pods sont vus, lesquels ont été oubliés et quand.
- **Décisions jugées** : ADR-0025 (présence)
- **A fait changer** : aucune

## Mainteneur solo

### S-rt-36 — La même règle de motif pour un canal et un abonnement webhook

- **Situation** : une politique de canal et un abonnement webhook écrits tous deux `commande.*`.
- **Catégorie** : mainteneur solo
- **Tient si** : ils désignent exactement les mêmes noms, par une seule implémentation du motif.
- **Décisions jugées** : W2, ADR-0022 §6
- **A fait changer** : aucune

### S-rt-37 — Une règle d'admission, cinq livraisons

- **Situation** : socket, SSE, webhook, gRPC et bus doivent tous appliquer « chez qui ».
- **Catégorie** : mainteneur solo
- **Tient si** : un seul prédicat codé une fois ; un test compare les livraisons s'il existe une
  frontière de paquets.
- **Décisions jugées** : S7, W2, W6
- **A fait changer** : aucune

### S-rt-46 — `emit("commande:42")` en webhook, et un abonné qui écrit `commande:*`

- **Situation** : le `type` d'un webhook est le canal du socle ; l'abonné veut toutes les commandes.
- **Catégorie** : mainteneur solo
- **Tient si** : une seule grammaire de motifs, une seule implémentation, pour un canal de la
  socket et pour un abonnement webhook.
- **Décisions jugées** : W2, W1
- **A fait changer** : W2 (2026-10-29 — une seule grammaire, celle des canaux)

### S-rt-53 — Un tiers veut sceller lui-même, ou éprouver son driver de bus

- **Situation** : il lit S-rt-29, cherche la fonction qui scelle et la suite de conformité dans ce
  que le paquet exporte, et ne les trouve pas.
- **Catégorie** : mainteneur solo
- **Tient si** : le sceau et la suite de conformité sont atteignables par les `exports` du paquet,
  ou la page des drivers dit qu'ils ne le sont pas encore.
- **Décisions jugées** : S6
- **A fait changer** : aucune

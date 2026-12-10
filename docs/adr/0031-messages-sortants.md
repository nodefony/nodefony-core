---
adr: 31
title: Messages sortants — joindre un utilisateur par courriel, SMS, poussée ou dans l'application
lang: fr
navTitle: Messages sortants
date: 2026-11-29
status: proposed
deciders: [Christophe CAMENSULI]
tags: [notification, mail, sms, push, realtime, design]
---

# ADR-0031 — Messages sortants

## Statut

**Brouillon — non figé** (`status: proposed`). Il se fige à la fermeture de l'Epic #83 : d'ici
là, chaque ticket du chantier peut l'amender, à l'endroit qu'il modifie, et ce qu'il découvre
s'ajoute au catalogue. Décision de l'auteur (2026-11-29).

Instruit par la veille #89 (normes, frameworks comparables et leurs reproches) et jugé contre le
catalogue [`scenarios/notification.md`](scenarios/notification.md).

## Contexte

Une application Nodefony 10.0 ne peut joindre aucun utilisateur : le module de courriel de la
version 7 est en fin de vie (`docs/release/nodefony-10.md`, § 7.3ter) et rien ne le remplace.
Les parcours qui en ont besoin — confirmation d'inscription, réinitialisation de mot de passe,
alerte — n'ont donc aucun moyen fourni.

Faits du terrain : le contrat d'identité ne porte aucune adresse
(`src/packages/@nodefony/user/nodefony/contracts/IUser.ts#IUser`) ; une livraison sortante avec
réessais existe déjà, celle des webhooks
(`src/packages/@nodefony/security/nodefony/src/webhook/WebhookDispatcher.ts#WebhookDispatcher`,
ADR-0023) ; le message dans l'application a son transport, le hub temps réel (ADR-0021).

## Normes et antériorités

| Norme ou source                                      | Ce qu'elle impose ici                                                                        | Décision |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------- |
| RFC 5321 (SMTP), RFC 5322 (format)                   | réessayer après un échec ; un `Message-ID` par message ; aucune fin de ligne dans un en-tête | N4, N12  |
| RFC 6376 (DKIM), RFC 9989 (DMARC, remplace RFC 7489) | signature et alignement du domaine, exigés des envois en nombre                              | N12      |
| RFC 2369, RFC 8058                                   | désinscription en un clic : adresse HTTPS, `POST` sans cookie, en-têtes signés               | N7       |
| RFC 3464                                             | forme des rapports de non-livraison (rebonds)                                                | N11      |
| RFC 2045, 2046 §5.1.4, 2047, 5322 §2.1.1 et §2.3     | texte toujours joint et AVANT le HTML ; CRLF ; lignes ≤ 78 ; en-tête non ASCII en mot MIME   | N11      |
| RFC 8255 (`multipart/multilingual`)                  | écartée : une langue par destinataire, choisie avant l’envoi                                 | N11      |
| WHATWG HTML, CSS Color Adjustment 1, Media Queries 5 | document valide (`lang`, `dir`) ; `color-scheme` + `prefers-color-scheme` pour le sombre     | N11      |
| WCAG 2.2 §1.4.1, §1.4.3, §1.4.12                     | contraste ≥ 4,5:1 dans les deux thèmes, liens soulignés, texte 16 px interligne 1,5          | N11      |
| caniemail, règles SpamAssassin                       | styles en ligne, table fantôme Outlook ; titre = sujet, ni image, ni script, ni texte caché  | N11      |
| RFC 8030, 8291, 8292 (Web Push)                      | envoi chiffré `aes128gcm`, authentification VAPID, sans fournisseur propriétaire             | N9       |
| Google, Yahoo (envois en nombre, 2024)               | SPF, DKIM et DMARC ; désinscription en un clic honorée sous deux jours ; plaintes sous 0,3 % | N7, N8   |
| CNIL (art. L34-5 CPCE), FTC (CAN-SPAM)               | le consentement et la désinscription dépendent de la **finalité** du message                 | N7       |
| SMS, poussée mobile                                  | aucune norme ouverte d'envoi utilisée par les frameworks ; API propres à chaque fournisseur  | N9       |
| RFC 2183 §2.3, RFC 2231                              | pièce jointe : nom de fichier SANS dossier ; nom non ASCII encodé en paramètre étendu        | N13      |
| RFC 2045 §5.1, §6.8                                  | syntaxe `type/sous-type` et paramètres ; une pièce binaire voyage en base64                  | N13      |
| RFC 1870 (`SIZE`)                                    | le serveur annonce sa taille maximale ; nos bornes sont le plus petit dénominateur commun    | N13      |

Antériorités (versions lues le 2026-11-29) : Symfony Mailer et Notifier 8.2, Laravel 13,
Rails 8.1 et Noticed 3.2, AdonisJS mail 10.4, NestJS (`@nestjs/mail` 0.0.2), Django 6.1, Novu 3.21.
Leurs reproches, sources à l'appui, fondent N3 (messages perdus), N4 (doublons au réessai) et N11
(échecs muets).

## Décision

### N1. Un module complet, tous les canaux

**Décision (validée par l'auteur le 2026-11-29) :** le chantier livre la capacité entière de
joindre un utilisateur — courriel, SMS, notification poussée, message dans l'application,
messagerie d'équipe — et non un module de courriel seul étendu plus tard.

### N2. Deux façons d'envoyer : direct par canal, ou une notification routée

**Décision (validée par l'auteur le 2026-11-29) :** l'application choisit, message par message.

- **Envoi direct** : un canal, une ligne — la réinitialisation de mot de passe (S-notif-1), l'exemple
  qu'un agent copie (S-notif-23).
- **Notification routée** : le message se décrit une fois, le module le livre sur les canaux voulus
  (S-notif-2, S-notif-4).
- La notification routée **appelle** l'envoi direct de chaque canal : une seule file, les mêmes
  réessais, les mêmes compteurs sous les deux. Écarté : la seule forme « notification » (une classe
  pour un courriel unique, et le défaut de Laravel #27613, où le délai posé sur la notification ne
  s'appliquait pas au courriel qu'elle renvoyait).

### N3. Un message en attente est rangé en base avant d'être envoyé

**Décision (validée par l'auteur le 2026-11-29) :** quand l'application a une base de données, le
module y range chaque message avant de l'envoyer et l'efface une fois parti ; un redémarrage
reprend l'envoi au lieu de le perdre (S-notif-9, S-notif-13). Sans base, le message attend en
mémoire, et toute perte est comptée et écrite dans les journaux — la garantie des webhooks
(ADR-0023 §W4).

- Motif : la perte silencieuse est le premier reproche fait à Symfony (#35521), Rails (#57213) et
  AdonisJS (file en mémoire par défaut, perdue à l'arrêt).
- Tranché au ticket du code (#84, décisions de l'auteur D1 à D4) :
  - **D1 — même transaction.** `send(…, { transaction })` range le message dans la transaction
    de l'écriture qui le déclenche, et ne le remet à la file qu'après validation
    (`ITransaction.afterCommit`, porté par Drizzle et Mongoose) ; une annulation n'envoie rien —
    la course que Laravel (`afterCommit`) et Rails 7.2 ont dû corriger après coup. Une transaction
    qui ne porte pas `afterCommit` est refusée nommément, sans base comme avec.
  - **D2 — forme stockée (S-notif-14).** Colonnes fixes (identifiant, file, essai, échéance,
    bail) et un corps JSON `{ channel, message }` qui porte `formatVersion`. Une ligne d'une
    version inconnue, ou d'un canal absent de l'instance, n'est jamais jetée : elle reste en base,
    et une ligne de journal la nomme par son identifiant.
  - **D3 — un rangement générique, au cœur.** La boîte d'envoi (`IDeliveryOutbox`, table
    `delivery_outbox`, colonne `queue`) appartient au cœur, pas au module : implémentation
    mémoire de référence, une implémentation sur le dépôt d'orm-core pour Drizzle (SQLite,
    PostgreSQL, MariaDB/MySQL) et Mongoose, et un banc de contrat partagé par les cinq moteurs.
    La file d'envoi garde l'identifiant choisi par le producteur (N4).
  - **D4 — plusieurs exemplaires.** Chaque instance tient ses messages sous un bail
    (`claimedBy`, `leaseUntil`) qu'elle prolonge à chaque balayage (une minute par défaut) ;
    une instance morte cesse de prolonger, et une autre reprend ses messages par compare-and-set
    à l'expiration. L'arrêt rend les baux ; un message que la file pleine ne peut prendre rend le
    sien (`releaseOne`) et attend en base le balayage suivant. Le bail vaut au moins deux
    balayages : plus court, une instance vivante se ferait reprendre ses messages.

### N4. Un identifiant stable par message

**Décision (alignement sur ADR-0023 §W4, sans choix neuf) :** chaque message porte un identifiant
qui ne change pas d'un essai à l'autre. Il est transmis au fournisseur quand celui-ci sait
dédupliquer, et figure dans chaque ligne de journal de l'envoi (S-notif-10, S-notif-24). Aucun
framework comparable ne le fait nativement ; les doublons au réessai sont le deuxième reproche
relevé (Noticed #288, Novu #2569).

### N5. Le nom du module

**Décision (validée par l'auteur le 2026-11-29) :** `@nodefony/notification`. Le nom désigne la
capacité, pas un canal ; il reste vrai quand un canal s'ajoute, et c'est le mot de Laravel et de
Novu, que l'on devine sans documentation (S-notif-30, S-notif-23).

- Écartés : `mail` (un canal) ; `notifier` (moins deviné) ; `messaging` (confondu avec la
  discussion et les files de messages) ; `messenger` (la file de tâches de Symfony, et un logiciel
  tiers) ; `outbound` (technique) ; `alert` (trop étroit : une lettre d'information n'est pas une
  alerte).
- **Préalable à tout le reste (décision de l'auteur) :** le paquet n'a jamais été publié. Le
  publieur de confiance de npm (OIDC) ne se déclare que sur un paquet qui **existe**, et npm n'a
  pas de publieur en attente (skill `nodefony-release`, `docs/release/nodefony-10.md` §7.3bis).
  Une version **10.0.0 vide** se publie donc d'abord, depuis le poste du mainteneur, puis le
  publieur de confiance se déclare sur npmjs.com ; le code du module ne commence qu'après. npm
  pose `latest` à cette première publication : le README de la 10.0.0 dit que le paquet est
  réservé et que sa première version utile est la 10.1.0.

### N6. Ce que les webhooks font déjà se réutilise, jamais ne se recopie

**Décision (validée par l'auteur le 2026-11-29) :** une règle déjà codée pour les webhooks est
appelée par le module, pas réécrite.

| Règle                                           | Où elle vit                                                                                   | Geste                                                                              |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Garde contre les adresses internes (S-notif-19) | `src/packages/@nodefony/security/nodefony/src/net/fetchPublic.ts#fetchPublic`, `ssrfGuard.ts` | publique (`@nodefony/security`) : appelée telle quelle                             |
| Essai HTTP réessayable ou définitif             | `src/packages/@nodefony/security/nodefony/src/webhook/WebhookDispatcher.ts#classifyDelivery`  | publique (`@nodefony/security`) : classe la réponse que rend `fetchPublic`         |
| Délai entre deux essais                         | `src/nodefony/src/delivery/DeliveryQueue.ts#backoffMs`                                        | au cœur (`nodefony`), porté par la file commune                                    |
| File bornée, envois en parallèle, perte comptée | `src/nodefony/src/delivery/DeliveryQueue.ts#DeliveryQueue`                                    | au cœur ; les webhooks passent par elle (`WebhookDispatcher.ts#WebhookDispatcher`) |
| Identifiant stable d'un essai à l'autre (N4)    | `DeliveryQueue.ts#DeliveryQueue.#process` (`job.messageId`)                                   | porté par la file commune                                                          |
| Rangement de ce qui attend (N3), issue finale   | `DeliveryQueue.ts#IDeliveryStore`, `IDeliveryQueueOptions.onSettled`                          | crochets de la file : le module y branche sa table, et ses lettres mortes          |

- **Lieu tranché (#987) : le cœur `nodefony`.** La file n'a rien de sécuritaire, et ce sont ses
  voisins du cœur qu'elle appelle (l'anneau `CircularBuffer`, le vocabulaire S9 d'ADR-0021) ; un
  producteur qui n'est pas un webhook — le module de notification, un planificateur au calendrier
  (#998) — n'a pas à installer la sécurité pour envoyer. Le cœur ne dépend de rien et security
  dépend déjà de lui : aucun cycle (`scripts/gates/check-package-deps.mjs`). Ce qui reste propre à
  HTTP (`classifyDelivery`) reste à côté de `fetchPublic`.
- La file ne connaît pas le protocole : la fonction d'envoi rend un verdict (`sent`, `retry`,
  `failed`, `cancelled`). Le courriel aura sa propre règle de classement (RFC 5321 : 4xx passager,
  5xx définitif).
- **Deux écarts de comportement avec l'ancien dispatcher**, voulus : (1) la borne `maxQueue`
  compte AUSSI les réessais en attente — avant, une destination qui refuse en une milliseconde
  accumulait des réessais hors borne, environ R × 155 s de messages à R envois par seconde ; un
  réessai déjà admis n'est en revanche jamais jeté à sa reprise ; (2) une attente au-delà de
  2³¹−1 ms (~24,8 jours) se fait par tranches, `setTimeout` partant sinon tout de suite.
- Les webhooks gardent leur file **non persistée** (ADR-0023 §W7) : aucun rangement n'y est
  branché ; l'y brancher amenderait W7 — une décision à part, non prise ici.

### N7. La nature du message se déclare à l'envoi ; le module tient la désinscription

**Décision (validée par l'auteur le 2026-11-29) :** chaque envoi déclare sa nature.

- **Service** (réinitialisation de mot de passe, alerte de connexion, facture) : il part toujours,
  aucune préférence ne le bloque (S-notif-28, S-notif-1).
- **Publicitaire** (lettre d'information, promotion) : le module consulte la préférence du
  destinataire et n'envoie rien à un désinscrit ; il pose lui-même les en-têtes de désinscription
  en un clic (RFC 2369, RFC 8058 : une adresse HTTPS, `List-Unsubscribe-Post:
List-Unsubscribe=One-Click`, en-têtes couverts par la signature DKIM) et sert la route qui reçoit
  ce clic — sans cookie ni authentification, sans redirection, avec un identifiant opaque et
  infalsifiable du destinataire (RFC 8058) (S-notif-3).
- Motifs : la loi distingue les deux par la finalité (CNIL, art. L34-5 CPCE ; FTC, CAN-SPAM) ;
  Google et Yahoo exigent la désinscription en un clic pour les envois en nombre, honorée sous
  deux jours (Yahoo). Laissée à chaque application, cette route serait écrite à côté de la norme.
- Tranché au ticket du code (#989, décisions de l'auteur D1 à D9) :
  - **D1 — nature.** `purpose: "transactional" | "promotional"`, défaut `transactional` (aucun
    appel existant ne casse), sur `send`, `notify` et `sendTemplate` — le défaut d'AWS SNS ;
    CAN-SPAM oppose « transactional or relationship » à « commercial advertisement ».
  - **D2 — sujet.** Une désinscription porte sur une adresse POUR un sujet (`topic`, défaut
    `default`) : RFC 8058 §3.1, l'adresse identifie le destinataire ET la liste.
  - **D3 — un destinataire.** Un promotionnel n'a qu'un `to`, ni `cc` ni `bcc`, sinon refus
    nommé au dépôt ; un canal qui ne sait pas nommer son destinataire (`recipientOf`) refuse le
    promotionnel.
  - **D4 — jeton.** Canal, adresse normalisée (l'adresse seule, en minuscules), sujet et
    identifiant du message, chiffrés et authentifiés (AES-256-GCM, sous-clé HKDF propre), sans
    expiration ni écriture en base à l'envoi (`src/packages/@nodefony/notification/nodefony/src/unsubscribe/UnsubscribeLinks.ts#UnsubscribeLinks`).
    Le chiffrement réversible vit au cœur (`src/nodefony/src/runtime/secretCipher.ts`). Sans clé
    ou sans adresse publique HTTPS : promotionnel refusé, cause nommée, démarrage jamais bloqué.
  - **D6 — route.** `POST <path>/{token}` enregistre le refus et répond 200 sans redirection,
    corps urlencoded ou multipart, sans cookie, hors pare-feu, exemptée de CSRF ; `GET` et
    `HEAD` sur la même adresse affichent une page de confirmation et n'écrivent JAMAIS (les
    analyseurs de liens ouvrent tout). Jeton illisible : 404 ; registre absent ou muet : 503 avec
    `Retry-After`. La règle est une fonction pure
    (`src/packages/@nodefony/notification/nodefony/src/unsubscribe/unsubscribeEndpoint.ts#handleUnsubscribe`), le contrôleur la traduit en HTTP.
  - **D7 — version web du courriel** (« voir dans le navigateur ») : hors de ce lot ; elle exige
    de conserver le rendu envoyé, et jamais pour un message porteur de secret.
  - **D8 — en-têtes.** `List-Unsubscribe: <https://…>` entre chevrons, un seul champ, une adresse
    `mailto:` facultative EN SECOND (RFC 2369 §2), et `List-Unsubscribe-Post:
List-Unsubscribe=One-Click` ; les en-têtes fournis par l'appelant restent filtrés.
  - **D9 — lien visible.** `sendTemplate` promotionnel offre `unsubscribeUrl` au gabarit ;
    l'envoi direct l'obtient par `notifications.unsubscribeUrl(adresse, sujet)`. Sans lien dans
    le corps, le message part avec un avertissement (exigence de Google aux expéditeurs).
- **Signature.** Le module ne signe pas d'office : RFC 8058 §4 exige que la signature DKIM couvre
  les deux en-têtes, et un relais peut n'en couvrir qu'un (constaté chez Free : `-Post` absent).
  L'application qui envoie depuis son domaine pose `mail.dkim` (N12) ; sinon, la doc dit de
  vérifier le `h=` du relais.

### N8. Le module garde les désinscriptions en base ; sans base, pas de publicité

**Décision (validée par l'auteur le 2026-11-29) :** les désinscriptions vivent en base de données. Sans base, un envoi **publicitaire** est refusé, avec une
erreur qui en donne la raison : une désinscription tenue en mémoire s'effacerait au redémarrage, et
l'on écrirait de nouveau à qui l'a refusé. Les messages de **service** partent toujours, et le
démarrage n'est jamais bloqué (règle : une sécurité trop stricte avertit, elle ne bloque pas le
boot).

- Tranché au ticket du code (#989, décisions de l'auteur D5 et D10 à D14) :
  - **D5 — un registre au cœur**, sur le modèle de la boîte d'envoi (N3, D3) : contrat
    `src/nodefony/src/delivery/IUnsubscribeStore.ts#IUnsubscribeStore`, mémoire de référence
    pour les tests, une implémentation unique sur le dépôt d'orm-core
    (`src/packages/@nodefony/orm-core/nodefony/src/RepositoryUnsubscribeStore.ts#RepositoryUnsubscribeStore`,
    entité `delivery_unsubscribe`) pour Drizzle (SQLite, PostgreSQL, MariaDB/MySQL) et Mongoose,
    et un banc de contrat partagé par les cinq moteurs. Le registre suit le rangement résolu de la
    boîte d'envoi : aucune clé de configuration de plus. Un registre qui ne répond pas fait
    échouer l'envoi promotionnel : dans le doute, on n'écrit pas.
  - **D10 — clé `(channel, recipient, topic)`** : refuser la lettre par courriel ne refuse pas les
    SMS, et une adresse et un numéro ne partagent jamais une clé. La comparaison est exacte, casse
    et accents compris : la clé primaire est une empreinte SHA-256 du triplet, puisque MySQL et
    MariaDB confondent l'une et les autres par défaut ; la normalisation appartient au canal.
  - **D11 — origine** (`source`) : `one-click` (le `POST` de RFC 8058), `page` (bouton de la
    page), `mailto`, `api` (l'application) — savoir qui a enregistré le refus. Rebonds et
    plaintes hors de ce lot : ils touchent aussi les messages de service.
  - **D12 — `messageId` facultatif** : le message dont le lien a été suivi, porté dans le jeton.
  - **D13 — sujet réservé `*`** : « ne plus rien recevoir » par ce canal, en une ligne ; hors de
    l'alphabet des sujets, donc sans collision.
  - **D14 — pas de colonne d'état** : un nouveau consentement SUPPRIME la ligne. Le module garde une
    liste de suppression, comme SES, Postmark et SendGrid ; la preuve du consentement (RGPD art. 7
    §1) appartient au registre d'inscription de l'application.
- L'application lit et modifie ses refus par `notifications.unsubscribes.{add, remove, has}`
  (`src/packages/@nodefony/notification/nodefony/interfaces/INotificationUnsubscribes.ts#INotificationUnsubscribes`) ;
  retirer un sujet laisse en place un refus de tout (`*`).
- Limite connue : le registre est consulté AU DÉPÔT. Un message différé ou repris après un
  redémarrage n'est pas revérifié à la remise — l'obligation des deux jours tient tant que le
  délai reste plus court.

### N9. Le dépôt maintient les canaux à norme ouverte ; un fournisseur propriétaire est un paquet à part

**Décision (validée par l'auteur le 2026-11-29) :**

| Canal                      | Norme                                  | Livré par le dépôt                                         |
| -------------------------- | -------------------------------------- | ---------------------------------------------------------- |
| Courriel                   | SMTP (RFC 5321 / 5322)                 | oui                                                        |
| Notification navigateur    | Web Push (RFC 8030 / 8291 / 8292)      | oui                                                        |
| Message dans l'application | hub temps réel du framework (ADR-0021) | oui                                                        |
| Messagerie d'équipe        | `POST` vers un webhook entrant         | oui, sous la garde des adresses internes (N6)              |
| SMS                        | aucune norme ouverte d'envoi utilisée  | le **contrat** du fournisseur et un **faux canal** de test |
| Poussée mobile             | API propres à Apple et Google          | le **contrat** et un **faux canal** de test                |

- Un fournisseur précis (une passerelle SMS, une API de courriel) vit dans **son propre paquet** :
  il implémente le contrat, hérite des réessais, des compteurs et des gardes (S-notif-22), et le
  framework ne porte aucun nom de logiciel tiers.
- Motifs : un mainteneur seul ne peut suivre les API propriétaires qui changent sans préavis
  (S-notif-26) ; Symfony en livre une cinquantaine pour le seul SMS.
- **Message dans l'application (#991)** : canal `inApp` (nom de Novu), publié sur le canal
  personnel `user:<id>` (ADR-0022 §6). La charge est un type du CŒUR, isomorphe
  (`src/nodefony/src/realtime/inAppNotification.ts#IInAppNotification`, discriminant
  `nodefony.notification`) : le canal personnel est partagé avec l'application, qui l'ajoute à
  l'union de sa clé `user:${string}`. Le module ne dépend pas du temps réel : il lit le service
  `realtimeService` par sa forme. Livré veut dire DIFFUSÉ, jamais lu ; le choix du canal sur la
  présence (S-notif-4) revient au CODE de l'application, qui compose l'objet routé — aucun crochet
  de présence dans le module.
- **Messagerie d'équipe (#991)** : canal `chat` (nom de Symfony Notifier et de Novu), `POST` JSON
  par `fetchPublic` chargé au premier envoi (`@nodefony/security`, dépendance pair optionnelle).
  Corps `{ text }` (Slack, Mattermost, Rocket.Chat, Google Chat) ou `body` tel quel (Discord,
  Teams). Une adresse interne est définitive (`failed`), une panne DNS passagère (`retry`) : la
  garde distingue `forbidden` de `unresolvable`. L'adresse porte un jeton : jamais journalisée.
  Une messagerie auto-hébergée sur le réseau privé se déclare par l'adresse de CONFIGURATION
  (`chat.allowPrivate`, écrite par l'exploitant) ; l'adresse d'un message reste jugée publique
  (S-notif-19).
- **SMS et poussée mobile (#992)** : le module DÉCLARE les canaux `sms` (`to` E.164, `text`) et
  `mobilePush` (`token`, `body`, `title`, `data`, `ttl`) au registre — le type du message est
  commun à tous les fournisseurs, si bien qu'une application change de fournisseur sans changer
  son code. Un fournisseur implémente `ISmsProvider` / `IMobilePushProvider` (`name` +
  `deliver(message, delivery)` → verdict) et s'inscrit ENVELOPPÉ dans le canal du module
  (`new SmsChannel(fournisseur)`) : les gardes (E.164, longueur, jeton, données bornées) jouent au
  dépôt et à la remise pour tous. Un fournisseur qui n'écrit qu'à la ligne de son titulaire le
  déclare (`fixedRecipient`) : tout autre numéro est refusé au dépôt
  (`NOTIFICATION_SMS_RECIPIENT_REFUSED`, numéro jamais cité). Les faux fournisseurs en mémoire
  (`MemorySmsProvider`, `MemoryMobilePushProvider`) passent par le vrai canal. Le contrat ne
  grandit que par membres facultatifs (S-notif-15). Aucun SMS promotionnel : pas de désinscription
  SMS (mot-clé STOP) dans le module, le canal n'a pas de `recipientOf`.

### N10. Un premier paquet fournisseur SMS, écrit par le dépôt — fournisseur à choisir

**Décision (validée par l'auteur le 2026-11-29) :** le dépôt écrit lui-même un premier
fournisseur SMS, hors du framework ; il sert de modèle à qui écrira le sien.

**Fournisseur choisi (#993) : l'API « Notifications par SMS » de Free Mobile**, qui n'écrit qu'à
la ligne de son abonné. Il ne rend donc PAS le SMS utilisable vers les utilisateurs d'une
application : c'est un canal d'alerte vers l'exploitant, et le modèle complet d'un fournisseur.
Un fournisseur capable d'écrire à n'importe quel numéro reste à choisir.

**Livré comme MODULE LOCAL de l'application de développement**, `src/modules/sms-free-mobile`
(paquet `sms-free-mobile`, `private`, sans scope) — **jamais un paquet publié, jamais sous le scope
`@nodefony`**, réservé au framework : un fournisseur à destinataire fixe n'a rien à offrir à tous,
et le publier sous ce scope en aurait fait un module officiel, contre N9. C'est aussi la forme que
prend le fournisseur d'un utilisateur : un module de son application. Garanties prouvées par son
banc : clé dans le corps d'un `POST`, jamais dans l'URL ; aucune redirection suivie ; trio de
variables `NF_SMS_FREE_MOBILE_*` complet ou absent, sinon le démarrage s'arrête ; statut → verdict
(402 et 5xx réessayés).

### N11. Gabarits, langue, journal et tests — tranchés sur l'existant

**Décision (règles déjà en vigueur, sans choix neuf) :**

- **Gabarits** : le moteur des vues, Eta, est le seul (`src/nodefony/src/config/types.ts`) — un
  message se rend avec lui, échappement par défaut (S-notif-18). Aucun second moteur.
- **Langue** : elle se choisit par **destinataire**, jamais par la requête qui déclenche l'envoi
  (S-notif-29). Dans l'ordre : celle que l'application passe explicitement avec l'adresse, puis
  celle du profil du destinataire (`src/packages/@nodefony/user/nodefony/contracts/IUserProfile.ts#IUserProfile.locale`,
  claim OIDC `locale`), puis la clé `locale` de l'application (défaut `en`). Un gabarit se décline
  par langue ; la langue rendue est choisie par la règle UNIQUE du cœur,
  `src/nodefony/src/runtime/locale.ts#lookupLocale` (RFC 4647 §3.4 : `de-CH` → `de` → défaut),
  que la négociation `Accept-Language` d'une application (#379) réutilisera.
- **Mise en forme** : une mise en page par défaut tient les normes de la table ci-dessus, chacune
  éprouvée (`src/packages/@nodefony/notification/tests/templateLayout.test.ts`) ; le détail vit
  dans la doc du module, section « Composer depuis un gabarit traduit ».
- **Liens** : l'adresse de base des liens vient de la configuration, jamais de l'en-tête `Host`
  de la requête (S-notif-18).
- **Journal** : envoyé, échoué, rebond et plainte sont des faits communs à tous les fournisseurs ;
  chaque fournisseur traduit les siens. Les compteurs suivent le vocabulaire commun (ADR-0021 §S9) ;
  aucun secret ni corps de message n'entre dans un journal, l'adresse s'y masque (S-notif-20,
  S-notif-24). Motif : l'événement d'échec de Laravel existait sans être émis (#55479) — chaque
  fait se prouve par un test qui le voit émis.
- **Tests** : un faux canal par canal, en mémoire, pour les tests unitaires (S-notif-21) ; le
  courriel s'éprouve contre Mailpit, déjà dans le décor local, et à ajouter à l'intégration
  continue (conteneur de service, machines Linux).

### N12. Le courriel part par `nodemailer`, chargé seulement par qui envoie

**Décision (validée par l'auteur le 2026-11-29) :** le canal courriel s'appuie sur `nodemailer`
plutôt que sur un client SMTP écrit ici (S-notif-27). Pesé : 10.6.1, aucune dépendance, licence
MIT-0 (compatible Apache 2.0), 1,8 Mo décompressé, Node ≥ 20 (`npm view nodemailer`) — et déjà
le choix de la version 7 (`@nodefony/mail-bundle@7.0.2` dépendait de `nodemailer ^6.9.16`).
Il se charge au premier envoi : une application qui n'envoie pas de courriel ne le charge pas
(S-notif-8). Le reste du module ne dépend pas de lui : le contrat du fournisseur reste le nôtre,
et un fournisseur par API de courriel s'en passe.

Mise en œuvre (#988), lue au source de `nodemailer` 10.6.1 et non supposée :

- **Une variable** : `NF_NOTIFICATION_MAIL_URL` (`smtp://` ou `smtps://`, secrète), plus
  `NF_NOTIFICATION_MAIL_FROM`. Sans URL, le canal n'est pas inscrit, et le démarrage le dit :
  aucun envoi réel sans configuration explicite (S-notif-21, S-notif-25).
- **Refus au dépôt** : un canal peut déclarer `validate(message)`, appelé avant tout rangement.
  Une fin de ligne dans un en-tête y est REFUSÉE (S-notif-16) : `nodemailer` la remplacerait par
  une espace (`MimeNode.encodeHeaderValue`), et l'appelant ne l'apprendrait jamais.
- **Réessai** : `err.permanent` de `nodemailer` (classe de réponse RFC 5321) tranche quand le
  serveur a répondu ; sans réponse, seuls les codes réseau se réessaient.
- **Garde sur l'URL** : sa requête passe devant les options (`shared.parseConnectionUrl`) ; les clés
  qui journaliseraient le contenu (S-notif-20), changeraient de transport ou rouvriraient la
  lecture de fichiers et d'URL sont retirées, avec un avertissement.
- **Signature DKIM** (#989 L5) : `mail.dkim { domain, selector, privateKey }` (clé privée
  secrète) signe tous les messages du canal. La clé est contrôlée au démarrage
  (`src/packages/@nodefony/notification/nodefony/src/channels/MailChannel.ts#readDkimSigning`), car `nodemailer` avale un échec de
  signature et envoie NON signé sans erreur : RSA seul (`nodemailer` ne signe pas en Ed25519),
  au moins 1024 bits (RFC 8301), avertissement sous 2048 ; configuration incomplète ou clé refusée
  → erreur au journal, canal inscrit non signé, démarrage jamais refusé. La liste `h=` et
  l'empreinte sont fixées ici (`src/packages/@nodefony/notification/nodefony/src/channels/MailChannel.ts#DKIM_SIGNED_HEADERS`), pas héritées
  du défaut de `nodemailer` : `List-Unsubscribe` et `List-Unsubscribe-Post` sont toujours
  couverts (RFC 8058 §4). Constaté chez un vrai destinataire : `dkim=pass` chez Gmail.
- **Pas d'identifiants en clair** : sans `requireTLS`, `nodemailer` émet AUTH en clair quand un
  tiers retire STARTTLS (RFC 3207 §6) — constaté sur le fil par le banc d'attaque. Des
  identifiants sur `smtp://` imposent donc `requireTLS` ; y renoncer s'écrit dans l'URL, et
  s'avertit.

### N13. Pièces jointes : octets bornés ou référence relue à l'envoi

Chaque point a été tranché par l'auteur, le 2026-12-05, sur le code de `MailChannel`, de
`Notifier`, de la boîte d'envoi et de `nodemailer` 10.6.1 (#1092 ; scénarios S-notif-31 à 34).

Antériorités lues : AdonisJS range le chemin (`attach`) et déconseille les octets en file
(« `attachData` should not be used when queueing emails »), Rails reconstruit le message à
l'exécution du job, Laravel référence un disque de stockage (`Attachment::fromStorageDisk`) ;
aucun ne prévient que le fichier doit encore exister, sur le pod qui envoie. Les messageries
plafonnent un message à 20-25 Mo encodés (Gmail, Outlook) et remplacent au-delà la pièce par un
lien : un gros média part en lien signé, jamais en pièce jointe.

- **D1 — Deux formes.** **Décision (validée par l'auteur le 2026-12-05) :** `content` (octets)
  pour la petite pièce produite à la volée ; `{ source, key }` pour le reste, relu AU MOMENT de
  l'envoi par un lecteur `IAttachmentSource` que l'application inscrit par son nom
  (`registerAttachmentSource`, comme `registerChannel`), nom vérifié à la compilation par un
  registre de types. Le module livre un lecteur : un disque sous une racine déclarée (NFS
  compris), clé sortant de la racine refusée. S3, MinIO ou un autre stockage : l'application
  écrit le lecteur avec son SDK — aucune dépendance ajoutée. Lecteur qui rend `null` (pièce
  absente) → `failed`, qui lève (stockage en panne) → `retry`. `nodemailer` garde
  `disableFileAccess` et `disableUrlAccess` : il ne lit jamais un chemin.
- **D2 — Bornes, réglables.** **Décision (validée par l'auteur le 2026-12-05) :** 256 Kio
  d'octets en ligne par message (la file garde jusqu'à `maxQueue` messages en RAM, réessais
  compris : 256 Mo au pire par pod) ; 13 Mio au total, références comprises (18,65 Mo encodés,
  sous les 20 Mo d'Outlook ; 14 Mio en feraient 20,09) ; 20 pièces. Octets en ligne et nombre
  refusés au dépôt ; le total d'une référence se vérifie AVANT de la lire : le lecteur reçoit
  `maxBytes` (`stat`, `ContentLength`) et lit au plus `maxBytes + 1` octets ; le module recompte.
- **D3 — Une forme rangée, la même en mémoire et en base.** **Décision (validée par l'auteur le
  2026-12-05) :** le contrat de canal gagne un membre OPTIONNEL `prepare(message)`, qui rend la
  forme rangée ; le canal courriel y encode les octets UNE fois en base64 par `Buffer`. Mesuré
  sur 256 Kio : base64 ×1,33 (0,5 ms) contre hex ×2, latin1 ×2,05 et refusé par `jsonb`
  (`\u0000`), tableau de nombres ×3,57 ; `toBase64` natif absent de Node 24. Une colonne binaire
  changerait le schéma du cœur pour au plus 85 Kio gagnés par message. Format rangé : 1 si les
  pièces sortent avec la 10.1.0 (`@nodefony/notification@10.0.0` n'est qu'un nom réservé) ; au-delà,
  une ligne AVEC pièces passe au format 2, qu'une version antérieure laisse en base au lieu de
  l'envoyer amputée.
- **D4 — Noms et types.** **Décision (validée par l'auteur le 2026-12-05) :** `filename`
  obligatoire, refusé s'il porte un caractère de contrôle, `/` ou `\`, ou s'il dépasse 255
  octets — refuser plutôt que laisser `nodemailer` réécrire en silence (S-notif-16) ; son
  encodage reste à `nodemailer` (RFC 2231 et mot MIME pour les clients non conformes).
  `contentType` facultatif (déduit de l'extension), syntaxe vérifiée, SANS liste blanche : un
  relais accepte puis le destinataire rejette par un rebond — aucune liste ne protège la
  délivrabilité, la doc nomme les types que les messageries refusent. `cid` facultatif (image
  intégrée).
- **D5 — À l'appel seulement.** **Décision (validée par l'auteur le 2026-12-05) :** les pièces
  vivent dans le message de `send` ou `sendTemplate`, jamais dans le gabarit : la fusion
  `{ ...message, ...composed }` donnerait le dernier mot au gabarit, et lui seul ne sait pas quel
  fichier est la facture 1042.

## Alternatives écartées

- **Le courriel seul** (Rails, Django, AdonisJS, NestJS) : une alerte sur trois canaux
  (S-notif-2) s'écrirait à la main dans chaque application (N1).
- **La seule forme « notification »** : une classe pour un courriel unique (N2).
- **Une file en mémoire seule** (AdonisJS par défaut) : la perte silencieuse au redémarrage, premier
  reproche relevé (N3).
- **Laisser la désinscription à l'application** : une route que chacun écrirait à côté de la
  norme (N7) ; **la tenir en mémoire** : effacée au redémarrage (N8).
- **Livrer les fournisseurs propriétaires dans le dépôt** (Symfony) : des dizaines d'API à suivre
  pour un mainteneur seul (N9).
- **Écrire le client SMTP** : un travail de sécurité à suivre dans le temps, que `nodemailer`
  porte déjà (N12).

## Conséquences

- **Avant tout code : #985** — publier une 10.0.0 vide de `@nodefony/notification` et déclarer
  son publieur de confiance (N5).
- **Les sous-tickets de #83 se réécrivent sur cet ADR** ; leur périmètre d'origine (#84 à #88,
  courriel seul) est caduc. Lots attendus : la file d'envoi commune extraite des webhooks (N6) ;
  le module, l'envoi direct et la notification routée (N2) avec le rangement en base (N3, N4) ; le
  canal courriel (N12) ; la nature du message et la désinscription (N7, N8) ; Web Push,
  message dans l'application et messagerie d'équipe (N9) ; le contrat SMS et poussée mobile et
  leurs faux canaux (N9) ; le premier fournisseur SMS (N10) ; Mailpit dans l'intégration continue
  (N11) ; la documentation.
- **Ce qui reste à trancher au ticket du code** : le débit par fournisseur et
  par destinataire (S-notif-7, S-notif-17), la tâche planifiée à plusieurs exemplaires (S-notif-12).

## Références

- Catalogue : [`scenarios/notification.md`](scenarios/notification.md)
- [ADR-0021](0021-temps-reel-evenement-et-livraisons.md) · [ADR-0023](0023-webhooks-evenements-et-abonnements.md)
- Tickets : #83 (parent), #89 (veille), #84 à #88 (à réécrire)

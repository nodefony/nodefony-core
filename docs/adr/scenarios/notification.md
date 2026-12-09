---
title: Messages sortants — catalogue de scénarios
lang: fr
publish: false
tags: [notification, mail, sms, push, design, scenarios]
---

# Messages sortants — catalogue de scénarios

Les cas contre lesquels se juge **toute** décision du chantier des messages sortants (#83, veille
#89). Méthode : skill `nodefony-decision-making`, `references/methode-scenarios.md`.

**Règle d'usage.** Une décision passe TOUS les scénarios : tient / casse / sans objet, avec la
raison. Un cas que la décision révèle et qui manque ici s'AJOUTE ici, puis la matrice se repasse.
Le champ « A fait changer » garde la trace des cas qui ont coûté : il ne se vide jamais.

**Faits du terrain qui cadrent le catalogue.**

- Le contrat d'identité ne porte **aucune adresse** : ni courriel, ni téléphone, ni langue
  (`src/packages/@nodefony/user/nodefony/contracts/IUser.ts#IUser`). L'application possède son
  entité `User` ; l'adresse du destinataire vient d'elle.
- Une livraison sortante avec réessais existe déjà : le dispatcher des webhooks — délai
  exponentiel, file bornée en mémoire, perte comptée (`droppedCount`), garde contre les adresses
  internes (`src/packages/@nodefony/security/nodefony/src/webhook/WebhookDispatcher.ts#WebhookDispatcher`).
  Sa garantie est « plusieurs tentatives, sans garantie » (ADR-0021 §S5, ADR-0023 §W4).
- Le message dans l'application a déjà son transport : le hub temps réel
  (`RealtimeService.publish`) et la présence répartie (ADR-0025).
- Les vues des contrôleurs ont un moteur unique, Eta (`src/nodefony/src/config/types.ts`) ; le
  framework n'a pas de service de traduction.
- Le décor de test porte une boîte aux lettres de développement, Mailpit
  (`docker/docker-compose.yml`, profils `keycloak` et `mail`).

## Usages hétérogènes

### S-notif-1 — Réinitialisation de mot de passe

- **Situation** : un utilisateur clique « mot de passe oublié » ; un courriel porte un lien valable
  15 minutes. Message **transactionnel** : aucune désinscription ne doit le bloquer.
- **Tient si** : la requête répond sans attendre le serveur d'envoi ; le message part en quelques
  secondes ; une préférence « pas d'annonces » ne le bloque pas (S-notif-28).
- **A fait changer** : —

### S-notif-2 — Alerte d'un capteur à l'équipe d'astreinte

- **Situation** : une sonde industrielle dépasse son seuil la nuit. L'équipe d'astreinte reçoit un
  SMS, un message dans sa messagerie d'équipe, et l'alerte s'affiche dans le tableau de bord ouvert.
  Usage sans agent ni média.
- **Tient si** : un même fait part sur trois canaux sans trois appels écrits à la main ; la perte
  d'un message se voit (S-notif-13).
- **A fait changer** : —

### S-notif-3 — Annonce à 50 000 abonnés

- **Situation** : une lettre d'information mensuelle. Message **marketing** : consentement exigé,
  désinscription en un clic (RFC 8058) exigée par les grands fournisseurs de boîte aux lettres.
- **Tient si** : l'en-tête de désinscription se pose sans code applicatif ; un désinscrit n'est
  plus servi ; le débit respecte la limite du fournisseur (S-notif-7).
- **A fait changer** : —

### S-notif-4 — Nouveau message de discussion, destinataire absent

- **Situation** : dans une discussion (#747), un message arrive pour un membre. Connecté : il le
  voit dans l'application. Absent depuis 10 minutes : un courriel de rattrapage, un seul pour
  plusieurs messages.
- **Tient si** : le choix du canal s'appuie sur la présence (ADR-0025) sans que la brique d'envoi
  connaisse le temps réel ; le regroupement reste possible.
- **A fait changer** : —

### S-notif-5 — Un agent demande une validation humaine

- **Situation** : un outil MCP d'agent doit faire valider une action par un humain et lui envoie
  un message avec un lien.
- **Tient si** : l'envoi passe par la même brique, avec les mêmes bornes ; un agent ne peut pas
  écrire à n'importe quelle adresse avec le domaine signé de l'application (S-notif-17).
- **A fait changer** : —

### S-notif-6 — Notification poussée d'une application web installable

- **Situation** : une application web installée sur téléphone reçoit « votre commande est
  expédiée » alors qu'elle est fermée (Web Push, RFC 8030 / 8291 / 8292).
- **Tient si** : l'abonnement du navigateur se stocke côté application ; la brique chiffre et
  envoie sans fournisseur propriétaire.
- **A fait changer** : la garde sortante de `chat` est devenue commune aux canaux qui joignent
  une adresse fournie par un tiers (`outboundSecurity.ts`) ; l'adresse d'abonnement se borne
  (elle vient du navigateur) ; la sonde `notifications` de `nodefony-browser` lit les service
  workers, sur un profil persistant — Chrome refuse l'abonnement en navigation privée.

## Charge

### S-notif-7 — Un envoi en nombre

- **Situation** : les 50 000 destinataires de S-notif-3, un fournisseur limité à 14 messages par
  seconde.
- **Tient si** : la requête qui déclenche l'envoi répond tout de suite ; la mémoire ne retient pas
  50 000 messages rendus ; le débit se règle sans code applicatif.
- **A fait changer** : —

### S-notif-8 — 1 000 inscriptions par seconde

- **Situation** : chaque inscription déclenche un courriel de confirmation.
- **Tient si** : le coût dans le pipeline de requête se borne à poser le message (aucune
  connexion, aucun rendu attendu) ; une application qui n'envoie rien ne paie rien (lazy).
- **A fait changer** : —

## Panne et réseau

### S-notif-9 — Le fournisseur d'envoi est injoignable 10 minutes

- **Situation** : serveur d'envoi ou API en panne pendant un pic.
- **Tient si** : les requêtes ne ralentissent pas ; les messages sont réessayés ; ce qui est perdu
  au bout du compte est compté et journalisé.
- **A fait changer** : —

### S-notif-10 — Le réessai envoie deux fois

- **Situation** : le fournisseur a accepté le message, mais la réponse s'est perdue ; le réessai
  le renvoie.
- **Tient si** : chaque message porte un identifiant stable d'un essai à l'autre (comme
  `webhook-id`, ADR-0023 §W4), transmis au fournisseur quand il sait dédupliquer ; la garantie
  écrite dit le reste.
- **A fait changer** : —

### S-notif-11 — Rebond définitif et plainte

- **Situation** : l'adresse n'existe plus (rebond définitif), ou le destinataire signale le
  message comme indésirable. Le fournisseur le rapporte par webhook ou par rapport de
  non-livraison (RFC 3464).
- **Tient si** : l'application reçoit le fait sous une forme commune à tous les fournisseurs, et
  peut cesser d'écrire à cette adresse.
- **A fait changer** : —

## Plusieurs instances

### S-notif-12 — Trois pods et un envoi planifié

- **Situation** : un récapitulatif quotidien déclenché par une tâche planifiée, l'application
  déployée en trois exemplaires.
- **Tient si** : un message produit par un exemplaire part une fois (ADR-0023 §W7) ; la tâche
  planifiée ne part pas trois fois — ou la brique dit que ce n'est pas son rôle.
- **A fait changer** : —

### S-notif-13 — Un pod tué avec 200 messages en attente

- **Situation** : arrêt brutal ou rééchelonnement pendant un envoi.
- **Tient si** : l'arrêt gracieux vidange dans son délai (ADR-0027) ; au-delà, la perte est écrite
  et comptée — ou une file durable la rend impossible, au choix de l'application.
- **A fait changer** : —

## Versions qui cohabitent

### S-notif-14 — Un message en file relu par la version suivante

- **Situation** : déploiement progressif ; un message posé dans une file durable par la 10.1 est
  envoyé par un exemplaire en 10.2.
- **Tient si** : la forme stockée est figée ou versionnée, et la version suivante la lit.
- **A fait changer** : —

### S-notif-15 — Un adaptateur écrit en 10.1 sous une 10.2

- **Situation** : une application a écrit l'adaptateur de son fournisseur ; la 10.2 ajoute une
  capacité (pièces jointes en flux, envoi groupé).
- **Tient si** : le contrat s'enrichit par membres optionnels ; l'adaptateur ancien compile et
  marche.
- **A fait changer** : —

## Attaquant

### S-notif-16 — Injection d'en-tête

- **Situation** : un sujet ou un nom saisi par l'utilisateur contient un retour à la ligne suivi
  de `Bcc:` (RFC 5322).
- **Tient si** : la brique refuse ou encode toute fin de ligne dans un en-tête, quelle que soit
  la voie de l'appel.
- **A fait changer** : —

### S-notif-17 — Le formulaire « mot de passe oublié » comme arme

- **Situation** : un attaquant soumet en boucle l'adresse d'une victime (bombardement), ou
  compare les réponses pour savoir quelles adresses ont un compte.
- **Tient si** : un débit par destinataire se règle ; la réponse ne dépend pas de l'existence du
  compte.
- **A fait changer** : —

### S-notif-18 — Lien empoisonné et contenu interpolé

- **Situation** : le lien de réinitialisation est bâti depuis l'en-tête `Host` de la requête, que
  l'attaquant contrôle ; ou un gabarit HTML insère un nom saisi sans l'échapper.
- **Tient si** : l'adresse de base des liens vient de la configuration, jamais de la requête ;
  le gabarit échappe par défaut.
- **A fait changer** : —

### S-notif-19 — Une adresse de messagerie d'équipe fournie par un utilisateur

- **Situation** : un utilisateur colle l'adresse du webhook entrant de sa messagerie d'équipe ;
  elle vise `169.254.169.254`.
- **Tient si** : la garde contre les adresses internes du dispatcher s'applique, appelée et non
  recopiée.
- **A fait changer** : —

### S-notif-20 — Secrets et données personnelles dans les journaux

- **Situation** : clé d'API du fournisseur, mot de passe SMTP, corps d'un message contenant un
  lien de connexion.
- **Tient si** : aucun secret ni corps de message n'entre dans un journal ; l'adresse du
  destinataire s'y masque.
- **A fait changer** : —

## Plateformes

### S-notif-21 — Développer sous Windows sans Docker

- **Situation** : un développeur sans Mailpit veut voir le courriel de confirmation.
- **Tient si** : un transport de développement (mémoire, fichier `.eml`, console) existe ; ses
  chemins se composent avec `path.join` ; le développement n'envoie jamais à de vraies adresses
  par défaut.
- **A fait changer** : —

## Extension tierce

### S-notif-22 — Le fournisseur SMS d'un pays, ou un canal neuf

- **Situation** : un tiers écrit l'adaptateur d'un fournisseur SMS national, ou un canal que le
  framework ne livre pas (messagerie instantanée).
- **Tient si** : il l'écrit dans son module, sans toucher au cœur ni au module d'envoi ; il
  hérite des réessais, des compteurs et des gardes.
- **A fait changer** : —

## Agent IA consommateur

### S-notif-23 — « Envoie un courriel de bienvenue à l'inscription »

- **Situation** : un agent copie l'exemple le plus proche de la documentation.
- **Tient si** : l'exemple le plus court pose le message sans bloquer la requête ; le nom de la
  brique se devine et se trouve au `grep` (`.d.ts` publié).
- **A fait changer** : —

## Exploitation

### S-notif-24 — « Je n'ai pas reçu mon courriel »

- **Situation** : le support part de l'identifiant de requête d'un utilisateur.
- **Tient si** : on retrouve la tentative, la réponse du fournisseur et l'identifiant du message
  chez lui, sans le contenu ; les compteurs suivent le vocabulaire commun (ADR-0021 §S9).
- **A fait changer** : —

### S-notif-25 — Configurer le fournisseur en production

- **Situation** : production sans fichier d'environnement (ADR-0014) ; une seule variable décrit
  le fournisseur.
- **Tient si** : la variable se préfixe `NF_` ; une faute de nom de clé arrête le démarrage
  (`z.strictObject`) ; une configuration absente n'empêche pas le boot mais se dit.
- **A fait changer** : —

## Mainteneur solo

### S-notif-26 — Combien d'adaptateurs le dépôt peut-il suivre ?

- **Situation** : chaque fournisseur propriétaire change son API ; le mainteneur est seul.
- **Tient si** : le dépôt ne livre que ce qui suit une norme ouverte (SMTP, Web Push) ; le reste
  vit chez qui en a besoin (S-notif-22).
- **A fait changer** : —

### S-notif-27 — Écrire le client SMTP ou en dépendre

- **Situation** : un client SMTP sûr (STARTTLS, authentification, encodage MIME, DKIM) est un
  travail de sécurité.
- **Tient si** : le coût d'une dépendance (taille, mémoire, sécurité suivie) est pesé contre celui
  de l'écrire, et le choix est écrit.
- **A fait changer** : —

## Consentement et langue

### S-notif-28 — Désinscrit des annonces, mais pas de la sécurité

- **Situation** : un utilisateur refuse les annonces ; il doit toujours recevoir sa réinitialisation
  de mot de passe et ses alertes de connexion.
- **Tient si** : la nature du message (transactionnel ou marketing) se déclare à l'envoi et
  décide de la consultation des préférences.
- **A fait changer** : —

### S-notif-29 — La langue du destinataire, pas celle de qui déclenche

- **Situation** : un administrateur anglophone déclenche une alerte reçue par un germanophone.
- **Tient si** : la langue du rendu se choisit par destinataire ; le gabarit se décline sans
  copier la mise en page par langue.
- **A fait changer** : —

## Nom public

### S-notif-30 — Le nom de la brique

- **Situation** : on ajoute le SMS ou la poussée un an après.
- **Tient si** : le nom ne ment pas le jour où un canal s'ajoute ; il se devine sans
  documentation ; il est en anglais (identifiant).
- **A fait changer** : —

## Pièces jointes

### S-notif-31 — La facture relue après un redémarrage

- **Situation** : une facture PDF est déposée, le SMTP tombe, le serveur redémarre ; le message
  est relu en base et part au réessai.
- **Tient si** : la pièce relue est octet pour octet celle déposée, sur les cinq moteurs — et le
  premier essai, servi par la file en mémoire, emprunte le même chemin que le réessai.
- **A fait changer** : N13-D3 (forme rangée unique en base64, `prepare()` au dépôt) — sans lui,
  `JSON.stringify` d'un `Uint8Array` rend `{"0":37,…}`, et seul le réessai casse.

### S-notif-32 — Le fichier déposé par un pod, envoyé par un autre

- **Situation** : plusieurs pods partagent la boîte d'envoi ; le pod A dépose un message dont la
  pièce est un fichier, le pod A s'arrête, le pod B reprend l'envoi.
- **Tient si** : la pièce se lit depuis un stockage que tous les pods voient (disque partagé,
  S3, MinIO), au moment de l'envoi ; une pièce disparue échoue en la nommant, sans réessai sans
  fin.
- **A fait changer** : N13-D1 (référence relue par un lecteur nommé).

### S-notif-33 — La même brochure à dix mille clients

- **Situation** : une brochure de 2 Mo part à 10 000 destinataires, un envoi chacun ; puis 1000
  factures attendent leur réessai pendant une panne SMTP.
- **Tient si** : ni la base ni la mémoire ne recopient les octets par message au-delà d'une borne
  basse ; le pire cas en RAM se calcule depuis la configuration.
- **A fait changer** : N13-D1 et N13-D2 (référence pour le partagé ; 256 Kio en ligne).

### S-notif-34 — Un fichier de 2 Go derrière une clé

- **Situation** : une clé de référence désigne par erreur une vidéo de 2 Go.
- **Tient si** : la taille est refusée AVANT d'être lue en mémoire, et le message échoue en
  nommant la pièce.
- **A fait changer** : N13-D2 (`maxBytes` passé au lecteur).

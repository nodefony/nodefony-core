---
title: "Notification — joindre un utilisateur"
navTitle: Notification
lang: fr
module: "@nodefony/notification"
topic: overview
section: "Messages sortants"
audience: [developer]
tags: [module, notification, outbox, mail, inapp, webpush, chat]
version: "doc"
status: draft
updated: 2026-12-10
source: "src/packages/@nodefony/notification/docs/index.md"
---

# Notification — joindre un utilisateur

> Joindre un utilisateur — envoi direct par canal ou notification routée, rangée en base avant
> l'envoi.

📍 [Documentation](../../../../../docs/index.md) › **Notification**

Les décisions que le module applique vivent dans l'[ADR-0031](../../../../../docs/adr/0031-messages-sortants.md) (N2 à N4, N7 et N8 pour la
désinscription, N9 pour les canaux livrés, N13 pour les pièces jointes).

Canaux livrés : `mail` (SMTP), `inApp` (dans l'application ouverte, par le temps réel), `chat`
(webhook entrant d'une messagerie d'équipe) et `webPush` (notification du navigateur, application
fermée).

## Ce que fait le module

Il porte, pour tous les canaux, ce qu'aucun canal ne devrait recoder : la file d'envoi, les
réessais à délai croissant, l'identifiant stable d'un message, le rangement en base avant
l'envoi, la reprise après un redémarrage et les compteurs. Un canal (courriel, SMS, poussée…) ne
fait qu'une chose : remettre UN message par son protocole et rendre un verdict.

Deux façons d'envoyer :

- **envoi direct** — un canal, un message : `send("mail", message)` ;
- **notification routée** — un message par canal, décrite une fois :
  `notify({ mail: …, sms: … })`. Chaque canal reçoit le sien par l'envoi direct : même file,
  mêmes réessais, mêmes compteurs.

## 🚀 Démarrage rapide

Le canal courriel est livré par le module : une variable suffit à l'inscrire.

```bash
NF_NOTIFICATION_MAIL_URL=smtp://user:pass@smtp.example.org:587
NF_NOTIFICATION_MAIL_FROM="Mon application <noreply@example.org>"
```

Le module se déclare dans `nodefony.config.ts`, avec le ré-export de ses types — c'est lui
qui type `use()` et `this.notifications` dans toute l'application, sans import dans les
contrôleurs :

```ts
import { defineConfig, use } from "nodefony";

export type { INotificationConfigInput } from "@nodefony/notification";

export default defineConfig(() => ({
  modules: [use("@nodefony/notification", {})],
}));
```

Déclarer un module change l'application : la reconstruire (`npm run build`, ou `npm run dev` qui
rebâtit seul) avant d'appeler ses commandes — la ligne de commande lit l'application BÂTIE, et
sans cela `notification:send` répond « unknown command ».

Dans un contrôleur, le service est `this.notifications` :

```ts
import { Controller, controller, Post } from "@nodefony/framework";

@controller("/welcome")
export class WelcomeController extends Controller {
  @Post("")
  async send() {
    const messageId = await this.notifications.send("mail", {
      to: "a@example.org",
      subject: "Bienvenue",
      text: "Votre compte est ouvert.",
    });
    return this.renderJson({ messageId });
  }
}
```

Puis une **notification routée** : un message par canal, décrit une fois — chaque canal reçoit le
sien, par la même file :

```ts
import { Controller, controller, Post } from "@nodefony/framework";

@controller("/orders")
export class DemoController extends Controller {
  @Post("")
  async send() {
    const ids = await this.notifications.notify({
      mail: {
        to: "ada@example.org",
        subject: "Commande expédiée",
        text: "Votre colis part.",
      },
      chat: { text: "Commande 42 expédiée" },
    });
    return this.renderJson(ids);
  }
}
```

SMS et poussée mobile : le module déclare le canal, un fournisseur le remet — [SMS et poussée mobile](providers.md). Un canal qu'il ne connaît pas : [Écrire un canal](custom-channel.md).

## 🧭 Par où commencer

- **J'envoie mon premier courriel** → [Courriel](mail.md) › [Gabarits](templates.md) ›
  [Composants](email-components.md). Dans cet ordre : un message qui part, puis un message qui
  s'affiche bien, puis un message à vos couleurs.
- **Je préviens un utilisateur hors du courriel** → [Dans l'application](in-app.md) ›
  [Notification poussée](web-push.md) › [Messagerie d'équipe](chat.md). Du plus immédiat (onglet
  ouvert) au plus large (application fermée, puis l'équipe).
- **J'envoie une lettre d'information** → [Gabarits](templates.md) › [Désinscription](unsubscribe.md) ›
  [DKIM](dkim.md). La désinscription est une obligation, la signature ce qui la fait reconnaître.
- **Je passe en production** → [Garanties de livraison](delivery.md) › [Erreurs](errors.md). Ce que
  le module promet sur plusieurs instances, et ce que chaque refus veut dire.

## 🗂️ Le catalogue

| Page                                      | À quoi ça sert                                                                                     | Quand tu en as besoin                          |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| [`mail`](mail.md)                         | envoyer un courriel, l'essayer dans Mailpit puis chez un vrai fournisseur, joindre des pièces      | le premier envoi                               |
| [`templates`](templates.md)               | écrire un courriel par langue, le voir, le contrôler contre 48 messageries, l'envoyer en une ligne | tout courriel qui n'est pas une ligne de texte |
| [`email-components`](email-components.md) | bouton, montants, alerte, étapes, colonnes qui tiennent dans Gmail et Outlook                      | la mise en page d'un gabarit                   |
| [`dkim`](dkim.md)                         | faire signer l'application quand le relais ne couvre pas les en-têtes de désinscription            | avant une lettre d'information                 |
| [`unsubscribe`](unsubscribe.md)           | envoyer de la publicité dans les règles de Gmail, Yahoo et RFC 8058                                | toute lettre d'information                     |
| [`in-app`](in-app.md)                     | afficher une notification dans tous les onglets connectés d'un compte                              | une cloche, un toast                           |
| [`web-push`](web-push.md)                 | Web Push et VAPID, sans fournisseur payant                                                         | joindre un utilisateur absent                  |
| [`chat`](chat.md)                         | alerter un salon Slack, Mattermost, Teams ou Discord                                               | l'astreinte, la supervision                    |
| [`delivery`](delivery.md)                 | file, rangement en base, reprise, plusieurs instances, transaction                                 | avant la production                            |
| [`providers`](providers.md)               | brancher un fournisseur SMS ou de poussée mobile ; le tester sans réseau                           | un SMS, une notification d'application mobile  |
| [`custom-channel`](custom-channel.md)     | écrire un canal entièrement neuf (messagerie instantanée…)                                         | un canal que le module ne connaît pas          |
| [`errors`](errors.md)                     | la cause de chaque `NOTIFICATION_*`                                                                | un refus à comprendre                          |

### [`mail`](mail.md) — le courriel par SMTP

Un courriel part par SMTP sans que l'application recode la file ni les réessais. La page montre
Mailpit en développement, l'essai chez un vrai fournisseur (`notification:send`), et les pièces
jointes par clé qui ne gonflent pas la mémoire. À lire en premier ; entrée : son « Démarrage rapide ».

### [`templates`](templates.md) — gabarits traduits, aperçu, contrôle hors ligne

Un courriel lisible partout s'écrit une fois par langue, en Eta, et se VOIT avant de partir :
aperçu dans le navigateur, contrôle hors ligne contre 48 messageries (`notification:check`), envoi
en une ligne par `sendTemplate`. À lire dès que le message dépasse une ligne de texte.

### [`email-components`](email-components.md) — la feuille de composants `nf-*`

Bouton, montants, alerte, étapes, colonnes : des classes `nf-*` qui tiennent dans Gmail, Outlook
et Orange, en clair comme en sombre. La page donne l'extrait HTML de chaque famille et ce que
chaque messagerie en fait. À lire en mettant un gabarit à ses couleurs.

### [`dkim`](dkim.md) — signer en DKIM

Gmail n'affiche son bouton « Se désabonner » que si la signature couvre les en-têtes de
désinscription — ce que beaucoup de relais ne font pas. La page dit quand l'application doit signer
elle-même, comment publier la clé et le vérifier. À lire avant la première lettre d'information.

### [`unsubscribe`](unsubscribe.md) — service ou publicité, désinscription en un clic

Un message de service part toujours ; un message publicitaire exige la désinscription en un clic
(RFC 8058) et n'est jamais envoyé à qui l'a refusée. La page pose la clé, l'adresse publique et
le registre des refus. À lire avant toute lettre d'information.

### [`in-app`](in-app.md) — dans l'application ouverte

Une cloche ou un toast dans tous les onglets ouverts du destinataire, sur tous les serveurs, par
le canal personnel du temps réel. La page montre l'envoi, le code du navigateur et comment choisir
entre `inApp` et `mail` selon la présence. À lire pour prévenir un utilisateur connecté.

### [`web-push`](web-push.md) — notification du navigateur, application fermée

Joindre un utilisateur dont l'application est FERMÉE, par la norme ouverte Web Push, sans
fournisseur payant. La page couvre la clé VAPID, l'abonnement du navigateur, le service worker,
et pourquoi `sent` ne prouve pas l'affichage. À lire pour un rappel, une alerte, une livraison.

### [`chat`](chat.md) — messagerie d'équipe

Une alerte dans un salon Slack, Mattermost, Teams ou Discord, par son webhook entrant, sans
qu'une adresse interne ni le jeton du webhook puisse fuir. La page donne la forme attendue par
chaque messagerie. À lire pour l'astreinte ou la supervision.

### [`delivery`](delivery.md) — garanties de livraison

Ce que le module promet entre `send()` et la remise : rangement en base AVANT l'envoi, reprise
après un redémarrage, plusieurs instances sous bail, envoi lié à une transaction — et ce qu'il ne
promet pas (au moins une fois). À lire avant la production.

### [`providers`](providers.md) — SMS et poussée mobile

Le SMS et la poussée vers une application mobile n'ont pas de norme ouverte : le module livre le
canal et ses gardes (numéro E.164, destinataire fixe, jeton, données bornées), un fournisseur
n'écrit que l'appel à son opérateur. La page montre un fournisseur complet et le faux fournisseur
qui sert aux tests. À lire avant d'envoyer un SMS.

### [`custom-channel`](custom-channel.md) — écrire un canal

Un canal que le module ne connaît pas (messagerie instantanée, réseau interne) : il ne remet qu'un
message, le module garde la file, les réessais et le rangement. La page montre le registre typé et
le canal complet. À lire quand ni les canaux livrés ni un fournisseur ne suffisent.

### [`errors`](errors.md) — codes d'erreur

Chaque refus porte un code `NOTIFICATION_*` stable : la page dit sa cause, et sépare le refus au
dépôt (corriger l'appel) du verdict de remise (le module réessaie seul). À lire devant un refus
à comprendre.

## ⚙️ Configuration

```ts
use("@nodefony/notification", {
  publicUrl: "https://app.example.org", // base des liens des gabarits (NF_NOTIFICATION_PUBLIC_URL)
  store: "auto", // auto · memory · drizzle · mongoose   (NF_NOTIFICATION_STORE)
  maxQueue: 1000, // messages en attente en mémoire, réessais compris
  maxConcurrent: 4, // envois simultanés, tous canaux confondus
  maxRetries: 5, // réessais après le premier essai
  leaseMs: 300_000, // bail d'une instance sur ses messages rangés
  sweepIntervalMs: 60_000, // période du balayage
  check: {
    degradations: {}, // contrôle hors ligne : fonction ignorée acceptée → pourquoi
  },
  unsubscribe: {
    secret: env.NF_NOTIFICATION_UNSUBSCRIBE_SECRET, // ≥ 32 caractères ; absente = pas de publicité
    path: "/notification/unsubscribe", // route du clic, sous publicUrl
    mailto: null, // adresse mailto: proposée en second, ou null
  },
  chat: {
    url: env.NF_NOTIFICATION_CHAT_URL, // webhook entrant par défaut, secret ; absent = chaque message donne le sien
    timeoutMs: 10_000, // délai TOTAL d'un envoi (100 à 120 000)
    allowPrivate: false, // url ci-dessus vers un réseau privé, http: compris
  },
  webPush: {
    privateKey: env.NF_NOTIFICATION_WEB_PUSH_PRIVATE_KEY, // clé VAPID, secret ; absente = canal non inscrit
    subject: null, // mailto: ou https: ; absent = publicUrl si https (NF_NOTIFICATION_WEB_PUSH_SUBJECT)
    timeoutMs: 10_000, // délai TOTAL d'un envoi (100 à 120 000)
  },
  mail: {
    dkim: {
      domain: "example.org", // d= de la signature (NF_NOTIFICATION_MAIL_DKIM_DOMAIN)
      selector: "app2026", // s= : le nom publié <selector>._domainkey (…_SELECTOR)
      privateKey: env.NF_NOTIFICATION_MAIL_DKIM_PRIVATE_KEY, // PEM RSA, secret
    },
    attachments: {
      maxInlineBytes: 256 * 1024, // octets en ligne (content) d'un courriel
      maxTotalBytes: 13 * 1024 * 1024, // toutes pièces, références comprises
      maxCount: 20, // pièces d'un courriel
      root: "var/attachments", // racine du lecteur « disk » ; absente = lecteur non inscrit
    },
  },
}),
```

Source unique : `config.ts#notificationConfigSchema`. Une clé inconnue interrompt le démarrage en
la nommant ; un bail plus court que deux balayages est refusé (il expirerait entre deux
prolongations, et une instance VIVANTE se ferait reprendre ses messages).

## 📡 Observabilité

- **Aperçu des gabarits** (développement seulement) : `/nodefony/notification/preview` — voir
  [Gabarits](templates.md).
- **Ligne de commande** : `notification:send` (un essai réel) et `notification:check` (le contrôle
  hors ligne, barrière de CI).
- **Journal** : chaque perte, reprise ou refus porte l'identifiant du message, jamais une adresse ni
  un corps.

## 🔗 Pour aller plus loin

- [Toute la documentation](../../../../../docs/index.md) · [ADR-0031 — messages sortants](../../../../../docs/adr/0031-messages-sortants.md)
- Agent de code dans une application : le skill `nodefony-notification` de `@nodefony/devkit`
  porte les pièges vécus et la preuve avant de dire « envoyé ».

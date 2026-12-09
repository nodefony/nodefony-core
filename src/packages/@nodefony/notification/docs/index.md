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
updated: 2026-12-09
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

Un canal que le module ne livre pas (SMS) : [Écrire un canal](custom-channel.md).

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
| [`custom-channel`](custom-channel.md)     | brancher un fournisseur SMS ou une poussée mobile native                                           | un canal que le module ne livre pas            |
| [`errors`](errors.md)                     | la cause de chaque `NOTIFICATION_*`                                                                | un refus à comprendre                          |

### [`mail`](mail.md) — le courriel par SMTP

Envoyer un courriel, l'essayer dans Mailpit puis chez un vrai fournisseur, joindre des pièces. À lire pour le premier envoi ; commence par son « Démarrage rapide ».

### [`templates`](templates.md) — gabarits traduits, aperçu, contrôle hors ligne

Écrire un courriel par langue, le voir, le contrôler contre 48 messageries, l'envoyer en une ligne. À lire pour tout courriel qui n'est pas une ligne de texte ; commence par son « Démarrage rapide ».

### [`email-components`](email-components.md) — la feuille de composants `nf-*`

Bouton, montants, alerte, étapes, colonnes qui tiennent dans Gmail et Outlook. À lire pour la mise en page d'un gabarit ; commence par son « Démarrage rapide ».

### [`dkim`](dkim.md) — signer en DKIM

Faire signer l'application quand le relais ne couvre pas les en-têtes de désinscription. À lire pour avant une lettre d'information ; commence par son « Démarrage rapide ».

### [`unsubscribe`](unsubscribe.md) — service ou publicité, désinscription en un clic

Envoyer de la publicité dans les règles de Gmail, Yahoo et RFC 8058. À lire pour toute lettre d'information ; commence par son « Démarrage rapide ».

### [`in-app`](in-app.md) — dans l'application ouverte

Afficher une notification dans tous les onglets connectés d'un compte. À lire pour une cloche, un toast ; commence par son « Démarrage rapide ».

### [`web-push`](web-push.md) — notification du navigateur, application fermée

Web Push et VAPID, sans fournisseur payant. À lire pour joindre un utilisateur absent ; commence par son « Démarrage rapide ».

### [`chat`](chat.md) — messagerie d'équipe

Alerter un salon Slack, Mattermost, Teams ou Discord. À lire pour l'astreinte, la supervision ; commence par son « Démarrage rapide ».

### [`delivery`](delivery.md) — garanties de livraison

File, rangement en base, reprise, plusieurs instances, transaction. À lire pour avant la production ; commence par son « Démarrage rapide ».

### [`custom-channel`](custom-channel.md) — écrire un canal

Brancher un fournisseur SMS ou une poussée mobile native. À lire pour un canal que le module ne livre pas ; commence par son « Démarrage rapide ».

### [`errors`](errors.md) — codes d'erreur

La cause de chaque `NOTIFICATION_*`. À lire pour un refus à comprendre ; commence par son « Démarrage rapide ».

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

---
title: "Garanties de livraison — file, rangement, reprise, transaction"
navTitle: Garanties de livraison
lang: fr
module: "@nodefony/notification"
topic: notification-delivery
section: "Messages sortants"
audience: [developer]
tags: [notification, outbox, retry, lease, transaction, at-least-once]
order: 90
version: "doc"
status: draft
updated: 2026-12-09
source: "src/packages/@nodefony/notification/docs/delivery.md"
---

# Garanties de livraison — file, rangement, reprise, transaction

> Ce que le module promet à un message entre `send()` et sa remise — et ce qu'il ne promet pas —
> écrit tel que le code le tient.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **Garanties de livraison**

## 📖 Lexique

| Terme              | Ce que c'est                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------- |
| boîte d'envoi      | table `delivery_outbox` du cœur (`IDeliveryOutbox`), file `notification`                     |
| identifiant stable | le même à chaque essai et après une reprise : de quoi dédupliquer chez le fournisseur        |
| bail               | temps (`leaseMs`) pendant lequel une instance tient ses messages rangés                      |
| balayage           | passe périodique (`sweepIntervalMs`) qui prolonge les baux et reprend les messages orphelins |
| au moins une fois  | un message peut être remis deux fois après une panne au mauvais moment, jamais perdu en base |

## Le modèle mental — une file, une boîte, des baux

Le moteur (`Notifier.ts#Notifier`) tient la file en mémoire, les réessais à délai croissant et les
compteurs ; l'écriture ordonnée en base passe par `OutboxWriter.ts#OutboxWriter`, et la boîte
d'envoi est celle du cœur. Un canal ne remet qu'UN message et rend un verdict : `sent`, `retry`,
`failed` ou `cancelled`.

## 🚀 Démarrage rapide

```ts
import { Controller, controller, Post } from "@nodefony/framework";
// Type `this.notifications` ; dans une application, le ré-export de
// `INotificationConfigInput` par `nodefony.config.ts` suffit.
import type {} from "@nodefony/notification";

@controller("/welcome")
export class DemoController extends Controller {
  @Post("")
  async send() {
    // Attendre le verdict de la remise au lieu du seul dépôt :
    const { messageId, outcome } = await this.notifications.sendAndWait(
      "mail",
      {
        to: "ada@example.org",
        subject: "Bienvenue",
        text: "Votre compte est ouvert.",
      },
    );
    return this.renderJson({ messageId, outcome });
  }
}
```

`send` rend l'identifiant dès le dépôt ; `sendAndWait` attend le verdict, borné par son délai.

## Où attend un message

| Rangement                    | Quand                                 | Ce que garantit le module                                                      |
| ---------------------------- | ------------------------------------- | ------------------------------------------------------------------------------ |
| base (`drizzle`, `mongoose`) | `auto` et une base déclarée, ou nommé | rangé AVANT l'envoi, effacé une fois parti ; un redémarrage reprend l'envoi    |
| mémoire (`memory`)           | `auto` sans base, ou nommé            | toute perte (file pleine, arrêt) est comptée et journalisée avec l'identifiant |

La boîte d'envoi est celle du cœur (`IDeliveryOutbox.ts#IDeliveryOutbox`), table
`delivery_outbox`, file `notification` — la même pour SQLite, PostgreSQL, MariaDB/MySQL et
MongoDB. En production, un rangement nommé qui ne s'ouvre pas interrompt le démarrage ; ailleurs il
retombe en mémoire, annoncé.

### Plusieurs instances

Chaque instance tient ses messages sous un **bail** (`leaseMs`) qu'elle prolonge à chaque
balayage. Une instance morte cesse de prolonger : à l'expiration, une autre reprend ses messages,
avec le même identifiant et le même numéro d'essai. À l'arrêt, une instance rend ses baux — la
reprise est alors immédiate. Une ligne d'un format inconnu (version future) ou d'un canal absent
n'est jamais jetée : elle reste en base, signalée une fois dans le journal.

## Envoyer dans une transaction

```ts
await orm.transaction(async (tx) => {
  await users.withTransaction(tx).create(user);
  await notifications.send("mail", welcome, { transaction: tx });
});
```

Le message ne part qu'**après validation** ; une annulation n'envoie rien. Avec une base, il est
rangé dans la même transaction que l'écriture qui le déclenche. Une transaction qui ne sait pas
dire sa validation (`afterCommit` absent) est refusée nommément.

## Tester son application

`MemoryChannel` (`MemoryChannel.ts#MemoryChannel`) garde chaque remise (`deliveries`) et rend le
verdict qu'on lui dicte — de quoi éprouver réessais et échecs sans réseau.

## ⚠️ Pièges (symptôme → cause → correction)

- **des messages perdus au redémarrage** — rangement `memory` : aucune base déclarée → déclarer une base (`drizzle` ou `mongoose`) ; la perte en mémoire est comptée et journalisée
- **le démarrage échoue en production, `NOTIFICATION_STORE_UNAVAILABLE`** — le `store` nommé ne s'ouvre pas → réparer la base ; hors production, le module retombe en mémoire et l'annonce
- **un message envoyé alors que la transaction a échoué** — envoi hors de la transaction → passer `{ transaction: tx }` : le message ne part qu'après validation
- **un même courriel reçu deux fois** — panne entre la remise et l'effacement de la ligne (au moins une fois) → transmettre `delivery.messageId` au fournisseur qui sait dédupliquer

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` et le cœur :

- `notifier.test.ts` — file, réessais, bornes, verdicts, transaction, reprise sous bail
- `notification.test.ts` — service de bout en bout, rangement choisi, arrêt qui rend les baux
- `src/nodefony/src/tests/deliveryOutbox.test.ts` et les bancs de contrat `drizzle` / `mongoose` — la boîte d'envoi sur les quatre moteurs

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Écrire un canal](custom-channel.md) · [Erreurs](errors.md)

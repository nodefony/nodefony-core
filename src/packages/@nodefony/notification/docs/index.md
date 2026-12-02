---
module: "@nodefony/notification"
topic: overview
audience: [human, ai]
tags: [module, notification, outbox]
status: draft
---

# notification

> Joindre un utilisateur — envoi direct par canal ou notification routée, rangée en base avant
> l'envoi.

Cette page est **surfacée dans Studio** (onglet Docs du module). Les décisions qu'elle applique
vivent dans l'[ADR-0031](../../../../../docs/adr/0031-messages-sortants.md) (N2 à N4).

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

## Démarrage rapide

```ts
import {
  MemoryChannel,
  type NotificationService,
} from "@nodefony/notification";

// Le registre associe le NOM du canal au type de son message.
declare module "@nodefony/notification" {
  interface INotificationChannelRegistry {
    mail: { to: string; subject: string };
  }
}

const notifications = this.get<NotificationService>("notification");
notifications.registerChannel(
  new MemoryChannel<{ to: string; subject: string }>("mail"),
);
const messageId = await notifications.send("mail", {
  to: "a@example.org",
  subject: "Bienvenue",
});
```

Un canal s'inscrit **avant `onReady`** (au démarrage du module qui l'apporte) : la reprise des
messages rangés ne relit que les canaux inscrits.

## Configuration

```ts
use("@nodefony/notification", {
  store: "auto", // auto · memory · drizzle · mongoose   (NF_NOTIFICATION_STORE)
  maxQueue: 1000, // messages en attente en mémoire, réessais compris
  maxConcurrent: 4, // envois simultanés, tous canaux confondus
  maxRetries: 5, // réessais après le premier essai
  leaseMs: 300_000, // bail d'une instance sur ses messages rangés
  sweepIntervalMs: 60_000, // période du balayage
}),
```

Source unique : `config.ts#notificationConfigSchema`. Une clé inconnue interrompt le démarrage en
la nommant ; un bail plus court que deux balayages est refusé (il expirerait entre deux
prolongations, et une instance VIVANTE se ferait reprendre ses messages).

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

## Écrire un canal

```ts
import type {
  INotificationChannel,
  IChannelDelivery,
} from "@nodefony/notification";

class SmsChannel implements INotificationChannel<ISms> {
  readonly name = "sms";
  async deliver(message: ISms, delivery: IChannelDelivery) {
    // delivery.messageId : à transmettre au fournisseur qui sait dédupliquer.
    const status = await provider.send(message, {
      idempotencyKey: delivery.messageId,
    });
    return status === 429 ? "retry" : status < 300 ? "sent" : "failed";
  }
}
```

Verdicts : `sent`, `retry` (passager, réessayé), `failed` (définitif), `cancelled`. Une exception
compte comme un échec définitif et part dans le journal avec l'identifiant du message.

## Tests d'application

`MemoryChannel` (`MemoryChannel.ts#MemoryChannel`) garde chaque remise (`deliveries`) et rend le
verdict qu'on lui dicte — de quoi éprouver réessais et échecs sans réseau.

## Erreurs

`NotificationError` porte un `code` machine :

| Code                                           | Cause                                                |
| ---------------------------------------------- | ---------------------------------------------------- |
| `NOTIFICATION_UNKNOWN_CHANNEL`                 | canal non inscrit — rien n'est déposé                |
| `NOTIFICATION_CHANNEL_TAKEN`                   | deux canaux sous le même nom                         |
| `NOTIFICATION_INVALID_DELAY`                   | `delayMs` négatif ou non fini                        |
| `NOTIFICATION_TRANSACTION_WITHOUT_COMMIT_HOOK` | transaction sans `afterCommit`                       |
| `NOTIFICATION_NOT_STARTED`                     | envoi avant le démarrage du Kernel, ou après l'arrêt |
| `NOTIFICATION_STORE_UNAVAILABLE`               | rangement nommé introuvable, en production           |

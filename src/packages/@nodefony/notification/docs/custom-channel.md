---
title: "Écrire un canal — une messagerie instantanée, par exemple"
navTitle: Écrire un canal
lang: fr
module: "@nodefony/notification"
topic: notification-custom-channel
section: "Messages sortants"
audience: [developer]
tags: [notification, channel, registry, extension]
order: 100
version: "doc"
status: draft
updated: 2026-12-10
source: "src/packages/@nodefony/notification/docs/custom-channel.md"
---

# Écrire un canal — une messagerie instantanée, par exemple

> Apporter un canal que le module ne connaît pas — une messagerie instantanée, un réseau interne —
> sans recoder ni la file, ni les réessais, ni le rangement.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **Écrire un canal**

**Un SMS ou une poussée mobile ?** Ces canaux sont déjà déclarés par le module : on n'écrit que le
**fournisseur**, et le canal livré apporte en plus ses gardes — [SMS et poussée mobile](providers.md).

## 📖 Lexique

| Terme      | Ce que c'est                                                                             |
| ---------- | ---------------------------------------------------------------------------------------- |
| canal      | objet qui remet UN message par son protocole et rend un verdict (`INotificationChannel`) |
| registre   | `INotificationChannelRegistry` : associe le NOM d'un canal au type de son message        |
| `validate` | refuse un message malformé au dépôt, avant tout rangement                                |
| `prepare`  | rend la forme rangée du message (ce qui ne traverse pas JSON s'y encode une fois)        |

## La vision Nodefony — le canal remet, le module fait le reste

Un canal implémente `INotificationChannel.ts#INotificationChannel` ; il s'inscrit par
`registerChannel` (`INotificationService.ts#INotificationService`) et reçoit à chaque essai
`INotificationChannel.ts#IChannelDelivery` — l'identifiant stable du message en tête.

## 🚀 Démarrage rapide

Un canal apporté par l'application s'ajoute au registre, qui associe le NOM du canal au type de
son message — `send("im", …)` refuse alors à la compilation ce qui n'est pas un message instantané :

```ts
import type {
  INotificationChannel,
  INotificationService,
} from "@nodefony/notification";

interface IInstantMessage {
  to: string;
  text: string;
}

declare module "@nodefony/notification" {
  interface INotificationChannelRegistry {
    im: IInstantMessage;
  }
}

// Le canal complet (fournisseur, identifiant du message) : section suivante.
class InstantMessageChannel implements INotificationChannel<IInstantMessage> {
  readonly name = "im"; // le nom, en type littéral, relie le canal au registre
  async deliver(): Promise<"sent"> {
    return "sent";
  }
}

export function addInstantMessages(notifications: INotificationService): void {
  notifications.registerChannel(new InstantMessageChannel());
}
```

⚠️ Le fichier qui porte le `declare module` doit contenir un `import` ou un `export`. Sans eux,
TypeScript ne COMPLÈTE pas le paquet : il le REMPLACE par cette seule déclaration, et
`NotificationService`, `MailChannel` et les autres exports « n'existent plus » (TS2305).

Un canal s'inscrit **avant `onReady`** (au démarrage du module qui l'apporte) : la reprise des
messages rangés ne relit que les canaux inscrits.

## Le canal complet

```ts
import type {
  INotificationChannel,
  IChannelDelivery,
} from "@nodefony/notification";

class InstantMessageChannel implements INotificationChannel<IInstantMessage> {
  readonly name = "im";
  async deliver(message: IInstantMessage, delivery: IChannelDelivery) {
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

Facultatif, `validate(message)` refuse un message malformé AU DÉPÔT, avant tout rangement : la
faute remonte à l'appelant au lieu de devenir un échec en arrière-plan.

Facultatif, `prepare(message)` rend la forme sous laquelle le message ATTEND — dans la file
comme dans la boîte d'envoi — et que `deliver` reçoit : ce qui ne traverse pas JSON (des
octets) s'y encode une fois, au dépôt. Sans lui, un `Uint8Array` partirait intact au premier
essai, servi par la file en mémoire, et deviendrait `{"0":37,…}` au réessai relu en base. Le
second paramètre de type le dit : `INotificationChannel<IMessage, IStoredMessage>`.

## ⚠️ Pièges (symptôme → cause → correction)

- **TS2305 : `NotificationService` « n'existe plus »** — le fichier du `declare module` n'a ni `import` ni `export` → y ajouter un `import type` : la déclaration complète le paquet au lieu de le remplacer
- **des messages rangés jamais repris après un redémarrage** — canal inscrit après `onReady` → l'inscrire au démarrage du module qui l'apporte
- **un `Uint8Array` devient `{"0":37,…}` au réessai** — pas de `prepare` : la forme rangée passe par JSON → encoder les octets dans `prepare`
- **le destinataire reçoit deux messages identiques** — réessai sans clé d'idempotence → transmettre `delivery.messageId` au fournisseur

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` :

- `notifier.test.ts` — verdicts d'un canal, exception = échec définitif, `validate` au dépôt, `prepare` et réessai relu en base
- `channelsWiring.test.ts` — inscription, nom pris refusé (`NOTIFICATION_CHANNEL_TAKEN`)
- `MemoryChannel.ts#MemoryChannel` — le faux canal à réutiliser dans les tests d'application

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [SMS et poussée mobile](providers.md) · [Garanties de livraison](delivery.md) · [Erreurs](errors.md)

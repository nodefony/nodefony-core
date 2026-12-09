---
title: "Dans l'application — le canal `inApp`"
navTitle: Dans l'application
lang: fr
module: "@nodefony/notification"
topic: notification-in-app
section: "Messages sortants"
audience: [developer]
tags: [notification, inapp, realtime, presence]
order: 60
version: "doc"
status: draft
updated: 2026-12-09
source: "src/packages/@nodefony/notification/docs/in-app.md"
---

# Dans l'application — le canal `inApp`

> Afficher une notification dans l'application OUVERTE du destinataire — tous ses onglets, sur
> tous les serveurs — par le canal personnel du temps réel.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **Dans l'application**

## 📖 Lexique

| Terme                | Ce que c'est                                                                    |
| -------------------- | ------------------------------------------------------------------------------- |
| `user:<id>`          | canal personnel du temps réel : chaque onglet connecté sous ce compte le reçoit |
| `IInAppNotification` | charge reçue par le navigateur, reconnue par son `kind`                         |
| présence             | savoir qui a un onglet ouvert (ADR-0025) ; elle décide du canal, pas le module  |
| diffusion            | un envoi sans boîte aux lettres : qui n'écoute pas ne reçoit rien               |

## La vision Nodefony — une diffusion, pas une boîte aux lettres

Le canal (`InAppChannel.ts#InAppChannel`) publie sur `user:<id>` sans dépendre du temps réel à
l'import : il cherche le service au premier envoi, et refuse le message au dépôt s'il manque. Il
contrôle le message avant tout rangement (`InAppChannel.ts#checkInAppMessage`) et borne `data` à
16 Kio (`InAppChannel.ts#IN_APP_DATA_MAX_BYTES`).

## 🚀 Démarrage rapide

```ts
import { Controller, controller, Post } from "@nodefony/framework";
// Type `this.notifications` ; dans une application, le ré-export de
// `INotificationConfigInput` par `nodefony.config.ts` suffit.
import type {} from "@nodefony/notification";

@controller("/messages")
export class DemoController extends Controller {
  @Post("")
  async send() {
    const messageId = await this.notifications.send("inApp", {
      to: "42", // id STABLE du compte
      title: "Nouveau message",
      body: "Bob vous a écrit",
    });
    return this.renderJson({ messageId });
  }
}
```

Ce qu'on observe : chaque onglet connecté sous le compte `42` reçoit la charge ; le code du
navigateur est dans la section suivante.

## Envoyer, recevoir, choisir le canal

Une notification affichée dans l'application OUVERTE du destinataire : chaque onglet connecté
de ce compte la reçoit tout de suite, sur tous les serveurs dès qu'un bus est branché. Le canal
publie sur le canal personnel `user:<id>` du temps réel (`@nodefony/realtime`) ; le module n'en
dépend pas pour autant : il cherche le service temps réel au premier envoi, et son absence
refuse le message au dépôt, en la nommant (`NOTIFICATION_CHANNEL_UNAVAILABLE`).

```ts
await this.notifications.send("inApp", {
  to: user.id, // id STABLE du compte, jamais le login
  title: "Nouveau message",
  body: "Bob vous a écrit",
  data: { conversation: "c42" }, // objet JSON simple, 16 Kio au plus
});
```

Côté navigateur, la charge reçue est `IInAppNotification` (`nodefony/client`), reconnue par son
`kind` : le canal personnel est partagé avec les messages propres de l'application.

```ts
import {
  IN_APP_NOTIFICATION_KIND,
  NodefonySocket,
  type IInAppNotification,
  type IRealtimeContract,
} from "nodefony/client";

interface IAppContract extends IRealtimeContract {
  serverToClient: {
    [channel: `user:${string}`]: IInAppNotification;
  };
}

const socket = NodefonySocket.fromContract<IAppContract>({ url: "/realtime" });
socket.onUser((payload) => {
  if (payload.kind === IN_APP_NOTIFICATION_KIND) {
    console.log(payload.title, payload.body); // messageId : ignorer un doublon
  }
});
```

**Livré veut dire diffusé, pas lu.** Un destinataire sans onglet ouvert ne reçoit rien, et le
verdict reste `sent` : c'est une diffusion, pas une boîte aux lettres. Le choix du canal se fait
donc sur la PRÉSENCE (ADR-0025), dans le code de l'application — le module, lui, ne connaît pas le
temps réel :

```ts
// Votre règle de présence : membres d'un canal à présence déclarée (ADR-0025,
// `getRealtimeHub().presence("room:42")`), dernière activité connue…
const online = isOnline(member.id);
await this.notifications.notify(
  online
    ? { inApp: { to: member.id, body: "Nouveau message de Bob" } }
    : { mail: { to: member.email, subject: "Nouveau message", text: "…" } },
);
```

Un message de service seulement : un message promotionnel y est refusé
(`NOTIFICATION_PROMOTIONAL_UNSUPPORTED`). Une commande ponctuelle (`notification:send`) sans bus
publie dans un processus où personne n'écoute.

## ⚠️ Pièges (symptôme → cause → correction)

- **`NOTIFICATION_CHANNEL_UNAVAILABLE`** — `@nodefony/realtime` n'est pas déclaré → l'installer et le déclarer dans `nodefony.config.ts`
- **`sent`, et l'utilisateur n'a rien vu** — aucun onglet ouvert : `sent` veut dire diffusé → choisir `inApp` ou `mail` sur la présence, dans le code de l'application
- **rien n'arrive depuis `notification:send`** — une commande ponctuelle sans bus publie dans un processus où personne n'écoute → brancher le bus du temps réel, ou envoyer depuis le serveur

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` :

- `inAppChannel.test.ts` — publication sur `user:<id>`, message malformé refusé au dépôt, `data` borné, promotionnel refusé
- `channelsWiring.test.ts` — inscription du canal selon les modules présents

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Notification poussée](web-push.md) · [Messagerie d'équipe](chat.md)

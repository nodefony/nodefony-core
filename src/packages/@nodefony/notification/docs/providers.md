---
title: "SMS et poussée mobile — brancher un fournisseur"
navTitle: SMS et poussée mobile
lang: fr
module: "@nodefony/notification"
topic: notification-providers
section: "Messages sortants"
audience: [developer]
tags: [notification, sms, push, provider, apns, fcm, extension]
order: 95
version: "doc"
status: draft
updated: 2026-12-10
source: "src/packages/@nodefony/notification/docs/providers.md"
---

# SMS et poussée mobile — brancher un fournisseur

> Envoyer un SMS ou une notification vers une application mobile en n'écrivant QUE l'appel à
> l'API de son opérateur : file, réessais, rangement en base et gardes viennent du module.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **SMS et poussée mobile**

## 📖 Lexique

| Terme              | Ce que c'est                                                                           |
| ------------------ | -------------------------------------------------------------------------------------- |
| fournisseur        | objet qui appelle l'API d'UN opérateur (SMS) ou d'UN service de poussée (APNs, FCM)    |
| canal `sms`        | canal du module qui enveloppe un fournisseur SMS et garde ses messages                 |
| canal `mobilePush` | canal du module qui enveloppe un fournisseur de poussée mobile                         |
| E.164              | format international d'un numéro : `+`, indicatif du pays, numéro, sans espace (UIT-T) |
| destinataire fixe  | fournisseur qui n'écrit qu'à la ligne de son titulaire — une alerte à l'exploitant     |
| jeton d'appareil   | identifiant qu'APNs ou FCM donne à l'application mobile installée, à qui l'on pousse   |

## La vision Nodefony — le module garde, le fournisseur remet

Le SMS et la poussée mobile n'ont pas de norme ouverte d'envoi : chaque opérateur a son API, qui
change sans préavis. Le dépôt n'en suit donc aucune (ADR-0031 N9). Il livre deux choses par
canal : le **contrat** qu'un fournisseur implémente dans son propre paquet
(`ISmsMessage.ts#ISmsProvider`, `IMobilePushMessage.ts#IMobilePushProvider`), et le **canal** qui
l'enveloppe (`SmsChannel.ts#SmsChannel`, `MobilePushChannel.ts#MobilePushChannel`). Le canal est un
canal comme les autres : la file le sert, les réessais, l'identifiant stable et le rangement en
base sont ceux du courriel. Le fournisseur ne fait qu'une chose : un appel, un verdict.

Pour les tests, un faux fournisseur en mémoire (`SmsChannel.ts#MemorySmsProvider`,
`MobilePushChannel.ts#MemoryMobilePushProvider`) s'enveloppe dans le VRAI canal : un numéro
malformé est refusé au test comme il le serait en production.

## 🚀 Démarrage rapide

Le fournisseur, dans le paquet de qui le publie — ici un opérateur fictif qui répond par un code
HTTP :

```ts
import type { DeliveryOutcome } from "nodefony";
import {
  SmsChannel,
  type IChannelDelivery,
  type INotificationService,
  type ISmsMessage,
  type ISmsProvider,
} from "@nodefony/notification";

class OperatorSms implements ISmsProvider {
  readonly name = "operator";

  constructor(private readonly apiKey: string) {}

  async deliver(
    message: ISmsMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    const response = await fetch("https://sms.example.org/v1/messages", {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
        // Le même à chaque essai : l'opérateur ne facture pas deux fois.
        "idempotency-key": delivery.messageId,
      },
      body: JSON.stringify({ to: message.to, text: message.text }),
    });
    if (response.ok) return "sent";
    return response.status === 429 || response.status >= 500
      ? "retry"
      : "failed";
  }
}

// Au démarrage du module qui apporte le fournisseur, AVANT `onReady`.
export function addOperatorSms(
  notifications: INotificationService,
  apiKey: string,
): void {
  notifications.registerChannel(new SmsChannel(new OperatorSms(apiKey)));
}
```

Puis, partout dans l'application :

```ts
import { Controller, controller, Post } from "@nodefony/framework";
// Type `this.notifications` ; dans une application, le ré-export de
// `INotificationConfigInput` par `nodefony.config.ts` suffit.
import type {} from "@nodefony/notification";

@controller("/codes")
export class CodeController extends Controller {
  @Post("")
  async send() {
    const messageId = await this.notifications.send("sms", {
      to: "+33612345678",
      text: "Votre code : 482913",
    });
    return this.renderJson({ messageId });
  }
}
```

Ce qu'on observe : le SMS reçu ; un 503 de l'opérateur est réessayé par la file, sous le même
`messageId`.

## Le canal `sms`

Le message (`ISmsMessage.ts#ISmsMessage`) : `to` en E.164, `text` non vide. Le type est DÉCLARÉ
par le module au registre des canaux : `send("sms", …)` refuse à la compilation ce qui n'est pas
un SMS, sans que le paquet du fournisseur ait à augmenter quoi que ce soit.

Le canal refuse **au dépôt**, avant tout rangement (`SmsChannel.ts#checkSmsMessage`) :

| Refus                                              | Code                                   |
| -------------------------------------------------- | -------------------------------------- |
| `to` hors E.164 (`0612…`, espaces, tirets)         | `NOTIFICATION_INVALID_MESSAGE`, `to`   |
| `text` vide ou plus long que la borne              | `NOTIFICATION_INVALID_MESSAGE`, `text` |
| autre numéro qu'un fournisseur à destinataire fixe | `NOTIFICATION_SMS_RECIPIENT_REFUSED`   |
| message promotionnel (aucune désinscription SMS)   | `NOTIFICATION_PROMOTIONAL_UNSUPPORTED` |

La borne du texte est `SmsChannel.ts#SMS_TEXT_MAX_LENGTH` (1 600 unités UTF-16, une dizaine de
segments), ou `maxTextLength` si le fournisseur en déclare une plus courte. Le découpage en
segments reste l'affaire du fournisseur.

Les mêmes gardes rejouent **avant chaque remise** : une ligne relue en base peut venir d'une autre
version. Un message refusé à ce moment part en `failed` sans atteindre le fournisseur.

### Un fournisseur qui n'écrit qu'à son titulaire

Certains opérateurs offrent un envoi gratuit… vers la seule ligne de l'abonné : c'est l'alerte à
l'exploitant, pas l'envoi à des clients. Le fournisseur le DÉCLARE :

```ts
class OwnerLineSms implements ISmsProvider {
  readonly name = "owner-line";
  readonly fixedRecipient = "+33612345678"; // la ligne du titulaire, en E.164
  async deliver(): Promise<DeliveryOutcome> {
    return "sent";
  }
}
```

Le canal refuse alors au dépôt tout message vers un autre numéro, par
`NOTIFICATION_SMS_RECIPIENT_REFUSED` — sans citer le numéro, ni dans le message de l'erreur ni dans
son contexte (`{ channel, provider }`). Un numéro fixe hors E.164 est refusé dès la construction du
canal (`NOTIFICATION_INVALID_PROVIDER`).

## Le canal `mobilePush`

Le message (`IMobilePushMessage.ts#IMobilePushMessage`) : `token` (le jeton de l'appareil),
`body`, et facultatifs `title`, `data`, `ttl`.

```ts
await this.notifications.send("mobilePush", {
  token: device.pushToken,
  title: "Commande expédiée",
  body: "Livraison prévue jeudi.",
  data: { orderId: "A-1042" },
  ttl: 3600,
});
```

Gardes (`MobilePushChannel.ts#checkMobilePushMessage`) : jeton en ASCII visible sans blanc,
`body` non vide, textes de 4 096 caractères au plus, `ttl` entier de 0 à 2 419 200 secondes,
`data` objet JSON fidèle de `MobilePushChannel.ts#MOBILE_PUSH_DATA_MAX_BYTES` octets au plus
(`NOTIFICATION_INVALID_DATA` sinon). La notification du NAVIGATEUR a sa norme et son canal :
[Notification poussée](web-push.md).

Le fournisseur traduit le reste dans le format de son service (charge APNs, message FCM HTTP v1),
et son authentification (jeton JWT d'APNs, OAuth 2.0 de FCM) reste dans son paquet.

## Tester une application qui envoie des SMS

```ts
import { MemorySmsProvider, SmsChannel } from "@nodefony/notification";

const sms = new MemorySmsProvider();
notifications.registerChannel(new SmsChannel(sms));

await signup({ phone: "+33612345678" }); // le code de l'application envoie un SMS

expect(sms.deliveries[0]?.message).toEqual({
  to: "+33612345678",
  text: "Votre code : 482913",
});
```

Le faux fournisseur garde chaque remise (`deliveries` : message, `messageId`, essai, verdict) et
rend le verdict qu'on lui dicte (`respond`), pour éprouver un réessai sans réseau. Il joue aussi
un fournisseur à destinataire fixe (`fixedRecipient`) ou à texte court (`maxTextLength`).
`MemoryMobilePushProvider` fait de même pour `mobilePush`.

## Le contrat grandit sans casser

Un fournisseur écrit aujourd'hui compile et marche avec les versions suivantes : le contrat ne
s'enrichit que par des membres FACULTATIFS (S-notif-15). Ce qu'un fournisseur doit savoir :

- `delivery.messageId` est le même à chaque essai — le transmettre à l'opérateur qui sait
  dédupliquer, sinon un réessai après une réponse perdue envoie deux SMS ;
- une exception compte comme un échec DÉFINITIF : un incident passager se rend en `retry` ;
- aucun réessai dans le fournisseur : la file s'en charge, en doubler la logique doublerait les
  envois.

## ⚠️ Pièges (symptôme → cause → correction)

- **`NOTIFICATION_UNKNOWN_CHANNEL` sur `sms`** — aucun fournisseur inscrit : le module déclare le type, pas le canal → inscrire `new SmsChannel(fournisseur)` au démarrage
- **`NOTIFICATION_INVALID_MESSAGE` sur `to`** — numéro national (`0612…`) ou avec espaces → le passer en E.164 (`+33612…`) avant l'envoi
- **deux SMS facturés pour un message** — réessai sans clé d'idempotence → transmettre `delivery.messageId` à l'opérateur
- **messages rangés jamais repris après un redémarrage** — canal inscrit après `onReady` → l'inscrire au démarrage du module qui l'apporte
- **TS2717 sur `sms` dans un `declare module`** — l'application redéclare `sms` au registre, que le module déclare déjà → retirer la déclaration : `ISmsMessage` est le type

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` :

- `providerChannels.test.ts` — fournisseur écrit hors du module (surface publique seule), réessais hérités sous le même identifiant, faux fournisseurs, destinataire fixe au dépôt et à la remise, gardes E.164, texte, jeton, `ttl`, `data`
- `fixtures/thirdPartySmsProvider.ts` — le fournisseur « tiers » qu'il éprouve

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Écrire un canal](custom-channel.md) · [Notification poussée](web-push.md) · [Erreurs](errors.md)

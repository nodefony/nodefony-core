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
import { Module, type DeliveryOutcome } from "nodefony";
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

// Le module du paquet inscrit le canal à `onKernelBoot` : AVANT `onReady`,
// où la file reprend les messages rangés en base.
export class OperatorSmsModule extends Module<{ apiKey: string }> {
  override async onKernelBoot(): Promise<this> {
    this.kernel?.container
      ?.get<INotificationService>("notification")
      ?.registerChannel(new SmsChannel(new OperatorSms(this.config.apiKey)));
    return this;
  }
}
```

La clé de l'opérateur arrive par la configuration du module (`use()`), lue dans `env.ts` : elle
ne s'écrit jamais dans le code.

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
segments), ou `maxTextLength` si le fournisseur en déclare une plus courte — une borne plus longue ne
relève pas celle du module. Le texte se compte en unités UTF-16 : un émoji en vaut deux. Le découpage en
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

Le dépôt en porte un exemple complet, branché sur une vraie API de ce genre : le module local
[`src/modules/sms-free-mobile`](https://github.com/nodefony/nodefony-core/tree/dev/src/modules/sms-free-mobile).
On y lit le geste entier d'un fournisseur : trois variables d'environnement validées ensemble au
démarrage, le statut HTTP traduit en verdict, la clé dans le CORPS de la requête (une adresse finit
dans les journaux d'un proxy), aucune redirection suivie, et un banc contre un faux serveur qui rend
les codes de l'API — sans secret, en intégration continue.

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

Gardes (`MobilePushChannel.ts#checkMobilePushMessage`) : jeton en ASCII visible sans blanc
(4 096 caractères au plus), `body` non vide, `ttl` entier de 0 à 2 419 200 secondes (28 jours, le
plafond de FCM), `data` objet JSON fidèle (`NOTIFICATION_INVALID_DATA` sinon).

APNs comme FCM refusent une notification de plus de 4 Kio. Le canal applique cette borne à la
charge ENTIÈRE : `title`, `body` et `data` sérialisé pèsent ensemble
`MobilePushChannel.ts#MOBILE_PUSH_PAYLOAD_MAX_BYTES` octets UTF-8 au plus (un « é » en pèse deux).
Les textes en prennent leur part, `data` se borne au reste : un message qu'aucun service
n'accepterait est refusé au dépôt, au lieu d'échouer à chaque envoi. L'enveloppe propre au service
(clés `aps`, `notification`) reste à la charge du fournisseur. La notification du NAVIGATEUR a sa norme et son canal :
[Notification poussée](web-push.md).

Le fournisseur traduit le reste dans le format de son service (charge APNs, message FCM HTTP v1),
et son authentification (jeton JWT d'APNs, OAuth 2.0 de FCM) reste dans son paquet.

### Essayer le fournisseur en ligne de commande

`notification:send` envoie aussi un SMS, par le même canal qu'un envoi du code — mêmes gardes,
même file, même issue attendue :

```bash
npx nodefony notification:send --channel sms --to +33612345678 --text "Sauvegarde échouée"
npx nodefony notification:send --channel sms --to +33612345678 --template backup-failed
```

Un SMS n'a ni sujet ni HTML : `--subject` et `--html` sont refusés, et un gabarit n'en donne que
sa partie texte (`<langue>.text.eta`, exigée). Sans fournisseur inscrit, la commande sort en 1 en
disant le geste qui l'inscrit ; un numéro qu'un fournisseur à destinataire fixe refuse sort en 1
par `NOTIFICATION_SMS_RECIPIENT_REFUSED`, rien n'est envoyé.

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
- **`failed` au premier 503 de l'opérateur** — le fournisseur lève une exception, que la file compte comme un échec définitif → rendre `"retry"` sur un incident passager
- **deux SMS facturés pour un message** — réessai sans clé d'idempotence → transmettre `delivery.messageId` à l'opérateur
- **messages rangés jamais repris après un redémarrage** — canal inscrit après `onReady` → l'inscrire à `onKernelBoot` du module qui l'apporte
- **`NOTIFICATION_INVALID_DATA` sur un `data` pourtant petit** — le titre et le texte ont déjà pris la charge → raccourcir les textes, ou ne passer qu'un identifiant dans `data`
- **TS2717 sur `sms` dans un `declare module`** — l'application redéclare `sms` au registre, que le module déclare déjà → retirer la déclaration : `ISmsMessage` est le type

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` :

- `providerChannels.test.ts` — fournisseur écrit hors du module (surface publique seule), réessais hérités sous le même identifiant, faux fournisseurs, destinataire fixe au dépôt et à la remise, gardes E.164, texte, jeton, `ttl`, `data`
- `fixtures/thirdPartySmsProvider.ts` — le fournisseur « tiers » qu'il éprouve

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Écrire un canal](custom-channel.md) · [Notification poussée](web-push.md) · [Erreurs](errors.md)

---
title: "Notification poussée — le canal `webPush` (Web Push, VAPID)"
navTitle: Notification poussée
lang: fr
module: "@nodefony/notification"
topic: notification-web-push
section: "Messages sortants"
audience: [developer]
tags: [notification, webpush, vapid, service-worker, rfc8030, rfc8291, rfc8292]
order: 70
version: "doc"
status: draft
updated: 2026-12-09
source: "src/packages/@nodefony/notification/docs/web-push.md"
---

# Notification poussée — le canal `webPush` (Web Push, VAPID)

> Afficher une notification par le navigateur du destinataire même quand l'application est
> FERMÉE, par la norme ouverte Web Push, sans fournisseur payant ni dépendance.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **Notification poussée**

## 📖 Lexique

| Terme              | Ce que c'est                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| Web Push           | norme (RFC 8030) : l'application poste un message chiffré au service de poussée du navigateur    |
| service de poussée | relais du navigateur (Google pour Chrome, Mozilla pour Firefox, Apple pour Safari)               |
| VAPID              | Voluntary Application Server Identification (RFC 8292) : jeton signé qui identifie l'application |
| abonnement         | `PushSubscription.toJSON()` : `endpoint` et `keys` (`p256dh`, `auth`)                            |
| service worker     | script du navigateur qui reçoit le message et appelle `showNotification`                         |
| `aes128gcm`        | chiffrement du message (RFC 8291, RFC 8188)                                                      |

## Qu'est-ce que Web Push

Une notification affichée par le navigateur du destinataire même quand l'application est
FERMÉE — sur un téléphone où elle est installée, « votre commande est expédiée ». Web Push est
une norme ouverte, sans fournisseur payant : le message part chiffré vers le service de poussée
du navigateur (Google pour Chrome, Mozilla pour Firefox, Apple pour Safari), qui le relaie.

| Norme    | Ce que le module en applique                                                           |
| -------- | -------------------------------------------------------------------------------------- |
| RFC 8030 | `POST` à l'adresse de l'abonnement, `TTL` toujours posé, `Urgency`, `Topic`, verdicts  |
| RFC 8291 | chiffrement `aes128gcm` en un enregistrement, paire ECDH et sel neufs à chaque message |
| RFC 8292 | jeton VAPID ES256 : `aud` = origine du service, `exp` 12 h, `sub` = contact            |

Tout passe par `node:crypto` : aucune dépendance. Le chiffrement coûte ~240 µs par message ; le
jeton VAPID est signé une fois par service de poussée, puis réutilisé onze heures.

Le canal (`WebPushChannel.ts#WebPushChannel`) contrôle l'abonnement au dépôt
(`WebPushChannel.ts#checkWebPushMessage`), chiffre (`webPushCrypto.ts#encryptWebPushPayload`) et
signe (`webPushCrypto.ts#VapidAuthorizer`).

## 🚀 Démarrage rapide

```ts
import { Controller, controller, Post } from "@nodefony/framework";
// Type `this.notifications` ; dans une application, le ré-export de
// `INotificationConfigInput` par `nodefony.config.ts` suffit.
import type {} from "@nodefony/notification";

@controller("/orders")
export class DemoController extends Controller {
  @Post("")
  async send() {
    const subscription = {
      endpoint: "https://fcm.googleapis.com/fcm/send/…", // rendu par le navigateur
      keys: { p256dh: "…", auth: "…" },
    };
    const messageId = await this.notifications.send("webPush", {
      subscription,
      title: "Commande expédiée",
      body: "Votre colis part aujourd'hui",
    });
    return this.renderJson({ messageId });
  }
}
```

La clé VAPID, l'abonnement du navigateur et le service worker se posent dans les sections
suivantes. Ce qu'on observe : la notification affichée par le système — une réponse `sent` dit
seulement que le service de poussée l'a ACCEPTÉE.

## 1. Une clé VAPID pour l'application

Une paire P-256 identifie l'application auprès des services de poussée. On génère la clé privée
UNE fois, on la range comme un secret :

```bash
node --input-type=module -e 'import { generateKeyPairSync } from "node:crypto"; console.log(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" }).d)'
```

```ts
use("@nodefony/notification", {
  publicUrl: "https://app.example.org",
  webPush: {
    privateKey: env.NF_NOTIFICATION_WEB_PUSH_PRIVATE_KEY, // 43 caractères base64url, SECRET
    subject: "mailto:ops@example.org", // contact (NF_NOTIFICATION_WEB_PUSH_SUBJECT) ; défaut : publicUrl en https
  },
}),
```

**Changer de clé invalide tous les abonnements** : chaque navigateur s'est abonné avec la clé
publique d'alors. Le canal n'est inscrit qu'avec une clé ET `@nodefony/security` installé ;
une clé hors de la courbe est dite au démarrage (ERROR), le démarrage continue sans le canal.

## 2. Le navigateur s'abonne

La clé PUBLIQUE se lit sur le service, `this.notifications.webPushPublicKey` (`null` sans
canal) : l'application la passe à sa page. Le navigateur s'abonne, et l'application range ce
qu'il rend, avec le compte de l'utilisateur :

```ts
// Dans la page (navigateur), après un geste de l'utilisateur :
const registration = await navigator.serviceWorker.register("/sw.js");
const subscription = await registration.pushManager.subscribe({
  userVisibleOnly: true,
  applicationServerKey: webPushPublicKey, // base64url, accepté tel quel
});
await fetch("/api/push/subscriptions", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(subscription.toJSON()), // { endpoint, keys: { p256dh, auth } }
});
```

Le service worker affiche ce qui arrive. La charge est la MÊME que celle du canal `inApp`
(`IInAppNotification` : `kind`, `messageId`, `title`, `body`, `data`) — un seul rendu pour
les deux canaux :

```js
// sw.js
self.addEventListener("push", (event) => {
  const notice = event.data.json();
  event.waitUntil(
    self.registration.showNotification(notice.title ?? "", {
      body: notice.body,
      data: notice.data,
      tag: notice.messageId, // un réessai ne s'affiche pas deux fois
    }),
  );
});
```

## 3. Envoyer

```ts
await this.notifications.send("webPush", {
  subscription: row.subscription, // ce que le navigateur a rendu à l'abonnement
  title: "Commande expédiée",
  body: "Votre colis part aujourd'hui",
  data: { url: "/commandes/42" },
  ttl: 86_400, // garde par le service si le navigateur est hors ligne (s) ; défaut un jour
  urgency: "normal", // very-low · low · normal · high (high réveille un téléphone en veille)
  topic: "commande-42", // remplace un message en attente du même sujet
});
```

La charge chiffrée tient en **3 993 octets** (RFC 8291 §4, `WEB_PUSH_MAX_PLAINTEXT_BYTES`) :
au-delà, le message est refusé au dépôt (`NOTIFICATION_INVALID_DATA`). Le `topic` (32
caractères base64url) et l'urgence voyagent EN CLAIR : rien de confidentiel. Message de service
seulement : un message promotionnel est refusé (`NOTIFICATION_PROMOTIONAL_UNSUPPORTED`).

## 4. Retirer un abonnement expiré

Un navigateur se désabonne, vide ses données, change de clé : le service de poussée répond
alors 404 (RFC 8030 §7.3) ou 410. Le verdict est `failed`, et le module le SIGNALE pour que
l'application retire l'abonnement :

- **404** : signalé dès la première réponse — la norme dit « expiré ».
- **410** : hors norme, et un service peut en rendre sur un abonnement neuf (constaté chez
  FCM : `410`, puis `201` au message suivant). Un premier `410` vaut donc `retry` ; le message
  repasse par la file (5 s plus tard au premier réessai) et seul un **second `410` consécutif**
  le signale. Une autre réponse entre les deux rompt la suite. Sans réessai possible (dernier
  essai, `maxRetries: 0`), un seul `410` est signalé. La mémoire de ce premier `410` est celle
  du processus : si le réessai passe par une autre instance, ou après un redémarrage, il faut
  un `410` de plus — jamais un de moins.

```ts
// À l'activation de votre module, dans CHAQUE instance (le signal part du processus qui a tenté la remise)
notifications.onWebPushExpired(async ({ endpoint }) => {
  await subscriptions.deleteMany({ endpoint });
});
```

Sans écouteur, un WARNING le dit à chaque abonnement expiré. Une erreur d'un écouteur est
journalisée, sans arrêter les autres.

**Verdicts** : 2xx → `sent` (201 = accepté par le service de poussée, pas encore affiché) ; 404,
second 410 consécutif → `failed` + signal ; premier 410 → `retry` ; 408, 429, 5xx, délai dépassé, réseau, panne DNS → `retry` ; adresse
interne, 3xx, autre 4xx (413 : trop gros) → `failed`.

**L'adresse d'un abonnement vient du navigateur** : elle ne sort que par `fetchPublic` de
`@nodefony/security` (IP vérifiée puis épinglée, aucune redirection) — un abonnement forgé vers
`169.254.169.254` ou le réseau privé est refusé avant toute connexion. Elle n'entre dans aucun
journal ; elle est rangée en base avec le message, avec le secret `auth` du navigateur.

## ⚠️ Pièges (symptôme → cause → correction)

- **`pushManager.subscribe` rejette « Registration failed - permission denied », permission pourtant accordée** — Chrome refuse l'abonnement en navigation privée et dans un profil éphémère → essayer dans un profil ordinaire ; attraper le rejet et le dire à l'utilisateur
- **`sent`, le service worker reçoit, rien ne s'affiche** — le système bloque les notifications du navigateur, ou un mode Concentration est actif → autoriser le navigateur dans les réglages du système ; `registration.getNotifications()` départage
- **plus rien n'arrive après un changement de clé (403)** — chaque abonnement est lié à la clé publique d'alors → ne pas changer la clé ; si elle a fui, la changer ET faire réabonner les navigateurs
- **un `410` au journal, et l'abonnement n'est pas signalé** — voulu : un service peut rendre `410` sur un abonnement neuf, le canal attend un second `410` → rien à faire ; ne pas ajouter de compteur côté application
- **WARNING « canal « webPush » sans contact »** — ni `webPush.subject`, ni `publicUrl` en https → poser `NF_NOTIFICATION_WEB_PUSH_SUBJECT=mailto:…`

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` :

- `webPushChannel.test.ts` — vecteur exact de la RFC 8291, jeton VAPID, verdicts 404 et 410 confirmé, abonnement malformé ou interne refusé, charge bornée
- `channelsWiring.test.ts` — inscription selon la clé et `@nodefony/security`
- bout en bout navigateur ↔ service de poussée : prouvé à la main (Chrome piloté), pas en CI

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Dans l'application](in-app.md) · [Messagerie d'équipe](chat.md)
- Normes : [RFC 8030](https://www.rfc-editor.org/rfc/rfc8030) · [RFC 8291](https://www.rfc-editor.org/rfc/rfc8291) · [RFC 8292](https://www.rfc-editor.org/rfc/rfc8292)

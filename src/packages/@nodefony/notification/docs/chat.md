---
title: "Messagerie d'équipe — le canal `chat` (Slack, Mattermost, Teams, Discord)"
navTitle: Messagerie d'équipe
lang: fr
module: "@nodefony/notification"
topic: notification-chat
section: "Messages sortants"
audience: [developer]
tags: [notification, chat, webhook, slack, teams, ssrf]
order: 80
version: "doc"
status: draft
updated: 2026-12-09
source: "src/packages/@nodefony/notification/docs/chat.md"
---

# Messagerie d'équipe — le canal `chat` (Slack, Mattermost, Teams, Discord)

> Poster une alerte dans le salon d'une messagerie d'équipe, par son webhook entrant, sans jamais
> laisser une adresse interne ni le jeton du webhook fuir.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **Messagerie d'équipe**

## 📖 Lexique

| Terme           | Ce que c'est                                                                           |
| --------------- | -------------------------------------------------------------------------------------- |
| webhook entrant | adresse HTTPS fournie par la messagerie, qui poste dans un salon ; elle porte un jeton |
| `fetchPublic`   | sortie HTTP de `@nodefony/security` : IP vérifiée puis épinglée, aucune redirection    |
| SSRF            | Server-Side Request Forgery : faire appeler par le serveur une adresse interne         |
| `allowPrivate`  | autorise l'adresse de CONFIGURATION à viser un réseau privé (messagerie auto-hébergée) |

## La vision Nodefony — une sortie gardée, un jeton jamais écrit

Le canal (`ChatChannel.ts#ChatChannel`) ne parle au réseau que par `fetchPublic`, chargé au
premier envoi (`outboundSecurity.ts#loadSecurity`), et classe chaque réponse par la même règle que
`webPush` (`outboundSecurity.ts#outboundFailureOutcome`). Le corps est borné
(`ChatChannel.ts#CHAT_BODY_MAX_BYTES`).

## 🚀 Démarrage rapide

```bash
NF_NOTIFICATION_CHAT_URL=https://hooks.slack.com/services/…
```

```ts
import { Controller, controller, Post } from "@nodefony/framework";
// Type `this.notifications` ; dans une application, le ré-export de
// `INotificationConfigInput` par `nodefony.config.ts` suffit.
import type {} from "@nodefony/notification";

@controller("/alerts")
export class DemoController extends Controller {
  @Post("")
  async send() {
    const messageId = await this.notifications.send("chat", {
      text: "Sonde 12 : seuil dépassé (92 °C)",
    });
    return this.renderJson({ messageId });
  }
}
```

Ce qu'on observe : le message dans le salon. La configuration lit la variable par
`chat: { url: env.NF_NOTIFICATION_CHAT_URL }` dans `use()`.

## Envoyer, adresses, verdicts

Un `POST` JSON vers le webhook entrant d'une messagerie d'équipe — le canal d'astreinte qui
reçoit l'alerte d'une sonde. Il passe TOUJOURS par `fetchPublic` de `@nodefony/security` : l'IP
est vérifiée puis épinglée, aucune redirection n'est suivie, le délai est total. Le canal n'est
inscrit que si `@nodefony/security` est installé (sinon une ligne INFO le dit).

```ts
await this.notifications.send("chat", {
  text: "Sonde 12 : seuil dépassé (92 °C)",
});
```

| Messagerie                                  | Message                                             |
| ------------------------------------------- | --------------------------------------------------- |
| Slack, Mattermost, Rocket.Chat, Google Chat | `{ text }` suffit                                   |
| Discord                                     | `{ body: { content: "…" } }`, envoyé tel quel       |
| Teams (Workflows), blocs Slack              | `{ body: { … } }` : la carte attendue, telle quelle |

L'adresse est celle du message (`url`) ou, à défaut, `notification.chat.url`. **Elle contient un
jeton** (dans le chemin, ou dans la requête chez Google Chat) : elle n'entre dans aucun journal ni
dans aucune erreur. L'adresse de configuration n'est jamais rangée en base ; celle d'un message
l'est, avec lui — la préférer en configuration.

Verdicts : réponse 2xx → `sent` ; 408, 429, 5xx, délai dépassé, réseau, hôte sans adresse DNS →
`retry` (une panne DNS de nuit ne perd pas l'alerte) ; adresse interne, 3xx, autre 4xx → `failed`.
Le `Retry-After` d'un 429 n'est pas lu : la file suit son propre délai croissant.

**Une adresse interne est refusée** (`169.254.169.254`, réseau privé, boucle locale) — c'est ce
qui protège l'application quand l'adresse vient d'un utilisateur (S-notif-19). Une messagerie
AUTO-HÉBERGÉE sur le réseau privé se déclare dans la configuration, par l'exploitant :

```ts
use("@nodefony/notification", {
  chat: {
    url: env.NF_NOTIFICATION_CHAT_URL, // http://mattermost.lan/hooks/…
    allowPrivate: true, // vaut pour CETTE adresse seule, jamais pour celle d'un message
  },
}),
```

`allowPrivate` est annoncé par un WARNING au démarrage ; une adresse `http:` sans lui aussi, et
chaque envoi vers elle est refusé.

## ⚠️ Pièges (symptôme → cause → correction)

- **`NOTIFICATION_UNKNOWN_CHANNEL` sur `chat`** — `@nodefony/security` n'est pas installé (une INFO l'a dit au démarrage) → l'installer
- **Discord ou Teams répond 400** — ils n'acceptent pas `{ text }` → envoyer la forme attendue dans `body`, telle quelle
- **Mattermost auto-hébergé refusé (`failed`)** — adresse d'un réseau privé → `chat.allowPrivate: true` sur l'adresse de configuration
- **le jeton du webhook apparaît dans un ticket** — l'adresse a été recopiée depuis la configuration → la régénérer côté messagerie ; le module, lui, ne l'écrit dans aucun journal

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` :

- `chatChannel.test.ts` — formes par messagerie, verdicts, adresse interne refusée, `allowPrivate`, adresse absente du journal

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Dans l'application](in-app.md) · [Notification poussée](web-push.md)

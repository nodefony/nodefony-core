---
title: "Service ou publicité — désinscrire en un clic"
navTitle: Désinscription
lang: fr
module: "@nodefony/notification"
topic: notification-unsubscribe
section: "Messages sortants"
audience: [developer]
tags: [notification, mail, unsubscribe, rfc8058, list-unsubscribe, consent]
order: 50
version: "doc"
status: draft
updated: 2026-12-09
source: "src/packages/@nodefony/notification/docs/unsubscribe.md"
---

# Service ou publicité — désinscrire en un clic

> Un message de service part toujours ; un message publicitaire porte la désinscription en un clic
> que Gmail et Yahoo exigent, et ne part jamais vers qui l'a refusé.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **Désinscription**

## 📖 Lexique

| Terme              | Ce que c'est                                                                      |
| ------------------ | --------------------------------------------------------------------------------- |
| `transactional`    | message de SERVICE (défaut) : il part toujours                                    |
| `promotional`      | message publicitaire : désinscription obligatoire, refus consultés avant le dépôt |
| `topic`            | sujet que le destinataire refuse (`newsletter`) ; `*` = tous                      |
| One-Click          | désinscription par un `POST` du serveur de la messagerie (RFC 8058)               |
| `List-Unsubscribe` | en-tête qui porte le lien de désinscription (RFC 2369)                            |

## La vision Nodefony — la nature d'un envoi décide de sa règle

Un « mot de passe oublié » et une lettre d'information ne suivent pas les mêmes règles. Le premier
doit **toujours** partir ; le second exige qu'on puisse le refuser en un clic — la loi le demande,
et Gmail comme Yahoo classent en indésirable l'expéditeur qui ne l'offre pas. Chaque envoi déclare
donc sa nature, et le module applique la règle qui va avec : l'application n'a pas à recoder la
désinscription (ADR-0031 N7, N8).

```ts
await this.notifications.sendTemplate(
  "mail",
  "newsletter",
  { to: user.email },
  {
    locale: user.locale,
    data: { month: "décembre" },
    purpose: "promotional", // défaut : "transactional"
    topic: "newsletter", // ce que le destinataire refuse ; défaut : "default"
  },
);
```

`purpose` et `topic` valent pour `send`, `notify` et `sendTemplate`. Sans `purpose`, un message est
de **service** (`transactional`) : aucun appel existant ne change de comportement.

Le lien est produit par `UnsubscribeLinks.ts#UnsubscribeLinks`, la route qui reçoit le clic par
`unsubscribeEndpoint.ts#handleUnsubscribe`.

## 🚀 Démarrage rapide

```bash
NF_NOTIFICATION_UNSUBSCRIBE_SECRET=<32 caractères au moins, le même sur tous les exemplaires>
NF_NOTIFICATION_PUBLIC_URL=https://app.example.org
```

```ts
import { Controller, controller, Post } from "@nodefony/framework";
// Type `this.notifications` ; dans une application, le ré-export de
// `INotificationConfigInput` par `nodefony.config.ts` suffit.
import type {} from "@nodefony/notification";

@controller("/newsletter")
export class DemoController extends Controller {
  @Post("")
  async send() {
    const messageId = await this.notifications.sendTemplate(
      "mail",
      "newsletter",
      { to: "ada@example.org" },
      { locale: "fr", purpose: "promotional", topic: "newsletter" },
    );
    return this.renderJson({ messageId });
  }
}
```

Ce qu'on observe : dans Mailpit, les en-têtes `List-Unsubscribe` et `List-Unsubscribe-Post`, et
le lien visible dans le corps. Il faut aussi une base (`drizzle` ou `mongoose`).

## Ce que le module fait d'un message promotionnel

- **Il consulte les refus AVANT de déposer** : un destinataire qui a refusé ce sujet — ou tous les
  sujets — n'est pas écrit (`NOTIFICATION_RECIPIENT_UNSUBSCRIBED`, qui nomme le canal et le sujet,
  jamais l'adresse). Un message de service, lui, part toujours.
- **Un seul destinataire**, ni `cc` ni `bcc` : le lien de désinscription désigne UNE adresse
  (RFC 8058 §3.1). Une chaîne qui en porte deux est refusée (`NOTIFICATION_PROMOTIONAL_RECIPIENT`).
- **Il pose les en-têtes** que lisent Gmail et Yahoo pour afficher leur bouton « Se désabonner » :

  ```text
  List-Unsubscribe: <https://app.example.org/notification/unsubscribe/…>
  List-Unsubscribe-Post: List-Unsubscribe=One-Click
  ```

  Avec `unsubscribe.mailto`, une adresse `mailto:` s'ajoute EN SECOND (RFC 2369 §2). Un en-tête
  `List-*` fourni par l'appelant est retiré : un seul champ de chaque.

- **Le lien est un jeton chiffré** (AES-256-GCM, clé `unsubscribe.secret`) : l'adresse n'y apparaît
  pas, il ne se forge pas, il n'expire pas, et l'envoi n'écrit rien en base pour le produire.
- **Une notification routée** qui contient un destinataire désinscrit est refusée entière, avant le
  premier dépôt.

## Le lien visible dans le corps

Google exige aussi un lien **visible dans le message**, pas seulement dans les en-têtes. Un gabarit
promotionnel le reçoit tout fait, sous `unsubscribeUrl` :

```html
<p><a href="<%= unsubscribeUrl %>">Ne plus recevoir cette lettre</a></p>
```

Un envoi sans gabarit le demande au service — `notifications.unsubscribeUrl(adresse, sujet)`
(`INotificationService.ts#INotificationService.unsubscribeUrl`) — et le place dans le texte comme
dans le HTML. Un message promotionnel dont ni le texte ni le HTML ne porte le lien part quand même,
avec un avertissement au journal.

## La route qui reçoit le clic

Le module monte la route `notification.unsubscribe` sur `<publicUrl><unsubscribe.path>/{jeton}`
(`unsubscribeEndpoint.ts#handleUnsubscribe`), dès que la clé est posée :

| Requête       | Réponse                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| `POST`        | enregistre le refus, `200`, **jamais de redirection** — c'est le clic du bouton de Gmail                |
| `GET`, `HEAD` | une page avec deux boutons, « ce sujet » ou « tous les messages », et n'enregistre **rien**             |
| jeton altéré  | `404`                                                                                                   |
| pas de base   | `503` avec `Retry-After`, y compris sur `GET` : la page ne promet pas un refus qu'elle ne tiendrait pas |

- **Le `POST` ne demande ni cookie, ni connexion, ni jeton CSRF** : le serveur de Gmail clique à
  la place du destinataire (RFC 8058 §3.1). Les corps `application/x-www-form-urlencoded` et
  `multipart/form-data` sont acceptés.
- **Le `GET` n'écrit jamais** : les antivirus et les aperçus de messagerie ouvrent les liens tout
  seuls — une désinscription au simple affichage désinscrirait des gens à leur insu.
- **La page n'a aucun script**, échappe toute valeur et répond `Cache-Control: no-store`,
  `Referrer-Policy: no-referrer` (le jeton est dans l'URL) et `X-Robots-Tag: noindex`.

## Les refus sont rangés en base

Un refus effacé au redémarrage ferait réécrire à quelqu'un qui a dit non : les refus vivent donc
dans une table, `delivery_unsubscribe`, à côté de la boîte d'envoi — la même pour SQLite,
PostgreSQL, MariaDB/MySQL et MongoDB. Un refus porte le canal, l'adresse, le sujet (`*` = tous),
son origine (`one-click`, `page`, `mailto`, `api`), le message dont le lien a été cliqué et sa date.
La comparaison est exacte, casse et accents compris, sur les quatre moteurs.

L'application lit et modifie les refus du courriel par `notifications.unsubscribes`
(`INotificationUnsubscribes.ts#INotificationUnsubscribes`) — un refus venu de ses propres
préférences, ou un nouveau consentement :

```ts
// La personne coche de nouveau « recevoir la lettre » dans son compte :
await this.notifications.unsubscribes.remove(user.email, "newsletter");
await this.notifications.unsubscribes.add(user.email, "*"); // « ne plus rien recevoir »
const refused = await this.notifications.unsubscribes.has(
  user.email,
  "newsletter",
);
```

`add` range un refus d'origine `api` ; `remove` retire le refus de CE sujet seulement — un refus
de tous les sujets (`*`) reste en place tant qu'on ne le retire pas lui-même, car c'est
l'application qui sait à quoi la personne consent ; `has` répond comme l'envoi, `*` compris.
L'adresse est normalisée comme au dépôt. La preuve du consentement, elle, reste dans le registre
d'inscription de l'application : le module ne garde qu'une liste de refus.

Il n'y a **pas de repli en mémoire** : sans base (`store: "memory"`), un envoi promotionnel est
refusé et le démarrage l'annonce.

## Ce qu'il faut pour envoyer de la publicité

| Prérequis                                                                      | Sans lui                                                                       |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `unsubscribe.secret`, 32 caractères au moins, le même sur tous les exemplaires | `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE`, qui nomme la cause                     |
| `publicUrl` en `https://`                                                      | idem — RFC 8058 exige un lien HTTPS                                            |
| une base (`drizzle` ou `mongoose`)                                             | idem, cause « aucune base »                                                    |
| une signature DKIM qui couvre les deux en-têtes                                | rien ne bloque ; le relais doit le faire, sinon [l'application signe](dkim.md) |

Dans tous les cas, **le démarrage n'est jamais refusé** et un message de service part toujours.
Changer la clé rend illisibles les liens des courriels déjà envoyés.

**Limite connue** : les refus sont consultés au dépôt. Un message différé (`delayMs`) ou repris
après un redémarrage n'est pas revérifié à la remise — sans conséquence tant que le délai reste
court devant les deux jours qu'accorde Yahoo.

## ⚠️ Pièges (symptôme → cause → correction)

- **`NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE`** — clé absente ou trop courte, `publicUrl` en http, ou aucune base → le message nomme la cause ; la corriger
- **`NOTIFICATION_RECIPIENT_UNSUBSCRIBED`** — normal : ce destinataire a refusé ce sujet → ne pas réessayer
- **des liens de désinscription anciens répondent 404** — la clé `unsubscribe.secret` a changé → garder la clé stable, la même sur toutes les instances
- **Gmail n'affiche pas son bouton « Se désabonner »** — la signature du relais ne couvre pas `List-Unsubscribe-Post` → faire signer l'application : [DKIM](dkim.md)

## 🧪 Tests

Dans `src/packages/@nodefony/notification/tests/` :

- `unsubscribe.test.ts` — jeton chiffré, `POST` sans cookie ni redirection, `GET` qui n'écrit rien, refus rangés, `*`, `503` sans base
- `mailPipelinedRefusal.test.ts`, `mailChannel.attack.test.ts` — en-têtes `List-*` posés et non forgeables
- registre des refus sur les quatre moteurs : bancs de contrat de `drizzle` et `mongoose`

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Gabarits](templates.md) · [DKIM](dkim.md) · [Courriel](mail.md)

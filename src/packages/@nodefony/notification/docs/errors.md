---
title: "Erreurs du module notification — codes et gestes"
navTitle: Erreurs
lang: fr
module: "@nodefony/notification"
topic: notification-errors
section: "Messages sortants"
audience: [developer]
tags: [notification, errors, codes]
order: 110
version: "doc"
status: draft
updated: 2026-12-09
source: "src/packages/@nodefony/notification/docs/errors.md"
---

# Erreurs du module notification — codes et gestes

> Chaque refus du module porte un code machine stable : ce tableau dit sa cause, la page de la
> brique dit le geste.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **Erreurs**

## 📖 Lexique

| Terme               | Ce que c'est                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `NotificationError` | erreur du module, qui porte un `code` machine (`NotificationError.ts#NotificationError`) |
| au dépôt            | refus levé par `send`, `notify` ou `sendTemplate` : rien n'est rangé                     |
| verdict             | issue d'une remise (`failed`, `retry`) : elle ne lève pas, elle part au journal          |

## Le modèle mental — refus au dépôt, verdict à la remise

Une faute de l'appelant se lève tout de suite, avec un code : le message n'est jamais rangé. Une
faute du réseau ou du destinataire devient un verdict de remise — réessai ou échec — journalisé
avec l'identifiant du message. Le moteur (`Notifier.ts#Notifier`) applique cette frontière pour
tous les canaux.

## 🚀 Démarrage rapide

```ts
import { NotificationError } from "@nodefony/notification";

export function describe(error: unknown): string {
  if (error instanceof NotificationError) {
    if (error.code === "NOTIFICATION_RECIPIENT_UNSUBSCRIBED")
      return "refusé par le destinataire";
    return `refus du module : ${error.code}`;
  }
  return "erreur inattendue";
}
```

## Les codes

Les refus naissent au plus près de leur règle : un courriel malformé dans `MailChannel.ts#checkMailMessage`, une pièce jointe dans `mailAttachments.ts#checkAttachments`, un sujet de désinscription dans `UnsubscribeLinks.ts#assertTopic`, un abonnement Web Push dans `WebPushChannel.ts#checkWebPushMessage`.

`NotificationError` porte un `code` machine :

| Code                                           | Cause                                                                                                                                                                             |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NOTIFICATION_UNKNOWN_CHANNEL`                 | canal non inscrit — rien n'est déposé                                                                                                                                             |
| `NOTIFICATION_CHANNEL_TAKEN`                   | deux canaux sous le même nom                                                                                                                                                      |
| `NOTIFICATION_INVALID_CHANNEL`                 | nom de canal hors de 1 à 32 caractères parmi lettres, chiffres, « . _ : - »                                                                                                       |
| `NOTIFICATION_INVALID_DELAY`                   | `delayMs` négatif ou non fini                                                                                                                                                     |
| `NOTIFICATION_INVALID_TIMEOUT`                 | `timeoutMs` de `sendAndWait` qui n’est pas un nombre fini, > 0 et < 2^31 — refusé avant tout dépôt                                                                                |
| `NOTIFICATION_TRANSACTION_WITHOUT_COMMIT_HOOK` | transaction sans `afterCommit`                                                                                                                                                    |
| `NOTIFICATION_NOT_STARTED`                     | envoi avant le démarrage du Kernel, ou après l'arrêt                                                                                                                              |
| `NOTIFICATION_STORE_UNAVAILABLE`               | rangement nommé introuvable, en production                                                                                                                                        |
| `NOTIFICATION_UNKNOWN_STORE`                   | `store` autre que `auto`, `memory`, `drizzle` ou `mongoose`                                                                                                                       |
| `NOTIFICATION_MAIL_URL`                        | `notification.mail.url` illisible (ni `smtp://` ni `smtps://`) — le message ne recopie jamais l’URL, qui porte le mot de passe                                                    |
| `NOTIFICATION_MAIL_INVALID`                    | courriel malformé (champ nommé) — rien n'est déposé                                                                                                                               |
| `NOTIFICATION_MAIL_HEADER_INJECTION`           | fin de ligne dans un en-tête — rien n'est déposé                                                                                                                                  |
| `NOTIFICATION_ATTACHMENT_TOO_MANY`             | plus de pièces que `mail.attachments.maxCount`                                                                                                                                    |
| `NOTIFICATION_ATTACHMENT_TOO_LARGE`            | octets en ligne au-delà de `mail.attachments.maxInlineBytes`                                                                                                                      |
| `NOTIFICATION_ATTACHMENT_SOURCE_UNKNOWN`       | `source` d'une pièce : lecteur non inscrit                                                                                                                                        |
| `NOTIFICATION_ATTACHMENT_SOURCE_TAKEN`         | deux lecteurs de pièces sous le même nom                                                                                                                                          |
| `NOTIFICATION_ATTACHMENT_KEY_REFUSED`          | clé du lecteur `disk` qui sort de sa racine                                                                                                                                       |
| `NOTIFICATION_TEMPLATE_NOT_FOUND`              | gabarit, module ou langue introuvable                                                                                                                                             |
| `NOTIFICATION_TEMPLATE_INVALID`                | fichier mal nommé, HTML sans texte, sujet sur plusieurs lignes, clé réservée dans `data`, variable absente ou syntaxe fautive (fichier et ligne nommés), `preview.json` illisible |
| `NOTIFICATION_PUBLIC_URL_MISSING`              | `link()` appelé sans `publicUrl` configurée                                                                                                                                       |
| `NOTIFICATION_LINK_INVALID`                    | chemin qui sortirait de l'origine configurée                                                                                                                                      |
| `NOTIFICATION_INLINER_UNAVAILABLE`             | le moteur qui recopie le CSS en ligne ne se charge pas sur cette plateforme                                                                                                       |
| `NOTIFICATION_INVALID_PURPOSE`                 | `purpose` autre que `transactional` ou `promotional`                                                                                                                              |
| `NOTIFICATION_INVALID_TOPIC`                   | sujet hors de 1 à 64 caractères parmi lettres, chiffres, « . _ : - », ou posé sur un message de service                                                                           |
| `NOTIFICATION_PROMOTIONAL_RECIPIENT`           | message promotionnel avec plus d'un destinataire, `cc` ou `bcc`                                                                                                                   |
| `NOTIFICATION_PROMOTIONAL_UNSUPPORTED`         | canal qui ne sait pas désigner son destinataire (`recipientOf` absent)                                                                                                            |
| `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE`         | publicité impossible : clé, `publicUrl` HTTPS ou base absente — la cause est nommée                                                                                               |
| `NOTIFICATION_RECIPIENT_UNSUBSCRIBED`          | destinataire qui a refusé ce sujet — rien n'est déposé                                                                                                                            |
| `NOTIFICATION_CHANNEL_UNAVAILABLE`             | `inApp` sans service temps réel (`@nodefony/realtime` absent) — rien n'est déposé                                                                                                 |
| `NOTIFICATION_INVALID_MESSAGE`                 | message `inApp`, `chat`, `sms` ou `mobilePush` malformé (canal et champ nommés, jamais l'adresse ni le numéro) — rien n'est déposé                                                |
| `NOTIFICATION_INVALID_DATA`                    | `data` (`inApp`, `mobilePush`) ou `body` (`chat`) qui n'est pas un objet JSON simple, ou trop gros sérialisé                                                                      |
| `NOTIFICATION_SMS_RECIPIENT_REFUSED`           | SMS vers un autre numéro que celui d'un fournisseur à destinataire fixe — le numéro n'est pas cité, rien n'est déposé                                                             |
| `NOTIFICATION_INVALID_PROVIDER`                | fournisseur SMS ou de poussée mobile mal déclaré (`name` vide, `fixedRecipient` hors E.164, `maxTextLength` non entier ≥ 1) — levé par le constructeur du canal                   |

## ⚠️ Pièges (symptôme → cause → correction)

- **un `NOTIFICATION_*` attrapé et réessayé en boucle** — un refus au dépôt est définitif pour ce message → corriger l'appel ; seuls les verdicts `retry` se réessaient, et le module le fait seul
- **une erreur sans code dans le journal** — exception levée par un canal pendant la remise → elle compte comme échec définitif, avec l'identifiant du message : corriger le canal

## 🧪 Tests

Chaque code est éprouvé dans la suite de sa brique :

- dépôt et file : `notifier.test.ts`, `notification.test.ts`
- courriel et pièces : `mailChannel.test.ts`, `mailAttachments.test.ts`
- gabarits et liens : `templateComposer.test.ts`, `sendTemplate.test.ts`
- désinscription : `unsubscribe.test.ts` ; canaux : `inAppChannel.test.ts`, `chatChannel.test.ts`, `webPushChannel.test.ts`, `providerChannels.test.ts`

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Garanties de livraison](delivery.md) · [Écrire un canal](custom-channel.md)

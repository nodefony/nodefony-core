---
title: "Courriel — le canal `mail` par SMTP"
navTitle: Courriel
lang: fr
module: "@nodefony/notification"
topic: notification-mail
section: "Messages sortants"
audience: [developer]
tags: [notification, mail, smtp, mailpit, attachments]
order: 10
version: "doc"
status: draft
updated: 2026-12-09
source: "src/packages/@nodefony/notification/docs/mail.md"
---

# Courriel — le canal `mail` par SMTP

> Envoyer un courriel par SMTP : un réglage pour inscrire le canal, Mailpit pour le voir en
> développement, un vrai fournisseur pour savoir s'il est accepté, des pièces jointes bornées.

📍 [Documentation](../../../../../docs/index.md) › [Notification](index.md) › **Courriel**

## 📖 Lexique

| Terme         | Ce que c'est                                                                                       |
| ------------- | -------------------------------------------------------------------------------------------------- |
| SMTP          | Simple Mail Transfer Protocol (RFC 5321) : le protocole qui remet un courriel à un serveur         |
| STARTTLS      | passage au chiffrement sur une connexion SMTP ouverte en clair (port 587, RFC 3207)                |
| `smtps://`    | SMTP chiffré dès la connexion (port 465)                                                           |
| Mailpit       | faux serveur SMTP de développement : il accepte tout et montre chaque message comme une messagerie |
| `Message-ID`  | identifiant d'un courriel (RFC 5322) ; ici dérivé de l'identifiant stable du message               |
| pièce par clé | pièce jointe désignée par `{ source, key }`, relue au moment de l'envoi au lieu d'être recopiée    |

## La vision Nodefony — un canal qui ne remet qu'un message

Le canal courriel (`MailChannel.ts#MailChannel`) ne porte QUE la remise : la file, les réessais,
le rangement en base et la reprise sont au module, pour tous les canaux. Il ne charge
`nodemailer` qu'au premier envoi, refuse au dépôt ce qui ne partirait pas (`MailChannel.ts#checkMailMessage`),
et classe chaque réponse du serveur en réessai ou en échec (`MailChannel.ts#classifyMailError`).

## 🚀 Démarrage rapide

Mailpit reçoit tout en développement :

```bash
docker run -d --name mailpit -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 axllent/mailpit
NF_NOTIFICATION_MAIL_URL=smtp://127.0.0.1:1025
NF_NOTIFICATION_MAIL_FROM="Mon application <noreply@example.org>"
```

```ts
import { Controller, controller, Post } from "@nodefony/framework";
// Type `this.notifications` ; dans une application, le ré-export de
// `INotificationConfigInput` par `nodefony.config.ts` suffit.
import type {} from "@nodefony/notification";

@controller("/welcome")
export class DemoController extends Controller {
  @Post("")
  async send() {
    const messageId = await this.notifications.send("mail", {
      to: "ada@example.org",
      subject: "Bienvenue",
      text: "Votre compte est ouvert.",
    });
    return this.renderJson({ messageId });
  }
}
```

Ce qu'on observe : l'identifiant du message dans la réponse, et le courriel dans la boîte de
Mailpit, `http://localhost:8025`.

## Le canal

| Clé                      | Variable                      | Rôle                                                                                  |
| ------------------------ | ----------------------------- | ------------------------------------------------------------------------------------- |
| `notification.mail.url`  | `NF_NOTIFICATION_MAIL_URL`    | `smtp://…:587` (STARTTLS si proposé) ou `smtps://…:465` ; secrète, jamais journalisée |
| `notification.mail.from` | `NF_NOTIFICATION_MAIL_FROM`   | expéditeur par défaut, quand le message n'en donne pas                                |
| `notification.mail.dkim` | `NF_NOTIFICATION_MAIL_DKIM_*` | signature DKIM par l'application — voir [Signer en DKIM](dkim.md)                     |

- **Sans `url`, le canal n'est pas inscrit** — le démarrage le dit, et `send("mail", …)` refuse
  nommément. Aucune application n'écrit à une vraie adresse sans l'avoir configuré.
- **`nodemailer` se charge au premier envoi** (`MailChannel.ts#nodemailerTransport`) : une
  application qui n'envoie pas de courriel ne le charge pas.
- **Le `Message-ID` dérive de l'identifiant stable** : `<identifiant@domaine-de-l'expéditeur>`,
  le même à chaque essai — un serveur qui a déjà reçu le message le reconnaît.
- **Un en-tête ne porte aucune fin de ligne** : un sujet, une adresse ou un `replyTo` qui en
  contient est refusé AU DÉPÔT (`NOTIFICATION_MAIL_HEADER_INJECTION`), jamais réécrit en silence.
- **Réessai** : une réponse 4xx du serveur et une coupure réseau (`ECONNECTION`, `ETIMEDOUT`,
  `EDNS`, `ESOCKET`) se réessaient ; un refus 5xx, des identifiants refusés ou un échec TLS non.
- **La requête de l'URL ne passe pas devant les gardes** : `debug`, `logger`, `transactionLog`
  (journal du contenu), `sendmail`, `streamTransport`, `jsonTransport`, `SES` (autre transport),
  `disableFileAccess`, `disableUrlAccess` sont retirées, avec un avertissement. `pool=true` et
  les options `tls.*` restent.
- **Des identifiants sur `smtp://` imposent le chiffrement** : `requireTLS=true` est posé si
  l'URL ne le règle pas — sinon un tiers qui retire STARTTLS de la réponse du serveur
  (RFC 3207 §6) recevrait le mot de passe en clair. `requireTLS=false` ou
  `tls.rejectUnauthorized=false` écrits dans l'URL (`no`, `off` et `0` se lisent pareil) sont
  gardés, mais avertis au démarrage. Une valeur illisible garde le chiffrement.
  Sans identifiants (Mailpit), rien n'est imposé.
- **Le journal ne porte que des codes** : identifiant du message, code `nodemailer`, code SMTP —
  jamais une adresse, un corps ni la réponse du serveur.

En développement, Mailpit reçoit tout, et le montre comme une messagerie :

```bash
docker run -d --name mailpit -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 axllent/mailpit
```

`NF_NOTIFICATION_MAIL_URL=smtp://127.0.0.1:1025`, boîte sur `http://localhost:8025`. Relié à un
SpamAssassin (`spamd`), Mailpit donne à chaque message reçu son score anti-spam (onglet
« Spam », API `/api/v1/message/<id>/sa-check`), avec les règles qu'il déclenche. Mailpit
marche sans lui ; seul le score manque. Il n'applique que ses règles locales (structure MIME,
HTML, contraste, mots du sujet) : la réputation de l'IP et des adresses se juge au serveur du
destinataire.

## Essayer avec un vrai compte SMTP

Mailpit accepte tout : seul un vrai fournisseur dit si le message est **accepté**. Poser son
compte dans le `.env` du poste, jamais commité :

```sh
# Port 465 chiffré d'emblée (587 + STARTTLS sinon). Dans l'identifiant
# ET le mot de passe, @ : / % s'écrivent %40 %3A %2F %25.
NF_NOTIFICATION_MAIL_URL='smtps://login%40example.org:mot-de-passe@smtp.example.org:465'
NF_NOTIFICATION_MAIL_FROM='Mon application <login@example.org>'
```

Puis envoyer UN essai, à une adresse qu'on lit soi-même :

```bash
npx nodefony notification:send --to moi@example.org --template welcome
```

Sortie `0` = le serveur a répondu `250`. Un fournisseur grand public refuse tout autre
expéditeur que le compte de l'URL. Pour comparer le rendu, envoyer le même gabarit à Mailpit et
ouvrir les deux. Un test automatique n'envoie jamais vers une vraie boîte : il passe par Mailpit
ou `MemoryChannel`.

## Pièces jointes

Une pièce se donne de deux façons (ADR-0031 N13), toujours **à l'appel** — `send` ou
`sendTemplate`, jamais dans un gabarit, qui ne sait pas quel fichier est la facture 1042 :

```ts
await this.notifications.sendTemplate(
  "mail",
  "invoice",
  {
    to: client.email,
    attachments: [
      // Par ses OCTETS : la petite pièce produite à la volée (256 Kio en tout par message).
      {
        filename: "Facture été n°1042.pdf",
        content: pdf,
        contentType: "application/pdf",
      },
      // Par une CLÉ, relue AU MOMENT de l'envoi : rien n'est recopié dans la boîte d'envoi.
      {
        filename: "Conditions générales.pdf",
        source: "disk",
        key: "cgv/2026.pdf",
      },
    ],
  },
  { locale: client.locale, data: { invoice } },
);
```

- **`content`** — un `Uint8Array` (un `Buffer` en est un) ou une chaîne, encodée en UTF-8
  (relevé CSV, invitation `text/calendar; method=REQUEST`). Ces octets attendent avec le message,
  en mémoire et en base : le pire cas en RAM d'un pod est `maxQueue × maxInlineBytes`
  (1000 × 256 Kio). Au-delà, passer par une clé.
- **`{ source, key }`** — un lecteur inscrit relit la pièce à chaque essai, depuis n'importe quel
  pod. Absente → le message échoue en la nommant (pas de réessai sans fin) ; stockage en panne →
  réessai. Le module livre le lecteur **`disk`**, inscrit quand
  `notification.mail.attachments.root` est posé : la clé est un chemin relatif à cette racine,
  refusé au dépôt s'il en sort (`../`, chemin absolu), et un lien symbolique qui en sort se lit
  comme une pièce absente. Pour un dossier partagé entre pods, un volume monté partout (NFS).
- **`filename`** obligatoire, accents permis (encodé selon RFC 2231 par `nodemailer`) ; refusé
  s'il porte un caractère de contrôle, `/` ou `\`, ou dépasse 255 octets. **`contentType`**
  facultatif (déduit de l'extension), syntaxe RFC 2045 vérifiée. **`cid`** pour une image
  intégrée au HTML (`<img src="cid:logo@app">`). Une partie citée **deux fois** est acceptée,
  mais le dépôt journalise un avertissement qui nomme l'identifiant : Apple Mail y perd les
  dimensions demandées. Le remède : une partie par image (mêmes octets, `cid` distincts), et la
  taille posée aussi en CSS.
- **Bornes** : 20 pièces, 13 Mio au total références comprises — 18,65 Mo une fois encodés, sous
  les 20 Mo qu'Outlook accepte. Un gros média part en **lien**, jamais en pièce jointe.

Un lecteur pour S3, MinIO ou une base s'écrit avec le SDK de l'application — le module n'en
dépend pas. Il vérifie la taille AVANT de lire et ne rend jamais plus de `maxBytes + 1` octets :

```ts
import type { IAttachmentSource } from "@nodefony/notification";

declare module "@nodefony/notification" {
  interface IAttachmentSourceRegistry {
    invoices: string; // nom du lecteur → type de ses clés
  }
}

const invoices = {
  name: "invoices" as const,
  async read(key, { maxBytes }) {
    const head = await s3
      .send(new HeadObjectCommand({ Bucket, Key: key }))
      .catch(() => null);
    if (head === null) return null; // absente → échec définitif
    if ((head.ContentLength ?? 0) > maxBytes)
      return new Uint8Array(maxBytes + 1); // trop grosse
    const object = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
    return (await object.Body?.transformToByteArray()) ?? null; // exception → réessai
  },
} satisfies IAttachmentSource;
// Au démarrage du module qui l'apporte, avant le premier envoi :
notifications.registerAttachmentSource(invoices);
```

**Ce que le module ne filtre pas** : le type. Aucune liste blanche ne protège la délivrabilité —
un relais accepte, puis le destinataire rejette par un rebond. Gmail et Outlook refusent les
exécutables et les scripts (`.exe`, `.bat`, `.cmd`, `.com`, `.js`, `.vbs`, `.ps1`, `.jar`,
`.msi`, `.scr`…), **y compris dans une archive** : consulter leurs listes à jour avant d'envoyer
autre chose qu'un document.

## ⚠️ Pièges (symptôme → cause → correction)

- **`send("mail", …)` refusé, `NOTIFICATION_UNKNOWN_CHANNEL`** — aucune `NF_NOTIFICATION_MAIL_URL` : le canal n'est pas inscrit, et le démarrage l'a dit → poser la variable dans le `.env` du poste (Mailpit) ou de la plateforme
- **Mailpit reçoit, le vrai fournisseur refuse** — Mailpit accepte tout ; un fournisseur grand public refuse tout expéditeur autre que le compte de l'URL → aligner `NF_NOTIFICATION_MAIL_FROM` sur le compte, puis `notification:send` vers une boîte qu'on lit
- **un mot de passe avec `@` ou `:` casse l'URL** — l'identifiant et le mot de passe sont des parties d'URL → écrire `%40`, `%3A`, `%2F`, `%25`
- **`notification:send` répond « unknown command »** — le module vient d'être déclaré, et la ligne de commande lit l'application bâtie avant cet ajout → `npm run build` (ou `npm run dev`), puis relancer
- **une pièce volumineuse fait gonfler la mémoire du pod** — les octets d'une pièce `content` attendent avec le message, en mémoire et en base → au-delà de quelques dizaines de Kio, passer par une clé (`{ source, key }`)

## 🧪 Tests

Les suites vivent dans `src/packages/@nodefony/notification/tests/` :

- `mailChannel.test.ts` — inscription, `Message-ID`, en-têtes, verdicts SMTP, gardes de l'URL
- `mailChannel.attack.test.ts` — injection d'en-tête, requête d'URL hostile, journal sans secret
- `mailPipelinedRefusal.test.ts` — un refus du serveur au milieu d'un envoi pipeliné
- `mailAttachments.test.ts` — bornes, lecteur `disk`, sortie de racine refusée
- `mailpit.test.ts` — remise réelle à Mailpit (décor docker)
- `realSmtp.test.ts` — un vrai fournisseur, seulement à la demande (`NF_RUN_REAL_SMTP=1`)

## 🔗 Pour aller plus loin

- ⬆️ **Retour au hub** : [Notification — vue d'ensemble](index.md) · [Toute la documentation](../../../../../docs/index.md)
- 🧭 **Pages sœurs** : [Gabarits](templates.md) · [DKIM](dkim.md) · [Garanties de livraison](delivery.md)

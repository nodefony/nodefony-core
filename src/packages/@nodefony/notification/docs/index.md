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
vivent dans l'[ADR-0031](../../../../../docs/adr/0031-messages-sortants.md) (N2 à N4, N7 et N8 pour la
désinscription, N9 pour les canaux livrés, N13 pour les pièces jointes).

Canaux livrés : `mail` (SMTP), `inApp` (dans l'application ouverte, par le temps réel), `chat`
(webhook entrant d'une messagerie d'équipe) et `webPush` (notification du navigateur, application
fermée).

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

Le canal courriel est livré par le module : une variable suffit à l'inscrire.

```bash
NF_NOTIFICATION_MAIL_URL=smtp://user:pass@smtp.example.org:587
NF_NOTIFICATION_MAIL_FROM="Mon application <noreply@example.org>"
```

Le module se déclare dans `nodefony.config.ts`, avec le ré-export de ses types — c'est lui
qui type `use()` et `this.notifications` dans toute l'application, sans import dans les
contrôleurs :

```ts
import { defineConfig, use } from "nodefony";

export type { INotificationConfigInput } from "@nodefony/notification";

export default defineConfig(() => ({
  modules: [use("@nodefony/notification", {})],
}));
```

Dans un contrôleur, le service est `this.notifications` :

```ts
import { Controller, controller, Post } from "@nodefony/framework";

@controller("/welcome")
export class WelcomeController extends Controller {
  @Post("")
  async send() {
    const messageId = await this.notifications.send("mail", {
      to: "a@example.org",
      subject: "Bienvenue",
      text: "Votre compte est ouvert.",
    });
    return this.renderJson({ messageId });
  }
}
```

Un canal apporté par l'application s'ajoute au registre, qui associe le NOM du canal au type de
son message — `send("sms", …)` refuse alors à la compilation ce qui n'est pas un SMS :

```ts
import type {
  INotificationChannel,
  INotificationService,
} from "@nodefony/notification";

interface ISms {
  to: string;
  text: string;
}

declare module "@nodefony/notification" {
  interface INotificationChannelRegistry {
    sms: ISms;
  }
}

// Le canal complet (fournisseur, identifiant du message) : section « Écrire un canal ».
class SmsChannel implements INotificationChannel<ISms> {
  readonly name = "sms"; // le nom, en type littéral, relie le canal au registre
  async deliver(): Promise<"sent"> {
    return "sent";
  }
}

export function addSms(notifications: INotificationService): void {
  notifications.registerChannel(new SmsChannel());
}
```

⚠️ Le fichier qui porte le `declare module` doit contenir un `import` ou un `export`. Sans eux,
TypeScript ne COMPLÈTE pas le paquet : il le REMPLACE par cette seule déclaration, et
`NotificationService`, `MailChannel` et les autres exports « n'existent plus » (TS2305).

Un canal s'inscrit **avant `onReady`** (au démarrage du module qui l'apporte) : la reprise des
messages rangés ne relit que les canaux inscrits.

## Canal courriel (`mail`)

| Clé                      | Variable                      | Rôle                                                                                  |
| ------------------------ | ----------------------------- | ------------------------------------------------------------------------------------- |
| `notification.mail.url`  | `NF_NOTIFICATION_MAIL_URL`    | `smtp://…:587` (STARTTLS si proposé) ou `smtps://…:465` ; secrète, jamais journalisée |
| `notification.mail.from` | `NF_NOTIFICATION_MAIL_FROM`   | expéditeur par défaut, quand le message n'en donne pas                                |
| `notification.mail.dkim` | `NF_NOTIFICATION_MAIL_DKIM_*` | signature DKIM par l'application — voir [Signer en DKIM](#signer-en-dkim)             |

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
  `tls.rejectUnauthorized=false` écrits dans l'URL sont gardés, mais avertis au démarrage.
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

### Essayer avec un vrai compte SMTP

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

### Signer en DKIM

DKIM (RFC 6376) est un cachet de cire : l'application signe chaque message avec une clé privée, et
le serveur du destinataire vérifie le cachet avec la clé publique que le domaine publie dans son
DNS. Un message signé prouve qu'il vient du domaine et qu'il n'a pas été modifié en route.

**Qui doit signer ?** D'ordinaire, le relais SMTP. Mais la désinscription en un clic exige une
signature qui couvre **à la fois** `List-Unsubscribe` et `List-Unsubscribe-Post` (RFC 8058 §4), et
beaucoup de relais ne signent que le premier — constaté chez Free : `h=List-Unsubscribe:From:To:…`,
sans `-Post`. Lire le `h=` de la signature du relais dans un message reçu ; s'il manque un des deux
en-têtes, l'application signe elle-même :

```bash
NF_NOTIFICATION_MAIL_DKIM_DOMAIN=example.org
NF_NOTIFICATION_MAIL_DKIM_SELECTOR=app2026
NF_NOTIFICATION_MAIL_DKIM_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIIEv…\n-----END PRIVATE KEY-----"
```

La clé privée est un **secret** (jamais journalisée) ; les `\n` écrits en toutes lettres sont
acceptés, pour un PEM tenu sur une ligne. Les trois réglages vont ensemble : un seul posé, et le
démarrage le dit.

**Créer la paire de clés et publier la clé publique :**

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out dkim-private.pem
openssl pkey -in dkim-private.pem -pubout -outform DER | base64 | tr -d '\n'
```

La seconde commande rend la clé publique, à publier dans la zone DNS du domaine :

| Nom (sous-domaine)   | Type | Valeur                                      |
| -------------------- | ---- | ------------------------------------------- |
| `app2026._domainkey` | TXT  | `"v=DKIM1; k=rsa; p=<clé publique base64>"` |

- **Le nom court** : beaucoup de consoles ajoutent seules le domaine — écrire
  `app2026._domainkey.example.org` publie alors `app2026._domainkey.example.org.example.org`.
- **Une chaîne TXT fait 255 caractères au plus** ; une clé 2048 bits en fait environ 410. Si la
  console ne coupe pas d'elle-même, écrire deux chaînes entre guillemets, séparées par une espace :
  le destinataire les recolle (RFC 6376 §3.6.2.2).
- **Un joker (`*`) du domaine masque le nom** tant que l'enregistrement n'est pas actif : une
  réponse `CNAME` au lieu du TXT dit que la zone servie n'a pas changé (version de zone non
  activée, nom mal saisi).
- **Vérifier sur un résolveur public**, pas celui du poste, qui garde l'ancienne réponse jusqu'à
  24 h : `dig +short TXT app2026._domainkey.example.org @8.8.8.8`.

**Ce que le module contrôle au démarrage** (`MailChannel.ts#readDkimSigning`) — parce que
`nodemailer`, lui, avale une clé illisible et envoie le message **non signé, sans erreur** :

- une clé RSA lisible : `nodemailer` ne signe qu'en `rsa-sha256`, une clé Ed25519 est refusée ;
- 1024 bits au moins (RFC 8301), un avertissement sous 2048 ;
- clé refusée ou réglage incomplet : une ERROR qui nomme la cause, et le canal part **non
  signé** — le démarrage n'est jamais refusé, et un courriel de service part toujours.

La liste des en-têtes signés est fixée par le module (`MailChannel.ts#DKIM_SIGNED_HEADERS`), pas
héritée de `nodemailer` : `List-Unsubscribe` et `List-Unsubscribe-Post` en font toujours partie.
Seuls ceux que le message porte entrent dans le `h=`.

**Vérifier chez un vrai destinataire** : Gmail, menu ⋮ → « Afficher l'original », ligne
`DKIM: 'PASS' avec le domaine example.org`. L'en-tête `Authentication-Results` porte
`dkim=pass header.d=example.org header.s=app2026`.

**DMARC** ne compte cette signature que si le domaine signé est celui de l'expéditeur (`From:`) :
on dit qu'il est _aligné_ (RFC 9989, qui remplace RFC 7489). Signer `example.org` un message `From:
…@example.org` ; un relais grand public qui impose son propre expéditeur ne le permet pas.

### Pièces jointes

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

## Composer depuis un gabarit traduit

Un message s'écrit une fois par langue, en fichiers [Eta](https://eta.js.org), et part en une
ligne — depuis un contrôleur, `this.notifications` est le service :

```ts
await this.notifications.sendTemplate(
  "mail",
  "welcome",
  { to: user.email },
  { locale: user.locale, data: { name: user.name } },
);
```

`compose(gabarit, { locale, data })` rend seulement `{ subject, text, html }`, pour un canal qui
les assemble autrement.

### Partir d'un gabarit généré

Le générateur pose un courriel complet, déjà traduit et déjà contrôlé :

```bash
npx nodefony create notification order-shipped --kind shipping --dry-run   # ce qui serait écrit
npx nodefony create notification order-shipped --kind shipping
npx nodefony create notification monthly --kind report --module ops         # dans un module
```

Il écrit `nodefony/notifications/<nom>/` (sujet, texte et HTML en `fr` et en `en`, plus
`preview.json`) et `tests/<Nom>Notification.test.ts`, qui compose chaque langue avec ces données
et la passe au [contrôle hors ligne](#contrôler-un-courriel-hors-ligne). L'application doit
déclarer `@nodefony/notification` : sans lui, la commande refuse et nomme l'installation. Sans
`--kind`, un nom qui est une famille la désigne (`create notification receipt`) ; sinon c'est
`welcome`.

| Famille (`--kind`) | Pour                                                 | Composants                                   | Nature    |
| ------------------ | ---------------------------------------------------- | -------------------------------------------- | --------- |
| `welcome`          | accueillir après l'inscription                       | hero, étapes, colonnes, bouton               | service   |
| `verify-email`     | confirmer une adresse                                | bouton, lien en clair, durée de validité     | service   |
| `reset-password`   | réinitialiser un mot de passe (variante sans compte) | bouton, lien en clair, alerte                | service   |
| `login-code`       | se connecter par code ou lien magique                | code à usage unique, lien en clair           | service   |
| `security-alert`   | signaler une connexion ou un changement              | alerte, faits, bouton                        | service   |
| `invitation`       | inviter dans un espace                               | avatar, citation, bouton                     | service   |
| `activity`         | commentaire, mention, approbation                    | avatar, citation, bouton                     | service   |
| `receipt`          | facture ou reçu                                      | montants, fichier joint, pastilles, mentions | service   |
| `payment-failed`   | prélèvement échoué                                   | alerte, faits, bouton                        | service   |
| `shipping`         | suivi de livraison                                   | étapes, faits                                | service   |
| `report`           | rapport chiffré périodique                           | chiffres clés, barres, tableau, plage        | service   |
| `newsletter`       | lettre d'information                                 | image, vidéo, colonnes, galerie              | publicité |

- **Les fichiers sont copiés, pas rendus** : ce sont les gabarits exacts que le dépôt du framework
  compose et contrôle dans chaque langue.
- **`preview.json` est commun aux langues** : des données neutres (montants en centimes, dates
  ISO, codes), que le gabarit met en forme par `Intl` selon `locale`. Le texte qui change d'une
  langue à l'autre vit dans le gabarit, ou dans les données sous une clé par langue
  (`content.fr`, `content.en` de `newsletter`).
- **Une date sans heure** s'affiche en `timeZone: "UTC"`, sinon elle recule d'un jour à l'ouest
  de Greenwich ; une heure s'affiche dans le fuseau du destinataire (`timeZone` des données).
- **`newsletter` est publicitaire** : elle s'envoie avec `purpose: "promotional"` et un `topic`, et
  porte `unsubscribeUrl` dans le texte et le HTML — voir [Service ou
  publicité](#service-ou-publicité--désinscrire-en-un-clic). Ses images sont à poser dans
  `public/` de l'application.

### Où vivent les gabarits

Dans le module qui envoie — l'application est un module :

```
nodefony/notifications/
├── _layout.html.eta            ← facultatif : remplace la mise en page par défaut
├── _layout.text.eta            ← facultatif : signature du texte, par exemple
├── _layout.css                 ← facultatif : feuille de TOUS les courriels (vos couleurs)
├── welcome/                    ← sendTemplate(…, "welcome", …)
│   ├── style.css               ← facultatif : feuille de ce gabarit, toutes langues
│   ├── en.subject.eta
│   ├── en.text.eta
│   ├── en.html.eta             ← facultatif ; exige en.text.eta
│   └── fr.subject.eta …
└── security/password-reset/    ← remplace « security:password-reset », langue par langue
```

- **`"nom"`** désigne un gabarit de l'application ; **`"module:nom"`** celui d'un module, que
  l'application remplace **langue par langue** en posant `nodefony/notifications/<module>/<nom>/`.
- **La langue** suit RFC 4647 (`lookup`) : `de-CH` prend `de` ; une liste de préférences est
  essayée dans l'ordre ; une langue absente ou illisible retombe sur la langue de l'application
  (`locale` de `nodefony.config.ts`). Rien ne convient → `NOTIFICATION_TEMPLATE_NOT_FOUND`.
- **Dans le gabarit** : les valeurs de `data`, plus `locale`, `dir` (`ltr`/`rtl`) et
  `link("/chemin")`. Ces noms sont réservés, comme `subject`, `body`, `css` et `width` (lus
  par le layout).
- **Le style s'écrit en CSS, avec des classes** — comme une page web. Au rendu, le composeur
  recopie chaque règle dans l'attribut `style` des éléments qu'elle vise : c'est la seule forme
  que lisent Gmail (compte non Google) et Outlook classique. Les `@media` restent dans
  `<style>` : thème sombre et écran étroit, pour Apple Mail et Outlook récent. Ordre de la
  cascade : le layout, puis `_layout.css` de l'application, puis `style.css` du gabarit.
  - **Thème sombre** : `@media (prefers-color-scheme: dark) { .ma-boite { background-color: #111 !important; } }`
    — `!important`, sinon le style recopié en ligne l'emporte.
  - **Un raccourci ne remplace pas ses côtés** : le moteur fusionne propriété par propriété ;
    pour annuler le `border-top` du layout, écrire `border-top: 0`, pas seulement `border: 0`.
  - **`var(--x)`** est remplacé par sa valeur (Gmail et Outlook ne le lisent pas) ; pas dans un
    `@media`, où une valeur s'écrit en clair.
  - **Classes du layout** à surcharge sombre, prêtes à l'emploi : `nf-soft` (boîte), `nf-line`
    (bordure), `nf-code`, `nf-accent` (bandeau), `nf-muted`, `nf-button`, `nf-col` (colonne
    étirée sur téléphone).
- **Largeur** : 600 px par défaut ; `<% layout("@layout", { width: 960 }) %>` pour une lettre
  d'information. Les colonnes côte à côte s'écrivent en `inline-block` à `max-width` (elles se
  replient seules), doublées d'une table dans `<!--[if mso]>` pour Outlook classique — gabarit
  d'exemple : `tests/fixtures/notifications/showcase/`.
- **Images** : hébergées, par adresse absolue — `<img src="<%= link("/logo.png") %>" alt="…"
width="…" height="…">`, fichier dans `public/` de l'application. En PNG ou JPEG : Gmail et
  Outlook n'affichent pas le SVG. Jamais d'image en `data:` (refusée par Gmail), jamais de texte
  porté par une image seule (un filtre antispam le lit comme de l'obscurcissement).
- **Échappement** : `<%= x %>` échappe dans le HTML, jamais dans le sujet ni le texte ;
  `<%~ x %>` n'échappe nulle part.
- **Production** : les gabarits compilés sont gardés ; ailleurs ils sont relus à chaque envoi.
- **Une erreur de gabarit** (variable absente, syntaxe) lève `NOTIFICATION_TEMPLATE_INVALID`
  avec le fichier fautif et la ligne désignée, à l'envoi comme dans l'aperçu.

### Voir un gabarit avant de l'envoyer

En **développement**, `/nodefony/notification/preview` liste les gabarits de l'application et
des modules ; chacun s'ouvre sur sa page d'aperçu :

```
/nodefony/notification/preview/welcome?locale=fr&theme=dark
/nodefony/notification/preview/security:password-reset?locale=en
```

- **Ce qui s'affiche est ce qui part** : l'aperçu appelle `compose`. Sujet en tête, HTML dans un
  cadre isolé (`sandbox` : aucun script du gabarit ne s'exécute), version texte à côté.
- **`theme`** (`light`, `dark`, absent = celui du système) impose le thème au cadre : ses
  `@media (prefers-color-scheme: dark)` s'appliquent comme chez le destinataire. **`locale`** suit
  la règle de l'envoi.
- **Données d'exemple** : `preview.json`, posé à côté des fichiers du gabarit, est un objet passé
  en `data` :

  ```json
  { "name": "Ada" }
  ```

  Sans lui, `data` est vide : une variable que le gabarit lit s'affiche comme une erreur — code,
  fichier, ligne — plutôt que de se masquer. Pour un gabarit de module, celui du dossier de
  l'application passe devant celui du module.

- **Jamais hors développement** : la route n'est pas montée, elle répond 404. Rendre un gabarit
  avec des données choisies par le visiteur, au nom de votre domaine, ferait de la page une
  machine à courriels d'hameçonnage. Une zone du pare-feu qui protège `/nodefony` protège aussi
  l'aperçu.
- **Contrôle hors ligne** : un bandeau en tête de page donne les défauts du courriel affiché — le
  même contrôle que la commande ci-dessous.

### Envoyer un essai depuis la ligne de commande

`notification:send` envoie un courriel et dit s'il est parti — pour vérifier un fournisseur ou
recevoir un gabarit dans une vraie boîte (Mailpit en développement) :

```bash
npx nodefony notification:send --to ada@example.org --template welcome --locale fr
npx nodefony notification:send --to ada@example.org --template welcome --data '{"name":"Ada"}'
npx nodefony notification:send --to ada@example.org --subject "Essai" --text "Le fournisseur répond."
```

- **Sans `--data`**, le gabarit part avec son `preview.json` : le courriel que l'aperçu
  montre. La commande affiche le fichier lu, pour qu'un envoi aux valeurs d'exemple ne passe pas
  pour un vrai.
- **Le canal courriel doit exister** : `NF_NOTIFICATION_MAIL_URL` posée, sinon la commande le dit.
- **Code de sortie** : `0` remis, `1` échec ou refus, `75` encore en route mais rangé en base
  (une instance le remettra : ne pas le renvoyer).
- Dans le terminal de développement : `/nodefony notification:send …`.

### Contrôler un courriel hors ligne

Savoir si un courriel s'affichera chez Gmail, Outlook ou Orange ne demande ni Docker ni envoi :

```bash
npx nodefony notification:check                     # tous les gabarits, toutes leurs langues
npx nodefony notification:check welcome --locale fr # un gabarit, une langue
npx nodefony notification:check --json              # pour un script ou une CI
```

Chaque gabarit est rendu avec son `preview.json`, comme dans l'aperçu, puis confronté aux données
de [caniemail.com](https://www.caniemail.com) sur **48 messageries**, toutes versions comprises.
La commande sort en **1** au premier défaut, ou si un gabarit ne se rend pas : c'est une barrière
de CI. Elle n'ouvre ni base ni port.

Dans le code, le même contrôle est une fonction pure, qui ne lève rien
(`checkEmail.ts#checkEmail`) :

```ts
import { checkEmail } from "@nodefony/notification";

const message = await this.notifications.compose("welcome", {
  data: { name: "Ada" },
});
const verdicts = checkEmail(message); // [] = rien à redire
```

| Code                   | Ce qui est reproché                                                                      |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| `unsupported-feature`  | une propriété CSS ou un élément HTML ignoré par au moins une messagerie                  |
| `unknown-property`     | une propriété que les données ne couvrent pas : à éprouver dans Mailpit                  |
| `non-hex-color`        | une couleur écrite par une fonction : Gmail retire toute la feuille sur `rgb(0 0 0 / 1)` |
| `glued-important`      | `!important` collé à sa valeur : Orange supprime la déclaration                          |
| `style-too-large`      | `<style>` de 16 Ko ou plus : Gmail sur ordinateur le jette                               |
| `message-too-large`    | HTML de 102 Ko ou plus : Gmail le tronque                                                |
| `forbidden-element`    | `<svg>`, `<video>`, `<audio>`, `<script>`                                                |
| `embedded-image`       | une image en base64 : bloquée par Gmail et Outlook                                       |
| `image-attributes`     | une image sans `alt`, `width` ou `height`                                                |
| `centred-table-margin` | une table centrée par `align` qui porte une marge latérale : le centrage saute           |
| `relative-link`        | un lien ou une image à adresse relative — `link("/chemin")` construit l'absolue          |
| `title-mismatch`       | le `<title>` du HTML diffère du sujet                                                    |
| `missing-text`         | un HTML sans partie texte                                                                |

Les propriétés se lisent dans la CSS **rendue**, styles recopiés en ligne compris — jamais dans
une liste écrite à la main. Une couleur nommée (`white`, `transparent`) n'est pas reprochée : seule
une fonction de couleur fait retirer la feuille. Le contenu d'un commentaire conditionnel d'Outlook
(`<!--[if mso]>`) n'est pas relevé : seul Outlook le lit.

**Une fonction ignorée sans conséquence se déclare.** Ignorer une propriété n'est pas toujours
grave : sans `border-radius`, les coins restent carrés. La mise en page du module déclare les
siennes (`EMAIL_DEGRADATIONS`, exportée) ; l'application ajoute les siennes, sous le nom que
donne le verdict (`feature`) et avec la raison :

```ts
use("@nodefony/notification", {
  check: {
    degradations: {
      ":hover": "le survol change la couleur du bouton ; sans lui, le bouton reste lisible",
      "system-ui, ui-serif, ui-sans-serif, ui-rounded, ui-monospace":
        "Outlook Windows prend la police suivante de la pile",
    },
  },
}),
```

Les feuilles de l'application (`_layout.css`, `style.css`) partent sans leurs commentaires : GMX,
WEB.DE et Orange les lisent mal, et ils n'ont rien à faire chez le destinataire.

**Mailpit reste la preuve en conditions réelles** : réception, MIME, SpamAssassin. Le banc Mailpit
du module vérifie que tout ce que Mailpit dit ignoré, le contrôle hors ligne l'a vu aussi. Les
données (licence MIT, © Rémi Parmentier) sont embarquées dans le paquet, réduites à ce que le
contrôle consulte.

### Liens : l'adresse configurée, jamais l'hôte de la requête

`link("/reset?t=…")` construit l'URL absolue depuis `notification.publicUrl`
(`NF_NOTIFICATION_PUBLIC_URL`). L'en-tête `Host` d'une requête est choisi par le client : un lien
de réinitialisation bâti dessus partirait vers le serveur de l'attaquant. Sans `publicUrl`, un
gabarit qui appelle `link` est refusé (`NOTIFICATION_PUBLIC_URL_MISSING`) ; un chemin qui sortirait
de l'origine (`//autre.hôte`, `https://…`, `\`) aussi (`NOTIFICATION_LINK_INVALID`).

### La mise en page par défaut, et les normes qu'elle tient

Un gabarit HTML l'appelle par `<% layout("@layout") %>` et n'écrit que son contenu ; le texte
peut faire de même avec `_layout.text.eta`.

Le texte rend ses sauts de ligne **tels qu’écrits** : la fin de ligne qui suit
une valeur (`Total : <%= total %>`) arrive dans le courriel. Une ligne qui ne
porte qu’une balise de contrôle s’efface par le modificateur `-%>` d’Eta :

```text
<% for (const line of lines) { -%>
- <%= line.label %> : <%= line.amount %>
<% } -%>

Total : <%= total %>
```

| Exigence                                                           | Source                                                         |
| ------------------------------------------------------------------ | -------------------------------------------------------------- |
| Texte toujours présent, avant le HTML (`multipart/alternative`)    | RFC 2046 §5.1.4 ; SpamAssassin `MIME_HTML_ONLY`                |
| CRLF seul, lignes de 78 caractères au plus, sujet en mot MIME      | RFC 5322 §2.1.1, §2.3 ; RFC 2047 (nodemailer)                  |
| Document HTML valide, `lang` et `dir` de la langue retenue         | WHATWG HTML — 0 erreur au Nu checker du W3C                    |
| `<title>` égal au sujet                                            | SpamAssassin `HTML_TITLE_SUBJ_DIFF`                            |
| Styles recopiés en ligne, sombre par `prefers-color-scheme`        | CSS Color Adjustment 1 ; Media Queries 5                       |
| Contraste ≥ 4,5:1 dans les deux thèmes, liens soulignés            | WCAG 2.2 §1.4.3, §1.4.1 — testé (`templateLayout.test.ts`)     |
| Colonne de 600 px (ou `width`), table fantôme pour Outlook         | relevé caniemail (`html-check` de Mailpit)                     |
| Images hébergées (PNG, `alt`, taille), aucun script ni texte caché | ce qu'un filtre antispam lit comme de l'obscurcissement        |
| Score SpamAssassin négatif ou nul                                  | `sa-check` de Mailpit (profil `mail`) — gabarit d'exemple : −1 |

Couleurs : celles des courriels Keycloak du thème `nodefony` — même identité, que le message parte
de Keycloak ou de l'application.

### Les composants `nf-*`

Le layout porte une feuille de composants (`LAYOUT_STYLESHEET`) : un gabarit pose des classes, le
composeur recopie leurs styles en ligne au rendu, et chaque composant a sa version sombre. Il n'y a
aucune fonction à appeler, mais un composant n'est pas qu'une classe : centrer, aligner un montant
ou donner sa taille à une image passe par des **attributs HTML** (`align`, `width`, `height`)
qu'une classe ne pose pas. Les extraits ci-dessous les portent ; les recopier tels quels.

Ce que la feuille respecte, relevé dans les données de [caniemail.com](https://www.caniemail.com)
et vérifié par le [contrôle hors ligne](#contrôler-un-courriel-hors-ligne) :

- **tout tient en ligne** : SFR et La Poste ignorent `<style>` ; il ne porte que le thème sombre
  et l'écran étroit, et reste sous **16 Ko** (Gmail ordinateur jette un `<style>` plus gros) ;
- **couleurs en hexadécimal** : devant `rgb(0 128 0 / 1)`, Gmail retire toute la feuille ;
- **mise en page par tables** et espacements portés par des **cellules** (Outlook Windows ignore
  `padding` sur un `div`), unités en `px`, centrage par `align` — jamais `margin: auto` ;
- **le décor peut disparaître sans rien casser** : coins arrondis carrés dans Outlook Windows et
  Orange, thème sombre ignoré par Gmail, Yahoo, Outlook Windows, SFR et La Poste — la version claire
  se lit seule, contrastes WCAG mesurés dans les deux thèmes ; soulignement des liens retiré par
  SFR et ProtonMail sur iOS — le lien garde sa couleur ;
- **le sens n'est jamais porté par la couleur seule** : une alerte commence par un mot (« Action
  requise »), une variation dit « en hausse ».

Une application qui remplace `_layout.html.eta` perd ces composants, sauf à recopier
`LAYOUT_STYLESHEET` (exporté par le module) dans son `<style>`.

| Composant                | Classes                                                                                                                     | Porté par                       |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Espacement               | `nf-block` (marge basse de la table qui enveloppe un composant ; les tables de données l'ont d'elles-mêmes)                 | `<table>`                       |
| Page et carte (layout)   | `nf-page`, `nf-card`, `nf-col`                                                                                              | posées par le layout            |
| Utilitaires              | `nf-muted`, `nf-soft`, `nf-line`, `nf-code`, `nf-accent`, `nf-positive`, `nf-negative`                                      | tout élément                    |
| Barre de marque          | `nf-brand`                                                                                                                  | `<td>`                          |
| Bandeau                  | `nf-hero`                                                                                                                   | `<td align="center">`           |
| Surtitre                 | `nf-kicker`                                                                                                                 | `<p>`                           |
| Carte à fond propre      | `nf-panel`                                                                                                                  | `<td>`                          |
| Colonnes qui se replient | `nf-column`                                                                                                                 | `<td width="50%">`              |
| Mentions, désinscription | `nf-legal`                                                                                                                  | `<td>`                          |
| Bouton                   | `nf-button-cell` (la cellule), `nf-button` (le lien)                                                                        | `<td>` + `<a>`                  |
| Lien de secours en clair | `nf-url`                                                                                                                    | `<p>`                           |
| Tableau de montants      | `nf-amounts`, `nf-th`, `nf-td`, `nf-num`, `nf-subtotal`, `nf-total`                                                         | `<table>`, `<td align="right">` |
| Tableau technique        | `nf-table` (mêmes cellules ; `nf-soft` sur une ligne sur deux)                                                              | `<table>`                       |
| Liste clé-valeur         | `nf-facts`, `nf-fact-key`, `nf-fact-value`                                                                                  | `<table>`, `<td>`               |
| Chiffre clé              | `nf-metric`, `nf-metric-label`, `nf-metric-value` (+ `nf-positive` / `nf-negative`)                                         | `<td>`, `<p>`                   |
| Graphique en barres      | `nf-bars`, `nf-bar`                                                                                                         | `<table>`, `<td>`               |
| Valeur et plage          | `nf-range`, `nf-range-segment`, `nf-range-in`, `nf-range-out`                                                               | `<table>`, `<td width="…%">`    |
| Code à usage unique      | `nf-otp`                                                                                                                    | `<td align="center">`           |
| Alerte                   | `nf-alert` (information), `nf-alert-success`, `nf-alert-warning`, `nf-alert-danger`                                         | `<td>`                          |
| Avatar                   | `nf-avatar` (initiales)                                                                                                     | `<span>`                        |
| Citation                 | `nf-quote`                                                                                                                  | `<td>`                          |
| Pastille                 | `nf-chip`                                                                                                                   | `<span>`                        |
| Étapes, progression      | `nf-steps`, `nf-step-mark`, `nf-step-done`                                                                                  | `<table>`, `<span>`             |
| Image                    | `nf-image`                                                                                                                  | `<img width height>`            |
| Vidéo                    | `nf-video` (une vignette liée, image EN LIGNE pour rester centrée — jamais `<video>`, supprimé par Gmail, Outlook et Yahoo) | `<td align="center">`           |
| Galerie                  | `nf-gallery`                                                                                                                | `<table>`                       |
| Pièce jointe             | `nf-file-type`                                                                                                              | `<span>`                        |

Structure — barre de marque, bandeau et bouton :

```html
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
  <td class="nf-brand"><img src="cid:brand" alt="" width="19" height="30"
    style="width: 19px; height: 30px;"> Nodefony Cloud <span class="nf-chip">Facture</span></td>
</tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
  <td class="nf-hero" align="center">
    <h1>Votre facture est disponible</h1>
    <p>Facture n°2026-1042 · décembre 2026</p>
    <table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0"><tr>
      <td class="nf-button-cell"><a class="nf-button" href="<%= link("/factures/2026-1042") %>">Voir la facture</a></td>
    </tr></table>
  </td>
</tr></table>
```

Données — montants alignés à droite, liste clé-valeur :

```html
<table
  role="presentation"
  class="nf-amounts"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-th">Désignation</td>
    <td class="nf-th nf-num" align="right">Montant HT</td>
  </tr>
  <tr>
    <td class="nf-td">
      <b>Offre Pro</b><br /><span class="nf-muted">Abonnement mensuel</span>
    </td>
    <td class="nf-td nf-num" align="right">49,00 €</td>
  </tr>
  <tr>
    <td class="nf-subtotal">TVA 20 %</td>
    <td class="nf-subtotal nf-num" align="right">9,80 €</td>
  </tr>
  <tr>
    <td class="nf-total">Total TTC</td>
    <td class="nf-total nf-num" align="right">58,80 €</td>
  </tr>
</table>
<table
  role="presentation"
  class="nf-facts"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-fact-key" width="150">Appareil</td>
    <td class="nf-fact-value">Firefox sur macOS</td>
  </tr>
</table>
```

Mesures — chiffre clé, barre (la largeur de la table interne EST la valeur, écrite aussi en clair),
plage de référence (le verdict s'écrit en mots) :

```html
<td class="nf-metric">
  <p class="nf-metric-label">Latence p99</p>
  <p class="nf-metric-value">48 ms</p>
  <p class="nf-muted nf-negative">+ 9 ms : en hausse</p>
</td>

<table
  role="presentation"
  class="nf-bars"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td width="44" class="nf-muted">mer.</td>
    <td>
      <table
        role="presentation"
        width="62%"
        cellpadding="0"
        cellspacing="0"
        border="0"
      >
        <tr>
          <td class="nf-bar">&nbsp;</td>
        </tr>
      </table>
    </td>
    <td class="nf-num" width="70" align="right">168 k</td>
  </tr>
</table>

<p>
  Turbidité : 2,8 NFU (plage &lt; 1,0) — <b class="nf-negative">au-dessus</b>
</p>
<table
  role="presentation"
  class="nf-range"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-range-segment" width="25%">&nbsp;</td>
    <td class="nf-range-segment" width="50%">&nbsp;</td>
    <td class="nf-range-segment nf-range-out" width="25%">&nbsp;</td>
  </tr>
</table>
```

Un schéma plus riche qu'une barre (courbe, diagramme) part en **image PNG jointe** (`cid:`), dont
le `alt` énonce la conclusion, avec les valeurs en tableau dessous : un `<svg>` écrit dans le HTML
est supprimé par Gmail, Outlook et Yahoo, et Gmail refuse les images en base64.

Messages — alerte, code à usage unique et son lien de secours, citation :

```html
<table
  role="presentation"
  class="nf-block"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-alert nf-alert-warning">
      <b>Action requise</b> — le prélèvement a échoué.
    </td>
  </tr>
</table>
<table
  role="presentation"
  align="center"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-otp" align="center">482 913</td>
  </tr>
</table>
<p class="nf-url"><%= link("/login/verify?token=…") %></p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0">
  <tr>
    <td valign="top" width="52"><span class="nf-avatar">AL</span></td>
    <td>
      <table
        role="presentation"
        width="100%"
        cellpadding="0"
        cellspacing="0"
        border="0"
      >
        <tr>
          <td class="nf-quote">Peut-on regrouper les deux pods ?</td>
        </tr>
      </table>
    </td>
  </tr>
</table>
```

Étapes et médias — une vidéo est une vignette liée à sa page de lecture :

```html
<table role="presentation" class="nf-steps" width="100%" cellpadding="0" cellspacing="0" border="0">
  <tr><td width="34"><span class="nf-step-mark nf-step-done">1</span></td><td><b>Commande reçue</b></td></tr>
  <tr><td width="34"><span class="nf-step-mark">2</span></td><td><b>En transit</b></td></tr>
</table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
  <td class="nf-video" align="center"><a href="<%= link("/videos/demo") %>"><img
    src="cid:demo" alt="Regarder la démo (2 min 14)" width="560" height="315"
    style="width: 560px; height: 315px;"></a></td>
</tr></table>
<table role="presentation" class="nf-gallery" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
  <td width="50%"><img class="nf-image" src="cid:photo-1" alt="…" width="272" height="180"></td>
  <td width="50%"><img class="nf-image" src="cid:photo-2" alt="…" width="272" height="180"></td>
</tr></table>
<span class="nf-file-type">PDF</span>
```

Colonnes et mentions — deux colonnes empilées sur un écran étroit, pied de courriel :

```html
<table
  role="presentation"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-column" width="50%">
      <p><b>HTTP et WebSocket</b></p>
    </td>
    <td class="nf-column" width="50%">
      <p><b>Prêt pour les agents</b></p>
    </td>
  </tr>
</table>
<table
  role="presentation"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-legal"><p>Nodefony Cloud — SAS au capital de 1 000 €</p></td>
  </tr>
</table>
<table
  role="presentation"
  width="100%"
  cellpadding="0"
  cellspacing="0"
  border="0"
>
  <tr>
    <td class="nf-panel">Carte à fond propre, sans bordure.</td>
  </tr>
</table>
```

Une donnée de santé (résultat médical) relève des catégories particulières du RGPD (art. 9) :
l'usage est d'envoyer un lien vers un espace authentifié plutôt que les valeurs. Un résultat
technique (analyse d'eau, mesure d'un capteur) peut porter les siennes.

## Dans l'application (`inApp`)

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

## Messagerie d'équipe (`chat`)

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

## Notification poussée (`webPush`)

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

### 1. Une clé VAPID pour l'application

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

### 2. Le navigateur s'abonne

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

### 3. Envoyer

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

### 4. Retirer un abonnement expiré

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

## Service ou publicité : désinscrire en un clic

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

### Ce que le module fait d'un message promotionnel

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

### Le lien visible dans le corps

Google exige aussi un lien **visible dans le message**, pas seulement dans les en-têtes. Un gabarit
promotionnel le reçoit tout fait, sous `unsubscribeUrl` :

```html
<p><a href="<%= unsubscribeUrl %>">Ne plus recevoir cette lettre</a></p>
```

Un envoi sans gabarit le demande au service — `notifications.unsubscribeUrl(adresse, sujet)`
(`INotificationService.ts#INotificationService.unsubscribeUrl`) — et le place dans le texte comme
dans le HTML. Un message promotionnel dont ni le texte ni le HTML ne porte le lien part quand même,
avec un avertissement au journal.

### La route qui reçoit le clic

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

### Les refus sont rangés en base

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

### Ce qu'il faut pour envoyer de la publicité

| Prérequis                                                                      | Sans lui                                                                               |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `unsubscribe.secret`, 32 caractères au moins, le même sur tous les exemplaires | `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE`, qui nomme la cause                             |
| `publicUrl` en `https://`                                                      | idem — RFC 8058 exige un lien HTTPS                                                    |
| une base (`drizzle` ou `mongoose`)                                             | idem, cause « aucune base »                                                            |
| une signature DKIM qui couvre les deux en-têtes                                | rien ne bloque ; le relais doit le faire, sinon [l'application signe](#signer-en-dkim) |

Dans tous les cas, **le démarrage n'est jamais refusé** et un message de service part toujours.
Changer la clé rend illisibles les liens des courriels déjà envoyés.

**Limite connue** : les refus sont consultés au dépôt. Un message différé (`delayMs`) ou repris
après un redémarrage n'est pas revérifié à la remise — sans conséquence tant que le délai reste
court devant les deux jours qu'accorde Yahoo.

## Configuration

```ts
use("@nodefony/notification", {
  publicUrl: "https://app.example.org", // base des liens des gabarits (NF_NOTIFICATION_PUBLIC_URL)
  store: "auto", // auto · memory · drizzle · mongoose   (NF_NOTIFICATION_STORE)
  maxQueue: 1000, // messages en attente en mémoire, réessais compris
  maxConcurrent: 4, // envois simultanés, tous canaux confondus
  maxRetries: 5, // réessais après le premier essai
  leaseMs: 300_000, // bail d'une instance sur ses messages rangés
  sweepIntervalMs: 60_000, // période du balayage
  check: {
    degradations: {}, // contrôle hors ligne : fonction ignorée acceptée → pourquoi
  },
  unsubscribe: {
    secret: env.NF_NOTIFICATION_UNSUBSCRIBE_SECRET, // ≥ 32 caractères ; absente = pas de publicité
    path: "/notification/unsubscribe", // route du clic, sous publicUrl
    mailto: null, // adresse mailto: proposée en second, ou null
  },
  chat: {
    url: env.NF_NOTIFICATION_CHAT_URL, // webhook entrant par défaut, secret ; absent = chaque message donne le sien
    timeoutMs: 10_000, // délai TOTAL d'un envoi (100 à 120 000)
    allowPrivate: false, // url ci-dessus vers un réseau privé, http: compris
  },
  webPush: {
    privateKey: env.NF_NOTIFICATION_WEB_PUSH_PRIVATE_KEY, // clé VAPID, secret ; absente = canal non inscrit
    subject: null, // mailto: ou https: ; absent = publicUrl si https (NF_NOTIFICATION_WEB_PUSH_SUBJECT)
    timeoutMs: 10_000, // délai TOTAL d'un envoi (100 à 120 000)
  },
  mail: {
    dkim: {
      domain: "example.org", // d= de la signature (NF_NOTIFICATION_MAIL_DKIM_DOMAIN)
      selector: "app2026", // s= : le nom publié <selector>._domainkey (…_SELECTOR)
      privateKey: env.NF_NOTIFICATION_MAIL_DKIM_PRIVATE_KEY, // PEM RSA, secret
    },
    attachments: {
      maxInlineBytes: 256 * 1024, // octets en ligne (content) d'un courriel
      maxTotalBytes: 13 * 1024 * 1024, // toutes pièces, références comprises
      maxCount: 20, // pièces d'un courriel
      root: "var/attachments", // racine du lecteur « disk » ; absente = lecteur non inscrit
    },
  },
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

Facultatif, `validate(message)` refuse un message malformé AU DÉPÔT, avant tout rangement : la
faute remonte à l'appelant au lieu de devenir un échec en arrière-plan.

Facultatif, `prepare(message)` rend la forme sous laquelle le message ATTEND — dans la file
comme dans la boîte d'envoi — et que `deliver` reçoit : ce qui ne traverse pas JSON (des
octets) s'y encode une fois, au dépôt. Sans lui, un `Uint8Array` partirait intact au premier
essai, servi par la file en mémoire, et deviendrait `{"0":37,…}` au réessai relu en base. Le
second paramètre de type le dit : `INotificationChannel<IMessage, IStoredMessage>`.

## Tests d'application

`MemoryChannel` (`MemoryChannel.ts#MemoryChannel`) garde chaque remise (`deliveries`) et rend le
verdict qu'on lui dicte — de quoi éprouver réessais et échecs sans réseau.

## Erreurs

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
| `NOTIFICATION_INVALID_MESSAGE`                 | message `inApp` ou `chat` malformé (canal et champ nommés, jamais l'adresse) — rien n'est déposé                                                                                  |
| `NOTIFICATION_INVALID_DATA`                    | `data` (`inApp`) ou `body` (`chat`) qui n'est pas un objet JSON simple, ou trop gros sérialisé                                                                                    |

# @nodefony/notification

<!-- nf-en:begin — GÉNÉRÉ par scripts/generate/readmes.mjs depuis la description du package.json — ne pas éditer ici. -->

> **@nodefony/notification** — Outgoing notifications for Nodefony: direct send per channel or routed notification, retries and a durable outbox stored before sending, resumed after a restart. Part of [Nodefony](https://nodefony.net/), the fullstack Node.js framework with HTTP and WebSocket in one context, binary CBOR realtime, gRPC and MCP for AI agents. [Documentation](https://nodefony.net/docs/modules/notification/).

<!-- nf-en:end -->

Joindre un utilisateur — envoi direct par canal ou notification routée, rangée en base avant l'envoi

Module applicatif Nodefony — un **workspace npm**
(`src/packages/@nodefony/notification/`) chargé par le
manifeste `modules` de `nodefony.config.ts` de l'app :

```ts
use("@nodefony/notification", { enabled: true }),
```

## Envoyer

```ts
const notifications = this.get<NotificationService>("notification");
await notifications.send("mail", {
  to: "a@example.org",
  subject: "Bienvenue",
  text: "Votre compte est ouvert.",
});
await notifications.notify({ mail: welcomeMail, sms: welcomeSms });
```

Depuis un gabarit traduit (`nodefony/notifications/welcome/<langue>.{subject,text,html}.eta`),
en une ligne dans un contrôleur — la langue la plus proche est choisie, les liens partent de
`publicUrl`, jamais de l’hôte de la requête :

```ts
await this.notifications.sendTemplate(
  "mail",
  "welcome",
  { to },
  { locale, data: { name } },
);
```

Le layout fournit des composants prêts à poser — barre de marque, bandeau, bouton, tableau de
montants, liste clé-valeur, chiffre clé, barres, plage de référence, code à usage unique, alertes,
étapes, vidéo, galerie… — par des classes `nf-*`, chacune avec sa version sombre et éprouvée
contre les données de caniemail.com. Catalogue et extraits HTML :
[`docs/email-components.md`](docs/email-components.md) ; écrire, voir et contrôler un gabarit :
[`docs/templates.md`](docs/templates.md).

En développement, `/nodefony/notification/preview` montre chaque gabarit tel qu'il partira —
sujet, HTML en thème clair ou sombre, version texte, dans chaque langue — avec les données
d'exemple de son `preview.json`. Une variable absente s'y affiche comme une erreur nommant le
fichier et la ligne. La route n'existe pas en production.

`npx nodefony notification:check` contrôle les gabarits **hors ligne**, sans Docker ni envoi :
chacun, dans chacune de ses langues, est confronté à ce que 48 messageries prennent en charge
(couleurs, `<style>` sous 16 Ko, images décrites, liens absolus, partie texte…). Sortie non nulle
au premier défaut, pour la CI ; `--json` pour un script. Le même contrôle s'appelle dans le code
(`checkEmail(message)`) et s'affiche en bandeau dans l'aperçu.

Pièces jointes, données à l’appel (`send`, `sendTemplate`) — par leurs octets pour la petite
pièce produite à la volée, ou par une clé relue AU MOMENT de l’envoi par un lecteur inscrit
(`disk` est livré, S3 ou MinIO s’écrivent avec le SDK de l’application) :

```ts
attachments: [
  { filename: "Facture 1042.pdf", content: pdf, contentType: "application/pdf" },
  { filename: "CGV.pdf", source: "disk", key: "cgv/2026.pdf" },
],
```

Service ou publicité : un envoi est de service par défaut et part toujours. Une lettre
d'information se déclare `purpose: "promotional"` — le module consulte les refus avant de
déposer, pose `List-Unsubscribe` et `List-Unsubscribe-Post` (RFC 8058), offre `unsubscribeUrl`
au gabarit et sert la route qui reçoit le clic. Il lui faut `unsubscribe.secret`, une
`publicUrl` en HTTPS et une base :

```ts
await this.notifications.sendTemplate(
  "mail",
  "newsletter",
  { to },
  { locale, purpose: "promotional", topic: "newsletter" },
);
```

Trois canaux sont livrés : `mail` (SMTP), `inApp` et `chat`.

```ts
// Dans l'application ouverte du destinataire (canal personnel user:<id> du temps réel).
// Diffusé, pas lu : choisir ce canal quand le destinataire est en ligne.
await notifications.send("inApp", {
  to: user.id,
  title: "Nouveau message",
  body: "Bob vous a écrit",
});

// Vers le webhook entrant d'une messagerie d'équipe, sous la garde des adresses internes.
await notifications.send("chat", { text: "Sonde 12 : seuil dépassé (92 °C)" });
```

`inApp` exige `@nodefony/realtime` (refus nommé au dépôt sans lui) ; `chat` n'est inscrit
qu'avec `@nodefony/security`, dont `fetchPublic` porte chaque envoi.

Un canal (`INotificationChannel`) remet UN message et rend un verdict ; la file, les
réessais, l'identifiant stable, le rangement en base et la reprise sont au module. Avec une
base, le message est rangé AVANT l'envoi et repris après un redémarrage ; dans une
transaction (`{ transaction: tx }`), il ne part qu'après validation. Pour les tests,
`MemoryChannel` garde chaque remise. Détail : [`docs/delivery.md`](./docs/delivery.md) et
[`docs/custom-channel.md`](./docs/custom-channel.md).

SMS et poussée vers une application mobile : le module déclare les canaux `sms` et
`mobilePush`, un fournisseur (paquet à part) n'écrit que l'appel à son opérateur et s'inscrit par
`registerChannel(new SmsChannel(fournisseur))` ; `MemorySmsProvider` le remplace dans un test.
Détail : [`docs/providers.md`](./docs/providers.md).

## Configuration

- `enabled` (`boolean`, défaut `true`) — interrupteur du module.
- `store` (`auto` | `memory` | `drizzle` | `mongoose`, défaut `auto`, env
  `NF_NOTIFICATION_STORE`) — où attend un message avant de partir.
- `maxQueue` (1000), `maxConcurrent` (4), `maxRetries` (5) — bornes de la file.
- `leaseMs` (300 000), `sweepIntervalMs` (60 000) — bail d'une instance sur ses messages
  rangés et période du balayage ; le bail doit valoir au moins deux balayages.
- `mail.url` (env `NF_NOTIFICATION_MAIL_URL`, `smtp://` ou `smtps://`, secrète) — connexion
  du canal courriel ; absente, le canal n'est pas inscrit. `mail.from` (env
  `NF_NOTIFICATION_MAIL_FROM`) — expéditeur par défaut. `nodemailer` ne se charge qu'au
  premier envoi.
- `mail.dkim` — `domain`, `selector`, `privateKey` (env `NF_NOTIFICATION_MAIL_DKIM_*`, la clé
  est secrète) : l'application signe ses courriels en DKIM, `List-Unsubscribe-Post` compris.
  Clé contrôlée au démarrage (RSA, 1024 bits au moins) ; refusée, le canal part non signé
  avec une ERROR, jamais un démarrage bloqué.
- `unsubscribe` — `secret` (env `NF_NOTIFICATION_UNSUBSCRIBE_SECRET`, 32 caractères au
  moins, secret), `path` (`/notification/unsubscribe`), `mailto` (facultatif) : liens et
  route de désinscription des messages promotionnels.
- `chat` — `url` (env `NF_NOTIFICATION_CHAT_URL`, secrète : webhook entrant par défaut),
  `timeoutMs` (10 000, délai total d'un envoi), `allowPrivate` (`false` ; `true` permet à CETTE
  adresse de viser un réseau privé, `http:` compris — messagerie auto-hébergée, annoncé en
  WARNING ; jamais l'adresse d'un message).
- `mail.attachments` — `maxInlineBytes` (256 Kio d’octets en ligne par courriel),
  `maxTotalBytes` (13 Mio, références comprises), `maxCount` (20), `root` (racine du lecteur
  `disk`, relative au dossier de l’application ; absente, le lecteur n’est pas inscrit).

La source unique est le schéma Zod de `nodefony/config/config.ts` : c'est lui qui porte
les défauts, les descriptions et la validation. Une clé inconnue ou mal typée fait échouer
le **boot**, en nommant le champ fautif.

## Développer

```bash
npm run build       # rolldown → dist/ (le Kernel charge dist/index.js)
npm run typecheck   # tsgo --noEmit
npm test            # vitest
```

En développement, le serveur (`npm run dev` à la racine de l'app) surveille les sources et
reconstruit tout seul : pas besoin de builder à la main à chaque changement.

## Ajouter des briques

Depuis la **racine de l'app** :

```bash
nodefony create controller articles --module notification   # HTTP + WebSocket
nodefony create front dashboard --module notification       # page Vite (React/Vue/Angular)
```

Les deux commandes câblent elles-mêmes l'`index.ts` du module.

Un courriel prêt à envoyer, traduit en `fr` et `en`, avec son test — douze familles
(`welcome`, `receipt`, `shipping`, `newsletter`…), liste dans `--help` :

```bash
nodefony create notification order-shipped --kind shipping
```

## Structure

```
modules/notification/
├── index.ts                    ← la classe Module (controllers, services, config)
├── nodefony/
│   ├── config/config.ts        ← schéma Zod = source unique des défauts
│   ├── config/defineModuleConfig.ts ← builder pur (valide, gèle)
│   ├── service/NotificationService.ts ← la logique, injectable (`container.get("notification")`)
│   ├── interfaces/             ← l'API publique du service
│   └── src/errors/             ← erreurs typées (code machine + contexte)
├── docs/                       ← documentation, surfacée dans Studio
└── tests/
```

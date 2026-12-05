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

Normes tenues par la mise en page par défaut et emplacement des gabarits : [`docs/index.md`](docs/index.md).

Pièces jointes, données à l’appel (`send`, `sendTemplate`) — par leurs octets pour la petite
pièce produite à la volée, ou par une clé relue AU MOMENT de l’envoi par un lecteur inscrit
(`disk` est livré, S3 ou MinIO s’écrivent avec le SDK de l’application) :

```ts
attachments: [
  { filename: "Facture 1042.pdf", content: pdf, contentType: "application/pdf" },
  { filename: "CGV.pdf", source: "disk", key: "cgv/2026.pdf" },
],
```

Un canal (`INotificationChannel`) remet UN message et rend un verdict ; la file, les
réessais, l'identifiant stable, le rangement en base et la reprise sont au module. Avec une
base, le message est rangé AVANT l'envoi et repris après un redémarrage ; dans une
transaction (`{ transaction: tx }`), il ne part qu'après validation. Pour les tests,
`MemoryChannel` garde chaque remise. Détail : [`docs/index.md`](./docs/index.md).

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

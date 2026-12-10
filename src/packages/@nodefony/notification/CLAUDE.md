# CLAUDE.md — @nodefony/notification

> Fiche d'INSTRUCTIONS pour une IA qui va coder dans ce paquet. À lire AVANT
> d'éditer. Compléments : [`MEMORY.md`](./MEMORY.md) (internals, gotchas),
> [`README.md`](./README.md) (usage humain), [`AGENTS.md`](./AGENTS.md)
> (contexte agent, standard « le plus proche gagne »).

## Rôle du module

Joindre un utilisateur — envoi direct par canal ou notification routée, rangée en base avant l'envoi

## Structure

```
notification/
├── index.ts                                   ← classe Module + @services + re-exports publics
├── nodefony/
│   ├── config/{config.ts,defineModuleConfig.ts}  ← schéma Zod (source unique) + builder
│   ├── service/NotificationService.ts        ← service injectable
│   ├── controller/UnsubscribeController.ts   ← route publique de désinscription (RFC 8058)
│   ├── controller/PreviewController.ts       ← aperçu des gabarits, monté en développement SEULEMENT
│   ├── src/preview/previewPage.ts            ← pages de l'aperçu (PURES, sans script)
│   ├── interfaces/INotificationService.ts    ← contrat public du service
│   ├── interfaces/INotificationChannel.ts    ← contrat d'un canal + registre augmentable
│   ├── src/Notifier.ts                       ← moteur PUR (file, boîte d'envoi, baux)
│   ├── src/OutboxWriter.ts                   ← crochets sync de la file → écritures ordonnées
│   ├── src/channels/MemoryChannel.ts         ← faux canal public (tests d'app)
│   ├── src/channels/MailChannel.ts           ← canal courriel SMTP (nodemailer chargé au 1ᵉʳ envoi)
│   ├── src/channels/mailAttachments.ts       ← pièces jointes : contrôle, forme rangée, résolution
│   ├── src/channels/InAppChannel.ts          ← canal `inApp` : canal personnel `user:<id>` du temps réel
│   ├── src/channels/ChatChannel.ts           ← canal `chat` : webhook entrant, sous `fetchPublic` (security)
│   ├── src/channels/WebPushChannel.ts        ← canal `webPush` : RFC 8030, sous `fetchPublic` (security)
│   ├── src/channels/webPushCrypto.ts         ← PUR : aes128gcm (RFC 8291) + jeton VAPID (RFC 8292), node:crypto seul
│   ├── src/channels/SmsChannel.ts            ← canal `sms` : enveloppe un ISmsProvider (paquet tiers) + gardes ; faux fournisseur
│   ├── src/channels/MobilePushChannel.ts     ← canal `mobilePush` : enveloppe un IMobilePushProvider + gardes ; faux fournisseur
│   ├── src/channels/outboundSecurity.ts      ← garde sortante PARTAGÉE (chat, webPush) : chargement + forme de security
│   ├── src/channels/jsonData.ts              ← donnée libre : objet JSON fidèle et borné
│   ├── src/attachments/DiskAttachmentSource.ts ← lecteur `disk` (racine déclarée)
│   └── src/errors/NotificationError.ts       ← erreurs typées
├── tests/                                      ← vitest
└── docs/                                       ← doc du module (surfacée dans Studio)
```

## Décisions figées

- **Paquet PUBLIABLE** : `exports`/`types` pointent vers du GÉNÉRÉ (`dist/`,
  `dist/types/`) — jamais un `.d.ts` écrit à la main. `files` borne ce qui part
  sur npm.
- **Config Zod** : `config/config.ts` est la SOURCE UNIQUE (type + validation +
  défaut + doc). Un défaut ne se retape nulle part ailleurs. Validée au boot
  (`onKernelRegister`) → plante propre, jamais un `undefined.x` silencieux.
- **Un canal ne porte QUE la remise** : file, réessais, identifiant, rangement, reprise et
  compteurs sont au module, pour tous les canaux (ADR-0031 N2-N4). Un canal qui recode un
  réessai double ceux de la file.
- **Le moteur `Notifier` ne connaît pas le Kernel** : horloge, minuteurs, identifiants et
  journal injectés — c'est ce qui rend les bancs déterministes. Le cycle de vie est au service.
- **Rangement = la boîte d'envoi du CŒUR** (`IDeliveryOutbox`, file `notification`) : le
  module ne dépend d'aucun ORM, et les 5 moteurs passent le même banc
  (`deliveryOutboxContract.ts`). Une ligne illisible n'est jamais jetée.
- **Désinscriptions = le registre du CŒUR** (`IUnsubscribeStore`, même nom de rangement que
  la boîte d'envoi) : sans lui, AUCUN message promotionnel ne part (ADR-0031 N8) — jamais
  un repli en mémoire, un refus effacé au redémarrage réécrirait à qui l'a refusé.
- **Aucune dépendance au temps réel ni à security à l’import** : `inApp` lit le service `realtimeService` par sa FORME ; `chat` et `webPush` chargent `@nodefony/security` (peer OPTIONNELLE) au premier envoi, par `outboundSecurity.ts` (seule copie du chargement). Une adresse de webhook ou d'abonnement ne sort JAMAIS de `fetchPublic` (ADR-0031 N6) — ni recopie de la garde, ni `fetch` direct.
- **SMS et poussée mobile : le module livre le CONTRAT, jamais un fournisseur** (ADR-0031 N9). Le canal enveloppe le fournisseur et porte les gardes ; le contrat `ISmsProvider`/`IMobilePushProvider` ne grandit que par membres FACULTATIFS — un membre obligatoire casse tout fournisseur publié.
- **Web Push sans dépendance** : chiffrement et VAPID sur `node:crypto` (`webPushCrypto.ts`), prouvés par le vecteur de la RFC 8291 — jamais la bibliothèque `web-push`.
- **TypeScript strict** — zéro `any`, zéro `@ts-ignore`, ESM seul, imports Node
  préfixés `node:`, interfaces préfixées `I`.

## Ce qu'il ne faut JAMAIS faire sans accord

- Modifier `rolldown.config.ts` / `tsconfig*.json`.
- Retaper un défaut de config ailleurs que dans le schéma Zod.
- Ajouter une dépendance runtime sans peser son coût (taille + mémoire).

## Tests / build

```bash
npm test        # vitest run
npm run build   # rolldown + déclarations .d.ts
npm run typecheck
```

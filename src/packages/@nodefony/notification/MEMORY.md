# MEMORY.md — @nodefony/notification

> Internals pour une IA en cours de session. Ultra-concis, zéro prose, zéro
> date : ce fichier décrit la vérité COURANTE du code — l'historique est dans
> `git log`. Mettre à jour = éditer la section concernée EN PLACE.

## Purpose

Joindre un utilisateur — envoi direct par canal ou notification routée, rangée en base avant l'envoi. ADR-0031 N2-N4.

## Core Components

| Symbole                        | Fichier                                       | Rôle                                                                   |
| ------------------------------ | --------------------------------------------- | ---------------------------------------------------------------------- |
| `NotificationModule`           | `index.ts`                                    | classe Module — `@services`, valide la config                          |
| `NotificationService`          | `nodefony/service/NotificationService.ts`     | clé conteneur `notification` ; cycle de vie + résolution du store      |
| `Notifier`                     | `nodefony/src/Notifier.ts`                    | moteur PUR (horloge/minuteur/ids/journal injectés) — testé sans Kernel |
| `OutboxWriter`                 | `nodefony/src/OutboxWriter.ts`                | crochets SYNC `put`/`remove` de la file → écritures async ordonnées    |
| `MemoryChannel`                | `nodefony/src/channels/MemoryChannel.ts`      | faux canal public (tests d'app), `deliveries` + verdict dicté          |
| `INotificationChannel`         | `nodefony/interfaces/INotificationChannel.ts` | `name` + `deliver(message, IChannelDelivery)` → `DeliveryOutcome`      |
| `INotificationChannelRegistry` | idem                                          | registre AUGMENTABLE nom → type de message (typage de `send`)          |
| `notificationConfigSchema`     | `nodefony/config/config.ts`                   | source unique des défauts                                              |

## Config

`enabled` · `store` (`auto`|`memory`|`drizzle`|`mongoose`, env `NF_NOTIFICATION_STORE`) · `maxQueue` 1000 · `maxConcurrent` 4 · `maxRetries` 5 · `leaseMs` 300000 · `sweepIntervalMs` 60000. `refine` : `leaseMs >= 2*sweepIntervalMs`. Surcharge env : `NF__NOTIFICATION__<CHEMIN>`.

## Behaviors

- Cycle : `onBoot` → `#open()` résout le store (`resolveAutoStore("durable", …)`, `registerStoreResolution`) puis `Notifier.start(outbox|null)` ; `onReady` → `recover()` (1ᵉʳ balayage + périodique) ; `onTerminate` → `stop()`. `enabled:false` → aucun écouteur.
- Store : prod + store nommé introuvable → throw `NOTIFICATION_STORE_UNAVAILABLE` ; ailleurs CRITIC + repli mémoire. `memory` en prod → WARNING `durableStoreRemedy`.
- Dépôt mémoire : `queue.enqueue(msg, channel, {messageId, delayMs})`, dans `afterCommit` si transaction.
- Dépôt durable : `outbox.insert({… queue:"notification", formatVersion:1, body:{channel,message}, claimedBy: instanceId, leaseUntil: now+leaseMs}, tx)` puis, après commit, `queue.restore([record])`. Ce que `restore` refuse (file pleine) → `releaseOne` + WARNING, repris au balayage.
- Balayage : `renew(Q, owner, now+lease)` → `room = maxQueue - pending` → `claimExpired(…, room)` → `#readRow` → `#load`. Pas de chevauchement (`#sweeping`), reprogrammé en fin.
- Ligne illisible (format ≠ 1, corps invalide, canal absent) : jamais jetée, ERROR une fois par `messageId` (Set paresseux), reste sous notre bail jusqu'à l'arrêt.
- `send` de la file : `writer.isLost(id)` → `cancelled` (bail repris par une autre instance) ; le job EST l'`IChannelDelivery` (zéro alloc).
- `notify` : valide TOUS les canaux avant le premier dépôt ; dépôts séquentiels (même transaction).
- `stop()` : annule le balayage, attend celui en cours, `queue.shutdown()`, `writer.flush()`, `outbox.release(Q, owner)`.

## Gotchas

- La clé de CONTENEUR (`super("notification", …)`) n'est pas le nom de la CLASSE.
- `INotifierOptions` : fonctions en PROPRIÉTÉS (appelées détachées) — une méthode y déclenche `unbound-method`.
- `releaseOne` VIDE `claimedBy` (pas seulement `leaseUntil`) : sinon le `renew` suivant du détenteur reprend le bail, et le message n'est jamais repris.
- Tests hors `tsconfig.json` : les `@ts-expect-error` de typage par canal ne mordent que via `tsconfig.tests.json` (`npm run typecheck` lance les deux).
- Le module lit le `dist` du cœur et d'orm-core : `releaseOne is not a function` / `messageId` inconnu dans `IEnqueueOptions` = dist périmé → rebuild.

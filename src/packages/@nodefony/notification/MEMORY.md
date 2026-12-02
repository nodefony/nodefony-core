# MEMORY.md — @nodefony/notification

> Internals pour une IA en cours de session. Ultra-concis, zéro prose, zéro
> date : ce fichier décrit la vérité COURANTE du code — l'historique est dans
> `git log`. Mettre à jour = éditer la section concernée EN PLACE.

## Purpose

Joindre un utilisateur — envoi direct par canal ou notification routée, rangée en base avant l'envoi

## Core Components

| Symbole                    | Fichier                                    | Rôle                                                  |
| -------------------------- | ------------------------------------------ | ----------------------------------------------------- |
| `Notification`             | `index.ts`                                 | classe Module — déclare `@services`, valide la config |
| `NotificationService`      | `nodefony/service/NotificationService.ts`  | service injectable, clé conteneur `notification`      |
| `notificationConfigSchema` | `nodefony/config/config.ts`                | schéma Zod = source unique des défauts                |
| `defineNotificationConfig` | `nodefony/config/defineModuleConfig.ts`    | parse + freeze au boot                                |
| `NotificationError`        | `nodefony/src/errors/NotificationError.ts` | erreurs typées du module                              |

## Config

- Surcharge par l'app : `use("@nodefony/notification", { … })` dans son `nodefony.config.ts`.
- Surcharge par l'environnement : `NF__NOTIFICATION__<CHEMIN>`.
- Défauts matérialisés par `notificationConfigSchema.parse({})` — ne jamais les retaper.

## Behaviors

- `onKernelRegister` valide la config et réassigne `this.options` AVANT que les
  `@services` ne soient instanciés (`onBoot`).

## Gotchas

- La clé de CONTENEUR (`super("notification", …)`) n'est pas le nom de la CLASSE :
  `container.get("notification")`.
- Ne jamais déréférencer le Kernel au top-level d'un fichier chargé à l'import
  (`Nodefony.getKernel()` rend `null` avant le boot) — passer par un getter.

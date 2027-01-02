import {
  ADMIN_SCOPE_APIKEYS_WRITE,
  ADMIN_SCOPE_LOGS_WRITE,
  ADMIN_SCOPE_SESSIONS_WRITE,
  ADMIN_SCOPE_USERS_WRITE,
  ADMIN_SCOPE_WEBHOOKS_WRITE,
  adminWriterFromMcp,
  callAdminEndpoint,
} from "nodefony";
import type {
  AdminWriteScope,
  IAdminBrokerLike,
  IMcpTool,
  IMcpToolAnnotations,
} from "nodefony";
import { mcpText, MCP_RESERVED_PREFIX } from "@nodefony/ai";
import { mcpAdminFailure } from "./adminFailure";

/**
 * Les outils d'ÉCRITURE de la porte de développement : un par domaine, un droit
 * par outil.
 *
 * 🔴 Trois règles, communes à tous :
 *
 * - l'outil n'est SERVI qu'à un porteur identifié dont la clé porte son droit
 *   (`scopes`), et le plan d'administration le rejuge (`adminWriterFromMcp`) ;
 * - il vise UN endpoint et compose lui-même ce qu'il envoie — les arguments de
 *   l'agent ne traversent jamais tels quels. Un argument inconnu (`roles`, glissé
 *   dans une désactivation) est déjà refusé par `callMcpTool` ;
 * - il rend le strict état obtenu. Un droit d'écriture n'est pas un droit de
 *   lecture : la fiche du compte reste derrière `admin:read`.
 *
 * Aucun ne crée, ne supprime, ne donne un rôle ni ne rend un secret.
 */

/**
 * Ce qu'une écriture annonce d'elle-même à un client MCP : elle modifie, elle
 * remplace une valeur, et la rejouer ne change rien (chacune pose un ÉTAT).
 */
const STATE_WRITE: IMcpToolAnnotations = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
});

/** Une chaîne non vide, ou `null`. */
function requiredText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** Lit une propriété d'une réponse du plan, dont le type n'est pas connu ici. */
function field(data: unknown, name: string): unknown {
  return typeof data === "object" && data !== null
    ? Reflect.get(data, name)
    : undefined;
}

const USER_ACTIONS = ["enable", "disable", "lock", "unlock"] as const;
type UserAction = (typeof USER_ACTIONS)[number];

/** Le corps EXACT de chaque action : jamais autre chose que ces deux champs. */
const USER_PATCHES: Readonly<
  Record<UserAction, Readonly<Record<string, boolean>>>
> = {
  enable: { enabled: true },
  disable: { enabled: false },
  lock: { locked: true },
  unlock: { locked: false },
};

/** Cette valeur est-elle une des actions permises sur un compte ? */
function isUserAction(value: unknown): value is UserAction {
  return USER_ACTIONS.some((action) => action === value);
}

/**
 * `nodefony_user_state` — activer, désactiver, verrouiller, déverrouiller un compte.
 *
 * @param broker - le plan d'administration de l'application.
 * @returns l'outil, servi au porteur de `admin:users:write`.
 */
export function userStateTool(broker: IAdminBrokerLike | undefined): IMcpTool {
  const scope: AdminWriteScope = ADMIN_SCOPE_USERS_WRITE;
  return {
    name: `${MCP_RESERVED_PREFIX}user_state`,
    annotations: STATE_WRITE,
    description:
      "ÉCRITURE — active, désactive, verrouille ou déverrouille UN compte de " +
      "l'application. Désactiver ou verrouiller empêche son titulaire de se " +
      "connecter : ne le faire que sur une demande explicite. Ne touche ni aux " +
      "rôles, ni au mot de passe, ni aux facteurs de connexion. Refuse de " +
      "couper le compte propriétaire du jeton et le dernier administrateur " +
      "actif.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description:
            "Identifiant TECHNIQUE du compte (champ `id` de la liste des comptes), pas son nom",
        },
        action: { type: "string", enum: [...USER_ACTIONS] },
      },
      required: ["id", "action"],
      additionalProperties: false,
    },
    requiresAuth: true,
    scopes: [scope],
    handler: async (args, caller) => {
      const id = requiredText(args.id);
      const { action } = args;
      if (id === null || !isUserAction(action)) {
        return mcpText(
          `\`id\` et \`action\` (${USER_ACTIONS.join(", ")}) sont requis. Rien n'a été modifié.`,
          true,
        );
      }
      const writer = adminWriterFromMcp(caller, scope);
      const target = {
        namespace: "user",
        path: "users/{id}",
        params: { id },
        label: `compte ${id}`,
      };
      const read = await callAdminEndpoint(broker, target, writer);
      if (!read.ok) return mcpAdminFailure(read);

      // 🔴 Le plan protège « son propre compte » en comparant des `id`, alors
      // qu'un jeton nomme son propriétaire par son IDENTIFIANT de connexion.
      // Sans cette correspondance, un agent couperait le compte de celui qui l'a
      // lancé, et la garde ne dirait rien.
      const own =
        caller.subject === field(read.data, "identifier") ||
        caller.subject === field(read.data, "id");
      const result = await callAdminEndpoint(
        broker,
        { ...target, method: "PATCH", body: USER_PATCHES[action] },
        own ? { ...writer, user: { id, identifier: caller.subject } } : writer,
      );
      if (!result.ok) return mcpAdminFailure(result);
      return mcpText({
        id,
        identifier: field(result.data, "identifier"),
        enabled: field(result.data, "enabled"),
        locked: field(result.data, "locked"),
      });
    },
  };
}

/**
 * `nodefony_session_revoke` — déconnecter une session, ou toutes celles d'un compte.
 *
 * @param broker - le plan d'administration de l'application.
 * @returns l'outil, servi au porteur de `admin:sessions:write`.
 */
export function sessionRevokeTool(
  broker: IAdminBrokerLike | undefined,
): IMcpTool {
  const scope: AdminWriteScope = ADMIN_SCOPE_SESSIONS_WRITE;
  return {
    name: `${MCP_RESERVED_PREFIX}session_revoke`,
    annotations: STATE_WRITE,
    description:
      "ÉCRITURE — déconnecte UNE session (`ref`) ou TOUTES celles d'un compte " +
      "(`identifier`), jamais les deux. Le titulaire devra se reconnecter ; " +
      "son compte reste actif.",
    inputSchema: {
      type: "object",
      properties: {
        ref: {
          type: "string",
          description:
            "Référence publique d'une session (`sess_…`), telle que la liste des sessions la donne",
        },
        identifier: {
          type: "string",
          description:
            "Nom de connexion du compte dont on ferme toutes les sessions",
        },
      },
      additionalProperties: false,
    },
    requiresAuth: true,
    scopes: [scope],
    handler: async (args, caller) => {
      const ref = requiredText(args.ref);
      const identifier = requiredText(args.identifier);
      if ((ref === null) === (identifier === null)) {
        return mcpText(
          "donne SOIT `ref` (une session), SOIT `identifier` (toutes celles d'un compte). Rien n'a été modifié.",
          true,
        );
      }
      const result = await callAdminEndpoint(
        broker,
        ref !== null
          ? {
              namespace: "http",
              path: "sessions/{ref}/revoke",
              method: "POST",
              params: { ref },
              label: `session ${ref}`,
            }
          : {
              namespace: "http",
              path: "sessions/revoke-user/{identifier}",
              method: "POST",
              params: { identifier: identifier ?? "" },
              label: `sessions de ${identifier}`,
            },
        adminWriterFromMcp(caller, scope),
      );
      if (!result.ok) return mcpAdminFailure(result);
      return mcpText(
        ref !== null
          ? { ref, revoked: true }
          : { identifier, revoked: field(result.data, "count") },
      );
    },
  };
}

/**
 * `nodefony_apikey_revoke` — révoquer une clé d'API, définitivement.
 *
 * @param broker - le plan d'administration de l'application.
 * @returns l'outil, servi au porteur de `admin:apikeys:write`.
 */
export function apiKeyRevokeTool(
  broker: IAdminBrokerLike | undefined,
): IMcpTool {
  const scope: AdminWriteScope = ADMIN_SCOPE_APIKEYS_WRITE;
  return {
    name: `${MCP_RESERVED_PREFIX}apikey_revoke`,
    annotations: STATE_WRITE,
    description:
      "ÉCRITURE, DÉFINITIVE — révoque UNE clé d'API : tout programme qui " +
      "l'emploie est refusé aussitôt, et la clé ne se rétablit pas. Peut " +
      "couper l'agent lui-même si c'est sa propre clé. Ne crée aucune clé et " +
      "n'en affiche aucune.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description:
            "Identifiant de la clé (champ `id` de la liste des clés), jamais sa valeur",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    requiresAuth: true,
    scopes: [scope],
    handler: async (args, caller) => {
      const id = requiredText(args.id);
      if (id === null) {
        return mcpText("`id` est requis. Rien n'a été modifié.", true);
      }
      const result = await callAdminEndpoint(
        broker,
        {
          namespace: "security",
          path: "apikeys/{id}/revoke",
          method: "POST",
          params: { id },
          // L'argument n'est pas répété : un agent qui y colle la clé
          // elle-même la retrouverait dans ses journaux.
          label: "clé d'API demandée",
        },
        adminWriterFromMcp(caller, scope),
      );
      if (!result.ok) return mcpAdminFailure(result);
      return mcpText({
        id: field(field(result.data, "key"), "id"),
        revoked: true,
      });
    },
  };
}

/**
 * `nodefony_webhook_toggle` — activer ou couper un webhook.
 *
 * @param broker - le plan d'administration de l'application.
 * @returns l'outil, servi au porteur de `admin:webhooks:write`.
 */
export function webhookToggleTool(
  broker: IAdminBrokerLike | undefined,
): IMcpTool {
  const scope: AdminWriteScope = ADMIN_SCOPE_WEBHOOKS_WRITE;
  return {
    name: `${MCP_RESERVED_PREFIX}webhook_toggle`,
    annotations: STATE_WRITE,
    description:
      "ÉCRITURE — active ou coupe UN webhook sortant. Coupé, ses événements ne " +
      "sont plus envoyés au système destinataire. Ne change ni son adresse, ni " +
      "ses événements, ni son secret.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Identifiant du webhook (champ `id` de la liste)",
        },
        enabled: {
          type: "boolean",
          description: "`true` pour l'activer, `false` pour le couper",
        },
      },
      required: ["id", "enabled"],
      additionalProperties: false,
    },
    requiresAuth: true,
    scopes: [scope],
    handler: async (args, caller) => {
      const id = requiredText(args.id);
      const { enabled } = args;
      if (id === null || typeof enabled !== "boolean") {
        return mcpText(
          "`id` et `enabled` (true ou false) sont requis. Rien n'a été modifié.",
          true,
        );
      }
      const result = await callAdminEndpoint(
        broker,
        {
          namespace: "security",
          path: "webhooks/{id}",
          method: "PATCH",
          params: { id },
          body: { enabled },
          label: `webhook ${id}`,
        },
        adminWriterFromMcp(caller, scope),
      );
      if (!result.ok) return mcpAdminFailure(result);
      return mcpText({ id, enabled: field(result.data, "enabled") });
    },
  };
}

/** Durée la plus longue qu'un niveau de journal posé par un agent peut tenir. */
const LOG_LEVEL_MAX_MINUTES = 60;

/**
 * `nodefony_log_level` — changer, pour un temps borné, le niveau de journal d'un module.
 *
 * @param broker - le plan d'administration de l'application.
 * @returns l'outil, servi au porteur de `admin:logs:write`.
 */
export function logLevelTool(broker: IAdminBrokerLike | undefined): IMcpTool {
  const scope: AdminWriteScope = ADMIN_SCOPE_LOGS_WRITE;
  return {
    name: `${MCP_RESERVED_PREFIX}log_level`,
    annotations: STATE_WRITE,
    description:
      "ÉCRITURE — change le niveau du journal d'UN module, sans redémarrer, " +
      "pour comprendre un défaut. S'annule tout seul (15 minutes par défaut, " +
      `${LOG_LEVEL_MAX_MINUTES} au plus) ; \`level: "off"\` rétablit le niveau ` +
      "normal tout de suite. Ne vaut que pour le processus qui répond.",
    inputSchema: {
      type: "object",
      properties: {
        module: {
          type: "string",
          description:
            "Nom du service tel que le journal l'affiche (`HttpKernel`, `firewall`…)",
        },
        level: {
          type: "string",
          description:
            'Niveau le plus bavard laissé passer (`DEBUG`, `INFO`, `WARNING`, `ERROR`…), ou "off"',
        },
        minutes: {
          type: "integer",
          minimum: 1,
          maximum: LOG_LEVEL_MAX_MINUTES,
          description: "Durée, en minutes (défaut 15)",
        },
      },
      required: ["module", "level"],
      additionalProperties: false,
    },
    requiresAuth: true,
    scopes: [scope],
    handler: async (args, caller) => {
      const module = requiredText(args.module);
      const level = requiredText(args.level);
      const { minutes } = args;
      if (module === null || level === null) {
        return mcpText(
          "`module` et `level` sont requis. Rien n'a été modifié.",
          true,
        );
      }
      if (
        minutes !== undefined &&
        (typeof minutes !== "number" ||
          !Number.isInteger(minutes) ||
          minutes < 1 ||
          minutes > LOG_LEVEL_MAX_MINUTES)
      ) {
        return mcpText(
          `\`minutes\` est un entier de 1 à ${LOG_LEVEL_MAX_MINUTES}. Rien n'a été modifié.`,
          true,
        );
      }
      const result = await callAdminEndpoint(
        broker,
        {
          namespace: "kernel",
          path: "log/level",
          method: "PATCH",
          body: {
            module,
            level,
            ...(typeof minutes === "number" ? { ttlMs: minutes * 60_000 } : {}),
          },
          label: `niveau de journal de ${module}`,
        },
        adminWriterFromMcp(caller, scope),
      );
      return result.ok ? mcpText(result.data) : mcpAdminFailure(result);
    },
  };
}

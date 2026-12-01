import { mcpText, type IMcpTool } from "@nodefony/ai";
import { adminCallerFromMcp, callAdminEndpoint } from "nodefony";
import type { IAdminBrokerLike } from "nodefony";

/**
 * Les outils que la porte MCP `/mcp` offre à un agent IA — et eux seuls. Le
 * module les déclare aussi par `getMcpTools()` : l'agent LangChain qu'il
 * héberge les ramasse de là, filtrés pour son appelant.
 *
 * Ce qui fait un bon outil, et que l'agent lit pour choisir :
 *  • un `name` stable, en `[a-zA-Z0-9_-]` (64 caractères au plus) — jamais
 *    préfixé `nodefony_`, réservé aux outils du framework ;
 *  • une `description` qui dit QUAND s'en servir, pas seulement ce qu'il fait ;
 *  • un `inputSchema` (JSON Schema) qui borne les arguments ;
 *  • des `annotations` qui disent ce que l'outil FAIT — c'est sur elles que
 *    le client de l'agent décide s'il demande confirmation à l'humain.
 *
 * Les annotations, à poser sur CHAQUE outil (le test de la porte le vérifie) :
 *  • `readOnlyHint` — `true` si l'outil ne modifie RIEN (lecture, calcul) ;
 *    `false` dès qu'il écrit, envoie, déclenche ou supprime quoi que ce soit ;
 *  • `openWorldHint` — `false` s'il reste dans l'application (sa base, ses
 *    services) ; `true` s'il sort vers le web ou une API tierce ;
 *  • pour un outil qui écrit, `destructiveHint` — `true` s'il peut effacer ou
 *    écraser, `false` s'il ne fait qu'ajouter ; et `idempotentHint` — `true` si
 *    le rappeler avec les mêmes arguments ne change plus rien.
 * Sans annotation, la spécification MCP tient l'outil pour une écriture
 * destructive vers l'extérieur : le pire cas. Et une annotation n'autorise
 * jamais rien — l'accès se décide par `scopes`, ci-dessous.
 * Guide complet : node_modules/@nodefony/ai/docs/mcp.md, « Dire ce que fait
 * l'outil — les annotations ».
 *
 * Un échec MÉTIER se rend par `mcpText(message, true)` : l'agent lit le message
 * et peut corriger son appel. Une exception, elle, devient une erreur opaque.
 *
 * Un outil réservé à certains appelants porte `scopes: ["…"]` : il n'est ni
 * listé ni appelable par qui n'a pas ces scopes — et une porte locale,
 * sans jeton, n'en accorde aucun : l'outil y restera invisible.
 *
 * Un PARAMÈTRE qui élargit ce que fait l'outil (agir pour un autre compte,
 * écrire au lieu de lire) exige son scope à l'APPEL, pas à la liste :
 * `scopesFor: (args) => (args.force === true ? ["…:write"] : [])`. L'outil reste
 * visible ; sans le scope, une porte protégée répond par un défi
 * `insufficient_scope` qui dit à l'agent quel jeton redemander.
 *
 * Ces outils sont aussi visibles par l'agent de code du développeur, sur la
 * porte de développement de `@nodefony/devkit`, si le module de l'application
 * les déclare : `getMcpTools(): IMcpTool[] { return mcpTools; }`.
 */
/** Un relevé météo — inventé : la démonstration porte sur le MÉCANISME. */
interface IWeatherReading {
  temperature: number;
  sky: string;
  windKmh: number;
}

/**
 * Relevés de démonstration, par ville en minuscules — écrits d'avance pour que
 * la démo tourne sans réseau ni clé, et qu'un test affirme une valeur exacte.
 */
const READINGS = new Map<string, IWeatherReading>([
  ["lyon", { temperature: 7, sky: "pluie", windKmh: 25 }],
  ["brest", { temperature: 11, sky: "averses", windKmh: 48 }],
  ["marseille", { temperature: 16, sky: "soleil", windKmh: 30 }],
  ["paris", { temperature: 9, sky: "nuageux", windKmh: 18 }],
]);

/**
 * L'outil `weather` — un outil MCP ordinaire de l'application, à deux
 * consommateurs sans une ligne de plus : l'agent LangChain hébergé par ce
 * module (en process), et tout agent extérieur qui passe par la porte `/mcp`.
 *
 * ⚠️ **La description est en anglais, comme le nom — c'est mesuré, pas un
 * goût.** Avec un nom anglais et une description française, `llama3.2` ne
 * déclenchait jamais l'outil : il écrivait en texte un faux appel dont le
 * « nom » était la description (2 essais sur 2). Nom et description dans la
 * même langue : l'outil est appelé à chaque essai, et le modèle répond en
 * français comme le demande sa consigne.
 */
export const weatherTool: IMcpTool = {
  name: "weather",
  description:
    "Returns the CURRENT weather of a city (temperature in °C, sky, wind). " +
    "Use it whenever someone asks what the weather is like somewhere.",
  inputSchema: {
    type: "object",
    properties: {
      city: { type: "string", description: "City name, as the user gave it" },
    },
    required: ["city"],
    additionalProperties: false,
  },
  // Lecture pure, sans sortir de l'application : aucune confirmation utile.
  annotations: {
    title: "Météo d'une ville",
    readOnlyHint: true,
    openWorldHint: false,
  },
  handler: (args) => {
    const city = typeof args.city === "string" ? args.city.trim() : "";
    if (city === "") {
      return mcpText("Indique une ville (argument « city »).", true);
    }
    const reading = READINGS.get(city.toLowerCase());
    return reading
      ? mcpText({ city, ...reading })
      : mcpText(
          `Aucun relevé pour « ${city} ». Villes connues : ${[...READINGS.keys()].join(", ")}.`,
          true,
        );
  },
};

/** Plafond d'une liste rendue au modèle : au-delà, il faut filtrer (`q`). */
const USERS_LIMIT_MAX = 50;

/**
 * L'outil `users` : les comptes de l'application, lus par le PLAN
 * D'ADMINISTRATION (`user/users`), sous l'identité de qui parle à l'agent.
 *
 * ⭐ Aucune règle d'accès ici : c'est la garde de la lecture d'administration
 * (`ROLE_NODEFONY_ADMIN`) qui décide, la même que pour la console et pour
 * `nodefony_admin_call`. Un anonyme ou un utilisateur ordinaire reçoit son
 * refus, que l'agent rapporte ; l'outil reste visible, pour que le refus
 * s'explique au lieu de passer pour une absence. Les comptes rendus sont le
 * DTO rédigé du module utilisateur — jamais un hash.
 *
 * @param broker - le plan d'administration, résolu À L'APPEL (absent : la
 *   lecture le dit, l'outil ne plante pas)
 */
export function createUsersTool(
  broker: () => IAdminBrokerLike | undefined,
): IMcpTool {
  return {
    name: "users",
    description:
      "Lists the user accounts of this application (identifier, roles, " +
      "enabled). Reserved to platform administrators: for anyone else the " +
      "application refuses, and the refusal says why — report it as is.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Filter on the identifier" },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: USERS_LIMIT_MAX,
          description: "How many accounts (default 20)",
        },
      },
      additionalProperties: false,
    },
    annotations: {
      title: "Comptes de l'application",
      readOnlyHint: true,
      openWorldHint: false,
    },
    handler: async (args, caller) => {
      const limit =
        typeof args.limit === "number" && Number.isInteger(args.limit)
          ? Math.min(Math.max(args.limit, 1), USERS_LIMIT_MAX)
          : 20;
      const query: Record<string, string> = { limit: String(limit) };
      if (typeof args.q === "string" && args.q.trim() !== "") {
        query.q = args.q.trim();
      }
      const read = await callAdminEndpoint(
        broker(),
        { namespace: "user", path: "users", query, label: "les comptes" },
        adminCallerFromMcp(caller),
      );
      return read.ok ? mcpText(read.data) : mcpText(read.message, true);
    },
  };
}

/**
 * Les outils STATIQUES du module, ceux que sa porte `/langchain/mcp` publie.
 * `users` n'y est pas : il lui faut le plan d'administration, qu'il reçoit du
 * module (`getMcpTools()`).
 */
export const mcpTools: IMcpTool[] = [weatherTool];

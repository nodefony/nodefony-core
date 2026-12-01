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
/**
 * Le service météo : Open-Meteo — gratuit hors usage commercial, SANS clé ni
 * compte. Sa licence (CC BY 4.0) exige de citer la source : chaque relevé la
 * porte (`source`).
 */
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const WEATHER_SOURCE = "Open-Meteo (CC BY 4.0)";

/** Délai par défaut d'un appel complet (position puis relevé). */
const WEATHER_TIMEOUT_MS = 8000;

/**
 * Le ciel, du code WMO (norme de l'Organisation météorologique mondiale, que
 * rend Open-Meteo) au mot français. Un code absent se rend tel quel.
 */
const WMO_SKY = new Map<number, string>([
  [0, "ciel dégagé"],
  [1, "plutôt dégagé"],
  [2, "partiellement nuageux"],
  [3, "couvert"],
  [45, "brouillard"],
  [48, "brouillard givrant"],
  [51, "bruine légère"],
  [53, "bruine"],
  [55, "bruine dense"],
  [56, "bruine verglaçante légère"],
  [57, "bruine verglaçante"],
  [61, "pluie faible"],
  [63, "pluie"],
  [65, "pluie forte"],
  [66, "pluie verglaçante faible"],
  [67, "pluie verglaçante"],
  [71, "neige faible"],
  [73, "neige"],
  [75, "neige forte"],
  [77, "grains de neige"],
  [80, "averses faibles"],
  [81, "averses"],
  [82, "averses violentes"],
  [85, "averses de neige faibles"],
  [86, "averses de neige"],
  [95, "orage"],
  [96, "orage avec grêle faible"],
  [99, "orage avec grêle forte"],
]);

/** Une ville trouvée par le géocodage. */
interface IPlace {
  name: string;
  country: string | null;
  latitude: number;
  longitude: number;
}

/** Ce que l'outil rend à l'agent. */
interface IWeatherReading {
  city: string;
  country: string | null;
  temperature: number;
  sky: string;
  windKmh: number;
  observedAt: string;
  source: string;
}

/** Un échec du service, dont le message part tel quel à l'agent. */
class WeatherServiceError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lit le corps JSON d'une réponse, ou lève un échec lisible par l'agent —
 * jamais le détail du réseau, qui reste au journal.
 */
async function readJson(
  fetchImpl: typeof fetch,
  url: URL,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetchImpl(url, {
    signal,
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    throw new WeatherServiceError(
      `le service météo répond HTTP ${response.status}`,
    );
  }
  return response.json();
}

/** La ville la plus probable pour ce nom, ou `null` si personne ne la connaît. */
async function geocode(
  fetchImpl: typeof fetch,
  city: string,
  signal: AbortSignal,
): Promise<IPlace | null> {
  const url = new URL(GEOCODING_URL);
  url.searchParams.set("name", city);
  url.searchParams.set("count", "1");
  url.searchParams.set("language", "fr");
  url.searchParams.set("format", "json");
  const body = await readJson(fetchImpl, url, signal);
  const results = isRecord(body) ? body.results : undefined;
  const first: unknown = Array.isArray(results) ? results[0] : undefined;
  if (!isRecord(first)) {
    return null;
  }
  const { name, country, latitude, longitude } = first;
  if (
    typeof name !== "string" ||
    typeof latitude !== "number" ||
    typeof longitude !== "number"
  ) {
    throw new WeatherServiceError("réponse de géocodage inattendue");
  }
  return {
    name,
    country: typeof country === "string" ? country : null,
    latitude,
    longitude,
  };
}

/** Le relevé COURANT à cette position. */
async function currentWeather(
  fetchImpl: typeof fetch,
  place: IPlace,
  signal: AbortSignal,
): Promise<IWeatherReading> {
  const url = new URL(FORECAST_URL);
  url.searchParams.set("latitude", String(place.latitude));
  url.searchParams.set("longitude", String(place.longitude));
  url.searchParams.set("current", "temperature_2m,weather_code,wind_speed_10m");
  url.searchParams.set("timezone", "auto");
  const body = await readJson(fetchImpl, url, signal);
  const current = isRecord(body) ? body.current : undefined;
  if (!isRecord(current)) {
    throw new WeatherServiceError("réponse météo inattendue");
  }
  const { time, temperature_2m, weather_code, wind_speed_10m } = current;
  if (
    typeof time !== "string" ||
    typeof temperature_2m !== "number" ||
    typeof weather_code !== "number" ||
    typeof wind_speed_10m !== "number"
  ) {
    throw new WeatherServiceError("réponse météo inattendue");
  }
  return {
    city: place.name,
    country: place.country,
    temperature: temperature_2m,
    sky: WMO_SKY.get(weather_code) ?? `code WMO ${weather_code}`,
    windKmh: wind_speed_10m,
    observedAt: time,
    source: WEATHER_SOURCE,
  };
}

/** Ce qu'on peut changer à l'outil `weather` — les tests, surtout. */
export interface IWeatherToolOptions {
  /** Le `fetch` à employer ; un test en injecte un faux, jamais le réseau. */
  fetch?: typeof fetch | undefined;
  /** Délai d'un appel complet, en millisecondes (défaut 8 000). */
  timeoutMs?: number | undefined;
}

/**
 * Fabrique l'outil `weather` — un outil MCP ordinaire de l'application, à deux
 * consommateurs sans une ligne de plus : l'agent LangChain hébergé par ce
 * module (en process), et tout agent extérieur qui passe par la porte `/mcp`.
 *
 * Il interroge Open-Meteo : la ville devient une position (géocodage), puis
 * la position un relevé courant. Tout échec — ville inconnue, service en
 * panne, délai dépassé — revient à l'agent en `isError`, jamais en exception.
 * Le délai se combine à l'annulation de l'agent (`run.signal`).
 *
 * ⚠️ **La description est en anglais, comme le nom — c'est mesuré, pas un
 * goût.** Avec un nom anglais et une description française, `llama3.2` ne
 * déclenchait jamais l'outil : il écrivait en texte un faux appel dont le
 * « nom » était la description (2 essais sur 2). Nom et description dans la
 * même langue : l'outil est appelé à chaque essai, et le modèle répond en
 * français comme le demande sa consigne.
 *
 * @param options - `fetch` injecté et délai ; défauts : `fetch` global, 8 s
 * @returns l'outil, prêt à servir
 */
export function createWeatherTool(options: IWeatherToolOptions = {}): IMcpTool {
  const timeoutMs = options.timeoutMs ?? WEATHER_TIMEOUT_MS;
  return {
    name: "weather",
    description:
      "Returns the CURRENT weather of any city in the world (temperature " +
      "in °C, sky, wind). Use it whenever someone asks what the weather is " +
      "like somewhere.",
    inputSchema: {
      type: "object",
      properties: {
        city: {
          type: "string",
          description: "City name, as the user gave it",
        },
      },
      required: ["city"],
      additionalProperties: false,
    },
    // Lecture pure, mais vers une API tierce : le monde OUVERT.
    annotations: {
      title: "Météo d'une ville",
      readOnlyHint: true,
      openWorldHint: true,
    },
    handler: async (args, _caller, run) => {
      const city = typeof args.city === "string" ? args.city.trim() : "";
      if (city === "") {
        return mcpText("Indique une ville (argument « city »).", true);
      }
      // Le `fetch` global se lit à l'APPEL : un test le remplace sans
      // reconstruire l'outil de l'application.
      const fetchImpl = options.fetch ?? globalThis.fetch;
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = run ? AbortSignal.any([run.signal, timeout]) : timeout;
      try {
        const place = await geocode(fetchImpl, city, signal);
        if (place === null) {
          return mcpText(`Ville introuvable : « ${city} ».`, true);
        }
        return mcpText(await currentWeather(fetchImpl, place, signal));
      } catch (error) {
        const reason =
          error instanceof WeatherServiceError
            ? error.message
            : timeout.aborted
              ? `pas de réponse en ${timeoutMs / 1000} s`
              : "service injoignable";
        return mcpText(`Météo indisponible : ${reason}.`, true);
      }
    },
  };
}

/** L'outil `weather` de l'application, branché sur le vrai service. */
export const weatherTool: IMcpTool = createWeatherTool();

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

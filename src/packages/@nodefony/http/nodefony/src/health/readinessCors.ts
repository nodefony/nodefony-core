/**
 * En-têtes d'une sonde de santé, par famille de serveur — listes plates
 * `[nom, valeur, …]` passées telles quelles à `writeHead`.
 */
export interface IProbeHeaders {
  http: string[];
  https: string[];
}

/**
 * Sonde de mise en service lisible depuis une page (`cors.readiness` de
 * `@nodefony/security`), compilée une fois : rien n'est alloué par sonde.
 */
export interface IReadinessCors {
  /** En-têtes d'une origine autorisée : la base, `Access-Control-Allow-Origin`, `Vary`. */
  readonly granted: ReadonlyMap<string, IProbeHeaders>;
  /** En-têtes d'une origine refusée : la base et `Vary: Origin`, rien d'autre. */
  readonly denied: IProbeHeaders;
}

const VARY_ORIGIN = ["vary", "Origin"] as const;

/**
 * Compile les en-têtes de la sonde de mise en service pour chaque origine
 * autorisée — au démarrage, jamais par requête.
 *
 * Jamais `*`, jamais `Access-Control-Allow-Credentials` : la sonde n'a ni
 * cookie ni session. La valeur émise est celle de la configuration, jamais
 * l'en-tête reçu.
 *
 * @param base - en-têtes de la sonde sans CORS (transport, type, cache).
 * @param origins - origines nommées, ou `null` : sonde fermée.
 * @returns la table compilée, ou `null` quand aucune origine n'est ouverte.
 */
export function compileReadinessCors(
  base: IProbeHeaders,
  origins: readonly string[] | null,
): IReadinessCors | null {
  if (origins === null || origins.length === 0) return null;
  const granted = new Map<string, IProbeHeaders>();
  for (const origin of origins) {
    if (origin === "*") continue;
    const cors = ["access-control-allow-origin", origin, ...VARY_ORIGIN];
    granted.set(origin, {
      http: [...base.http, ...cors],
      https: [...base.https, ...cors],
    });
  }
  if (granted.size === 0) return null;
  return {
    granted,
    denied: {
      http: [...base.http, ...VARY_ORIGIN],
      https: [...base.https, ...VARY_ORIGIN],
    },
  };
}

/**
 * Choisit les en-têtes d'une réponse de la sonde de mise en service — une
 * comparaison exacte, sans allocation.
 *
 * Seul `GET` s'ouvre : une autre méthode reçoit la réponse sans CORS
 * (`null`), et un préflight `OPTIONS` échoue donc, fermé. `Vary: Origin`
 * accompagne toute réponse `GET`, refus compris : un cache partagé ne doit
 * pas servir à une origine la réponse calculée pour une autre (Fetch Standard,
 * « CORS protocol and HTTP caches »).
 *
 * @param cors - la table compilée par {@link compileReadinessCors}.
 * @param method - méthode de la requête.
 * @param origin - en-tête `Origin` reçu ; plusieurs valeurs jointes ne correspondent à rien.
 * @param secure - la requête est arrivée sur le serveur TLS.
 * @returns les en-têtes à écrire, ou `null` : ceux de la sonde, sans CORS.
 */
export function selectReadinessHeaders(
  cors: IReadinessCors,
  method: string | undefined,
  origin: string | string[] | undefined,
  secure: boolean,
): string[] | null {
  if (method !== "GET") return null;
  const headers =
    (typeof origin === "string" ? cors.granted.get(origin) : undefined) ??
    cors.denied;
  return secure ? headers.https : headers.http;
}

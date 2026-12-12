import type { IHttpContext, IWebsocketContext } from "../interfaces/IContext";
import type {
  IRequestLogEntry,
  IRequestLogger,
} from "../interfaces/IRequestLogger";
import { alwaysAudited } from "./audit-logger";

/** Caractères qui ont un sens dans une expression rationnelle. */
const REGEXP_SPECIALS = /[.*+?^${}()|[\]\\]/g;

/**
 * Compile une liste de préfixes de chemin en UNE expression rationnelle,
 * évaluée en un seul test par requête.
 *
 * Un préfixe sans barre finale couvre le chemin lui-même et tout ce qui est
 * dessous (`/hls` → `/hls`, `/hls/a.ts`, jamais `/hlsx`) ; un préfixe terminé
 * par `/` couvre seulement ce qui est dessous. L'expression n'est faite que de
 * littéraux échappés, ancrés, sans quantificateur : pas de ReDoS possible.
 *
 * Mesuré (A/B, médiane de 7 runs) : 21 ns par test pour 2 préfixes, 28 ns
 * pour 6 — contre 28 et 52 ns pour une boucle de `startsWith`.
 *
 * @param prefixes - préfixes de chemin, chacun commençant par `/`.
 * @returns l'expression, ou `null` quand la liste est vide.
 * @throws TypeError quand un préfixe ne commence pas par `/`.
 */
function compilePathPrefixes(prefixes: readonly string[]): RegExp | null {
  if (prefixes.length === 0) return null;
  const alternatives: string[] = [];
  for (const prefix of prefixes) {
    if (!prefix.startsWith("/")) {
      throw new TypeError(
        `log.requestLogger.exclude : « ${prefix} » doit commencer par « / ».`,
      );
    }
    const literal = prefix.replace(REGEXP_SPECIALS, "\\$&");
    alternatives.push(prefix.endsWith("/") ? literal : `${literal}(?:/|$)`);
  }
  return new RegExp(`^(?:${alternatives.join("|")})`);
}

/**
 * Journal des requêtes qui écarte les lectures réussies de certains chemins
 * (flux HLS, sondes) et délègue tout le reste au journal qu'il enveloppe.
 *
 * Une requête d'un chemin exclu reste écrite quand le journal d'audit la garde
 * toujours — erreur, `status >= 400`, appel RPC en échec, modification
 * (RFC 9110 §9.2.1) : la règle est {@link alwaysAudited}, la même que celle
 * de l'échantillonnage. Une requête écartée ne consomme pas le compteur
 * d'échantillonnage du journal enveloppé.
 *
 * N'est posé qu'au démarrage et seulement quand `log.requestLogger.exclude`
 * n'est pas vide : sans exclusion, aucune enveloppe, aucun coût.
 */
class PathExcludingRequestLogger implements IRequestLogger {
  readonly inner: IRequestLogger;
  readonly excluded: RegExp;

  constructor(inner: IRequestLogger, excluded: RegExp) {
    this.inner = inner;
    this.excluded = excluded;
  }

  renderHttp(context: IHttpContext, error?: Error | null): IRequestLogEntry {
    return this.inner.renderHttp(context, error);
  }

  renderWebsocket(
    context: IWebsocketContext,
    error?: Error | null,
    acceptedProtocol?: string | null,
  ): IRequestLogEntry {
    return this.inner.renderWebsocket(context, error, acceptedProtocol);
  }

  /**
   * Écarte une requête d'un chemin exclu, sauf si le journal d'audit la garde
   * toujours ; sinon, la décision du journal enveloppé.
   *
   * @param context - le contexte HTTP en fin de requête.
   * @param error - l'erreur capturée pour la requête, s'il y en a une.
   * @returns `false` pour ne rien écrire.
   */
  shouldSample(context: IHttpContext, error?: Error | null): boolean {
    const request = context.request;
    if (
      request !== null &&
      "pathname" in request &&
      typeof request.pathname === "string" &&
      this.excluded.test(request.pathname) &&
      !alwaysAudited(context, error)
    ) {
      return false;
    }
    return this.inner.shouldSample
      ? this.inner.shouldSample(context, error)
      : true;
  }
}

/**
 * Enveloppe un journal des requêtes pour qu'il écarte les lectures réussies
 * des chemins donnés.
 *
 * @param logger - le journal configuré (pretty, default, json).
 * @param prefixes - `log.requestLogger.exclude`.
 * @returns le journal tel quel quand la liste est vide, sinon l'enveloppe.
 */
function excludeRequestPaths(
  logger: IRequestLogger,
  prefixes: readonly string[],
): IRequestLogger {
  const excluded = compilePathPrefixes(prefixes);
  return excluded === null
    ? logger
    : new PathExcludingRequestLogger(logger, excluded);
}

export { compilePathPrefixes, excludeRequestPaths, PathExcludingRequestLogger };

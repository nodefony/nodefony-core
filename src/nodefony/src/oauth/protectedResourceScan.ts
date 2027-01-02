import {
  canonicalResourceUri,
  type IProtectedResourceInput,
} from "./protectedResource";

// Au cœur parce que deux paquets qui ne se voient pas lisent la MÊME liste :
// `@nodefony/framework` monte les documents RFC 9728, et la commande
// `security:mcp:key` de `@nodefony/security` propose les portes déclarées.

/** Vue minimale du conteneur de services — assez pour balayer, pas plus. */
export interface IServiceScan {
  keys(): string[];
  get(name: string): unknown;
}

/**
 * Rassemble ce que TOUS les services du conteneur déclarent protéger.
 *
 * ⭐ **Pourquoi balayer plutôt que demander à un service nommé.** Les ressources
 * protégées d'une application n'ont pas une source unique : le pare-feu en
 * déclare (une zone qui exige un jeton tiers), et un module peut en déclarer une
 * de son propre chef — la porte MCP de `@nodefony/devkit` en est le premier cas.
 * Interroger le seul `firewall` aurait laissé chaque autre module monter SON
 * document, c'est-à-dire recopier cette règle autant de fois qu'il y a de
 * sources, avec la collision de chemin en prime : `Router.createRoute` empile
 * sans vérifier, et la seconde route ne serait jamais atteinte.
 *
 * Un **registre** aurait fait le même travail, au prix d'une dépendance d'ordre :
 * un module qui s'enregistre après le `onKernelReady` du framework ne serait
 * jamais publié, et rien ne le dirait. Le balayage n'a pas ce défaut — les
 * services sont tous en place bien avant, et la question se pose au moment où
 * l'on monte.
 *
 * Le contrat est **structurel** : porter la méthode suffit, aucun import, aucune
 * interface à implémenter formellement — le même couplage que `tokenService` ou
 * `adminBroker`.
 *
 * Deux sources peuvent déclarer la MÊME ressource — une zone du pare-feu et la
 * porte MCP qu'elle couvre, typiquement — : elles sont fusionnées
 * ({@link mergeProtectedResources}), jamais départagées par leur ordre.
 *
 * @param container - conteneur de services de l'application
 * @returns les ressources déclarées, une entrée par ressource, dans l'ordre des
 *          services
 */
export function collectProtectedResources(
  container: IServiceScan,
): readonly IProtectedResourceInput[] {
  const collected: IProtectedResourceInput[] = [];
  for (const name of container.keys()) {
    const service = container.get(name);
    if (
      typeof service !== "object" ||
      service === null ||
      !("publishedProtectedResources" in service) ||
      typeof service.publishedProtectedResources !== "function"
    ) {
      continue;
    }
    let declared: unknown;
    try {
      // `Reflect.apply` : la méthode n'est connue que comme `Function` — son
      // résultat entre en `unknown`, et se vérifie juste en dessous.
      declared = Reflect.apply(
        service.publishedProtectedResources,
        service,
        [],
      );
    } catch {
      // Un service qui ne sait pas répondre ne doit pas empêcher les autres de
      // publier — et surtout pas faire tomber le boot pour un document.
      continue;
    }
    if (!Array.isArray(declared)) continue;
    for (const entry of declared) {
      if (isProtectedResourceInput(entry)) collected.push(entry);
    }
  }
  return mergeProtectedResources(collected);
}

/** Une liste de chaînes, ou rien. */
function isStringList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.every((item: unknown) => typeof item === "string")
  );
}

/**
 * Une déclaration a-t-elle la forme d'une ressource publiable ? Le contrat est
 * structurel (une méthode `publishedProtectedResources()`) : ce qu'un service rend se
 * VÉRIFIE, il ne se suppose pas.
 */
function isProtectedResourceInput(
  value: unknown,
): value is IProtectedResourceInput {
  if (typeof value !== "object" || value === null) return false;
  if (!("resource" in value) || typeof value.resource !== "string") {
    return false;
  }
  if (
    !("authorizationServers" in value) ||
    !isStringList(value.authorizationServers)
  ) {
    return false;
  }
  if (
    "additionalResources" in value &&
    value.additionalResources !== undefined &&
    !isStringList(value.additionalResources)
  ) {
    return false;
  }
  if (
    "onDemandScopes" in value &&
    value.onDemandScopes !== undefined &&
    !isStringList(value.onDemandScopes)
  ) {
    return false;
  }
  return (
    !("scopesSupported" in value) ||
    value.scopesSupported === undefined ||
    isStringList(value.scopesSupported)
  );
}

/** L'union de deux listes, dans l'ordre d'apparition. */
function union(
  first: readonly string[],
  second: readonly string[],
): readonly string[] {
  return [...new Set([...first, ...second])];
}

/**
 * Une ressource, UN document : fusionne les déclarations d'une même ressource
 * (même URI canonique) — l'union de leurs serveurs d'autorisation et de leurs
 * scopes ; le premier nom et la première documentation déclarés.
 *
 * Pourquoi fusionner plutôt que garder la première : une zone du pare-feu
 * publie sa ressource avec les émetteurs de confiance, et la porte MCP qu'elle
 * couvre publie la MÊME ressource avec les scopes de ses outils. Garder la
 * première jetait les scopes sans un mot — et un agent qui suit le document
 * demandait alors un jeton sans eux, qui n'ouvrait pas l'outil.
 *
 * @param entries - déclarations, dans l'ordre des services
 * @returns une entrée par ressource, à la place de la première déclaration
 */
export function mergeProtectedResources(
  entries: readonly IProtectedResourceInput[],
): IProtectedResourceInput[] {
  const merged: IProtectedResourceInput[] = [];
  const byResource = new Map<string, IProtectedResourceInput>();
  for (const entry of entries) {
    let key: string;
    try {
      key = canonicalResourceUri(entry.resource);
    } catch {
      // Impubliable : la route ne sera pas montée (`protectedResourceRoutePaths`).
      merged.push(entry);
      continue;
    }
    const seen = byResource.get(key);
    if (seen === undefined) {
      const first = { ...entry };
      byResource.set(key, first);
      merged.push(first);
      continue;
    }
    seen.authorizationServers = union(
      seen.authorizationServers,
      entry.authorizationServers,
    );
    if (entry.scopesSupported !== undefined) {
      seen.scopesSupported = union(
        seen.scopesSupported ?? [],
        entry.scopesSupported,
      );
    }
    if (entry.onDemandScopes !== undefined) {
      seen.onDemandScopes = union(
        seen.onDemandScopes ?? [],
        entry.onDemandScopes,
      );
    }
    if (seen.resourceName === undefined && entry.resourceName !== undefined) {
      seen.resourceName = entry.resourceName;
    }
    if (
      seen.resourceDocumentation === undefined &&
      entry.resourceDocumentation !== undefined
    ) {
      seen.resourceDocumentation = entry.resourceDocumentation;
    }
    if (entry.acceptsAccessKeys === true) seen.acceptsAccessKeys = true;
    if (entry.additionalResources !== undefined) {
      seen.additionalResources = union(
        seen.additionalResources ?? [],
        entry.additionalResources,
      );
    }
  }
  return merged;
}

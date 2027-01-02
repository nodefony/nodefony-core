import type { IBootNotice } from "../kernel/bootReport";
import { isLoopbackHostname } from "../Tools";
import type { IProtectedResourceInput } from "./protectedResource";

/** Code stable du point d'attention — c'est lui qu'un agent compare. */
export const PROTECTED_RESOURCE_CLEARTEXT = "PROTECTED_RESOURCE_CLEARTEXT";

/**
 * Un jeton ou une clé présentés à cette adresse traversent-ils le réseau EN
 * CLAIR ?
 *
 * `http` n'est admis que sur la boucle locale : le secret n'y quitte pas le
 * poste, et un certificat de développement auto-signé y est refusé par la
 * plupart des agents. Partout ailleurs, un porteur intercepté ouvre la porte à
 * la place de son titulaire (RFC 6750 §5.3).
 *
 * @param resource - URI de la ressource protégée
 * @returns `true` pour une adresse `http` hors de la boucle locale ; `false`
 *          pour une adresse illisible, que d'autres contrôles refusent
 */
export function isCleartextResource(resource: string): boolean {
  let url: URL;
  try {
    url = new URL(resource);
  } catch {
    return false;
  }
  return url.protocol === "http:" && !isLoopbackHostname(url.hostname);
}

/** L'adresse sans `compte:mot-de-passe@` : elle part au journal. */
function withoutUserInfo(resource: string): string {
  const { origin, pathname } = new URL(resource);
  return `${origin}${pathname}`;
}

/**
 * Le point d'attention « une porte protégée est publiée en clair » du bilan de
 * démarrage. Il avertit et n'arrête rien : l'application peut être sur un
 * réseau que son exploitant tient pour sûr.
 *
 * @param resources - ressources protégées de l'application
 *        (`collectProtectedResources`)
 * @returns le point à déclarer, ou `null` si aucune adresse n'est en clair
 */
export function cleartextResourceNotice(
  resources: readonly IProtectedResourceInput[],
): IBootNotice | null {
  const exposed = new Set<string>();
  for (const { resource, additionalResources } of resources) {
    if (isCleartextResource(resource)) exposed.add(withoutUserInfo(resource));
    for (const other of additionalResources ?? []) {
      if (isCleartextResource(other)) exposed.add(withoutUserInfo(other));
    }
  }
  if (exposed.size === 0) return null;
  return {
    code: PROTECTED_RESOURCE_CLEARTEXT,
    level: "warning",
    message:
      `Porte protégée publiée en http hors du poste (${[...exposed].join(", ")}) — ` +
      "les jetons et les clés des agents y voyagent en clair",
    fix: "écrire l'adresse publique en https dans la définition de la porte (authorization.resource), TLS servi par l'application ou par le relais",
  };
}

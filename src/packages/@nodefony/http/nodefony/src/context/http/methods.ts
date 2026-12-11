/**
 * Vrai pour une méthode HTTP sûre au sens de la RFC 9110 §9.2.1 (GET, HEAD,
 * OPTIONS, TRACE). Une méthode sûre ne demande, par contrat, aucun changement
 * d'état sur le serveur ; toute autre — POST, PUT, PATCH, DELETE, et toute
 * méthode d'extension inconnue — est traitée comme une modification.
 *
 * Seule source de cette liste : la défense CSRF s'en sert pour laisser passer
 * les lectures, le journal d'audit pour ne jamais écarter une modification.
 * La comparaison respecte la casse, comme la norme (§9.1 : le jeton de
 * méthode est sensible à la casse) — `get` n'est PAS `GET`, et une méthode
 * inconnue est donc traitée comme une modification. Un appelant qui veut une
 * lecture insensible à la casse normalise avant l'appel.
 *
 * Chemin chaud (appelé par requête) : un `switch` plutôt qu'un `Set`. Mesuré
 * sur des chaînes neuves — le cas d'une méthode lue sur le fil, dont le
 * hachage n'est pas encore calculé — le `Set` coûte jusqu'à 2× plus ; à
 * hachage en cache, les deux se valent.
 *
 * @param method - la méthode de la requête (`null`/`undefined` = inconnue).
 * @returns `true` quand la méthode ne demande aucun changement d'état.
 */
export function isSafeMethod(method: string | null | undefined): boolean {
  switch (method) {
    case "GET":
    case "HEAD":
    case "OPTIONS":
    case "TRACE":
      return true;
    case null:
    case undefined:
    default:
      return false;
  }
}

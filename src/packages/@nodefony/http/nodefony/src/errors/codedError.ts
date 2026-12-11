/**
 * Une erreur qui PEUT porter un `code` — système (`ENOENT`), statut HTTP
 * (`426`), code d'un pilote — lu sans en présumer le type.
 *
 * Une `Error` s'y affecte sans conversion (`const coded: ICodedError = error`),
 * et lire `code` à travers ce type évite le champ que le cœur ajoute au type
 * global `Error`, déprécié et retiré en 11.0.0. Interne au paquet : il n'est
 * pas réexporté.
 */
export interface ICodedError extends Error {
  code?: unknown;
}

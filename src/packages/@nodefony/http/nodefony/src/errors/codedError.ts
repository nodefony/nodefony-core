/**
 * Une erreur qui PEUT porter un `code`, lue sans en présumer le type.
 *
 * Réexporte la définition UNIQUE du cœur (`nodefony`) : une copie locale sans
 * balise TSDoc hériterait de la dépréciation du `code` que le cœur ajoute au
 * type global `Error`. Interne au paquet : il n'est pas réexporté.
 */
export type { ICodedError } from "nodefony";

/**
 * Contrat ÉCRIT par le build du front (`@nodefony/frontend`) et LU par le
 * serveur statique (`@nodefony/http`) : la liste des fichiers d'un `outDir`
 * dont le contenu ne change jamais sous leur nom.
 *
 * Pourquoi au cœur : les deux paquets ne se connaissent pas (aucun import
 * croisé, anti-cycle) ; le nom du fichier et sa forme sont donc posés ici,
 * une fois, et importés des deux côtés — jamais recopiés.
 */

/**
 * Chemin de la liste, relatif à l'`outDir` du build. Rangée sous `.vite/`,
 * à côté du manifeste : un dossier caché, que le serveur statique ne sert pas
 * (`dotfiles: "ignore"` par défaut).
 */
export const IMMUTABLE_ASSETS_FILE = ".vite/nodefony-immutable.json";

/**
 * `Cache-Control` d'un fichier à empreinte (RFC 9111 §5.2.2, RFC 8246) : un an,
 * et `immutable` pour que le navigateur ne le revalide pas, même au
 * rechargement de la page.
 */
export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

/**
 * Forme de {@link IMMUTABLE_ASSETS_FILE}. Les chemins sont relatifs à
 * l'`outDir` et s'écrivent en `/` sur toutes les plateformes (ce sont les
 * `fileName` du bundler).
 */
export interface IImmutableAssetsList {
  /** Version du format — un lecteur ignore une version qu'il ne connaît pas. */
  version: 1;
  /** Fichiers que le bundler a marqués `immutable` (nom dérivé du contenu). */
  files: string[];
}

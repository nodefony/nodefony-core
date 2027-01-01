/**
 * Le contrat entre le moteur et le serveur (ADR `0035-media-lecteur-generique.md`, § d) :
 * deux paramètres d'URL, rien d'autre.
 *
 * - `paff=<capacité>` sur l'URL du **manifeste** : la seule requête que l'on
 *   maîtrise aussi avec le HLS natif. Le serveur sert la copie, la copie
 *   réassemblée ou le ré-encodage. Absent : le serveur choisit seul.
 * - `entry=1&at=<ms>` sur le **segment d'arrivée** (hls.js seulement) : le
 *   serveur le répare à partir de l'image clé juste avant `at`, compté depuis
 *   le début du segment. `entry=1` seul sur une autre arrivée (segment qui ne
 *   suit pas le précédent chargé).
 */
import type { IPlayerSource, PaffCapability } from "./types";

/** Ajoute une requête à une URL, avant son fragment, qu'elle en ait déjà une ou non. */
export function withQuery(url: string, query: string): string {
  if (query === "") return url;
  const hash = url.indexOf("#");
  const base = hash < 0 ? url : url.slice(0, hash);
  const tail = hash < 0 ? "" : url.slice(hash);
  return `${base}${base.includes("?") ? "&" : "?"}${query}${tail}`;
}

/** L'URL du manifeste, capacité PAFF déclarée (ou non). */
export function manifestUrl(url: string, paff?: PaffCapability): string {
  return paff === undefined ? url : withQuery(url, `paff=${paff}`);
}

/** L'URL d'un segment d'arrivée ; `atMs` : instant visé dans ce segment, `null` s'il n'y en a pas. */
export function entryUrl(url: string, atMs: number | null): string {
  return withQuery(
    url,
    atMs === null ? "entry=1" : `entry=1&at=${Math.max(0, Math.round(atMs))}`,
  );
}

/**
 * La source est-elle un manifeste HLS (ADR `0035-media-lecteur-generique.md`, D7) ? Par
 * son type, comme `<source type>` : `application/vnd.apple.mpegurl` ou
 * `audio/mpegurl` ; sans type, par le chemin de son URL, qui finit en `.m3u8`
 * ou `.m3u` (RFC 8216 §4). Sinon c'est un fichier (moteur `file`).
 */
export function isHlsSource(source: IPlayerSource): boolean {
  const type = source.type?.split(";")[0]?.trim().toLowerCase();
  if (type !== undefined && type !== "")
    return type === "application/vnd.apple.mpegurl" || type === "audio/mpegurl";
  return /\.m3u8?$/iu.test(source.url.split(/[?#]/u)[0] ?? "");
}

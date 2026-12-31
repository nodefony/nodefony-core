/**
 * Les rendus audio d'un manifeste HLS principal (RFC 8216 §4.3.4.1,
 * `#EXT-X-MEDIA:TYPE=AUDIO`) — nodefony-core#1099. Un programme qui livre ses
 * langues en listes séparées (`URI=`) peut les faire lire TOUTES à la fois,
 * un lecteur par langue : la bascule devient un fondu, sans relance du
 * lecteur.
 *
 * Un rendu sans `URI` est mêlé à la vidéo : il ne se lit pas seul, il est
 * écarté. Fonction pure : aucun réseau.
 */

export interface IAudioRendition {
  /** `NAME` : le nom à afficher (« Français », « Version originale »). */
  readonly name: string;
  /** `LANGUAGE` tel quel (BCP 47 : `fr`, ou un code d'usage local : `qaa`). */
  readonly lang: string;
  /** Adresse de la liste, résolue contre celle du manifeste. */
  readonly url: string;
  /** `DEFAULT=YES`. */
  readonly isDefault: boolean;
  /** `AUTOSELECT=YES` (l'audiodescription ne l'est jamais). */
  readonly autoselect: boolean;
}

/** Attributs d'une ligne de manifeste : `CLÉ=valeur` ou `CLÉ="valeur, avec virgules"`. */
function attributes(line: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of line.matchAll(/[A-Z0-9-]+=(?:"[^"]*"|[^,]*)/g)) {
    // La correspondance entière est toujours là (un groupe, pour le type, ne
    // l'est jamais) : on la coupe à son premier `=`, que la clé ne contient pas.
    const pair = m[0];
    const cut = pair.indexOf("=");
    const key = pair.slice(0, cut);
    const raw = pair.slice(cut + 1);
    out.set(key, raw.startsWith('"') ? raw.slice(1, -1) : raw);
  }
  return out;
}

/** L'adresse absolue d'une `URI` de manifeste, ou `null` si elle est illisible. */
function resolve(uri: string, base: string): string | null {
  try {
    return new URL(uri, base).href;
  } catch {
    return null;
  }
}

/**
 * Les rendus audio lisibles seuls d'un manifeste principal, dans son ordre.
 *
 * @param manifest - le texte du manifeste principal
 * @param base - son adresse (absolue), pour résoudre les `URI` relatives
 */
export function parseAudioRenditions(
  manifest: string,
  base: string,
): IAudioRendition[] {
  const out: IAudioRendition[] = [];
  for (const line of manifest.split(/\r?\n/)) {
    if (!line.startsWith("#EXT-X-MEDIA:")) continue;
    const a = attributes(line.slice("#EXT-X-MEDIA:".length));
    const uri = a.get("URI");
    if (a.get("TYPE") !== "AUDIO" || uri === undefined || uri === "") continue;
    const url = resolve(uri, base);
    // Une URI illisible écarte CE rendu, pas tout le manifeste.
    if (url === null) continue;
    const lang = a.get("LANGUAGE") ?? "und";
    out.push({
      name: a.get("NAME") ?? lang,
      lang,
      url,
      isDefault: a.get("DEFAULT") === "YES",
      autoselect: a.get("AUTOSELECT") === "YES",
    });
  }
  return out;
}

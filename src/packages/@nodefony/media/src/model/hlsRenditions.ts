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

/** Un caractère de nom d'attribut (RFC 8216, § 4.2) : `A`-`Z`, `0`-`9`, `-`. */
function isKeyCode(code: number): boolean {
  return (
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2d
  );
}

/** Attributs d'une ligne de manifeste : `CLÉ=valeur` ou `CLÉ="valeur, avec virgules"`. */
function attributes(line: string): Map<string, string> {
  const out = new Map<string, string>();
  // Une seule passe, sans expression régulière : le manifeste vient du réseau,
  // et une longue suite de `-` rendait la recherche quadratique.
  let from = 0;
  for (;;) {
    const cut = line.indexOf("=", from);
    if (cut === -1) return out;
    let start = cut;
    while (start > from && isKeyCode(line.charCodeAt(start - 1))) start--;
    if (start === cut) {
      // Un `=` sans clé n'ouvre rien : sa suite peut en porter une.
      from = cut + 1;
      continue;
    }
    const quoted = line.charCodeAt(cut + 1) === 0x22;
    const close = quoted ? line.indexOf('"', cut + 2) : -1;
    const comma = close === -1 ? line.indexOf(",", cut + 1) : -1;
    const end = close !== -1 ? close + 1 : comma === -1 ? line.length : comma;
    out.set(
      line.slice(start, cut),
      quoted ? line.slice(cut + 2, end - 1) : line.slice(cut + 1, end),
    );
    from = end;
  }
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

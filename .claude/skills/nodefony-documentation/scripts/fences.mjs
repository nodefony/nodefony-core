/**
 * Blocs de code mal fermés — le défaut que ni le rendu local ni la
 * vérification des schémas ne voient.
 *
 * Une fin de bloc COLLÉE au bout d'une ligne (`ring + drivers"]```) ne ferme
 * rien : CommonMark n'accepte une clôture que seule sur sa ligne. Tout ce qui
 * suit passe alors pour du code, jusqu'à la prochaine clôture ; prettier ouvre
 * ensuite le bloc sur quatre accents graves pour « protéger » la ligne fautive,
 * et deux schémas fusionnent sans un mot. Vécu sur `observabilite.md` (#558) :
 * seul le contrôle des ancres l'a vu, par ricochet, en CI.
 *
 * ```bash
 * node .claude/skills/nodefony-documentation/scripts/fences.selftest.mjs
 * ```
 */

const FENCE_LINE = /^\s*(`{3,}|~{3,})(.*)$/;
// Du texte, puis trois accents graves ou plus en fin de ligne.
const GLUED_CLOSE = /[^`\s]\s*`{3,}\s*$/;
// Un bloc CITÉ dans un bloc (`@example` d'un TSDoc : « * ```ts ») s'ouvre par
// un préfixe et une info ; sa clôture préfixée est alors légitime.
const EMBEDDED_OPEN = /[^`\s]\s*`{3,}[A-Za-z][\w-]*\s*$/;

/**
 * Les défauts de clôture d'une page Markdown.
 *
 * @param {string} src - la source de la page
 * @returns {{ line: number, message: string }[]} un défaut par clôture collée,
 *   plus un pour un bloc resté ouvert en fin de page
 */
export function fenceDefects(src) {
  const defects = [];
  let open = null;
  let embedded = false;
  const lines = src.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(FENCE_LINE);
    if (open === null) {
      // Une info de bloc ne contient jamais d'accent grave (CommonMark §4.5) :
      // « ```ts``` » sur une ligne est du code en ligne, pas une ouverture.
      if (m && !(m[1][0] === "`" && m[2].includes("`")))
        open = { marker: m[1], line: i + 1 };
      embedded = false;
      continue;
    }
    if (
      m &&
      m[1][0] === open.marker[0] &&
      m[1].length >= open.marker.length &&
      !m[2].trim()
    ) {
      open = null;
      continue;
    }
    if (open.marker[0] !== "`") continue;
    if (EMBEDDED_OPEN.test(line)) embedded = true;
    else if (GLUED_CLOSE.test(line)) {
      if (embedded) embedded = false;
      else
        defects.push({
          line: i + 1,
          message:
            "fin de bloc collée au texte — elle ne ferme rien ; la passer seule sur sa ligne",
        });
    }
  }
  if (open !== null)
    defects.push({
      line: open.line,
      message:
        "bloc de code jamais refermé — toute la fin de la page passe pour du code",
    });
  return defects;
}

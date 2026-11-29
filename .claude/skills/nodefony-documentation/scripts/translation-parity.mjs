/**
 * Parité d'une TRADUCTION avec sa page source — la règle que `doc-lint` applique
 * à toute page qui déclare `translationOf`.
 *
 * Une traduction ne se juge pas sur les titres français du standard (« Lexique »,
 * « Pièges », « Pour aller plus loin ») : elle les porte dans sa langue. Elle se
 * juge sur ce qui ne se traduit PAS — la forme de la page. Même nombre de
 * sections, mêmes blocs de code dans le même ordre et du même langage, mêmes
 * ancres vers le code. La source, elle, passe le standard complet : une
 * traduction fidèle à sa forme en hérite.
 *
 * Que le TEXTE suive la source est l'affaire de l'empreinte (`sourceHash`,
 * `scripts/site/lib/translations.mjs#sourceFingerprint`) : une source modifiée
 * sans que sa traduction suive refuse le build du site. Les deux contrôles se
 * complètent : l'empreinte dit « la source a bougé », la parité dit « la
 * traduction a perdu ou gagné un morceau ».
 *
 * Module PUR : il reçoit deux textes et rend des messages.
 *
 * @usage import { translationParityDefects } from "./translation-parity.mjs"
 */
import { SYMBOL_ANCHOR_RE } from "./anchor-context.mjs";

/**
 * La forme d'une page : ses titres de section, ses blocs de code et ses ancres.
 *
 * @param markdown - la page entière, frontmatter compris
 * @returns `h2` (nombre de titres de niveau 2 hors code), `fences` (en-tête de
 *   chaque bloc de code, dans l'ordre : `ts`, `ts ignore`, `bash`…) et
 *   `anchors` (ancres `<fichier>#<Symbole>`, triées, sans doublon)
 */
export function documentShape(markdown) {
  const body = markdown.replace(/^---\n[\s\S]*?\n---\n/, "");
  let h2 = 0;
  const fences = [];
  let fence = null;
  for (const line of body.split("\n")) {
    const m = line.match(/^\s*(`{3,})(.*)$/);
    if (fence !== null) {
      if (m && m[1].length >= fence.length && !m[2].trim()) fence = null;
      continue;
    }
    if (m) {
      fence = m[1];
      fences.push(m[2].trim());
      continue;
    }
    if (/^##\s/.test(line)) h2 += 1;
  }
  const anchors = [
    ...new Set(
      [...body.matchAll(SYMBOL_ANCHOR_RE)].map((a) => `${a[1]}#${a[2]}`),
    ),
  ].sort();
  return { h2, fences, anchors };
}

/**
 * Les écarts de forme entre une traduction et sa source.
 *
 * @param translation - la page traduite, entière
 * @param source - la page source, entière
 * @returns un message par écart, vide si la traduction a la forme de sa source
 */
export function translationParityDefects(translation, source) {
  const t = documentShape(translation);
  const s = documentShape(source);
  const out = [];
  if (t.h2 !== s.h2)
    out.push(
      `traduction : ${t.h2} section(s) de niveau 2, la source en a ${s.h2} — une section perdue ou ajoutée`,
    );
  if (t.fences.join("\n") !== s.fences.join("\n"))
    out.push(
      `traduction : blocs de code [${t.fences.join(", ")}] ≠ source [${s.fences.join(", ")}] — même nombre, même ordre, même langage`,
    );
  const missing = s.anchors.filter((a) => !t.anchors.includes(a));
  const extra = t.anchors.filter((a) => !s.anchors.includes(a));
  if (missing.length)
    out.push(
      `traduction : ancre(s) de la source absente(s) : ${missing.join(", ")}`,
    );
  if (extra.length)
    out.push(
      `traduction : ancre(s) absente(s) de la source : ${extra.join(", ")}`,
    );
  return out;
}

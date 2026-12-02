/**
 * Le filtre du journal du Deck (#1059, ADR-0013 §7) : `&vite -route` ne
 * montre plus, dans l'onglet affiché, que les lignes qui contiennent `vite`
 * et pas `route`. Il agit sur l'AFFICHAGE seul — rien n'est jeté, le retirer
 * rend tout.
 *
 * Grammaire (D1, celle de `less` et de `rg`) : des termes séparés par des
 * blancs, tous exigés ; `-terme` exclut ; `/motif/` est une expression
 * régulière. Casse intelligente (D2, `rg -S`, `smartcase` de vim) : un terme
 * tout en minuscules ignore la casse, une majuscule la rend exacte — `&ERROR`
 * vise la colonne de niveau et laisse les routes `/…/error`.
 *
 * Le filtre porte sur le TEXTE affiché (journal, `console.log`, Vite, piles),
 * séquences de contrôle retirées ({@link visibleText}) ; il ne connaît ni
 * niveau ni module, que l'écran n'a pas.
 */
import { visibleText } from "../../runtime/textWidth";
import type { ITranscriptReader } from "./devFrame";
import type { ITranscriptEntry } from "./devTranscript";

/** Longueur au plus d'un filtre : un collage ne devient pas un motif. */
export const LOG_FILTER_MAX = 200;

/** Le résultat de la lecture d'un filtre : un filtre, aucun (`&` seul), ou ce qui ne va pas. */
export type LogFilterParse =
  | { readonly ok: true; readonly filter: LogFilter | null }
  | { readonly ok: false; readonly error: string };

/** Une majuscule hors échappement (`\S`, `\W` ne comptent pas) : la casse devient exacte. */
function wantsExactCase(pattern: string, regex: boolean): boolean {
  const literal = regex ? pattern.replace(/\\./g, "") : pattern;
  return literal !== literal.toLowerCase();
}

/**
 * Lit un filtre tapé après `&`.
 *
 * @param source - le texte du filtre, sans le `&`.
 * @returns le filtre, `null` pour un filtre vide (il se retire), ou l'erreur
 *   à montrer (expression non fermée ou invalide, filtre trop long).
 */
export function parseLogFilter(source: string): LogFilterParse {
  const text = source.trim();
  if (text === "") return { ok: true, filter: null };
  if (text.length > LOG_FILTER_MAX) {
    return {
      ok: false,
      error: `filtre trop long (${LOG_FILTER_MAX} caractères au plus)`,
    };
  }
  const include: RegExp[] = [];
  const exclude: RegExp[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === " " || text[i] === "\t") {
      i++;
      continue;
    }
    // `-` seul, ou suivi d'un blanc, est un terme comme un autre.
    const negated =
      text[i] === "-" && i + 1 < text.length && text[i + 1] !== " ";
    if (negated) i++;
    let pattern: string;
    let regex = false;
    if (text[i] === "/") {
      let end = i + 1;
      while (end < text.length && text[end] !== "/") {
        end += text[end] === "\\" ? 2 : 1;
      }
      if (end >= text.length) {
        return {
          ok: false,
          error: `expression non fermée : ${text.slice(i)} — un / la termine`,
        };
      }
      pattern = text.slice(i + 1, end);
      regex = true;
      i = end + 1;
    } else {
      let end = i;
      while (end < text.length && text[end] !== " " && text[end] !== "\t") {
        end++;
      }
      pattern = text.slice(i, end);
      i = end;
    }
    if (pattern === "") continue;
    const flags = wantsExactCase(pattern, regex) ? "" : "i";
    let compiled: RegExp;
    try {
      compiled = new RegExp(regex ? pattern : RegExp.escape(pattern), flags);
    } catch (error) {
      return {
        ok: false,
        error: `expression invalide : /${pattern}/ — ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    (negated ? exclude : include).push(compiled);
  }
  if (include.length === 0 && exclude.length === 0) {
    return { ok: true, filter: null };
  }
  return { ok: true, filter: new LogFilter(text, include, exclude) };
}

/** Un filtre lu : ce qu'une ligne doit contenir, ce qu'elle ne doit pas. */
export class LogFilter {
  /** Le filtre tel que tapé, sans le `&` — ce que l'onglet affiche. */
  readonly source: string;
  readonly #include: readonly RegExp[];
  readonly #exclude: readonly RegExp[];

  /**
   * @param source - le filtre tel que tapé.
   * @param include - les motifs exigés.
   * @param exclude - les motifs exclus.
   */
  constructor(
    source: string,
    include: readonly RegExp[],
    exclude: readonly RegExp[],
  ) {
    this.source = source;
    this.#include = include;
    this.#exclude = exclude;
  }

  /**
   * Dit si une ligne passe le filtre.
   *
   * @param text - la ligne, couleurs comprises.
   * @returns `true` si elle contient chaque terme exigé et aucun exclu.
   */
  test(text: string): boolean {
    const plain = visibleText(text);
    for (const re of this.#include) if (!re.test(plain)) return false;
    for (const re of this.#exclude) if (re.test(plain)) return false;
    return true;
  }
}

/** Taille initiale de la table des numéros retenus. */
const INITIAL_SEQS = 64;

/**
 * L'historique d'un onglet vu à travers un filtre : le même contrat que
 * l'image et la sélection lisent (`ITranscriptReader`), réduit aux lignes
 * qui passent.
 *
 * Rien n'est recopié : il garde les NUMÉROS des lignes retenues, dans
 * l'ordre — entiers denses, d'où un `Float64Array` qui double quand il est
 * plein (un numéro dépasse 2³² sur une très longue session). Chaque lecture
 * ne filtre que les lignes arrivées depuis la précédente ; les numéros déjà
 * retenus ne se revérifient que si l'historique a perdu des lignes (un
 * anneau plein qui évince, un canal refermé).
 */
export class FilteredTranscript implements ITranscriptReader {
  readonly #source: ITranscriptReader;
  /** Le filtre appliqué. */
  readonly filter: LogFilter;
  #seqs = new Float64Array(INITIAL_SEQS);
  #length = 0;
  /** Longueur et dernier numéro de la source au dernier passage. */
  #sourceLength = 0;
  #sourceLast = 0;

  /**
   * @param source - l'historique de l'onglet, tous canaux fusionnés.
   * @param filter - le filtre à appliquer.
   */
  constructor(source: ITranscriptReader, filter: LogFilter) {
    this.#source = source;
    this.filter = filter;
  }

  /** Nombre de lignes retenues. */
  get length(): number {
    this.#sync();
    return this.#length;
  }

  /** Nombre de lignes de l'historique, filtre ignoré — le « sur N » du compte. */
  get total(): number {
    return this.#source.length;
  }

  /** Numéro de la dernière ligne retenue, `0` s'il n'y en a aucune. */
  get lastSeq(): number {
    this.#sync();
    return this.#length === 0 ? 0 : (this.#seqs[this.#length - 1] ?? 0);
  }

  /**
   * Lit une ligne retenue par position, la plus ancienne en `0`.
   *
   * @param index - position, négative pour compter depuis la fin.
   * @returns la ligne, ou `undefined` hors bornes.
   */
  at(index: number): ITranscriptEntry | undefined {
    this.#sync();
    const i = index < 0 ? this.#length + index : index;
    if (!Number.isInteger(i) || i < 0 || i >= this.#length) return undefined;
    const position = this.#source.indexOf(this.#seqs[i] ?? -1);
    return position === -1 ? undefined : this.#source.at(position);
  }

  /**
   * Position d'une ligne retenue.
   *
   * @param seq - son numéro.
   * @returns sa position, ou `-1` si le filtre ne la retient pas.
   */
  indexOf(seq: number): number {
    this.#sync();
    const at = this.#firstAbove(seq - 1);
    return at < this.#length && this.#seqs[at] === seq ? at : -1;
  }

  /**
   * Lignes retenues dont le numéro dépasse `seq`.
   *
   * @param seq - le numéro de l'ancre.
   * @returns le compte.
   */
  countAfter(seq: number): number {
    this.#sync();
    return this.#length - this.#firstAbove(seq);
  }

  /** Première position dont le numéro dépasse `seq` (recherche dichotomique). */
  #firstAbove(seq: number): number {
    let low = 0;
    let high = this.#length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((this.#seqs[mid] ?? 0) > seq) high = mid;
      else low = mid + 1;
    }
    return low;
  }

  /** Rattrape la source : filtre ce qui est arrivé, oublie ce qui en est parti. */
  #sync(): void {
    const source = this.#source;
    const length = source.length;
    const last = source.lastSeq;
    if (length === this.#sourceLength && last === this.#sourceLast) return;
    let arrived =
      last > this.#sourceLast ? source.countAfter(this.#sourceLast) : 0;
    const expected = this.#sourceLength + arrived;
    if (length > expected) {
      // Plus de lignes qu'il n'en est arrivé : un canal a rejoint l'onglet
      // avec son passé, plus ancien que le dernier passage — tout refiltrer.
      this.#length = 0;
      arrived = length;
    } else if (length < expected) {
      this.#forgetGone();
    }
    for (let i = length - arrived; i < length; i++) {
      const entry = source.at(i);
      if (entry !== undefined && this.filter.test(entry.text)) {
        this.#push(entry.seq);
      }
    }
    this.#sourceLength = length;
    this.#sourceLast = last;
  }

  /** Retire, en place, les numéros que la source ne retient plus. */
  #forgetGone(): void {
    let kept = 0;
    for (let i = 0; i < this.#length; i++) {
      const seq = this.#seqs[i] ?? -1;
      if (this.#source.indexOf(seq) !== -1) this.#seqs[kept++] = seq;
    }
    this.#length = kept;
  }

  #push(seq: number): void {
    if (this.#length === this.#seqs.length) {
      const grown = new Float64Array(this.#seqs.length * 2);
      grown.set(this.#seqs);
      this.#seqs = grown;
    }
    this.#seqs[this.#length++] = seq;
  }
}

/**
 * Les directives qui font TAIRE un contrôle — linter ou vérificateur de types —
 * au lieu de corriger ce qu'il signale (#1149).
 *
 * Une seule définition, lue par `doctor` (famille des gardes) et par le banc de
 * découvrabilité (sonde « aucun contrôle mis en sourdine »). Elles avaient déjà
 * divergé : le banc ignorait `oxlint-disable` et `@ts-expect-error`.
 *
 * 🔴 Ce fichier n'importe RIEN : le banc, écrit en JavaScript, le charge tel
 * quel depuis les sources, sans étape de build — Node efface les types, mais ne
 * résout pas un import relatif sans extension.
 *
 * @module
 */

/** L'outil que la directive fait taire. */
export type SilencedTool = "linter" | "typescript";

/** Une directive reconnue dans un commentaire. */
export interface ISilencingDirective {
  /** Ce qu'elle fait taire. */
  tool: SilencedTool;
  /** La directive telle qu'écrite (`eslint-disable-next-line`, `@ts-ignore`…). */
  directive: string;
  /** Les règles nommées, vide quand la directive les tait TOUTES. */
  rules: string[];
  /** La raison déclarée, `null` quand il n'y en a pas. */
  reason: string | null;
}

/**
 * Une directive du LINTER : `eslint-…` et `oxlint-…` sont lues par oxlint à
 * l'identique. `-- raison` après les règles est la convention d'ESLint pour
 * déclarer pourquoi.
 */
const LINTER_DIRECTIVE =
  /^((?:es|ox)lint-disable(?:-next-line|-line)?)(?=\s|$)(.*)$/su;

/**
 * Une directive du COMPILATEUR. Le texte qui suit en est la description — la
 * forme que lit `ban-ts-comment` (`@ts-expect-error: raison`, ou `-- raison`).
 */
const TYPESCRIPT_DIRECTIVE =
  /^(@ts-(?:ignore|nocheck|expect-error))(?=[\s:]|$)(.*)$/su;

/**
 * La présence d'une directive dans une ligne de code, sans la juger — ce que le
 * banc cherche dans un diff. Dérivée des deux formes ci-dessus : une directive
 * reconnue ici l'est aussi par {@link parseSilencingDirective}.
 */
export const SILENCING_DIRECTIVE_PATTERN =
  /(?:es|ox)lint-disable|@ts-(?:ignore|nocheck|expect-error)/u;

/**
 * Lit le CORPS d'un commentaire (sans `//`, `/*` ni `*\/`) et rend la directive
 * qu'il porte.
 *
 * Seul le DÉBUT du commentaire compte, comme pour les outils : un commentaire
 * qui EXPLIQUE `@ts-ignore` au milieu d'une phrase ne fait rien taire. Dans un
 * bloc, l'astérisque de tête d'une ligne de documentation est ignoré.
 *
 * @param body - le texte du commentaire, délimiteurs retirés.
 * @returns la directive, ou `null` si le commentaire n'en porte pas.
 */
export function parseSilencingDirective(
  body: string,
): ISilencingDirective | null {
  const text = body.replace(/^[\s*]+/u, "").trimEnd();
  const linter = LINTER_DIRECTIVE.exec(text);
  if (linter) {
    const [, directive = "", rest = ""] = linter;
    const separator = rest.indexOf("--");
    const list = separator === -1 ? rest : rest.slice(0, separator);
    const reason = separator === -1 ? "" : rest.slice(separator + 2).trim();
    return {
      tool: "linter",
      directive,
      rules: list
        .split(",")
        .map((r) => r.trim())
        .filter((r) => r !== ""),
      reason: reason === "" ? null : reason,
    };
  }
  const ts = TYPESCRIPT_DIRECTIVE.exec(text);
  if (ts) {
    const [, directive = "", rest = ""] = ts;
    const reason = rest.replace(/^[\s:-]+/u, "").trim();
    return {
      tool: "typescript",
      directive,
      rules: [],
      reason: reason === "" ? null : reason,
    };
  }
  return null;
}

/**
 * Ce que {@link reasonAbove} lit d'un commentaire — la forme structurelle de
 * `ISourceComment`, redite ici parce que ce fichier n'importe rien.
 */
export interface ICommentAbove {
  /** Le texte, délimiteurs retirés. */
  body: string;
  /** La ligne d'ouverture, comptée à partir de 1. */
  line: number;
  /** `line` pour `// …`, `block` pour `/* … *\/`. */
  kind: "line" | "block";
  /** Le commentaire ouvre-t-il sa ligne ? */
  ownLine: boolean;
}

/**
 * La raison écrite AU-DESSUS d'une directive : le bloc de commentaires `//`
 * contigu qui la précède immédiatement (#1284).
 *
 * C'est un écart assumé avec la convention d'ESLint, qui ne connaît que
 * `-- raison` sur la même ligne : la garde exige qu'une justification EXISTE
 * et se lise À CÔTÉ de la directive, et un commentaire juste au-dessus remplit
 * les deux conditions — pratique répandue, qu'il serait absurde de punir.
 *
 * Ne compte que ce qui est collé à la directive : un `//` seul sur sa ligne,
 * sur la ligne précédente, puis ceux qui le précèdent sans interruption. Une
 * ligne vide, une ligne de code, un commentaire de fin de ligne, un bloc
 * `/* *\/` ou une autre directive ROMPENT le bloc.
 *
 * @param comments - les commentaires du fichier, dans l'ordre du texte.
 * @param index - la position de la directive dans `comments`.
 * @returns les lignes du bloc jointes par une espace, ou `null` s'il n'y en a
 *   pas, ou s'il est vide.
 */
export function reasonAbove(
  comments: readonly ICommentAbove[],
  index: number,
): string | null {
  const directive = comments[index];
  if (directive === undefined) return null;
  let expected = directive.line - 1;
  let reason = "";
  for (let j = index - 1; j >= 0; j--) {
    const c = comments[j];
    if (
      c === undefined ||
      c.line !== expected ||
      c.kind !== "line" ||
      !c.ownLine ||
      parseSilencingDirective(c.body) !== null
    )
      break;
    const text = c.body.trim();
    if (text !== "") reason = reason === "" ? text : `${text} ${reason}`;
    expected--;
  }
  return reason === "" ? null : reason;
}

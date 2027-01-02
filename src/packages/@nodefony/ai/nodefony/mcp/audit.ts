import { isPlainObject } from "nodefony";

/**
 * La trace d'un appel d'outil MCP — UNE ligne par `tools/call`, quel que soit
 * le transport.
 *
 * Tout ce qu'elle cite vient du client, donc d'une donnée NON FIABLE : nom
 * d'outil, identité déclarée (`io.modelcontextprotocol/clientInfo`), sujet du
 * jeton. Chaque champ est borné en longueur et purgé des caractères de
 * contrôle avant d'entrer au journal — un `\n` y forgerait une ligne, une
 * séquence d'échappement repeindrait le terminal du développeur, 10 Ko la
 * feraient enfler. La norme le dit : l'identité déclarée sert à l'affichage,
 * au journal et au débogage, JAMAIS à une décision — elle n'est lue qu'ici.
 */

/** Clé `_meta` où le client déclare son identité (révision `2026-07-28`). */
const CLIENT_INFO_META_KEY = "io.modelcontextprotocol/clientInfo";

/** Ce que dit la ligne quand le client ne s'est pas présenté. */
const UNDECLARED_CLIENT = "non déclaré";

/** Plafonds d'un champ cité, en unités de code UTF-16. */
const CLIENT_NAME_MAX = 64;
const CLIENT_VERSION_MAX = 32;
const TOOL_NAME_MAX = 128;
const SUBJECT_MAX = 128;

/** Issue d'un appel d'outil, telle que la porte l'a constatée. */
export type McpToolCallOutcome =
  "succeeded" | "failed" | "cancelled" | "refused";

const OUTCOME_LABELS: Readonly<Record<McpToolCallOutcome, string>> =
  Object.freeze({
    succeeded: "réussi",
    failed: "erreur",
    cancelled: "annulé",
    refused: "refusé",
  });

/**
 * Un caractère qui piloterait le terminal ou la lecture du journal : contrôles
 * C0 (dont `\n`, `\r`, `ESC`), `DEL`, contrôles C1, séparateurs de ligne et de
 * paragraphe Unicode, forçages de sens d'écriture (« Trojan Source »).
 */
function isUnsafeCode(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

/**
 * Rend un texte reçu sûr à citer dans une ligne de journal : caractères de
 * contrôle retirés, longueur bornée (suivie de `…` quand elle est coupée).
 *
 * Un texte déjà sûr est rendu tel quel, sans allocation. Une paire de
 * substitution n'est jamais coupée en deux.
 *
 * @param value - le texte reçu.
 * @param max - nombre d'unités de code gardées au plus.
 * @returns le texte à citer.
 */
export function boundLogText(value: string, max: number): string {
  let clean = value.length <= max;
  for (let i = 0; clean && i < value.length; i++) {
    if (isUnsafeCode(value.charCodeAt(i))) clean = false;
  }
  if (clean) return value;

  let out = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (isUnsafeCode(code)) continue;
    if (out.length >= max) {
      const last = out.charCodeAt(out.length - 1);
      // Une demi-paire isolée deviendrait un caractère invalide au journal.
      if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
      return `${out}…`;
    }
    out += value[i];
  }
  return out;
}

/**
 * L'identité que le client DÉCLARE dans `params._meta`, prête à citer :
 * `nom version`, ou « non déclaré ».
 *
 * Un client de la révision précédente ne se présente qu'une fois, dans les
 * paramètres d'`initialize` : sans session, ses appels suivants disent « client
 * non déclaré », et c'est exact.
 *
 * @param params - les paramètres du message reçu.
 * @returns le client, borné et purgé.
 */
export function describeClientInfo(params: unknown): string {
  if (!isPlainObject(params)) return UNDECLARED_CLIENT;
  const meta = params._meta;
  if (!isPlainObject(meta)) return UNDECLARED_CLIENT;
  const info = meta[CLIENT_INFO_META_KEY];
  if (!isPlainObject(info) || typeof info.name !== "string") {
    return UNDECLARED_CLIENT;
  }
  const name = boundLogText(info.name, CLIENT_NAME_MAX);
  if (name === "") return UNDECLARED_CLIENT;
  const version =
    typeof info.version === "string"
      ? boundLogText(info.version, CLIENT_VERSION_MAX)
      : "";
  return version === "" ? name : `${name} ${version}`;
}

/**
 * Le nom d'outil demandé, prêt à citer — celui du MESSAGE, que l'outil existe
 * ou non.
 *
 * @param params - les paramètres du message reçu.
 * @returns le nom, borné et purgé ; « ? » s'il manque.
 */
export function describeToolName(params: unknown): string {
  if (!isPlainObject(params) || typeof params.name !== "string") return "?";
  return boundLogText(params.name, TOOL_NAME_MAX) || "?";
}

/**
 * L'issue d'un appel, lue sur la réponse du moteur.
 *
 * Une annulation l'emporte sur tout : l'outil a pu rendre un résultat après
 * l'abandon, que personne n'a lu. Une erreur JSON-RPC (paramètres, outil
 * inconnu, exception) comme un résultat `isError` valent « erreur ».
 *
 * @param body - le corps de la réponse JSON-RPC.
 * @param threw - l'outil a levé.
 * @param cancelled - l'appel a été annulé, ou le client est parti.
 * @returns l'issue.
 */
export function toolCallOutcome(
  body: unknown,
  threw: boolean,
  cancelled: boolean,
): McpToolCallOutcome {
  if (cancelled) return "cancelled";
  if (threw || !isPlainObject(body) || "error" in body) return "failed";
  const result = body.result;
  return isPlainObject(result) && result.isError === true
    ? "failed"
    : "succeeded";
}

/** Ce que cite la ligne d'un appel d'outil. */
export interface IToolCallTrace {
  /** Les paramètres du `tools/call` reçu. */
  readonly params: unknown;
  /** Sujet du jeton, quand un jeton valide désigne l'appelant. */
  readonly subject: string | undefined;
  /**
   * Identifiant du jeton ou de la clé qui a servi — jamais sa valeur. Un compte
   * peut avoir plusieurs clés : sans lui, rien ne dit laquelle révoquer.
   */
  readonly credentialId?: string | undefined;
  /** Sinon : l'adresse distante, ou `stdio`. */
  readonly address: string;
  /** Durée de l'appel, en millisecondes. */
  readonly durationMs: number;
  readonly outcome: McpToolCallOutcome;
}

/**
 * Compose la ligne `INFO` d'un appel d'outil : outil, issue, durée, client
 * déclaré, appelant.
 *
 * @param trace - ce que la porte a constaté.
 * @returns la ligne, sûre à journaliser.
 */
export function formatToolCallLine(trace: IToolCallTrace): string {
  const who =
    trace.subject === undefined
      ? trace.address
      : boundLogText(trace.subject, SUBJECT_MAX);
  const credential =
    trace.credentialId === undefined
      ? ""
      : ` · justificatif ${boundLogText(trace.credentialId, SUBJECT_MAX)}`;
  return (
    `MCP — outil « ${describeToolName(trace.params)} » ` +
    `${OUTCOME_LABELS[trace.outcome]} en ${trace.durationMs.toFixed(1)} ms · ` +
    `client ${describeClientInfo(trace.params)} · appelant ${who}${credential}`
  );
}

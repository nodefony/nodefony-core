import type { UnsubscribeSource } from "nodefony";
import type { IUnsubscribeClaim } from "./UnsubscribeLinks";

/**
 * Ce que demande un `POST` reçu sur la route de désinscription (#989 D6, D11,
 * D13).
 */
export interface IUnsubscribeRequest {
  /** `one-click` : le POST de RFC 8058 ; `page` : un bouton de la page. */
  readonly source: Extract<UnsubscribeSource, "one-click" | "page">;
  /** `true` : tous les sujets du canal (`*`). */
  readonly allTopics: boolean;
}

/** Champ du formulaire de la page : `topic` (ce sujet) ou `all` (tout). */
export const UNSUBSCRIBE_SCOPE_FIELD = "scope";

/**
 * Lit le corps d'un `POST` de désinscription.
 *
 * Le formulaire de la page envoie `scope=topic` ou `scope=all`. Tout autre
 * corps — `List-Unsubscribe=One-Click` (RFC 8058 §3.2), vide, ou d'un
 * encodage que le parseur n'a pas décodé — est un clic en un geste : c'est le
 * jeton qui autorise, jamais le corps, et un client de messagerie qui omet le
 * champ ne doit pas laisser le refus en suspens.
 *
 * @param body - `request.body` tel que le pipeline l'a décodé.
 * @returns la demande, ou `null` pour un `scope` qui n'est ni `topic` ni `all`.
 */
export function readUnsubscribeRequest(
  body: unknown,
): IUnsubscribeRequest | null {
  // Chaîne (`text/*`) ou octets (type non décodé) : aucun champ, donc un clic.
  const scope: unknown =
    typeof body === "object" && body !== null && UNSUBSCRIBE_SCOPE_FIELD in body
      ? body[UNSUBSCRIBE_SCOPE_FIELD]
      : undefined;
  if (scope === undefined) return { source: "one-click", allTopics: false };
  if (scope === "topic") return { source: "page", allTopics: false };
  if (scope === "all") return { source: "page", allTopics: true };
  return null;
}

/** État atteint par une requête sur la route de désinscription. */
export type UnsubscribeState =
  /** `GET`/`HEAD` : jeton valide, la page propose de confirmer. */
  | "confirm"
  /** `POST` : refus rangé (nouveau ou déjà là). */
  | "done"
  /** Jeton illisible, altéré, scellé par une autre clé — ou module absent. */
  | "invalid"
  /** Aucun registre, ou registre qui ne répond pas : rien n'est rangé. */
  | "unavailable"
  /** `POST` dont le formulaire ne se lit pas. */
  | "bad-request";

/** Statut HTTP de chaque état. */
export const UNSUBSCRIBE_STATUS: Readonly<Record<UnsubscribeState, number>> = {
  confirm: 200,
  done: 200,
  invalid: 404,
  unavailable: 503,
  "bad-request": 400,
};

/** Ce dont la route a besoin du service — injecté, pour l'éprouver sans Kernel. */
export interface IUnsubscribeDeps {
  /** Ouvre un jeton, ou `null`. */
  open(token: string): IUnsubscribeClaim | null;
  /** `true` si un registre des désinscriptions est ouvert. */
  available(): boolean;
  /** Range le refus ; rejette si le registre ne répond pas. */
  record(
    claim: IUnsubscribeClaim,
    request: IUnsubscribeRequest,
  ): Promise<boolean>;
}

/** Issue d'une requête sur la route de désinscription. */
export interface IUnsubscribeOutcome {
  readonly state: UnsubscribeState;
  /** Le jeton ouvert (`confirm`, `done`), sinon `null`. */
  readonly claim: IUnsubscribeClaim | null;
  /** `done` : tous les sujets ont été refusés. */
  readonly allTopics: boolean;
  /** Cause du rejet du registre (`unavailable` sur `POST`), à journaliser, sinon `null`. */
  readonly error: string | null;
}

const outcome = (
  state: UnsubscribeState,
  claim: IUnsubscribeClaim | null = null,
  allTopics = false,
  error: string | null = null,
): IUnsubscribeOutcome => ({ state, claim, allTopics, error });

/**
 * Décide de ce que répond la route de désinscription (#989 D6) — la règle
 * entière, hors HTTP.
 *
 * Ordre : jeton d'abord (un inconnu n'apprend rien d'autre qu'un 404), puis
 * registre (une page qui propose de confirmer doit pouvoir tenir sa promesse),
 * puis méthode : seul `POST` écrit — un analyseur de liens ouvre tout seul le
 * `GET` d'un courriel.
 *
 * @param method - méthode HTTP de la requête.
 * @param token - jeton tel qu'il est dans l'URL.
 * @param body - corps décodé, lu seulement sur `POST`.
 * @param deps - le service, ou `null` s'il manque.
 */
export async function handleUnsubscribe(
  method: string,
  token: string,
  body: unknown,
  deps: IUnsubscribeDeps | null,
): Promise<IUnsubscribeOutcome> {
  const claim = deps?.open(token) ?? null;
  if (deps === null || claim === null) return outcome("invalid");
  if (!deps.available()) return outcome("unavailable");
  if (method !== "POST") return outcome("confirm", claim);
  const request = readUnsubscribeRequest(body);
  if (request === null) return outcome("bad-request");
  try {
    await deps.record(claim, request);
  } catch (error) {
    // Un 200 promettrait ce qui n'est pas fait : 503, et le client réessaie.
    return outcome(
      "unavailable",
      null,
      false,
      error instanceof Error ? error.message : "registre injoignable",
    );
  }
  return outcome("done", claim, request.allTopics);
}

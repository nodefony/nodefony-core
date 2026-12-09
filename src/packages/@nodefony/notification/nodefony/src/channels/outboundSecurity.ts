/**
 * La garde des requêtes sortantes, partagée par les canaux qui écrivent vers une
 * adresse venue de l'extérieur (`chat`, `webPush`) : `fetchPublic` de
 * `@nodefony/security`, chargé au premier envoi (ADR-0031 N6). Une seule copie
 * du chargement et de la forme attendue — jamais un `fetch` direct.
 */

/** Paquet qui porte la garde contre les adresses internes (ADR-0031 N6). */
export const SECURITY_PACKAGE = "@nodefony/security";

/**
 * Ce que les canaux emploient de `@nodefony/security`, décrit par sa FORME : le
 * module chargé y est affecté, si bien que la compilation refuse une signature
 * qui dériverait — sans qu'aucun type de security n'entre dans ceux de ce paquet.
 */
export interface IOutboundSecurity {
  fetchPublic(
    url: string,
    options: {
      method: string;
      headers: Record<string, string>;
      body: string | Uint8Array;
      maxBytes: number;
      timeoutMs: number;
      maxRedirects: number;
      allowPrivate: boolean;
      allowHttp: boolean;
    },
  ): Promise<{ readonly status: number }>;
  classifyDelivery(result: {
    ok: boolean;
    status: number | null;
    error: string | null;
  }): "success" | "retry" | "fail";
  readonly SsrfError: abstract new (
    ...args: never[]
  ) => Error & { readonly reason: "forbidden" | "unresolvable" };
  readonly FetchPublicError: abstract new (...args: never[]) => Error & {
    readonly reason: "timeout" | "too-many-redirects" | "network";
  };
}

/** Raison d'un échec AVANT toute réponse HTTP, telle que la garde la nomme. */
export type OutboundFailure =
  | "forbidden"
  | "unresolvable"
  | "timeout"
  | "network"
  | "too-many-redirects"
  | "error";

/**
 * Charge la garde du paquet security. Spécificateur LITTÉRAL, exprès : le
 * module importé est alors typé, et son affectation à {@link IOutboundSecurity}
 * vérifiée à la compilation — une variable rendrait `any` et ne vérifierait rien.
 */
export async function loadSecurity(): Promise<IOutboundSecurity> {
  const security: IOutboundSecurity = await import("@nodefony/security");
  return security;
}

/**
 * Nomme l'échec d'une requête sortante levé avant toute réponse, sans jamais
 * lire `error.message` : la garde y recopie l'adresse entière.
 */
export function outboundFailure(
  security: IOutboundSecurity,
  error: unknown,
): OutboundFailure {
  return error instanceof security.SsrfError ||
    error instanceof security.FetchPublicError
    ? error.reason
    : "error";
}

/**
 * Verdict d'un échec avant réponse : seule une cible INTERDITE, une
 * redirection ou une panne inconnue est définitive — une panne DNS ou réseau
 * de nuit ne doit pas tuer une alerte d'astreinte (S-notif-2).
 */
export function outboundFailureOutcome(
  failure: OutboundFailure,
): "failed" | "retry" {
  return failure === "forbidden" ||
    failure === "too-many-redirects" ||
    failure === "error"
    ? "failed"
    : "retry";
}

/**
 * Dit si `@nodefony/security` est installé, sans le charger : les canaux qui
 * écrivent vers une adresse extérieure ne sont inscrits qu'avec lui. Le
 * chargement réel attend le premier envoi, qui rend `failed` en le nommant
 * s'il échoue malgré tout.
 *
 * @param resolve - résolution d'un spécificateur (défaut : `import.meta.resolve`).
 */
export function isSecurityInstalled(
  resolve: (specifier: string) => string = (specifier) =>
    import.meta.resolve(specifier),
): boolean {
  try {
    resolve(SECURITY_PACKAGE);
    return true;
  } catch {
    return false;
  }
}

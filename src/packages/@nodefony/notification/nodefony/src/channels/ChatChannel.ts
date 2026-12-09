import type { DeliveryOutcome } from "nodefony";
import type {
  IChannelDelivery,
  INotificationChannel,
} from "../../interfaces/INotificationChannel";
import type { IChatMessage } from "../../interfaces/IChatMessage";
import type { NotifierLogSeverity } from "../Notifier";
import { NotificationError } from "../errors/NotificationError";
import { assertJsonObject } from "./jsonData";

/** Nom du canal « messagerie d'équipe ». */
export const CHAT_CHANNEL = "chat";

/** Taille sérialisée maximale du corps envoyé (octets UTF-8). */
export const CHAT_BODY_MAX_BYTES = 64 * 1024;

/** Octets de réponse lus au plus : seul le statut compte, le corps n'est jamais journalisé. */
const RESPONSE_MAX_BYTES = 1024;

/** Paquet qui porte la garde contre les adresses internes (ADR-0031 N6). */
const SECURITY_PACKAGE = "@nodefony/security";

/** Raison d'un échec AVANT toute réponse HTTP, telle que la garde la nomme. */
type ChatFailure =
  | "forbidden"
  | "unresolvable"
  | "timeout"
  | "network"
  | "too-many-redirects"
  | "error";

/**
 * Ce que le canal emploie de `@nodefony/security`, décrit par sa FORME : le
 * module chargé y est affecté, si bien que la compilation refuse une signature
 * qui dériverait — sans qu'aucun type de security n'entre dans ceux de ce paquet.
 */
export interface IChatSecurity {
  fetchPublic(
    url: string,
    options: {
      method: string;
      headers: Record<string, string>;
      body: string;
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

/** Réglages d'un {@link ChatChannel}. */
export interface IChatChannelOptions {
  /** Adresse par défaut (`notification.chat.url`), `null` sans. */
  readonly url: string | null;
  /** Délai TOTAL d'un essai, en millisecondes. */
  readonly timeoutMs: number;
  /**
   * L'adresse de CONFIGURATION peut viser un réseau privé, en `http:` comme en
   * `https:` (messagerie auto-hébergée). Jamais l'adresse d'un message.
   */
  readonly allowPrivate: boolean;
  readonly log: (message: string, severity: NotifierLogSeverity) => void;
  /** Charge la garde — défaut : `import("@nodefony/security")`. Remplacé par les bancs. */
  readonly load?: () => Promise<IChatSecurity>;
}

/** Adresse à joindre, et si elle vient de la configuration de confiance. */
interface IChatTarget {
  readonly url: string;
  readonly trusted: boolean;
}

function invalid(field: string, reason: string): NotificationError {
  // Jamais la valeur : une adresse de webhook porte un jeton (S-notif-20).
  return new NotificationError(
    `message « chat » : « ${field} » ${reason}`,
    "NOTIFICATION_INVALID_MESSAGE",
    { channel: CHAT_CHANNEL, field },
  );
}

/**
 * Vérifie la forme d'une adresse de webhook, sans résolution DNS : lisible,
 * sans identifiants, en `https:` — `http:` admis pour l'adresse de
 * configuration d'une messagerie privée. L'IP se juge à l'envoi, par la garde.
 */
function checkUrl(value: string, field: string, allowHttp: boolean): void {
  if (!URL.canParse(value))
    throw invalid(field, "n'est pas une adresse lisible");
  const url = new URL(value);
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) {
    throw invalid(field, "doit être une adresse https:");
  }
  if (url.username !== "" || url.password !== "") {
    throw invalid(field, "ne doit pas porter d'identifiants");
  }
}

/**
 * Charge la garde du paquet security. Spécificateur LITTÉRAL, exprès : le
 * module importé est alors typé, et son affectation à {@link IChatSecurity}
 * vérifiée à la compilation — une variable rendrait `any` et ne vérifierait rien.
 */
async function loadSecurity(): Promise<IChatSecurity> {
  const security: IChatSecurity = await import("@nodefony/security");
  return security;
}

/**
 * Canal `chat` : poste un message JSON vers le webhook entrant d'une messagerie
 * d'équipe, TOUJOURS par `fetchPublic` (`@nodefony/security`) — IP vérifiée puis
 * épinglée, aucune redirection suivie, délai total (ADR-0031 N6, S-notif-19).
 *
 * Verdicts : réponse 2xx → `sent` ; 408, 429, 5xx, délai, réseau, panne DNS →
 * `retry` ; adresse interne, 3xx, autre 4xx → `failed`. Rien de l'adresse ni du
 * corps n'entre au journal : l'identifiant du message, un statut ou une raison.
 */
export class ChatChannel implements INotificationChannel<IChatMessage> {
  readonly name = CHAT_CHANNEL;
  readonly #options: IChatChannelOptions;
  #security: Promise<IChatSecurity> | null = null;

  constructor(options: IChatChannelOptions) {
    this.#options = options;
  }

  /** Forme du message et adresse retenue ; lève sans jamais citer l'adresse. */
  #check(message: unknown): IChatTarget {
    if (typeof message !== "object" || message === null) {
      throw invalid("message", "doit être un objet");
    }
    const text = "text" in message ? message.text : undefined;
    const body = "body" in message ? message.body : undefined;
    if (text !== undefined && typeof text !== "string") {
      throw invalid("text", "doit être un texte");
    }
    if (body === undefined) {
      if (text === undefined || text.length === 0) {
        throw invalid("text", "est exigé sans « body »");
      }
      if (Buffer.byteLength(text, "utf8") > CHAT_BODY_MAX_BYTES) {
        throw invalid("text", `dépasse ${CHAT_BODY_MAX_BYTES} octets`);
      }
    } else {
      assertJsonObject(body, "body", CHAT_BODY_MAX_BYTES, CHAT_CHANNEL);
    }
    const url = "url" in message ? message.url : undefined;
    if (url !== undefined) {
      if (typeof url !== "string") throw invalid("url", "doit être un texte");
      checkUrl(url, "url", false);
      return { url, trusted: false };
    }
    const configured = this.#options.url;
    if (configured === null) {
      throw invalid(
        "url",
        "est absente, et notification.chat.url n'est pas configurée",
      );
    }
    checkUrl(configured, "notification.chat.url", this.#options.allowPrivate);
    return { url: configured, trusted: this.#options.allowPrivate };
  }

  /** {@inheritDoc INotificationChannel.validate} */
  validate(message: IChatMessage): void {
    this.#check(message);
  }

  /** {@inheritDoc INotificationChannel.deliver} */
  async deliver(
    message: IChatMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    const log = this.#options.log;
    let target: IChatTarget;
    try {
      target = this.#check(message);
    } catch (error) {
      log(
        `message d'équipe ${delivery.messageId} refusé : ${error instanceof NotificationError ? error.code : "invalide"}`,
        "ERROR",
      );
      return "failed";
    }
    let security: IChatSecurity;
    try {
      this.#security ??= (this.#options.load ?? loadSecurity)();
      security = await this.#security;
    } catch {
      log(
        `message d'équipe ${delivery.messageId} : ${SECURITY_PACKAGE} introuvable, la garde des adresses manque → failed`,
        "ERROR",
      );
      return "failed";
    }
    const payload = JSON.stringify(
      message.body ?? { text: message.text ?? "" },
    );
    let status: number;
    try {
      ({ status } = await security.fetchPublic(target.url, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: payload,
        maxBytes: RESPONSE_MAX_BYTES,
        timeoutMs: this.#options.timeoutMs,
        maxRedirects: 0,
        allowPrivate: target.trusted,
        allowHttp: target.trusted,
      }));
    } catch (error) {
      // Jamais `error.message` : la garde y recopie l'adresse entière.
      const failure: ChatFailure =
        error instanceof security.SsrfError ||
        error instanceof security.FetchPublicError
          ? error.reason
          : "error";
      // Une panne DNS de nuit ne doit pas tuer l'alerte d'astreinte
      // (S-notif-2) : seule une cible INTERDITE est définitive.
      const outcome: DeliveryOutcome =
        failure === "forbidden" ||
        failure === "too-many-redirects" ||
        failure === "error"
          ? "failed"
          : "retry";
      log(
        `message d'équipe ${delivery.messageId} essai ${delivery.attempt + 1} : ${failure === "forbidden" ? "adresse interne refusée" : failure} → ${outcome}`,
        outcome === "retry" && !delivery.lastAttempt ? "WARNING" : "ERROR",
      );
      return outcome;
    }
    const ok = status >= 200 && status < 300;
    const verdict = security.classifyDelivery({ ok, status, error: null });
    const outcome: DeliveryOutcome =
      verdict === "success" ? "sent" : verdict === "retry" ? "retry" : "failed";
    if (outcome !== "sent") {
      log(
        `message d'équipe ${delivery.messageId} essai ${delivery.attempt + 1} : HTTP ${status} → ${outcome}`,
        outcome === "retry" && !delivery.lastAttempt ? "WARNING" : "ERROR",
      );
    }
    return outcome;
  }
}

/**
 * Dit si `@nodefony/security` est installé, sans le charger : le canal `chat`
 * n'est inscrit qu'avec lui. Le chargement réel attend le premier envoi, qui
 * rend `failed` en le nommant s'il échoue malgré tout.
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

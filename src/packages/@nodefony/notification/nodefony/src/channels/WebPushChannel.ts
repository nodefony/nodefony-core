import {
  IN_APP_NOTIFICATION_KIND,
  type DeliveryOutcome,
  type IInAppNotification,
} from "nodefony";
import type {
  IChannelDelivery,
  INotificationChannel,
} from "../../interfaces/INotificationChannel";
import type {
  IWebPushExpiry,
  IWebPushMessage,
} from "../../interfaces/IWebPushMessage";
import type { NotifierLogSeverity } from "../Notifier";
import { NotificationError } from "../errors/NotificationError";
import { assertJsonObject } from "./jsonData";
import {
  loadSecurity,
  outboundFailure,
  outboundFailureOutcome,
  SECURITY_PACKAGE,
  type IOutboundSecurity,
} from "./outboundSecurity";
import {
  decodeBase64url,
  encryptWebPushPayload,
  isP256PublicKey,
  WEB_PUSH_MAX_PLAINTEXT_BYTES,
  type VapidAuthorizer,
} from "./webPushCrypto";

/** Nom du canal « notification poussée ». */
export const WEB_PUSH_CHANNEL = "webPush";

/** Garde par défaut d'un message, en secondes (RFC 8030 §5.2) : un jour. */
export const WEB_PUSH_DEFAULT_TTL = 86_400;

/** Plus grand TTL représentable par un service de poussée (RFC 8030 §5.2). */
const MAX_TTL = 2 ** 31 - 1;

const URGENCIES: ReadonlySet<string> = new Set([
  "very-low",
  "low",
  "normal",
  "high",
]);

/** Sujet de remplacement : 32 caractères base64url au plus (RFC 8030 §5.4). */
const TOPIC = /^[A-Za-z0-9_-]{1,32}$/;

/** Octets de réponse lus au plus : seul le statut compte. */
const RESPONSE_MAX_BYTES = 1024;

/**
 * Longueur maximale de l'adresse d'abonnement : elle vient du navigateur, donc
 * d'un tiers, et se range telle quelle avec le message. Les services réels
 * restent sous 400 caractères.
 */
const MAX_ENDPOINT_LENGTH = 4096;

/**
 * Borne des messages en attente de confirmation d'un `410`. Au-delà, la table
 * se vide : on perd des confirmations — un réessai de plus, jamais un
 * abonnement retiré à tort.
 */
const MAX_PENDING_GONE = 4096;

/** Longueur d'un identifiant de message (UUID), pour borner la charge AU DÉPÔT. */
const MESSAGE_ID_PLACEHOLDER = "00000000-0000-0000-0000-000000000000";

/** Réglages d'un {@link WebPushChannel}. */
export interface IWebPushChannelOptions {
  /** Signataire VAPID de l'application (clé lue une fois). */
  readonly vapid: VapidAuthorizer;
  /** Délai TOTAL d'un essai, en millisecondes. */
  readonly timeoutMs: number;
  /** Abonnement constaté expiré (404/410) : à supprimer par l'application. */
  readonly onExpired: (expiry: IWebPushExpiry) => void;
  readonly log: (message: string, severity: NotifierLogSeverity) => void;
  /** Charge la garde — défaut : `import("@nodefony/security")`. Remplacé par les bancs. */
  readonly load?: () => Promise<IOutboundSecurity>;
}

/** Clés décodées d'un abonnement vérifié. */
interface ISubscriptionKeys {
  readonly endpoint: string;
  readonly p256dh: Buffer;
  readonly auth: Buffer;
}

function invalid(field: string, reason: string): NotificationError {
  // Jamais la valeur : l'adresse d'abonnement est un jeton d'envoi.
  return new NotificationError(
    `message « webPush » : « ${field} » ${reason}`,
    "NOTIFICATION_INVALID_MESSAGE",
    { channel: WEB_PUSH_CHANNEL, field },
  );
}

/** Charge envoyée au navigateur : la même que celle du canal `inApp`. */
function payloadOf(
  message: IWebPushMessage,
  messageId: string,
): IInAppNotification {
  return {
    kind: IN_APP_NOTIFICATION_KIND,
    messageId,
    title: message.title ?? null,
    body: message.body,
    data: message.data ?? null,
  };
}

/**
 * Vérifie un message `webPush` — au dépôt, et de nouveau à la remise (la ligne
 * relue en base peut venir d'une autre version) — et rend ses clés décodées.
 *
 * @throws NotificationError `NOTIFICATION_INVALID_MESSAGE` ou `NOTIFICATION_INVALID_DATA`.
 */
export function checkWebPushMessage(message: unknown): ISubscriptionKeys {
  if (typeof message !== "object" || message === null) {
    throw invalid("message", "doit être un objet");
  }
  const subscription =
    "subscription" in message ? message.subscription : undefined;
  if (typeof subscription !== "object" || subscription === null) {
    throw invalid("subscription", "doit être PushSubscription.toJSON()");
  }
  const endpoint =
    "endpoint" in subscription ? subscription.endpoint : undefined;
  if (typeof endpoint !== "string" || !URL.canParse(endpoint)) {
    throw invalid("subscription.endpoint", "n'est pas une adresse lisible");
  }
  if (endpoint.length > MAX_ENDPOINT_LENGTH) {
    throw invalid(
      "subscription.endpoint",
      `dépasse ${MAX_ENDPOINT_LENGTH} caractères`,
    );
  }
  const url = new URL(endpoint);
  if (url.protocol !== "https:") {
    throw invalid("subscription.endpoint", "doit être une adresse https:");
  }
  if (url.username !== "" || url.password !== "") {
    throw invalid("subscription.endpoint", "ne doit pas porter d'identifiants");
  }
  const keys = "keys" in subscription ? subscription.keys : undefined;
  if (typeof keys !== "object" || keys === null) {
    throw invalid("subscription.keys", "doit porter p256dh et auth");
  }
  const rawP256dh = "p256dh" in keys ? keys.p256dh : undefined;
  const p256dh =
    typeof rawP256dh === "string" ? decodeBase64url(rawP256dh) : null;
  if (p256dh === null || !isP256PublicKey(p256dh)) {
    throw invalid(
      "subscription.keys.p256dh",
      "doit être une clé publique P-256 sur la courbe (65 octets, base64url)",
    );
  }
  const rawAuth = "auth" in keys ? keys.auth : undefined;
  const auth = typeof rawAuth === "string" ? decodeBase64url(rawAuth) : null;
  if (auth?.length !== 16) {
    throw invalid(
      "subscription.keys.auth",
      "doit faire 16 octets en base64url",
    );
  }
  const body = "body" in message ? message.body : undefined;
  if (typeof body !== "string" || body.length === 0) {
    throw invalid("body", "doit être un texte non vide");
  }
  const title = "title" in message ? message.title : undefined;
  if (title !== undefined && typeof title !== "string") {
    throw invalid("title", "doit être un texte");
  }
  if ("data" in message && message.data !== undefined) {
    assertJsonObject(
      message.data,
      "data",
      WEB_PUSH_MAX_PLAINTEXT_BYTES,
      WEB_PUSH_CHANNEL,
    );
  }
  const ttl = "ttl" in message ? message.ttl : undefined;
  if (
    ttl !== undefined &&
    (typeof ttl !== "number" ||
      !Number.isSafeInteger(ttl) ||
      ttl < 0 ||
      ttl > MAX_TTL)
  ) {
    throw invalid(
      "ttl",
      `doit être un entier de secondes entre 0 et ${MAX_TTL}`,
    );
  }
  const urgency = "urgency" in message ? message.urgency : undefined;
  if (
    urgency !== undefined &&
    (typeof urgency !== "string" || !URGENCIES.has(urgency))
  ) {
    throw invalid("urgency", "vaut very-low, low, normal ou high");
  }
  const topic = "topic" in message ? message.topic : undefined;
  if (
    topic !== undefined &&
    (typeof topic !== "string" || !TOPIC.test(topic))
  ) {
    throw invalid("topic", "fait 1 à 32 caractères base64url");
  }
  return { endpoint, p256dh, auth };
}

/**
 * Canal `webPush` : chiffre la notification pour le navigateur abonné (RFC
 * 8291) et la poste à son service de poussée, signée VAPID (RFC 8292), TOUJOURS
 * par `fetchPublic` (`@nodefony/security`) — l'adresse vient du navigateur,
 * elle n'atteint jamais le réseau interne (ADR-0031 N6).
 *
 * Verdicts : 2xx → `sent` (201 = accepté par le service, pas affiché) ; 404 ou
 * 410 → `failed` et abonnement signalé expiré ; 408, 429, 5xx, délai, réseau,
 * panne DNS → `retry` ; adresse interne, 3xx, autre 4xx → `failed`. Rien de
 * l'adresse, des clés ni du contenu n'entre au journal.
 */
export class WebPushChannel implements INotificationChannel<IWebPushMessage> {
  readonly name = WEB_PUSH_CHANNEL;
  readonly #options: IWebPushChannelOptions;
  #security: Promise<IOutboundSecurity> | null = null;
  /**
   * Messages dont le DERNIER essai a pris `410` : un seul `410` ne retire pas
   * l'abonnement (FCM en rend sur un abonnement neuf, puis `201`), il faut le
   * second, consécutif. Alloué au premier `410`, l'entrée part à l'essai
   * suivant quel qu'il soit.
   */
  #gone: Set<string> | null = null;

  constructor(options: IWebPushChannelOptions) {
    this.#options = options;
  }

  /** {@inheritDoc INotificationChannel.validate} */
  validate(message: IWebPushMessage): void {
    checkWebPushMessage(message);
    // La charge chiffrée a une borne de norme : la dépasser se dit AU DÉPÔT.
    const size = Buffer.byteLength(
      JSON.stringify(payloadOf(message, MESSAGE_ID_PLACEHOLDER)),
      "utf8",
    );
    if (size > WEB_PUSH_MAX_PLAINTEXT_BYTES) {
      throw new NotificationError(
        `message « webPush » : charge de ${size} octets, ${WEB_PUSH_MAX_PLAINTEXT_BYTES} au plus (RFC 8291 §4)`,
        "NOTIFICATION_INVALID_DATA",
        { channel: WEB_PUSH_CHANNEL, field: "body" },
      );
    }
  }

  /** {@inheritDoc INotificationChannel.deliver} */
  async deliver(
    message: IWebPushMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    const log = this.#options.log;
    let keys: ISubscriptionKeys;
    try {
      keys = checkWebPushMessage(message);
    } catch (error) {
      log(
        `notification poussée ${delivery.messageId} refusée : ${error instanceof NotificationError ? error.code : "invalide"}`,
        "ERROR",
      );
      return "failed";
    }
    const plaintext = Buffer.from(
      JSON.stringify(payloadOf(message, delivery.messageId)),
      "utf8",
    );
    if (plaintext.length > WEB_PUSH_MAX_PLAINTEXT_BYTES) {
      log(
        `notification poussée ${delivery.messageId} : charge de ${plaintext.length} octets → failed`,
        "ERROR",
      );
      return "failed";
    }
    let security: IOutboundSecurity;
    try {
      this.#security ??= (this.#options.load ?? loadSecurity)();
      security = await this.#security;
    } catch {
      log(
        `notification poussée ${delivery.messageId} : ${SECURITY_PACKAGE} introuvable, la garde des adresses manque → failed`,
        "ERROR",
      );
      return "failed";
    }
    const headers: Record<string, string> = {
      ttl: String(message.ttl ?? WEB_PUSH_DEFAULT_TTL),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      authorization: this.#options.vapid.authorization(keys.endpoint),
    };
    if (message.urgency !== undefined) headers.urgency = message.urgency;
    if (message.topic !== undefined) headers.topic = message.topic;
    // Retirée AVANT l'envoi : toute autre issue rompt la suite de 410.
    const goneBefore = this.#gone?.delete(delivery.messageId) === true;
    let status: number;
    try {
      ({ status } = await security.fetchPublic(keys.endpoint, {
        method: "POST",
        headers,
        body: encryptWebPushPayload(plaintext, keys.p256dh, keys.auth),
        maxBytes: RESPONSE_MAX_BYTES,
        timeoutMs: this.#options.timeoutMs,
        maxRedirects: 0,
        allowPrivate: false,
        allowHttp: false,
      }));
    } catch (error) {
      const failure = outboundFailure(security, error);
      const outcome = outboundFailureOutcome(failure);
      log(
        `notification poussée ${delivery.messageId} essai ${delivery.attempt + 1} : ${failure === "forbidden" ? "adresse interne refusée" : failure} → ${outcome}`,
        outcome === "retry" && !delivery.lastAttempt ? "WARNING" : "ERROR",
      );
      return outcome;
    }
    if (status === 410 && !goneBefore && !delivery.lastAttempt) {
      // 410 : usage des services (FCM, autopush, Apple), hors norme — et FCM en
      // rend sur un abonnement neuf. Un seul ne suffit pas : le réessai
      // confirme, ou dément.
      if (this.#gone === null) this.#gone = new Set();
      else if (this.#gone.size >= MAX_PENDING_GONE) this.#gone.clear();
      this.#gone.add(delivery.messageId);
      log(
        `notification poussée ${delivery.messageId} essai ${delivery.attempt + 1} : HTTP 410, réessai pour confirmer l'expiration → retry`,
        "INFO",
      );
      return "retry";
    }
    if (status === 404 || status === 410) {
      // 404 : abonnement expiré (RFC 8030 §7.3, MUST) — dès le premier.
      // 410 : le second consécutif, ou le dernier essai permis.
      log(
        `notification poussée ${delivery.messageId} : abonnement expiré (HTTP ${status}${status === 410 ? (goneBefore ? ", deux fois de suite" : ", dernier essai") : ""}) → failed`,
        "INFO",
      );
      this.#options.onExpired({
        endpoint: keys.endpoint,
        messageId: delivery.messageId,
        status,
      });
      return "failed";
    }
    const ok = status >= 200 && status < 300;
    const verdict = security.classifyDelivery({ ok, status, error: null });
    const outcome: DeliveryOutcome =
      verdict === "success" ? "sent" : verdict === "retry" ? "retry" : "failed";
    if (outcome !== "sent") {
      log(
        `notification poussée ${delivery.messageId} essai ${delivery.attempt + 1} : HTTP ${status} → ${outcome}`,
        outcome === "retry" && !delivery.lastAttempt ? "WARNING" : "ERROR",
      );
    }
    return outcome;
  }
}

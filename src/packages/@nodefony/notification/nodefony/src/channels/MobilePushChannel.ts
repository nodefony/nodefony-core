import type { DeliveryOutcome } from "nodefony";
import type {
  IChannelDelivery,
  INotificationChannel,
} from "../../interfaces/INotificationChannel";
import type {
  IMobilePushMessage,
  IMobilePushProvider,
} from "../../interfaces/IMobilePushMessage";
import type { NotifierLogSeverity } from "../Notifier";
import { NotificationError } from "../errors/NotificationError";
import { MemoryChannel } from "./MemoryChannel";
import { assertJsonObject } from "./jsonData";

/** Nom du canal de poussée mobile au registre. */
export const MOBILE_PUSH_CHANNEL = "mobilePush";

/**
 * Taille maximale de la charge d'un message (octets UTF-8) : `title`, `body` et
 * `data` sérialisé ENSEMBLE. APNs comme FCM refusent une notification de plus
 * de 4 Kio : au-delà, aucun service ne l'accepterait — le canal la refuse au
 * dépôt plutôt que de la voir échouer à chaque envoi. L'enveloppe propre au
 * service (clés `aps`, `notification`…) reste à la charge du fournisseur.
 */
export const MOBILE_PUSH_PAYLOAD_MAX_BYTES = 4096;

/** Longueur maximale du jeton d'appareil (caractères ASCII). */
const TOKEN_MAX_LENGTH = 4096;

/** Durée de garde maximale (secondes) : 28 jours, le plafond de FCM. */
const TTL_MAX = 2_419_200;

/** Jeton d'appareil : ASCII visible, sans blanc. */
const TOKEN = /^[\x21-\x7E]+$/u;

/** Réglages d'un {@link MobilePushChannel}. */
export interface IMobilePushChannelOptions {
  /** Journal du canal (message refusé à la remise) ; absent : silencieux. */
  readonly log?: (message: string, severity: NotifierLogSeverity) => void;
}

function invalid(field: string, reason: string): NotificationError {
  return new NotificationError(
    `message « mobilePush » : « ${field} » ${reason}`,
    "NOTIFICATION_INVALID_MESSAGE",
    { channel: MOBILE_PUSH_CHANNEL, field },
  );
}

/**
 * Vérifie la forme d'un message `mobilePush` — au dépôt, et de nouveau à la
 * remise (la ligne relue en base peut venir d'une autre version).
 *
 * @throws NotificationError `NOTIFICATION_INVALID_MESSAGE` nommant le champ,
 *   `NOTIFICATION_INVALID_DATA` pour `data`.
 */
export function checkMobilePushMessage(
  message: unknown,
): asserts message is IMobilePushMessage {
  if (typeof message !== "object" || message === null) {
    throw invalid("message", "doit être un objet");
  }
  const token = "token" in message ? message.token : undefined;
  if (
    typeof token !== "string" ||
    token.length > TOKEN_MAX_LENGTH ||
    !TOKEN.test(token)
  ) {
    throw invalid(
      "token",
      `doit être le jeton de l'appareil (ASCII visible, sans blanc, ${TOKEN_MAX_LENGTH} caractères au plus)`,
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
  // Une seule borne, celle des services : la charge ENTIÈRE. Les textes en
  // consomment une part, `data` (sérialisé une fois) se borne au reste.
  const textBytes =
    Buffer.byteLength(body, "utf8") +
    (title === undefined ? 0 : Buffer.byteLength(title, "utf8"));
  if (textBytes > MOBILE_PUSH_PAYLOAD_MAX_BYTES) {
    const limit = `au plus ${MOBILE_PUSH_PAYLOAD_MAX_BYTES} pour toute la charge`;
    throw title === undefined
      ? invalid("body", `pèse ${textBytes} octets, ${limit}`)
      : invalid("title", `et « body » pèsent ${textBytes} octets, ${limit}`);
  }
  const ttl = "ttl" in message ? message.ttl : undefined;
  if (
    ttl !== undefined &&
    (typeof ttl !== "number" ||
      !Number.isSafeInteger(ttl) ||
      ttl < 0 ||
      ttl > TTL_MAX)
  ) {
    throw invalid("ttl", `doit être un entier de secondes, de 0 à ${TTL_MAX}`);
  }
  if ("data" in message && message.data !== undefined) {
    assertJsonObject(
      message.data,
      "data",
      MOBILE_PUSH_PAYLOAD_MAX_BYTES - textBytes,
      MOBILE_PUSH_CHANNEL,
    );
  }
}

/**
 * Canal `mobilePush` : enveloppe un fournisseur ({@link IMobilePushProvider})
 * et lui apporte ce que le module porte pour tous les canaux — file, réessais,
 * rangement en base, compteurs — plus les gardes du message (jeton, textes
 * bornés, données JSON fidèles). Elles jouent au dépôt et de nouveau avant
 * chaque remise.
 *
 * @example
 * ```ts
 * // Dans le module qui apporte le fournisseur, avant `onReady` :
 * notifications.registerChannel(new MobilePushChannel(new MyPushService(config)));
 * ```
 */
export class MobilePushChannel implements INotificationChannel<IMobilePushMessage> {
  readonly name = MOBILE_PUSH_CHANNEL;
  readonly #provider: IMobilePushProvider;
  readonly #log:
    ((message: string, severity: NotifierLogSeverity) => void) | null;

  /**
   * @param provider - le fournisseur qui remet chaque message.
   * @throws NotificationError `NOTIFICATION_INVALID_PROVIDER` si le
   *   fournisseur n'a pas de nom.
   */
  constructor(
    provider: IMobilePushProvider,
    options: IMobilePushChannelOptions = {},
  ) {
    const name = provider.name;
    if (typeof name !== "string" || name.length === 0) {
      throw new NotificationError(
        "fournisseur de poussée mobile : « name » doit être un texte non vide",
        "NOTIFICATION_INVALID_PROVIDER",
        { channel: MOBILE_PUSH_CHANNEL, field: "name" },
      );
    }
    this.#provider = provider;
    this.#log = options.log ?? null;
  }

  /** Nom du fournisseur enveloppé. */
  get provider(): string {
    return this.#provider.name;
  }

  /**
   * Refuse au dépôt un message malformé.
   *
   * @throws NotificationError `NOTIFICATION_INVALID_MESSAGE`,
   *   `NOTIFICATION_INVALID_DATA`.
   */
  validate(message: IMobilePushMessage): void {
    checkMobilePushMessage(message);
  }

  /** {@inheritDoc INotificationChannel.deliver} */
  deliver(
    message: IMobilePushMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    try {
      checkMobilePushMessage(message);
    } catch (error) {
      this.#log?.(
        `poussée mobile ${delivery.messageId} refusée à la remise : ${error instanceof NotificationError ? error.code : "invalide"}`,
        "ERROR",
      );
      return Promise.resolve("failed");
    }
    return this.#provider.deliver(message, delivery);
  }
}

/** Réglages d'un {@link MemoryMobilePushProvider}. */
export interface IMemoryMobilePushProviderOptions {
  /** Verdict de chaque essai ; absent = toujours `sent`. */
  readonly respond?: (
    message: IMobilePushMessage,
    delivery: IChannelDelivery,
  ) => DeliveryOutcome;
}

/**
 * Faux fournisseur de poussée mobile EN MÉMOIRE, pour les tests d'une
 * application : il garde chaque remise (`deliveries`) et rend le verdict qu'on
 * lui dicte. Enveloppé dans le vrai {@link MobilePushChannel}, il fait passer
 * les mêmes gardes qu'en production.
 *
 * @example
 * ```ts
 * const push = new MemoryMobilePushProvider();
 * notifications.registerChannel(new MobilePushChannel(push));
 * ```
 */
export class MemoryMobilePushProvider
  extends MemoryChannel<IMobilePushMessage>
  implements IMobilePushProvider
{
  constructor(options: IMemoryMobilePushProviderOptions = {}) {
    super("memory", options.respond);
  }
}

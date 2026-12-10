import type { DeliveryOutcome } from "nodefony";
import type {
  IChannelDelivery,
  INotificationChannel,
} from "../../interfaces/INotificationChannel";
import type { ISmsMessage, ISmsProvider } from "../../interfaces/ISmsMessage";
import type { NotifierLogSeverity } from "../Notifier";
import { NotificationError } from "../errors/NotificationError";
import { MemoryChannel } from "./MemoryChannel";

/** Nom du canal SMS au registre. */
export const SMS_CHANNEL = "sms";

/**
 * Longueur maximale d'un texte quand le fournisseur n'en déclare pas
 * (unités UTF-16) : la borne la plus haute des grands fournisseurs, une dizaine
 * de segments. Elle borne aussi ce qui se range en base.
 */
export const SMS_TEXT_MAX_LENGTH = 1600;

/** E.164 (UIT-T) : `+`, premier chiffre non nul, 15 chiffres au plus. */
const E164 = /^\+[1-9][0-9]{1,14}$/u;

/** Réglages d'un {@link SmsChannel}. */
export interface ISmsChannelOptions {
  /** Journal du canal (message refusé à la remise) ; absent : silencieux. */
  readonly log?: (message: string, severity: NotifierLogSeverity) => void;
}

function invalid(field: string, reason: string): NotificationError {
  return new NotificationError(
    `message « sms » : « ${field} » ${reason}`,
    "NOTIFICATION_INVALID_MESSAGE",
    { channel: SMS_CHANNEL, field },
  );
}

function invalidProvider(
  provider: string,
  field: string,
  reason: string,
): NotificationError {
  return new NotificationError(
    `fournisseur SMS « ${provider} » : « ${field} » ${reason}`,
    "NOTIFICATION_INVALID_PROVIDER",
    { channel: SMS_CHANNEL, provider, field },
  );
}

/**
 * Vrai si `value` est un numéro E.164 canonique (`+33612345678`) — sans
 * espace, point ni tiret.
 */
export function isE164(value: unknown): value is string {
  return typeof value === "string" && E164.test(value);
}

/**
 * Vérifie la forme d'un message `sms` — au dépôt, et de nouveau à la remise
 * (la ligne relue en base peut venir d'une autre version).
 *
 * @param maxTextLength - longueur maximale du texte (unités UTF-16).
 * @throws NotificationError `NOTIFICATION_INVALID_MESSAGE` nommant le champ.
 */
export function checkSmsMessage(
  message: unknown,
  maxTextLength: number = SMS_TEXT_MAX_LENGTH,
): asserts message is ISmsMessage {
  if (typeof message !== "object" || message === null) {
    throw invalid("message", "doit être un objet");
  }
  const to = "to" in message ? message.to : undefined;
  if (!isE164(to)) {
    throw invalid(
      "to",
      "doit être un numéro E.164 (« +33612345678 » : indicatif du pays, sans espace)",
    );
  }
  const text = "text" in message ? message.text : undefined;
  if (typeof text !== "string" || text.length === 0) {
    throw invalid("text", "doit être un texte non vide");
  }
  if (text.length > maxTextLength) {
    throw invalid("text", `dépasse ${maxTextLength} caractères`);
  }
}

/**
 * Canal `sms` : enveloppe un fournisseur ({@link ISmsProvider}) et lui apporte
 * ce que le module porte pour tous les canaux — file, réessais, rangement en
 * base, compteurs — plus les gardes du SMS : numéro E.164, longueur du texte,
 * et le destinataire unique d'un fournisseur qui n'écrit qu'à son titulaire.
 * Ces gardes jouent au dépôt (la faute remonte à l'appelant) et de nouveau
 * avant chaque remise.
 *
 * @example
 * ```ts
 * // Dans le module qui apporte le fournisseur, avant `onReady` :
 * notifications.registerChannel(new SmsChannel(new MyOperatorSms(config)));
 * ```
 */
export class SmsChannel implements INotificationChannel<ISmsMessage> {
  readonly name = SMS_CHANNEL;
  readonly #provider: ISmsProvider;
  readonly #fixedRecipient: string | null;
  readonly #maxTextLength: number;
  readonly #log:
    ((message: string, severity: NotifierLogSeverity) => void) | null;

  /**
   * @param provider - le fournisseur qui remet chaque message.
   * @throws NotificationError `NOTIFICATION_INVALID_PROVIDER` si le
   *   fournisseur déclare un numéro fixe hors E.164, ou une longueur qui n'est
   *   pas un entier ≥ 1.
   */
  constructor(provider: ISmsProvider, options: ISmsChannelOptions = {}) {
    const name = provider.name;
    if (typeof name !== "string" || name.length === 0) {
      throw invalidProvider(
        "(sans nom)",
        "name",
        "doit être un texte non vide",
      );
    }
    const fixed = provider.fixedRecipient;
    if (fixed !== undefined && !isE164(fixed)) {
      throw invalidProvider(
        name,
        "fixedRecipient",
        "doit être un numéro E.164",
      );
    }
    const max = provider.maxTextLength;
    if (max !== undefined && (!Number.isSafeInteger(max) || max < 1)) {
      throw invalidProvider(name, "maxTextLength", "doit être un entier ≥ 1");
    }
    this.#provider = provider;
    this.#fixedRecipient = fixed ?? null;
    // Le fournisseur RÉDUIT la borne, il ne la relève jamais : 1 600 est le
    // plafond du module (une dizaine de segments), pour tous les fournisseurs.
    this.#maxTextLength = Math.min(
      max ?? SMS_TEXT_MAX_LENGTH,
      SMS_TEXT_MAX_LENGTH,
    );
    this.#log = options.log ?? null;
  }

  /** Nom du fournisseur enveloppé. */
  get provider(): string {
    return this.#provider.name;
  }

  /**
   * Refuse au dépôt un message malformé, ou adressé à un autre numéro que
   * celui d'un fournisseur à destinataire fixe.
   *
   * @throws NotificationError `NOTIFICATION_INVALID_MESSAGE`,
   *   `NOTIFICATION_SMS_RECIPIENT_REFUSED` (le numéro n'entre ni dans le
   *   message ni dans le contexte de l'erreur).
   */
  validate(message: ISmsMessage): void {
    this.#check(message);
  }

  /** {@inheritDoc INotificationChannel.deliver} */
  deliver(
    message: ISmsMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    try {
      this.#check(message);
    } catch (error) {
      this.#log?.(
        `SMS ${delivery.messageId} refusé à la remise : ${error instanceof NotificationError ? error.code : "invalide"}`,
        "ERROR",
      );
      return Promise.resolve("failed");
    }
    return this.#provider.deliver(message, delivery);
  }

  #check(message: unknown): asserts message is ISmsMessage {
    checkSmsMessage(message, this.#maxTextLength);
    const fixed = this.#fixedRecipient;
    if (fixed !== null && message.to !== fixed) {
      const provider = this.#provider.name;
      throw new NotificationError(
        `fournisseur SMS « ${provider} » : il n'écrit qu'au numéro de son titulaire — message vers un autre numéro refusé`,
        "NOTIFICATION_SMS_RECIPIENT_REFUSED",
        { channel: SMS_CHANNEL, provider },
      );
    }
  }
}

/** Réglages d'un {@link MemorySmsProvider}. */
export interface IMemorySmsProviderOptions {
  /** Jouer un fournisseur à destinataire fixe ({@link ISmsProvider.fixedRecipient}). */
  readonly fixedRecipient?: string;
  /** Jouer un fournisseur à texte court ({@link ISmsProvider.maxTextLength}). */
  readonly maxTextLength?: number;
  /** Verdict de chaque essai ; absent = toujours `sent`. */
  readonly respond?: (
    message: ISmsMessage,
    delivery: IChannelDelivery,
  ) => DeliveryOutcome;
}

/**
 * Faux fournisseur SMS EN MÉMOIRE, pour les tests d'une application : il garde
 * chaque remise (`deliveries`) et rend le verdict qu'on lui dicte. Enveloppé
 * dans le vrai {@link SmsChannel}, il fait passer les mêmes gardes qu'en
 * production — un numéro hors E.164 est refusé au test comme il le serait en
 * vrai.
 *
 * @example
 * ```ts
 * const sms = new MemorySmsProvider();
 * notifications.registerChannel(new SmsChannel(sms));
 * await signup(user); // le code de l'application envoie un SMS
 * expect(sms.deliveries[0]?.message.to).toBe("+33612345678");
 * ```
 */
export class MemorySmsProvider
  extends MemoryChannel<ISmsMessage>
  implements ISmsProvider
{
  readonly fixedRecipient?: string;
  readonly maxTextLength?: number;

  constructor(options: IMemorySmsProviderOptions = {}) {
    super("memory", options.respond);
    if (options.fixedRecipient !== undefined) {
      this.fixedRecipient = options.fixedRecipient;
    }
    if (options.maxTextLength !== undefined) {
      this.maxTextLength = options.maxTextLength;
    }
  }
}

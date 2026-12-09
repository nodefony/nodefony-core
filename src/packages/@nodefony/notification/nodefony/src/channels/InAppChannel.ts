import {
  IN_APP_NOTIFICATION_KIND,
  userChannel,
  type DeliveryOutcome,
  type IInAppNotification,
} from "nodefony";
import type {
  IChannelDelivery,
  INotificationChannel,
} from "../../interfaces/INotificationChannel";
import type { IInAppMessage } from "../../interfaces/IInAppMessage";
import type { NotifierLogSeverity } from "../Notifier";
import { NotificationError } from "../errors/NotificationError";
import { assertJsonObject } from "./jsonData";

/** Nom du canal « dans l'application ». */
export const IN_APP_CHANNEL = "inApp";

/** Taille sérialisée maximale de `data` (octets UTF-8). */
export const IN_APP_DATA_MAX_BYTES = 16 * 1024;

/**
 * Ce que le canal attend du temps réel : publier une charge sur un canal. C'est
 * la signature de `RealtimeService.publish` (`@nodefony/realtime`), lue par sa
 * forme — le module ne dépend pas du temps réel (ADR-0031, S-notif-4).
 */
export interface IRealtimePublisher {
  publish(channel: string, payload?: object): void;
}

/** Réglages d'un {@link InAppChannel}. */
export interface IInAppChannelOptions {
  /**
   * Rend le service temps réel, ou `null` s'il n'existe pas (encore). Appelée
   * tant qu'elle rend `null` : un module chargé après celui-ci est trouvé au
   * premier envoi.
   */
  readonly publisher: () => IRealtimePublisher | null;
  readonly log: (message: string, severity: NotifierLogSeverity) => void;
}

function invalid(field: string, reason: string): NotificationError {
  return new NotificationError(
    `message « inApp » : « ${field} » ${reason}`,
    "NOTIFICATION_INVALID_MESSAGE",
    { channel: IN_APP_CHANNEL, field },
  );
}

/**
 * Vérifie la forme d'un message `inApp` — au dépôt, et de nouveau à la remise
 * (la ligne relue en base peut venir d'une autre version).
 *
 * @throws NotificationError `NOTIFICATION_INVALID_MESSAGE` ou `NOTIFICATION_INVALID_DATA`.
 */
export function checkInAppMessage(
  message: unknown,
): asserts message is IInAppMessage {
  if (typeof message !== "object" || message === null) {
    throw invalid("message", "doit être un objet");
  }
  const to = "to" in message ? message.to : undefined;
  if (typeof to !== "string" || to.length === 0) {
    throw invalid("to", "doit être l'identifiant du compte destinataire");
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
      IN_APP_DATA_MAX_BYTES,
      IN_APP_CHANNEL,
    );
  }
}

/**
 * Canal `inApp` : publie la notification sur le canal personnel `user:<to>`,
 * que seuls les onglets de ce compte écoutent, sur tous les serveurs dès qu'un
 * bus est branché (ADR-0022 §6).
 *
 * `sent` veut dire DIFFUSÉ : personne à l'écoute, la notification est perdue
 * sans erreur. Une commande ponctuelle sans bus publie dans un processus où
 * personne n'écoute. Le choix du canal sur la présence revient à l'application.
 */
export class InAppChannel implements INotificationChannel<IInAppMessage> {
  readonly name = IN_APP_CHANNEL;
  readonly #options: IInAppChannelOptions;
  #publisher: IRealtimePublisher | null = null;

  constructor(options: IInAppChannelOptions) {
    this.#options = options;
  }

  /** Le service temps réel, résolu au premier besoin puis gardé. */
  #resolve(): IRealtimePublisher | null {
    this.#publisher ??= this.#options.publisher();
    return this.#publisher;
  }

  /** {@inheritDoc INotificationChannel.validate} */
  validate(message: IInAppMessage): void {
    checkInAppMessage(message);
    if (this.#resolve() === null) {
      throw new NotificationError(
        "canal « inApp » indisponible : aucun service temps réel (installer et déclarer @nodefony/realtime)",
        "NOTIFICATION_CHANNEL_UNAVAILABLE",
        { channel: IN_APP_CHANNEL },
      );
    }
  }

  /** {@inheritDoc INotificationChannel.deliver} */
  deliver(
    message: IInAppMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    const log = this.#options.log;
    try {
      checkInAppMessage(message);
    } catch (error) {
      log(
        `notification ${delivery.messageId} refusée : ${error instanceof NotificationError ? error.code : "invalide"}`,
        "ERROR",
      );
      return Promise.resolve("failed");
    }
    const publisher = this.#resolve();
    if (publisher === null) {
      log(
        `notification ${delivery.messageId} : aucun service temps réel → failed`,
        "ERROR",
      );
      return Promise.resolve("failed");
    }
    const payload: IInAppNotification = {
      kind: IN_APP_NOTIFICATION_KIND,
      messageId: delivery.messageId,
      title: message.title ?? null,
      body: message.body,
      data: message.data ?? null,
    };
    try {
      publisher.publish(userChannel(message.to), payload);
      return Promise.resolve("sent");
    } catch (error) {
      // Le hub refuse une charge par un TypeError : réessayer n'y changera
      // rien. Toute autre panne (hub pas encore prêt, bus) est passagère.
      const outcome: DeliveryOutcome =
        error instanceof TypeError ? "failed" : "retry";
      log(
        `notification ${delivery.messageId} essai ${delivery.attempt + 1} : publication refusée → ${outcome}`,
        outcome === "retry" && !delivery.lastAttempt ? "WARNING" : "ERROR",
      );
      return Promise.resolve(outcome);
    }
  }
}

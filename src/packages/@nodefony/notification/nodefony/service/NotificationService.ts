import { randomUUID } from "node:crypto";
import {
  AUTO_STORE,
  EMPTY_INFRA,
  Module,
  Service,
  durableStoreRemedy,
  getDeliveryOutboxFactory,
  injectable,
  listDeliveryOutboxes,
  readStoreConnector,
  readStoreLocation,
  resolveAutoStore,
  storeConnectivity,
  type IDeliveryOutbox,
} from "nodefony";
import type { INotificationService } from "../interfaces/INotificationService";
import type {
  INotificationChannel,
  INotificationChannelRegistry,
  ISendOptions,
  NotificationChannelName,
  RoutedMessageIds,
  RoutedNotification,
} from "../interfaces/INotificationChannel";
import type { INotificationConfig } from "../config/config";
import { defineNotificationConfig } from "../config/defineModuleConfig";
import { Notifier, type INotifierStatus } from "../src/Notifier";
import { NotificationError } from "../src/errors/NotificationError";
import {
  MailChannel,
  nodemailerTransport,
  readMailConnection,
  type IMailConnection,
} from "../src/channels/MailChannel";

/** Minuteur réel, sans retenir l'arrêt du processus. */
function schedule(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * Joindre un utilisateur : envoi DIRECT par canal, ou notification ROUTÉE sur
 * plusieurs canaux (ADR-0031 N2). Nom au conteneur : `notification`.
 *
 * Cycle de vie : le rangement se résout au démarrage du Kernel (`onBoot`, la
 * base est connectée), la reprise des messages rangés part à `onReady` (les
 * canaux sont inscrits), l'arrêt rend les baux (`onTerminate`). Un canal
 * s'inscrit donc avant `onReady` — au démarrage du module qui l'apporte.
 *
 * @example
 * ```ts
 * const notifications = this.get<NotificationService>("notification");
 * await notifications.send("mail", { to, subject: "Mot de passe oublié" });
 * ```
 */
@injectable()
class NotificationService extends Service implements INotificationService {
  module: Module;
  private readonly cfg: INotificationConfig;
  readonly #notifier: Notifier;
  readonly #mail: MailChannel | null;

  constructor(module: Module) {
    // La config que le module a VALIDÉE à `onKernelRegister`, relue par le même
    // builder, jamais affirmée.
    const merged = defineNotificationConfig(module.options);
    super(
      "notification",
      module.container ?? undefined,
      module.notificationsCenter,
      merged,
    );
    this.module = module;
    this.cfg = merged;
    this.#notifier = new Notifier({
      maxQueue: merged.maxQueue,
      maxConcurrent: merged.maxConcurrent,
      maxRetries: merged.maxRetries,
      instanceId: randomUUID(),
      leaseMs: merged.leaseMs,
      sweepIntervalMs: merged.sweepIntervalMs,
      now: Date.now,
      schedule,
      newMessageId: () => randomUUID(),
      log: (message, severity) => this.log(message, severity),
    });
    this.#mail = merged.enabled ? this.#openMail() : null;
    if (merged.enabled) {
      this.kernel?.once("onBoot", () => this.#open());
      this.kernel?.once("onReady", () => {
        void this.#notifier.recover();
      });
      this.kernel?.once("onTerminate", async () => {
        await this.#notifier.stop();
        await this.#mail?.close();
      });
    }
  }

  /**
   * Inscrit le canal courriel si `notification.mail.url` est posé — sinon le
   * dit, sans empêcher le démarrage (S-notif-25). Une URL illisible est écartée
   * avec une ERREUR : le reste du module sert. Le transport, lui, attend le
   * premier envoi.
   */
  #openMail(): MailChannel | null {
    const { url, from } = this.cfg.mail;
    if (url === null) {
      this.log(
        "canal courriel non inscrit : notification.mail.url absente (NF_NOTIFICATION_MAIL_URL)",
        "INFO",
      );
      return null;
    }
    let connection: IMailConnection;
    try {
      connection = readMailConnection(url);
    } catch (error) {
      this.log(
        `canal courriel non inscrit : ${error instanceof Error ? error.message : String(error)}`,
        "ERROR",
      );
      return null;
    }
    for (const removed of connection.removed) {
      this.log(
        `notification.mail.url : option « ${removed} » retirée`,
        "WARNING",
      );
    }
    const mail = new MailChannel({
      from,
      transport: nodemailerTransport(connection.href),
      log: (message, severity) => this.log(message, severity),
    });
    this.#notifier.registerChannel(mail);
    this.log(`canal courriel inscrit → ${connection.display}`, "INFO");
    return mail;
  }

  /** {@inheritDoc INotificationService.registerChannel} */
  registerChannel<K extends NotificationChannelName>(
    channel: INotificationChannel<INotificationChannelRegistry[K]> & {
      readonly name: K;
    },
  ): void {
    this.#notifier.registerChannel(channel);
  }

  /** {@inheritDoc INotificationService.send} */
  send<K extends NotificationChannelName>(
    channel: K,
    message: INotificationChannelRegistry[K],
    options?: ISendOptions,
  ): Promise<string> {
    return this.#notifier.send(channel, message, options);
  }

  /** {@inheritDoc INotificationService.notify} */
  notify(
    notification: RoutedNotification,
    options?: ISendOptions,
  ): Promise<RoutedMessageIds> {
    return this.#notifier.notify(notification, options);
  }

  /** {@inheritDoc INotificationService.status} */
  status(): INotifierStatus & { readonly enabled: boolean } {
    return { enabled: this.cfg.enabled, ...this.#notifier.status() };
  }

  /**
   * Résout le rangement (`store`) et ouvre la file. Doctrine des stores du
   * framework : un rangement EXPLICITE qui ne s'ouvre pas avorte le démarrage
   * en production, et retombe en mémoire, annoncé, ailleurs.
   */
  #open(): void {
    const configured = this.cfg.store;
    let name = configured;
    let reason = `store explicitement configuré ("${configured}")`;
    const connectivity = storeConnectivity(this.kernel);
    if (name === AUTO_STORE) {
      const auto = resolveAutoStore(
        "durable",
        this.kernel?.infra ?? EMPTY_INFRA,
        listDeliveryOutboxes(),
        "memory",
        connectivity,
      );
      name = auto.store;
      reason = auto.reason;
      this.log(`notification.store "auto" → "${name}" (${reason})`, "INFO");
    }
    const production = this.kernel?.environment === "production";
    let outbox: IDeliveryOutbox<unknown> | null = null;
    if (name !== "memory") {
      try {
        const factory = getDeliveryOutboxFactory(name);
        if (factory === undefined) {
          throw new NotificationError(
            `inconnu (enregistrés : ${listDeliveryOutboxes().join(", ")})`,
            "NOTIFICATION_UNKNOWN_STORE",
          );
        }
        outbox = factory();
      } catch (error) {
        const message = `notification.store "${name}" : ${error instanceof Error ? error.message : String(error)}`;
        if (production) {
          throw new NotificationError(
            `${message} — démarrage interrompu`,
            "NOTIFICATION_STORE_UNAVAILABLE",
            { store: name },
          );
        }
        this.log(
          `${message} — les messages attendront en mémoire, perdus à l'arrêt`,
          "CRITIC",
        );
        name = "memory";
        reason = `repli : ${message}`;
      }
    }
    if (outbox === null && production) {
      this.log(
        `notification.store "memory" en PRODUCTION — un message en attente est perdu à l'arrêt. ` +
          durableStoreRemedy(connectivity),
        "WARNING",
      );
    }
    this.kernel?.registerStoreResolution({
      brick: "notification",
      nature: "durable",
      configured,
      resolved: name,
      available: listDeliveryOutboxes(),
      reason,
      configPath: "notification.store",
      location: readStoreLocation(outbox),
      connector: readStoreConnector(outbox),
    });
    this.#notifier.start(outbox);
  }
}

export default NotificationService;

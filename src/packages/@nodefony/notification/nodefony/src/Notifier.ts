import {
  DeliveryQueue,
  type DeliveryOutcome,
  type DeliverySettlement,
  type IDeliveryJob,
  type IDeliveryOutbox,
  type IDeliveryRecord,
  type IOutboxRecord,
  type IUnsubscribeStore,
  type UnsubscribeSource,
  UNSUBSCRIBE_ALL_TOPICS,
  UNSUBSCRIBE_FIELD_LENGTHS,
} from "nodefony";
import type {
  IDepositContext,
  INotificationChannel,
  INotificationTransaction,
  ISendOptions,
  IUnsubscribeLink,
} from "../interfaces/INotificationChannel";
import { NotificationError } from "./errors/NotificationError";
import {
  CHANNEL_NAME,
  DEFAULT_UNSUBSCRIBE_TOPIC,
  assertTopic,
  type IUnsubscribeClaim,
} from "./unsubscribe/UnsubscribeLinks";
import { OutboxWriter } from "./OutboxWriter";

/** File de la boîte d'envoi propre aux notifications (colonne `queue`). */
export const NOTIFICATION_QUEUE = "notification";

/**
 * Version du format de `body` dans la boîte d'envoi : `{ channel, message }`.
 * Une ligne d'une autre version n'est jamais jetée (ADR-0031 N3, décision D2).
 */
export const NOTIFICATION_FORMAT_VERSION = 1;

/** Gravité d'une ligne de journal du notificateur. */
export type NotifierLogSeverity = "ERROR" | "WARNING" | "INFO" | "DEBUG";

/**
 * Réglages et dépendances d'un {@link Notifier}. Les fonctions sont des
 * PROPRIÉTÉS, appelées détachées : elles ne doivent rien attendre de `this`.
 */
export interface INotifierOptions {
  /** Messages en attente au plus, réessais compris (entier ≥ 1). */
  readonly maxQueue: number;
  /** Envois en vol au plus (entier ≥ 1). */
  readonly maxConcurrent: number;
  /** Réessais au plus après le premier essai (entier ≥ 0). */
  readonly maxRetries: number;
  /** Identifiant de l'instance : détenteur des baux de la boîte d'envoi. */
  readonly instanceId: string;
  /** Durée d'un bail, prolongé à chaque balayage (millisecondes). */
  readonly leaseMs: number;
  /** Période du balayage : prolongation des baux, reprise des orphelins. */
  readonly sweepIntervalMs: number;
  /** Horloge, en millisecondes depuis l'époque Unix. */
  readonly now: () => number;
  /** Minuteur annulable (posé en `unref()` pour un minuteur réel). */
  readonly schedule: (fn: () => void, ms: number) => () => void;
  /**
   * Tirage uniforme dans `[0, 1)` qui déphase le balayage entre instances
   * (défaut `Math.random`). Injecté pour des tests déterministes.
   */
  readonly random?: () => number;
  /** Crée l'identifiant d'un message neuf. */
  readonly newMessageId: () => string;
  /** Écrit une ligne de journal ; aucun corps de message n'y entre. */
  readonly log: (message: string, severity: NotifierLogSeverity) => void;
  /** Délai avant le réessai qui suit l'essai `attempt` (défaut de la file). */
  readonly backoff?: (attempt: number) => number;
  /**
   * Fabrique la désinscription d'un message promotionnel (#989 D4) ; lève, en
   * nommant la cause, quand l'application ne peut pas en fabriquer. Absente :
   * tout message promotionnel est refusé.
   */
  readonly unsubscribeLink?: (
    channel: string,
    recipient: string,
    topic: string,
    messageId: string | null,
  ) => IUnsubscribeLink;
}

/**
 * Contexte de tout message transactionnel : partagé, aucune allocation par
 * envoi — et défaut d'un canal appelé directement, hors du dépôt.
 */
export const TRANSACTIONAL: IDepositContext = Object.freeze({
  purpose: "transactional",
  unsubscribe: null,
});

/** Instantané d'un notificateur (compteurs au vocabulaire ADR-0021 S9). */
export interface INotifierStatus {
  /** Rangement en base branché (`true`), ou attente en mémoire seule. */
  readonly durable: boolean;
  /**
   * Registre des désinscriptions branché : sans lui, tout message promotionnel
   * est refusé (ADR-0031 N8).
   */
  readonly unsubscribes: boolean;
  readonly channels: readonly string[];
  readonly sentTotal: number;
  readonly failedTotal: number;
  readonly droppedTotal: number;
  readonly pending: number;
  readonly inFlight: number;
}

/** Un objet JavaScript ordinaire (corps relu de la base, message déposé). */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Le moteur du module : registre des canaux, file d'envoi commune, boîte
 * d'envoi durable et ses baux. Aucune dépendance au Kernel — horloge, minuteur,
 * identifiants et journal sont injectés, ce qui le rend éprouvable sans
 * serveur ; le service du module le branche au cycle de vie.
 *
 * - **Sans base** : le message attend en mémoire ; une perte (file pleine,
 *   arrêt) est comptée et journalisée.
 * - **Avec base** : le message est rangé AVANT de partir — dans la transaction
 *   de l'appelant s'il en donne une —, sous le bail de cette instance, puis
 *   remis à la file après validation. Le balayage prolonge les baux et reprend
 *   ceux d'une instance morte ; l'arrêt rend les baux.
 *
 * Une notification routée passe par l'envoi direct de chaque canal : une seule
 * file, les mêmes réessais, les mêmes compteurs (ADR-0031 N2).
 */
/**
 * Gigue du balayage : le délai de réarmement est tiré dans
 * `[1 − SWEEP_JITTER, 1] × sweepIntervalMs`. Des instances démarrées ensemble
 * (déploiement progressif) balaieraient sinon en phase, chacune relisant les
 * mêmes candidats pour n'en gagner aucun. Vers le BAS seulement : un balayage
 * n'est jamais plus tardif que la période, donc l'invariant
 * `leaseMs ≥ 2 × sweepIntervalMs` tient sans rien changer au schéma.
 */
const SWEEP_JITTER = 0.2;

export class Notifier {
  readonly #options: INotifierOptions;
  readonly #channels = new Map<
    string,
    INotificationChannel<unknown, unknown>
  >();
  #queue: DeliveryQueue<unknown, string> | null = null;
  #outbox: IDeliveryOutbox<unknown> | null = null;
  #writer: OutboxWriter | null = null;
  #unsubscribes: IUnsubscribeStore | null = null;
  #cancelSweep: (() => void) | null = null;
  #sweeping: Promise<void> | null = null;
  /** Lignes illisibles déjà signalées : une ligne de journal par processus. */
  #reported: Set<string> | null = null;
  #stopped = false;
  /**
   * Attentes d'issue de {@link Notifier.sendAndWait}, par identifiant.
   * Paresseux : `null` tant que personne n'attend, et de nouveau `null` quand
   * la dernière attente est servie — un envoi ordinaire ne paie qu'un test.
   */
  #waiters: Map<string, (outcome: DeliverySettlement | null) => void> | null =
    null;

  /** @param options - {@link INotifierOptions}. */
  constructor(options: INotifierOptions) {
    this.#options = options;
  }

  /**
   * Inscrit un canal sous son nom.
   *
   * @throws NotificationError `NOTIFICATION_CHANNEL_TAKEN` si le nom est pris,
   *   `NOTIFICATION_INVALID_CHANNEL` s'il sort de l'alphabet borné des noms
   *   (il entre dans la clé du registre des refus, #989 D10).
   */
  registerChannel(channel: INotificationChannel<unknown, unknown>): void {
    if (typeof channel.name !== "string" || !CHANNEL_NAME.test(channel.name)) {
      throw new NotificationError(
        `nom de canal invalide (${JSON.stringify(channel.name)}) — 1 à ${UNSUBSCRIBE_FIELD_LENGTHS.channel} caractères parmi lettres, chiffres, « . _ : - »`,
        "NOTIFICATION_INVALID_CHANNEL",
      );
    }
    if (this.#channels.has(channel.name)) {
      throw new NotificationError(
        `canal « ${channel.name} » déjà inscrit`,
        "NOTIFICATION_CHANNEL_TAKEN",
        { channel: channel.name },
      );
    }
    this.#channels.set(channel.name, channel);
  }

  /** Vrai une fois {@link Notifier.start} appelé, jusqu'à l'arrêt. */
  get started(): boolean {
    return this.#queue !== null && !this.#stopped;
  }

  /**
   * Ouvre la file. Synchrone : un envoi est possible dès le retour. La reprise
   * des messages rangés attend {@link Notifier.recover}, quand tous les canaux
   * sont inscrits.
   *
   * @param outbox - boîte d'envoi durable, ou `null` pour l'attente en mémoire.
   * @param unsubscribes - registre des désinscriptions, consulté avant chaque
   *   dépôt promotionnel ; `null` (sans base) refuse tout message promotionnel
   *   (ADR-0031 N8), les messages de service partent toujours.
   */
  start(
    outbox: IDeliveryOutbox<unknown> | null,
    unsubscribes: IUnsubscribeStore | null = null,
  ): void {
    if (this.#queue !== null) return;
    const o = this.#options;
    const log = o.log;
    this.#outbox = outbox;
    this.#unsubscribes = unsubscribes;
    this.#writer =
      outbox === null
        ? null
        : new OutboxWriter(outbox, o.instanceId, (error, messageId) => {
            log(
              `message ${messageId} : écriture en base en échec — ${describe(error)}`,
              "ERROR",
            );
          });
    const channels = this.#channels;
    const writer = this.#writer;
    this.#queue = new DeliveryQueue<unknown, string>({
      maxQueue: o.maxQueue,
      maxConcurrent: o.maxConcurrent,
      maxRetries: o.maxRetries,
      newMessageId: o.newMessageId,
      now: o.now,
      schedule: o.schedule,
      ...(o.backoff === undefined ? {} : { backoff: o.backoff }),
      ...(writer === null ? {} : { store: writer }),
      send: (job: IDeliveryJob<unknown, string>): Promise<DeliveryOutcome> => {
        if (writer?.isLost(job.messageId) === true) {
          return Promise.resolve("cancelled");
        }
        const channel = channels.get(job.context ?? "");
        if (channel === undefined) {
          return Promise.reject(
            new NotificationError(
              `canal « ${job.context ?? ""} » absent`,
              "NOTIFICATION_UNKNOWN_CHANNEL",
            ),
          );
        }
        // L'essai EST la livraison décrite au canal : aucune allocation de plus.
        return channel.deliver(job.payload, job);
      },
      onSettled: (job, settlement: DeliverySettlement) => {
        if (this.#waiters !== null) this.#serve(job.messageId, settlement);
        if (settlement === "failed" || settlement === "dropped") {
          log(
            `message ${job.messageId} (${job.context ?? "?"}) : ${settlement === "failed" ? "échec définitif" : "perdu, file pleine"} après ${job.attempt + 1} essai(s)`,
            "WARNING",
          );
        }
      },
      onSaturated: (dropped) => {
        log(
          `file des notifications pleine : ${dropped} message(s) perdu(s) depuis le démarrage`,
          "WARNING",
        );
      },
      onError: (error, job) => {
        log(`message ${job?.messageId ?? "?"} : ${describe(error)}`, "ERROR");
      },
    });
  }

  /**
   * Envoi DIRECT : dépose un message pour un canal.
   *
   * @returns l'identifiant stable du message, le même à chaque essai.
   * @throws NotificationError avant tout dépôt : notificateur non démarré,
   *   canal inconnu, message refusé par le canal (`validate`), délai invalide,
   *   transaction sans `afterCommit`, nature ou sujet invalide, message
   *   promotionnel impossible (canal sans promotionnel, plusieurs
   *   destinataires, aucun lien de désinscription, aucun registre des
   *   désinscriptions), destinataire désinscrit du sujet
   *   (`NOTIFICATION_RECIPIENT_UNSUBSCRIBED`). Un registre qui ne répond pas
   *   fait échouer l'envoi promotionnel : dans le doute, on n'écrit pas.
   */
  async send(
    channel: string,
    message: unknown,
    options?: ISendOptions,
  ): Promise<string> {
    return this.#send(channel, message, options, false);
  }

  /**
   * Envoi direct dont l'appelant attend l'issue : même dépôt que
   * {@link Notifier.send}, l'attente étant inscrite AVANT le dépôt — une
   * remise plus rapide que le retour de l'appel (canal en mémoire) ne peut
   * donc pas la devancer.
   *
   * @returns l'identifiant et la promesse de l'issue finale ; `null` si les
   *   notifications s'arrêtent avant.
   * @throws comme {@link Notifier.send}, avant tout dépôt.
   */
  async sendAndWait(
    channel: string,
    message: unknown,
    options?: ISendOptions,
  ): Promise<{
    readonly messageId: string;
    readonly settled: Promise<DeliverySettlement | null>;
  }> {
    const watch: { settled: Promise<DeliverySettlement | null> | null } = {
      settled: null,
    };
    const messageId = await this.#send(channel, message, options, (id) => {
      watch.settled = this.#watch(id);
    });
    return {
      messageId,
      // Toujours posée : `#send` l'inscrit avant tout dépôt réussi.
      settled: watch.settled ?? Promise.resolve(null),
    };
  }

  async #send(
    channel: string,
    message: unknown,
    options: ISendOptions | undefined,
    beforeDeposit: ((messageId: string) => void) | false,
  ): Promise<string> {
    const queue = this.#ready();
    const topic = readTopic(options);
    const target = this.#channel(channel);
    // Tiré AVANT le lien : l'en-tête de désinscription porte le message (D12).
    const messageId = this.#options.newMessageId();
    const context = this.#assertMessage(target, message, topic, messageId);
    const delayMs = readDelay(options);
    const transaction = options?.transaction;
    assertCommitHook(transaction);
    if (context.unsubscribe !== null) {
      await this.#assertSubscribed(target, message, context.unsubscribe.topic);
    }
    if (beforeDeposit === false) {
      return this.#deposit(
        queue,
        target,
        message,
        context,
        messageId,
        delayMs,
        transaction,
      );
    }
    // L'attente s'inscrit au dernier moment sûr : tout refus est passé, le
    // dépôt n'a pas commencé. Un dépôt qui échoue la retire.
    beforeDeposit(messageId);
    try {
      return await this.#deposit(
        queue,
        target,
        message,
        context,
        messageId,
        delayMs,
        transaction,
      );
    } catch (error) {
      this.#serve(messageId, null);
      throw error;
    }
  }

  /** Inscrit l'attente de l'issue d'un message. */
  #watch(messageId: string): Promise<DeliverySettlement | null> {
    const waiters = (this.#waiters ??= new Map());
    return new Promise((resolve) => {
      waiters.set(messageId, resolve);
    });
  }

  /** Rend son issue à l'attente d'un message, s'il y en a une. */
  #serve(messageId: string, outcome: DeliverySettlement | null): void {
    const waiters = this.#waiters;
    if (waiters === null) return;
    const resolve = waiters.get(messageId);
    if (resolve === undefined) return;
    waiters.delete(messageId);
    if (waiters.size === 0) this.#waiters = null;
    resolve(outcome);
  }

  /**
   * Notification ROUTÉE : un message par canal, chacun déposé par l'envoi
   * direct, mêmes options pour tous (délai, transaction).
   *
   * @param messages - nom du canal → message de ce canal.
   * @returns nom du canal → identifiant du message déposé.
   * @throws NotificationError avant tout dépôt si un canal est inconnu ou
   *   refuse son message, ou si un destinataire promotionnel s'est désinscrit.
   */
  async notify(
    messages: Readonly<Record<string, unknown>>,
    options?: ISendOptions,
  ): Promise<Record<string, string>> {
    const queue = this.#ready();
    const entries: [string, unknown][] = Object.entries(messages).filter(
      ([, message]) => message !== undefined,
    );
    const topic = readTopic(options);
    const targets: INotificationChannel<unknown, unknown>[] = [];
    const contexts: IDepositContext[] = [];
    const messageIds: string[] = [];
    for (const [channel, message] of entries) {
      const target = this.#channel(channel);
      const messageId = this.#options.newMessageId();
      targets.push(target);
      messageIds.push(messageId);
      contexts.push(this.#assertMessage(target, message, topic, messageId));
    }
    const delayMs = readDelay(options);
    const transaction = options?.transaction;
    assertCommitHook(transaction);
    // Tous les refus AVANT le premier dépôt : une notification part entière.
    for (let i = 0; i < entries.length; i++) {
      const unsubscribe = contexts[i]?.unsubscribe;
      const target = targets[i];
      const entry = entries[i];
      if (
        unsubscribe === undefined ||
        unsubscribe === null ||
        target === undefined ||
        entry === undefined
      ) {
        continue;
      }
      await this.#assertSubscribed(target, entry[1], unsubscribe.topic);
    }
    const ids: Record<string, string> = {};
    // Une à une : dans une transaction, les écritures se suivent.
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const target = targets[i];
      const context = contexts[i];
      const messageId = messageIds[i];
      if (
        entry === undefined ||
        target === undefined ||
        context === undefined ||
        messageId === undefined
      ) {
        continue;
      }
      ids[entry[0]] = await this.#deposit(
        queue,
        target,
        entry[1],
        context,
        messageId,
        delayMs,
        transaction,
      );
    }
    return ids;
  }

  /**
   * Reprise et entretien des baux : un premier balayage tout de suite (les
   * messages rangés par une instance arrêtée ou morte), puis à chaque période.
   * Sans base, ne fait rien.
   */
  async recover(): Promise<void> {
    if (
      this.#outbox === null ||
      this.#stopped ||
      this.#sweeping !== null ||
      this.#cancelSweep !== null
    ) {
      return;
    }
    await this.#runSweep();
  }

  /**
   * Arrêt : plus de dépôt, attentes annulées, écritures en cours terminées,
   * baux rendus — une autre instance reprend aussitôt ce qui attendait.
   */
  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#cancelSweep?.();
    this.#cancelSweep = null;
    await this.#sweeping;
    this.#queue?.shutdown();
    // Ce qui n'a pas d'issue n'en aura plus ici : l'attente prend fin, rendue
    // `null` — le message, lui, reste en base pour une autre instance.
    const waiters = this.#waiters;
    if (waiters !== null) {
      this.#waiters = null;
      for (const resolve of waiters.values()) resolve(null);
    }
    const outbox = this.#outbox;
    if (outbox === null) return;
    await this.#writer?.flush();
    try {
      await outbox.release(NOTIFICATION_QUEUE, this.#options.instanceId);
    } catch (error) {
      this.#options.log(
        `baux non rendus à l'arrêt — repris à leur expiration : ${describe(error)}`,
        "WARNING",
      );
    }
  }

  /** Instantané : mode, canaux, compteurs. */
  status(): INotifierStatus {
    const q = this.#queue;
    return {
      durable: this.#outbox !== null,
      unsubscribes: this.#unsubscribes !== null,
      channels: [...this.#channels.keys()],
      sentTotal: q?.sentTotal ?? 0,
      failedTotal: q?.failedTotal ?? 0,
      droppedTotal: q?.droppedTotal ?? 0,
      pending: q?.pending ?? 0,
      inFlight: q?.inFlight ?? 0,
    };
  }

  #ready(): DeliveryQueue<unknown, string> {
    const queue = this.#queue;
    if (queue === null || this.#stopped) {
      throw new NotificationError(
        this.#stopped
          ? "notifications arrêtées : plus aucun dépôt"
          : "notifications pas encore démarrées (le service les ouvre au démarrage du Kernel)",
        "NOTIFICATION_NOT_STARTED",
      );
    }
    return queue;
  }

  /**
   * Lien de désinscription qu'un message promotionnel recevra — pour le placer
   * dans le corps AVANT de le composer (`sendTemplate`, #989 D9). Mêmes refus
   * qu'au dépôt : canal inconnu ou sans promotionnel, plusieurs destinataires,
   * aucun lien possible.
   *
   * @param topic - sujet ; absent = `default`.
   */
  unsubscribeLinkFor(
    channel: string,
    message: unknown,
    topic: string = DEFAULT_UNSUBSCRIBE_TOPIC,
  ): IUnsubscribeLink {
    assertTopic(topic);
    // Avant le dépôt, le message n'a pas d'identifiant : le lien n'en porte pas.
    return this.#unsubscribeLink(this.#channel(channel), message, topic, null);
  }

  /**
   * Range le refus porté par un lien de désinscription suivi (#989 D6, D11).
   * La date vient de l'horloge injectée ; canal, destinataire et sujet viennent
   * du jeton ouvert, jamais de la requête.
   *
   * @param claim - ce que le jeton porte, une fois ouvert.
   * @param source - `one-click` (POST RFC 8058) ou `page` (bouton de la page).
   * @param allTopics - `true` : tous les sujets du canal (`*`, D13).
   * @returns `true` si le refus est nouveau, `false` s'il était déjà rangé.
   * @throws NotificationError `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE` sans
   *   registre — un refus tenu en mémoire s'effacerait au redémarrage.
   */
  recordUnsubscribe(
    claim: IUnsubscribeClaim,
    source: UnsubscribeSource,
    allTopics: boolean,
  ): Promise<boolean> {
    // Sans registre, « aucune base » à tout moment : la route ne parle pas de
    // démarrage, elle n'existe qu'après lui.
    if (this.#unsubscribes === null) {
      return Promise.reject(unsubscribeUnavailable());
    }
    return this.addUnsubscribe(
      claim.channel,
      claim.recipient,
      allTopics ? UNSUBSCRIBE_ALL_TOPICS : claim.topic,
      source,
      claim.messageId,
    );
  }

  /**
   * Range un refus (`*` = tous les sujets du canal). La date vient de l'horloge
   * injectée. Idempotent : un refus déjà rangé garde sa date et son origine.
   *
   * @param recipient - destinataire déjà NORMALISÉ par le canal.
   * @returns `true` si le refus est nouveau.
   * @throws NotificationError `NOTIFICATION_NOT_STARTED` avant le démarrage,
   *   `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE` sans registre.
   */
  async addUnsubscribe(
    channel: string,
    recipient: string,
    topic: string,
    source: UnsubscribeSource,
    messageId: string | null,
  ): Promise<boolean> {
    return this.#unsubscribeStore().add({
      channel,
      recipient,
      topic,
      source,
      messageId,
      createdAt: this.#options.now(),
    });
  }

  /**
   * Retire le refus rangé sous cette clé EXACTE : le destinataire consent de
   * nouveau. Un refus de tous les sujets (`*`) reste en place tant qu'on ne le
   * retire pas lui-même.
   *
   * @returns `true` si un refus a été retiré.
   * @throws NotificationError comme {@link Notifier.addUnsubscribe}.
   */
  async removeUnsubscribe(
    channel: string,
    recipient: string,
    topic: string,
  ): Promise<boolean> {
    return this.#unsubscribeStore().remove(channel, recipient, topic);
  }

  /**
   * `true` si ce destinataire refuse ce sujet par ce canal — ce sujet, ou tous.
   * C'est la question que pose chaque envoi promotionnel.
   *
   * @throws NotificationError comme {@link Notifier.addUnsubscribe}.
   */
  async isUnsubscribed(
    channel: string,
    recipient: string,
    topic: string,
  ): Promise<boolean> {
    return this.#unsubscribeStore().has(channel, recipient, topic);
  }

  /**
   * Le registre ouvert au démarrage, ou un refus nommé : jamais un repli en
   * mémoire, un refus effacé au redémarrage réécrirait à qui l'a donné.
   */
  #unsubscribeStore(): IUnsubscribeStore {
    const store = this.#unsubscribes;
    if (store === null) {
      // Avant le démarrage, le registre n'est pas encore résolu : le dire tel
      // quel plutôt qu'annoncer une base absente.
      if (this.#queue === null && !this.#stopped) this.#ready();
      throw unsubscribeUnavailable();
    }
    return store;
  }

  /** Le canal inscrit sous ce nom. */
  #channel(channel: string): INotificationChannel<unknown, unknown> {
    const target = this.#channels.get(channel);
    if (target === undefined) {
      throw new NotificationError(
        `canal « ${channel} » inconnu (inscrits : ${[...this.#channels.keys()].join(", ") || "aucun"})`,
        "NOTIFICATION_UNKNOWN_CHANNEL",
        { channel },
      );
    }
    return target;
  }

  /**
   * Message que le canal accepte, avec sa nature — avant tout dépôt. Un message
   * promotionnel reçoit ici sa désinscription : destinataire unique d'abord,
   * puis le lien (#989 D3, D4).
   *
   * @param topic - sujet d'un message promotionnel, `null` pour un transactionnel.
   * @param messageId - identifiant que le dépôt donnera au message.
   */
  #assertMessage(
    target: INotificationChannel<unknown, unknown>,
    message: unknown,
    topic: string | null,
    messageId: string,
  ): IDepositContext {
    const context: IDepositContext =
      topic === null
        ? TRANSACTIONAL
        : {
            purpose: "promotional",
            unsubscribe: this.#unsubscribeLink(
              target,
              message,
              topic,
              messageId,
            ),
          };
    target.validate?.(message, context);
    return context;
  }

  /** Destinataire unique du message, puis son lien de désinscription. */
  #unsubscribeLink(
    target: INotificationChannel<unknown, unknown>,
    message: unknown,
    topic: string,
    messageId: string | null,
  ): IUnsubscribeLink {
    if (target.recipientOf === undefined || target.prepare === undefined) {
      throw new NotificationError(
        `canal « ${target.name} » : il ne porte pas de message promotionnel (aucune désinscription possible)`,
        "NOTIFICATION_PROMOTIONAL_UNSUPPORTED",
        { channel: target.name },
      );
    }
    const recipient = target.recipientOf(message);
    const link = this.#options.unsubscribeLink;
    if (link === undefined) {
      throw new NotificationError(
        "message promotionnel refusé : aucune fabrique de lien de désinscription",
        "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE",
      );
    }
    if (this.#unsubscribes === null) {
      throw new NotificationError(
        "message promotionnel refusé : aucune base pour garder les désinscriptions — un refus tenu en mémoire s'effacerait au redémarrage (ADR-0031 N8)",
        "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE",
      );
    }
    return link(target.name, recipient, topic, messageId);
  }

  /**
   * Refuse le dépôt d'un message promotionnel à qui s'est désinscrit du sujet
   * (#989 D5). Le destinataire n'entre pas dans l'erreur : une adresse est une
   * donnée personnelle, et l'erreur finit dans un journal.
   */
  async #assertSubscribed(
    target: INotificationChannel<unknown, unknown>,
    message: unknown,
    topic: string,
  ): Promise<void> {
    const store = this.#unsubscribes;
    // Déjà refusés par #unsubscribeLink : jamais atteint sans les deux.
    if (store === null || target.recipientOf === undefined) return;
    if (await store.has(target.name, target.recipientOf(message), topic)) {
      throw new NotificationError(
        `message promotionnel refusé : le destinataire s'est désinscrit du sujet « ${topic} »`,
        "NOTIFICATION_RECIPIENT_UNSUBSCRIBED",
        { channel: target.name, topic },
      );
    }
  }

  /**
   * Range puis met en file. Le message attend sous la forme que rend
   * `prepare` du canal — la MÊME en mémoire et en base : le premier essai et le
   * réessai relu après redémarrage reçoivent la même chose (ADR-0031 N13-D3).
   */
  async #deposit(
    queue: DeliveryQueue<unknown, string>,
    target: INotificationChannel<unknown, unknown>,
    deposited: unknown,
    context: IDepositContext,
    messageId: string,
    delayMs: number,
    transaction: INotificationTransaction | undefined,
  ): Promise<string> {
    const o = this.#options;
    const channel = target.name;
    const message =
      target.prepare === undefined
        ? deposited
        : target.prepare(deposited, context);
    const outbox = this.#outbox;
    if (outbox === null) {
      const enqueue = (): void => {
        queue.enqueue(
          message,
          channel,
          delayMs > 0 ? { delayMs, messageId } : { messageId },
        );
      };
      onCommit(transaction, enqueue);
      return messageId;
    }
    const now = o.now();
    const dueAt = now + delayMs;
    await outbox.insert(
      {
        messageId,
        queue: NOTIFICATION_QUEUE,
        formatVersion: NOTIFICATION_FORMAT_VERSION,
        attempt: 0,
        dueAt,
        createdAt: now,
        body: { channel, message },
        claimedBy: o.instanceId,
        leaseUntil: now + o.leaseMs,
      },
      transaction,
    );
    onCommit(transaction, () => {
      this.#load([
        { payload: message, context: channel, attempt: 0, messageId, dueAt },
      ]);
    });
    return messageId;
  }

  /**
   * Remet des messages rangés à la file. Ce qu'elle ne peut pas prendre (pleine)
   * reste en base, bail rendu : le balayage le reprendra quand la place revient.
   */
  #load(records: readonly IDeliveryRecord<unknown, string>[]): void {
    const queue = this.#queue;
    if (queue === null || records.length === 0) return;
    const taken = queue.restore(records);
    const writer = this.#writer;
    for (let i = taken; i < records.length; i++) {
      const record = records[i];
      if (record === undefined) continue;
      writer?.releaseOne(record.messageId);
      this.#options.log(
        `message ${record.messageId} : file pleine, laissé en base — repris au prochain balayage`,
        "WARNING",
      );
    }
  }

  async #runSweep(): Promise<void> {
    const sweep = this.#sweep();
    this.#sweeping = sweep;
    try {
      await sweep;
    } finally {
      this.#sweeping = null;
      if (!this.#stopped) {
        this.#cancelSweep = this.#options.schedule(() => {
          this.#cancelSweep = null;
          void this.#runSweep();
        }, this.#sweepDelay());
      }
    }
  }

  /** Délai avant le prochain balayage : la période, moins la gigue tirée. */
  #sweepDelay(): number {
    const o = this.#options;
    const draw = o.random === undefined ? Math.random() : o.random();
    return o.sweepIntervalMs * (1 - SWEEP_JITTER * draw);
  }

  /** Un balayage : prolonger nos baux, reprendre les baux expirés, à la place libre. */
  async #sweep(): Promise<void> {
    const outbox = this.#outbox;
    const queue = this.#queue;
    if (outbox === null || queue === null) return;
    const o = this.#options;
    try {
      const now = o.now();
      const until = now + o.leaseMs;
      await outbox.renew(NOTIFICATION_QUEUE, o.instanceId, until);
      const room = o.maxQueue - queue.pending;
      if (room <= 0 || this.#stopped) return;
      const rows = await outbox.claimExpired(
        NOTIFICATION_QUEUE,
        o.instanceId,
        now,
        until,
        room,
      );
      const records: IDeliveryRecord<unknown, string>[] = [];
      for (const row of rows) {
        const record = this.#readRow(row);
        if (record !== null) records.push(record);
      }
      if (records.length > 0) {
        o.log(
          `${records.length} notification(s) reprise(s) de la base`,
          "INFO",
        );
      }
      this.#load(records);
    } catch (error) {
      o.log(
        `balayage des notifications en échec : ${describe(error)}`,
        "ERROR",
      );
    }
  }

  /**
   * Une ligne relue → un enregistrement de la file, ou `null` si elle ne se lit
   * pas ici. Une ligne illisible n'est JAMAIS jetée : elle reste en base, sous
   * notre bail jusqu'à l'arrêt, et se signale une fois — une instance d'une
   * autre version, ou qui porte le canal, la reprendra.
   */
  #readRow(row: IOutboxRecord): IDeliveryRecord<unknown, string> | null {
    let problem: string;
    const body = row.body;
    if (row.formatVersion !== NOTIFICATION_FORMAT_VERSION) {
      problem = `format ${row.formatVersion} inconnu de cette version (attendu ${NOTIFICATION_FORMAT_VERSION})`;
    } else if (
      !isObject(body) ||
      typeof body["channel"] !== "string" ||
      !("message" in body)
    ) {
      problem = "corps illisible (canal ou message absent)";
    } else if (!this.#channels.has(body["channel"])) {
      problem = `canal « ${body["channel"]} » non inscrit sur cette instance`;
    } else {
      return {
        payload: body["message"],
        context: body["channel"],
        attempt: row.attempt,
        messageId: row.messageId,
        dueAt: row.dueAt,
      };
    }
    const reported = (this.#reported ??= new Set());
    if (!reported.has(row.messageId)) {
      reported.add(row.messageId);
      this.#options.log(
        `message ${row.messageId} laissé en base : ${problem}`,
        "ERROR",
      );
    }
    return null;
  }
}

/** Refus d'enregistrer ou de lire un refus faute de registre (ADR-0031 N8). */
function unsubscribeUnavailable(): NotificationError {
  return new NotificationError(
    "désinscription impossible : aucune base pour garder les désinscriptions (ADR-0031 N8)",
    "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE",
  );
}

/**
 * Nature demandée (#989 D1, D2), validée.
 *
 * @returns le sujet d'un message promotionnel, `null` pour un transactionnel.
 * @throws NotificationError `NOTIFICATION_INVALID_PURPOSE` (nature inconnue),
 *   `NOTIFICATION_INVALID_TOPIC` (sujet malformé, ou posé sur un transactionnel).
 */
function readTopic(options: ISendOptions | undefined): string | null {
  const purpose: unknown = options?.purpose ?? "transactional";
  const topic = options?.topic;
  if (purpose === "transactional") {
    if (topic !== undefined) {
      throw new NotificationError(
        "topic posé sur un message transactionnel — seul un message promotionnel se refuse par sujet",
        "NOTIFICATION_INVALID_TOPIC",
      );
    }
    return null;
  }
  if (purpose !== "promotional") {
    throw new NotificationError(
      `purpose invalide (${JSON.stringify(purpose)}) — "transactional" ou "promotional"`,
      "NOTIFICATION_INVALID_PURPOSE",
    );
  }
  const chosen = topic ?? DEFAULT_UNSUBSCRIBE_TOPIC;
  assertTopic(chosen);
  return chosen;
}

/** Délai demandé, validé. */
function readDelay(options: ISendOptions | undefined): number {
  const delayMs = options?.delayMs ?? 0;
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new NotificationError(
      `delayMs invalide (${String(delayMs)}) — un nombre fini ≥ 0`,
      "NOTIFICATION_INVALID_DELAY",
    );
  }
  return delayMs;
}

/**
 * Refuse NOMMÉMENT une transaction qui ne sait pas dire sa validation : sans
 * elle, une annulation enverrait quand même (contrat `ITransaction.afterCommit`).
 */
function assertCommitHook(
  transaction: INotificationTransaction | undefined,
): void {
  if (transaction !== undefined && transaction.afterCommit === undefined) {
    throw new NotificationError(
      "la transaction fournie ne porte pas afterCommit : impossible de n'envoyer qu'après validation",
      "NOTIFICATION_TRANSACTION_WITHOUT_COMMIT_HOOK",
    );
  }
}

/** `fn` après validation de la transaction, ou tout de suite sans transaction. */
function onCommit(
  transaction: INotificationTransaction | undefined,
  fn: () => void,
): void {
  if (transaction?.afterCommit === undefined) {
    fn();
    return;
  }
  transaction.afterCommit(fn);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

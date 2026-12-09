import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  AUTO_STORE,
  DEFAULT_LOCALE,
  EMPTY_INFRA,
  Module,
  Service,
  durableStoreRemedy,
  getDeliveryOutboxFactory,
  getUnsubscribeStoreFactory,
  injectable,
  listDeliveryOutboxes,
  listUnsubscribeStores,
  readStoreConnector,
  readStoreLocation,
  resolveAutoStore,
  resolveExplicitStore,
  runIsLongLived,
  storeConnectivity,
  type IDeliveryOutbox,
  type IUnsubscribeStore,
} from "nodefony";
import type { INotificationService } from "../interfaces/INotificationService";
import type {
  INotificationChannel,
  INotificationChannelRegistry,
  ISendOptions,
  IWaitedMessage,
  IWaitOptions,
  NotificationChannelName,
  RoutedMessageIds,
  RoutedNotification,
} from "../interfaces/INotificationChannel";
import type { INotificationConfig } from "../config/config";
import { defineNotificationConfig } from "../config/defineModuleConfig";
import { Notifier, type INotifierStatus } from "../src/Notifier";
import { NotificationError } from "../src/errors/NotificationError";
import {
  MAIL_CHANNEL,
  openMailChannel,
  type MailChannel,
} from "../src/channels/MailChannel";
import {
  InAppChannel,
  type IRealtimePublisher,
} from "../src/channels/InAppChannel";
import { ChatChannel } from "../src/channels/ChatChannel";
import { isSecurityInstalled } from "../src/channels/outboundSecurity";
import { WebPushChannel } from "../src/channels/WebPushChannel";
import { readVapidKey, VapidAuthorizer } from "../src/channels/webPushCrypto";
import type { IWebPushExpiry } from "../interfaces/IWebPushMessage";
import {
  DISK_ATTACHMENT_SOURCE,
  DiskAttachmentSource,
} from "../src/attachments/DiskAttachmentSource";
import type {
  AttachmentSourceName,
  IAttachmentSource,
} from "../interfaces/IAttachmentSource";
import {
  TemplateComposer,
  type ITemplatePreview,
  type ITemplateSummary,
} from "../src/templates/TemplateComposer";
import {
  EMAIL_DEGRADATIONS,
  checkEmail,
  type IEmailCheckVerdict,
} from "../src/templates/checkEmail";
import {
  checkTemplates,
  type ITemplateCheck,
  type ITemplateCheckFilter,
} from "../src/templates/checkTemplates";
import {
  DEFAULT_UNSUBSCRIBE_TOPIC,
  UnsubscribeLinks,
  assertTopic,
  normalizeMailAddress,
  type IUnsubscribeClaim,
} from "../src/unsubscribe/UnsubscribeLinks";
import type { IUnsubscribeRequest } from "../src/unsubscribe/unsubscribeEndpoint";
import { NotificationUnsubscribes } from "../src/unsubscribe/NotificationUnsubscribes";
import type { INotificationUnsubscribes } from "../interfaces/INotificationUnsubscribes";
import type {
  IComposedMessage,
  IComposeOptions,
  ISendTemplateOptions,
  TemplateMessage,
} from "../interfaces/IComposedMessage";

/** Dossier des gabarits d'un module, application comprise — comme `nodefony/views`. */
const TEMPLATES_DIR = path.join("nodefony", "notifications");

/** Attente par défaut de {@link NotificationService.sendAndWait}. */
export const DEFAULT_WAIT_TIMEOUT_MS = 30_000;

/**
 * Plus grand délai que `setTimeout` respecte : au-delà de 2³¹−1 ms, Node le
 * ramène à 1 ms (avec un simple avertissement) — une attente « d'un mois »
 * finirait aussitôt, en `pending`.
 */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Attente demandée, validée.
 *
 * @param timeoutMs - valeur de l'appelant ; absente = défaut.
 * @returns des millisecondes dans (0, 2³¹−1].
 * @throws NotificationError `NOTIFICATION_INVALID_TIMEOUT`.
 */
export function readWaitTimeout(timeoutMs: number | undefined): number {
  const value = timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TIMER_MS) {
    throw new NotificationError(
      `timeoutMs invalide (${String(value)}) — un nombre fini > 0 et ≤ ${MAX_TIMER_MS}`,
      "NOTIFICATION_INVALID_TIMEOUT",
    );
  }
  return value;
}

/** Minuteur réel, sans retenir l'arrêt du processus. */
/** Dit si un service a la forme d'un publieur temps réel (`RealtimeService.publish`). */
function isRealtimePublisher(value: unknown): value is IRealtimePublisher {
  return (
    typeof value === "object" &&
    value !== null &&
    "publish" in value &&
    typeof value.publish === "function"
  );
}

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
  readonly #unsubscribe: UnsubscribeLinks;
  /** {@inheritDoc INotificationService.unsubscribes} */
  readonly unsubscribes: INotificationUnsubscribes;
  #composer: TemplateComposer | null = null;
  #degradations: Readonly<Record<string, string>> | null = null;
  /** Lecteurs de pièces jointes, par nom — créé à la première inscription. */
  #sources: Map<string, IAttachmentSource> | null = null;
  /** Clé publique VAPID — `null` tant que le canal `webPush` n'est pas inscrit. */
  #webPushPublicKey: string | null = null;
  /** Écouteurs des abonnements expirés — créé au premier. */
  #expiredListeners: Set<
    (expiry: IWebPushExpiry) => void | Promise<void>
  > | null = null;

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
    const unsubscribe = new UnsubscribeLinks({
      secret: merged.unsubscribe.secret,
      publicUrl: merged.publicUrl,
      path: merged.unsubscribe.path,
    });
    this.#unsubscribe = unsubscribe;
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
      unsubscribeLink: (channel, recipient, topic, messageId) => ({
        url: unsubscribe.url(channel, recipient, topic, messageId),
        prefix: unsubscribe.prefix ?? "",
        topic,
      }),
    });
    this.unsubscribes = new NotificationUnsubscribes(this.#notifier);
    // Une clé posée sans le reste est une configuration à moitié faite : la
    // dire. Rien de posé : l'application n'envoie pas de promotionnel, silence.
    if (
      merged.enabled &&
      merged.unsubscribe.secret !== null &&
      unsubscribe.unavailable !== null
    ) {
      this.log(
        `messages promotionnels refusés : ${unsubscribe.unavailable}`,
        "WARNING",
      );
    }
    if (merged.enabled) this.#openDiskSource();
    this.#mail = merged.enabled ? this.#openMail() : null;
    if (merged.enabled) {
      this.#openInApp();
      this.#openChat();
      this.#openWebPush();
    }
    if (merged.enabled) {
      this.kernel?.once("onBoot", () => this.#open());
      this.kernel?.once("onReady", () => {
        // Reprendre les messages ABANDONNÉS (baux expirés) est l'affaire d'un
        // run qui DURE : un serveur, ou un démon console. Une commande
        // ponctuelle (`notification:send`, `security:user:add`…) qui les
        // réclamerait les tiendrait quelques secondes puis les rendrait à
        // l'arrêt — au mieux du bruit, au pire une remise coupée en route.
        // Elle dépose et remet SES messages ; la reprise reste aux autres.
        const kernel = this.kernel;
        if (
          kernel?.runProfile.servers === true ||
          runIsLongLived(kernel?.runProfile, kernel?.command)
        ) {
          void this.#notifier.recover();
        }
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
    const mail = openMailChannel(
      { ...this.cfg.mail, unsubscribeMailto: this.cfg.unsubscribe.mailto },
      (message, severity) => this.log(message, severity),
      (name) => this.#sources?.get(name),
    );
    if (mail !== null) this.#notifier.registerChannel(mail);
    return mail;
  }

  /**
   * Inscrit le canal « dans l'application ». Toujours : le service temps réel
   * est cherché au premier envoi (un module chargé après celui-ci compte), et
   * son absence refuse le message au dépôt en la nommant.
   */
  #openInApp(): void {
    this.#notifier.registerChannel(
      new InAppChannel({
        publisher: () => {
          const service: unknown = this.get("realtimeService");
          return isRealtimePublisher(service) ? service : null;
        },
        log: (message, severity) => this.log(message, severity),
      }),
    );
  }

  /**
   * Inscrit le canal messagerie d'équipe si `@nodefony/security` est installé :
   * sa garde des adresses internes est la seule voie de sortie (ADR-0031 N6),
   * jamais recopiée. Une adresse de configuration douteuse est DITE au
   * démarrage, jamais refusée : le reste du module sert.
   */
  #openChat(): void {
    if (!isSecurityInstalled()) {
      this.log(
        "canal « chat » non inscrit : @nodefony/security n'est pas installé (garde des adresses internes)",
        "INFO",
      );
      return;
    }
    const chat = this.cfg.chat;
    if (chat.allowPrivate) {
      this.log(
        "notification.chat.allowPrivate : l'adresse de configuration peut viser un réseau privé (celle d'un message, jamais)",
        "WARNING",
      );
    } else if (chat.url !== null && new URL(chat.url).protocol === "http:") {
      this.log(
        "notification.chat.url en http: sera refusée à chaque envoi — https:, ou allowPrivate pour une messagerie auto-hébergée",
        "WARNING",
      );
    }
    this.#notifier.registerChannel(
      new ChatChannel({
        url: chat.url,
        timeoutMs: chat.timeoutMs,
        allowPrivate: chat.allowPrivate,
        log: (message, severity) => this.log(message, severity),
      }),
    );
  }

  /**
   * Inscrit le lecteur `disk` si `notification.mail.attachments.root` est posé
   * — relative, la racine part du dossier de l'application. Aucune lecture du
   * disque ici : une racine absente se constate au premier envoi, en réessai.
   */
  #openDiskSource(): void {
    const root = this.cfg.mail.attachments.root;
    if (root === null) return;
    const resolved = path.resolve(this.kernel?.path ?? process.cwd(), root);
    this.#addSource(new DiskAttachmentSource(resolved));
    this.log(
      `lecteur de pièces jointes « ${DISK_ATTACHMENT_SOURCE} » inscrit → ${resolved}`,
      "INFO",
    );
  }

  /** {@inheritDoc INotificationService.registerAttachmentSource} */
  registerAttachmentSource(
    source: IAttachmentSource & { readonly name: AttachmentSourceName },
  ): void {
    this.#addSource(source);
  }

  #addSource(source: IAttachmentSource): void {
    const sources = (this.#sources ??= new Map());
    if (sources.has(source.name)) {
      throw new NotificationError(
        `lecteur de pièces jointes « ${source.name} » déjà inscrit`,
        "NOTIFICATION_ATTACHMENT_SOURCE_TAKEN",
        { source: source.name },
      );
    }
    sources.set(source.name, source);
  }

  /** {@inheritDoc INotificationService.registerChannel} */
  registerChannel<K extends NotificationChannelName>(
    channel: INotificationChannel<INotificationChannelRegistry[K], unknown> & {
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

  /** {@inheritDoc INotificationService.sendAndWait} */
  async sendAndWait<K extends NotificationChannelName>(
    channel: K,
    message: INotificationChannelRegistry[K],
    options?: IWaitOptions,
  ): Promise<IWaitedMessage> {
    // Lu AVANT le dépôt : un délai faux ne doit pas laisser un message parti.
    const timeoutMs = readWaitTimeout(options?.timeoutMs);
    const { messageId, settled } = await this.#notifier.sendAndWait(
      channel,
      message,
      options,
    );
    // Minuteur RETENU (pas d'`unref`), à dessein : entre deux essais, rien
    // d'autre ne tient le processus éveillé — une commande sortirait en
    // silence au milieu de son attente. Il est levé dès l'issue connue.
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<null>((resolve) => {
      timer = setTimeout(resolve, timeoutMs, null);
    });
    try {
      const outcome = await Promise.race([settled, expired]);
      return { messageId, outcome: outcome ?? "pending" };
    } finally {
      clearTimeout(timer);
    }
  }

  /** {@inheritDoc INotificationService.notify} */
  notify(
    notification: RoutedNotification,
    options?: ISendOptions,
  ): Promise<RoutedMessageIds> {
    return this.#notifier.notify(notification, options);
  }

  /** {@inheritDoc INotificationService.sendTemplate} */
  async sendTemplate<K extends NotificationChannelName>(
    channel: K,
    template: string,
    message: TemplateMessage<K>,
    options: ISendTemplateOptions = {},
  ): Promise<string> {
    let composeOptions: IComposeOptions = options;
    if (options.purpose === "promotional") {
      // Le lien visible dans le corps (#989 D9), offert au gabarit sous
      // `unsubscribeUrl` — fabriqué AVANT de composer : un message qui ne peut
      // pas être promotionnel est refusé sans rendre de gabarit.
      const data = options.data ?? {};
      if (Object.hasOwn(data, "unsubscribeUrl")) {
        throw new NotificationError(
          "data.unsubscribeUrl est posé par le module pour un message promotionnel",
          "NOTIFICATION_TEMPLATE_INVALID",
          { key: "unsubscribeUrl" },
        );
      }
      const link = this.#notifier.unsubscribeLinkFor(
        channel,
        message,
        options.topic,
      );
      composeOptions = {
        ...options,
        data: { ...data, unsubscribeUrl: link.url },
      };
    }
    const composed = await this.compose(template, composeOptions);
    // Le canal revalide le message fusionné au dépôt (`validate`) : un sujet
    // absent du gabarit d'un courriel est refusé là, nommé.
    return this.#notifier.send(channel, { ...message, ...composed }, options);
  }

  /** {@inheritDoc INotificationService.unsubscribeUrl} */
  unsubscribeUrl(
    address: string,
    topic: string = DEFAULT_UNSUBSCRIBE_TOPIC,
  ): string {
    assertTopic(topic);
    const recipient = normalizeMailAddress(address);
    if (recipient === null) {
      throw new NotificationError(
        "unsubscribeUrl : UNE adresse attendue (adresse@domaine ou Nom <adresse@domaine>)",
        "NOTIFICATION_PROMOTIONAL_RECIPIENT",
        { field: "address" },
      );
    }
    // Avant tout dépôt, aucun identifiant de message : le lien n'en porte pas.
    return this.#unsubscribe.url(MAIL_CHANNEL, recipient, topic, null);
  }

  /**
   * Ouvre le jeton d'un lien de désinscription reçu au clic.
   *
   * @returns ce que porte le jeton, ou `null` s'il est illisible, altéré,
   *   scellé par une autre clé, ou qu'aucune clé n'est configurée.
   */
  openUnsubscribeToken(token: string): IUnsubscribeClaim | null {
    return this.#unsubscribe.open(token);
  }

  /**
   * Range le refus d'un lien de désinscription suivi (#989 D6).
   *
   * @param claim - le jeton ouvert par {@link openUnsubscribeToken}.
   * @param request - origine du refus et portée (ce sujet ou tous).
   * @returns `true` si le refus est nouveau.
   * @throws NotificationError `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE` sans
   *   registre des désinscriptions.
   */
  recordUnsubscribe(
    claim: IUnsubscribeClaim,
    request: IUnsubscribeRequest,
  ): Promise<boolean> {
    return this.#notifier.recordUnsubscribe(
      claim,
      request.source,
      request.allTopics,
    );
  }

  /** {@inheritDoc INotificationService.compose} */
  compose(
    template: string,
    options?: IComposeOptions,
  ): Promise<IComposedMessage> {
    // Paresseux : une application qui n'écrit jamais de gabarit ne paie ni
    // moteur ni lecture de dossier. Créé APRÈS le chargement de l'application,
    // dont il lit le dossier et la langue.
    this.#composer ??= this.#createComposer();
    return this.#composer.compose(template, options);
  }

  #createComposer(): TemplateComposer {
    const kernel = this.kernel;
    const found = Object.values(kernel?.getModules() ?? {}).find(
      (module) => module.isApp,
    );
    const app = found instanceof Module ? found : null;
    // Clé `locale` de la config d'application, ramenée à une étiquette BCP 47
    // canonique au boot (`normalizeAppLocale`).
    const options: unknown = app?.options;
    const locale: unknown =
      typeof options === "object" && options !== null && "locale" in options
        ? options.locale
        : undefined;
    return new TemplateComposer({
      defaultLocale: typeof locale === "string" ? locale : DEFAULT_LOCALE,
      publicUrl: this.cfg.publicUrl,
      cache: kernel?.environment === "production",
      appDir: app === null ? null : path.join(app.path, TEMPLATES_DIR),
      moduleDir: (name) => {
        const module = kernel?.getModule(name);
        return module === undefined
          ? null
          : path.join(module.path, TEMPLATES_DIR);
      },
      modules: () =>
        Object.entries(kernel?.getModules() ?? {})
          .filter(([, module]) => !module.isApp)
          .map(([name]) => name),
    });
  }

  /**
   * Liste les gabarits de courriel de l'application et des modules, avec
   * leurs langues ou l'erreur qui les empêche de se charger — pour l'aperçu
   * de développement.
   *
   * @returns les gabarits, application d'abord.
   */
  listTemplates(): Promise<ITemplateSummary[]> {
    this.#composer ??= this.#createComposer();
    return this.#composer.list();
  }

  /**
   * Compose un gabarit avec ses données d'exemple (`preview.json`), par le même
   * chemin que {@link compose} — pour l'aperçu de développement.
   *
   * @param template - `nom` ou `module:nom`
   * @param locale - langue demandée ; absente = langue de l'application
   * @returns l'aperçu ; une erreur de rendu y est rangée.
   * @throws NotificationError gabarit introuvable ou illisible, `preview.json`
   *   invalide.
   */
  previewTemplate(
    template: string,
    locale?: string | null,
  ): Promise<ITemplatePreview> {
    this.#composer ??= this.#createComposer();
    return this.#composer.preview(template, locale);
  }

  /**
   * Contrôle un courriel composé hors ligne (`checkEmail`), avec les
   * dégradations du module ET celles de l'application (`check.degradations`).
   *
   * @param message - sujet, texte, HTML.
   * @returns les défauts ; vide = rien à redire.
   */
  checkMessage(message: IComposedMessage): IEmailCheckVerdict[] {
    // Outil de développement : la table fusionnée n'existe qu'au premier appel.
    this.#degradations ??= {
      ...EMAIL_DEGRADATIONS,
      ...this.cfg.check.degradations,
    };
    return checkEmail(message, { degradations: this.#degradations });
  }

  /**
   * Contrôle les gabarits de courriel hors ligne, chacun dans chacune de ses
   * langues, rendus avec leurs données d'exemple (`preview.json`) — ce que
   * fait `nodefony notification:check`.
   *
   * @param filter - un gabarit (`nom`, `module:nom`), une langue ; absent = tous.
   * @returns un résultat par gabarit et par langue.
   */
  checkTemplates(filter: ITemplateCheckFilter = {}): Promise<ITemplateCheck[]> {
    this.#composer ??= this.#createComposer();
    return checkTemplates(
      this.#composer,
      (message) => this.checkMessage(message),
      filter,
    );
  }

  /**
   * Inscrit le canal notification poussée si la clé VAPID est posée et que
   * `@nodefony/security` est installé : l'adresse d'un abonnement vient du
   * navigateur, elle ne sort que par sa garde (ADR-0031 N6). Une clé illisible
   * est DITE au démarrage, jamais refusée : le reste du module sert.
   */
  #openWebPush(): void {
    const config = this.cfg.webPush;
    if (config.privateKey === null) return;
    if (!isSecurityInstalled()) {
      this.log(
        "canal « webPush » non inscrit : @nodefony/security n'est pas installé (garde des adresses internes)",
        "INFO",
      );
      return;
    }
    const key = readVapidKey(config.privateKey);
    if (key === null) {
      this.log(
        "canal « webPush » non inscrit : notification.webPush.privateKey n'est pas une clé P-256 valide",
        "ERROR",
      );
      return;
    }
    const publicUrl = this.cfg.publicUrl;
    const subject =
      config.subject ??
      (publicUrl?.startsWith("https:") === true ? publicUrl : null);
    if (subject === null) {
      this.log(
        "canal « webPush » sans contact (sub, RFC 8292 §2.1) : un service de poussée peut refuser le jeton — notification.webPush.subject",
        "WARNING",
      );
    }
    this.#webPushPublicKey = key.publicKey;
    this.#notifier.registerChannel(
      new WebPushChannel({
        vapid: new VapidAuthorizer(key, subject, Date.now),
        timeoutMs: config.timeoutMs,
        onExpired: (expiry) => this.#webPushExpired(expiry),
        log: (message, severity) => this.log(message, severity),
      }),
    );
  }

  /** {@inheritDoc INotificationService.webPushPublicKey} */
  get webPushPublicKey(): string | null {
    return this.#webPushPublicKey;
  }

  /** {@inheritDoc INotificationService.onWebPushExpired} */
  onWebPushExpired(
    listener: (expiry: IWebPushExpiry) => void | Promise<void>,
  ): () => void {
    this.#expiredListeners ??= new Set();
    this.#expiredListeners.add(listener);
    return () => {
      this.#expiredListeners?.delete(listener);
      if (this.#expiredListeners?.size === 0) this.#expiredListeners = null;
    };
  }

  /** Remet un abonnement expiré à chaque écouteur ; une erreur n'en arrête aucun. */
  #webPushExpired(expiry: IWebPushExpiry): void {
    const listeners = this.#expiredListeners;
    if (listeners === null) {
      this.log(
        `notification poussée ${expiry.messageId} : abonnement expiré, aucun écouteur onWebPushExpired pour le retirer`,
        "WARNING",
      );
      return;
    }
    const fail = (error: unknown): void => {
      this.log(
        `onWebPushExpired (${expiry.messageId}) : ${error instanceof Error ? error.message : String(error)}`,
        "ERROR",
      );
    };
    for (const listener of listeners) {
      try {
        const settled = listener(expiry);
        if (settled instanceof Promise) settled.catch(fail);
      } catch (error) {
        fail(error);
      }
    }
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
    let reason: string;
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
    } else {
      ({ store: name, reason } = resolveExplicitStore(
        name,
        listDeliveryOutboxes(),
        connectivity,
      ));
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
    this.#notifier.start(outbox, this.#openUnsubscribes(name));
  }

  /**
   * Registre des désinscriptions du rangement résolu (`notification.store`).
   * Jamais fatal, production comprise (ADR-0031 N8) : sans registre, les
   * messages promotionnels sont refusés, ceux de service partent. Le refus
   * n'est annoncé que si l'application a posé la clé de désinscription — sans
   * elle, elle n'envoie pas de promotionnel, et rien n'est à dire.
   *
   * @param store - le rangement RÉSOLU (`memory` après un repli compris).
   */
  #openUnsubscribes(store: string): IUnsubscribeStore | null {
    const warn = (cause: string): null => {
      if (this.cfg.unsubscribe.secret !== null) {
        this.log(`messages promotionnels refusés : ${cause}`, "WARNING");
      }
      return null;
    };
    if (store === "memory") {
      return warn(
        `notification.store "memory" — aucune base pour garder les désinscriptions, un refus s'effacerait au redémarrage`,
      );
    }
    const factory = getUnsubscribeStoreFactory(store);
    if (factory === undefined) {
      return warn(
        `notification.store "${store}" ne range pas de désinscriptions (rangements qui le font : ${listUnsubscribeStores().join(", ") || "aucun"})`,
      );
    }
    try {
      return factory();
    } catch (error) {
      this.log(
        `messages promotionnels refusés : registre des désinscriptions "${store}" indisponible — ${error instanceof Error ? error.message : String(error)}`,
        "ERROR",
      );
      return null;
    }
  }
}

export default NotificationService;

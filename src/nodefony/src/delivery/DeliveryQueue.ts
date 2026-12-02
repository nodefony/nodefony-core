/**
 * File d'envoi commune des messages qui QUITTENT l'application — webhooks,
 * notifications, et tout producteur qui dépose un travail daté (un planificateur
 * au calendrier, par exemple).
 *
 * Elle porte ce que chaque envoi sortant doit tenir, une seule fois (ADR-0031 N6) :
 *
 * - **mémoire bornée** : au plus `maxQueue` messages en attente, RÉESSAIS EN
 *   ATTENTE COMPRIS — au-delà, le message neuf est jeté et compté
 *   (`droppedTotal`). Un réessai déjà admis n'est jamais jeté à sa reprise ;
 * - **parallélisme borné** : au plus `maxConcurrent` envois en vol, si bien qu'une
 *   destination lente ne sature ni les sockets ni la mémoire ;
 * - **réessais à délai croissant** ({@link backoffMs}) ;
 * - **identifiant stable** d'un essai à l'autre, pour que le destinataire
 *   déduplique ;
 * - **compteurs du vocabulaire commun** (ADR-0021 S9), lus à la demande ;
 * - **crochets** pour ranger ailleurs ce qui attend ({@link IDeliveryStore}) et
 *   ce qui s'est réglé, échecs et pertes compris (`onSettled`).
 *
 * Ce qu'elle NE sait PAS : le protocole. C'est la fonction `send` qui parle HTTP,
 * SMTP ou autre, et qui rend son verdict ({@link DeliveryOutcome}).
 *
 * Robustesse : un crochet ou un rangement qui lève n'interrompt rien — l'erreur
 * part dans `onError` ; la file ne rejette jamais de promesse qu'on n'attend pas.
 * Coût : rien n'est alloué tant qu'aucun message n'est déposé ; l'attente vit dans
 * l'anneau du cœur (O(1) en tête comme en queue, jamais `Array.shift()`) ; le
 * pompage est différé hors de la pile de l'appelant (une microtâche, coalescée).
 * Temps, identifiants et minuteurs sont injectés : la file se teste sans horloge.
 */
import { CircularBuffer } from "../runtime/CircularBuffer";

/** Plafond du délai entre deux essais : 5 minutes. */
const MAX_BACKOFF_MS = 300_000;
/** Délai avant le premier réessai : 5 secondes. */
const BASE_BACKOFF_MS = 5_000;
/** Une perte sur cent est annoncée, en plus de la première : un journal borné. */
const DROP_NOTICE_EVERY = 100;
/**
 * Plus long délai qu'un minuteur Node tient (2³¹−1 ms, ~24,8 jours) : au-delà,
 * `setTimeout` part TOUT DE SUITE. Une attente plus longue se fait par tranches.
 */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;
/** Cases allouées d'emblée par l'anneau d'attente, qui double ensuite. */
const INITIAL_SLOTS = 16;

/**
 * Délai avant le réessai qui suit l'essai `attempt` : exponentiel, déterministe,
 * plafonné à 5 minutes (5 s, 10 s, 20 s…).
 *
 * @param attempt - numéro de l'essai qui vient d'échouer (0 = le premier).
 * @returns le délai en millisecondes.
 */
export function backoffMs(attempt: number): number {
  return Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempt);
}

/**
 * Verdict d'un essai, rendu par `send` :
 *
 * - `sent` : le message est parti ;
 * - `retry` : échec passager, à réessayer — sur le dernier essai, il compte comme
 *   `failed` ;
 * - `failed` : échec définitif (destination qui refuse, réessais épuisés) ;
 * - `cancelled` : le message n'a plus lieu d'être (destinataire retiré) — ni
 *   parti ni perdu, il n'entre dans aucun compteur.
 */
export type DeliveryOutcome = "sent" | "retry" | "failed" | "cancelled";

/**
 * Issue FINALE d'un message, reçue par `onSettled` : partie, échouée (réessais
 * épuisés ou exception), annulée, ou jetée faute de place.
 */
export type DeliverySettlement = "sent" | "failed" | "cancelled" | "dropped";

/**
 * Compteurs d'une livraison, au vocabulaire commun (ADR-0021 S9) : monotones, lus
 * à la demande, jamais calculés à chaque envoi.
 */
export interface IDeliveryCounters {
  /** Messages partis. */
  readonly sentTotal: number;
  /** Messages JETÉS par nous, faute de place dans la file. */
  readonly droppedTotal: number;
  /** Messages refusés par la destination, ou dont les réessais sont épuisés. */
  readonly failedTotal: number;
}

/** Un essai tel que `send` et les crochets le reçoivent. */
export interface IDeliveryJob<T, C = undefined> {
  /** Ce qu'il faut envoyer, tel que le producteur l'a déposé. */
  readonly payload: T;
  /**
   * Contexte déposé avec le message (le destinataire d'un webhook, par exemple),
   * porté À PLAT dans l'essai : aucun objet d'enveloppe par message.
   */
  readonly context: C | undefined;
  /** Numéro de l'essai : 0 pour le premier. */
  readonly attempt: number;
  /** Identifiant du message, le MÊME à chaque essai. */
  readonly messageId: string;
  /** Vrai si un verdict `retry` ne sera plus réessayé. */
  readonly lastAttempt: boolean;
}

/**
 * Un message rangé hors de la mémoire : ce qu'il faut pour le reprendre après un
 * redémarrage, à son échéance.
 */
export interface IDeliveryRecord<T, C = undefined> {
  readonly payload: T;
  readonly context: C | undefined;
  readonly attempt: number;
  readonly messageId: string;
  /** Échéance de l'essai, en millisecondes depuis l'époque Unix. */
  readonly dueAt: number;
}

/**
 * Rangement d'une file hors de la mémoire (une base, par exemple). Sans lui, la
 * file vit en mémoire seule et un arrêt perd ce qui attendait.
 *
 * Contrat : `put` à chaque message accepté ou replanifié (même `messageId` :
 * remplacer), `remove` quand il est réglé — parti, échoué, annulé ou jeté. Au
 * démarrage, l'application relit ses enregistrements et les rend à
 * {@link DeliveryQueue.restore}. Les deux appels sont synchrones : un rangement
 * asynchrone garde sa propre file d'écriture. Une exception est rapportée à
 * `onError`, jamais propagée.
 */
export interface IDeliveryStore<T, C = undefined> {
  put(record: IDeliveryRecord<T, C>): void;
  remove(messageId: string): void;
}

/** Réglages et dépendances d'une {@link DeliveryQueue}. */
export interface IDeliveryQueueOptions<T, C = undefined> {
  /** Messages en attente au plus, réessais en attente compris (entier ≥ 1). */
  readonly maxQueue: number;
  /** Envois en vol au plus (entier ≥ 1). */
  readonly maxConcurrent: number;
  /** Réessais au plus après le premier essai (entier ≥ 0 ; 0 = jamais). */
  readonly maxRetries: number;
  /**
   * Fait un essai et rend son verdict. Une exception — levée ou rejetée — compte
   * comme `failed` et part dans `onError`.
   */
  send(job: IDeliveryJob<T, C>): Promise<DeliveryOutcome>;
  /** Crée l'identifiant d'un message neuf. */
  newMessageId(): string;
  /** Horloge, en millisecondes depuis l'époque Unix. */
  now(): number;
  /**
   * Lance `fn` dans `ms` millisecondes (jamais plus de {@link MAX_TIMER_DELAY_MS}) ;
   * rend de quoi l'annuler. Un minuteur réel se pose en `unref()` : il ne doit pas
   * retenir l'arrêt du processus.
   */
  schedule(fn: () => void, ms: number): () => void;
  /** Délai avant le réessai qui suit l'essai `attempt` ; défaut {@link backoffMs}. */
  backoff?(attempt: number): number;
  /**
   * Annonce une file pleine : à la première perte, puis toutes les cent — de quoi
   * journaliser sans inonder le journal.
   */
  onSaturated?(droppedTotal: number): void;
  /**
   * Issue finale de chaque message — le crochet où ranger les échecs et les pertes
   * (lettres mortes), ou tracer les envois. Absent : rien n'est appelé.
   */
  onSettled?(job: IDeliveryJob<T, C>, settlement: DeliverySettlement): void;
  /** Reçoit toute exception : de `send`, d'un crochet, du rangement. */
  onError?(error: unknown, job: IDeliveryJob<T, C> | null): void;
  /** Rangement hors mémoire ; absent = la file vit en mémoire seule. */
  store?: IDeliveryStore<T, C>;
}

/** Ce qu'un producteur peut demander en déposant un message. */
export interface IEnqueueOptions {
  /** Attendre ce délai avant le premier essai (millisecondes finies, ≥ 0). */
  readonly delayMs?: number;
  /**
   * Identifiant du message, choisi par le producteur — celui qu'il a déjà rendu
   * à son appelant ou écrit dans un journal. Absent ou vide : la file le crée.
   * L'unicité est à la charge du producteur.
   */
  readonly messageId?: string;
}

/** Un essai en cours de vie — forme fixe, mis à jour en place d'un essai à l'autre. */
class DeliveryJob<T, C> implements IDeliveryJob<T, C> {
  readonly payload: T;
  readonly context: C | undefined;
  attempt: number;
  /** Vide tant que le premier essai n'est pas parti, sans rangement. */
  messageId: string;
  lastAttempt: boolean;

  constructor(
    payload: T,
    context: C | undefined,
    attempt: number,
    messageId: string,
    lastAttempt: boolean,
  ) {
    this.payload = payload;
    this.context = context;
    this.attempt = attempt;
    this.messageId = messageId;
    this.lastAttempt = lastAttempt;
  }
}

function assertCount(name: string, value: number, min: number): void {
  if (!Number.isInteger(value) || value < min) {
    throw new RangeError(
      `DeliveryQueue : ${name} invalide (${String(value)}) — un entier ≥ ${min}`,
    );
  }
}

/** Un délai utilisable : fini et positif, sinon 0. */
function safeDelay(ms: number): number {
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/**
 * File d'envoi bornée, à réessais et identifiant stable, commune à tous les
 * messages sortants.
 *
 * @example
 * ```ts
 * const queue = new DeliveryQueue<IMail>({
 *   maxQueue: 1000, maxConcurrent: 4, maxRetries: 3,
 *   send: async (job) => (await smtp.send(job.payload, job.messageId)) ? "sent" : "retry",
 *   newMessageId: () => randomUUID(),
 *   now: Date.now,
 *   schedule: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return () => clearTimeout(t); },
 * });
 * queue.enqueue(mail);                        // cas courant
 * queue.enqueue(mail, undefined, { delayMs }); // dépôt différé
 * ```
 */
export class DeliveryQueue<T, C = undefined> implements IDeliveryCounters {
  readonly #options: IDeliveryQueueOptions<T, C>;
  readonly #maxQueue: number;
  readonly #maxConcurrent: number;
  readonly #maxRetries: number;
  readonly #store: IDeliveryStore<T, C> | null;
  /** Messages prêts à partir (alloué au premier dépôt). */
  #ready: CircularBuffer<DeliveryJob<T, C>> | null = null;
  /** Annulations des attentes planifiées (alloué à la première). */
  #timers: Set<() => void> | null = null;
  /** Messages qui attendent leur échéance (réessai ou dépôt différé). */
  #deferred = 0;
  #inFlight = 0;
  #sent = 0;
  #dropped = 0;
  #failed = 0;
  #pumpScheduled = false;
  #stopped = false;

  /**
   * @param options - {@link IDeliveryQueueOptions}.
   * @throws RangeError si `maxQueue`, `maxConcurrent` ou `maxRetries` n'est pas un
   *   entier dans ses bornes — une file à zéro place ou à zéro envoi ne partirait
   *   jamais, sans un mot.
   */
  constructor(options: IDeliveryQueueOptions<T, C>) {
    assertCount("maxQueue", options.maxQueue, 1);
    assertCount("maxConcurrent", options.maxConcurrent, 1);
    assertCount("maxRetries", options.maxRetries, 0);
    this.#options = options;
    this.#maxQueue = options.maxQueue;
    this.#maxConcurrent = options.maxConcurrent;
    this.#maxRetries = options.maxRetries;
    this.#store = options.store ?? null;
  }

  /** Messages partis (S9). */
  get sentTotal(): number {
    return this.#sent;
  }

  /** Messages jetés faute de place (S9). */
  get droppedTotal(): number {
    return this.#dropped;
  }

  /** Messages refusés ou aux réessais épuisés (S9). */
  get failedTotal(): number {
    return this.#failed;
  }

  /** Messages en attente : prêts à partir ou attendant leur échéance (instantané). */
  get pending(): number {
    return (this.#ready?.length ?? 0) + this.#deferred;
  }

  /** Envois en cours (instantané). */
  get inFlight(): number {
    return this.#inFlight;
  }

  /**
   * Dépose un message neuf. Le premier essai part au plus tôt après la pile
   * courante, ou après `delayMs`.
   *
   * @param payload - ce qu'il faut envoyer.
   * @param context - contexte porté à plat avec le message (rendu par
   *   `job.context`) ; évite au producteur un objet d'enveloppe par message.
   * @param options - {@link IEnqueueOptions}.
   * @returns `false` si le message est refusé : file pleine (compté dans
   *   `droppedTotal`) ou file arrêtée.
   * @throws RangeError si `delayMs` n'est pas un nombre fini ≥ 0.
   */
  enqueue(payload: T, context?: C, options?: IEnqueueOptions): boolean {
    const delayMs = options?.delayMs ?? 0;
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new RangeError(
        `DeliveryQueue : delayMs invalide (${String(delayMs)}) — un nombre fini ≥ 0`,
      );
    }
    if (this.#stopped) return false;
    const given = options?.messageId ?? "";
    // La place d'abord : un message jeté n'alloue rien (chemin d'une rafale).
    const ready = this.#ready;
    if (
      (ready === null ? 0 : ready.length) + this.#deferred >=
      this.#maxQueue
    ) {
      this.#drop(payload, context, given);
      return false;
    }
    // Avec un rangement, l'identifiant est sa clé : il naît au dépôt. Sans, il
    // naît au premier essai — sauf si le producteur l'a choisi.
    let messageId = given;
    if (messageId === "" && this.#store !== null) {
      const id = this.#freshId();
      if (id === null) return false;
      messageId = id;
    }
    const job = new DeliveryJob(
      payload,
      context,
      0,
      messageId,
      this.#maxRetries === 0,
    );
    if (delayMs > 0) {
      this.#defer(job, delayMs, true);
    } else {
      this.#push(job);
      // L'horloge n'est lue que s'il y a une échéance à ranger.
      if (this.#store !== null) this.#put(job, this.#options.now());
    }
    return true;
  }

  /**
   * Reprend des messages rangés hors mémoire (après un redémarrage) : chacun garde
   * son identifiant et son numéro d'essai, et part à son échéance — tout de suite
   * si elle est passée ou illisible.
   *
   * S'arrête à la première place manquante SANS rien jeter : ce qui n'est pas pris
   * reste au rangement, à rendre plus tard.
   *
   * @param records - les enregistrements relus du rangement.
   * @returns le nombre d'enregistrements pris en charge.
   */
  restore(records: Iterable<IDeliveryRecord<T, C>>): number {
    const now = this.#options.now();
    let taken = 0;
    for (const r of records) {
      if (this.#stopped || this.pending >= this.#maxQueue) break;
      const attempt =
        Number.isInteger(r.attempt) && r.attempt > 0 ? r.attempt : 0;
      const messageId =
        typeof r.messageId === "string" && r.messageId !== ""
          ? r.messageId
          : this.#freshId();
      if (messageId === null) break;
      const job = new DeliveryJob(
        r.payload,
        r.context,
        attempt,
        messageId,
        attempt >= this.#maxRetries,
      );
      const delay = safeDelay(r.dueAt - now);
      if (delay > 0) this.#defer(job, delay, false);
      else this.#push(job);
      taken++;
    }
    return taken;
  }

  /**
   * Arrêt : plus aucun dépôt, attentes annulées, file vidée. Un rangement garde ses
   * enregistrements — c'est ce qui permet de les reprendre au démarrage suivant.
   * Les envois déjà en vol vont à leur terme.
   */
  shutdown(): void {
    this.#stopped = true;
    if (this.#timers !== null) {
      const timers = this.#timers;
      this.#timers = null;
      for (const cancel of timers) this.#guard(cancel, null);
    }
    this.#deferred = 0;
    this.#ready = null;
  }

  /** Met en file prête (la place a été vérifiée par l'appelant). */
  #push(job: DeliveryJob<T, C>): void {
    this.#ready ??= new CircularBuffer(
      this.#maxQueue,
      Math.min(INITIAL_SLOTS, this.#maxQueue),
    );
    this.#ready.push(job);
    this.#schedulePump();
  }

  /**
   * Jette un message neuf faute de place : compté, annoncé, réglé `dropped`.
   * Jamais rangé, donc rien à retirer du rangement ; l'essai n'existe que si
   * `onSettled` doit le recevoir.
   */
  #drop(payload: T, context: C | undefined, messageId: string): void {
    this.#dropped++;
    const options = this.#options;
    if (
      options.onSaturated !== undefined &&
      (this.#dropped === 1 || this.#dropped % DROP_NOTICE_EVERY === 0)
    ) {
      const dropped = this.#dropped;
      this.#guard(() => options.onSaturated?.(dropped), null);
    }
    if (options.onSettled === undefined) return;
    // Une lettre morte a besoin d'une clé — payée par celui qui les range.
    const job = new DeliveryJob(
      payload,
      context,
      0,
      messageId === "" ? (this.#freshId() ?? "") : messageId,
      this.#maxRetries === 0,
    );
    this.#guard(() => options.onSettled?.(job, "dropped"), job);
  }

  /**
   * Attend `delayMs` puis remet en file prête ; `persist` = ranger l'échéance.
   * Un délai au-delà de {@link MAX_TIMER_DELAY_MS} se fait par tranches.
   */
  #defer(job: DeliveryJob<T, C>, delayMs: number, persist: boolean): void {
    if (persist) this.#put(job, this.#options.now() + delayMs);
    this.#deferred++;
    this.#wait(job, delayMs);
  }

  /**
   * Pose une tranche d'attente. Ne lève jamais : un planificateur qui échoue perd
   * le message, compté et réglé `failed` — appelée depuis un minuteur, une
   * exception tuerait le processus.
   */
  #wait(job: DeliveryJob<T, C>, delayMs: number): void {
    const hop = delayMs > MAX_TIMER_DELAY_MS ? MAX_TIMER_DELAY_MS : delayMs;
    const rest = delayMs - hop;
    this.#timers ??= new Set();
    const timers = this.#timers;
    // État partagé avec le rappel : un objet, pour que le compilateur ne fige pas
    // `fired` à sa valeur initiale.
    const slot: { fired: boolean; cancel: (() => void) | null } = {
      fired: false,
      cancel: null,
    };
    const fire = (): void => {
      if (slot.fired) return; // un planificateur qui rappelle deux fois
      slot.fired = true;
      if (slot.cancel !== null) timers.delete(slot.cancel);
      if (this.#stopped) return;
      if (rest > 0) {
        this.#wait(job, rest);
        return;
      }
      this.#deferred--;
      this.#push(job);
    };
    let handle: () => void;
    try {
      handle = this.#options.schedule(fire, hop);
    } catch (error) {
      if (!slot.fired) {
        slot.fired = true;
        this.#deferred--;
        this.#lost(job, error);
      }
      return;
    }
    // Un planificateur qui rappelle sans attendre a déjà tout fait.
    if (!slot.fired) {
      slot.cancel = handle;
      timers.add(handle);
    }
  }

  /** Un identifiant neuf, ou `null` si `newMessageId` a levé (rapporté). */
  #freshId(): string | null {
    try {
      return this.#options.newMessageId();
    } catch (error) {
      this.#report(error, null);
      return null;
    }
  }

  /** Message perdu sur une exception : compté `failed`, rapporté, réglé. */
  #lost(job: DeliveryJob<T, C>, error: unknown): void {
    this.#failed++;
    this.#report(error, job);
    this.#settle(job, "failed");
  }

  /** Range l'échéance d'un message, si un rangement est branché. */
  #put(job: DeliveryJob<T, C>, dueAt: number): void {
    const store = this.#store;
    if (store === null) return;
    const record: IDeliveryRecord<T, C> = {
      payload: job.payload,
      context: job.context,
      attempt: job.attempt,
      messageId: job.messageId,
      dueAt,
    };
    this.#guard(() => store.put(record), job);
  }

  /** Règle un message : retiré du rangement, puis crochet `onSettled`. */
  #settle(job: DeliveryJob<T, C>, settlement: DeliverySettlement): void {
    const store = this.#store;
    if (store !== null && job.messageId !== "") {
      this.#guard(() => store.remove(job.messageId), job);
    }
    const options = this.#options;
    if (options.onSettled !== undefined) {
      this.#guard(() => options.onSettled?.(job, settlement), job);
    }
  }

  /** Exécute un geste qui ne doit rien interrompre ; une exception va à `onError`. */
  #guard(fn: () => void, job: DeliveryJob<T, C> | null): void {
    try {
      fn();
    } catch (error) {
      this.#report(error, job);
    }
  }

  #report(error: unknown, job: DeliveryJob<T, C> | null): void {
    try {
      this.#options.onError?.(error, job);
    } catch {
      // Le rapporteur lui-même a levé : plus personne à prévenir, et la file ne
      // doit pas en mourir.
    }
  }

  /** Pompe hors de la pile courante — une microtâche pour toute une rafale. */
  #schedulePump(): void {
    if (this.#pumpScheduled || this.#stopped) return;
    this.#pumpScheduled = true;
    queueMicrotask(() => {
      this.#pumpScheduled = false;
      this.#pump();
    });
  }

  /** Lance des essais jusqu'à `maxConcurrent`. */
  #pump(): void {
    const ready = this.#ready;
    if (ready === null || this.#stopped) return;
    while (this.#inFlight < this.#maxConcurrent) {
      const job = ready.shift();
      if (job === undefined) break;
      this.#inFlight++;
      void this.#process(job);
    }
  }

  /**
   * Un essai : verdict, puis réessai, ou règlement et comptage. Ne rejette JAMAIS
   * — la promesse n'est attendue par personne.
   */
  async #process(job: DeliveryJob<T, C>): Promise<void> {
    try {
      if (job.messageId === "") job.messageId = this.#options.newMessageId();
      const outcome = await this.#options.send(job);
      if (outcome === "retry" && !job.lastAttempt) {
        // Arrêtée entre-temps : le message reste au rangement, pour la reprise.
        if (this.#stopped) return;
        const options = this.#options;
        const delay = safeDelay(
          options.backoff === undefined
            ? backoffMs(job.attempt)
            : options.backoff(job.attempt),
        );
        job.attempt++;
        job.lastAttempt = job.attempt >= this.#maxRetries;
        this.#defer(job, delay, true);
        return;
      }
      if (outcome === "sent") {
        this.#sent++;
        this.#settle(job, "sent");
      } else if (outcome === "cancelled") {
        this.#settle(job, "cancelled");
      } else {
        // `failed`, un « retry » sur le dernier essai, ou un verdict inconnu.
        this.#failed++;
        this.#settle(job, "failed");
      }
    } catch (error) {
      // `send` (levée ou rejet), `newMessageId` ou `backoff` a échoué : le
      // message est perdu, et on le dit.
      this.#lost(job, error);
    } finally {
      this.#inFlight--;
      if (this.#ready !== null && this.#ready.length > 0) this.#schedulePump();
    }
  }
}

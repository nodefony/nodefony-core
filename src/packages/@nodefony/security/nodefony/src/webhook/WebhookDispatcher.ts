import {
  DeliveryQueue,
  MAX_CHANNEL_PATTERN_WILDCARDS,
  compileChannelPattern,
  countWildcards,
  type DeliveryOutcome,
  type IDeliveryJob,
} from "nodefony";
import type { IAuditEvent } from "../../contracts/IAuditEvent";
import type { IWebhookEndpoint } from "../../contracts/IWebhookEndpoint";
import type { IWebhookPayload } from "../../contracts/IWebhookPayload";
import type { IWebhookDeliveryPolicy } from "../../service/webhooks";
import { webhookSignatureHeaders } from "./webhookSignature";
import type { IDeliveryResult } from "./webhookDelivery";

/**
 * Dispatcher de webhooks sortants — abonné au journal d'audit, il filtre les
 * événements par souscription, signe (Standard Webhooks v1) et livre, **sans
 * jamais mettre le framework en danger** (RÈGLE PERF) :
 *
 * - **Hot-path protégé** : `onAuditEvent` (appelé dans le fire-and-forget de
 *   `AuditService.record`) court-circuite à **coût nul** quand aucun endpoint
 *   n'est configuré (cas dominant). Sinon il empile seulement ; le travail
 *   (JSON/signature/réseau) est **différé** hors de la pile.
 * - **File, parallélisme, réessais, identifiant stable, pertes comptées** : portés
 *   par la file d'envoi commune du cœur (`DeliveryQueue`, ADR-0031 N6) — ce
 *   fichier ne garde que ce qui est propre aux webhooks : abonnements, signature,
 *   garde contre les adresses internes, suivi des livraisons. File **non
 *   persistée** (ADR-0023 W7) : aucun rangement n'y est branché.
 *
 * Toutes les E/S et le temps sont **injectés** (`deps`) → logique testable sans
 * réseau ni timers réels.
 */

/** Délai entre deux essais — règle de la file commune, ré-exportée pour l'existant. */
export { backoffMs } from "nodefony";

/**
 * Motifs compilés par liste d'abonnement — une fois par tableau `events`, jamais par
 * événement. La clé est le tableau lui-même : un abonnement modifié porte un tableau
 * neuf, donc se recompile, et l'ancien part avec lui au ramasse-miettes.
 */
const compiledSubscriptions = new WeakMap<
  readonly string[],
  readonly RegExp[]
>();

/**
 * Rend les motifs compilés d'une liste d'abonnement, compilés à sa première lecture puis relus du cache.
 *
 * Deux appels sur le MÊME tableau rendent la même liste : c'est ce qui garantit
 * qu'un abonnement n'est jamais recompilé par événement. Un motif trop large
 * (refusé par `compileChannelPattern`) n'y figure pas.
 *
 * @param patterns - les motifs de l'abonnement (`IWebhookEndpoint.events`).
 * @returns les expressions compilées, une par motif valide.
 */
export function compiledPatterns(
  patterns: readonly string[],
): readonly RegExp[] {
  let compiled = compiledSubscriptions.get(patterns);
  if (compiled === undefined) {
    const list: RegExp[] = [];
    for (const p of patterns) {
      // Un motif trop large est refusé à l'enregistrement ; un ancien resté en
      // base ne désigne simplement rien.
      const re = compileChannelPattern(p);
      if (re !== null) list.push(re);
    }
    compiled = list;
    compiledSubscriptions.set(patterns, compiled);
  }
  return compiled;
}

/**
 * Dit si un abonnement webhook désigne une action d'audit, selon la grammaire commune aux canaux et aux webhooks (ADR-0023 W1).
 *
 * `*` vaut n'importe quelle suite de caractères : `*` désigne tout, `login.*` les
 * actions qui commencent par `login.`, `commande:*` aussi bien que `*:créée`
 * (`compileChannelPattern`, cœur). Chaque liste n'est compilée qu'une fois.
 *
 * @param patterns - les motifs de l'abonnement (`IWebhookEndpoint.events`).
 * @param action - le nom de l'action d'audit.
 * @returns `true` si un motif au moins désigne l'action.
 */
export function matchesSubscription(
  patterns: readonly string[],
  action: string,
): boolean {
  for (const re of compiledPatterns(patterns)) {
    if (re.test(action)) return true;
  }
  return false;
}

/**
 * Refuse une liste d'abonnement dont un motif porte trop de `*`, en le nommant.
 *
 * @param patterns - les motifs proposés à l'enregistrement ou à la mise à jour.
 * @throws Error si un motif dépasse `MAX_CHANNEL_PATTERN_WILDCARDS` étoiles.
 */
export function assertSubscriptionPatterns(patterns: readonly string[]): void {
  for (const p of patterns) {
    if (countWildcards(p) > MAX_CHANNEL_PATTERN_WILDCARDS) {
      throw new Error(
        `webhooks: le motif « ${p} » porte ${countWildcards(p)} caractères « * » (maximum ${MAX_CHANNEL_PATTERN_WILDCARDS}) — un motif en demande un, deux au pire.`,
      );
    }
  }
}

/**
 * Classe le résultat d'une livraison : 2xx = succès ; réseau/timeout/429/408/5xx =
 * réessayable ; 3xx/4xx (config cliente erronée) = échec définitif (pas de retry).
 */
export function classifyDelivery(
  r: IDeliveryResult,
): "success" | "retry" | "fail" {
  if (r.ok) return "success";
  if (r.status === null) return "retry"; // réseau / timeout
  if (r.status === 429 || r.status === 408 || r.status >= 500) return "retry";
  return "fail"; // 3xx (non suivi) / 4xx → ne pas réessayer
}

/** Trace d'une livraison terminée, poussée à `recordDelivery` (historique). */
export interface IWebhookDeliveryRecord {
  readonly messageId: string;
  readonly type: string;
  readonly attempt: number;
  readonly ok: boolean;
  readonly status: number | null;
  readonly error: string | null;
  readonly durationMs: number;
  readonly requestBody: string;
  readonly responseBody: string | null;
}

/** Dépendances injectées du dispatcher (E/S + temps + politique). */
export interface IWebhookDispatcherDeps {
  /** Nombre d'endpoints (0-alloc) — court-circuit hot-path. */
  endpointCount(): number;
  /** Snapshot des endpoints (n'est lu que si `endpointCount() > 0`). */
  getSnapshot(): IWebhookEndpoint[];
  /**
   * L'abonnement tel qu'il est MAINTENANT, ou `null` s'il a été supprimé — relu à
   * chaque tentative. Un réessai part jusqu'à plusieurs minutes après le premier
   * envoi : sans cette relecture, il partirait vers une URL retirée, signé d'un
   * secret révoqué, pour un abonnement supprimé ou désactivé.
   */
  currentEndpoint(id: string): IWebhookEndpoint | null;
  /** Secret de signature en clair (`whsec_…`) d'un endpoint. */
  secretOf(endpoint: IWebhookEndpoint): string;
  /** Politique de livraison (tolérance/retries/timeout/concurrence/file). */
  readonly policy: IWebhookDeliveryPolicy;
  /** Re-contrôle SSRF + renvoie les IP à pinner ; **lève** si la cible est interdite. */
  resolveTarget(url: string): Promise<string[]>;
  /** Émet la requête HTTP signée (injecté → testable). */
  deliver(
    url: string,
    body: string,
    headers: Record<string, string>,
    opts: { timeoutMs: number; addresses: string[]; allowHttp: boolean },
  ): Promise<IDeliveryResult>;
  /** Met à jour l'endpoint (lastDelivery, failureCount, auto-disable). */
  markDelivery(id: string, result: IDeliveryResult): void | Promise<void>;
  /** Enregistre une trace de livraison (historique « récentes », par endpoint). */
  recordDelivery(id: string, rec: IWebhookDeliveryRecord): void;
  /** Horloge injectable. */
  now(): number;
  /** Génère un `webhook-id` de message. */
  newMessageId(): string;
  /** Planifie un retry ; retourne une fonction d'annulation. */
  schedule(fn: () => void, ms: number): () => void;
  /** Journalisation (saturation / erreurs inattendues). */
  log(message: string): void;
}

/**
 * Ce qu'une livraison emporte dans la file : l'abonnement visé et l'événement.
 * Le numéro d'essai et le `webhook-id` (le même à chaque réessai, pour que le
 * destinataire déduplique) sont tenus par la file commune.
 */
interface IWebhookJob {
  readonly ep: IWebhookEndpoint;
  readonly event: IAuditEvent;
}

export class WebhookDispatcher {
  readonly #deps: IWebhookDispatcherDeps;
  /** File d'envoi commune — bornes prises à la politique, figée à la construction. */
  readonly #queue: DeliveryQueue<IWebhookJob>;
  #stopped = false;

  constructor(deps: IWebhookDispatcherDeps) {
    this.#deps = deps;
    const { maxQueue, maxConcurrent, maxRetries } = deps.policy;
    this.#queue = new DeliveryQueue<IWebhookJob>({
      maxQueue,
      maxConcurrent,
      maxRetries,
      send: (job) => this.#process(job),
      newMessageId: () => deps.newMessageId(),
      now: () => deps.now(),
      schedule: (fn, ms) => deps.schedule(fn, ms),
      onSaturated: (dropped) => {
        deps.log(
          `webhooks: file pleine (${deps.policy.maxQueue}) — ${dropped} livraison(s) abandonnée(s) (best-effort)`,
        );
      },
    });
  }

  /**
   * Réagit à un événement d'audit. **Hot-path** : court-circuit à coût nul si
   * aucun endpoint ; sinon filtre et empile (le travail lourd est différé).
   */
  onAuditEvent(event: IAuditEvent): void {
    if (this.#stopped) return;
    // Anti-boucle : nos propres événements (`webhook.*`) ne redéclenchent JAMAIS
    // de livraison (sinon amplification : failed → webhook → failed → …).
    if (event.category === "webhook") return;
    if (this.#deps.endpointCount() === 0) return; // 0 alloc, 0 travail
    for (const ep of this.#deps.getSnapshot()) {
      if (!ep.enabled) continue;
      if (!matchesSubscription(ep.events, event.action)) continue;
      this.#queue.enqueue({ ep, event });
    }
  }

  /**
   * Signe + livre une tentative ; rend à la file son verdict. Le succès et
   * l'échec définitif sont tracés ICI ; un essai réessayé ne l'est pas.
   */
  async #process(job: IDeliveryJob<IWebhookJob>): Promise<DeliveryOutcome> {
    const { event } = job.payload;
    const attempt = job.attempt;
    // L'abonnement d'AUJOURD'HUI, pas la copie prise à l'empilement : supprimé,
    // désactivé ou désabonné de cet événement depuis, la tentative s'arrête ; et
    // elle part vers l'URL et sous le secret du moment.
    const ep = this.#deps.currentEndpoint(job.payload.ep.id);
    if (
      ep === null ||
      !ep.enabled ||
      !matchesSubscription(ep.events, event.action)
    ) {
      return "cancelled";
    }
    try {
      const id = job.messageId;
      const nowMs = this.#deps.now();
      const tsS = Math.floor(nowMs / 1000);
      const payload: IWebhookPayload<IAuditEvent> = {
        id,
        timestamp: new Date(nowMs).toISOString(),
        type: event.action,
        data: event,
      };
      const body = JSON.stringify(payload);
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "user-agent": "Nodefony-Webhooks/1.0",
        ...webhookSignatureHeaders(this.#deps.secretOf(ep), id, tsS, body),
      };

      let addresses: string[];
      try {
        addresses = await this.#deps.resolveTarget(ep.url); // re-SSRF + pin
      } catch (e) {
        // URL devenue interne (rebinding) ou injoignable → abandon, pas de retry.
        const error = `ssrf: ${e instanceof Error ? e.message : String(e)}`;
        await this.#deps.markDelivery(ep.id, {
          ok: false,
          status: null,
          error,
        });
        this.#deps.recordDelivery(ep.id, {
          messageId: id,
          type: event.action,
          attempt,
          ok: false,
          status: null,
          error,
          durationMs: this.#deps.now() - nowMs,
          requestBody: body,
          responseBody: null,
        });
        return "failed";
      }

      const result = await this.#deps.deliver(ep.url, body, headers, {
        timeoutMs: this.#deps.policy.deliveryTimeoutMs,
        addresses,
        allowHttp: this.#deps.policy.allowHttp,
      });

      // Réessai : la file replanifie sous le MÊME `webhook-id`, après backoff.
      if (classifyDelivery(result) === "retry" && !job.lastAttempt) {
        return "retry";
      }
      await this.#deps.markDelivery(ep.id, result); // succès OU échec définitif
      // Trace l'issue FINALE (pas les retries intermédiaires) → historique récent.
      this.#deps.recordDelivery(ep.id, {
        messageId: id,
        type: event.action,
        attempt,
        ok: result.ok,
        status: result.status,
        error: result.error,
        durationMs: this.#deps.now() - nowMs,
        requestBody: body,
        responseBody: result.responseBody ?? null,
      });
      return result.ok ? "sent" : "failed";
    } catch (e) {
      this.#deps.log(
        `webhook dispatch ${ep.id}: ${e instanceof Error ? e.message : String(e)}`,
      );
      return "failed";
    }
  }

  /** Livraisons abandonnées pour cause de file pleine (observabilité). */
  droppedCount(): number {
    return this.#queue.droppedTotal;
  }

  /** Arrêt propre : stoppe l'admission, annule les retries, vide la file. */
  shutdown(): void {
    this.#stopped = true;
    this.#queue.shutdown();
  }
}

/// <reference types="node" />
import type { Severity } from "nodefony";
import { handshakeRefusalStatus } from "../src/context/websocket/WebsocketContext";
import type {
  IRequestLogger,
  IRequestLogEntry,
} from "../interfaces/IRequestLogger";
import type {
  IContext,
  IHttpContext,
  IWebsocketContext,
} from "../interfaces/IContext";
import type { IRpcOutcome } from "../interfaces/IRpcCall";
import { rpcOutcomeOf } from "../src/context/rpcOutcome";
import { isSafeMethod } from "../src/context/http/methods";

// Le contrat ne type `response` et `request` qu'en `object` : deux annotations
// (vérifiées, pas des assertions) les lisent, tout le reste passe par le contrat, que le compilateur surveille.
const statusOf = (context: IContext): number | null => {
  const response: { statusCode?: number } | null = context.response;
  return response?.statusCode ?? null;
};
const headersOf = (
  context: IContext,
): Record<string, string | string[] | undefined> => {
  const request: {
    headers?: Record<string, string | string[] | undefined>;
  } | null = context.request;
  return request?.headers ?? {};
};

/**
 * Canonical audit log entry — 1 JSON PDU per request (P3.1).
 *
 * Fed to `context.log()` as a stringified JSON payload. Ingest pipelines
 * (Vision, Loki, ELK, OpenTelemetry...) can parse it directly without
 * regex on a colored line.
 *
 * Includes P3.3 (severity per HTTP status) for free and exposes phase
 * timings (P1.1) for downstream trace tools (P3.7).
 *
 * Header redaction (P3.4) — Authorization / Cookie / Set-Cookie are
 * never serialised here. We log presence-only flags instead.
 */
export interface AuditLogEntry {
  ts: string;
  requestId: string;
  /** Identifiant de l'appelant authentifié (`context.userIdentifier`), `null` sinon. */
  userIdentifier: string | null;
  type: "http" | "ws";
  scheme: string;
  method: string | null;
  url: string;
  status: number | null;
  durationMs: number | null;
  remoteAddress: string | null;
  host: string | null;
  userAgent: string | null;
  // Presence-only flags (no values) to honor P3.4 redaction.
  hasAuthorization: boolean;
  hasCookie: boolean;
  phases?: { name: string; durationMs: number | null }[] | undefined;
  /**
   * L'appel RPC de la requête (système, méthode, code, nom), `null` hors
   * RPC et pour une WebSocket : forme stable (ADR-0026 D10 point 4) —
   * toujours posé par `JsonAuditLogger` ; optionnel au type, pour qu'un
   * journal maison qui bâtit une entrée ne casse pas.
   *
   * @experimental Surface gRPC, ADR-0026 D11.
   */
  rpc?: IRpcOutcome | null | undefined;
  error?: AuditErrorEntry | undefined;
  // WS-specific
  protocol?: string | null | undefined;
}

/**
 * Enriched error description for audit logs (P3.5).
 * Includes optional cause chain (Error.cause) and stack (dev only).
 */
export interface AuditErrorEntry {
  name: string;
  message: string;
  code?: number;
  /** nodefonyError's domain classifier when available (P1.5 / Phase 1). */
  errorType?: string;
  /** Multi-line stack — dev/development only, omitted in prod for safety. */
  stack?: string;
  /** Recursive — capped to depth 5 to avoid pathological cycles. */
  cause?: AuditErrorEntry;
}

/**
 * Severity derived from HTTP status code — RFC 9110 categories.
 * 1xx/2xx/3xx → INFO ; 4xx → WARNING ; 5xx → ERROR.
 * Unknown/missing status → INFO.
 */
function severityFromStatus(status: number | null | undefined): Severity {
  if (!status) return "INFO";
  if (status >= 500) return "ERROR";
  if (status >= 400) return "WARNING";
  return "INFO";
}

/**
 * Codes gRPC qu'un SERVEUR compte comme des erreurs, selon la convention
 * OpenTelemetry (`docs/rpc/grpc.md`, « SHOULD be considered errors ») :
 * 2 UNKNOWN, 4 DEADLINE_EXCEEDED, 12 UNIMPLEMENTED, 13 INTERNAL,
 * 14 UNAVAILABLE, 15 DATA_LOSS. Un masque : un décalage, aucune table.
 */
const RPC_SERVER_ERRORS =
  (1 << 2) | (1 << 4) | (1 << 12) | (1 << 13) | (1 << 14) | (1 << 15);

/**
 * Gravité d'un appel RPC selon son code (ADR-0026 D10 point 4) : 0 → INFO ;
 * une erreur du serveur ({@link RPC_SERVER_ERRORS}) → ERROR ; les autres —
 * refus, échecs métier ou client — → WARNING.
 *
 * @param code - le code de l'appel (gRPC : 0 à 16).
 * @returns la gravité de la ligne.
 */
function severityFromRpcCode(code: number): Severity {
  if (code === 0) return "INFO";
  return code < 32 && ((RPC_SERVER_ERRORS >>> code) & 1) === 1
    ? "ERROR"
    : "WARNING";
}

/**
 * Gravité de la ligne d'une requête HTTP : celle du code de son appel RPC
 * quand il est fixé — le statut HTTP d'un appel gRPC reste 200 quand l'appel
 * échoue —, sinon celle de son statut.
 *
 * @param context - le contexte de la requête.
 * @param status - son statut HTTP.
 * @returns la gravité de la ligne.
 */
function severityOfHttp(
  context: IHttpContext,
  status: number | null | undefined,
): Severity {
  const code = context.rpc?.code ?? null;
  return code === null ? severityFromStatus(status) : severityFromRpcCode(code);
}

/**
 * Un appel RPC en échec (code fixé, non nul) — sous un statut HTTP qui peut
 * rester 200 : jamais écarté par l'échantillonnage.
 */
function rpcFailed(context: IHttpContext): boolean {
  const code = context.rpc?.code ?? null;
  return code !== null && code !== 0;
}

/**
 * Vrai pour une requête que le journal d'audit garde TOUJOURS, quels que
 * soient `sampleRate` et `nominal` : une erreur, un appel RPC en échec, un
 * `status >= 400`, ou une méthode non sûre (RFC 9110 §9.2.1 — `POST`, `PUT`,
 * `PATCH`, `DELETE`, toute méthode d'extension). L'échantillonnage réduit le
 * VOLUME des lectures ; une modification n'est pas du volume — c'est l'action
 * qu'on cherche après coup (qui a supprimé quoi, et quand).
 *
 * Un appel RPC fait exception pour la méthode : gRPC transporte TOUT en
 * `POST`, lecture comme écriture, si bien que la méthode HTTP n'y dit rien de
 * l'appel — seul son code d'échec le garde. Le bon signal serait le niveau
 * d'idempotence du contrat (`idempotency_level`), que le contexte ne porte pas.
 *
 * Ordre des tests : du moins cher au plus cher, la méthode en dernier.
 *
 * @param context - le contexte HTTP en fin de requête.
 * @param error - l'erreur capturée pour la requête, s'il y en a une.
 * @returns `true` quand l'entrée ne doit jamais être écartée.
 */
function alwaysAudited(
  context: IHttpContext,
  error: Error | null | undefined,
): boolean {
  if (error ?? context.error) return true;
  if (rpcFailed(context)) return true;
  const status = statusOf(context);
  if (status !== null && status >= 400) return true;
  return (context.rpc ?? null) === null && !isSafeMethod(context.method);
}

export interface JsonAuditLoggerOptions {
  /**
   * Whether to include `error.stack` and recursive `error.cause.stack`.
   * Default `process.env.NODE_ENV !== "production"` — auto-hidden in prod.
   * Override explicitly for stricter security or to enable in staging.
   */
  includeStack?: boolean;
  /**
   * Max depth for `Error.cause` chain serialisation.
   * Default `5`. Prevents pathological cycles and oversized log entries.
   */
  maxCauseDepth?: number;
  /**
   * Sampling rate for successful READS (safe methods, 2xx/3xx) — perf lever
   * on the hot path (L3). `1` (default) logs every request. `N > 1` logs only
   * 1 in N of them, **but always logs `status >= 400`, errored requests and
   * every unsafe method** (`POST`/`PUT`/`PATCH`/`DELETE`, RFC 9110 §9.2.1) :
   * you never lose a failure nor a modification. Counted with a deterministic
   * counter — no RNG (consistent with the L2 entropy amortisation).
   *
   * Skipped requests never reach `renderHttp`, so they cost **zero** object
   * allocation and zero `JSON.stringify`. Configure via
   * `kernel.options.log.requestLogger.sampleRate`.
   */
  sampleRate?: number;
  /**
   * T1 (profil delta vs Express) — audit du chemin NOMINAL (2xx/3xx).
   * `false` → seules les requêtes en erreur, les `status >= 400` et les
   * méthodes non sûres (`POST`/`PUT`/`PATCH`/`DELETE`) sont auditées (jamais
   * gâtées — OWASP, faible volume, valeur forensique max).
   * Résolu AU BOOT par `HttpKernel.applyRequestLoggerFromConfig` depuis
   * `log.requestLogger.nominal` (`"auto"` défaut = coupé SSI
   * `log.driver === "null"`, où l'entrée d'audit n'atteint AUCUNE destination
   * texte — elle coûtait objet + toISOString + stringify + Pdu ring pour rien,
   * ~5,9 % du profil CPU). Défaut `true` (comportement historique).
   */
  nominal?: boolean;
}

/**
 * JSON audit logger — implements IRequestLogger so it slots into
 * `httpKernel.setRequestLogger(new JsonAuditLogger())`.
 *
 * Stateless singleton. Allocates one plain object + one JSON.stringify per
 * request — acceptable since this is the terminal log path (1 per req).
 */
class JsonAuditLogger implements IRequestLogger {
  private readonly includeStack: boolean;
  private readonly maxCauseDepth: number;
  /** Sampling divisor for 2xx/3xx logs (`1` = log all). Always ≥ 1. */
  private readonly sampleRate: number;
  /** Deterministic 0-based counter for `1/sampleRate` selection (no RNG). */
  private sampleCounter = 0;
  /** T1 — `false` = audit nominal coupé (erreurs/4xx/5xx toujours audités). */
  private readonly nominalEnabled: boolean;

  constructor(opts: JsonAuditLoggerOptions = {}) {
    this.includeStack =
      opts.includeStack ?? process.env.NODE_ENV !== "production";
    this.maxCauseDepth = opts.maxCauseDepth ?? 5;
    const rate = opts.sampleRate ?? 1;
    // Guard: a rate < 1 (or NaN) would disable logging — clamp to 1 (log all).
    this.sampleRate = Number.isFinite(rate) && rate >= 1 ? Math.floor(rate) : 1;
    this.nominalEnabled = opts.nominal ?? true;
  }

  /**
   * Decide whether the current HTTP request must be logged (audit sampling).
   *
   * Always `true` when `sampleRate <= 1` with the nominal audit on. Always
   * `true`, whatever `sampleRate` and `nominal`, for an error, a failed RPC
   * call (whose HTTP status may stay 200), a `status >= 400`, and an unsafe
   * method — `POST`, `PUT`, `PATCH`, `DELETE` (RFC 9110 §9.2.1): a
   * modification is never sampled out. A successful RPC call stays sampled
   * whatever its method (gRPC carries every call in `POST`). Otherwise — a
   * successful read — selects 1 in `sampleRate` with a deterministic counter,
   * or none when the nominal audit is off.
   *
   * Called by `Context.logRequest()` **before** `renderHttp`, so a sampled-out
   * request allocates nothing and runs no `JSON.stringify`.
   *
   * @param context - the HTTP context being finalised
   * @param error - error captured for this request, if any
   * @returns `true` to render+log the entry, `false` to skip it
   */
  shouldSample(context: IHttpContext, error?: Error | null): boolean {
    // Défaut (tout journaliser) : un seul test, rien d'autre n'est lu.
    if (this.nominalEnabled && this.sampleRate <= 1) return true;
    if (alwaysAudited(context, error)) return true;
    // T1 — audit nominal coupé (résolu au boot) : la lecture réussie est
    // écartée AVANT renderHttp (0 objet, 0 toISOString, 0 stringify, 0 Pdu
    // au ring), sans consommer le compteur.
    if (!this.nominalEnabled) return false;
    // Lecture réussie → garder 1 sur `sampleRate` (déterministe, sans RNG).
    this.sampleCounter = (this.sampleCounter + 1) % this.sampleRate;
    return this.sampleCounter === 0;
  }

  renderHttp(context: IHttpContext, error?: Error | null): IRequestLogEntry {
    const ctx = context;
    const status = statusOf(ctx);
    const headers = headersOf(ctx);
    const err = error ?? ctx.error ?? null;
    const entry: AuditLogEntry = {
      ts: new Date().toISOString(),
      requestId: ctx.requestId,
      userIdentifier: ctx.userIdentifier ?? null,
      type: "http",
      scheme: ctx.scheme,
      method: ctx.method,
      url: ctx.url,
      status,
      durationMs: ctx.stopClock(),
      remoteAddress: ctx.remoteAddress ?? null,
      host: ctx.getHost() ?? null,
      userAgent: ctx.getUserAgent() ?? null,
      hasAuthorization: Boolean(headers["authorization"]),
      hasCookie: Boolean(headers["cookie"]),
      phases: ctx.phases.length
        ? ctx.phases.map((p) => ({
            name: p.name,
            durationMs: p.durationMs ?? null,
          }))
        : undefined,
      error: err ? this.serializeError(err, 0) : undefined,
      rpc: rpcOutcomeOf(ctx.rpc ?? null),
    };
    return {
      text: JSON.stringify(entry),
      severity: severityOfHttp(ctx, status ?? (err ? 500 : null)),
      msgid: "audit",
    };
  }

  renderWebsocket(
    context: IWebsocketContext,
    error?: Error | null,
    acceptedProtocol?: string | null,
  ): IRequestLogEntry {
    const ctx = context;
    // Handshake refusé : le statut HTTP que le client reçoit.
    const refused = error ? handshakeRefusalStatus(ctx, error) : null;
    const status = refused ?? statusOf(ctx);
    const headers = headersOf(ctx);
    const entry: AuditLogEntry = {
      ts: new Date().toISOString(),
      requestId: ctx.requestId,
      userIdentifier: ctx.userIdentifier ?? null,
      type: "ws",
      scheme: ctx.scheme,
      method: ctx.method,
      url: ctx.url,
      status,
      durationMs: ctx.stopClock(),
      remoteAddress: ctx.remoteAddress ?? null,
      host: ctx.getHost() ?? null,
      userAgent: ctx.getUserAgent() ?? null,
      hasAuthorization: Boolean(headers["authorization"]),
      hasCookie: Boolean(headers["cookie"]),
      phases: ctx.phases.length
        ? ctx.phases.map((p) => ({
            name: p.name,
            durationMs: p.durationMs ?? null,
          }))
        : undefined,
      protocol: acceptedProtocol ?? null,
      error: error ? this.serializeError(error, 0) : undefined,
      rpc: null,
    };
    return {
      text: JSON.stringify(entry),
      severity:
        refused !== null
          ? severityFromStatus(refused)
          : error
            ? "ERROR"
            : "INFO",
      msgid: "audit",
    };
  }

  /**
   * Serialise an Error (recursively for `cause` chain) into an AuditErrorEntry.
   * Stack is included only when `includeStack === true` (dev default).
   * Cause chain is capped at `maxCauseDepth`.
   */
  private serializeError(err: unknown, depth: number): AuditErrorEntry {
    // Une valeur levée n'est pas forcément un objet (`throw "x"`) : chaque
    // champ est lu par une garde `in`, jamais par une conversion de type.
    if (typeof err !== "object" || err === null) {
      return { name: "Error", message: String(err) };
    }
    const name = "name" in err ? err.name : undefined;
    const message = "message" in err ? err.message : undefined;
    const entry: AuditErrorEntry = {
      name: typeof name === "string" ? name : "Error",
      // Un objet levé sans `message` texte : rien à dire plutôt que la
      // chaîne `[object Object]`, qui ne renseigne personne.
      message: typeof message === "string" ? message : "",
    };
    if ("code" in err && typeof err.code === "number") entry.code = err.code;
    if ("errorType" in err && typeof err.errorType === "string") {
      entry.errorType = err.errorType;
    }
    if (this.includeStack && "stack" in err && typeof err.stack === "string") {
      entry.stack = err.stack;
    }
    if ("cause" in err && err.cause && depth + 1 < this.maxCauseDepth) {
      entry.cause = this.serializeError(err.cause, depth + 1);
    }
    return entry;
  }
}

export default JsonAuditLogger;
export {
  alwaysAudited,
  severityFromRpcCode,
  severityFromStatus,
  severityOfHttp,
  statusOf,
};

import http from "node:http";
import http2 from "node:http2";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import HttpContext from "../http/HttpContext";
import { URL } from "node:url";
import { HTTPMethod, Cookies } from "../Context";
import { hostnameOf } from "../domainMatcher";
import QS from "qs";
import { Busboy } from "@fastify/busboy";
import type {
  BusboyFileStream,
  BusboyHeaders,
  BusboyInstance,
} from "@fastify/busboy";
import {
  ParserXml,
  ParserQs,
  ParserJson,
  ParserRaw,
  Parser,
  acceptParser,
} from "./parser";
import {
  splitTarget,
  isCanonicalAuthority,
  splitAbsoluteForm,
} from "./urlFastPath";
import type { RequestBody } from "../../../interfaces/IRequest";
import { UploadedFile } from "../../../service/upload/upload-service";
import type {
  IParsedUploadFile,
  IUploadOptions,
} from "../../../interfaces/IUpload";
import {
  Pci,
  Pdu,
  Message,
  Severity,
  Msgid,
  RequestContext,
  useConfig,
} from "nodefony";

/** Ce que {@link Request.readBodyLimits} lit de la configuration http. */
interface IHttpBodyLimits {
  upload?: IUploadOptions;
  maxBodySize?: number;
}
import Session from "../../session/session";
import HttpError from "../../errors/httpError";
import { BodyLimitStream } from "./bodyLimit";
import type { Readable } from "node:stream";
import {
  resolveForwarded,
  hasForwardingHeaders,
  type ResolvedProxy,
} from "../forwarded";

const reg = /(.*)[[][\]]$/u;

/**
 * Supprime un fichier temporaire d'upload sans jamais faire échouer le nettoyage :
 * le fichier peut déjà avoir disparu, et l'erreur d'origine qu'on est en train de
 * remonter doit rester celle que l'appelant voit. Définie au niveau du module —
 * une seule allocation pour tout le processus, jamais une par requête.
 */
const unlinkQuiet = (p: string): Promise<void> =>
  fsp.unlink(p).catch(() => undefined);

// Sentinelle (singleton, 0 alloc/req) renvoyée quand le corps a été ENTIÈREMENT
// consommé + onRequestEnd émis DANS parseRequest (multipart busboy en streaming,
// ou JSON drainé+parsé). `initialize()` la voit comme « déjà traité » (n'est ni
// ParserXml/Qs/Parser → branche default noop) → ne refait RIEN (pas de double
// parse ni de double onRequestEnd).
class BodyHandled {}
const BODY_DONE = new BodyHandled();

/**
 * Une réception multipart EN COURS, interruptible de l'extérieur : `fail` rompt
 * la lecture comme le ferait un dépassement de limite (temporaires nettoyés).
 * Posée dans `request.parser` le temps de la lecture seulement — l'allocation
 * est réservée au multipart, déjà lourd.
 */
class MultipartReception {
  constructor(readonly fail: (error: HttpError) => boolean) {}
}

// Hoisted hors de getCharset() — évite de réallouer l'objet d'alias + la regex
// à CHAQUE requête (getCharset tourne dans le ctor de Request, hot path).
const CHARSET_ALIASES: Record<string, BufferEncoding> = {
  "utf-8": "utf8",
  utf8: "utf8",
  "iso-8859-1": "latin1",
  latin1: "latin1",
  "us-ascii": "ascii",
  ascii: "ascii",
  "ucs-2": "ucs2",
  "utf-16le": "utf16le",
};
// `replace()` ignore/réinitialise lastIndex → partage sûr d'une regex /g.
const QUOTE_TRIM = /^["']|["']$/gu;

// Les fichiers d'une requête SANS upload — l'immense majorité : un seul vide,
// partagé et gelé, plutôt qu'un tableau alloué par requête (règle lazy alloc).
// Gelé, il ne peut pas porter le fichier d'une requête vers la suivante.
const NO_FILES: readonly UploadedFile[] = Object.freeze([]);

/** Des en-têtes que busboy accepte : un `Content-Type` présent, sans conversion. */
function hasBusboyHeaders(
  headers: http.IncomingHttpHeaders,
): headers is BusboyHeaders {
  return typeof headers["content-type"] === "string";
}

/**
 * Pose un champ texte multipart en propriété PROPRE, comme `JSON.parse` le fait
 * du corps JSON : un nom de champ est libre (RFC 7578), et `__proto__` y est
 * une clé, jamais le prototype — affecté, il remplaçait celui du corps.
 */
function setOwnField(
  fields: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (key === "__proto__") {
    Object.defineProperty(fields, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    fields[key] = value;
  }
}

// Méthodes dont le corps est parsé (→ `body`, lu par `@Body`). PATCH (RFC
// 5789) porte un corps comme POST/PUT → il DOIT y figurer ; son absence laissait
// `request.body` vide sur tout PATCH (data plane admin → UPDATE vide = 500).
const parse = {
  POST: true,
  PUT: true,
  PATCH: true,
  DELETE: true,
};

/**
 * La méthode porte-t-elle un corps à lire ? La règle a UNE implémentation : le
 * choix « lire le corps » (`parseRequest`) et le choix « rien à attendre »
 * (`initialize`) la lisent tous deux ici.
 */
function hasRequestBody(method: string): boolean {
  return method in parse;
}

declare module "url" {
  interface URL {
    query: QS.ParsedQs;
  }
}

declare module "http" {
  interface IncomingMessage {
    body: unknown;
    session: Session;
    cookie: Cookies;
  }
}

declare module "http2" {
  interface Http2ServerRequest {
    body: unknown;
    session: Session;
  }
}

type ParserType =
  ParserXml | ParserQs | Parser | BodyHandled | MultipartReception;

// Sonde perf in-situ (cf http-kernel.ts) — flag lu 1× ; éteinte, les marques
// de ce fichier ne coûtent rien (branche morte). t0 posé par la fenêtre HTTP.
const PERF_PROBE_SUB = process.env.NF_PERF_PROBE === "1";
function perfMark(field: string): void {
  const p = (globalThis as unknown as Record<string, unknown>).__nfPerfProbe as
    ({ t0: bigint } & Record<string, number | bigint>) | undefined;
  if (p && p.t0 !== 0n) {
    (p[field] as number) += Number(process.hrtime.bigint() - p.t0);
  }
}

class HttpRequest {
  context: HttpContext;
  request: http.IncomingMessage | http2.Http2ServerRequest;
  // F-B : l'objet URL est PARESSEUX. Sur le chemin nominal (target déjà
  // canonique — cf urlFastPath), pathname/search sont extraits par découpe et
  // le parse WHATWG complet (`new URL`, ~3,6 µs/req mesurés à la sonde) ne se
  // paie qu'au premier accès userland à `request.url`. Tout target ou host
  // que WHATWG transformerait (dot-segments, `%`, `\`, `//`, casse/forme du
  // host…) force la construction IMMÉDIATE au ctor — le routing et le
  // firewall ne matchent alors que la forme normalisée, comme avant.
  #url: URL | null = null;
  // Nom d'hôte brut calculé UNE fois au ctor depuis `this.host` : `getHostName()`
  // (appelé par `getDomain` et par `HttpContext`) le relit au lieu de redécouper
  // l'en-tête — tant que l'en-tête relu est la même chaîne (#508).
  readonly #rawHostname: string;
  readonly #rawHostSource: string | undefined;
  headers: http.IncomingHttpHeaders = {};
  host: string | undefined = "";
  method: HTTPMethod;
  contentType: string | null;
  rawContentType: Record<string, string | undefined> = {};
  domain: string;
  remoteAddress: string | null | undefined = "";
  hostname: string;
  sUrl: string;
  /**
   * Scheme effectif côté client (`http` | `https`, ou le proto `Forwarded`
   * brut derrière un proxy de confiance) — posé par {@link getFullUrl}, seule
   * source de cette décision. `HttpContext.setScheme` le lit sans toucher à
   * l'URL.
   */
  scheme: string = "http";
  /**
   * Pathname de la requête, TOUJOURS sous forme normalisée WHATWG : découpe
   * du target quand elle est prouvablement identique au parse (fast-path),
   * `URL.pathname` sinon. C'est la valeur que consomment le router et le
   * matching de zones du firewall — sans jamais construire l'URL.
   */
  pathname: string = "";
  /** Query string au format `URL.search` (`?…`, ou `""`) — même provenance. */
  search: string = "";
  /** L'objet {@link url} a-t-il déjà été construit ? (diagnostic/sonde). */
  get hasParsedUrl(): boolean {
    return this.#url !== null;
  }
  /**
   * Sérialisation de l'URL de la requête — `URL.href` si l'objet existe,
   * sinon `sUrl` (identique par construction sur le fast-path). Les lecteurs
   * descriptifs (logs, profiler, `context.url`) passent par ici : 0 parse.
   */
  get href(): string {
    return this.#url === null ? this.sUrl : this.#url.href;
  }
  /**
   * URL WHATWG complète de la requête, construite au premier accès (fast-path)
   * ou dès le ctor (bail-out). Porte `query` (le GET parsé) comme toujours.
   */
  get url(): URL {
    let u = this.#url;
    if (u === null) {
      u = this.getUrl(this.sUrl);
      u.query = this.query as QS.ParsedQs;
      this.#url = u;
    }
    return u;
  }
  set url(u: URL) {
    this.#url = u;
  }
  parser: ParserType | null = null;
  /**
   * Le CORPS de la requête, parsé (JSON, urlencoded, XML, champs multipart) —
   * nom universel de l'écosystème (Express, Fastify, NestJS) et celui
   * d'`IAdminRequest.body`. Jamais un paramètre d'URL : ceux-là sont dans
   * {@link query}, et les deux ne fusionnent pas.
   */
  body: RequestBody = {};
  /** Fichiers reçus, alloués au PREMIER fichier seulement (cf {@link files}). */
  #uploads: UploadedFile[] | null = null;
  /**
   * Les fichiers reçus dans un corps multipart, déjà écrits dans le répertoire
   * temporaire — lus par `@UploadedFile()` / `@UploadedFiles()`. Les champs
   * texte du même corps sont dans {@link body}.
   *
   * Ces temporaires sont EFFACÉS à la fin de la requête : pour garder un
   * fichier, l'action le déplace (`moveAsync`) avant de répondre.
   *
   * Lecture seule : une requête sans upload rend un vide partagé et gelé,
   * aucune allocation.
   */
  get files(): readonly UploadedFile[] {
    return this.#uploads ?? NO_FILES;
  }
  /** Les paramètres d'URL, seuls — jamais un champ du corps ({@link body}). */
  query: Record<string, unknown> = {};
  queryStringOptions:
    | (QS.IParseOptions & {
        decoder?: undefined;
      })
    | undefined;
  charset: BufferEncoding = "utf8";
  // Limites d'envoi et plafond du corps : lus au MOMENT de lire le corps
  // (`parseRequest`), jamais au constructeur — un calque de configuration posé
  // pour cette requête avant la lecture du corps (#494) doit être vu. Un GET,
  // qui ne lit pas de corps, ne les lit pas.
  uploadOption: IUploadOptions = {};
  // B1 — plafond du corps NON-multipart (octets) ; 0 = illimité. Consommé par
  // le pré-check Content-Length (enforceBodyLimit) et le compteur streaming
  // (Parser.write).
  maxBodySize: number = 0;
  /** Enveloppe bornée du corps en flux — posée seulement par {@link limitStreamedBody}. */
  #streamedBody: BodyLimitStream | null = null;
  data: Buffer = Buffer.alloc(0);
  // F-C : parse d'`Accept` À LA DEMANDE — le chemin JSON nominal ne lit
  // jamais ces valeurs, le parse (regex par media-range) ne se paie qu'au
  // premier accès (négociation de contenu, error renderer).
  #accept: ReturnType<typeof acceptParser> | null = null;
  #acceptHtml: boolean | null = null;
  /** Media-ranges de l'en-tête `Accept`, parsés au premier accès (mémoïsé). */
  get accept(): ReturnType<typeof acceptParser> {
    this.#accept ??= acceptParser(this.headers.accept);
    return this.#accept;
  }
  /** `true` si le client accepte `text/html` — résolu au premier accès (mémoïsé). */
  get acceptHtml(): boolean {
    this.#acceptHtml ??= this.accepts("html");
    return this.#acceptHtml;
  }
  origin: string | undefined;
  // La connexion (socket) provient-elle d'un reverse-proxy de confiance ?
  // Décide si les en-têtes X-Forwarded-* sont honorés (cf config trustProxy).
  trustedProxy: boolean = false;
  // Résolution canonique des en-têtes forwarded (RFC 7239 `Forwarded` prioritaire,
  // repli `X-Forwarded-*`). `null` = requête directe / proxy non fiable (hot path,
  // 0 allocation) ; sinon scheme/host/IP cliente effectifs résolus une seule fois.
  forwarded: ResolvedProxy | null = null;
  constructor(
    request: http.IncomingMessage | http2.Http2ServerRequest,
    context: HttpContext,
  ) {
    if (PERF_PROBE_SUB) perfMark("reqStartNs");
    this.request = request;
    this.context = context;
    this.request.body = null;
    this.headers = request.headers;
    // B2 — lire l'Origin APRÈS l'affectation de `this.headers` : avant, `this.headers`
    // valait encore `{}` (valeur de champ) → `this.origin` restait TOUJOURS
    // `undefined`, et la détection cross-origin (originUrl, CORS futur) était aveugle.
    this.origin = this.headers.origin;
    // Calculé AVANT getFullUrl/getRemoteAddress (qui lisent le forwarded) :
    // n'honorer ces en-têtes que si le socket vient d'un proxy de confiance.
    const checker = this.context.httpKernel?.getTrustProxyChecker();
    const socketAddress = this.request.socket.remoteAddress;
    this.trustedProxy = !!checker?.isTrusted(socketAddress);
    // Résolution forwarded UNIFIÉE (RFC 7239 `Forwarded` prioritaire, repli
    // `X-Forwarded-*`), une seule passe. Seulement derrière un proxy de confiance
    // ET si un en-tête forwarded existe → requête directe = hot path, 0 allocation.
    if (this.trustedProxy && checker && hasForwardingHeaders(this.headers)) {
      this.forwarded = resolveForwarded(this.headers, socketAddress, checker);
    }
    if (PERF_PROBE_SUB) perfMark("reqProxyNs");
    this.method = this.getMethod();
    this.host = this.getHost();
    // `#url` est encore null ici : `getHostName(this.host)` rendait exactement
    // ce découpage brut.
    this.#rawHostSource = this.host;
    this.#rawHostname = hostnameOf(this.host);
    this.hostname = this.#rawHostname;
    this.sUrl = this.getFullUrl(request); // pose aussi this.scheme
    // F-B : découpe fast-path — admise SEULEMENT si scheme, autorité ET target
    // traversent le parse WHATWG à l'identique (cf urlFastPath). Sinon, vrai
    // `new URL` immédiat : le routing/firewall ne lit que la forme normalisée.
    const fast =
      (this.scheme === "http" || this.scheme === "https") &&
      isCanonicalAuthority(this.host, this.scheme)
        ? splitTarget(this.getRawTarget())
        : null;
    if (fast !== null) {
      this.pathname = fast.pathname;
      this.search = fast.search;
    } else {
      const u = this.getUrl(this.sUrl);
      this.#url = u;
      this.pathname = u.pathname;
      this.search = u.search;
    }
    if (PERF_PROBE_SUB) perfMark("reqUrlNs");
    // Section `queryString` de la config du module (sac non typé côté `Module`).
    this.queryStringOptions = (this.context.httpKernel?.module.options
      .queryString || {}) as HttpRequest["queryStringOptions"];
    let query: QS.ParsedQs;
    if (this.search) {
      query = QS.parse(this.search.slice(1), this.queryStringOptions ?? {});
    } else {
      query = {};
    }
    if (this.#url !== null) {
      this.#url.query = query;
    }
    // `query` = les paramètres d'URL SEULS (aussi exposés en `url.query`) ;
    // le corps vit dans `body`, jamais fusionné : un lecteur de `query`
    // sait d'où vient chaque valeur.
    this.query = query;
    if (PERF_PROBE_SUB) perfMark("reqQueryNs");
    // ORDRE CRITIQUE : getContentType() remplit this.rawContentType (dont
    // charset=…) ; getCharset() le lit. L'inverse laissait charset toujours
    // "utf8" → le `charset=` du Content-Type n'était jamais honoré.
    this.contentType = this.getContentType(this.request);
    this.charset = this.getCharset();
    this.domain = this.getDomain();
    this.remoteAddress = this.getRemoteAddress();
    if (PERF_PROBE_SUB) perfMark("reqMetaNs");
    // F-C : plus AUCUN parse d'Accept ici (getters lazy `accept`/`acceptHtml`).
    // La marque reste pour la comparabilité des tranches de la sonde.
    if (PERF_PROBE_SUB) perfMark("reqAcceptNs");
  }

  /**
   * Fin de corps — émission unique d'`onRequestEnd`. L'alias `body` est posé
   * ICI sur la requête Node brute (au moment du fire, le corps est parsé) —
   * remplace le `once("onRequestEnd")` du ctor qui allouait 1 onceWrapper +
   * 1 closure à CHAQUE requête.
   *
   * Il porte le CORPS (`body`), jamais les paramètres d'URL : un seul sens de
   * `body` dans tout le framework, celui de l'écosystème et d'`IAdminRequest`.
   */
  private fireRequestEnd(): Promise<unknown> | false {
    this.request.body = this.body;
    // Hook utilisateur (le pipeline kernel appelle sa MÉTHODE `onRequestEnd`
    // directement, pas cet événement) : 0 listener nominal → le check évite
    // l'appel async (2 Promises/req). `false` = contrat « aucun listener »
    // d'`emitAsync`, awaitable sans coût par les appelants.
    if (this.context.listenerCount("onRequestEnd") === 0) {
      return false;
    }
    return this.context.fireAsync("onRequestEnd", this);
  }

  /**
   * Lit le corps de la requête, s'il y en a un, puis émet `onRequestEnd`.
   *
   * Le contrat de retour dit ce qui reste à ATTENDRE :
   * - `undefined` — la méthode ne porte pas de corps (GET, HEAD, OPTIONS…) et
   *   aucun écouteur `onRequestEnd` ne rend de promesse : tout est fait, de
   *   façon SYNCHRONE ;
   * - une `Promise` — le corps arrive du socket (POST, PUT, PATCH, DELETE), ou
   *   un écouteur `onRequestEnd` est à attendre. Sa valeur n'est consommée par
   *   personne : elle ne sert qu'au séquençage.
   *
   * L'appelant n'attend donc que ce qui attend vraiment
   * (`const pending = request.initialize(); if (pending) await pending;`) : un
   * `await` inconditionnel reportait le pipeline d'une micro-tâche, et la
   * chaîne de promesses coûtait ~6 évènements asynchrones à un GET qui n'avait
   * rien à lire (#505).
   *
   * Ne lève jamais de façon synchrone : un corps refusé (413) ou illisible rompt
   * la promesse rendue, comme avant.
   *
   * @returns `undefined` quand tout est fait, sinon la promesse à attendre.
   */
  initialize(): Promise<unknown> | undefined {
    if (!hasRequestBody(this.method)) {
      return this.endWithoutBody();
    }
    return this.parseRequest().then(async (parser) => {
      if (
        parser instanceof ParserXml ||
        parser instanceof ParserQs ||
        parser instanceof Parser
      ) {
        // La promesse de `onRequestEnd` est rendue HORS du `try`, sans y être
        // attendue (comme avant) : son rejet remonte à l'appelant
        // (`handleHttp`) au lieu d'être rendu ici par `onError`. Seuls le parse
        // et un throw synchrone passent par `onError`.
        let requestEnd: Promise<unknown> | false;
        try {
          if (this.context.finished) {
            return;
          }
          // AWAIT : le corps doit être ENTIÈREMENT parsé (body rempli)
          // AVANT onRequestEnd → avant que le controller ne lise @Body. Sans
          // await, onRequestEnd partait sur un parse encore en cours → body vide.
          await parser.parse();
          requestEnd = this.fireRequestEnd();
        } catch (error) {
          return this.context.httpKernel?.onError(error as Error, this.context);
        }
        return requestEnd;
      }
      if (!parser) {
        return this.endWithoutBody();
      }
      return parser;
    });
  }

  /**
   * Fin d'une requête SANS corps à lire : la marque terminée et émet
   * `onRequestEnd`. Synchrone — ne rend une promesse que lorsqu'un écouteur
   * `onRequestEnd` est à attendre, ou quand l'émission lève (celle d'`onError`).
   *
   * @returns `undefined` quand tout est fait, sinon la promesse à attendre.
   */
  private endWithoutBody(): Promise<unknown> | undefined {
    if (this.context.finished) {
      return undefined;
    }
    try {
      this.context.requestEnded = true;
      const requestEnd = this.fireRequestEnd();
      return requestEnd === false ? undefined : requestEnd;
    } catch (error) {
      return this.context.httpKernel?.onError(error as Error, this.context);
    }
  }

  /**
   * Lit le plafond du corps et les limites d'envoi tels que les voit CETTE
   * requête : la configuration http, surchargée par le calque que la requête a
   * pu poser avant la lecture du corps (`overlayConfig`, #494), puis par les
   * bornes que la route déclare pour elle-même (options de route `upload` et
   * `maxBodySize`). La
   * route est déjà résolue à ce moment : une route sans bornes propres
   * n'alloue rien. Hors pipeline (aucun scope ouvert), la configuration du
   * module telle quelle.
   */
  private readBodyLimits(): void {
    const options =
      RequestContext.getScope() !== undefined
        ? (useConfig("@nodefony/http") as IHttpBodyLimits)
        : (this.context.httpKernel?.module.options as
            IHttpBodyLimits | undefined);
    const base = options?.upload ?? {};
    const route = this.context.resolver?.route;
    const upload = route?.upload;
    this.uploadOption = upload ? { ...base, ...upload } : base;
    this.maxBodySize = route?.maxBodySize ?? options?.maxBodySize ?? 0;
  }

  /**
   * Borne un corps laissé en FLUX à l'action (`bodyStream`) par la taille que
   * la ROUTE déclare (`maxBodySize`) — la configuration ne s'y applique pas :
   * une route d'envoi volumineux n'a pas à hériter du plafond des corps lus.
   * Longueur annoncée au-delà de la borne → 413 rendu AVANT l'action ; longueur
   * inconnue → le flux de l'action est enveloppé ({@link BodyLimitStream}) et
   * coupé en 413 au dépassement. Route sans borne : une lecture de propriété.
   *
   * @returns l'erreur 413 à rendre sans exécuter l'action, sinon `null`.
   */
  limitStreamedBody(): HttpError | null {
    const max = this.context.resolver?.route?.maxBodySize ?? 0;
    if (max <= 0 || !hasRequestBody(this.method)) return null;
    this.maxBodySize = max;
    const refused = this.declaredBodyTooLarge();
    if (refused !== null) return refused;
    if (this.headers["content-length"] === undefined) {
      this.#streamedBody = new BodyLimitStream(this.request, max, this.context);
    }
    return null;
  }

  /**
   * Le corps tel que l'action le lit quand la route le laisse en flux : le flux
   * brut de la requête, ou son enveloppe bornée ({@link limitStreamedBody}).
   *
   * @returns un flux lisible, jamais lu par le pipeline.
   */
  streamedBody(): Readable {
    return this.#streamedBody ?? this.request;
  }

  /**
   * B1 — Pré-contrôle de taille du corps via l'en-tête `Content-Length` :
   * rejette en 413 (RFC 9110 §15.5.14 « Content Too Large ») AVANT toute lecture
   * quand le client annonce une taille supérieure à `maxBodySize`. Rideau de
   * tête (client honnête) ; le compteur streaming de {@link Parser.write} couvre
   * le cas sans `Content-Length` (chunked) ou menteur. No-op si limite à 0.
   *
   * @throws {HttpError} 413 si `Content-Length` dépasse `maxBodySize`.
   */
  private enforceBodyLimit(): void {
    const refused = this.declaredBodyTooLarge();
    if (refused !== null) throw refused;
  }

  /**
   * La règle de {@link enforceBodyLimit}, sans lever : partagée avec le corps
   * en flux ({@link limitStreamedBody}), qui rend son refus au pipeline.
   *
   * @returns l'erreur 413 si `Content-Length` dépasse `maxBodySize`, sinon `null`.
   */
  private declaredBodyTooLarge(): HttpError | null {
    const max = this.maxBodySize;
    if (max <= 0) {
      return null;
    }
    // Tableau toléré à l'exécution (en-tête dupliqué) malgré le type de Node.
    const cl: string | string[] | undefined = this.headers["content-length"];
    if (cl === undefined) {
      return null;
    }
    const declared = parseInt(typeof cl === "string" ? cl : cl[0], 10);
    if (Number.isFinite(declared) && declared > max) {
      return new HttpError(
        `Request body too large: ${declared} bytes > maxBodySize ${max}`,
        413,
        this.context,
      );
    }
    return null;
  }

  // Pipeline d'entrée du corps de requête. Async PUR (plus de
  // `new Promise(async …)`) : un throw du constructeur de parser remonte
  // proprement au lieu de laisser la promesse pendante.
  async parseRequest(): Promise<ParserType | null> {
    if (!hasRequestBody(this.method)) {
      return this.parser;
    }
    this.readBodyLimits();
    // B1 — borne le corps NON-multipart (le multipart a ses propres limites
    // busboy). Pré-check Content-Length AVANT de lire ; le compteur de
    // `Parser.write` prend le relais pour le chunked / Content-Length menteur.
    if (this.contentType !== "multipart/form-data") {
      this.enforceBodyLimit();
    }
    switch (this.contentType) {
      case "application/xml":
      case "text/xml":
        this.parser = new ParserXml(this);
        return this.parser;
      case "application/x-www-form-urlencoded":
        this.parser = new ParserQs(this);
        return this.parser;
      case "multipart/form-data":
        // SEUL le multipart passe par busboy (streaming → disque).
        return this.parseMultipart();
      case null:
      default:
        // formidable parsait le JSON via son plugin `json` interne ; busboy ne
        // gère QUE le multipart → on parse le JSON nous-mêmes (→ body, lu
        // par @Body). `*+json` (ex: application/vnd.api+json) inclus.
        // AWAIT ici (comme l'ancien `await form.parse()`) : ParserJson draine le
        // corps puis remplit body AVANT que initialize ne résolve, donc
        // avant que le controller ne lise @Body. On fire onRequestEnd ici et on
        // renvoie la sentinelle → initialize ne re-parse pas.
        if (
          this.contentType === "application/json" ||
          this.contentType?.endsWith("+json")
        ) {
          const jsonParser = new ParserJson(this);
          this.parser = jsonParser;
          await jsonParser.parse();
          await this.fireRequestEnd();
          return BODY_DONE;
        }
        // text/plain, octet-stream, inconnu, ou sans Content-Type : le corps
        // est livré tel qu'il est reçu — chaîne pour `text/*`, OCTETS sinon
        // (cf `ParserRaw`). Jamais un `{}` qui mentirait.
        this.parser = new ParserRaw(this);
        return this.parser;
    }
  }

  /**
   * Parse un corps `multipart/form-data` via **busboy** (streaming pur).
   *
   * Contrairement à l'ancien chemin formidable, le corps brut n'est **jamais**
   * bufferisé en RAM : busboy lit le flux, les fichiers sont écrits au fil de
   * l'eau dans le répertoire temp (`UploadService.path`), seuls les champs
   * texte (petits) restent en mémoire → fin de la double-bufferisation
   * (`Parser.chunks` + parser de fichiers) qui doublait la RAM par upload.
   *
   * Robustesse / sécurité :
   * - `new Busboy()` lève **synchroniquement** si le Content-Type n'est pas un
   *   multipart exploitable (boundary manquant, en-tête absent) → le flux n'a
   *   pas encore été consommé → bascule sur le `Parser` de secours.
   * - `limits.fileSize` borne CHAQUE fichier ; `maxTotalFileSize` borne le
   *   CUMUL par requête (compteur Nodefony) ; `files`/`fields`/`parts` bornent
   *   la quantité → 413. Toute erreur nettoie les temporaires déjà posés
   *   (anti-orphelins / saturation disque sur endpoint d'upload public).
   * - nom temp = `randomUUID()` + extension d'origine → jamais le nom client
   *   dans le chemin (anti path-traversal).
   *
   * @returns la sentinelle `BODY_DONE` (corps déjà traité), ou le `Parser`
   *   de secours quand le corps n'est pas un multipart.
   * @throws {HttpError} 413 si une limite de taille/quantité est dépassée.
   */
  async parseMultipart(): Promise<ParserType> {
    const headers = this.request.headers;
    if (!hasBusboyHeaders(headers)) {
      return this.fallbackParser("multipart sans Content-Type");
    }
    let bb: BusboyInstance;
    try {
      bb = new Busboy({
        headers,
        defCharset: this.uploadOption.encoding || "utf8",
        limits: {
          fileSize: this.uploadOption.maxFileSize,
          files: this.uploadOption.maxFiles,
          fields: this.uploadOption.maxFields,
          fieldSize: this.uploadOption.maxFieldsSize,
        },
      });
    } catch (e) {
      // multipart sans boundary exploitable → parser de secours (flux non
      // consommé par busboy). initialize() fera parse() + onRequestEnd.
      return this.fallbackParser(e instanceof Error ? e.message : String(e));
    }

    const { fields, files } = await this.streamMultipart(bb);
    // Reçu : plus rien à interrompre, la prise posée par `streamMultipart` part.
    this.parser = null;
    this.body = fields;
    // Les `lstat` partent ENSEMBLE (pool de libuv) au lieu d'un aller-retour
    // par fichier ; l'ordre d'envoi est gardé par l'index de `files`. Un
    // temporaire que rien ne retient (échec, pas de service d'upload) est
    // effacé ici : le ménage de fin de requête ne connaît que les retenus.
    const service = this.context.uploadService;
    const created = service
      ? await Promise.allSettled(
          files.map((pf) => service.createUploadFile(pf.file, pf.field)),
        )
      : [];
    let failure: Error | null = null;
    for (const [i, pf] of files.entries()) {
      const outcome = created[i];
      if (outcome?.status === "fulfilled") {
        this.#keepUpload(outcome.value);
        continue;
      }
      if (outcome?.status === "rejected" && failure === null) {
        failure =
          outcome.reason instanceof Error
            ? outcome.reason
            : new Error("fichier reçu illisible", { cause: outcome.reason });
      }
      void unlinkQuiet(pf.file.filepath);
    }
    if (failure !== null) throw failure;
    this.context.requestEnded = true;
    await this.fireRequestEnd();
    return BODY_DONE;
  }

  /** Corps annoncé multipart mais illisible comme tel : parser de secours. */
  private fallbackParser(reason: string): ParserType {
    this.log(`${reason} : fallback simple parser`, "WARNING");
    this.parser = new Parser(this);
    return this.parser;
  }

  /**
   * Pilote busboy : pipe le flux requête, écrit chaque fichier dans un temp au
   * fil de l'eau, accumule les champs texte. Résout `{ fields, files }` à
   * `finish` (après flush de tous les writes), rejette — avec cleanup des temp
   * déjà posés — à la moindre erreur ou dépassement de limite.
   */
  private streamMultipart(bb: BusboyInstance): Promise<{
    fields: Record<string, unknown>;
    files: { field: string; file: IParsedUploadFile }[];
  }> {
    const dir =
      this.context.uploadService?.path ||
      this.uploadOption.uploadDir ||
      os.tmpdir();
    const maxTotal = this.uploadOption.maxTotalFileSize;
    const algo = this.uploadOption.hashAlgorithm || false;

    return new Promise((resolve, reject) => {
      const fields: Record<string, unknown> = {};
      const files: { field: string; file: IParsedUploadFile }[] = [];
      // Rang d'ARRIVÉE du prochain fichier : chacun s'écrit à son rythme sur
      // le disque, mais `files` garde l'ordre d'envoi du formulaire.
      let order = 0;
      const pending: Promise<void>[] = [];
      const tempPaths: string[] = [];
      const openStreams = new Set<fs.WriteStream>();
      let totalBytes = 0;
      let aborted = false;
      // Corps entièrement lu par busboy : un délai de réception ne mord plus
      // (les écritures disque peuvent encore courir, la réception est finie).
      let received = false;

      const abort = (err: Error): void => {
        if (aborted) {
          return;
        }
        aborted = true;
        this.request.unpipe(bb);
        this.request.resume(); // draine la source → libère le socket
        // Effacer APRÈS la fermeture de chaque flux détruit : un flux dont
        // l'ouverture court encore crée son fichier quand `fs.open` aboutit —
        // effacé avant, il reviendrait orphelin. Vécu : un fichier de 2 Kio
        // refusé à 1 Kio arrive d'un seul morceau, et la borne mord avant même
        // que son temporaire soit ouvert.
        const purge = (): void => {
          // oxlint-disable-next-line no-promise-in-callback -- promesse DÉLIBÉRÉE dans un rappel : `abort` est appelée depuis les rappels de busboy, qui ne peuvent rien attendre ; le rejet est garanti par le `finally`, et s'en passer laisserait les fichiers temporaires sur le disque
          void Promise.all(tempPaths.map(unlinkQuiet)).finally(() =>
            reject(err),
          );
        };
        let closing = openStreams.size;
        if (closing === 0) {
          purge();
          return;
        }
        for (const ws of openStreams) {
          ws.once("close", () => {
            closing -= 1;
            if (closing === 0) purge();
          });
          ws.destroy();
        }
      };

      bb.on("field", (name: string, value: string) => {
        if (aborted) {
          return;
        }
        this.assignField(fields, name, value);
      });

      bb.on(
        "file",
        (
          fieldname: string,
          stream: BusboyFileStream,
          filename: string,
          _enc: string,
          mimeType: string,
        ) => {
          if (aborted) {
            stream.resume(); // discard obligatoire sinon 'finish' ne fire jamais
            return;
          }
          const slot = order;
          order += 1;
          const match = reg.exec(fieldname);
          const field = match?.[1] ?? fieldname;
          const ext = filename ? path.extname(filename) : "";
          const newFilename = `${randomUUID()}${ext}`;
          const filepath = path.join(dir, newFilename);
          tempPaths.push(filepath);
          const hasher = algo ? createHash(algo) : null;
          const ws = fs.createWriteStream(filepath);
          openStreams.add(ws);
          let size = 0;

          stream.on("data", (chunk: Buffer) => {
            size += chunk.length;
            totalBytes += chunk.length;
            hasher?.update(chunk);
            if (maxTotal && totalBytes > maxTotal) {
              abort(
                new HttpError(
                  `maxTotalFileSize exceeded (${maxTotal} bytes)`,
                  413,
                  this.context,
                ),
              );
            }
          });
          // busboy a atteint limits.fileSize sur CE fichier.
          stream.on("limit", () => {
            abort(
              new HttpError(
                `maxFileSize exceeded for ${filename || field}`,
                413,
                this.context,
              ),
            );
          });

          const done = new Promise<void>((res, rej) => {
            stream.on("error", rej);
            ws.on("error", rej);
            ws.on("close", () => {
              openStreams.delete(ws);
              if (aborted) {
                return res();
              }
              // Rangé à son rang d'arrivée, pas à la fin de son écriture : un
              // petit fichier envoyé après un gros ne le double plus.
              files[slot] = {
                field,
                file: {
                  filepath,
                  newFilename,
                  originalFilename: filename || null,
                  mimetype: mimeType || null,
                  size,
                  mtime: new Date(),
                  hashAlgorithm: algo,
                  hash: hasher ? hasher.digest("hex") : null,
                },
              };
              res();
            });
          });
          // .catch → abort (jamais de rejet pendant non-géré).
          pending.push(
            done.catch((e: unknown) =>
              abort(e instanceof Error ? e : new Error(String(e))),
            ),
          );
          stream.pipe(ws);
        },
      );

      // Limites de QUANTITÉ (anti-DoS) → 413 plutôt qu'ignorer silencieusement.
      bb.on("filesLimit", () =>
        abort(new HttpError("too many files", 413, this.context)),
      );
      bb.on("fieldsLimit", () =>
        abort(new HttpError("too many fields", 413, this.context)),
      );
      bb.on("partsLimit", () =>
        abort(new HttpError("too many parts", 413, this.context)),
      );
      bb.on("error", (e: unknown) =>
        abort(e instanceof Error ? e : new Error(String(e))),
      );
      bb.on("finish", () => {
        received = true;
        if (aborted) {
          return;
        }
        Promise.all(pending)
          .then(() => {
            if (!aborted) {
              resolve({ fields, files });
            }
          })
          .catch(abort);
      });

      // Prise d'interruption (`abortBody`) — même chemin qu'une limite dépassée.
      this.parser = new MultipartReception((error) => {
        if (aborted || received) return false;
        abort(error);
        return true;
      });
      this.request.pipe(bb);
    });
  }

  /**
   * Interrompt la réception du corps en cours : la promesse de `initialize()`
   * rejette avec `error`, rendue par le chemin d'erreur habituel — comme un
   * corps qui dépasse sa limite (413).
   *
   * Sert le délai de réception HTTP/2 (`requestTimeout`), que `node:http2` ne
   * borne pas. Sans effet hors réception : corps déjà reçu, lu en flux par
   * l'action (`bodyStream`), ou méthode sans corps.
   *
   * @param error - la cause rendue au client (408 au délai dépassé)
   * @returns vrai si une réception en cours a été interrompue
   */
  abortBody(error: HttpError): boolean {
    const parser = this.parser;
    if (parser instanceof Parser || parser instanceof MultipartReception) {
      return parser.fail(error);
    }
    return false;
  }

  /**
   * Accumule un champ texte multipart. `foo[]` (ou répétition de `foo`) →
   * tableau ; sinon valeur scalaire. (Anciennement délégué à formidable.)
   */
  private assignField(
    fields: Record<string, unknown>,
    name: string,
    value: string,
  ): void {
    const match = reg.exec(name);
    const key = match?.[1] ?? name;
    // `Object.hasOwn`, jamais `in` : `toString`, `constructor`… sont hérités,
    // et `in` les prenait pour des champs déjà reçus (`[fonction, "x"]`).
    if (Object.hasOwn(fields, key)) {
      const cur = fields[key];
      if (Array.isArray(cur)) {
        cur.push(value);
      } else {
        setOwnField(fields, key, [cur, value]);
      }
    } else {
      setOwnField(fields, key, match ? [value] : value);
    }
  }

  accepts(Type: string) {
    // `parts`, pas `parse` : le module déclare déjà un `parse` (la table des
    // analyseurs de corps) que ce nom masquait sur toute la méthode.
    let parts: string[] = [];
    let subtype;
    let type = "*";
    if (Type) {
      parts = Type.split("/");
    }
    switch (parts.length) {
      case 1:
        subtype = parts.shift() as string;
        break;
      case 2:
        type = parts.shift() as string;
        subtype = parts.shift() as string;
        break;
      default:
        throw new Error("request accepts method bad type format");
    }
    for (const line of this.accept) {
      if (
        (type === "*" || line.type.test(type)) &&
        (subtype === "*" || line.subtype.test(subtype))
      ) {
        return true;
      }
      continue;
    }
    return false;
  }

  // La limite de taille par fichier (`maxFileSize`) et le cumul
  // (`maxTotalFileSize`) sont désormais appliqués PENDANT le streaming busboy
  // (events 'limit' / compteur cumulé) → plus de check post-hoc ici.
  async createFileUpload(
    name: string,
    file: IParsedUploadFile,
  ): Promise<UploadedFile | undefined> {
    const fileUpload = await this.context.uploadService?.createUploadFile(
      file,
      name,
    );
    if (fileUpload) this.#keepUpload(fileUpload);
    return fileUpload;
  }

  /** Retient un fichier reçu : rendu par {@link files}, effacé en fin de requête. */
  #keepUpload(upload: UploadedFile): void {
    if (this.#uploads === null) {
      this.#uploads = [];
      // Posé au PREMIER fichier seulement : une requête sans upload ne paie
      // rien. Le corps est écrit AVANT que la requête ne soit jugée (pare-feu,
      // gardes, action) : sans ce ménage, un refus (403, 405, 413) laissait
      // ses fichiers sur le disque, et n'importe qui pouvait le remplir.
      this.context.onAfterResponse(() => this.#purgeUploads());
    }
    this.#uploads.push(upload);
  }

  /**
   * Efface, une fois la requête terminée (réponse envoyée ou client parti),
   * les temporaires que l'action n'a pas déplacés — la règle de PHP. Un
   * fichier déplacé (`move`/`moveAsync`) n'est plus à son chemin temporaire :
   * l'effacement n'y trouve rien, et l'erreur est ignorée.
   */
  #purgeUploads(): Promise<void> {
    const uploads = this.#uploads ?? NO_FILES;
    return Promise.all(
      uploads.map((upload) => unlinkQuiet(upload.parsedFile.filepath)),
    ).then(() => undefined);
  }

  getMethod(): HTTPMethod {
    return this.request.method as HTTPMethod;
  }

  getContentType(
    request: http.IncomingMessage | http2.Http2ServerRequest,
  ): string | null {
    if (request.headers["content-type"]) {
      const tab = request.headers["content-type"].split(";");
      if (tab.length > 1) {
        for (let i = 1; i < tab.length; i++) {
          const part = tab[i];
          if (typeof part === "string") {
            const [rawKey = "", value] = part.split("=");
            // P8 : retire TOUT le whitespace OWS (avant : seulement la 1ʳᵉ espace).
            const key = rawKey.replace(/\s+/g, "").toLowerCase();
            this.rawContentType[key] = value;
          } else {
            continue;
          }
        }
      }
      return tab[0] ?? null;
    }
    return null;
  }

  /**
   * Charset du corps déduit du `Content-Type` (`charset=…`), normalisé en un
   * `BufferEncoding` Node valide. Les alias IANA courants sont mappés
   * (`iso-8859-1` → `latin1`, `us-ascii` → `ascii`…) ; tout charset inconnu ou
   * non supporté par Node retombe sur `utf8` — JAMAIS de throw `.toString()`
   * sur un encoding invalide (erreur propre, pas de 500 sur charset exotique).
   */
  getCharset(): BufferEncoding {
    const raw = this.rawContentType.charset;
    if (!raw) {
      return "utf8";
    }
    const normalized = raw.trim().toLowerCase().replace(QUOTE_TRIM, "");
    const enc = CHARSET_ALIASES[normalized] ?? (normalized as BufferEncoding);
    return Buffer.isEncoding(enc) ? enc : "utf8";
  }

  getDomain(): string {
    return this.getHostName();
  }

  getUserAgent(): string | undefined {
    return this.request.headers["user-agent"];
  }

  getHostName(host?: string): string {
    // N'utilise que l'URL DÉJÀ construite (jamais le getter, qui parserait) :
    // sur le fast-path, le host brut est canonique par contrat → le split
    // rend la même valeur que `URL.hostname`.
    if (this.#url?.hostname) {
      return this.#url.hostname;
    }
    if (host) {
      return hostnameOf(host);
    }
    host = this.getHost();
    // Même chaîne que celle découpée au ctor → même résultat, déjà calculé
    // (comparé à la SOURCE privée, pas à `this.host`, que du code tiers peut
    // réassigner).
    return host === this.#rawHostSource ? this.#rawHostname : hostnameOf(host);
  }

  /**
   * L'autorité de la requête : celle de la cible en forme absolue, sinon
   * l'en-tête `Host` (RFC 9112 §3.2.2 — le serveur DOIT alors ignorer `Host`).
   * HTTP/2 lit `:authority` (override).
   */
  getHost(): string | undefined {
    const absolute = splitAbsoluteForm(this.request.url);
    return absolute === null ? this.request.headers.host : absolute.authority;
  }

  getRemoteAddress(): string | null {
    // IP cliente réelle résolue une seule fois au ctor (cf this.forwarded /
    // resolveForwarded) : derrière un proxy de confiance, la chaîne forwarded est
    // dépouillée DE DROITE À GAUCHE. Lire la valeur la plus à gauche serait
    // FORGEABLE — le client l'injecte, le proxy ne fait qu'append l'IP réelle.
    if (this.forwarded) {
      return this.forwarded.clientIp;
    }
    return this.request.socket.remoteAddress ?? null;
  }

  /**
   * Request-target brut (origin-form) tel que reçu du transport — SOURCE
   * UNIQUE partagée par la concaténation de {@link getFullUrl} et la découpe
   * fast-path du ctor. Une cible en forme absolue est ramenée à sa forme
   * origine, son autorité passant par {@link getHost}. HTTP/2 lit le
   * pseudo-header `:path` (override).
   */
  getRawTarget(): string | undefined {
    const target = this.request.url;
    return splitAbsoluteForm(target)?.target ?? target;
  }

  /**
   * Scheme effectif côté client : `Forwarded`/`X-Forwarded-*` résolu de façon
   * canonique (this.forwarded, gated proxy de confiance) ; sinon le transport
   * réel. Vaut pour HTTP/2 aussi : le pseudo-en-tête `:scheme` vient du client
   * (RFC 9113 §8.3.1) et n'est jamais cru — sur h2c, `:scheme: https` ferait
   * passer une connexion claire pour chiffrée.
   */
  protected resolveScheme(
    request: http.IncomingMessage | http2.Http2ServerRequest,
  ): string {
    if (this.forwarded?.proto) {
      return this.forwarded.proto;
    }
    // Lire la VALEUR : un socket qui porte `encrypted: false` (proxy de
    // socket, double de test) n'est pas chiffré — la présence ne suffit pas.
    const encrypted = (request.socket as { encrypted?: boolean }).encrypted;
    if (encrypted) {
      return "https";
    }
    return "http";
  }

  getFullUrl(
    request: http.IncomingMessage | http2.Http2ServerRequest = this.request,
  ) {
    this.scheme = this.resolveScheme(request);
    return `${this.scheme}://${this.host}${this.getRawTarget()}`;
  }

  getHeader(name: string) {
    if (name in this.headers) {
      return this.headers[name];
    }
    return null;
  }

  setUrl(Url: string): URL {
    // Resynchronise TOUTES les vues dérivées (sUrl/pathname/search/scheme) :
    // le routing et le firewall lisent `pathname` sans repasser par l'URL —
    // une réécriture qui ne les alignerait pas ferait matcher l'ancien chemin.
    const u = this.getUrl(Url);
    this.#url = u;
    this.sUrl = u.href;
    this.pathname = u.pathname;
    this.search = u.search;
    this.scheme = u.protocol.replace(":", "");
    return u;
  }

  getUrl(sUrl: string, baseUrl?: string): URL {
    return new URL(sUrl, baseUrl);
  }

  log(pci: Pci, severity?: Severity, msgid?: Msgid, msg?: Message): Pdu {
    if (!msgid) {
      msgid = `${this.context.serverType} REQUEST `;
    }
    return this.context.log(pci, severity, msgid, msg);
  }
}

export default HttpRequest;

import {
  Service,
  Module,
  Container,
  RequestContext,
  type Pci,
  type Severity,
  type Msgid,
  type Message,
  //typeOf,
  //EnvironmentType,
  //DebugType,
  //Inject,
  FileClass,
} from "nodefony";
import type {
  DefaultEventsMap,
  EventsMap,
  IRequestUser,
  MaybePromise,
} from "nodefony";
import type {
  IController,
  IControllerNotifications,
} from "../interfaces/index.js";
import Route from "./Route";
import Router from "../service/router";
import {
  contextRequest,
  //contextResponse,
  //Context,
  HTTPMethod,
  HttpRequest,
  Http2Request,
  HttpResponse,
  Session,
  ContextType,
  WebsocketContext,
  Http2Response,
  WebsocketResponse,
  //HttpKernel,
  HttpContext,
  HttpError,
  acceptsEventStream,
} from "@nodefony/http";
import type {
  ByteStreamSource,
  IByteStreamOptions,
  IByteStreamResult,
  ISseStreamOptions,
  IUploadedFile,
  SseStream,
} from "@nodefony/http";

//import { runInThisContext } from "node:vm";
import {
  //IncomingMessage,
  //ServerResponse,
  OutgoingHttpHeaders,
} from "node:http";
//import { ServerHttp2Stream } from "node:http2";
import fs, { createReadStream, ReadStream } from "node:fs";
import { Readable } from "node:stream";
import Eta from "../service/Eta";
import { isDevelopment, singletonWriteMessage } from "./singletonGuard";
import { fileServingSchema } from "../config/config";
import type { IFileServingConfig } from "../config/config";
import {
  evaluatePreconditions,
  fileValidators,
  ifRangeHolds,
  parseHttpDate,
} from "./conditionalRequest";
import type {
  IConditionalHeaders,
  IValidators,
  PreconditionOutcome,
} from "./conditionalRequest";
import { signTemplateTags, VIEW_NONCE_LOCAL } from "./viewNonce";

// Définir les options pour le flux de lecture

type ReadStreamOptions = {
  flags?: string;
  encoding?: BufferEncoding;
  fd?: number;
  mode?: number;
  autoClose?: boolean;
  emitClose?: boolean;
  start?: number;
  end?: number;
  highWaterMark?: number;
  /**
   * `false` coupe les requêtes conditionnelles : ni `ETag`, ni
   * `Last-Modified`, ni 304/412, ni `Cache-Control` par défaut, et
   * `If-Range` n'autorise aucune reprise. Pour des fichiers dont la date
   * n'est pas fiable (archive décompressée, build reproductible : même taille
   * et même date pour deux contenus) — passer plutôt sa propre `ETag`
   * (hachage du contenu) garde le 304. Défaut : `fileServing.validators` de
   * la config du module (`true` d'usine) ; `true` ici le rétablit pour un
   * appel quand la config l'a coupé.
   */
  validators?: boolean;
};

/**
 * Un `<script>` ou un `<style>` qui ne porte pas d'attribut `nonce`.
 *
 * Sous `'strict-dynamic'` (ADR-0024 §C1), un script SERVI depuis un fichier
 * de même origine est refusé lui aussi sans nonce : `'self'` n'y compte plus.
 * Un `<style>` sans nonce l'est sous la politique de styles (§C2).
 */
const UNSIGNED_SCRIPT_OR_STYLE = /<(?:script|style)\b(?![^>]*\bnonce\s*=)/iu;

/**
 * Le CSP posé sur cette réponse exige-t-il un nonce sur les scripts ?
 *
 * Lu sur l'en-tête RÉELLEMENT posé, jamais recopié d'une configuration : le
 * firewall a pu le composer (directives `@Csp` d'une route, fragments de
 * modules), et une seconde idée de « la politique en vigueur » divergerait au
 * premier de ces cas.
 *
 * ⚠️ Le test est volontairement GROSSIER — la présence d'un `'nonce-` où que ce
 * soit dans la politique. Découper les directives pour ne regarder que
 * `script-src` reviendrait à réimplémenter une grammaire CSP dans un chemin
 * d'avertissement, pour un gain nul : le framework ne pose de nonce que sur les
 * scripts, et le seul faux positif imaginable — une politique qui en poserait
 * un ailleurs et pas sur les scripts — produirait un conseil inutile en
 * développement, jamais un refus.
 *
 * @param csp - valeur de l'en-tête `Content-Security-Policy`, si posée.
 * @returns `true` quand un script en ligne devra porter un nonce.
 */
function cspRequiresNonce(
  csp: string | number | string[] | undefined,
): boolean {
  return typeof csp === "string" && csp.includes("'nonce-");
}

/**
 * Parse un header `Range` mono-plage en octets (RFC 9110 §14.1.2).
 *
 * @param range - valeur brute du header `Range` (ex. `bytes=0-499`, `bytes=-500`).
 * @param length - taille de la représentation sélectionnée (octets).
 * @returns bornes `{ start, end }` clampées à la représentation,
 *   `"unsatisfiable"` si la plage est valide mais hors représentation (→ 416,
 *   RFC 9110 §15.5.17), ou `null` si le header doit être ignoré — unité ≠
 *   `bytes`, multi-range non supporté ou syntaxe invalide (RFC 9110 §14.2 :
 *   un serveur PEUT ignorer un Range ; on répond alors 200 complet, jamais 500).
 */
export function parseByteRange(
  range: string,
  length: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const unit = /^\s*bytes\s*=\s*(.+)$/i.exec(range);
  if (!unit) return null;
  const [, rawSpec = ""] = unit;
  const spec = rawSpec.trim();
  if (spec.includes(",")) return null;
  const parts = /^(\d*)-(\d*)$/.exec(spec);
  if (!parts) return null;
  // Groupes `(\d*)` : toujours présents, vides au pire.
  const [, first = "", last = ""] = parts;
  if (first === "" && last === "") return null;
  if (first === "") {
    // Suffixe `bytes=-N` : les N derniers octets (§14.1.2 suffix-range).
    const suffix = parseInt(last, 10);
    if (suffix === 0 || length === 0) return "unsatisfiable";
    return { start: Math.max(0, length - suffix), end: length - 1 };
  }
  const start = parseInt(first, 10);
  if (last !== "" && start > parseInt(last, 10)) return null;
  if (start >= length) return "unsatisfiable";
  const end =
    last === "" ? length - 1 : Math.min(parseInt(last, 10), length - 1);
  return { start, end };
}

/**
 * Portée d'instanciation d'un contrôleur.
 *
 * - `"singleton"` (le défaut) : UNE instance par classe, construite à la
 *   première requête et partagée par toutes les suivantes, concurrentes
 *   comprises. Le contrôleur ne porte que du CODE : l'état de la requête
 *   arrive par les arguments décorés (`@Param`, `@Query`, `@Body`…) et par les
 *   helpers, qui retrouvent la requête courante dans l'ALS. Écrire un état de
 *   requête sur `this` le ferait fuir vers la requête suivante — les
 *   accesseurs d'état le refusent, et le développement refuse toute écriture
 *   sur un champ (cf `singletonGuard.ts`).
 * - `"request"` (option explicite, `@Scope("request")`) : une instance par
 *   requête — par CONNEXION en WebSocket. Pour un contrôleur qui injecte un
 *   service de portée `request` à son constructeur, prépare chaque requête
 *   dans `initialize()`, ou garde un état sur `this`.
 */
export type ControllerScope = "request" | "singleton";

/** Une HTTP-date déjà passée (RFC 9110 §5.6.7) : le début de l'ère Unix. */
const EXPIRED_HTTP_DATE = "Thu, 01 Jan 1970 00:00:00 GMT";

/**
 * Défaut des fichiers servis par une action, pour TOUTE l'application — la
 * section `fileServing` de la config du module, posée au boot par
 * {@link configureFileServing}. Initialisé depuis le schéma (seule source des
 * défauts) : un contrôleur testé sans noyau reçoit les mêmes valeurs.
 */
let fileServing: IFileServingConfig = fileServingSchema.parse({});

/**
 * Fixe le défaut des fichiers servis (validateurs, `Cache-Control`) pour
 * toute l'application. Appelé par le module au boot avec sa config validée.
 *
 * @param config - section `fileServing` validée
 */
export function configureFileServing(config: IFileServingConfig): void {
  fileServing = config;
}

/** Aucun validateur : `If-Range` ne tient jamais, aucune précondition n'est évaluée. */
const NO_VALIDATORS: IValidators = Object.freeze({
  etag: null,
  lastModified: null,
  lastModifiedStrong: false,
});

/**
 * En-têtes qu'un 304 doit porter, ceux qu'aurait portés le 200 (RFC 9110
 * §15.4.5) — en minuscules.
 */
const NOT_MODIFIED_FIELDS: ReadonlySet<string> = new Set([
  "cache-control",
  "content-location",
  "etag",
  "expires",
  "last-modified",
  "vary",
]);

/** Valeur d'un en-tête d'un objet d'en-têtes, quelle que soit la casse de sa clé. */
function headerIn(
  headers: OutgoingHttpHeaders | undefined,
  name: string,
): OutgoingHttpHeaders[string] {
  if (headers === undefined) return undefined;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) return headers[key];
  }
  return undefined;
}

/** Résultat des préconditions d'un fichier servi. */
interface IFileCondition {
  /** En-têtes de la réponse : ceux de l'action, plus validateurs et `Cache-Control` s'ils manquent. */
  readonly head: OutgoingHttpHeaders;
  /** Validateurs retenus — ceux de l'action s'il en a fixé, sinon ceux du fichier. */
  readonly validators: IValidators;
  /** 200 pour servir, 304 ou 412 sinon. */
  readonly outcome: PreconditionOutcome;
  /** En-têtes de la requête, lus une fois. */
  readonly request: IConditionalHeaders & {
    readonly range?: string | undefined;
  };
}

/**
 * Encode une valeur en `ext-value` UTF-8 (RFC 8187 §3.2) : tout ce qui n'est
 * pas un `attr-char` part en pourcentage — `encodeURIComponent` laisse passer
 * `'`, `(`, `)` et `*`, qui n'en sont pas.
 */
function encodeExtValue(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Valeur d'un en-tête `Content-Disposition` (RFC 6266) pour un nom de fichier
 * QUELCONQUE. `filename` seul quand le nom s'y écrit fidèlement ; sinon un
 * repli ASCII, suivi de `filename*` en UTF-8 (RFC 6266 §4.3 : le destinataire
 * prend `filename*`). Le repli remplace par `_` ce que l'annexe D écarte :
 * hors ASCII imprimable, `"`, `\` et `%` — un nom accentué ne lève donc
 * jamais `ERR_INVALID_CHAR`, et un guillemet ne casse pas la valeur.
 *
 * Exportée pour servir un fichier sous un AUTRE nom que celui du disque —
 * un fichier reçu, rangé sous un identifiant tiré par le serveur, se rend
 * sous le nom que le client lui a donné, passé en en-tête de
 * `renderFileDownload()` ou de `streamFile()`.
 *
 * @param type - `attachment` (téléchargement) ou `inline` (affiché).
 * @param name - le nom du fichier, tel quel.
 * @returns la valeur de l'en-tête.
 */
/** Aucun fichier reçu : une requête sans corps multipart, ou une socket. */
const NO_FILES: readonly IUploadedFile[] = Object.freeze([]);

export function contentDisposition(
  type: "attachment" | "inline",
  name: string,
): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  if (fallback === name) return `${type}; filename="${name}"`;
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeExtValue(name)}`;
}

/**
 * Ce qu'un contrôleur singleton lit du résolveur d'un appel du pont
 * `api.request` — clé `resolver` de `RequestContext` : la route et la query du
 * chemin INVOQUÉ.
 */
interface IInvocationResolver {
  readonly route?: unknown;
  readonly queryOverride?: Record<string, unknown> | null;
}

class Controller extends Service implements IController {
  static prefix: string = "/";
  /**
   * Portée d'instanciation de la classe — `"singleton"` par défaut,
   * `"request"` posé par le décorateur `@Scope` (statique hérité, lu via
   * `new.target` au constructeur et par le Resolver : 0 Reflect).
   * Cf {@link ControllerScope}.
   */
  static scope: ControllerScope = "singleton";

  /**
   * Vérifie que la portée de la classe est admise par sa lignée. Appelée à
   * l'enregistrement du contrôleur (`Router.setController`), donc au
   * démarrage.
   *
   * N'impose rien par défaut. Une classe de base qui n'admet qu'une portée la
   * fait respecter ici — `RealtimeController`, lié à SA connexion par
   * construction, refuse le singleton.
   *
   * @throws BootConfigurationError quand la portée déclarée est refusée.
   */
  static assertScope(): void {
    // Toute portée est admise par défaut.
  }
  // État de requête en champs SHADOW privés (null par défaut, 0 alloc). Les
  // accesseurs publics dérivent du `context` LIVE (`shadow ?? dérivation`) :
  // la valeur est toujours fraîche. Les setters n'existent que pour un
  // contrôleur PAR REQUÊTE — sur un singleton, l'écriture est refusée
  // (`#assertPerRequest`) : elle fuirait vers la requête suivante.
  #context: ContextType | null = null;
  #route: Route | null = null;
  #request: contextRequest = null;
  #response: HttpResponse | Http2Response | WebsocketResponse | null = null;
  #method: HTTPMethod | null = null;
  #query: Record<string, unknown> | null = null;
  #files: readonly IUploadedFile[] | null = null;
  #body: Record<string, unknown> | null = null;
  //metaData: Data;
  module?: Module | undefined;
  template?: Eta | null | undefined;

  /**
   * Refuse d'écrire un état de requête sur un contrôleur singleton : la valeur
   * serait lue par la requête suivante. Coût nul sur le chemin chaud — ces
   * accesseurs n'y sont jamais écrits.
   *
   * @param member - le membre écrit, pour le message.
   * @throws TypeError qui nomme le contrôleur, le membre et le remède.
   */
  #assertPerRequest(member: string): void {
    const ctor = this.constructor as typeof Controller;
    if (ctor.scope === "singleton") {
      throw new TypeError(singletonWriteMessage(ctor.name, member));
    }
  }

  /**
   * Contexte transport courant. Par requête : champ posé par `setContext`
   * (constructeur). Singleton : champ jamais posé → lecture de l'ALS
   * `RequestContext`, où le `HttpKernel` place le contexte à l'entrée de la
   * requête — chaque helper retrouve LA requête en cours, jamais une requête
   * concurrente.
   */
  get context(): ContextType | undefined {
    return this.#context ?? RequestContext.getContext<ContextType>();
  }
  set context(context: ContextType | undefined) {
    this.#assertPerRequest("context");
    this.#context = context ?? null;
  }

  /**
   * Journalise au nom du module du contrôleur, pas du noyau : `moduleName`
   * explicite, sinon le module posé sur la requête (`context.logModule`),
   * sinon le module propriétaire du contrôleur.
   *
   * @param moduleName - module qui signe CETTE ligne
   */
  override log(
    pci: Pci,
    severity?: Severity,
    msgid?: Msgid,
    msg?: Message,
    moduleName?: string,
  ) {
    return super.log(
      pci,
      severity,
      msgid,
      msg,
      moduleName ?? this.context?.logModule ?? this.module?.name,
    );
  }

  /**
   * Route de l'appel en cours. Par requête : posée par le Resolver
   * (`setRoute`). Singleton : celle du résolveur de l'APPEL quand le pont
   * `api.request` en a posé un dans l'ALS (clé `resolver` — un résolveur par
   * appel, jamais rangé sur le contexte de la connexion), sinon celle du
   * contexte.
   */
  get route(): Route | null {
    // Les résolveurs sont typés par le contrat de `@nodefony/http`, qui ne
    // connaît pas `Route` ; seul le Router de ce paquet les produit, donc la
    // route est bien une `Route`.
    if (this.#route !== null) return this.#route;
    if (this.#context !== null) {
      return (this.#context.resolver?.route as Route | undefined) ?? null;
    }
    const store = RequestContext.get();
    return (
      (((store?.resolver as IInvocationResolver | undefined)?.route ??
        (store?.context as ContextType | undefined)?.resolver?.route) as
        Route | undefined) ?? null
    );
  }

  get request(): contextRequest {
    return this.#request ?? this.context?.request ?? null;
  }
  set request(request: contextRequest) {
    this.#assertPerRequest("request");
    this.#request = request;
  }

  get response(): HttpResponse | Http2Response | WebsocketResponse | null {
    return this.#response ?? this.context?.response ?? null;
  }
  set response(
    response: HttpResponse | Http2Response | WebsocketResponse | null,
  ) {
    this.#assertPerRequest("response");
    this.#response = response;
  }

  /**
   * L'utilisateur CONNECTÉ, ou `null` — anonyme, ou route hors de toute zone
   * du pare-feu. C'est l'identité que le pare-feu a établie pour cette
   * requête : aucun appel de plus. Une page publique qui veut savoir qui la
   * visite se place sous une zone `authenticators: ["session", "anonymous"]`.
   */
  get user(): IRequestUser | null {
    return RequestContext.getAuthenticatedUser();
  }

  /**
   * Le service de notification de l'application (`@nodefony/notification`) :
   * envoyer, composer depuis un gabarit traduit, ou les deux en une ligne.
   * Résolu à la lecture, aucun coût tant qu'on ne s'en sert pas.
   *
   * @example
   * ```ts
   * await this.notifications.sendTemplate("mail", "welcome", { to: email }, {
   *   locale: profile.locale,
   *   data: { name },
   * });
   * ```
   * @throws Error si le module `@nodefony/notification` n'est pas chargé.
   */
  get notifications(): IControllerNotifications {
    const service = this.get<IControllerNotifications>("notification");
    if (service === null) {
      throw new Error(
        "this.notifications : le module @nodefony/notification n'est pas chargé — l'ajouter par use(\"@nodefony/notification\") dans nodefony.config.ts",
      );
    }
    return service;
  }

  get method(): HTTPMethod | undefined {
    return (
      this.#method ?? (this.context?.method as HTTPMethod | null) ?? undefined
    );
  }
  set method(method: HTTPMethod | undefined) {
    this.#assertPerRequest("method");
    this.#method = method ?? null;
  }

  /**
   * Paramètres d'URL de l'appel en cours — jamais le corps, qui reste dans
   * {@link body}. Pour un singleton invoqué par le pont `api.request`,
   * ceux du chemin INVOQUÉ (résolveur d'appel dans l'ALS), pas ceux du
   * handshake de la connexion. Une seule lecture de l'ALS.
   */
  get query(): Record<string, unknown> {
    if (this.#query !== null) return this.#query;
    if (this.#context !== null) {
      return (this.#context.request as HttpRequest | Http2Request | null)
        ?.query as Record<string, unknown>;
    }
    const store = RequestContext.get();
    return ((store?.resolver as IInvocationResolver | undefined)
      ?.queryOverride ??
      (
        (store?.context as ContextType | undefined)?.request as
          HttpRequest | Http2Request | null | undefined
      )?.query) as Record<string, unknown>;
  }
  set query(value: Record<string, unknown>) {
    this.#assertPerRequest("query");
    this.#query = value;
  }

  /**
   * Les fichiers reçus dans un corps multipart (`UploadedFile`) ; les champs
   * texte du même corps sont dans {@link body}. Pour une action typée,
   * préférer `@UploadedFiles()`.
   */
  get files(): readonly IUploadedFile[] {
    return (
      this.#files ??
      (this.context?.request as HttpRequest | Http2Request | null)?.files ??
      NO_FILES
    );
  }
  set files(value: readonly IUploadedFile[]) {
    this.#assertPerRequest("files");
    this.#files = value;
  }

  /**
   * Le CORPS de la requête, parsé — nom universel de l'écosystème (Express,
   * Fastify, NestJS). Jamais un paramètre d'URL : ceux-là sont dans
   * {@link query}, et les deux ne fusionnent pas. Pour une action typée,
   * préférer le décorateur `@Body()`.
   */
  get body(): Record<string, unknown> {
    return (this.#body ??
      (this.context?.request as HttpRequest | Http2Request | null)
        ?.body) as Record<string, unknown>;
  }
  set body(value: Record<string, unknown>) {
    this.#assertPerRequest("body");
    this.#body = value;
  }

  /**
   * Session courante, ou `null`. Getter direct sur `context.session` (peuplé au
   * point d'activation unique du pipeline si la route déclare `@UseSession` /
   * `@Session`, ou si un cookie de session est repris — L1). Remplace l'ancien
   * pont via l'event `onSessionStart` : toujours à jour, zéro allocation.
   */
  get session(): Session | null {
    return this.context?.session ?? null;
  }

  constructor(
    name: string,
    context: ContextType,
    //@Inject("HttpKernel") private httpKernel?: HttpKernel
  ) {
    // `new.target` lit le statique `scope` de la classe la plus dérivée (posé
    // par `@Scope`, hérité sinon — singleton par défaut). Singleton : lié au
    // conteneur du KERNEL — celui de la requête est `clean()`é à la fin de la
    // requête, le capturer = `this.get()` sur un conteneur mort dès la
    // suivante. Et AUCUNE capture de la requête (pas de `setContext`) : son
    // état arrive par l'ALS, jamais par `this`.
    const singleton = new.target.scope === "singleton";
    const kernel = singleton ? context.kernel : null;
    super(
      name,
      ((singleton ? kernel?.container : null) ??
        context.container) as Container,
      (singleton ? kernel?.notificationsCenter : null) ??
        context.notificationsCenter,
    );
    this.template = this.get<Eta>("template");
    if (!singleton) {
      this.setContext(context);
    }
  }

  /**
   * Lie l'instance au contexte de SA requête — contrôleur par requête
   * seulement : tout l'état de la requête (`request`, `response`, `method`,
   * `query*`) en dérive ensuite, toujours frais.
   *
   * @param context - le contexte de la requête servie par cette instance.
   * @throws TypeError sur un singleton, qui sert toutes les requêtes.
   */
  setContext(context: ContextType) {
    this.#assertPerRequest("context");
    this.#context = context;
  }

  setContextJson(encoding: BufferEncoding = "utf-8") {
    return this.context?.setContextJson(encoding);
  }
  setContextHtml(encoding: BufferEncoding = "utf-8") {
    return this.context?.setContextHtml(encoding);
  }

  /**
   * Dit, EN DÉVELOPPEMENT SEULEMENT, qu'un script ou un style ne s'appliquera pas.
   *
   * Une vue rendue par {@link Controller.renderView} est signée par le
   * framework (`viewNonce.ts#signTemplateTags`) : ce qui reste ici, c'est du
   * HTML produit autrement — une chaîne bâtie dans l'action, une valeur insérée
   * brute. Le navigateur refuse alors la balise, et il le dit dans SA console — que personne ne lit quand la page est
   * produite par un test, un `curl` ou un agent. Le serveur, lui, a les deux
   * moitiés sous la main : l'en-tête qu'il vient d'émettre et le corps qu'il
   * vient d'écrire — lus APRÈS l'envoi, la politique n'étant posée qu'au
   * `writeHead`. Il le dit donc à la requête même où le geste manque, avec le
   * geste — c'est ce qui distingue un refus utilisable d'un refus juste.
   *
   * ⚠️ Coût nul hors développement : la garde d'environnement est le PREMIER
   * test, avant toute lecture d'en-tête et toute expression régulière. Une page
   * de production ne paie donc rien, pas même la lecture du CSP.
   *
   * @param data - le corps HTML sur le point d'être envoyé.
   * @returns rien — cette sonde n'échoue jamais et ne change aucune réponse.
   */
  #warnUnsignedTags(data: unknown): void {
    if (!isDevelopment(this.context?.kernel?.environment)) {
      return;
    }
    if (typeof data !== "string" || data.length === 0) {
      return;
    }
    const response = this.response as
      { getHeader?: (n: string) => unknown } | null | undefined;
    if (typeof response?.getHeader !== "function") {
      return;
    }
    const csp = response.getHeader("Content-Security-Policy") as
      string | number | string[] | undefined;
    if (!cspRequiresNonce(csp) || !UNSIGNED_SCRIPT_OR_STYLE.test(data)) {
      return;
    }
    this.log(
      "Cette réponse porte un <script> ou un <style> sans attribut `nonce`, et " +
        "la politique de contenu de cette application exige un nonce : le " +
        "navigateur REFUSERA la balise (« violates the following Content " +
        "Security Policy directive »). Deux gestes, au choix :\n" +
        "  • rendre la page par une VUE (`this.renderView(…)`) : le framework " +
        "signe chaque <script> et <style> écrit dans le gabarit ;\n" +
        '  • signer la balise à la main — `<script nonce="${this.context?.cspNonce}">`.\n' +
        "  Ne desserre PAS la politique (`'unsafe-inline'`) : le détail vit dans " +
        "`@nodefony/security/docs/headers.md`.",
      "WARNING",
      "CSP",
    );
  }

  /**
   * Rend une donnée sur la réponse de la requête courante (JSON, HTML ou
   * texte selon son type).
   *
   * Synchrone quand l'envoi l'est — réponse unique, sans session à sauver ni
   * hook d'envoi (#505). Un `await` reste valable dans tous les cas ; un
   * `.then` chaîné ne l'est plus : la valeur n'est une promesse que quand
   * l'envoi attend.
   *
   * @returns la réponse, ou sa promesse.
   */
  render(
    data: unknown,
    encoding?: BufferEncoding,
    status?: string | number,
    headers?: Record<string, string | number>,
  ): MaybePromise<Http2Response | HttpResponse> {
    // Garde conservée : hors requête le contexte est absent ; élargir le cast
    // changerait le type de RETOUR publié (compat).
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- hors requête le contexte est absent ; élargir le cast changerait le type publié
    const sent = (this.context as HttpContext)?.render(
      data,
      encoding,
      status,
      headers,
    );
    // La politique de contenu n'est posée qu'au `writeHead` (elle suit le type
    // de la réponse) : l'avertissement la lit APRÈS l'envoi. Hors
    // développement, aucune promesse de plus.
    if (
      sent instanceof Promise &&
      isDevelopment(this.context?.kernel?.environment)
    ) {
      return sent.then((response) => {
        this.#warnUnsignedTags(data);
        return response;
      });
    }
    this.#warnUnsignedTags(data);
    return sent;
  }

  /**
   * Envoie une donnée déjà sérialisée sur le transport de la requête (HTTP ou
   * WebSocket), après statut et en-têtes éventuels.
   *
   * Synchrone quand l'envoi l'est (#505) — cf {@link render}.
   *
   * @returns la réponse, ou sa promesse.
   */
  renderResponse(
    data: unknown,
    encoding?: BufferEncoding,
    status?: string | number,
    headers?: OutgoingHttpHeaders,
  ): MaybePromise<Http2Response | HttpResponse | WebsocketResponse> {
    if (headers) {
      this.response?.setHeaders(headers);
    }
    if (status) {
      this.response?.setStatusCode(status);
    }
    // Garde conservée : hors requête le contexte est absent ; élargir le cast
    // changerait le type de RETOUR publié (compat).
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- hors requête le contexte est absent ; élargir le cast changerait le type publié
    return (<HttpContext | WebsocketContext>this.context)?.send(
      data as Buffer | string | null,
      encoding,
    );
  }

  async renderView(
    path: string | FileClass,
    param: Record<string, unknown> = {},
    status?: string | number,
    headers?: Record<string, string | number>,
  ): Promise<Http2Response | HttpResponse | WebsocketResponse> {
    let data: string | undefined;
    try {
      const file = typeof path === "string" ? await FileClass.from(path) : path;
      // Phase `render` — la PRODUCTION du corps par le moteur de vue (lecture du
      // template + Eta). C'est le seul « rendu » qui coûte vraiment ; un
      // `JSON.stringify` de réponse API est du bruit à côté (il reste compté dans
      // `action`). L'ENVOI, lui, a sa propre phase (`send`) : rendre et écrire sur
      // le fil sont deux temps distincts, et les confondre masquerait lequel traîne.
      this.context?.phaseStart("render");
      try {
        data = await this.template?.render(
          signTemplateTags((await file.readAsync()).toString()),
          this.withNonceLocal(this.withFrontendLocals(param)),
        );
      } finally {
        this.context?.phaseEnd("render");
      }
      this.setContextHtml();
      const response = await this.renderResponse(data, "utf8", status, headers);
      // Après l'envoi : la politique de contenu n'est posée qu'au `writeHead`.
      this.#warnUnsignedTags(data);
      return response;
    } catch (e) {
      this.log(e, "ERROR");
      throw e;
    }
  }

  /**
   * Expose le nonce CSP de la requête à la vue (`cspNonce`), lu seulement si
   * le gabarit s'en sert : un accesseur, pas une valeur — une vue sans
   * `<script>` ni `<style>` ne tire aucun nonce. Une valeur `cspNonce`
   * fournie par l'action est gardée.
   */
  private withNonceLocal(
    param: Record<string, unknown>,
  ): Record<string, unknown> {
    if (VIEW_NONCE_LOCAL in param) return param;
    const context = this.context;
    return Object.defineProperty({ ...param }, VIEW_NONCE_LOCAL, {
      get: (): string => context?.cspNonce ?? "",
      enumerable: false,
    });
  }

  /**
   * Injecte les helpers frontend (`frontendTags`/`frontendDocument`) dans les
   * locals du template (passés en data, pas de registre global de fonctions).
   * Service `frontend` résolu par nom (pas d'import `@nodefony/frontend`). Les
   * valeurs fournies par l'action priment (spread `param` en dernier).
   */
  private withFrontendLocals(
    param: Record<string, unknown>,
  ): Record<string, unknown> {
    const fe = this.get<{
      renderTags?: (entry: string, nonce?: string) => string;
      renderDocument?: (entry: string, nonce?: string) => string;
      assetUrl?: (p: string) => string;
    }>("frontend");
    if (!fe?.renderTags) return param;
    // Nonce CSP de la REQUÊTE : le helper de vue a le contexte sous la main,
    // l'auteur du gabarit n'a donc rien à propager (`<%~ frontendTags("x") %>`) ;
    // le nonce satisfait `script-src 'nonce-…'`.
    const nonce = this.context?.cspNonce;
    const renderTags = fe.renderTags;
    const renderDocument = fe.renderDocument;
    return {
      frontendTags: (entry: string) => renderTags(entry, nonce),
      frontendDocument: (entry: string) => {
        // Seul `renderTags` est garanti par la garde ci-dessus.
        if (!renderDocument) {
          throw new Error("frontend service does not expose renderDocument");
        }
        return renderDocument(entry, nonce);
      },
      // `asset('/x')` → URL CDN (assetBaseUrl) en prod, sinon chemin relatif.
      asset: (p: string) => (fe.assetUrl ? fe.assetUrl(p) : p),
      ...param,
    };
  }

  /**
   * Sérialise en JSON puis envoie ({@link renderResponse}). Synchrone quand
   * l'envoi l'est (#505).
   *
   * @returns la réponse, ou sa promesse.
   * @throws de façon SYNCHRONE ce que lève `JSON.stringify` (cycle, BigInt).
   */
  renderJson(
    obj: unknown,
    status?: string | number,
    headers?: OutgoingHttpHeaders,
  ): MaybePromise<Http2Response | HttpResponse | WebsocketResponse> {
    const data = JSON.stringify(obj);
    this.setContextJson();
    return this.renderResponse(data, "utf8", status, headers);
  }

  /**
   * Le client demande-t-il un flux d'événements (`Accept: text/event-stream`) ?
   *
   * La route ne change pas de méthode pour autant : un même `POST` répond en
   * JSON ou en flux selon cette réponse. Toujours `false` sur WebSocket.
   *
   * @returns `true` quand `text/event-stream` est accepté avec un poids non nul.
   */
  acceptsSse(): boolean {
    if (!(this.context instanceof HttpContext)) return false;
    return acceptsEventStream(this.context.request.headers.accept);
  }

  /**
   * Répond par un flux d'événements serveur, en HTTP/1.1 comme en HTTP/2.
   *
   * L'action garde la main : elle `send()` à son rythme et `close()` quand elle
   * a fini ; le départ du client ferme le flux (`sse.closed`, `sse.onClose`).
   * Rendre le flux depuis l'action est sans effet — la réponse est déjà prise.
   *
   * @example
   * ```ts
   * @Get("/progress")
   * async progress() {
   *   const sse = await this.renderSse();
   *   for (const step of steps) await sse.send(step, { event: "step" });
   *   return sse.close();
   * }
   * ```
   *
   * Typé par le contrat temps réel de l'application, le flux lit la MÊME carte
   * que la socket : `this.renderSse<ContractServerEmit<ChatContract>>()`, puis
   * `sse.send(m, { event: "chat:room" })`. Sans paramètre de type, il reste
   * libre — un flux hors contrat est valide.
   *
   * @typeParam Events - carte des événements du flux (défaut : libre).
   * @param options - battement de cœur, délai `retry:` initial.
   * @returns le flux, ou sa promesse quand une session est à sauver d'abord.
   * @throws HttpError 500 hors HTTP (WebSocket) ou quand la réponse est partie.
   */
  renderSse<Events extends EventsMap = DefaultEventsMap>(
    options?: ISseStreamOptions,
  ): SseStream<Events> | Promise<SseStream<Events>> {
    if (!(this.context instanceof HttpContext)) {
      throw new HttpError(
        "SSE : un flux d'événements exige une requête HTTP",
        500,
        this.context,
      );
    }
    return this.context.openSse<Events>(options);
  }

  /**
   * Répond par un FLUX D'OCTETS : un `<video src>`, un `fetch()`, un
   * téléchargement ou un outil tiers (curl) le consomment comme n'importe quelle
   * réponse HTTP, une réponse par consommateur. Pour des ÉVÉNEMENTS texte lus
   * par `EventSource`, voir {@link Controller.renderSse}. Pour UNE source
   * d'octets diffusée à N lecteurs par la socket, publier un `Uint8Array` sur
   * un canal temps réel (`@nodefony/realtime`), pas une réponse HTTP.
   *
   * La réponse est prise à l'appel ; les en-têtes partent au premier morceau.
   * Une erreur de la source AVANT lui rend la page d'erreur ordinaire (500, ou
   * le code d'une `HttpError`) ; APRÈS, le client voit une coupure. La source
   * appartient au flux dès l'appel : détruite à la fin, quelle qu'en soit la
   * raison, et détruite aussi quand l'appel lève (un flux web est annulé). La
   * promesse ne rejette jamais : elle rend la raison de la fin et les octets
   * envoyés.
   *
   * @example
   * ```ts
   * const ff = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
   * try {
   *   await this.renderStream(ff.stdout, { headers: { "content-type": "video/mp4" } });
   * } finally {
   *   ff.kill("SIGKILL"); // le flux est fini, quelle qu'en soit la raison
   * }
   * ```
   *
   * Relais d'un autre service — le signal coupe l'amont au départ du client ;
   * ne recopier que `content-type` (`fetch` a déjà décompressé le corps) :
   * ```ts
   * const r = await fetch(url, { signal: this.context.signal });
   * if (!r.ok || r.body === null) throw new HttpError(502);
   * return this.renderStream(r.body, {
   *   headers: { "content-type": r.headers.get("content-type") ?? "application/octet-stream" },
   * });
   * ```
   *
   * HEAD sans lancer le producteur — toute route GET sert HEAD, la source n'y
   * est jamais lue. `Readable.from([])` seul est en mode OBJET, donc refusé
   * (500) : le mode octets se demande.
   * ```ts
   * if (this.method === "HEAD") {
   *   return this.renderStream(Readable.from([], { objectMode: false }), {
   *     headers: { "content-type": "video/mp4" },
   *   });
   * }
   * ```
   *
   * @param source - flux Node, ou flux web ; jamais en mode objet.
   * @param options - statut, en-têtes, `idleTimeout`, `stallTimeout`,
   *   `maxDuration`, `onClose(reason)`.
   * @returns la raison de la fin et le nombre d'octets envoyés.
   * @throws HttpError 500 hors HTTP (WebSocket) ou quand la réponse est partie ;
   *   429 au-delà du plafond de connexions par IP. La source est alors détruite.
   */
  renderStream(
    source: ByteStreamSource,
    options?: IByteStreamOptions,
  ): Promise<IByteStreamResult> {
    if (!(this.context instanceof HttpContext)) {
      // La source appartient au flux dès l'appel : refusée, personne d'autre
      // ne l'arrêterait (producteur bloqué en écriture, amont d'un fetch).
      if (source instanceof Readable) source.destroy();
      else source.cancel().catch(() => undefined);
      throw new HttpError(
        "Flux : une réponse en flux exige une requête HTTP",
        500,
        this.context,
      );
    }
    return this.context.openStream(source, options);
  }

  /**
   * Pose la route de la requête courante sur l'instance (per-request).
   *
   * `null` est accepté : un re-routage sans route matchée (forward interne)
   * efface la précédente au lieu de la laisser traîner.
   *
   * @param route - route matchée, ou `null`.
   * @returns la route posée.
   * @throws TypeError sur un singleton : sa route se lit dans l'appel en cours.
   */
  setRoute(route: Route): Route;
  setRoute(route: Route | null): Route | null;
  setRoute(route: Route | null): Route | null {
    this.#assertPerRequest("route");
    this.#route = route;
    return route;
  }

  getSession(): Session | undefined | null {
    const session = this.context?.session;
    if (session) return session;
    return undefined;
  }

  redirect(
    url: string,
    status?: string | number,
    headers?: Record<string, string | number>,
  ) {
    // if (!(this.context as HttpContext).redirect) {
    //   throw new Error("subRequest can't redirect request");
    // }
    if (!url) {
      throw new Error("Redirect error no url !!!");
    }
    (this.context as HttpContext).redirect(url, status, headers);
  }

  getFlashBag(key: string) {
    const session = this.getSession();
    if (session) {
      return session.getFlashBag(key);
    }
    this.log("getFlashBag session not started !", "ERROR");
    return null;
  }
  setFlashBag(key: string, value: unknown) {
    const session = this.getSession();
    if (session) {
      return session.setFlashBag(key, value);
    }
    return null;
  }

  addFlash(key: string, value: unknown) {
    return this.setFlashBag(key, value);
  }

  forward(name: string, param?: unknown[]) {
    const resolver = (this.get("router") as Router).resolveController(
      this.context as ContextType,
      name,
    );
    return resolver.callController(param, true);
  }

  /**
   * @deprecated Bloque l'event-loop (`fs.lstatSync` via `new FileClass`).
   *   Utiliser {@link getFileAsync} dans tout pipeline. Conservé pour compat.
   */
  getFile(file: FileClass | string): FileClass {
    let File: FileClass;
    if (file instanceof FileClass) {
      File = file;
    } else if (typeof file === "string") {
      File = new FileClass(file);
    } else {
      throw new Error(`File argument bad type for getFile :${typeof file}`);
    }
    if (File.type !== "File") {
      throw new Error(`getFile bad type for  :${String(file)}`);
    }
    return File;
  }

  /**
   * Variante **async** de `getFile()` — résout les stats via `FileClass.from`
   * (pas de `lstatSync` bloquant). À préférer dans le pipeline (render/stream).
   *
   * Un chemin qui ne désigne aucun fichier rend **404**, pas 500 : la RFC 9110
   * §15.5.5 définit le 404 comme l'absence de « représentation courante pour la
   * ressource cible », alors que le 500 (§15.6.1) suppose une condition
   * **inattendue**. Or le chemin vient presque toujours d'un paramètre d'URL :
   * un nom qui ne correspond à rien est une entrée client banale, pas une panne.
   * Un dossier reçoit le même traitement — il n'est pas servable comme fichier.
   *
   * Les autres échecs d'accès (permissions, E/S) remontent INCHANGÉS et valent
   * 500 : là, la condition est bien inattendue. Le 403 ne conviendrait pas, la
   * RFC le réservant à un refus « compris et délibéré » (§15.5.4).
   *
   * Le message rendu au client ne cite JAMAIS le chemin — la même section
   * autorise le serveur à ne pas divulguer l'existence d'une ressource, et un
   * chemin serveur dans un corps d'erreur est une fuite d'information. Le chemin
   * va dans le journal, à la disposition de qui exploite l'application.
   *
   * @param file - `FileClass` déjà hydraté OU chemin string.
   * @returns le `FileClass` (type `"File"` validé).
   * @throws {HttpError} 404 si le chemin ne désigne aucun fichier.
   * @throws Si le type de l'argument est invalide (bug d'appel, pas d'entrée client).
   */
  async getFileAsync(file: FileClass | string): Promise<FileClass> {
    let File: FileClass;
    if (file instanceof FileClass) {
      File = file;
    } else if (typeof file === "string") {
      try {
        File = await FileClass.from(file);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "ENOTDIR") {
          throw e;
        }
        this.log(`fichier introuvable : ${file}`, "DEBUG");
        throw new HttpError("Not Found", 404, this.context);
      }
    } else {
      throw new Error(
        `File argument bad type for getFileAsync :${typeof file}`,
      );
    }
    if (File.type !== "File") {
      this.log(`ce chemin n'est pas un fichier : ${String(file)}`, "DEBUG");
      throw new HttpError("Not Found", 404, this.context);
    }
    return File;
  }

  /**
   * Sert un fichier en TÉLÉCHARGEMENT (`Content-Disposition: attachment`).
   *
   * Comme {@link Controller.streamFile} dont il est l'habillage, il envoie le
   * fichier ENTIER et n'honore pas `Range` — c'est le comportement voulu pour un
   * téléchargement. Pour un média seekable, voir {@link Controller.renderMediaStream}.
   *
   * @param file - chemin ou `FileClass` du fichier à servir.
   * @param options - options de `createReadStream`.
   * @param headers - en-têtes ajoutés (écrasent ceux posés par défaut).
   * @returns le flux de lecture, une fois la réponse écoulée — `null` quand
   *   les préconditions ont répondu 304 ou 412 (cf {@link Controller.streamFile}).
   */
  async renderFileDownload(
    file: FileClass | string,
    options?: ReadStreamOptions,
    headers: OutgoingHttpHeaders = {},
  ): Promise<ReadStream | null> {
    const File = await this.getFileAsync(file);
    const length = File.stats.size;
    const head = {
      "Content-Disposition": contentDisposition("attachment", File.name),
      "Content-Length": length,
      // Déjà périmé pour un cache — en HTTP-date valide (RFC 9111 §5.3) : « 0 »
      // n'en est pas une, seul un cache est tenu de la lire comme passée.
      Expires: EXPIRED_HTTP_DATE,
      "Content-Description": "File Transfer",
      "Content-Type": File.mimeType || "application/octet-stream",
      ...headers,
    };
    return this.streamFile(File, head, options);
  }

  /**
   * Envoie un fichier en FLUX, du disque vers la réponse, sans jamais le charger
   * en mémoire.
   *
   * ⚠️ **N'honore PAS l'en-tête `Range`** : le fichier part toujours en entier,
   * avec un statut 200. Pour un média dans lequel un lecteur doit pouvoir sauter
   * (vidéo, audio, gros PDF), utiliser {@link Controller.renderMediaStream} —
   * seul à implémenter les requêtes par plage (RFC 9110 §14 : 206, 416,
   * `Content-Range`). Annoncer `Accept-Ranges: bytes` depuis ici est un piège :
   * le client croit pouvoir se déplacer et reçoit tout le fichier.
   *
   * Le cycle de vie est celui de toute réponse en flux
   * ({@link Controller.renderStream}) : la réponse est prise à l'appel, les
   * en-têtes partent au premier morceau, le flux est DÉTRUIT (descripteur
   * fermé) quand le client raccroche. Un fichier illisible à l'ouverture
   * (`EACCES`) rend la page d'erreur ordinaire, 500 ; une lecture qui échoue
   * en cours de route coupe la connexion. Sans délai d'inactivité (un disque
   * n'est pas une source muette).
   *
   * **Requêtes conditionnelles** (RFC 9110 §13) : le fichier ENTIER porte une
   * `ETag` forte et un `Last-Modified`, tirés de sa taille et de sa date de
   * modification ; `If-Match`, `If-Unmodified-Since`, `If-None-Match` et
   * `If-Modified-Since` y sont évalués dans l'ordre de §13.2.2 → 304 ou 412,
   * sans ouvrir le fichier. Une `ETag` ou un `Last-Modified` passés dans
   * `headers` (ou déjà posés sur la réponse) l'emportent, et servent à la
   * comparaison. `Cache-Control: private, no-cache` est posé si l'action n'en
   * fixe aucun — en passer un dans `headers` le remplace. Un EXTRAIT
   * (`start`/`end`) n'est pas la représentation entière : il ne reçoit ni
   * validateur ni évaluation.
   * `{ validators: false }` dans `options` coupe le tout — validateurs,
   * évaluation et `Cache-Control` par défaut — pour des fichiers dont la date
   * n'est pas fiable ; une `ETag` tirée du contenu garde, elle, le 304.
   *
   * @param file - chemin ou `FileClass` du fichier à servir.
   * @param headers - en-têtes ajoutés à la réponse (le type MIME est déduit si absent).
   * @param options - options de `createReadStream` (`start`/`end` pour un extrait).
   * @returns le flux de lecture, une fois la réponse écoulée — détruit, quelle
   *   que soit la fin ; `null` quand les préconditions ont répondu 304 ou 412 :
   *   aucun fichier n'a alors été ouvert.
   * @throws HttpError 404 si le fichier n'existe pas ; 500 hors HTTP
   *   (WebSocket) ou quand la réponse est déjà partie.
   */
  async streamFile(
    file: FileClass | string,
    headers?: OutgoingHttpHeaders,
    options?: ReadStreamOptions,
  ): Promise<ReadStream | null> {
    const fileDetails = await this.getFileAsync(file);
    if (
      options?.start !== undefined ||
      options?.end !== undefined ||
      !(options?.validators ?? fileServing.validators)
    ) {
      return this.#sendFile(fileDetails, headers, options);
    }
    const condition = this.#fileCondition(fileDetails, headers, true);
    if (condition.outcome !== 200) {
      return this.#answerPrecondition(condition);
    }
    return this.#sendFile(fileDetails, condition.head, options);
  }

  /**
   * Validateurs d'un fichier servi, et verdict des préconditions de la
   * requête (RFC 9110 §13.2.2). Hors HTTP, rien n'est évalué : l'envoi
   * refusera de lui-même.
   *
   * @param file - fichier servi
   * @param headers - en-têtes fixés par l'action
   * @param enabled - `false` (option `validators`) : ni validateur, ni
   *   évaluation, ni `Cache-Control` par défaut — les en-têtes de l'action
   *   seuls
   */
  #fileCondition(
    file: FileClass,
    headers: OutgoingHttpHeaders | undefined,
    enabled: boolean,
  ): IFileCondition {
    const context = this.context;
    if (!(context instanceof HttpContext)) {
      return {
        head: headers ?? {},
        validators: NO_VALIDATORS,
        outcome: 200,
        request: {},
      };
    }
    const request = context.request.headers;
    if (!enabled) {
      return {
        head: headers ?? {},
        validators: NO_VALIDATORS,
        outcome: 200,
        request,
      };
    }
    const computed = fileValidators(file.stats, Date.now());
    const response = context.response;
    const given = (name: string): OutgoingHttpHeaders[string] =>
      headerIn(headers, name) ?? response.getHeader(name);
    const head: OutgoingHttpHeaders = {};
    const etag = given("etag");
    const lastModified = given("last-modified");
    if (etag === undefined && computed.etag !== null) head.ETag = computed.etag;
    if (lastModified === undefined && computed.lastModified !== null) {
      head["Last-Modified"] = new Date(computed.lastModified).toUTCString();
    }
    const cacheControl = fileServing.cacheControl;
    if (cacheControl !== null && given("cache-control") === undefined) {
      head["Cache-Control"] = cacheControl;
    }
    // Des validateurs fixés par l'action servent AUSSI à comparer : sinon le
    // client recevrait une étiquette que le serveur ne reconnaîtrait jamais.
    const validators: IValidators =
      etag === undefined && lastModified === undefined
        ? computed
        : {
            etag: etag === undefined ? computed.etag : String(etag),
            lastModified:
              lastModified === undefined
                ? computed.lastModified
                : parseHttpDate(String(lastModified)),
            lastModifiedStrong:
              lastModified === undefined ? computed.lastModifiedStrong : false,
          };
    Object.assign(head, headers);
    return {
      head,
      validators,
      outcome: evaluatePreconditions(this.method ?? "GET", request, validators),
      request,
    };
  }

  /**
   * Répond 304 (rien n'a changé) ou 412 (une condition est fausse) sans
   * ouvrir le fichier. Le 304 porte les en-têtes qu'aurait portés le 200 :
   * validateurs, `Cache-Control`, `Expires`, `Vary` (RFC 9110 §15.4.5).
   */
  async #answerPrecondition(condition: IFileCondition): Promise<null> {
    if (condition.outcome === 304) {
      const kept: OutgoingHttpHeaders = {};
      for (const key of Object.keys(condition.head)) {
        if (NOT_MODIFIED_FIELDS.has(key.toLowerCase())) {
          kept[key] = condition.head[key];
        }
      }
      await this.renderResponse("", "utf8", 304, kept);
      return null;
    }
    await this.renderResponse("Precondition Failed", "utf8", 412, {
      "Content-Type": "text/plain; charset=utf-8",
    });
    return null;
  }

  /**
   * Envoie le fichier déjà résolu sur la brique de flux — le cœur de
   * {@link Controller.streamFile}, sans préconditions.
   */
  async #sendFile(
    fileDetails: FileClass,
    headers: OutgoingHttpHeaders | undefined,
    options: ReadStreamOptions | undefined,
  ): Promise<ReadStream> {
    // Le contexte est lu UNE fois, ici, dans la bulle de la requête : la fin
    // du flux peut tomber hors d'elle (un client qui raccroche émet `close`
    // depuis le contexte de la SOCKET), et c'est ce contexte-là qu'elle termine.
    const context = this.context;
    if (!(context instanceof HttpContext)) {
      throw new HttpError(
        "Flux : un fichier en flux exige une requête HTTP",
        500,
        context,
      );
    }
    const response = context.response;
    response.removeHeader("content-type");
    let head = headers;
    if (!(head && (head["Content-Type"] || head["content-type"]))) {
      response.setFileMimeType(fileDetails.name);
    }
    // La lecture est BORNÉE à la taille relevée : un fichier qui grossit
    // pendant l'envoi (un journal) enverrait sinon plus que `Content-Length`.
    // Et la longueur annoncée est celle de l'EXTRAIT lu (`start`/`end`).
    const size = fileDetails.stats.size;
    const start = options?.start ?? 0;
    const end = Math.min(options?.end ?? size - 1, size - 1);
    const length = Math.max(0, end - start + 1);
    if (!(head && (head["Content-Length"] || head["content-length"]))) {
      response.removeHeader("content-length");
      head = { ...head, "Content-Length": length };
    }
    // Extrait vide : Node refuse `end < start` ; la lecture reste alors libre,
    // et la brique coupe tout octet au-delà de la longueur annoncée (0).
    const stream = createReadStream(
      fileDetails.path as fs.PathLike,
      length === 0 ? options : { ...options, end },
    );
    await context.openStream(stream, {
      status: response.statusCode,
      headers: head,
      live: false,
      idleTimeout: 0,
    });
    return stream;
  }

  async renderMediaStream(
    file: FileClass | string,
    headers: OutgoingHttpHeaders = {},
    options: ReadStreamOptions | undefined = {},
  ) {
    const File = await this.getFileAsync(file);
    const condition = this.#fileCondition(
      File,
      headers,
      options.validators ?? fileServing.validators,
    );
    if (condition.outcome !== 200) {
      return this.#answerPrecondition(condition);
    }
    this.response?.setEncoding("binary");
    // Le `?.` doit porter jusqu'au BOUT : `const { range } = X?.headers`
    // déstructure `undefined` dès que `X` l'est — donc lève exactement le
    // TypeError que l'optional chaining prétendait éviter.
    // RFC 9110 §14.2 : GET est la SEULE méthode où `Range` a un sens — un
    // HEAD qui en porte un rend les en-têtes du GET complet, jamais un 206.
    // §13.1.5 : une condition `If-Range` fausse (le fichier a changé depuis
    // la plage qu'on reprend) fait IGNORER `Range` — la représentation part
    // entière, un client ne recolle jamais deux versions.
    const ifRange = condition.request["if-range"];
    const range =
      this.method === "GET" &&
      (ifRange === undefined || ifRangeHolds(ifRange, condition.validators))
        ? condition.request.range
        : undefined;
    const length = File.stats.size;
    let head: OutgoingHttpHeaders;
    let value: ReadStreamOptions;
    const contextResponse = this.response as HttpResponse | Http2Response;
    // RFC 9110 §14 — un Range client ne crashe JAMAIS le serveur : plage hors
    // représentation → 416 + `Content-Range: bytes */<len>` (§15.5.17) ; syntaxe
    // invalide / unité inconnue / multi-range → header ignoré, 200 complet (§14.2).
    const parsed = range ? parseByteRange(range, length) : null;
    if (parsed === "unsatisfiable") {
      // Un 4xx dit pourquoi (RFC 9110 §15.5) : une ligne de texte, pas le
      // type du média — le corps n'est pas la représentation demandée.
      return this.renderResponse(
        `Range Not Satisfiable (representation length ${length})`,
        "utf8",
        416,
        {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Range": `bytes */${length}`,
          "Accept-Ranges": "bytes",
        },
      );
    }
    if (parsed) {
      const { start, end } = parsed;
      const chunksize = end - start + 1;
      value = {
        ...options,
        start,
        end,
      };
      head = {
        "Content-Range": `bytes ${start}-${end}/${length}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunksize.toString(),
        "Content-Type": File.mimeType || "application/octet-stream",
        ...condition.head,
      };
      contextResponse.removeHeader("content-type");
      this.response?.setStatusCode(206);
    } else {
      value = {
        ...options,
      };
      head = {
        "Content-Type": File.mimeType || "application/octet-stream",
        "Content-Length": length.toString(),
        "Content-Disposition": contentDisposition("inline", File.name),
        "Accept-Ranges": "bytes",
        ...condition.head,
      };
      contextResponse.removeHeader("content-type");
    }
    return this.#sendFile(File, head, value);
  }
}

export default Controller;

/* oxlint-disable typescript/no-explicit-any -- Fichier des décorateurs : `any` y est
   la signature IMPOSÉE par TypeScript, jamais de la dette. Deux formes, toutes deux
   justifiées au cas par cas dans les commentaires ci-dessous : le type de constructeur
   d'un mixin (`new (...args: any[]) => T` — un `unknown[]` casse l'`extends
   constructor`), et le RETOUR du décorateur DUAL classe+méthode (la classe OU le
   descriptor ; un type concret casse l'assignabilité à `ClassDecorator` /
   `MethodDecorator`) — son `target`, lui, est un `object`. Un `any` AUTRE que ces
   deux formes n'a rien à faire ici. */
import "reflect-metadata";
import type { Readable } from "node:stream";
//import { fileURLToPath } from "url";
import Router, { TypeController } from "../service/router";
import { RouteOptions } from "../src/Route";
import Controller from "../src/Controller";
import type { ControllerScope } from "../src/Controller";
//import { dirname, join, resolve, relative } from "node:path";
import { BootConfigurationError, Module, RequestContext } from "nodefony";
import { ControllerConstructor } from "../src/Route";
import { assertRouteSchemaShape } from "../src/routeSchema";
import type {
  IRouteSchema,
  IRouteSchemaOptions,
  RawRouteInput,
  RouteInput,
} from "../src/routeSchema";
import type {
  HTTPMethod,
  IRouteUploadOptions,
  SessionIntent,
} from "@nodefony/http";

// Idiome TS officiel des mixins de constructeur — `any[]` requis (un `unknown[]`
// casse l'`extends constructor` du mixin `controllers`). Pas de la dette.
type Constructor<T = {}> = new (...args: any[]) => T;

const metadataKey = "routes:definitions";

/**
 * Noms déjà portés par `Controller` — méthodes ET accesseurs, les siens comme
 * ceux hérités de `Service`. Une action qui en reprend un est refusée à la
 * déclaration (cf `assertActionNameFree`).
 *
 * Résolu PARESSEUSEMENT, et une seule fois : `Controller` participe à un cycle
 * d'import (`Controller` → `Router` → ce module), le lire au chargement du
 * module tomberait dans sa zone morte temporelle. Au premier décorateur d'un
 * controller userland, la classe de base est forcément déjà initialisée.
 *
 * @returns Map `nom → classe qui le porte` (la plus DÉRIVÉE des deux gagne).
 */
let reservedActionNames: Map<string, string> | null = null;
const getReservedActionNames = (): Map<string, string> => {
  if (reservedActionNames) return reservedActionNames;
  const reserved = new Map<string, string>();
  let proto: object | null = Controller.prototype;
  while (proto && proto !== Object.prototype) {
    const owner =
      (proto as { constructor?: { name?: string } }).constructor?.name ??
      "Controller";
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key !== "constructor" && !reserved.has(key)) reserved.set(key, owner);
    }
    proto = Object.getPrototypeOf(proto) as object | null;
  }
  reservedActionNames = reserved;
  return reserved;
};

/**
 * Refuse, AU MOMENT DE LA DÉCLARATION, une action dont le nom est déjà celui
 * d'un membre de `Controller`.
 *
 * Le langage sanctionne déjà ce conflit, mais tard et sans le nommer : un
 * `remove()` de controller produit un `TS2416` sur une incompatibilité de
 * signature (`Service.remove(name): boolean`), et un `session()` ne produit
 * rien du tout — l'accesseur de la classe de base masque simplement l'action à
 * l'instanciation. La règle posée ici est volontairement plus stricte que
 * TypeScript (elle refuse le nom, sans regarder les signatures) : une règle
 * qu'on peut énoncer en une phrase vaut mieux qu'une règle exacte que
 * personne ne peut anticiper.
 *
 * @param target - Le prototype de la classe qui déclare l'action.
 * @param propertyKey - Le nom de la méthode décorée.
 * @throws Error nommant le membre en conflit et la sortie (renommer l'action).
 */
function assertActionNameFree(target: object, propertyKey: string): void {
  // Hors hiérarchie `Controller` (classe d'API admin, stub de test…) : rien à
  // masquer, donc rien à refuser.
  if (!Object.prototype.isPrototypeOf.call(Controller.prototype, target)) {
    return;
  }
  const owner = getReservedActionNames().get(propertyKey);
  if (!owner) return;
  const className =
    (target as { constructor?: { name?: string } }).constructor?.name ??
    "(anonyme)";
  throw new Error(
    `Action « ${propertyKey} » de ${className} : ce nom est RÉSERVÉ par le framework — ` +
      `${owner} porte déjà un membre « ${propertyKey} », dont tout controller hérite. ` +
      `Le conflit casse la compilation (TS2416) ou masque silencieusement l'action. ` +
      `Renommez la méthode (« ${propertyKey}Action », « ${propertyKey}One »…) : ` +
      `l'URL vient du décorateur, pas du nom de la méthode — seul le nom généré ` +
      `de la route suit (« ${className}::${propertyKey} »).`,
  );
}

/**
 * Rattache un ou plusieurs contrôleurs à un module, dont ils suivent le cycle de vie.
 *
 * Décorateur de **classe de module**. L'enregistrement n'a pas lieu à
 * l'évaluation du décorateur mais au hook `onBoot` du kernel : tant que le boot
 * n'a pas eu lieu, les routes déclarées par `@route` sur ces classes n'existent
 * pas encore dans le routeur — un test qui interroge le routeur sans booter ne
 * verra rien. L'enregistrement est tagué au nom du module, de sorte qu'un échec
 * désigne le module fautif au lieu d'un contrôleur anonyme.
 *
 * @param controller - Un contrôleur, ou un tableau de contrôleurs, à rattacher.
 * @returns Le décorateur de classe, qui renvoie le module enrichi du hook.
 * @example
 * ```typescript
 * @controllers([DefaultController, RestController])
 * class TestModule extends Module {}
 * ```
 */
function controllers(
  // `targets`, pas `controller` : ce nom masquait le décorateur `controller()`
  // déclaré plus bas dans ce même module.
  targets: TypeController<Controller>[] | TypeController<Controller>,
): <T extends Constructor<Module>>(constructor: T) => T {
  return function <T extends Constructor<Module>>(constructor: T): T {
    class NewConstructorControllers extends constructor {
      // TS2545 impose `any[]` au constructeur d'un mixin, et le relais à
      // `super` en hérite : rien à typer plus finement ici.
      constructor(...args: any[]) {
        // oxlint-disable-next-line typescript/no-unsafe-argument -- mixin : TS2545 impose `any[]` au constructeur, relayé tel quel au parent
        super(...args);
        // Tagué au nom du module (`hookKernel`) : l'enregistrement des
        // controllers suit la criticité de son module, et un échec nomme
        // désormais le coupable au lieu de « (anonyme) ».
        this.hookKernel("onBoot", async () => {
          return this.initDecoratorControllers();
        });
      }
      async initDecoratorControllers() {
        const log = (contr: TypeController<Controller>) => {
          // Refus au démarrage (dépendance captive, portée refusée) : porté
          // par `Router.setController`, l'entonnoir que les contrôleurs
          // internes empruntent aussi.
          Router.setController(contr, this);
          this.log(`ADD CONTROLLER : ${contr.name}`, "DEBUG");
          // Le log des routes DOIT être émis depuis `this` (le module) — pas
          // depuis Router.setController qui est static et perd la chaîne
          // d'override Module.log. Ici `this.log()` produit msgid `MODULE <name>`.
          const declared = Router.getRoutesForController(contr);
          if (this.kernel?.debug) {
            for (const r of declared) {
              this.log(`route + ${r.toLogLine()}`, "DEBUG");
            }
          }
          // Route INATTEIGNABLE — pas un détail de mise au point, donc pas
          // conditionné au mode debug : le chemin déclaré porte un caractère
          // qu'une requête ne peut pas transporter, la route ne répondra
          // jamais. Sans ce mot, la panne est parfaitement silencieuse.
          for (const r of declared) {
            if (r.unreachableChars) {
              this.log(
                `route INATTEIGNABLE : ${r.name} — le chemin « ${r.path} » ` +
                  `contient ${r.unreachableChars.map((c) => `« ${c} »`).join(", ")}, ` +
                  `qu'une requête ne porte jamais (encodé par l'analyseur d'URL, ` +
                  `ou pris pour un délimiteur). Cette route ne répondra à rien.`,
                "WARNING",
              );
            }
          }
        };
        if (Array.isArray(targets)) {
          for (const contr of targets) {
            log(contr);
          }
        } else {
          log(targets);
        }
      }
    }
    return NewConstructorControllers;
  };
}

/**
 * Applique à une route en cours de montage ce que la classe et la méthode
 * déclarent par décorateur : `@Domain` (hôte) et `@BypassFirewall`. Seule
 * implémentation de ces précédences — `@controller` et `@GrpcService` montent
 * leurs routes par elle.
 *
 * Précédences : `@route({ host })` > `@Domain` méthode > `@Domain` classe ;
 * option `bypassFirewall: true` > `@BypassFirewall` méthode > classe. Lecture
 * au montage, fail-closed : un oubli laisse la route gardée.
 *
 * @param ctor - la classe contrôleur.
 * @param options - les options de la route, complétées EN PLACE.
 * @param method - la méthode dont les décorateurs s'appliquent (celle du
 *   contrat pour une route gRPC, pas l'action de base).
 *
 * @internal
 */
function applyDeclaredRouteOptions(
  ctor: object,
  options: RouteOptions,
  method: string | undefined,
): void {
  if (options.host === undefined) {
    const methodDomain =
      method === undefined
        ? undefined
        : (Reflect.getMetadata(DOMAIN_METHOD_METADATA, ctor, method) as
            string[] | undefined);
    const classDomain = Reflect.getMetadata(DOMAIN_CLASS_METADATA, ctor) as
      string[] | undefined;
    const domain = methodDomain ?? classDomain;
    if (domain) {
      options.host = domain;
    }
  }
  if (options.bypassFirewall !== true) {
    const methodBypass =
      method === undefined
        ? undefined
        : (Reflect.getMetadata(
            BYPASS_FIREWALL_METHOD_METADATA,
            ctor,
            method,
          ) as boolean | undefined);
    const classBypass = Reflect.getMetadata(
      BYPASS_FIREWALL_CLASS_METADATA,
      ctor,
    ) as boolean | undefined;
    if (methodBypass === true || classBypass === true) {
      options.bypassFirewall = true;
    }
  }
}

/**
 * Declaration Controller
 *
 * @param prefix - prefixage du router du controller.
 * @param options - Les options .
 * @returns Un décorateur de méthode qui peut être utilisé pour annoter une méthode de contrôleur.
 *
 * @example
 * \@controller("/openapi")
 * \@UseSession()
 *  class OpenApiController extends Controller {
 *    constructor(context: Context) {
 *       super("OpenApiController", context);
 *    }
 *    \@route("index-openapi", { path: "" })
 *     index() {
 *      this.render({});
 *    }
 *  }
 */
function controller(prefix: string) {
  return function <T extends ControllerConstructor & { prefix?: string }>(
    mycontroller: T,
  ): T {
    //const constructor = mycontroller.constructor;
    //const className = mycontroller.name;
    mycontroller.prefix = prefix;
    // reflect-metadata ne type rien : la forme est celle que pose `route()`
    // ci-dessous, seul écrivain de `metadataKey`.
    const metadata =
      (Reflect.getMetadata(metadataKey, mycontroller) as
        Record<string, RouteOptions> | undefined) ?? {};
    if (Object.keys(metadata).length !== 0) {
      let hasMagic: false | { name: string; options: RouteOptions } = false;
      for (const [name, options] of Object.entries(metadata)) {
        options.prefix = prefix;
        applyDeclaredRouteOptions(mycontroller, options, options.classMethod);
        if (options.path === "*") {
          hasMagic = { options, name };
          continue;
        }
        // Création seule — le log est différé à `Router.setController()` (hook
        // `onBoot` du décorateur `@controllers`) qui a accès au `module` et
        // peut donc émettre une ligne complète `@module/Controller.action`.
        Router.createRoute(name, options);
      }
      if (hasMagic) {
        Router.createRoute(hasMagic.name, hasMagic.options);
      }
    }
    Reflect.deleteMetadata(metadataKey, mycontroller); // Supprimer les métadonnées
    return mycontroller;
  };
}

/**
 * Crée une route avec le nom et les options spécifiés.
 *
 * @param name - Le nom de la route.
 * @param options - Les options de la route.
 * @returns Un décorateur de méthode qui peut être utilisé pour annoter une méthode de contrôleur.
 *
 * @example
 * \@route("myroute", {
 *   path: "/add/{name}",
 *   method: ["GET", "POST"],
 *   defaults: { name: "john" },
 * })
 * method(name: string) {
 *   return this.renderJson({ name });
 * }
 */
function route(
  name: string,
  options: RouteOptions & { schema?: undefined; bodyStream?: false },
): RouteMethodDecorator;
function route<S extends IRouteSchema>(
  name: string,
  options: RouteOptionsWithSchema<S> & { bodyStream?: false },
): SchemaRouteMethodDecorator<S, false>;
function route<S extends IRouteSchema & { readonly body?: undefined }>(
  name: string,
  options: RouteOptionsWithSchema<S> & { bodyStream: true },
): SchemaRouteMethodDecorator<S, true>;
function route(
  name: string,
  options: RouteDecoratorOptions,
): RouteMethodDecorator {
  return defineRoute(name, options);
}

/** Options d'un décorateur de route : celles de la route, plus l'entrée de l'action. */
type RouteDecoratorOptions = RouteOptions & IRouteSchemaOptions;

/** Options d'une route qui déclare un schéma. */
type RouteOptionsWithSchema<S extends IRouteSchema> = RouteOptions & {
  schema: S;
};

/** Décorateur de méthode d'une route sans schéma : la signature de l'action est libre. */
type RouteMethodDecorator = (
  target: object,
  propertyKey: string,
  descriptor: PropertyDescriptor,
) => PropertyDescriptor;

/**
 * Décorateur d'une action à schéma : la compilation refuse une action dont
 * l'argument ne reçoit pas `RouteInput<S, Stream>` (champ absent du schéma,
 * type divergent, second argument).
 */
type SchemaRouteMethodDecorator<
  S extends IRouteSchema,
  Stream extends boolean,
> = <T extends (input: RouteInput<S, Stream>) => unknown>(
  target: object,
  propertyKey: string,
  descriptor: TypedPropertyDescriptor<T>,
) => TypedPropertyDescriptor<T>;

/** Plus long délai qu'un minuteur Node honore : au-delà, il tombe à 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Valide l'option de route `responseTimeout` À LA DÉCLARATION : un entier de
 * 0 à 2³¹−1. Hors bornes, Node ramènerait le minuteur à 1 ms — chaque requête
 * de la route expirerait aussitôt, sans que rien ne dise pourquoi.
 *
 * @param value - l'option telle que déclarée (absente = celle du serveur).
 * @param className - classe du contrôleur, nommée dans l'erreur.
 * @param method - action, nommée dans l'erreur.
 * @returns la valeur validée, ou `undefined` si l'option est absente.
 * @throws BootConfigurationError qui nomme l'action et la borne.
 */
function checkedResponseTimeout(
  value: number | undefined,
  className: string,
  method: string,
): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 0 || value > MAX_TIMER_MS) {
    throw new BootConfigurationError(
      `${className}.${method} : « responseTimeout » entier entre 0 et ` +
        `${MAX_TIMER_MS} ms attendu (reçu ${String(value)}).`,
    );
  }
  return value;
}

/** Les bornes d'envoi chiffrées qu'une route peut régler pour elle-même. */
const UPLOAD_LIMIT_KEYS: ReadonlySet<string> = new Set([
  "maxFileSize",
  "maxTotalFileSize",
  "maxFiles",
  "maxFields",
  "maxFieldsSize",
]);

type UploadLimitKey = Exclude<keyof IRouteUploadOptions, "hashAlgorithm">;

function isUploadLimitKey(key: string): key is UploadLimitKey {
  return UPLOAD_LIMIT_KEYS.has(key);
}

/** Les empreintes que le flux d'envoi sait calculer. */
function isUploadHash(
  value: unknown,
): value is IRouteUploadOptions["hashAlgorithm"] {
  return (
    value === false || value === "sha1" || value === "md5" || value === "sha256"
  );
}

/**
 * Valide l'option de route `upload` À LA DÉCLARATION : des entiers ≥ 1 pour
 * les bornes, une empreinte connue, aucune clé inconnue. Une faute de frappe
 * (`maxFilesize`) laisserait sinon la route sur la borne de l'application —
 * 500 Mo par défaut — sans que rien ne le dise.
 *
 * @param value - l'option telle que déclarée (absente = celles de la config).
 * @param bodyStream - la route laisse son corps en flux : ses bornes ne
 *   s'appliqueraient jamais, la déclaration est contradictoire.
 * @param className - classe du contrôleur, nommée dans l'erreur.
 * @param method - action, nommée dans l'erreur.
 * @returns les bornes validées, figées, sans clé `undefined` (la fusion sur
 *   la configuration ne doit rien écraser par du vide), ou `undefined`.
 * @throws BootConfigurationError qui nomme l'action et la clé fautive.
 */
function checkedUpload(
  value: IRouteUploadOptions | undefined,
  bodyStream: boolean,
  className: string,
  method: string,
): IRouteUploadOptions | undefined {
  if (value === undefined) return undefined;
  const where = `${className}.${method} : « upload »`;
  if (bodyStream) {
    throw new BootConfigurationError(
      `${where} et « bodyStream: true » s'excluent — un corps laissé en flux ` +
        `n'est jamais lu par le pipeline, ses bornes ne s'appliqueraient pas.`,
    );
  }
  const checked: {
    -readonly [K in keyof IRouteUploadOptions]: IRouteUploadOptions[K];
  } = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    if (key === "hashAlgorithm") {
      if (!isUploadHash(entry)) {
        throw new BootConfigurationError(
          `${where} : « hashAlgorithm » vaut false, "sha1", "md5" ou "sha256" ` +
            `(reçu ${String(entry)}).`,
        );
      }
      checked.hashAlgorithm = entry;
      continue;
    }
    if (!isUploadLimitKey(key)) {
      throw new BootConfigurationError(
        `${where} : clé inconnue « ${key} » — une route règle ` +
          `${[...UPLOAD_LIMIT_KEYS].join(", ")} et hashAlgorithm ; le dossier ` +
          `et l'encodage restent ceux de la configuration.`,
      );
    }
    if (
      typeof entry !== "number" ||
      !Number.isSafeInteger(entry) ||
      entry < 1
    ) {
      throw new BootConfigurationError(
        `${where} : « ${key} » entier ≥ 1 attendu (reçu ${String(entry)}).`,
      );
    }
    checked[key] = entry;
  }
  return Object.freeze(checked);
}

/**
 * Valide l'option de route `maxBodySize` À LA DÉCLARATION : un entier sûr
 * ≥ 0 (0 = illimitée). Une valeur flottante ou négative laisserait la route
 * sur une borne que personne n'a écrite.
 *
 * @param value - l'option telle que déclarée (absente = la configuration pour
 *   un corps lu, aucune borne pour un corps en flux).
 * @param className - classe du contrôleur, nommée dans l'erreur.
 * @param method - action, nommée dans l'erreur.
 * @returns la valeur validée, ou `undefined` si l'option est absente.
 * @throws BootConfigurationError qui nomme l'action et la borne.
 */
function checkedMaxBodySize(
  value: number | undefined,
  className: string,
  method: string,
): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new BootConfigurationError(
      `${className}.${method} : « maxBodySize » entier ≥ 0 attendu, en ` +
        `octets — 0 = illimitée (reçu ${String(value)}).`,
    );
  }
  return value;
}

/** L'implémentation de {@link route}, sans les surcharges de typage. */
function defineRoute(
  name: string,
  options: RouteDecoratorOptions,
): RouteMethodDecorator {
  return function (
    target: object,
    propertyKey: string,
    descriptor: PropertyDescriptor,
  ) {
    assertActionNameFree(target, propertyKey);
    // Le schéma décrit l'entrée de l'ACTION : rangé sur la méthode, comme
    // `@HttpCode`, jamais sur la route — `Route.generateId` sérialise la
    // route entière, un schéma n'a rien à y faire.
    if (options.schema !== undefined) {
      const previous: unknown = Reflect.getOwnMetadata(
        ROUTE_SCHEMA_METADATA,
        target,
        propertyKey,
      );
      if (previous !== undefined && previous !== options.schema) {
        throw new BootConfigurationError(
          `${target.constructor.name}.${propertyKey} : deux routes de la même ` +
            `action déclarent des schémas différents — une action n'a qu'une ` +
            `entrée, déclarer le schéma une seule fois.`,
        );
      }
      Reflect.defineMetadata(
        ROUTE_SCHEMA_METADATA,
        options.schema,
        target,
        propertyKey,
      );
    }
    if (options.bodyStream === true) {
      Reflect.defineMetadata(BODY_STREAM_METADATA, true, target, propertyKey);
    }
    const className = target.constructor.name;
    const classMethod = propertyKey;
    const prefix = options.prefix || null;
    const path = options.path || "";
    let filePath;
    try {
      const stackTrace = new Error().stack?.split("\n").slice(2); // Ignorer les deux premières lignes (la ligne de la fonction et la ligne de l'appelant de la fonction)
      if (!stackTrace) {
        throw new Error("Erreur lors de l'obtention de la pile d'appels.");
      }
      // Obtenez le chemin du fichier de contrôleur
      const controllerFilePath = extractControllerFilePath(stackTrace);
      if (!controllerFilePath) {
        throw new Error(
          "Fichier de contrôleur non trouvé dans la pile d'appels.",
        );
      }
      // Utilisez le chemin du fichier de contrôleur pour le reste du traitement
      filePath = controllerFilePath;
    } catch (error) {
      filePath = error;
    }
    // Forme ouverte : `filePath` peut porter l'erreur de pile, `prefix` un
    // `null` — la lecture typée est faite par `controller()`.
    // Copie : sur une sous-classe, la lecture rend l'objet du PARENT (#574).
    const metadata = {
      ...(Reflect.getMetadata(metadataKey, target.constructor) as
        Record<string, unknown> | undefined),
    };
    metadata[name] = {
      path,
      filePath,
      constructor: target.constructor as ControllerConstructor,
      prefix,
      className,
      classMethod,
      method: options.method,
      host: options.host,
      defaults: options.defaults,
      requirements: options.requirements,
      // P6 : une route déclarée publique (liveness, login…) court-circuite le
      // firewall. Défaut `false` côté `Route` → omis = comportement inchangé.
      bypassFirewall: options.bypassFirewall,
      // Liste BLANCHE : une option de `RouteOptions` absente d'ici est jetée
      // sans un mot entre le décorateur et la route (vécu : `fallback`).
      fallback: options.fallback,
      responseTimeout: checkedResponseTimeout(
        options.responseTimeout,
        className,
        propertyKey,
      ),
      upload: checkedUpload(
        options.upload,
        options.bodyStream === true,
        className,
        propertyKey,
      ),
      maxBodySize: checkedMaxBodySize(
        options.maxBodySize,
        className,
        propertyKey,
      ),
    };
    Reflect.defineMetadata(metadataKey, metadata, target.constructor); // Enregistrer les métadonnées mises à jour
    return descriptor;
  };
}

// Fonction pour extraire le chemin du fichier de contrôleur de la stack trace
function extractControllerFilePath(stackTrace: string[]): string | undefined {
  // Recherchez les lignes de la stack trace qui correspondent au chemin du fichier de contrôleur
  for (const line of stackTrace) {
    const match = line.match(/\s+at file:\/\/(.*\/controllers?\/.*\.js)/);
    if (match?.[1]) {
      return match[1];
    }
  }
  return undefined;
}

// ── Metadata keys (exported for Resolver) ──────────────────────────────────
export const HTTP_CODE_METADATA = "route:httpCode";
export const HEADERS_METADATA = "route:responseHeaders";
export const REDIRECT_METADATA = "route:redirect";
/** Schéma d'entrée d'une action (`schema` d'une option de route) — par méthode. */
const ROUTE_SCHEMA_METADATA = "route:schema";
/** `bodyStream: true` d'une option de route — par méthode. */
const BODY_STREAM_METADATA = "route:bodyStream";
export const PARAM_ARGS_METADATA = "route:paramArgs";
export const DOMAIN_CLASS_METADATA = "route:domainClass";
export const DOMAIN_METHOD_METADATA = "route:domainMethod";
export const BYPASS_FIREWALL_CLASS_METADATA = "route:bypassFirewallClass";
export const BYPASS_FIREWALL_METHOD_METADATA = "route:bypassFirewallMethod";
// Autorisation déclarative (P6 J7) — clauses @IsGranted (classe sur le ctor,
// méthode sur le prototype keyé par nom de méthode, comme PARAM_ARGS_METADATA) ;
// marqueur @Anonymous (skip authz, en plus du bypass firewall pour l'authn).
const SECURITY_CLAUSES_METADATA = "nodefony:security:clauses";
const SECURITY_ANONYMOUS_METADATA = "nodefony:security:anonymous";
// Autorisation par scope (P6.8) — clauses @RequireScope (axe `api:action`, clé API
// / JWT). Metadata DÉDIÉE (≠ SECURITY_CLAUSES) pour que la découverte au boot
// puisse agréger les scopes par API sans les confondre avec les rôles. Fusionnée
// au même `SecurityRequirement` que @IsGranted pour réutiliser l'enforcement.
const SECURITY_SCOPES_METADATA = "nodefony:security:scopes";
// Directives CSP additionnelles par action (@Csp). Posées sur le ctor (classe) ou
// le prototype keyé par nom (méthode), comme les clauses @IsGranted.
const CSP_DIRECTIVES_METADATA = "nodefony:csp:directives";
// CSRF par action : @CsrfProtect (synchronizer token, sur toute écriture) / @CsrfExempt (opt-out
// de la défense CSRF en gardant l'auth). Marqueurs booléens classe + méthode.
const CSRF_PROTECT_METADATA = "nodefony:csrf:protect";
const CSRF_EXEMPT_METADATA = "nodefony:csrf:exempt";
// Idempotence par action (@Idempotent, P6.8) — pose `{ required }` sur le ctor
// (classe) ou le prototype keyé par nom (méthode), comme @IsGranted/@Csp.
const IDEMPOTENT_METADATA = "nodefony:idempotent";
export const USE_SESSION_CLASS_METADATA = "session:useClass";
export const USE_SESSION_METHOD_METADATA = "session:useMethod";

export type ParamSource =
  | "param"
  | "body"
  | "query"
  | "headers"
  | "cookie"
  | "session"
  | "req"
  | "res"
  | "file"
  | "files"
  // @CurrentUser() — l'utilisateur résolu par le firewall (ALS). Jamais le
  // credential ; lecture O(1) de RequestContext. `undefined` hors zone authentifiée.
  | "user";
export interface ParamMeta {
  source: ParamSource;
  key?: string | undefined;
  index: number;
  /**
   * P2.9 — `@Body({ stream: true })` : injecte le **flux brut** de la requête
   * (`IncomingMessage`, un `Readable`) au lieu du body parsé en mémoire. Permet
   * de piper un gros upload (vidéo, backup) vers disque/S3 sans pic RAM. Le
   * pipeline saute le parse busboy/JSON pour la route concernée (cf
   * `routeExpectsBodyStream` + `handleHttp`).
   */
  stream?: boolean | undefined;
}

export interface RedirectMeta {
  url: string;
  statusCode: number;
}

// ── Sécurité — autorisation déclarative (@IsGranted / @Anonymous, P6 J7) ──────

/**
 * Une clause `@IsGranted` : un OU plusieurs attributs (OR interne), sujet
 * optionnel. `@IsGranted("ROLE_ADMIN")` → `{ anyOf: ["ROLE_ADMIN"] }` ;
 * `@IsGranted(["A","B"])` → `{ anyOf: ["A","B"] }` (un seul suffit) ;
 * `@IsGranted("doc.edit", { subject: "id" })` → le param de route `id` est passé
 * au voter.
 */
export interface SecurityClause {
  /** Attributs en OR — un seul accordé suffit pour valider la clause. */
  readonly anyOf: readonly string[];
  /** Nom du paramètre de route passé comme `subject` au voter (optionnel). */
  readonly subjectParam?: string | undefined;
}

/**
 * Exigence d'autorisation **figée** d'une action — calculée UNE fois par route
 * (fusion classe + méthode) puis gelée sur `RouteActionMeta.security`. Objet
 * PARTAGÉ entre toutes les requêtes : ne jamais muter. `null` (hors de ce type)
 * = aucune garde → coût nul sur le hot path.
 *
 * Plusieurs `@IsGranted` empilés = `clauses` multiples en **AND** (toutes doivent
 * passer). `@Anonymous()` ne produit jamais de `SecurityRequirement` (l'action
 * devient `security: null` = publique).
 */
export interface SecurityRequirement {
  /** Clauses en AND — toutes doivent être accordées (chacune est un OR interne). */
  readonly clauses: readonly SecurityClause[];
  /**
   * L'exigence porte-t-elle au moins une clause de **rôle** (`@IsGranted`), par
   * opposition à des clauses de **scope** seules (`@RequireScope`) ?
   *
   * Les deux axes sont orthogonaux : un rôle dit QUI tu es, un scope dit ce
   * qu'une clé déléguée peut faire EN TON NOM. Une action gardée par un scope
   * seul n'a donc rien décidé de l'identité — et sur une session humaine le
   * voter de scope accorde sans condition, puisqu'il ne contraint que les clés
   * machine. C'est ce que lit le rôle par défaut d'une zone pour savoir s'il
   * doit s'appliquer EN PLUS (`Resolver`) : sans cette distinction, un
   * `@RequireScope` seul dispenserait du rôle de zone et ouvrirait la route à
   * tout compte connecté.
   */
  readonly hasRoleClause: boolean;
}

/**
 * Directives CSP additionnelles déclarées par une action (`@Csp`) :
 * `directive → sources` (ex. `{ "frame-src": ["https://youtube.com"] }`).
 * Structurellement compatible avec `CspFragment` (@nodefony/security) — aucun
 * import cross-module (0 cycle). Mergé additivement dans le CSP de la réponse
 * par le firewall, UNIQUEMENT sur les routes qui en déclarent (cold path).
 */
export type CspDirectives = Record<string, readonly string[]>;

/**
 * Configuration d'idempotence figée d'une action (`@Idempotent`) — calculée une
 * fois par route (fusion classe + méthode) puis gelée sur `RouteActionMeta.idempotent`.
 * `null` (hors de ce type) = action non idempotentée → 0 coût hot path.
 */
export interface IdempotentMeta {
  /**
   * Mode STRICT : une mutation sans `Idempotency-Key` est rejetée (400). Défaut
   * `true` (`@Idempotent()`). `@Idempotent({ required: false })` = mode souple
   * (honore la clé si présente, exécute sinon) — sauf en WS, toujours strict.
   */
  readonly required: boolean;
}

// ── HTTP method decorator factory ───────────────────────────────────────────
type MethodDecoratorOptions = Omit<RouteOptions, "path" | "method">;

/**
 * Un décorateur de méthode HTTP (`@Get`, `@Post`…). Sans schéma, la signature
 * de l'action est libre (décorateurs de paramètre) ; avec `schema`, l'action
 * reçoit un argument unique `RouteInput<S>`, vérifié à la compilation.
 */
export interface IHttpMethodDecorator {
  (
    path?: string,
    options?: MethodDecoratorOptions & {
      schema?: undefined;
      bodyStream?: false;
    },
  ): RouteMethodDecorator;
  <S extends IRouteSchema>(
    path: string,
    options: MethodDecoratorOptions & { schema: S; bodyStream?: false },
  ): SchemaRouteMethodDecorator<S, false>;
  <S extends IRouteSchema & { readonly body?: undefined }>(
    path: string,
    options: MethodDecoratorOptions & { schema: S; bodyStream: true },
  ): SchemaRouteMethodDecorator<S, true>;
}

/** Options reçues par l'implémentation des décorateurs de méthode. */
type MethodDecoratorInput = MethodDecoratorOptions & IRouteSchemaOptions;

function httpMethodDecorator(methods: HTTPMethod[]): IHttpMethodDecorator {
  return function (path: string = "", options: MethodDecoratorInput = {}) {
    return function (
      target: object,
      propertyKey: string,
      descriptor: PropertyDescriptor,
    ): PropertyDescriptor {
      const name = `${target.constructor.name}::${propertyKey}`;
      // Les transports déclarés par l'appelant s'AJOUTENT à celui du décorateur,
      // ils ne le remplacent pas — et l'écrasement silencieux qui précédait était
      // pire qu'un refus : `@Get(p, { requirements: { methods: ["WEBSOCKET"] } })`
      // compile (le type l'autorise), se lit comme une déclaration, et disparaît.
      // Vécu : une route d'administration restait injoignable par le pont
      // `api.request`, et le seul recours était d'abandonner `@Get` pour `@route`.
      //
      // L'union ne peut qu'ÉLARGIR, jamais retirer la méthode du décorateur :
      // `@Get` répond toujours à GET, quoi qu'on ajoute. Alloue seulement quand
      // l'appelant a déclaré quelque chose — le cas courant garde le tableau figé
      // de la fabrique.
      // `methods` accepte un tableau OU un scalaire (`RouteRequirements`) : un
      // étalement direct découperait la chaîne en LETTRES. On normalise donc
      // avant de fusionner — le compilateur a attrapé ce cas, pas la relecture.
      const declaredMethods = options.requirements?.methods;
      const added: HTTPMethod[] =
        declaredMethods === undefined
          ? []
          : Array.isArray(declaredMethods)
            ? declaredMethods
            : [declaredMethods];
      const fusion =
        added.length > 0
          ? [...new Set<HTTPMethod>([...methods, ...added])]
          : methods;
      return defineRoute(name, {
        ...options,
        path,
        requirements: {
          ...options.requirements,
          methods: fusion,
        },
      })(target, propertyKey, descriptor);
    };
  };
}

const Get = httpMethodDecorator(["GET"]);
const Post = httpMethodDecorator(["POST"]);
const Put = httpMethodDecorator(["PUT"]);
const Delete = httpMethodDecorator(["DELETE"]);
const Patch = httpMethodDecorator(["PATCH"]);
const Options = httpMethodDecorator(["OPTIONS"]);
const Head = httpMethodDecorator(["HEAD"]);

/**
 * `@All` — route sans restriction de méthode : matche **toutes** les méthodes
 * HTTP (équivalent NestJS `@All()`). N'émet aucun requirement `methods`, donc
 * `Route.matchRequirements` ne lève jamais 405 sur la méthode.
 */
const All: IHttpMethodDecorator = function (
  path: string = "",
  options: MethodDecoratorInput = {},
) {
  return function (
    target: object,
    propertyKey: string,
    descriptor: PropertyDescriptor,
  ): PropertyDescriptor {
    const name = `${target.constructor.name}::${propertyKey}`;
    return defineRoute(name, { ...options, path })(
      target,
      propertyKey,
      descriptor,
    );
  };
};

// ── Response decorators ─────────────────────────────────────────────────────
/**
 * Fixe le code de statut HTTP de la réponse d'une action.
 *
 * Décorateur de **méthode**. Le code est posé sur la réponse **avant** que le
 * corps de l'action ne s'exécute (`Resolver._applyResponseMeta`) : l'action
 * garde donc le dernier mot et peut encore le remplacer. Emploie-le pour le
 * statut nominal d'une action — un 201 sur une création — et non pour un statut
 * qui dépend du résultat. La métadonnée n'est lue qu'une fois par route, puis
 * mémorisée : le décorateur ne coûte rien par requête.
 *
 * @param statusCode - Code HTTP appliqué à la réponse (201, 204, 202…).
 * @returns Le décorateur de méthode.
 * @example
 * ```typescript
 * @route("item-create", { path: "/items", method: "POST" })
 * @HttpCode(201)
 * async create() {
 *   return this.renderJson({ id: 42 });
 * }
 * ```
 */
function HttpCode(statusCode: number) {
  return function (
    target: object,
    propertyKey: string,
    descriptor: PropertyDescriptor,
  ): PropertyDescriptor {
    Reflect.defineMetadata(HTTP_CODE_METADATA, statusCode, target, propertyKey);
    return descriptor;
  };
}

/**
 * Ajoute un en-tête à la réponse d'une action.
 *
 * Décorateur de **méthode**, empilable : chaque application ajoute une entrée,
 * la dernière l'emportant sur un même nom d'en-tête. Les en-têtes sont posés
 * avant l'exécution du corps de l'action, qui peut donc encore les modifier.
 * Réserve-le aux en-têtes constants d'une action ; ce qui dépend de la requête
 * s'écrit dans le corps.
 *
 * @param key - Nom de l'en-tête.
 * @param value - Valeur de l'en-tête.
 * @returns Le décorateur de méthode.
 * @example
 * ```typescript
 * @route("feed", { path: "/feed", method: "GET" })
 * @Header("Cache-Control", "public, max-age=3600")
 * async feed() {
 *   return this.renderJson(items);
 * }
 * ```
 */
function Header(key: string, value: string) {
  return function (
    target: object,
    propertyKey: string,
    descriptor: PropertyDescriptor,
  ): PropertyDescriptor {
    // Copie : sur une sous-classe, la lecture rend l'objet du PARENT (#574).
    const existing = {
      ...(Reflect.getMetadata(HEADERS_METADATA, target, propertyKey) as
        Record<string, string> | undefined),
    };
    existing[key] = value;
    Reflect.defineMetadata(HEADERS_METADATA, existing, target, propertyKey);
    return descriptor;
  };
}

/**
 * Redirige la réponse d'une action vers une autre URL.
 *
 * Décorateur de **méthode**. ⚠️ Le corps de l'action **est exécuté** : la
 * redirection est portée à côté du résultat et appliquée après coup par le
 * `Resolver`. Ce n'est donc pas un court-circuit — tout effet de bord écrit dans
 * l'action a bien lieu. L'action peut d'ailleurs surcharger la cible ou le code
 * en renvoyant sa propre redirection.
 *
 * @param url - URL cible, absolue ou relative à l'application.
 * @param statusCode - Code HTTP de redirection. Défaut `302` (temporaire) ;
 *   `301` pour un déplacement permanent, `307` pour conserver la méthode.
 * @returns Le décorateur de méthode.
 * @example
 * ```typescript
 * @route("legacy", { path: "/old-path", method: "GET" })
 * @Redirect("/new-path", 301)
 * async oldPath() {}
 * ```
 */
function Redirect(url: string, statusCode: number = 302) {
  return function (
    target: object,
    propertyKey: string,
    descriptor: PropertyDescriptor,
  ): PropertyDescriptor {
    const meta: RedirectMeta = { url, statusCode };
    Reflect.defineMetadata(REDIRECT_METADATA, meta, target, propertyKey);
    return descriptor;
  };
}

// ── Domain decorator (classe + méthode) ─────────────────────────────────────

/**
 * Restreint une route (décorateur de **méthode**) ou tout un contrôleur
 * (décorateur de **classe**) à un ou plusieurs vhosts. Source de vérité du
 * domaine de routing — le `host` posé ici alimente `Route.host`, compilé en
 * RegExp ancrée/wildcard (matcher partagé `@nodefony/http`). Domaine non servi
 * par la route → 403.
 *
 * Précédence : `@route({ host })` > `@Domain` méthode > `@Domain` classe.
 *
 * Pattern : exact (`"marseille.fr"`) ou wildcard un-label (`"*.cdn.nodefony.com"`).
 *
 * ⚠️ En décorateur de **classe**, placer `@Domain` SOUS `@controller` : les
 * décorateurs de classe s'appliquent de bas en haut, et `@controller` construit
 * les routes — il doit voir le domaine de classe déjà posé.
 *
 * @example
 * \@controller("/")
 * \@Domain("marseille.fr")
 * class MarseilleController extends Controller {
 *   \@Get("/") home() {} // marseille.fr/ → OK ; nodefony.com/ → 403
 * }
 */
function Domain(patterns: string | string[]) {
  const list = Array.isArray(patterns) ? patterns : [patterns];
  // Décorateur DUAL classe+méthode : `target` est soit le constructeur (classe),
  // soit le prototype (méthode), et le retour soit la classe soit le descriptor.
  // Retour `any` : idiome TS sanctionné pour un décorateur polymorphe (un type
  // concret casse l'assignabilité au générique `ClassDecorator`). Pas de la dette.
  return function (
    target: object,
    propertyKey?: string,
    descriptor?: PropertyDescriptor,
  ): any {
    if (propertyKey === undefined) {
      // Décorateur de classe → constructeur.
      Reflect.defineMetadata(DOMAIN_CLASS_METADATA, list, target);
      return target;
    }
    // Décorateur de méthode → clé (constructeur, propertyKey).
    Reflect.defineMetadata(
      DOMAIN_METHOD_METADATA,
      list,
      target.constructor,
      propertyKey,
    );
    return descriptor;
  };
}

// ── BypassFirewall decorator (classe + méthode) ─────────────────────────────

/**
 * Déclare une route (décorateur de **méthode**) ou tout un contrôleur
 * (décorateur de **classe**) comme **PUBLIQUE** : le firewall ne s'exécute pas
 * (`Route.bypassFirewall`). Pour la **liveness** (`/health`, `/info` — sondes
 * k8s/monitoring NON authentifiées, ping pré-login), les **webhooks signés**, ou
 * un endpoint d'auth (login). Sucre déclaratif sur l'option
 * `RouteOptions.bypassFirewall` (les deux coexistent ; l'option l'emporte).
 *
 * Précédence : `@Get({ bypassFirewall })` > `@BypassFirewall` méthode > classe.
 * Lu au montage `@controller` (ordre des décorateurs indifférent). **Fail-closed** :
 * un oubli laisse la route GATÉE (401), jamais ouverte par erreur.
 *
 * ⚠️ En décorateur de **classe**, placer `@BypassFirewall` SOUS `@controller`
 * (décorateurs de classe appliqués de bas en haut). Préfigure `@Public`/
 * `@Anonymous` (P6.8b) — sémantique « pas d'auth », qui s'appuiera sur ce primitif.
 *
 * Décorateur SANS argument → **simple, SANS parenthèses** (`@BypassFirewall`,
 * pas `@BypassFirewall()`) : c'est un DRAPEAU, pas une option paramétrée. Une
 * factory (`()`) ne se justifie que pour passer des arguments (cf `@Get("/x")`,
 * `@Domain("host")`).
 *
 * @example
 * \@controller("/nodefony")
 * class StudioController extends Controller {
 *   \@BypassFirewall
 *   \@Get("/studio/api/health") health() {} // public (liveness)
 *   \@Get("/studio/api/stats") stats() {}    // gaté par l'aire data plane
 * }
 */
// Décorateur DUAL classe+méthode, SANS argument (pas une factory). `target` =
// constructeur (classe) ou prototype (méthode). `any` = idiome TS sanctionné
// pour un décorateur polymorphe (cf @Domain).
function BypassFirewall(
  target: object,
  propertyKey?: string,
  descriptor?: PropertyDescriptor,
): any {
  if (propertyKey === undefined) {
    // Classe → toutes les routes du contrôleur publiques.
    Reflect.defineMetadata(BYPASS_FIREWALL_CLASS_METADATA, true, target);
    return target;
  }
  // Méthode → clé (constructeur, propertyKey), lue au montage `@controller`.
  Reflect.defineMetadata(
    BYPASS_FIREWALL_METHOD_METADATA,
    true,
    target.constructor,
    propertyKey,
  );
  return descriptor;
}

// ── Scope decorator (classe) ────────────────────────────────────────────────

/**
 * Déclare la portée d'instanciation d'un contrôleur — pose le statique `scope`
 * de la classe (hérité de `Controller`, défaut `"singleton"`). Lu par le
 * constructeur de `Controller` (`new.target`) et par le `Resolver` : 0 Reflect.
 *
 * `@Scope("request")` : une instance par requête — par CONNEXION en
 * WebSocket. À déclarer quand le contrôleur injecte un service de portée
 * `request` à son constructeur (un singleton qui le tente est refusé au
 * démarrage), prépare chaque requête dans `initialize()`, ou garde un état
 * sur `this`.
 *
 * `@Scope("singleton")` redit le défaut : UNE instance partagée par toutes les
 * requêtes (cache du Router, `initialize()` appelé une fois, à la création).
 * **Contrat sans état** : l'action ne lit ni n'écrit aucun état de requête sur
 * `this` — tout passe par les arguments décorés (`@Param`/`@Body`…) et les
 * helpers, qui retrouvent la requête courante dans l'ALS. Les accesseurs
 * d'état refusent l'écriture, et le développement refuse toute écriture sur
 * un champ.
 *
 * ⚠️ Homonyme : le core `nodefony` exporte aussi `Scope` (le scope DI du
 * `Container`) — celui-ci s'importe depuis `@nodefony/framework`.
 *
 * @example
 * \@Scope("request")
 * \@controller("/me")
 * class MeController extends Controller { ... }
 */
function Scope(scope: ControllerScope) {
  return function (target: { scope?: ControllerScope }): void {
    target.scope = scope;
  };
}

// ── UseSession decorator (classe + méthode) ─────────────────────────────────

/** Options déclaratives de `@UseSession` (= forme de l'intent runtime). */
export type UseSessionOptions = SessionIntent;

/**
 * Déclare qu'une route (décorateur de **méthode**) ou tout un contrôleur
 * (décorateur de **classe**) a besoin d'une **session serveur**. C'est l'unique
 * façon d'activer une session (avec la reprise auto d'un cookie existant — L1) :
 * il n'y a plus de `sessionAutoStart` global « démarre partout » (le moteur du
 * ×23). Lazy par défaut — aucune session pour une route qui n'en déclare pas.
 *
 * Précédence : `@UseSession` méthode > `@UseSession` classe. La simple présence
 * d'un paramètre `@Session` sur l'action suffit aussi (intent implicite).
 *
 * - `{ readOnly }` : session lue/reprise mais **jamais persistée** (0 write storage).
 *
 * ⚠️ En décorateur de **classe**, placer `@UseSession` SOUS `@controller`.
 *
 * @example
 * \@controller("/account")
 * \@UseSession()
 * class AccountController extends Controller {
 *   \@Get("/me") @UseSession({ readOnly: true }) me() {} // lecture seule → 0 write
 * }
 */
function UseSession(options: UseSessionOptions = {}) {
  // Décorateur DUAL classe+méthode : `any` est l'idiome TS sanctionné pour un
  // décorateur polymorphe (cf @Domain) — un type concret casse l'assignabilité
  // au générique `ClassDecorator`/`MethodDecorator`. Pas de la dette.
  return function (
    target: object,
    propertyKey?: string,
    descriptor?: PropertyDescriptor,
  ): any {
    if (propertyKey === undefined) {
      // Décorateur de classe → constructeur.
      Reflect.defineMetadata(USE_SESSION_CLASS_METADATA, options, target);
      return target;
    }
    // Décorateur de méthode → clé (constructeur, propertyKey).
    Reflect.defineMetadata(
      USE_SESSION_METHOD_METADATA,
      options,
      target.constructor,
      propertyKey,
    );
    return descriptor;
  };
}

/**
 * Résout l'intent de session effectif d'une action — lu par le `Resolver` au
 * match, posé sur `context.sessionIntent`, consommé au point d'activation unique
 * (`HttpKernel.startSession`). Combine `@UseSession` classe + méthode (méthode
 * prioritaire) ; à défaut, un paramètre `@Session` déclare un intent implicite.
 *
 * @returns l'intent, ou `null` si la route ne requiert aucune session.
 */
function resolveSessionIntent(
  ctor: ControllerConstructor,
  actionName: string,
): SessionIntent | null {
  const classMeta = Reflect.getMetadata(USE_SESSION_CLASS_METADATA, ctor) as
    UseSessionOptions | undefined;
  const methodMeta = Reflect.getMetadata(
    USE_SESSION_METHOD_METADATA,
    ctor,
    actionName,
  ) as UseSessionOptions | undefined;
  if (classMeta || methodMeta) {
    // Précédence : @UseSession méthode > @UseSession classe.
    return { ...classMeta, ...methodMeta };
  }
  // Intent implicite : un paramètre @Session sur l'action déclare le besoin.
  const params = Reflect.getMetadata(
    PARAM_ARGS_METADATA,
    ctor.prototype,
    actionName,
  ) as ParamMeta[] | undefined;
  if (params?.some((p) => p.source === "session")) {
    return {};
  }
  return null;
}

// ── Security decorators (autorisation déclarative, P6 J7) ───────────────────

/**
 * Exige une autorisation pour l'action (décorateur de **méthode**) ou tout le
 * contrôleur (décorateur de **classe**).
 *
 * - `@IsGranted("ROLE_ADMIN")` — un attribut (rôle `ROLE_*`, permission, ou
 *   attribut métier résolu par un voter).
 * - `@IsGranted(["ROLE_ADMIN", "ROLE_AUDITOR"])` — **OR** : un seul suffit.
 * - empiler plusieurs `@IsGranted` — **AND** : toutes les clauses doivent passer.
 * - `@IsGranted("doc.edit", { subject: "id" })` — le paramètre de route `id` est
 *   passé comme `subject` au voter (ownership, multi-tenant).
 *
 * Classe + méthode fusionnent en AND. L'évaluation a lieu dans le `Resolver`
 * AVANT l'instanciation du controller (403 court-circuite — Zero Trust). N'écrit
 * QUE des métadonnées (zéro logique sécu ici → 0 import `@nodefony/security`,
 * 0 cycle ; le moteur `authorization` est appelé par nom au runtime).
 */
function IsGranted(
  attribute: string | readonly string[],
  options?: { subject?: string },
) {
  const clause: SecurityClause = {
    anyOf: Array.isArray(attribute)
      ? [...(attribute as readonly string[])]
      : [attribute as string],
    ...(options?.subject !== undefined
      ? { subjectParam: options.subject }
      : {}),
  };
  // Dual classe+méthode (idiome `any` du module, cf @Domain/@BypassFirewall).
  return function (
    target: object,
    propertyKey?: string,
    descriptor?: PropertyDescriptor,
  ): any {
    if (propertyKey === undefined) {
      // Classe → clauses sur le constructeur (défaut de toutes les actions).
      // Copie : sur une sous-classe, la lecture rend l'objet du PARENT (#574).
      const existing = [
        ...((Reflect.getMetadata(SECURITY_CLAUSES_METADATA, target) as
          SecurityClause[] | undefined) ?? []),
      ];
      existing.push(clause);
      Reflect.defineMetadata(SECURITY_CLAUSES_METADATA, existing, target);
      return target;
    }
    // Méthode → clauses sur le prototype, keyées par nom (comme PARAM_ARGS).
    // Copie : sur une sous-classe, la lecture rend l'objet du PARENT (#574).
    const existing = [
      ...((Reflect.getMetadata(
        SECURITY_CLAUSES_METADATA,
        target,
        propertyKey,
      ) as SecurityClause[] | undefined) ?? []),
    ];
    existing.push(clause);
    Reflect.defineMetadata(
      SECURITY_CLAUSES_METADATA,
      existing,
      target,
      propertyKey,
    );
    return descriptor;
  };
}

/**
 * Déclare une action (méthode) ou un contrôleur (classe) **publique** : skip
 * l'autorisation (override un `@IsGranted` de classe sur cette méthode) ET skip
 * l'authentification (réutilise le mécanisme `@BypassFirewall` → pas de 401 en
 * zone protégée). L'alias lisible de « permitAll » (mental model Spring). Pour un
 * login, une sonde de liveness, une page publique d'un contrôleur par ailleurs
 * protégé.
 */
function Anonymous() {
  // Dual classe+méthode (idiome `any` du module).
  return function (
    target: object,
    propertyKey?: string,
    descriptor?: PropertyDescriptor,
  ): any {
    if (propertyKey === undefined) {
      Reflect.defineMetadata(SECURITY_ANONYMOUS_METADATA, true, target);
      Reflect.defineMetadata(BYPASS_FIREWALL_CLASS_METADATA, true, target);
      return target;
    }
    Reflect.defineMetadata(
      SECURITY_ANONYMOUS_METADATA,
      true,
      target.constructor,
      propertyKey,
    );
    Reflect.defineMetadata(
      BYPASS_FIREWALL_METHOD_METADATA,
      true,
      target.constructor,
      propertyKey,
    );
    return descriptor;
  };
}

/**
 * Exige un **scope** (`api:action`) pour l'action (décorateur de **méthode**) ou
 * tout le contrôleur (décorateur de **classe**). Axe d'autorisation **distinct des
 * rôles** (`@IsGranted`) : un scope **downscope** un jeton MACHINE délégué (clé
 * API, JWT d'agent, OAuth) — il est un **no-op** pour une session humaine, dont
 * les droits sont portés par ses rôles (cf {@link ScopeVoter}).
 *
 * - `@RequireScope("orders:read")` — le jeton doit porter ce scope.
 * - `@RequireScope(["orders:read", "orders:admin"])` — **OR** : un seul suffit.
 * - empiler plusieurs `@RequireScope` — **AND** : tous les scopes requis.
 *
 * Convention d'espace **plat** `api:action` (modèle GitHub PAT classic) : le
 * préfixe avant `:` EST l'API → la découverte au boot regroupe les scopes par API
 * sans catalogue séparé. Classe + méthode fusionnent en AND, et fusionnent AUSSI
 * avec les clauses `@IsGranted` dans le même `SecurityRequirement` (rôle ET scope).
 *
 * N'écrit QUE des métadonnées (zéro logique sécu ici → 0 import `@nodefony/security`,
 * 0 cycle) : la décision est rendue par le `ScopeVoter` au runtime (par nom). La
 * metadata est **dédiée** (≠ `@IsGranted`) pour que la découverte au boot puisse
 * lister les scopes déclarés par route sans les confondre avec les rôles.
 */
function RequireScope(scope: string | readonly string[]) {
  const clause: SecurityClause = {
    anyOf: Array.isArray(scope)
      ? [...(scope as readonly string[])]
      : [scope as string],
  };
  // Dual classe+méthode (idiome `any` du module, cf @IsGranted/@Domain).
  return function (
    target: object,
    propertyKey?: string,
    descriptor?: PropertyDescriptor,
  ): any {
    if (propertyKey === undefined) {
      // Classe → scopes sur le constructeur (s'appliquent à toutes les actions).
      // Copie : sur une sous-classe, la lecture rend l'objet du PARENT (#574).
      const existing = [
        ...((Reflect.getMetadata(SECURITY_SCOPES_METADATA, target) as
          SecurityClause[] | undefined) ?? []),
      ];
      existing.push(clause);
      Reflect.defineMetadata(SECURITY_SCOPES_METADATA, existing, target);
      return target;
    }
    // Méthode → scopes sur le prototype, keyés par nom (comme SECURITY_CLAUSES).
    // Copie : sur une sous-classe, la lecture rend l'objet du PARENT (#574).
    const existing = [
      ...((Reflect.getMetadata(
        SECURITY_SCOPES_METADATA,
        target,
        propertyKey,
      ) as SecurityClause[] | undefined) ?? []),
    ];
    existing.push(clause);
    Reflect.defineMetadata(
      SECURITY_SCOPES_METADATA,
      existing,
      target,
      propertyKey,
    );
    return descriptor;
  };
}

/**
 * Fusion ADDITIVE de deux jeux de directives CSP : les sources d'une même
 * directive sont concaténées (dédupliquées, ordre `a` puis `b`). Pure, sans
 * mutation des entrées. Sert au stacking de `@Csp` et à la fusion classe+méthode.
 */
function mergeCspDirectives(
  a?: CspDirectives,
  b?: CspDirectives,
): CspDirectives {
  const out: Record<string, string[]> = {};
  for (const src of [a, b]) {
    if (!src) continue;
    for (const [name, values] of Object.entries(src)) {
      const list = (out[name] ??= []);
      for (const v of values) if (!list.includes(v)) list.push(v);
    }
  }
  return out;
}

/**
 * `@Csp({ "frame-src": [...] })` — déclare des directives CSP **additionnelles**
 * pour l'action (méthode) ou tout le contrôleur (classe). Distinct de
 * `registerCspOrigins` (besoins PERMANENTS d'un module, ex. Vite) : ici c'est le
 * besoin ponctuel d'UNE réponse (embarquer une iframe YouTube, autoriser une CDN).
 *
 * Classe + méthode fusionnent additivement (sources concaténées par directive).
 * Empiler plusieurs `@Csp` fusionne aussi. N'écrit QUE des métadonnées : le merge
 * dans le CSP de la réponse est fait par le firewall, hors hot-path, UNIQUEMENT
 * sur les routes décorées. Calque `@IsGranted` (0 import `@nodefony/security`).
 */
function Csp(directives: CspDirectives) {
  // Dual classe+méthode (idiome `any` du module, cf @IsGranted/@Domain).
  return function (
    target: object,
    propertyKey?: string,
    descriptor?: PropertyDescriptor,
  ): any {
    if (propertyKey === undefined) {
      const existing = Reflect.getMetadata(CSP_DIRECTIVES_METADATA, target) as
        CspDirectives | undefined;
      Reflect.defineMetadata(
        CSP_DIRECTIVES_METADATA,
        mergeCspDirectives(existing, directives),
        target,
      );
      return target;
    }
    const existing = Reflect.getMetadata(
      CSP_DIRECTIVES_METADATA,
      target,
      propertyKey,
    ) as CspDirectives | undefined;
    Reflect.defineMetadata(
      CSP_DIRECTIVES_METADATA,
      mergeCspDirectives(existing, directives),
      target,
      propertyKey,
    );
    return descriptor;
  };
}

/**
 * Fabrique d'un marqueur booléen dual classe+méthode (idiome `any` du module).
 * Pose `true` sur le ctor (classe) ou le prototype keyé par nom (méthode).
 */
// `markerKey`, pas `metadataKey` : ce nom masquait la constante `metadataKey`
// du module (la clé des définitions de routes), qui n'a rien à voir avec le
// marqueur posé ici.
function booleanMarkerDecorator(markerKey: string) {
  return function () {
    return function (
      target: object,
      propertyKey?: string,
      descriptor?: PropertyDescriptor,
    ): any {
      if (propertyKey === undefined) {
        Reflect.defineMetadata(markerKey, true, target);
        return target;
      }
      Reflect.defineMetadata(markerKey, true, target, propertyKey);
      return descriptor;
    };
  };
}

/**
 * `@CsrfProtect()` — exige le **synchronizer token** CSRF (double-submit signé HMAC)
 * EN PLUS de la défense globale Fetch Metadata/Origin (étape 1, toujours active).
 * À poser sur TOUTE action qui écrit : la provenance distingue les sites, pas les
 * intentions — un programme sans en-tête de navigateur traverse l'étape 1
 * (`create entity` le pose sur chaque écriture ; une lecture n'en porte pas).
 * Une requête sûre vers la route SÈME le cookie lisible `csrf-token` ; la mutation
 * DOIT rejouer ce token dans l'en-tête `x-csrf-token` (sinon 403). Classe = toutes
 * les actions. N'écrit qu'un marqueur (0 import `@nodefony/security`, 0 cycle).
 */
const CsrfProtect = booleanMarkerDecorator(CSRF_PROTECT_METADATA);

/**
 * `@CsrfExempt()` — opt-OUT de la défense CSRF pour une route, **en conservant
 * l'authentification et l'autorisation** (≠ `@Anonymous`/`@BypassFirewall` qui
 * coupent l'auth). Pour un webhook ou une API recevant un POST cross-origin
 * légitime, dont la requête est authentifiée autrement (signature HMAC du provider,
 * clé API). Classe = toutes les actions. Marqueur seul (0 logique sécu ici).
 */
const CsrfExempt = booleanMarkerDecorator(CSRF_EXEMPT_METADATA);

// ── Idempotence decorator (classe + méthode, P6.8) ──────────────────────────

/**
 * `@Idempotent()` — protège une **mutation** (POST/PUT/PATCH/DELETE) d'un
 * controller userland contre le double-effet d'un rejeu (double-clic, reconnexion
 * socket, retry réseau), via une `Idempotency-Key` cliente (modèle Stripe, conforme
 * `draft-ietf-httpapi-idempotency-key-header`). No-op sur les méthodes sûres (GET…).
 *
 * - **STRICT par défaut** : une mutation SANS clé est rejetée **400** (draft §2.7).
 * - `@Idempotent({ required: false })` : mode **souple** — honore la clé si fournie,
 *   exécute sinon. (Une mutation par **socket** reste toujours strict : le WS rejoue.)
 * - clé fournie → dédup complète : rejeu complété → réponse **mémorisée** ; rejeu
 *   concurrent → **409** ; même clé + payload différent → **422**.
 *
 * Décorateur de **méthode** (une action) ou de **classe** (toutes les mutations du
 * controller). Précédence : méthode > classe (comme `@UseSession`). N'écrit QUE des
 * métadonnées (0 import `@nodefony/security`, 0 cycle) ; la porte est appliquée par
 * le `Resolver` (helper partagé `idempotency.ts`, le MÊME que le data plane admin),
 * sur le `idempotencyStore` DI. Coût nul sur une route non décorée (`security: null`).
 *
 * @example
 * \@controller("/api/orders")
 * class OrderController extends Controller {
 *   \@Post("/") @Idempotent() create(@Body() dto: CreateOrder) { ... } // clé obligatoire
 *   \@Patch("/{id}") @Idempotent({ required: false }) update() { ... } // clé optionnelle (HTTP)
 * }
 */
function Idempotent(options?: { required?: boolean }) {
  const meta: IdempotentMeta = { required: options?.required ?? true };
  // Dual classe+méthode (idiome `any` du module, cf @IsGranted/@Domain).
  return function (
    target: object,
    propertyKey?: string,
    descriptor?: PropertyDescriptor,
  ): any {
    if (propertyKey === undefined) {
      // Classe → s'applique à toutes les actions (les non-mutations restent no-op).
      Reflect.defineMetadata(IDEMPOTENT_METADATA, meta, target);
      return target;
    }
    // Méthode → posé sur le prototype keyé par nom (comme @IsGranted/@Csp).
    Reflect.defineMetadata(IDEMPOTENT_METADATA, meta, target, propertyKey);
    return descriptor;
  };
}

// ── Parameter decorators ────────────────────────────────────────────────────
function paramDecoratorFactory(source: ParamSource) {
  return function (key?: string) {
    return function (
      target: object,
      propertyKey: string,
      parameterIndex: number,
    ): void {
      // Métadonnée PROPRE : les paramètres décrivent la signature de LA
      // méthode qui les porte. Lus en héritage, ceux d'une redéfinition
      // s'ajoutaient à ceux de la méthode parente (#574).
      const existing =
        (Reflect.getOwnMetadata(PARAM_ARGS_METADATA, target, propertyKey) as
          ParamMeta[] | undefined) ?? [];
      existing.push({ source, key, index: parameterIndex });
      Reflect.defineMetadata(
        PARAM_ARGS_METADATA,
        existing,
        target,
        propertyKey,
      );
    };
  };
}

const Param = paramDecoratorFactory("param");
const Query = paramDecoratorFactory("query");

/**
 * Décorateur de paramètre `@Body` :
 * - `@Body()` → body parsé entier · `@Body("field")` → un champ du body parsé.
 * - `@Body({ stream: true })` → **flux brut** de la requête (`Readable`), sans
 *   parse en mémoire (P2.9 — gros uploads sans pic RAM ; le pipeline saute le
 *   parse busboy/JSON pour cette route).
 *
 * ## Le corps n'est PAS validé — le type écrit ici ne promet rien
 *
 * `@Body()` injecte le corps **tel qu'il a été décodé** (objet JSON ou de
 * formulaire, chaîne pour `text/*`, octets `Uint8Array` pour tout autre type) :
 * `@Body() dto: CreateOrder` compile, mais rien ne garantit qu'un `CreateOrder`
 * soit arrivé.
 *
 * Pour un contrat vérifié, déclarer l'option de route `schema` (ADR-0018) : le
 * corps est validé AVANT l'action — 422 qui nomme chaque champ —, sur HTTP comme
 * sur le pont WebSocket, et l'action le reçoit typé dans `input.body`. Une action
 * à schéma ne prend aucun décorateur de paramètre.
 *
 * Sans schéma, `schema.parse(body)` en première ligne de l'action reste le geste
 * d'un cas isolé : une `ZodError` qui remonte devient le même **422**.
 *
 * @example
 * ```ts
 * \@Post("/")
 * async create(\@Body() payload: CreatePost) {
 *   return this.createResource(payload); // le service valide dans beforeCreate
 * }
 * ```
 */
function Body(keyOrOptions?: string | { stream?: boolean }) {
  // Un appelant JavaScript peut passer `null` (`typeof null === "object"`).
  const raw = keyOrOptions as string | { stream?: boolean } | null | undefined;
  const isOptions = typeof raw === "object" && raw !== null;
  const key = isOptions ? undefined : (raw ?? undefined);
  const stream = isOptions ? raw.stream === true : false;
  return function (
    target: object,
    propertyKey: string,
    parameterIndex: number,
  ): void {
    // Métadonnée PROPRE, comme les autres paramètres (#574).
    const existing =
      (Reflect.getOwnMetadata(PARAM_ARGS_METADATA, target, propertyKey) as
        ParamMeta[] | undefined) ?? [];
    // `stream` n'est posé QUE s'il vaut true → `@Body()`/`@Body("k")` gardent
    // exactement la forme historique `{source,key,index}` (rétro-compat tests).
    const meta: ParamMeta = { source: "body", key, index: parameterIndex };
    if (stream) {
      meta.stream = true;
    }
    existing.push(meta);
    Reflect.defineMetadata(PARAM_ARGS_METADATA, existing, target, propertyKey);
  };
}
const Headers = paramDecoratorFactory("headers");
const Cookie = paramDecoratorFactory("cookie");
const Session = paramDecoratorFactory("session");
/** `@CurrentUser() user: IUser` — injecte l'utilisateur de l'ALS (jamais le credential). */
const CurrentUser = paramDecoratorFactory("user");
const Req = paramDecoratorFactory("req");
const Res = paramDecoratorFactory("res");
const UploadedFile = paramDecoratorFactory("file");
const UploadedFiles = paramDecoratorFactory("files");

// ── Parameter resolution (pure — testable unit hors pipeline HTTP) ───────────
/**
 * Contexte structurel minimal nécessaire pour résoudre les arguments injectés
 * par les décorateurs de paramètre. Volontairement découplé de `HttpContext`
 * (typage par forme) → la résolution est une fonction pure, testable en unit
 * avec un faux contexte, sans démarrer de serveur. Le `Resolver` lui passe le
 * vrai `Context`, qui satisfait cette forme.
 */
export interface IParamArgContext {
  /** Variables de route extraites du path (`{name}` → valeur). */
  paramsMap: Record<string, unknown>;
  /**
   * Query de l'invocation courante quand elle ne vient PAS de l'URL du
   * transport — pont WS-RPC `api.request` (`Resolver.queryOverride`). Prime
   * sur `request.query` pour `@Query` uniquement (`@Req` reste le brut).
   */
  queryOverride?: Record<string, unknown> | undefined;
  request?:
    | {
        query?: Record<string, unknown> | undefined;
        /** Corps décodé : objet JSON, champs de formulaire, octets… */
        body?: unknown;
        files?: readonly unknown[] | undefined;
        headers?: Record<string, unknown> | undefined;
        /**
         * P2.9 — `IncomingMessage` brut (un `Readable`) sous-jacent au wrapper
         * `HttpRequest`. Injecté tel quel par `@Body({ stream: true })` (le pipeline
         * n'a pas consommé/parsé ce flux). `undefined` pour les contextes WS.
         */
        request?: Readable | undefined;
        /**
         * Le corps tel que l'action le lit quand la route le laisse en flux :
         * `request`, ou son enveloppe bornée par `maxBodySize` (#1270).
         * Absent pour les contextes WS.
         */
        streamedBody?: (() => Readable) | undefined;
      }
    | null
    | undefined;
  response?: unknown;
  session?: { get(key: string): unknown } | null | undefined;
  getRequestCookies(name?: string): unknown;
}

/**
 * La query de l'invocation : celle du chemin INVOQUÉ par le pont WebSocket
 * (`queryOverride`), sinon celle de l'URL. Source UNIQUE de `@Query` et de
 * `input.query` d'une route à schéma.
 */
function readQuery(ctx: IParamArgContext): Record<string, unknown> | undefined {
  return readQueryOf(ctx.queryOverride, ctx.request);
}

/** {@link readQuery}, depuis ses deux sources. */
function readQueryOf(
  queryOverride: Record<string, unknown> | undefined,
  request: IParamArgContext["request"],
): Record<string, unknown> | undefined {
  return queryOverride ?? request?.query;
}

/**
 * Le corps DÉCODÉ de l'invocation — source UNIQUE de `@Body` et de
 * `input.body` d'une route à schéma, pour qu'un corps ne puisse pas prendre
 * deux sens selon la forme de l'action.
 *
 * Pont `api.request` (WS) : le corps d'une mutation voyage dans l'ALS (aucun
 * corps HTTP parsé sur une frame — posé par appel par
 * `RealtimeController.invokeApiRequest`, zéro fuite entre appels) et PRIME sur
 * `request.body` (vide en WS) — même priorité que
 * `AdminApiController.buildRequest`. En HTTP, le magasin ALS ne porte jamais
 * `body`. Aucune forme n'est supposée : un codec binaire y posera des octets.
 */
function readBody(ctx: IParamArgContext): unknown {
  return readInvocationBody(ctx.request);
}

/**
 * Le corps DÉCODÉ d'une invocation, depuis la requête seule — la règle de
 * {@link readBody}, pour qui n'a pas de contexte de paramètres (porte
 * d'idempotence).
 *
 * @param request - la requête du contexte.
 * @returns le corps posé par le pont WebSocket, sinon le corps HTTP lu.
 */
export function readInvocationBody(
  request: IParamArgContext["request"],
): unknown {
  const alsBody = RequestContext.get()?.body;
  return alsBody !== undefined ? alsBody : request?.body;
}

/** Un champ d'une valeur décodée ; `undefined` si elle n'est pas un objet. */
function readField(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  const field: unknown = Reflect.get(value, key);
  return field;
}

/** Objet vide partagé : une partie absente n'alloue rien. Gelé, jamais muté. */
const EMPTY_PART: Readonly<Record<string, never>> = Object.freeze({});

/**
 * Le corps en flux remis à l'action — une seule lecture pour les deux voies
 * (`bodyStream` à schéma, `@Body({ stream: true })`) : l'enveloppe bornée par
 * `maxBodySize` quand le pipeline en a posé une, sinon le flux brut.
 *
 * @param request - la requête du contexte.
 * @returns le flux, ou `undefined` hors requête HTTP.
 */
function streamedBodyOf(
  request: IParamArgContext["request"],
): Readable | undefined {
  return request?.streamedBody?.() ?? request?.request;
}

/**
 * L'entrée BRUTE d'une action à schéma, lue aux MÊMES sources que les
 * décorateurs de paramètre ({@link readQuery}, {@link readBody}) : pont
 * WebSocket compris. Seule allocation de la voie à schéma : cet objet, propre
 * à l'invocation, que la validation complète en place et que l'action reçoit.
 *
 * Arguments POSITIONNELS, pas un objet de contexte : la voie à schéma n'en
 * alloue aucun de plus.
 *
 * @param paramsMap - variables de route nommées.
 * @param request - la requête du contexte.
 * @param queryOverride - query du chemin invoqué (pont WebSocket), sinon rien.
 * @param bodyStream - `true` : `body` est le flux brut, jamais lu.
 * @returns les quatre parties, brutes.
 */
export function readRouteInput(
  paramsMap: Record<string, unknown>,
  request: IParamArgContext["request"],
  queryOverride: Record<string, unknown> | undefined,
  bodyStream: boolean,
): RawRouteInput {
  return {
    params: paramsMap,
    query: readQueryOf(queryOverride, request) ?? EMPTY_PART,
    body: bodyStream ? streamedBodyOf(request) : readInvocationBody(request),
    headers: request?.headers ?? EMPTY_PART,
  };
}

/**
 * Résout la valeur d'un unique paramètre décoré depuis le contexte de requête.
 *
 * @param meta - métadonnée posée par le décorateur (source + clé optionnelle)
 * @param ctx - contexte de requête (forme structurelle minimale)
 * @returns la valeur à injecter dans l'argument `meta.index` de l'action
 */
function resolveParamArg(meta: ParamMeta, ctx: IParamArgContext): unknown {
  switch (meta.source) {
    case "param":
      return meta.key !== undefined ? ctx.paramsMap[meta.key] : ctx.paramsMap;
    case "query": {
      const q = readQuery(ctx);
      return meta.key !== undefined ? q?.[meta.key] : q;
    }
    case "body": {
      // P2.9 — `@Body({ stream:true })` → flux brut (Readable), jamais parsé.
      // Le pipeline a sauté le parse pour cette route ; le controller pipe le
      // flux lui-même (gros upload sans pic mémoire).
      if (meta.stream) {
        return streamedBodyOf(ctx.request);
      }
      const body = readBody(ctx);
      return meta.key !== undefined ? readField(body, meta.key) : body;
    }
    case "headers": {
      // Node lowercase les clés de IncomingHttpHeaders → normaliser la lookup.
      const h = ctx.request?.headers;
      return meta.key !== undefined ? h?.[meta.key.toLowerCase()] : h;
    }
    case "cookie":
      return ctx.getRequestCookies(meta.key);
    case "session":
      return meta.key !== undefined ? ctx.session?.get(meta.key) : ctx.session;
    case "req":
      return ctx.request;
    case "res":
      return ctx.response;
    case "file":
      return ctx.request?.files?.[0];
    case "files":
      return ctx.request?.files;
    case "user":
      // @CurrentUser — utilisateur posé par le firewall dans l'ALS (jamais le
      // credential). O(1), 0 alloc. `undefined` si aucune zone n'a authentifié
      // — l'anonyme d'une zone `anonymous` compris : même règle que `this.user`.
      return RequestContext.isAnonymous()
        ? undefined
        : RequestContext.getUser();
    default:
      return undefined;
  }
}

/**
 * Construit le tableau d'arguments d'une action à partir des métadonnées de
 * paramètres décorés. Chaque valeur est placée à son `index` déclaré (les trous
 * restent `undefined`). Fonction pure — aucun effet de bord, aucune I/O.
 *
 * @param metas - métadonnées de tous les paramètres décorés de l'action
 * @param ctx - contexte de requête (forme structurelle minimale)
 * @returns arguments positionnels à spread dans l'action
 */
function buildParamArgs(
  metas: readonly ParamMeta[],
  ctx: IParamArgContext,
): unknown[] {
  const result: unknown[] = [];
  for (const meta of metas) {
    result[meta.index] = resolveParamArg(meta, ctx);
  }
  return result;
}

/**
 * Ce qu'un `Context` — HTTP comme WebSocket — offre à la résolution des
 * paramètres décorés. Forme structurelle : le framework n'importe pas les
 * classes de contexte pour la lire.
 */
export interface IParamArgSource {
  /** La requête du contexte (HTTP, ou l'upgrade d'une connexion WS). */
  readonly request?: unknown;
  /** La réponse du contexte. */
  readonly response?: unknown;
  /** La session, quand le contexte en porte une. */
  readonly session?: unknown;
  /** Lit un cookie de la requête, ou tous sans argument. */
  getRequestCookies(name?: string): unknown;
}

/**
 * Résout les paramètres décorés d'une action depuis un `Context` — la mise en
 * forme UNIQUE, appelée par le Resolver (routes HTTP et WS) comme par les
 * actions `@RealtimeAction`, pour qu'un décorateur ne puisse pas prendre deux
 * sens selon le transport.
 *
 * Le corps d'un appel WebSocket voyage dans l'ALS (`RequestContext` clé
 * `body`) et `@CurrentUser` y lit l'utilisateur : l'appelant pose la bulle,
 * cette fonction n'en crée aucune.
 *
 * @param metas - paramètres décorés de l'action ({@link getParamArgsMeta})
 * @param context - le contexte de la requête ou de la connexion
 * @param paramsMap - variables de route nommées (vide hors route)
 * @param queryOverride - query de l'invocation quand elle ne vient pas de l'URL
 * @returns arguments positionnels à passer à l'action
 */
export function buildContextParamArgs(
  metas: readonly ParamMeta[],
  context: IParamArgSource,
  paramsMap: Record<string, unknown>,
  queryOverride?: Record<string, unknown>,
): unknown[] {
  return buildParamArgs(metas, {
    paramsMap,
    request: context.request as IParamArgContext["request"],
    response: context.response,
    session: context.session as IParamArgContext["session"],
    queryOverride,
    getRequestCookies: (name?: string) => context.getRequestCookies(name),
  });
}

/**
 * Les paramètres décorés d'une méthode (`@Body`, `@CurrentUser`…), ou `null`
 * si elle n'en porte aucun. Lecture `Reflect` : à faire une fois, hors du
 * chemin de chaque requête.
 *
 * @param proto - le prototype de la classe
 * @param method - le nom de la méthode
 * @returns les métadonnées, ou `null` — une action sans décorateur ne paie rien
 */
export function getParamArgsMeta(
  proto: object,
  method: string | symbol,
): readonly ParamMeta[] | null {
  const metas = Reflect.getMetadata(PARAM_ARGS_METADATA, proto, method) as
    ParamMeta[] | undefined;
  return metas !== undefined && metas.length > 0 ? metas : null;
}

/**
 * Le schéma d'entrée d'une méthode (option de route `schema`), ou `null`.
 * Lecture `Reflect` : à faire une fois, hors du chemin de chaque requête.
 *
 * @param proto - le prototype de la classe.
 * @param method - le nom de la méthode.
 * @returns le schéma, ou `null` — une action sans schéma ne paie rien.
 * @throws BootConfigurationError si le schéma rangé est mal formé.
 */
export function getRouteSchema(
  proto: object,
  method: string,
): IRouteSchema | null {
  const schema: unknown = Reflect.getMetadata(
    ROUTE_SCHEMA_METADATA,
    proto,
    method,
  );
  if (schema === undefined) return null;
  assertRouteSchemaShape(schema, `${proto.constructor.name}.${method}`);
  return schema;
}

/**
 * Refuse, au DÉMARRAGE, une action à schéma mal déclarée — appelé par
 * `Router.setController` pour chaque route du contrôleur, pour qu'une faute
 * ne se révèle pas à la première requête :
 *
 * - schéma mal formé (partie inconnue, valeur qui n'est pas un Standard Schema) ;
 * - schéma ET décorateurs de paramètre (`@Body`…) : une action à schéma reçoit
 *   un argument UNIQUE, les deux formes ne se combinent pas ;
 * - `bodyStream: true` ET `schema.body` : un flux ne se valide pas.
 *
 * @param routeDef - la route (nom, contrôleur, méthode).
 * @throws BootConfigurationError qui nomme la route.
 */
export function assertRouteSchemaDeclaration(routeDef: {
  name: string;
  controller?: { prototype: object } | null | undefined;
  classMethod?: string | undefined;
}): void {
  const ctor = routeDef.controller;
  const method = routeDef.classMethod;
  if (!ctor || !method) return;
  const proto = ctor.prototype;
  const raw: unknown = Reflect.getMetadata(
    ROUTE_SCHEMA_METADATA,
    proto,
    method,
  );
  if (raw === undefined) {
    // Sans schéma, `bodyStream` ne livrerait le flux à personne (aucun
    // `input`) et laisserait un `@Body()` voisin recevoir `{}` en silence :
    // le flux d'une action sans schéma se demande par `@Body({ stream: true })`.
    if (Reflect.getMetadata(BODY_STREAM_METADATA, proto, method) === true) {
      throw new BootConfigurationError(
        `Route "${routeDef.name}" : « bodyStream: true » exige un « schema » — ` +
          `sans schéma, demander le flux par @Body({ stream: true }).`,
      );
    }
    return;
  }
  assertRouteSchemaShape(raw, routeDef.name);
  if (getParamArgsMeta(proto, method) !== null) {
    throw new BootConfigurationError(
      `Route "${routeDef.name}" : une action à schéma reçoit un argument ` +
        `unique (input) — retirer les décorateurs de paramètre (@Body, ` +
        `@Query, @Param…) de ${proto.constructor.name}.${method}, ou ` +
        `retirer l'option « schema ».`,
    );
  }
  if (
    raw.body !== undefined &&
    Reflect.getMetadata(BODY_STREAM_METADATA, proto, method) === true
  ) {
    throw new BootConfigurationError(
      `Route "${routeDef.name}" : « bodyStream: true » et « schema.body » ` +
        `s'excluent — un flux n'est pas lu, il ne peut pas être validé.`,
    );
  }
}

/**
 * P2.9 — Indique si l'action d'une route attend le **flux brut** du body
 * (un paramètre `@Body({ stream:true })`). Le résultat est **mémoïsé** sur
 * `route.bodyStream` : lecture `Reflect` au 1er appel, O(1) ensuite → 0 coût
 * hot-path. Lu **en amont** par `handleHttp` (avant le parse) pour décider de
 * sauter le parse busboy/JSON. Typage structurel (pas d'import `Route` → 0 cycle).
 *
 * @param routeDef - route résolue (porte `controller` + `classMethod` à `onBoot`).
 * @returns `true` si l'action déclare un `@Body({ stream:true })`.
 */
function routeExpectsBodyStream(routeDef: {
  controller?: { prototype: object } | null | undefined;
  classMethod?: string | undefined;
  bodyStream?: boolean | undefined;
}): boolean {
  if (routeDef.bodyStream === undefined) {
    let flag = false;
    const ctor = routeDef.controller;
    const method = routeDef.classMethod;
    if (ctor && method) {
      // L'option de route `bodyStream: true` (action à schéma), ou un
      // `@Body({ stream: true })`.
      flag =
        Reflect.getMetadata(BODY_STREAM_METADATA, ctor.prototype, method) ===
          true ||
        (getParamArgsMeta(ctor.prototype, method)?.some(
          (m) => m.source === "body" && m.stream === true,
        ) ??
          false);
    }
    routeDef.bodyStream = flag;
  }
  return routeDef.bodyStream;
}

// ── P5 — Metadata d'action FIGÉES par route (memo, hot path 0 Reflect) ──────

/**
 * Snapshot des métadonnées d'action d'une route (`@HttpCode`/`@Header`/
 * `@Redirect`/paramètres décorés/intent de session), résolu UNE fois par route
 * puis figé sur `route.actionMeta` (cf {@link resolveActionMeta}). Objet
 * **PARTAGÉ entre toutes les requêtes** de la route — ne jamais muter.
 */
export interface RouteActionMeta {
  /** Paramètres décorés (`@Param`/`@Body`/`@Query`…) — `null` si aucun. */
  paramsMeta: readonly ParamMeta[] | null;
  /**
   * Schéma d'entrée (`schema` de l'option de route) — `null` si l'action n'en
   * déclare pas (cas courant → une comparaison, aucune allocation).
   */
  schema: IRouteSchema | null;
  /** `bodyStream: true` déclaré en option de route. */
  bodyStream: boolean;
  /** `@Redirect` de l'action — `null` si absent. */
  redirectMeta: RedirectMeta | null;
  /** `@HttpCode` de l'action — `null` si absent. */
  httpCode: number | null;
  /** Entrées `@Header` pré-dépliées (`Object.entries` fait 1×) — `null` si aucune. */
  headerEntries: [string, string][] | null;
  /** Intent `@UseSession`/`@Session` — `null` si la route n'en déclare pas. */
  sessionIntent: SessionIntent | null;
  /**
   * Exigence d'autorisation (`@IsGranted`, fusion classe+méthode) — `null` si
   * l'action n'est pas gardée (ou `@Anonymous`). `null` = **0 coût** sur le hot
   * path (ni résolution de service, ni `decide`, ni await). Frozen, partagé.
   */
  security: SecurityRequirement | null;
  /** `@RequireAuthentication` (fusion au plus strict) — `null` = 0 coût, frozen. */
  authentication: IAuthenticationRequirement | null;
  /**
   * Directives CSP additionnelles (`@Csp`, fusion classe+méthode) — `null` si
   * l'action n'en déclare pas (cas courant → 0 composition CSP). Frozen, partagé.
   */
  cspDirectives: CspDirectives | null;
  /** `@CsrfProtect` (classe ou méthode) → exige le synchronizer token sur la mutation. */
  csrfProtect: boolean;
  /** `@CsrfExempt` (classe ou méthode) → la route est hors défense CSRF (auth conservée). */
  csrfExempt: boolean;
  /**
   * Idempotence (`@Idempotent`, fusion classe + méthode) — `null` si l'action
   * n'est pas décorée (cas courant → **0 coût** sur le hot path : ni résolution de
   * store, ni `begin`). Frozen, partagé entre requêtes.
   */
  idempotent: IdempotentMeta | null;
}

const EMPTY_ACTION_META: RouteActionMeta = {
  paramsMeta: null,
  schema: null,
  bodyStream: false,
  redirectMeta: null,
  httpCode: null,
  headerEntries: null,
  sessionIntent: null,
  security: null,
  authentication: null,
  cspDirectives: null,
  csrfProtect: false,
  csrfExempt: false,
  idempotent: null,
};

/**
 * P5 — Calcule le {@link RouteActionMeta} d'un couple (controller, action) par
 * lecture `Reflect`. Fonction PURE (pas de memo) : utilisée par
 * {@link resolveActionMeta} (routes, mémoïsé) et par le `Resolver` pour le
 * chemin froid du forward (`parsePathernController`, pas de route).
 */
/** Lit un tableau de clauses (`@IsGranted`/`@RequireScope`) posé sur une cible Reflect — `[]` si absent. */
function readClauses(target: object, propertyKey?: string): SecurityClause[] {
  const meta = (
    propertyKey === undefined
      ? Reflect.getMetadata(SECURITY_CLAUSES_METADATA, target)
      : Reflect.getMetadata(SECURITY_CLAUSES_METADATA, target, propertyKey)
  ) as SecurityClause[] | undefined;
  return meta ?? [];
}

/** Idem pour les clauses de scope (`@RequireScope`, metadata dédiée) — `[]` si absent. */
function readScopeClauses(
  target: object,
  propertyKey?: string,
): SecurityClause[] {
  const meta = (
    propertyKey === undefined
      ? Reflect.getMetadata(SECURITY_SCOPES_METADATA, target)
      : Reflect.getMetadata(SECURITY_SCOPES_METADATA, target, propertyKey)
  ) as SecurityClause[] | undefined;
  return meta ?? [];
}

/**
 * P6.8 — Liste PLATE des scopes `api:action` déclarés par une action
 * (`@RequireScope`, classe + méthode), **dédupliqués**. Source de la **découverte
 * au boot** : le catalogue de scopes du formulaire de clés API se construit en
 * scannant les routes (cf `collectDeclaredApiScopes`), au lieu d'une config plate
 * qui dérive du code. Lecture `Reflect` directe — **cold path** (introspection à la
 * demande, jamais sur le hot path requête). `[]` si l'action ne déclare aucun scope.
 */
function extractActionScopes(
  ctor: { prototype: object },
  method: string,
): string[] {
  const out = new Set<string>();
  for (const clause of readScopeClauses(ctor.prototype, method)) {
    for (const s of clause.anyOf) out.add(s);
  }
  for (const clause of readScopeClauses(ctor)) {
    for (const s of clause.anyOf) out.add(s);
  }
  return [...out];
}

/**
 * P6 J7 / P6.8 — Fusionne les clauses `@IsGranted` (rôles) ET `@RequireScope`
 * (scopes) — classe + méthode — en une exigence d'autorisation **figée**, ou
 * `null` si l'action n'est pas gardée. Les deux axes cohabitent dans le même
 * `SecurityRequirement` (clauses en **AND**) → un seul chemin d'enforcement dans
 * le `Resolver`, le bon voter (`RoleVoter`/`ScopeVoter`) répond par attribut.
 * `@Anonymous` (méthode) rend l'action publique (override `@IsGranted`/
 * `@RequireScope` de classe → `null`). Lecture `Reflect` faite UNE fois (via
 * {@link resolveActionMeta} mémoïsé).
 */
function computeSecurityRequirement(
  ctor: { prototype: object },
  method: string,
): SecurityRequirement | null {
  // @Anonymous méthode → action publique, même sous un @IsGranted/@RequireScope de classe.
  if (Reflect.getMetadata(SECURITY_ANONYMOUS_METADATA, ctor, method) === true) {
    return null;
  }
  const proto = ctor.prototype;
  const methodClauses = readClauses(proto, method);
  const methodScopes = readScopeClauses(proto, method);
  // @Anonymous sur la classe → pas de garde héritée ; sinon AND avec la classe.
  const classAnon =
    Reflect.getMetadata(SECURITY_ANONYMOUS_METADATA, ctor) === true;
  const classClauses = classAnon ? [] : readClauses(ctor);
  const classScopes = classAnon ? [] : readScopeClauses(ctor);
  // Rôles puis scopes (l'ordre est indifférent — toutes les clauses sont en AND).
  const all = [
    ...classClauses,
    ...methodClauses,
    ...classScopes,
    ...methodScopes,
  ];
  if (all.length === 0) {
    return null; // aucune garde → 0 coût hot path
  }
  // Figé (objet PARTAGÉ entre requêtes — jamais muté).
  return Object.freeze({
    clauses: Object.freeze(all),
    hasRoleClause: classClauses.length + methodClauses.length > 0,
  });
}

/**
 * P6 — Fusionne les directives `@Csp` (classe + méthode) en un jeu figé, ou
 * `null` si l'action n'en déclare aucune (cas courant → 0 alloc/composition).
 * Lecture `Reflect` faite UNE fois (via {@link resolveActionMeta} mémoïsé).
 */
function computeCspDirectives(
  ctor: { prototype: object },
  method: string,
): CspDirectives | null {
  const methodDirectives = Reflect.getMetadata(
    CSP_DIRECTIVES_METADATA,
    ctor.prototype,
    method,
  ) as CspDirectives | undefined;
  const classDirectives = Reflect.getMetadata(CSP_DIRECTIVES_METADATA, ctor) as
    CspDirectives | undefined;
  if (!classDirectives && !methodDirectives) {
    return null; // aucune @Csp → 0 coût
  }
  return Object.freeze(mergeCspDirectives(classDirectives, methodDirectives));
}

/**
 * P6.8 — Résout la config `@Idempotent` figée d'une action (méthode prime sur
 * classe, comme `@UseSession`), ou `null` si non décorée. `@Idempotent()` pose
 * `{ required: true }` explicite → la précédence méthode > classe est non ambiguë
 * (une méthode `@Idempotent()` force le mode strict même sous une classe souple).
 * Lecture `Reflect` faite UNE fois (via {@link resolveActionMeta} mémoïsé).
 */
function computeIdempotent(
  ctor: { prototype: object },
  method: string,
): IdempotentMeta | null {
  const methodMeta = Reflect.getMetadata(
    IDEMPOTENT_METADATA,
    ctor.prototype,
    method,
  ) as IdempotentMeta | undefined;
  const classMeta = Reflect.getMetadata(IDEMPOTENT_METADATA, ctor) as
    IdempotentMeta | undefined;
  if (methodMeta === undefined && classMeta === undefined) {
    return null; // action non idempotentée → 0 coût
  }
  return Object.freeze({
    required: methodMeta?.required ?? classMeta?.required ?? true,
  });
}

function computeActionMeta(
  ctor?: { prototype: object } | null,
  method?: string,
): RouteActionMeta {
  if (!ctor || !method) {
    return EMPTY_ACTION_META;
  }
  const proto = ctor.prototype;
  const redirect = Reflect.getMetadata(REDIRECT_METADATA, proto, method) as
    RedirectMeta | undefined;
  const httpCode = Reflect.getMetadata(HTTP_CODE_METADATA, proto, method) as
    number | undefined;
  const headers = Reflect.getMetadata(HEADERS_METADATA, proto, method) as
    Record<string, string> | undefined;
  return {
    paramsMeta: getParamArgsMeta(proto, method),
    schema: getRouteSchema(proto, method),
    bodyStream:
      Reflect.getMetadata(BODY_STREAM_METADATA, proto, method) === true,
    redirectMeta: redirect ?? null,
    httpCode: httpCode ?? null,
    headerEntries: headers ? Object.entries(headers) : null,
    sessionIntent: resolveSessionIntent(ctor as ControllerConstructor, method),
    security: computeSecurityRequirement(ctor, method),
    authentication: computeAuthenticationRequirement(ctor, method),
    cspDirectives: computeCspDirectives(ctor, method),
    // CSRF : marqueur méthode OU classe (true dès qu'un des deux le pose).
    csrfProtect:
      Reflect.getMetadata(CSRF_PROTECT_METADATA, proto, method) === true ||
      Reflect.getMetadata(CSRF_PROTECT_METADATA, ctor) === true,
    csrfExempt:
      Reflect.getMetadata(CSRF_EXEMPT_METADATA, proto, method) === true ||
      Reflect.getMetadata(CSRF_EXEMPT_METADATA, ctor) === true,
    idempotent: computeIdempotent(ctor, method),
  };
}

/**
 * L'action d'une route porte-t-elle sa PROPRE garde — `@IsGranted`,
 * `@RequireScope` ou `@RequireAuthentication`, de classe ou de méthode ?
 *
 * Lecture `Reflect` sans mémo : appelée au démarrage seulement, elle ne pose
 * pas `route.actionMeta` (posé à la première requête, après le hash de route).
 * Lu par `@nodefony/realtime` : un contrôleur dont la porte WebSocket a un
 * vigile de plus que sa zone ne partage pas sa socket (ADR-0022 §11).
 *
 * @param routeDef - la route (contrôleur et méthode).
 * @returns `true` si la route est gardée au-delà de sa zone.
 */
export function routeHasOwnGuard(routeDef: {
  controller?: { prototype: object } | null | undefined;
  classMethod?: string | undefined;
}): boolean {
  const meta = computeActionMeta(routeDef.controller, routeDef.classMethod);
  return meta.security !== null || meta.authentication !== null;
}

/**
 * P5 — Metadata d'action d'une route, **mémoïsées au 1er hit** sur
 * `route.actionMeta` (pattern frère de {@link routeExpectsBodyStream}) :
 * `undefined` = pas encore résolu → 1 lecture `Reflect` par route pour la vie
 * du process, O(1) ensuite. Sort `Reflect.getMetadata` (~6 appels/req) du hot
 * path `match`/`executeAction`. Posé APRÈS `generateId()` (1ʳᵉ requête) → le
 * hash de route et l'introspection Studio restent stables. Typage structurel
 * (pas d'import `Route` → 0 cycle).
 */
function resolveActionMeta(routeDef: {
  controller?: { prototype: object } | null | undefined;
  classMethod?: string | undefined;
  actionMeta?: RouteActionMeta | undefined;
}): RouteActionMeta {
  routeDef.actionMeta ??= computeActionMeta(
    routeDef.controller,
    routeDef.classMethod,
  );
  return routeDef.actionMeta;
}

export {
  route,
  controller,
  controllers,
  Get,
  Post,
  Put,
  Delete,
  Patch,
  Options,
  Head,
  All,
  Domain,
  BypassFirewall,
  IsGranted,
  RequireScope,
  RequireAuthentication,
  Anonymous,
  Csp,
  CsrfProtect,
  CsrfExempt,
  Idempotent,
  CurrentUser,
  Scope,
  UseSession,
  resolveSessionIntent,
  HttpCode,
  Header,
  Redirect,
  Param,
  Body,
  Query,
  Headers,
  Cookie,
  Session,
  Req,
  Res,
  UploadedFile,
  UploadedFiles,
  resolveParamArg,
  buildParamArgs,
  routeExpectsBodyStream,
  computeActionMeta,
  resolveActionMeta,
  extractActionScopes,
  applyDeclaredRouteOptions,
  getReservedActionNames,
};

// ── @RequireAuthentication — connexion récente et moyens exigés ─────────────

// Authentification exigée par action (@RequireAuthentication) — âge maximal de
// la connexion et moyens employés (RFC 8176). Axe DISTINCT de l'autorisation :
// il ne dit pas QUI a le droit, mais COMMENT et QUAND la session a été ouverte.
const AUTHENTICATION_REQUIREMENT_METADATA = "nodefony:security:authentication";

/** Options de {@link RequireAuthentication}. */
export interface IRequireAuthenticationOptions {
  /** Âge maximal de la connexion, en secondes. Omis = aucune limite d'âge. */
  readonly maxAge?: number;
  /**
   * Moyens d'authentification EXIGÉS, tous présents (RFC 8176) : `"pwd"` mot
   * de passe, `"otp"` code à usage unique, `"pop"` clé d'accès. Omis = aucun.
   */
  readonly amr?: readonly string[];
}

/**
 * Exigence d'authentification **figée** d'une action — fusion classe + méthode
 * au plus strict (âge le plus court, moyens réunis), calculée UNE fois par
 * route. Objet partagé entre requêtes : ne jamais muter.
 */
export interface IAuthenticationRequirement {
  /** Âge maximal en secondes, `null` = sans limite. */
  readonly maxAge: number | null;
  /** Moyens exigés, tous présents. */
  readonly amr: readonly string[];
}

/**
 * Exige une connexion RÉCENTE et/ou faite avec certains moyens pour l'action
 * (décorateur de méthode) ou tout le contrôleur (décorateur de classe).
 *
 * - `@RequireAuthentication({ maxAge: 300 })` — connexion de moins de 5 minutes.
 * - `@RequireAuthentication({ amr: ["otp"] })` — second facteur exigé.
 * - les deux se combinent ; classe + méthode fusionnent au plus strict.
 *
 * Lit ce que la session a retenu à son ouverture (`readSessionAuthentication`,
 * ADR-0015) et s'évalue dans le `Resolver` APRÈS `@IsGranted` : un rôle absent
 * reste un 403 définitif, une connexion trop ancienne ou trop faible devient un
 * **401** dont le `WWW-Authenticate` porte
 * `error="insufficient_user_authentication"` (RFC 9470) — le client sait qu'il
 * doit redemander une connexion, pas que l'accès lui est fermé. Une session qui
 * ne porte pas ces métadonnées est refusée, jamais acceptée.
 *
 * @param options - âge maximal et moyens exigés.
 * @throws TypeError si `maxAge` n'est pas un entier positif ou si un moyen est vide.
 */
function RequireAuthentication(options: IRequireAuthenticationOptions = {}) {
  const { maxAge, amr = [] } = options;
  if (maxAge !== undefined && (!Number.isInteger(maxAge) || maxAge <= 0)) {
    throw new TypeError(
      `@RequireAuthentication : maxAge doit être un entier de secondes > 0, reçu ${String(maxAge)}`,
    );
  }
  if (amr.some((m) => typeof m !== "string" || m.length === 0)) {
    throw new TypeError(
      "@RequireAuthentication : chaque moyen de `amr` est une chaîne non vide (RFC 8176 : pwd, otp, pop)",
    );
  }
  const requirement: IAuthenticationRequirement = Object.freeze({
    maxAge: maxAge ?? null,
    amr: Object.freeze([...amr]),
  });
  // Dual classe+méthode (idiome `any` du module, cf @IsGranted).
  return function (
    target: object,
    propertyKey?: string,
    descriptor?: PropertyDescriptor,
  ): any {
    if (propertyKey === undefined) {
      Reflect.defineMetadata(
        AUTHENTICATION_REQUIREMENT_METADATA,
        requirement,
        target,
      );
      return target;
    }
    Reflect.defineMetadata(
      AUTHENTICATION_REQUIREMENT_METADATA,
      requirement,
      target,
      propertyKey,
    );
    return descriptor;
  };
}

/** Une métadonnée lue par `Reflect` qui a bien la forme d'une exigence, sinon `undefined`. */
function asAuthenticationRequirement(
  value: unknown,
): IAuthenticationRequirement | undefined {
  return typeof value === "object" &&
    value !== null &&
    "maxAge" in value &&
    "amr" in value &&
    (value.maxAge === null || typeof value.maxAge === "number") &&
    Array.isArray(value.amr)
    ? {
        maxAge: value.maxAge,
        amr: value.amr.filter((m) => typeof m === "string"),
      }
    : undefined;
}

/**
 * Fusionne les `@RequireAuthentication` de classe et de méthode au plus strict,
 * ou `null` si aucune — `@Anonymous` (méthode) rend l'action publique.
 */
function computeAuthenticationRequirement(
  ctor: { prototype: object },
  method: string,
): IAuthenticationRequirement | null {
  if (Reflect.getMetadata(SECURITY_ANONYMOUS_METADATA, ctor, method) === true) {
    return null;
  }
  const onMethod = asAuthenticationRequirement(
    Reflect.getMetadata(
      AUTHENTICATION_REQUIREMENT_METADATA,
      ctor.prototype,
      method,
    ),
  );
  const onClass =
    Reflect.getMetadata(SECURITY_ANONYMOUS_METADATA, ctor) === true
      ? undefined
      : asAuthenticationRequirement(
          Reflect.getMetadata(AUTHENTICATION_REQUIREMENT_METADATA, ctor),
        );
  if (onMethod === undefined) return onClass ?? null;
  if (onClass === undefined) return onMethod;
  const ages = [onClass.maxAge, onMethod.maxAge].filter(
    (age): age is number => age !== null,
  );
  return Object.freeze({
    maxAge: ages.length > 0 ? Math.min(...ages) : null,
    amr: Object.freeze([...new Set([...onClass.amr, ...onMethod.amr])]),
  });
}

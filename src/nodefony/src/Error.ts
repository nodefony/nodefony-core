/* eslint-disable @typescript-eslint/no-explicit-any */
import { constructorName } from "./runtime/constructorName";
import assert from "node:assert";
import { Nodefony } from "./Nodefony";
import { typeOf } from "./Tools";

import { STATUS_CODES } from "node:http";
import { inspect } from "node:util";
import clc from "./colors";

// Champs ajoutés par Nodefony au type global `Error` de TOUTE application qui
// l'installe. Ils sont DÉPRÉCIÉS et seront retirés en 11.0.0 : ils font compiler
// `err.code` sur n'importe quelle erreur, sans rien vérifier. Le lint
// (`typescript/no-deprecated`) refuse toute lecture qui passe encore par eux ;
// lire ces champs à travers un type qui les déclare (`NodeJS.ErrnoException`
// quand Node la fournit — une `Error` attrapée ne s'y affecte pas, `errno`
// diverge —, une classe qui étend `nodefonyError`, ou un type qui n'étend PAS
// `Error`). Une redéclaration hérite de la dépréciation quand SA documentation
// ne porte aucune balise TSDoc (héritage de la documentation par TypeScript) :
// toute redéclaration de ces champs porte donc une balise `@remarks`, et
// `NodeJS.ErrnoException` est redéclarée ci-dessous pour la même raison —
// `assert.AssertionError`, classe de `@types/node`, ne se rattrape pas ainsi.
// Une garde `"code" in err` ne suffit
// PAS tant que ce bloc existe : la lecture se résout encore sur le champ
// déprécié. Le message de dépréciation est le même partout : il nomme
// le geste, que l'éditeur affiche au survol.
declare global {
  interface Error {
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly errno?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), sur la
     * `NodeJS.ErrnoException` que Node fournit déjà (rappel `node:fs`) — une `Error` attrapée ne
     * s'y affecte pas —, ou le déclarer sur une classe qui étend `nodefonyError`.
     */
    errno?: string | number | undefined;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly bytesParsed?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), ou le déclarer sur une
     * classe qui étend `nodefonyError`.
     */
    bytesParsed?: number | undefined;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly errors?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), ou le déclarer sur une
     * classe qui étend `nodefonyError`.
     */
    errors?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : lire la cause
     * standard `err.cause`, ou déclarer le champ sur une classe qui étend `nodefonyError`.
     */
    parent?: Error;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly actual?: unknown }`), ou le déclarer sur une classe
     * qui étend `nodefonyError` — celle de `assert.AssertionError` en hérite (sans balise TSDoc).
     */
    actual?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly expected?: unknown }`), ou le déclarer sur une classe
     * qui étend `nodefonyError` — celle de `assert.AssertionError` en hérite (sans balise TSDoc).
     */
    expected?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly operator?: unknown }`), ou le déclarer sur une classe
     * qui étend `nodefonyError` — celle de `assert.AssertionError` en hérite (sans balise TSDoc).
     */
    operator?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly syscall?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), sur la
     * `NodeJS.ErrnoException` que Node fournit déjà (rappel `node:fs`) — une `Error` attrapée ne
     * s'y affecte pas —, ou le déclarer sur une classe qui étend `nodefonyError`.
     */
    syscall?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly address?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), ou le déclarer sur une
     * classe qui étend `nodefonyError`.
     */
    address?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly port?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), ou le déclarer sur une
     * classe qui étend `nodefonyError`.
     */
    port?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly rawPacket?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), ou le déclarer sur une
     * classe qui étend `nodefonyError`.
     */
    rawPacket?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly fields?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), ou le déclarer sur une
     * classe qui étend `nodefonyError`.
     */
    fields?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui le redéclare — `ICodedError` de `nodefony` (une redéclaration SANS balise TSDoc hérite de la dépréciation) —, sur la
     * `NodeJS.ErrnoException` que Node fournit déjà (rappel `node:fs`) — une `Error` attrapée ne
     * s'y affecte pas —, ou le déclarer sur une classe qui étend `nodefonyError`.
     */
    code?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly index?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), ou le déclarer sur une
     * classe qui étend `nodefonyError`.
     */
    index?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly value?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), ou le déclarer sur une
     * classe qui étend `nodefonyError`.
     */
    value?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly table?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), ou le déclarer sur une
     * classe qui étend `nodefonyError`.
     */
    table?: any;
    /**
     * @deprecated Ajouté par Nodefony à toute `Error`, retiré en 11.0.0 : le lire à travers un
     * type qui n'étend pas `Error` (`{ readonly constraint?: unknown }` — une redéclaration SANS balise TSDoc hérite de la dépréciation), ou le déclarer sur une
     * classe qui étend `nodefonyError`.
     */
    constraint?: any;
  }

  // Redéclarés À L'IDENTIQUE de `@types/node` (une fusion exige le même type),
  // pour leur seule balise TSDoc : sans elle, `err.code` d'une erreur système
  // hériterait du `@deprecated` posé sur `Error` et serait barré dans toute
  // application qui lit une `NodeJS.ErrnoException` — le geste même que le
  // message de dépréciation recommande.
  namespace NodeJS {
    interface ErrnoException {
      /**
       * Numéro d'erreur système (négatif, propre à la plateforme).
       *
       * @remarks Champ de Node, pas le champ déprécié que Nodefony ajoute à toute `Error` :
       * cette balise empêche la redéclaration d'en hériter la dépréciation.
       */
      errno?: number;
      /**
       * Code d'erreur système (`ENOENT`, `EADDRINUSE`…).
       *
       * @remarks Champ de Node, pas le champ déprécié que Nodefony ajoute à toute `Error` :
       * cette balise empêche la redéclaration d'en hériter la dépréciation.
       */
      code?: string;
      /**
       * Appel système en échec (`open`, `listen`…).
       *
       * @remarks Champ de Node, pas le champ déprécié que Nodefony ajoute à toute `Error` :
       * cette balise empêche la redéclaration d'en hériter la dépréciation.
       */
      syscall?: string;
    }
  }
}

/**
 * Une erreur qui PEUT porter un `code` — système (`ENOENT`), statut HTTP
 * (`426`), code d'un pilote ou d'une bibliothèque — lu sans en présumer le type.
 *
 * Une `Error` s'y affecte sans conversion (`const coded: ICodedError = error`) :
 * c'est la voie pour lire `code` sur une erreur dont on ne connaît pas la classe,
 * sans passer par le champ que Nodefony ajoute au type global `Error`, déprécié
 * et retiré en 11.0.0. Une seule définition, que les paquets importent : une
 * copie sans balise TSDoc hériterait de la dépréciation.
 */
export interface ICodedError extends Error {
  /**
   * Code porté par l'erreur, s'il y en a un — à rétrécir avant usage.
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  code?: unknown;
}

/**
 * Ce qu'une erreur NATIVE peut porter selon sa source : appel système
 * (`errno`, `code`, `syscall`), réseau (`address`, `port`), analyseur HTTP
 * (`bytesParsed`, `rawPacket`), assertion (`actual`, `expected`, `operator`).
 * Tous optionnels : une `Error` s'y affecte sans
 * conversion, et chaque lecture rend un type qui dit que le champ peut manquer.
 * Redéclarés ici pour ne plus passer par les champs dépréciés du type global.
 */
export interface INativeErrorFields extends ICodedError {
  /**
   * Numéro d'erreur système.
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  errno?: string | number | undefined;
  /**
   * Appel système en échec.
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  syscall?: unknown;
  /**
   * Adresse réseau en cause.
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  address?: unknown;
  /**
   * Port réseau en cause.
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  port?: unknown;
  /**
   * Octets lus avant l'échec de l'analyseur HTTP.
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  bytesParsed?: number | undefined;
  /**
   * Paquet brut refusé par l'analyseur HTTP.
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  rawPacket?: unknown;
  /**
   * Valeur obtenue (assertion).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  actual?: unknown;
  /**
   * Valeur attendue (assertion).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  expected?: unknown;
  /**
   * Opérateur de comparaison (assertion).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  operator?: unknown;
}

type JsonDescriptor = {
  configurable?: boolean;
  enumerable?: boolean;
  value?: () => Record<string, unknown>;
  writable?: boolean;
};

const json: JsonDescriptor = {
  configurable: true,
  writable: true,
  value() {
    const alt: Record<string, unknown> = {};
    const storeKey = function (this: Record<string, unknown>, key: string) {
      alt[key] = this[key];
    };
    Object.getOwnPropertyNames(this).forEach(storeKey, this);
    return alt;
  },
};

// oxlint-disable-next-line no-extend-native -- extension DÉLIBÉRÉE : toute erreur, y compris celles levées par Node ou une dépendance, doit être sérialisable par le syslog ; non-énumérable, donc invisible d'un `for...in`
Object.defineProperty(Error.prototype, "toJSON", json);

const exclude = {
  context: true,
  resolver: true,
  container: true,
  secure: true,
};
const jsonNodefony: JsonDescriptor = {
  configurable: true,
  writable: true,
  value() {
    const alt: Record<string, unknown> = {};
    const storeKey = function (this: Record<string, unknown>, key: string) {
      if (key in exclude) {
        return;
      }
      alt[key] = this[key];
    };
    Object.getOwnPropertyNames(this).forEach(storeKey, this);
    return alt;
  },
};

/**
 * Adapter d'erreurs d'une bibliothèque tierce (driver ORM, client externe…).
 *
 * Permet au core de **reconnaître** (`isError`) et **formater** (`errorToString`)
 * une famille d'erreurs sans dépendre de la bibliothèque : le module tiers fournit
 * l'implémentation et s'enregistre via {@link registerErrorAdapter}. Le core reste
 * agnostique — il ne nomme aucun driver.
 */
export interface IErrorAdapter {
  /** Vrai si l'erreur relève de la famille gérée par cet adapter. */
  isError(e: Error): boolean;
  /** Formate l'erreur en message lisible. */
  errorToString(e: unknown): string;
}

// Registre lazy des adapters d'erreurs tiers (clé = nom du module, ex. "mongoose").
// `null` tant qu'aucun adapter n'est enregistré → zéro allocation au boot (le core
// n'alloue pas « au cas où »). Itéré uniquement quand une `Error` est classifiée.
let _errorAdapters: Map<string, IErrorAdapter> | null = null;

/**
 * Enregistre un adapter d'erreurs tiers sous une clé (ex. le nom du driver ORM
 * `"mongoose"`). Inversion de dépendance : le module s'enregistre lui-même à son
 * boot, le core ne connaît aucune bibliothèque. `null` retire l'adapter (teardown,
 * tests).
 *
 * @param name - clé unique de l'adapter (nom du module/driver).
 * @param adapter - implémentation `{ isError, errorToString }`, ou `null` pour retirer.
 */
export function registerErrorAdapter(
  name: string,
  adapter: IErrorAdapter | null,
): void {
  if (adapter === null) {
    _errorAdapters?.delete(name);
    return;
  }
  _errorAdapters ??= new Map();
  _errorAdapters.set(name, adapter);
}

/**
 * Premier adapter dont relève l'erreur, ou `null`. Gratuit tant qu'aucun adapter
 * n'est enregistré (registre `null`). Un adapter qui throw est ignoré — il ne doit
 * jamais casser la classification d'une erreur.
 */
const findErrorAdapter = function (error: Error): IErrorAdapter | null {
  if (_errorAdapters === null) {
    return null;
  }
  for (const adapter of _errorAdapters.values()) {
    try {
      if (adapter.isError(error)) {
        return adapter;
      }
    } catch {
      /* un adapter défaillant ne doit pas casser la détection */
    }
  }
  return null;
};

/**
 * Erreur Nodefony — wrapper riche autour de `Error` natif qui ajoute :
 * - Un `code` numérique (HTTP status ou code custom — pas un string).
 * - Un `errorType` détecté automatiquement (TypeError, SystemError,
 *   AssertionError, OrmError, ClientError, etc.).
 * - Une sérialisation `toJSON()` filtrée qui exclut `context`, `resolver`,
 *   `container`, `secure` (références circulaires).
 * - Un `toString()` coloré (cli-color) qui adapte le format selon
 *   l'environnement (production = message court ; dev = champs détaillés).
 *
 * @example Wrap d'une erreur existante
 * ```ts
 * try { ... } catch (e) { throw new nodefonyError(e, 500); }
 * ```
 *
 * @example Erreur custom
 * ```ts
 * throw new nodefonyError("user not found", 404);
 * ```
 *
 * @remarks Les erreurs de bibliothèques tierces (drivers ORM…) sont reconnues
 *   et formatées via un adapter injecté par `registerErrorAdapter` — le core
 *   reste découplé des modules. Sans adapter enregistré, l'erreur retombe sur la
 *   classification générique.
 */
class nodefonyError extends Error {
  /**
   * Statut HTTP ou code applicatif numérique, `null` s'il n'y en a pas.
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  public override code: number | null;
  public error?: Error;
  public errorType: string;
  // Champs copiés de l'erreur source par `getType` selon sa famille, et rendus
  // par `toString`. Déclarés sur la classe — et non hérités du type global
  // `Error`, déprécié — pour rester lisibles sans garde sur un `nodefonyError`.
  // `override` tant que le type global les porte : à retirer avec lui (11.0.0).
  /**
   * Numéro d'erreur système (`SystemError`).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  public override errno?: string | number | undefined;
  /**
   * Appel système en échec (`SystemError`).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  public override syscall?: unknown;
  /**
   * Adresse réseau en cause (`SystemError`).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  public override address?: unknown;
  /**
   * Port réseau en cause (`SystemError`).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  public override port?: unknown;
  /**
   * Valeur obtenue (`AssertionError`).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  public override actual?: unknown;
  /**
   * Valeur attendue (`AssertionError`).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  public override expected?: unknown;
  /**
   * Opérateur de comparaison (`AssertionError`).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  public override operator?: unknown;
  /**
   * Octets lus avant l'échec de l'analyseur HTTP (`ClientError`).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  public override bytesParsed?: number | undefined;
  /**
   * Paquet brut refusé par l'analyseur HTTP (`ClientError`).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf le bloc `declare global`).
   */
  public override rawPacket?: unknown;
  /** Adapter d'erreur tiers résolu (erreur ORM…) quand `errorType === "OrmError"`. */
  #errorAdapter: IErrorAdapter | null = null;
  //public actual : string
  [key: string]: any;

  /**
   * Sérialisation JSON filtrée — POSÉE sur le prototype plus bas
   * (`Object.defineProperty(nodefonyError.prototype, "toJSON", …)`), donc
   * déclarée ici sans initialiseur (`declare` : aucun code émis).
   *
   * Sur `Error`, la même méthode est déclarée **optionnelle** : elle
   * n'appartient pas au type standard, et l'imposer rendrait incompilable toute
   * classe tierce qui écrit `implements Error` (cf `types/globals.ts`). Sur
   * `nodefonyError`, elle est CERTAINE — c'est la classe qui la garantit.
   */
  declare toJSON: () => Record<string, any>;

  /**
   * @param message - string ou `Error` natif à wrapper. Si Error, ses champs
   *   (message, code, stack) sont copiés ; le type est détecté.
   * @param errorCode - statut HTTP ou code custom (utilisé par HttpError pour le
   *   status code de la réponse). Nommé autrement que `code` : un paramètre de
   *   constructeur hérite de la documentation du membre homonyme de `Error`, déprécié.
   */
  constructor(message?: string | Error, errorCode?: number) {
    if (message instanceof Error) {
      super(message.message);
    } else {
      super(message);
    }
    this.name = this.constructor.name;
    this.code = null;
    this.errorType = this.name;
    if (errorCode) {
      this.code = errorCode;
    }
    if (message) {
      this.parseMessage(message);
    }
  }

  /**
   * Type guard — vérifie qu'une valeur est une instance d'`Error`.
   *
   * Override de la méthode native ajoutée par TS 6 ; conserve la signature
   * pour rester compatible avec les consommateurs qui utilisent `Error.isError`.
   *
   * @param error - valeur inconnue à tester.
   * @returns `true` si `error instanceof Error`.
   */
  static override isError(error: unknown): error is Error {
    return error instanceof Error;
  }

  /**
   * Détecte la catégorie d'une erreur (TypeError, SystemError, OrmError, etc.).
   *
   * Utilisée par `getType()` pour peupler `errorType` et copier les champs
   * spécifiques au type (errno, syscall, bytesParsed, etc.).
   *
   * @param error - instance d'`Error` à classifier.
   * @returns nom de la catégorie ou `false` si pas une `Error`.
   */
  static detectType(error: Error): string | false {
    // Chaîne de `if` (et non `switch (true)`) : même ordre, même premier gagnant.
    if (error instanceof ReferenceError) return "ReferenceError";
    if (error instanceof TypeError) return "TypeError";
    if (error instanceof SyntaxError) return "SyntaxError";
    if (error instanceof assert.AssertionError) return "AssertionError";
    if (findErrorAdapter(error) !== null) return "OrmError";
    if (error instanceof Error) {
      const native: INativeErrorFields = error;
      if (native.errno) {
        return "SystemError";
      }
      if (native.bytesParsed) {
        return "ClientError";
      }
      try {
        return error.constructor.name || "Error";
      } catch (e) {
        return "Error";
      }
    }
    return false;
  }

  /**
   * Détecte le type d'erreur et copie ses champs spécifiques sur `this`.
   *
   * Côté SystemError → `errno/syscall/address/port` ; AssertionError →
   * `actual/expected/operator` ; ClientError → `bytesParsed/rawPacket`, etc.
   *
   * @param error - erreur source à analyser.
   * @returns nom de la catégorie (jamais `false` — fallback `error.constructor.name` ou `"Error"`).
   */
  getType(error: Error): string {
    const errorType = nodefonyError.detectType(error);
    const native: INativeErrorFields = error;
    if (errorType) {
      switch (errorType) {
        case "TypeError":
        case "ReferenceError":
        case "SyntaxError":
          return errorType;
        case "AssertionError":
          // Celle de `node:assert`, mais aussi toute classe NOMMÉE ainsi
          // (`detectType` lit `constructor.name`) : celle de chai, par
          // exemple. Les trois champs se lisent donc sans `instanceof`.
          this.actual = native.actual;
          this.expected = native.expected;
          this.operator = native.operator;
          return errorType;
        case "SystemError":
          this.errno = native.errno;
          this.syscall = native.syscall;
          this.address = native.address;
          this.port = native.port;
          if (error.stack !== undefined) this.stack = error.stack;
          return errorType;
        case "ClientError":
          this.bytesParsed = native.bytesParsed;
          this.rawPacket = native.rawPacket;
          return errorType;
        case "OrmError":
          // Mémorise l'adapter résolu (sur l'erreur native originale) pour que
          // `toString()` délègue son rendu sans re-détecter sur le wrapper.
          this.#errorAdapter = findErrorAdapter(error);
          return errorType;
        default:
          return error.constructor.name;
      }
    }
    // `parseMessage` y passe n'importe quelle valeur, `null` compris.
    return constructorName(error) ?? "Error";
  }

  /**
   * Sérialise l'erreur en string coloré (cli-color) selon `errorType` et l'environnement.
   *
   * En **production**, retourne un message court (type + message) ; sinon, formatage
   * détaillé multi-lignes. Ajoute la stack si `kernel.debug` est actif.
   *
   * ⚠️ La garde compare à `"production"` **en toutes lettres**. Elle a longtemps
   * comparé à `"prod"` — jamais vraie : `Kernel.setEnv()` réduit toujours
   * l'environnement à `"development" | "production"` (`resolveRuntimeEnv`), même
   * quand l'utilisateur a écrit `prod`. Le format court n'était donc jamais rendu.
   *
   * @returns string formatée prête pour `console.log` ou syslog.
   */
  override toString(): string {
    let err = "";
    switch (this.errorType) {
      case "Error":
        if (Nodefony.getKernel()?.environment === "production") {
          return err;
        }
        err = `${clc.blue("Name :")} ${this.name}
        ${clc.blue("Type :")} ${this.errorType}
        ${clc.red("Code :")} ${this.code}
        ${clc.red("Message :")} ${this.message}`;
        break;
      case "SystemError":
        if (Nodefony.getKernel()?.environment === "production") {
          return ` ${clc.blue("Type :")} ${this.errorType} ${clc.red(
            this.message,
          )}`;
        }
        err = `${clc.blue("Name :")} ${this.name}
      ${clc.blue("Type :")} ${this.errorType}
      ${clc.red("Message :")} ${this.message}
      ${clc.red("Ernno :")} ${this.errno}
      ${clc.blue("Syscall :")} ${String(this.syscall)}
      ${clc.blue("Address :")} ${String(this.address)}
      ${clc.blue("Port :")} ${String(this.port)}`;
        break;
      case "AssertionError":
        if (Nodefony.getKernel()?.environment === "production") {
          return ` ${clc.blue("Type :")} ${this.errorType} ${clc.red(
            this.message,
          )}`;
        }
        err = `${clc.blue("Name :")} ${this.name}
      ${clc.blue("Type :")} ${this.errorType}
      ${clc.red("Code :")} ${this.code}
      ${clc.red("Message :")} ${this.message}
      ${clc.white("Actual :")} ${String(this.actual)}
      ${clc.white("Expected :")} ${String(this.expected)}
      ${clc.white("Operator :")} ${String(this.operator)}`;
        break;
      case "ClientError":
        if (Nodefony.getKernel()?.environment === "production") {
          return ` ${clc.blue("Type :")} ${this.errorType} ${clc.red(
            this.message,
          )}`;
        }
        err = `${clc.blue("Name :")} ${this.name}
      ${clc.blue("Type :")} ${this.errorType}
      ${clc.red("Code :")} ${this.code}
      ${clc.red("Message :")} ${this.message}
      ${clc.white("BytesParsed :")} ${this.bytesParsed}
      ${clc.white("RawPacket :")} ${String(this.rawPacket)}`;
        break;
      case "OrmError":
        return this.#errorAdapter?.errorToString(this) ?? this.message;
      default:
        if (Nodefony.getKernel()?.environment === "production") {
          return ` ${clc.blue("Type :")} ${this.errorType} ${clc.red(
            this.message,
          )}`;
        }
        err = `${clc.blue("Name :")} ${this.name}
        ${clc.blue("Type :")} ${this.errorType}
        ${clc.red("Message :")} ${this.message}`;
        break;
    }
    if (Nodefony.getKernel()?.debug) {
      err += `
        ${clc.green("Stack :")} ${this.stack}`;
    }
    return err;
  }

  /**
   * Parse l'argument du constructeur et hydrate les champs (`message`, `code`, `stack`).
   *
   * Trois cas : `Error` natif (copie message/code/stack), `object` (extrait
   * `status/code/message` + capture stack), autre (fallback `getDefaultMessage`).
   *
   * @param message - string, `Error`, ou objet quelconque à interpréter.
   */
  parseMessage(message: unknown) {
    // Un TEXTE — le cas des verdicts du framework (`new HttpError("Not Found",
    // 404)`) — n'a rien à classifier : aucun champ à copier, aucun adapter
    // d'erreur tiers à interroger. Même verdict que la voie générale
    // (`constructorName` → « String ») et même repli sur le message par défaut,
    // sans la parcourir : quatre `instanceof`, un appel par adapter enregistré
    // et `typeOf`, à chaque 404.
    if (typeof message === "string") {
      this.errorType = "String";
      this.getDefaultMessage();
      return;
    }
    // `getType` ne lit que des champs optionnels : toute valeur y est admise.
    this.errorType = this.getType(message as Error);
    // `code` reste typé `number | null` (contrat historique) mais reçoit tel
    // quel le code de la source, qui peut être une chaîne (`"ENOENT"`).
    switch (typeOf(message)) {
      case "Error": {
        const err: INativeErrorFields = message as Error;
        this.message = err.message;
        if (err.code) {
          this.code = err.code as number;
        }
        if (err.stack !== undefined) this.stack = err.stack;
        break;
      }
      case "object": {
        const obj = message as {
          status?: unknown;
          code?: unknown;
          message?: unknown;
        };
        // Capturing stack trace, excluding constructor call from it.
        Error.captureStackTrace(obj, this.constructor);
        if (obj.status) {
          this.code = obj.status as number;
        }
        if (obj.code) {
          this.code = obj.code as number;
        }
        try {
          if (obj.message) {
            this.message = obj.message as string;
          } else {
            // this.message = JSON.stringify(message);
            this.message = inspect(obj, { depth: 0 });
          }
        } catch (e) {
          this.error = e as Error;
        }
        break;
      }
      case null:
      default:
        this.getDefaultMessage();
    }
  }

  /**
   * Renseigne `this.message` à partir du `code` HTTP via `STATUS_CODES`.
   *
   * Fallback quand aucun message n'est fourni mais qu'un code est connu —
   * ex : `new nodefonyError(undefined, 404)` → message `"Not Found"`.
   */
  getDefaultMessage() {
    if (!this.message && this.code) {
      const str = this.code.toString();
      if (str in STATUS_CODES) {
        this.message = STATUS_CODES[str] || "";
      }
    }
  }

  /**
   * Affiche l'erreur formatée sur `console.log` (raccourci de `toString()`).
   *
   * @returns `undefined` — `console.log` ne retourne rien.
   */
  logger() {
    console.log(this.toString());
  }
}

Object.defineProperty(nodefonyError.prototype, "toJSON", jsonNodefony);

export default nodefonyError;

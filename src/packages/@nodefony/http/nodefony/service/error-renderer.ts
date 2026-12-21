/// <reference types="node" />
import type {
  IErrorRenderer,
  IErrorHttpResult,
  IErrorWebsocketResult,
  IErrorHint,
  IErrorDescription,
} from "../interfaces/IErrorRenderer";
import type { IHttpContext, IWebsocketContext } from "../interfaces/IContext";
import HttpError, { serializeHttpError } from "../src/errors/httpError";
import { toWsCloseCode } from "../src/context/websocket/WebsocketContext";
import { Nodefony, nodefonyError } from "nodefony";
import type { ICodedError } from "../src/errors/codedError";

/** Une donnée rejetée par la validation n'est pas une requête malformée : 422, pas 400. */
const VALIDATION_STATUS = 422;

/**
 * Statut d'un conflit d'ÉTAT : la requête est valide, c'est l'état courant du
 * serveur qui la refuse (RFC 9110 §15.5.10). Réécrire une valeur déclarée unique
 * est exactement ce cas — ni 400 (le corps est lisible), ni 422 (le contenu
 * respecte le schéma), ni 500 (rien n'est cassé).
 */
const CONFLICT_STATUS = 409;

/**
 * Codes rendus par les pilotes de base de données quand une écriture viole une
 * contrainte d'UNICITÉ — le seul signal fiable, commun à tous les moteurs.
 *
 * Volontairement restreint aux codes qui ne désignent QUE l'unicité : le
 * `SQLITE_CONSTRAINT` générique couvre aussi NOT NULL, CHECK et les clés
 * étrangères, et le retenir rendrait un 409 là où la vérité est un 422 (ou un
 * 500). Un code inconnu retombe donc sur le comportement d'avant — l'oubli coûte
 * un statut trop pessimiste, jamais un mensonge.
 */
const UNIQUE_VIOLATION_CODES = new Set<string>([
  "SQLITE_CONSTRAINT_UNIQUE", // better-sqlite3 — code étendu
  "SQLITE_CONSTRAINT_PRIMARYKEY",
  "23505", // PostgreSQL — unique_violation
  "ER_DUP_ENTRY", // MySQL / MariaDB
  "1062", // MySQL — errno de ER_DUP_ENTRY
  "11000", // MongoDB — E11000 duplicate key
  "11001", // MongoDB — duplicate key on update
]);

/**
 * Ce qu'un client reçoit sur un doublon.
 *
 * Le message du pilote (« UNIQUE constraint failed: posts.slug ») nomme la table
 * ET la colonne : c'est de la cartographie de schéma offerte à qui frappe la
 * porte. Le détail reste dans la `stack` — journal côté serveur, et corps de
 * réponse hors production.
 */
const UNIQUE_VIOLATION_MESSAGE =
  "Conflict — a resource with these unique values already exists";

/**
 * Ce qu'un client reçoit à la place du détail d'une panne serveur, en production.
 *
 * Le message d'une exception non maîtrisée cite volontiers un chemin de fichier,
 * un nom de table, une requête SQL ou un identifiant interne. Le rendre à un
 * client — a fortiori **anonyme**, un close WS partant avant le firewall —
 * revient à publier de la reconnaissance gratuite.
 */
const OPAQUE_SERVER_ERROR = "Internal Server Error";

/**
 * Le message rendu au client : celui de l'erreur, sauf une panne 5xx en
 * production, qui devient opaque. Un 4xx garde le sien — c'est un message
 * écrit POUR le client (validation, refus de politique), pas une fuite.
 */
const clientMessage = (
  status: number,
  message: string,
  production: boolean,
): string => (production && status >= 500 ? OPAQUE_SERVER_ERROR : message);

/**
 * Clés d'un `HttpError` sérialisé qui décrivent les ENTRAILLES du serveur et ne
 * doivent jamais franchir la frontière en production.
 */
const INTERNAL_ERROR_KEYS: ReadonlySet<string> = new Set([
  "stack",
  "controller",
  "action",
  "bundle",
  "url",
  "pdu",
]);

/**
 * Vrai si le runtime tourne en production — le détail des erreurs reste alors au
 * journal, seul le serveur le voit.
 *
 * ⚠️ La comparaison porte sur `"production"` **en toutes lettres** : `Kernel.setEnv`
 * réduit toujours l'environnement à `"development" | "production"`
 * (`Kernel.resolveRuntimeEnv`). Une garde écrite `=== "prod"` ne se déclenche donc
 * JAMAIS, même si `"prod"` est une valeur acceptée en entrée.
 *
 * Résolu à chaque rendu (pas de cache) : une erreur est déjà un chemin froid, et
 * mémoïser rendrait le masquage insensible à un changement d'environnement entre
 * deux tests — un gate qu'on ne peut plus voir mordre.
 */
const isProduction = (): boolean =>
  Nodefony.getKernel()?.environment === "production";

/** Champ fautif, tel qu'exposé au client dans le corps JSON (`error.fields`). */
export interface IValidationField {
  /** Chemin pointé du champ (`"author.email"`). */
  field: string;
  /** Message lisible. */
  message: string;
  /** Contrôle qui a échoué (`too_small`…) — utile au client pour réagir finement. */
  rule?: string | undefined;
  /**
   * Partie de l'entrée qui porte le champ (`body`, `query`, `params`,
   * `headers`) — présente pour une route à schéma, où deux parties peuvent
   * porter le même nom. `field` reste relatif à sa partie : un formulaire le
   * relie à son champ de saisie sans rien retirer.
   */
  in?: string | undefined;
}

/** Une propriété d'une anomalie de forme inconnue, lue sans rien supposer. */
function readIssueProperty(issue: unknown, key: string): unknown {
  return typeof issue === "object" && issue !== null
    ? Reflect.get(issue, key)
    : undefined;
}

/** Erreurs de validation reconnues : Zod, et celle des routes à schéma (cœur). */
const VALIDATION_ERROR_NAMES: ReadonlySet<string> = new Set([
  "ZodError",
  "SchemaValidationError",
]);

/**
 * Reconnaît une erreur de validation — `ZodError`, ou `SchemaValidationError`
 * d'une route à schéma — et en extrait les champs fautifs.
 *
 * Reconnaissance **structurelle** (`name` + `issues`), pas `instanceof ZodError` :
 * une application peut embarquer sa propre copie de zod (résolutions npm multiples),
 * et `instanceof` échouerait alors en silence — la validation retomberait en 500.
 * Même parti-pris que le duck-typing de `isPromise` dans le framework.
 *
 * Ne coûte rien au chemin nominal : ce code ne tourne que sur une erreur déjà levée.
 *
 * @param error - erreur remontée par le pipeline.
 * @returns les champs fautifs, ou `null` si ce n'est pas une erreur de validation.
 */
export function toValidationFields(error: Error): IValidationField[] | null {
  // Lu en `unknown` : la forme de chaque anomalie se VÉRIFIE, elle ne se suppose pas.
  const issues: unknown = Reflect.get(error, "issues");
  if (!VALIDATION_ERROR_NAMES.has(error.name) || !Array.isArray(issues)) {
    return null;
  }
  return issues.map((issue: unknown) => {
    const path: unknown = readIssueProperty(issue, "path");
    const message: unknown = readIssueProperty(issue, "message");
    const code: unknown = readIssueProperty(issue, "code");
    const part: unknown = readIssueProperty(issue, "in");
    const field: IValidationField = {
      // `String` : une clé `Symbol` ferait lever `join`.
      field: Array.isArray(path) ? path.map(String).join(".") : "",
      message: typeof message === "string" ? message : "invalide",
      rule: typeof code === "string" ? code : undefined,
    };
    // Posé seulement quand l'anomalie le porte : le 422 d'une `ZodError`
    // garde exactement sa forme.
    if (typeof part === "string") field.in = part;
    return field;
  });
}

/**
 * Ce qu'une erreur de pilote (SQL, Mongo, validation) peut porter, lu sans en
 * présumer le type. Redéclaré ici — et non lu par une intersection
 * `Error & { code?: unknown }` — pour ne pas passer par les champs dépréciés du
 * type global `Error` : une `Error` s'y affecte sans conversion.
 */
interface IDriverErrorFields extends ICodedError {
  /**
   * Numéro d'erreur du pilote (MySQL : `1062`…).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf `declare global` du cœur).
   */
  errno?: string | number | undefined;
  kind?: unknown;
  /**
   * Valeur refusée (`CastError` de Mongoose, `ColumnValueError` du kit).
   *
   * @remarks Redéclaré ici, donc non déprécié (cf `declare global` du cœur).
   */
  value?: unknown;
}

/**
 * Le code d'un pilote en texte (`23505`, `ER_DUP_ENTRY`, `11000`), ou `null`
 * quand il n'en porte pas un lisible. Les tables de codes ne contiennent que du
 * texte : un objet rendu en `[object Object]` n'y figurait jamais.
 */
function driverCode(value: unknown): string | null {
  return typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint"
    ? String(value)
    : null;
}

/**
 * Construit l'erreur **422** exposée au client à partir des champs fautifs.
 *
 * Pourquoi 422 et pas 400 : la requête est syntaxiquement correcte (le corps a été
 * parsé) — c'est son **contenu** qui viole le contrat (RFC 9110 §15.5.21). Un 400
 * dirait « corps illisible » et enverrait le client chercher au mauvais endroit.
 *
 * Le message d'origine de zod (un JSON d'anomalies) est remplacé par un résumé
 * lisible ; la **stack d'origine est conservée** (débogage), et `fields` est porté par
 * l'erreur elle-même : `toJSON()` sérialise les propriétés propres, donc le client
 * reçoit `error.fields` et sait QUEL champ corriger — pas seulement que « ça a échoué ».
 */
function toValidationError(
  error: Error,
  fields: IValidationField[],
): nodefonyError {
  const summary = fields
    .map((f) => {
      const where = f.in && f.field ? `${f.in}.${f.field}` : f.in || f.field;
      return where ? `${where}: ${f.message}` : f.message;
    })
    .join(" · ");
  const validation = new nodefonyError(
    `Validation failed — ${summary}`,
    VALIDATION_STATUS,
  );
  if (error.stack !== undefined) validation.stack = error.stack;
  // Propriété PROPRE (`toJSON()` la sérialise), posée sans passer par le champ
  // déprécié du type global `Error`.
  return Object.assign(validation, { fields });
}

/**
 * Vrai si l'erreur — ou l'une de ses causes — est une violation de contrainte
 * d'unicité remontée par un pilote de base de données.
 *
 * **La descente dans `cause` n'est pas un raffinement, c'est la condition pour
 * que ça marche** : Drizzle enveloppe toute erreur de pilote dans un
 * `DrizzleQueryError` dont le `code` vaut `undefined`. Sans elle, une écriture
 * en doublon reste un 500.
 *
 * Reconnaissance par CODE seul, jamais par message : « duplicate key » dans un
 * texte d'erreur est un indice, pas une preuve, et un faux positif déguiserait
 * une panne réelle en conflit — le client réessaierait autrement au lieu
 * d'alerter. Même parti-pris de duck-typing que `toValidationFields`, pour la
 * même raison (l'application peut embarquer sa propre copie du pilote).
 *
 * Ne coûte rien au chemin nominal : ne tourne que sur une erreur déjà levée.
 *
 * @param error - erreur remontée par le pipeline.
 * @returns vrai si un code de violation d'unicité est trouvé dans la chaîne.
 */
function isUniqueViolation(error: Error): boolean {
  let current: unknown = error;
  // Chaîne bornée : un pilote enveloppe une fois (Drizzle), deux au pire. La
  // borne protège aussi d'un `cause` cyclique, qui bouclerait sur un chemin
  // d'erreur — l'endroit exact où l'on ne veut pas d'une seconde panne.
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const candidate: IDriverErrorFields = current;
    const code = driverCode(candidate.code);
    if (
      (code !== null && UNIQUE_VIOLATION_CODES.has(code)) ||
      (candidate.errno !== undefined &&
        UNIQUE_VIOLATION_CODES.has(String(candidate.errno)))
    ) {
      return true;
    }
    current = candidate.cause;
  }
  return false;
}

/**
 * Reconnaît une suppression refusée parce que l'entité est encore RÉFÉRENCÉE
 * (`ReferencedEntityError` de `@nodefony/orm-core`) et rend le nom de l'entité
 * qui la désigne.
 *
 * Reconnaissance **structurelle** (`name` + `referencedBy`), sans importer
 * orm-core : `@nodefony/http` n'en dépend pas, et l'erreur reste une erreur de
 * DONNÉES que chaque surface projette elle-même — ici en 409, un conflit d'état
 * (RFC 9110 §15.5.10) : la requête est valide, c'est l'existence d'un enfant qui
 * la refuse.
 *
 * @param error - erreur remontée par le pipeline.
 * @returns le nom de l'entité référençante, ou `null`.
 */
function referencedByOf(error: Error): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const candidate = current as Error & { referencedBy?: unknown };
    if (
      candidate.name === "ReferencedEntityError" &&
      typeof candidate.referencedBy === "string"
    ) {
      return candidate.referencedBy;
    }
    current = candidate.cause;
  }
  return null;
}

/**
 * Types de colonne dont une valeur mal formée est un IDENTIFIANT mal formé,
 * tel que PostgreSQL le nomme dans son message `22P02`.
 *
 * Restreint aux types qui portent des clés : `22P02` couvre aussi une date ou
 * un JSON illisibles, que le contrat d'entrée rejette avant la base — les
 * retenir ici déguiserait en faute du client une valeur fabriquée par le code.
 */
const IDENTIFIER_COLUMN_TYPES = new Set<string>([
  "uuid",
  "integer",
  "bigint",
  "smallint",
]);

/**
 * Signature figée du message `22P02` de PostgreSQL : le type visé, puis la
 * valeur refusée entre guillemets. Même statut que {@link SQLITE_SCHEMA_PREFIXES} :
 * un début de message stable dans le source du moteur, lu seulement APRÈS le code.
 */
const PG_INVALID_INPUT = /^invalid input syntax for type (\w+): "(.*)"$/su;

/**
 * Reconnaît un identifiant MAL FORMÉ refusé par la base, et rend la valeur fautive.
 *
 * Trois sources le disent : MongoDB par une `CastError` de Mongoose (la clé est
 * un ObjectId), PostgreSQL par `22P02` (la clé est un `uuid` ou un entier), et
 * le kit de colonnes portable par une `ColumnValueError` de genre `uuid` ou
 * `integer` — il refuse sur les trois moteurs la clé que PostgreSQL refuserait. Une clé rangée en
 * texte NATIF ne lève rien, la lecture rend « rien » : le même 404.
 *
 * Même descente dans `cause` que {@link isUniqueViolation} (Drizzle enveloppe).
 *
 * @param error - erreur remontée par le pipeline.
 * @returns la valeur refusée, ou `null` si ce n'est pas ce cas.
 */
export function malformedIdentifierOf(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const candidate: IDriverErrorFields = current;
    // Reconnaissance STRUCTURELLE (`name` + `kind`), pas `instanceof` : même
    // raison que pour zod — l'application embarque sa copie de mongoose.
    if (
      candidate.name === "CastError" &&
      (candidate.kind === "ObjectId" || candidate.kind === "UUID") &&
      (typeof candidate.value === "string" ||
        typeof candidate.value === "number")
    ) {
      return String(candidate.value);
    }
    // Le kit de colonnes portable refuse lui-même, sur les trois moteurs, la
    // clé uuid ou entière que PostgreSQL refuserait (`22P02`) — et que MySQL,
    // lui, convertirait (`1abc` → 1) : même verdict, quel que soit le moteur.
    if (
      candidate.name === "ColumnValueError" &&
      (candidate.kind === "uuid" || candidate.kind === "integer") &&
      typeof candidate.value === "string"
    ) {
      return candidate.value;
    }
    if (driverCode(candidate.code) === "22P02") {
      const match = PG_INVALID_INPUT.exec(candidate.message);
      if (match) {
        const [, type = "", value = null] = match;
        if (IDENTIFIER_COLUMN_TYPES.has(type)) return value;
      }
    }
    current = candidate.cause;
  }
  return null;
}

/**
 * Statut d'un identifiant mal formé : **404** s'il vient du CHEMIN, **400** sinon.
 *
 * Le chemin DÉSIGNE une ressource : `/api/posts/abc` demande une ressource qui ne
 * peut pas exister, et SQLite comme MySQL rendent déjà 404 — le client reçoit le
 * même statut quel que soit le moteur. Une valeur venue d'ailleurs (filtre,
 * corps) est un PARAMÈTRE invalide : un 404 y dirait « la collection n'existe
 * pas », ce qui est faux. On compare aux segments DÉCODÉS du chemin — l'URL est
 * reçue encodée, la valeur est ce que la base a vu.
 *
 * @param value - la valeur refusée par la base.
 * @param url - l'URL de la requête (`context.url`).
 */
function malformedIdentifierStatus(
  value: string,
  url: string | undefined,
): 404 | 400 {
  if (!url) return 400;
  let pathname: string;
  try {
    pathname = new URL(url, "http://nodefony.invalid").pathname;
  } catch {
    return 400;
  }
  for (const segment of pathname.split("/")) {
    try {
      if (decodeURIComponent(segment) === value) return 404;
    } catch {
      if (segment === value) return 404;
    }
  }
  return 400;
}

/**
 * Codes rendus par les pilotes quand la requête porte sur une TABLE ou une
 * COLONNE que la base n'a pas — la signature d'un schéma en retard sur le code.
 *
 * Jumelle de {@link UNIQUE_VIOLATION_CODES}, et pour la même raison : le code
 * est le seul signal fiable. Reconnaître « does not exist » dans un message
 * serait un piège — la formulation change d'un pilote et d'une version à
 * l'autre, et la même phrase apparaît dans des erreurs qui n'ont rien à voir.
 *
 * **SQLite n'a pas sa place ici** : il ne rend qu'un `SQLITE_ERROR` générique,
 * partagé avec la syntaxe invalide et bien d'autres fautes — le mettre dans
 * cette table le rendrait aussi ferme que `42P01`, ce qu'il n'est pas. Il est
 * reconnu à part, et plus faiblement, par {@link SQLITE_SCHEMA_PREFIXES}.
 */
const SCHEMA_MISMATCH_CODES = new Set<string>([
  "42703", // PostgreSQL — undefined_column
  "42P01", // PostgreSQL — undefined_table
  "ER_BAD_FIELD_ERROR", // MySQL / MariaDB — colonne inconnue
  "1054", // MySQL — errno de ER_BAD_FIELD_ERROR
  "ER_NO_SUCH_TABLE", // MySQL / MariaDB — table inconnue
  "1146", // MySQL — errno de ER_NO_SUCH_TABLE
]);

/**
 * Ce que SQLite dit, faute de code dédié.
 *
 * SQLite ne rend qu'un `SQLITE_ERROR` générique — partagé avec la syntaxe
 * invalide et bien d'autres fautes —, donc le code seul ne tranche pas. Ces
 * deux préfixes, eux, sont sans ambiguïté : ils viennent du source de SQLite,
 * ils y sont stables depuis toujours, et aucune autre faute ne les produit.
 *
 * Ce n'est PAS un retour à la reconnaissance par message : on n'accepte que
 * des débuts de message figés, et seulement après avoir constaté le code du
 * pilote. Une formulation libre du genre « does not exist » resterait un
 * piège — elle change d'un pilote et d'une version à l'autre.
 */
const SQLITE_SCHEMA_PREFIXES = ["no such table:", "no such column:"] as const;

/**
 * Force du signal « la base ne porte pas ce que le code demande ».
 *
 * Deux niveaux, parce que les pilotes ne disent pas la chose avec la même
 * autorité — et parce que leurs lecteurs n'ont pas le même coût d'erreur.
 *
 * - `certain` : un code dédié le dit (PostgreSQL, MySQL). Rien d'autre ne
 *   produit ce code.
 * - `probable` : SQLite, dont le code est générique, mais dont le message
 *   porte une signature figée (cf {@link SQLITE_SCHEMA_PREFIXES}).
 */
export type SchemaMismatchConfidence = "certain" | "probable";

/**
 * Reconnaît, dans une erreur ou l'une de ses causes, un schéma en retard sur
 * le code — et dit avec quelle FORCE.
 *
 * Détecteur UNIQUE de ce fait dans tout le framework : le corps d'erreur rendu
 * au développeur le lit, et le rechargement d'un instantané au démarrage
 * aussi. Deux reconnaissances de la même chose divergeraient en silence, et
 * chacune passerait ses propres tests.
 *
 * Chaque lecteur choisit son SEUIL, et c'est là que la graduation sert. Le
 * corps d'erreur n'accepte que `certain` : il nomme des tables à un client, et
 * une aide qui se trompe de cause coûte plus cher que pas d'aide du tout. Un
 * appelant qui sait déjà ce qu'il a demandé — une table précise, au démarrage —
 * peut accepter `probable` : il ne publie rien, il décide seulement de ne pas
 * hurler.
 *
 * Même descente dans `cause` que {@link isUniqueViolation}, et pour la même
 * raison : Drizzle enveloppe toute erreur de pilote dans un `DrizzleQueryError`
 * dont le `code` vaut `undefined`. Sans elle, la reconnaissance ne mord jamais.
 *
 * Ne coûte rien au chemin nominal : ne tourne que sur une erreur déjà levée.
 *
 * @param error - erreur remontée par un pilote, éventuellement enveloppée.
 * @returns la force du signal, ou `null` si rien ne dit ça.
 */
export function schemaMismatchOf(
  error: unknown,
): SchemaMismatchConfidence | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const candidate: IDriverErrorFields = current;
    const code = driverCode(candidate.code);
    if (
      (code !== null && SCHEMA_MISMATCH_CODES.has(code)) ||
      (candidate.errno !== undefined &&
        SCHEMA_MISMATCH_CODES.has(String(candidate.errno)))
    ) {
      return "certain";
    }
    if (
      code === "SQLITE_ERROR" &&
      SQLITE_SCHEMA_PREFIXES.some((p) => candidate.message.startsWith(p))
    ) {
      return "probable";
    }
    current = candidate.cause;
  }
  return null;
}

/**
 * L'aide rendue au développeur quand la base est en retard sur le code.
 *
 * Elle ne cite PAS le message du pilote : c'est lui que le lecteur vient de
 * recevoir sans le comprendre, et le répéter n'apprend rien. Elle nomme la
 * cause — le schéma — et donne les deux gestes, dans l'ordre où ils se tentent.
 */
const SCHEMA_MISMATCH_HINT: IErrorHint = {
  kind: "schema-mismatch",
  message:
    "La base ne correspond pas au code : une table ou une colonne que le " +
    "code déclare n'existe pas. C'est le schéma qui est en retard, pas la requête.",
  actions: [
    "Redémarrer le serveur — en développement, les colonnes qui acceptent le vide sont rattrapées au démarrage.",
    "nodefony orm:migrate:status — dire ce qui manque, sans rien modifier.",
    "nodefony orm:reset --connector default — SUPPRIME et recrée la base de développement.",
  ],
};

/**
 * Default Nodefony error renderer — preserves the legacy JSON error shape.
 *
 * HTTP body (unchanged across the migration):
 *   {
 *     code:    <http status>,
 *     message: <error message>,
 *     error:   <HttpError.toJSON() — stack, controller, action, jsonResponse...>,
 *     nodefony: { requestId, scheme, name, version, environment, debug, ... },
 *     result:  null,
 *   }
 *
 * WS close frame:
 *   code:   clamped to WS range (1000-4999), 1011 if HTTP-style code, 500→1011
 *   reason: error.message
 *
 * Stateless singleton — zero per-request allocation. Override via
 * `httpKernel.setErrorRenderer(custom)` for prod hardening or RFC 9457.
 */
class DefaultErrorRenderer implements IErrorRenderer {
  renderHttp(error: Error, context: IHttpContext): IErrorHttpResult {
    const httpError = this.toHttpError(error, context);
    const status = this.normalizeHttpStatus(httpError.code);
    httpError.code = status;

    // Mutate context.metaData like the legacy onError did — the test contract
    // expects nodefony.* fields to be present alongside error/code/message.
    const obj = (context as unknown as { metaData: Record<string, unknown> })
      .metaData;
    // PRODUCTION — le client reçoit un verdict, pas un rapport d'autopsie :
    // la stack et le nommage interne (controller/action/module/url) sortent du
    // corps, et le message d'une panne 5xx devient opaque. Les 4xx gardent le
    // leur : un 422 de validation ou un 403 de policy est un message ÉCRIT POUR
    // le client, pas une fuite. Le détail réel part au journal (`logRequest`).
    // Les clés internes sont écartées AVANT lecture, jamais lues puis
    // supprimées : lire `stack` la formate, et ce formatage serait jeté.
    const production = isProduction();
    const serialized = serializeHttpError(
      httpError,
      production ? INTERNAL_ERROR_KEYS : null,
    );
    const message = clientMessage(status, httpError.message, production);
    if (production) {
      serialized.message = message;
    }
    obj.error = serialized;
    obj.code = status;
    obj.message = message;
    // L'aide au développeur, et JAMAIS en production : `isProduction()` passe
    // en premier pour que la reconnaissance ne tourne même pas là où son
    // résultat serait jeté — et pour qu'un schéma en retard reste, côté client,
    // la panne opaque qu'il doit être. En production, ce n'est de toute façon
    // pas au client de l'apprendre : le pod est déjà retenu hors service.
    if (!isProduction() && schemaMismatchOf(error) === "certain") {
      obj.hint = SCHEMA_MISMATCH_HINT;
    }

    return {
      status,
      message,
      body: obj,
    };
  }

  renderWebsocket(
    error: Error,
    context: IWebsocketContext,
  ): IErrorWebsocketResult {
    const httpError = this.toHttpError(error, context);
    // Reject phase (no WS connection yet): caller uses HTTP-style status.
    // Connected phase: caller uses WS close code. Both clamped here.
    // Le code n'est retenu que s'il est numérique (même raison qu'en HTTP : un
    // code de pilote est une chaîne). On ne passe PAS par `normalizeHttpStatus`
    // ici : en phase connectée le code est déjà un code de fermeture WS
    // (1000-4999), qu'elle écraserait en 500.
    const rawCode = (httpError as { code?: unknown }).code;
    let code =
      typeof rawCode === "number" && Number.isInteger(rawCode) ? rawCode : 500;
    if ((context as unknown as { rejected?: boolean }).rejected === false) {
      // Déjà connecté → DOIT être un code de fermeture WS valide. `toWsCloseCode`
      // (RFC 6455 §7.4, source unique) mappe correctement les codes HTTP : 401/403
      // → 1008 (Policy Violation, le client NE reconnecte PAS), 5xx → 1011, 404/
      // autre 4xx → 4004. Le clamp brut `< 1000 → 1011` écrasait 401 en 1011
      // (Internal Error) → le NodefonySocket reconnectait en boucle au lieu
      // d'abandonner (un refus d'auth au handshake = policy, pas erreur serveur).
      code = toWsCloseCode(code);
    } else {
      // Reject phase still uses HTTP-style; clamp to 4xx/5xx.
      if (code > 599) code = 500;
    }
    // PRODUCTION — même règle qu'en HTTP, avec une raison de plus de la tenir :
    // en WS le controller est instancié AU HANDSHAKE, donc **avant le firewall**.
    // Une exception qui remonte de son `initialize()` ferme la socket d'un
    // ANONYME ; y coller le message brut publie l'interne à qui frappe la porte.
    // `code` a déjà été mappé : 1011 (et 5xx en phase de rejet) = panne serveur.
    const internal = code === 1011 || (code >= 500 && code <= 599);
    const reason =
      isProduction() && internal ? OPAQUE_SERVER_ERROR : httpError.message;
    return { code, reason };
  }

  /**
   * Le statut HTTP et le message client qu'une route HTTP rendrait pour cette
   * erreur — mêmes classements que {@link renderHttp} (validation 422, conflit
   * 409, identifiant malformé, code numérique) et même opacité d'un 5xx en
   * production —, sans RIEN écrire : ni statut sur la réponse, ni `metaData`,
   * ni pile formatée. Sert les transports sans corps d'erreur : un appel gRPC
   * traduit ce statut en code (ADR-0026 D7).
   *
   * Un identifiant malformé y vaut 400 : sans contexte, aucun chemin ne le
   * désigne.
   *
   * @param error - l'erreur levée.
   * @returns son statut émettable et le message destiné au client.
   *
   * @experimental Surface gRPC, ADR-0026 D11.
   */
  describe(error: Error): IErrorDescription {
    const httpError = this.toHttpError(error, undefined);
    const status = this.normalizeHttpStatus(httpError.code);
    return {
      status,
      message: clientMessage(status, httpError.message, isProduction()),
    };
  }

  /**
   * Ramène une erreur à une `HttpError`. Sans contexte (`describe`), rien
   * n'est écrit : `HttpError` ne pose le statut sur la réponse qu'avec lui.
   */
  private toHttpError(
    error: Error,
    context: IHttpContext | IWebsocketContext | undefined,
  ): HttpError {
    if (error instanceof HttpError) return error;
    const fields = toValidationFields(error);
    if (fields) {
      const httpError = new HttpError(
        toValidationError(error, fields),
        VALIDATION_STATUS,
        context as unknown as undefined,
      );
      // Porté par le HttpError LUI-MÊME : c'est lui que `renderHttp` sérialise
      // (`toJSON()` des propriétés propres) — l'erreur enveloppée n'est pas parcourue.
      return Object.assign(httpError, { fields });
    }
    if (isUniqueViolation(error)) {
      // Message string, JAMAIS l'erreur d'origine : `nodefonyError.parseMessage`
      // recopie le `code` de l'erreur qu'on lui passe — lui donner l'erreur du
      // pilote écraserait le 409 par « 23505 ».
      const conflict = new nodefonyError(
        UNIQUE_VIOLATION_MESSAGE,
        CONFLICT_STATUS,
      );
      if (error.stack !== undefined) conflict.stack = error.stack;
      return new HttpError(
        conflict,
        CONFLICT_STATUS,
        context as unknown as undefined,
      );
    }
    const referencedBy = referencedByOf(error);
    if (referencedBy !== null) {
      // Le nom de l'entité référençante est le geste à faire (« supprimez ou
      // réassignez d'abord les Post ») ; le champ et la collection restent
      // dans la `stack`, côté serveur.
      const conflict = new nodefonyError(
        `Conflict — this resource is still referenced by ${referencedBy}`,
        CONFLICT_STATUS,
      );
      if (error.stack !== undefined) conflict.stack = error.stack;
      return new HttpError(
        conflict,
        CONFLICT_STATUS,
        context as unknown as undefined,
      );
    }
    const malformed = malformedIdentifierOf(error);
    if (malformed !== null) {
      const status = malformedIdentifierStatus(
        malformed,
        (context as { url?: string } | undefined)?.url,
      );
      // Message écrit POUR le client, sans le texte du pilote (qui nomme le
      // type de colonne) ; le détail reste dans la `stack`.
      const refused = new nodefonyError(
        status === 404
          ? "Not Found — this identifier cannot designate any resource"
          : "Bad Request — malformed identifier",
        status,
      );
      if (error.stack !== undefined) refused.stack = error.stack;
      return new HttpError(refused, status, context as unknown as undefined);
    }
    // Le `code` n'est passé que s'il est numérique : `HttpError` pose
    // `response.statusCode = code` DÈS son constructeur, donc un code textuel de
    // pilote atteindrait la réponse avant même le rendu.
    const code = (error as { code?: unknown }).code;
    return new HttpError(
      error,
      typeof code === "number" ? code : undefined,
      context as unknown as undefined,
    );
  }

  /**
   * Ramène un `code` d'erreur à un statut HTTP réellement émettable.
   *
   * Le filtre de type n'est pas défensif « au cas où » : `nodefonyError.parseMessage`
   * RECOPIE le code de l'erreur source, et pilotes comme Node en produisent des
   * textuels (`"ENOENT"`, `"ECONNRESET"`, `"23505"`). Sans lui, la chaîne partait
   * telle quelle en statut de réponse et le serveur répondait hors RFC 9110 §15.
   */
  private normalizeHttpStatus(code: unknown): number {
    if (typeof code !== "number" || !Number.isInteger(code)) return 500;
    if (code === 200) return 500; // legacy quirk preserved
    if (code < 100 || code > 599) return 500;
    return code;
  }
}

export default DefaultErrorRenderer;

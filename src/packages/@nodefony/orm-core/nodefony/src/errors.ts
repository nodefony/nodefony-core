/**
 * Erreurs typées du socle ORM — **data-level uniquement** (aucun couplage à une
 * couche API/transport : ces erreurs décrivent des fautes sur les données, pas
 * sur une requête HTTP/GraphQL). Une surface API qui les rencontre décide
 * elle-même comment les projeter (400, erreur GraphQL…), l'ORM n'en sait rien.
 */

/**
 * Levée quand un critère de repository référence un **champ inconnu** de l'entité
 * ciblée.
 *
 * Garde-fou « ultra solide » + **portabilité** : sans elle, un champ inconnu est
 * traité différemment selon l'adapter — Drizzle l'**ignore** (la condition
 * disparaît → la requête peut renvoyer **toute** la table), Mongoose le **garde**
 * (→ **0 résultat**). Le même critère mal typé donnerait donc des résultats
 * opposés selon l'ORM (rupture de la promesse « swap d'ORM ») et une faute de
 * frappe (`emial`) passerait silencieusement. On échoue **tôt et pareil** sur les
 * deux drivers.
 *
 * Les requêtes natives/calculées (opérateurs logiques `$or`, sous-requêtes…) ne
 * relèvent **pas** du critère portable : passer par `IOrm.getNativeConnection()`.
 */
export class UnknownCriteriaField extends Error {
  /** Champ fautif (clé du critère non résolue sur l'entité). */
  readonly field: string;
  /** Nom logique de l'entité ciblée. */
  readonly entity: string;
  /** Champs connus de l'entité (aide au diagnostic / faute de frappe). */
  readonly known: readonly string[];

  /**
   * @param field - champ inconnu rencontré dans le critère.
   * @param entity - entité ciblée (nom logique).
   * @param known - champs connus de l'entité.
   */
  constructor(field: string, entity: string, known: readonly string[]) {
    super(
      `Unknown criteria field "${field}" on entity "${entity}". ` +
        `Known fields: ${known.join(", ")}. ` +
        `For native/computed queries (logical $or, sub-queries…), use getNativeConnection().`,
    );
    this.name = "UnknownCriteriaField";
    this.field = field;
    this.entity = entity;
    this.known = known;
  }
}

/**
 * Levée quand l'option de lecture `order` n'est pas un tableau de couples
 * `[champ, "ASC" | "DESC"]`.
 *
 * Symétrique de {@link UnknownCriteriaField}, sous la même règle « jamais un skip
 * silencieux » : avant cette garde, une forme voisine mais fausse — `{ age: "asc" }`
 * au lieu de `[["age", "ASC"]]` — faisait partir la requête **sans `ORDER BY`**, et
 * l'appelant recevait des lignes non triées qu'il croyait triées. Le sens est vérifié
 * en casse exacte : un `"desc"` minuscule aurait produit un tri **ASC**, soit
 * l'inverse de l'intention.
 *
 * TypeScript attrape déjà le cas au typage ; la surface réelle est l'appel non typé
 * ou construit dynamiquement — exactement là où un tri faux ne se voit pas. La
 * normalisation d'une entrée utilisateur (casse, `champ:sens`) appartient à la
 * frontière qui la reçoit (`parsePageQuery`), jamais au repository.
 */
export class InvalidOrderOption extends Error {
  /** Nom logique de l'entité ciblée. */
  readonly entity: string;
  /** Ce qui a été reçu, décrit par sa FORME (jamais la valeur : pas de fuite de données). */
  readonly received: string;

  /**
   * @param entity - entité ciblée (nom logique).
   * @param received - description de la forme reçue (ex. `an object`, `pair #0 is not an array`).
   */
  constructor(entity: string, received: string) {
    super(
      `Invalid "order" option on entity "${entity}": expected an array of ` +
        `[field, "ASC" | "DESC"] pairs, received ${received}. ` +
        `Example: { order: [["createdAt", "DESC"]] }.`,
    );
    this.name = "InvalidOrderOption";
    this.entity = entity;
    this.received = received;
  }
}

/**
 * Levée quand l'option de lecture `select` (projection) est vide, mal formée,
 * ou combinée à `relations`.
 *
 * Même règle que {@link InvalidOrderOption} : jamais un repli silencieux. Une
 * projection vide lirait toutes les colonnes, celle qu'on voulait précisément
 * éviter comprise ; une projection combinée à un chargement de relation
 * retirerait les clés dont la relation a besoin, et rendrait des relations
 * vides sans un mot.
 */
export class InvalidSelectOption extends Error {
  /** Nom logique de l'entité ciblée. */
  readonly entity: string;
  /** Ce qui ne va pas, décrit par sa FORME (jamais une valeur applicative). */
  readonly received: string;

  /**
   * @param entity - entité ciblée (nom logique).
   * @param received - description de la faute (ex. `an empty array`).
   */
  constructor(entity: string, received: string) {
    super(
      `Invalid "select" option on entity "${entity}": expected a non-empty ` +
        `array of field names, without "relations", received ${received}. ` +
        `Example: { select: ["id", "email"] }.`,
    );
    this.name = "InvalidSelectOption";
    this.entity = entity;
    this.received = received;
  }
}

/**
 * Levée quand une suppression viserait une entité encore RÉFÉRENCÉE par une
 * relation obligatoire d'une autre entité.
 *
 * C'est le pendant, pour un moteur sans clé étrangère (MongoDB), du `restrict`
 * que le SQL généré pose sur une colonne de référence obligatoire : le parent
 * ne part pas tant qu'un enfant le désigne. Sans cette garde, la suppression
 * passait et `?include=` rendait ensuite `null` à la place du parent — une
 * application passée du SQL à MongoDB perdait en silence une garantie qu'elle
 * croyait avoir.
 *
 * Erreur de DONNÉES : c'est la surface API qui la projette (le rendu d'erreur
 * HTTP la reconnaît par son `name` et répond 409).
 */
export class ReferencedEntityError extends Error {
  /** Entité dont la suppression est refusée (nom logique). */
  readonly entity: string;
  /** Entité qui la référence encore (nom logique). */
  readonly referencedBy: string;
  /** Champ de référence de {@link ReferencedEntityError.referencedBy}. */
  readonly field: string;

  /**
   * @param entity - entité dont la suppression est refusée.
   * @param referencedBy - entité qui la référence encore.
   * @param field - champ de référence obligatoire qui la désigne.
   */
  constructor(entity: string, referencedBy: string, field: string) {
    super(
      `Cannot delete "${entity}": still referenced by "${referencedBy}.${field}" ` +
        `(required reference). Delete or reassign the "${referencedBy}" entries first.`,
    );
    this.name = "ReferencedEntityError";
    this.entity = entity;
    this.referencedBy = referencedBy;
    this.field = field;
  }
}

/**
 * Levée par `ITransaction.savepoint()` / `rollbackTo()` sur un moteur qui ne porte
 * PAS de savepoints (MongoDB).
 *
 * Refuser vaut mieux que se taire : un `rollbackTo()` rendu en no-op laissait
 * l'appelant croire ses écritures annulées alors qu'elles restaient en base. Le
 * refus tombe dès `savepoint()`, pas au `rollbackTo()` : le chemin d'erreur, où
 * l'on annule, est celui qu'on teste le moins — la faute doit se voir au premier
 * essai. Pour annuler, terminer la transaction entière (`rollback()`, ou laisser
 * le callback de `IOrm.transaction()` lever).
 */
export class SavepointNotSupportedError extends Error {
  /** Moteur qui refuse (valeur de `describeConnection().driver`). */
  readonly driver: string;

  /**
   * @param driver - moteur qui ne porte pas de savepoints.
   * @param operation - opération refusée (`savepoint` ou `rollbackTo`).
   */
  constructor(driver: string, operation: "savepoint" | "rollbackTo") {
    super(
      `${operation}() is not supported by the "${driver}" driver: it has no savepoints. ` +
        `Roll back the whole transaction instead (rollback(), or throw from the transaction callback).`,
    );
    this.name = "SavepointNotSupportedError";
    this.driver = driver;
  }
}

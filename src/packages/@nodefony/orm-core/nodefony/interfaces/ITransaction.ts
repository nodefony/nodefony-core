/**
 * Unité de travail transactionnelle abstraite (commit / rollback / savepoint).
 *
 * Obtenue dans le callback de `IOrm.transaction()`. Les transactions cross-ORM
 * (2PC) ne sont PAS garanties : une transaction porte sur un seul ORM/connexion.
 * Un moteur sans savepoints (MongoDB) les REFUSE : `SavepointNotSupportedError`.
 */
export interface ITransaction {
  /** Valide définitivement les opérations de la transaction. */
  commit(): Promise<void>;

  /** Annule toutes les opérations depuis le début de la transaction. */
  rollback(): Promise<void>;

  /**
   * Crée un point de sauvegarde nommé pour un rollback partiel ultérieur.
   *
   * @param name - identifiant du savepoint.
   * @throws SavepointNotSupportedError si le moteur n'en porte pas (MongoDB).
   */
  savepoint(name: string): Promise<void>;

  /**
   * Annule jusqu'à un savepoint sans terminer la transaction.
   *
   * @param name - savepoint cible.
   * @throws SavepointNotSupportedError si le moteur n'en porte pas (MongoDB).
   */
  rollbackTo(name: string): Promise<void>;

  /**
   * Inscrit un rappel exécuté une fois la transaction VALIDÉE, jamais avant ni
   * après une annulation — le patron « boîte d'envoi transactionnelle » : ce
   * qui part vers l'extérieur (un message, un événement) ne part que si
   * l'écriture qui le déclenche est durable.
   *
   * Le rappel est synchrone ; un travail asynchrone se lance depuis lui et
   * traite ses propres erreurs. Tous les rappels s'exécutent dans l'ordre
   * d'inscription ; si l'un lève, la première erreur sort de `commit()` (ou de
   * `IOrm.transaction()`), les données étant déjà validées.
   *
   * Optionnel pour ne pas rompre un adaptateur tiers : un consommateur qui en a
   * besoin REFUSE nommément un adaptateur qui ne le porte pas, jamais ne
   * l'ignore. Les adaptateurs du dépôt (Drizzle, Mongoose) le portent.
   *
   * @param callback - travail à faire après validation.
   * @throws si la transaction est déjà terminée.
   */
  afterCommit?(callback: () => void): void;

  /**
   * Expose l'objet transaction natif du driver (trappe bas niveau).
   *
   * @typeParam C - type natif attendu (ex. `Transaction` de l'ORM).
   */
  // Trappe typée par l'appelant, par construction : retirer `C` casserait
  // `getNative<Transaction>()` chez chaque consommateur (rupture d'API publique).
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- trappe typée par l'appelant : retirer le paramètre de type casserait l'API publique
  getNative<C = unknown>(): C;
}

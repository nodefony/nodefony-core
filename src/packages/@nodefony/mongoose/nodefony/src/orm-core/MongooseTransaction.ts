import type { ClientSession } from "mongoose";
import { runAfterCommit, SavepointNotSupportedError } from "@nodefony/orm-core";
import type { AfterCommitCallback, ITransaction } from "@nodefony/orm-core";

/**
 * Adapte une `ClientSession` MongoDB au contrat portable {@link ITransaction}.
 *
 * Obtenue dans le callback de `MongooseOrm.transaction()`, qui gère le
 * commit/abort automatique via `session.withTransaction()`. Les transactions
 * MongoDB **exigent un replica set** (un standalone ne les supporte pas).
 *
 * MongoDB n'a **pas de savepoints** : {@link MongooseTransaction.savepoint} /
 * {@link MongooseTransaction.rollbackTo} les REFUSENT (`SavepointNotSupportedError`).
 * Un no-op laissait croire un rollback partiel qui n'annulait rien.
 */
export class MongooseTransaction implements ITransaction {
  readonly #session: ClientSession;
  #done = false;
  // Paresseux : la plupart des transactions n'inscrivent aucun rappel.
  #afterCommit: AfterCommitCallback[] | null = null;

  /**
   * @param session - session MongoDB transactionnelle sous-jacente.
   */
  constructor(session: ClientSession) {
    this.#session = session;
  }

  /** Indique si la transaction est déjà terminée (commit ou rollback). */
  isDone(): boolean {
    return this.#done;
  }

  /**
   * Valide la transaction (no-op si déjà terminée — idempotent, parité avec
   * `DrizzleTransaction`). En mode managé (défaut via `IOrm.transaction`), le
   * commit/abort est piloté par `session.withTransaction` : un appel manuel est
   * inutile, et l'idempotence évite un double-commit accidentel.
   */
  async commit(): Promise<void> {
    if (this.#done) {
      return;
    }
    this.#done = true;
    const callbacks = this.#afterCommit;
    this.#afterCommit = null;
    await this.#session.commitTransaction();
    runAfterCommit(callbacks);
  }

  /** Annule la transaction (no-op si déjà terminée — idempotent). */
  async rollback(): Promise<void> {
    if (this.#done) {
      return;
    }
    this.#done = true;
    this.#afterCommit = null;
    await this.#session.abortTransaction();
  }

  /**
   * Inscrit un rappel exécuté après la validation ; jeté à l'annulation.
   *
   * En mode managé, `session.withTransaction` peut REJOUER la closure : chaque
   * passage reçoit une transaction neuve, et seuls les rappels du passage
   * validé s'exécutent (cf {@link MongooseTransaction.settleCommitted}).
   *
   * @param callback - travail à faire une fois la transaction validée.
   * @throws si la transaction est déjà terminée.
   */
  afterCommit(callback: AfterCommitCallback): void {
    if (this.#done) {
      throw new Error(
        "MongooseTransaction: afterCommit() called after the transaction ended.",
      );
    }
    (this.#afterCommit ??= []).push(callback);
  }

  /**
   * Constate la validation faite par `session.withTransaction` (mode managé)
   * et exécute les rappels inscrits — no-op si la transaction était déjà
   * terminée par un `commit()` manuel. INTERNE à `MongooseOrm.transaction`.
   *
   * @internal
   * @throws la première erreur levée par un rappel, après que tous ont été appelés.
   */
  settleCommitted(): void {
    if (this.#done) {
      return;
    }
    this.#done = true;
    const callbacks = this.#afterCommit;
    this.#afterCommit = null;
    runAfterCommit(callbacks);
  }

  /**
   * Refusé : MongoDB n'a pas de savepoints.
   *
   * @throws SavepointNotSupportedError toujours.
   */
  async savepoint(_name: string): Promise<void> {
    throw new SavepointNotSupportedError("mongodb", "savepoint");
  }

  /**
   * Refusé : MongoDB n'a pas de savepoints.
   *
   * @throws SavepointNotSupportedError toujours.
   */
  async rollbackTo(_name: string): Promise<void> {
    throw new SavepointNotSupportedError("mongodb", "rollbackTo");
  }

  /** Expose la `ClientSession` native (trappe bas niveau). */
  // Trappe typée par l'appelant, par construction (contrat `ITransaction`) :
  // retirer `C` casserait `getNative<…>()` chez chaque consommateur.
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- trappe typée par l'appelant : retirer le paramètre de type casserait l'API publique
  getNative<C = unknown>(): C {
    // Conversion ASSUMÉE (#575) — trappe typée par l'appelant (cf ci-dessus).
    return this.#session as C;
  }
}

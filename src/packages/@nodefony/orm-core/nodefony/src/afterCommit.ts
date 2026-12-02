/**
 * Rappel inscrit par `ITransaction.afterCommit` : synchrone, exécuté une fois
 * la transaction validée.
 */
export type AfterCommitCallback = () => void;

/**
 * Exécute les rappels « après validation » d'une transaction — la règle UNIQUE
 * que chaque adaptateur appelle au moment où SA validation a réussi.
 *
 * Tous les rappels s'exécutent, dans l'ordre d'inscription, même quand l'un
 * d'eux lève : un rappel fautif ne prive pas les suivants de leur effet (un
 * message à envoyer, un cache à invalider). La première erreur est relancée
 * ensuite — les données SONT validées, l'appelant doit le savoir plutôt que
 * réessayer une écriture déjà faite sans en être averti.
 *
 * @param callbacks - rappels inscrits, ou `null` si aucun (cas courant : zéro allocation).
 * @throws la première erreur levée par un rappel, après que tous ont été appelés.
 */
export function runAfterCommit(
  callbacks: readonly AfterCommitCallback[] | null,
): void {
  if (callbacks === null) {
    return;
  }
  let failure: Error | null = null;
  for (const callback of callbacks) {
    try {
      callback();
    } catch (error) {
      failure ??=
        error instanceof Error
          ? error
          : new Error(`afterCommit callback threw: ${String(error)}`);
    }
  }
  if (failure !== null) {
    throw failure;
  }
}

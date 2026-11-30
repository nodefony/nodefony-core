/**
 * API publique de `LangchainService` (injectable, nom `langchain`).
 *
 * L'interface est le CONTRAT : ce que les autres modules (et Studio) peuvent
 * appeler. Tout ce qui n'est pas ici est un détail d'implémentation, libre de
 * changer.
 */
export interface ILangchainService {
  /** Snapshot de lecture — état courant du service. */
  status(): { ready: boolean };

  /** Exemple de méthode métier — à remplacer par la vôtre. */
  greet(who?: string): string;
}

/**
 * Un refus rangé : ce destinataire ne veut plus recevoir de message
 * promotionnel sur ce sujet (ADR-0031 N8, #989 D2 et D5).
 */
export interface IUnsubscribeRecord {
  /**
   * Destinataire tel que le canal l'a NORMALISÉ (`recipientOf`) : une adresse
   * courriel en minuscules, un numéro… Le rangement compare à l'identique — la
   * normalisation appartient au canal, jamais au rangement.
   */
  readonly recipient: string;
  /** Sujet refusé (`newsletter`, `default`…). */
  readonly topic: string;
  /** Date du refus, en millisecondes depuis l'époque Unix. */
  readonly createdAt: number;
}

/**
 * Registre durable des désinscriptions, partagé par toutes les instances d'une
 * application (ADR-0031 N8, #989 D5) : un refus enregistré par une instance
 * est vu par toutes, et survit au redémarrage.
 *
 * Le cœur porte le contrat pour qu'un module d'ORM l'implémente sans dépendre
 * des notifications — le même partage que la boîte d'envoi
 * (`IDeliveryOutbox`). Toutes les opérations sont asynchrones ; aucune ne lit
 * l'horloge, l'appelant passe la date.
 *
 * Comparaison EXACTE, casse comprise, sur le destinataire comme sur le sujet :
 * un rangement dont l'interclassement confondrait les casses (MySQL par
 * défaut) déroge au contrat, et le banc partagé le dit.
 */
export interface IUnsubscribeStore {
  /**
   * Enregistre un refus. Idempotent : un refus déjà rangé reste tel quel, sa
   * date d'origine comprise. Deux appels concurrents pour le même couple
   * n'en rangent qu'un.
   *
   * @returns `true` si le refus est nouveau.
   */
  add(record: IUnsubscribeRecord): Promise<boolean>;

  /** `true` si ce destinataire a refusé ce sujet. */
  has(recipient: string, topic: string): Promise<boolean>;

  /**
   * Retire un refus — le destinataire consent de nouveau à ce sujet.
   *
   * @returns `true` si un refus a été retiré.
   */
  remove(recipient: string, topic: string): Promise<boolean>;

  /** Nombre de refus rangés, tous sujets confondus. */
  count(): Promise<number>;
}

/**
 * Sujet RÉSERVÉ : « tous les sujets » de ce canal, en une ligne — le bouton
 * « ne plus rien recevoir » (#989 D13). Hors de l'alphabet des sujets que
 * l'application nomme, il ne peut entrer en collision avec aucun.
 */
export const UNSUBSCRIBE_ALL_TOPICS = "*";

/**
 * D'où vient un refus (#989 D11), pour savoir QUI l'a enregistré et le prouver
 * en cas de litige : le `POST` en un clic du client de messagerie (RFC 8058),
 * le bouton de la page de désinscription, une réponse à l'adresse `mailto:`
 * de `List-Unsubscribe`, ou l'application elle-même (son admin, son API).
 */
export const UNSUBSCRIBE_SOURCES = [
  "one-click",
  "page",
  "mailto",
  "api",
] as const;

/** Origine d'un refus — l'une de {@link UNSUBSCRIBE_SOURCES}. */
export type UnsubscribeSource = (typeof UNSUBSCRIBE_SOURCES)[number];

/**
 * Longueurs maximales des champs d'un refus, en caractères : la SEULE source
 * des bornes — le module qui fabrique les refus les vérifie, un rangement
 * dimensionne ses colonnes dessus, le banc de contrat les éprouve.
 */
export const UNSUBSCRIBE_FIELD_LENGTHS = {
  /** Nom du canal (`mail`, `sms`…). */
  channel: 32,
  /** Chemin RFC 5321 §4.5.3.1.3 (256) moins les chevrons. */
  recipient: 254,
  /** Sujet nommé par l'application. */
  topic: 64,
  /** Identifiant du message (UUID : 36). */
  messageId: 64,
  /**
   * Origine du refus ({@link UNSUBSCRIBE_SOURCES}) : une colonne de texte borné
   * plutôt qu'une énumération gravée en base, pour qu'une origine nouvelle
   * n'exige pas de migration.
   */
  source: 16,
} as const;

/**
 * Un refus rangé : ce destinataire ne veut plus recevoir de message
 * promotionnel sur ce sujet, par ce canal (ADR-0031 N8, #989 D2, D5, D10-D14).
 *
 * Une liste de SUPPRESSION, pas un historique (#989 D14) : un nouveau
 * consentement SUPPRIME la ligne, il n'y a pas de colonne d'état. La preuve du
 * consentement appartient au registre d'inscription de l'application.
 */
export interface IUnsubscribeRecord {
  /**
   * Canal refusé (`mail`…). Il entre dans la clé : refuser la lettre par
   * courriel ne refuse pas les SMS, et une adresse et un numéro ne partagent
   * jamais une clé (#989 D10).
   */
  readonly channel: string;
  /**
   * Destinataire tel que le canal l'a NORMALISÉ (`recipientOf`) : une adresse
   * courriel en minuscules, un numéro… Le rangement compare à l'identique — la
   * normalisation appartient au canal, jamais au rangement.
   */
  readonly recipient: string;
  /**
   * Sujet refusé (`newsletter`, `default`…), ou {@link UNSUBSCRIBE_ALL_TOPICS}
   * pour tous les sujets du canal.
   */
  readonly topic: string;
  /** Qui a enregistré le refus (#989 D11). */
  readonly source: UnsubscribeSource;
  /**
   * Message dont le lien a été suivi, ou `null` : refus posé par l'API, ou
   * lien qui ne portait pas d'identifiant (#989 D12).
   */
  readonly messageId: string | null;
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
 * Clé : `(channel, recipient, topic)`. Comparaison EXACTE, casse comprise, sur
 * les trois : un rangement dont l'interclassement confondrait les casses
 * (MySQL par défaut) déroge au contrat, et le banc partagé le dit.
 */
export interface IUnsubscribeStore {
  /**
   * Enregistre un refus. Idempotent : un refus déjà rangé pour la même clé
   * reste tel quel — date, origine et message d'origine compris. Deux appels
   * concurrents pour la même clé n'en rangent qu'un.
   *
   * @returns `true` si le refus est nouveau.
   */
  add(record: IUnsubscribeRecord): Promise<boolean>;

  /**
   * `true` si ce destinataire refuse ce sujet par ce canal : un refus de CE
   * sujet, ou de tous ({@link UNSUBSCRIBE_ALL_TOPICS}). Une seule lecture —
   * c'est la question posée avant chaque envoi promotionnel.
   */
  has(channel: string, recipient: string, topic: string): Promise<boolean>;

  /**
   * Le refus rangé sous cette clé EXACTE, ou `null` : `*` n'y est pas étendu,
   * il se lit sous son propre sujet.
   */
  get(
    channel: string,
    recipient: string,
    topic: string,
  ): Promise<IUnsubscribeRecord | null>;

  /**
   * Retire le refus rangé sous cette clé EXACTE — le destinataire consent de
   * nouveau. Retirer un sujet laisse un refus de tous les sujets en place :
   * c'est à l'application, qui sait à quoi la personne consent, de retirer
   * aussi `*`.
   *
   * @returns `true` si un refus a été retiré.
   */
  remove(channel: string, recipient: string, topic: string): Promise<boolean>;

  /** Nombre de refus rangés, tous canaux et sujets confondus. */
  count(): Promise<number>;
}

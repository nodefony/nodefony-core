/**
 * Une ligne de la boîte d'envoi durable : un message sortant rangé en base avant
 * son envoi, pour survivre à un redémarrage (ADR-0031 N3).
 *
 * Forme FIXE pour ce que la base doit savoir trier ou filtrer (file, échéance,
 * bail), corps en JSON opaque pour le reste : la boîte ne connaît ni courriel ni
 * webhook. `formatVersion` dit comment lire `body` ; une version inconnue de qui
 * relit n'est jamais jetée par le rangement — c'est au consommateur de décider.
 */
export interface IOutboxRecord {
  /** Identifiant stable du message, clé primaire — le même à chaque essai (N4). */
  readonly messageId: string;
  /** File propriétaire (`notification`, `webhook`…) : une table, plusieurs files. */
  readonly queue: string;
  /** Version du format de `body`, choisie par le consommateur. */
  readonly formatVersion: number;
  /** Nombre d'essais déjà faits (0 avant le premier). */
  readonly attempt: number;
  /** Échéance du prochain essai, en millisecondes depuis l'époque Unix. */
  readonly dueAt: number;
  /** Date de dépôt, en millisecondes depuis l'époque Unix. */
  readonly createdAt: number;
  /** Contenu du message, sérialisable en JSON. */
  readonly body: unknown;
  /** Instance qui tient le bail, `null` si personne ne l'a jamais pris. */
  readonly claimedBy: string | null;
  /**
   * Fin du bail, en millisecondes depuis l'époque Unix. Passée (ou `0`, bail
   * rendu), la ligne est reprenable par n'importe quelle instance.
   */
  readonly leaseUntil: number;
}

/**
 * Rangement durable des messages sortants, partagé par toutes les instances d'une
 * application (ADR-0031 N3, décisions D3 et D4 de #84).
 *
 * **Un message appartient à UNE instance à la fois**, par un bail (`claimedBy`,
 * `leaseUntil`). L'instance qui dépose prend le bail ; elle le prolonge
 * (`renew`) tant qu'elle vit, le rend à l'arrêt (`release`). Une instance morte
 * laisse expirer ses baux : une autre les reprend par `claimExpired`, qui gagne
 * chaque ligne par compare-and-set — deux instances ne reprennent jamais la même.
 *
 * La garantie est « au moins une fois » : une instance qui a envoyé sans avoir
 * encore retiré la ligne peut voir son message renvoyé par celle qui reprend.
 * D'où l'identifiant stable, qui permet au destinataire de dédoublonner.
 *
 * Toutes les opérations sont asynchrones ; aucune ne lit l'horloge, l'appelant
 * passe l'instant voulu — c'est ce qui rend le contrat éprouvable.
 *
 * @typeParam TTransaction - la transaction que `insert` accepte (celle de l'ORM
 *   de l'implémentation) ; `never` pour un rangement qui n'en connaît pas.
 */
export interface IDeliveryOutbox<TTransaction = never> {
  /**
   * Range un message neuf, sous le bail de l'instance qui dépose.
   *
   * @param record - la ligne complète, `claimedBy` et `leaseUntil` compris.
   * @param transaction - la transaction de l'appelant : le message n'existe
   *   qu'avec les écritures métier qui l'ont fait naître, et disparaît avec elles.
   * @throws Si `messageId` est déjà rangé, ou si la transaction n'est pas celle
   *   de cette implémentation.
   */
  insert(record: IOutboxRecord, transaction?: TTransaction): Promise<void>;

  /**
   * Replanifie un essai — SEULEMENT si `owner` tient encore le bail : une
   * instance dont le bail a été repris ne réécrit pas la ligne d'une autre.
   *
   * @returns `true` si la ligne a été modifiée.
   */
  reschedule(
    messageId: string,
    owner: string,
    attempt: number,
    dueAt: number,
  ): Promise<boolean>;

  /**
   * Retire un message réglé (parti, échoué, annulé). Sans condition de bail : un
   * message parti n'a plus à être renvoyé, quel que soit qui le tient.
   *
   * @returns `true` si une ligne a été retirée.
   */
  remove(messageId: string): Promise<boolean>;

  /**
   * Prolonge tous les baux que `owner` tient sur la file — une requête par
   * battement, quel que soit le nombre de messages.
   *
   * @returns le nombre de lignes prolongées.
   */
  renew(queue: string, owner: string, leaseUntil: number): Promise<number>;

  /**
   * Reprend les messages de la file dont le bail est expiré à `now`, par ordre
   * d'échéance, au plus `limit`. Chaque ligne se gagne par compare-and-set sur
   * son bail : entre deux instances concurrentes, une seule l'obtient.
   *
   * @returns les lignes gagnées, telles qu'elles sont désormais rangées.
   */
  claimExpired(
    queue: string,
    owner: string,
    now: number,
    leaseUntil: number,
    limit: number,
  ): Promise<IOutboxRecord[]>;

  /**
   * Rend tous les baux que `owner` tient sur la file (arrêt propre) : ses
   * messages deviennent aussitôt reprenables par une autre instance.
   *
   * @returns le nombre de baux rendus.
   */
  release(queue: string, owner: string): Promise<number>;

  /**
   * Rend le bail d'UN message, seulement si `owner` le tient encore : la ligne
   * n'est plus à personne (`claimedBy` vidé) et redevient reprenable aussitôt
   * — le prochain `renew` de `owner` ne la reprend donc pas. Sert au message
   * rangé que l'instance ne peut pas prendre en charge (sa file est pleine) —
   * sans quoi elle le garderait, bail prolongé à chaque battement, sans jamais
   * l'envoyer.
   *
   * @returns `true` si le bail a été rendu.
   */
  releaseOne(messageId: string, owner: string): Promise<boolean>;

  /** Nombre de messages rangés dans la file, quel que soit leur bail. */
  count(queue: string): Promise<number>;
}

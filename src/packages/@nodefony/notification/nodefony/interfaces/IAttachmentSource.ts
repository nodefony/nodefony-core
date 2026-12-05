/** Ce que le canal courriel demande à un lecteur de pièces jointes. */
export interface IAttachmentReadOptions {
  /**
   * Octets que la pièce peut encore peser, borne du total d'un message
   * (`notification.mail.attachments.maxTotalBytes`) moins ce qui est déjà compté.
   * Le lecteur vérifie la taille AVANT de lire (`stat`, `ContentLength`) et ne
   * lit jamais plus de `maxBytes + 1` octets : une pièce trop grosse se signale
   * en rendant ces `maxBytes + 1` octets, le module recompte et refuse.
   */
  readonly maxBytes: number;
}

/**
 * Lecteur de pièces jointes : rend les octets d'une pièce désignée par une clé,
 * AU MOMENT de l'envoi (ADR-0031 N13-D1). La pièce n'est donc pas recopiée dans
 * la boîte d'envoi : elle se relit à chaque essai, depuis n'importe quel pod —
 * un disque partagé, S3, MinIO, une base.
 *
 * Verdicts : des octets → la pièce part ; `null` → pièce absente, échec
 * définitif du message ; une exception → stockage en panne, nouvel essai.
 *
 * @example
 * ```ts
 * // Un lecteur S3 écrit par l'application avec son SDK — le module n'en dépend pas.
 * notifications.registerAttachmentSource({
 *   name: "invoices",
 *   async read(key, { maxBytes }) {
 *     const head = await s3.send(new HeadObjectCommand({ Bucket, Key: key })).catch(notFound);
 *     if (head === null) return null;
 *     if ((head.ContentLength ?? 0) > maxBytes) return new Uint8Array(maxBytes + 1);
 *     const object = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
 *     return object.Body?.transformToByteArray() ?? null;
 *   },
 * });
 * ```
 */
export interface IAttachmentSource {
  /** Nom du lecteur, clé du registre {@link IAttachmentSourceRegistry}. */
  readonly name: string;
  /**
   * Refuse une clé AU DÉPÔT — chemin hors de la racine, forme inconnue — pour
   * que la faute remonte à l'appelant au lieu de devenir un échec en
   * arrière-plan. Relancé à chaque essai : une clé refusée alors est un échec
   * définitif. Facultatif.
   *
   * @throws NotificationError nommant la raison, jamais la clé entière.
   */
  check?(key: string): void;
  /**
   * Lit la pièce.
   *
   * @returns ses octets, au plus `maxBytes + 1` ; `null` si elle n'existe pas.
   * @throws quand le stockage ne répond pas : le message sera réessayé.
   */
  read(
    key: string,
    options: IAttachmentReadOptions,
  ): Promise<Uint8Array | null>;
}

/**
 * Registre des lecteurs de pièces jointes, augmenté par l'application qui en
 * inscrit un : chaque entrée associe le NOM du lecteur au type de ses clés, si
 * bien qu'un `source` mal orthographié est refusé à la compilation.
 *
 * ```ts
 * declare module "@nodefony/notification" {
 *   interface IAttachmentSourceRegistry {
 *     invoices: string;
 *   }
 * }
 * ```
 *
 * `disk` est livré par le module : le lecteur du disque, sous la racine
 * `notification.mail.attachments.root`.
 */
// L'interface EST le point d'extension (declaration merging).
export interface IAttachmentSourceRegistry {
  disk: string;
}

/** Nom d'un lecteur déclaré au registre. */
export type AttachmentSourceName = Extract<
  keyof IAttachmentSourceRegistry,
  string
>;

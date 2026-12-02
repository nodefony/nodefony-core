/**
 * Un courriel à remettre par le canal `mail` : destinataires, sujet et corps,
 * texte ou HTML. Tous les champs d'en-tête refusent une fin de ligne
 * (RFC 5322 §2.2, ADR-0031 S-notif-16) — un sujet saisi par un utilisateur ne
 * peut pas ajouter un destinataire caché.
 *
 * @example
 * ```ts
 * await notifications.send("mail", {
 *   to: "ada@example.org",
 *   subject: "Confirmez votre adresse",
 *   text: `Ouvrez ce lien : ${link}`,
 * });
 * ```
 */
export interface IMailMessage {
  /** Destinataire(s) : `ada@example.org` ou `Ada <ada@example.org>`. */
  readonly to: string | readonly string[];
  /** Sujet, sur une seule ligne. */
  readonly subject: string;
  /** Corps en texte brut. `text` ou `html`, au moins l'un des deux. */
  readonly text?: string;
  /** Corps HTML, déjà rendu et échappé. */
  readonly html?: string;
  /** Expéditeur ; absent = `notification.mail.from` de la configuration. */
  readonly from?: string;
  /** Copie(s). */
  readonly cc?: string | readonly string[];
  /** Copie(s) cachée(s). */
  readonly bcc?: string | readonly string[];
  /** Adresse de réponse. */
  readonly replyTo?: string;
}

/**
 * Ce que le canal courriel envoie au transport, une fois le message vérifié :
 * expéditeur résolu, `Message-ID` dérivé de l'identifiant stable (ADR-0031 N4).
 */
export interface IMailEnvelope {
  readonly from: string;
  readonly to: string | readonly string[];
  readonly cc?: string | readonly string[];
  readonly bcc?: string | readonly string[];
  readonly replyTo?: string;
  readonly subject: string;
  readonly text?: string;
  readonly html?: string;
  /** `<identifiant@domaine>` — le même à chaque essai du même message. */
  readonly messageId: string;
}

/**
 * Transport du canal courriel — le seul geste dont il a besoin. Le canal en
 * fabrique un par `nodemailer` au premier envoi ; un test en injecte un faux.
 */
export interface IMailTransport {
  /** Remet l'enveloppe ; rejette avec l'erreur du serveur ou du réseau. */
  sendMail(envelope: IMailEnvelope): Promise<unknown>;
  /** Ferme les connexions gardées ouvertes (pool), à l'arrêt. Facultatif. */
  close?(): void;
}

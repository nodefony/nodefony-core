import type {
  AttachmentSourceName,
  IAttachmentSourceRegistry,
} from "./IAttachmentSource";

/** Ce que toute pièce jointe déclare, quelle que soit sa forme. */
interface IMailAttachmentHead {
  /**
   * Nom du fichier tel que le destinataire le voit — accents permis (encodé
   * par RFC 2231). Refusé s'il porte un caractère de contrôle, `/` ou `\`, ou
   * s'il dépasse 255 octets en UTF-8.
   */
  readonly filename: string;
  /**
   * Type MIME (`application/pdf`, `text/calendar; method=REQUEST`), syntaxe
   * RFC 2045 vérifiée. Absent : déduit de l'extension du nom.
   */
  readonly contentType?: string;
  /** Identifiant d'une image intégrée au HTML (`<img src="cid:logo">`). */
  readonly cid?: string;
}

/**
 * Pièce jointe donnée par ses OCTETS : la petite pièce produite à la volée
 * (facture, relevé). Une chaîne est encodée en UTF-8. Le total des octets en
 * ligne d'un message est borné (`notification.mail.attachments.maxInlineBytes`,
 * 256 Kio) : ils attendent en mémoire et en base avec le message.
 */
export interface IMailInlineAttachment extends IMailAttachmentHead {
  readonly content: Uint8Array | string;
  readonly source?: never;
  readonly key?: never;
}

/**
 * Pièce jointe désignée par une CLÉ, relue au moment de l'envoi par le lecteur
 * `source` (ADR-0031 N13-D1) : le fichier partagé, le gros document. Absente à
 * l'envoi, le message échoue en la nommant.
 */
export type IMailSourceAttachment = {
  readonly [S in AttachmentSourceName]: IMailAttachmentHead & {
    /** Lecteur inscrit par `registerAttachmentSource` (`disk` est livré). */
    readonly source: S;
    /** Ce que le lecteur sait retrouver : chemin sous la racine, clé d'objet… */
    readonly key: Extract<IAttachmentSourceRegistry[S], string>;
    readonly content?: never;
  };
}[AttachmentSourceName];

/** Une pièce jointe : par ses octets, ou par une clé relue à l'envoi. */
export type IMailAttachment = IMailInlineAttachment | IMailSourceAttachment;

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
  /**
   * Pièces jointes — 20 au plus, 13 Mio au total références comprises
   * (`notification.mail.attachments`). Données à l'appel (`send`,
   * `sendTemplate`), jamais par un gabarit.
   *
   * @example
   * ```ts
   * await notifications.send("mail", {
   *   to: client.email,
   *   subject: "Votre facture 1042",
   *   text: "Vous trouverez votre facture en pièce jointe.",
   *   attachments: [
   *     { filename: "Facture 1042.pdf", content: pdf, contentType: "application/pdf" },
   *     { filename: "Conditions générales.pdf", source: "disk", key: "cgv/2026.pdf" },
   *   ],
   * });
   * ```
   */
  readonly attachments?: readonly IMailAttachment[];
}

/**
 * Pièce jointe telle qu'elle attend dans la file et dans la boîte d'envoi : les
 * octets en ligne encodés UNE fois en base64 (`base64`), au dépôt — la même
 * forme en mémoire et en base, si bien que le premier essai et le réessai
 * après redémarrage lisent la même chose (ADR-0031 N13-D3, S-notif-31).
 */
export type IStoredMailAttachment =
  | (IMailAttachmentHead & {
      /** Octets de la pièce, base64 standard (RFC 4648 §4). */
      readonly base64: string;
    })
  | (IMailAttachmentHead & {
      readonly source: string;
      readonly key: string;
    });

/**
 * Courriel tel que le canal le reçoit à chaque essai : le message déposé, ses
 * pièces jointes sous leur forme rangée ({@link IStoredMailAttachment}). Relu
 * de la base, il est revérifié avant de partir.
 */
export type IStoredMailMessage = Omit<IMailMessage, "attachments"> & {
  readonly attachments?: readonly IStoredMailAttachment[];
  /**
   * Lien de désinscription d'un message promotionnel, posé au dépôt par le
   * module (#989) — jamais par l'appelant, dont le message qui porte ce champ
   * est refusé. Devient `List-Unsubscribe` et `List-Unsubscribe-Post`.
   */
  readonly unsubscribe?: string;
};

/** Pièce jointe remise au transport : octets résolus, références relues. */
export interface IMailEnvelopeAttachment {
  readonly filename: string;
  readonly content: Uint8Array;
  readonly contentType?: string;
  readonly cid?: string;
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
  /** Pièces jointes, octets résolus. */
  readonly attachments?: readonly IMailEnvelopeAttachment[];
  /**
   * En-têtes posés par le MODULE — la désinscription d'un message promotionnel
   * (`List-Unsubscribe`, `List-Unsubscribe-Post`). Un appelant n'en pose aucun.
   */
  readonly headers?: Readonly<Record<string, string>>;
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

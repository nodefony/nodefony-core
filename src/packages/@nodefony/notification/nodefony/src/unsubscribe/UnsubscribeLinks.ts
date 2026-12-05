import { Buffer } from "node:buffer";
import {
  decryptSecret,
  deriveKey,
  encryptSecret,
  UNSUBSCRIBE_FIELD_LENGTHS,
} from "nodefony";
import { NotificationError } from "../errors/NotificationError";
import { createLinkBuilder } from "../templates/TemplateComposer";

/** Sujet d'une désinscription quand l'envoi n'en nomme pas (ADR-0031, #989 D2). */
export const DEFAULT_UNSUBSCRIBE_TOPIC = "default";

/**
 * Sujet : ce qu'un destinataire refuse (« lettre », « promotions »). Court, sans
 * espace ni caractère de contrôle — il entre dans le jeton et dans la clé du
 * registre des refus. `*` est hors alphabet : réservé à « tous les sujets »
 * (`UNSUBSCRIBE_ALL_TOPICS`, #989 D13).
 */
const TOPIC = new RegExp(
  `^[A-Za-z0-9._:-]{1,${UNSUBSCRIBE_FIELD_LENGTHS.topic}}$`,
);

/**
 * Nom de canal : même alphabet que le sujet, borné par la colonne du registre
 * des refus où il entre comme clé (#989 D10).
 */
export const CHANNEL_NAME = new RegExp(
  `^[A-Za-z0-9._:-]{1,${UNSUBSCRIBE_FIELD_LENGTHS.channel}}$`,
);

/**
 * Domaine HKDF du jeton : une clé maître partagée avec une autre brique en
 * dérive ici une sous-clé indépendante (RFC 5869 §3.2) — un jeton ne se
 * déchiffre jamais avec la clé des secrets TOTP, ni l'inverse.
 */
const TOKEN_DERIVATION = {
  salt: "nodefony/notification",
  info: "nodefony/notification/unsubscribe/v1",
} as const;

/**
 * Longueur au-delà de laquelle un jeton n'est même pas décodé. Clair au pire :
 * sujet 64 + canal 32 + message 64 octets, destinataire de 254 caractères tous
 * sur 4 octets (1 016), 3 séparateurs = 1 179 octets ; `gcm1` y ajoute 12 + 16
 * octets, base64url les porte à 1 610 caractères, plus le préfixe `gcm1.`.
 */
const MAX_TOKEN_LENGTH = 1_640;

/**
 * Ce que porte un jeton de désinscription, une fois ouvert : la clé du refus à
 * ranger (#989 D10) et le message dont le lien vient (D12).
 */
export interface IUnsubscribeClaim {
  /** Canal du message. */
  readonly channel: string;
  /** Destinataire, sous la forme normalisée qui sert de clé. */
  readonly recipient: string;
  /** Sujet refusé. */
  readonly topic: string;
  /**
   * Message dont le lien vient, ou `null` : le lien visible du corps est
   * fabriqué avant que le message ait un identifiant.
   */
  readonly messageId: string | null;
}

/** Réglages d'un {@link UnsubscribeLinks}. */
export interface IUnsubscribeLinksOptions {
  /** `notification.unsubscribe.secret`, ou `null`. */
  readonly secret: string | null;
  /** `notification.publicUrl`, ou `null`. */
  readonly publicUrl: string | null;
  /** `notification.unsubscribe.path` : chemin de la route qui reçoit le clic. */
  readonly path: string;
}

/**
 * Vérifie le sujet d'une désinscription.
 *
 * @throws NotificationError `NOTIFICATION_INVALID_TOPIC`.
 */
export function assertTopic(topic: unknown): asserts topic is string {
  if (typeof topic !== "string" || !TOPIC.test(topic)) {
    throw new NotificationError(
      `topic invalide (${JSON.stringify(topic)}) — 1 à 64 caractères parmi lettres, chiffres, « . _ : - »`,
      "NOTIFICATION_INVALID_TOPIC",
    );
  }
}

/**
 * Ramène une adresse courriel à la forme qui sert de clé de désinscription :
 * l'adresse seule (`Ada <ada@x.org>` → `ada@x.org`), en minuscules. Minuscules
 * sur la partie locale comprise : RFC 5321 §2.4 la dit sensible à la casse,
 * mais une liste de refus doit couvrir LARGE — confondre `Ada@` et `ada@`
 * n'expose personne à un message refusé, l'inverse si.
 *
 * Une chaîne qui porte PLUSIEURS adresses (`a@x, Bob <b@y>`) n'en rend
 * aucune : `nodemailer` écrirait aux deux, quand on n'en retiendrait qu'une.
 *
 * @returns l'adresse normalisée, ou `null` si ce n'est pas UNE adresse.
 */
export function normalizeMailAddress(value: string): string | null {
  if (value.indexOf("@") !== value.lastIndexOf("@")) return null;
  const open = value.lastIndexOf("<");
  const close = value.lastIndexOf(">");
  // Rien après le chevron fermant : `Ada <a@x>, Bob` porte deux destinataires.
  if (close !== -1 && value.slice(close + 1).trim() !== "") return null;
  const address = (
    open !== -1 && close > open ? value.slice(open + 1, close) : value
  ).trim();
  const at = address.lastIndexOf("@");
  if (at <= 0 || at === address.length - 1 || /[\s<>,]/.test(address)) {
    return null;
  }
  return address.toLowerCase();
}

/**
 * Fabrique et ouvre les liens de désinscription en un clic (RFC 8058, #989 D4) :
 * le jeton porte le destinataire et le sujet, CHIFFRÉS et authentifiés par
 * AES-256-GCM — opaque (l'adresse n'apparaît pas dans les journaux d'accès) et
 * infalsifiable (RFC 8058 §3.1 et §6), sans écriture en base à l'envoi. Il
 * n'expire pas : un clic sur un courriel ancien doit toujours désinscrire.
 *
 * Indisponible (clé ou adresse publique HTTPS absente) : le démarrage n'est
 * jamais bloqué, chaque envoi promotionnel est refusé en nommant la cause.
 */
export class UnsubscribeLinks {
  /** Pourquoi aucun lien ne peut être fabriqué, ou `null` s'il le peut. */
  readonly unavailable: string | null;
  /** `https://…/chemin/` : tout lien commence ainsi (contrôle du corps, #989 D9). */
  readonly prefix: string | null;
  readonly #key: Buffer | null;

  constructor(options: IUnsubscribeLinksOptions) {
    const { secret, publicUrl, path } = options;
    if (secret === null) {
      this.unavailable =
        "notification.unsubscribe.secret n'est pas configurée (NF_NOTIFICATION_UNSUBSCRIBE_SECRET)";
    } else if (publicUrl === null) {
      this.unavailable =
        "notification.publicUrl n'est pas configurée (NF_NOTIFICATION_PUBLIC_URL)";
    } else if (!publicUrl.startsWith("https://")) {
      this.unavailable =
        "notification.publicUrl n'est pas en https — RFC 8058 §3.1 exige un lien HTTPS";
    } else {
      this.unavailable = null;
    }
    if (this.unavailable === null && secret !== null) {
      this.#key = deriveKey(secret, TOKEN_DERIVATION);
      this.prefix = `${createLinkBuilder(publicUrl)(path)}/`;
    } else {
      this.#key = null;
      this.prefix = null;
    }
  }

  /**
   * Lien de désinscription d'un destinataire pour un sujet, sur un canal.
   *
   * @param channel - nom du canal, conforme à {@link CHANNEL_NAME}.
   * @param recipient - destinataire déjà normalisé par le canal.
   * @param topic - sujet vérifié.
   * @param messageId - message qui porte le lien, ou `null` s'il n'en a pas
   *   encore (lien du corps, fabriqué avant le dépôt).
   * @throws NotificationError `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE`, avec la
   *   cause ; `NOTIFICATION_PROMOTIONAL_RECIPIENT` pour un destinataire plus
   *   long que sa colonne du registre — son refus ne pourrait pas être rangé.
   */
  url(
    channel: string,
    recipient: string,
    topic: string,
    messageId: string | null,
  ): string {
    if (this.#key === null || this.prefix === null) {
      throw new NotificationError(
        `message promotionnel refusé : aucun lien de désinscription possible — ${this.unavailable ?? "indisponible"}`,
        "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE",
      );
    }
    if (recipient.length > UNSUBSCRIBE_FIELD_LENGTHS.recipient) {
      throw new NotificationError(
        `message promotionnel refusé : destinataire de plus de ${UNSUBSCRIBE_FIELD_LENGTHS.recipient} caractères (RFC 5321 §4.5.3.1.3)`,
        "NOTIFICATION_PROMOTIONAL_RECIPIENT",
        { channel },
      );
    }
    // Sujet, canal et identifiant ne portent pas de saut de ligne (alphabets,
    // UUID) : ils séparent sans ambiguïté ; le destinataire, en dernier, garde
    // tout le reste.
    const token = encryptSecret(
      Buffer.from(
        `${topic}\n${channel}\n${messageId ?? ""}\n${recipient}`,
        "utf8",
      ),
      this.#key,
    );
    return this.prefix + token;
  }

  /**
   * Ouvre un jeton reçu au clic.
   *
   * @returns la clé du refus et le message d'origine, ou `null` pour un jeton
   *   illisible, altéré, scellé par une autre clé, ou quand aucune clé n'est
   *   configurée — jamais d'exception : le jeton vient d'un inconnu.
   */
  open(token: string): IUnsubscribeClaim | null {
    if (this.#key === null || token.length > MAX_TOKEN_LENGTH) return null;
    let plain: string;
    try {
      plain = decryptSecret(token, this.#key).toString("utf8");
    } catch {
      return null;
    }
    const afterTopic = plain.indexOf("\n");
    const afterChannel = plain.indexOf("\n", afterTopic + 1);
    const afterMessage = plain.indexOf("\n", afterChannel + 1);
    if (afterTopic === -1 || afterChannel === -1 || afterMessage === -1) {
      return null;
    }
    const topic = plain.slice(0, afterTopic);
    const channel = plain.slice(afterTopic + 1, afterChannel);
    const messageId = plain.slice(afterChannel + 1, afterMessage);
    const recipient = plain.slice(afterMessage + 1);
    if (
      !TOPIC.test(topic) ||
      !CHANNEL_NAME.test(channel) ||
      messageId.length > UNSUBSCRIBE_FIELD_LENGTHS.messageId ||
      recipient.length === 0 ||
      recipient.length > UNSUBSCRIBE_FIELD_LENGTHS.recipient
    ) {
      return null;
    }
    return {
      channel,
      recipient,
      topic,
      messageId: messageId === "" ? null : messageId,
    };
  }
}

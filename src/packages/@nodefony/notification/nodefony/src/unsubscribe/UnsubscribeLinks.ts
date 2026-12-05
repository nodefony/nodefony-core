import { Buffer } from "node:buffer";
import { decryptSecret, deriveKey, encryptSecret } from "nodefony";
import { NotificationError } from "../errors/NotificationError";
import { createLinkBuilder } from "../templates/TemplateComposer";

/** Sujet d'une désinscription quand l'envoi n'en nomme pas (ADR-0031, #989 D2). */
export const DEFAULT_UNSUBSCRIBE_TOPIC = "default";

/**
 * Sujet : ce qu'un destinataire refuse (« lettre », « promotions »). Court, sans
 * espace ni caractère de contrôle — il entre dans le jeton et, plus tard, dans
 * la clé du registre des refus.
 */
const TOPIC = /^[A-Za-z0-9._:-]{1,64}$/;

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
 * Longueur au-delà de laquelle un jeton n'est même pas décodé : base64url du
 * format `gcm1` (12 + 16 octets d'en-tête) pour un sujet de 64 et une adresse
 * de 320 octets (RFC 5321 §4.5.3.1) tient sous 600 caractères.
 */
const MAX_TOKEN_LENGTH = 640;

/** Ce que porte un jeton de désinscription, une fois ouvert. */
export interface IUnsubscribeClaim {
  /** Destinataire, sous la forme normalisée qui sert de clé. */
  readonly recipient: string;
  /** Sujet refusé. */
  readonly topic: string;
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
   * Lien de désinscription d'un destinataire pour un sujet.
   *
   * @param recipient - destinataire déjà normalisé par le canal.
   * @param topic - sujet vérifié.
   * @throws NotificationError `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE`, avec la cause.
   */
  url(recipient: string, topic: string): string {
    if (this.#key === null || this.prefix === null) {
      throw new NotificationError(
        `message promotionnel refusé : aucun lien de désinscription possible — ${this.unavailable ?? "indisponible"}`,
        "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE",
      );
    }
    // Le sujet ne porte pas de saut de ligne (TOPIC) : il sépare sans ambiguïté.
    const token = encryptSecret(
      Buffer.from(`${topic}\n${recipient}`, "utf8"),
      this.#key,
    );
    return this.prefix + token;
  }

  /**
   * Ouvre un jeton reçu au clic.
   *
   * @returns destinataire et sujet, ou `null` pour un jeton illisible, altéré,
   *   scellé par une autre clé, ou quand aucune clé n'est configurée — jamais
   *   d'exception : le jeton vient d'un inconnu.
   */
  open(token: string): IUnsubscribeClaim | null {
    if (this.#key === null || token.length > MAX_TOKEN_LENGTH) return null;
    let plain: string;
    try {
      plain = decryptSecret(token, this.#key).toString("utf8");
    } catch {
      return null;
    }
    const cut = plain.indexOf("\n");
    if (cut === -1) return null;
    const topic = plain.slice(0, cut);
    const recipient = plain.slice(cut + 1);
    if (!TOPIC.test(topic) || recipient.length === 0) return null;
    return { recipient, topic };
  }
}

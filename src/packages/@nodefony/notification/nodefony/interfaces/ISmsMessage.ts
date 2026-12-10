import type { DeliveryOutcome } from "nodefony";
import type { IChannelDelivery } from "./INotificationChannel";

/**
 * Message du canal `sms` : un texte vers UN numéro de téléphone.
 *
 * Aucune norme ouverte n'existe pour envoyer un SMS : le module ne livre pas de
 * fournisseur, il livre le canal qui garde les messages (forme, numéro,
 * longueur) et la règle qu'un fournisseur suit, {@link ISmsProvider}
 * (ADR-0031 N9).
 *
 * @example
 * ```ts
 * await notifications.send("sms", {
 *   to: "+33612345678",
 *   text: "Sonde 12 : seuil dépassé (92 °C)",
 * });
 * ```
 */
export interface ISmsMessage {
  /**
   * Numéro du destinataire au format E.164 (UIT-T) : `+`, indicatif du pays,
   * numéro, sans espace ni séparateur — 15 chiffres au plus.
   */
  readonly to: string;
  /**
   * Texte du message, non vide. Sa longueur maximale (en unités UTF-16) est
   * celle que déclare le fournisseur, sinon {@link SMS_TEXT_MAX_LENGTH}. Le
   * découpage en segments est l'affaire du fournisseur.
   */
  readonly text: string;
}

/**
 * Contrat d'un fournisseur SMS : il remet UN message par l'API de son
 * opérateur et rend un verdict. Il vit dans son propre paquet et s'inscrit
 * enveloppé dans le canal du module — `registerChannel(new SmsChannel(fournisseur))` —
 * qui lui apporte la file, les réessais, le rangement en base, les compteurs et
 * les gardes (ADR-0031 N9, S-notif-22).
 *
 * Le contrat ne s'enrichit que par des membres FACULTATIFS : un fournisseur
 * écrit pour cette version compile et fonctionne avec les suivantes
 * (S-notif-15).
 */
export interface ISmsProvider {
  /** Nom du fournisseur, pour le journal et les erreurs — jamais un secret. */
  readonly name: string;
  /**
   * Numéro E.164 auquel ce fournisseur remet TOUJOURS — pour un fournisseur
   * qui n'écrit qu'à la ligne de son titulaire (alerte à l'exploitant).
   * Posé, le canal refuse au dépôt tout message vers un autre numéro
   * (`NOTIFICATION_SMS_RECIPIENT_REFUSED`). Absent : le fournisseur choisit
   * son destinataire.
   */
  readonly fixedRecipient?: string;
  /**
   * Longueur maximale d'un texte que ce fournisseur accepte (unités UTF-16,
   * entier ≥ 1) ; le canal refuse au dépôt un texte plus long. Elle ne fait que
   * RÉDUIRE la borne du module ({@link SMS_TEXT_MAX_LENGTH}), jamais la relever ;
   * absente, c'est elle qui s'applique.
   */
  readonly maxTextLength?: number;
  /**
   * Remet le message. Le canal l'a revérifié juste avant : le numéro est en
   * E.164, le texte dans la longueur déclarée.
   *
   * @param delivery - `delivery.messageId` est le même à chaque essai : à
   *   transmettre au fournisseur qui sait dédupliquer.
   * @returns `sent`, `retry` (passager, réessayé par la file), `failed`
   *   (définitif) ou `cancelled`. Une exception compte comme un échec définitif.
   */
  deliver(
    message: ISmsMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome>;
}

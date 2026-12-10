import type { DeliveryOutcome } from "nodefony";
import type { IChannelDelivery } from "./INotificationChannel";

/**
 * Message du canal `mobilePush` : une notification poussée vers UNE
 * application mobile installée, désignée par son jeton d'appareil.
 *
 * L'envoi passe par des services propres à Apple (APNs) et à Google (FCM),
 * sans norme ouverte commune : le module ne livre pas de fournisseur, il livre
 * le canal qui garde les messages et la règle qu'un fournisseur suit,
 * {@link IMobilePushProvider} (ADR-0031 N9). La notification du NAVIGATEUR,
 * elle, a sa norme : canal `webPush`.
 *
 * @example
 * ```ts
 * await notifications.send("mobilePush", {
 *   token: device.pushToken,
 *   title: "Commande expédiée",
 *   body: "Livraison prévue jeudi.",
 *   data: { orderId: "A-1042" },
 * });
 * ```
 */
export interface IMobilePushMessage {
  /**
   * Jeton de l'appareil, tel que l'application mobile l'a reçu de son service
   * de poussée : caractères ASCII visibles, sans blanc, 4 096 au plus.
   */
  readonly token: string;
  /** Titre affiché, facultatif. */
  readonly title?: string;
  /**
   * Texte affiché, non vide. `title`, `body` et `data` sérialisé pèsent
   * ENSEMBLE {@link MOBILE_PUSH_PAYLOAD_MAX_BYTES} octets UTF-8 au plus — la
   * charge qu'APNs comme FCM acceptent.
   */
  readonly body: string;
  /** Données passées à l'application, objet JSON fidèle (sans `Date`, octets, classe). */
  readonly data?: Readonly<Record<string, unknown>>;
  /**
   * Durée pendant laquelle le service de poussée garde la notification pour un
   * appareil éteint, en secondes (entier, 0 à 2 419 200 — 28 jours). Absente :
   * le défaut du fournisseur.
   */
  readonly ttl?: number;
}

/**
 * Contrat d'un fournisseur de poussée mobile : il remet UN message par l'API
 * de son service (APNs, FCM…) et rend un verdict. Il vit dans son propre
 * paquet et s'inscrit enveloppé dans le canal du module —
 * `registerChannel(new MobilePushChannel(fournisseur))` — qui lui apporte la
 * file, les réessais, le rangement en base, les compteurs et les gardes
 * (ADR-0031 N9, S-notif-22).
 *
 * Le contrat ne s'enrichit que par des membres FACULTATIFS : un fournisseur
 * écrit pour cette version compile et fonctionne avec les suivantes
 * (S-notif-15).
 */
export interface IMobilePushProvider {
  /** Nom du fournisseur, pour le journal et les erreurs — jamais un secret. */
  readonly name: string;
  /**
   * Remet le message. Le canal l'a revérifié juste avant.
   *
   * @param delivery - `delivery.messageId` est le même à chaque essai : à
   *   transmettre au service qui sait dédupliquer (`apns-collapse-id`…).
   * @returns `sent`, `retry` (passager, réessayé par la file), `failed`
   *   (définitif) ou `cancelled`. Une exception compte comme un échec définitif.
   */
  deliver(
    message: IMobilePushMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome>;
}

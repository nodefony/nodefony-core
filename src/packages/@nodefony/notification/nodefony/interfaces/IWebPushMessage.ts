/**
 * Abonnement d'un navigateur aux notifications poussées : ce que rend
 * `PushSubscription.toJSON()` côté navigateur (W3C Push API), rangé tel quel
 * par l'application avec le compte qui l'a créé.
 */
export interface IWebPushSubscription {
  /** Adresse du service de poussée propre à cet abonnement (`https:`). */
  readonly endpoint: string;
  readonly keys: {
    /** Clé publique P-256 du navigateur, point non compressé (65 octets) en base64url. */
    readonly p256dh: string;
    /** Secret d'authentification de 16 octets, en base64url (RFC 8291 §3.2). */
    readonly auth: string;
  };
}

/** Urgence d'un message (RFC 8030 §5.3) : le téléphone en économie d'énergie n'est réveillé que pour `high`. */
export type WebPushUrgency = "very-low" | "low" | "normal" | "high";

/**
 * Message du canal `webPush` : une notification affichée par le navigateur du
 * destinataire même application FERMÉE, via le service de poussée de ce
 * navigateur (RFC 8030), chiffrée pour lui seul (RFC 8291).
 *
 * Le navigateur reçoit la même charge que le canal `inApp`
 * (`IInAppNotification` : `kind`, `messageId`, `title`, `body`, `data`) ; le
 * service worker de l'application l'affiche (`showNotification`).
 *
 * @example
 * ```ts
 * await notifications.send("webPush", {
 *   subscription: row.subscription, // PushSubscription.toJSON() rangé à l'abonnement
 *   title: "Commande expédiée",
 *   body: "Votre colis part aujourd'hui",
 *   data: { url: "/commandes/42" },
 * });
 * ```
 */
export interface IWebPushMessage {
  /** Abonnement du navigateur destinataire (`PushSubscription.toJSON()`). */
  readonly subscription: IWebPushSubscription;
  /** Texte de la notification. */
  readonly body: string;
  /** Titre court. */
  readonly title?: string;
  /** Données libres pour le service worker (lien, identifiant d'objet) : objet JSON simple. */
  readonly data?: Readonly<Record<string, unknown>>;
  /**
   * Durée de garde par le service de poussée si le navigateur est hors ligne,
   * en secondes (RFC 8030 §5.2) ; défaut 86 400 (un jour). `0` : remis
   * maintenant ou jamais.
   */
  readonly ttl?: number;
  /** Urgence (RFC 8030 §5.3) ; défaut `normal`. */
  readonly urgency?: WebPushUrgency;
  /**
   * Sujet de remplacement (RFC 8030 §5.4) : un message en attente du même
   * sujet est remplacé par celui-ci. 32 caractères base64url au plus ; ni
   * chiffré ni authentifié — rien de confidentiel.
   */
  readonly topic?: string;
}

/** Abonnement constaté expiré par le service de poussée (réponse 404 ou 410). */
export interface IWebPushExpiry {
  /** Adresse de l'abonnement à supprimer côté application. */
  readonly endpoint: string;
  /** Message qui l'a constaté. */
  readonly messageId: string;
  /** Statut rendu : 404 ou 410. */
  readonly status: number;
}

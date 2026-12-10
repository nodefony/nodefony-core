import type { DeliveryOutcome } from "nodefony";
import {
  SmsChannel,
  type IChannelDelivery,
  type ISmsMessage,
  type ISmsProvider,
  type NotifierLogSeverity,
} from "@nodefony/notification";

/** Ce que le fournisseur doit savoir de la configuration du module. */
export interface IFreeMobileSettings {
  /** Identifiant de l'abonné. */
  readonly user: string;
  /** Clé du service — un SECRET. */
  readonly key: string;
  /** Ligne de l'abonné, en E.164 : le seul destinataire. */
  readonly owner: string;
  /** Adresse de l'API. */
  readonly endpoint: string;
  /** Délai d'une requête, en millisecondes. */
  readonly timeoutMs: number;
}

/** Journal du fournisseur ; la ligne ne porte jamais la clé ni l'adresse appelée. */
export type FreeMobileLog = (
  message: string,
  severity: NotifierLogSeverity,
) => void;

/**
 * Traduit un statut de l'API Free Mobile en verdict de la file.
 *
 * L'API rend cinq codes : 200 envoyé · 400 paramètre manquant · 402 trop
 * d'envois en trop peu de temps · 403 service inactif ou identifiants faux ·
 * 500 erreur chez Free. Seuls 402 et les 5xx sont passagers : la file les
 * réessaie, avec son délai croissant. Un 400 ou un 403 se répéterait à
 * l'identique — échec définitif.
 *
 * @param status - statut HTTP rendu par l'API.
 * @returns `sent`, `retry` ou `failed`.
 */
export function classifyFreeMobileStatus(status: number): DeliveryOutcome {
  if (status === 200) return "sent";
  if (status === 402 || status >= 500) return "retry";
  return "failed";
}

/** Motif journalisé d'un statut qui n'est pas un envoi, avec sa gravité. */
function describeStatus(
  status: number,
): readonly [string, NotifierLogSeverity] | null {
  switch (status) {
    case 200:
      return null;
    case 400:
      return ["paramètre manquant (400)", "ERROR"];
    case 402:
      return ["trop d'envois en trop peu de temps (402), réessai", "WARNING"];
    case 403:
      return [
        "refusé (403) : service « Notifications par SMS » inactif, ou identifiants faux — NF_SMS_FREE_MOBILE_USER / NF_SMS_FREE_MOBILE_KEY",
        "ERROR",
      ];
    default:
      return status >= 500
        ? [`erreur chez Free (${status}), réessai`, "WARNING"]
        : [`statut inattendu (${status})`, "ERROR"];
  }
}

/**
 * Fournisseur SMS de l'API « Notifications par SMS » de Free Mobile : un SMS
 * vers la SEULE ligne de l'abonné — une alerte à l'exploitant (astreinte, fin
 * de tâche, panne), jamais un envoi à des clients.
 *
 * Il ne fait qu'un appel et rend un verdict ; file, réessais, rangement et
 * gardes viennent du canal `sms` qui l'enveloppe. La ligne est déclarée
 * (`fixedRecipient`) : le canal refuse au dépôt tout autre numéro.
 *
 * Identifiant, clé et texte partent dans le CORPS d'un `POST` JSON, jamais
 * dans l'adresse : une URL finit dans des journaux de proxy. Aucune
 * redirection n'est suivie — elle renverrait la clé ailleurs : un 3xx est un
 * échec définitif.
 *
 * ⚠️ L'API n'a pas de clé d'idempotence : une réponse perdue APRÈS l'envoi
 * fait réessayer la file, et la ligne reçoit le SMS deux fois.
 */
export class FreeMobileSmsProvider implements ISmsProvider {
  readonly name = "free-mobile";
  readonly fixedRecipient: string;
  readonly #user: string;
  readonly #key: string;
  readonly #endpoint: string;
  readonly #timeoutMs: number;
  readonly #log: FreeMobileLog | null;

  /**
   * @param settings - identifiants, ligne, adresse et délai.
   * @param log - journal ; absent : silencieux.
   */
  constructor(settings: IFreeMobileSettings, log: FreeMobileLog | null = null) {
    this.fixedRecipient = settings.owner;
    this.#user = settings.user;
    this.#key = settings.key;
    this.#endpoint = settings.endpoint;
    this.#timeoutMs = settings.timeoutMs;
    this.#log = log;
  }

  /**
   * Envoie le texte à la ligne de l'abonné.
   *
   * @param message - le SMS ; `to` est la ligne de l'abonné, le canal l'a vérifié.
   * @param delivery - identifiant et rang de l'essai, pour le journal.
   * @returns le verdict de {@link classifyFreeMobileStatus} ; une API
   *   injoignable ou trop lente vaut `retry`.
   */
  async deliver(
    message: ISmsMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    let status: number;
    try {
      const response = await fetch(this.#endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          user: this.#user,
          pass: this.#key,
          msg: message.text,
        }),
        // Une redirection n'est jamais suivie : elle renverrait la clé ailleurs.
        // Le 3xx est rendu tel quel, et classé en échec définitif.
        redirect: "manual",
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      status = response.status;
      // Le corps ne porte rien d'utile : le relâcher libère la connexion.
      await response.body?.cancel();
    } catch (error) {
      this.#log?.(
        `SMS ${delivery.messageId} : Free Mobile injoignable (${reasonOf(error)}), réessai`,
        "WARNING",
      );
      return "retry";
    }
    const described = describeStatus(status);
    if (described !== null) {
      this.#log?.(`SMS ${delivery.messageId} : ${described[0]}`, described[1]);
    }
    return classifyFreeMobileStatus(status);
  }
}

/**
 * Motif court d'un échec réseau — le NOM de l'erreur et son code système,
 * jamais un message libre qui pourrait citer la requête.
 */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return "erreur inconnue";
  if (error.name === "TimeoutError") return "délai dépassé";
  const cause: unknown = error.cause;
  if (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    typeof cause.code === "string"
  ) {
    return cause.code;
  }
  return error.name;
}

/**
 * Bâtit le canal `sms` du fournisseur Free Mobile, prêt à inscrire.
 *
 * @param settings - identifiants, ligne, adresse et délai.
 * @param log - journal du canal et du fournisseur.
 * @returns le canal ; il refuse au dépôt tout numéro autre que la ligne.
 * @throws NotificationError `NOTIFICATION_INVALID_PROVIDER` si la ligne n'est
 *   pas en E.164 (la configuration l'a normalement déjà refusé).
 */
export function createFreeMobileSmsChannel(
  settings: IFreeMobileSettings,
  log: FreeMobileLog | null = null,
): SmsChannel {
  return new SmsChannel(
    new FreeMobileSmsProvider(settings, log),
    log === null ? {} : { log },
  );
}

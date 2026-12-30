import { createPrivateKey, type KeyObject } from "node:crypto";
import type { DeliveryOutcome } from "nodefony";
import type {
  IChannelDelivery,
  IDepositContext,
  INotificationChannel,
} from "../../interfaces/INotificationChannel";
import type {
  IMailEnvelope,
  IMailEnvelopeAttachment,
  IMailMessage,
  IMailTransport,
  IStoredMailMessage,
} from "../../interfaces/IMailMessage";
import defaults from "../../config/config";
import { TRANSACTIONAL, isObject, type NotifierLogSeverity } from "../Notifier";
import { NotificationError } from "../errors/NotificationError";
import {
  checkAttachments,
  findRepeatedInlineReferences,
  prepareMailMessage,
  resolveAttachments,
  type AttachmentSourceLookup,
  type IAttachmentLimits,
} from "./mailAttachments";
import { normalizeMailAddress } from "../unsubscribe/UnsubscribeLinks";

/**
 * Lien de désinscription tel qu'il peut entrer dans `List-Unsubscribe` : HTTPS
 * (RFC 8058 §3.1), sans blanc, chevron, virgule ni guillemet — ce qui fermerait
 * le `<…>` de RFC 2369 §2 ou ouvrirait une seconde adresse.
 */
const UNSUBSCRIBE_URL = /^https:\/\/[^\s<>,"]+$/;

/** Valeur de `List-Unsubscribe-Post` (RFC 8058 §3.1) — la seule. */
export const LIST_UNSUBSCRIBE_POST = "List-Unsubscribe=One-Click";

/**
 * En-têtes de désinscription en un clic d'un courriel promotionnel (#989 D8) :
 * `List-Unsubscribe` au format RFC 2369 §2 (adresses entre chevrons, par ordre
 * de préférence, un seul champ), le lien HTTPS d'abord, l'adresse `mailto:`
 * facultative ensuite ; et `List-Unsubscribe-Post` (RFC 8058 §3.1).
 *
 * @param url - lien HTTPS à jeton.
 * @param mailto - `notification.unsubscribe.mailto`, ou `null`.
 */
export function unsubscribeHeaders(
  url: string,
  mailto: string | null,
): Readonly<Record<string, string>> {
  return {
    "List-Unsubscribe":
      mailto === null
        ? `<${url}>`
        : `<${url}>, <mailto:${mailto}?subject=unsubscribe>`,
    "List-Unsubscribe-Post": LIST_UNSUBSCRIBE_POST,
  };
}

/** Aucun lecteur inscrit : toute référence est refusée, nommée. */
const NO_SOURCES: AttachmentSourceLookup = () => undefined;

/** Nom du canal courriel au registre. */
export const MAIL_CHANNEL = "mail";

/** Fin de ligne, sous toutes ses formes : un en-tête n'en porte aucune (RFC 5322 §2.2). */
const LINE_BREAK = /[\r\n]/;

/** Domaine de l'adresse : `a@b.example` ou `Nom <a@b.example>`. */
const ADDRESS_DOMAIN = /@([^\s<>@]+)>?\s*$/;

/**
 * Clés de la requête d'URL que `nodemailer` appliquerait par-dessus nos options
 * (`shared/index.ts#parseConnectionUrl` : toute clé de premier niveau, et l'URL
 * l'emporte) — retirées, avec leur motif.
 */
const FORBIDDEN_URL_KEYS: Readonly<Record<string, string>> = {
  debug: "écrit le corps des messages dans le journal (S-notif-20)",
  logger: "journalise la session SMTP (S-notif-20)",
  transactionLog: "journalise les commandes SMTP (S-notif-20)",
  sendmail: "remplace SMTP par un processus local",
  streamTransport: "remplace SMTP",
  jsonTransport: "remplace SMTP",
  SES: "remplace SMTP",
  disableFileAccess: "rouvrirait la lecture de fichiers par le message",
  disableUrlAccess: "rouvrirait le téléchargement d'URL par le message",
};

/**
 * Codes `nodemailer` sans réponse du serveur qui méritent un nouvel essai : le
 * réseau, pas le message (`nodemailer` docs/errors.md, « Handling specific
 * error types »).
 */
const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  "ECONNECTION",
  "ETIMEDOUT",
  "EDNS",
  "ESOCKET",
]);

/** Ce que l'URL de connexion devient avant d'être donnée à `nodemailer`. */
export interface IMailConnection {
  /** URL nettoyée, mot de passe compris — jamais journalisée. */
  readonly href: string;
  /** `smtp(s)://hôte:port`, sans identifiants : ce que le journal peut dire. */
  readonly display: string;
  /** Clés retirées de la requête, avec leur motif. */
  readonly removed: readonly string[];
  /** Renoncements au chiffrement que l'URL demande EXPLICITEMENT — gardés, mais avertis. */
  readonly warnings: readonly string[];
}

/**
 * Options de la requête qui affaiblissent le chiffrement : permises (un relais
 * interne peut l'exiger), jamais en silence.
 */
const WEAKENING_URL_KEYS: ReadonlyArray<readonly [string, string]> = [
  [
    "requireTLS",
    "les identifiants partent en clair si le serveur ne propose pas STARTTLS",
  ],
  ["tls.rejectUnauthorized", "le certificat du serveur n'est pas vérifié"],
];

/** Les écritures que nodemailer lit comme « faux », sans égard à la casse. */
const FALSE_WORDS: ReadonlySet<string> = new Set(["false", "no", "off", "0"]);

/**
 * Lit une option comme nodemailer : absente, vide, illisible ou répétée, elle
 * retombe du côté du chiffrement ; seule une valeur unique y renonce.
 *
 * @returns l'écriture qui renonce, ou `null` si le chiffrement tient.
 */
function readRenouncement(params: URLSearchParams, key: string): string | null {
  const [value, repeated] = params.getAll(key);
  if (value === undefined || repeated !== undefined) {
    return null;
  }
  const word = value.trim().toLowerCase();
  return FALSE_WORDS.has(word) ? word : null;
}

/**
 * Lit l'URL SMTP de la configuration et retire les options que la requête
 * ferait passer devant les nôtres (journal du contenu, autre transport, accès
 * aux fichiers).
 *
 * @param raw - `notification.mail.url`, déjà validée `smtp://` ou `smtps://`.
 * @throws NotificationError `NOTIFICATION_MAIL_URL` si l'URL ne se lit pas.
 */
export function readMailConnection(raw: string): IMailConnection {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // Jamais l'URL dans le message : elle porte le mot de passe.
    throw new NotificationError(
      "notification.mail.url illisible",
      "NOTIFICATION_MAIL_URL",
    );
  }
  const removed: string[] = [];
  // La liste des interdits, pas la requête : on ne retire jamais pendant
  // qu'on parcourt ce qu'on retire.
  for (const [key, reason] of Object.entries(FORBIDDEN_URL_KEYS)) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      removed.push(`${key} (${reason})`);
    }
  }
  // STARTTLS retiré par un tiers sur le chemin (RFC 3207 §6) : sans
  // `requireTLS`, nodemailer envoie AUTH en clair — vu sur le fil
  // (`tests/mailChannel.attack.test.ts`). Des identifiants sur smtp:// imposent
  // donc le chiffrement ; seul un `requireTLS=false` ÉCRIT y renonce.
  const hasCredentials = url.username !== "" || url.password !== "";
  if (
    url.protocol === "smtp:" &&
    hasCredentials &&
    !url.searchParams.has("requireTLS")
  ) {
    url.searchParams.set("requireTLS", "true");
  }
  const warnings: string[] = [];
  for (const [key, risk] of WEAKENING_URL_KEYS) {
    const value = readRenouncement(url.searchParams, key);
    if (value !== null) {
      warnings.push(`${key}=${value} : ${risk}`);
    }
  }
  return {
    href: url.href,
    display: `${url.protocol}//${url.host}`,
    removed,
    warnings,
  };
}

function isAddressList(value: unknown): value is string | readonly string[] {
  if (typeof value === "string") return value.length > 0;
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => typeof entry === "string" && entry.length > 0)
  );
}

function invalid(field: string, why: string): NotificationError {
  return new NotificationError(
    `courriel : ${field} ${why}`,
    "NOTIFICATION_MAIL_INVALID",
    { field },
  );
}

/** Refuse toute fin de ligne dans la valeur d'un en-tête (S-notif-16). */
function assertHeader(field: string, value: string | readonly string[]): void {
  const values = typeof value === "string" ? [value] : value;
  for (const entry of values) {
    if (LINE_BREAK.test(entry)) {
      throw new NotificationError(
        `courriel : fin de ligne refusée dans l'en-tête ${field}`,
        "NOTIFICATION_MAIL_HEADER_INJECTION",
        { field },
      );
    }
  }
}

/** Champ d'adresses facultatif : absent, ou une adresse ou une liste, sans fin de ligne. */
function checkOptionalAddresses(
  m: Record<string, unknown>,
  field: "cc" | "bcc",
): void {
  const value = m[field];
  if (value === undefined) return;
  if (!isAddressList(value)) {
    throw invalid(field, "doit être une adresse ou une liste d'adresses");
  }
  assertHeader(field, value);
}

/** Chaîne facultative : absente, ou une chaîne. */
function readOptionalString(
  m: Record<string, unknown>,
  field: "from" | "replyTo" | "text" | "html",
): string | undefined {
  const value = m[field];
  if (value === undefined || typeof value === "string") return value;
  throw invalid(field, "doit être une chaîne");
}

/**
 * Vérifie un courriel et résout son expéditeur — au dépôt (`validate`) comme à
 * chaque essai (un message relu en base n'est pas passé par le dépôt de cette
 * version). Refuse toute fin de ligne dans un en-tête (S-notif-16) : `nodemailer`
 * la remplacerait par une espace (`MimeNode.encodeHeaderValue`), l'appelant ne
 * l'apprendrait jamais.
 *
 * @param message - le message déposé, non encore typé.
 * @param defaultFrom - `notification.mail.from`, ou `null`.
 * @returns l'expéditeur retenu.
 * @throws NotificationError `NOTIFICATION_MAIL_INVALID` (champ manquant ou mal
 *   typé) ou `NOTIFICATION_MAIL_HEADER_INJECTION`, nommant le champ.
 */
export function checkMailMessage(
  message: unknown,
  defaultFrom: string | null,
): string {
  if (!isObject(message)) throw invalid("message", "doit être un objet");
  const { to, subject } = message;
  if (!isAddressList(to)) throw invalid("to", "manque ou est vide");
  if (typeof subject !== "string") throw invalid("subject", "manque");
  const text = readOptionalString(message, "text");
  const html = readOptionalString(message, "html");
  if (text === undefined && html === undefined) {
    throw invalid("text/html", "manquent : il faut un corps");
  }
  const from = readOptionalString(message, "from") ?? defaultFrom;
  if (from === null) {
    throw invalid(
      "from",
      "manque, et notification.mail.from n'est pas configuré",
    );
  }
  if (!ADDRESS_DOMAIN.test(from)) {
    throw invalid("from", "n'a pas de domaine (adresse@domaine)");
  }
  assertHeader("subject", subject);
  assertHeader("from", from);
  assertHeader("to", to);
  checkOptionalAddresses(message, "cc");
  checkOptionalAddresses(message, "bcc");
  const replyTo = readOptionalString(message, "replyTo");
  if (replyTo !== undefined) assertHeader("replyTo", replyTo);
  return from;
}

/**
 * `Message-ID` du courriel, dérivé de l'identifiant stable du message
 * (ADR-0031 N4) : le même à chaque essai, sur le domaine de l'expéditeur
 * (RFC 5322 §3.6.4, `id-left "@" id-right`).
 */
export function mailMessageId(messageId: string, from: string): string {
  const domain = ADDRESS_DOMAIN.exec(from)?.[1] ?? "localhost";
  return `<${messageId}@${domain}>`;
}

/**
 * Verdict d'un envoi en échec, d'après l'erreur `nodemailer` (docs/errors.md,
 * « Permanent and transient failures ») : `permanent` tranche quand le serveur
 * a répondu ; sinon le code — le réseau se réessaie, le reste non (identifiants,
 * TLS, configuration, annulation).
 */
export function classifyMailError(error: unknown): DeliveryOutcome {
  if (!isObject(error)) return "failed";
  const { permanent, code } = error;
  if (permanent === true) return "failed";
  if (permanent === false) return "retry";
  return typeof code === "string" && TRANSIENT_CODES.has(code)
    ? "retry"
    : "failed";
}

/** Ce que l'erreur peut dire au journal : codes, jamais adresse ni texte du serveur. */
function describeMailError(error: unknown): string {
  if (!isObject(error)) return "erreur inconnue";
  const { code, responseCode, command } = error;
  const parts: string[] = [];
  if (typeof code === "string") parts.push(code);
  if (typeof responseCode === "number") parts.push(String(responseCode));
  if (typeof command === "string") parts.push(`pendant ${command}`);
  return parts.length === 0
    ? error instanceof Error
      ? error.name
      : "erreur inconnue"
    : parts.join(" ");
}

/**
 * En-têtes couverts par la signature DKIM (`h=`) : ceux que RFC 6376 §5.4.1
 * recommande, les en-têtes MIME, et `List-Unsubscribe-Post`, sans lequel RFC
 * 8058 §4 n'autorise pas le clic unique. Épinglés ICI plutôt que hérités du
 * défaut de nodemailer, qui n'a compris `List-Unsubscribe-Post` que tard : la
 * garantie ne dépend pas de la version installée. Un champ absent du message
 * n'entre pas dans `h=`.
 */
export const DKIM_SIGNED_HEADERS =
  "From:Sender:Reply-To:Subject:Date:Message-ID:To:Cc:MIME-Version:" +
  "Content-Type:Content-Transfer-Encoding:In-Reply-To:References:" +
  "List-Id:List-Help:List-Unsubscribe:List-Unsubscribe-Post:List-Subscribe:" +
  "List-Post:List-Owner:List-Archive";

/** Taille de clé RSA en deçà de laquelle un signataire n'a pas le droit de signer (RFC 8301 §3.2). */
const DKIM_MIN_BITS = 1024;

/** Taille de clé RSA recommandée (RFC 8301 §3.2 : « SHOULD use at least 2048 bits »). */
const DKIM_RECOMMENDED_BITS = 2048;

/** Signature DKIM prête pour le transport : la clé est lue UNE fois, au démarrage. */
export interface IDkimSigning {
  /** Domaine signataire (`d=`). */
  readonly domainName: string;
  /** Sélecteur (`s=`). */
  readonly keySelector: string;
  /** Clé privée RSA déjà analysée. */
  readonly privateKey: KeyObject;
}

/**
 * Lit `notification.mail.dkim` et contrôle la clé AVANT le premier envoi.
 * nodemailer, lui, avale l'échec de signature et envoie le message NON signé
 * sans rien dire (`dkim/sign.js`, `catch → return false`) : seul ce contrôle
 * le rend visible. Ne refuse jamais le démarrage — un champ manquant ou une
 * clé refusée = ERROR et `null` (canal non signé) ; le journal ne recopie
 * jamais la clé.
 *
 * @param dkim - `notification.mail.dkim` validée.
 * @param log - journal du service.
 * @returns la signature à passer au transport, ou `null`.
 */
export function readDkimSigning(
  dkim: {
    readonly domain: string | null;
    readonly selector: string | null;
    readonly privateKey: string | null;
  },
  log: IMailChannelOptions["log"],
): IDkimSigning | null {
  const { domain, selector, privateKey } = dkim;
  if (domain === null && selector === null && privateKey === null) return null;
  if (domain === null || selector === null || privateKey === null) {
    const missing = [
      domain === null ? "domain" : null,
      selector === null ? "selector" : null,
      privateKey === null ? "privateKey" : null,
    ].filter((name) => name !== null);
    log(
      `courriel NON signé : notification.mail.dkim incomplet, manque ${missing.join(", ")}`,
      "ERROR",
    );
    return null;
  }
  let key: KeyObject;
  try {
    // Sur une ligne (variable d'environnement), les fins de ligne s'écrivent `\n`.
    key = createPrivateKey(
      privateKey.includes("\\n")
        ? privateKey.replaceAll("\\n", "\n")
        : privateKey,
    );
  } catch {
    log(
      "courriel NON signé : notification.mail.dkim.privateKey illisible (PEM non chiffré attendu)",
      "ERROR",
    );
    return null;
  }
  const type = key.asymmetricKeyType;
  if (type !== "rsa") {
    log(
      `courriel NON signé : clé DKIM ${type ?? "inconnue"}, nodemailer ne signe qu'en RSA (rsa-sha256)`,
      "ERROR",
    );
    return null;
  }
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (bits < DKIM_MIN_BITS) {
    log(
      `courriel NON signé : clé DKIM de ${bits} bits, RFC 8301 en exige au moins ${DKIM_MIN_BITS}`,
      "ERROR",
    );
    return null;
  }
  if (bits < DKIM_RECOMMENDED_BITS) {
    log(
      `clé DKIM de ${bits} bits : RFC 8301 recommande ${DKIM_RECOMMENDED_BITS}`,
      "WARNING",
    );
  }
  log(`courriel signé DKIM → d=${domain}; s=${selector}`, "INFO");
  return { domainName: domain, keySelector: selector, privateKey: key };
}

/**
 * Fabrique le transport `nodemailer` — chargé ICI, au premier envoi, jamais à
 * l'import du module (ADR-0031 N12, S-notif-8).
 *
 * @param href - URL nettoyée par {@link readMailConnection}.
 * @param dkim - signature lue par {@link readDkimSigning} ; absente, le message part non signé.
 */
export function nodemailerTransport(
  href: string,
  dkim: IDkimSigning | null = null,
): () => Promise<IMailTransport> {
  return async () => {
    const { createTransport } = await import("nodemailer");
    // Forme objet : `url` plus nos gardes, que la requête ne peut plus défaire
    // (clés retirées par readMailConnection). Le niveau transport l'emporte sur
    // le message (docs/message/index.md, « Security options »).
    const mailer = createTransport({
      url: href,
      disableFileAccess: true,
      disableUrlAccess: true,
      ...(dkim === null
        ? {}
        : {
            dkim: {
              domainName: dkim.domainName,
              keySelector: dkim.keySelector,
              privateKey: dkim.privateKey,
              // sha1 est interdit (RFC 8301 §3.1) : épinglé, jamais hérité.
              hashAlgo: "sha256",
              headerFieldNames: DKIM_SIGNED_HEADERS,
            },
          }),
    });
    return {
      sendMail: (envelope) =>
        mailer.sendMail({
          from: envelope.from,
          to: typeof envelope.to === "string" ? envelope.to : [...envelope.to],
          ...(envelope.cc === undefined
            ? {}
            : {
                cc:
                  typeof envelope.cc === "string"
                    ? envelope.cc
                    : [...envelope.cc],
              }),
          ...(envelope.bcc === undefined
            ? {}
            : {
                bcc:
                  typeof envelope.bcc === "string"
                    ? envelope.bcc
                    : [...envelope.bcc],
              }),
          ...(envelope.replyTo === undefined
            ? {}
            : { replyTo: envelope.replyTo }),
          subject: envelope.subject,
          ...(envelope.text === undefined ? {} : { text: envelope.text }),
          ...(envelope.html === undefined ? {} : { html: envelope.html }),
          ...(envelope.attachments === undefined
            ? {}
            : {
                attachments: envelope.attachments.map(toNodemailerAttachment),
              }),
          ...(envelope.headers === undefined
            ? {}
            : { headers: { ...envelope.headers } }),
          messageId: envelope.messageId,
        }),
      close: () => {
        mailer.close();
      },
    };
  };
}

/**
 * Pièce jointe pour `nodemailer` : des octets (`Buffer`, vu sans copie), jamais
 * un chemin ni une URL — le transport garde `disableFileAccess` et
 * `disableUrlAccess`. Encodage du nom (RFC 2231, mot MIME) laissé à `nodemailer`.
 */
function toNodemailerAttachment(attachment: IMailEnvelopeAttachment): {
  filename: string;
  content: Buffer;
  contentType?: string;
  cid?: string;
} {
  const { content } = attachment;
  return {
    filename: attachment.filename,
    content: Buffer.from(
      content.buffer,
      content.byteOffset,
      content.byteLength,
    ),
    ...(attachment.contentType === undefined
      ? {}
      : { contentType: attachment.contentType }),
    ...(attachment.cid === undefined ? {} : { cid: attachment.cid }),
  };
}

/** Options d'un {@link MailChannel}. */
export interface IMailChannelOptions {
  /** Expéditeur par défaut (`notification.mail.from`), ou `null`. */
  readonly from: string | null;
  /**
   * Bornes des pièces jointes (`notification.mail.attachments`) ; absentes, les
   * défauts du schéma de configuration.
   */
  readonly attachments?: IAttachmentLimits;
  /**
   * Lecteurs de pièces jointes inscrits, par nom ; absent, toute pièce
   * désignée par une clé est refusée.
   */
  readonly sources?: AttachmentSourceLookup;
  /**
   * Adresse `mailto:` de désinscription, en second dans `List-Unsubscribe`
   * (`notification.unsubscribe.mailto`) ; absente ou `null`, le lien HTTPS seul.
   */
  readonly unsubscribeMailto?: string | null;
  /** Fabrique du transport, appelée au PREMIER envoi seulement. */
  readonly transport: () => Promise<IMailTransport>;
  /** Journal : codes et identifiants, jamais d'adresse ni de corps. */
  readonly log: (message: string, severity: NotifierLogSeverity) => void;
}

/**
 * Canal courriel par SMTP (ADR-0031 N12). Il ne porte que la remise : la file,
 * les réessais et le rangement sont au module. Le transport se fabrique au
 * premier envoi, une fois : une application qui n'envoie pas de courriel ne
 * charge pas `nodemailer`.
 *
 * @example
 * ```ts
 * // Inscrit par le module dès que `notification.mail.url` est posé :
 * // NF_NOTIFICATION_MAIL_URL=smtp://user:pass@smtp.example.org:587
 * await notifications.send("mail", {
 *   to: "ada@example.org",
 *   subject: "Bienvenue",
 *   text: "Votre compte est ouvert.",
 * });
 * ```
 */
export class MailChannel implements INotificationChannel<
  IMailMessage,
  IStoredMailMessage
> {
  readonly name = MAIL_CHANNEL;
  readonly #options: IMailChannelOptions;
  readonly #limits: IAttachmentLimits;
  readonly #sources: AttachmentSourceLookup;
  #transport: Promise<IMailTransport> | null = null;

  constructor(options: IMailChannelOptions) {
    this.#options = options;
    this.#limits = options.attachments ?? defaults.mail.attachments;
    this.#sources = options.sources ?? NO_SOURCES;
  }

  /**
   * {@inheritDoc INotificationChannel.validate}
   *
   * Un courriel promotionnel dont ni le texte ni le HTML ne porte de lien de
   * désinscription part quand même, avec un WARNING : Google exige ce lien
   * visible dans le corps, en plus de l'en-tête (#989 D9).
   */
  validate(
    message: IMailMessage,
    context: IDepositContext = TRANSACTIONAL,
  ): void {
    checkMailMessage(message, this.#options.from);
    if ("unsubscribe" in message) {
      throw invalid(
        "unsubscribe",
        "est posé par le module pour un message promotionnel, jamais par l'appelant",
      );
    }
    checkAttachments(
      message.attachments,
      this.#limits,
      "deposit",
      this.#sources,
    );
    // Au dépôt seulement : un avertissement par message, jamais un par essai.
    const repeated = findRepeatedInlineReferences(
      message.html,
      message.attachments,
    );
    for (let i = 0; i < repeated.length; i += 2) {
      this.#options.log(
        `courriel : image intégrée « cid:${repeated[i]} » citée ${repeated[i + 1]} fois dans le HTML — Apple Mail perd alors les dimensions demandées. Remède : une partie par image (mêmes octets, cid distincts), taille aussi en CSS`,
        "WARNING",
      );
    }
    const unsubscribe = context.unsubscribe;
    if (
      unsubscribe !== null &&
      message.text?.includes(unsubscribe.prefix) !== true &&
      message.html?.includes(unsubscribe.prefix) !== true
    ) {
      this.#options.log(
        `courriel promotionnel (sujet « ${unsubscribe.topic} ») sans lien de désinscription dans le corps — Google l'exige visible : placer unsubscribeUrl (données du gabarit) ou notifications.unsubscribeUrl()`,
        "WARNING",
      );
    }
  }

  /**
   * {@inheritDoc INotificationChannel.recipientOf}
   *
   * @throws NotificationError `NOTIFICATION_PROMOTIONAL_RECIPIENT` (plusieurs
   *   destinataires, `cc`, `bcc`), `NOTIFICATION_MAIL_INVALID` (`to` qui n'est
   *   pas une adresse).
   */
  recipientOf(message: unknown): string {
    if (!isObject(message)) throw invalid("message", "doit être un objet");
    const { to, cc, bcc } = message;
    const single: unknown = Array.isArray(to) && to.length === 1 ? to[0] : to;
    if (typeof single !== "string" || cc !== undefined || bcc !== undefined) {
      throw new NotificationError(
        "courriel promotionnel : un seul destinataire, ni cc ni bcc — le lien de désinscription désigne une personne (RFC 8058 §3.1)",
        "NOTIFICATION_PROMOTIONAL_RECIPIENT",
        {
          field:
            typeof single === "string"
              ? cc === undefined
                ? "bcc"
                : "cc"
              : "to",
        },
      );
    }
    const address = normalizeMailAddress(single);
    if (address === null) {
      throw new NotificationError(
        "courriel promotionnel : « to » doit être UNE adresse (adresse@domaine ou Nom <adresse@domaine>)",
        "NOTIFICATION_PROMOTIONAL_RECIPIENT",
        { field: "to" },
      );
    }
    return address;
  }

  /** {@inheritDoc INotificationChannel.prepare} */
  prepare(
    message: IMailMessage,
    context: IDepositContext = TRANSACTIONAL,
  ): IStoredMailMessage {
    const stored = prepareMailMessage(message);
    return context.unsubscribe === null
      ? stored
      : { ...stored, unsubscribe: context.unsubscribe.url };
  }

  /** {@inheritDoc INotificationChannel.deliver} */
  async deliver(
    message: IStoredMailMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    const log = this.#options.log;
    let from: string;
    try {
      from = checkMailMessage(message, this.#options.from);
      checkAttachments(
        message.attachments,
        this.#limits,
        "stored",
        this.#sources,
      );
      // Relu de la base : le lien entre tel quel dans un en-tête.
      const { unsubscribe } = message;
      if (
        unsubscribe !== undefined &&
        (typeof unsubscribe !== "string" || !UNSUBSCRIBE_URL.test(unsubscribe))
      ) {
        throw invalid("unsubscribe", "n'est pas un lien HTTPS utilisable");
      }
    } catch (error) {
      log(
        `courriel ${delivery.messageId} refusé : ${error instanceof NotificationError ? error.code : "invalide"}`,
        "ERROR",
      );
      return "failed";
    }
    // Les pièces AVANT le transport : une pièce absente n'ouvre pas de session SMTP.
    let attachments: readonly IMailEnvelopeAttachment[] | undefined;
    if (message.attachments !== undefined && message.attachments.length > 0) {
      const resolved = await resolveAttachments(
        message.attachments,
        this.#limits,
        this.#sources,
      );
      if ("outcome" in resolved) {
        log(
          `courriel ${delivery.messageId} essai ${delivery.attempt + 1} : ${resolved.reason} → ${resolved.outcome}`,
          resolved.outcome === "retry" && !delivery.lastAttempt
            ? "WARNING"
            : "ERROR",
        );
        return resolved.outcome;
      }
      attachments = resolved.attachments;
    }
    let transport: IMailTransport;
    try {
      this.#transport ??= this.#options.transport();
      transport = await this.#transport;
    } catch (error) {
      // Rejet mis en cache = plus aucun envoi : on retentera la fabrique.
      this.#transport = null;
      log(
        `courriel ${delivery.messageId} : transport indisponible — ${error instanceof Error ? error.message : String(error)}`,
        "ERROR",
      );
      return "retry";
    }
    try {
      const receipt = await transport.sendMail(
        toEnvelope(
          message,
          from,
          delivery.messageId,
          attachments,
          this.#options.unsubscribeMailto ?? null,
        ),
      );
      const dropped = countRejected(receipt);
      if (dropped > 0) {
        log(
          `courriel ${delivery.messageId} envoyé, mais ${dropped} destinataire${dropped > 1 ? "s écartés" : " écarté"} (adresse invalide ou refusée par le serveur)`,
          "WARNING",
        );
      }
      return "sent";
    } catch (error) {
      const outcome = classifyMailError(error);
      log(
        `courriel ${delivery.messageId} essai ${delivery.attempt + 1} : ${describeMailError(error)} → ${outcome}`,
        outcome === "retry" && !delivery.lastAttempt ? "WARNING" : "ERROR",
      );
      return outcome;
    }
  }

  /** Ferme le transport s'il a été ouvert (connexions d'un pool). */
  async close(): Promise<void> {
    const pending = this.#transport;
    this.#transport = null;
    if (pending === null) return;
    try {
      (await pending).close?.();
    } catch {
      // Un transport jamais ouvert n'a rien à fermer.
    }
  }
}

/**
 * Ouvre le canal courriel d'après `notification.mail` — sans empêcher le
 * démarrage (S-notif-25) : URL absente = INFO, illisible = ERROR, canal non
 * inscrit dans les deux cas. Ce qui est retiré ou affaibli dans l'URL est
 * averti ; le journal ne porte jamais les identifiants (S-notif-20). Le
 * transport, lui, attend le premier envoi.
 *
 * @param config - `notification.mail` validée.
 * @param log - journal du service.
 * @param sources - lecteurs de pièces jointes inscrits.
 * @returns le canal à inscrire, ou `null`.
 */
export function openMailChannel(
  config: {
    readonly url: string | null;
    readonly from: string | null;
    readonly attachments?: IAttachmentLimits;
    /** `notification.unsubscribe.mailto`. */
    readonly unsubscribeMailto?: string | null;
    /** `notification.mail.dkim` ; absente, le message part non signé. */
    readonly dkim?: Parameters<typeof readDkimSigning>[0];
  },
  log: IMailChannelOptions["log"],
  sources?: AttachmentSourceLookup,
): MailChannel | null {
  if (config.url === null) {
    log(
      "canal courriel non inscrit : notification.mail.url absente (NF_NOTIFICATION_MAIL_URL)",
      "INFO",
    );
    return null;
  }
  let connection: IMailConnection;
  try {
    connection = readMailConnection(config.url);
  } catch (error) {
    log(
      `canal courriel non inscrit : ${error instanceof NotificationError ? error.message : "notification.mail.url invalide"}`,
      "ERROR",
    );
    return null;
  }
  for (const removed of connection.removed) {
    log(`notification.mail.url : option « ${removed} » retirée`, "WARNING");
  }
  for (const warning of connection.warnings) {
    log(`notification.mail.url : ${warning}`, "WARNING");
  }
  log(`canal courriel inscrit → ${connection.display}`, "INFO");
  const dkim =
    config.dkim === undefined ? null : readDkimSigning(config.dkim, log);
  return new MailChannel({
    from: config.from,
    ...(config.attachments === undefined
      ? {}
      : { attachments: config.attachments }),
    ...(sources === undefined ? {} : { sources }),
    unsubscribeMailto: config.unsubscribeMailto ?? null,
    transport: nodemailerTransport(connection.href, dkim),
    log,
  });
}

function toEnvelope(
  message: IStoredMailMessage,
  from: string,
  messageId: string,
  attachments: readonly IMailEnvelopeAttachment[] | undefined,
  unsubscribeMailto: string | null,
): IMailEnvelope {
  return {
    ...(message.unsubscribe === undefined
      ? {}
      : {
          headers: unsubscribeHeaders(message.unsubscribe, unsubscribeMailto),
        }),
    from,
    to: message.to,
    ...(message.cc === undefined ? {} : { cc: message.cc }),
    ...(message.bcc === undefined ? {} : { bcc: message.bcc }),
    ...(message.replyTo === undefined ? {} : { replyTo: message.replyTo }),
    subject: message.subject,
    ...(message.text === undefined ? {} : { text: message.text }),
    ...(message.html === undefined ? {} : { html: message.html }),
    ...(attachments === undefined ? {} : { attachments }),
    messageId: mailMessageId(messageId, from),
  };
} /**
 * Compte les destinataires écartés d'un envoi pourtant accepté : adresse que
 * `nodemailer` juge invalide, ou refusée par le serveur (`rejected` du reçu).
 *
 * @param receipt - ce que rend `sendMail` (forme libre d'un transport fourni)
 * @returns leur nombre, 0 si le transport n'en dit rien
 */
function countRejected(receipt: unknown): number {
  if (typeof receipt !== "object" || receipt === null) return 0;
  if (!("rejected" in receipt)) return 0;
  return Array.isArray(receipt.rejected) ? receipt.rejected.length : 0;
}

import { z } from "zod";

/**
 * @nodefony/notification — CONFIGURATION DU MODULE (schéma Zod = source unique).
 *
 * ⭐ TL;DR : CE SCHÉMA EST LA CONFIG. Chaque `.default(...)` est la valeur d'usine ;
 * changer un défaut du module = ÉDITER ICI (et nulle part ailleurs). L'app, elle,
 * ne surcharge que ses écarts, via `use("@nodefony/notification", { … })`.
 *
 * RÈGLE D'OR (ADR-0006) : ce fichier porte le schéma commenté (type + validation +
 * défaut + doc) ET matérialise les défauts par `parse({})`. Le builder
 * (`defineNotificationConfig`) importe le schéma d'ici et ne retape aucune valeur —
 * un défaut écrit à deux endroits finit toujours par diverger.
 *
 * SURCHARGE (précédence croissante) :
 *   • défauts du schéma (ce fichier) ;
 *   • app : `use("@nodefony/notification", { … })` dans `nodefony.config.ts` ;
 *   • déploiement : un NOM COURT, si le champ en déclare un — `.meta({ env: "NF_NOTIFICATION_HOTE" })`
 *     sur le champ suffit : le Kernel l'applique, `nodefony env` et `.env.example`
 *     le montrent. C'est le contrat de PRODUCTION (nom stable, documenté) ;
 *   • banc, dépannage : `NF__NOTIFICATION__<CHEMIN>=valeur` (override générique, `__` = niveau).
 *
 * Le schéma reste **PUR** : aucune lecture de `process.env`, aucun accès au kernel
 * (il est évalué à l'import — le kernel n'existe pas encore).
 *
 * Champ sensible (clé, mot de passe) → `.meta({ secret: true })` EN DERNIER de la
 * chaîne : chaque méthode zod clone, une `.default()` posée après `.meta()` perdrait
 * la métadonnée. Ces flags ressortent dans le JSON Schema lu par Studio.
 */
/**
 * ⚠️ `strictObject`, et non `object` : une clé INCONNUE doit être REFUSÉE, pas
 * retirée en silence. C'est le défaut par défaut de Zod, et il coûte cher —
 * `use("@nodefony/notification", { gretting: "…" })` produisait une application qui
 * démarre en IGNORANT ce que l'utilisateur a écrit, sans un mot. Le typage du
 * registre `NodefonyModuleConfig` attrape la faute de frappe à la COMPILATION ;
 * ceci l'attrape au DÉMARRAGE, pour tout ce qui contourne le compilateur — une
 * config chargée d'un fichier, un `as never`, un override d'environnement.
 */
/**
 * Pièces jointes des courriels (ADR-0031 N13-D2). Les octets EN LIGNE attendent
 * en mémoire avec le message : `maxQueue × maxInlineBytes` est le pire cas en RAM
 * d'un pod (1000 × 256 Kio = 256 Mo). Le total, références comprises, reste sous
 * les 20 Mo encodés qu'Outlook accepte (13 Mio → 18,65 Mo en base64 ; 14 Mio en
 * feraient 20,09).
 */
const attachmentsSchema = z
  .strictObject({
    /** Octets en ligne (`content`) d'un message, toutes pièces confondues. */
    maxInlineBytes: z
      .number()
      .int()
      .min(0)
      .default(256 * 1024)
      .describe(
        "Octets en ligne (content) des pièces jointes d'un courriel, au plus — ils attendent en mémoire et en base",
      ),
    /** Total d'un message, pièces lues par un lecteur comprises. */
    maxTotalBytes: z
      .number()
      .int()
      .min(1)
      .default(13 * 1024 * 1024)
      .describe(
        "Octets de toutes les pièces jointes d'un courriel, références comprises, au plus",
      ),
    /** Pièces d'un message au plus. */
    maxCount: z
      .number()
      .int()
      .min(0)
      .default(20)
      .describe("Pièces jointes d'un courriel, au plus"),
    /**
     * Racine du lecteur `disk` : une clé `{ source: "disk", key }` se lit sous
     * ce dossier, jamais au-dehors. Relative = au dossier de l'application.
     * Absente = lecteur `disk` non inscrit.
     */
    root: z
      .string()
      .min(1)
      .nullable()
      .default(null)
      .describe(
        "Dossier du lecteur de pièces jointes « disk » (partagé entre les pods : NFS, volume) ; absent = lecteur non inscrit",
      ),
  })
  .refine((c) => c.maxInlineBytes <= c.maxTotalBytes, {
    message: "maxInlineBytes ne peut dépasser maxTotalBytes",
    path: ["maxInlineBytes"],
  });

/**
 * Nom DNS d'un domaine ou d'un sélecteur DKIM (RFC 6376 §3.1, `sub-domain`
 * de RFC 5321) : étiquettes ASCII de 1 à 63 caractères, ni tiret en tête ni en
 * queue. Un nom internationalisé s'écrit sous sa forme `xn--`.
 */
const DNS_NAME =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/**
 * Signature DKIM des courriels par l'application (RFC 6376, #989 L5). RFC 8058
 * §4 exige qu'une signature couvre `List-Unsubscribe` ET
 * `List-Unsubscribe-Post` ; un relais qui signe ne couvre pas toujours le
 * second. Les trois champs vont ensemble : un seul absent, ou une clé
 * illisible, et le canal part NON signé avec une ERROR au démarrage — le
 * démarrage n'est jamais refusé, et un message transactionnel part toujours.
 */
const dkimSchema = z.strictObject({
  /** Domaine signataire (`d=`), dont le DNS publie la clé publique. */
  domain: z
    .string()
    .max(253)
    .regex(DNS_NAME, {
      message: "un nom de domaine ASCII (example.org, forme xn-- si accentué)",
    })
    .nullable()
    .default(null)
    .describe(
      "Domaine signataire DKIM des courriels (d=) ; absent = l'application ne signe pas",
    )
    .meta({ env: "NF_NOTIFICATION_MAIL_DKIM_DOMAIN" }),

  /** Sélecteur (`s=`) : la clé publique est lue en `<sélecteur>._domainkey.<domaine>`. */
  selector: z
    .string()
    .max(63)
    .regex(DNS_NAME, {
      message: "un sélecteur DNS (2026a, mail.prod)",
    })
    .nullable()
    .default(null)
    .describe(
      "Sélecteur DKIM (s=) : la clé publique est publiée en <sélecteur>._domainkey.<domaine>",
    )
    .meta({ env: "NF_NOTIFICATION_MAIL_DKIM_SELECTOR" }),

  /**
   * Clé privée RSA au format PEM, non chiffrée (2048 bits recommandés, RFC
   * 8301 §3.2). Sur une seule ligne, les fins de ligne s'écrivent `\n`.
   */
  privateKey: z
    .string()
    .min(1)
    .nullable()
    .default(null)
    .describe(
      "Clé privée RSA DKIM au format PEM, non chiffrée (2048 bits recommandés ; sur une ligne, fins de ligne écrites \\n)",
    )
    .meta({ env: "NF_NOTIFICATION_MAIL_DKIM_PRIVATE_KEY", secret: true }),
});

/**
 * Le canal courriel (ADR-0031 N12). Sans `url`, il n'est pas inscrit : aucune
 * application n'écrit à une vraie adresse sans l'avoir configuré (S-notif-21).
 */
const mailSchema = z.strictObject({
  /**
   * Connexion SMTP en UNE valeur (S-notif-25) : `smtp://user:pass@hôte:587`
   * (STARTTLS si le serveur le propose) ou `smtps://…:465` (TLS d'emblée).
   * Contient le mot de passe : jamais journalisée.
   */
  url: z
    .string()
    .min(1)
    .refine((value) => /^smtps?:\/\//i.test(value), {
      message: "doit commencer par smtp:// ou smtps://",
    })
    .nullable()
    .default(null)
    .describe(
      "Connexion SMTP du canal courriel (smtp://user:pass@hôte:587 ou smtps://…:465) ; absente = canal non inscrit",
    )
    .meta({ env: "NF_NOTIFICATION_MAIL_URL", secret: true }),

  /** Expéditeur par défaut, quand le message n'en donne pas. */
  from: z
    .string()
    .min(1)
    .nullable()
    .default(null)
    .describe(
      "Expéditeur par défaut des courriels (Nom <adresse@domaine>) ; absent = chaque message donne le sien",
    )
    .meta({ env: "NF_NOTIFICATION_MAIL_FROM" }),

  /** Bornes des pièces jointes et racine du lecteur `disk`. */
  attachments: attachmentsSchema.default(() => attachmentsSchema.parse({})),

  /** Signature DKIM par l'application (RFC 6376) ; absente, le relais seul signe. */
  dkim: dkimSchema.default(() => dkimSchema.parse({})),
});

/**
 * Le canal messagerie d'équipe (`chat`, ADR-0031 N9) : un `POST` JSON vers un
 * webhook entrant, toujours sous la garde des adresses internes (N6). Inscrit
 * dès que `@nodefony/security` est installé ; `url` n'est que l'adresse par
 * défaut, un message peut porter la sienne.
 */
const chatSchema = z.strictObject({
  /**
   * Webhook entrant par défaut (`https://hooks.example.org/…`). Porte un jeton
   * (dans le chemin ou la requête) : jamais journalisée, jamais rangée en base.
   */
  url: z
    .url({ protocol: /^https?$/ })
    .refine(
      (value) => {
        const url = new URL(value);
        return url.username === "" && url.password === "";
      },
      { message: "sans identifiants" },
    )
    .nullable()
    .default(null)
    .describe(
      "Webhook entrant par défaut de la messagerie d'équipe (https://…) ; absent = chaque message donne le sien",
    )
    .meta({ env: "NF_NOTIFICATION_CHAT_URL", secret: true }),

  /** Délai TOTAL d'un essai : un destinataire qui goutte un octet ne retient pas la file. */
  timeoutMs: z
    .number()
    .int()
    .min(100)
    .max(120_000)
    .default(10_000)
    .describe("Délai total d'un envoi vers la messagerie d'équipe (ms)"),

  /**
   * L'adresse `url` CI-DESSUS peut viser un réseau privé, et s'écrire en
   * `http:` — une messagerie auto-hébergée (Mattermost, Rocket.Chat). Elle est
   * écrite par l'exploitant ; l'adresse portée par un MESSAGE, elle, reste
   * jugée publique (S-notif-19). Annoncé par un WARNING au démarrage.
   */
  allowPrivate: z
    .boolean()
    .default(false)
    .describe(
      "Autorise notification.chat.url à viser un réseau privé, en http: comme en https: (messagerie auto-hébergée) ; jamais l'adresse d'un message",
    ),
});

/**
 * Le canal notification poussée (`webPush`, RFC 8030 / 8291 / 8292, ADR-0031
 * N9) : chiffrée pour le navigateur, signée par la clé VAPID de l'application.
 * Inscrit dès que `privateKey` est posée et que `@nodefony/security` est
 * installé — l'adresse d'un abonnement vient du navigateur, elle ne sort que
 * par la garde des adresses internes (N6).
 */
const webPushSchema = z.strictObject({
  /**
   * Clé privée VAPID (RFC 8292) : le scalaire P-256 de 32 octets en base64url,
   * forme que produisent les outils Web Push courants. La clé PUBLIQUE s'en
   * déduit ; le navigateur la reçoit à l'abonnement (`applicationServerKey`).
   * La changer invalide tous les abonnements existants.
   */
  privateKey: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/, {
      message: "32 octets en base64url (43 caractères, sans =)",
    })
    .nullable()
    .default(null)
    .describe(
      "Clé privée VAPID des notifications poussées : 32 octets P-256 en base64url ; absente = canal webPush non inscrit",
    )
    .meta({ env: "NF_NOTIFICATION_WEB_PUSH_PRIVATE_KEY", secret: true }),

  /**
   * Contact de l'application pour les services de poussée (`sub` du jeton,
   * RFC 8292 §2.1) : `mailto:` ou `https:`. Absent : `publicUrl` si elle
   * est en https — certains services refusent un jeton sans contact.
   */
  subject: z
    .string()
    .refine(
      (value) =>
        URL.canParse(value) &&
        (value.startsWith("mailto:") || value.startsWith("https:")),
      { message: "une adresse mailto: ou https:" },
    )
    .nullable()
    .default(null)
    .describe(
      "Contact de l'application pour les services de poussée (mailto: ou https:) ; absent = publicUrl si https",
    )
    .meta({ env: "NF_NOTIFICATION_WEB_PUSH_SUBJECT" }),

  /** Délai TOTAL d'un essai vers le service de poussée. */
  timeoutMs: z
    .number()
    .int()
    .min(100)
    .max(120_000)
    .default(10_000)
    .describe("Délai total d'un envoi vers le service de poussée (ms)"),
});

/**
 * Désinscription en un clic des messages PROMOTIONNELS (RFC 8058, #989). Sans
 * `secret`, ou sans `publicUrl` en https, un envoi promotionnel est refusé en
 * nommant la cause — le démarrage ne l'est jamais, et un message
 * transactionnel part toujours.
 */
const unsubscribeSchema = z.strictObject({
  /**
   * Clé des jetons de désinscription (AES-256-GCM, sous-clé dérivée par HKDF) :
   * la MÊME sur tous les exemplaires, et stable — la changer rend illisibles
   * les liens des courriels déjà envoyés.
   */
  secret: z
    .string()
    .min(32)
    .nullable()
    .default(null)
    .describe(
      "Clé des liens de désinscription des messages promotionnels (≥ 32 caractères, la même sur tous les exemplaires) ; absente = envoi promotionnel refusé",
    )
    .meta({ env: "NF_NOTIFICATION_UNSUBSCRIBE_SECRET", secret: true }),

  /**
   * Chemin de la route qui reçoit le clic, sous `publicUrl` : `POST` désinscrit,
   * `GET` affiche une confirmation (#989 D6).
   */
  path: z
    .string()
    .regex(/^(?:\/[A-Za-z0-9._~-]+)+$/, {
      message:
        "un chemin absolu sans « / » final (/notification/unsubscribe), sans requête",
    })
    .default("/notification/unsubscribe")
    .describe("Chemin de la route de désinscription, sous publicUrl"),

  /**
   * Adresse de désinscription par courriel, proposée EN SECOND dans
   * `List-Unsubscribe` (RFC 2369 §2) — à qui l'application sait relever et
   * traiter ces messages. Absente = le lien HTTPS seul, que RFC 8058 suffit.
   */
  mailto: z
    .string()
    .regex(/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/, {
      message: "une adresse nue (desinscription@example.org)",
    })
    .nullable()
    .default(null)
    .describe(
      "Adresse mailto: de désinscription, en second après le lien HTTPS ; absente = lien HTTPS seul",
    ),
});

/**
 * Contrôle hors ligne des courriels (`checkEmail`, `notification:check`,
 * bandeau de l'aperçu) : ce que l'application accepte de voir ignoré par
 * certaines messageries, en plus de ce que déclare la mise en page du module.
 */
const checkSchema = z.strictObject({
  /**
   * Nom de la fonction, tel que le verdict le donne (`feature` : titre
   * caniemail comme `":hover"`, ou nom d'une propriété inconnue des données)
   * → pourquoi l'ignorer ne casse rien. S'ajoute à `EMAIL_DEGRADATIONS`.
   */
  degradations: z
    .record(z.string().min(1), z.string().min(1))
    .default({})
    .describe(
      "Dégradations acceptées par le contrôle hors ligne des courriels : nom de la fonction → pourquoi l'ignorer ne casse rien",
    ),
});

export const notificationConfigSchema = z
  .strictObject({
    /** Le canal courriel — inscrit seulement si `mail.url` est posé. */
    mail: mailSchema.default(() => mailSchema.parse({})),

    /** Le canal messagerie d'équipe — adresse par défaut et délai. */
    chat: chatSchema.default(() => chatSchema.parse({})),

    /** Le canal notification poussée — clé VAPID, contact et délai. */
    webPush: webPushSchema.default(() => webPushSchema.parse({})),

    /** Contrôle hors ligne des courriels. */
    check: checkSchema.default(() => checkSchema.parse({})),

    /** Désinscription en un clic des messages promotionnels. */
    unsubscribe: unsubscribeSchema.default(() => unsubscribeSchema.parse({})),

    /**
     * Adresse publique de l'application, base de tout lien d'un message
     * (`link("/chemin")` dans un gabarit) — jamais l'en-tête `Host` de la requête
     * qui déclenche l'envoi, qu'un client forge à volonté (ADR-0031 N11,
     * S-notif-18). `https://app.example.org` ou `https://example.org/app` : ni
     * requête, ni fragment, ni identifiants.
     */
    publicUrl: z
      .url({ protocol: /^https?$/ })
      .refine(
        (value) => {
          const url = new URL(value);
          return (
            url.search === "" &&
            url.hash === "" &&
            url.username === "" &&
            url.password === ""
          );
        },
        { message: "ni requête, ni fragment, ni identifiants" },
      )
      .nullable()
      .default(null)
      .describe(
        "Adresse publique de l'application, base des liens des messages (https://app.example.org) ; absente = un gabarit qui construit un lien est refusé",
      )
      .meta({ env: "NF_NOTIFICATION_PUBLIC_URL" }),

    /** Interrupteur du module — l'app peut le charger sans l'activer. */
    enabled: z
      .boolean()
      .default(true)
      .describe("Active l'envoi des notifications"),

    /**
     * Où attend un message avant de partir (ADR-0031 N3). `auto` suit la base
     * déclarée par l'application (`drizzle`, `mongoose`) et retombe en mémoire
     * sans base ; `memory` force l'attente en mémoire, perdue à l'arrêt.
     */
    store: z
      .string()
      .min(1)
      .default("auto")
      .describe(
        "Rangement des messages en attente : auto, memory, drizzle ou mongoose",
      )
      .meta({ env: "NF_NOTIFICATION_STORE" }),

    /** Messages en attente au plus, réessais compris — au-delà, perte comptée (sans base) ou attente en base. */
    maxQueue: z
      .number()
      .int()
      .min(1)
      .default(1000)
      .describe("Messages en attente en mémoire au plus, réessais compris"),

    /** Envois en vol au plus, tous canaux confondus. */
    maxConcurrent: z
      .number()
      .int()
      .min(1)
      .default(4)
      .describe("Envois simultanés au plus"),

    /** Réessais au plus après le premier essai (délai croissant, plafonné à 5 min). */
    maxRetries: z
      .number()
      .int()
      .min(0)
      .default(5)
      .describe("Réessais au plus après le premier essai"),

    /**
     * Durée du bail d'une instance sur les messages qu'elle tient en base :
     * passé ce délai sans prolongation (instance morte), une autre les reprend.
     */
    leaseMs: z
      .number()
      .int()
      .min(1000)
      .default(300_000)
      .describe("Durée du bail d'une instance sur ses messages rangés (ms)"),

    /**
     * Période du balayage : prolonge nos baux, reprend ceux d'une instance
     * morte. Une requête indexée par balayage.
     */
    sweepIntervalMs: z
      .number()
      .int()
      .min(1000)
      .default(60_000)
      .describe("Période du balayage des messages rangés (ms)"),
  })
  // Un bail plus court que deux balayages expirerait entre deux prolongations :
  // une instance VIVANTE se ferait reprendre ses messages, envoyés deux fois.
  .refine((c) => c.leaseMs >= 2 * c.sweepIntervalMs, {
    message: "leaseMs doit valoir au moins deux sweepIntervalMs",
    path: ["leaseMs"],
  });

/** Config telle que l'APP l'écrit dans `use()` — tous les champs optionnels. */
export type INotificationConfigInput = z.input<typeof notificationConfigSchema>;

/** Config telle que le CODE la lit — défauts appliqués, rien d'optionnel. */
export type INotificationConfig = z.output<typeof notificationConfigSchema>;

/** Défauts matérialisés (passés au `super()` du Module). */
const defaults: INotificationConfig = notificationConfigSchema.parse({});

export default defaults;

import type { DeliveryOutcome } from "nodefony";
import type { IAttachmentSource } from "../../interfaces/IAttachmentSource";
import type {
  IMailAttachment,
  IMailEnvelopeAttachment,
  IMailMessage,
  IStoredMailAttachment,
  IStoredMailMessage,
} from "../../interfaces/IMailMessage";
import { isObject } from "../Notifier";
import { NotificationError } from "../errors/NotificationError";

/** Bornes des pièces jointes d'un courriel (`notification.mail.attachments`). */
export interface IAttachmentLimits {
  /** Octets en ligne (`content`) d'un message, toutes pièces confondues. */
  readonly maxInlineBytes: number;
  /** Octets de toutes les pièces d'un message, références comprises. */
  readonly maxTotalBytes: number;
  /** Pièces d'un message au plus. */
  readonly maxCount: number;
}

/** Retrouve un lecteur de pièces par son nom ; `undefined` s'il n'est pas inscrit. */
export type AttachmentSourceLookup = (
  name: string,
) => IAttachmentSource | undefined;

/** Fin de ligne : dans un nom de fichier, elle injecterait un en-tête. */
const LINE_BREAK = /[\r\n]/;

/** Caractères de contrôle (C0, DEL, C1) et séparateurs de chemin. */
const FILENAME_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f/\\]/;

/** Plus long nom de fichier accepté, en octets UTF-8 (limite des systèmes de fichiers). */
const MAX_FILENAME_BYTES = 255;

/** `token` de RFC 2045 §5.1 : ASCII visible hors `tspecials` `()<>@,;:\"/[]?=`. */
const TOKEN = "[!#$%&'*+\\-.0-9A-Z^_`a-z{|}~]+";

/** `quoted-string` de RFC 822 : ASCII visible ou tabulation, `\` échappe. */
const QUOTED =
  '"(?:[\\t\\x20\\x21\\x23-\\x5b\\x5d-\\x7e]|\\\\[\\t\\x20-\\x7e])*"';

/**
 * `type "/" subtype *(";" parameter)` (RFC 2045 §5.1). Classes disjointes,
 * aucune répétition imbriquée ambiguë : temps linéaire sur toute entrée.
 */
const CONTENT_TYPE = new RegExp(
  `^${TOKEN}/${TOKEN}(?:[ \\t]*;[ \\t]*${TOKEN}=(?:${TOKEN}|${QUOTED}))*[ \\t]*$`,
);

/** `Content-ID` sans chevrons : ASCII visible hors espace, `<` et `>` (RFC 2392). */
const CONTENT_ID = /^[\x21-\x3b\x3d\x3f-\x7e]{1,255}$/;

function invalid(field: string, why: string): NotificationError {
  return new NotificationError(
    `courriel : ${field} ${why}`,
    "NOTIFICATION_MAIL_INVALID",
    { field },
  );
}

/** Nom, type et identifiant d'une pièce — communs aux trois formes. */
function checkHead(entry: Record<string, unknown>, field: string): void {
  const { filename, contentType, cid } = entry;
  if (typeof filename !== "string" || filename.length === 0) {
    throw invalid(`${field}.filename`, "manque");
  }
  if (LINE_BREAK.test(filename)) {
    throw new NotificationError(
      `courriel : fin de ligne refusée dans ${field}.filename`,
      "NOTIFICATION_MAIL_HEADER_INJECTION",
      { field: `${field}.filename` },
    );
  }
  if (FILENAME_FORBIDDEN.test(filename)) {
    throw invalid(
      `${field}.filename`,
      "porte un caractère de contrôle, / ou \\ — un nom, pas un chemin",
    );
  }
  if (Buffer.byteLength(filename, "utf8") > MAX_FILENAME_BYTES) {
    throw invalid(
      `${field}.filename`,
      `dépasse ${MAX_FILENAME_BYTES} octets en UTF-8`,
    );
  }
  if (
    contentType !== undefined &&
    (typeof contentType !== "string" || !CONTENT_TYPE.test(contentType))
  ) {
    throw invalid(
      `${field}.contentType`,
      "n'est pas un type MIME (type/sous-type ; paramètre=valeur)",
    );
  }
  if (cid !== undefined && (typeof cid !== "string" || !CONTENT_ID.test(cid))) {
    throw invalid(
      `${field}.cid`,
      "doit être un identifiant ASCII sans espace ni chevron",
    );
  }
}

/**
 * Octets annoncés par la LONGUEUR d'une chaîne base64 (RFC 4648 §4), sans la
 * lire : borne la taille avant tout décodage. Le contenu se juge au décodage —
 * `Buffer.from` saute ce qui n'est pas du base64, donc rend moins d'octets
 * qu'annoncé ({@link resolveAttachments}). Une regex relisait toute la pièce à
 * chaque essai : dix fois le prix du décodage sur 256 Kio.
 */
function base64Bytes(value: string): number | null {
  if (value.length % 4 !== 0) return null;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

/** Octets d'une pièce en ligne, ou `null` si `content` n'en est pas. */
function contentBytes(content: unknown): number | null {
  if (typeof content === "string") return Buffer.byteLength(content, "utf8");
  return content instanceof Uint8Array ? content.byteLength : null;
}

function tooLarge(field: string, limit: string): NotificationError {
  return new NotificationError(
    `courriel : ${field} — ${limit}`,
    "NOTIFICATION_ATTACHMENT_TOO_LARGE",
    { field },
  );
}

/**
 * Vérifie les pièces jointes d'un courriel — au dépôt (forme donnée par
 * l'appelant : `content` ou `source`+`key`) comme à chaque essai (forme rangée :
 * `base64` ou `source`+`key`). Nombre et octets en ligne bornés ; un lecteur
 * nommé doit être inscrit, et sa garde `check` accepter la clé.
 *
 * @param value - `message.attachments`, non encore typé.
 * @param limits - bornes de la configuration.
 * @param form - `deposit` (message de l'appelant) ou `stored` (forme rangée).
 * @param sources - lecteurs inscrits.
 * @throws NotificationError `NOTIFICATION_MAIL_INVALID`,
 *   `NOTIFICATION_MAIL_HEADER_INJECTION`, `NOTIFICATION_ATTACHMENT_TOO_MANY`,
 *   `NOTIFICATION_ATTACHMENT_TOO_LARGE`, `NOTIFICATION_ATTACHMENT_SOURCE_UNKNOWN`,
 *   ou l'erreur de la garde du lecteur — chacune nommant la pièce
 *   (`attachments[2].filename`).
 */
export function checkAttachments(
  value: unknown,
  limits: IAttachmentLimits,
  form: "deposit" | "stored",
  sources: AttachmentSourceLookup,
): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    throw invalid("attachments", "doit être une liste");
  }
  if (value.length > limits.maxCount) {
    throw new NotificationError(
      `courriel : ${value.length} pièces jointes, ${limits.maxCount} au plus (notification.mail.attachments.maxCount)`,
      "NOTIFICATION_ATTACHMENT_TOO_MANY",
      { field: "attachments" },
    );
  }
  const bytesField = form === "deposit" ? "content" : "base64";
  let inline = 0;
  for (let i = 0; i < value.length; i++) {
    const entry: unknown = value[i];
    const field = `attachments[${i}]`;
    if (!isObject(entry)) throw invalid(field, "doit être un objet");
    checkHead(entry, field);
    const bytes = entry[bytesField];
    const { source, key } = entry;
    if (bytes !== undefined) {
      if (source !== undefined || key !== undefined) {
        throw invalid(field, `porte ${bytesField} ET source : l'un ou l'autre`);
      }
      const size =
        form === "deposit"
          ? contentBytes(bytes)
          : typeof bytes === "string"
            ? base64Bytes(bytes)
            : null;
      if (size === null) {
        throw invalid(
          `${field}.${bytesField}`,
          form === "deposit"
            ? "doit être des octets (Uint8Array) ou une chaîne"
            : "n'est pas du base64",
        );
      }
      inline += size;
      if (inline > limits.maxInlineBytes) {
        throw tooLarge(
          field,
          `${inline} octets en ligne, ${limits.maxInlineBytes} au plus (notification.mail.attachments.maxInlineBytes) : passer les grosses pièces par un lecteur (source)`,
        );
      }
      continue;
    }
    if (typeof source !== "string" || source.length === 0) {
      throw invalid(field, `manque : ${bytesField}, ou source et key`);
    }
    if (typeof key !== "string" || key.length === 0) {
      throw invalid(`${field}.key`, "manque");
    }
    const reader = sources(source);
    if (reader === undefined) {
      throw new NotificationError(
        `courriel : ${field}.source — lecteur « ${source} » non inscrit (registerAttachmentSource)`,
        "NOTIFICATION_ATTACHMENT_SOURCE_UNKNOWN",
        { field: `${field}.source`, source },
      );
    }
    reader.check?.(key);
  }
}

/**
 * Ce que l'échec d'un lecteur peut dire au journal : son code, jamais son
 * message — celui de `node:fs` porte le chemin, donc la clé (`EACCES: …, open
 * '/srv/factures/client-42.pdf'`).
 */
/**
 * Référence `cid:` dans un HTML (RFC 2392 : schéma insensible à la casse,
 * identifiant encodé en URL). Une seule classe répétée : linéaire, sans
 * retour arrière.
 */
const CID_REFERENCE = /cid:([^\s"'<>()]+)/gi;

/** Identifiant d'une référence `cid:`, décodé s'il est encodé en URL. */
function decodeCid(raw: string): string {
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Relève les images intégrées que le HTML cite plus d'une fois. Apple Mail
 * rattache chaque `<img src="cid:…">` à SA partie du message : une partie citée
 * deux fois y perd les dimensions demandées. Ce n'est pas une faute — d'autres
 * messageries s'en accommodent —, le canal en AVERTIT sans refuser.
 *
 * @param html - `message.html`, déjà vérifié comme chaîne ou absent.
 * @param attachments - `message.attachments`, déjà vérifiées.
 * @returns paires à plat `[cid, nombre, cid, nombre…]` des identifiants
 *   déclarés cités au moins deux fois ; vide sinon.
 */
export function findRepeatedInlineReferences(
  html: unknown,
  attachments: unknown,
): Array<string | number> {
  const repeated: Array<string | number> = [];
  if (typeof html !== "string" || !Array.isArray(attachments)) return repeated;
  let counts: Map<string, number> | null = null;
  for (let i = 0; i < attachments.length; i++) {
    const entry: unknown = attachments[i];
    if (isObject(entry) && typeof entry.cid === "string") {
      counts ??= new Map();
      counts.set(entry.cid, 0);
    }
  }
  if (counts === null) return repeated;
  for (const match of html.matchAll(CID_REFERENCE)) {
    const cid = decodeCid(match[1] ?? "");
    const seen = counts.get(cid);
    if (seen !== undefined) counts.set(cid, seen + 1);
  }
  for (const [cid, count] of counts) {
    if (count > 1) repeated.push(cid, count);
  }
  return repeated;
}

function describeReadError(error: unknown): string {
  if (isObject(error) && typeof error.code === "string") return error.code;
  return error instanceof Error ? error.name : "erreur inconnue";
}

/** Octets d'une pièce en ligne, vus sans copie. */
function asBuffer(content: Uint8Array | string): Buffer {
  return typeof content === "string"
    ? Buffer.from(content, "utf8")
    : Buffer.from(content.buffer, content.byteOffset, content.byteLength);
}

/** Une pièce sous sa forme rangée : octets encodés une fois, référence telle quelle. */
function storeAttachment(attachment: IMailAttachment): IStoredMailAttachment {
  const head = {
    filename: attachment.filename,
    ...(attachment.contentType === undefined
      ? {}
      : { contentType: attachment.contentType }),
    ...(attachment.cid === undefined ? {} : { cid: attachment.cid }),
  };
  if (attachment.source !== undefined) {
    return { ...head, source: attachment.source, key: attachment.key };
  }
  return { ...head, base64: asBuffer(attachment.content).toString("base64") };
}

const NONE: readonly IMailAttachment[] = [];

function hasNoAttachments(
  message: IMailMessage,
): message is IMailMessage & { readonly attachments?: undefined } {
  return message.attachments === undefined;
}

/**
 * Forme rangée d'un courriel (ADR-0031 N13-D3) : les octets en ligne encodés UNE
 * fois en base64, au dépôt. Un message sans pièce jointe est rendu tel quel,
 * sans copie.
 *
 * @param message - courriel déjà vérifié par `validate`.
 */
export function prepareMailMessage(message: IMailMessage): IStoredMailMessage {
  if (hasNoAttachments(message)) return message;
  // `?? NONE` ne sert qu'au typage : la garde ci-dessus ne rétrécit pas l'autre branche.
  return {
    ...message,
    attachments: (message.attachments ?? NONE).map(storeAttachment),
  };
}

/** Pièces résolues, ou le verdict d'un échec et sa raison (sans clé ni nom de fichier). */
export type ResolvedAttachments =
  | { readonly attachments: readonly IMailEnvelopeAttachment[] }
  | {
      readonly outcome: Extract<DeliveryOutcome, "failed" | "retry">;
      readonly reason: string;
    };

function envelopeAttachment(
  stored: IStoredMailAttachment,
  content: Uint8Array,
): IMailEnvelopeAttachment {
  return {
    filename: stored.filename,
    content,
    ...(stored.contentType === undefined
      ? {}
      : { contentType: stored.contentType }),
    ...(stored.cid === undefined ? {} : { cid: stored.cid }),
  };
}

/**
 * Résout les pièces d'un courriel rangé, à l'envoi : décode les octets en
 * ligne, relit chaque référence par son lecteur avec ce qu'il reste du total
 * (`maxBytes`), puis RECOMPTE ce qu'il a rendu (ADR-0031 N13-D2). Pièce absente
 * ou trop grosse → `failed` ; lecteur qui lève → `retry`.
 *
 * @param attachments - pièces déjà vérifiées par {@link checkAttachments}.
 */
export async function resolveAttachments(
  attachments: readonly IStoredMailAttachment[],
  limits: IAttachmentLimits,
  sources: AttachmentSourceLookup,
): Promise<ResolvedAttachments> {
  const resolved: IMailEnvelopeAttachment[] =
    new Array<IMailEnvelopeAttachment>(attachments.length);
  let total = 0;
  // Les octets en ligne d'abord : ils sont déjà là, et réduisent ce qu'une
  // référence peut encore peser.
  for (let i = 0; i < attachments.length; i++) {
    const stored = attachments[i];
    if (stored === undefined || !("base64" in stored)) continue;
    const content = Buffer.from(stored.base64, "base64");
    if (content.byteLength !== base64Bytes(stored.base64)) {
      return {
        outcome: "failed",
        reason: `pièce ${i} : les octets rangés ne sont pas du base64`,
      };
    }
    total += content.byteLength;
    resolved[i] = envelopeAttachment(stored, content);
  }
  for (let i = 0; i < attachments.length; i++) {
    const stored = attachments[i];
    if (stored === undefined || "base64" in stored) continue;
    const reader = sources(stored.source);
    if (reader === undefined) {
      return {
        outcome: "failed",
        reason: `pièce ${i} : lecteur « ${stored.source} » non inscrit sur cette instance`,
      };
    }
    const maxBytes = limits.maxTotalBytes - total;
    let content: Uint8Array | null;
    try {
      content = await reader.read(stored.key, { maxBytes });
    } catch (error) {
      return {
        outcome: "retry",
        reason: `pièce ${i} : lecteur « ${stored.source} » en échec — ${describeReadError(error)}`,
      };
    }
    if (content === null) {
      return {
        outcome: "failed",
        reason: `pièce ${i} : absente du lecteur « ${stored.source} »`,
      };
    }
    if (content.byteLength > maxBytes) {
      return {
        outcome: "failed",
        reason: `pièce ${i} : plus de ${maxBytes} octets, le total d'un courriel dépasserait ${limits.maxTotalBytes} (notification.mail.attachments.maxTotalBytes)`,
      };
    }
    total += content.byteLength;
    resolved[i] = envelopeAttachment(stored, content);
  }
  return { attachments: resolved };
}

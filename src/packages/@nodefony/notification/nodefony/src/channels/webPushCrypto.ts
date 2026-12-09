import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  ECDH,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";

/**
 * Chiffrement et authentification Web Push, PURS, sur `node:crypto` seul :
 * contenu `aes128gcm` en un enregistrement (RFC 8291, RFC 8188) et jeton VAPID
 * ES256 (RFC 8292). Aucune dépendance, aucune horloge lue en dur.
 *
 * Coût mesuré : ~240 µs de chiffrement par message (une paire ECDH neuve, trois
 * HKDF, un AES-GCM), ~45 µs par signature — synchrone, sous la milliseconde ;
 * `node:crypto` n'offre pas d'ECDH asynchrone, et le jeton VAPID est réutilisé
 * par origine (une signature toutes les onze heures par service de poussée).
 */

/** Taille d'enregistrement annoncée (`rs`) : un message tient en UN enregistrement. */
export const WEB_PUSH_RECORD_SIZE = 4096;

/**
 * Octets de clair au plus : un service de poussée n'est tenu d'accepter que
 * 4 096 octets de corps, moins l'en-tête (86), le délimiteur (1) et l'étiquette
 * AES-GCM (16) — RFC 8291 §4.
 */
export const WEB_PUSH_MAX_PLAINTEXT_BYTES = 3993;

/** Durée de vie d'un jeton VAPID : 12 h, sous la borne de 24 h (RFC 8292 §2). */
const VAPID_TOKEN_TTL_S = 12 * 3600;

/** Le jeton est refait une heure avant son expiration. */
const VAPID_RENEW_MARGIN_S = 3600;

/** Origines de services de poussée retenues au plus : l'adresse vient du navigateur. */
const VAPID_CACHE_MAX = 16;

const CURVE = "prime256v1";
const KEY_INFO_LABEL = Buffer.from("WebPush: info\0", "latin1");
const CEK_INFO = Buffer.from("Content-Encoding: aes128gcm\0", "latin1");
const NONCE_INFO = Buffer.from("Content-Encoding: nonce\0", "latin1");
/** Délimiteur du dernier (et seul) enregistrement, sans bourrage (RFC 8188 §2). */
const LAST_RECORD_DELIMITER = Buffer.from([2]);
/** En-tête JOSE constant d'un jeton VAPID, encodé une fois. */
const JWT_HEADER = Buffer.from('{"typ":"JWT","alg":"ES256"}').toString(
  "base64url",
);
const BASE64URL = /^[A-Za-z0-9_-]*={0,2}$/;

/**
 * Décode du base64url STRICT (bourrage `=` toléré) : `Buffer.from` accepte
 * n'importe quoi en silence, ce qui ferait d'une clé tronquée une autre clé.
 *
 * @returns les octets, ou `null` si le texte n'est pas du base64url.
 */
export function decodeBase64url(value: string): Buffer | null {
  if (!BASE64URL.test(value)) return null;
  return Buffer.from(value, "base64url");
}

/**
 * Vérifie une clé publique de navigateur : point P-256 non compressé de 65
 * octets, SUR la courbe (RFC 8291 §7 — un point hors courbe livrerait la clé
 * privée de l'émetteur, morceau par morceau).
 */
export function isP256PublicKey(bytes: Uint8Array): boolean {
  if (bytes.length !== 65 || bytes[0] !== 0x04) return false;
  try {
    ECDH.convertKey(bytes, CURVE, undefined, undefined, "uncompressed");
    return true;
  } catch {
    return false;
  }
}

/** Secrets fixés pour reproduire un vecteur de test ; jamais en production. */
export interface IWebPushEncryptionSeed {
  /** Clé privée ECDH de l'émetteur (32 octets). */
  readonly senderPrivateKey: Uint8Array;
  /** Sel de 16 octets. */
  readonly salt: Uint8Array;
}

/**
 * Chiffre une charge pour UN navigateur (RFC 8291 §3.4) : paire ECDH neuve,
 * secret partagé combiné au secret d'authentification, clé et nonce dérivés
 * (RFC 8188), un seul enregistrement sans bourrage.
 *
 * @param plaintext - charge en clair, {@link WEB_PUSH_MAX_PLAINTEXT_BYTES} au plus.
 * @param receiverPublicKey - `keys.p256dh` décodé (65 octets, sur la courbe).
 * @param authSecret - `keys.auth` décodé (16 octets).
 * @param seed - clé d'émetteur et sel fixés (vecteurs de test seulement).
 * @returns le corps à poster : en-tête de 86 octets puis texte chiffré.
 * @throws Error si une clé est invalide (point hors courbe compris).
 */
export function encryptWebPushPayload(
  plaintext: Uint8Array,
  receiverPublicKey: Uint8Array,
  authSecret: Uint8Array,
  seed?: IWebPushEncryptionSeed,
): Buffer {
  const ecdh = createECDH(CURVE);
  if (seed === undefined) ecdh.generateKeys();
  else ecdh.setPrivateKey(seed.senderPrivateKey);
  const senderPublicKey = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(receiverPublicKey);
  const keyInfo = Buffer.concat([
    KEY_INFO_LABEL,
    receiverPublicKey,
    senderPublicKey,
  ]);
  const ikm = new Uint8Array(
    hkdfSync("sha256", shared, authSecret, keyInfo, 32),
  );
  const salt = seed === undefined ? randomBytes(16) : seed.salt;
  const cek = new Uint8Array(hkdfSync("sha256", ikm, salt, CEK_INFO, 16));
  const nonce = new Uint8Array(hkdfSync("sha256", ikm, salt, NONCE_INFO, 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const head = Buffer.allocUnsafe(21);
  head.set(salt, 0);
  head.writeUInt32BE(WEB_PUSH_RECORD_SIZE, 16);
  head[20] = senderPublicKey.length;
  return Buffer.concat([
    head,
    senderPublicKey,
    cipher.update(plaintext),
    cipher.update(LAST_RECORD_DELIMITER),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

/** Clé VAPID de l'application, lue une fois. */
export interface IVapidKey {
  /** Clé publique non compressée en base64url : `k=` et `applicationServerKey`. */
  readonly publicKey: string;
  /** Clé privée de signature ES256. */
  readonly signingKey: KeyObject;
}

/**
 * Lit la clé privée VAPID (scalaire P-256 de 32 octets, base64url) et en
 * déduit la clé publique.
 *
 * @returns la clé, ou `null` si le scalaire n'est pas une clé P-256 valide (nul, hors de l'ordre de la courbe).
 */
export function readVapidKey(privateKey: string): IVapidKey | null {
  const d = decodeBase64url(privateKey);
  if (d?.length !== 32) return null;
  try {
    const ecdh = createECDH(CURVE);
    ecdh.setPrivateKey(d);
    const point = ecdh.getPublicKey();
    const signingKey = createPrivateKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        d: d.toString("base64url"),
        x: point.subarray(1, 33).toString("base64url"),
        y: point.subarray(33).toString("base64url"),
      },
    });
    return { publicKey: point.toString("base64url"), signingKey };
  } catch {
    return null;
  }
}

/** Jeton retenu pour une origine de service de poussée. */
interface IVapidToken {
  readonly header: string;
  readonly renewAt: number;
}

/**
 * Fabrique l'en-tête `Authorization: vapid t=…, k=…` (RFC 8292 §3) d'un
 * service de poussée, et réutilise le jeton de son origine jusqu'à une heure
 * de son expiration : `aud` vaut l'ORIGINE, un jeton sert tous les abonnements
 * du même service.
 */
export class VapidAuthorizer {
  readonly #key: IVapidKey;
  readonly #subject: string | null;
  readonly #now: () => number;
  #tokens: Map<string, IVapidToken> | null = null;

  /**
   * @param key - clé lue par {@link readVapidKey}.
   * @param subject - contact `mailto:`/`https:` (claim `sub`), `null` sans.
   * @param now - horloge en millisecondes (injectée par les bancs).
   */
  constructor(key: IVapidKey, subject: string | null, now: () => number) {
    this.#key = key;
    this.#subject = subject;
    this.#now = now;
  }

  /** Clé publique VAPID en base64url. */
  get publicKey(): string {
    return this.#key.publicKey;
  }

  /**
   * En-tête `Authorization` pour l'adresse d'un abonnement.
   *
   * @param endpoint - adresse du service de poussée (déjà vérifiée lisible).
   */
  authorization(endpoint: string): string {
    const origin = new URL(endpoint).origin;
    const nowS = Math.floor(this.#now() / 1000);
    const cached = this.#tokens?.get(origin);
    if (cached !== undefined && nowS < cached.renewAt) return cached.header;
    const exp = nowS + VAPID_TOKEN_TTL_S;
    const claims =
      this.#subject === null
        ? { aud: origin, exp }
        : { aud: origin, exp, sub: this.#subject };
    const signingInput = `${JWT_HEADER}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
    const signature = sign("sha256", Buffer.from(signingInput), {
      key: this.#key.signingKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    const header = `vapid t=${signingInput}.${signature}, k=${this.#key.publicKey}`;
    if (this.#tokens === null) this.#tokens = new Map();
    // Les origines viennent des navigateurs : la table ne grossit pas sans borne.
    else if (this.#tokens.size >= VAPID_CACHE_MAX) this.#tokens.clear();
    this.#tokens.set(origin, {
      header,
      renewAt: exp - VAPID_RENEW_MARGIN_S,
    });
    return header;
  }
}

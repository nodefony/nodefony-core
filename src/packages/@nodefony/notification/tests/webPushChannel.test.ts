/**
 * Canal `webPush` (#990, ADR-0031 N9) : chiffrement RFC 8291 prouvé par le
 * vecteur de la norme, jeton VAPID RFC 8292 vérifié par sa clé publique,
 * verdicts RFC 8030, et sortie TOUJOURS par `fetchPublic` de security.
 *
 * Le navigateur est joué par le banc : une paire ECDH et un secret
 * d'authentification, avec lesquels il DÉCHIFFRE ce que le canal poste — un
 * corps qui ne se déchiffre pas ne s'afficherait jamais.
 */
import http from "node:http";
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
  type ECDH,
} from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as security from "@nodefony/security";
import { IN_APP_NOTIFICATION_KIND } from "nodefony";
import {
  checkWebPushMessage,
  WEB_PUSH_DEFAULT_TTL,
  WebPushChannel,
} from "../nodefony/src/channels/WebPushChannel";
import {
  decodeBase64url,
  encryptWebPushPayload,
  isP256PublicKey,
  readVapidKey,
  VapidAuthorizer,
  WEB_PUSH_MAX_PLAINTEXT_BYTES,
} from "../nodefony/src/channels/webPushCrypto";
import type { IOutboundSecurity } from "../nodefony/src/channels/outboundSecurity";
import type {
  IWebPushExpiry,
  IWebPushMessage,
} from "../nodefony/interfaces/IWebPushMessage";
import { NotificationError } from "../nodefony/src/errors/NotificationError";

const b64 = (value: string): Buffer => Buffer.from(value, "base64url");

/** RFC 8291 §5 et annexe A — entrées et corps attendu, recopiés de la norme. */
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  authSecret: "BTBZMqHH6r4Tts7J_aSIgg",
  receiverPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  receiverPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  senderPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};

/** Ce que fait le NAVIGATEUR à la réception (RFC 8291 §3.4, côté user agent). */
function decrypt(body: Buffer, receiver: ECDH, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idlen = body[20] ?? 0;
  const senderPublic = body.subarray(21, 21 + idlen);
  const sealed = body.subarray(21 + idlen);
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    receiver.getPublicKey(),
    senderPublic,
  ]);
  const ikm = Buffer.from(
    hkdfSync(
      "sha256",
      receiver.computeSecret(senderPublic),
      authSecret,
      keyInfo,
      32,
    ),
  );
  const cek = Buffer.from(
    hkdfSync(
      "sha256",
      ikm,
      salt,
      Buffer.from("Content-Encoding: aes128gcm\0"),
      16,
    ),
  );
  const nonce = Buffer.from(
    hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12),
  );
  const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const padded = Buffer.concat([
    decipher.update(sealed.subarray(0, sealed.length - 16)),
    decipher.final(),
  ]);
  // Délimiteur 0x02 du dernier enregistrement, contrôlé (RFC 8291 §4, MUST).
  expect(padded[padded.length - 1]).toBe(2);
  return padded.subarray(0, padded.length - 1);
}

/** Un navigateur abonné : sa paire ECDH, son secret, son abonnement. */
function browser(endpoint = "https://push.example.net/push/abc") {
  const receiver = createECDH("prime256v1");
  receiver.generateKeys();
  const auth = randomBytes(16);
  return {
    receiver,
    auth,
    subscription: {
      endpoint,
      keys: {
        p256dh: receiver.getPublicKey().toString("base64url"),
        auth: auth.toString("base64url"),
      },
    },
  };
}

const VAPID_PRIVATE = randomBytes(32).toString("base64url");

interface ISentRequest {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: Buffer;
  readonly allowPrivate: boolean;
  readonly allowHttp: boolean;
  readonly maxRedirects: number;
}

/**
 * Canal dont `fetchPublic` est remplacé par un service de poussée simulé — le
 * reste de security (classes d'erreur, classement des statuts) est le VRAI.
 */
function channel(
  reply: (request: ISentRequest) => number | Promise<number>,
  options: { now?: () => number } = {},
) {
  const sent: ISentRequest[] = [];
  const expired: IWebPushExpiry[] = [];
  const logs: [string, string][] = [];
  const key = readVapidKey(VAPID_PRIVATE);
  if (key === null) throw new Error("clé VAPID du banc illisible");
  const fake: IOutboundSecurity = {
    ...security,
    fetchPublic: async (url, request) => {
      const entry: ISentRequest = {
        url,
        headers: request.headers,
        body: Buffer.from(request.body),
        allowPrivate: request.allowPrivate,
        allowHttp: request.allowHttp,
        maxRedirects: request.maxRedirects,
      };
      sent.push(entry);
      return { status: await reply(entry) };
    },
  };
  const ch = new WebPushChannel({
    vapid: new VapidAuthorizer(
      key,
      "mailto:ops@example.org",
      options.now ?? Date.now,
    ),
    timeoutMs: 1000,
    onExpired: (expiry) => void expired.push(expiry),
    log: (message, severity) => void logs.push([severity, message]),
    load: () => Promise.resolve(fake),
  });
  return { ch, sent, expired, logs, key };
}

const delivery = (attempt = 0) => ({
  messageId: "11111111-2222-3333-4444-555555555555",
  attempt,
  lastAttempt: false,
});

describe("webPush — chiffrement RFC 8291", () => {
  it("retrouve le corps EXACT du vecteur de la norme (§5, annexe A)", () => {
    const body = encryptWebPushPayload(
      Buffer.from(RFC.plaintext),
      b64(RFC.receiverPublic),
      b64(RFC.authSecret),
      { senderPrivateKey: b64(RFC.senderPrivate), salt: b64(RFC.salt) },
    );
    expect(body.toString("base64url")).toBe(RFC.body);
    // En-tête 86 + clair 41 + délimiteur 1 + étiquette 16 = 144. Le §5 annonce
    // `Content-Length: 145` : son propre corps base64url fait 144 octets.
    expect(body.length).toBe(86 + RFC.plaintext.length + 1 + 16);
  });

  it("le destinataire de la norme déchiffre un envoi à clé et sel ALÉATOIRES", () => {
    const receiver = createECDH("prime256v1");
    receiver.setPrivateKey(b64(RFC.receiverPrivate));
    const a = encryptWebPushPayload(
      Buffer.from(RFC.plaintext),
      b64(RFC.receiverPublic),
      b64(RFC.authSecret),
    );
    const b = encryptWebPushPayload(
      Buffer.from(RFC.plaintext),
      b64(RFC.receiverPublic),
      b64(RFC.authSecret),
    );
    // Sel neuf à chaque message (RFC 8188 §4.3), paire ECDH neuve (RFC 8291 §3.1).
    expect(a.subarray(0, 16).equals(b.subarray(0, 16))).toBe(false);
    expect(a.subarray(21, 86).equals(b.subarray(21, 86))).toBe(false);
    expect(decrypt(a, receiver, b64(RFC.authSecret)).toString()).toBe(
      RFC.plaintext,
    );
  });

  it("refuse un point hors courbe, de mauvaise taille ou compressé (RFC 8291 §7)", () => {
    const point = b64(RFC.receiverPublic);
    expect(isP256PublicKey(point)).toBe(true);
    const off = Buffer.from(point);
    off[64] = (off[64] ?? 0) ^ 1;
    expect(isP256PublicKey(off)).toBe(false);
    expect(isP256PublicKey(point.subarray(0, 64))).toBe(false);
    const compressed = Buffer.from(point);
    compressed[0] = 0x02;
    expect(isP256PublicKey(compressed)).toBe(false);
  });

  it("un octet altéré du corps fait échouer le déchiffrement du navigateur", () => {
    const { receiver, auth, subscription } = browser();
    const body = encryptWebPushPayload(
      Buffer.from("x"),
      b64(subscription.keys.p256dh),
      auth,
    );
    expect(decrypt(body, receiver, auth).toString()).toBe("x");
    body[body.length - 1] = (body[body.length - 1] ?? 0) ^ 1;
    expect(() => decrypt(body, receiver, auth)).toThrow();
  });

  it("base64url strict : un caractère étranger n'est pas silencieusement ignoré", () => {
    expect(decodeBase64url("AAAA")).not.toBeNull();
    expect(decodeBase64url("AA+A")).toBeNull();
    expect(decodeBase64url("AA A")).toBeNull();
  });
});

describe("webPush — jeton VAPID RFC 8292", () => {
  it("clé : la publique se déduit de la privée ; un scalaire nul ou mal encodé → null", () => {
    const key = readVapidKey(VAPID_PRIVATE);
    expect(key).not.toBeNull();
    expect(b64(key?.publicKey ?? "").length).toBe(65);
    expect(readVapidKey("A".repeat(43))).toBeNull(); // d = 0
    expect(readVapidKey("trop-court")).toBeNull();
  });

  it("t= se vérifie par k= ; aud = ORIGINE, exp ≤ 24 h, sub = contact ; ES256", () => {
    const now = 1_800_000_000_000;
    const key = readVapidKey(VAPID_PRIVATE);
    if (key === null) throw new Error("clé");
    const signer = new VapidAuthorizer(
      key,
      "mailto:ops@example.org",
      () => now,
    );
    const header = signer.authorization(
      "https://fcm.googleapis.com/fcm/send/abc?x=1",
    );
    const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, token = "", k = ""] = match ?? [];
    expect(k).toBe(key.publicKey);
    const [head = "", claims = "", signature = ""] = token.split(".");
    expect(JSON.parse(b64(head).toString())).toEqual({
      typ: "JWT",
      alg: "ES256",
    });
    const decoded: unknown = JSON.parse(b64(claims).toString());
    expect(decoded).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: now / 1000 + 12 * 3600,
      sub: "mailto:ops@example.org",
    });
    const point = b64(k);
    const publicKey = createPublicKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        x: point.subarray(1, 33).toString("base64url"),
        y: point.subarray(33).toString("base64url"),
      },
    });
    expect(
      verify(
        "sha256",
        Buffer.from(`${head}.${claims}`),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        b64(signature),
      ),
    ).toBe(true);
  });

  it("un jeton par ORIGINE, réutilisé, refait une heure avant son expiration", () => {
    let now = 1_800_000_000_000;
    const key = readVapidKey(VAPID_PRIVATE);
    if (key === null) throw new Error("clé");
    const signer = new VapidAuthorizer(key, null, () => now);
    const first = signer.authorization("https://push.example.net/a");
    expect(signer.authorization("https://push.example.net/b")).toBe(first);
    expect(signer.authorization("https://other.example.net/a")).not.toBe(first);
    now += 10 * 3600 * 1000;
    expect(signer.authorization("https://push.example.net/a")).toBe(first);
    now += 1 * 3600 * 1000;
    expect(signer.authorization("https://push.example.net/a")).not.toBe(first);
    // Sans contact : aucun `sub`.
    const claims = first.split(" ")[1]?.split(".")[1] ?? "";
    expect(Object.keys(JSON.parse(b64(claims).toString()))).toEqual([
      "aud",
      "exp",
    ]);
  });

  it("des origines venues des navigateurs : la table des jetons reste bornée", () => {
    const key = readVapidKey(VAPID_PRIVATE);
    if (key === null) throw new Error("clé");
    const signer = new VapidAuthorizer(key, null, Date.now);
    for (let i = 0; i < 100; i++) {
      expect(signer.authorization(`https://p${i}.example.net/x`)).toMatch(
        /^vapid t=/,
      );
    }
  });
});

describe("webPush — forme du message", () => {
  const { subscription } = browser();
  const ok = { subscription, body: "b" };
  const refused: [string, unknown, string][] = [
    ["sans abonnement", { body: "b" }, "subscription"],
    [
      "adresse http:",
      {
        ...ok,
        subscription: {
          ...subscription,
          endpoint: "http://push.example.net/x",
        },
      },
      "subscription.endpoint",
    ],
    [
      "adresse démesurée",
      {
        ...ok,
        subscription: {
          ...subscription,
          endpoint: `https://push.example.net/${"a".repeat(4096)}`,
        },
      },
      "subscription.endpoint",
    ],
    [
      "adresse à identifiants",
      {
        ...ok,
        subscription: {
          ...subscription,
          endpoint: "https://u:p@push.example.net/x",
        },
      },
      "subscription.endpoint",
    ],
    [
      "p256dh hors courbe",
      {
        ...ok,
        subscription: {
          ...subscription,
          keys: { ...subscription.keys, p256dh: "B".repeat(87) },
        },
      },
      "subscription.keys.p256dh",
    ],
    [
      "auth de 15 octets",
      {
        ...ok,
        subscription: {
          ...subscription,
          keys: {
            ...subscription.keys,
            auth: randomBytes(15).toString("base64url"),
          },
        },
      },
      "subscription.keys.auth",
    ],
    ["corps vide", { subscription, body: "" }, "body"],
    ["ttl négatif", { ...ok, ttl: -1 }, "ttl"],
    ["ttl > 2³¹−1", { ...ok, ttl: 2 ** 31 }, "ttl"],
    ["urgence inconnue", { ...ok, urgency: "urgent" }, "urgency"],
    ["sujet de 33 caractères", { ...ok, topic: "a".repeat(33) }, "topic"],
    ["sujet hors base64url", { ...ok, topic: "a b" }, "topic"],
  ];
  it.each(refused)(
    "refuse : %s — le champ est nommé, jamais la valeur",
    (_, message, field) => {
      let caught: unknown;
      try {
        checkWebPushMessage(message);
      } catch (error) {
        caught = error;
      }
      if (!(caught instanceof NotificationError)) throw new Error("non refusé");
      const error = caught;
      expect(error.context).toMatchObject({ channel: "webPush", field });
      expect(error.message).not.toContain(subscription.keys.auth);
      expect(error.message).not.toContain("push.example.net");
    },
  );

  it("une charge au-delà de 3 993 octets chiffrables est refusée AU DÉPÔT", () => {
    const { ch } = channel(() => 201);
    expect(() =>
      ch.validate({
        subscription,
        body: "x".repeat(WEB_PUSH_MAX_PLAINTEXT_BYTES),
      }),
    ).toThrow(expect.objectContaining({ code: "NOTIFICATION_INVALID_DATA" }));
    expect(() =>
      ch.validate({ subscription, body: "x".repeat(3800) }),
    ).not.toThrow();
  });
});

describe("webPush — remise", () => {
  it("201 → sent ; le navigateur déchiffre la charge inApp ; en-têtes RFC 8030/8291/8292", async () => {
    const { receiver, auth, subscription } = browser();
    const { ch, sent, key } = channel(() => 201);
    const message: IWebPushMessage = {
      subscription,
      title: "Commande expédiée",
      body: "Votre colis part aujourd'hui",
      data: { url: "/commandes/42" },
    };
    expect(await ch.deliver(message, delivery())).toBe("sent");
    expect(sent).toHaveLength(1);
    const [request] = sent;
    if (request === undefined) throw new Error("aucune requête");
    expect(request.url).toBe(subscription.endpoint);
    expect(request.headers).toMatchObject({
      ttl: String(WEB_PUSH_DEFAULT_TTL),
      "content-encoding": "aes128gcm",
    });
    expect(request.headers.authorization).toMatch(
      new RegExp(`^vapid t=[^,]+, k=${key.publicKey}$`),
    );
    expect(request.headers).not.toHaveProperty("urgency");
    expect(request.headers).not.toHaveProperty("topic");
    // Jamais de réseau interne, jamais de redirection, jamais http:.
    expect(request).toMatchObject({
      allowPrivate: false,
      allowHttp: false,
      maxRedirects: 0,
    });
    expect(
      JSON.parse(decrypt(request.body, receiver, auth).toString()),
    ).toEqual({
      kind: IN_APP_NOTIFICATION_KIND,
      messageId: delivery().messageId,
      title: "Commande expédiée",
      body: "Votre colis part aujourd'hui",
      data: { url: "/commandes/42" },
    });
  });

  it("ttl, urgence et sujet passent en en-têtes", async () => {
    const { subscription } = browser();
    const { ch, sent } = channel(() => 201);
    await ch.deliver(
      {
        subscription,
        body: "b",
        ttl: 0,
        urgency: "high",
        topic: "commande-42",
      },
      delivery(),
    );
    expect(sent[0]?.headers).toMatchObject({
      ttl: "0",
      urgency: "high",
      topic: "commande-42",
    });
  });

  it("404 → failed, abonnement signalé expiré dès le premier (RFC 8030 §7.3)", async () => {
    const { subscription } = browser();
    const { ch, expired } = channel(() => 404);
    expect(await ch.deliver({ subscription, body: "b" }, delivery())).toBe(
      "failed",
    );
    expect(expired).toEqual([
      {
        endpoint: subscription.endpoint,
        messageId: delivery().messageId,
        status: 404,
      },
    ]);
  });

  it("un premier 410 → retry, rien de signalé ; le second consécutif → failed + signalé", async () => {
    const { subscription } = browser();
    const { ch, expired, logs } = channel(() => 410);
    const message = { subscription, body: "b" };
    expect(await ch.deliver(message, delivery(0))).toBe("retry");
    expect(expired).toEqual([]);
    expect(
      logs.some(([, line]) => line.includes("réessai pour confirmer")),
    ).toBe(true);
    expect(await ch.deliver(message, delivery(1))).toBe("failed");
    expect(expired).toEqual([
      {
        endpoint: subscription.endpoint,
        messageId: delivery().messageId,
        status: 410,
      },
    ]);
  });

  it("410 puis 201 : l'abonnement vivait, rien de signalé (constaté chez FCM)", async () => {
    const { subscription } = browser();
    const replies = [410, 201];
    const { ch, expired } = channel(() => replies.shift() ?? 500);
    const message = { subscription, body: "b" };
    expect(await ch.deliver(message, delivery(0))).toBe("retry");
    expect(await ch.deliver(message, delivery(1))).toBe("sent");
    expect(expired).toEqual([]);
  });

  it("410, 503, 410 : la suite est rompue, le dernier 410 redemande confirmation", async () => {
    const { subscription } = browser();
    const replies = [410, 503, 410];
    const { ch, expired } = channel(() => replies.shift() ?? 500);
    const message = { subscription, body: "b" };
    expect(await ch.deliver(message, delivery(0))).toBe("retry");
    expect(await ch.deliver(message, delivery(1))).toBe("retry");
    expect(await ch.deliver(message, delivery(2))).toBe("retry");
    expect(expired).toEqual([]);
  });

  it("410 au dernier essai permis : plus de confirmation possible, signalé", async () => {
    const { subscription } = browser();
    const { ch, expired } = channel(() => 410);
    expect(
      await ch.deliver(
        { subscription, body: "b" },
        { ...delivery(0), lastAttempt: true },
      ),
    ).toBe("failed");
    expect(expired.map((e) => e.status)).toEqual([410]);
  });

  it.each([
    [429, "retry"],
    [503, "retry"],
    [408, "retry"],
    [400, "failed"],
    [403, "failed"],
    [413, "failed"],
    [301, "failed"],
  ])("HTTP %i → %s, sans signal d'expiration", async (status, outcome) => {
    const { subscription } = browser();
    const { ch, expired, logs } = channel(() => status);
    expect(await ch.deliver({ subscription, body: "b" }, delivery())).toBe(
      outcome,
    );
    expect(expired).toEqual([]);
    const journal = logs.map(([, line]) => line).join("\n");
    expect(journal).toContain(`HTTP ${status}`);
    expect(journal).not.toContain("push.example.net");
    expect(journal).not.toContain(subscription.keys.auth);
  });

  it("panne réseau → retry ; adresse interne → failed (garde nommée, adresse tue)", async () => {
    const { subscription } = browser();
    const network = channel(() => {
      throw new security.FetchPublicError("network", "ECONNRESET");
    });
    expect(
      await network.ch.deliver({ subscription, body: "b" }, delivery()),
    ).toBe("retry");
    const forbidden = channel(() => {
      throw new security.SsrfError(
        "cible interdite : https://push.example.net",
        "forbidden",
      );
    });
    expect(
      await forbidden.ch.deliver({ subscription, body: "b" }, delivery()),
    ).toBe("failed");
    const journal = forbidden.logs.map(([, line]) => line).join("\n");
    expect(journal).toContain("adresse interne refusée");
    expect(journal).not.toContain("push.example.net");
  });

  it("ligne relue en base illisible → failed, sans envoi", async () => {
    const { ch, sent } = channel(() => 201);
    // Ce que relit la base n'est pas typé : on le rejoue par JSON.
    const corrupt: IWebPushMessage = JSON.parse(
      '{"subscription":{"endpoint":"https://x/y"},"body":"b"}',
    );
    expect(await ch.deliver(corrupt, delivery())).toBe("failed");
    expect(sent).toEqual([]);
  });
});

describe("webPush — la VRAIE garde de security", () => {
  let server: http.Server;
  let connections = 0;
  let port = 0;
  beforeAll(async () => {
    server = http.createServer((_, res) => res.writeHead(201).end());
    server.on("connection", () => void connections++);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("port");
    port = address.port;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("un abonnement qui vise le réseau interne est refusé AVANT toute connexion", async () => {
    const key = readVapidKey(VAPID_PRIVATE);
    if (key === null) throw new Error("clé");
    const logs: string[] = [];
    const ch = new WebPushChannel({
      vapid: new VapidAuthorizer(key, null, Date.now),
      timeoutMs: 1000,
      onExpired: () => undefined,
      log: (message) => void logs.push(message),
    });
    const { subscription } = browser(`https://127.0.0.1:${port}/push/abc`);
    expect(await ch.deliver({ subscription, body: "b" }, delivery())).toBe(
      "failed",
    );
    expect(connections).toBe(0);
    expect(logs.join("\n")).toContain("adresse interne refusée");
    expect(logs.join("\n")).not.toContain("127.0.0.1");
  });
});

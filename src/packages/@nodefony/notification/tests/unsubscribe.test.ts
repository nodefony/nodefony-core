import { Buffer } from "node:buffer";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  Container,
  MemoryDeliveryOutbox,
  MemoryUnsubscribeStore,
  registerDeliveryOutbox,
  registerUnsubscribeStore,
  UNSUBSCRIBE_ALL_TOPICS,
  type IUnsubscribeRecord,
  type IUnsubscribeStore,
  type Module,
} from "nodefony";
import NotificationService from "../nodefony/service/NotificationService";
import { Notifier, type INotifierOptions } from "../nodefony/src/Notifier";
import { MailChannel } from "../nodefony/src/channels/MailChannel";
import { MemoryChannel } from "../nodefony/src/channels/MemoryChannel";
import {
  UnsubscribeLinks,
  normalizeMailAddress,
} from "../nodefony/src/unsubscribe/UnsubscribeLinks";
import type {
  IMailEnvelope,
  IMailMessage,
  IMailTransport,
} from "../nodefony/interfaces/IMailMessage";
import type { ISendOptions } from "../nodefony/interfaces/INotificationChannel";
import { Router } from "@nodefony/framework";
import UnsubscribeController, {
  UNSUBSCRIBE_ROUTE,
  mountUnsubscribeRoute,
  unsubscribeDeps,
} from "../nodefony/controller/UnsubscribeController";
import {
  UNSUBSCRIBE_STATUS,
  handleUnsubscribe,
  readUnsubscribeRequest,
} from "../nodefony/src/unsubscribe/unsubscribeEndpoint";
import { renderUnsubscribePage } from "../nodefony/src/unsubscribe/unsubscribePage";
import { NotificationUnsubscribes } from "../nodefony/src/unsubscribe/NotificationUnsubscribes";

/**
 * #989 lot L1 — nature d'un envoi, refus nommés, jeton de désinscription et
 * en-têtes (logique pure). Les en-têtes SUR LE FIL : `mailChannel.attack.test.ts`.
 */

const SECRET = "une-cle-de-desinscription-de-test-0123456789";
const PUBLIC = "https://app.example.org";

function links(
  options: Partial<ConstructorParameters<typeof UnsubscribeLinks>[0]> = {},
): UnsubscribeLinks {
  return new UnsubscribeLinks({
    secret: SECRET,
    publicUrl: PUBLIC,
    path: "/notification/unsubscribe",
    ...options,
  });
}

const PROMO: ISendOptions = { purpose: "promotional", topic: "newsletter" };

/** Un refus rangé pour Ada, par courriel, au sujet de la lettre. */
function refusal(
  overrides: Partial<IUnsubscribeRecord> = {},
): IUnsubscribeRecord {
  return {
    channel: "mail",
    recipient: "ada@example.org",
    topic: "newsletter",
    source: "one-click",
    messageId: null,
    createdAt: 0,
    ...overrides,
  };
}

const NEWS = {
  to: "Ada Lovelace <Ada@Example.org>",
  subject: "Les nouveautés",
  text: "Rien de neuf.",
} satisfies IMailMessage;

/**
 * Canal courriel réel, transport factice qui garde les enveloppes ; registre
 * des désinscriptions en mémoire par défaut, `null` pour « sans base ».
 */
function mailWorld(
  withLinks: UnsubscribeLinks | null = links(),
  unsubscribes: IUnsubscribeStore | null = new MemoryUnsubscribeStore(),
) {
  const sent: IMailEnvelope[] = [];
  const logs: Array<[string, string]> = [];
  const transport = (): Promise<IMailTransport> =>
    Promise.resolve({
      sendMail: (envelope: IMailEnvelope) => {
        sent.push(envelope);
        return Promise.resolve({});
      },
    });
  const mail = new MailChannel({
    from: "App <noreply@example.org>",
    transport,
    log: (message, severity) => logs.push([severity, message]),
  });
  let n = 0;
  const options: INotifierOptions = {
    maxQueue: 10,
    maxConcurrent: 1,
    maxRetries: 0,
    instanceId: "test",
    leaseMs: 120_000,
    sweepIntervalMs: 60_000,
    now: Date.now,
    schedule: (fn, ms) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
    newMessageId: () => `id-${++n}`,
    log: () => {},
    ...(withLinks === null
      ? {}
      : {
          unsubscribeLink: (
            channel: string,
            recipient: string,
            topic: string,
            messageId: string | null,
          ) => ({
            url: withLinks.url(channel, recipient, topic, messageId),
            prefix: withLinks.prefix ?? "",
            topic,
          }),
        }),
  };
  const notifier = new Notifier(options);
  notifier.registerChannel(mail);
  notifier.start(null, unsubscribes);
  return { notifier, sent, logs, mail, unsubscribes };
}

describe("Jeton de désinscription — chiffré, authentifié, sans base (#989 D4)", () => {
  it("ouvre ce qu'il a scellé : canal, destinataire, sujet et message (D10, D12)", () => {
    const l = links();
    const url = l.url("mail", "ada@example.org", "newsletter", "id-42");
    expect(url.startsWith(`${PUBLIC}/notification/unsubscribe/gcm1.`)).toBe(
      true,
    );
    const token = url.slice(l.prefix?.length ?? 0);
    expect(l.open(token)).toEqual({
      channel: "mail",
      recipient: "ada@example.org",
      topic: "newsletter",
      messageId: "id-42",
    });
  });

  it("sans message : messageId revient à null", () => {
    const l = links();
    const url = l.url("mail", "ada@example.org", "newsletter", null);
    expect(l.open(url.slice(l.prefix?.length))?.messageId).toBeNull();
  });

  it("porte chaque champ à sa borne, adresse non ASCII comprise, et reste sous la longueur décodée", () => {
    const l = links();
    const longest = `${"é".repeat(64)}@${"d".repeat(185)}.org`;
    expect(longest.length).toBe(254);
    const url = l.url("c".repeat(32), longest, "t".repeat(64), "m".repeat(64));
    expect(l.open(url.slice(l.prefix?.length))).toEqual({
      channel: "c".repeat(32),
      recipient: longest,
      topic: "t".repeat(64),
      messageId: "m".repeat(64),
    });
  });

  it("scellé par nous mais hors bornes (canal, message, destinataire) : open rend null", () => {
    const l = links();
    for (const url of [
      l.url("nom de canal", "ada@example.org", "newsletter", null),
      l.url("c".repeat(33), "ada@example.org", "newsletter", null),
      l.url("mail", "ada@example.org", "newsletter", "m".repeat(65)),
    ]) {
      expect(l.open(url.slice(l.prefix?.length))).toBeNull();
    }
  });

  it("destinataire plus long que sa colonne (254) : url lève un refus nommé", () => {
    expect(() =>
      links().url("mail", `${"a".repeat(250)}@x.org`, "newsletter", null),
    ).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_PROMOTIONAL_RECIPIENT" }),
    );
  });

  it("opaque : ni l'adresse ni le sujet dans le lien, même en base64", () => {
    const url = links().url("mail", "ada@example.org", "newsletter", "id-1");
    for (const clear of ["ada@example.org", "newsletter", "id-1"]) {
      expect(url).not.toContain(clear);
      expect(url).not.toContain(Buffer.from(clear).toString("base64url"));
    }
  });

  it("infalsifiable : un octet changé, une autre clé, un jeton fabriqué → null", () => {
    const l = links();
    const token = l
      .url("mail", "ada@example.org", "default", null)
      .slice(l.prefix?.length);
    const i = token.length - 4;
    const tampered =
      token.slice(0, i) + (token[i] === "A" ? "B" : "A") + token.slice(i + 1);
    expect(l.open(tampered)).toBeNull();
    expect(
      links({ secret: "une-tout-autre-cle-de-test-9876543210-abcdef" }).open(
        token,
      ),
    ).toBeNull();
    expect(l.open("gcm1.AAAA")).toBeNull();
    expect(l.open("n'importe quoi")).toBeNull();
    expect(l.open("")).toBeNull();
  });

  it("jeton démesuré : refusé sans être décodé", () => {
    expect(links().open(`gcm1.${"A".repeat(10_000)}`)).toBeNull();
  });

  it("chemin sous une adresse publique à préfixe (https://example.org/app)", () => {
    const l = links({ publicUrl: "https://example.org/app" });
    expect(l.prefix).toBe("https://example.org/app/notification/unsubscribe/");
  });

  it.each([
    [{ secret: null }, "NF_NOTIFICATION_UNSUBSCRIBE_SECRET"],
    [{ publicUrl: null }, "NF_NOTIFICATION_PUBLIC_URL"],
    [{ publicUrl: "http://app.example.org" }, "RFC 8058"],
  ] as const)(
    "indisponible (%o) : la cause est dite, url() lève un refus nommé, open() rend null",
    (options, cause) => {
      const l = links(options);
      expect(l.unavailable).toContain(cause);
      expect(l.prefix).toBeNull();
      expect(() => l.url("mail", "ada@example.org", "default", null)).toThrow(
        expect.objectContaining({
          code: "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE",
          message: expect.stringContaining(cause),
        }),
      );
      expect(l.open("gcm1.AAAA")).toBeNull();
    },
  );
});

describe("Adresse normalisée — clé de la désinscription", () => {
  it.each([
    ["ada@example.org", "ada@example.org"],
    ["Ada@Example.ORG", "ada@example.org"],
    ["Ada Lovelace <Ada@Example.org>", "ada@example.org"],
    ['"Lovelace, Ada" <ada@example.org>', "ada@example.org"],
    ["  ada@example.org  ", "ada@example.org"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeMailAddress(input)).toBe(expected);
  });

  it.each([
    ["deux adresses séparées par une virgule", "a@x.org, b@y.org"],
    ["deux adresses à chevrons", "A <a@x.org>, B <b@y.org>"],
    ["un second destinataire après le chevron", "A <a@x.org>, Bob"],
    ["pas d'arobase", "ada"],
    ["partie locale vide", "@example.org"],
    ["domaine vide", "ada@"],
    ["blanc dans l'adresse", "ada lovelace@example.org"],
    ["groupe vide", "undisclosed-recipients:;"],
  ])("refusée : %s", (_cas, input) => {
    expect(normalizeMailAddress(input)).toBeNull();
  });
});

describe("Nature d'un envoi — transactionnel par défaut, promotionnel déclaré (#989 D1)", () => {
  it("sans purpose : transactionnel, aucun en-tête de désinscription, cc permis", async () => {
    const { notifier, sent } = mailWorld();
    await notifier.send("mail", { ...NEWS, cc: "bob@example.org" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.headers).toBeUndefined();
  });

  it("promotionnel : List-Unsubscribe et List-Unsubscribe-Post, jeton du canal, du destinataire normalisé, du sujet et du message", async () => {
    const l = links();
    const { notifier, sent } = mailWorld(l);
    await notifier.send("mail", NEWS, PROMO);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const headers = sent[0]?.headers ?? {};
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const match = /^<(https:\/\/[^>]+)>$/.exec(
      headers["List-Unsubscribe"] ?? "",
    );
    expect(match).not.toBeNull();
    const token = (match?.[1] ?? "").slice(l.prefix?.length);
    expect(l.open(token)).toEqual({
      channel: "mail",
      recipient: "ada@example.org",
      topic: "newsletter",
      messageId: "id-1",
    });
  });

  it("le message de l'en-tête est celui que send rend", async () => {
    const l = links();
    const { notifier, sent } = mailWorld(l);
    await notifier.send("mail", NEWS);
    const id = await notifier.send("mail", NEWS, PROMO);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    const url = /<([^>]+)>/.exec(sent[1]?.headers?.["List-Unsubscribe"] ?? "");
    expect(l.open((url?.[1] ?? "").slice(l.prefix?.length))?.messageId).toBe(
      id,
    );
  });

  it("promotionnel sans topic : sujet « default »", async () => {
    const l = links();
    const { notifier, sent } = mailWorld(l);
    await notifier.send("mail", NEWS, { purpose: "promotional" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const url = /<([^>]+)>/.exec(sent[0]?.headers?.["List-Unsubscribe"] ?? "");
    expect(l.open((url?.[1] ?? "").slice(l.prefix?.length))?.topic).toBe(
      "default",
    );
  });

  it.each([
    [{ topic: "newsletter" }, "NOTIFICATION_INVALID_TOPIC"],
    [{ purpose: "marketing" }, "NOTIFICATION_INVALID_PURPOSE"],
    [
      { purpose: "promotional", topic: "lettre d'info" },
      "NOTIFICATION_INVALID_TOPIC",
    ],
    [{ purpose: "promotional", topic: "" }, "NOTIFICATION_INVALID_TOPIC"],
    [
      { purpose: "promotional", topic: "x".repeat(65) },
      "NOTIFICATION_INVALID_TOPIC",
    ],
  ])("options %o → refus %s, rien de déposé", async (options, code) => {
    const { notifier } = mailWorld();
    await expect(
      notifier.send("mail", NEWS, options as ISendOptions),
    ).rejects.toMatchObject({ code });
    expect(notifier.status().pending + notifier.status().inFlight).toBe(0);
  });
});

describe("Promotionnel — un destinataire, une désinscription possible (#989 D3, D4)", () => {
  it.each([
    ["cc", { ...NEWS, cc: "bob@example.org" }],
    ["bcc", { ...NEWS, bcc: ["bob@example.org"] }],
    ["deux to", { ...NEWS, to: ["ada@example.org", "bob@example.org"] }],
    [
      "deux adresses dans UNE chaîne",
      { ...NEWS, to: "ada@example.org, bob@example.org" },
    ],
  ])(
    "%s → NOTIFICATION_PROMOTIONAL_RECIPIENT, rien de déposé",
    async (_cas, message) => {
      const { notifier, sent } = mailWorld();
      await expect(notifier.send("mail", message, PROMO)).rejects.toMatchObject(
        {
          code: "NOTIFICATION_PROMOTIONAL_RECIPIENT",
        },
      );
      expect(notifier.status().pending + notifier.status().inFlight).toBe(0);
      expect(sent).toHaveLength(0);
    },
  );

  it("un to en liste d'UN élément est accepté", async () => {
    const { notifier, sent } = mailWorld();
    await notifier.send("mail", { ...NEWS, to: ["ada@example.org"] }, PROMO);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("aucune fabrique de lien (clé absente) : refus nommé ; le transactionnel part toujours", async () => {
    const { notifier, sent } = mailWorld(links({ secret: null }));
    await expect(notifier.send("mail", NEWS, PROMO)).rejects.toMatchObject({
      code: "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE",
      message: expect.stringContaining("NF_NOTIFICATION_UNSUBSCRIBE_SECRET"),
    });
    await notifier.send("mail", NEWS);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("notificateur sans fabrique du tout : refus nommé", async () => {
    const { notifier } = mailWorld(null);
    await expect(notifier.send("mail", NEWS, PROMO)).rejects.toMatchObject({
      code: "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE",
    });
  });

  it.each([
    ["un blanc", "mon canal"],
    ["un saut de ligne", "mail\nsms"],
    ["vide", ""],
    ["33 caractères", "c".repeat(33)],
  ])(
    "nom de canal avec %s : NOTIFICATION_INVALID_CHANNEL à l'inscription (il entre dans la clé du registre)",
    (_cas, name) => {
      const { notifier } = mailWorld();
      expect(() =>
        notifier.registerChannel(new MemoryChannel<{ body: string }>(name)),
      ).toThrow(
        expect.objectContaining({ code: "NOTIFICATION_INVALID_CHANNEL" }),
      );
    },
  );

  it("destinataire de plus de 254 caractères : NOTIFICATION_PROMOTIONAL_RECIPIENT, rien de déposé", async () => {
    const { notifier, sent } = mailWorld();
    await expect(
      notifier.send("mail", { ...NEWS, to: `${"a".repeat(250)}@x.org` }, PROMO),
    ).rejects.toMatchObject({ code: "NOTIFICATION_PROMOTIONAL_RECIPIENT" });
    expect(notifier.status().pending + notifier.status().inFlight).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("canal sans destinataire identifiable : NOTIFICATION_PROMOTIONAL_UNSUPPORTED", async () => {
    const { notifier } = mailWorld();
    notifier.registerChannel(new MemoryChannel<{ body: string }>("sms"));
    await expect(
      notifier.send("sms", { body: "Soldes !" }, PROMO),
    ).rejects.toMatchObject({ code: "NOTIFICATION_PROMOTIONAL_UNSUPPORTED" });
  });

  it("notification routée : un canal sans promotionnel refuse TOUT, avant le premier dépôt", async () => {
    const { notifier, sent } = mailWorld();
    notifier.registerChannel(new MemoryChannel<{ body: string }>("sms"));
    await expect(
      notifier.notify(
        { mail: NEWS, sms: { body: "Soldes !" } } as never,
        PROMO,
      ),
    ).rejects.toMatchObject({ code: "NOTIFICATION_PROMOTIONAL_UNSUPPORTED" });
    expect(notifier.status().pending + notifier.status().inFlight).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("un appelant qui pose lui-même « unsubscribe » est refusé, quelle que soit la nature", async () => {
    const { notifier } = mailWorld();
    const forged = { ...NEWS, unsubscribe: "https://evil.test/x" };
    for (const options of [undefined, PROMO]) {
      await expect(
        notifier.send("mail", forged, options),
      ).rejects.toMatchObject({
        code: "NOTIFICATION_MAIL_INVALID",
        context: { field: "unsubscribe" },
      });
    }
  });
});

describe("Promotionnel — lien visible dans le corps (#989 D9)", () => {
  it("absent du texte et du HTML : envoyé, avec un WARNING", async () => {
    const { notifier, sent, logs } = mailWorld();
    await notifier.send("mail", NEWS, PROMO);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(
      logs.some(
        ([severity, line]) =>
          severity === "WARNING" &&
          line.includes("sans lien de désinscription"),
      ),
    ).toBe(true);
  });

  it("présent dans le corps : aucun WARNING", async () => {
    const l = links();
    const { notifier, sent, logs } = mailWorld(l);
    const link = l.url("mail", "ada@example.org", "newsletter", null);
    await notifier.send(
      "mail",
      { ...NEWS, html: `<p><a href="${link}">Se désinscrire</a></p>` },
      PROMO,
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(logs.filter(([severity]) => severity === "WARNING")).toEqual([]);
  });

  it("transactionnel sans lien : aucun WARNING", async () => {
    const { notifier, sent, logs } = mailWorld();
    await notifier.send("mail", NEWS);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(logs).toEqual([]);
  });
});

let templates = "";

beforeAll(async () => {
  templates = await mkdtemp(path.join(tmpdir(), "nf-notif-unsub-"));
  const dir = path.join(templates, "nodefony", "notifications", "news");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "en.subject.eta"), "News");
  await writeFile(
    path.join(dir, "en.text.eta"),
    "Hello.\nUnsubscribe: <%= unsubscribeUrl %>",
  );
});

afterAll(async () => {
  await rm(templates, { recursive: true, force: true });
});

/**
 * Rangement « en base » du banc : boîte d'envoi et registre des désinscriptions
 * en mémoire, enregistrés sous un nom qui n'est pas `memory` — ce que fera un
 * module d'ORM. Le registre ouvert par le dernier service est gardé ici.
 */
let unitDb: MemoryUnsubscribeStore | null = null;
registerDeliveryOutbox("unit-db", () => new MemoryDeliveryOutbox());
registerUnsubscribeStore(
  "unit-db",
  () => (unitDb = new MemoryUnsubscribeStore()),
);

/**
 * Service monté sur un faux kernel (module `demo` porteur du gabarit `news`),
 * canal courriel réel sur transport factice, rangement `unit-db` par défaut.
 */
function buildService(options: Record<string, unknown>) {
  const container = new Container();
  const handlers: Record<string, () => void> = {};
  container.set("kernel", {
    container,
    environment: "test",
    once(event: string, cb: () => void) {
      handlers[event] = cb;
    },
    getModules: () => ({}),
    getModule: (name: string) =>
      name === "demo" ? { path: templates } : undefined,
    registerStoreResolution() {},
  });
  const module = {
    container,
    notificationsCenter: false,
    options: { store: "unit-db", publicUrl: PUBLIC, ...options },
  } as unknown as Module;
  const svc = new NotificationService(module);
  const sent: IMailEnvelope[] = [];
  svc.registerChannel(
    new MailChannel({
      from: "App <noreply@example.org>",
      transport: () =>
        Promise.resolve({
          sendMail: (envelope: IMailEnvelope) => {
            sent.push(envelope);
            return Promise.resolve({});
          },
        }),
      log: () => {},
    }),
  );
  handlers["onBoot"]?.();
  return { svc, sent };
}

describe("NotificationService.sendTemplate promotionnel — unsubscribeUrl offert au gabarit (#989 D9)", () => {
  it("le corps porte un lien valide pour le destinataire et le sujet ; l'en-tête aussi", async () => {
    const { svc, sent } = buildService({ unsubscribe: { secret: SECRET } });
    await svc.sendTemplate(
      "mail",
      "demo:news",
      { to: "Ada <ada@example.org>" },
      { locale: "en", ...PROMO },
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const l = links();
    const inBody = /Unsubscribe: (\S+)/.exec(sent[0]?.text ?? "")?.[1] ?? "";
    const inHeader =
      /<([^>]+)>/.exec(sent[0]?.headers?.["List-Unsubscribe"] ?? "")?.[1] ?? "";
    // Le corps est rendu avant le dépôt : son lien ne porte pas de message.
    for (const [url, messageId] of [
      [inBody, null],
      [inHeader, expect.any(String)],
    ] as const) {
      expect(l.open(url.slice(l.prefix?.length))).toEqual({
        channel: "mail",
        recipient: "ada@example.org",
        topic: "newsletter",
        messageId,
      });
    }
  });

  it("data.unsubscribeUrl posé par l'appelant : refus nommé, rien de composé ni déposé", async () => {
    const { svc, sent } = buildService({ unsubscribe: { secret: SECRET } });
    await expect(
      svc.sendTemplate(
        "mail",
        "demo:news",
        { to: "ada@example.org" },
        { ...PROMO, data: { unsubscribeUrl: "https://evil.test" } },
      ),
    ).rejects.toMatchObject({ code: "NOTIFICATION_TEMPLATE_INVALID" });
    expect(svc.status().pending + svc.status().inFlight).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("promotionnel impossible (cc) : refusé AVANT de rendre le gabarit", async () => {
    const { svc } = buildService({ unsubscribe: { secret: SECRET } });
    await expect(
      svc.sendTemplate(
        "mail",
        "demo:absent",
        { to: "ada@example.org", cc: "bob@example.org" },
        PROMO,
      ),
    ).rejects.toMatchObject({ code: "NOTIFICATION_PROMOTIONAL_RECIPIENT" });
  });
});

describe("NotificationService — configuration et lien public", () => {
  it("unsubscribeUrl : adresse normalisée, sujet par défaut, refus nommés", () => {
    const { svc } = buildService({ unsubscribe: { secret: SECRET } });
    const url = svc.unsubscribeUrl("Ada <ADA@example.org>");
    const l = links();
    expect(l.open(url.slice(l.prefix?.length))).toEqual({
      channel: "mail",
      recipient: "ada@example.org",
      topic: "default",
      messageId: null,
    });
    expect(() => svc.unsubscribeUrl("a@x.org, b@y.org")).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_PROMOTIONAL_RECIPIENT" }),
    );
    expect(() => svc.unsubscribeUrl("ada@example.org", "a b")).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_INVALID_TOPIC" }),
    );
  });

  it("sans clé : unsubscribeUrl lève UNSUBSCRIBE_UNAVAILABLE, et le démarrage n'est pas bloqué", () => {
    const { svc } = buildService({});
    expect(() => svc.unsubscribeUrl("ada@example.org")).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE" }),
    );
  });

  it("le schéma refuse une clé trop courte, un chemin à « / » final, un mailto qui n'est pas une adresse", async () => {
    const { notificationConfigSchema } =
      await import("../nodefony/config/config");
    for (const unsubscribe of [
      { secret: "trop-courte" },
      { path: "/notification/unsubscribe/" },
      { path: "notification" },
      { path: "/a?b=1" },
      { mailto: "Désinscription <x@example.org>" },
    ]) {
      expect(
        notificationConfigSchema.safeParse({ unsubscribe }).success,
        JSON.stringify(unsubscribe),
      ).toBe(false);
    }
    expect(notificationConfigSchema.parse({}).unsubscribe).toEqual({
      secret: null,
      path: "/notification/unsubscribe",
      mailto: null,
    });
  });
});

describe("Registre des désinscriptions — un désinscrit ne reçoit plus de publicité (#989 D5)", () => {
  const ADA = "ada@example.org";

  it("désinscrit du sujet : promotionnel refusé et nommé, rien de déposé ; un autre sujet part", async () => {
    const { notifier, sent, unsubscribes } = mailWorld();
    await unsubscribes?.add(refusal());
    await expect(notifier.send("mail", NEWS, PROMO)).rejects.toMatchObject({
      code: "NOTIFICATION_RECIPIENT_UNSUBSCRIBED",
      context: { channel: "mail", topic: "newsletter" },
    });
    expect(notifier.status().pending + notifier.status().inFlight).toBe(0);
    await notifier.send("mail", NEWS, {
      purpose: "promotional",
      topic: "promo",
    });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("désinscrit de TOUT (« * ») : chaque sujet promotionnel du canal est refusé, le service part", async () => {
    const { notifier, sent, unsubscribes } = mailWorld();
    await unsubscribes?.add(
      refusal({ topic: UNSUBSCRIBE_ALL_TOPICS, source: "page" }),
    );
    for (const topic of ["newsletter", "promo", "default"]) {
      await expect(
        notifier.send("mail", NEWS, { purpose: "promotional", topic }),
      ).rejects.toMatchObject({
        code: "NOTIFICATION_RECIPIENT_UNSUBSCRIBED",
        context: { channel: "mail", topic },
      });
    }
    await notifier.send("mail", NEWS);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("un refus sur un AUTRE canal ne bloque pas le courriel (D10)", async () => {
    const { notifier, sent, unsubscribes } = mailWorld();
    await unsubscribes?.add(refusal({ channel: "sms" }));
    await notifier.send("mail", NEWS, PROMO);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("désinscrit : un message de SERVICE part toujours", async () => {
    const { notifier, sent, unsubscribes } = mailWorld();
    await unsubscribes?.add(refusal());
    await unsubscribes?.add(refusal({ topic: "default" }));
    await notifier.send("mail", NEWS);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.headers?.["List-Unsubscribe"]).toBeUndefined();
  });

  it("la clé du registre est l'adresse NORMALISÉE par le canal (Ada <Ada@Example.org> → ada@example.org)", async () => {
    const { notifier, unsubscribes } = mailWorld();
    await unsubscribes?.add(refusal());
    await expect(
      notifier.send("mail", { ...NEWS, to: "ADA@EXAMPLE.ORG" }, PROMO),
    ).rejects.toMatchObject({ code: "NOTIFICATION_RECIPIENT_UNSUBSCRIBED" });
  });

  it("le refus ne nomme pas le destinataire : une adresse ne part pas au journal", async () => {
    const { notifier, unsubscribes } = mailWorld();
    await unsubscribes?.add(refusal());
    const error: unknown = await notifier
      .send("mail", NEWS, PROMO)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(JSON.stringify(error) + String(error)).not.toMatch(/ada@|lovelace/i);
  });

  it("notification routée : un destinataire désinscrit refuse TOUT, avant le premier dépôt", async () => {
    const { notifier, sent, unsubscribes } = mailWorld();
    await unsubscribes?.add(refusal());
    await expect(
      notifier.notify({ mail: NEWS } as never, PROMO),
    ).rejects.toMatchObject({
      code: "NOTIFICATION_RECIPIENT_UNSUBSCRIBED",
    });
    expect(notifier.status().pending + notifier.status().inFlight).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("sans registre (sans base) : promotionnel refusé, la cause dite ; le service part (ADR-0031 N8)", async () => {
    const { notifier, sent } = mailWorld(links(), null);
    expect(notifier.status().unsubscribes).toBe(false);
    await expect(notifier.send("mail", NEWS, PROMO)).rejects.toMatchObject({
      code: "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE",
      message: expect.stringContaining("aucune base"),
    });
    expect(() => notifier.unsubscribeLinkFor("mail", NEWS)).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE" }),
    );
    await notifier.send("mail", NEWS);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("registre qui ne répond pas : promotionnel refusé, rien de déposé — dans le doute, on n'écrit pas", async () => {
    const down: IUnsubscribeStore = {
      add: () => Promise.reject(new Error("base injoignable")),
      has: () => Promise.reject(new Error("base injoignable")),
      get: () => Promise.reject(new Error("base injoignable")),
      remove: () => Promise.reject(new Error("base injoignable")),
      count: () => Promise.reject(new Error("base injoignable")),
    };
    const { notifier, sent } = mailWorld(links(), down);
    expect(notifier.status().unsubscribes).toBe(true);
    await expect(notifier.send("mail", NEWS, PROMO)).rejects.toThrow(
      "base injoignable",
    );
    expect(notifier.status().pending + notifier.status().inFlight).toBe(0);
    await notifier.send("mail", NEWS);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });
});

describe("NotificationService — registre des désinscriptions du rangement (#989 D5)", () => {
  it("rangement en base : le registre est ouvert, un refus enregistré bloque sendTemplate promotionnel", async () => {
    const { svc, sent } = buildService({ unsubscribe: { secret: SECRET } });
    expect(svc.status().unsubscribes).toBe(true);
    await unitDb?.add(refusal());
    await expect(
      svc.sendTemplate(
        "mail",
        "demo:news",
        { to: "Ada <ada@example.org>" },
        { locale: "en", ...PROMO },
      ),
    ).rejects.toMatchObject({ code: "NOTIFICATION_RECIPIENT_UNSUBSCRIBED" });
    expect(sent).toHaveLength(0);
  });

  it("store memory avec la clé posée : WARNING au démarrage, promotionnel refusé avant composition, démarrage non bloqué", async () => {
    const log = vi.spyOn(NotificationService.prototype, "log");
    try {
      const { svc } = buildService({
        store: "memory",
        unsubscribe: { secret: SECRET },
      });
      expect(svc.status().unsubscribes).toBe(false);
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining("messages promotionnels refusés"),
        "WARNING",
      );
      await expect(
        svc.sendTemplate(
          "mail",
          "demo:news",
          { to: "ada@example.org" },
          { locale: "en", ...PROMO },
        ),
      ).rejects.toMatchObject({ code: "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE" });
    } finally {
      log.mockRestore();
    }
  });

  it("notifications.unsubscribes : un refus posé par l'application bloque la publicité, son retrait la rétablit", async () => {
    const { svc, sent } = buildService({ unsubscribe: { secret: SECRET } });
    const promo = () =>
      svc.sendTemplate(
        "mail",
        "demo:news",
        { to: "ada@example.org" },
        { locale: "en", ...PROMO },
      );
    // Adresse écrite autrement qu'à l'envoi : la clé est la forme normalisée.
    expect(
      await svc.unsubscribes.add("Ada <ADA@Example.org>", "newsletter"),
    ).toBe(true);
    expect(await svc.unsubscribes.add("ada@example.org", "newsletter")).toBe(
      false,
    );
    expect(
      await unitDb?.get("mail", "ada@example.org", "newsletter"),
    ).toMatchObject({ source: "api", messageId: null });
    expect(await svc.unsubscribes.has("ada@example.org", "newsletter")).toBe(
      true,
    );
    await expect(promo()).rejects.toMatchObject({
      code: "NOTIFICATION_RECIPIENT_UNSUBSCRIBED",
    });

    expect(await svc.unsubscribes.remove("ada@example.org", "newsletter")).toBe(
      true,
    );
    expect(await svc.unsubscribes.has("ada@example.org", "newsletter")).toBe(
      false,
    );
    await promo();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("notifications.unsubscribes : « * » refuse tout, et retirer un sujet ne retire pas « * »", async () => {
    const { svc } = buildService({ unsubscribe: { secret: SECRET } });
    await svc.unsubscribes.add("ada@example.org", UNSUBSCRIBE_ALL_TOPICS);
    expect(await svc.unsubscribes.has("ada@example.org", "newsletter")).toBe(
      true,
    );
    expect(await svc.unsubscribes.has("ada@example.org")).toBe(true);
    expect(await svc.unsubscribes.remove("ada@example.org", "newsletter")).toBe(
      false,
    );
    expect(await svc.unsubscribes.has("ada@example.org", "newsletter")).toBe(
      true,
    );
    expect(
      await svc.unsubscribes.remove("ada@example.org", UNSUBSCRIBE_ALL_TOPICS),
    ).toBe(true);
    expect(await svc.unsubscribes.has("ada@example.org", "newsletter")).toBe(
      false,
    );
  });

  it("notifications.unsubscribes : adresse, sujet et base absente sont refusés en le nommant", async () => {
    const { svc } = buildService({ unsubscribe: { secret: SECRET } });
    await expect(
      svc.unsubscribes.add("a@example.org, b@example.org"),
    ).rejects.toMatchObject({ code: "NOTIFICATION_PROMOTIONAL_RECIPIENT" });
    await expect(
      svc.unsubscribes.has("ada@example.org", "lettre d'été"),
    ).rejects.toMatchObject({ code: "NOTIFICATION_INVALID_TOPIC" });
    const memory = buildService({ store: "memory" }).svc;
    await expect(
      memory.unsubscribes.remove("ada@example.org"),
    ).rejects.toMatchObject({ code: "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE" });
  });

  it("notifications.unsubscribes avant le démarrage : NOTIFICATION_NOT_STARTED, pas « aucune base »", async () => {
    const notifier = new Notifier({
      maxQueue: 1,
      maxConcurrent: 1,
      maxRetries: 0,
      instanceId: "avant",
      leaseMs: 120_000,
      sweepIntervalMs: 60_000,
      now: Date.now,
      schedule: () => () => {},
      newMessageId: () => "id",
      log: () => {},
    });
    await expect(
      new NotificationUnsubscribes(notifier).has("ada@example.org"),
    ).rejects.toMatchObject({ code: "NOTIFICATION_NOT_STARTED" });
  });

  it("store memory SANS clé : aucun avertissement — l'application n'envoie pas de promotionnel", () => {
    const log = vi.spyOn(NotificationService.prototype, "log");
    try {
      buildService({ store: "memory" });
      expect(
        log.mock.calls.some(([message]) =>
          String(message).includes("promotionnels refusés"),
        ),
      ).toBe(false);
    } finally {
      log.mockRestore();
    }
  });
});

/** Le jeton d'un lien : ce qui suit le préfixe de la route. */
function tokenOf(url: string): string {
  return url.slice(url.lastIndexOf("/") + 1);
}

describe("Route de désinscription — lecture du corps (#989 D6, D11, D13)", () => {
  it.each([
    ["List-Unsubscribe=One-Click décodé", { "List-Unsubscribe": "One-Click" }],
    ["corps vide (objet)", {}],
    ["corps absent", undefined],
    ["texte brut", "List-Unsubscribe=One-Click"],
    ["octets non décodés", new Uint8Array([1, 2, 3])],
  ])("%s → clic en un geste, ce sujet", (_label, body) => {
    expect(readUnsubscribeRequest(body)).toEqual({
      source: "one-click",
      allTopics: false,
    });
  });

  it("scope=topic → page, ce sujet ; scope=all → page, tous les sujets", () => {
    expect(readUnsubscribeRequest({ scope: "topic" })).toEqual({
      source: "page",
      allTopics: false,
    });
    expect(readUnsubscribeRequest({ scope: "all" })).toEqual({
      source: "page",
      allTopics: true,
    });
  });

  it.each([["autre"], [""], [["all"]], [1]])(
    "scope=%o → illisible (null)",
    (scope) => {
      expect(readUnsubscribeRequest({ scope })).toBeNull();
    },
  );
});

describe("Route de désinscription — décision (#989 D6)", () => {
  /** Service sur base, clé posée, et le jeton d'Ada pour la lettre. */
  function routeWorld(messageId: string | null = null) {
    const world = buildService({ unsubscribe: { secret: SECRET } });
    const token = tokenOf(
      links().url("mail", "ada@example.org", "newsletter", messageId),
    );
    return { ...world, token, deps: unsubscribeDeps(world.svc) };
  }

  it("GET et HEAD : la page propose de confirmer, et RIEN n'est rangé (un analyseur ouvre les liens seul)", async () => {
    const { token, deps } = routeWorld();
    for (const method of ["GET", "HEAD"]) {
      const result = await handleUnsubscribe(method, token, undefined, deps);
      expect(result.state).toBe("confirm");
      expect(result.claim).toMatchObject({
        channel: "mail",
        recipient: "ada@example.org",
        topic: "newsletter",
      });
      expect(UNSUBSCRIBE_STATUS[result.state]).toBe(200);
    }
    expect(await unitDb?.count()).toBe(0);
  });

  it("POST en un clic (RFC 8058) : refus rangé, source one-click, message du jeton — puis le promotionnel est refusé, le service part", async () => {
    const { svc, sent, token, deps } = routeWorld("m-42");
    const result = await handleUnsubscribe(
      "POST",
      token,
      { "List-Unsubscribe": "One-Click" },
      deps,
    );
    expect(result.state).toBe("done");
    expect(UNSUBSCRIBE_STATUS.done).toBe(200);
    expect(
      await unitDb?.get("mail", "ada@example.org", "newsletter"),
    ).toMatchObject({ source: "one-click", messageId: "m-42" });
    await expect(svc.send("mail", NEWS, PROMO)).rejects.toMatchObject({
      code: "NOTIFICATION_RECIPIENT_UNSUBSCRIBED",
    });
    await svc.send("mail", NEWS);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("POST du bouton « ne plus rien recevoir » : sujet « * », source page ; un autre sujet est refusé aussi", async () => {
    const { svc, token, deps } = routeWorld();
    const result = await handleUnsubscribe(
      "POST",
      token,
      { scope: "all" },
      deps,
    );
    expect(result).toMatchObject({ state: "done", allTopics: true });
    expect(
      await unitDb?.get("mail", "ada@example.org", UNSUBSCRIBE_ALL_TOPICS),
    ).toMatchObject({ source: "page", messageId: null });
    await expect(
      svc.send("mail", NEWS, { purpose: "promotional", topic: "promotions" }),
    ).rejects.toMatchObject({ code: "NOTIFICATION_RECIPIENT_UNSUBSCRIBED" });
  });

  it("POST répété : 200 à chaque fois, un seul refus rangé", async () => {
    const { token, deps } = routeWorld();
    for (let i = 0; i < 2; i++) {
      const result = await handleUnsubscribe("POST", token, {}, deps);
      expect(result.state).toBe("done");
    }
    expect(await unitDb?.count()).toBe(1);
  });

  it("jeton falsifié, scellé par une autre clé, ou vide : 404, rien de rangé, quelle que soit la méthode", async () => {
    const { token, deps } = routeWorld();
    const flipped = `${token.slice(0, -2)}${token.at(-2) === "A" ? "B" : "A"}${token.at(-1) ?? ""}`;
    const foreign = tokenOf(
      links({ secret: "une-autre-cle-de-desinscription-0123456789" }).url(
        "mail",
        "ada@example.org",
        "newsletter",
        null,
      ),
    );
    for (const bad of [flipped, foreign, "", "gcm1.xxx"]) {
      for (const method of ["GET", "POST"]) {
        const result = await handleUnsubscribe(method, bad, {}, deps);
        expect(result.state).toBe("invalid");
        expect(UNSUBSCRIBE_STATUS[result.state]).toBe(404);
      }
    }
    expect(await unitDb?.count()).toBe(0);
  });

  it("POST au formulaire illisible : 400, rien de rangé", async () => {
    const { token, deps } = routeWorld();
    const result = await handleUnsubscribe("POST", token, { scope: "x" }, deps);
    expect(result.state).toBe("bad-request");
    expect(UNSUBSCRIBE_STATUS[result.state]).toBe(400);
    expect(await unitDb?.count()).toBe(0);
  });

  it("sans registre (store memory) : 503 au GET comme au POST — la page ne promet pas ce qu'elle ne peut tenir", async () => {
    const { svc } = buildService({
      store: "memory",
      unsubscribe: { secret: SECRET },
    });
    const token = tokenOf(svc.unsubscribeUrl("ada@example.org", "newsletter"));
    for (const method of ["GET", "POST"]) {
      const result = await handleUnsubscribe(
        method,
        token,
        {},
        unsubscribeDeps(svc),
      );
      expect(result.state).toBe("unavailable");
      expect(UNSUBSCRIBE_STATUS[result.state]).toBe(503);
    }
  });

  it("registre qui rejette : 503 et l'erreur rendue pour le journal, jamais un 200", async () => {
    const { token, deps } = routeWorld();
    const boom = new Error("base injoignable");
    const failing = { ...deps!, record: () => Promise.reject(boom) };
    const result = await handleUnsubscribe("POST", token, {}, failing);
    expect(result).toMatchObject({
      state: "unavailable",
      error: "base injoignable",
    });
  });

  it("module absent : 404", async () => {
    const { token } = routeWorld();
    const result = await handleUnsubscribe("POST", token, {}, null);
    expect(result.state).toBe("invalid");
  });

  it("le Notifier sans registre refuse d'enregistrer, nommé", async () => {
    const notifier = new Notifier({
      maxQueue: 10,
      maxConcurrent: 1,
      maxRetries: 0,
      instanceId: "i",
      leaseMs: 1000,
      sweepIntervalMs: 100,
      now: () => 0,
      schedule: () => () => {},
      newMessageId: () => "m",
      log: () => {},
    });
    await expect(
      notifier.recordUnsubscribe(
        {
          channel: "mail",
          recipient: "ada@example.org",
          topic: "newsletter",
          messageId: null,
        },
        "page",
        false,
      ),
    ).rejects.toMatchObject({ code: "NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE" });
  });
});

describe("Route de désinscription — page (#989 D6)", () => {
  const base = {
    recipient: "ada@example.org",
    topic: "newsletter",
    allTopics: false,
    nonce: "n0nce",
    appName: "Demo",
  };

  it("confirmation : un formulaire POST vers la MÊME adresse, deux boutons, aucun script", () => {
    const html = renderUnsubscribePage({ ...base, state: "confirm" });
    expect(html).toContain('<form method="post">');
    expect(html).not.toMatch(/action=/);
    expect(html).toContain('name="scope" value="topic"');
    expect(html).toContain('name="scope" value="all"');
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('<style nonce="n0nce">');
    expect(html).toContain("ada@example.org");
    expect(html).toContain("« newsletter »");
  });

  it("toute valeur est échappée (sujet, nom de l'application, nonce)", () => {
    const html = renderUnsubscribePage({
      ...base,
      state: "confirm",
      topic: "a<b",
      appName: `<img src=x onerror="1">`,
      nonce: `"><script>`,
    });
    expect(html).not.toContain("<img");
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("a&lt;b");
  });

  it.each([
    ["done", "Désinscription enregistrée"],
    ["invalid", "Lien invalide"],
    ["unavailable", "momentanément impossible"],
    ["bad-request", "Demande incomprise"],
  ] as const)("état %s : « %s », sans formulaire", (state, title) => {
    const html = renderUnsubscribePage({ ...base, state });
    expect(html).toContain(title);
    expect(html).not.toContain("<form");
  });

  it("refus de tout : la page le dit", () => {
    const html = renderUnsubscribePage({
      ...base,
      state: "done",
      allTopics: true,
    });
    expect(html).toContain("aucun message promotionnel");
  });
});

describe("Route de désinscription — montage", () => {
  it("chemin <path>/{token}, GET HEAD POST, hors pare-feu ; montée une seule fois", () => {
    const module = { name: "notification", log() {} } as unknown as Module;
    mountUnsubscribeRoute(module, "/notification/unsubscribe");
    mountUnsubscribeRoute(module, "/notification/unsubscribe");
    const routes = Router.getRoutesForController(UnsubscribeController);
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({
      name: UNSUBSCRIBE_ROUTE,
      path: "/notification/unsubscribe/{token}",
      bypassFirewall: true,
    });
    expect(routes[0]?.requirements?.methods).toEqual(["GET", "HEAD", "POST"]);
  });
});

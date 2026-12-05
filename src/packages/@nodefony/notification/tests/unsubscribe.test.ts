import { Buffer } from "node:buffer";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Container, type Module } from "nodefony";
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

const NEWS = {
  to: "Ada Lovelace <Ada@Example.org>",
  subject: "Les nouveautés",
  text: "Rien de neuf.",
} satisfies IMailMessage;

/** Canal courriel réel, transport factice qui garde les enveloppes. */
function mailWorld(withLinks: UnsubscribeLinks | null = links()) {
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
          unsubscribeLink: (recipient: string, topic: string) => ({
            url: withLinks.url(recipient, topic),
            prefix: withLinks.prefix ?? "",
            topic,
          }),
        }),
  };
  const notifier = new Notifier(options);
  notifier.registerChannel(mail);
  notifier.start(null);
  return { notifier, sent, logs, mail };
}

describe("Jeton de désinscription — chiffré, authentifié, sans base (#989 D4)", () => {
  it("ouvre ce qu'il a scellé : destinataire et sujet", () => {
    const l = links();
    const url = l.url("ada@example.org", "newsletter");
    expect(url.startsWith(`${PUBLIC}/notification/unsubscribe/gcm1.`)).toBe(
      true,
    );
    const token = url.slice(l.prefix?.length ?? 0);
    expect(l.open(token)).toEqual({
      recipient: "ada@example.org",
      topic: "newsletter",
    });
  });

  it("opaque : ni l'adresse ni le sujet dans le lien, même en base64", () => {
    const url = links().url("ada@example.org", "newsletter");
    for (const clear of ["ada@example.org", "newsletter"]) {
      expect(url).not.toContain(clear);
      expect(url).not.toContain(Buffer.from(clear).toString("base64url"));
    }
  });

  it("infalsifiable : un octet changé, une autre clé, un jeton fabriqué → null", () => {
    const l = links();
    const token = l.url("ada@example.org", "default").slice(l.prefix?.length);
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
      expect(() => l.url("ada@example.org", "default")).toThrow(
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

  it("promotionnel : List-Unsubscribe et List-Unsubscribe-Post, jeton du destinataire normalisé et du sujet", async () => {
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
      recipient: "ada@example.org",
      topic: "newsletter",
    });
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
    const link = l.url("ada@example.org", "newsletter");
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
 * Service monté sur un faux kernel (module `demo` porteur du gabarit `news`),
 * canal courriel réel sur transport factice.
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
    options: { store: "memory", publicUrl: PUBLIC, ...options },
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
    for (const url of [inBody, inHeader]) {
      expect(l.open(url.slice(l.prefix?.length))).toEqual({
        recipient: "ada@example.org",
        topic: "newsletter",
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
      recipient: "ada@example.org",
      topic: "default",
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

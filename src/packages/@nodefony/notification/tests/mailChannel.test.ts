import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { DeliveryOutcome } from "nodefony";
import {
  MailChannel,
  Notifier,
  NotificationError,
  type IMailEnvelope,
  type IMailMessage,
  type IMailTransport,
  type INotifierOptions,
} from "../index";
import {
  checkMailMessage,
  classifyMailError,
  mailMessageId,
  readMailConnection,
} from "../nodefony/src/channels/MailChannel";
import { defineNotificationConfig } from "../nodefony/config/defineModuleConfig";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Faux transport : compte les fabrications et garde les enveloppes reçues. */
function fakeTransport(verdicts: Array<"ok" | Error> = []) {
  const sent: IMailEnvelope[] = [];
  let built = 0;
  const factory = (): Promise<IMailTransport> => {
    built += 1;
    return Promise.resolve({
      sendMail: (envelope: IMailEnvelope) => {
        sent.push(envelope);
        const next = verdicts.shift() ?? "ok";
        return next === "ok" ? Promise.resolve({}) : Promise.reject(next);
      },
    });
  };
  return {
    factory,
    sent,
    get built() {
      return built;
    },
  };
}

const logs: string[] = [];
function channel(
  transport: () => Promise<IMailTransport>,
  from: string | null = "App <noreply@example.org>",
): MailChannel {
  return new MailChannel({
    from,
    transport,
    log: (message) => logs.push(message),
  });
}

const WELCOME = {
  to: "ada@example.org",
  subject: "Bienvenue",
  text: "Votre compte est ouvert.",
} satisfies IMailMessage;

function delivery(messageId: string, attempt = 0) {
  return { messageId, attempt, lastAttempt: false };
}

/** Un notificateur réel, sans base, horloge réelle. */
function notifier(): Notifier {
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
    newMessageId: () => "id-1",
    log: () => {},
  };
  return new Notifier(options);
}

/** Les fichiers TypeScript du paquet hors tests. */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    if (entry.name === "tests") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(full));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("Canal courriel — chargement paresseux de nodemailer", () => {
  it("le transport n'est fabriqué qu'au premier envoi, et une seule fois", async () => {
    const t = fakeTransport();
    const mail = channel(t.factory);
    mail.validate(WELCOME);
    expect(t.built).toBe(0);
    await mail.deliver(WELCOME, delivery("a"));
    await mail.deliver(WELCOME, delivery("b"));
    expect(t.built).toBe(1);
    expect(t.sent).toHaveLength(2);
  });

  it("aucun fichier du paquet n'importe nodemailer statiquement ; un seul l'importe à la demande", () => {
    // `import … from`, `export … from` (hors `import type`) et `import "…"` nu.
    const staticImport =
      /^\s*(?:import\s+|(?:import|export)\s+(?!type\b)[^;]*?from\s+)["']nodemailer(?:\/[^"']*)?["']/m;
    const lazy: string[] = [];
    for (const file of sources(ROOT)) {
      const text = readFileSync(file, "utf8");
      expect(staticImport.test(text), path.relative(ROOT, file)).toBe(false);
      if (text.includes('import("nodemailer")')) {
        lazy.push(path.relative(ROOT, file));
      }
    }
    expect(lazy).toEqual([
      path.join("nodefony", "src", "channels", "MailChannel.ts"),
    ]);
  });

  it("une fabrique en échec rend « retry » et sera retentée", async () => {
    let calls = 0;
    const mail = channel(() => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error("module absent"))
        : fakeTransport().factory();
    });
    expect(await mail.deliver(WELCOME, delivery("a"))).toBe("retry");
    expect(await mail.deliver(WELCOME, delivery("a", 1))).toBe("sent");
    expect(calls).toBe(2);
  });
});

describe("Canal courriel — Message-ID dérivé de l'identifiant stable", () => {
  it("le même Message-ID à chaque essai, sur le domaine de l'expéditeur", async () => {
    const transient = Object.assign(new Error("450"), {
      responseCode: 450,
      permanent: false,
    });
    const t = fakeTransport([transient, "ok"]);
    const mail = channel(t.factory);
    expect(await mail.deliver(WELCOME, delivery("m-42", 0))).toBe("retry");
    expect(await mail.deliver(WELCOME, delivery("m-42", 1))).toBe("sent");
    expect(t.sent.map((e) => e.messageId)).toEqual([
      "<m-42@example.org>",
      "<m-42@example.org>",
    ]);
  });

  it("l'expéditeur du message prime sur celui de la configuration", async () => {
    const t = fakeTransport();
    await channel(t.factory).deliver(
      { ...WELCOME, from: "Support <help@support.example.net>" },
      delivery("x"),
    );
    expect(t.sent[0]?.from).toBe("Support <help@support.example.net>");
    expect(mailMessageId("x", "help@support.example.net")).toBe(
      "<x@support.example.net>",
    );
  });
});

describe("Canal courriel — injection d'en-tête refusée (S-notif-16)", () => {
  const cases: Array<[string, Partial<IMailMessage>]> = [
    ["subject", { subject: "Bonjour\r\nBcc: victime@example.org" }],
    ["subject", { subject: "Bonjour\nBcc: victime@example.org" }],
    ["subject", { subject: "Bonjour\rBcc: victime@example.org" }],
    ["to", { to: "ada@example.org\r\nBcc: victime@example.org" }],
    ["to", { to: ["ada@example.org", "b@example.org\nBcc: x@y.z"] }],
    ["cc", { cc: "c@example.org\r\nBcc: x@y.z" }],
    ["bcc", { bcc: ["d@example.org\r\nX-Evil: 1"] }],
    ["replyTo", { replyTo: "r@example.org\r\nBcc: x@y.z" }],
    ["from", { from: "Ada <ada@example.org>\r\nBcc: x@y.z" }],
  ];

  it.each(cases)(
    "au dépôt : %s avec une fin de ligne → refus nommé, rien de déposé, nodemailer jamais chargé",
    async (field, patch) => {
      const t = fakeTransport();
      const n = notifier();
      n.registerChannel(channel(t.factory));
      n.start(null);
      const attempt = n.send("mail", { ...WELCOME, ...patch });
      await expect(attempt).rejects.toBeInstanceOf(NotificationError);
      await expect(attempt).rejects.toMatchObject({
        code: "NOTIFICATION_MAIL_HEADER_INJECTION",
        context: { field },
      });
      expect(n.status().pending).toBe(0);
      expect(t.built).toBe(0);
      await n.stop();
    },
  );

  it("à l'essai (message relu en base) : refusé, jamais remis au transport", async () => {
    const t = fakeTransport();
    const outcome = await channel(t.factory).deliver(
      { ...WELCOME, subject: "x\r\nBcc: victime@example.org" },
      delivery("relu"),
    );
    expect(outcome).toBe("failed");
    expect(t.sent).toHaveLength(0);
    expect(t.built).toBe(0);
  });

  it("le corps peut porter des fins de ligne : seul l'en-tête les refuse", async () => {
    const t = fakeTransport();
    const outcome = await channel(t.factory).deliver(
      { ...WELCOME, text: "ligne 1\r\nligne 2" },
      delivery("corps"),
    );
    expect(outcome).toBe("sent");
  });
});

describe("Canal courriel — message malformé refusé au dépôt", () => {
  const cases: Array<[string, unknown]> = [
    ["to", { subject: "s", text: "t" }],
    ["to", { to: [], subject: "s", text: "t" }],
    ["subject", { to: "a@example.org", text: "t" }],
    ["text/html", { to: "a@example.org", subject: "s" }],
    ["html", { to: "a@example.org", subject: "s", html: 42 }],
  ];
  it.each(cases)("champ %s", (field, message) => {
    expect(() => checkMailMessage(message, "noreply@example.org")).toThrow(
      expect.objectContaining({
        code: "NOTIFICATION_MAIL_INVALID",
        context: { field },
      }),
    );
  });

  it("sans expéditeur ni notification.mail.from : refus qui nomme la configuration", () => {
    const mail = channel(fakeTransport().factory, null);
    expect(() => mail.validate(WELCOME)).toThrow(/notification\.mail\.from/);
  });
});

describe("Canal courriel — verdict d'un échec (docs nodemailer, errors.md)", () => {
  const cases: Array<[string, unknown, DeliveryOutcome]> = [
    [
      "550 refusé pour de bon",
      { responseCode: 550, permanent: true },
      "failed",
    ],
    ["450 différé", { responseCode: 450, permanent: false }, "retry"],
    ["503 mauvaise séquence", { responseCode: 503, permanent: false }, "retry"],
    ["connexion coupée", { code: "ECONNECTION" }, "retry"],
    ["délai dépassé", { code: "ETIMEDOUT" }, "retry"],
    ["DNS", { code: "EDNS" }, "retry"],
    ["socket", { code: "ESOCKET" }, "retry"],
    [
      "identifiants refusés",
      { code: "EAUTH", responseCode: 535, permanent: true },
      "failed",
    ],
    ["TLS", { code: "ETLS" }, "failed"],
    ["annulation", { code: "EABORT" }, "failed"],
    ["erreur nue", new Error("?"), "failed"],
    ["rejet non objet", "boom", "failed"],
  ];
  it.each(cases)("%s → %s", (_label, error, expected) => {
    expect(classifyMailError(error)).toBe(expected);
  });

  it("le journal d'un échec ne porte ni adresse ni texte du serveur (S-notif-20)", async () => {
    logs.length = 0;
    const refused = Object.assign(
      new Error("Recipient command failed: 550 <ada@example.org> unknown"),
      {
        code: "EENVELOPE",
        responseCode: 550,
        permanent: true,
        command: "RCPT TO",
      },
    );
    await channel(fakeTransport([refused]).factory).deliver(
      WELCOME,
      delivery("j"),
    );
    expect(logs.join("\n")).toContain("EENVELOPE 550");
    expect(logs.join("\n")).not.toContain("ada@example.org");
  });
});

describe("Canal courriel — destinataires écartés d'un envoi accepté", () => {
  it("envoyé, avec un avertissement qui dit combien, jamais les adresses", async () => {
    logs.length = 0;
    const mail = new MailChannel({
      from: "app@exemple.fr",
      transport: () =>
        Promise.resolve({
          sendMail: () =>
            Promise.resolve({
              accepted: ["lea@exemple.fr"],
              rejected: ["perdu@exemple.fr", "pas-une-adresse"],
            }),
          close: () => {},
        }),
      log: (message, severity) => logs.push(`${severity} ${message}`),
    });
    const outcome = await mail.deliver(WELCOME, delivery("m-ecarte"));
    expect(outcome).toBe("sent");
    const warnings = logs.filter((line) => line.startsWith("WARNING"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("2 destinataires écartés");
    expect(logs.join("\n")).not.toMatch(/perdu|pas-une-adresse/);
  });
});

describe("Canal courriel — URL de connexion", () => {
  it("retire les options qui journaliseraient le contenu ou changeraient de transport", () => {
    const c = readMailConnection(
      "smtps://user:s3cret@smtp.example.org:465/?pool=true&debug=true&logger=true&sendmail=true&disableFileAccess=false",
    );
    expect(c.removed.map((r) => r.split(" ")[0])).toEqual([
      "debug",
      "logger",
      "sendmail",
      "disableFileAccess",
    ]);
    expect(new URL(c.href).searchParams.get("pool")).toBe("true");
    expect(c.display).toBe("smtps://smtp.example.org:465");
    expect(c.display).not.toContain("s3cret");
  });

  it("la configuration n'accepte que smtp:// ou smtps://, et n'a pas d'URL par défaut", () => {
    expect(defineNotificationConfig({}).mail).toEqual({
      url: null,
      from: null,
      attachments: {
        maxInlineBytes: 256 * 1024,
        maxTotalBytes: 13 * 1024 * 1024,
        maxCount: 20,
        root: null,
      },
      dkim: { domain: null, selector: null, privateKey: null },
    });
    expect(() =>
      defineNotificationConfig({
        mail: { attachments: { maxInlineBytes: 2, maxTotalBytes: 1 } },
      }),
    ).toThrow(/maxInlineBytes ne peut dépasser maxTotalBytes/);
    expect(() =>
      defineNotificationConfig({
        // Clé inconnue : refusée au démarrage, pas retirée en silence.
        mail: { attachments: { maxBytes: 1 } },
      }),
    ).toThrow(/maxBytes/);
    expect(() =>
      defineNotificationConfig({ mail: { url: "http://smtp.example.org" } }),
    ).toThrow(/smtp:\/\/ ou smtps:\/\//);
    expect(() =>
      defineNotificationConfig({ mail: { url: "smtp://h", form: "x" } }),
    ).toThrow(/form/u);
    // DKIM : la forme se refuse au démarrage, la cohérence (champs ensemble,
    // clé lisible) se constate à l'ouverture du canal sans le refuser.
    expect(() =>
      defineNotificationConfig({ mail: { dkim: { domain: "-x.example" } } }),
    ).toThrow(/nom de domaine/u);
    expect(() =>
      defineNotificationConfig({ mail: { dkim: { selector: "a b" } } }),
    ).toThrow(/sélecteur/u);
    expect(() =>
      defineNotificationConfig({ mail: { dkim: { key: "x" } } }),
    ).toThrow(/key/u);
  });
});

describe("Canal courriel — image intégrée citée deux fois (#1113)", () => {
  const LOGO = {
    filename: "logo.png",
    contentType: "image/png",
    content: "png",
  };

  function watched(t: ReturnType<typeof fakeTransport>) {
    const journal: Array<[string, string]> = [];
    const mail = new MailChannel({
      from: "App <noreply@example.org>",
      transport: t.factory,
      log: (message, severity) => journal.push([severity, message]),
    });
    return { mail, journal };
  }

  it('deux <img src="cid:logo"> : envoyé, et un avertissement nomme logo et le nombre', async () => {
    const t = fakeTransport();
    const { mail, journal } = watched(t);
    const message = {
      ...WELCOME,
      html: '<img src="cid:logo" width="48"><img src="cid:logo" width="256">',
      attachments: [{ ...LOGO, cid: "logo" }],
    } satisfies IMailMessage;
    mail.validate(message);
    expect(journal).toHaveLength(1);
    expect(journal[0]?.[0]).toBe("WARNING");
    expect(journal[0]?.[1]).toContain("« cid:logo » citée 2 fois");
    expect(await mail.deliver(mail.prepare(message), delivery("m-1"))).toBe(
      "sent",
    );
    expect(t.sent).toHaveLength(1);
  });

  it("une partie par image, chacune citée une fois : aucun avertissement", () => {
    const { mail, journal } = watched(fakeTransport());
    mail.validate({
      ...WELCOME,
      html: '<img src="cid:small"><img src="cid:big">',
      attachments: [
        { ...LOGO, cid: "small" },
        { ...LOGO, cid: "big" },
      ],
    });
    expect(journal).toEqual([]);
  });

  it("schéma en capitales et identifiant encodé en URL (RFC 2392) comptent pour la même partie", () => {
    const { mail, journal } = watched(fakeTransport());
    mail.validate({
      ...WELCOME,
      html: '<img src="CID:logo%40app"><td style="background:url(cid:logo@app)">',
      attachments: [{ ...LOGO, cid: "logo@app" }],
    });
    expect(journal).toHaveLength(1);
    expect(journal[0]?.[1]).toContain("« cid:logo@app » citée 2 fois");
  });
});

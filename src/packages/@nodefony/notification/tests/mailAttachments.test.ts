/**
 * Pièces jointes des courriels (ADR-0031 N13, #1092, scénarios S-notif-31 à 34) :
 * refus au dépôt (D2, D4), forme rangée unique (D3), référence relue à l'envoi
 * par un lecteur (D1), lecteur disque et sa racine.
 *
 * La base est la boîte d'envoi MÉMOIRE du cœur : elle garde le corps SÉRIALISÉ
 * en JSON, comme les cinq moteurs — c'est ce qui rend visible un `Uint8Array`
 * qui deviendrait `{"0":37,…}` au réessai.
 */
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryDeliveryOutbox, type DeliveryOutcome } from "nodefony";
import {
  DiskAttachmentSource,
  MailChannel,
  NOTIFICATION_QUEUE,
  Notifier,
  type IAttachmentLimits,
  type IAttachmentSource,
  type IMailEnvelope,
  type IMailMessage,
  type IMailTransport,
  type INotifierOptions,
} from "../index";
import { checkAttachments } from "../nodefony/src/channels/mailAttachments";
import { isInsideRoot } from "../nodefony/src/attachments/DiskAttachmentSource";
import type { ICodedError } from "nodefony";

const LIMITS: IAttachmentLimits = {
  maxInlineBytes: 256 * 1024,
  maxTotalBytes: 13 * 1024 * 1024,
  maxCount: 20,
};

const INVOICE = {
  to: "ada@example.org",
  subject: "Votre facture 1042",
  text: "Vous trouverez votre facture en pièce jointe.",
} satisfies IMailMessage;

const NO_SOURCES = (): undefined => undefined;

/** Laisse passer les microtâches et les écritures enchaînées. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

/** Transport qui garde chaque enveloppe ; les premiers essais rejettent si demandé. */
function recordingTransport(...failures: Error[]) {
  const sent: IMailEnvelope[] = [];
  const transport: IMailTransport = {
    sendMail(envelope) {
      sent.push(envelope);
      const failure = failures.shift();
      return failure === undefined
        ? Promise.resolve({})
        : Promise.reject(failure);
    },
  };
  return { sent, factory: () => Promise.resolve(transport) };
}

function channel(
  factory: () => Promise<IMailTransport>,
  options: {
    limits?: IAttachmentLimits;
    sources?: readonly IAttachmentSource[];
    logs?: string[];
  } = {},
): MailChannel {
  const byName = new Map((options.sources ?? []).map((s) => [s.name, s]));
  return new MailChannel({
    from: "App <noreply@example.org>",
    attachments: options.limits ?? LIMITS,
    sources: (name) => byName.get(name),
    transport: factory,
    log: (line) => options.logs?.push(line),
  });
}

const delivery = (messageId = "m-1", attempt = 0) => ({
  messageId,
  attempt,
  lastAttempt: false,
});

/** Code de l'erreur levée par `fn`, ou `null`. */
function codeOf(fn: () => void): string | null {
  try {
    fn();
    return null;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error)) return "sans code";
    const coded: ICodedError = error;
    return String(coded.code);
  }
}

describe("pièces jointes — refus au dépôt (N13-D2, D4)", () => {
  const check = (attachments: unknown, limits = LIMITS) =>
    codeOf(() => checkAttachments(attachments, limits, "deposit", NO_SOURCES));
  const piece = (over: Record<string, unknown>) => [
    { filename: "facture.pdf", content: new Uint8Array(4), ...over },
  ];

  it.each([
    [
      "CR/LF dans le nom",
      { filename: "a\r\nBcc: x@evil.test" },
      "NOTIFICATION_MAIL_HEADER_INJECTION",
    ],
    [
      "/ dans le nom",
      { filename: "../etc/passwd" },
      "NOTIFICATION_MAIL_INVALID",
    ],
    [
      "\\ dans le nom",
      { filename: "..\\boot.ini" },
      "NOTIFICATION_MAIL_INVALID",
    ],
    [
      "caractère de contrôle",
      { filename: "a\u0007.pdf" },
      "NOTIFICATION_MAIL_INVALID",
    ],
    ["contrôle C1", { filename: "a\u0085.pdf" }, "NOTIFICATION_MAIL_INVALID"],
    [
      "nom > 255 octets (128 × é)",
      { filename: "é".repeat(128) },
      "NOTIFICATION_MAIL_INVALID",
    ],
    ["nom absent", { filename: undefined }, "NOTIFICATION_MAIL_INVALID"],
    [
      "type sans sous-type",
      { contentType: "pdf" },
      "NOTIFICATION_MAIL_INVALID",
    ],
    [
      "paramètre sans valeur",
      { contentType: "text/plain; charset" },
      "NOTIFICATION_MAIL_INVALID",
    ],
    [
      "type qui injecte un en-tête",
      { contentType: "text/plain\r\nBcc: x@evil.test" },
      "NOTIFICATION_MAIL_INVALID",
    ],
    [
      "guillemet non fermé",
      { contentType: 'text/plain; name="a' },
      "NOTIFICATION_MAIL_INVALID",
    ],
    ["cid avec chevrons", { cid: "<logo>" }, "NOTIFICATION_MAIL_INVALID"],
    ["content d'un autre type", { content: 42 }, "NOTIFICATION_MAIL_INVALID"],
    [
      "content ET source",
      { source: "disk", key: "a.pdf" },
      "NOTIFICATION_MAIL_INVALID",
    ],
    [
      "ni content ni source",
      { content: undefined },
      "NOTIFICATION_MAIL_INVALID",
    ],
    [
      "chemin à lire par le transport",
      { content: undefined, path: "/etc/hosts" },
      "NOTIFICATION_MAIL_INVALID",
    ],
    [
      "lecteur non inscrit",
      { content: undefined, source: "s3", key: "a.pdf" },
      "NOTIFICATION_ATTACHMENT_SOURCE_UNKNOWN",
    ],
  ])("refuse : %s", (_, over, code) => {
    expect(check(piece(over))).toBe(code);
  });

  it.each([
    ["nom accentué de 255 octets", { filename: `${"é".repeat(127)}a` }],
    ["application/pdf", { contentType: "application/pdf" }],
    [
      "invitation de calendrier",
      { contentType: "text/calendar; method=REQUEST" },
    ],
    [
      "paramètre entre guillemets",
      { contentType: 'text/plain; charset="utf-8"' },
    ],
    ["image intégrée", { cid: "logo@app.example.org" }],
    ["texte UTF-8", { content: "Date;Montant\n2026-12-05;42,00 €\n" }],
  ])("accepte : %s", (_, over) => {
    expect(check(piece(over))).toBeNull();
  });

  it("borne les octets EN LIGNE d'un message, toutes pièces confondues", () => {
    const limits = { ...LIMITS, maxInlineBytes: 10 };
    expect(check(piece({ content: new Uint8Array(10) }), limits)).toBeNull();
    expect(check(piece({ content: new Uint8Array(11) }), limits)).toBe(
      "NOTIFICATION_ATTACHMENT_TOO_LARGE",
    );
    const two = [
      { filename: "a.pdf", content: new Uint8Array(6) },
      { filename: "b.pdf", content: "123456" },
    ];
    expect(check(two, limits)).toBe("NOTIFICATION_ATTACHMENT_TOO_LARGE");
  });

  it("borne le nombre de pièces", () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        filename: `p${i}.txt`,
        content: "x",
      }));
    expect(check(many(20))).toBeNull();
    expect(check(many(21))).toBe("NOTIFICATION_ATTACHMENT_TOO_MANY");
  });

  it("le canal refuse au dépôt (validate), typé : la faute remonte à l'appelant", () => {
    const mail = channel(recordingTransport().factory);
    expect(
      codeOf(() =>
        mail.validate({
          ...INVOICE,
          attachments: [{ filename: "a\nb.pdf", content: new Uint8Array(1) }],
        }),
      ),
    ).toBe("NOTIFICATION_MAIL_HEADER_INJECTION");
  });
});

describe("pièces jointes — une forme rangée, la même en mémoire et en base (N13-D3)", () => {
  it("prepare encode les octets UNE fois en base64 ; sans pièce, rend le message tel quel", () => {
    const mail = channel(recordingTransport().factory);
    expect(mail.prepare(INVOICE)).toBe(INVOICE);
    const bytes = new Uint8Array([0, 255, 37, 80, 68, 70]);
    const stored = mail.prepare({
      ...INVOICE,
      attachments: [
        { filename: "f.pdf", content: bytes, contentType: "application/pdf" },
        { filename: "r.csv", content: "é" },
        { filename: "cgv.pdf", source: "disk", key: "cgv.pdf" },
      ],
    });
    expect(stored.attachments).toEqual([
      { filename: "f.pdf", contentType: "application/pdf", base64: "AP8lUERG" },
      { filename: "r.csv", base64: "w6k=" },
      { filename: "cgv.pdf", source: "disk", key: "cgv.pdf" },
    ]);
    expect(JSON.parse(JSON.stringify(stored))).toEqual(stored);
  });

  it("S-notif-31 : la facture relue après redémarrage est octet pour octet celle déposée, au 1er essai comme au réessai", async () => {
    let clock = 1_000_000;
    let ids = 0;
    const timers: { fn: () => void; at: number; off: boolean }[] = [];
    const options = (instanceId: string): INotifierOptions => ({
      maxQueue: 10,
      maxConcurrent: 1,
      maxRetries: 3,
      instanceId,
      leaseMs: 300_000,
      sweepIntervalMs: 60_000,
      now: () => clock,
      schedule: (fn, ms) => {
        const t = { fn, at: clock + ms, off: false };
        timers.push(t);
        return () => {
          t.off = true;
        };
      },
      newMessageId: () => `m${++ids}`,
      log: () => {},
    });
    const advance = async (ms: number): Promise<void> => {
      const target = clock + ms;
      for (;;) {
        const due = timers
          .filter((t) => !t.off && t.at <= target)
          .sort((a, b) => a.at - b.at)[0];
        if (due === undefined) break;
        due.off = true;
        clock = Math.max(clock, due.at);
        due.fn();
        await settle();
      }
      clock = target;
      await settle();
    };

    const db = new MemoryDeliveryOutbox();
    const pdf = new Uint8Array(randomBytes(4096));
    pdf[0] = 0; // un octet nul, que latin1 ou jsonb n'auraient pas porté
    // Pod A : le SMTP tombe au premier essai, puis l'instance s'arrête.
    const down = recordingTransport(
      Object.assign(new Error("connexion refusée"), { code: "ECONNECTION" }),
    );
    const a = new Notifier(options("pod-a"));
    a.registerChannel(channel(down.factory));
    a.start(db);
    await a.send("mail", {
      ...INVOICE,
      attachments: [
        {
          filename: "Facture été n°1042.pdf",
          content: pdf,
          contentType: "application/pdf",
        },
      ],
    });
    await settle();
    expect(down.sent).toHaveLength(1);
    await a.stop();
    expect(await db.count(NOTIFICATION_QUEUE)).toBe(1);

    // Pod B relit la ligne et l'envoie.
    const up = recordingTransport();
    const b = new Notifier(options("pod-b"));
    b.registerChannel(channel(up.factory));
    b.start(db);
    await b.recover();
    await advance(5_000);
    expect(up.sent).toHaveLength(1);
    const first = down.sent[0]?.attachments?.[0];
    const retried = up.sent[0]?.attachments?.[0];
    expect(retried?.filename).toBe("Facture été n°1042.pdf");
    expect(Buffer.from(retried?.content ?? []).equals(Buffer.from(pdf))).toBe(
      true,
    );
    expect(Buffer.from(first?.content ?? []).equals(Buffer.from(pdf))).toBe(
      true,
    );
    await b.stop();
  });
});

describe("pièces jointes — référence relue à l'envoi (N13-D1, D2)", () => {
  /** Lecteur dicté : verdict choisi, `maxBytes` reçus gardés. */
  function source(
    read: (maxBytes: number) => Promise<Uint8Array | null>,
  ): IAttachmentSource & { asked: number[] } {
    const asked: number[] = [];
    return {
      name: "disk",
      asked,
      read: (_key, { maxBytes }) => {
        asked.push(maxBytes);
        return read(maxBytes);
      },
    };
  }
  const withReference = (mail: MailChannel) =>
    mail.prepare({
      ...INVOICE,
      attachments: [
        { filename: "petit.txt", content: "1234" },
        { filename: "cgv.pdf", source: "disk", key: "cgv/2026.pdf" },
      ],
    });

  const cases: [
    string,
    (maxBytes: number) => Promise<Uint8Array | null>,
    DeliveryOutcome,
  ][] = [
    ["pièce absente → failed", () => Promise.resolve(null), "failed"],
    [
      "stockage en panne → retry",
      () =>
        Promise.reject(
          Object.assign(
            new Error("EACCES: permission denied, open '/srv/cgv/2026.pdf'"),
            {
              code: "EACCES",
            },
          ),
        ),
      "retry",
    ],
    [
      "plus de maxBytes → failed",
      (max) => Promise.resolve(new Uint8Array(max + 1)),
      "failed",
    ],
    [
      "pièce lue → sent",
      () => Promise.resolve(new Uint8Array([1, 2, 3])),
      "sent",
    ],
  ];
  it.each(cases)("%s", async (_, read, outcome) => {
    const t = recordingTransport();
    const reader = source(read);
    const logs: string[] = [];
    const mail = channel(t.factory, { sources: [reader], logs });
    expect(await mail.deliver(withReference(mail), delivery())).toBe(outcome);
    // Le lecteur reçoit le total restant, octets en ligne déduits.
    expect(reader.asked).toEqual([LIMITS.maxTotalBytes - 4]);
    expect(t.sent).toHaveLength(outcome === "sent" ? 1 : 0);
    expect(logs.join("\n")).not.toContain("cgv/2026.pdf");
  });

  it("un lecteur absent sur l'instance qui envoie : échec nommé, sans transport", async () => {
    const t = recordingTransport();
    const logs: string[] = [];
    const sender = channel(t.factory, {
      sources: [source(() => Promise.resolve(null))],
    });
    const stored = withReference(sender);
    const other = channel(t.factory, { logs });
    expect(await other.deliver(stored, delivery())).toBe("failed");
    expect(logs.join("\n")).toContain("NOTIFICATION_ATTACHMENT_SOURCE_UNKNOWN");
    expect(t.sent).toEqual([]);
  });

  it("une ligne rangée dont les octets ne sont pas du base64 est refusée", async () => {
    const mail = channel(recordingTransport().factory);
    const row = {
      ...INVOICE,
      attachments: [{ filename: "a.pdf", base64: "pas du base64 !" }],
    };
    expect(await mail.deliver(row, delivery())).toBe("failed");
  });

  it.each(["QUJD!A==", "QU=DQUJD", "=QUJ", "QUJD\nQUJ", "QUJDRA", "    "])(
    "octets rangés abîmés (%j) : refusés, jamais une pièce tronquée envoyée",
    async (base64) => {
      const recorder = recordingTransport();
      const mail = channel(recorder.factory);
      const row = {
        ...INVOICE,
        attachments: [{ filename: "a.pdf", base64 }],
      };
      expect(await mail.deliver(row, delivery())).toBe("failed");
      expect(recorder.sent).toHaveLength(0);
    },
  );
});

describe("pièces jointes — lecteur disque (racine déclarée)", () => {
  let base = "";
  let root = "";
  /** Liens symboliques permis ici ? Constaté (Windows sans privilège : EPERM), jamais déduit. */
  let canLink = true;
  beforeAll(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), "nf-attach-"));
    root = path.join(base, "root");
    await mkdir(path.join(root, "cgv"), { recursive: true });
    await writeFile(path.join(root, "cgv", "2026.pdf"), "%PDF-1.7 cgv");
    await writeFile(path.join(base, "secret.txt"), "hors racine");
    await writeFile(path.join(root, "video.bin"), Buffer.alloc(1024 * 1024));
    try {
      await symlink(path.join(base, "secret.txt"), path.join(root, "lien.txt"));
    } catch {
      canLink = false;
    }
  });
  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("refuse AU DÉPÔT une clé qui sort de la racine", () => {
    const disk = new DiskAttachmentSource(root);
    for (const key of [
      "../secret.txt",
      "cgv/../../secret.txt",
      path.join(base, "secret.txt"),
      "",
      "a\0b",
    ]) {
      expect(
        codeOf(() => disk.check(key)),
        key,
      ).toBe("NOTIFICATION_ATTACHMENT_KEY_REFUSED");
    }
    expect(codeOf(() => disk.check("cgv/2026.pdf"))).toBeNull();
    const mail = channel(recordingTransport().factory, { sources: [disk] });
    expect(
      codeOf(() =>
        mail.validate({
          ...INVOICE,
          attachments: [
            { filename: "s.txt", source: "disk", key: "../secret.txt" },
          ],
        }),
      ),
    ).toBe("NOTIFICATION_ATTACHMENT_KEY_REFUSED");
  });

  it("lit la pièce au moment de l'envoi ; absente → failed", async () => {
    const t = recordingTransport();
    const mail = channel(t.factory, {
      sources: [new DiskAttachmentSource(root)],
    });
    const send = (key: string) =>
      mail.deliver(
        mail.prepare({
          ...INVOICE,
          attachments: [{ filename: "CGV.pdf", source: "disk", key }],
        }),
        delivery(),
      );
    expect(await send("cgv/2026.pdf")).toBe("sent");
    expect(
      Buffer.from(t.sent[0]?.attachments?.[0]?.content ?? []).toString(),
    ).toBe("%PDF-1.7 cgv");
    expect(await send("cgv/absente.pdf")).toBe("failed");
  });

  it("une clé qui désigne un dossier se lit comme une pièce absente — constaté sur le descripteur ouvert", async () => {
    const disk = new DiskAttachmentSource(root);
    expect(await disk.read("cgv", { maxBytes: 1000 })).toBeNull();
    expect(await disk.read(".", { maxBytes: 1000 })).toBeNull();
  });

  it("un lien qui mène hors de la racine se lit comme une pièce absente", async (ctx) => {
    if (!canLink) ctx.skip("liens symboliques refusés sur ce système");
    const disk = new DiskAttachmentSource(root);
    expect(codeOf(() => disk.check("lien.txt"))).toBeNull();
    expect(await disk.read("lien.txt", { maxBytes: 1000 })).toBeNull();
  });

  it("S-notif-34 : une pièce trop grosse n'est jamais lue entière — maxBytes + 1 octets au plus", async () => {
    const disk = new DiskAttachmentSource(root);
    const got = await disk.read("video.bin", { maxBytes: 1000 });
    expect(got?.byteLength).toBe(1001);
    const t = recordingTransport();
    const mail = channel(t.factory, {
      sources: [disk],
      limits: { ...LIMITS, maxTotalBytes: 1000, maxInlineBytes: 0 },
    });
    const stored = mail.prepare({
      ...INVOICE,
      attachments: [{ filename: "v.bin", source: "disk", key: "video.bin" }],
    });
    expect(await mail.deliver(stored, delivery())).toBe("failed");
    expect(t.sent).toEqual([]);
  });

  it("racine introuvable (volume non monté) : exception, donc réessai", async () => {
    const disk = new DiskAttachmentSource(path.join(base, "absent"));
    await expect(disk.read("a.pdf", { maxBytes: 10 })).rejects.toThrow();
  });

  it("appartenance à la racine : préfixe, parent, autre lecteur — POSIX et Windows", () => {
    expect(isInsideRoot("/srv/root", "/srv/root/a/b.pdf", path.posix)).toBe(
      true,
    );
    expect(isInsideRoot("/srv/root", "/srv/rootx/a.pdf", path.posix)).toBe(
      false,
    );
    expect(isInsideRoot("/srv/root", "/srv/root", path.posix)).toBe(false);
    expect(isInsideRoot("/srv/root", "/srv/a.pdf", path.posix)).toBe(false);
    expect(
      isInsideRoot("C:\\srv\\root", "C:\\srv\\root\\a.pdf", path.win32),
    ).toBe(true);
    expect(
      isInsideRoot("C:\\srv\\root", "c:\\SRV\\ROOT\\a.pdf", path.win32),
    ).toBe(true);
    expect(
      isInsideRoot("C:\\srv\\root", "C:\\srv\\rootx\\a.pdf", path.win32),
    ).toBe(false);
    expect(
      isInsideRoot("C:\\srv\\root", "D:\\srv\\root\\a.pdf", path.win32),
    ).toBe(false);
    expect(isInsideRoot("C:\\srv\\root", "C:\\srv\\a.pdf", path.win32)).toBe(
      false,
    );
  });
});

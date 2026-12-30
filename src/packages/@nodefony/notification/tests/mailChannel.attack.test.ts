import net from "node:net";
import { checkAttachments } from "../nodefony/src/channels/mailAttachments";

/** Bornes d'usine des pièces jointes. */
const LIMITS = {
  maxInlineBytes: 262_144,
  maxTotalBytes: 13_631_488,
  maxCount: 20,
};
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MailChannel,
  type IMailMessage,
  type IStoredMailMessage,
} from "../index";
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  verify,
  type KeyObject,
} from "node:crypto";
import {
  checkMailMessage,
  nodemailerTransport,
  openMailChannel,
  readDkimSigning,
  readMailConnection,
  type IDkimSigning,
} from "../nodefony/src/channels/MailChannel";

/**
 * RED-TEAM du canal courriel — contre le VRAI `nodemailer`, sur un fil SMTP
 * réel : un serveur minimal (`node:net`) enregistre chaque commande et le
 * contenu de DATA. Aucun faux transport : ce qui est vérifié est ce qui part.
 * Sources de menace : RFC 5321 (commandes, paramètres ESMTP), RFC 5322
 * (en-têtes), RFC 3207 (STARTTLS, attaque par retrait), OWASP (injection
 * d'en-tête, SSRF, lecture de fichier, journalisation de secrets).
 */

interface ISmtpSession {
  readonly commands: string[];
  readonly data: string[];
}

interface ISmtpServer {
  readonly port: number;
  readonly sessions: ISmtpSession[];
  /** Réponse à AUTH : 235 accepté, 535 refusé. */
  authReply: "235" | "535";
  close(): Promise<void>;
}

/** Serveur SMTP minimal : EHLO sans STARTTLS, AUTH PLAIN annoncé, STARTTLS refusé (454). */
function smtpServer(): Promise<ISmtpServer> {
  const sessions: ISmtpSession[] = [];
  const sockets = new Set<net.Socket>();
  const state = { authReply: "235" as "235" | "535" };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const session: ISmtpSession = { commands: [], data: [] };
    sessions.push(session);
    let buffer = "";
    let inData = false;
    socket.write("220 banc ESMTP\r\n");
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
      for (;;) {
        if (inData) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          session.data.push(buffer.slice(0, end));
          buffer = buffer.slice(end + 5);
          inData = false;
          socket.write("250 reçu\r\n");
          continue;
        }
        const eol = buffer.indexOf("\r\n");
        if (eol === -1) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        session.commands.push(line);
        const verb = line.split(" ")[0]?.toUpperCase() ?? "";
        if (verb === "EHLO") {
          socket.write("250-banc\r\n250-AUTH PLAIN\r\n250 8BITMIME\r\n");
        } else if (verb === "AUTH") {
          socket.write(
            state.authReply === "235" ? "235 ok\r\n" : "535 refusé\r\n",
          );
        } else if (verb === "STARTTLS") {
          // Ce que répond un serveur — ou un tiers sur le chemin — qui retire
          // le chiffrement (RFC 3207 §4).
          socket.write("454 TLS indisponible\r\n");
        } else if (verb === "DATA") {
          inData = true;
          socket.write("354 vas-y\r\n");
        } else if (verb === "QUIT") {
          socket.end("221 bye\r\n");
          return;
        } else {
          socket.write("250 ok\r\n");
        }
      }
    });
    socket.on("error", () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        port,
        sessions,
        get authReply() {
          return state.authReply;
        },
        set authReply(value) {
          state.authReply = value;
        },
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

let smtp: ISmtpServer;
beforeAll(async () => {
  smtp = await smtpServer();
});
afterAll(async () => {
  await smtp.close();
});

const WELCOME = {
  to: "ada@example.org",
  subject: "Bienvenue",
  text: "Votre compte est ouvert.",
} satisfies IMailMessage;

/** Envoie par le vrai nodemailer ; rend la session SMTP observée et le journal. */
async function sendOverWire(
  message: IStoredMailMessage,
  url = `smtp://127.0.0.1:${smtp.port}`,
  unsubscribeMailto: string | null = null,
  dkim: IDkimSigning | null = null,
): Promise<{ outcome: string; session: ISmtpSession; logs: string[] }> {
  const before = smtp.sessions.length;
  const logs: string[] = [];
  const mail = new MailChannel({
    from: "App <noreply@example.org>",
    unsubscribeMailto,
    transport: nodemailerTransport(readMailConnection(url).href, dkim),
    log: (line) => logs.push(line),
  });
  try {
    const outcome = await mail.deliver(message, {
      messageId: "atk-1",
      attempt: 0,
      lastAttempt: true,
    });
    const session = smtp.sessions[before] ?? { commands: [], data: [] };
    return { outcome, session, logs };
  } finally {
    await mail.close();
  }
}

/** Les lignes d'en-tête de DATA (avant la première ligne vide). */
function headerLines(data: string): string[] {
  const end = data.indexOf("\r\n\r\n");
  return (end === -1 ? data : data.slice(0, end)).split("\r\n");
}

describe("RED-TEAM courriel — contrôle positif sur le fil", () => {
  it("un courriel légitime part : RCPT, Subject, Message-ID, corps", async () => {
    const { outcome, session } = await sendOverWire(WELCOME);
    expect(outcome).toBe("sent");
    expect(session.commands).toContain("RCPT TO:<ada@example.org>");
    const data = session.data[0] ?? "";
    expect(headerLines(data)).toContain("Subject: Bienvenue");
    expect(headerLines(data)).toContain("Message-ID: <atk-1@example.org>");
    expect(data).toContain("Votre compte est ouvert.");
  });

  it("Bcc : destinataire au RCPT, jamais dans les en-têtes transmis", async () => {
    const { session } = await sendOverWire({
      ...WELCOME,
      bcc: "cache@example.org",
    });
    expect(session.commands).toContain("RCPT TO:<cache@example.org>");
    expect(session.data[0]).not.toContain("cache@example.org");
  });
});

describe("Courriel promotionnel — en-têtes de désinscription sur le fil (RFC 2369, RFC 8058, #989 D8)", () => {
  /**
   * En-têtes DÉPLIÉS (RFC 5322 §2.2.3) : nodemailer plie `List-Unsubscribe`
   * après les deux-points et après la virgule — un pli légitime, qu'un lecteur
   * conforme retire. Un pli tombé DANS un lien y laisserait un blanc, que la
   * comparaison exacte attraperait.
   */
  function unfoldedHeaders(data: string): string[] {
    const end = data.indexOf("\r\n\r\n");
    return (end === -1 ? data : data.slice(0, end))
      .replace(/\r\n(?=[ \t])/g, "")
      .split("\r\n");
  }
  const LINK =
    "https://app.example.org/notification/unsubscribe/gcm1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

  it("List-Unsubscribe entre chevrons et List-Unsubscribe-Post, un seul champ de chaque", async () => {
    const { outcome, session } = await sendOverWire({
      ...WELCOME,
      unsubscribe: LINK,
    });
    expect(outcome).toBe("sent");
    const lines = unfoldedHeaders(session.data[0] ?? "");
    expect(lines.filter((l) => /^List-Unsubscribe:/i.test(l))).toEqual([
      `List-Unsubscribe: <${LINK}>`,
    ]);
    expect(lines.filter((l) => /^List-Unsubscribe-Post:/i.test(l))).toEqual([
      "List-Unsubscribe-Post: List-Unsubscribe=One-Click",
    ]);
  });

  it("mailto: configuré : EN SECOND, après le lien HTTPS", async () => {
    const { session } = await sendOverWire(
      { ...WELCOME, unsubscribe: LINK },
      undefined,
      "desinscription@example.org",
    );
    const lines = unfoldedHeaders(session.data[0] ?? "");
    expect(lines).toContain(
      `List-Unsubscribe: <${LINK}>, <mailto:desinscription@example.org?subject=unsubscribe>`,
    );
  });

  it("message transactionnel : aucun en-tête de désinscription", async () => {
    const { session } = await sendOverWire(WELCOME);
    expect(session.data[0] ?? "").not.toMatch(/List-Unsubscribe/i);
  });

  it.each([
    [
      "chevron et seconde adresse",
      "https://a.example/x>, <https://evil.test/y",
    ],
    ["fin de ligne", "https://a.example/x\r\nBcc: victime@evil.test"],
    ["schéma non HTTPS", "http://a.example/x"],
    ["javascript:", "javascript:alert(1)"],
  ])(
    "lien relu de la base malformé (%s) : refusé, aucune session SMTP",
    async (_cas, unsubscribe) => {
      const before = smtp.sessions.length;
      const { outcome, logs } = await sendOverWire({ ...WELCOME, unsubscribe });
      expect(outcome).toBe("failed");
      expect(smtp.sessions.length).toBe(before);
      expect(logs.join("\n")).toContain("NOTIFICATION_MAIL_INVALID");
    },
  );
});

/**
 * Vérificateur DKIM du BANC (RFC 6376 §3.4.2, §3.4.4, §3.7), écrit ici et non
 * emprunté à nodemailer : vérifier la signature avec le code du signataire ne
 * prouverait rien. Canonicalisation `relaxed/relaxed`, la seule qu'émet
 * nodemailer.
 */
function verifyDkim(
  data: string,
  publicKey: KeyObject,
): { valid: boolean; tags: Map<string, string> } {
  // DATA reçu sans la fin de ligne qui précède « . », lignes « .. » encore doublées.
  const raw = data.replace(/(^|\r\n)\.\./g, "$1.") + "\r\n";
  const split = raw.indexOf("\r\n\r\n");
  const head = raw.slice(0, split + 2);
  const body = raw.slice(split + 4);
  const fields: Array<{ name: string; raw: string }> = [];
  for (const line of head.split("\r\n")) {
    if (line === "") continue;
    const last = fields.at(-1);
    if (/^[ \t]/.test(line) && last !== undefined) last.raw += `\r\n${line}`;
    else
      fields.push({
        name: line.slice(0, line.indexOf(":")).trim().toLowerCase(),
        raw: line,
      });
  }
  const canon = (field: string): string =>
    field.slice(0, field.indexOf(":")).trim().toLowerCase() +
    ":" +
    field
      .slice(field.indexOf(":") + 1)
      .replace(/\r\n/g, "")
      .replace(/[ \t]+/g, " ")
      .trim();
  const signature = fields.find((f) => f.name === "dkim-signature");
  const tags = new Map<string, string>();
  if (signature === undefined) return { valid: false, tags };
  for (const part of signature.raw
    .slice(signature.raw.indexOf(":") + 1)
    .split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1)
      tags.set(
        part.slice(0, eq).trim(),
        part.slice(eq + 1).replace(/\s+/g, ""),
      );
  }
  const lines = body
    .split("\r\n")
    .map((l) => l.replace(/[ \t]+/g, " ").replace(/ $/, ""));
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  const relaxedBody = lines.length === 0 ? "" : `${lines.join("\r\n")}\r\n`;
  const bodyHash = createHash("sha256")
    .update(relaxedBody, "latin1")
    .digest("base64");
  if (bodyHash !== tags.get("bh")) return { valid: false, tags };
  // Chaque nom de h= prend la DERNIÈRE occurrence non encore utilisée (§5.4.2).
  const used = new Set<number>();
  let input = "";
  for (const name of (tags.get("h") ?? "").toLowerCase().split(":")) {
    for (let i = fields.length - 1; i >= 0; i--) {
      if (fields[i]?.name === name && !used.has(i)) {
        used.add(i);
        input += `${canon(fields[i]?.raw ?? "")}\r\n`;
        break;
      }
    }
  }
  input += canon(signature.raw.replace(/(;\s*b\s*=)[^;]*$/, "$1"));
  const valid = verify(
    "sha256",
    Buffer.from(input, "latin1"),
    publicKey,
    Buffer.from(tags.get("b") ?? "", "base64"),
  );
  return { valid, tags };
}

describe("Signature DKIM sur le fil (RFC 6376, RFC 8058 §4, RFC 8301, #989 L5)", () => {
  const LINK =
    "https://app.example.org/notification/unsubscribe/gcm1.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
  let signing: IDkimSigning;
  let publicKey: KeyObject;
  beforeAll(() => {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    signing = {
      domainName: "example.org",
      keySelector: "banc",
      privateKey: pair.privateKey,
    };
    publicKey = createPublicKey(pair.privateKey);
  });

  it("promotionnel : rsa-sha256, d= et s= posés, h= couvre List-Unsubscribe ET List-Unsubscribe-Post, signature vérifiée", async () => {
    const { outcome, session } = await sendOverWire(
      { ...WELCOME, unsubscribe: LINK },
      undefined,
      null,
      signing,
    );
    expect(outcome).toBe("sent");
    const { valid, tags } = verifyDkim(session.data[0] ?? "", publicKey);
    expect(tags.get("a")).toBe("rsa-sha256");
    expect(tags.get("d")).toBe("example.org");
    expect(tags.get("s")).toBe("banc");
    const signed = (tags.get("h") ?? "").toLowerCase().split(":");
    expect(signed).toEqual(
      expect.arrayContaining([
        "from",
        "subject",
        "list-unsubscribe",
        "list-unsubscribe-post",
      ]),
    );
    expect(valid).toBe(true);
  });

  it("transactionnel : signé aussi, la clé sert tous les messages du canal", async () => {
    const { session } = await sendOverWire(WELCOME, undefined, null, signing);
    expect(verifyDkim(session.data[0] ?? "", publicKey).valid).toBe(true);
  });

  it.each([
    [
      "List-Unsubscribe-Post réécrit",
      (d: string) =>
        d.replace("List-Unsubscribe=One-Click", "List-Unsubscribe=Two-Clicks"),
    ],
    [
      "lien de List-Unsubscribe détourné",
      (d: string) => d.replace("app.example.org", "evil.example.net"),
    ],
    ["corps modifié", (d: string) => d.replace("Votre compte", "Ton compte")],
  ])("%s en route : la signature ne tient plus", async (_cas, tamper) => {
    const { session } = await sendOverWire(
      { ...WELCOME, unsubscribe: LINK },
      undefined,
      null,
      signing,
    );
    const data = session.data[0] ?? "";
    expect(tamper(data)).not.toBe(data);
    expect(verifyDkim(tamper(data), publicKey).valid).toBe(false);
  });

  it("sans dkim : aucun DKIM-Signature émis", async () => {
    const { session } = await sendOverWire({ ...WELCOME, unsubscribe: LINK });
    expect(session.data[0] ?? "").not.toMatch(/^DKIM-Signature:/im);
  });
});

describe("BLUE courriel — lecture de notification.mail.dkim (readDkimSigning)", () => {
  const pem = (type: "rsa" | "ed25519", modulusLength = 2048): string =>
    type === "rsa"
      ? generateKeyPairSync("rsa", { modulusLength }).privateKey.export({
          type: "pkcs8",
          format: "pem",
        })
      : generateKeyPairSync("ed25519").privateKey.export({
          type: "pkcs8",
          format: "pem",
        });
  function read(dkim: {
    domain: string | null;
    selector: string | null;
    privateKey: string | null;
  }) {
    const lines: Array<[string, string]> = [];
    const signing = readDkimSigning(dkim, (m, sev) => lines.push([m, sev]));
    return { signing, lines, all: lines.map(([m]) => m).join("\n") };
  }
  const ABSENT = { domain: null, selector: null, privateKey: null };

  it("absente : rien de signé, rien au journal", () => {
    expect(read(ABSENT)).toMatchObject({ signing: null, lines: [] });
  });

  it("incomplète : ERROR qui nomme les champs manquants, non signé", () => {
    const { signing, lines } = read({ ...ABSENT, domain: "example.org" });
    expect(signing).toBeNull();
    expect(lines).toEqual([
      [expect.stringMatching(/manque selector, privateKey/), "ERROR"],
    ]);
  });

  it.each([
    ["texte quelconque", "SECRETKEYMATERIAL-pas-un-pem"],
    ["clé PUBLIQUE", "PUBLIC"],
  ])(
    "clé illisible (%s) : ERROR, non signé, la clé jamais au journal",
    (_cas, key) => {
      const privateKey =
        key === "PUBLIC"
          ? generateKeyPairSync("rsa", {
              modulusLength: 1024,
            }).publicKey.export({ type: "spki", format: "pem" })
          : key;
      const { signing, lines, all } = read({
        domain: "example.org",
        selector: "s1",
        privateKey,
      });
      expect(signing).toBeNull();
      expect(lines.map(([, sev]) => sev)).toEqual(["ERROR"]);
      expect(all).not.toContain("SECRETKEYMATERIAL");
      expect(all).not.toContain("BEGIN");
    },
  );

  it("clé Ed25519 : ERROR (nodemailer ne signe qu'en RSA), non signé", () => {
    const { signing, all } = read({
      domain: "example.org",
      selector: "s1",
      privateKey: pem("ed25519"),
    });
    expect(signing).toBeNull();
    expect(all).toMatch(/ed25519.*RSA/);
  });

  it("RSA 512 bits : ERROR (RFC 8301 exige 1024), non signé", () => {
    const { signing, all } = read({
      domain: "example.org",
      selector: "s1",
      privateKey: pem("rsa", 512),
    });
    expect(signing).toBeNull();
    expect(all).toMatch(/512 bits.*1024/);
  });

  it("RSA 1024 bits : signée, mais WARNING (2048 recommandés)", () => {
    const { signing, lines } = read({
      domain: "example.org",
      selector: "s1",
      privateKey: pem("rsa", 1024),
    });
    expect(signing).not.toBeNull();
    expect(lines.map(([, sev]) => sev)).toEqual(["WARNING", "INFO"]);
  });

  it("PEM sur une ligne, fins de ligne écrites \\n (variable d'environnement) : acceptée", () => {
    const { signing, all } = read({
      domain: "example.org",
      selector: "s1",
      privateKey: pem("rsa").replaceAll("\n", "\\n"),
    });
    expect(signing?.privateKey.asymmetricKeyType).toBe("rsa");
    expect(all).toBe("courriel signé DKIM → d=example.org; s=s1");
  });

  it("openMailChannel avec une signature incomplète : canal INSCRIT, ERROR — le transactionnel part toujours", () => {
    const lines: Array<[string, string]> = [];
    const mail = openMailChannel(
      {
        url: "smtp://127.0.0.1:2525",
        from: null,
        dkim: { ...ABSENT, selector: "s1" },
      },
      (m, sev) => lines.push([m, sev]),
    );
    expect(mail).not.toBeNull();
    expect(lines.filter(([, sev]) => sev === "ERROR")).toHaveLength(1);
  });
});

describe("RED-TEAM courriel — STARTTLS retiré (RFC 3207 §6)", () => {
  it("identifiants sur smtp:// sans STARTTLS annoncé : AUTH n'est JAMAIS émis en clair", async () => {
    const { outcome, session, logs } = await sendOverWire(
      WELCOME,
      `smtp://ada:S3CRETPASS@127.0.0.1:${smtp.port}`,
    );
    expect(session.commands.some((c) => /^AUTH\b/i.test(c))).toBe(false);
    // 454 est passager (RFC 3207 §4) : réessayé, puis abandonné à la limite.
    expect(outcome).toBe("retry");
    expect(logs.join("\n")).toMatch(/STARTTLS/);
    expect(logs.join("\n")).not.toContain("S3CRETPASS");
  });

  it("ignoreTLS=true ne rouvre pas le clair quand des identifiants sont posés", async () => {
    const { session } = await sendOverWire(
      WELCOME,
      `smtp://ada:S3CRETPASS@127.0.0.1:${smtp.port}?ignoreTLS=true`,
    );
    expect(session.commands.some((c) => /^AUTH\b/i.test(c))).toBe(false);
  });

  it("renoncer au chiffrement est permis, mais AVERTI (requireTLS=false, tls.rejectUnauthorized=false)", () => {
    const relaxed = readMailConnection(
      "smtp://ada:pw@relais.example.org:587?requireTLS=false&tls.rejectUnauthorized=false",
    );
    expect(relaxed.warnings.join(" ")).toMatch(/requireTLS/);
    expect(relaxed.warnings.join(" ")).toMatch(/rejectUnauthorized/);
    expect(relaxed.warnings.join(" ")).not.toContain("pw");
  });

  it.each(["no", "off", "0", "FALSE", "%20false%20"])(
    "le renoncement est AVERTI quelle que soit l'écriture que nodemailer lit comme faux (%s)",
    (word) => {
      const relaxed = readMailConnection(
        `smtp://ada:pw@relais.example.org:587?requireTLS=${word}&tls.rejectUnauthorized=${word}`,
      );
      expect(relaxed.warnings).toHaveLength(2);
      expect(relaxed.warnings.join(" ")).toMatch(/requireTLS/);
      expect(relaxed.warnings.join(" ")).toMatch(/rejectUnauthorized/);
    },
  );

  it.each(["", "peut-être", "true&requireTLS=false"])(
    "une valeur que nodemailer ramène au chiffrement n'avertit pas (%s)",
    (value) => {
      const kept = readMailConnection(
        `smtp://ada:pw@relais.example.org:587?requireTLS=${value}`,
      );
      expect(kept.warnings).toEqual([]);
    },
  );

  it("sans identifiants (Mailpit), rien n'est imposé ni averti", () => {
    const local = readMailConnection("smtp://127.0.0.1:1025");
    expect(local.warnings).toEqual([]);
    expect(new URL(local.href).searchParams.has("requireTLS")).toBe(false);
  });
});

describe("RED-TEAM courriel — champs étrangers d'un message non typé", () => {
  it("envelope, raw, headers, dkim d'un corps de requête ne passent pas sur le fil", async () => {
    const hostile = {
      ...WELCOME,
      envelope: { from: "x@evil.test", to: ["victime@evil.test"] },
      raw: "Subject: remplacé\r\n\r\nmessage forgé",
      headers: { "X-Evil": "1" },
      list: { unsubscribe: "http://evil.test" },
      icalEvent: { href: "http://169.254.169.254/" },
    };
    const { outcome, session } = await sendOverWire(hostile);
    expect(outcome).toBe("sent");
    const rcpt = session.commands.filter((c) => c.startsWith("RCPT"));
    expect(rcpt).toEqual(["RCPT TO:<ada@example.org>"]);
    expect(session.commands).toContain("MAIL FROM:<noreply@example.org>");
    const data = session.data[0] ?? "";
    expect(data).not.toMatch(
      /X-Evil|forgé|localhost|List-Unsubscribe|169\.254/,
    );
    expect(data).toContain("Subject: Bienvenue");
  });

  it.each([
    ["html", { html: { path: "/etc/hosts" } }],
    ["text", { text: { href: "http://169.254.169.254/latest/meta-data/" } }],
    ["html", { html: { content: "x" } }],
  ])(
    "%s en objet (lecture de fichier / SSRF de nodemailer) → refus au dépôt",
    (field, patch) => {
      expect(() =>
        checkMailMessage({ ...WELCOME, ...patch }, "noreply@example.org"),
      ).toThrow(
        expect.objectContaining({
          code: "NOTIFICATION_MAIL_INVALID",
          context: { field },
        }),
      );
    },
  );

  it.each([
    ["to", { to: { address: "x@evil.test", name: "x" } }],
    ["cc", { cc: [{ address: "x@evil.test" }] }],
    ["replyTo", { replyTo: ["a@example.org"] }],
  ])("%s en objet d'adresse → refus au dépôt", (field, patch) => {
    expect(() =>
      checkMailMessage({ ...WELCOME, ...patch }, "noreply@example.org"),
    ).toThrow(
      expect.objectContaining({
        code: "NOTIFICATION_MAIL_INVALID",
        context: { field },
      }),
    );
  });
  it.each([
    ["path", { filename: "hosts", path: "/etc/hosts" }],
    ["href", { filename: "meta", href: "http://169.254.169.254/" }],
    ["content en objet", { filename: "x", content: { path: "/etc/hosts" } }],
    ["raw", { raw: "Content-Type: text/plain\r\n\r\nforgé" }],
  ])(
    "pièce jointe par %s (lecture de fichier / SSRF de nodemailer) → refus au dépôt ET à l'envoi",
    (_, attachment) => {
      for (const form of ["deposit", "stored"] as const) {
        expect(() =>
          checkAttachments([attachment], LIMITS, form, () => undefined),
        ).toThrow(
          expect.objectContaining({ code: "NOTIFICATION_MAIL_INVALID" }),
        );
      }
    },
  );
});

describe("RED-TEAM courriel — contrebande de commandes et d'en-têtes", () => {
  it.each([
    "ada@example.org> NOTIFY=SUCCESS,FAILURE ORCPT=rfc822;x@evil.test",
    "<ada@example.org> SIZE=1",
    "ada@example.org>\tNOTIFY=NEVER",
  ])(
    "paramètre ESMTP glissé dans to (%s) : aucun RCPT ne porte de paramètre",
    async (to) => {
      const { session } = await sendOverWire({ ...WELCOME, to });
      for (const c of session.commands.filter((l) => l.startsWith("RCPT"))) {
        expect(c).toMatch(/^RCPT TO:<[^<>\s]*>$/);
      }
    },
  );

  it("paramètre ESMTP glissé dans from : MAIL FROM sans paramètre", async () => {
    const { session } = await sendOverWire({
      ...WELCOME,
      from: "x@example.org> AUTH=<admin@example.org>",
    });
    for (const c of session.commands.filter((l) => l.startsWith("MAIL"))) {
      expect(c).toMatch(/^MAIL FROM:<[^<>\s]*>( BODY=8BITMIME)?$/);
    }
  });

  it.each([
    ["U+2028", " "],
    ["U+2029", " "],
    ["U+0085", "\u0085"],
    ["NUL", "\u0000"],
    ["VT", "\u000b"],
    ["FF", "\u000c"],
  ])(
    "séparateur %s dans subject : aucun en-tête forgé sur le fil",
    async (_label, sep) => {
      const { session } = await sendOverWire({
        ...WELCOME,
        subject: `Bonjour${sep}X-Evil: 1${sep}Bcc: victime@evil.test`,
      });
      const headers = headerLines(session.data[0] ?? "");
      expect(headers.some((h) => /^(X-Evil|Bcc):/i.test(h))).toBe(false);
      expect(session.commands).not.toContain("RCPT TO:<victime@evil.test>");
    },
  );
});

describe("RED-TEAM courriel — secrets et journal (S-notif-20)", () => {
  it("identifiants refusés (535) : ni l'utilisateur ni le mot de passe au journal", async () => {
    smtp.authReply = "535";
    try {
      const { logs } = await sendOverWire(
        WELCOME,
        `smtp://ada.user:S3CRETPASS@127.0.0.1:${smtp.port}?requireTLS=false`,
      );
      const all = logs.join("\n");
      expect(all).not.toContain("S3CRETPASS");
      expect(all).not.toContain("ada.user");
      expect(all).toMatch(/EAUTH/);
    } finally {
      smtp.authReply = "235";
    }
  });

  it("URL illisible : l'erreur ne recopie pas l'URL", () => {
    let message = "";
    try {
      readMailConnection("smtp://ada:S3CRET PASS@[::1");
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).not.toBe("");
    expect(message).not.toContain("S3CRET");
  });
});

describe("RED-TEAM courriel — déni de service par l'expression régulière", () => {
  it("expéditeur pathologique de 200 000 caractères : verdict en temps linéaire", () => {
    const from = `@${"a".repeat(100_000)}${" ".repeat(100_000)}x`;
    const started = performance.now();
    expect(() => checkMailMessage({ ...WELCOME, from }, null)).toThrow();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

// ── Passe 2 (code lu) : les branches que la menace n’atteint pas ──────────────

describe("BLUE courriel — journal de démarrage (openMailChannel)", () => {
  function opened(url: string | null) {
    const lines: Array<[string, string]> = [];
    const mail = openMailChannel({ url, from: null }, (m, sev) =>
      lines.push([m, sev]),
    );
    return { mail, lines, all: lines.map(([m]) => m).join("\n") };
  }

  it("URL absente : INFO, canal non inscrit", () => {
    const { mail, lines } = opened(null);
    expect(mail).toBeNull();
    expect(lines).toEqual([
      [expect.stringMatching(/NF_NOTIFICATION_MAIL_URL/), "INFO"],
    ]);
  });

  it("URL illisible : ERROR, canal non inscrit, aucun identifiant au journal", () => {
    const { mail, lines, all } = opened("smtp://ada:S3CRET PASS@[::1");
    expect(mail).toBeNull();
    expect(lines.map(([, sev]) => sev)).toEqual(["ERROR"]);
    expect(all).not.toContain("S3CRET");
  });

  it("identifiants + options retirées et affaiblies : chacune AVERTIE, jamais le mot de passe", () => {
    const { mail, lines, all } = opened(
      "smtp://ada:S3CRETPASS@relais.example.org:587?debug=true&requireTLS=false&tls.rejectUnauthorized=false",
    );
    expect(mail).not.toBeNull();
    expect(lines.filter(([, sev]) => sev === "WARNING")).toHaveLength(3);
    expect(all).toMatch(/inscrit → smtp:\/\/relais\.example\.org:587/);
    expect(all).not.toContain("S3CRETPASS");
    expect(all).not.toContain("ada:");
  });

  it("smtps:// avec identifiants : rien d’imposé ni d’averti (TLS dès la connexion)", () => {
    const c = readMailConnection("smtps://ada:pw@smtp.example.org:465");
    expect(c.warnings).toEqual([]);
    expect(new URL(c.href).searchParams.has("requireTLS")).toBe(false);
  });
});

describe("BLUE courriel — champs facultatifs et repli des erreurs", () => {
  it("cc, bcc en liste, replyTo et html arrivent sur le fil", async () => {
    const { outcome, session } = await sendOverWire({
      to: ["ada@example.org", "bob@example.org"],
      cc: ["carl@example.org"],
      bcc: ["dina@example.org"],
      replyTo: "support@example.org",
      subject: "Liste",
      html: "<p>Bonjour</p>",
    });
    expect(outcome).toBe("sent");
    const rcpt = session.commands.filter((c) => c.startsWith("RCPT"));
    expect(rcpt).toHaveLength(4);
    const headers = headerLines(session.data[0] ?? "");
    expect(headers).toContain("Cc: carl@example.org");
    expect(headers).toContain("Reply-To: support@example.org");
    expect(session.data[0]).toContain("<p>Bonjour</p>");
    expect(session.data[0]).not.toContain("dina@example.org");
  });

  it("expéditeur sans domaine : refus nommé", () => {
    expect(() =>
      checkMailMessage({ ...WELCOME, from: "personne" }, null),
    ).toThrow(
      expect.objectContaining({
        code: "NOTIFICATION_MAIL_INVALID",
        context: { field: "from" },
      }),
    );
  });

  function rejecting(reason: unknown) {
    const logs: Array<[string, string]> = [];
    const mail = new MailChannel({
      from: "noreply@example.org",
      transport: () =>
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- rejet non-Error VOULU : on éprouve le repli du journal
        Promise.resolve({ sendMail: () => Promise.reject(reason) }),
      log: (m, sev) => logs.push([m, sev]),
    });
    return { mail, logs };
  }

  it.each([
    [{}, "erreur inconnue"],
    ["texte", "erreur inconnue"],
    [new TypeError("contient ada@example.org"), "TypeError"],
  ])(
    "rejet sans code (%s) : le journal dit « %s », jamais le message",
    async (reason, said) => {
      const { mail, logs } = rejecting(reason);
      expect(
        await mail.deliver(WELCOME, {
          messageId: "r",
          attempt: 0,
          lastAttempt: true,
        }),
      ).toBe("failed");
      expect(logs[0]?.[0]).toContain(said);
      expect(logs[0]?.[0]).not.toContain("ada@example.org");
    },
  );

  it("échec passager avant le dernier essai : WARNING ; au dernier : ERROR", async () => {
    const { mail, logs } = rejecting({ code: "ETIMEDOUT" });
    await mail.deliver(WELCOME, {
      messageId: "w",
      attempt: 0,
      lastAttempt: false,
    });
    await mail.deliver(WELCOME, {
      messageId: "w",
      attempt: 1,
      lastAttempt: true,
    });
    expect(logs.map(([, sev]) => sev)).toEqual(["WARNING", "ERROR"]);
  });

  it("fabrique qui rejette autre chose qu’une Error : retry, journal lisible", async () => {
    const logs: string[] = [];
    const mail = new MailChannel({
      from: "noreply@example.org",
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- rejet non-Error VOULU : on éprouve le repli du journal
      transport: () => Promise.reject("indisponible"),
      log: (m) => logs.push(m),
    });
    expect(
      await mail.deliver(WELCOME, {
        messageId: "f",
        attempt: 0,
        lastAttempt: false,
      }),
    ).toBe("retry");
    expect(logs[0]).toContain("indisponible");
  });

  it("close() d’un canal jamais ouvert : sans effet", async () => {
    const { mail } = rejecting({});
    await expect(mail.close()).resolves.toBeUndefined();
  });
});

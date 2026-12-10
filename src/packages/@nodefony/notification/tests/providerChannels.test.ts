/**
 * Contrat des fournisseurs SMS et poussée mobile (#992, ADR-0031 N9) : un
 * fournisseur écrit HORS du module s'inscrit enveloppé dans le canal du module
 * et hérite de la file (réessais, identifiant stable) ; les faux fournisseurs
 * en mémoire suffisent à un test d'application ; les gardes jouent au dépôt et
 * de nouveau à la remise ; un fournisseur à destinataire fixe refuse tout autre
 * numéro par une erreur nommée.
 *
 * Moteur réel (`Notifier`), minuteurs ramenés à zéro : aucun réseau, aucune
 * attente.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkMobilePushMessage,
  checkSmsMessage,
  MemoryMobilePushProvider,
  MemorySmsProvider,
  MOBILE_PUSH_PAYLOAD_MAX_BYTES,
  MobilePushChannel,
  NotificationError,
  Notifier,
  SMS_TEXT_MAX_LENGTH,
  SmsChannel,
  type INotificationService,
  type ISmsProvider,
} from "../index";
import { ThirdPartySmsProvider } from "./fixtures/thirdPartySmsProvider";

const OWNER = "+33612345678";
const OTHER = "+33698765432";

/** Un moteur démarré sans base, réessais immédiats. */
function started(logs: [string, string][] = []): Notifier {
  let ids = 0;
  const notifier = new Notifier({
    maxQueue: 100,
    maxConcurrent: 4,
    maxRetries: 3,
    instanceId: "test",
    leaseMs: 300_000,
    sweepIntervalMs: 60_000,
    now: () => Date.now(),
    schedule: (fn) => {
      const t = setTimeout(fn, 0);
      return () => clearTimeout(t);
    },
    newMessageId: () => `m${++ids}`,
    log: (message, severity) => void logs.push([severity, message]),
    backoff: () => 0,
  });
  return notifier;
}

/** Dépose et attend l'issue finale. */
async function settle(
  notifier: Notifier,
  channel: string,
  message: unknown,
): Promise<{ messageId: string; outcome: string | null }> {
  const { messageId, settled } = await notifier.sendAndWait(channel, message);
  return { messageId, outcome: await settled };
}

/** Code d'une promesse rejetée par une `NotificationError`. */
async function codeOf(p: Promise<unknown>): Promise<string> {
  const error: unknown = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(NotificationError);
  return error instanceof NotificationError ? error.code : "";
}

describe("SMS — un fournisseur écrit hors du module", () => {
  it("🔴 n'importe que la surface publique du module", () => {
    const source = readFileSync(
      new URL("./fixtures/thirdPartySmsProvider.ts", import.meta.url),
      "utf8",
    );
    const specifiers = [...source.matchAll(/from\s+"([^"]+)"/gu)].map(
      (m) => m[1],
    );
    expect(specifiers).toEqual(["nodefony", "../../index"]);
  });

  it("🔴 s'inscrit, envoie, et hérite des réessais de la file sous le MÊME identifiant", async () => {
    const operator = new ThirdPartySmsProvider(503, 429);
    const notifier = started();
    notifier.registerChannel(new SmsChannel(operator));
    notifier.start(null);
    try {
      const { messageId, outcome } = await settle(notifier, "sms", {
        to: OWNER,
        text: "Code : 123456",
      });
      expect(outcome).toBe("sent");
      expect(operator.calls).toHaveLength(3);
      expect(new Set(operator.calls.map((c) => c.idempotencyKey))).toEqual(
        new Set([messageId]),
      );
      expect(notifier.status().sentTotal).toBe(1);
    } finally {
      await notifier.stop();
    }
  });

  it("un refus définitif de l'opérateur part en échec, compté", async () => {
    const operator = new ThirdPartySmsProvider(400);
    const notifier = started();
    notifier.registerChannel(new SmsChannel(operator));
    notifier.start(null);
    try {
      const { outcome } = await settle(notifier, "sms", {
        to: OWNER,
        text: "x",
      });
      expect(outcome).toBe("failed");
      expect(operator.calls).toHaveLength(1);
      expect(notifier.status().failedTotal).toBe(1);
    } finally {
      await notifier.stop();
    }
  });
});

describe("SMS — le faux fournisseur suffit à un test d'application", () => {
  it("🔴 rend les messages reçus, dans l'ordre, avec leur identifiant", async () => {
    const sms = new MemorySmsProvider();
    const notifier = started();
    notifier.registerChannel(new SmsChannel(sms));
    notifier.start(null);
    try {
      const a = await settle(notifier, "sms", { to: OWNER, text: "un" });
      const b = await settle(notifier, "sms", { to: OTHER, text: "deux" });
      expect(sms.deliveries.map((d) => [d.messageId, d.message])).toEqual([
        [a.messageId, { to: OWNER, text: "un" }],
        [b.messageId, { to: OTHER, text: "deux" }],
      ]);
    } finally {
      await notifier.stop();
    }
  });

  it("verdict dicté : un `retry` est réessayé par la file", async () => {
    const outcomes = ["retry", "sent"] as const;
    let i = 0;
    const sms = new MemorySmsProvider({
      respond: () => outcomes[i++] ?? "sent",
    });
    const notifier = started();
    notifier.registerChannel(new SmsChannel(sms));
    notifier.start(null);
    try {
      const { outcome } = await settle(notifier, "sms", {
        to: OWNER,
        text: "x",
      });
      expect(outcome).toBe("sent");
      expect(sms.deliveries.map((d) => [d.attempt, d.outcome])).toEqual([
        [0, "retry"],
        [1, "sent"],
      ]);
    } finally {
      await notifier.stop();
    }
  });
});

describe("SMS — fournisseur à destinataire fixe", () => {
  it("🔴 un autre numéro est refusé AU DÉPÔT, nommément, sans citer le numéro ; rien ne part", async () => {
    const sms = new MemorySmsProvider({ fixedRecipient: OWNER });
    const notifier = started();
    notifier.registerChannel(new SmsChannel(sms));
    notifier.start(null);
    try {
      const error: unknown = await notifier
        .send("sms", { to: OTHER, text: "x" })
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(NotificationError);
      if (!(error instanceof NotificationError)) return;
      expect(error.code).toBe("NOTIFICATION_SMS_RECIPIENT_REFUSED");
      expect(error.context).toEqual({ channel: "sms", provider: "memory" });
      expect(error.message).not.toContain(OTHER);
      expect(error.message).not.toContain(OWNER);
      expect(sms.deliveries).toEqual([]);
      expect(notifier.status().pending).toBe(0);
    } finally {
      await notifier.stop();
    }
  });

  it("le numéro du titulaire part", async () => {
    const sms = new MemorySmsProvider({ fixedRecipient: OWNER });
    const notifier = started();
    notifier.registerChannel(new SmsChannel(sms));
    notifier.start(null);
    try {
      const { outcome } = await settle(notifier, "sms", {
        to: OWNER,
        text: "Sonde 12 : 92 °C",
      });
      expect(outcome).toBe("sent");
      expect(sms.deliveries).toHaveLength(1);
    } finally {
      await notifier.stop();
    }
  });

  it("🔴 à la remise aussi : un message relu vers un autre numéro échoue sans atteindre le fournisseur", async () => {
    const sms = new MemorySmsProvider({ fixedRecipient: OWNER });
    const logs: [string, string][] = [];
    const channel = new SmsChannel(sms, {
      log: (m, s) => void logs.push([s, m]),
    });
    const outcome = await channel.deliver(
      { to: OTHER, text: "x" },
      { messageId: "m9", attempt: 0, lastAttempt: false },
    );
    expect(outcome).toBe("failed");
    expect(sms.deliveries).toEqual([]);
    expect(logs).toEqual([
      [
        "ERROR",
        "SMS m9 refusé à la remise : NOTIFICATION_SMS_RECIPIENT_REFUSED",
      ],
    ]);
  });

  it("un numéro fixe hors E.164 est refusé à la construction du canal", () => {
    const bad: ISmsProvider = {
      name: "ops",
      fixedRecipient: "06 12 34 56 78",
      deliver: () => Promise.resolve("sent"),
    };
    expect(() => new SmsChannel(bad)).toThrow(
      expect.objectContaining({
        code: "NOTIFICATION_INVALID_PROVIDER",
        context: { channel: "sms", provider: "ops", field: "fixedRecipient" },
      }),
    );
  });
});

describe("SMS — gardes du message", () => {
  const fieldOf = (message: unknown): unknown => {
    try {
      checkSmsMessage(message);
      return null;
    } catch (error) {
      return error instanceof NotificationError
        ? [error.code, error.context?.["field"]]
        : error;
    }
  };

  it.each([
    ["0612345678", "national, sans indicatif"],
    ["+33 6 12 34 56 78", "avec espaces"],
    ["+33-612345678", "avec tiret"],
    ["+0612345678", "indicatif nul"],
    ["+1234567890123456", "16 chiffres"],
    ["+", "vide"],
  ])("🔴 numéro refusé : %s (%s)", (to) => {
    expect(fieldOf({ to, text: "x" })).toEqual([
      "NOTIFICATION_INVALID_MESSAGE",
      "to",
    ]);
  });

  it("numéros E.164 acceptés, 2 à 15 chiffres", () => {
    expect(fieldOf({ to: "+12", text: "x" })).toBeNull();
    expect(fieldOf({ to: "+123456789012345", text: "x" })).toBeNull();
  });

  it("texte vide, absent ou trop long : refusé", () => {
    expect(fieldOf({ to: OWNER, text: "" })).toEqual([
      "NOTIFICATION_INVALID_MESSAGE",
      "text",
    ]);
    expect(fieldOf({ to: OWNER })).toEqual([
      "NOTIFICATION_INVALID_MESSAGE",
      "text",
    ]);
    expect(
      fieldOf({ to: OWNER, text: "a".repeat(SMS_TEXT_MAX_LENGTH + 1) }),
    ).toEqual(["NOTIFICATION_INVALID_MESSAGE", "text"]);
    expect(
      fieldOf({ to: OWNER, text: "a".repeat(SMS_TEXT_MAX_LENGTH) }),
    ).toBeNull();
  });

  it("🔴 la longueur déclarée par le fournisseur remplace la borne par défaut", () => {
    const short = new SmsChannel(new MemorySmsProvider({ maxTextLength: 5 }));
    expect(() => short.validate({ to: OWNER, text: "123456" })).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_INVALID_MESSAGE" }),
    );
    expect(() => short.validate({ to: OWNER, text: "12345" })).not.toThrow();
    expect(
      () => new SmsChannel(new MemorySmsProvider({ maxTextLength: 0 })),
    ).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_INVALID_PROVIDER" }),
    );
  });

  it("un SMS promotionnel est refusé : le canal ne porte pas de désinscription", async () => {
    const notifier = started();
    notifier.registerChannel(new SmsChannel(new MemorySmsProvider()));
    notifier.start(null);
    try {
      expect(
        await codeOf(
          notifier.send(
            "sms",
            { to: OWNER, text: "Soldes !" },
            { purpose: "promotional" },
          ),
        ),
      ).toBe("NOTIFICATION_PROMOTIONAL_UNSUPPORTED");
    } finally {
      await notifier.stop();
    }
  });
});

describe("Poussée mobile — contrat et faux fournisseur", () => {
  const TOKEN = "f3a9c1d2e4b5a6978877665544332211:APA91b-xyz_0123";

  it("🔴 le faux fournisseur rend les messages reçus", async () => {
    const push = new MemoryMobilePushProvider();
    const notifier = started();
    notifier.registerChannel(new MobilePushChannel(push));
    notifier.start(null);
    try {
      const message = {
        token: TOKEN,
        title: "Commande expédiée",
        body: "Livraison prévue jeudi.",
        data: { orderId: "A-1042" },
        ttl: 3600,
      };
      const { messageId, outcome } = await settle(
        notifier,
        "mobilePush",
        message,
      );
      expect(outcome).toBe("sent");
      expect(push.deliveries.map((d) => [d.messageId, d.message])).toEqual([
        [messageId, message],
      ]);
    } finally {
      await notifier.stop();
    }
  });

  const refusal = (message: unknown): unknown => {
    try {
      checkMobilePushMessage(message);
      return null;
    } catch (error) {
      return error instanceof NotificationError
        ? [error.code, error.context?.["field"]]
        : error;
    }
  };

  it.each([
    [{ token: "", body: "x" }, "token"],
    [{ token: "a b", body: "x" }, "token"],
    [{ token: "é", body: "x" }, "token"],
    [{ token: "t".repeat(4097), body: "x" }, "token"],
    [{ token: TOKEN, body: "" }, "body"],
    [{ token: TOKEN }, "body"],
    [{ token: TOKEN, body: "x", title: 3 }, "title"],
    [{ token: TOKEN, body: "x", ttl: -1 }, "ttl"],
    [{ token: TOKEN, body: "x", ttl: 1.5 }, "ttl"],
    [{ token: TOKEN, body: "x", ttl: 2_419_201 }, "ttl"],
  ])("🔴 refusé : %j → « %s »", (message, field) => {
    expect(refusal(message)).toEqual(["NOTIFICATION_INVALID_MESSAGE", field]);
  });

  it("données : objet JSON fidèle et borné, sinon NOTIFICATION_INVALID_DATA", () => {
    expect(
      refusal({ token: TOKEN, body: "x", data: { at: new Date(0) } }),
    ).toEqual(["NOTIFICATION_INVALID_DATA", "data"]);
    expect(
      refusal({
        token: TOKEN,
        body: "x",
        data: { s: "a".repeat(MOBILE_PUSH_PAYLOAD_MAX_BYTES) },
      }),
    ).toEqual(["NOTIFICATION_INVALID_DATA", "data"]);
    expect(refusal({ token: TOKEN, body: "x", data: { n: 1 } })).toBeNull();
  });

  it("à la remise : un message relu invalide échoue sans atteindre le fournisseur", async () => {
    const push = new MemoryMobilePushProvider();
    const outcome = await new MobilePushChannel(push).deliver(
      { token: "a b", body: "x" },
      { messageId: "m1", attempt: 0, lastAttempt: false },
    );
    expect(outcome).toBe("failed");
    expect(push.deliveries).toEqual([]);
  });
});

describe("SMS — bornes : la valeur limite passe, la suivante est refusée", () => {
  const verdict = (message: unknown, max?: number): unknown => {
    try {
      checkSmsMessage(message, max);
      return "ok";
    } catch (error) {
      return error instanceof NotificationError
        ? [error.code, error.context?.["field"]]
        : error;
    }
  };
  const TO = ["NOTIFICATION_INVALID_MESSAGE", "to"];
  const TEXT = ["NOTIFICATION_INVALID_MESSAGE", "text"];

  it.each<[unknown, string]>([
    ["+1", "un seul chiffre"],
    ["+33612345678\n", "fin de ligne après le numéro"],
    [" +33612345678", "blanc devant"],
    ["+٣٣612345678", "chiffres arabes-indiens"],
    ["+３３612345678", "chiffres pleine chasse"],
    [33612345678, "nombre, pas texte"],
    [null, "absent"],
  ])("🔴 numéro refusé : %j (%s)", (to) => {
    expect(verdict({ to, text: "x" })).toEqual(TO);
  });

  it("message qui n'est pas un objet : refusé, champ nommé", () => {
    expect(verdict(null)).toEqual(["NOTIFICATION_INVALID_MESSAGE", "message"]);
    expect(verdict("+33612345678")).toEqual([
      "NOTIFICATION_INVALID_MESSAGE",
      "message",
    ]);
    expect(verdict([])).toEqual(TO);
  });

  it("🔴 texte compté en unités UTF-16 : 800 émojis (1 600 unités) passent, un caractère de plus est refusé", () => {
    const full = "😀".repeat(SMS_TEXT_MAX_LENGTH / 2);
    expect(verdict({ to: OWNER, text: full })).toBe("ok");
    expect(verdict({ to: OWNER, text: `${full}a` })).toEqual(TEXT);
    expect(verdict({ to: OWNER, text: 42 })).toEqual(TEXT);
  });

  it("🔴 la borne d'un fournisseur RÉDUIT celle du module, ne la relève jamais", () => {
    const one = new SmsChannel(new MemorySmsProvider({ maxTextLength: 1 }));
    expect(() => one.validate({ to: OWNER, text: "a" })).not.toThrow();
    expect(() => one.validate({ to: OWNER, text: "ab" })).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_INVALID_MESSAGE" }),
    );
    const generous = new SmsChannel(
      new MemorySmsProvider({ maxTextLength: 5000 }),
    );
    expect(() =>
      generous.validate({ to: OWNER, text: "a".repeat(SMS_TEXT_MAX_LENGTH) }),
    ).not.toThrow();
    expect(() =>
      generous.validate({
        to: OWNER,
        text: "a".repeat(SMS_TEXT_MAX_LENGTH + 1),
      }),
    ).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_INVALID_MESSAGE" }),
    );
  });

  it.each([[-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY]])(
    "longueur de fournisseur %s : refusée à la construction",
    (maxTextLength) => {
      expect(
        () => new SmsChannel(new MemorySmsProvider({ maxTextLength })),
      ).toThrow(
        expect.objectContaining({
          code: "NOTIFICATION_INVALID_PROVIDER",
          context: {
            channel: "sms",
            provider: "memory",
            field: "maxTextLength",
          },
        }),
      );
    },
  );

  it("un fournisseur sans nom est refusé à la construction des deux canaux", () => {
    const nameless = {
      name: "",
      deliver: () => Promise.resolve("sent" as const),
    };
    expect(() => new SmsChannel(nameless)).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_INVALID_PROVIDER" }),
    );
    expect(() => new MobilePushChannel(nameless)).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_INVALID_PROVIDER" }),
    );
  });
});

describe("Poussée mobile — bornes : la charge ENTIÈRE tient en 4 096 octets", () => {
  const TOKEN = "f3a9c1d2e4b5a6978877665544332211:APA91b-xyz_0123";
  const verdict = (message: unknown): unknown => {
    try {
      checkMobilePushMessage(message);
      return "ok";
    } catch (error) {
      return error instanceof NotificationError
        ? [error.code, error.context?.["field"]]
        : error;
    }
  };
  const MAX = MOBILE_PUSH_PAYLOAD_MAX_BYTES;

  it("jeton de 4 096 caractères : accepté (4 097 : refusé, plus haut)", () => {
    expect(verdict({ token: "t".repeat(4096), body: "x" })).toBe("ok");
  });

  it("🔴 texte compté en OCTETS UTF-8 : 2 048 « é » passent, un octet de plus est refusé", () => {
    const full = "é".repeat(MAX / 2);
    expect(verdict({ token: TOKEN, body: full })).toBe("ok");
    expect(verdict({ token: TOKEN, body: `${full}x` })).toEqual([
      "NOTIFICATION_INVALID_MESSAGE",
      "body",
    ]);
    expect(verdict({ token: TOKEN, body: "😀".repeat(MAX / 4) })).toBe("ok");
  });

  it("🔴 titre et texte partagent la même charge", () => {
    const title = "t".repeat(4000);
    expect(verdict({ token: TOKEN, title, body: "b".repeat(96) })).toBe("ok");
    expect(verdict({ token: TOKEN, title, body: "b".repeat(97) })).toEqual([
      "NOTIFICATION_INVALID_MESSAGE",
      "title",
    ]);
  });

  it("🔴 data se borne à ce que les textes laissent", () => {
    // `{"s":"…"}` = n + 8 octets ; avec body "x" : 1 + n + 8 ≤ 4 096.
    const data = (n: number) => ({ s: "a".repeat(n) });
    expect(verdict({ token: TOKEN, body: "x", data: data(MAX - 9) })).toBe(
      "ok",
    );
    expect(verdict({ token: TOKEN, body: "x", data: data(MAX - 8) })).toEqual([
      "NOTIFICATION_INVALID_DATA",
      "data",
    ]);
    // Textes au plafond : même `{}` (2 octets) ne tient plus.
    expect(verdict({ token: TOKEN, body: "b".repeat(MAX - 2), data: {} })).toBe(
      "ok",
    );
    expect(
      verdict({ token: TOKEN, body: "b".repeat(MAX - 1), data: {} }),
    ).toEqual(["NOTIFICATION_INVALID_DATA", "data"]);
  });

  it("data qui n'est pas un objet : refusée", () => {
    for (const data of [null, [], "texte", 3]) {
      expect(verdict({ token: TOKEN, body: "x", data })).toEqual([
        "NOTIFICATION_INVALID_DATA",
        "data",
      ]);
    }
  });

  it("🔴 ttl : 0 et 2 419 200 passent ; hors bornes, non entier ou non nombre, refusé", () => {
    expect(verdict({ token: TOKEN, body: "x", ttl: 0 })).toBe("ok");
    expect(verdict({ token: TOKEN, body: "x", ttl: 2_419_200 })).toBe("ok");
    for (const ttl of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "60",
      2 ** 53,
      null,
    ]) {
      expect(verdict({ token: TOKEN, body: "x", ttl })).toEqual([
        "NOTIFICATION_INVALID_MESSAGE",
        "ttl",
      ]);
    }
  });

  it("message qui n'est pas un objet : refusé, champ nommé", () => {
    expect(verdict(undefined)).toEqual([
      "NOTIFICATION_INVALID_MESSAGE",
      "message",
    ]);
  });
});

describe("Registre — sms et mobilePush typés par le module", () => {
  it("send n'accepte que le message du canal nommé", () => {
    // Vérifié à la COMPILATION (typecheck des tests) ; rien ne s'exécute ici.
    const call = (s: INotificationService) => {
      void s.send("sms", { to: OWNER, text: "x" });
      // @ts-expect-error — un SMS exige un texte
      void s.send("sms", { to: OWNER });
      void s.send("mobilePush", { token: "t", body: "x" });
      // @ts-expect-error — une poussée mobile exige un jeton
      void s.send("mobilePush", { body: "x" });
      s.registerChannel(new SmsChannel(new MemorySmsProvider()));
      s.registerChannel(new MobilePushChannel(new MemoryMobilePushProvider()));
    };
    expect(call).toBeTypeOf("function");
  });
});

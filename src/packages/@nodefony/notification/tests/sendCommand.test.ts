/**
 * `notification:send` (#86) et ce qu'elle exige du module : un envoi dont on
 * ATTEND l'issue (`sendAndWait`), et une commande ponctuelle qui ne reprend
 * pas les messages abandonnés des autres instances.
 *
 * La commande elle-même est éprouvée par ses deux fonctions PURES (lecture
 * des options, lecture de l'issue) ; son boot réel contre Mailpit vit dans
 * `sendCommand.cli.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Container, type DeliveryOutcome, type Module } from "nodefony";
import NotificationService from "../nodefony/service/NotificationService";
import { Notifier } from "../nodefony/src/Notifier";
import { MemoryChannel } from "../nodefony/src/channels/MemoryChannel";
import type { IMailMessage } from "../nodefony/interfaces/IMailMessage";
import type { INotificationChannel } from "../nodefony/interfaces/INotificationChannel";
import {
  EXIT_PENDING,
  describeMissingChannel,
  describeOutcome,
  mailFromTemplate,
  readSendRequest,
  smsFromTemplate,
} from "../nodefony/command/notification-send";

const MAIL: IMailMessage = {
  to: "ada@example.org",
  subject: "Essai",
  text: "ok",
};

/** Notificateur réel, horloge réelle, aucun réessai différé. */
function notifier(respond?: () => DeliveryOutcome) {
  let ids = 0;
  const n = new Notifier({
    maxQueue: 10,
    maxConcurrent: 2,
    maxRetries: 0,
    instanceId: "pod",
    leaseMs: 300_000,
    sweepIntervalMs: 60_000,
    now: Date.now,
    schedule: (fn, ms) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
    newMessageId: () => `m${++ids}`,
    log: () => {},
  });
  const mail = new MemoryChannel<IMailMessage>("mail", respond);
  n.registerChannel(mail);
  n.start(null);
  return { n, mail };
}

/** Service monté sur un faux kernel, avec un profil d'exécution choisi. */
function service(
  run: { servers: boolean; lifetime: "oneshot" | "longrunning" },
  channel?: INotificationChannel<IMailMessage, unknown> & { name: "mail" },
) {
  const container = new Container();
  const handlers: Record<string, () => unknown> = {};
  const kernel = {
    container,
    environment: "test",
    runProfile: { servers: run.servers },
    command: { lifetime: run.lifetime },
    once(event: string, cb: () => unknown) {
      handlers[event] = cb;
    },
    getModules: () => ({}),
    getModule: () => undefined,
    registerStoreResolution() {},
  };
  container.set("kernel", kernel);
  const module = {
    container,
    notificationsCenter: false,
    options: { store: "memory" },
  } as unknown as Module;
  const svc = new NotificationService(module);
  svc.registerChannel(
    channel ??
      (new MemoryChannel<IMailMessage>(
        "mail",
      ) as MemoryChannel<IMailMessage> & {
        readonly name: "mail";
      }),
  );
  handlers["onBoot"]?.();
  return { svc, handlers };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Notifier.sendAndWait — l'issue d'un envoi, sans course", () => {
  it("une remise PLUS RAPIDE que le retour de l'appel est vue quand même (attente inscrite avant le dépôt)", async () => {
    // Le faux canal rend son verdict tout de suite : la remise se règle en
    // quelques microtâches, avant que `await sendAndWait` ne rende la main.
    const { n, mail } = notifier();
    const { messageId, settled } = await n.sendAndWait("mail", MAIL);
    expect(await settled).toBe("sent");
    expect(mail.deliveries.map((d) => d.messageId)).toEqual([messageId]);
  });

  it("échec définitif : l'issue le dit", async () => {
    const { n } = notifier(() => "failed");
    const { settled } = await n.sendAndWait("mail", MAIL);
    expect(await settled).toBe("failed");
  });

  it("arrêt avant l'issue : l'attente prend fin, rendue null", async () => {
    // Un canal qui ne répond jamais : seul l'arrêt peut finir l'attente.
    const n = new Notifier({
      maxQueue: 10,
      maxConcurrent: 1,
      maxRetries: 0,
      instanceId: "pod",
      leaseMs: 300_000,
      sweepIntervalMs: 60_000,
      now: Date.now,
      schedule: () => () => {},
      newMessageId: () => "m1",
      log: () => {},
    });
    n.registerChannel({
      name: "mail",
      deliver: () => new Promise<DeliveryOutcome>(() => {}),
    });
    n.start(null);
    const { settled } = await n.sendAndWait("mail", MAIL);
    await n.stop();
    expect(await settled).toBeNull();
  });

  it("refus avant dépôt : rien n'est attendu, l'erreur part comme pour send", async () => {
    const { n } = notifier();
    await expect(n.sendAndWait("fax", MAIL)).rejects.toMatchObject({
      code: "NOTIFICATION_UNKNOWN_CHANNEL",
    });
  });
});

describe("NotificationService.sendAndWait", () => {
  it("rend l'identifiant et l'issue", async () => {
    const { svc } = service({ servers: true, lifetime: "longrunning" });
    const result = await svc.sendAndWait("mail", MAIL);
    expect(result).toMatchObject({ outcome: "sent" });
    expect(result.messageId).toBeTypeOf("string");
  });

  it("délai échu : `pending`, le message reste en route", async () => {
    const { svc } = service(
      { servers: true, lifetime: "longrunning" },
      { name: "mail", deliver: () => new Promise<DeliveryOutcome>(() => {}) },
    );
    const result = await svc.sendAndWait("mail", MAIL, { timeoutMs: 20 });
    expect(result.outcome).toBe("pending");
    expect(svc.status().inFlight).toBe(1);
  });

  it.each([0, -1, Number.NaN, Infinity, 2 ** 31])(
    "timeoutMs %s : refusé AVANT tout dépôt",
    async (timeoutMs) => {
      const { svc } = service({ servers: true, lifetime: "longrunning" });
      await expect(
        svc.sendAndWait("mail", MAIL, { timeoutMs }),
      ).rejects.toMatchObject({ code: "NOTIFICATION_INVALID_TIMEOUT" });
      expect(svc.status()).toMatchObject({
        pending: 0,
        inFlight: 0,
        sentTotal: 0,
      });
    },
  );
});

describe("Reprise des messages abandonnés — réservée aux runs qui durent", () => {
  it.each([
    ["commande ponctuelle", { servers: false, lifetime: "oneshot" }, false],
    ["serveur", { servers: true, lifetime: "longrunning" }, true],
    ["démon console", { servers: false, lifetime: "longrunning" }, true],
  ] as const)("%s → reprise : %s", (_label, run, expected) => {
    const recover = vi
      .spyOn(Notifier.prototype, "recover")
      .mockResolvedValue(undefined);
    const { handlers } = service(run);
    handlers["onReady"]?.();
    expect(recover).toHaveBeenCalledTimes(expected ? 1 : 0);
  });
});

describe("notification:send — lecture des options", () => {
  it("sujet + texte → un courriel, 30 s d'attente par défaut", () => {
    expect(
      readSendRequest({
        to: " ada@example.org ",
        subject: "Essai",
        text: "ok",
      }),
    ).toEqual({
      kind: "message",
      to: "ada@example.org",
      message: { to: "ada@example.org", subject: "Essai", text: "ok" },
      timeoutMs: 30_000,
    });
  });

  it("gabarit sans --data → data null : la commande prendra son preview.json", () => {
    const r = readSendRequest({ to: "ada@example.org", template: "welcome" });
    expect(r).toMatchObject({
      kind: "template",
      locale: undefined,
      data: null,
    });
  });

  it("gabarit + langue + données → une demande de composition", () => {
    expect(
      readSendRequest({
        to: "ada@example.org",
        template: "welcome",
        locale: "fr",
        data: '{"name":"Ada"}',
        timeout: "2.5",
      }),
    ).toEqual({
      kind: "template",
      channel: "mail",
      template: "welcome",
      to: "ada@example.org",
      locale: "fr",
      data: { name: "Ada" },
      timeoutMs: 2500,
    });
  });

  it.each([
    [{ subject: "x", text: "y" }, "--to"],
    [{ to: "a@b.c", channel: "push", text: "y" }, "« push »"],
    [{ channel: "sms", text: "y" }, "E.164"],
    [
      { to: "+33612345678", channel: "sms", subject: "x", text: "y" },
      "ni sujet ni HTML",
    ],
    [
      { to: "+33612345678", channel: "sms", html: "<p>y</p>", text: "y" },
      "ni sujet ni HTML",
    ],
    [{ to: "+33612345678", channel: "sms" }, "texte manquant"],
    [
      { to: "+33612345678", channel: "sms", template: "w", text: "y" },
      "texte du SMS",
    ],
    [{ to: "a@b.c", text: "y" }, "--subject"],
    [{ to: "a@b.c", subject: "x" }, "--text"],
    [{ to: "a@b.c", template: "w", subject: "x" }, "retire --subject"],
    [{ to: "a@b.c", subject: "x", text: "y", locale: "fr" }, "--template"],
    [{ to: "a@b.c", template: "w", data: "{" }, "JSON illisible"],
    [{ to: "a@b.c", template: "w", data: "[1]" }, "objet JSON"],
    [{ to: "a@b.c", subject: "x", text: "y", timeout: "0" }, "--timeout"],
    [{ to: "a@b.c", subject: "x", text: "y", timeout: "abc" }, "--timeout"],
  ])("%o → refus qui nomme %s", (opts, named) => {
    const r = readSendRequest(opts);
    expect(r.kind).toBe("error");
    expect(r.kind === "error" ? r.reason : "").toContain(named);
  });

  it("--channel sms + texte → un SMS, sans sujet ni HTML", () => {
    expect(
      readSendRequest({
        channel: "sms",
        to: " +33612345678 ",
        text: "Sauvegarde échouée",
      }),
    ).toEqual({
      kind: "sms",
      to: "+33612345678",
      message: { to: "+33612345678", text: "Sauvegarde échouée" },
      timeoutMs: 30_000,
    });
  });

  it("--channel sms + gabarit → une composition pour le canal SMS", () => {
    expect(
      readSendRequest({
        channel: "sms",
        to: "+33612345678",
        template: "alert",
      }),
    ).toMatchObject({ kind: "template", channel: "sms", data: null });
  });

  it("un gabarit sans texte est refusé pour un SMS ; sinon le texte seul part", () => {
    expect(() =>
      smsFromTemplate("+33612345678", "w", { subject: "S", html: "<p>t</p>" }),
    ).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_TEMPLATE_INVALID" }),
    );
    expect(
      smsFromTemplate("+33612345678", "w", {
        subject: "S",
        text: "t",
        html: "<p>t</p>",
      }),
    ).toEqual({ to: "+33612345678", text: "t" });
  });

  it("un canal absent nomme le geste qui l'inscrit", () => {
    expect(describeMissingChannel("sms")).toContain("registerChannel");
    expect(describeMissingChannel("mail")).toContain(
      "NF_NOTIFICATION_MAIL_URL",
    );
  });

  it("un gabarit sans sujet est refusé nommément", () => {
    expect(() => mailFromTemplate("a@b.c", "w", { text: "t" })).toThrow(
      expect.objectContaining({ code: "NOTIFICATION_TEMPLATE_INVALID" }),
    );
    expect(
      mailFromTemplate("a@b.c", "w", {
        subject: "S",
        text: "t",
        html: "<p>t</p>",
      }),
    ).toEqual({ to: "a@b.c", subject: "S", text: "t", html: "<p>t</p>" });
  });
});

describe("notification:send — lecture de l'issue", () => {
  it.each([
    ["sent", false, 0],
    ["failed", true, 1],
    ["dropped", true, 1],
    ["cancelled", true, 1],
    // En route, rangé en base : jamais un succès (un `&&` conclurait
    // « fournisseur configuré »), mais pas un échec — EX_TEMPFAIL.
    ["pending", true, EXIT_PENDING],
    // En route, sans base : il meurt avec la commande.
    ["pending", false, 1],
  ] as const)("%s (durable %s) → code %s", (outcome, durable, code) => {
    const r = describeOutcome("m1", outcome, durable, 30_000);
    expect(r.exitCode).toBe(code);
    expect(r.line).toContain("m1");
    if (outcome === "pending") expect(r.line).toContain("-d");
  });
});
